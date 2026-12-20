import { describe, expect, it } from "vitest";
import { daysBetween, isDay, missingFor, MAX_CANDIDATES, slotForHour, suggest, type PlannerMeal, type PlannerStockItem } from "../src";

const meal = (name: string, ings: [string, number, "g" | "ml" | "piece"][], slots: ("breakfast" | "lunch" | "dinner")[] = ["lunch", "dinner"]): PlannerMeal => ({
  id: `id-${name}`,
  name,
  slots,
  ingredients: ings.map(([n, quantity, unit]) => ({ name: n, quantity, unit })),
});
const stock: PlannerStockItem[] = [
  { name: "riz", quantity: 500, unit: "g" },
  { name: "Œuf", quantity: 4, unit: "piece" },
  { name: "lait", quantity: 1000, unit: "ml" },
];
const names = (r: ReturnType<typeof suggest>) => r.map((c) => c.meal.name);

describe("slot and days", () => {
  it("is breakfast before 10:00, lunch until 15:00, dinner after", () => {
    expect([0, 6, 9].map(slotForHour)).toEqual(["breakfast", "breakfast", "breakfast"]);
    expect([10, 11, 14].map(slotForHour)).toEqual(["lunch", "lunch", "lunch"]);
    expect([15, 18, 23].map(slotForHour)).toEqual(["dinner", "dinner", "dinner"]);
  });
  it("knows real days only", () => {
    expect(isDay("2026-12-16")).toBe(true);
    for (const bad of ["2026-02-30", "2026-13-01", "2026-1-1", "hier", "2026-12-16T10:00", ""]) expect(isDay(bad), bad).toBe(false);
    expect(isDay("2028-02-29")).toBe(true);
    expect(isDay("2027-02-29")).toBe(false);
  });
  it("counts days across months, years and clock changes", () => {
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(daysBetween("2026-12-16", "2026-12-15")).toBe(-1);
  });
});

describe("missingFor", () => {
  it("is empty when the stock covers the meal, exactly or with more", () => {
    expect(missingFor(meal("a", [["riz", 500, "g"], ["œuf", 2, "piece"]]), stock)).toEqual([]);
  });
  it("tells absent, short and other-unit apart, matching names like the format does", () => {
    const m = meal("a", [["RIZ", 800, "g"], ["sel", 1, "g"], ["lait", 2, "piece"], ["œuf", 4, "piece"]]);
    expect(missingFor(m, stock)).toEqual([
      { name: "RIZ", quantity: 300, unit: "g", kind: "short" },
      { name: "sel", quantity: 1, unit: "g", kind: "absent" },
      { name: "lait", quantity: 2, unit: "piece", kind: "unit", stockUnit: "ml" },
    ]);
  });
  it("keeps decimals clean", () => {
    const s: PlannerStockItem[] = [{ name: "sucre", quantity: 0.1, unit: "g" }];
    expect(missingFor(meal("a", [["sucre", 0.3, "g"]]), s)[0]!.quantity).toBe(0.2);
  });
});

describe("suggest", () => {
  const base = { stock, slot: "lunch" as const, day: "2026-12-16", lastDone: {} };

  it("keeps the meals of the slot only", () => {
    const meals = [meal("midi", [["riz", 1, "g"]], ["lunch"]), meal("soir", [["riz", 1, "g"]], ["dinner"])];
    expect(names(suggest({ ...base, meals }))).toEqual(["midi"]);
    expect(names(suggest({ ...base, meals, slot: "dinner" }))).toEqual(["soir"]);
    expect(suggest({ ...base, meals: [] })).toEqual([]);
  });

  it("puts feasible meals first, then the ones missing the least", () => {
    const meals = [
      meal("c-lacks-two", [["sel", 1, "g"], ["poivre", 1, "g"]]),
      meal("b-lacks-one", [["sel", 1, "g"]]),
      meal("a-ok", [["riz", 100, "g"]]),
    ];
    expect(names(suggest({ ...base, meals }))).toEqual(["a-ok", "b-lacks-one", "c-lacks-two"]);
  });

  it("never forbids: with nothing feasible it still proposes, with what is missing", () => {
    const [first] = suggest({ ...base, meals: [meal("x", [["truffe", 1, "g"]])] });
    expect(first!.feasible).toBe(false);
    expect(first!.missing).toEqual([{ name: "truffe", quantity: 1, unit: "g", kind: "absent" }]);
  });

  it("sends a meal done less than 3 days ago behind the others, but not out", () => {
    const meals = [meal("a-recent", [["riz", 100, "g"]]), meal("b-old", [["riz", 100, "g"]]), meal("c-never", [["riz", 100, "g"]])];
    const lastDone = { "a-recent": "2026-12-14", "b-old": "2026-12-13" }; // 2 days ago, 3 days ago
    const r = suggest({ ...base, meals, lastDone });
    expect(names(r)).toEqual(["c-never", "b-old", "a-recent"]); // never done, then least recent
    expect(r.map((c) => c.recent)).toEqual([false, false, true]);
  });

  it("applies the 3 days rule at the boundary", () => {
    const m = [meal("a", [["riz", 1, "g"]])];
    const recent = (done: string) => suggest({ ...base, meals: m, lastDone: { a: done } })[0]!.recent;
    expect(recent("2026-12-16")).toBe(true); // today
    expect(recent("2026-12-14")).toBe(true); // 2 days
    expect(recent("2026-12-13")).toBe(false); // 3 days
    expect(recent("2026-12-20")).toBe(false); // a date in the future (clock or timezone): not "recent"
  });

  it("prefers a recent feasible meal to a fresh one that cannot be cooked", () => {
    const meals = [meal("fresh-but-missing", [["sel", 1, "g"]]), meal("recent-ok", [["riz", 1, "g"]])];
    expect(names(suggest({ ...base, meals, lastDone: { "recent-ok": "2026-12-15" } }))).toEqual(["recent-ok", "fresh-but-missing"]);
  });

  it("matches the journal on the normalised name", () => {
    const m = [meal("Riz  Sauté", [["riz", 1, "g"]])];
    expect(suggest({ ...base, meals: m, lastDone: { "riz sauté": "2026-12-16" } })[0]!.recent).toBe(true);
  });

  it("is not fooled by meals named like Object properties", () => {
    const meals = ["constructor", "__proto__", "toString"].map((n) => meal(n, [["riz", 1, "g"]]));
    expect(suggest({ ...base, meals }).map((c) => [c.lastDone, c.recent])).toEqual([[null, false], [null, false], [null, false]]);
  });

  it("puts a liked meal first among equals, but never above a meal that can be cooked", () => {
    const liked = { ...meal("b-liked", [["riz", 1, "g"]]), liked: true };
    expect(names(suggest({ ...base, meals: [meal("a", [["riz", 1, "g"]]), liked] }))).toEqual(["b-liked", "a"]);
    const missing = { ...meal("c-liked-but-missing", [["sel", 1, "g"]]), liked: true };
    expect(names(suggest({ ...base, meals: [missing, meal("z", [["riz", 1, "g"]])] }))).toEqual(["z", "c-liked-but-missing"]);
    const recent = { ...meal("d-liked-recent", [["riz", 1, "g"]]), liked: true };
    expect(names(suggest({ ...base, meals: [recent, meal("e", [["riz", 1, "g"]])], lastDone: { "d-liked-recent": "2026-12-16" } }))).toEqual(["e", "d-liked-recent"]); // rotation still applies
  });

  it("is deterministic: same input, same order, whatever the input order", () => {
    const meals = ["b", "a", "d", "c"].map((n) => meal(n, [["riz", 1, "g"]]));
    const one = names(suggest({ ...base, meals }));
    expect(one).toEqual(["a", "b", "c", "d"]);
    expect(names(suggest({ ...base, meals: [...meals].reverse() }))).toEqual(one);
  });

  it("puts the meal the person picked first and leaves the others in order", () => {
    const meals = ["a", "b", "c", "d"].map((n) => meal(n, [["riz", 1, "g"]]));
    expect(names(suggest({ ...base, meals, pick: "id-c" }))).toEqual(["c", "a", "b", "d"]);
    expect(names(suggest({ ...base, meals, pick: "id-a" }))).toEqual(["a", "b", "c", "d"]);
    expect(names(suggest({ ...base, meals, pick: "nobody" }))).toEqual(["a", "b", "c", "d"]);
    const other = [meal("x", [["riz", 1, "g"]], ["dinner"]), ...meals];
    expect(names(suggest({ ...base, meals: other, pick: "id-x" }))).toEqual(["a", "b", "c", "d"]); // not in this slot: ignored
  });

  it("keeps a picked meal even when it ranks beyond the bounded list", () => {
    const meals = Array.from({ length: 80 }, (_, i) => meal(`m${String(i).padStart(2, "0")}`, [["riz", 1, "g"]]));
    const r = suggest({ ...base, meals, pick: "id-m70" });
    expect([r[0]!.meal.name, r.length]).toEqual(["m70", MAX_CANDIDATES]);
  });

  it("proposes breakfasts for the breakfast slot only", () => {
    const meals = [meal("flocons", [["riz", 1, "g"]], ["breakfast"]), meal("omelette", [["riz", 1, "g"]], ["lunch", "dinner"])];
    expect(names(suggest({ ...base, meals, slot: "breakfast" }))).toEqual(["flocons"]);
    expect(names(suggest({ ...base, meals, slot: "lunch" }))).toEqual(["omelette"]);
  });

  it("counts a used-up article (quantity 0) as a shortage of the whole need", () => {
    const s: PlannerStockItem[] = [{ name: "riz", quantity: 0, unit: "g" }];
    expect(missingFor(meal("a", [["riz", 80, "g"]]), s)).toEqual([{ name: "riz", quantity: 80, unit: "g", kind: "short" }]);
  });

  it("returns a bounded list", () => {
    const meals = Array.from({ length: 80 }, (_, i) => meal(`m${String(i).padStart(2, "0")}`, [["riz", 1, "g"]]));
    expect(suggest({ ...base, meals })).toHaveLength(MAX_CANDIDATES);
  });
});

import { addDays, consume, generatePlan, ingredientNeeds, inRange, isPlanDay, isRangeValid, pointFromIndex, pointIndex, shoppingList, type PlanRange } from "../src";

const WEEK: PlanRange = { start: { day: "2026-12-17", slot: "breakfast" }, end: { day: "2026-12-23", slot: "dinner" } };

describe("days", () => {
  it("adds days across months, years and leap days", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-17", 0)).toBe("2026-12-17");
  });
  it("only accepts plausible plan days", () => {
    expect(isPlanDay("2026-12-17")).toBe(true);
    for (const d of ["2019-12-31", "2101-01-01", "9999-12-31", "2026-02-30"]) expect(isPlanDay(d), d).toBe(false);
  });
});

describe("consume", () => {
  it("takes the ingredients out, floors at 0, keeps the line and leaves other units alone", () => {
    const s: PlannerStockItem[] = [{ name: "riz", quantity: 50, unit: "g" }, { name: "lait", quantity: 100, unit: "ml" }, { name: "œuf", quantity: 4, unit: "piece" }];
    const out = consume(s, meal("a", [["RIZ", 80, "g"], ["lait", 1, "piece"], ["œuf", 1, "piece"]]));
    expect(out.map((x) => [x.name, x.quantity])).toEqual([["riz", 0], ["lait", 100], ["œuf", 3]]);
    expect(s[0]!.quantity).toBe(50); // the input is not changed
  });
});

describe("the range of meals", () => {
  it("numbers meals in time order, across days, months and years", () => {
    const dinner = { day: "2026-12-31", slot: "dinner" as const };
    const next = pointFromIndex(pointIndex(dinner) + 1);
    expect(next).toEqual({ day: "2027-01-01", slot: "breakfast" });
    expect(pointFromIndex(pointIndex({ day: "2026-12-17", slot: "lunch" }))).toEqual({ day: "2026-12-17", slot: "lunch" });
    expect(pointIndex({ day: "2026-12-17", slot: "dinner" }) - pointIndex({ day: "2026-12-17", slot: "breakfast" })).toBe(2);
  });
  it("accepts one meal up to a sliding week, no more, never backwards", () => {
    const r = (a: [string, "breakfast" | "lunch" | "dinner"], b: [string, "breakfast" | "lunch" | "dinner"]): PlanRange => ({ start: { day: a[0], slot: a[1] }, end: { day: b[0], slot: b[1] } });
    expect(isRangeValid(r(["2026-12-17", "lunch"], ["2026-12-17", "lunch"]))).toBe(true); // a single meal
    expect(isRangeValid(WEEK)).toBe(true); // 21 meals
    expect(isRangeValid(r(["2026-12-17", "lunch"], ["2026-12-24", "breakfast"]))).toBe(true); // 21 meals, starting at lunch
    expect(isRangeValid(r(["2026-12-17", "lunch"], ["2026-12-24", "lunch"]))).toBe(false); // 22 meals
    expect(isRangeValid(r(["2026-12-17", "dinner"], ["2026-12-17", "lunch"]))).toBe(false); // backwards
  });
  it("tells which meals are inside", () => {
    const r: PlanRange = { start: { day: "2026-12-17", slot: "lunch" }, end: { day: "2026-12-18", slot: "lunch" } };
    expect([["2026-12-17", "breakfast"], ["2026-12-17", "lunch"], ["2026-12-18", "lunch"], ["2026-12-18", "dinner"]].map(([d, s]) => inRange(r, { day: d!, slot: s as "lunch" }))).toEqual([false, true, true, false]);
  });
});

describe("generatePlan", () => {
  const meals = [
    meal("flocons", [["flocons", 50, "g"]], ["breakfast"]),
    meal("riz", [["riz", 80, "g"]], ["lunch", "dinner"]),
    meal("pates", [["pâtes", 90, "g"]], ["lunch", "dinner"]),
    meal("soupe", [["bouillon", 200, "ml"]], ["dinner"]),
  ];
  const full: PlannerStockItem[] = [{ name: "flocons", quantity: 1000, unit: "g" }, { name: "riz", quantity: 1000, unit: "g" }, { name: "pâtes", quantity: 1000, unit: "g" }, { name: "bouillon", quantity: 2000, unit: "ml" }];
  const plan = (o: Partial<Parameters<typeof generatePlan>[0]> = {}) => generatePlan({ meals, stock: full, range: WEEK, lastDone: {}, ...o });

  it("fills 7 days, three slots, only with meals of the slot, in time order", () => {
    const p = plan();
    expect(p).toHaveLength(21);
    expect(p[0]).toMatchObject({ day: "2026-12-17", slot: "breakfast" });
    expect(p.at(-1)).toMatchObject({ day: "2026-12-23", slot: "dinner" });
    const byId = new Map(meals.map((m) => [m.id, m]));
    for (const e of p) expect(byId.get(e.mealId)!.slots).toContain(e.slot);
  });

  it("plans exactly the meals between the first and the last one the person chose", () => {
    const p = plan({ range: { start: { day: "2026-12-19", slot: "lunch" }, end: { day: "2026-12-21", slot: "breakfast" } } });
    expect(p.map((e) => `${e.day} ${e.slot}`)).toEqual(["2026-12-19 lunch", "2026-12-19 dinner", "2026-12-20 breakfast", "2026-12-20 lunch", "2026-12-20 dinner", "2026-12-21 breakfast"]);
  });

  it("never plans a meal of a day that is already over", () => {
    const p = plan({ notBefore: "2026-12-19" });
    expect(p[0]).toMatchObject({ day: "2026-12-19", slot: "breakfast" });
    expect(p).toHaveLength(15); // the 19th..23rd
  });

  it("can start far from today (a trip, shopping in advance) and a single meal is fine", () => {
    const far = plan({ range: { start: { day: "2027-02-10", slot: "dinner" }, end: { day: "2027-02-10", slot: "dinner" } } });
    expect(far).toHaveLength(1);
    expect(far[0]).toMatchObject({ day: "2027-02-10", slot: "dinner" });
    expect(plan({ range: { start: { day: "2026-12-30", slot: "dinner" }, end: { day: "2027-01-01", slot: "lunch" } } }).map((e) => e.day)).toEqual(["2026-12-30", "2026-12-31", "2026-12-31", "2026-12-31", "2027-01-01", "2027-01-01"]);
  });

  it("is deterministic", () => {
    expect(plan()).toEqual(plan({ meals: [...meals].reverse() }));
  });

  it("spreads the meals: never the same one for lunch and dinner of a day, and a different one for each slot in a row", () => {
    const p = plan();
    for (let d = 0; d < 7; d++) {
      const day = addDays("2026-12-17", d);
      const at = (slot: string) => p.find((e) => e.day === day && e.slot === slot)!.mealId;
      expect(at("lunch"), day).not.toBe(at("dinner"));
    }
    const first3 = p.filter((e) => e.slot === "dinner").slice(0, 3).map((e) => e.mealId);
    expect(new Set(first3).size).toBe(3); // three dinners, three different meals (the 3-day rule)
  });

  it("puts what can be cooked first, even if it means repeating it; the person may pick another meal themselves", () => {
    const three = [meal("pates", [["pâtes", 90, "g"]], ["lunch", "dinner"]), meal("soupe", [["bouillon", 200, "ml"]], ["lunch", "dinner"]), meal("salade", [["salade", 100, "g"]], ["lunch", "dinner"])];
    const p = generatePlan({ meals: three, stock: [{ name: "pâtes", quantity: 300, unit: "g" }], range: WEEK, lastDone: {} }).filter((e) => e.slot !== "breakfast");
    expect(p.slice(0, 3).map((e) => e.mealId)).toEqual(["id-pates", "id-pates", "id-pates"]); // 3 x 90 g fit in 300 g
    expect(p[3]!.mealId).not.toBe("id-pates"); // the stock is spent: the others come, spread by the rotation
  });

  it("still plans with an empty stock (nothing is forbidden)", () => {
    expect(plan({ stock: [] })).toHaveLength(21);
  });

  it("uses the stock first: a meal that cannot be cooked comes after the ones that can", () => {
    const only: PlannerStockItem[] = [{ name: "pâtes", quantity: 90, unit: "g" }];
    const first = plan({ stock: only }).find((e) => e.slot === "lunch" && e.day === "2026-12-17");
    expect(first!.mealId).toBe("id-pates");
  });

  it("leaves settled slots alone and plans around a meal done recently", () => {
    const p = plan({ fixed: [{ day: "2026-12-17", slot: "breakfast" }, { day: "2026-12-17", slot: "lunch" }], lastDone: { riz: "2026-12-17" } });
    expect(p).toHaveLength(19);
    expect(p.some((e) => e.day === "2026-12-17" && (e.slot === "breakfast" || e.slot === "lunch"))).toBe(false);
    expect(p.find((e) => e.day === "2026-12-17" && e.slot === "dinner")!.mealId).not.toBe("id-riz"); // done today
  });

  it("skips a slot for which there is no meal", () => {
    expect(plan({ meals: [meal("riz", [["riz", 80, "g"]], ["lunch"])] })).toHaveLength(7);
  });
});

describe("shoppingList", () => {
  const stock: PlannerStockItem[] = [{ name: "riz", quantity: 100, unit: "g" }, { name: "lait", quantity: 1000, unit: "ml" }, { name: "œuf", quantity: 0, unit: "piece" }];
  it("is the sum of the meals minus the stock, only what is short, sorted", () => {
    const list = shoppingList([meal("a", [["riz", 80, "g"], ["œuf", 2, "piece"], ["sel", 1, "g"]]), meal("b", [["Riz", 80, "g"], ["lait", 300, "ml"], ["œuf", 1, "piece"]])], stock);
    expect(list).toMatchObject([
      { name: "œuf", quantity: 3, unit: "piece" },
      { name: "riz", quantity: 60, unit: "g" },
      { name: "sel", quantity: 1, unit: "g" },
    ]);
  });
  it("does not count a stock in another unit, and keeps decimals clean", () => {
    expect(shoppingList([meal("a", [["lait", 2, "piece"]])], stock)).toMatchObject([{ name: "lait", quantity: 2, unit: "piece" }]);
    expect(shoppingList([meal("a", [["sucre", 0.1, "g"]]), meal("b", [["sucre", 0.2, "g"]])], [])).toMatchObject([{ name: "sucre", quantity: 0.3, unit: "g" }]);
  });
  it("is empty when everything is in stock", () => {
    expect(shoppingList([meal("a", [["riz", 100, "g"]])], stock)).toMatchObject([]);
    expect(shoppingList([], stock)).toMatchObject([]);
  });
});

describe("fresh first", () => {
  const meals = [meal("a", [["poisson", 100, "g"]]), meal("b", [["salade", 100, "g"]])];
  const stock = [
    { name: "poisson", quantity: 500, unit: "g" as const },
    { name: "salade", quantity: 100, unit: "g" as const, fresh: true },
  ];

  it("proposes the meal that uses fresh stock first, before the liked one", () => {
    const [first] = suggest({ meals: [{ ...meals[0]!, liked: true }, meals[1]!], stock, slot: "lunch", day: "2026-01-10", lastDone: {} });
    expect(first!.meal.id).toBe("id-b");
    expect(first!.fresh).toEqual(["salade"]);
  });

  it("stops counting an article once the plan has used it up", () => {
    const range: PlanRange = { start: { day: "2026-01-10", slot: "lunch" }, end: { day: "2026-01-10", slot: "dinner" } };
    expect(generatePlan({ meals, stock, range, lastDone: {} }).map((d) => d.mealId)).toEqual(["id-b", "id-a"]);
  });
});

describe("ingredientNeeds", () => {
  it("shows what the stock takes off, and what another unit leaves out", () => {
    const needs = ingredientNeeds(
      [meal("a", [["riz", 100, "g"], ["lait", 200, "ml"], ["œuf", 2, "piece"]])],
      [
        { name: "riz", quantity: 40, unit: "g" },
        { name: "lait", quantity: 1, unit: "piece" },
        { name: "œuf", quantity: 6, unit: "piece" },
      ],
    );
    expect(needs).toEqual([
      { name: "lait", unit: "ml", needed: 200, fromStock: 0, quantity: 200, stockUnit: "piece" },
      { name: "œuf", unit: "piece", needed: 2, fromStock: 2, quantity: 0 },
      { name: "riz", unit: "g", needed: 100, fromStock: 40, quantity: 60 },
    ]);
  });
});
