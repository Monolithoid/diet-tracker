import { z } from "zod";
import { ingredientSchema, mealSchema, SLOTS, stockItemSchema, UNITS } from "./core";
import { isDay, isPlanDay, isRangeValid } from "./planner";
import { stockItem2Schema } from "./stock2";
import type { Settings } from "./settings";
import type { Structures } from "./structures";

/** Exchanges between the web app and the server for accounts. Account fields only: never meals or stock. */
export const roleSchema = z.enum(["admin", "user"]);
export type Role = z.infer<typeof roleSchema>;

export const meSchema = z.strictObject({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  /** Google profile photo: only ever sent back to the person it belongs to. */
  picture: z.string().nullable(),
  /** Chosen by the person themself. */
  nickname: z.string().nullable(),
  avatar: z.string().nullable(),
  role: roleSchema,
});
export type Me = z.infer<typeof meSchema>;

/** What the admin sees of an account. There is no field for content, by design. */
export const adminUserSchema = meSchema.omit({ name: true, picture: true }).extend({
  /** Chosen by the person: the real name is never shown here. */
  active: z.boolean(),
  createdAt: z.number(),
  lastLoginAt: z.number().nullable(),
  lastSeenAt: z.number().nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const inviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(200),
  role: roleSchema.optional(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const userPatchSchema = z.strictObject({
  active: z.boolean().optional(),
  role: roleSchema.optional(),
});
export type UserPatch = z.infer<typeof userPatchSchema>;

/** What a person chooses to be called, here and on the admin page. */
export const profileSchema = z.strictObject({
  nickname: z.string().trim().max(30).nullable(),
  avatar: z.string().trim().max(8).nullable(),
});
export type Profile = z.infer<typeof profileSchema>;

/** Deleting one's own account asks to type the e-mail address back. */
export const deleteMeSchema = z.strictObject({ confirm: z.string() });

// ---- Meals and stock (a person's own data) ----

export const storedMealSchema = mealSchema.extend({ id: z.string(), liked: z.boolean() });
export type StoredMeal = z.infer<typeof storedMealSchema>;

/** A stock line with the sheet of its food when there is one. */
export const storedStockItemSchema = stockItem2Schema.extend({ id: z.string() });
export type StoredStockItem = z.infer<typeof storedStockItemSchema>;

/** The documents are checked again by the server (schema and duplicates); this only checks the envelope. */
export const importMealsBodySchema = z.strictObject({ doc: z.unknown(), mode: z.enum(["replace", "add"]) });
/** One meal, written like an import document (exactly one meal in it). */
export const updateMealBodySchema = z.strictObject({ doc: z.unknown() });
export const likeBodySchema = z.strictObject({ liked: z.boolean() });
/** `sheets`: only the food sheets are written; quantities, dates and conservation are left as they are. */
export const importStockBodySchema = z.strictObject({ doc: z.unknown(), mode: z.enum(["replace", "add", "sheets"]) });
/** `add` keeps what is already there; `replace` erases it first. Same two modes for meals and stock. */
export type StockImportMode = "replace" | "add";
export type MealsImportMode = StockImportMode;
export type StockSheetsMode = StockImportMode | "sheets";

export const addStockBodySchema = stockItemSchema;
/** A new quantity (0 keeps the line, used up), a new conservation, or both. */
export const patchStockBodySchema = z
  .strictObject({ quantity: z.number().min(0).max(100000).optional(), fresh: z.boolean().optional() })
  .refine((b) => b.quantity !== undefined || b.fresh !== undefined, "rien à changer");

export interface MealsImportResult {
  created: number;
  /** `replace`: how many meals were erased first. */
  removed: number;
  /** `add`: pasted meals whose name already exists; the existing one is left untouched. */
  skipped: { name: string; reason: string }[];
  meals: StoredMeal[];
}
export interface StockImportResult {
  added: number;
  updated: number;
  /** Lines not applied, with the reason (a different unit for the same ingredient). */
  skipped: { name: string; reason: string }[];
  items: StoredStockItem[];
}

// ---- Suggestion and "done" ----

const daySchema = z.string().refine(isDay, "date invalide");
export const suggestionQuerySchema = z.strictObject({ slot: z.enum(SLOTS), day: daySchema, pick: z.string().min(1).max(64).optional() });
export const doneBodySchema = z.strictObject({ slot: z.enum(SLOTS), day: daySchema });

// ---- Plan and shopping ----

const planDaySchema = z.string().refine(isPlanDay, "date invalide");
const mealPointSchema = z.strictObject({ day: planDaySchema, slot: z.enum(SLOTS) });
/** From the first meal to the last one: one meal up to a sliding week (21 meals), in time order. */
export const planRangeSchema = z.strictObject({ start: mealPointSchema, end: mealPointSchema }).refine(isRangeValid, "de 1 à 21 repas, dans l'ordre");
export const generatePlanBodySchema = z.strictObject({ from: planDaySchema });
export const planSlotParamsSchema = z.strictObject({ day: planDaySchema, slot: z.enum(SLOTS) });
/** `from` is today (browser time): days before it are dropped. */
export const planPutBodySchema = z.strictObject({ mealId: z.string().min(1).max(64), from: planDaySchema });
export const shoppingCheckBodySchema = z.strictObject({ name: z.string().min(1).max(100), unit: z.enum(UNITS), checked: z.boolean() });
export const buyBodySchema = z.strictObject({});

export interface BuyResponse {
  bought: number;
  /** Ticked lines that could not be added (another unit in stock, or a total past the limit). */
  skipped: { name: string; reason: string }[];
}

// ---- Settings and structures (health data of one person) ----

/** A settings or structures document, checked again by the server. */
export const docBodySchema = z.strictObject({ doc: z.unknown() });
export interface SettingsResponse {
  settings: Settings;
  structures: Structures;
}
