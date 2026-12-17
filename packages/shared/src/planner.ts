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
  /** "J'aime bien": first among otherwise equal meals. */
  liked?: boolean;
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
 * Inside a group: feasible → liked first, then done least recently (never first); not feasible → fewest missing
 * ingredients first, then liked, then least recent.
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
  const lack = (c: Candidate) => (c.feasible ? 0 : c.missing.length);
  const when = (c: Candidate) => (c.lastDone === null ? -Infinity : dayNumber(c.lastDone));
  cands.sort(
    (a, b) =>
      group(a) - group(b) ||
      lack(a) - lack(b) ||
      Number(b.meal.liked ?? false) - Number(a.meal.liked ?? false) ||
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

// ---- The plan of the week and the shopping list ----

export const PLAN_DAYS = 7;
/** Plans and journals only make sense for current dates; this also keeps date arithmetic safe. */
export const isPlanDay = (s: string) => isDay(s) && s >= "2020-01-01" && s <= "2100-12-31";

export function addDays(day: string, n: number): string {
  return new Date((dayNumber(day) + n) * 86_400_000).toISOString().slice(0, 10);
}

/** What is left in the stock once a meal is cooked: never below 0, a used-up line stays. */
export function consume(stock: PlannerStockItem[], meal: Pick<PlannerMeal, "ingredients">): PlannerStockItem[] {
  return stock.map((s) => {
    const need = meal.ingredients.find((i) => i.unit === s.unit && normName(i.name) === normName(s.name));
    return need ? { ...s, quantity: Math.max(0, round3(s.quantity - need.quantity)) } : s;
  });
}

export interface PlanDraft {
  day: string;
  slot: Slot;
  mealId: string;
}

/** A meal in time: a day and a period. */
export interface MealPoint {
  day: string;
  slot: Slot;
}
/** The meals of the plan: from the first to the last, both included. */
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

export interface GeneratePlanInput {
  meals: PlannerMeal[];
  stock: PlannerStockItem[];
  /** The meals to plan: from the first to the last one, chosen by the person (a trip, shopping in advance...). */
  range: PlanRange;
  /** Last day each meal was done up to today, keyed by normName(meal name). */
  lastDone: Record<string, string>;
  /** Slots that are already settled (meals done): left alone. */
  fixed?: MealPoint[];
  /** Today (browser date): meals of earlier days are not planned, whatever the range says. */
  notBefore?: string;
}

/**
 * A plan for the meals of the range, in time order. For each one the best candidate of `suggest` is taken, on
 * a stock that goes down as the plan goes (so what can be cooked comes first, then the rotation spreads the
 * others). Nothing is forbidden: when the stock is empty it still plans, and the shopping list shows what to buy.
 */
export function generatePlan(input: GeneratePlanInput): PlanDraft[] {
  const fixed = new Set((input.fixed ?? []).map((f) => `${f.day}|${f.slot}`));
  let stock = input.stock;
  const lastDone = { ...input.lastDone };
  const out: PlanDraft[] = [];
  for (let n = pointIndex(input.range.start); n <= pointIndex(input.range.end); n++) {
    const { day, slot } = pointFromIndex(n);
    if (fixed.has(`${day}|${slot}`) || (input.notBefore !== undefined && day < input.notBefore)) continue;
    const best = suggest({ meals: input.meals, stock, slot, day, lastDone })[0];
    if (!best) continue;
    out.push({ day, slot, mealId: best.meal.id });
    stock = consume(stock, best.meal);
    lastDone[normName(best.meal.name)] = day;
  }
  return out;
}

export interface ShoppingItem {
  name: string;
  quantity: number;
  unit: Unit;
}

const collator = new Intl.Collator("fr", { sensitivity: "base" });

/**
 * What to buy for these meals: the sum of their ingredients minus the stock, same name and same unit
 * (no conversion: an article stocked in another unit is not counted). Only what is short is listed.
 */
export function shoppingList(planned: Pick<PlannerMeal, "ingredients">[], stock: PlannerStockItem[]): ShoppingItem[] {
  const need = new Map<string, ShoppingItem>();
  for (const meal of planned)
    for (const i of meal.ingredients) {
      const key = `${normName(i.name)}|${i.unit}`;
      const cur = need.get(key);
      need.set(key, cur ? { ...cur, quantity: round3(cur.quantity + i.quantity) } : { name: i.name, quantity: i.quantity, unit: i.unit });
    }
  const have = new Map(stock.map((s) => [`${normName(s.name)}|${s.unit}`, s.quantity]));
  const list: ShoppingItem[] = [];
  for (const [key, item] of need) {
    const missing = round3(item.quantity - (have.get(key) ?? 0));
    if (missing > 0) list.push({ ...item, quantity: missing });
  }
  return list.sort((a, b) => collator.compare(a.name, b.name) || a.unit.localeCompare(b.unit));
}

export interface PlanEntry {
  day: string;
  slot: Slot;
  mealId: string;
  mealName: string;
  done: boolean;
}
export interface ShoppingLine extends ShoppingItem {
  checked: boolean;
}
