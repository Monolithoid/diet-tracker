import { normName } from "./format";
import type { Ingredient, Slot, Unit } from "./core";

/**
 * The rules that choose a meal. Pure functions: no clock, no database, no randomness.
 * A shortage is information, never a ban: the starting stock is never exact.
 */

/** A meal is not proposed again within this many days (unless nothing else is left). */
export const ROTATION_DAYS = 3;
/** Browser time: before 10:00 the proposal is breakfast, then lunch until 15:00, then dinner. */
export const LUNCH_FROM_HOUR = 10;
export const DINNER_FROM_HOUR = 15;
/** At most this many candidates are sent back ("another proposal" walks through them). */
export const MAX_CANDIDATES = 20;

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

export interface PlannerMeal {
  id: string;
  name: string;
  slots: Slot[];
  ingredients: Ingredient[];
}
export interface PlannerStockItem {
  name: string;
  quantity: number;
  unit: Unit;
}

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

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function missingFor(meal: Pick<PlannerMeal, "ingredients">, stock: PlannerStockItem[]): Missing[] {
  const byKey = new Map(stock.map((s) => [normName(s.name), s]));
  const out: Missing[] = [];
  for (const i of meal.ingredients) {
    const have = byKey.get(normName(i.name));
    if (!have) out.push({ name: i.name, quantity: i.quantity, unit: i.unit, kind: "absent" });
    else if (have.unit !== i.unit) out.push({ name: i.name, quantity: i.quantity, unit: i.unit, kind: "unit", stockUnit: have.unit });
    else if (round3(i.quantity - have.quantity) > 0) out.push({ name: i.name, quantity: round3(i.quantity - have.quantity), unit: i.unit, kind: "short" });
  }
  return out;
}

export interface Candidate {
  meal: PlannerMeal;
  missing: Missing[];
  feasible: boolean;
  /** Last day it was marked done, or null. */
  lastDone: string | null;
  /** Done less than ROTATION_DAYS days ago. */
  recent: boolean;
}

export interface SuggestInput {
  meals: PlannerMeal[];
  stock: PlannerStockItem[];
  slot: Slot;
  /** Today, YYYY-MM-DD, from the person's browser. */
  day: string;
  /** Last day each meal was done, keyed by normName(meal name). */
  lastDone: Record<string, string>;
  /** A meal the person chose in their list: it comes first, the others keep their order. Ignored if it is not in this slot. */
  pick?: string;
}

/**
 * Candidates for a slot, best first:
 * 1. feasible and not recent, 2. feasible but recent, 3. not feasible and not recent, 4. not feasible and recent.
 * Inside a group: feasible → done least recently (never first); not feasible → fewest missing ingredients first.
 * Ties end on the name, so the order is always the same for the same input.
 */
export function suggest(input: SuggestInput): Candidate[] {
  const cands: Candidate[] = input.meals
    .filter((m) => m.slots.includes(input.slot))
    .map((meal) => {
      const missing = missingFor(meal, input.stock);
      const key = normName(meal.name);
      // hasOwn: a meal called "constructor" must not find something on Object.prototype
      const lastDone = Object.hasOwn(input.lastDone, key) ? input.lastDone[key]! : null;
      const age = lastDone === null ? Infinity : daysBetween(lastDone, input.day);
      return { meal, missing, feasible: missing.length === 0, lastDone, recent: age >= 0 && age < ROTATION_DAYS };
    });
  const group = (c: Candidate) => (c.feasible ? 0 : 2) + (c.recent ? 1 : 0);
  const when = (c: Candidate) => (c.lastDone === null ? -Infinity : dayNumber(c.lastDone));
  cands.sort(
    (a, b) =>
      group(a) - group(b) ||
      (a.feasible ? 0 : a.missing.length - b.missing.length) ||
      when(a) - when(b) ||
      a.meal.name.localeCompare(b.meal.name, "fr") ||
      a.meal.id.localeCompare(b.meal.id),
  );
  const at = input.pick === undefined ? -1 : cands.findIndex((c) => c.meal.id === input.pick);
  if (at > 0) cands.unshift(...cands.splice(at, 1));
  return cands.slice(0, MAX_CANDIDATES);
}

export interface SuggestionResponse {
  slot: Slot;
  day: string;
  candidates: Candidate[];
}
export interface DoneResponse {
  /** What the stock did not cover (it never blocks): shown in red afterwards. */
  missing: Missing[];
}
