import { z } from "zod";
import { SLOTS, type Slot } from "./core";
import { KCAL_PER_POINT } from "./points";

/** Health data: points budgets belong to one person, never logged, never shown to the admin. */
export const budgetSchema = z.number().int().min(1).max(200);
/** Accepted gap around a meal's budget, in percent. */
export const toleranceSchema = z.number().min(0).max(50);
/** Foods the shopping split spreads one category over. */
export const foodsPerSplitSchema = z.number().int().min(2).max(4);

/** Kcal spent in a day (average or one given day), and the kcal taken off it so the day ends in a deficit. */
export const expenditureSchema = z.number().int().min(800).max(10000);
export const deficitSchema = z.number().int().min(0).max(2000);

export const budgetsSchema = z.strictObject({ breakfast: budgetSchema, lunch: budgetSchema, dinner: budgetSchema });
export type Budgets = z.infer<typeof budgetsSchema>;

export const settingsSchema = z.strictObject({
  budgets: budgetsSchema,
  tolerance: toleranceSchema,
  foodsPerSplit: foodsPerSplitSchema,
  /** Average daily expenditure: when given, the dinner is what is left of it, minus the deficit, after the day's other meals. */
  dailyExpenditure: expenditureSchema.optional(),
  /** Kcal taken off the day's expenditure; left out: 0. */
  deficit: deficitSchema.optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  budgets: { breakfast: 8, lunch: 12, dinner: 10 },
  tolerance: 10,
  foodsPerSplit: 3,
};

/** The daily total is shown, never typed. */
export function dailyBudget(budgets: Budgets): number {
  return SLOTS.reduce((sum, slot: Slot) => sum + budgets[slot], 0);
}

export const dailyKcal = (budgets: Budgets): number => dailyBudget(budgets) * KCAL_PER_POINT;

/** Lowest and highest points a meal may total for its slot. */
export function budgetRange(settings: Settings, slot: Slot, target: number = settings.budgets[slot]): { min: number; max: number } {
  const b = target;
  return { min: b * (1 - settings.tolerance / 100), max: b * (1 + settings.tolerance / 100) };
}

/**
 * Points left for the dinner: what the day's expenditure allows once the deficit is taken off, minus what the
 * earlier meals of the day weigh. At least 1 point, to one decimal.
 */
export function dinnerBudget(expenditure: number, deficit: number, eatenPoints: number): number {
  return Math.max(1, Math.round(((expenditure - deficit) / KCAL_PER_POINT - eatenPoints) * 10) / 10);
}
