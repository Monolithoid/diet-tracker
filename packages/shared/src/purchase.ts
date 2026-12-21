import type { Unit } from "./core";
import { normName } from "./format";
import { CATEGORIES, pointsFor, quantityFor, type Category } from "./points";
import type { Budgets } from "./settings";
import type { Structures } from "./structures";

/**
 * Shopping from points: for each category, what the remaining meals need, minus what the stock covers, spread over a
 * few foods. Pure functions, same input same output.
 *
 * A purchase lot is a shopping constraint (buy by multiples of it); the standard portion of a meal never comes in here.
 * The surplus of a lot is counted against the whole category: the next food only gets its share of what is left.
 */
export interface PurchaseFood {
  name: string;
  category: Category;
  unit: Unit;
  kcal: number;
  referenceQuantity: number;
  /** Buy by multiples of this, in `unit`. Without one: whole grams, millilitres or pieces. */
  purchaseLot?: number;
  liked?: boolean;
  /** Fresh: a surplus would be wasted. Otherwise it keeps (frozen, tinned, dry) and the surplus of a lot goes to the stock. */
  fresh?: boolean;
  /** A usual portion, in `unit`: the quantity suggested to vary with a food that keeps, when it has no purchase lot. */
  standardPortion?: number;
  /** In stock, in `unit` (0: used up, still a known food). */
  quantity: number;
  /** Past this day (`YYYY-MM-DD`) the stock of this food does not count. */
  expiresOn?: string;
}

/** Meals left to cover in the range: breakfasts, lunches, dinners. */
export interface Remaining {
  breakfast: number;
  lunch: number;
  dinner: number;
}

export interface PurchaseContext {
  foods: PurchaseFood[];
  structures: Structures;
  budgets: Budgets;
  remaining: Remaining;
  /** Percent: a lot that overshoots what is left by more than this is skipped for the next food. */
  tolerance: number;
  /** 2, 3 or 4. */
  foodsPerSplit: number;
  today: string;
  /** How many times each food was eaten (by normalised name): more often comes first. */
  history?: Record<string, number>;
}

export interface Proposed {
  name: string;
  unit: Unit;
  quantity: number;
  points: number;
  /** Not needed for the points: a food that keeps, suggested to vary the category. Optional to buy; not part of `bought`. */
  diversity?: boolean;
}
export interface CategoryPurchase {
  category: Category;
  /** Points the remaining meals ask of this category. */
  need: number;
  /** Points the stock holds of it (past dates left out). */
  stock: number;
  /** `max(0, need - stock)`. */
  toBuy: number;
  proposed: Proposed[];
  /** Points of what is proposed. */
  bought: number;
  /** `bought - toBuy` when positive: what a lot's rounding adds. */
  surplus: number;
  /** Something to buy and no food known for this category. */
  unknown: boolean;
}

const EPS = 1e-9;
const round2 = (n: number) => Math.round(n * 100) / 100;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Points a category needs: n breakfasts, m lunches, p dinners, each at its budget times the category's share. */
export function categoryNeed(structures: Structures, budgets: Budgets, remaining: Remaining, category: Category): number {
  const share = (list: Structures["meal"]) => (list.find((e) => e.category === category)?.share ?? 0) / 100;
  return remaining.breakfast * budgets.breakfast * share(structures.breakfast) + (remaining.lunch * budgets.lunch + remaining.dinner * budgets.dinner) * share(structures.meal);
}

/** Points of the stock of a category: fresh or not, used-up and past-date foods count for nothing. */
export function categoryStock(foods: PurchaseFood[], category: Category, today: string): number {
  return foods
    .filter((f) => f.category === category && f.quantity > 0 && (f.expiresOn === undefined || f.expiresOn >= today))
    .sort((a, b) => cmp(normName(a.name), normName(b.name)) || cmp(a.name, b.name) || a.quantity - b.quantity || cmp(a.expiresOn ?? "9999", b.expiresOn ?? "9999")) // a fixed order: the sum must not depend on the input order
    .reduce((s, f) => s + pointsFor(f, f.quantity), 0);
}

/** The quantity to buy for `target` points: whole lots (rounded up), or whole grams, millilitres or pieces. */
export function lotQuantity(food: PurchaseFood, target: number): number {
  const raw = quantityFor(food, target);
  if (raw <= EPS) return 0;
  const step = food.purchaseLot ?? 1;
  const units = raw / step;
  return Math.ceil(units - Math.max(1e-9, units * 1e-12)) * step;
}

/** Order the foods are tried in: liked, then eaten most often, then alphabetical. Foods without calories cannot cover points. */
function inOrder(foods: PurchaseFood[], category: Category, history: Record<string, number>): PurchaseFood[] {
  const sorted = foods
    .filter((f) => f.category === category && f.kcal > 0)
    .sort(
      (a, b) =>
        Number(!!b.liked) - Number(!!a.liked) ||
        (history[normName(b.name)] ?? 0) - (history[normName(a.name)] ?? 0) ||
        cmp(normName(a.name), normName(b.name)) ||
        cmp(a.name, b.name) ||
        cmp(a.expiresOn ?? "9999", b.expiresOn ?? "9999") ||
        a.quantity - b.quantity,
    );
  // One food per normalised name (the stock has one line each; if two ever come in, the first in this order is the one used).
  return sorted.filter((f, i) => i === 0 || normName(f.name) !== normName(sorted[i - 1]!.name));
}

function spread(ctx: PurchaseContext, category: Category, toBuy: number): { proposed: Proposed[]; bought: number } {
  const foods = inOrder(ctx.foods, category, ctx.history ?? {});
  const slots = Math.min(ctx.foodsPerSplit, foods.length);
  const proposed: Proposed[] = [];
  const used = new Set<string>();
  let left = toBuy;
  // Stop when nothing is left, or, once a first food is proposed, when what is left is inside the tolerance of what was to
  // buy: a whole extra lot for a crumb is not worth it. Something to buy always gets at least one food.
  const done = () => left <= EPS || (proposed.length > 0 && left <= (toBuy * ctx.tolerance) / 100 - EPS);
  for (let i = 0; i < slots && !done(); i++) {
    const rest = foods.filter((f) => !used.has(normName(f.name)));
    if (!rest.length) break;
    const share = left / (slots - i);
    const options = rest.map((f) => {
      const quantity = lotQuantity(f, share);
      return { f, quantity, points: pointsFor(f, quantity) };
    });
    // First food in order whose lot does not overshoot what is left by more than the tolerance; else the smallest overshoot.
    const ok = options.find((o) => o.points <= left * (1 + ctx.tolerance / 100) + EPS);
    // Nothing fits: the smallest overshoot. A first food is always bought; after that only foods that keep may overshoot
    // (the surplus goes to the stock), a fresh food whose lot is too big is left out: the surplus would be wasted.
    const fallback = options.filter((o) => proposed.length === 0 || !o.f.fresh);
    const pick = ok ?? (fallback.length ? fallback.reduce((best, o) => (o.points < best.points - EPS ? o : best)) : undefined);
    if (!pick || pick.quantity <= 0) break;
    used.add(normName(pick.f.name));
    proposed.push({ name: pick.f.name, unit: pick.f.unit, quantity: pick.quantity, points: round2(pick.points) });
    left -= pick.points;
  }
  return { proposed, bought: proposed.reduce((s, p) => s + pointsFor(foods.find((f) => f.name === p.name)!, p.quantity), 0) };
}

/**
 * Foods that keep, not in stock (or past their date), to bring a category up to `foodsPerSplit` different foods.
 * Never a fresh food: its surplus would be wasted. One lot of each (or a usual portion): the person decides what to buy.
 */
function variety(ctx: PurchaseContext, category: Category, proposed: Proposed[]): Proposed[] {
  const have = new Set(ctx.foods.filter((f) => f.category === category && f.quantity > 0 && (f.expiresOn === undefined || f.expiresOn >= ctx.today)).map((f) => normName(f.name)));
  for (const p of proposed) have.add(normName(p.name));
  const out: Proposed[] = [];
  for (const f of inOrder(ctx.foods, category, ctx.history ?? {})) {
    if (have.size + out.length >= ctx.foodsPerSplit) break;
    if (f.fresh || have.has(normName(f.name))) continue;
    const quantity = f.purchaseLot ?? f.standardPortion ?? lotQuantity(f, 1);
    if (quantity > 0) out.push({ name: f.name, unit: f.unit, quantity, points: round2(pointsFor(f, quantity)), diversity: true });
  }
  return out;
}

export function planPurchase(ctx: PurchaseContext): CategoryPurchase[] {
  const out: CategoryPurchase[] = [];
  for (const category of CATEGORIES) {
    const need = categoryNeed(ctx.structures, ctx.budgets, ctx.remaining, category);
    if (need <= EPS) continue;
    const stock = categoryStock(ctx.foods, category, ctx.today);
    const toBuy = Math.max(0, need - stock);
    const { proposed, bought } = toBuy > EPS ? spread(ctx, category, toBuy) : { proposed: [], bought: 0 };
    out.push({
      category,
      need: round2(need),
      stock: round2(stock),
      toBuy: round2(toBuy),
      proposed: [...proposed, ...variety(ctx, category, proposed)],
      bought: round2(bought),
      surplus: round2(Math.max(0, bought - toBuy)),
      unknown: toBuy > EPS && !ctx.foods.some((f) => f.category === category && f.kcal > 0),
    });
  }
  return out;
}
