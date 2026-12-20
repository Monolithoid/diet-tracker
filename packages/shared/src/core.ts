import { z } from "zod";

/** Units understood everywhere. No conversion between them: the AI converts before pasting. */
export const UNITS = ["g", "ml", "piece"] as const;
export type Unit = (typeof UNITS)[number];

/** Meal slots: breakfast, lunch and dinner. */
export const SLOTS = ["breakfast", "lunch", "dinner"] as const;
export type Slot = (typeof SLOTS)[number];

export const MEALS_FORMAT = "diet-tracker/meals@1";
export const STOCK_FORMAT = "diet-tracker/stock@1";

/** At least 0.001: smaller numbers would be written with an exponent, which the Markdown format does not read. */
export const quantitySchema = z.number().min(0.001).max(100000);
/** One line of plain text: a line break in a name would let it forge other lines in Markdown. */
const nameText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u, "ne doit pas contenir de retour à la ligne ni de caractère de contrôle");
export const ingredientSchema = z.strictObject({
  name: nameText(80),
  quantity: quantitySchema,
  unit: z.enum(UNITS),
});
export type Ingredient = z.infer<typeof ingredientSchema>;

/** A stock line also says whether it is fresh (to eat first). Left out: it keeps well (frozen, tinned, dry). */
export const stockItemSchema = ingredientSchema.extend({ fresh: z.boolean().optional() });
export type StockItem = z.infer<typeof stockItemSchema>;

export const mealSchema = z.strictObject({
  name: nameText(100),
  slots: z.array(z.enum(SLOTS)).min(1).max(SLOTS.length).refine((a) => new Set(a).size === a.length, "moment en double"),
  ingredients: z.array(ingredientSchema).min(1).max(60),
});
export type Meal = z.infer<typeof mealSchema>;

export const mealsDocSchema = z.strictObject({
  format: z.literal(MEALS_FORMAT),
  meals: z.array(mealSchema).min(1).max(500),
});
export type MealsDoc = z.infer<typeof mealsDocSchema>;

export const stockDocSchema = z.strictObject({
  format: z.literal(STOCK_FORMAT),
  items: z.array(stockItemSchema).min(1).max(1000),
});
export type StockDoc = z.infer<typeof stockDocSchema>;

export const mealsJsonSchema = z.toJSONSchema(mealsDocSchema);
export const stockJsonSchema = z.toJSONSchema(stockDocSchema);
