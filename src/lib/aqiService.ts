import type { AqiReading } from './aqiTypes';
import { isWithinIndia } from './geo';

export type { AqiReading } from './aqiTypes';

export interface LocationSuggestion {
  id: number;
  name: string;
  admin1?: string;
  latitude: number;
  longitude: number;
}

export interface SavedLocation {
  name: string;
  latitude: number;
  longitude: number;
}

interface GeocodingResult extends LocationSuggestion {
  country?: string;
  country_code?: string;
}

const STORAGE_KEY = 'vayu_last_location';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const MIN_QUERY_LENGTH = 2;
const MAX_SUGGESTIONS = 10;
const FETCH_ERROR_MESSAGE = "We couldn't fetch the air reading right now";

function isSavedLocation(value: unknown): value is SavedLocation {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.latitude === 'number' &&
    typeof candidate.longitude === 'number'
  );
}

export function saveLastLocation(location: SavedLocation): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(location));
  } catch {
    // Ignore localStorage write failures (e.g. private browsing)
  }
}

export function getLastLocation(): SavedLocation | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSavedLocation(parsed) ? parsed : null;
  } catch {
    // Ignore parse or storage errors
    return null;
  }
}

function isIndianResult(result: GeocodingResult): boolean {
  return (
    result.country_code === 'IN' ||
    result.country?.toLowerCase() === 'india' ||
    isWithinIndia(result.latitude, result.longitude)
  );
}

/** Search locations using the Open-Meteo geocoding API, restricted to India. */
export async function searchLocations(query: string): Promise<LocationSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < MIN_QUERY_LENGTH) return [];

  const url = `${GEOCODING_URL}?name=${encodeURIComponent(trimmed)}&count=${MAX_SUGGESTIONS}&language=en&format=json`;
  const res = await fetch(url);
  if (!res.ok) return [];

  const data = (await res.json()) as { results?: GeocodingResult[] };
  const results = Array.isArray(data.results) ? data.results : [];

  return results.filter(isIndianResult).map((r) => ({
    id: r.id,
    name: r.name,
    admin1: r.admin1,
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

/** Fetch a live AQI reading from the /api/aqi serverless proxy. */
export async function fetchAqiByCoords(
  lat: number,
  lon: number,
  city?: string,
): Promise<AqiReading> {
  const params = new URLSearchParams({
    lat: lat.toString(),
    lon: lon.toString(),
  });
  if (city) {
    params.set('city', city);
  }

  const res = await fetch(`/api/aqi?${params.toString()}`);
  if (!res.ok) {
    const errorData: { error?: string } = await res.json().catch(() => ({}));
    throw new Error(errorData.error || FETCH_ERROR_MESSAGE);
  }

  return (await res.json()) as AqiReading;
}

/** Convenience helper: geocode a city name, then fetch its AQI. */
export async function getAqi(city: string): Promise<AqiReading> {
  const locations = await searchLocations(city);
  if (locations.length === 0) {
    throw new Error(`Could not find location in India for "${city}"`);
  }
  const top = locations[0];
  const reading = await fetchAqiByCoords(top.latitude, top.longitude, top.name);
  saveLastLocation({
    name: top.name,
    latitude: top.latitude,
    longitude: top.longitude,
  });
  return reading;
}