import type { Slot, Unit } from "./core";

/** Days, meal slots and the range of meals to shop for. Pure functions: no clock, no database, no randomness. */

/** Browser time: before 10:00 the proposal is breakfast, then lunch until 15:00, then dinner. */
export const LUNCH_FROM_HOUR = 10;
export const DINNER_FROM_HOUR = 15;

export const slotForHour = (hour: number): Slot => (hour < LUNCH_FROM_HOUR ? "breakfast" : hour < DINNER_FROM_HOUR ? "lunch" : "dinner");

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar day written YYYY-MM-DD. */
export function isDay(s: string): boolean {
  const m = DAY_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}
const dayNumber = (s: string) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
/** Whole days from `a` to `b` (both YYYY-MM-DD). */
export const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);

/** `absent`: not in stock; `unit`: in stock in another unit (no conversion); `short`: not enough. */
export interface Missing {
  name: string;
  /** What lacks, in the meal's unit (the whole need for `absent` and `unit`). */
  quantity: number;
  unit: Unit;
  kind: "absent" | "unit" | "short";
  /** For `unit`: the unit the stock uses. */
  stockUnit?: Unit;
}

export interface DoneResponse {
  /** What the stock did not cover (it never blocks): shown in red afterwards. */
  missing: Missing[];
}

// ---- The range of meals to shop for ----

export const PLAN_DAYS = 7;
/** Ranges and journals only make sense for current dates; this also keeps date arithmetic safe. */
export const isPlanDay = (s: string) => isDay(s) && s >= "2020-01-01" && s <= "2100-12-31";

/** A meal in time: a day and a period. */
export interface MealPoint {
  day: string;
  slot: Slot;
}
/** The meals to shop for: from the first to the last, both included. */
export interface PlanRange {
  start: MealPoint;
  end: MealPoint;
}

const SLOT_ORDER: Slot[] = ["breakfast", "lunch", "dinner"];
/** A whole number that grows with time: 3 meals a day, so consecutive meals are consecutive numbers. */
export const pointIndex = (p: MealPoint) => dayNumber(p.day) * 3 + SLOT_ORDER.indexOf(p.slot);
export const pointFromIndex = (n: number): MealPoint => ({ day: new Date(Math.floor(n / 3) * 86_400_000).toISOString().slice(0, 10), slot: SLOT_ORDER[((n % 3) + 3) % 3]! });

/** At most a sliding week: 7 days of 3 meals. */
export const MAX_RANGE_MEALS = PLAN_DAYS * 3;
/** First before last (or the same meal), and no more than a week of meals. */
export function isRangeValid(r: PlanRange): boolean {
  const n = pointIndex(r.end) - pointIndex(r.start) + 1;
  return n >= 1 && n <= MAX_RANGE_MEALS;
}
export const inRange = (r: PlanRange, p: MealPoint) => pointIndex(p) >= pointIndex(r.start) && pointIndex(p) <= pointIndex(r.end);


/** Meals left to cover: those of the range, from `now` on, that were not validated already (`eaten`: `day|slot`). */
export function remainingMeals(range: PlanRange, now: MealPoint, eaten: ReadonlySet<string>): Record<Slot, number> {
  const out: Record<Slot, number> = { breakfast: 0, lunch: 0, dinner: 0 };
  for (let n = Math.max(pointIndex(range.start), pointIndex(now)); n <= pointIndex(range.end); n++) {
    const { day, slot } = pointFromIndex(n);
    if (!eaten.has(`${day}|${slot}`)) out[slot]++;
  }
  return out;
}
