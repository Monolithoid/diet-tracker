import {
  addStockBodySchema,
  buyBodySchema,
  generatePlanBodySchema,
  planPutBodySchema,
  planRangeSchema,
  planSlotParamsSchema,
  shoppingCheckBodySchema,
  doneBodySchema,
  formatIssue,
  suggest,
  suggestionQuerySchema,
  type SuggestionResponse,
  importMealsBodySchema,
  likeBodySchema,
  updateMealBodySchema,
  importStockBodySchema,
  patchStockBodySchema,
  validateMealsDoc,
  validateStockDoc,
  validateSettingsDoc,
  validateStructuresDoc,
  docBodySchema,
  proposalQuerySchema,
  composedBodySchema,
  composedNamedBodySchema,
  replaceBodySchema,
  type ProposalsResponse,
  type FormatIssue,
} from "@diet/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodType } from "zod";
import type { DB } from "./db";
import { HttpError, type User } from "./service";
import { UserData } from "./userData";

/** Pasted documents can be large (500 meals); everything else keeps the small default limit. */
const IMPORT_LIMIT = 1024 * 1024;

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, "invalid_request");
  return r.data;
}

function documentIssues(issues: FormatIssue[]): never {
  throw new HttpError(400, "invalid_document", issues.map(formatIssue));
}

/** A person's meals and stock. Every route works on the signed-in user's own data, through `UserData`. */
export function registerDataRoutes(app: FastifyInstance, db: DB, now: () => number, me: (req: FastifyRequest) => User) {
  const data = (req: FastifyRequest) => new UserData(db, me(req).id, now);

  app.get("/api/meals", async (req) => ({ meals: data(req).listMeals() }));

  app.post("/api/meals/import", { bodyLimit: IMPORT_LIMIT }, async (req) => {
    const body = parse(importMealsBodySchema, req.body);
    const doc = validateMealsDoc(body.doc);
    if (!doc.ok) documentIssues(doc.issues);
    return data(req).importMeals(doc.value, body.mode);
  });

  /** Edit one meal: the body is a meals document with exactly one meal. */
  app.put<{ Params: { id: string } }>("/api/meals/:id", async (req) => {
    const doc = validateMealsDoc(parse(updateMealBodySchema, req.body).doc);
    if (!doc.ok) documentIssues(doc.issues);
    if (doc.value.meals.length !== 1) throw new HttpError(400, "invalid_request");
    return { meals: data(req).updateMeal(req.params.id, doc.value.meals[0]!) };
  });

  app.put<{ Params: { id: string } }>("/api/meals/:id/like", async (req) => ({ meals: data(req).setLiked(req.params.id, parse(likeBodySchema, req.body).liked) }));

  app.delete<{ Params: { id: string } }>("/api/meals/:id", async (req) => {
    const d = data(req);
    d.deleteMeal(req.params.id);
    return { meals: d.listMeals() };
  });

  /** The meals for a slot, best first (rules in `planner.ts`). The browser sends its own slot and day. */
  app.get("/api/suggestion", async (req): Promise<SuggestionResponse> => {
    const q = parse(suggestionQuerySchema, req.query);
    const d = data(req);
    return { slot: q.slot, day: q.day, candidates: suggest({ meals: d.listMeals(), stock: d.listStock(), slot: q.slot, day: q.day, lastDone: d.lastDone(q.day), ...(q.pick ? { pick: q.pick } : {}) }) };
  });

  // ---- Generated meals: proposals of the moment, replacement, "done" and "like" ----

  app.get("/api/proposals", async (req): Promise<ProposalsResponse> => {
    const q = parse(proposalQuerySchema, req.query);
    return data(req).proposals(q.slot, q.day);
  });
  app.post("/api/proposals/replace", async (req) => {
    const b = parse(replaceBodySchema, req.body);
    const d = data(req);
    return b.by === undefined ? { options: d.replacementNames(b.slot, b.day, b.items, b.ingredient) } : { proposal: d.replaceIn(b.slot, b.day, b.items, b.ingredient, b.by) };
  });
  app.post("/api/proposals/done", async (req) => {
    const b = parse(composedNamedBodySchema, req.body);
    return data(req).doneComposed(b.slot, b.day, b.name, b.items);
  });
  app.post("/api/proposals/like", async (req) => {
    const b = parse(composedNamedBodySchema, req.body);
    return { meals: data(req).likeComposed(b.slot, b.day, b.name, b.items) };
  });

  app.post<{ Params: { id: string } }>("/api/meals/:id/done", async (req) => {
    const body = parse(doneBodySchema, req.body);
    return data(req).markDone(req.params.id, body.slot, body.day);
  });

  // ---- Plan of the week and shopping list (the browser says which day is today) ----

  app.get("/api/plan", async (req) => {
    const d = data(req);
    return { range: d.getRange(), entries: d.planEntries() };
  });

  /** The first and the last meal to plan (a sliding week at most). */
  app.put("/api/plan/range", async (req) => {
    const d = data(req);
    const range = d.setRange(parse(planRangeSchema, req.body));
    return { range, entries: d.planEntries() };
  });

  app.post("/api/plan/generate", async (req) => {
    const { from } = parse(generatePlanBodySchema, req.body);
    return { entries: data(req).generatePlan(from) };
  });

  app.put<{ Params: { day: string; slot: string } }>("/api/plan/:day/:slot", async (req) => {
    const p = parse(planSlotParamsSchema, req.params);
    const body = parse(planPutBodySchema, req.body);
    data(req).setPlanEntry(p.day, p.slot, body.mealId, body.from);
    return { ok: true };
  });

  app.delete<{ Params: { day: string; slot: string } }>("/api/plan/:day/:slot", async (req) => {
    const p = parse(planSlotParamsSchema, req.params);
    data(req).removePlanEntry(p.day, p.slot);
    return { ok: true };
  });

  app.get("/api/shopping", async (req) => data(req).shopping());

  app.put("/api/shopping/check", async (req) => {
    const b = parse(shoppingCheckBodySchema, req.body);
    data(req).setCheck(b.name, b.unit, b.checked);
    return { ok: true };
  });

  app.post("/api/shopping/buy", async (req) => {
    parse(buyBodySchema, req.body ?? {});
    return data(req).buyChecked();
  });

  /** Budgets and meal structures: health data of one person, only ever read back to them. */
  app.get("/api/settings", async (req) => data(req).getSettings());
  app.post("/api/settings/import", async (req) => {
    const doc = validateSettingsDoc(parse(docBodySchema, req.body).doc);
    if (!doc.ok) documentIssues(doc.issues);
    return data(req).applySettings(doc.value);
  });
  app.post("/api/structures/import", async (req) => {
    const doc = validateStructuresDoc(parse(docBodySchema, req.body).doc);
    if (!doc.ok) documentIssues(doc.issues);
    return data(req).applyStructures(doc.value);
  });

  app.get("/api/stock", async (req) => ({ items: data(req).listStock() }));

  app.post("/api/stock/import", { bodyLimit: IMPORT_LIMIT }, async (req) => {
    const body = parse(importStockBodySchema, req.body);
    const doc = validateStockDoc(body.doc);
    if (!doc.ok) documentIssues(doc.issues);
    return data(req).importStock(doc.value, body.mode);
  });

  app.post("/api/stock", async (req, reply) => {
    const item = parse(addStockBodySchema, req.body);
    return reply.status(201).send({ items: data(req).addStock(item) });
  });

  app.patch<{ Params: { id: string } }>("/api/stock/:id", async (req) => ({
    items: data(req).updateStock(req.params.id, parse(patchStockBodySchema, req.body)),
  }));

  app.delete<{ Params: { id: string } }>("/api/stock/:id", async (req) => ({ items: data(req).deleteStock(req.params.id) }));
}
