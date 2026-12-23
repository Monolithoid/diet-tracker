import { z } from "zod";
import { ingredientSchema, mealSchema, SLOTS, stockItemSchema, UNITS, type Slot, type Unit } from "./core";
import { isDay, isPlanDay, isRangeValid, type PlanRange } from "./planner";
import type { CategoryPurchase, Proposed, Remaining } from "./purchase";
import { isIsoDay, stockItem2Schema } from "./stock2";
import { expenditureSchema, type Settings } from "./settings";
import { CATEGORIES, type Category } from "./points";
import { quantitySchema } from "./core";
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

/** `legacy`: a recipe from before generated meals (history only, never proposed). `liked`: a generated meal the person liked, quantities and points frozen. */
export const mealOriginSchema = z.enum(["legacy", "liked"]);
export const storedMealSchema = mealSchema.extend({ id: z.string(), liked: z.boolean(), origin: mealOriginSchema });
export type StoredMeal = z.infer<typeof storedMealSchema>;

/** A stock line with the sheet of its food when there is one. */
export const storedStockItemSchema = stockItem2Schema.extend({ id: z.string(), minQuantity: z.number().optional() });
export type StoredStockItem = z.infer<typeof storedStockItemSchema>;

/** The documents are checked again by the server (schema and duplicates); this only checks the envelope. */
export const likeBodySchema = z.strictObject({ liked: z.boolean() });
/** `sheets`: only the food sheets are written; quantities, dates and conservation are left as they are. */
export const importStockBodySchema = z.strictObject({ doc: z.unknown(), mode: z.enum(["replace", "add", "sheets"]) });
/** `add` keeps what is already there; `replace` erases it first. Same two modes for meals and stock. */
export type StockImportMode = "replace" | "add";
export type StockSheetsMode = StockImportMode | "sheets";

export const addStockBodySchema = stockItemSchema;
/**
 * Everything on a stock line can change except its name and unit (they identify the food for the meals and the history).
 * `expectedQuantity` is the quantity the page was showing: if the line holds something else by now (another device, a
 * meal noted), the change is refused (409 `stock_changed`) instead of overwriting it. `null` clears a date, the moments
 * the purchase lot or the minimum.
 * `minQuantity` belongs to the line (no sheet needed) and is not part of the copy formats. The sheet fields (category, calories...) are saved on the food, whatever the line.
 */
const stockAmount = z.number().min(0.001).max(100000);
export const patchStockBodySchema = z
  .strictObject({
    quantity: z.number().min(0).max(100000).optional(),
    fresh: z.boolean().optional(),
    expectedQuantity: z.number().min(0).max(100000).optional(),
    expiresOn: z.string().refine(isIsoDay, "date invalide (AAAA-MM-JJ)").nullable().optional(),
    category: z.enum(CATEGORIES).optional(),
    kcal: z.number().min(0).max(100000).optional(),
    referenceQuantity: stockAmount.optional(),
    standardPortion: stockAmount.optional(),
    minPortion: stockAmount.optional(),
    maxPortion: stockAmount.optional(),
    slots: z.array(z.enum(SLOTS)).min(1).max(SLOTS.length).refine((a) => new Set(a).size === a.length, "moment en double").nullable().optional(),
    purchaseLot: stockAmount.nullable().optional(),
    liked: z.boolean().optional(),
    minQuantity: stockAmount.nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "expectedQuantity" && (b as Record<string, unknown>)[k] !== undefined), "rien à changer");
export type PatchStock = z.infer<typeof patchStockBodySchema>;

// ---- Barcodes ----

export const barcodeSchema = z.string().regex(/^\d{4,32}$/, "code-barres : des chiffres seulement");
/** `quantity`: what one packet holds, in the unit of the article. */
export const saveBarcodeBodySchema = z.strictObject({ code: barcodeSchema, itemId: z.string().min(1).max(100), quantity: z.number().min(0.001).max(100000) });
export type SaveBarcode = z.infer<typeof saveBarcodeBodySchema>;
/** Packets scanned, to add to the stock at once. `day`: today for the browser. */
export const scanBodySchema = z.strictObject({
  lines: z.array(z.strictObject({ code: barcodeSchema, count: z.number().int().min(1).max(1000) })).min(1).max(200),
  day: z.string().refine(isIsoDay, "date invalide (AAAA-MM-JJ)"),
});
export type ScanBody = z.infer<typeof scanBodySchema>;
export interface StoredBarcode {
  code: string;
  itemId: string;
  name: string;
  unit: Unit;
  quantity: number;
}
export interface ScanResult {
  /** Articles whose stock went up. */
  added: number;
  skipped: { name: string; reason: string }[];
  items: StoredStockItem[];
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
export const doneBodySchema = z.strictObject({ slot: z.enum(SLOTS), day: daySchema });

// ---- Shopping ----

const planDaySchema = z.string().refine(isPlanDay, "date invalide");
/** A meal in time; also "now" as the browser sees it. */
export const mealPointSchema = z.strictObject({ day: planDaySchema, slot: z.enum(SLOTS) });
/** From the first meal to the last one: one meal up to a sliding week (21 meals), in time order. */
export const planRangeSchema = z.strictObject({ start: mealPointSchema, end: mealPointSchema }).refine(isRangeValid, "de 1 à 21 repas, dans l'ordre");
export const shoppingCheckBodySchema = z.strictObject({ name: z.string().min(1).max(100), unit: z.enum(UNITS), checked: z.boolean() });

export interface ShoppingCategory extends Omit<CategoryPurchase, "proposed"> {
  proposed: (Proposed & { checked: boolean })[];
}
export interface ShoppingResponse {
  range: PlanRange | null;
  /** Meals of the range still to eat, per slot. */
  remaining: Remaining;
  /** Only the categories the remaining meals ask something of. */
  categories: ShoppingCategory[];
  /** Lines without a food sheet that are under their minimum: no category, no points. */
  others: { name: string; unit: Unit; quantity: number; checked: boolean }[];
  /** Stock lines without a food sheet: they count for nothing. */
  withoutSheet: number;
}
export interface BuyResponse {
  bought: number;
  /** Ticked foods that could not be added (a total past the limit). */
  skipped: { name: string; reason: string }[];
}

// ---- Settings and structures (health data of one person) ----

/** A settings or structures document, checked again by the server. */
export const docBodySchema = z.strictObject({ doc: z.unknown() });
export interface SettingsResponse {
  settings: Settings;
  structures: Structures;
}

// ---- Generated meals (proposals of the moment) ----

export interface ProposalItem {
  name: string;
  category: Category;
  unit: Unit;
  quantity: number;
  points: number;
}
/** `liked`: a recipe the person liked, feasible now, shown first. `generated`: composed from the stock and the budget. */
export interface Proposal {
  kind: "liked" | "generated";
  mealId?: string;
  name: string;
  items: ProposalItem[];
  points: number;
  /** Foods of the meal that are fresh or close to their date: eaten first. */
  urgent: string[];
}
/** A meal noted as eaten. `items` is empty for an older recipe saved without points. */
export interface EatenMeal {
  name: string;
  items: { name: string; quantity: number; unit: Unit; points: number }[];
  /** A liked recipe with these quantities already exists. */
  liked: boolean;
}
/** Kcal spent on a day, minus the deficit and the points already eaten that day, give the dinner budget. */
export interface EnergyBalance {
  /** Expenditure used for this day (kcal), and the average from the settings. */
  expenditure: number;
  average: number;
  /** The expenditure of this day was changed by the person. */
  custom: boolean;
  deficit: number;
  /** Points of breakfast and lunch: what was eaten, or the budget of a meal not noted yet. */
  eaten: number;
}
/** The kcal behind the budgets of a day, shown with every meal: average expenditure, deficit and its part per meal, and the day's total. */
export interface DayKcal {
  /** Average expenditure and the one used for this day; left out when no average is set. */
  average?: number;
  expenditure?: number;
  custom?: boolean;
  deficit: number;
  /** The part of the deficit each meal carries. */
  deficitPerMeal: number;
  /** What the whole day may weigh: expenditure − deficit, or the sum of the fixed budgets − deficit when there is no expenditure. */
  total: number;
  /** Points of today's other meals: what was noted, or for an earlier one not noted yet its budget. */
  eatenOthers: number;
  /** Points already noted for the meal asked about (0: not eaten). */
  eatenHere: number;
}
export interface ProposalsResponse {
  slot: Slot;
  day: string;
  /** The budget of this meal, in points, and the range the tolerance allows. */
  budget: { target: number; min: number; max: number; /** Points the deficit took off this meal (left out: none). */ deficitShare?: number };
  proposals: Proposal[];
  /** Left out when there is neither an average expenditure nor a deficit. */
  kcal?: DayKcal;
  /** Dinner only, when an average expenditure is set: how the budget above was reached. */
  energy?: EnergyBalance;
  /** The meal already noted as eaten for this day and slot (any session), with its quantities: the browser shows it as done. */
  eaten?: EatenMeal;
  /** Why there is nothing balanced to propose (the recipes the person liked may still be listed above). */
  empty?: { reason: "no_sheets" | "no_food" | "no_balanced"; categories?: Category[] };
}

/** The expenditure of one day; `kcal: null` goes back to the average. */
export const expenditureBodySchema = z.strictObject({ day: daySchema, kcal: expenditureSchema.nullable() });
export const proposalQuerySchema = z.strictObject({ slot: z.enum(SLOTS), day: daySchema });
const composedItemSchema = z.strictObject({ name: z.string().trim().min(1).max(80), quantity: quantitySchema, unit: z.enum(UNITS) });
/** A generated meal as shown: the server checks it against the stock and recomputes the points. */
export const composedBodySchema = z.strictObject({ slot: z.enum(SLOTS), day: daySchema, items: z.array(composedItemSchema).min(1).max(20) });
export const composedNamedBodySchema = composedBodySchema.extend({ name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u) });
/** Without `by`: the foods that could replace `ingredient`. With `by`: the meal with that replacement. */
export const replaceBodySchema = composedBodySchema.extend({ ingredient: z.string().trim().min(1).max(80), by: z.string().trim().min(1).max(80).optional() });
