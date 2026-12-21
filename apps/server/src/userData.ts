import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  consume,
  type PlannerStockItem,
  normName,
  SLOTS,
  type Ingredient,
  type BuyResponse,
  type DoneResponse,
  generatePlan,
  ingredientNeeds,
  inRange,
  pointIndex,
  type PlanRange,
  type PlanEntry,
  type ShoppingResponse,
  type StockItem2,
  type AnyStockDoc,
  STOCK2_FORMAT,
  defaultPortions,
  foodSchema,
  formatIssue,
  fromZod,
  type Food,
  DEFAULT_SETTINGS,
  DEFAULT_STRUCTURES,
  settingsSchema,
  structuresSchema,
  type SettingsDoc,
  type Proposal,
  type ProposalItem,
  type ProposalsResponse,
  type ComposerFood,
  type ComposeContext,
  type Composition,
  composeMeals,
  replacementOptions,
  replaceIngredient,
  budgetRange,
  pointsFor,
  daysBetween,
  isDay,
  SOON_DAYS,
  type Category,
  type SettingsResponse,
  type StructuresDoc,
  type Unit,
  type Missing,
  type Meal,
  type MealsDoc,
  type MealsImportMode,
  type Slot,
  type MealsImportResult,
  type StockImportResult,
  type StockImportMode,
  type StockSheetsMode,
  type StoredMeal,
  type StoredStockItem,
} from "@diet/shared";
import { tx, type DB } from "./db";
import { HttpError } from "./service";

export const MAX_MEALS = 500;
export const MAX_STOCK_ITEMS = 1000;
/** Same bound as the format: what is stored must always be exportable and importable again. */
export const MAX_QUANTITY = 100000;
/** A plan is a week; this only stops a runaway client. */
export const MAX_PLAN_ENTRIES = 200;
export const MAX_CHECKS = 1000;

type Row = Record<string, unknown>;
/** Quantities are rounded after every calculation: 0.1 + 0.2 must stay 0.3. */
export const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** French alphabetical order: SQLite would sort the bytes, so "œuf" and "éclair" would land after "z". */
const collator = new Intl.Collator("fr", { sensitivity: "base" });
const byName = <T extends { name: string }>(list: T[]) => list.sort((a, b) => collator.compare(a.name, b.name) || a.name.localeCompare(b.name));
const unitLabel = (u: string) => (u === "piece" ? "pièce" : u);

/**
 * The ONLY door to a person's meals and stock. Every query carries the user id; nothing else in the
 * server may read or write these tables (a test enforces it). Never log what goes through here.
 */
export class UserData {
  constructor(
    private readonly db: DB,
    private readonly userId: string,
    private readonly now: () => number,
  ) {}

  // ---- Meals ----

  listMeals(): StoredMeal[] {
    const meals = this.db.prepare("SELECT * FROM meals WHERE user_id = ?").all(this.userId) as Row[];
    const ings = this.db.prepare("SELECT * FROM meal_ingredients WHERE user_id = ? ORDER BY meal_id, position").all(this.userId) as Row[];
    const byMeal = new Map<string, Ingredient[]>();
    for (const i of ings) {
      const list = byMeal.get(String(i.meal_id)) ?? [];
      list.push({ name: String(i.name), quantity: Number(i.quantity), unit: i.unit as Ingredient["unit"] });
      byMeal.set(String(i.meal_id), list);
    }
    return byName(
      meals.map((m) => ({
        id: String(m.id),
        name: String(m.name),
        liked: Number(m.liked) === 1,
        origin: m.origin === "liked" ? ("liked" as const) : ("legacy" as const),
        slots: SLOTS.filter((s) => Number(m[s]) === 1),
        ingredients: byMeal.get(String(m.id)) ?? [],
      })),
    );
  }

  /**
   * `add`: new meals are added, a meal whose name already exists is left as it is (and reported).
   * `replace`: all current meals are erased first (the journal is kept, so the rotation survives).
   * All or nothing.
   */
  importMeals(doc: MealsDoc, mode: MealsImportMode): MealsImportResult {
    let created = 0;
    let removed = 0;
    const skipped: { name: string; reason: string }[] = [];
    tx(this.db, () => {
      const t = this.now();
      let liked = new Set<string>();
      if (mode === "replace") {
        // The "j'aime" of a meal survives a replacement when the new document has a meal of the same name.
        liked = new Set((this.db.prepare("SELECT name_key FROM meals WHERE user_id = ? AND liked = 1").all(this.userId) as Row[]).map((r) => String(r.name_key)));
        // Only the old recipes: the recipes liked from generated meals are not part of what an import replaces.
        removed = Number((this.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ? AND origin = 'legacy'").get(this.userId) as { n: number }).n);
        this.db.prepare("DELETE FROM meals WHERE user_id = ? AND origin = 'legacy'").run(this.userId); // the ingredients follow (ON DELETE CASCADE)
      }
      for (const m of doc.meals) {
        const key = normName(m.name);
        if (this.db.prepare("SELECT 1 FROM meals WHERE user_id = ? AND name_key = ?").get(this.userId, key)) {
          skipped.push({ name: m.name, reason: "un repas porte déjà ce nom : laissé tel quel" });
          continue;
        }
        const id = randomUUID();
        this.db
          .prepare("INSERT INTO meals (id, user_id, name, name_key, breakfast, lunch, dinner, liked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, this.userId, m.name, key, m.slots.includes("breakfast") ? 1 : 0, m.slots.includes("lunch") ? 1 : 0, m.slots.includes("dinner") ? 1 : 0, liked.has(key) ? 1 : 0, t, t);
        created++;
        m.ingredients.forEach((ing, position) =>
          this.db
            .prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(this.userId, id, position, ing.name, normName(ing.name), round3(ing.quantity), ing.unit),
        );
      }
      const n = this.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").get(this.userId) as { n: number };
      if (n.n > MAX_MEALS) throw new HttpError(409, "too_many_meals"); // rolls everything back
    });
    return { created, removed, skipped, meals: this.listMeals() };
  }

  /**
   * Rewrites one meal (name, moments, ingredients) and keeps everything that points at it: its id (so the plan
   * keeps it), its "j'aime", and its history (the journal follows the new name). A name already used by another
   * meal is refused. All or nothing.
   */
  updateMeal(id: string, m: Meal): StoredMeal[] {
    tx(this.db, () => {
      const old = this.db.prepare("SELECT name_key, origin FROM meals WHERE id = ? AND user_id = ?").get(id, this.userId) as { name_key: string; origin: string } | undefined;
      if (!old) throw new HttpError(404, "meal_not_found");
      if (old.origin === "liked") throw new HttpError(409, "recipe_frozen"); // quantities and points stay as they were liked
      const key = normName(m.name);
      if (this.db.prepare("SELECT 1 FROM meals WHERE user_id = ? AND name_key = ? AND id <> ?").get(this.userId, key, id)) throw new HttpError(409, "name_taken");
      this.db
        .prepare("UPDATE meals SET name = ?, name_key = ?, breakfast = ?, lunch = ?, dinner = ?, updated_at = ? WHERE id = ? AND user_id = ?")
        .run(m.name, key, m.slots.includes("breakfast") ? 1 : 0, m.slots.includes("lunch") ? 1 : 0, m.slots.includes("dinner") ? 1 : 0, this.now(), id, this.userId);
      this.db.prepare("DELETE FROM meal_ingredients WHERE meal_id = ? AND user_id = ?").run(id, this.userId);
      m.ingredients.forEach((ing, position) =>
        this.db
          .prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(this.userId, id, position, ing.name, normName(ing.name), round3(ing.quantity), ing.unit),
      );
      if (old.name_key !== key) this.db.prepare("UPDATE meal_log SET name_key = ?, meal_name = ? WHERE user_id = ? AND name_key = ?").run(key, m.name, this.userId, old.name_key);
    });
    return this.listMeals();
  }

  setLiked(id: string, liked: boolean): StoredMeal[] {
    const r = this.db.prepare("UPDATE meals SET liked = ? WHERE id = ? AND user_id = ?").run(liked ? 1 : 0, id, this.userId);
    if (Number(r.changes) === 0) throw new HttpError(404, "meal_not_found");
    return this.listMeals();
  }

  deleteMeal(id: string) {
    const r = this.db.prepare("DELETE FROM meals WHERE id = ? AND user_id = ?").run(id, this.userId);
    if (Number(r.changes) === 0) throw new HttpError(404, "meal_not_found");
  }

  // ---- Journal ----

  /**
   * Last day each meal was marked done up to `today`, keyed by normalised name. Days after `today` (a wrong
   * clock) are ignored, otherwise they would hide every later "done" from the rotation.
   */
  lastDone(today: string): Record<string, string> {
    const rows = this.db.prepare("SELECT name_key, MAX(day) AS day FROM meal_log WHERE user_id = ? AND day <= ? GROUP BY name_key").all(this.userId, today) as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.name_key), String(r.day)]));
  }

  /**
   * "Done": takes the ingredients out of the stock and writes the journal. It never refuses: an ingredient
   * that is absent, in another unit or not enough is reported back (in red) and the stock goes down to 0 at
   * the lowest (the line stays). One transaction.
   */
  markDone(mealId: string, slot: Slot, day: string): DoneResponse {
    const missing: Missing[] = [];
    tx(this.db, () => {
      const meal = this.db.prepare("SELECT id, name, name_key FROM meals WHERE id = ? AND user_id = ?").get(mealId, this.userId) as Row | undefined;
      if (!meal) throw new HttpError(404, "meal_not_found");
      const ings = this.db.prepare("SELECT name, name_key, category, quantity, unit, points FROM meal_ingredients WHERE meal_id = ? AND user_id = ? ORDER BY position").all(mealId, this.userId) as Row[];
      missing.push(...this.deduct(ings.map((i) => ({ name: String(i.name), key: String(i.name_key), quantity: Number(i.quantity), unit: i.unit as Ingredient["unit"] }))));
      const logId = randomUUID();
      this.db
        .prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(logId, this.userId, String(meal.name), String(meal.name_key), slot, day, this.now());
      // A liked generated meal keeps its exact quantities and points: the history gets them too (older recipes have none).
      this.logItems(logId, ings.filter((i) => i.points !== null).map((i) => ({ name: String(i.name), category: i.category === null ? null : String(i.category), quantity: Number(i.quantity), unit: i.unit as Ingredient["unit"], points: Number(i.points) })));
      // Whatever was planned for that slot, this is what was eaten: the slot is settled with this meal.
      this.db.prepare("UPDATE plan_entries SET meal_id = ?, done = 1 WHERE user_id = ? AND day = ? AND slot = ?").run(mealId, this.userId, day, slot);
    });
    return { missing };
  }

  /** Takes quantities out of the stock; what is absent, in another unit or not enough is reported, never refused. */
  private deduct(items: { name: string; key: string; quantity: number; unit: Ingredient["unit"] }[]): Missing[] {
    const missing: Missing[] = [];
    for (const i of items) {
      const row = this.stockRow(i.key);
      if (!row) missing.push({ name: i.name, quantity: i.quantity, unit: i.unit, kind: "absent" });
      else if (row.unit !== i.unit) missing.push({ name: i.name, quantity: i.quantity, unit: i.unit, kind: "unit", stockUnit: row.unit as Ingredient["unit"] });
      else {
        const left = round3(Number(row.quantity) - i.quantity);
        if (left < 0) missing.push({ name: i.name, quantity: round3(-left), unit: i.unit, kind: "short" });
        // Never below 0, and the line stays (an article that ran out is still a known article).
        this.db.prepare("UPDATE stock_items SET quantity = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(Math.max(0, left), this.now(), String(row.id), this.userId);
      }
    }
    return missing;
  }

  private logItems(logId: string, items: { name: string; category: string | null; quantity: number; unit: Ingredient["unit"]; points: number }[]) {
    items.forEach((i, position) =>
      this.db
        .prepare("INSERT INTO meal_log_items (user_id, log_id, position, name, name_key, category, quantity, unit, points) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(this.userId, logId, position, i.name, normName(i.name), i.category, round3(i.quantity), i.unit, i.points),
    );
  }

  // ---- Generated meals ----

  /** Stock lines that have a food sheet, as the composer wants them (used-up lines too: the lookup by name needs them). */
  private composerFoods(): ComposerFood[] {
    return this.listStock().flatMap((i): ComposerFood[] =>
      i.category === undefined || i.kcal === undefined || i.referenceQuantity === undefined || i.standardPortion === undefined || i.minPortion === undefined || i.maxPortion === undefined
        ? []
        : [
            {
              name: i.name, category: i.category, unit: i.unit, kcal: i.kcal, referenceQuantity: i.referenceQuantity, standardPortion: i.standardPortion, minPortion: i.minPortion, maxPortion: i.maxPortion,
              quantity: i.quantity,
              ...(i.fresh ? { fresh: true } : {}), ...(i.expiresOn ? { expiresOn: i.expiresOn } : {}), ...(i.slots ? { slots: i.slots } : {}), ...(i.liked ? { liked: true } : {}),
            },
          ],
    );
  }

  /** Last day each food was eaten, from the exact meals in the history (by normalised name). */
  private lastUsedFoods(today: string): Record<string, string> {
    const rows = this.db
      .prepare("SELECT i.name_key AS k, MAX(l.day) AS d FROM meal_log_items i JOIN meal_log l ON l.id = i.log_id WHERE i.user_id = ? AND l.user_id = ? AND l.day <= ? GROUP BY i.name_key")
      .all(this.userId, this.userId, today) as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.k), String(r.d)]));
  }

  private composeContext(slot: Slot, day: string): ComposeContext {
    const { settings, structures } = this.getSettings();
    return {
      foods: this.composerFoods(),
      structure: slot === "breakfast" ? structures.breakfast : structures.meal,
      budget: settings.budgets[slot],
      tolerance: settings.tolerance,
      slot,
      today: day,
      lastUsed: this.lastUsedFoods(day),
    };
  }

  private urgent(foods: ComposerFood[], names: string[], today: string): string[] {
    const by = new Map(foods.map((f) => [normName(f.name), f]));
    return names.filter((n) => {
      const f = by.get(normName(n));
      return !!f && (f.fresh || (f.expiresOn !== undefined && isDay(f.expiresOn) && isDay(today) && daysBetween(today, f.expiresOn) <= SOON_DAYS));
    });
  }

  private proposalOf(ctx: ComposeContext, c: Composition): Proposal {
    const names = c.items.map((i) => i.name);
    const shown = names.slice(0, 4).map((n, i) => (i === 0 ? n.charAt(0).toUpperCase() + n.slice(1) : n));
    const title = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} et ${shown[shown.length - 1]}` : shown[0]!;
    return { kind: "generated", name: names.length > 4 ? `${title}…` : title, items: c.items, points: c.points, urgent: this.urgent(ctx.foods, names, ctx.today) };
  }

  /** The liked recipes that can be made now and still fit the budget (frozen points), long ago eaten first. */
  private likedProposals(ctx: ComposeContext): Proposal[] {
    const settings = this.getSettings().settings;
    const { min, max } = budgetRange(settings, ctx.slot);
    const stock = new Map(this.listStock().map((i) => [normName(i.name), i]));
    const lastDone = this.lastDone(ctx.today);
    const rows = this.db.prepare("SELECT id, name, name_key, breakfast, lunch, dinner FROM meals WHERE user_id = ? AND origin = 'liked' AND liked = 1").all(this.userId) as Row[];
    const out: { p: Proposal; last: string }[] = [];
    for (const m of rows) {
      if (Number(m[ctx.slot]) !== 1) continue;
      const ings = this.db.prepare("SELECT name, name_key, category, quantity, unit, points FROM meal_ingredients WHERE meal_id = ? AND user_id = ? ORDER BY position").all(String(m.id), this.userId) as Row[];
      if (!ings.length || ings.some((i) => i.points === null || i.category === null)) continue;
      const total = ings.reduce((n, i) => n + Number(i.points), 0);
      if (total < min - 1e-9 || total > max + 1e-9) continue; // the budget changed: the recipe is left out, not adjusted
      const feasible = ings.every((i) => {
        const s = stock.get(String(i.name_key));
        return !!s && s.unit === i.unit && s.quantity >= Number(i.quantity) && (s.expiresOn === undefined || s.expiresOn >= ctx.today);
      });
      if (!feasible) continue;
      const items: ProposalItem[] = ings.map((i) => ({ name: String(i.name), category: String(i.category) as Category, unit: i.unit as Ingredient["unit"], quantity: Number(i.quantity), points: round2(Number(i.points)) }));
      out.push({ p: { kind: "liked", mealId: String(m.id), name: String(m.name), items, points: round2(total), urgent: this.urgent(ctx.foods, items.map((i) => i.name), ctx.today) }, last: lastDone[String(m.name_key)] ?? "" });
    }
    return out.sort((a, b) => (a.last < b.last ? -1 : a.last > b.last ? 1 : a.p.name < b.p.name ? -1 : 1)).map((x) => x.p);
  }

  /** Liked recipes first (when feasible), then meals composed from the stock and the budget. */
  proposals(slot: Slot, day: string): ProposalsResponse {
    const ctx = this.composeContext(slot, day);
    const { min, max } = budgetRange(this.getSettings().settings, slot);
    const budget = { target: ctx.budget, min: round2(min), max: round2(max) };
    const liked = this.likedProposals(ctx);
    if (!ctx.foods.length) return { slot, day, budget, proposals: liked, empty: { reason: "no_sheets" } };
    const r = composeMeals(ctx);
    if (!r.ok) return { slot, day, budget, proposals: liked, empty: r.reason === "no_food" ? { reason: "no_food", categories: r.categories } : { reason: "no_balanced" } };
    return { slot, day, budget, proposals: [...liked, ...r.proposals.map((c) => this.proposalOf(ctx, c))] };
  }

  /** A meal as the browser shows it, checked against the food sheets: unknown foods mean the stock changed under it. */
  private compositionOf(ctx: ComposeContext, items: { name: string; quantity: number; unit: Ingredient["unit"] }[]): Composition {
    const by = new Map(ctx.foods.map((f) => [normName(f.name), f]));
    const out = items.map((i) => {
      const f = by.get(normName(i.name));
      if (!f || f.unit !== i.unit) throw new HttpError(409, "stale_proposal");
      return { name: f.name, category: f.category, unit: f.unit, quantity: round3(i.quantity), points: round2(pointsFor(f, i.quantity)) };
    });
    if (new Set(out.map((i) => normName(i.name))).size !== out.length) throw new HttpError(400, "invalid_request");
    return { items: out, points: round2(out.reduce((n, i) => n + i.points, 0)) };
  }

  /** Foods that could replace `ingredient` in this meal (same category, in stock), best first. */
  replacementNames(slot: Slot, day: string, items: { name: string; quantity: number; unit: Ingredient["unit"] }[], ingredient: string): string[] {
    const ctx = this.composeContext(slot, day);
    return replacementOptions(ctx, this.compositionOf(ctx, items), ingredient).map((o) => o.name);
  }

  /** The meal with `ingredient` replaced by `by`, quantities set again to hold the budget; null if that cannot be done. */
  replaceIn(slot: Slot, day: string, items: { name: string; quantity: number; unit: Ingredient["unit"] }[], ingredient: string, by: string): Proposal | null {
    const ctx = this.composeContext(slot, day);
    const c = replaceIngredient(ctx, this.compositionOf(ctx, items), ingredient, by);
    return c ? this.proposalOf(ctx, c) : null;
  }

  /** "C'est fait" for a composed meal: stock goes down, the exact meal (quantities and points) goes into the history. */
  doneComposed(slot: Slot, day: string, name: string, items: { name: string; quantity: number; unit: Ingredient["unit"] }[]): DoneResponse {
    let missing: Missing[] = [];
    tx(this.db, () => {
      const comp = this.compositionOf(this.composeContext(slot, day), items);
      missing = this.deduct(comp.items.map((i) => ({ name: i.name, key: normName(i.name), quantity: i.quantity, unit: i.unit })));
      const logId = randomUUID();
      this.db.prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(logId, this.userId, name, normName(name), slot, day, this.now());
      this.logItems(logId, comp.items);
    });
    return { missing };
  }

  /** The person likes a composed meal: it becomes a recipe with its quantities and points frozen. Same meal twice: same recipe. */
  likeComposed(slot: Slot, day: string, name: string, items: { name: string; quantity: number; unit: Ingredient["unit"] }[]): StoredMeal[] {
    tx(this.db, () => {
      const comp = this.compositionOf(this.composeContext(slot, day), items);
      const flags: [number, number, number] = slot === "breakfast" ? [1, 0, 0] : [0, 1, 1];
      const same = (this.db.prepare("SELECT id FROM meals WHERE user_id = ? AND origin = 'liked'").all(this.userId) as Row[]).find((m) => {
        const cur = this.db.prepare("SELECT name_key, quantity FROM meal_ingredients WHERE meal_id = ? AND user_id = ? ORDER BY name_key").all(String(m.id), this.userId) as Row[];
        const mine = [...comp.items].sort((a, b) => (normName(a.name) < normName(b.name) ? -1 : 1));
        return cur.length === mine.length && cur.every((c, k) => c.name_key === normName(mine[k]!.name) && Number(c.quantity) === mine[k]!.quantity);
      });
      if (same) {
        // The same meal liked for another moment is proposed for that moment too.
        this.db
          .prepare("UPDATE meals SET liked = 1, breakfast = MAX(breakfast, ?), lunch = MAX(lunch, ?), dinner = MAX(dinner, ?) WHERE id = ? AND user_id = ?")
          .run(flags[0], flags[1], flags[2], String(same.id), this.userId);
        return;
      }
      let unique = name;
      for (let n = 2; this.db.prepare("SELECT 1 FROM meals WHERE user_id = ? AND name_key = ?").get(this.userId, normName(unique)); n++) unique = `${name.slice(0, 90)} (${n})`;
      const id = randomUUID();
      const t = this.now();
      this.db
        .prepare("INSERT INTO meals (id, user_id, name, name_key, breakfast, lunch, dinner, liked, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'liked', ?, ?)")
        .run(id, this.userId, unique, normName(unique), flags[0], flags[1], flags[2], t, t);
      comp.items.forEach((i, position) =>
        this.db
          .prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit, points, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(this.userId, id, position, i.name, normName(i.name), i.quantity, i.unit, i.points, i.category),
      );
      const n = this.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").get(this.userId) as { n: number };
      if (n.n > MAX_MEALS) throw new HttpError(409, "too_many_meals");
    });
    return this.listMeals();
  }

  // ---- Plan ----

  /** The meals to plan, from the first to the last; null until the person chose. */
  getRange(): PlanRange | null {
    const r = this.db.prepare("SELECT start_day, start_slot, end_day, end_slot FROM plan_settings WHERE user_id = ?").get(this.userId) as Row | undefined;
    return r ? { start: { day: String(r.start_day), slot: r.start_slot as Slot }, end: { day: String(r.end_day), slot: r.end_slot as Slot } } : null;
  }

  /**
   * Chooses the meals to plan. The meals added to the range (no entry yet) are planned at once, after the ones
   * already there, from what the stock would be then; the shopping list follows the range.
   */
  setRange(r: PlanRange): PlanRange {
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO plan_settings (user_id, start_day, start_slot, end_day, end_slot) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET start_day = excluded.start_day, start_slot = excluded.start_slot, end_day = excluded.end_day, end_slot = excluded.end_slot`,
        )
        .run(this.userId, r.start.day, r.start.slot, r.end.day, r.end.slot);
      this.planAddedMeals(r);
    });
    return r;
  }

  private planAddedMeals(range: PlanRange) {
    const have = this.planEntries();
    const meals = this.listMeals();
    const byId = new Map(meals.map((m) => [m.id, m]));
    let stock: PlannerStockItem[] = this.listStock();
    const lastDone = this.lastDone(range.start.day);
    for (const e of have) {
      const meal = byId.get(e.mealId);
      if (!meal) continue;
      if (!e.done) stock = consume(stock, meal);
      const key = normName(meal.name);
      if (!lastDone[key] || lastDone[key]! < e.day) lastDone[key] = e.day;
    }
    for (const d of generatePlan({ meals, stock, range, lastDone, fixed: have }))
      this.db.prepare("INSERT INTO plan_entries (id, user_id, day, slot, meal_id, done) VALUES (?, ?, ?, ?, ?, 0)").run(randomUUID(), this.userId, d.day, d.slot, d.mealId);
  }

  /** The plan of the chosen meals (nothing outside the range is shown or counted). */
  planEntries(): PlanEntry[] {
    const range = this.getRange();
    if (!range) return [];
    const rows = this.db
      .prepare(
        `SELECT e.day, e.slot, e.meal_id, e.done, m.name FROM plan_entries e JOIN meals m ON m.id = e.meal_id AND m.user_id = e.user_id
         WHERE e.user_id = ? AND e.day >= ? AND e.day <= ?`,
      )
      .all(this.userId, range.start.day, range.end.day) as Row[];
    return rows
      .map((r) => ({ day: String(r.day), slot: r.slot as Slot, mealId: String(r.meal_id), mealName: String(r.name), done: Number(r.done) === 1 }))
      .filter((e) => inRange(range, e))
      .sort((a, b) => pointIndex(a) - pointIndex(b));
  }

  /**
   * A new plan for the chosen meals: settled (done) ones stay, the others are planned again from the stock and
   * the journal; days before `from` (today) are dropped. One transaction.
   */
  generatePlan(from: string): PlanEntry[] {
    tx(this.db, () => {
      const range = this.getRange();
      if (!range) throw new HttpError(409, "no_range");
      const current = this.planEntries();
      const fixed = current.filter((e) => e.done);
      this.db.prepare("DELETE FROM plan_entries WHERE user_id = ? AND day < ?").run(this.userId, from);
      for (const e of current.filter((x) => !x.done)) this.db.prepare("DELETE FROM plan_entries WHERE user_id = ? AND day = ? AND slot = ?").run(this.userId, e.day, e.slot);
      const drafts = generatePlan({ meals: this.listMeals(), stock: this.listStock(), range, lastDone: this.lastDone(from), fixed, notBefore: from });
      for (const d of drafts) this.db.prepare("INSERT INTO plan_entries (id, user_id, day, slot, meal_id, done) VALUES (?, ?, ?, ?, ?, 0)").run(randomUUID(), this.userId, d.day, d.slot, d.mealId);
    });
    return this.planEntries();
  }

  /** Puts a meal of the person in a slot of the plan (replacing what was there). */
  setPlanEntry(day: string, slot: Slot, mealId: string, from: string) {
    tx(this.db, () => {
      const range = this.getRange();
      if (!range || !inRange(range, { day, slot })) throw new HttpError(409, "out_of_range");
      this.db.prepare("DELETE FROM plan_entries WHERE user_id = ? AND day < ?").run(this.userId, from); // past days are never shown again
      this.refuseIfDone(day, slot);
      if (!this.db.prepare("SELECT 1 FROM meals WHERE id = ? AND user_id = ?").get(mealId, this.userId)) throw new HttpError(404, "meal_not_found");
      this.db
        .prepare("INSERT INTO plan_entries (id, user_id, day, slot, meal_id, done) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT (user_id, day, slot) DO UPDATE SET meal_id = excluded.meal_id, done = 0")
        .run(randomUUID(), this.userId, day, slot, mealId);
      const n = this.db.prepare("SELECT COUNT(*) AS n FROM plan_entries WHERE user_id = ?").get(this.userId) as { n: number };
      if (n.n > MAX_PLAN_ENTRIES) throw new HttpError(409, "too_many_entries");
    });
  }

  /** A settled (done) slot is history: the plan does not change it. */
  private refuseIfDone(day: string, slot: Slot) {
    if (this.db.prepare("SELECT 1 FROM plan_entries WHERE user_id = ? AND day = ? AND slot = ? AND done = 1").get(this.userId, day, slot)) throw new HttpError(409, "entry_done");
  }

  removePlanEntry(day: string, slot: Slot) {
    this.refuseIfDone(day, slot);
    const r = this.db.prepare("DELETE FROM plan_entries WHERE user_id = ? AND day = ? AND slot = ?").run(this.userId, day, slot);
    if (Number(r.changes) === 0) throw new HttpError(404, "entry_not_found");
  }

  // ---- Shopping ----

  /** What is missing for the chosen meals not yet done, minus the stock; with the ticked lines. */
  shopping(): ShoppingResponse {
    const byId = new Map(this.listMeals().map((m) => [m.id, m]));
    const planned = this.planEntries().filter((e) => !e.done).flatMap((e) => byId.get(e.mealId) ?? []);
    const ticked = new Set((this.db.prepare("SELECT name_key, unit FROM shopping_checks WHERE user_id = ?").all(this.userId) as Row[]).map((r) => `${r.name_key}|${r.unit}`));
    const needs = ingredientNeeds(planned, this.listStock());
    const list = needs.filter((n) => n.quantity > 0);
    // A tick only lives as long as its line: a line that went away (plan changed, stock enough) loses its tick.
    const live = new Set(list.map((i) => `${normName(i.name)}|${i.unit}`));
    for (const k of ticked) {
      if (live.has(k)) continue;
      const [nameKey, unit] = k.split("|") as [string, string];
      this.db.prepare("DELETE FROM shopping_checks WHERE user_id = ? AND name_key = ? AND unit = ?").run(this.userId, nameKey, unit);
    }
    return { lines: list.map((i) => ({ ...i, checked: ticked.has(`${normName(i.name)}|${i.unit}`) })), covered: needs.filter((n) => n.quantity === 0) };
  }

  setCheck(name: string, unit: Unit, checked: boolean) {
    if (!checked) {
      this.db.prepare("DELETE FROM shopping_checks WHERE user_id = ? AND name_key = ? AND unit = ?").run(this.userId, normName(name), unit);
      return;
    }
    tx(this.db, () => {
      this.db.prepare("INSERT OR IGNORE INTO shopping_checks (user_id, name_key, unit) VALUES (?, ?, ?)").run(this.userId, normName(name), unit);
      const n = this.db.prepare("SELECT COUNT(*) AS n FROM shopping_checks WHERE user_id = ?").get(this.userId) as { n: number };
      if (n.n > MAX_CHECKS) throw new HttpError(409, "too_many_entries");
    });
  }

  /** The ticked lines go into the stock (the missing quantity), and are unticked. One transaction. */
  buyChecked(): BuyResponse {
    const skipped: { name: string; reason: string }[] = [];
    let bought = 0;
    tx(this.db, () => {
      for (const item of this.shopping().lines.filter((l) => l.checked)) {
        const row = this.stockRow(normName(item.name));
        if (item.quantity > MAX_QUANTITY) {
          skipped.push({ name: item.name, reason: `la quantité dépasserait ${MAX_QUANTITY} ${unitLabel(item.unit)}` });
          continue;
        }
        if (!row) this.insertStock({ name: item.name, quantity: item.quantity, unit: item.unit });
        else if (row.unit !== item.unit) {
          skipped.push({ name: item.name, reason: `déjà au stock en ${unitLabel(String(row.unit))}, pas en ${unitLabel(item.unit)} (pas de conversion)` });
          continue;
        } else if (round3(Number(row.quantity) + item.quantity) > MAX_QUANTITY) {
          skipped.push({ name: item.name, reason: `le total dépasserait ${MAX_QUANTITY} ${unitLabel(item.unit)}` });
          continue;
        } else this.db.prepare("UPDATE stock_items SET quantity = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(round3(Number(row.quantity) + item.quantity), this.now(), String(row.id), this.userId);
        this.db.prepare("DELETE FROM shopping_checks WHERE user_id = ? AND name_key = ? AND unit = ?").run(this.userId, normName(item.name), item.unit);
        bought++;
      }
      this.checkStockSize();
    });
    return { bought, skipped };
  }

  // ---- Settings and structures ----

  /** What is saved, or the defaults. A stored value that no longer passes its schema falls back to the default. */
  getSettings(): SettingsResponse {
    const r = this.db.prepare("SELECT * FROM user_settings WHERE user_id = ?").get(this.userId) as Row | undefined;
    if (!r) return { settings: DEFAULT_SETTINGS, structures: DEFAULT_STRUCTURES };
    const settings = settingsSchema.safeParse({
      budgets: { breakfast: Number(r.breakfast_budget), lunch: Number(r.lunch_budget), dinner: Number(r.dinner_budget) },
      tolerance: Number(r.tolerance),
      foodsPerSplit: Number(r.foods_per_split),
    });
    let structures = DEFAULT_STRUCTURES;
    try {
      const parsed = z.strictObject({ breakfast: structuresSchema.shape.breakfast, meal: structuresSchema.shape.meal }).safeParse(JSON.parse(String(r.structures)));
      if (parsed.success) structures = parsed.data;
    } catch {
      // keep the defaults
    }
    return { settings: settings.success ? settings.data : DEFAULT_SETTINGS, structures };
  }

  private writeSettings(s: SettingsResponse) {
    const { budgets: b } = s.settings;
    this.db
      .prepare(
        `INSERT INTO user_settings (user_id, breakfast_budget, lunch_budget, dinner_budget, tolerance, foods_per_split, structures) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET breakfast_budget = excluded.breakfast_budget, lunch_budget = excluded.lunch_budget, dinner_budget = excluded.dinner_budget,
           tolerance = excluded.tolerance, foods_per_split = excluded.foods_per_split, structures = excluded.structures`,
      )
      .run(this.userId, b.breakfast, b.lunch, b.dinner, s.settings.tolerance, s.settings.foodsPerSplit, JSON.stringify(s.structures));
  }

  /** A field of the document replaces the saved value; a field left out keeps it. */
  applySettings(doc: SettingsDoc): SettingsResponse {
    return tx(this.db, () => {
      const cur = this.getSettings();
      const next = {
        settings: {
          budgets: { ...cur.settings.budgets, ...doc.budgets },
          tolerance: doc.tolerance ?? cur.settings.tolerance,
          foodsPerSplit: doc.foodsPerSplit ?? cur.settings.foodsPerSplit,
        },
        structures: cur.structures,
      };
      this.writeSettings(next);
      return next;
    });
  }

  /** A structure of the document replaces the saved one; one left out keeps it. */
  applyStructures(doc: StructuresDoc): SettingsResponse {
    return tx(this.db, () => {
      const cur = this.getSettings();
      const next = { settings: cur.settings, structures: { breakfast: doc.structures.breakfast ?? cur.structures.breakfast, meal: doc.structures.meal ?? cur.structures.meal } };
      this.writeSettings(next);
      return next;
    });
  }

  // ---- Stock ----

  listStock(): StoredStockItem[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, f.category, f.reference_quantity, f.kcal, f.standard_portion, f.min_portion, f.max_portion, f.slots AS food_slots, f.purchase_lot, f.liked AS food_liked
         FROM stock_items s LEFT JOIN foods f ON f.id = s.food_id AND f.user_id = s.user_id WHERE s.user_id = ?`,
      )
      .all(this.userId) as Row[];
    return byName(
      rows.map((r) => {
        const sheet = r.category !== null && r.category !== undefined;
        const slots = typeof r.food_slots === "string" ? SLOTS.filter((x) => String(r.food_slots).split(",").includes(x)) : [];
        return {
          id: String(r.id),
          name: String(r.name),
          quantity: Number(r.quantity),
          unit: r.unit as Ingredient["unit"],
          ...(Number(r.fresh) === 1 ? { fresh: true } : {}),
          ...(typeof r.expires_on === "string" ? { expiresOn: r.expires_on } : {}),
          ...(sheet
            ? {
                category: r.category as Food["category"],
                kcal: Number(r.kcal),
                referenceQuantity: Number(r.reference_quantity),
                standardPortion: Number(r.standard_portion),
                minPortion: Number(r.min_portion),
                maxPortion: Number(r.max_portion),
                ...(slots.length ? { slots } : {}),
                ...(r.purchase_lot !== null ? { purchaseLot: Number(r.purchase_lot) } : {}),
                ...(Number(r.food_liked) === 1 ? { liked: true } : {}),
              }
            : {}),
        };
      }),
    );
  }

  private stockRow(key: string): Row | undefined {
    return this.db.prepare("SELECT * FROM stock_items WHERE user_id = ? AND name_key = ?").get(this.userId, key) as Row | undefined;
  }

  private foodRow(key: string): Row | undefined {
    return this.db.prepare("SELECT * FROM foods WHERE user_id = ? AND name_key = ?").get(this.userId, key) as Row | undefined;
  }

  /** The sheet of the food with this name, when it is in the same unit as the line. */
  private foodIdFor(key: string, unit: string): string | null {
    const f = this.foodRow(key);
    return f && f.unit === unit ? String(f.id) : null;
  }

  private insertStock(item: StockItem2, foodId: string | null = this.foodIdFor(normName(item.name), item.unit)) {
    this.db
      .prepare("INSERT INTO stock_items (id, user_id, name, name_key, quantity, unit, fresh, expires_on, food_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), this.userId, item.name, normName(item.name), round3(item.quantity), item.unit, item.fresh ? 1 : 0, item.expiresOn ?? null, foodId, this.now());
  }

  /** Adds to an existing line; the conservation only changes when it is said, and the nearest best-before day wins. */
  private addToRow(row: Row, item: StockItem2, foodId: string | null = this.foodIdFor(String(row.name_key), String(row.unit))) {
    const fresh = item.fresh === undefined ? Number(row.fresh) : Number(item.fresh);
    // A used-up line (quantity 0) has nothing left that the old date could apply to.
    const oldDay = Number(row.quantity) > 0 && typeof row.expires_on === "string" ? row.expires_on : undefined;
    const days = [item.expiresOn, oldDay].filter((d): d is string => d !== undefined);
    const expires = days.length ? days.reduce((a, b) => (a <= b ? a : b)) : null;
    this.db
      .prepare("UPDATE stock_items SET quantity = ?, fresh = ?, expires_on = ?, food_id = COALESCE(?, food_id), updated_at = ? WHERE id = ? AND user_id = ?")
      .run(round3(Number(row.quantity) + item.quantity), fresh, expires, foodId, this.now(), String(row.id), this.userId);
  }

  /**
   * What a stock line says about its food, merged with the sheet already known. `none`: nothing to write. `skip`: the
   * line is refused, with the reason. A new food needs a category and calories, but only in a `stock@2` document:
   * a `stock@1` line has no sheet to give and is kept as it is.
   */
  private resolveSheet(item: StockItem2, strict: boolean): { skip: string } | { food?: Row; write?: Omit<Food, "name" | "unit"> } {
    const known = this.foodRow(normName(item.name));
    const given = item.category !== undefined || item.kcal !== undefined || item.standardPortion !== undefined || item.slots !== undefined || item.purchaseLot !== undefined || item.liked !== undefined;
    if (!given && !strict) return {}; // a stock@1 line has no sheet to give: kept as it is, linked only if the unit matches
    if (known && known.unit !== item.unit) return { skip: `fiche déjà enregistrée en ${unitLabel(String(known.unit))}, pas en ${unitLabel(item.unit)} (pas de conversion)` };
    if (!known && Number((this.db.prepare("SELECT COUNT(*) AS n FROM foods WHERE user_id = ?").get(this.userId) as { n: number }).n) >= MAX_STOCK_ITEMS)
      return { skip: `trop de fiches d'aliments (${MAX_STOCK_ITEMS} au plus)` };
    if (!known && (item.category === undefined || item.kcal === undefined || item.referenceQuantity === undefined))
      return { skip: "première apparition de cet aliment : la catégorie et les calories sont obligatoires (ex. `| légumes | 34 kcal/100 g`)" };
    if (known && !given) return { food: known };
    const oldSlots = typeof known?.slots === "string" ? SLOTS.filter((x) => String(known.slots).split(",").includes(x)) : undefined;
    const referenceQuantity = item.referenceQuantity ?? Number(known!.reference_quantity);
    const portions =
      item.standardPortion !== undefined
        ? item.minPortion !== undefined && item.maxPortion !== undefined
          ? { standardPortion: item.standardPortion, minPortion: item.minPortion, maxPortion: item.maxPortion }
          : defaultPortions(item.unit, item.standardPortion)
        : known
          ? { standardPortion: Number(known.standard_portion), minPortion: Number(known.min_portion), maxPortion: Number(known.max_portion) }
          : defaultPortions(item.unit, referenceQuantity);
    const slots = item.slots ?? oldSlots;
    const purchaseLot = item.purchaseLot ?? (known && known.purchase_lot !== null ? Number(known.purchase_lot) : undefined);
    const write = {
      category: item.category ?? (known!.category as Food["category"]),
      referenceQuantity,
      kcal: item.kcal ?? Number(known!.kcal),
      ...portions,
      ...(slots?.length ? { slots } : {}),
      ...(purchaseLot !== undefined ? { purchaseLot } : {}),
      liked: item.liked ?? (known ? Number(known.liked) === 1 : false),
    };
    const checked = foodSchema.safeParse({ ...write, name: item.name, unit: item.unit });
    if (!checked.success) return { skip: fromZod(checked.error).map(formatIssue).join(" ; ") };
    return { write, ...(known ? { food: known } : {}) };
  }

  /** Creates or updates a food sheet, and links the stock line of that name. Returns the sheet id. */
  private writeFood(item: StockItem2, w: Omit<Food, "name" | "unit">, known: Row | undefined): string {
    const slots = w.slots?.length ? w.slots.join(",") : null;
    const id = known ? String(known.id) : randomUUID();
    if (known)
      this.db
        .prepare("UPDATE foods SET name = ?, category = ?, reference_quantity = ?, kcal = ?, standard_portion = ?, min_portion = ?, max_portion = ?, slots = ?, purchase_lot = ?, liked = ?, updated_at = ? WHERE id = ? AND user_id = ?")
        .run(item.name, w.category, w.referenceQuantity, w.kcal, w.standardPortion, w.minPortion, w.maxPortion, slots, w.purchaseLot ?? null, w.liked ? 1 : 0, this.now(), id, this.userId);
    else
      this.db
        .prepare("INSERT INTO foods (id, user_id, name, name_key, category, unit, reference_quantity, kcal, standard_portion, min_portion, max_portion, slots, purchase_lot, liked, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, this.userId, item.name, normName(item.name), w.category, item.unit, w.referenceQuantity, w.kcal, w.standardPortion, w.minPortion, w.maxPortion, slots, w.purchaseLot ?? null, w.liked ? 1 : 0, this.now());
    this.db.prepare("UPDATE stock_items SET food_id = ? WHERE user_id = ? AND name_key = ? AND unit = ?").run(id, this.userId, normName(item.name), item.unit);
    return id;
  }

  private checkStockSize() {
    const n = this.db.prepare("SELECT COUNT(*) AS n FROM stock_items WHERE user_id = ?").get(this.userId) as { n: number };
    if (n.n > MAX_STOCK_ITEMS) throw new HttpError(409, "too_many_items");
  }

  /**
   * `sheets` writes the food sheets only. `replace` erases the current quantities first (the food sheets stay: calories are never asked twice);
   * `add` sums quantities. All or nothing, except lines refused one by one with their reason.
   */
  importStock(doc: AnyStockDoc, mode: StockSheetsMode): StockImportResult {
    let added = 0;
    let updated = 0;
    const skipped: { name: string; reason: string }[] = [];
    const strict = doc.format === STOCK2_FORMAT;
    tx(this.db, () => {
      if (mode === "replace") this.db.prepare("DELETE FROM stock_items WHERE user_id = ?").run(this.userId);
      for (const item of doc.items as StockItem2[]) {
        const row = this.stockRow(normName(item.name));
        if (mode === "sheets") {
          // Only the sheet: the quantity of the line is whatever the person already has.
          if (row && row.unit !== item.unit) {
            skipped.push({ name: item.name, reason: `déjà au stock en ${unitLabel(String(row.unit))}, pas en ${unitLabel(item.unit)} (pas de conversion)` });
            continue;
          }
          const sheet = this.resolveSheet(item, true);
          if ("skip" in sheet) skipped.push({ name: item.name, reason: sheet.skip });
          else if (!sheet.write) skipped.push({ name: item.name, reason: "aucune fiche à enregistrer : donne la catégorie et les calories" });
          else {
            this.writeFood(item, sheet.write, sheet.food);
            updated++;
          }
          continue;
        }
        if (row && row.unit !== item.unit) {
          skipped.push({ name: item.name, reason: `déjà au stock en ${unitLabel(String(row.unit))}, pas en ${unitLabel(item.unit)} (pas de conversion)` });
          continue;
        }
        if (row && round3(Number(row.quantity) + item.quantity) > MAX_QUANTITY) {
          skipped.push({ name: item.name, reason: `le total dépasserait ${MAX_QUANTITY} ${unitLabel(item.unit)}` });
          continue;
        }
        const sheet = this.resolveSheet(item, strict);
        if ("skip" in sheet) {
          skipped.push({ name: item.name, reason: sheet.skip });
          continue;
        }
        const foodId = sheet.write ? this.writeFood(item, sheet.write, sheet.food) : sheet.food && sheet.food.unit === item.unit ? String(sheet.food.id) : null;
        if (!row) {
          this.insertStock(item, foodId);
          added++;
        } else {
          this.addToRow(row, item, foodId);
          updated++;
        }
      }
      this.checkStockSize();
    });
    return { added, updated, skipped, items: this.listStock() };
  }

  /** Adds to a line, or creates it. Another unit for the same ingredient is refused. */
  addStock(item: StockItem2): StoredStockItem[] {
    tx(this.db, () => {
      const row = this.stockRow(normName(item.name));
      if (!row) this.insertStock(item);
      else if (row.unit !== item.unit) throw new HttpError(409, "unit_conflict");
      else if (round3(Number(row.quantity) + item.quantity) > MAX_QUANTITY) throw new HttpError(409, "quantity_too_large");
      else this.addToRow(row, item);
      this.checkStockSize();
    });
    return this.listStock();
  }

  /** Sets a quantity. 0 keeps the line ("épuisé"): a known article stays in the list; only `deleteStock` removes it. */
  updateStock(id: string, patch: { quantity?: number | undefined; fresh?: boolean | undefined }): StoredStockItem[] {
    const quantity = patch.quantity === undefined ? null : round3(patch.quantity);
    const fresh = patch.fresh === undefined ? null : Number(patch.fresh);
    const r = this.db.prepare("UPDATE stock_items SET quantity = COALESCE(?, quantity), fresh = COALESCE(?, fresh), updated_at = ? WHERE id = ? AND user_id = ?").run(quantity, fresh, this.now(), id, this.userId);
    if (Number(r.changes) === 0) throw new HttpError(404, "item_not_found");
    return this.listStock();
  }

  deleteStock(id: string): StoredStockItem[] {
    const r = this.db.prepare("DELETE FROM stock_items WHERE id = ? AND user_id = ?").run(id, this.userId);
    if (Number(r.changes) === 0) throw new HttpError(404, "item_not_found");
    return this.listStock();
  }
}
