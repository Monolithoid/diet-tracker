import { describe, expect, it } from "vitest";
import {
  budgetRange, CATEGORIES, deficitShare, dinnerBudget, mealBudget, DEFAULT_SETTINGS, DEFAULT_STRUCTURES, dailyBudget, foodSchema, KCAL_PER_POINT, pointsFor, quantityFor,
  settingsSchema, structuresSchema, structureSchema,
} from "../src";

const rice = { name: "riz", category: "starches", unit: "g", referenceQuantity: 100, kcal: 350, standardPortion: 80, minPortion: 40, maxPortion: 120 };

describe("points", () => {
  it("is 50 kcal per point", () => expect(KCAL_PER_POINT).toBe(50));
  it("computes points from the reference quantity", () => {
    expect(pointsFor(rice, 100)).toBe(7);
    expect(pointsFor(rice, 50)).toBe(3.5);
    expect(pointsFor({ kcal: 70, referenceQuantity: 1 }, 2)).toBe(2.8);
    expect(pointsFor(rice, 0)).toBe(0);
  });
  it("inverts pointsFor", () => {
    for (const q of [10, 80, 123.5]) expect(quantityFor(rice, pointsFor(rice, q))).toBeCloseTo(q, 9);
    expect(quantityFor({ kcal: 0, referenceQuantity: 100 }, 5)).toBe(0);
  });
});

describe("food sheet", () => {
  it("accepts a complete sheet and optional fields", () => {
    expect(foodSchema.safeParse(rice).success).toBe(true);
    expect(foodSchema.safeParse({ ...rice, slots: ["lunch"], purchaseLot: 500, liked: true }).success).toBe(true);
  });
  it("refuses bad categories, units, portions and unknown fields", () => {
    expect(foodSchema.safeParse({ ...rice, category: "sweets" }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, unit: "kg" }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, minPortion: 90 }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, maxPortion: 60 }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, slots: ["lunch", "lunch"] }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, extra: 1 }).success).toBe(false);
    expect(foodSchema.safeParse({ ...rice, name: "a\nb" }).success).toBe(false);
  });
});

describe("structures", () => {
  it("has defaults whose shares add up to 100 and use known categories", () => {
    expect(structuresSchema.safeParse(DEFAULT_STRUCTURES).success).toBe(true);
    for (const s of Object.values(DEFAULT_STRUCTURES)) {
      expect(s.reduce((n, e) => n + e.share, 0)).toBe(100);
      for (const e of s) expect(CATEGORIES).toContain(e.category);
    }
  });
  it("refuses shares not adding to 100, duplicates and min above max", () => {
    const [a, b] = DEFAULT_STRUCTURES.meal;
    expect(structureSchema.safeParse([{ ...a, share: 50 }, { ...b, share: 40 }]).success).toBe(false);
    expect(structureSchema.safeParse([{ ...a, share: 50 }, { ...a, share: 50 }]).success).toBe(false);
    expect(structureSchema.safeParse([{ ...a, min: 3, max: 2, share: 100 }]).success).toBe(false);
    expect(structureSchema.safeParse([{ ...a, share: 100 }]).success).toBe(true);
  });
});

describe("settings", () => {
  it("has valid defaults and a daily total that is computed", () => {
    expect(settingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    expect(dailyBudget(DEFAULT_SETTINGS.budgets)).toBe(30);
  });
  it("limits foods per split to 2-4 and refuses odd values", () => {
    for (const n of [2, 3, 4]) expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, foodsPerSplit: n }).success).toBe(true);
    for (const n of [1, 5, 2.5]) expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, foodsPerSplit: n }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, tolerance: -1 }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, budgets: { breakfast: 0, lunch: 1, dinner: 1 } }).success).toBe(false);
  });
  it("derives the tolerance range", () => {
    const r = budgetRange(DEFAULT_SETTINGS, "lunch");
    expect(r.min).toBeCloseTo(10.8, 9);
    expect(r.max).toBeCloseTo(13.2, 9);
  });
});

describe("dinnerBudget", () => {
  it("is what the day allows after the deficit, minus the earlier meals, one point at least", () => {
    expect(dinnerBudget(2300, 300, 20)).toBe(20);
    expect(dinnerBudget(2300, 0, 20.34)).toBe(25.7);
    expect(dinnerBudget(1000, 900, 30)).toBe(1);
  });
});

describe("deficit share", () => {
  it("takes an equal part off each meal", () => {
    const s = { ...DEFAULT_SETTINGS, deficit: 600 }; // 12 points
    expect(deficitShare(s)).toBe(4);
    expect([mealBudget(s, "breakfast"), mealBudget(s, "lunch"), mealBudget(s, "dinner")]).toEqual([4, 8, 6]);
    expect(deficitShare(DEFAULT_SETTINGS)).toBe(0);
    expect(mealBudget({ ...DEFAULT_SETTINGS, deficit: 2000 }, "breakfast")).toBe(1);
    expect(budgetRange(s, "lunch").max).toBeCloseTo(8.8);
  });
});
