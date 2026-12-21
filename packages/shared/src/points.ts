import { z } from "zod";
import { SLOTS, UNITS, type Unit } from "./core";

/** One point is worth 50 kcal, everywhere in the application. */
export const KCAL_PER_POINT = 50;

/** Food categories a meal structure is built from. */
export const CATEGORIES = ["vegetables", "starches", "proteins", "fruits", "fats", "drinks", "supplements"] as const;
export type Category = (typeof CATEGORIES)[number];

/** French labels shown on the site. */
export const CATEGORY_LABELS: Record<Category, string> = {
  vegetables: "légumes",
  starches: "féculents",
  proteins: "protéines",
  fruits: "fruits",
  fats: "matières grasses",
  drinks: "boissons",
  supplements: "compléments",
};

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u, "ne doit pas contenir de retour à la ligne ni de caractère de contrôle");

/**
 * What the user tells once about a food: its category, its calories for a reference quantity
 * (in the food's own unit) and its portion limits for one meal. The purchase lot only matters
 * for shopping; the standard portion never does.
 */
export const foodSchema = z
  .strictObject({
    name: text(80),
    category: z.enum(CATEGORIES),
    unit: z.enum(UNITS),
    /** Quantity the calories are given for, e.g. 100 (g) or 1 (piece). */
    referenceQuantity: z.number().min(0.001).max(100000),
    kcal: z.number().min(0).max(100000),
    standardPortion: z.number().min(0.001).max(100000),
    minPortion: z.number().min(0.001).max(100000),
    maxPortion: z.number().min(0.001).max(100000),
    /** Compatible meal slots; left out: all of them. */
    slots: z.array(z.enum(SLOTS)).min(1).max(SLOTS.length).refine((a) => new Set(a).size === a.length, "moment en double").optional(),
    /** Shopping lot: purchases are multiples of it, in the food's unit. */
    purchaseLot: z.number().min(0.001).max(100000).optional(),
    liked: z.boolean().optional(),
  })
  .refine((f) => f.minPortion <= f.standardPortion && f.standardPortion <= f.maxPortion, {
    message: "la portion doit vérifier minimale ≤ standard ≤ maximale",
    path: ["standardPortion"],
  });
export type Food = z.infer<typeof foodSchema>;

/** Calories and reference only: all that points need. */
export type PointsSource = Pick<Food, "kcal" | "referenceQuantity">;

/** Points of `quantity` of a food (same unit as the food). Not rounded: callers round for display. */
export function pointsFor(food: PointsSource, quantity: number): number {
  return (food.kcal / food.referenceQuantity) * quantity / KCAL_PER_POINT;
}

/** Quantity of a food worth `points` (inverse of `pointsFor`); 0 for a food without calories. */
export function quantityFor(food: PointsSource, points: number): number {
  return food.kcal === 0 ? 0 : (points * KCAL_PER_POINT * food.referenceQuantity) / food.kcal;
}

export type { Unit };
