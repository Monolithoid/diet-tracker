import { describe, expect, it } from "vitest";
import { composeMeals, DEFAULT_STRUCTURES, normName, pointsFor, replaceIngredient, replacementOptions, type ComposeContext, type ComposerFood, type Composition, type Structure } from "../src";

const food = (name: string, category: ComposerFood["category"], o: Partial<ComposerFood> = {}): ComposerFood => ({
  name, category, unit: "g", kcal: 100, referenceQuantity: 100, standardPortion: 100, minPortion: 50, maxPortion: 200, quantity: 1000, ...o,
});
const only = (category: ComposerFood["category"], min = 1, max = 1): Structure => [{ category, min, max, share: 100 }];
const ctx = (foods: ComposerFood[], o: Partial<ComposeContext> = {}): ComposeContext => ({ foods, structure: only("proteins"), budget: 2, tolerance: 10, slot: "lunch", today: "2026-12-21", ...o });
const ok = (r: ReturnType<typeof composeMeals>): Composition[] => {
  if (!r.ok) throw new Error(`no proposal: ${r.reason}`);
  return r.proposals;
};
const names = (c: Composition) => c.items.map((i) => i.name);

describe("composeMeals: choosing foods", () => {
  it("eats what expires first, then fresh, then the rest", () => {
    const foods = [food("riz", "proteins"), food("poulet", "proteins", { fresh: true }), food("tofu", "proteins", { expiresOn: "2026-12-26" }), food("œuf", "proteins", { expiresOn: "2026-12-22" }), food("conserve", "proteins", { expiresOn: "2028-01-01" })];
    // a date within a week comes first (nearest first), then fresh; a far date is no reason to hurry
    expect(ok(composeMeals(ctx(foods))).map(names)).toEqual([["œuf"], ["tofu"], ["poulet"]]);
    expect(ok(composeMeals(ctx(foods.slice(0, 2).concat(foods[4]!)))).map(names)).toEqual([["poulet"], ["conserve"], ["riz"]]); // the best three per category are tried; "riz" stays a replacement
  });
  it("puts what was eaten recently after, within a tier, and liked first among equals", () => {
    const foods = [food("a", "proteins"), food("b", "proteins"), food("c", "proteins", { liked: true })];
    expect(ok(composeMeals(ctx(foods))).map(names)[0]).toEqual(["c"]);
    // never eaten comes first, then the oldest day, then the most recent
    expect(ok(composeMeals(ctx(foods, { lastUsed: { c: "2026-12-20", a: "2026-12-01" } }))).map(names)).toEqual([["b"], ["a"], ["c"]]);
    const r = ok(composeMeals(ctx(foods, { lastUsed: { b: "2026-12-20" } }))).map(names);
    expect(r[r.length - 1]).toEqual(["b"]);
  });
  it("leaves out expired foods (the day itself still counts), used-up ones, short stock and other slots", () => {
    const foods = [
      food("périmé", "proteins", { expiresOn: "2026-12-20" }),
      food("aujourd'hui", "proteins", { expiresOn: "2026-12-21" }),
      food("épuisé", "proteins", { quantity: 0 }),
      food("trop peu", "proteins", { quantity: 49 }),
      food("midi seulement", "proteins", { slots: ["lunch"] }),
      food("soir seulement", "proteins", { slots: ["dinner"] }),
    ];
    expect(ok(composeMeals(ctx(foods))).map(names).flat().sort()).toEqual(["aujourd'hui", "midi seulement"]);
  });
  it("uses between min and max foods of a category, and tries both with and without an optional one", () => {
    const foods = [food("a", "vegetables"), food("b", "vegetables"), food("c", "fats", { kcal: 900, standardPortion: 10, minPortion: 5, maxPortion: 15 })];
    const structure: Structure = [{ category: "vegetables", min: 1, max: 2, share: 80 }, { category: "fats", min: 0, max: 1, share: 20 }];
    const counts = new Set(ok(composeMeals(ctx(foods, { structure, budget: 3, tolerance: 40 }))).map((c) => c.items.length));
    expect([...counts].sort()).toEqual([1, 2, 3]);
  });
  it("says why when nothing can be proposed", () => {
    expect(composeMeals(ctx([food("pâtes", "starches")]))).toEqual({ ok: false, reason: "no_food", categories: ["proteins"] });
    expect(composeMeals(ctx([food("poulet", "proteins")], { budget: 50 }))).toEqual({ ok: false, reason: "no_balanced" });
    expect(composeMeals(ctx([], { structure: only("fruits", 0, 1) }))).toEqual({ ok: false, reason: "no_balanced" });
  });
});

describe("composeMeals: quantities", () => {
  const meal = (foods: ComposerFood[], budget: number, structure: Structure) => ok(composeMeals(ctx(foods, { structure, budget, tolerance: 5 })))[0]!;
  const two: Structure = [{ category: "fats", min: 1, max: 1, share: 50 }, { category: "proteins", min: 1, max: 1, share: 50 }];
  const fat = food("huile", "fats", { kcal: 900, standardPortion: 20, minPortion: 5, maxPortion: 30 }); // 20 g = 3.6 points
  const protein = food("poulet", "proteins", { kcal: 150, standardPortion: 150, minPortion: 100, maxPortion: 250 }); // 150 g = 4.5 points
  it("keeps standard portions when they already fit", () => {
    const m = meal([fat, protein], 8.1, two);
    expect(m.items.map((i) => i.quantity)).toEqual([150, 20]); // in the order of the categories: proteins, then fats
    expect(m.points).toBe(8.1);
  });
  it("reduces fats first and proteins last when the meal is too rich", () => {
    const m = meal([fat, protein], 6.5, two);
    const q = Object.fromEntries(m.items.map((i) => [i.name, i.quantity]));
    expect(q.poulet).toBe(150); // untouched
    expect(q.huile).toBeLessThan(20);
    expect(q.huile).toBeGreaterThanOrEqual(5);
    const lean = meal([fat, protein], 4, two); // fats at their minimum, then proteins give way
    const l = Object.fromEntries(lean.items.map((i) => [i.name, i.quantity]));
    expect(l.huile).toBe(5);
    expect(l.poulet).toBeLessThan(150);
    expect(l.poulet).toBeGreaterThanOrEqual(100);
  });
  it("raises quantities, up to the maximum portion, when the meal is too light", () => {
    const m = meal([fat, protein], 11, two);
    expect(m.items.every((i) => i.quantity <= (i.name === "huile" ? 30 : 250))).toBe(true);
    expect(m.points).toBeGreaterThan(10);
    expect(composeMeals(ctx([fat, protein], { structure: two, budget: 20, tolerance: 5 }))).toEqual({ ok: false, reason: "no_balanced" });
  });
  it("never takes more than the stock holds", () => {
    const small = { ...protein, quantity: 120 };
    const m = meal([fat, small], 8.1, two);
    expect(m.items.find((i) => i.name === "poulet")!.quantity).toBeLessThanOrEqual(120);
  });
  it("uses whole pieces", () => {
    const egg = food("œuf", "proteins", { unit: "piece", kcal: 70, referenceQuantity: 1, standardPortion: 2, minPortion: 1, maxPortion: 4, quantity: 6 }); // 1.4 points each
    const m = meal([egg], 4.2, only("proteins"));
    expect(m.items[0]!.quantity).toBe(3);
    expect(Number.isInteger(m.items[0]!.quantity)).toBe(true);
  });
  it("closes the gap left by pieces with grams", () => {
    const egg = food("œuf", "proteins", { unit: "piece", kcal: 70, referenceQuantity: 1, standardPortion: 2, minPortion: 1, maxPortion: 4, quantity: 6 });
    const rice = food("riz", "starches", { kcal: 350, standardPortion: 80, minPortion: 40, maxPortion: 150 });
    const s: Structure = [{ category: "proteins", min: 1, max: 1, share: 50 }, { category: "starches", min: 1, max: 1, share: 50 }];
    const m = ok(composeMeals(ctx([egg, rice], { structure: s, budget: 7.5, tolerance: 2 })))[0]!;
    expect(Math.abs(m.points - 7.5)).toBeLessThanOrEqual(0.15 + 0.01);
    expect(Number.isInteger(m.items.find((i) => i.name === "œuf")!.quantity)).toBe(true);
  });
});

describe("composeMeals: rounding and edge cases found in review", () => {
  const piece = (name: string) => food(name, "proteins", { unit: "piece", kcal: 50, referenceQuantity: 1, standardPortion: 2, minPortion: 1, maxPortion: 4, quantity: 10 }); // 1 point each
  it("splits a fractional gap between pieces of one category (2 + 3, not 3 + 3)", () => {
    const m = ok(composeMeals(ctx([piece("a"), piece("b")], { structure: only("proteins", 2, 2), budget: 5, tolerance: 5 })))[0]!;
    expect(m.items.map((i) => i.quantity).sort()).toEqual([2, 3]);
    expect(m.points).toBe(5);
  });
  it("never proposes a food at zero, even with a minimum portion of 0", () => {
    const oil = food("huile", "fats", { kcal: 900, standardPortion: 10, minPortion: 0, maxPortion: 20 });
    const s: Structure = [{ category: "proteins", min: 1, max: 1, share: 90 }, { category: "fats", min: 0, max: 1, share: 10 }];
    for (const budget of [1, 1.5, 2, 3]) {
      const r = composeMeals(ctx([food("poulet", "proteins"), oil], { structure: s, budget, tolerance: 10 }));
      if (r.ok) for (const p of r.proposals) for (const i of p.items) expect(i.quantity).toBeGreaterThanOrEqual(1);
    }
  });
  it("does not depend on the order when two lines have the same name", () => {
    const a = food("Riz", "proteins", { quantity: 300 });
    const b = food("riz", "proteins", { quantity: 900, expiresOn: "2026-12-30" });
    const r1 = composeMeals(ctx([a, b]));
    expect(composeMeals(ctx([b, a]))).toEqual(r1);
    expect(ok(r1)).toHaveLength(1); // one food, not two
  });
  it("ranks a nearby date before fresh, and a far date after it", () => {
    const foods = [food("a", "proteins", { expiresOn: "2026-12-28" }), food("b", "proteins", { expiresOn: "2026-12-29" })];
    expect(ok(composeMeals(ctx(foods))).map(names)).toEqual([["a"], ["b"]]);
  });
});

describe("replacing an ingredient", () => {
  const s: Structure = [{ category: "proteins", min: 1, max: 1, share: 50 }, { category: "vegetables", min: 1, max: 1, share: 50 }];
  const foods = [food("poulet", "proteins", { kcal: 150 }), food("tofu", "proteins", { kcal: 120 }), food("brocoli", "vegetables", { kcal: 34, standardPortion: 200, maxPortion: 300 }), food("riz", "starches")];
  const c = ctx(foods, { structure: s, budget: 5, tolerance: 30 });
  it("offers foods of the same category, in stock, and holds the budget", () => {
    const meal = ok(composeMeals(c)).find((m) => names(m).includes("poulet"))!;
    const opts = replacementOptions(c, meal, "poulet");
    expect(opts.map((o) => o.name)).toEqual(["tofu"]); // not riz (another category), not brocoli
    const swapped = replaceIngredient(c, meal, "Poulet", "TOFU")!;
    expect(names(swapped).sort()).toEqual(["brocoli", "tofu"]);
    const total = swapped.items.reduce((n, i) => n + pointsFor(foods.find((f) => f.name === i.name)!, i.quantity), 0);
    expect(total).toBeGreaterThanOrEqual(5 * 0.7 - 0.01);
    expect(total).toBeLessThanOrEqual(5 * 1.3 + 0.01);
  });
  it("refuses what does not fit", () => {
    const meal = ok(composeMeals(c))[0]!;
    expect(replaceIngredient(c, meal, "poulet", "riz")).toBeNull();
    expect(replaceIngredient(c, meal, "inconnu", "tofu")).toBeNull();
    expect(replacementOptions(c, meal, "inconnu")).toEqual([]);
  });
});

// ---- Properties on random inputs (fixed seed: a failure can be replayed) ----

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CATS = ["vegetables", "starches", "proteins", "fruits", "fats", "drinks", "supplements"] as const;

function randomCase(seed: number): ComposeContext {
  const r = prng(seed);
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const foods: ComposerFood[] = Array.from({ length: int(6, 30) }, (_, i) => {
    const unit = (["g", "ml", "piece"] as const)[int(0, 2)]!;
    const piece = unit === "piece";
    const standard = piece ? int(1, 3) : int(20, 250);
    const min = piece ? 1 : Math.max(1, Math.floor(standard / int(1, 3)));
    return {
      name: r() < 0.08 ? `Aliment ${i - 1}` : `aliment ${i}`, // sometimes the same name as the previous one, in another case
      category: CATS[int(0, 6)]!,
      unit,
      kcal: piece ? int(20, 200) : int(5, 900),
      referenceQuantity: piece ? 1 : 100,
      standardPortion: standard,
      minPortion: r() < 0.05 ? 0 : Math.min(min, standard),
      maxPortion: standard * int(1, 3),
      quantity: r() < 0.15 ? 0 : piece ? int(1, 10) : int(10, 1500),
      ...(r() < 0.3 ? { fresh: true } : {}),
      ...(r() < 0.25 ? { expiresOn: `2026-12-${String(int(15, 30)).padStart(2, "0")}` } : {}),
      ...(r() < 0.2 ? { slots: [(["breakfast", "lunch", "dinner"] as const)[int(0, 2)]!] } : {}),
      ...(r() < 0.3 ? { liked: true } : {}),
    };
  });
  return { foods, structure: r() < 0.5 ? DEFAULT_STRUCTURES.breakfast : DEFAULT_STRUCTURES.meal, budget: int(4, 20), tolerance: int(3, 20), slot: (["breakfast", "lunch", "dinner"] as const)[int(0, 2)]!, today: "2026-12-21", limit: 5 };
}

describe("composeMeals: properties", () => {
  const cases = Array.from({ length: 400 }, (_, i) => randomCase(1000 + i));
  const results = cases.map((c) => ({ c, r: composeMeals(c) }));

  it("is not vacuous: many random cases do give proposals", () => {
    expect(results.filter((x) => x.r.ok).length).toBeGreaterThan(40);
  });
  it("keeps every proposal inside the budget tolerance, the portion limits and the stock", () => {
    for (const { c, r } of results) {
      if (!r.ok) continue;
      const lo = c.budget * (1 - c.tolerance / 100) - 0.011;
      const hi = c.budget * (1 + c.tolerance / 100) + 0.011;
      for (const p of r.proposals) {
        const byName = new Map(c.foods.map((f) => [f.name, f]));
        const total = p.items.reduce((n, i) => n + pointsFor(byName.get(i.name)!, i.quantity), 0);
        expect(total, JSON.stringify(c)).toBeGreaterThanOrEqual(lo);
        expect(total, JSON.stringify(c)).toBeLessThanOrEqual(hi);
        expect(Math.abs(p.points - total)).toBeLessThan(0.011);
        expect(new Set(p.items.map((i) => i.name)).size).toBe(p.items.length);
        for (const i of p.items) {
          const f = byName.get(i.name)!;
          expect(i.quantity).toBeGreaterThanOrEqual(f.minPortion - 1e-9);
          expect(i.quantity).toBeLessThanOrEqual(f.maxPortion + 1e-9);
          expect(i.quantity).toBeLessThanOrEqual(f.quantity + 1e-9);
          expect(i.quantity).toBeGreaterThanOrEqual(1);
          if (f.unit === "piece") expect(Number.isInteger(i.quantity)).toBe(true);
          expect(f.expiresOn === undefined || f.expiresOn >= c.today).toBe(true);
          expect(f.slots === undefined || f.slots.includes(c.slot)).toBe(true);
        }
        for (const e of c.structure) {
          const n = p.items.filter((i) => i.category === e.category).length;
          expect(n).toBeGreaterThanOrEqual(e.min);
          expect(n).toBeLessThanOrEqual(e.max);
        }
        expect(p.items.every((i) => c.structure.some((e) => e.category === i.category))).toBe(true);
      }
    }
  });
  it("gives the same answer twice, and whatever the order of the foods", () => {
    for (const { c, r } of results) {
      expect(composeMeals(c)).toEqual(r);
      const reversed = { ...c, foods: [...c.foods].reverse() };
      expect(composeMeals(reversed)).toEqual(r);
    }
  });
  it("explains a refusal with a known reason", () => {
    for (const { r } of results) if (!r.ok) expect(["no_food", "no_balanced"]).toContain(r.reason);
  });
});
