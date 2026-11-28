import type { VercelRequest, VercelResponse } from '@vercel/node';
import { calculateCpcbAqi } from '../src/lib/cpcbAqi.js';
import { haversineKm, INDIA_BOUNDS, isWithinIndia } from '../src/lib/geo.js';
import { getErrorMessage } from '../src/lib/errors.js';
import type { AqiReading } from '../src/lib/aqiTypes.js';

export type AqiResponse = AqiReading;

const OPENAQ_BASE_URL = 'https://api.openaq.org/v3';
const OPEN_METEO_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const SEARCH_RADIUS_M = 25000;
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const MAX_STATIONS_TO_QUERY = 3;
const MAX_READING_AGE_MS = 3 * 60 * 60 * 1000;
const MAX_CITY_LENGTH = 80;
const UNKNOWN_DISTANCE_KM = 9999;
const CACHE_CONTROL = 's-maxage=600, stale-while-revalidate=300';
const FETCH_ERROR_MESSAGE = "We couldn't fetch the air reading right now";

type OpenAqDate = string | { utc?: string; local?: string } | null | undefined;

interface OpenAqSensor {
  id: number;
  name?: string;
  parameter?: { name?: string };
}

interface OpenAqLocation {
  id: number;
  name?: string;
  locality?: string;
  datetimeLast?: OpenAqDate;
  coordinates?: { latitude?: number; longitude?: number };
  distance?: number;
  sensors?: OpenAqSensor[];
}

interface OpenAqMeasurement {
  value?: unknown;
  sensorsId?: number;
  sensorId?: number;
  sensors_id?: number;
  parameter?: string | { name?: string };
  datetime?: OpenAqDate;
  period?: { datetimeTo?: OpenAqDate };
}

interface StationCandidate extends OpenAqLocation {
  distKm: number;
}

interface TimedValue {
  value: number;
  timeMs: number;
}

type OpenAqOutcome = { reading: AqiReading } | { reason: string };

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Lower-case and strip punctuation so "PM2.5", "pm25" and "PM 2.5" all match. */
function normaliseName(name: string | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function dateToMs(date: OpenAqDate): number {
  const raw = typeof date === 'string' ? date : (date?.utc ?? date?.local);
  const ms = raw ? new Date(raw).getTime() : 0;
  return Number.isNaN(ms) ? 0 : ms;
}

function formatAgeHours(ageMs: number | null): string {
  return ageMs !== null ? (ageMs / (1000 * 60 * 60)).toFixed(1) : 'unknown';
}

function sensorIdsFor(sensors: OpenAqSensor[], paramKey: string): Set<number> {
  return new Set(
    sensors
      .filter((s) => normaliseName(s.parameter?.name || s.name) === paramKey)
      .map((s) => s.id),
  );
}

/** Most recent value for one parameter, ignoring anything older than 3 hours. */
function latestFreshValue(
  measurements: OpenAqMeasurement[],
  sensorIds: Set<number>,
  paramKey: string,
  now: number,
): TimedValue | null {
  let best: TimedValue | null = null;

  for (const m of measurements) {
    const sensorId = m.sensorsId ?? m.sensorId ?? m.sensors_id;
    const paramName = normaliseName(
      typeof m.parameter === 'string' ? m.parameter : m.parameter?.name,
    );
    const matches = (sensorId ? sensorIds.has(sensorId) : false) || paramName === paramKey;
    // A PM reading of 0 or below is a sensor fault, not clean air: skip it.
    if (!matches || typeof m.value !== 'number' || m.value <= 0) continue;

    const timeMs = dateToMs(m.datetime) || dateToMs(m.period?.datetimeTo);
    if (timeMs <= 0 || now - timeMs > MAX_READING_AGE_MS) continue;

    if (!best || timeMs > best.timeMs) {
      best = { value: m.value, timeMs };
    }
  }

  return best;
}

function stationDistanceKm(loc: OpenAqLocation, lat: number, lon: number): number {
  const { latitude, longitude } = loc.coordinates ?? {};
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    return haversineKm(lat, lon, latitude, longitude);
  }
  if (typeof loc.distance === 'number') {
    return loc.distance > 100 ? round1(loc.distance / 1000) : round1(loc.distance);
  }
  return UNKNOWN_DISTANCE_KM;
}

async function fetchNearbyLocations(
  lat: number,
  lon: number,
  apiKey: string,
): Promise<{ locations: OpenAqLocation[]; errorReason: string }> {
  const coordinates = encodeURIComponent(`${lat.toFixed(4)},${lon.toFixed(4)}`);
  let locations: OpenAqLocation[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${OPENAQ_BASE_URL}/locations?coordinates=${coordinates}&radius=${SEARCH_RADIUS_M}&parameters_id=2&limit=${PAGE_SIZE}&page=${page}`;
    const res = await fetch(url, { headers: { 'X-API-Key': apiKey } });

    if (!res.ok) {
      return {
        locations,
        errorReason: page === 1 ? `HTTP status ${res.status} from OpenAQ` : '',
      };
    }

    const data = (await res.json()) as {
      results?: OpenAqLocation[];
      meta?: { found?: number };
    };
    const results = Array.isArray(data.results) ? data.results : [];
    locations = locations.concat(results);

    const found = typeof data.meta?.found === 'number' ? data.meta.found : 0;
    if (results.length < PAGE_SIZE || locations.length >= found) break;
  }

  return { locations, errorReason: '' };
}

async function readStation(
  station: StationCandidate,
  requestedCity: string,
  apiKey: string,
  now: number,
): Promise<AqiReading | null> {
  const res = await fetch(`${OPENAQ_BASE_URL}/locations/${station.id}/latest`, {
    headers: { 'X-API-Key': apiKey },
  });
  if (!res.ok) return null;

  const data = (await res.json()) as { results?: OpenAqMeasurement[] };
  const measurements = Array.isArray(data.results) ? data.results : [];
  const sensors = Array.isArray(station.sensors) ? station.sensors : [];

  const pm25 = latestFreshValue(measurements, sensorIdsFor(sensors, 'pm25'), 'pm25', now);
  if (!pm25) return null;

  // PM10 must come from the same station; if missing or stale, AQI uses PM2.5 alone.
  const pm10 = latestFreshValue(measurements, sensorIdsFor(sensors, 'pm10'), 'pm10', now);

  const pm25Value = round1(pm25.value);
  const pm10Value = pm10 ? round1(pm10.value) : null;
  const aqi = calculateCpcbAqi({ pm25: pm25Value, pm10: pm10Value });
  if (aqi === null) return null;

  return {
    aqi,
    pm25: pm25Value,
    pm10: pm10Value,
    city: requestedCity || station.locality || station.name || 'India',
    source: 'OpenAQ',
    station: station.name || 'OpenAQ Station',
    distanceKm: station.distKm,
    timestamp: pm25.timeMs,
  };
}

/** Primary source: nearest fresh OpenAQ station within 25 km. */
async function fetchFromOpenAq(
  lat: number,
  lon: number,
  requestedCity: string,
  apiKey: string,
): Promise<OpenAqOutcome> {
  try {
    const { locations, errorReason } = await fetchNearbyLocations(lat, lon, apiKey);
    if (locations.length === 0) {
      return { reason: errorReason || 'zero stations found within 25 km' };
    }

    const now = Date.now();
    let freshestAgeMs: number | null = null;
    const fresh: StationCandidate[] = [];

    // Drop stations whose last update is older than 3 hours before calling /latest.
    for (const loc of locations) {
      const lastUpdateMs = dateToMs(loc.datetimeLast);
      if (!lastUpdateMs) continue;

      const ageMs = now - lastUpdateMs;
      if (freshestAgeMs === null || ageMs < freshestAgeMs) freshestAgeMs = ageMs;
      if (ageMs <= MAX_READING_AGE_MS) {
        fresh.push({ ...loc, distKm: stationDistanceKm(loc, lat, lon) });
      }
    }
    fresh.sort((a, b) => a.distKm - b.distKm);

    const staleReason = `${locations.length} stations checked within 25 km, all readings older than 3 hours (freshest was ${formatAgeHours(freshestAgeMs)} hours old)`;
    if (fresh.length === 0) return { reason: staleReason };

    for (const station of fresh.slice(0, MAX_STATIONS_TO_QUERY)) {
      const reading = await readStation(station, requestedCity, apiKey, now);
      if (reading) return { reading };
    }
    return { reason: staleReason };
  } catch (err) {
    return { reason: `OpenAQ request failed (${getErrorMessage(err, 'network error')})` };
  }
}

/** Fallback source: modelled CAMS estimate from Open-Meteo, labelled as such. */
async function fetchFromOpenMeteo(
  lat: number,
  lon: number,
  requestedCity: string,
): Promise<AqiReading | null> {
  try {
    const res = await fetch(
      `${OPEN_METEO_URL}?latitude=${lat}&longitude=${lon}&current=pm2_5,pm10&timezone=auto`,
    );
    if (!res.ok) return null;

    const data = (await res.json()) as {
      current?: { pm2_5?: unknown; pm10?: unknown; time?: string };
    };
    const current = data.current;
    if (!current) return null;

    const rawPm25 = current.pm2_5;
    const rawPm10 = current.pm10;
    const hasPm25 = typeof rawPm25 === 'number';
    const hasPm10 = typeof rawPm10 === 'number';
    if (!hasPm25 && !hasPm10) return null;

    const pm25 = hasPm25 ? round1(rawPm25) : 0;
    const pm10 = hasPm10 ? round1(rawPm10) : null;
    const aqi = calculateCpcbAqi({ pm25: hasPm25 ? pm25 : null, pm10 });
    if (aqi === null) return null;

    const parsedTime = current.time ? new Date(current.time).getTime() : NaN;

    return {
      aqi,
      pm25,
      pm10,
      city: requestedCity || 'India',
      source: 'Modelled estimate (CAMS via Open-Meteo)',
      station: 'Model grid',
      distanceKm: 0,
      timestamp: Number.isNaN(parsedTime) ? Date.now() : parsedTime,
    };
  } catch {
    return null;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const query = (req.query ?? {}) as Record<string, string | undefined>;
  const lat = parseFloat(query.lat ?? '');
  const lon = parseFloat(query.lon ?? '');
  const requestedCity = (query.city?.trim() ?? '').slice(0, MAX_CITY_LENGTH);

  if (!isWithinIndia(lat, lon)) {
    const { minLat, maxLat, minLon, maxLon } = INDIA_BOUNDS;
    return res.status(400).json({
      error: `Coordinates must be valid numbers within India (latitude ${minLat} to ${maxLat}, longitude ${minLon} to ${maxLon}).`,
    });
  }

  res.setHeader('Cache-Control', CACHE_CONTROL);

  // The OpenAQ key stays server-side: never sent to the browser or logged.
  const apiKey = process.env.OPENAQ_API_KEY?.trim();
  const keyPresent = Boolean(apiKey);
  // Diagnostics are for local debugging only, never exposed in production.
  const exposeDiagnostics = process.env.VERCEL_ENV !== 'production';

  let fallbackReason = 'key missing';
  if (apiKey) {
    const outcome = await fetchFromOpenAq(lat, lon, requestedCity, apiKey);
    if ('reading' in outcome) {
      return res.status(200).json(outcome.reading);
    }
    fallbackReason = outcome.reason;
  }

  console.log(`[api/aqi] OpenAQ skipped: ${fallbackReason} | keyPresent: ${keyPresent}`);
  const diagnostics = exposeDiagnostics ? { fallbackReason, keyPresent } : {};

  const modelled = await fetchFromOpenMeteo(lat, lon, requestedCity);
  if (modelled) {
    return res.status(200).json({ ...modelled, ...diagnostics });
  }

  return res.status(502).json({ error: FETCH_ERROR_MESSAGE, ...diagnostics });
}