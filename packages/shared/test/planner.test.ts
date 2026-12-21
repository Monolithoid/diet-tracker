import { describe, expect, it } from "vitest";
import { daysBetween, inRange, isDay, isPlanDay, isRangeValid, pointFromIndex, pointIndex, remainingMeals, slotForHour, type PlanRange } from "../src";

const WEEK: PlanRange = { start: { day: "2026-12-17", slot: "breakfast" }, end: { day: "2026-12-23", slot: "dinner" } };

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

describe("days of a range", () => {
  it("only accepts plausible plan days", () => {
    expect(isPlanDay("2026-12-17")).toBe(true);
    for (const d of ["2019-12-31", "2101-01-01", "9999-12-31", "2026-02-30"]) expect(isPlanDay(d), d).toBe(false);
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

describe("remainingMeals", () => {
  const now = { day: "2026-12-17", slot: "breakfast" as const };
  it("counts each slot of the range", () => {
    expect(remainingMeals(WEEK, now, new Set())).toEqual({ breakfast: 7, lunch: 7, dinner: 7 });
  });
  it("leaves out the past meals and the validated ones", () => {
    const eaten = new Set(["2026-12-18|lunch", "2026-12-30|dinner"]);
    expect(remainingMeals(WEEK, { day: "2026-12-17", slot: "dinner" }, eaten)).toEqual({ breakfast: 6, lunch: 5, dinner: 7 });
  });
  it("is empty once the range is over, and does not count meals before its start", () => {
    expect(remainingMeals(WEEK, { day: "2027-01-01", slot: "lunch" }, new Set())).toEqual({ breakfast: 0, lunch: 0, dinner: 0 });
    expect(remainingMeals(WEEK, { day: "2026-12-01", slot: "lunch" }, new Set())).toEqual({ breakfast: 7, lunch: 7, dinner: 7 });
  });
});
