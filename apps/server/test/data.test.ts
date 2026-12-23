import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { normName, exampleStock, exampleStock2, type AnyStockDoc, type MealsDoc, type StockDoc } from "@diet/shared";
import { MAX_MEALS } from "../src/userData";
import { ADMIN, PUBLIC_URL, clock, makeApp, resetClock, signIn } from "./helpers";

beforeEach(resetClock);

type Ctx = Awaited<ReturnType<typeof makeApp>>;
const send = (ctx: Ctx, cookie: string, method: string, url: string, payload?: unknown) =>
  ctx.app.inject({ method, url, headers: { cookie, origin: PUBLIC_URL }, ...(payload === undefined ? {} : { payload }) } as never);

async function people() {
  const ctx = await makeApp();
  ctx.service.invite("alice@example.test");
  ctx.service.invite("bob@example.test");
  const alice = (await signIn(ctx.app, ctx.google, "alice@example.test")).cookie;
  const bob = (await signIn(ctx.app, ctx.google, "bob@example.test")).cookie;
  const admin = (await signIn(ctx.app, ctx.google, ADMIN)).cookie;
  return { ...ctx, alice, bob, admin };
}

/** Three invented meals, as the old import used to create them. */
const exampleMeals: MealsDoc = {
  format: "diet-tracker/meals@1",
  meals: [
    { name: "Riz sauté aux légumes", slots: ["lunch", "dinner"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "œuf", quantity: 2, unit: "piece" }, { name: "carotte", quantity: 1, unit: "piece" }, { name: "huile d'olive", quantity: 10, unit: "ml" }] },
    { name: "Flocons d'avoine au lait", slots: ["breakfast"], ingredients: [{ name: "flocons d'avoine", quantity: 50, unit: "g" }, { name: "lait", quantity: 200, unit: "ml" }] },
    { name: "Omelette et salade", slots: ["lunch", "dinner"], ingredients: [{ name: "œuf", quantity: 3, unit: "piece" }, { name: "salade verte", quantity: 80, unit: "g" }] },
  ],
};
const meals = (names: string[], slots: ("breakfast" | "lunch" | "dinner")[] = ["lunch"]): MealsDoc => ({
  format: "diet-tracker/meals@1",
  meals: names.map((name) => ({ name, slots, ingredients: [{ name: "riz", quantity: 80, unit: "g" }] })),
});
const stock = (items: [string, number, "g" | "ml" | "piece"][]): StockDoc => ({
  format: "diet-tracker/stock@1",
  items: items.map(([name, quantity, unit]) => ({ name, quantity, unit })),
});
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Old recipes (origin `legacy`) are only history now and there is no way left to import them: the tests put them
 * straight into the database. Returns the person's meals, like the old import did.
 */
async function seed(ctx: Ctx, cookie: string, doc: MealsDoc, extra: { liked?: boolean } = {}): Promise<Json> {
  const me = ((await send(ctx, cookie, "GET", "/api/me")).json() as Json).id as string;
  const insertMeal = ctx.db.prepare("INSERT INTO meals (id, user_id, name, name_key, breakfast, lunch, dinner, liked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)");
  const insertIng = ctx.db.prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const m of doc.meals) {
    const id = randomUUID();
    insertMeal.run(id, me, m.name, normName(m.name), +m.slots.includes("breakfast"), +m.slots.includes("lunch"), +m.slots.includes("dinner"), +!!extra.liked);
    m.ingredients.forEach((i, k) => insertIng.run(me, id, k, i.name, normName(i.name), i.quantity, i.unit));
  }
  return (await send(ctx, cookie, "GET", "/api/meals")).json() as Json;
}

describe("who can reach the data", () => {
  it("every data route needs a session", async () => {
    const { app } = await makeApp();
    const routes: [string, string][] = [
      ["GET", "/api/meals"], ["DELETE", "/api/meals/x"], ["POST", "/api/proposals/like-eaten"],
      ["GET", "/api/stock"], ["POST", "/api/stock/import"], ["POST", "/api/stock"], ["PATCH", "/api/stock/x"], ["DELETE", "/api/stock/x"],
      ["GET", "/api/barcodes"], ["PUT", "/api/barcodes"], ["DELETE", "/api/barcodes/12345678"], ["POST", "/api/stock/scan"],
    ];
    for (const [method, url] of routes) expect((await app.inject({ method, url } as never)).statusCode, `${method} ${url}`).toBe(401);
  });

  it("refuses a stock change made from a stale quantity, and keeps the current one", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    const item = (((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items as Json[])[0]!;
    const url = `/api/stock/${item.id}`;
    await send(ctx, ctx.alice, "PATCH", url, { quantity: 3 }); // another device
    const stale = await send(ctx, ctx.alice, "PATCH", url, { quantity: 9, expectedQuantity: item.quantity });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "stock_changed" });
    expect((((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items as Json[]).find((i) => i.id === item.id)!.quantity).toBe(3);
    expect((await send(ctx, ctx.alice, "PATCH", url, { quantity: 9, expectedQuantity: 3 })).statusCode).toBe(200);
    expect((await send(ctx, ctx.alice, "PATCH", url, { fresh: true })).statusCode).toBe(200); // no expectation: unchanged behaviour
  });

  it("changes every detail of a stock line, and the sheet lives on the food", async () => {
    const ctx = await people();
    const get = async () => (((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items as Json[]).find((i) => i.name === "riz")!;
    await send(ctx, ctx.alice, "POST", "/api/stock", { name: "riz", quantity: 500, unit: "g" });
    const line = await get();
    const url = `/api/stock/${line.id}`;
    // A line without a sheet cannot get half of one.
    expect((await send(ctx, ctx.alice, "PATCH", url, { purchaseLot: 500 })).statusCode).toBe(422);
    const sheet = { category: "starches", kcal: 350, referenceQuantity: 100, standardPortion: 80, slots: ["lunch", "dinner"], purchaseLot: 500, liked: true, expiresOn: "2027-03-01" };
    expect((await send(ctx, ctx.alice, "PATCH", url, sheet)).statusCode).toBe(200);
    expect(await get()).toMatchObject({ ...sheet, quantity: 500, minPortion: 40, maxPortion: 160 }); // limits follow the standard portion
    // One field at a time, the rest is kept; null clears.
    await send(ctx, ctx.alice, "PATCH", url, { kcal: 360 });
    await send(ctx, ctx.alice, "PATCH", url, { slots: null, purchaseLot: null, expiresOn: null, minPortion: 20 });
    const after = await get();
    expect(after).toMatchObject({ kcal: 360, category: "starches", standardPortion: 80, minPortion: 20, maxPortion: 160, liked: true });
    expect(after.slots).toBeUndefined();
    expect(after.purchaseLot).toBeUndefined();
    expect(after.expiresOn).toBeUndefined();
    // Incoherent portions are refused, and nothing is half-written.
    const bad = await send(ctx, ctx.alice, "PATCH", url, { minPortion: 500 });
    expect(bad.statusCode).toBe(422);
    expect((await get()).minPortion).toBe(20);
    // Someone else's line stays out of reach.
    expect((await send(ctx, ctx.bob, "PATCH", url, { kcal: 1 })).statusCode).toBe(404);
  });

  it("A's data is invisible to B, and B cannot change or delete it", async () => {
    const ctx = await people();
    const { alice, bob } = ctx;
    const a = await seed(ctx, alice, exampleMeals);
    await send(ctx, alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    const aStock = ((await send(ctx, alice, "GET", "/api/stock")).json() as Json).items as Json[];

    expect(((await send(ctx, bob, "GET", "/api/meals")).json() as Json).meals).toEqual([]);
    expect(((await send(ctx, bob, "GET", "/api/stock")).json() as Json).items).toEqual([]);

    const mealId = a.meals[0].id as string;
    expect((await send(ctx, bob, "DELETE", `/api/meals/${mealId}`)).statusCode).toBe(404);
    expect((await send(ctx, bob, "DELETE", `/api/stock/${aStock[0]!.id}`)).statusCode).toBe(404);
    expect((await send(ctx, bob, "PATCH", `/api/stock/${aStock[0]!.id}`, { quantity: 1 })).statusCode).toBe(404);
    expect((await send(ctx, bob, "PATCH", `/api/stock/${aStock[0]!.id}`, { quantity: 0 })).statusCode).toBe(404); // 0 would delete
    expect((await send(ctx, bob, "PATCH", `/api/stock/${aStock[0]!.id}`, { quantity: 1, expectedQuantity: aStock[0]!.quantity })).statusCode).toBe(404); // not 409: nothing is revealed

    // Nothing changed for A.
    expect(((await send(ctx, alice, "GET", "/api/meals")).json() as Json).meals).toHaveLength(3);
    expect(((await send(ctx, alice, "GET", "/api/stock")).json() as Json).items).toEqual(aStock);
  });

  it("the same names in two accounts are two separate sets", async () => {
    const ctx = await people();
    await seed(ctx, ctx.alice, meals(["Riz"]));
    await seed(ctx, ctx.bob, meals(["Riz"], ["dinner"]));
    await send(ctx, ctx.bob, "POST", "/api/stock/import", { doc: stock([["riz", 5, "g"]]), mode: "replace" });
    const a = ((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals as Json[];
    const b = ((await send(ctx, ctx.bob, "GET", "/api/meals")).json() as Json).meals as Json[];
    expect(a[0]!.slots).toEqual(["lunch"]);
    expect(b[0]!.slots).toEqual(["dinner"]);
    expect(((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items).toEqual([]);
  });

  it("an administrator has no way to read someone's meals or stock", async () => {
    const ctx = await people();
    await seed(ctx, ctx.alice, exampleMeals);
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    expect(((await send(ctx, ctx.admin, "GET", "/api/meals")).json() as Json).meals).toEqual([]); // the admin's own
    const users = (await send(ctx, ctx.admin, "GET", "/api/admin/users")).json() as Json;
    for (const u of users.users) expect(Object.keys(u).sort()).toEqual(["active", "avatar", "createdAt", "email", "id", "lastLoginAt", "lastSeenAt", "nickname", "role"]);
    expect(JSON.stringify(users)).not.toMatch(/riz|œuf|carotte/);
  });

  it("deleting an account deletes its meals and stock, and nobody else's", async () => {
    const ctx = await people();
    for (const c of [ctx.alice, ctx.bob]) {
      await seed(ctx, c, exampleMeals);
      await send(ctx, c, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    }
    const count = (t: string) => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect([count("meals"), count("meal_ingredients"), count("stock_items")]).toEqual([6, 16, 8]);
    expect((await send(ctx, ctx.alice, "DELETE", "/api/me", { confirm: "alice@example.test" })).statusCode).toBe(204);
    expect([count("meals"), count("meal_ingredients"), count("stock_items")]).toEqual([3, 8, 4]);
    expect(((await send(ctx, ctx.bob, "GET", "/api/meals")).json() as Json).meals).toHaveLength(3);
  });

  it("only userData.ts reads or writes these tables", () => {
    const dir = join(__dirname, "../src");
    const offenders: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts") && !["userData.ts", "db.ts"].includes(n))) {
      if (/\b(FROM|INTO|UPDATE|JOIN|TABLE)\s+(meals|meal_ingredients|stock_items|meal_log|plan_entries|plan_settings|shopping_checks|foods|user_settings|meal_log_items|barcodes)\b/i.test(readFileSync(join(dir, f), "utf8"))) offenders.push(f);
    }
    expect(offenders, "go through UserData instead").toEqual([]);
  });
});

describe("meals", () => {
  it("there is no way left to import meals", async () => {
    const ctx = await people();
    expect((await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" })).statusCode).toBe(404);
    expect((await send(ctx, ctx.alice, "PUT", "/api/meals/x", { doc: exampleMeals })).statusCode).toBe(404);
  });

  it("deletes a meal with its ingredients", async () => {
    const ctx = await people();
    const r = await seed(ctx, ctx.alice, exampleMeals);
    const after = (await send(ctx, ctx.alice, "DELETE", `/api/meals/${r.meals[0].id}`)).json() as Json;
    expect(after.meals).toHaveLength(2);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM meal_ingredients").get() as { n: number }).n).toBe(after.meals.flatMap((m: Json) => m.ingredients).length);
    expect((await send(ctx, ctx.alice, "DELETE", `/api/meals/${r.meals[0].id}`)).statusCode).toBe(404);
  });

  it("is all or nothing: past the limit, a liked meal is not added", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: { format: "diet-tracker/stock@2", items: [{ name: "riz", quantity: 100, unit: "g", category: "starches", kcal: 350, referenceQuantity: 100 }] }, mode: "replace" });
    await seed(ctx, ctx.alice, meals(Array.from({ length: MAX_MEALS }, (_, i) => `M${i}`)));
    const r = await send(ctx, ctx.alice, "POST", "/api/proposals/like", { slot: "lunch", day: "2026-12-21", name: "Riz", items: [{ name: "riz", quantity: 80, unit: "g" }] });
    expect([r.statusCode, r.json()]).toEqual([409, { error: "too_many_meals" }]);
    expect(((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals).toHaveLength(MAX_MEALS);
  });
});

describe("stock", () => {
  it("replaces the stock, or adds to it", async () => {
    const ctx = await people();
    const imp = async (doc: AnyStockDoc, mode: string) => (await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc, mode })).json() as Json;
    const a = await imp(stock([["riz", 500, "g"], ["lait", 1000, "ml"]]), "replace");
    expect([a.added, a.updated, a.skipped]).toEqual([2, 0, []]);
    const b = await imp(stock([["Riz", 250, "g"], ["œuf", 6, "piece"]]), "add");
    expect([b.added, b.updated]).toEqual([1, 1]);
    expect(b.items.map((i: Json) => [i.name, i.quantity])).toEqual([["lait", 1000], ["œuf", 6], ["riz", 750]]);
    const c = await imp(stock([["sel", 1, "g"]]), "replace");
    expect(c.items.map((i: Json) => i.name)).toEqual(["sel"]);
  });

  it("skips a line whose unit differs from the stock, and says why, without conversion", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["lait", 1000, "ml"]]), mode: "replace" });
    const r = (await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["Lait", 2, "piece"], ["riz", 1, "g"]]), mode: "add" })).json() as Json;
    expect(r.skipped).toEqual([{ name: "Lait", reason: "déjà au stock en ml, pas en pièce (pas de conversion)" }]);
    expect(r.items.map((i: Json) => [i.name, i.quantity, i.unit])).toEqual([["lait", 1000, "ml"], ["riz", 1, "g"]]);
  });

  it("adds by hand, refuses another unit, and keeps decimals clean", async () => {
    const ctx = await people();
    const add = (name: string, quantity: number, unit = "g") => send(ctx, ctx.alice, "POST", "/api/stock", { name, quantity, unit });
    expect((await add("sucre", 0.1)).statusCode).toBe(201);
    const r = (await add("Sucre", 0.2)).json() as Json;
    expect(r.items[0].quantity).toBe(0.3); // not 0.30000000000000004
    expect((await add("sucre", 1, "ml")).json()).toEqual({ error: "unit_conflict" });
    expect((await add("x", 0)).statusCode).toBe(400);
    expect((await add("x", 1, "cuillère")).statusCode).toBe(400);
    expect((await add("x\ny", 1)).statusCode).toBe(400);
  });

  it("sets a quantity; zero keeps the line, only delete removes it; unknown or invalid is refused", async () => {
    const ctx = await people();
    const items = ((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["riz", 500, "g"], ["sel", 5, "g"]]), mode: "replace" })).json() as Json).items as Json[];
    const patch = (id: string, quantity: unknown) => send(ctx, ctx.alice, "PATCH", `/api/stock/${id}`, { quantity });
    expect(((await patch(items[0]!.id, 125.5)).json() as Json).items[0].quantity).toBe(125.5);
    const zero = ((await patch(items[0]!.id, 0)).json() as Json).items as Json[];
    expect(zero.map((i) => [i.name, i.quantity])).toEqual([["riz", 0], ["sel", 5]]); // a known article stays, used up
    expect((await patch(items[0]!.id, 3)).statusCode).toBe(200); // and can be filled again
    expect((await patch(items[1]!.id, -1)).statusCode).toBe(400);
    expect((await patch(items[1]!.id, "lots")).statusCode).toBe(400);
    expect((await send(ctx, ctx.alice, "PATCH", `/api/stock/${items[1]!.id}`, { quantity: 1, name: "x" })).statusCode).toBe(400);
    expect(((await send(ctx, ctx.alice, "DELETE", `/api/stock/${items[1]!.id}`)).json() as Json).items.map((i: Json) => i.name)).toEqual(["riz"]);
    const gone = ((await send(ctx, ctx.alice, "DELETE", `/api/stock/${items[0]!.id}`)).json() as Json).items;
    expect(gone).toEqual([]);
    expect((await patch(items[0]!.id, 1)).statusCode).toBe(404);
  });
});

describe("documents sent to the server", () => {
  it("are checked again: schema and duplicates, with readable problems", async () => {
    const ctx = await people();
    const bad = { format: "diet-tracker/stock@1", items: [{ name: "riz", quantity: 1, unit: "g" }, { name: "Riz", quantity: 2, unit: "g" }, { name: "x", quantity: -1, unit: "kg" }] };
    const r = await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: bad, mode: "add" });
    expect(r.statusCode).toBe(400);
    const body = r.json() as Json;
    expect(body.error).toBe("invalid_document");
    expect(body.detail.some((l: string) => l.startsWith("article n°3, unité"))).toBe(true);
    expect(((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items).toEqual([]); // nothing stored
  });

  it("refuse a bad envelope or an unknown mode", async () => {
    const ctx = await people();
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "merge" })).statusCode).toBe(400);
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock })).statusCode).toBe(400);
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "add", extra: 1 })).statusCode).toBe(400);
  });

  it("accept a large paste but refuse an absurd one", async () => {
    const ctx = await people();
    const big = stock(Array.from({ length: 900 }, (_, i) => [`article numéro ${i} avec un nom assez long pour peser dans le corps`, 1, "g"] as [string, number, "g"]));
    expect(JSON.stringify({ doc: big }).length).toBeGreaterThan(64 * 1024); // beyond the default body limit
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: big, mode: "add" })).statusCode).toBe(200);
    const huge = { doc: { format: "diet-tracker/stock@1", pad: "x".repeat(2 * 1024 * 1024) }, mode: "add" };
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", huge)).statusCode).toBe(413);
  });

  it("store hostile text as plain text", async () => {
    const ctx = await people();
    const evil = "x'); DROP TABLE meals; --<script>alert(1)</script>";
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([[evil, 1, "g"]]), mode: "replace" });
    const items = ((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items as Json[];
    expect(items[0]!.name).toBe(evil);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM meals").get() as { n: number }).n).toBe(0); // the table still exists
  });
});

describe("review fixes", () => {
  it("never stores a quantity the format would refuse", async () => {
    const ctx = await people();
    const add = (q: number) => send(ctx, ctx.alice, "POST", "/api/stock", { name: "riz", quantity: q, unit: "g" });
    expect((await add(60000)).statusCode).toBe(201);
    const r = await add(60000);
    expect([r.statusCode, r.json()]).toEqual([409, { error: "quantity_too_large" }]);
    const imp = (await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["riz", 50000, "g"]]), mode: "add" })).json() as Json;
    expect(imp.skipped[0].reason).toMatch(/dépasserait 100000/);
    expect(imp.items[0].quantity).toBe(60000);
  });

  it("treats the same text in two Unicode forms as one name", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/stock", { name: "café", quantity: 1, unit: "g" });
    const r = (await send(ctx, ctx.alice, "POST", "/api/stock", { name: "café", quantity: 1, unit: "g" })).json() as Json;
    expect(r.items).toHaveLength(1);
    expect(r.items[0].quantity).toBe(2);
  });
});

describe("done: the stock goes down", () => {
  const DAY = "2026-12-16";
  const setup = async () => {
    const ctx = await people();
    const imp = await seed(ctx, ctx.alice, { format: "diet-tracker/meals@1", meals: [
      { name: "Riz au lait", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "lait", quantity: 300, unit: "ml" }] },
      { name: "Omelette", slots: ["lunch", "dinner"], ingredients: [{ name: "œuf", quantity: 3, unit: "piece" }, { name: "sel", quantity: 1, unit: "g" }] },
    ] });
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["riz", 500, "g"], ["lait", 200, "ml"], ["œuf", 2, "piece"]]), mode: "replace" });
    const id = (n: string) => imp.meals.find((m: Json) => m.name === n).id as string;
    const done = (cookie: string, mealId: string, slot = "lunch", day = DAY) => send(ctx, cookie, "POST", `/api/meals/${mealId}/done`, { slot, day });
    const stockOf = async (cookie = ctx.alice) => Object.fromEntries((((await send(ctx, cookie, "GET", "/api/stock")).json() as Json).items as Json[]).map((i) => [i.name, i.quantity]));
    return { ...ctx, id, done, stockOf };
  };

  it("needs a session and a valid slot and day", async () => {
    const t = await setup();
    expect((await t.app.inject({ method: "POST", url: `/api/meals/x/done`, payload: {} } as never)).statusCode).toBe(401);
    expect((await t.done(t.alice, t.id("Omelette"), "lunch", "2026-13-01")).statusCode).toBe(400);
    expect((await t.done(t.alice, t.id("Omelette"), "tea")).statusCode).toBe(400);
  });

  it("'done' takes the ingredients out of the stock", async () => {
    const t = await setup();
    await send(t, t.alice, "POST", "/api/stock", { name: "lait", quantity: 800, unit: "ml" }); // now 1000
    const r = await t.done(t.alice, t.id("Riz au lait"));
    expect([r.statusCode, r.json()]).toEqual([200, { missing: [] }]);
    expect(await t.stockOf()).toEqual({ riz: 420, lait: 700, "œuf": 2 });
  });

  it("'done' never refuses: it floors at zero, keeps the used-up line and reports every shortage", async () => {
    const t = await setup();
    const r = await t.done(t.alice, t.id("Omelette"), "dinner");
    expect(r.statusCode).toBe(200);
    expect((r.json() as Json).missing).toEqual([
      { name: "œuf", quantity: 1, unit: "piece", kind: "short" },
      { name: "sel", quantity: 1, unit: "g", kind: "absent" },
    ]);
    expect(await t.stockOf()).toEqual({ riz: 500, lait: 200, "œuf": 0 }); // used up but still listed, nothing negative
  });

  it("'done' on a meal that cannot be fully cooked takes out everything that can be taken out", async () => {
    const t = await setup(); // Riz au lait needs 80 g rice and 300 ml milk; the stock has 500 g rice and 200 ml milk
    const r = (await (await t.done(t.alice, t.id("Riz au lait"))).json()) as Json;
    expect(r.missing).toEqual([{ name: "lait", quantity: 100, unit: "ml", kind: "short" }]);
    expect(await t.stockOf()).toEqual({ riz: 420, lait: 0, "œuf": 2 }); // rice taken, milk emptied, eggs untouched
  });

  it("'done' works with an empty stock and with another unit, which is left alone", async () => {
    const t = await setup();
    await send(t, t.alice, "POST", "/api/stock/import", { doc: stock([["œuf", 100, "g"]]), mode: "replace" });
    const r = (await (await t.done(t.alice, t.id("Omelette"))).json()) as Json;
    expect(r.missing[0]).toEqual({ name: "œuf", quantity: 3, unit: "piece", kind: "unit", stockUnit: "g" });
    expect(await t.stockOf()).toEqual({ "œuf": 100 });
    await send(t, t.alice, "POST", "/api/stock/import", { doc: stock([]), mode: "replace" });
    expect((await t.done(t.alice, t.id("Riz au lait"))).statusCode).toBe(200);
  });

  it("is a single transaction: nothing is half done", async () => {
    const t = await setup();
    t.db.exec("DROP TABLE meal_log"); // makes the last step fail
    const before = await t.stockOf();
    expect((await t.done(t.alice, t.id("Riz au lait"))).statusCode).toBe(500);
    expect(await t.stockOf()).toEqual(before);
  });

  it("A's meals and stock are out of B's reach", async () => {
    const t = await setup();
    const r = await t.done(t.bob, t.id("Omelette"));
    expect([r.statusCode, r.json()]).toEqual([404, { error: "meal_not_found" }]);
    expect(await t.stockOf()).toEqual({ riz: 500, lait: 200, "œuf": 2 }); // untouched
  });

  it("deleting an account erases its journal", async () => {
    const t = await setup();
    await t.done(t.alice, t.id("Omelette"));
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM meal_log").get() as { n: number }).n).toBe(1);
    await send(t, t.alice, "DELETE", "/api/me", { confirm: "alice@example.test" });
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM meal_log").get() as { n: number }).n).toBe(0);
  });
});

describe("shopping from points", () => {
  const DAY = "2026-12-17";
  const food = (name: string, category: string, kcal: number, quantity: number, extra: object = {}) => ({ name, quantity, unit: "g", category, kcal, referenceQuantity: 100, standardPortion: 100, minPortion: 50, maxPortion: 200, ...extra });
  const pantry = [
    food("brocoli", "vegetables", 35, 1, { purchaseLot: 500 }),
    food("riz", "starches", 350, 100),
    food("poulet", "proteins", 165, 1),
    food("tofu", "proteins", 120, 1),
  ];
  const at = (slot: string, day = DAY) => ({ day, slot });
  const setup = async (items: object[] = pantry) => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: { format: "diet-tracker/stock@2", items }, mode: "replace" });
    await send(ctx, ctx.alice, "PUT", "/api/shopping/range", { start: at("lunch"), end: at("dinner") });
    const shopping = async (now = at("lunch"), cookie = ctx.alice) => (await send(ctx, cookie, "GET", `/api/shopping?day=${now.day}&slot=${now.slot}`)).json() as Json;
    const category = async (name: string, now = at("lunch")) => ((await shopping(now)).categories as Json[]).find((c) => c.category === name)!;
    const tick = (name: string, checked = true, cookie = ctx.alice) => send(ctx, cookie, "PUT", "/api/shopping/check", { name, unit: "g", checked });
    const buy = async (now = at("lunch"), cookie = ctx.alice) => (await send(ctx, cookie, "POST", "/api/shopping/buy", now)).json() as Json;
    const stockLine = async (name: string) => (((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items as Json[]).find((i) => i.name === name)!;
    return { ...ctx, shopping, category, tick, buy, stockLine };
  };

  it("needs a session and valid dates, slots and bodies", async () => {
    const t = await setup();
    for (const [m, u] of [["PUT", "/api/shopping/range"], ["GET", "/api/shopping"], ["PUT", "/api/shopping/check"], ["POST", "/api/shopping/buy"]])
      expect((await t.app.inject({ method: m, url: u } as never)).statusCode, `${m} ${u}`).toBe(401);
    const bad = (start: Json, end: Json) => send(t, t.alice, "PUT", "/api/shopping/range", { start, end });
    expect((await bad(at("dinner"), at("lunch"))).statusCode).toBe(400); // backwards
    expect((await bad(at("lunch"), at("lunch", "2026-12-24"))).statusCode).toBe(400); // 22 meals
    expect((await bad(at("lunch", "2019-12-31"), at("lunch"))).statusCode).toBe(400);
    expect((await bad(at("brunch"), at("lunch"))).statusCode).toBe(400);
    for (const q of ["", "day=2026-12-17", "slot=lunch", "day=hier&slot=lunch"]) expect((await send(t, t.alice, "GET", `/api/shopping?${q}`)).statusCode, q).toBe(400);
    expect((await send(t, t.alice, "POST", "/api/shopping/buy", {})).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", "/api/shopping/check", { name: "riz", unit: "kg", checked: true })).statusCode).toBe(400);
  });

  it("counts the meals of the range still to eat: not the past ones, not the validated ones", async () => {
    const t = await setup();
    await send(t, t.alice, "PUT", "/api/shopping/range", { start: at("breakfast"), end: at("dinner", "2026-12-19") });
    expect((await t.shopping(at("breakfast"))).remaining).toEqual({ breakfast: 3, lunch: 3, dinner: 3 });
    expect((await t.shopping(at("dinner"))).remaining).toEqual({ breakfast: 2, lunch: 2, dinner: 3 });
    await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-18", name: "x", items: [{ name: "riz", quantity: 1, unit: "g" }] });
    expect((await t.shopping(at("dinner"))).remaining).toEqual({ breakfast: 2, lunch: 1, dinner: 3 });
  });

  it("gives need, stock, proposals and surplus per category, and says which category has no known food", async () => {
    const t = await setup();
    const r = await t.shopping();
    const veg = (r.categories as Json[]).find((c) => c.category === "vegetables")!;
    expect(veg.need).toBeGreaterThan(0);
    expect(veg.stock).toBe(0.01);
    expect(veg.proposed).toEqual([{ name: "brocoli", unit: "g", quantity: 500, points: 3.5, checked: false }]);
    expect(veg.surplus).toBeGreaterThan(0); // one lot is more than two meals need
    expect((await t.category("starches")).stock).toBe(7);
    const none = await setup([food("riz", "starches", 350, 100)]);
    await send(none, none.alice, "POST", "/api/stock", { name: "sel", quantity: 1, unit: "g" }); // no food sheet
    expect((await none.category("proteins")).unknown).toBe(true);
    expect((await none.shopping()).withoutSheet).toBe(1);
  });

  it("lists what is under its minimum, with or without a sheet, and buys it back", async () => {
    const t = await setup([food("riz", "starches", 350, 100)]);
    await send(t, t.alice, "POST", "/api/stock", { name: "sel", quantity: 10, unit: "g" }); // no food sheet
    const url = `/api/stock/${(await t.stockLine("sel")).id}`;
    expect((await send(t, t.alice, "PATCH", url, { minQuantity: 0 })).statusCode).toBe(400);
    await send(t, t.alice, "PATCH", url, { minQuantity: 50 });
    expect((await t.shopping()).others).toEqual([{ name: "sel", unit: "g", quantity: 40, checked: false }]);
    await t.tick("sel");
    expect((await t.buy()).bought).toBe(1);
    expect(await t.stockLine("sel")).toMatchObject({ quantity: 50, minQuantity: 50 });
    expect((await t.shopping()).others).toEqual([]);
    // Replacing the stock from a document, which knows nothing of minimums, keeps them.
    await send(t, t.alice, "POST", "/api/stock/import", { doc: { format: "diet-tracker/stock@1", items: [{ name: "sel", quantity: 5, unit: "g" }] }, mode: "replace" });
    expect(await t.stockLine("sel")).toMatchObject({ quantity: 5, minQuantity: 50 });
    await send(t, t.alice, "PATCH", `/api/stock/${(await t.stockLine("sel")).id}`, { minQuantity: null });
    expect((await t.stockLine("sel")).minQuantity).toBeUndefined();
  });

  it("puts the foods eaten most often first", async () => {
    const t = await setup();
    expect((await t.category("proteins")).proposed[0].name).toBe("poulet"); // alphabetical
    await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-10", name: "x", items: [{ name: "tofu", quantity: 1, unit: "g" }] });
    expect((await t.category("proteins")).proposed[0].name).toBe("tofu");
  });

  it("also counts what the older recipes held", async () => {
    const t = await setup();
    const imp = await seed(t, t.alice, { format: "diet-tracker/meals@1", meals: [{ name: "Bol", slots: ["lunch"], ingredients: [{ name: "tofu", quantity: 1, unit: "g" }] }] });
    await send(t, t.alice, "POST", `/api/meals/${imp.meals[0].id}/done`, { slot: "lunch", day: "2026-12-10" });
    expect((await t.category("proteins")).proposed[0].name).toBe("tofu");
  });

  it("'buy' adds the ticked quantities, lot surplus included, and unticks", async () => {
    const t = await setup();
    await t.tick("brocoli");
    await t.tick("poulet");
    await t.tick("tofu", true);
    await t.tick("tofu", false);
    const poulet = (await t.category("proteins")).proposed.find((p: Json) => p.name === "poulet").quantity;
    expect(await t.buy()).toEqual({ bought: 2, skipped: [] });
    expect((await t.stockLine("brocoli")).quantity).toBe(501);
    expect((await t.stockLine("poulet")).quantity).toBe(poulet + 1);
    expect((await t.stockLine("tofu")).quantity).toBe(1);
    expect((await t.category("vegetables")).proposed).toEqual([]); // the surplus covers the need
    expect(await t.buy()).toEqual({ bought: 0, skipped: [] });
  });

  it("'buy' does not give the new food the old date, nor revive what is past it", async () => {
    const t = await setup([food("brocoli", "vegetables", 35, 300, { expiresOn: "2026-12-01", purchaseLot: 500 })]);
    await t.tick("brocoli");
    await t.buy();
    const line = await t.stockLine("brocoli");
    expect(line.quantity).toBe(500);
    expect(line.expiresOn).toBeUndefined();
  });

  it("'buy' refuses a total the format could not hold", async () => {
    const t = await setup([food("brocoli", "vegetables", 35, 1, { purchaseLot: 100000 })]);
    await t.tick("brocoli");
    const r = await t.buy();
    expect([r.bought, r.skipped[0].name]).toEqual([0, "brocoli"]);
    expect((await t.stockLine("brocoli")).quantity).toBe(1);
  });

  it("a tick disappears with its line", async () => {
    const t = await setup();
    await t.tick("brocoli");
    await send(t, t.alice, "POST", "/api/stock", { name: "brocoli", quantity: 2000, unit: "g" });
    await t.shopping();
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM shopping_checks").get() as { n: number }).n).toBe(0);
  });

  it("A's list, range and ticks are out of B's reach, and go with the account", async () => {
    const t = await setup();
    await t.tick("brocoli");
    expect(await t.shopping(at("lunch"), t.bob)).toMatchObject({ range: null, categories: [], withoutSheet: 0 });
    await send(t, t.bob, "PUT", "/api/shopping/range", { start: at("lunch"), end: at("dinner") });
    expect(await t.buy(at("lunch"), t.bob)).toEqual({ bought: 0, skipped: [] });
    expect((await t.category("vegetables")).proposed[0].checked).toBe(true);
    await send(t, t.alice, "DELETE", "/api/me", { confirm: "alice@example.test" });
    for (const tbl of ["plan_settings", "shopping_checks"]) expect((t.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE user_id NOT IN (SELECT id FROM users)`).get() as { n: number }).n, tbl).toBe(0);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM shopping_checks").get() as { n: number }).n).toBe(0);
  });
});

describe("liking a meal", () => {
  const setup = async () => {
    const ctx = await people();
    const imp = await seed(ctx, ctx.alice, { format: "diet-tracker/meals@1", meals: [
      { name: "Riz sauté", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }] },
      { name: "Pâtes", slots: ["lunch", "dinner"], ingredients: [{ name: "pâtes", quantity: 90, unit: "g" }] },
    ] });
    const id = (n: string) => imp.meals.find((m: Json) => m.name === n).id as string;
    const list = async (cookie = ctx.alice) => ((await send(ctx, cookie, "GET", "/api/meals")).json() as Json).meals as Json[];
    return { ...ctx, id, list };
  };

  it("is only for the signed-in person's own meals", async () => {
    const t = await setup();
    expect((await send(t, t.bob, "PUT", `/api/meals/${t.id("Pâtes")}/like`, { liked: true })).statusCode).toBe(404);
    expect((await t.list()).find((m) => m.name === "Pâtes")!.liked).toBe(false);
  });

  it("the like is set, withdrawn and checked", async () => {
    const t = await setup();
    await send(t, t.alice, "PUT", `/api/meals/${t.id("Riz sauté")}/like`, { liked: true });
    expect((await t.list()).find((m) => m.name === "Riz sauté")!.liked).toBe(true);
    const swapped = ((await send(t, t.alice, "PUT", `/api/meals/${t.id("Riz sauté")}/like`, { liked: false })).json() as Json).meals;
    expect(swapped.find((m: Json) => m.name === "Riz sauté").liked).toBe(false);
    expect((await send(t, t.alice, "PUT", `/api/meals/${t.id("Pâtes")}/like`, { liked: "yes" })).statusCode).toBe(400);
  });
});

describe("fresh stock", () => {
  it("is kept through add, update, import and shopping", async () => {
    const t = await people();
    const call = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) => (await send(t, t.alice, method, url, body as never)).json() as Json;
    const added = await call("POST", "/api/stock", { name: "salade", quantity: 100, unit: "g", fresh: true });
    const id = (added.items as Json[])[0]!.id as string;
    // Adding more without saying anything keeps it fresh.
    expect(((await call("POST", "/api/stock", { name: "salade", quantity: 1, unit: "g" })).items as Json[])[0]).toMatchObject({ quantity: 101, fresh: true });
    const off = ((await call("PATCH", `/api/stock/${id}`, { fresh: false })).items as Json[])[0]!;
    expect(off).toMatchObject({ quantity: 101 });
    expect(off.fresh).toBeUndefined();
    const imported = await call("POST", "/api/stock/import", { doc: { format: "diet-tracker/stock@1", items: [{ name: "salade", quantity: 1, unit: "g", fresh: true }] }, mode: "add" });
    expect((imported.items as Json[])[0]).toMatchObject({ quantity: 102, fresh: true });
    expect((await send(t, t.alice, "PATCH", `/api/stock/${id}`, {})).statusCode).toBe(400);
  });
});

describe("food sheets (stock@2)", () => {
  const doc2 = (items: object[]) => ({ format: "diet-tracker/stock@2", items });
  const rice = { name: "riz", quantity: 500, unit: "g", category: "starches", kcal: 350, referenceQuantity: 100, standardPortion: 80, minPortion: 40, maxPortion: 120 };
  const imp = (t: Awaited<ReturnType<typeof people>>, cookie: string, doc: unknown, mode = "add") => send(t, cookie, "POST", "/api/stock/import", { doc, mode }).then((r) => r.json() as Json);

  it("stores the sheet with the line and shows it back, round trip with the public example", async () => {
    const t = await people();
    const r = await imp(t, t.alice, exampleStock2);
    expect([r.added, r.skipped]).toEqual([4, []]);
    const brocoli = r.items.find((i: Json) => i.name === "brocoli");
    expect(brocoli).toEqual({ id: expect.any(String), name: "brocoli", quantity: 300, unit: "g", fresh: true, expiresOn: "2026-12-28", category: "vegetables", kcal: 34, referenceQuantity: 100, standardPortion: 150, minPortion: 100, maxPortion: 250, purchaseLot: 500 });
    expect(r.items.find((i: Json) => i.name === "œuf")).toMatchObject({ liked: true, purchaseLot: 6 });
  });

  it("fills in default portions when the line gives none", async () => {
    const t = await people();
    const r = await imp(t, t.alice, doc2([{ name: "pomme", quantity: 3, unit: "piece", category: "fruits", kcal: 95, referenceQuantity: 1 }, { name: "lait", quantity: 1000, unit: "ml", category: "drinks", kcal: 46, referenceQuantity: 100, standardPortion: 200 }]));
    expect(r.items.find((i: Json) => i.name === "pomme")).toMatchObject({ standardPortion: 1, minPortion: 1, maxPortion: 2 });
    expect(r.items.find((i: Json) => i.name === "lait")).toMatchObject({ standardPortion: 200, minPortion: 100, maxPortion: 400 });
  });

  it("refuses a first appearance without category and calories, but a known food may come bare", async () => {
    const t = await people();
    const first = await imp(t, t.alice, doc2([{ name: "riz", quantity: 100, unit: "g" }, { name: "sel", quantity: 1, unit: "g", category: "supplements" }]));
    expect(first.added).toBe(0);
    expect(first.skipped.map((x: Json) => x.name)).toEqual(["riz", "sel"]);
    expect(first.skipped[0].reason).toMatch(/première apparition .* catégorie et les calories sont obligatoires/);
    await imp(t, t.alice, doc2([rice]));
    const bare = await imp(t, t.alice, doc2([{ name: "Riz", quantity: 250, unit: "g" }]));
    expect([bare.updated, bare.skipped]).toEqual([1, []]);
    expect(bare.items[0]).toMatchObject({ quantity: 750, category: "starches", kcal: 350 });
  });

  it("keeps stock@1 lines without sheet, and links them when a sheet comes later", async () => {
    const t = await people();
    const v1 = await imp(t, t.alice, stock([["riz", 500, "g"]]));
    expect(v1.items[0].category).toBeUndefined();
    const v2 = await imp(t, t.alice, doc2([{ ...rice, quantity: 100 }]));
    expect(v2.items[0]).toMatchObject({ quantity: 600, category: "starches" });
  });

  it("a line with fields updates the sheet and leaves the others as they were", async () => {
    const t = await people();
    await imp(t, t.alice, doc2([{ ...rice, purchaseLot: 1000, liked: true }]));
    const r = await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g", kcal: 360, referenceQuantity: 100 }]));
    expect(r.items[0]).toMatchObject({ kcal: 360, standardPortion: 80, minPortion: 40, maxPortion: 120, purchaseLot: 1000, liked: true });
    const std = await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g", standardPortion: 200 }])); // a lone standard portion re-derives the limits
    expect(std.items[0]).toMatchObject({ standardPortion: 200, minPortion: 100, maxPortion: 400, quantity: 502 });
    const other = await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "ml", category: "starches", kcal: 1, referenceQuantity: 1 }]));
    expect(other.skipped[0].reason).toMatch(/pas de conversion/);
  });

  it("replace erases the quantities, never the sheets", async () => {
    const t = await people();
    await imp(t, t.alice, doc2([rice]));
    const r = await imp(t, t.alice, doc2([{ name: "Riz", quantity: 10, unit: "g" }]), "replace");
    expect([r.added, r.skipped]).toEqual([1, []]);
    expect(r.items[0]).toMatchObject({ quantity: 10, category: "starches", kcal: 350 });
    const gone = await imp(t, t.alice, doc2([{ ...rice, name: "pâtes", quantity: 1 }]), "replace");
    expect(gone.items.map((i: Json) => i.name)).toEqual(["pâtes"]);
    const back = await imp(t, t.alice, doc2([{ name: "riz", quantity: 5, unit: "g" }])); // riz is still known
    expect(back.skipped).toEqual([]);
  });

  it("add keeps the nearest best-before day", async () => {
    const t = await people();
    await imp(t, t.alice, doc2([{ ...rice, expiresOn: "2026-12-30" }]));
    expect((await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g", expiresOn: "2026-12-20" }]))).items[0].expiresOn).toBe("2026-12-20");
    expect((await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g", expiresOn: "2027-01-05" }]))).items[0].expiresOn).toBe("2026-12-20");
    expect((await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g" }]))).items[0].expiresOn).toBe("2026-12-20");
  });

  it("a used-up food stays known, and sheets belong to one person", async () => {
    const t = await people();
    const r = await imp(t, t.alice, doc2([rice]));
    await send(t, t.alice, "DELETE", `/api/stock/${r.items[0].id}`);
    expect((await imp(t, t.alice, doc2([{ name: "riz", quantity: 5, unit: "g" }]))).skipped).toEqual([]);
    // Bob never gave rice: it is a first appearance for him.
    const bob = await imp(t, t.bob, doc2([{ name: "riz", quantity: 5, unit: "g" }]));
    expect(bob.skipped).toHaveLength(1);
    expect(((await send(t, t.bob, "GET", "/api/stock")).json() as Json).items).toEqual([]);
  });

  it("deleting the account deletes the sheets", async () => {
    const t = await people();
    await imp(t, t.alice, doc2([rice]));
    const id = (t.db.prepare("SELECT user_id FROM foods").get() as { user_id: string }).user_id;
    t.db.prepare("DELETE FROM users WHERE id = ?").run(id);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM foods").get()).toEqual({ n: 0 });
  });

  it("a stock@1 import is not blocked by a sheet in another unit, and a new lot drops a used-up line's old date", async () => {
    const t = await people();
    await imp(t, t.alice, doc2([{ name: "lait", quantity: 1, unit: "g", category: "drinks", kcal: 46, referenceQuantity: 100, expiresOn: "2026-12-01" }]));
    const v1 = await imp(t, t.alice, { format: "diet-tracker/stock@1", items: [{ name: "lait", quantity: 1000, unit: "ml" }] }, "replace");
    expect([v1.skipped, v1.items[0].unit, v1.items[0].category]).toEqual([[], "ml", undefined]);
    const id = (await imp(t, t.alice, doc2([{ ...rice, expiresOn: "2026-12-01" }]))).items.find((i: Json) => i.name === "riz").id;
    await send(t, t.alice, "PATCH", `/api/stock/${id}`, { quantity: 0 });
    const fresh = await imp(t, t.alice, doc2([{ name: "riz", quantity: 6, unit: "g", expiresOn: "2027-01-05" }]));
    expect(fresh.items.find((i: Json) => i.name === "riz").expiresOn).toBe("2027-01-05");
    const undated = await imp(t, t.alice, doc2([{ name: "riz", quantity: 1, unit: "g" }]));
    expect(undated.items.find((i: Json) => i.name === "riz").expiresOn).toBe("2027-01-05");
  });

  it("mode sheets writes the sheets only and leaves quantities, dates and conservation alone", async () => {
    const t = await people();
    await imp(t, t.alice, { format: "diet-tracker/stock@1", items: [{ name: "brocoli", quantity: 300, unit: "g", fresh: true }, { name: "sel", quantity: 1, unit: "g" }] });
    const r = await imp(
      t,
      t.alice,
      doc2([
        { name: "Brocoli", quantity: 999, unit: "g", category: "vegetables", kcal: 34, referenceQuantity: 100, expiresOn: "2030-01-01" },
        { name: "sel", quantity: 1, unit: "g" }, // no sheet in this line
        { name: "lait", quantity: 1, unit: "ml", category: "drinks", kcal: 46, referenceQuantity: 100 }, // not in stock: the sheet is kept
      ]),
      "sheets",
    );
    expect(r.updated).toBe(2);
    expect(r.skipped.map((x: Json) => x.name)).toEqual(["sel"]);
    const brocoli = r.items.find((i: Json) => i.name === "brocoli");
    expect(brocoli).toMatchObject({ quantity: 300, fresh: true, category: "vegetables", kcal: 34 });
    expect(brocoli.expiresOn).toBeUndefined();
    expect(r.items.map((i: Json) => i.name)).toEqual(["brocoli", "sel"]); // lait is not added to the stock...
    expect((await imp(t, t.alice, doc2([{ name: "lait", quantity: 1000, unit: "ml" }]))).skipped).toEqual([]); // ...but is known
    const unit = await imp(t, t.alice, doc2([{ name: "sel", quantity: 1, unit: "ml", category: "supplements", kcal: 0, referenceQuantity: 1 }]), "sheets");
    expect(unit.skipped[0].reason).toMatch(/pas de conversion/);
    expect((await send(t, t.alice, "POST", "/api/stock/import", { doc: doc2([rice]), mode: "other" })).statusCode).toBe(400);
  });

  it("serves the public schemas of both versions", async () => {
    const t = await people();
    for (const [url, fmt] of [["/format/stock.schema.json", "stock@1"], ["/format/stock2.schema.json", "stock@2"]] as const) {
      const r = await t.app.inject(url);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain(`diet-tracker/${fmt}`);
    }
  });
});

describe("budgets and structures", () => {
  const settingsDoc = (extra: object) => ({ format: "diet-tracker/settings@1", ...extra });
  const post = (t: Awaited<ReturnType<typeof people>>, cookie: string, url: string, doc: unknown) => send(t, cookie, "POST", url, { doc });

  it("starts with the defaults", async () => {
    const t = await people();
    const r = (await send(t, t.alice, "GET", "/api/settings")).json() as Json;
    expect(r.settings).toEqual({ budgets: { breakfast: 8, lunch: 12, dinner: 10 }, tolerance: 10, foodsPerSplit: 3 });
    expect(r.structures.breakfast.reduce((n: number, e: Json) => n + e.share, 0)).toBe(100);
  });

  it("a field given replaces the saved value, a field left out keeps it", async () => {
    const t = await people();
    await post(t, t.alice, "/api/settings/import", settingsDoc({ budgets: { lunch: 14 } }));
    const r = (await post(t, t.alice, "/api/settings/import", settingsDoc({ tolerance: 5 }))).json() as Json;
    expect(r.settings).toEqual({ budgets: { breakfast: 8, lunch: 14, dinner: 10 }, tolerance: 5, foodsPerSplit: 3 });
    expect(((await send(t, t.alice, "GET", "/api/settings")).json() as Json).settings).toEqual(r.settings);
  });

  it("replaces one structure and keeps the other", async () => {
    const t = await people();
    const mine = [{ category: "fruits", min: 1, max: 2, share: 100 }];
    const r = (await post(t, t.alice, "/api/structures/import", { format: "diet-tracker/structures@1", structures: { breakfast: mine } })).json() as Json;
    expect(r.structures.breakfast).toEqual(mine);
    expect(r.structures.meal.length).toBeGreaterThan(1);
  });

  it("refuses bad documents with readable problems and saves nothing", async () => {
    const t = await people();
    const bad = await post(t, t.alice, "/api/structures/import", { format: "diet-tracker/structures@1", structures: { meal: [{ category: "fruits", min: 1, max: 1, share: 50 }] } });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as Json).detail.join(" ")).toMatch(/somme des parts/);
    expect((await post(t, t.alice, "/api/settings/import", settingsDoc({ foodsPerSplit: 9 }))).statusCode).toBe(400);
    expect((await post(t, t.alice, "/api/settings/import", settingsDoc({}))).statusCode).toBe(400);
    expect((await post(t, t.alice, "/api/settings/import", { format: "diet-tracker/stock@1", items: [] })).statusCode).toBe(400);
    expect((await send(t, t.alice, "POST", "/api/settings/import", { doc: settingsDoc({ tolerance: 5 }), extra: 1 })).statusCode).toBe(400);
    expect(((await send(t, t.alice, "GET", "/api/settings")).json() as Json).settings.tolerance).toBe(10);
  });

  it("belongs to one person, needs a session, and goes with the account", async () => {
    const t = await people();
    await post(t, t.alice, "/api/settings/import", settingsDoc({ budgets: { dinner: 20 } }));
    expect(((await send(t, t.bob, "GET", "/api/settings")).json() as Json).settings.budgets.dinner).toBe(10);
    for (const [m, u] of [["GET", "/api/settings"], ["POST", "/api/settings/import"], ["POST", "/api/structures/import"]]) expect((await t.app.inject({ method: m, url: u } as never)).statusCode).toBe(401);
    const id = (t.db.prepare("SELECT user_id FROM user_settings").get() as { user_id: string }).user_id;
    t.db.prepare("DELETE FROM users WHERE id = ?").run(id);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM user_settings").get()).toEqual({ n: 0 });
  });

  it("a stored value that no longer passes its schema falls back to the defaults", async () => {
    const t = await people();
    await post(t, t.alice, "/api/settings/import", settingsDoc({ tolerance: 5 }));
    t.db.prepare("UPDATE user_settings SET structures = 'not json'").run();
    const r = (await send(t, t.alice, "GET", "/api/settings")).json() as Json;
    expect(r.settings.tolerance).toBe(5);
    expect(r.structures.breakfast).toHaveLength(5);
  });

  it("the budgets are not on the admin's pages", async () => {
    const t = await people();
    await post(t, t.alice, "/api/settings/import", settingsDoc({ budgets: { lunch: 77 } }));
    const users = await send(t, t.admin, "GET", "/api/admin/users");
    expect(users.body).not.toMatch(/budget|tolerance|structures/i);
  });
});

describe("generated meals", () => {
  type T = Awaited<ReturnType<typeof people>>;
  const food = (name: string, category: string, kcal: number, std: number, min: number, max: number, quantity: number, extra: object = {}) => ({ name, quantity, unit: "g", category, kcal, referenceQuantity: 100, standardPortion: std, minPortion: min, maxPortion: max, ...extra });
  const pantry = [
    food("brocoli", "vegetables", 34, 150, 100, 250, 800, { fresh: true }),
    food("riz", "starches", 350, 80, 40, 150, 2000),
    food("poulet", "proteins", 165, 120, 80, 250, 1000, { fresh: true }),
    food("tofu", "proteins", 120, 120, 80, 250, 1000),
  ];
  const load = async (t: T, items = pantry, cookie = t.alice) => send(t, cookie, "POST", "/api/stock/import", { doc: { format: "diet-tracker/stock@2", items }, mode: "replace" });
  const get = async (t: T, slot = "lunch", cookie = t.alice) => (await send(t, cookie, "GET", `/api/proposals?slot=${slot}&day=2026-12-21`)).json() as Json;
  const asItems = (p: Json) => p.items.map((i: Json) => ({ name: i.name, quantity: i.quantity, unit: i.unit }));
  const total = (p: Json) => p.items.reduce((n: number, i: Json) => n + i.points, 0);

  it("says why when there is nothing to compose from", async () => {
    const t = await people();
    expect((await get(t)).empty).toEqual({ reason: "no_sheets" });
    await load(t, [food("riz", "starches", 350, 80, 40, 150, 2000)]);
    expect((await get(t)).empty).toEqual({ reason: "no_food", categories: ["vegetables", "proteins"] });
    expect((await get(t)).proposals).toEqual([]);
  });

  it("proposes meals inside the budget and the portion limits, fresh foods first", async () => {
    const t = await people();
    await load(t);
    const r = await get(t);
    expect(r.budget).toEqual({ target: 12, min: 10.8, max: 13.2 });
    expect(r.proposals.length).toBeGreaterThan(1);
    for (const p of r.proposals) {
      expect(p.kind).toBe("generated");
      expect(total(p)).toBeGreaterThanOrEqual(10.8 - 0.02);
      expect(total(p)).toBeLessThanOrEqual(13.2 + 0.02);
      expect(p.items.map((i: Json) => i.category).sort()).toEqual(expect.arrayContaining(["proteins", "starches", "vegetables"]));
    }
    expect(r.proposals[0].items.map((i: Json) => i.name)).toContain("poulet"); // fresh before tofu
    expect(r.proposals[0].urgent.sort()).toEqual(["brocoli", "poulet"]);
    expect(r.proposals[0].name).toMatch(/ et /);
  });

  it("tells every session which meal is already noted for the day and slot", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    expect((await get(t)).eaten).toBeUndefined();
    await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) });
    const eaten = (await get(t)).eaten;
    expect(eaten.name).toBe(p.name);
    expect(eaten.items.map((i: Json) => ({ name: i.name, quantity: i.quantity, unit: i.unit }))).toEqual(asItems(p)); // the quantities stay visible
    expect((await get(t, "dinner")).eaten).toBeUndefined(); // another slot is still open
    expect((await get(t, "lunch", t.bob)).eaten).toBeUndefined(); // another person
  });

  describe("dinner follows the day's expenditure", () => {
    const setup = async () => {
      const t = await people();
      await load(t);
      return t;
    };
    const config = (t: T, extra: object) => send(t, t.alice, "POST", "/api/settings/import", { doc: { format: "diet-tracker/settings@1", ...extra } });

    it("keeps the fixed dinner budget until an average expenditure is given", async () => {
      const t = await setup();
      const r = await get(t, "dinner");
      expect(r.budget.target).toBe(10);
      expect(r.energy).toBeUndefined();
    });

    it("is the expenditure, minus the deficit, minus the budgets (less their share of the deficit) of the meals not noted yet", async () => {
      const t = await setup();
      await config(t, { dailyExpenditure: 2300, deficit: 300 });
      const r = await get(t, "dinner");
      expect(r.energy).toEqual({ expenditure: 2300, average: 2300, custom: false, deficit: 300, eaten: 16 });
      expect(r.budget.target).toBe(24); // 2000 kcal = 40 points, 6 + 10 already planned (2 points of deficit off each meal)
      expect(r.budget.deficitShare).toBe(2);
      expect((await get(t, "lunch")).energy).toBeUndefined(); // only the dinner follows the expenditure
      expect((await get(t, "lunch")).budget).toMatchObject({ target: 10, deficitShare: 2 });
    });

    it("counts what was really eaten, and composes the dinner for what is left", async () => {
      const t = await setup();
      await config(t, { dailyExpenditure: 2300, deficit: 300 });
      const lunch = (await get(t, "lunch")).proposals[0];
      await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-21", name: lunch.name, items: asItems(lunch) });
      const eatenPoints = Math.round(total(lunch) * 10) / 10;
      const r = await get(t, "dinner");
      expect(r.energy.eaten).toBeCloseTo(6 + eatenPoints, 1);
      expect(r.budget.target).toBeCloseTo(Math.round((40 - 6 - total(lunch)) * 10) / 10, 1);
      for (const p of r.proposals) expect(total(p)).toBeGreaterThanOrEqual(r.budget.min - 0.02);
    });

    it("changes with the expenditure given for one day only, and goes back to the average", async () => {
      const t = await setup();
      await config(t, { dailyExpenditure: 2300, deficit: 300 });
      expect((await send(t, t.alice, "PUT", "/api/expenditure", { day: "2026-12-21", kcal: 2600 })).statusCode).toBe(200);
      const r = await get(t, "dinner");
      expect(r.energy).toMatchObject({ expenditure: 2600, average: 2300, custom: true });
      expect(r.budget.target).toBe(30);
      expect(((await send(t, t.alice, "GET", "/api/proposals?slot=dinner&day=2026-12-22")).json() as Json).energy.custom).toBe(false);
      expect((await get(t, "dinner", t.bob)).energy).toBeUndefined(); // another person
      await send(t, t.alice, "PUT", "/api/expenditure", { day: "2026-12-21", kcal: null });
      expect((await get(t, "dinner")).budget.target).toBe(24);
    });

    it("never goes under one point, and `null` switches the fixed budget back", async () => {
      const t = await setup();
      await config(t, { dailyExpenditure: 900, deficit: 800 });
      expect((await get(t, "dinner")).budget.target).toBe(1);
      const r = (await config(t, { dailyExpenditure: null })).json() as Json;
      expect(r.settings.dailyExpenditure).toBeUndefined();
      expect(r.settings.deficit).toBe(800);
      expect((await get(t, "dinner")).budget.target).toBe(4.7); // fixed budget 10, minus a third of 16 points of deficit
    });

    it("spreads the deficit evenly over the three meals, expenditure or not", async () => {
      const t = await setup();
      await config(t, { deficit: 600 }); // 12 points: 4 less per meal
      for (const [slot, base] of [["breakfast", 8], ["lunch", 12], ["dinner", 10]] as const) expect((await get(t, slot)).budget).toMatchObject({ target: base - 4, deficitShare: 4 });
      const p = (await get(t, "lunch")).proposals[0];
      expect(total(p)).toBeLessThanOrEqual(8 * 1.1 + 0.02);
    });

    it("gives every meal the kcal behind its budget: average, deficit per meal and the day's total", async () => {
      const t = await setup();
      expect((await get(t, "lunch")).kcal).toBeUndefined(); // neither an average nor a deficit
      await config(t, { deficit: 300 });
      expect((await get(t, "lunch")).kcal).toEqual({ deficit: 300, deficitPerMeal: 100, total: 1200, eatenOthers: expect.any(Number), eatenHere: 0 }); // fixed budgets 30 pts = 1500 kcal
      await config(t, { dailyExpenditure: 2300 });
      await send(t, t.alice, "PUT", "/api/expenditure", { day: "2026-12-21", kcal: 2600 });
      for (const slot of ["breakfast", "lunch", "dinner"]) expect((await get(t, slot)).kcal, slot).toEqual({ average: 2300, expenditure: 2600, custom: true, deficit: 300, deficitPerMeal: 100, total: 2300, eatenOthers: expect.any(Number), eatenHere: 0 });
      expect((await get(t, "lunch", t.bob)).kcal).toBeUndefined(); // another person
    });

    it("refuses nonsense and needs a session", async () => {
      const t = await setup();
      for (const body of [{ day: "2026-12-21", kcal: 100 }, { day: "2026-12-21", kcal: 2000.5 }, { day: "tomorrow", kcal: 2000 }, { day: "2026-12-21" }, { day: "2026-12-21", kcal: 2000, extra: 1 }])
        expect((await send(t, t.alice, "PUT", "/api/expenditure", body)).statusCode, JSON.stringify(body)).toBe(400);
      expect((await config(t, { deficit: 5000 })).statusCode).toBe(400);
      expect((await t.app.inject({ method: "PUT", url: "/api/expenditure" } as never)).statusCode).toBe(401);
    });
  });

  it("uses the budget of the slot and refuses bad input", async () => {
    const t = await people();
    await load(t);
    await send(t, t.alice, "POST", "/api/settings/import", { doc: { format: "diet-tracker/settings@1", budgets: { lunch: 16 }, tolerance: 5 } });
    const r = await get(t);
    expect(r.budget).toEqual({ target: 16, min: 15.2, max: 16.8 });
    expect((await send(t, t.alice, "GET", "/api/proposals?slot=brunch&day=2026-12-21")).statusCode).toBe(400);
    expect((await send(t, t.alice, "GET", "/api/proposals?slot=lunch&day=hier")).statusCode).toBe(400);
  });

  it("replaces an ingredient by a food of the same category and keeps the budget", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals.find((x: Json) => x.items.some((i: Json) => i.name === "poulet"));
    const body = { slot: "lunch", day: "2026-12-21", items: asItems(p), ingredient: "poulet" };
    expect(((await send(t, t.alice, "POST", "/api/proposals/replace", body)).json() as Json).options).toEqual(["tofu"]);
    const swapped = ((await send(t, t.alice, "POST", "/api/proposals/replace", { ...body, by: "Tofu" })).json() as Json).proposal;
    expect(swapped.items.map((i: Json) => i.name)).toContain("tofu");
    expect(swapped.items.map((i: Json) => i.name)).not.toContain("poulet");
    expect(total(swapped)).toBeGreaterThanOrEqual(10.8 - 0.02);
    expect(total(swapped)).toBeLessThanOrEqual(13.2 + 0.02);
    expect(((await send(t, t.alice, "POST", "/api/proposals/replace", { ...body, by: "riz" })).json() as Json).proposal).toBeNull();
  });

  it("a meal naming a food that is not in the stock sheets is refused as stale", async () => {
    const t = await people();
    await load(t);
    const bad = { slot: "lunch", day: "2026-12-21", items: [{ name: "licorne", quantity: 100, unit: "g" }], name: "x" };
    expect((await send(t, t.alice, "POST", "/api/proposals/done", bad)).json()).toEqual({ error: "stale_proposal" });
    expect((await send(t, t.alice, "POST", "/api/proposals/like", bad)).statusCode).toBe(409);
    expect((await send(t, t.alice, "POST", "/api/proposals/done", { ...bad, items: [] })).statusCode).toBe(400);
  });

  it("'done' takes the quantities out of the stock and keeps the exact meal in the history", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    const r = (await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) })).json() as Json;
    expect(r.missing).toEqual([]);
    const stock = ((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items as Json[];
    for (const i of p.items) expect(stock.find((s) => s.name === i.name)!.quantity).toBe(pantry.find((f) => f.name === i.name)!.quantity - i.quantity);
    const rows = t.db.prepare("SELECT i.name, i.quantity, i.points, i.category FROM meal_log_items i JOIN meal_log l ON l.id = i.log_id ORDER BY i.position").all() as Json[];
    expect(rows.map((x) => [x.name, x.quantity, x.points, x.category])).toEqual(p.items.map((i: Json) => [i.name, i.quantity, i.points, i.category]));
    expect(t.db.prepare("SELECT meal_name, slot, day FROM meal_log").get()).toEqual({ meal_name: p.name, slot: "lunch", day: "2026-12-21" });
  });

  it("'done' reports what the stock did not cover and never refuses", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    const first = p.items[0];
    await send(t, t.alice, "PATCH", `/api/stock/${(((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items as Json[]).find((s) => s.name === first.name)!.id}`, { quantity: 1 });
    const r = (await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) })).json() as Json;
    expect(r.missing.map((m: Json) => m.name)).toEqual([first.name]);
  });

  it("a meal can be liked after it was eaten, with what was noted, even once the stock is used up", async () => {
    const t = await people();
    await load(t);
    const day = { slot: "lunch", day: "2026-12-21" };
    const likeEaten = (cookie = t.alice) => send(t, cookie, "POST", "/api/proposals/like-eaten", day);
    expect((await likeEaten()).statusCode).toBe(404); // nothing eaten yet
    const p = (await get(t)).proposals[0];
    await send(t, t.alice, "POST", "/api/proposals/done", { ...day, name: p.name, items: asItems(p) });
    expect((await get(t)).eaten.liked).toBe(false);
    for (const line of ((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items as Json[]) await send(t, t.alice, "DELETE", `/api/stock/${line.id}`);
    expect((await likeEaten(t.bob)).statusCode).toBe(404); // another person
    const meals = ((await likeEaten()).json() as Json).meals as Json[];
    expect(meals).toHaveLength(1);
    expect(meals[0]!.ingredients.map((i: Json) => i.quantity).sort()).toEqual(p.items.map((i: Json) => i.quantity).sort());
    expect((await get(t)).eaten.liked).toBe(true);
    expect((((await likeEaten()).json() as Json).meals as Json[])).toHaveLength(1); // twice: one recipe
  });

  it("gives what the day already holds, this meal apart", async () => {
    const t = await people();
    await load(t);
    await send(t, t.alice, "POST", "/api/settings/import", { doc: { format: "diet-tracker/settings@1", deficit: 300 } });
    const kcal = async (slot: string) => (await get(t, slot)).kcal;
    expect(await kcal("breakfast")).toMatchObject({ eatenOthers: 0, eatenHere: 0 });
    const budget = async (slot: string) => (await get(t, slot)).budget.target as number; // after the deficit's share
    const budgets = { breakfast: await budget("breakfast"), lunch: await budget("lunch") };
    expect((await kcal("dinner")).eatenOthers).toBe(budgets.breakfast + budgets.lunch); // not noted yet: their budgets
    const p = (await get(t)).proposals[0];
    await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) });
    expect((await kcal("lunch")).eatenHere).toBeCloseTo(total(p), 1);
    expect((await kcal("breakfast")).eatenOthers).toBeCloseTo(total(p), 1); // a later meal counts once noted
    expect((await kcal("dinner")).eatenOthers).toBeCloseTo(budgets.breakfast + total(p), 1);
  });

  it("the foods eaten lately come after the others in the next proposals", async () => {
    const t = await people();
    await load(t, pantry.map((f) => ({ ...f, fresh: undefined }))); // same tier for every food: only the rotation decides
    const first = (await get(t)).proposals[0];
    await send(t, t.alice, "POST", "/api/proposals/done", { slot: "lunch", day: "2026-12-20", name: first.name, items: asItems(first) });
    const next = (await get(t)).proposals[0];
    expect(next.items.map((i: Json) => i.name).join()).not.toEqual(first.items.map((i: Json) => i.name).join());
  });

  it("liking a generated meal makes a recipe with frozen quantities and points, proposed first while it is feasible", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    const like = async () => ((await send(t, t.alice, "POST", "/api/proposals/like", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) })).json() as Json).meals as Json[];
    const meals = await like();
    expect(meals).toHaveLength(1);
    expect(meals[0]).toMatchObject({ name: p.name, liked: true, origin: "liked", slots: ["lunch", "dinner"] });
    expect(meals[0]!.ingredients.map((i: Json) => [i.name, i.quantity])).toEqual(p.items.map((i: Json) => [i.name, i.quantity]));
    expect(await like()).toHaveLength(1); // the same meal twice is the same recipe
    const other = await send(t, t.alice, "POST", "/api/proposals/like", { slot: "breakfast", day: "2026-12-21", name: p.name, items: asItems(p) });
    expect(((other.json() as Json).meals as Json[])[0]!.slots).toEqual(["breakfast", "lunch", "dinner"]); // liked for another moment: proposed there too
    const frozen = t.db.prepare("SELECT name, points, category FROM meal_ingredients ORDER BY position").all() as Json[];
    expect(frozen.map((x) => [x.name, x.points, x.category])).toEqual(p.items.map((i: Json) => [i.name, i.points, i.category]));

    const after = await get(t);
    expect(after.proposals[0]).toMatchObject({ kind: "liked", name: p.name, mealId: meals[0]!.id });
    expect(after.proposals[0].items.map((i: Json) => i.quantity)).toEqual(p.items.map((i: Json) => i.quantity));
    expect(after.proposals.slice(1).every((x: Json) => x.kind === "generated")).toBe(true);
    expect((await get(t, "breakfast")).proposals.some((x: Json) => x.kind === "liked")).toBe(false); // not a breakfast recipe

    // validated like any recipe: the exact meal is logged
    expect((await send(t, t.alice, "POST", `/api/meals/${meals[0]!.id}/done`, { slot: "lunch", day: "2026-12-21" })).statusCode).toBe(200);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM meal_log_items").get()).toEqual({ n: p.items.length });
  });

  it("a liked recipe is left out when the stock no longer covers it, when its points leave the tolerance, or when the like is withdrawn", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    const meal = (((await send(t, t.alice, "POST", "/api/proposals/like", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) })).json() as Json).meals as Json[])[0]!;
    const kinds = async () => (await get(t)).proposals.map((x: Json) => x.kind);
    expect((await kinds())[0]).toBe("liked");
    await send(t, t.alice, "POST", "/api/settings/import", { doc: { format: "diet-tracker/settings@1", budgets: { lunch: 20 } } });
    expect(await kinds()).not.toContain("liked"); // budget changed: not adjusted, just not proposed
    await send(t, t.alice, "POST", "/api/settings/import", { doc: { format: "diet-tracker/settings@1", budgets: { lunch: 12 } } });
    expect((await kinds())[0]).toBe("liked");
    await send(t, t.alice, "PUT", `/api/meals/${meal.id}/like`, { liked: false });
    expect(await kinds()).not.toContain("liked");
    await send(t, t.alice, "PUT", `/api/meals/${meal.id}/like`, { liked: true });
    const stockId = (((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items as Json[]).find((s) => s.name === p.items[0].name)!.id;
    await send(t, t.alice, "PATCH", `/api/stock/${stockId}`, { quantity: 1 });
    expect(await kinds()).not.toContain("liked");
  });

  it("old recipes are history only: never proposed, listed with their origin next to the liked ones", async () => {
    const t = await people();
    await load(t);
    await seed(t, t.alice, { format: "diet-tracker/meals@1", meals: [{ name: "Riz au poulet", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "poulet", quantity: 120, unit: "g" }] }] }, { liked: true });
    expect((await get(t)).proposals.every((x: Json) => x.kind === "generated")).toBe(true); // liked or not, an old recipe is not proposed
    const p = (await get(t)).proposals[0];
    const meals = ((await send(t, t.alice, "POST", "/api/proposals/like", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) })).json() as Json).meals as Json[];
    expect(meals.map((m) => m.origin).sort()).toEqual(["legacy", "liked"]);
  });

  it("belongs to one person and needs a session", async () => {
    const t = await people();
    await load(t);
    const p = (await get(t)).proposals[0];
    expect((await get(t, "lunch", t.bob)).empty).toEqual({ reason: "no_sheets" });
    const body = { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) };
    expect((await send(t, t.bob, "POST", "/api/proposals/done", body)).statusCode).toBe(409); // Bob has no such food
    expect(((await send(t, t.bob, "GET", "/api/meals")).json() as Json).meals).toEqual([]);
    for (const [m, u] of [["GET", "/api/proposals"], ["POST", "/api/proposals/replace"], ["POST", "/api/proposals/done"], ["POST", "/api/proposals/like"]]) expect((await t.app.inject({ method: m, url: u } as never)).statusCode).toBe(401);
  });
});

describe("barcodes", () => {
  it("learns a packet, adds scanned packets to the stock, and stays one person's", async () => {
    const t = await people();
    const json = async (method: string, url: string, payload?: unknown, cookie = t.alice) => (await send(t, cookie, method, url, payload)).json() as Json;
    await json("POST", "/api/stock", { name: "riz", quantity: 100, unit: "g" });
    const item = ((await json("GET", "/api/stock")).items as Json[])[0]!;
    expect((await send(t, t.bob, "PUT", "/api/barcodes", { code: "3000000000017", itemId: item.id, quantity: 500 })).statusCode).toBe(404);
    expect((await send(t, t.alice, "PUT", "/api/barcodes", { code: "abc", itemId: item.id, quantity: 500 })).statusCode).toBe(400);
    await json("PUT", "/api/barcodes", { code: "3000000000017", itemId: item.id, quantity: 500 });
    await json("PUT", "/api/barcodes", { code: "3000000000024", itemId: item.id, quantity: 1000 });
    const scan = { lines: [{ code: "3000000000017", count: 2 }, { code: "3000000000024", count: 1 }, { code: "99999999", count: 1 }], day: "2026-12-17" };
    expect(await json("POST", "/api/stock/scan", scan)).toMatchObject({ added: 1, skipped: [{ name: "99999999" }], items: [{ name: "riz", quantity: 2100 }] });
    expect((await json("GET", "/api/barcodes", undefined, t.bob)).barcodes).toEqual([]);
    expect((await json("POST", "/api/stock/scan", scan, t.bob)).added).toBe(0);
    // A replaced stock keeps the codes; an article removed by hand forgets them.
    await json("POST", "/api/stock/import", { doc: stock([["riz", 5, "g"]]), mode: "replace" });
    const again = ((await json("GET", "/api/barcodes")).barcodes as Json[]);
    expect(again.map((b) => b.quantity)).toEqual([500, 1000]);
    await json("DELETE", `/api/stock/${again[0]!.itemId}`);
    await json("POST", "/api/stock", { name: "riz", quantity: 1, unit: "g" });
    expect((await json("GET", "/api/barcodes")).barcodes).toEqual([]);
  });
});
