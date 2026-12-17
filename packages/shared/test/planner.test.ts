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
