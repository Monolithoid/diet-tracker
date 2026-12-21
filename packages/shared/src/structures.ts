import { z } from "zod";
import { CATEGORIES, type Category } from "./points";

/** One category in a meal structure: how many foods, and its share of the meal budget. */
export const structureEntrySchema = z
  .strictObject({
    category: z.enum(CATEGORIES),
    min: z.number().int().min(0).max(6),
    max: z.number().int().min(1).max(6),
    /** Share of the meal's points, in percent. Used by shopping. */
    share: z.number().min(0).max(100),
  })
  .refine((e) => e.min <= e.max, { message: "le minimum dépasse le maximum", path: ["min"] });
export type StructureEntry = z.infer<typeof structureEntrySchema>;

/** Shares must add up to 100, within rounding of two decimals. */
export const SHARE_TOTAL = 100;

export const structureSchema = z
  .array(structureEntrySchema)
  .min(1)
  .max(CATEGORIES.length)
  .refine((a) => new Set(a.map((e) => e.category)).size === a.length, "catégorie en double")
  .refine((a) => Math.abs(a.reduce((s, e) => s + e.share, 0) - SHARE_TOTAL) < 0.005, `la somme des parts doit faire ${SHARE_TOTAL} %`);
export type Structure = z.infer<typeof structureSchema>;

/** Breakfast has its own structure; lunch and dinner share one (their budgets differ). */
export const STRUCTURE_KEYS = ["breakfast", "meal"] as const;
export type StructureKey = (typeof STRUCTURE_KEYS)[number];

export const structuresSchema = z.strictObject({ breakfast: structureSchema, meal: structureSchema });
export type Structures = z.infer<typeof structuresSchema>;

const e = (category: Category, min: number, max: number, share: number): StructureEntry => ({ category, min, max, share });

/** Starting values, to be tuned with use (vegetables weigh little in calories: low share). */
export const DEFAULT_STRUCTURES: Structures = {
  breakfast: [e("starches", 1, 1, 35), e("proteins", 1, 1, 25), e("fruits", 1, 1, 25), e("fats", 0, 1, 5), e("drinks", 1, 1, 10)],
  meal: [e("vegetables", 1, 2, 10), e("starches", 1, 1, 30), e("proteins", 1, 1, 35), e("fats", 0, 1, 10), e("fruits", 0, 1, 10), e("supplements", 0, 1, 5)],
};
