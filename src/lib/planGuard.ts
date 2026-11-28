import type { Plan, PlanAction, Swap } from './rulePlan';

const MAX_TITLE_LENGTH = 90;
const MAX_TEXT_LENGTH = 160;
const MIN_DAY_ACTIONS = 2;
const MAX_DAY_ACTIONS = 3;
const INDOOR_TIP_COUNT = 3;
const SWAP_COUNT = 3;
/** Allowed difference between a number in the text and the real reading (rounding). */
const MENTION_TOLERANCE = 1;
/** Floating-point tolerance when matching standalone numbers to permitted values. */
const PERMITTED_NUMBER_TOLERANCE = 0.6;

// "AQI 150", "AQI of 150", "AQI level of 150", "AQI is 150"
const AQI_MENTION =
  /\b(?:aqi|air quality index)\s*(?:(?:of|is|level|levels|was|around|near|at|value|reading)\s*)*[:=]?\s*(\d+)\b/gi;
// "PM2.5 of 60", "PM2.5 level of 60.5", "PM2.5 is 60.5"
const PM25_MENTION =
  /\bpm\s*2\.?5\s*(?:(?:of|is|level|levels|was|around|near|at|value|reading|concentration)\s*)*[:=]?\s*(\d+(?:\.\d+)?)\b/gi;
// "PM10 of 120", "PM10 level of 160"
const PM10_MENTION =
  /\bpm\s*10\s*(?:(?:of|is|level|levels|was|around|near|at|value|reading|concentration)\s*)*[:=]?\s*(\d+(?:\.\d+)?)\b/gi;

const BANNED_UNIT_WORDS =
  /\b(?:percent|per\s+cent|kilogram|kg|litre|liter|times\s+(?:more|less))\b|fold\b|%/i;
const LITRE_ABBREVIATION = /\s\d+\s*L\b/;
const STANDALONE_NUMBER = /\b(\d+(?:\.\d+)?)\b/g;
const FOUR_DIGIT_YEAR = /^\d{4}$/;

interface GuardReading {
  aqi: number;
  pm25: number;
  pm10: number | null;
  distanceKm?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isBoundedText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

export function validateAction(action: unknown): action is PlanAction {
  return (
    isRecord(action) &&
    isBoundedText(action.title, MAX_TITLE_LENGTH) &&
    isBoundedText(action.why, MAX_TEXT_LENGTH)
  );
}

export function validateSwap(swap: unknown): swap is Swap {
  return (
    isRecord(swap) &&
    isBoundedText(swap.title, MAX_TITLE_LENGTH) &&
    isBoundedText(swap.why, MAX_TEXT_LENGTH) &&
    isBoundedText(swap.impact, MAX_TEXT_LENGTH)
  );
}

function isActionList(value: unknown, min: number, max: number): value is PlanAction[] {
  return (
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= max &&
    value.every(validateAction)
  );
}

function isSwapList(value: unknown): value is Swap[] {
  return Array.isArray(value) && value.length === SWAP_COUNT && value.every(validateSwap);
}

export function validatePlanSchema(data: unknown): Plan | null {
  if (!isRecord(data)) return null;

  const { summary, morning, afternoon, evening, indoor, swaps, safetyNote } = data;

  if (typeof summary !== 'string' || summary.trim().length === 0) return null;
  if (!isActionList(morning, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS)) return null;
  if (!isActionList(afternoon, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS)) return null;
  if (!isActionList(evening, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS)) return null;
  if (!isActionList(indoor, INDOOR_TIP_COUNT, INDOOR_TIP_COUNT)) return null;
  if (!isSwapList(swaps)) return null;

  // safetyNote: string or null
  if (safetyNote !== null && safetyNote !== undefined && typeof safetyNote !== 'string') {
    return null;
  }

  return {
    summary,
    morning,
    afternoon,
    evening,
    indoor,
    swaps,
    safetyNote: typeof safetyNote === 'string' ? safetyNote : null,
  };
}

function collectPlanText(plan: Plan): string {
  return [
    plan.summary,
    ...plan.morning.flatMap((a) => [a.title, a.why]),
    ...plan.afternoon.flatMap((a) => [a.title, a.why]),
    ...plan.evening.flatMap((a) => [a.title, a.why]),
    ...plan.indoor.flatMap((a) => [a.title, a.why]),
    ...plan.swaps.flatMap((s) => [s.title, s.why, s.impact]),
    plan.safetyNote || '',
  ].join(' ');
}

/**
 * True if the text quotes a value for this measurement that differs from the real one.
 * When the real value is unavailable (null), any quoted value is a hallucination.
 */
function hasMismatchedMention(text: string, pattern: RegExp, actual: number | null): boolean {
  for (const match of text.matchAll(pattern)) {
    if (actual === null) return true;
    const quoted = parseFloat(match[1]);
    if (
      Math.abs(quoted - actual) > MENTION_TOLERANCE &&
      Math.abs(quoted - Math.round(actual)) > MENTION_TOLERANCE
    ) {
      return true;
    }
  }
  return false;
}

export function checkAqiPmHallucinations(plan: Plan, reading: GuardReading): boolean {
  const text = collectPlanText(plan);
  return (
    !hasMismatchedMention(text, AQI_MENTION, reading.aqi) &&
    !hasMismatchedMention(text, PM25_MENTION, reading.pm25) &&
    !hasMismatchedMention(text, PM10_MENTION, reading.pm10)
  );
}

/**
 * Reject any text that contains invented quantitative figures:
 * percentages, kg, litres, "times", "fold", or standalone numbers
 * that are NOT one of the permitted provided values.
 *
 * Permitted numbers: the provided AQI, PM2.5, PM10 (when non-null),
 * station distance, and hour-of-day figures (0-23).
 */
export function checkInventedNumbers(plan: Plan, reading: GuardReading): boolean {
  const text = collectPlanText(plan);

  if (BANNED_UNIT_WORDS.test(text)) return false;
  if (LITRE_ABBREVIATION.test(text)) return false;

  const permitted = new Set<number>([
    Math.round(reading.aqi),
    Math.round(reading.pm25),
    reading.pm25,
  ]);
  if (reading.pm10 !== null) {
    permitted.add(Math.round(reading.pm10));
    permitted.add(reading.pm10);
  }
  if (reading.distanceKm != null) {
    permitted.add(reading.distanceKm);
    permitted.add(Math.round(reading.distanceKm));
  }
  for (let hour = 0; hour <= 23; hour++) permitted.add(hour);

  for (const match of text.matchAll(STANDALONE_NUMBER)) {
    const raw = match[1];
    const value = parseFloat(raw);
    if (FOUR_DIGIT_YEAR.test(raw) && value >= 2000) continue;
    if ([...permitted].some((p) => Math.abs(p - value) < PERMITTED_NUMBER_TOLERANCE)) continue;
    return false;
  }

  return true;
}

export function validateAndGuardPlan(data: unknown, reading: GuardReading): Plan | null {
  const parsed = validatePlanSchema(data);
  if (!parsed) return null;

  if (!checkAqiPmHallucinations(parsed, reading)) return null;
  if (!checkInventedNumbers(parsed, reading)) return null;

  return parsed;
}