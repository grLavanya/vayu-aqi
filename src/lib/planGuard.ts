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
const CONTEXT_CHARS = 15;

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

type FieldSpec = readonly [field: string, maxLength: number];

const ACTION_FIELDS: readonly FieldSpec[] = [
  ['title', MAX_TITLE_LENGTH],
  ['why', MAX_TEXT_LENGTH],
];
const SWAP_FIELDS: readonly FieldSpec[] = [...ACTION_FIELDS, ['impact', MAX_TEXT_LENGTH]];

interface GuardReading {
  aqi: number;
  pm25: number;
  pm10: number | null;
  distanceKm?: number;
  ageMinutes?: number;
}

export type GuardResult = { ok: true; plan: Plan } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Describe why a text field is invalid, or null when it is fine. */
function textProblem(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return 'missing or empty';
  if (value.length > maxLength) return `too long (${value.length} > ${maxLength})`;
  return null;
}

function fieldProblem(item: unknown, fields: readonly FieldSpec[]): string | null {
  if (!isRecord(item)) return 'is not an object';
  for (const [field, maxLength] of fields) {
    const problem = textProblem(item[field], maxLength);
    if (problem) return `${field} ${problem}`;
  }
  return null;
}

function listProblem(
  name: string,
  value: unknown,
  min: number,
  max: number,
  fields: readonly FieldSpec[],
): string | null {
  if (!Array.isArray(value)) return `${name} is not a list`;
  if (value.length < min || value.length > max) {
    return `${name} has ${value.length} items, expected ${min}-${max}`;
  }
  for (let index = 0; index < value.length; index++) {
    const problem = fieldProblem(value[index], fields);
    if (problem) return `${name}[${index}] ${problem}`;
  }
  return null;
}

export function validateAction(action: unknown): action is PlanAction {
  return fieldProblem(action, ACTION_FIELDS) === null;
}

export function validateSwap(swap: unknown): swap is Swap {
  return fieldProblem(swap, SWAP_FIELDS) === null;
}

/** First structural problem in the model's JSON, or null when it matches the schema. */
function findSchemaProblem(data: unknown): string | null {
  if (!isRecord(data)) return 'plan is not an object';

  const { summary, morning, afternoon, evening, indoor, swaps, safetyNote } = data;

  if (typeof summary !== 'string' || summary.trim().length === 0) {
    return 'summary missing or empty';
  }
  const safetyNoteProblem =
    safetyNote !== null && safetyNote !== undefined && typeof safetyNote !== 'string'
      ? 'safetyNote must be text or null'
      : null;

  return (
    listProblem('morning', morning, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS, ACTION_FIELDS) ??
    listProblem('afternoon', afternoon, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS, ACTION_FIELDS) ??
    listProblem('evening', evening, MIN_DAY_ACTIONS, MAX_DAY_ACTIONS, ACTION_FIELDS) ??
    listProblem('indoor', indoor, INDOOR_TIP_COUNT, INDOOR_TIP_COUNT, ACTION_FIELDS) ??
    listProblem('swaps', swaps, SWAP_COUNT, SWAP_COUNT, SWAP_FIELDS) ??
    safetyNoteProblem
  );
}

export function validatePlanSchema(data: unknown): Plan | null {
  if (findSchemaProblem(data) !== null) return null;

  const { summary, morning, afternoon, evening, indoor, swaps, safetyNote } = data as Record<
    string,
    unknown
  >;

  return {
    summary: summary as string,
    morning: morning as PlanAction[],
    afternoon: afternoon as PlanAction[],
    evening: evening as PlanAction[],
    indoor: indoor as PlanAction[],
    swaps: swaps as Swap[],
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

/** Name of the first measurement (AQI, PM2.5, PM10) quoted wrongly, or null when all match. */
function findMismatchedMeasure(plan: Plan, reading: GuardReading): string | null {
  const text = collectPlanText(plan);
  const checks: ReadonlyArray<readonly [string, RegExp, number | null]> = [
    ['AQI', AQI_MENTION, reading.aqi],
    ['PM2.5', PM25_MENTION, reading.pm25],
    ['PM10', PM10_MENTION, reading.pm10],
  ];
  const wrong = checks.find(([, pattern, actual]) => hasMismatchedMention(text, pattern, actual));
  return wrong ? wrong[0] : null;
}

export function checkAqiPmHallucinations(plan: Plan, reading: GuardReading): boolean {
  return findMismatchedMeasure(plan, reading) === null;
}

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - CONTEXT_CHARS);
  return `…${text.slice(start, index + length + CONTEXT_CHARS)}…`;
}

/**
 * Describe the first invented quantitative figure in the plan, or null when there is none:
 * percentages, kg, litres, "times", "fold", or standalone numbers that are NOT one of the
 * permitted provided values.
 *
 * Permitted numbers: the provided AQI, PM2.5, PM10 (when non-null),
 * station distance, and hour-of-day figures (0-23).
 */
function findInventedNumber(plan: Plan, reading: GuardReading): string | null {
  const text = collectPlanText(plan);

  const banned = text.match(BANNED_UNIT_WORDS);
  if (banned) return `banned unit "${banned[0]}"`;
  const litre = text.match(LITRE_ABBREVIATION);
  if (litre) return `litre figure "${litre[0].trim()}"`;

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
  if (reading.ageMinutes != null) {
    permitted.add(reading.ageMinutes);
    permitted.add(Math.round(reading.ageMinutes));
  }
  for (let hour = 0; hour <= 23; hour++) permitted.add(hour);

  for (const match of text.matchAll(STANDALONE_NUMBER)) {
    const raw = match[1];
    const value = parseFloat(raw);
    if (FOUR_DIGIT_YEAR.test(raw) && value >= 2000) continue;
    if ([...permitted].some((p) => Math.abs(p - value) < PERMITTED_NUMBER_TOLERANCE)) continue;
    return `invented number "${raw}" near "${snippetAround(text, match.index ?? 0, raw.length)}"`;
  }

  return null;
}

export function checkInventedNumbers(plan: Plan, reading: GuardReading): boolean {
  return findInventedNumber(plan, reading) === null;
}

/** Validate the model's JSON and say exactly why it was rejected when it is. */
export function guardPlan(data: unknown, reading: GuardReading): GuardResult {
  const parsed = validatePlanSchema(data);
  if (!parsed) {
    return { ok: false, reason: `schema: ${findSchemaProblem(data) ?? 'invalid plan'}` };
  }

  const mismatched = findMismatchedMeasure(parsed, reading);
  if (mismatched) return { ok: false, reason: `${mismatched} value does not match the reading` };

  const invented = findInventedNumber(parsed, reading);
  if (invented) return { ok: false, reason: invented };

  return { ok: true, plan: parsed };
}

export function validateAndGuardPlan(data: unknown, reading: GuardReading): Plan | null {
  const result = guardPlan(data, reading);
  return result.ok ? result.plan : null;
}