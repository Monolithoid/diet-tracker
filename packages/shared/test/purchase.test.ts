import { describe, expect, it } from "vitest";
import { categoryNeed, categoryStock, DEFAULT_SETTINGS, DEFAULT_STRUCTURES, lotQuantity, normName, planPurchase, pointsFor, type PurchaseContext, type PurchaseFood, type Structures } from "../src";

const food = (name: string, o: Partial<PurchaseFood> = {}): PurchaseFood => ({ name, category: "starches", unit: "g", kcal: 100, referenceQuantity: 100, quantity: 0, ...o }); // 2 points per 100 g
const structures: Structures = {
  breakfast: [{ category: "starches", min: 1, max: 1, share: 50 }, { category: "fruits", min: 1, max: 1, share: 50 }],
  meal: [{ category: "starches", min: 1, max: 1, share: 25 }, { category: "proteins", min: 1, max: 1, share: 75 }],
};
const budgets = { breakfast: 8, lunch: 12, dinner: 10 };
const ctx = (foods: PurchaseFood[], o: Partial<PurchaseContext> = {}): PurchaseContext => ({
  foods, structures, budgets, remaining: { breakfast: 0, lunch: 1, dinner: 0 }, tolerance: 10, foodsPerSplit: 3, today: "2026-12-21", ...o,
});
const get = (r: ReturnType<typeof planPurchase>, c: string) => r.find((x) => x.category === c)!;
const needed = (c: { proposed: { name: string; diversity?: boolean }[] }) => c.proposed.filter((p) => !p.diversity).map((p) => p.name);

describe("need and stock", () => {
  it("adds breakfasts, lunches and dinners at their budget times the category's share", () => {
    // starches: 2 breakfasts x 8 x 50 % + 3 lunches x 12 x 25 % + 1 dinner x 10 x 25 %
    expect(categoryNeed(structures, budgets, { breakfast: 2, lunch: 3, dinner: 1 }, "starches")).toBeCloseTo(8 + 9 + 2.5, 9);
    expect(categoryNeed(structures, budgets, { breakfast: 2, lunch: 3, dinner: 1 }, "vegetables")).toBe(0);
    expect(categoryNeed(structures, budgets, { breakfast: 0, lunch: 0, dinner: 0 }, "starches")).toBe(0);
  });
  it("counts fresh and long-keeping stock, but not used-up or past-date foods", () => {
    const foods = [food("riz", { quantity: 100 }), food("pain", { quantity: 50 }), food("vieux", { quantity: 1000, expiresOn: "2026-12-20" }), food("jour", { quantity: 100, expiresOn: "2026-12-21" }), food("rien", { quantity: 0 }), food("pomme", { category: "fruits", quantity: 500 })];
    expect(categoryStock(foods, "starches", "2026-12-21")).toBeCloseTo(2 + 1 + 2, 9);
  });
  it("never asks for a negative quantity when the stock is more than enough", () => {
    const r = planPurchase(ctx([food("riz", { quantity: 100000 })]));
    expect(get(r, "starches")).toMatchObject({ toBuy: 0, proposed: [], bought: 0, surplus: 0 });
  });
});

describe("lots", () => {
  it("rounds up to a multiple of the lot, or to whole units without lot", () => {
    expect(lotQuantity(food("riz", { purchaseLot: 500 }), 2)).toBe(500); // 2 points = 100 g
    expect(lotQuantity(food("riz", { purchaseLot: 500 }), 11)).toBe(1000); // 550 g
    expect(lotQuantity(food("riz", { purchaseLot: 500 }), 10)).toBe(500); // exactly 500 g stays one lot
    expect(lotQuantity(food("riz"), 1.234)).toBe(62); // 61.7 g -> 62 g, no step of 10
    expect(lotQuantity(food("œuf", { unit: "piece", kcal: 70, referenceQuantity: 1 }), 3)).toBe(3); // 2.14 pieces
    expect(lotQuantity(food("œuf", { unit: "piece", kcal: 70, referenceQuantity: 1, purchaseLot: 6 }), 3)).toBe(6);
    expect(lotQuantity(food("riz"), 0)).toBe(0);
  });
});

describe("spreading over foods", () => {
  it("tries liked foods first, then the most eaten, then alphabetical", () => {
    const foods = [food("b"), food("a"), food("c", { liked: true }), food("d")];
    const order = (history: Record<string, number>) => get(planPurchase(ctx(foods, { history, foodsPerSplit: 4 })), "starches").proposed.map((p) => p.name);
    expect(order({})).toEqual(["c", "a", "b", "d"]);
    expect(order({ d: 5, b: 2 })).toEqual(["c", "d", "b", "a"]);
  });
  it("splits what is left evenly over the foods still to come, so the total lands on the need", () => {
    const r = get(planPurchase(ctx([food("a"), food("b"), food("c")])), "starches"); // need 3 points, 1.5 g... no lots
    expect(r.need).toBe(3);
    expect(r.proposed).toHaveLength(3);
    expect(r.proposed.map((p) => p.quantity)).toEqual([50, 50, 50]);
    expect(r.bought).toBeCloseTo(3, 1);
  });
  it("counts the surplus of a lot against the whole category", () => {
    // need 12 (1 lunch of 12 points at 100 % of starches); two foods; A comes in lots of 400 g = 8 points for a share of 6
    const s: Structures = { breakfast: structures.breakfast, meal: [{ category: "starches", min: 1, max: 1, share: 100 }] };
    const r = get(planPurchase(ctx([food("a", { liked: true, purchaseLot: 400 }), food("b")], { structures: s, foodsPerSplit: 2 })), "starches");
    expect(r.proposed.map((p) => [p.name, p.quantity])).toEqual([["a", 400], ["b", 200]]); // B only gets the 4 points left, not 6
    expect(r.bought).toBe(12);
    expect(r.surplus).toBe(0);
  });
  it("reports a surplus when the lots overshoot", () => {
    const s: Structures = { breakfast: structures.breakfast, meal: [{ category: "starches", min: 1, max: 1, share: 100 }] };
    const r = get(planPurchase(ctx([food("a", { purchaseLot: 500 })], { structures: s })), "starches"); // 12 points = 600 g -> 1000 g = 20 points
    expect(r.proposed).toEqual([{ name: "a", unit: "g", quantity: 1000, points: 20 }]);
    expect(r).toMatchObject({ toBuy: 12, bought: 20, surplus: 8 });
  });
  it("one lot that covers everything leaves a single food", () => {
    const r = get(planPurchase(ctx([food("a", { liked: true, purchaseLot: 150 }), food("b"), food("c")])), "starches");
    expect(needed(r)).toEqual(["a"]);
  });
  it("a very large quantity does not gain an extra lot to float error", () => {
    const piece = food("x", { unit: "piece", kcal: 50, referenceQuantity: 1 }); // 1 point per piece
    expect(lotQuantity(piece, 3e9)).toBe(3e9);
    expect(lotQuantity({ ...piece, purchaseLot: 1000 }, 3e9)).toBe(3e9);
  });
  it("skips a food whose lot overshoots what is left by more than the tolerance, and takes the smallest overshoot when none fits", () => {
    const s: Structures = { breakfast: structures.breakfast, meal: [{ category: "starches", min: 1, max: 1, share: 100 }] };
    const big = food("big", { liked: true, purchaseLot: 10000 });
    const r = get(planPurchase(ctx([big, food("small")], { structures: s })), "starches");
    expect(needed(r)).toEqual(["small", "big"]); // big overshoots at first, but keeps: it covers the rest
    const none = get(planPurchase(ctx([big, food("huge", { purchaseLot: 50000 })], { structures: s })), "starches");
    expect(needed(none)).toEqual(["big"]); // the smallest overshoot, which already covers everything
  });
  it("a lot that keeps may overshoot to cover what is left; a fresh one never does after the first food", () => {
    const s: Structures = { breakfast: structures.breakfast, meal: [{ category: "starches", min: 1, max: 1, share: 100 }] };
    // need 12; a = 10 points in one lot (share 6, fits); 2 points left; b's lot is 10 points
    const keeping = get(planPurchase(ctx([food("a", { liked: true, purchaseLot: 500 }), food("b", { purchaseLot: 500 })], { structures: s, foodsPerSplit: 2 })), "starches");
    expect(keeping.proposed.map((p) => p.name)).toEqual(["a", "b"]);
    expect(keeping).toMatchObject({ bought: 20, surplus: 8 });
    const fresh = get(planPurchase(ctx([food("a", { liked: true, purchaseLot: 500 }), food("b", { purchaseLot: 500, fresh: true })], { structures: s, foodsPerSplit: 2 })), "starches");
    expect(fresh.proposed.map((p) => p.name)).toEqual(["a"]);
    expect(fresh).toMatchObject({ bought: 10, toBuy: 12, surplus: 0 });
    // the first food is always bought, even fresh
    const first = get(planPurchase(ctx([food("a", { purchaseLot: 500, fresh: true })], { structures: s })), "starches");
    expect(first.proposed.map((p) => p.name)).toEqual(["a"]);
  });
  it("stops at the number of foods of the setting", () => {
    const foods = ["a", "b", "c", "d", "e"].map((n) => food(n));
    for (const n of [2, 3, 4]) expect(get(planPurchase(ctx(foods, { foodsPerSplit: n })), "starches").proposed).toHaveLength(n);
  });
  it("says so when a category has no known food, and ignores foods without calories", () => {
    const r = planPurchase(ctx([food("eau", { category: "proteins", kcal: 0 })]));
    expect(get(r, "proteins")).toMatchObject({ unknown: true, proposed: [], toBuy: 9 });
    expect(get(r, "starches").unknown).toBe(true);
  });
});

// ---- Properties on random inputs (fixed seed) ----

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CATS = ["vegetables", "starches", "proteins", "fruits", "fats", "drinks", "supplements"] as const;
function randomCase(seed: number): PurchaseContext {
  const r = prng(seed);
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const foods: PurchaseFood[] = Array.from({ length: int(0, 20) }, (_, i) => {
    const unit = (["g", "ml", "piece"] as const)[int(0, 2)]!;
    return {
      name: r() < 0.08 ? `Aliment ${i - 1}` : `aliment ${i}`, category: CATS[int(0, 6)]!, unit,
      kcal: r() < 0.1 ? 0 : unit === "piece" ? int(20, 200) : int(5, 900), referenceQuantity: unit === "piece" ? 1 : 100,
      quantity: r() < 0.3 ? 0 : unit === "piece" ? int(1, 10) : int(5, 2000),
      ...(r() < 0.4 ? { purchaseLot: unit === "piece" ? int(1, 12) : int(1, 10) * 100 } : {}),
      ...(r() < 0.3 ? { liked: true } : {}),
      ...(r() < 0.3 ? { fresh: true } : {}),
      ...(r() < 0.2 ? { expiresOn: `2026-12-${String(int(15, 30)).padStart(2, "0")}` } : {}),
    };
  });
  return { foods, structures: DEFAULT_STRUCTURES, budgets: { breakfast: int(4, 12), lunch: int(8, 20), dinner: int(8, 20) }, remaining: { breakfast: int(0, 7), lunch: int(0, 7), dinner: int(0, 7) }, tolerance: int(0, 30), foodsPerSplit: int(2, 4), today: "2026-12-21", history: Object.fromEntries(foods.slice(0, 5).map((f) => [normName(f.name), int(0, 9)])) };
}

describe("planPurchase: properties", () => {
  const cases = Array.from({ length: 400 }, (_, i) => randomCase(7000 + i));
  const results = cases.map((c) => ({ c, r: planPurchase(c) }));
  it("is not vacuous", () => expect(results.filter((x) => x.r.some((c) => c.proposed.length)).length).toBeGreaterThan(100));
  it("never goes negative and accounts for surplus exactly", () => {
    for (const { r } of results)
      for (const c of r) {
        expect(c.need).toBeGreaterThan(0);
        expect(c.stock).toBeGreaterThanOrEqual(0);
        expect(c.toBuy).toBeGreaterThanOrEqual(0);
        expect(c.toBuy).toBeCloseTo(Math.max(0, c.need - c.stock), 1);
        expect(c.surplus).toBeGreaterThanOrEqual(0);
        expect(c.surplus).toBeCloseTo(Math.max(0, c.bought - c.toBuy), 1);
        if (c.toBuy === 0) expect(needed(c)).toEqual([]);
      }
  });
  it("proposes whole lots, whole pieces, distinct foods, at most the setting", () => {
    for (const { c, r } of results)
      for (const cat of r) {
        expect(cat.proposed.length).toBeLessThanOrEqual(c.foodsPerSplit);
        expect(new Set(cat.proposed.map((p) => p.name)).size).toBe(cat.proposed.length);
        for (const p of cat.proposed) {
          const f = c.foods.find((x) => x.name === p.name)!;
          expect(f.category).toBe(cat.category);
          expect(f.kcal).toBeGreaterThan(0);
          expect(p.quantity).toBeGreaterThan(0);
          if (f.purchaseLot) expect(Math.abs(p.quantity / f.purchaseLot - Math.round(p.quantity / f.purchaseLot))).toBeLessThan(1e-9);
          else expect(Number.isInteger(p.quantity)).toBe(true);
          expect(p.points).toBeCloseTo(pointsFor(f, p.quantity), 1);
        }
      }
  });
  it("covers the need, unless the rest is inside the tolerance or every lot left would overshoot", () => {
    for (const { c, r } of results)
      for (const cat of r) {
        if (!cat.proposed.length) continue;
        const usable = c.foods.filter((f) => f.category === cat.category && f.kcal > 0);
        if (new Set(usable.map((f) => normName(f.name))).size !== usable.length) continue; // same-name lines have their own tests
        const slots = Math.min(c.foodsPerSplit, usable.length);
        if (cat.proposed.length >= slots) continue; // went all the way
        if (cat.bought >= cat.toBuy - (cat.need * c.tolerance) / 100 - 0.02) continue; // the rest is inside the tolerance
        const left = cat.toBuy - cat.bought;
        const share = left / (slots - cat.proposed.length);
        for (const f of usable.filter((u) => !cat.proposed.some((p) => normName(p.name) === normName(u.name)))) {
          expect(f.fresh, "a food that keeps would have covered the rest").toBe(true);
          expect(pointsFor(f, lotQuantity(f, share))).toBeGreaterThan(left * (1 + c.tolerance / 100) - 0.05);
        }
      }
  });
  it("is deterministic and independent of the order of the foods", () => {
    for (const { c, r } of results) {
      expect(planPurchase(c)).toEqual(r);
      expect(planPurchase({ ...c, foods: [...c.foods].reverse() })).toEqual(r);
    }
  });
  it("defaults are usable", () => {
    expect(planPurchase(ctx([], { budgets: DEFAULT_SETTINGS.budgets, structures: DEFAULT_STRUCTURES, remaining: { breakfast: 1, lunch: 1, dinner: 1 } })).every((c) => c.unknown)).toBe(true);
  });
});

describe("variety: foods that keep, to vary", () => {
  const s: Structures = { breakfast: structures.breakfast, meal: [{ category: "starches", min: 1, max: 1, share: 100 }] };
  const one = (foods: PurchaseFood[], o: Partial<PurchaseContext> = {}) => get(planPurchase(ctx(foods, { structures: s, ...o })), "starches");

  it("suggests foods that keep when the stock covers the need but holds too few different foods", () => {
    const r = one([food("riz", { quantity: 100000 }), food("pâtes", { standardPortion: 80 }), food("quinoa", { purchaseLot: 500 }), food("pain", { fresh: true })]);
    expect(r).toMatchObject({ toBuy: 0, bought: 0, surplus: 0 });
    expect(r.proposed).toEqual([
      { name: "pâtes", unit: "g", quantity: 80, points: 1.6, diversity: true },
      { name: "quinoa", unit: "g", quantity: 500, points: 10, diversity: true },
    ]); // 3 foods in all with the one in stock; the fresh one is never suggested
  });
  it("counts what is proposed for the need, and leaves a category alone once it has enough foods", () => {
    const r = one([food("riz", { quantity: 100000 }), food("pâtes", { quantity: 50 }), food("quinoa", { quantity: 50 }), food("orge")]);
    expect(r.proposed).toEqual([]);
    const need = one([food("riz"), food("pâtes", { standardPortion: 80 }), food("quinoa", { standardPortion: 80 }), food("orge", { standardPortion: 80 })]);
    expect(need.proposed.filter((p) => !p.diversity).length).toBe(3);
    expect(need.proposed.some((p) => p.diversity)).toBe(false); // already 3 foods bought
  });
  it("treats a past-date food as missing, and never suggests a fresh food to vary", () => {
    const r = one([food("riz", { quantity: 100000 }), food("vieux", { quantity: 100, expiresOn: "2026-12-01", standardPortion: 80 }), food("pain", { fresh: true }), food("quinoa", { standardPortion: 80 })]);
    expect(r.proposed.map((p) => p.name)).toEqual(["quinoa", "vieux"]); // "vieux" is past its date: it counts for nothing, so it can be bought again
  });
});

describe("minimum in stock", () => {
  it("forces the food up to its minimum, in whole lots, and lets the others fill what is left", () => {
    const r = planPurchase(ctx([food("riz", { quantity: 20, minQuantity: 100 }), food("pain")]));
    const c = get(r, "starches"); // need 3 points, 0.4 in stock
    expect(c.proposed[0]).toMatchObject({ name: "riz", quantity: 80, minimum: true });
    expect(c.proposed.slice(1).map((p) => p.name)).toEqual(["pain"]);
    expect(c.bought).toBeGreaterThanOrEqual(c.toBuy);
    expect(get(planPurchase(ctx([food("riz", { minQuantity: 100, purchaseLot: 500 })])), "starches").proposed).toEqual([{ name: "riz", unit: "g", quantity: 500, points: 10, minimum: true }]);
  });
  it("is asked even when no meal needs the category, and past-date stock does not count", () => {
    const r = planPurchase(ctx([food("pomme", { category: "fruits", quantity: 500, minQuantity: 200, expiresOn: "2026-12-20" })]));
    expect(get(r, "fruits")).toMatchObject({ need: 0, toBuy: 0, proposed: [{ name: "pomme", quantity: 200, minimum: true }] });
    expect(planPurchase(ctx([food("pomme", { category: "fruits", quantity: 200, minQuantity: 200 })])).some((c) => c.category === "fruits")).toBe(false);
  });
});
