import {
  addStockBodySchema,
  planRangeSchema,
  mealPointSchema,
  shoppingCheckBodySchema,
  doneBodySchema,
  formatIssue,
  likeBodySchema,
  importStockBodySchema,
  patchStockBodySchema,
  saveBarcodeBodySchema,
  scanBodySchema,
  validateStockDoc,
  validateSettingsDoc,
  validateStructuresDoc,
  docBodySchema,
  proposalQuerySchema,
  expenditureBodySchema,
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

  app.put<{ Params: { id: string } }>("/api/meals/:id/like", async (req) => ({ meals: data(req).setLiked(req.params.id, parse(likeBodySchema, req.body).liked) }));

  app.delete<{ Params: { id: string } }>("/api/meals/:id", async (req) => {
    const d = data(req);
    d.deleteMeal(req.params.id);
    return { meals: d.listMeals() };
  });

  // ---- Generated meals: proposals of the moment, replacement, "done" and "like" ----

  /** The expenditure of one day, which the dinner budget follows (`kcal: null`: the average again). */
  app.put("/api/expenditure", async (req) => {
    const b = parse(expenditureBodySchema, req.body);
    data(req).setExpenditure(b.day, b.kcal);
    return { ok: true };
  });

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

  /** "J'aime" after eating: the meal noted for that day and slot becomes a recipe. */
  app.post("/api/proposals/like-eaten", async (req) => {
    const b = parse(doneBodySchema, req.body);
    return { meals: data(req).likeEaten(b.slot, b.day) };
  });

  app.post<{ Params: { id: string } }>("/api/meals/:id/done", async (req) => {
    const body = parse(doneBodySchema, req.body);
    return data(req).markDone(req.params.id, body.slot, body.day);
  });

  // ---- Shopping list (the browser says which meal is the current one) ----

  /** The first and the last meal to shop for (a sliding week at most). */
  app.put("/api/shopping/range", async (req) => ({ range: data(req).setRange(parse(planRangeSchema, req.body)) }));

  app.get("/api/shopping", async (req) => data(req).shopping(parse(mealPointSchema, req.query)));

  app.put("/api/shopping/check", async (req) => {
    const b = parse(shoppingCheckBodySchema, req.body);
    data(req).setCheck(b.name, b.unit, b.checked);
    return { ok: true };
  });

  app.post("/api/shopping/buy", async (req) => data(req).buyChecked(parse(mealPointSchema, req.body)));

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

  app.get("/api/barcodes", async (req) => ({ barcodes: data(req).listBarcodes() }));
  app.put("/api/barcodes", async (req) => ({ barcodes: data(req).saveBarcode(parse(saveBarcodeBodySchema, req.body)) }));
  app.delete<{ Params: { code: string } }>("/api/barcodes/:code", async (req) => ({ barcodes: data(req).deleteBarcode(req.params.code) }));
  app.post("/api/stock/scan", async (req) => data(req).scanIntoStock(parse(scanBodySchema, req.body)));

  app.patch<{ Params: { id: string } }>("/api/stock/:id", async (req) => ({
    items: data(req).updateStock(req.params.id, parse(patchStockBodySchema, req.body)),
  }));

  app.delete<{ Params: { id: string } }>("/api/stock/:id", async (req) => ({ items: data(req).deleteStock(req.params.id) }));
}
