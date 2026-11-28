import type { AqiReading } from './aqiTypes';
import { getPlanCacheKey } from './planCacheKey';
import { generateRulePlan, type Plan, type PlanAction, type Swap } from './rulePlan';

export type { Plan, PlanAction, Swap };
export type IndoorTip = PlanAction;

export interface HouseholdProfile {
  youngChildren: boolean;
  seniorAtHome: boolean;
  dailyCommuter: boolean;
  studentSports: boolean;
  hasPurifier: boolean;
}

export const EMPTY_PROFILE: HouseholdProfile = {
  youngChildren: false,
  seniorAtHome: false,
  dailyCommuter: false,
  studentSports: false,
  hasPurifier: false,
};

const CLIENT_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const clientPlanCache = new Map<string, { plan: Plan; expiresAt: number }>();

export function profileToChips(profile: HouseholdProfile): string[] {
  const chips: string[] = [];
  if (profile.youngChildren) chips.push('youngChildren');
  if (profile.seniorAtHome) chips.push('seniorAtHome');
  if (profile.dailyCommuter) chips.push('dailyCommuter');
  if (profile.studentSports) chips.push('studentSports');
  if (profile.hasPurifier) chips.push('hasPurifier');
  return chips;
}

async function requestPlan(
  reading: AqiReading,
  chips: string[],
  localHour: number,
  signal?: AbortSignal,
): Promise<Plan> {
  const ageMinutes = Math.max(0, Math.floor((Date.now() - reading.timestamp) / 60000));

  const res = await fetch('/api/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      reading: {
        aqi: reading.aqi,
        pm25: reading.pm25,
        pm10: reading.pm10,
        source: reading.source,
        station: reading.station,
        ageMinutes,
        city: reading.city,
      },
      profile: { chips },
      localHour,
    }),
  });

  if (!res.ok) {
    throw new Error(`Plan API error: ${res.status}`);
  }
  return (await res.json()) as Plan;
}

function buildRulesFallback(reading: AqiReading, chips: string[], localHour: number): Plan {
  return {
    ...generateRulePlan({
      aqi: reading.aqi,
      chips,
      city: reading.city,
      localHour,
    }),
    planSource: 'rules',
    cacheHit: false,
  };
}

export async function getPlan(
  reading: AqiReading,
  profile: HouseholdProfile,
  signal?: AbortSignal,
): Promise<Plan> {
  const chips = profileToChips(profile);
  const localHour = new Date().getHours();
  const cacheKey = getPlanCacheKey(reading.station, reading.aqi, chips, localHour);

  const cached = clientPlanCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return { ...cached.plan, cacheHit: true };
  }

  try {
    const plan = await requestPlan(reading, chips, localHour, signal);
    // Only cache Gemini plans, so a temporary fallback never sticks for 30 minutes.
    if (plan.planSource === 'gemini') {
      clientPlanCache.set(cacheKey, { plan, expiresAt: Date.now() + CLIENT_CACHE_TTL_MS });
    }
    return plan;
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    return buildRulesFallback(reading, chips, localHour);
  }
}