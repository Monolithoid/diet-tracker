import type { Slot, Unit } from "./core";
import { normName } from "./format";
import { daysBetween, isDay } from "./planner";
import { CATEGORIES, pointsFor, type Category } from "./points";
import type { Structure } from "./structures";

/**
 * Composes meals from the stock and a points budget. Pure functions: no clock, no database, no randomness; the same
 * input always gives the same output, whatever the order the foods come in.
 *
 * A food here is a stock line that has a sheet. One meal takes, for each category of its structure, between `min` and
 * `max` foods; every quantity stays between the food's minimum and maximum portion (and what is in stock); the points
 * land within the tolerance of the budget, or the combination is dropped.
 */
export interface ComposerFood {
  name: string;
  category: Category;
  unit: Unit;
  /** Calories for `referenceQuantity`, in `unit`. */
  kcal: number;
  referenceQuantity: number;
  standardPortion: number;
  minPortion: number;
  maxPortion: number;
  /** In stock, in `unit`. */
  quantity: number;
  fresh?: boolean;
  /** `YYYY-MM-DD`: past it, the food no longer counts. */
  expiresOn?: string;
  /** Compatible slots; left out: all of them. */
  slots?: Slot[];
  liked?: boolean;
}

export interface ComposeContext {
  foods: ComposerFood[];
  structure: Structure;
  /** Points of this meal. */
  budget: number;
  /** Percent around the budget. */
  tolerance: number;
  slot: Slot;
  /** `YYYY-MM-DD`. */
  today: string;
  /** Last day each food was eaten, by normalised name: foods eaten long ago come first. */
  lastUsed?: Record<string, string>;
  /** At most this many proposals (default 10). */
  limit?: number;
}

export interface ComposedItem {
  name: string;
  category: Category;
  unit: Unit;
  quantity: number;
  points: number;
}
export interface Composition {
  items: ComposedItem[];
  /** Total of the items, two decimals. */
  points: number;
}

/** `no_food`: a required category has no usable food. `no_balanced`: foods exist, but no combination fits the budget. */
export type ComposeResult = { ok: true; proposals: Composition[] } | { ok: false; reason: "no_food"; categories: Category[] } | { ok: false; reason: "no_balanced" };

export const DEFAULT_LIMIT = 10;
/** Subsets tried per category and count, in priority order: keeps the search small and the result predictable. */
const SUBSETS_PER_COUNT = 3;
const MAX_COMBINATIONS = 6000;
const EPS = 1e-9;

/** Reduced first when a meal is too rich; raised last when it is too light. Proteins are the last to give way. */
const REDUCE_ORDER: Category[] = ["fats", "supplements", "drinks", "fruits", "starches", "vegetables", "proteins"];
const RAISE_ORDER: Category[] = [...REDUCE_ORDER].reverse();

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The name of a composed meal, from its ingredients: the four first ones. */
export function mealTitle(names: string[]): string {
  const shown = names.slice(0, 4).map((n, i) => (i === 0 ? n.charAt(0).toUpperCase() + n.slice(1) : n));
  const title = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} et ${shown[shown.length - 1]}` : (shown[0] ?? "");
  return names.length > 4 ? `${title}…` : title;
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Usable {
  food: ComposerFood;
  key: string;
  /** Portion limits really usable: within the stock, whole pieces for pieces. */
  lo: number;
  hi: number;
}

/** Foods that can be in this meal at all, with their usable limits. */
function usable(ctx: ComposeContext): Usable[] {
  const wanted = new Set(ctx.structure.map((e) => e.category));
  const out: Usable[] = [];
  for (const food of ctx.foods) {
    if (!wanted.has(food.category) || food.quantity <= 0) continue;
    if (food.expiresOn !== undefined && food.expiresOn < ctx.today) continue;
    if (food.slots && !food.slots.includes(ctx.slot)) continue;
    const piece = food.unit === "piece";
    const hi = piece ? Math.floor(Math.min(food.maxPortion, food.quantity) + EPS) : Math.min(food.maxPortion, food.quantity);
    const lo = piece ? Math.ceil(food.minPortion - EPS) : food.minPortion;
    if (lo > hi + EPS || hi <= 0) continue;
    // A portion is at least one gram, millilitre or piece: never a food at zero.
    if (Math.max(lo, 1) > hi + EPS) continue;
    out.push({ food, key: normName(food.name), lo: Math.max(lo, 1), hi });
  }
  // The stock holds one line per normalised name; if two ever come in, the first in a fixed order is the one used.
  out.sort((a, b) => cmp(a.key, b.key) || cmp(a.food.name, b.food.name) || cmp(a.food.expiresOn ?? "9999", b.food.expiresOn ?? "9999") || b.food.quantity - a.food.quantity);
  return out.filter((u, i) => i === 0 || u.key !== out[i - 1]!.key);
}

/** A date this close makes a food urgent whether or not it is marked fresh. */
export const SOON_DAYS = 7;

/**
 * Priority: date within a week (nearest first), then fresh, then the rest; within a tier, the nearest date, eaten long
 * ago, liked, then name (the raw name, quantity and date break the last ties: the order never depends on the input).
 */
function byPriority(ctx: ComposeContext) {
  const soon = (f: ComposerFood) => f.expiresOn !== undefined && isDay(f.expiresOn) && isDay(ctx.today) && daysBetween(ctx.today, f.expiresOn) <= SOON_DAYS;
  const tier = (f: ComposerFood) => (soon(f) ? 0 : f.fresh ? 1 : 2);
  return (a: Usable, b: Usable): number =>
    tier(a.food) - tier(b.food) ||
    cmp(a.food.expiresOn ?? "9999", b.food.expiresOn ?? "9999") ||
    cmp(ctx.lastUsed?.[a.key] ?? "", ctx.lastUsed?.[b.key] ?? "") ||
    Number(!!b.food.liked) - Number(!!a.food.liked) ||
    cmp(a.key, b.key) ||
    cmp(a.food.name, b.food.name) ||
    a.food.quantity - b.food.quantity;
}

/** The first `n` subsets of size `k` of 0..len-1, in lexicographic order. */
function subsets(len: number, k: number, n: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  const go = (from: number) => {
    if (out.length >= n) return;
    if (cur.length === k) { out.push([...cur]); return; }
    for (let i = from; i < len && out.length < n; i++) {
      if (len - i < k - cur.length) break;
      cur.push(i);
      go(i + 1);
      cur.pop();
    }
  };
  go(0);
  return out;
}

/**
 * Quantities for a fixed choice of foods: standard portions, then moved toward the budget (reducing fats and
 * supplements first and proteins last, or raising in the opposite order) without leaving the portion limits. Whole
 * pieces are settled first, the remaining gap is closed with grams and millilitres. Null when the result is outside
 * the tolerance.
 */
function balance(chosen: Usable[], budget: number, tolerance: number): Composition | null {
  const n = chosen.length;
  if (!n) return null;
  const q = chosen.map((u) => Math.min(u.hi, Math.max(u.lo, u.food.standardPortion)));
  const pts = (i: number, v = q[i]!) => pointsFor(chosen[i]!.food, v);
  const total = () => q.reduce((s, _, i) => s + pts(i), 0);

  const move = (frozen: (i: number) => boolean) => {
    let gap = total() - budget;
    if (Math.abs(gap) <= EPS) return;
    const order = gap > 0 ? REDUCE_ORDER : RAISE_ORDER;
    for (const cat of order) {
      if (Math.abs(gap) <= EPS) break;
      const idx = chosen.map((_, i) => i).filter((i) => chosen[i]!.food.category === cat && !frozen(i));
      const room = idx.reduce((s, i) => s + (gap > 0 ? pts(i) - pts(i, chosen[i]!.lo) : pts(i, chosen[i]!.hi) - pts(i)), 0);
      if (room <= EPS) continue;
      const ratio = Math.min(1, Math.abs(gap) / room);
      for (const i of idx) q[i] = gap > 0 ? q[i]! - ratio * (q[i]! - chosen[i]!.lo) : q[i]! + ratio * (chosen[i]!.hi - q[i]!);
      gap += gap > 0 ? -ratio * room : ratio * room;
    }
  };

  const isPiece = (i: number) => chosen[i]!.food.unit === "piece";
  move(() => false);
  for (let i = 0; i < n; i++) if (isPiece(i)) q[i] = Math.min(chosen[i]!.hi, Math.max(chosen[i]!.lo, Math.round(q[i]!)));
  move(isPiece);
  for (let i = 0; i < n; i++) if (!isPiece(i)) q[i] = Math.min(chosen[i]!.hi, Math.max(chosen[i]!.lo, Math.round(q[i]!)));

  const lo = budget * (1 - tolerance / 100);
  const hi = budget * (1 + tolerance / 100);
  const outside = () => total() < lo - EPS || total() > hi + EPS;
  // Rounding each piece alone can leave the total just outside (2.5 + 2.5 became 3 + 3): move one unit at a time, the
  // step that gets closest to the budget, while it helps.
  for (let guard = 0; outside() && guard < 4 * n; guard++) {
    const gap = Math.abs(total() - budget);
    let best = -1;
    let bestGap = gap - EPS;
    let bestStep = 0;
    for (let i = 0; i < n; i++) {
      if (!isPiece(i)) continue;
      for (const step of [-1, 1]) {
        const v = q[i]! + step;
        if (v < chosen[i]!.lo - EPS || v > chosen[i]!.hi + EPS) continue;
        const g = Math.abs(total() - pts(i) + pts(i, v) - budget);
        if (g < bestGap) { best = i; bestGap = g; bestStep = step; }
      }
    }
    if (best < 0) break;
    q[best] = q[best]! + bestStep;
  }
  const sum = total();
  if (outside()) return null;
  const items = chosen
    .map((u, i): ComposedItem => ({ name: u.food.name, category: u.food.category, unit: u.food.unit, quantity: q[i]!, points: round2(pts(i)) }))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || cmp(normName(a.name), normName(b.name)));
  return { items, points: round2(sum) };
}

export function composeMeals(ctx: ComposeContext): ComposeResult {
  const pool = usable(ctx);
  const sort = byPriority(ctx);
  const perCategory = new Map<Category, Usable[]>();
  for (const e of ctx.structure) perCategory.set(e.category, pool.filter((u) => u.food.category === e.category).sort(sort));

  const lacking = ctx.structure.filter((e) => e.min >= 1 && (perCategory.get(e.category)?.length ?? 0) < e.min).map((e) => e.category);
  if (lacking.length) return { ok: false, reason: "no_food", categories: lacking };

  // Options per category: every allowed count, a few subsets of each, best-ranked foods first.
  const options = ctx.structure.map((e) => {
    const list = perCategory.get(e.category)!;
    const opts: { foods: Usable[]; ranks: number[] }[] = [];
    for (let k = e.min; k <= Math.min(e.max, list.length); k++) {
      if (k === 0) { opts.push({ foods: [], ranks: [] }); continue; }
      for (const s of subsets(list.length, k, SUBSETS_PER_COUNT)) opts.push({ foods: s.map((i) => list[i]!), ranks: s });
    }
    return opts;
  });

  const found = new Map<string, { comp: Composition; rank: number }>();
  let tried = 0;
  const walk = (c: number, foods: Usable[], ranks: number[]) => {
    if (tried >= MAX_COMBINATIONS) return;
    if (c === options.length) {
      tried++;
      if (!foods.length) return;
      const comp = balance(foods, ctx.budget, ctx.tolerance);
      if (!comp) return;
      const key = comp.items.map((i) => normName(i.name)).join("|");
      const rank = ranks.reduce((s, r) => s + r, 0) / ranks.length;
      if (!found.has(key)) found.set(key, { comp, rank });
      return;
    }
    for (const o of options[c]!) walk(c + 1, [...foods, ...o.foods], [...ranks, ...o.ranks]);
  };
  walk(0, [], []);

  if (!found.size) return { ok: false, reason: "no_balanced" };
  const proposals = [...found.entries()]
    .sort(([ka, a], [kb, b]) => a.rank - b.rank || Math.abs(a.comp.points - ctx.budget) - Math.abs(b.comp.points - ctx.budget) || cmp(ka, kb))
    .slice(0, ctx.limit ?? DEFAULT_LIMIT)
    .map(([, v]) => v.comp);
  return { ok: true, proposals };
}

// ---- Replacing one ingredient ----

function chosenFrom(ctx: ComposeContext, comp: Composition): Usable[] | null {
  const pool = new Map(usable(ctx).map((u) => [u.key, u]));
  const chosen = comp.items.map((i) => pool.get(normName(i.name)));
  return chosen.every((c) => c !== undefined) ? (chosen as Usable[]) : null;
}

/** Foods that can replace `name` in a meal (same category, usable, not already in it), best-ranked first, with the meal they give. */
export function replacementOptions(ctx: ComposeContext, comp: Composition, name: string): { name: string; composition: Composition }[] {
  const chosen = chosenFrom(ctx, comp);
  const at = comp.items.findIndex((i) => normName(i.name) === normName(name));
  if (!chosen || at < 0) return [];
  const category = comp.items[at]!.category;
  const inMeal = new Set(chosen.map((c) => c.key));
  const rest = chosen.filter((_, i) => i !== at);
  const out: { name: string; composition: Composition }[] = [];
  for (const cand of usable(ctx).filter((u) => u.food.category === category && !inMeal.has(u.key)).sort(byPriority(ctx))) {
    const composition = balance([...rest, cand], ctx.budget, ctx.tolerance);
    if (composition) out.push({ name: cand.food.name, composition });
  }
  return out;
}

/** The meal with `name` replaced by `by` and the quantities set again to hold the budget; null if it cannot. */
export function replaceIngredient(ctx: ComposeContext, comp: Composition, name: string, by: string): Composition | null {
  return replacementOptions(ctx, comp, name).find((o) => normName(o.name) === normName(by))?.composition ?? null;
}
