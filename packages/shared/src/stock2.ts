import { z } from "zod";
import { ingredientSchema, SLOTS, type Unit } from "./core";
import { CATEGORIES } from "./points";

/** `stock@2`: the stock lines of `stock@1`, plus what is told once about a food (its sheet) and a best-before date. */
export const STOCK2_FORMAT = "diet-tracker/stock@2";

/** A real calendar day written `YYYY-MM-DD`. */
export function isIsoDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const amount = z.number().min(0.001).max(100000);

export const stockItem2Schema = ingredientSchema
  .extend({
    fresh: z.boolean().optional(),
    /** Best-before day (`YYYY-MM-DD`). Past it, the food no longer counts. */
    expiresOn: z.string().refine(isIsoDay, "date invalide (AAAA-MM-JJ)").optional(),
    // The food sheet: required the first time a food appears, optional afterwards.
    category: z.enum(CATEGORIES).optional(),
    /** Calories for `referenceQuantity` of the food, in the line's unit. */
    kcal: z.number().min(0).max(100000).optional(),
    referenceQuantity: amount.optional(),
    standardPortion: amount.optional(),
    minPortion: amount.optional(),
    maxPortion: amount.optional(),
    slots: z.array(z.enum(SLOTS)).min(1).max(SLOTS.length).refine((a) => new Set(a).size === a.length, "moment en double").optional(),
    purchaseLot: amount.optional(),
    liked: z.boolean().optional(),
  })
  .superRefine((x, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if ((x.kcal === undefined) !== (x.referenceQuantity === undefined)) bad(x.kcal === undefined ? "kcal" : "referenceQuantity", "kcal et referenceQuantity vont ensemble");
    if ((x.minPortion === undefined) !== (x.maxPortion === undefined)) bad(x.minPortion === undefined ? "minPortion" : "maxPortion", "minPortion et maxPortion vont ensemble");
    if (x.minPortion !== undefined && x.standardPortion === undefined) bad("standardPortion", "standardPortion est requis avec minPortion et maxPortion");
    if (x.standardPortion !== undefined && x.minPortion !== undefined && x.maxPortion !== undefined && !(x.minPortion <= x.standardPortion && x.standardPortion <= x.maxPortion))
      bad("standardPortion", "la portion doit vérifier minimale ≤ standard ≤ maximale");
  });
export type StockItem2 = z.infer<typeof stockItem2Schema>;

export const stockDoc2Schema = z.strictObject({
  format: z.literal(STOCK2_FORMAT),
  items: z.array(stockItem2Schema).min(1).max(1000),
});
export type StockDoc2 = z.infer<typeof stockDoc2Schema>;
export const stock2JsonSchema = z.toJSONSchema(stockDoc2Schema);

/** Portions assumed when a sheet gives none: the standard one, half to double of it (at least one piece). */
export function defaultPortions(unit: Unit, standard: number): { standardPortion: number; minPortion: number; maxPortion: number } {
  return { standardPortion: standard, minPortion: unit === "piece" ? Math.min(1, standard) : standard / 2, maxPortion: standard * 2 };
}
