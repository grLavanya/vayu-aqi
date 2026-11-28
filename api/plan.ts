import type { VercelRequest, VercelResponse } from '@vercel/node';
import { moodFromAqi, moodInfo } from '../src/lib/mood.js';
import { generateRulePlan, type Plan } from '../src/lib/rulePlan.js';
import { validateAndGuardPlan } from '../src/lib/planGuard.js';
import { getPlanCacheKey } from '../src/lib/planCacheKey.js';
import { getErrorMessage } from '../src/lib/errors.js';
import {
  PLAN_RESPONSE_SCHEMA,
  PLAN_SYSTEM_PROMPT,
  buildPlanUserPrompt,
} from '../src/prompts/planPrompt.js';

export { getPlanCacheKey };

const VALID_CHIPS = new Set([
  'youngChildren',
  'seniorAtHome',
  'dailyCommuter',
  'studentSports',
  'hasPurifier',
]);

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const GEMINI_TIMEOUT_MS = 15000;
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

const MAX_AQI = 500;
const MAX_PM25 = 1000;
const MAX_PM10 = 1500;
const MAX_CITY_LENGTH = 80;
const MAX_SOURCE_LENGTH = 100;
const MAX_STATION_LENGTH = 120;

export const serverPlanCache = new Map<string, { plan: Plan; expiresAt: number }>();

interface PlanRequest {
  reading: {
    aqi: number;
    pm25: number;
    pm10: number | null;
    city: string;
    source: string;
    station: string;
    ageMinutes: number;
    distanceKm?: number;
  };
  chips: string[];
  localHour: number;
}

type ValidationResult = { ok: true; value: PlanRequest } | { ok: false; error: string };

function fail(error: string): ValidationResult {
  return { ok: false, error };
}

function isNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && !Number.isNaN(value) && value >= min && value <= max;
}

function isNullableNumberInRange(
  value: unknown,
  min: number,
  max: number,
): value is number | null {
  return value === null || isNumberInRange(value, min, max);
}

function isStringWithin(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function validatePlanRequest(body: unknown): ValidationResult {
  if (!body || typeof body !== 'object') {
    return fail('Invalid body: JSON object expected.');
  }

  const { reading, profile, localHour } = body as Record<string, unknown>;
  if (!reading || typeof reading !== 'object' || !profile || typeof profile !== 'object') {
    return fail('Invalid body structure: reading and profile required.');
  }

  const { aqi, pm25, pm10, city, source, station, ageMinutes, distanceKm } =
    reading as Record<string, unknown>;

  if (!isNumberInRange(aqi, 0, MAX_AQI)) {
    return fail(`Invalid AQI: must be between 0 and ${MAX_AQI}.`);
  }
  if (!isNumberInRange(pm25, 0, MAX_PM25)) {
    return fail(`Invalid PM2.5: must be between 0 and ${MAX_PM25}.`);
  }
  if (!isNullableNumberInRange(pm10, 0, MAX_PM10)) {
    return fail(`Invalid PM10: must be null or between 0 and ${MAX_PM10}.`);
  }
  if (!isStringWithin(city, MAX_CITY_LENGTH)) {
    return fail(`Invalid city: max ${MAX_CITY_LENGTH} characters.`);
  }
  if (!isStringWithin(source, MAX_SOURCE_LENGTH)) {
    return fail('Invalid source string.');
  }
  if (!isStringWithin(station, MAX_STATION_LENGTH)) {
    return fail('Invalid station string.');
  }
  if (!isNumberInRange(ageMinutes, 0, Infinity)) {
    return fail('Invalid ageMinutes: must be non-negative number.');
  }

  const rawChips = (profile as Record<string, unknown>).chips;
  if (!Array.isArray(rawChips)) {
    return fail('Invalid profile.chips: array required.');
  }
  const chips: string[] = [];
  for (const chip of rawChips) {
    if (typeof chip !== 'string' || !VALID_CHIPS.has(chip)) {
      return fail(`Unknown profile chip: ${chip}`);
    }
    chips.push(chip);
  }

  if (
    typeof localHour !== 'number' ||
    !Number.isInteger(localHour) ||
    localHour < 0 ||
    localHour > 23
  ) {
    return fail('Invalid localHour: integer between 0 and 23 required.');
  }

  return {
    ok: true,
    value: {
      reading: {
        aqi,
        pm25,
        pm10,
        city,
        source,
        station,
        ageMinutes,
        distanceKm:
          typeof distanceKm === 'number' && !Number.isNaN(distanceKm) ? distanceKm : undefined,
      },
      chips,
      localHour,
    },
  };
}

function buildRulesPlan(input: PlanRequest, model: string): Plan {
  const { reading, chips, localHour } = input;
  return {
    ...generateRulePlan({ aqi: reading.aqi, chips, city: reading.city, localHour }),
    planSource: 'rules',
    model,
    cacheHit: false,
  };
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

/** Ask Gemini for a plan, then run it through the guard. Throws on any failure. */
async function generateGeminiPlan(
  input: PlanRequest,
  apiKey: string,
  model: string,
): Promise<Plan> {
  const { reading, chips, localHour } = input;
  const bandName = moodInfo(moodFromAqi(reading.aqi)).label; // Clear | Hazy | Heavy | Dense

  const userPrompt = buildPlanUserPrompt({
    reading,
    profile: { chips },
    localHour,
    bandName,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  let geminiRes: Response;
  try {
    geminiRes = await fetch(`${GEMINI_BASE_URL}/${model}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: PLAN_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
          responseSchema: PLAN_RESPONSE_SCHEMA,
        },
      }),
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!geminiRes.ok) {
    console.warn(
      `[api/plan] Gemini API returned status ${geminiRes.status}: ${await geminiRes.text()}`,
    );
    throw new Error(`Gemini status ${geminiRes.status}`);
  }

  const data = (await geminiRes.json()) as GeminiResponse;
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('Empty response from Gemini');
  }

  // Guard: schema validation and numeric hallucination check.
  const guardedPlan = validateAndGuardPlan(JSON.parse(rawText), {
    aqi: reading.aqi,
    pm25: reading.pm25,
    pm10: reading.pm10,
    distanceKm: reading.distanceKm,
  });
  if (!guardedPlan) {
    console.warn(
      '[api/plan] Plan failed guard validation (schema or AQI/PM mismatch). Falling back to rules.',
    );
    throw new Error('Guard validation failed');
  }

  return { ...guardedPlan, planSource: 'gemini', model, cacheHit: false };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const validation = validatePlanRequest(req.body);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error });
  }

  const input = validation.value;
  const { reading, chips, localHour } = input;

  const cacheKey = getPlanCacheKey(reading.station, reading.aqi, chips, localHour);
  const now = Date.now();
  const cached = serverPlanCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return res.status(200).json({ ...cached.plan, cacheHit: true });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  if (apiKey) {
    try {
      const plan = await generateGeminiPlan(input, apiKey, model);
      // Only Gemini plans are cached, so a temporary fallback never sticks.
      serverPlanCache.set(cacheKey, { plan, expiresAt: now + CACHE_TTL_MS });
      return res.status(200).json(plan);
    } catch (err) {
      console.warn(
        `[api/plan] Gemini generation error (${getErrorMessage(err, 'unknown')}). Serving rule-based fallback.`,
      );
    }
  }

  return res.status(200).json(buildRulesPlan(input, model));
}