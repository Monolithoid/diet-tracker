import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exampleMeals, exampleStock, exampleStock2, type AnyStockDoc, type MealsDoc, type StockDoc } from "@diet/shared";
import { MAX_MEALS, UserData } from "../src/userData";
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

const meals = (names: string[], slots: ("breakfast" | "lunch" | "dinner")[] = ["lunch"]): MealsDoc => ({
  format: "diet-tracker/meals@1",
  meals: names.map((name) => ({ name, slots, ingredients: [{ name: "riz", quantity: 80, unit: "g" }] })),
});
const stock = (items: [string, number, "g" | "ml" | "piece"][]): StockDoc => ({
  format: "diet-tracker/stock@1",
  items: items.map(([name, quantity, unit]) => ({ name, quantity, unit })),
});
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("who can reach the data", () => {
  it("every data route needs a session", async () => {
    const { app } = await makeApp();
    const routes: [string, string][] = [
      ["GET", "/api/meals"], ["POST", "/api/meals/import"], ["DELETE", "/api/meals/x"],
      ["GET", "/api/stock"], ["POST", "/api/stock/import"], ["POST", "/api/stock"], ["PATCH", "/api/stock/x"], ["DELETE", "/api/stock/x"],
    ];
    for (const [method, url] of routes) expect((await app.inject({ method, url } as never)).statusCode, `${method} ${url}`).toBe(401);
  });

  it("A's data is invisible to B, and B cannot change or delete it", async () => {
    const ctx = await people();
    const { alice, bob } = ctx;
    const a = (await send(ctx, alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" })).json() as Json;
    await send(ctx, alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    const aStock = ((await send(ctx, alice, "GET", "/api/stock")).json() as Json).items as Json[];

    expect(((await send(ctx, bob, "GET", "/api/meals")).json() as Json).meals).toEqual([]);
    expect(((await send(ctx, bob, "GET", "/api/stock")).json() as Json).items).toEqual([]);

    const mealId = a.meals[0].id as string;
    expect((await send(ctx, bob, "DELETE", `/api/meals/${mealId}`)).statusCode).toBe(404);
    expect((await send(ctx, bob, "DELETE", `/api/stock/${aStock[0]!.id}`)).statusCode).toBe(404);
    expect((await send(ctx, bob, "PATCH", `/api/stock/${aStock[0]!.id}`, { quantity: 1 })).statusCode).toBe(404);
    expect((await send(ctx, bob, "PATCH", `/api/stock/${aStock[0]!.id}`, { quantity: 0 })).statusCode).toBe(404); // 0 would delete

    // Nothing changed for A.
    expect(((await send(ctx, alice, "GET", "/api/meals")).json() as Json).meals).toHaveLength(3);
    expect(((await send(ctx, alice, "GET", "/api/stock")).json() as Json).items).toEqual(aStock);
  });

  it("the same names in two accounts are two separate sets", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: meals(["Riz"]), mode: "add" });
    await send(ctx, ctx.bob, "POST", "/api/meals/import", { doc: meals(["Riz"], ["dinner"]), mode: "add" });
    await send(ctx, ctx.bob, "POST", "/api/stock/import", { doc: stock([["riz", 5, "g"]]), mode: "replace" });
    const a = ((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals as Json[];
    const b = ((await send(ctx, ctx.bob, "GET", "/api/meals")).json() as Json).meals as Json[];
    expect(a[0]!.slots).toEqual(["lunch"]);
    expect(b[0]!.slots).toEqual(["dinner"]);
    expect(((await send(ctx, ctx.alice, "GET", "/api/stock")).json() as Json).items).toEqual([]);
  });

  it("an administrator has no way to read someone's meals or stock", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" });
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "replace" });
    expect(((await send(ctx, ctx.admin, "GET", "/api/meals")).json() as Json).meals).toEqual([]); // the admin's own
    const users = (await send(ctx, ctx.admin, "GET", "/api/admin/users")).json() as Json;
    for (const u of users.users) expect(Object.keys(u).sort()).toEqual(["active", "avatar", "createdAt", "email", "id", "lastLoginAt", "lastSeenAt", "nickname", "role"]);
    expect(JSON.stringify(users)).not.toMatch(/riz|œuf|carotte/);
  });

  it("deleting an account deletes its meals and stock, and nobody else's", async () => {
    const ctx = await people();
    for (const c of [ctx.alice, ctx.bob]) {
      await send(ctx, c, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" });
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
      if (/\b(FROM|INTO|UPDATE|JOIN|TABLE)\s+(meals|meal_ingredients|stock_items|meal_log|plan_entries|plan_settings|shopping_checks|foods|user_settings|meal_log_items)\b/i.test(readFileSync(join(dir, f), "utf8"))) offenders.push(f);
    }
    expect(offenders, "go through UserData instead").toEqual([]);
  });
});

describe("meals", () => {
  it("'add' keeps the meals already there: the same name is left as it is and reported", async () => {
    const ctx = await people();
    const imp = async (doc: MealsDoc, mode: string) => (await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc, mode })).json() as Json;
    const first = await imp(exampleMeals, "add");
    expect([first.created, first.removed, first.skipped]).toEqual([3, 0, []]);
    expect(first.meals.map((m: Json) => m.name)).toEqual(["Flocons d'avoine au lait", "Omelette et salade", "Riz sauté aux légumes"]);
    const id = first.meals.find((m: Json) => m.name === "Omelette et salade").id;

    const again = meals(["omelette ET salade", "Soupe"], ["dinner"]);
    again.meals[0]!.ingredients = [{ name: "sel", quantity: 1, unit: "g" }];
    const second = await imp(again, "add");
    expect([second.created, second.removed]).toEqual([1, 0]);
    expect(second.skipped).toEqual([{ name: "omelette ET salade", reason: "un repas porte déjà ce nom : laissé tel quel" }]);
    expect(second.meals).toHaveLength(4);
    const omelette = second.meals.find((m: Json) => m.id === id);
    expect(omelette.name).toBe("Omelette et salade"); // untouched: same id, name, ingredients
    expect(omelette.ingredients.map((i: Json) => i.name)).toEqual(["œuf", "salade verte"]);
  });

  it("'replace' erases every old meal first, keeps the journal, and is all or nothing", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" });
    const old = ((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals as Json[];
    await send(ctx, ctx.alice, "POST", `/api/meals/${old[0]!.id}/done`, { slot: "breakfast", day: "2026-12-16" });
    const r = (await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: meals(["Soupe", "omelette et salade"], ["dinner"]), mode: "replace" })).json() as Json;
    expect([r.created, r.removed, r.skipped]).toEqual([2, 3, []]);
    expect(r.meals.map((m: Json) => m.name).sort()).toEqual(["Soupe", "omelette et salade"]);
    expect(r.meals.some((m: Json) => old.some((o) => o.id === m.id))).toBe(false); // new meals, new ids
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM meal_ingredients").get() as { n: number }).n).toBe(2); // no orphan ingredient
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM meal_log").get() as { n: number }).n).toBe(1); // history kept
    // An invalid document erases nothing.
    const bad = await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: { format: "diet-tracker/meals@1", meals: [] }, mode: "replace" });
    expect(bad.statusCode).toBe(400);
    expect(((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals).toHaveLength(2);
  });

  it("replacing meals never touches another account", async () => {
    const ctx = await people();
    await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" });
    await send(ctx, ctx.bob, "POST", "/api/meals/import", { doc: meals(["Soupe"]), mode: "replace" });
    expect(((await send(ctx, ctx.alice, "GET", "/api/meals")).json() as Json).meals).toHaveLength(3);
  });

  it("refuses a meals import without a valid mode", async () => {
    const ctx = await people();
    for (const body of [{ doc: exampleMeals }, { doc: exampleMeals, mode: "merge" }])
      expect((await send(ctx, ctx.alice, "POST", "/api/meals/import", body)).statusCode).toBe(400);
  });

  it("deletes a meal with its ingredients", async () => {
    const ctx = await people();
    const r = (await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleMeals, mode: "add" })).json() as Json;
    const after = (await send(ctx, ctx.alice, "DELETE", `/api/meals/${r.meals[0].id}`)).json() as Json;
    expect(after.meals).toHaveLength(2);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM meal_ingredients").get() as { n: number }).n).toBe(after.meals.flatMap((m: Json) => m.ingredients).length);
    expect((await send(ctx, ctx.alice, "DELETE", `/api/meals/${r.meals[0].id}`)).statusCode).toBe(404);
  });

  it("is all or nothing: past the limit, nothing is added", async () => {
    const ctx = await people();
    const me = (await send(ctx, ctx.alice, "GET", "/api/me")).json() as Json;
    const d = new UserData(ctx.db, me.id, () => clock.t);
    d.importMeals(meals(Array.from({ length: MAX_MEALS - 1 }, (_, i) => `M${i}`)), "add");
    const before = JSON.stringify(d.listMeals());
    const doc = meals(["New 1", "New 2"], ["dinner"]); // 499 + 2 = 501
    const r = await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc, mode: "add" });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "too_many_meals" });
    expect(JSON.stringify(d.listMeals())).toBe(before);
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
    expect((await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: exampleStock, mode: "add" })).statusCode).toBe(400); // wrong kind
  });

  it("refuse a bad envelope or an unknown mode", async () => {
    const ctx = await people();
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "merge" })).statusCode).toBe(400);
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock })).statusCode).toBe(400);
    expect((await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: exampleStock, mode: "add", extra: 1 })).statusCode).toBe(400);
  });

  it("accept a large paste but refuse an absurd one", async () => {
    const ctx = await people();
    const big = meals(Array.from({ length: 400 }, (_, i) => `Repas numéro ${i} avec un nom assez long pour peser`));
    for (const m of big.meals) m.ingredients = Array.from({ length: 40 }, (_, k) => ({ name: `ingrédient ${k}`, quantity: 1, unit: "g" as const }));
    expect(JSON.stringify({ doc: big }).length).toBeGreaterThan(64 * 1024); // beyond the default body limit
    expect((await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: big, mode: "add" })).statusCode).toBe(200);
    const huge = { doc: { format: "diet-tracker/meals@1", pad: "x".repeat(2 * 1024 * 1024) } };
    expect((await send(ctx, ctx.alice, "POST", "/api/meals/import", huge)).statusCode).toBe(413);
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

describe("suggestion and done", () => {
  const DAY = "2026-12-16";
  const setup = async () => {
    const ctx = await people();
    const imp = (await send(ctx, ctx.alice, "POST", "/api/meals/import", { doc: {
      format: "diet-tracker/meals@1",
      meals: [
        { name: "Riz au lait", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "lait", quantity: 300, unit: "ml" }] },
        { name: "Omelette", slots: ["lunch", "dinner"], ingredients: [{ name: "œuf", quantity: 3, unit: "piece" }, { name: "sel", quantity: 1, unit: "g" }] },
      ],
    }, mode: "add" })).json() as Json;
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { doc: stock([["riz", 500, "g"], ["lait", 200, "ml"], ["œuf", 2, "piece"]]), mode: "replace" });
    const id = (n: string) => imp.meals.find((m: Json) => m.name === n).id as string;
    const suggestion = async (cookie = ctx.alice, slot = "lunch", day = DAY) => (await send(ctx, cookie, "GET", `/api/suggestion?slot=${slot}&day=${day}`)).json() as Json;
    const done = (cookie: string, mealId: string, slot = "lunch", day = DAY) => send(ctx, cookie, "POST", `/api/meals/${mealId}/done`, { slot, day });
    const stockOf = async (cookie = ctx.alice) => Object.fromEntries((((await send(ctx, cookie, "GET", "/api/stock")).json() as Json).items as Json[]).map((i) => [i.name, i.quantity]));
    return { ...ctx, id, suggestion, done, stockOf };
  };

  it("needs a session and a valid slot and day", async () => {
    const t = await setup();
    expect((await t.app.inject({ method: "GET", url: `/api/suggestion?slot=lunch&day=${DAY}` })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: `/api/meals/x/done`, payload: {} } as never)).statusCode).toBe(401);
    for (const q of ["", "slot=lunch", `day=${DAY}`, `slot=brunch&day=${DAY}`, "slot=lunch&day=2026-02-30", "slot=lunch&day=hier", `slot=lunch&day=${DAY}&x=1`])
      expect((await send(t, t.alice, "GET", `/api/suggestion?${q}`)).statusCode, q).toBe(400);
    expect((await t.done(t.alice, t.id("Omelette"), "lunch", "2026-13-01")).statusCode).toBe(400);
    expect((await t.done(t.alice, t.id("Omelette"), "tea")).statusCode).toBe(400);
  });

  it("proposes the feasible meal first and reports what is missing for the other", async () => {
    const t = await setup();
    const s = await t.suggestion();
    expect(s.candidates.map((c: Json) => [c.meal.name, c.feasible])).toEqual([["Riz au lait", false], ["Omelette", false]]); // 1 ingredient short, then 2
    const lait = s.candidates[0];
    expect(lait.missing).toEqual([{ name: "lait", quantity: 100, unit: "ml", kind: "short" }]);
    expect((await t.suggestion(t.alice, "dinner")).candidates.map((c: Json) => c.meal.name)).toEqual(["Omelette"]);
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

  it("remembers what was done: the meal goes behind, and comes back after 3 days", async () => {
    const t = await setup();
    await send(t, t.alice, "POST", "/api/stock/import", { doc: stock([["riz", 500, "g"], ["lait", 1000, "ml"], ["œuf", 6, "piece"], ["sel", 5, "g"]]), mode: "replace" });
    expect((await t.suggestion()).candidates.map((c: Json) => c.meal.name)).toEqual(["Omelette", "Riz au lait"]);
    await t.done(t.alice, t.id("Omelette"));
    const after = await t.suggestion();
    expect(after.candidates.map((c: Json) => [c.meal.name, c.recent])).toEqual([["Riz au lait", false], ["Omelette", true]]);
    expect(after.candidates[1].lastDone).toBe(DAY);
    expect((await t.suggestion(t.alice, "lunch", "2026-12-18")).candidates[1].recent).toBe(true);
    expect((await t.suggestion(t.alice, "lunch", "2026-12-19")).candidates.map((c: Json) => c.recent)).toEqual([false, false]);
  });

  it("ignores a journal day in the future, so a wrong clock cannot switch the rotation off", async () => {
    const t = await setup();
    await t.done(t.alice, t.id("Omelette"), "lunch", "2099-01-01");
    await t.done(t.alice, t.id("Omelette"), "lunch", DAY);
    const c = (await t.suggestion()).candidates.find((x: Json) => x.meal.name === "Omelette");
    expect([c.recent, c.lastDone]).toEqual([true, DAY]);
  });

  it("shows a picked meal first, only if it is the person's own", async () => {
    const t = await setup();
    const url = (pick: string) => `/api/suggestion?slot=lunch&day=${DAY}&pick=${pick}`;
    const first = async (cookie: string, pick: string) => ((await send(t, cookie, "GET", url(pick))).json() as Json).candidates.map((c: Json) => c.meal.name);
    expect(await first(t.alice, t.id("Omelette"))).toEqual(["Omelette", "Riz au lait"]);
    expect(await first(t.alice, t.id("Riz au lait"))).toEqual(["Riz au lait", "Omelette"]);
    expect(await first(t.bob, t.id("Omelette"))).toEqual([]); // another person's id gives nothing
    expect((await send(t, t.alice, "GET", url("x".repeat(65)))).statusCode).toBe(400);
  });

  it("handles breakfast: stored, proposed in the morning, journaled", async () => {
    const t = await setup();
    const doc = meals(["Flocons"], ["breakfast"]);
    doc.meals[0]!.ingredients = [{ name: "lait", quantity: 100, unit: "ml" }];
    const imp = (await send(t, t.alice, "POST", "/api/meals/import", { doc, mode: "add" })).json() as Json;
    expect(imp.meals.find((m: Json) => m.name === "Flocons").slots).toEqual(["breakfast"]);
    const s = await t.suggestion(t.alice, "breakfast");
    expect(s.candidates.map((c: Json) => c.meal.name)).toEqual(["Flocons"]);
    expect((await t.suggestion(t.alice, "lunch")).candidates.map((c: Json) => c.meal.name)).not.toContain("Flocons");
    expect((await t.done(t.alice, t.id("Omelette"), "breakfast")).statusCode).toBe(200); // never refused, whatever the slot
    expect(((await t.suggestion(t.alice, "breakfast")).candidates[0]).meal.name).toBe("Flocons");
  });

  it("keeps the history when a meal is deleted or imported again", async () => {
    const t = await setup();
    await t.done(t.alice, t.id("Omelette"));
    await send(t, t.alice, "DELETE", `/api/meals/${t.id("Omelette")}`);
    await send(t, t.alice, "POST", "/api/meals/import", { doc: meals(["omelette"], ["lunch"]), mode: "add" });
    expect((await t.suggestion()).candidates.find((c: Json) => c.meal.name === "omelette").recent).toBe(true);
  });

  it("A's meals, stock and journal are out of B's reach", async () => {
    const t = await setup();
    const r = await t.done(t.bob, t.id("Omelette"));
    expect([r.statusCode, r.json()]).toEqual([404, { error: "meal_not_found" }]);
    expect(await t.stockOf()).toEqual({ riz: 500, lait: 200, "œuf": 2 }); // untouched
    expect((await t.suggestion(t.bob)).candidates).toEqual([]);
    await t.done(t.alice, t.id("Omelette"));
    await send(t, t.bob, "POST", "/api/meals/import", { doc: meals(["Omelette"], ["lunch"]), mode: "add" });
    expect((await t.suggestion(t.bob)).candidates[0].lastDone).toBeNull(); // A's journal does not count for B
  });

  it("deleting an account erases its journal", async () => {
    const t = await setup();
    await t.done(t.alice, t.id("Omelette"));
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM meal_log").get() as { n: number }).n).toBe(1);
    await send(t, t.alice, "DELETE", "/api/me", { confirm: "alice@example.test" });
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM meal_log").get() as { n: number }).n).toBe(0);
  });
});

describe("plan and shopping", () => {
  const DAY = "2026-12-17";
  const setup = async () => {
    const ctx = await people();
    const pt = (day: string, slot: string) => ({ day, slot });
    const range = (cookie: string, start: [string, string], end: [string, string]) => send(ctx, cookie, "PUT", "/api/plan/range", { start: pt(...start), end: pt(...end) });
    await range(ctx.alice, [DAY, "breakfast"], ["2026-12-23", "dinner"]); // the week from the 17th, chosen before there are meals
    const imp = (await send(ctx, ctx.alice, "POST", "/api/meals/import", { mode: "add", doc: {
      format: "diet-tracker/meals@1",
      meals: [
        { name: "Flocons", slots: ["breakfast"], ingredients: [{ name: "flocons", quantity: 50, unit: "g" }, { name: "lait", quantity: 200, unit: "ml" }] },
        { name: "Riz", slots: ["lunch", "dinner"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "sel", quantity: 1, unit: "g" }] },
        { name: "Pâtes", slots: ["lunch", "dinner"], ingredients: [{ name: "pâtes", quantity: 90, unit: "g" }, { name: "sel", quantity: 1, unit: "g" }] },
        { name: "Soupe", slots: ["dinner"], ingredients: [{ name: "bouillon", quantity: 200, unit: "ml" }] },
      ],
    } })).json() as Json;
    await send(ctx, ctx.alice, "POST", "/api/stock/import", { mode: "replace", doc: stock([["riz", 1000, "g"], ["lait", 100, "ml"]]) });
    const id = (n: string) => imp.meals.find((m: Json) => m.name === n).id as string;
    const plan = async (cookie = ctx.alice) => ((await send(ctx, cookie, "GET", "/api/plan")).json() as Json).entries as Json[];
    const generate = async (cookie = ctx.alice, from = DAY) => ((await send(ctx, cookie, "POST", "/api/plan/generate", { from })).json() as Json).entries as Json[];
    const shopping = async (cookie = ctx.alice) => ((await send(ctx, cookie, "GET", "/api/shopping")).json() as Json).lines as Json[];
    return { ...ctx, id, plan, generate, shopping, range, pt };
  };

  it("needs a session and valid dates, slots and bodies", async () => {
    const t = await setup();
    for (const [m, u] of [["GET", "/api/plan"], ["PUT", "/api/plan/range"], ["POST", "/api/plan/generate"], ["PUT", "/api/plan/2026-12-17/lunch"], ["DELETE", "/api/plan/2026-12-17/lunch"], ["GET", "/api/shopping"], ["PUT", "/api/shopping/check"], ["POST", "/api/shopping/buy"]])
      expect((await t.app.inject({ method: m, url: u } as never)).statusCode, `${m} ${u}`).toBe(401);
    const bad = (start: Json, end: Json, extra: Json = {}) => send(t, t.alice, "PUT", "/api/plan/range", { start, end, ...extra });
    expect((await bad(t.pt(DAY, "dinner"), t.pt(DAY, "lunch"))).statusCode).toBe(400); // backwards
    expect((await bad(t.pt(DAY, "lunch"), t.pt("2026-12-24", "lunch"))).statusCode).toBe(400); // 22 meals: more than a week
    expect((await bad(t.pt("2019-12-31", "lunch"), t.pt(DAY, "lunch"))).statusCode).toBe(400);
    expect((await bad(t.pt("hier", "lunch"), t.pt(DAY, "lunch"))).statusCode).toBe(400);
    expect((await bad(t.pt(DAY, "brunch"), t.pt(DAY, "lunch"))).statusCode).toBe(400);
    expect((await bad(t.pt(DAY, "lunch"), t.pt(DAY, "lunch"), { x: 1 })).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", "/api/plan/range", { start: t.pt(DAY, "lunch") })).statusCode).toBe(400);
    expect((await bad(t.pt(DAY, "lunch"), t.pt(DAY, "lunch"))).statusCode).toBe(200); // a single meal is fine
    expect((await bad(t.pt(DAY, "lunch"), t.pt("2026-12-24", "breakfast"))).statusCode).toBe(200); // 21 meals, starting at lunch
    expect((await send(t, t.alice, "PUT", "/api/plan/2026-12-17/brunch", { mealId: t.id("Riz"), from: DAY })).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", "/api/plan/2026-13-17/lunch", { mealId: t.id("Riz"), from: DAY })).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, {})).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", "/api/shopping/check", { name: "riz", unit: "kg", checked: true })).statusCode).toBe(400);
  });

  it("generates 21 entries for the week, only meals of the right slot, and the shopping follows", async () => {
    const t = await setup();
    expect(await t.plan()).toEqual([]);
    const p = await t.generate();
    expect(p).toHaveLength(21);
    expect(p[0]).toMatchObject({ day: DAY, slot: "breakfast", mealName: "Flocons", done: false });
    for (const e of p) expect(e.slot === "breakfast" ? ["Flocons"] : e.slot === "lunch" ? ["Riz", "Pâtes"] : ["Riz", "Pâtes", "Soupe"]).toContain(e.mealName);
    expect(await t.plan()).toEqual(p);
    const lines = await t.shopping();
    const by = Object.fromEntries(lines.map((l) => [l.name, l.quantity]));
    expect(by["flocons"]).toBe(350); // 7 breakfasts of 50 g, none in stock
    expect(by["lait"]).toBe(1300); // 7 x 200 ml - 100 ml in stock
    expect(lines.every((l) => l.checked === false)).toBe(true);
  });

  it("shows and counts only the meals between the first and the last one chosen, and keeps the others", async () => {
    const t = await setup();
    const week = await t.generate();
    const full = Object.fromEntries((await t.shopping()).map((l) => [l.name, l.quantity]));
    const r = (await t.range(t.alice, [DAY, "dinner"], ["2026-12-18", "lunch"])).json() as Json; // dinner of the 17th .. lunch of the 18th
    expect(r.range).toEqual({ start: t.pt(DAY, "dinner"), end: t.pt("2026-12-18", "lunch") });
    expect((await t.plan()).map((e) => `${e.day} ${e.slot}`)).toEqual([`${DAY} dinner`, "2026-12-18 breakfast", "2026-12-18 lunch"]);
    const some = Object.fromEntries((await t.shopping()).map((l) => [l.name, l.quantity]));
    expect(some["flocons"]).toBe(50); // one breakfast inside, not seven
    expect(some["lait"]).toBe(100); // 200 - 100 in stock
    await t.range(t.alice, [DAY, "breakfast"], ["2026-12-23", "dinner"]); // back to the whole week
    expect(await t.plan()).toEqual(week); // nothing was lost
    expect(Object.fromEntries((await t.shopping()).map((l) => [l.name, l.quantity]))).toEqual(full);
  });

  it("generating plans only the chosen meals: the others, done ones, and meals outside are left alone", async () => {
    const t = await setup();
    const week = await t.generate();
    await t.range(t.alice, ["2026-12-19", "lunch"], ["2026-12-19", "dinner"]);
    const inner = await t.generate();
    expect(inner).toHaveLength(2);
    await t.range(t.alice, [DAY, "breakfast"], ["2026-12-23", "dinner"]);
    const all = await t.plan();
    expect(all).toHaveLength(21);
    const outside = (e: Json) => !(e.day === "2026-12-19" && e.slot !== "breakfast");
    expect(all.filter(outside)).toEqual(week.filter(outside)); // untouched
  });

  it("can be set far from today (a trip, shopping in advance), and plans from the stock as it is", async () => {
    const t = await setup();
    await t.range(t.alice, ["2027-02-10", "lunch"], ["2027-02-12", "dinner"]);
    const p = await t.generate();
    expect(p.map((e) => `${e.day} ${e.slot}`)).toEqual(["2027-02-10 lunch", "2027-02-10 dinner", "2027-02-11 breakfast", "2027-02-11 lunch", "2027-02-11 dinner", "2027-02-12 breakfast", "2027-02-12 lunch", "2027-02-12 dinner"]);
    expect((await t.shopping()).length).toBeGreaterThan(0);
    expect(((await send(t, t.alice, "GET", "/api/plan")).json() as Json).range.start).toEqual(t.pt("2027-02-10", "lunch"));
  });

  it("without a chosen range there is nothing to show, to plan or to buy", async () => {
    const t = await setup();
    const r = (await send(t, t.bob, "GET", "/api/plan")).json() as Json;
    expect(r).toEqual({ range: null, entries: [] });
    expect((await send(t, t.bob, "POST", "/api/plan/generate", { from: DAY })).json()).toEqual({ error: "no_range" });
    expect(await t.shopping(t.bob)).toEqual([]);
    expect((await send(t, t.bob, "PUT", `/api/plan/${DAY}/lunch`, { mealId: "x", from: DAY })).json()).toEqual({ error: "out_of_range" });
  });

  it("refuses to put a meal outside the chosen range", async () => {
    const t = await setup();
    await t.range(t.alice, [DAY, "lunch"], [DAY, "dinner"]);
    expect((await send(t, t.alice, "PUT", `/api/plan/${DAY}/breakfast`, { mealId: t.id("Flocons"), from: DAY })).json()).toEqual({ error: "out_of_range" });
    expect((await send(t, t.alice, "PUT", `/api/plan/2026-12-18/lunch`, { mealId: t.id("Riz"), from: DAY })).statusCode).toBe(409);
    expect((await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, { mealId: t.id("Riz"), from: DAY })).statusCode).toBe(200);
  });

  it("widening the range plans the added meals at once and the shopping follows; the others are left alone", async () => {
    const t = await setup();
    await t.range(t.alice, [DAY, "lunch"], [DAY, "dinner"]);
    const before = await t.generate();
    expect(before).toHaveLength(2);
    const small = (await t.shopping()).length;
    const r = (await t.range(t.alice, [DAY, "lunch"], ["2026-12-19", "dinner"])).json() as Json; // two more days
    expect(r.entries).toHaveLength(8); // lunch+dinner of the 17th kept, the 18th and 19th planned
    expect((r.entries as Json[]).slice(0, 2)).toEqual(before); // what was there did not change
    expect((await t.shopping()).length).toBeGreaterThan(small); // flocons, lait... for the new breakfasts
    const narrower = (await t.range(t.alice, [DAY, "lunch"], [DAY, "dinner"])).json() as Json;
    expect(narrower.entries).toEqual(before);
    const again = (await t.range(t.alice, [DAY, "lunch"], ["2026-12-19", "dinner"])).json() as Json; // widened again: the kept entries come back
    expect(again.entries).toEqual(r.entries);
  });

  it("generating drops the days before today", async () => {
    const t = await setup();
    await t.generate();
    const next = await t.generate(t.alice, "2026-12-18"); // "today" is now the 18th
    expect(next.filter((e) => e.day === DAY)).toEqual([]);
    expect(next).toHaveLength(18); // the 17th is gone, the 18th..23rd are planned again
  });

  it("keeps a settled (done) slot when the plan is generated again the same day", async () => {
    const t = await setup();
    await t.generate();
    await send(t, t.alice, "POST", `/api/meals/${t.id("Flocons")}/done`, { slot: "breakfast", day: DAY });
    const again = await t.generate();
    expect(again).toHaveLength(21);
    expect(again[0]).toMatchObject({ slot: "breakfast", mealName: "Flocons", done: true });
  });

  it("what was really eaten replaces what was planned, and settles the slot", async () => {
    const t = await setup();
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, { mealId: t.id("Riz"), from: DAY });
    await send(t, t.alice, "POST", `/api/meals/${t.id("Pâtes")}/done`, { slot: "lunch", day: DAY });
    expect((await t.plan()).map((e) => [e.slot, e.mealName, e.done])).toEqual([["lunch", "Pâtes", true]]);
    expect(await t.shopping()).toEqual([]); // nothing left to buy for a settled slot
  });

  it("a settled slot cannot be changed or removed through the API", async () => {
    const t = await setup();
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, { mealId: t.id("Riz"), from: DAY });
    await send(t, t.alice, "POST", `/api/meals/${t.id("Riz")}/done`, { slot: "lunch", day: DAY });
    expect((await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, { mealId: t.id("Pâtes"), from: DAY })).json()).toEqual({ error: "entry_done" });
    expect((await send(t, t.alice, "DELETE", `/api/plan/${DAY}/lunch`)).statusCode).toBe(409);
    expect((await t.plan())[0]).toMatchObject({ mealName: "Riz", done: true });
  });

  it("a tick disappears with its line, so it does not come back weeks later", async () => {
    const t = await setup();
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/dinner`, { mealId: t.id("Soupe"), from: DAY });
    await send(t, t.alice, "PUT", "/api/shopping/check", { name: "bouillon", unit: "ml", checked: true });
    expect((await t.shopping())[0]).toMatchObject({ name: "bouillon", checked: true });
    await send(t, t.alice, "DELETE", `/api/plan/${DAY}/dinner`);
    expect(await t.shopping()).toEqual([]);
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/dinner`, { mealId: t.id("Soupe"), from: DAY });
    expect((await t.shopping())[0]).toMatchObject({ name: "bouillon", checked: false }); // not ticked any more
  });

  it("'buy' refuses a quantity the format could not hold", async () => {
    const t = await setup();
    const doc = meals(["Bain"], ["dinner"]);
    doc.meals[0]!.ingredients = [{ name: "eau", quantity: 60000, unit: "ml" }];
    await send(t, t.alice, "POST", "/api/meals/import", { doc, mode: "add" });
    const bain = ((await send(t, t.alice, "GET", "/api/meals")).json() as Json).meals.find((m: Json) => m.name === "Bain").id;
    for (const slot of ["lunch", "dinner"]) await send(t, t.alice, "PUT", `/api/plan/${DAY}/${slot}`, { mealId: bain, from: DAY });
    await send(t, t.alice, "PUT", "/api/shopping/check", { name: "eau", unit: "ml", checked: true });
    expect((await t.shopping()).find((l) => l.name === "eau")!.quantity).toBe(120000);
    const r = (await send(t, t.alice, "POST", "/api/shopping/buy", {})).json() as Json;
    expect([r.bought, r.skipped[0].name]).toEqual([0, "eau"]);
    expect(((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items.find((i: Json) => i.name === "eau")).toBeUndefined();
  });

  it("a done meal no longer counts in the shopping list", async () => {
    const t = await setup();
    await t.generate();
    const before = Object.fromEntries((await t.shopping()).map((l) => [l.name, l.quantity]));
    await send(t, t.alice, "POST", `/api/meals/${t.id("Flocons")}/done`, { slot: "breakfast", day: DAY });
    const after = Object.fromEntries((await t.shopping()).map((l) => [l.name, l.quantity]));
    expect(after["flocons"]).toBe(before["flocons"]! - 50);
  });

  it("edits one slot: put a meal, replace it, remove it", async () => {
    const t = await setup();
    const put = (slot: string, meal: string) => send(t, t.alice, "PUT", `/api/plan/${DAY}/${slot}`, { mealId: meal, from: DAY });
    expect((await put("dinner", t.id("Soupe"))).statusCode).toBe(200);
    expect((await put("dinner", t.id("Riz"))).statusCode).toBe(200);
    expect((await t.plan()).map((e) => [e.slot, e.mealName])).toEqual([["dinner", "Riz"]]);
    expect((await put("lunch", "no-such-meal")).statusCode).toBe(404);
    expect((await send(t, t.alice, "DELETE", `/api/plan/${DAY}/dinner`)).statusCode).toBe(200);
    expect((await send(t, t.alice, "DELETE", `/api/plan/${DAY}/dinner`)).statusCode).toBe(404);
    expect(await t.plan()).toEqual([]);
  });

  it("deleting a meal takes it out of the plan", async () => {
    const t = await setup();
    await t.generate();
    await send(t, t.alice, "DELETE", `/api/meals/${t.id("Flocons")}`);
    expect((await t.plan()).filter((e) => e.slot === "breakfast")).toEqual([]);
  });

  it("ticks lines, and 'buy' puts the missing quantity into the stock and unticks", async () => {
    const t = await setup();
    await t.generate();
    const tick = (name: string, unit: string, checked = true) => send(t, t.alice, "PUT", "/api/shopping/check", { name, unit, checked });
    expect((await tick("Flocons", "g")).statusCode).toBe(200);
    expect((await tick("lait", "ml")).statusCode).toBe(200);
    expect((await t.shopping()).filter((l) => l.checked).map((l) => l.name).sort()).toEqual(["flocons", "lait"]);
    await tick("lait", "ml", false);
    const r = (await send(t, t.alice, "POST", "/api/shopping/buy", {})).json() as Json;
    expect(r).toEqual({ bought: 1, skipped: [] });
    const st = Object.fromEntries((((await send(t, t.alice, "GET", "/api/stock")).json() as Json).items as Json[]).map((i) => [i.name, i.quantity]));
    expect(st["flocons"]).toBe(350); // exactly what was missing
    expect(st["lait"]).toBe(100); // not ticked: untouched
    const after = await t.shopping();
    expect(after.find((l) => l.name === "flocons")).toBeUndefined(); // nothing missing any more
    expect(after.find((l) => l.name === "lait")).toBeDefined();
    expect((await send(t, t.alice, "POST", "/api/shopping/buy", {})).json()).toEqual({ bought: 0, skipped: [] });
  });

  it("'buy' leaves a line alone when the stock has it in another unit, and says so", async () => {
    const t = await setup();
    await send(t, t.alice, "POST", "/api/stock", { name: "bouillon", quantity: 1, unit: "piece" });
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/dinner`, { mealId: t.id("Soupe"), from: DAY });
    await send(t, t.alice, "PUT", "/api/shopping/check", { name: "bouillon", unit: "ml", checked: true });
    const r = (await send(t, t.alice, "POST", "/api/shopping/buy", {})).json() as Json;
    expect(r.bought).toBe(0);
    expect(r.skipped[0].reason).toMatch(/déjà au stock en pièce, pas en ml/);
    expect((await t.shopping()).find((l) => l.name === "bouillon")!.checked).toBe(true); // still ticked
  });

  it("A's plan, meals and ticks are out of B's reach", async () => {
    const t = await setup();
    await t.generate();
    expect(await t.plan(t.bob)).toEqual([]);
    expect(await t.shopping(t.bob)).toEqual([]);
    await t.range(t.bob, [DAY, "breakfast"], ["2026-12-23", "dinner"]);
    expect((await send(t, t.bob, "PUT", `/api/plan/${DAY}/lunch`, { mealId: t.id("Riz"), from: DAY })).statusCode).toBe(404); // A's meal
    expect((await send(t, t.bob, "DELETE", `/api/plan/${DAY}/lunch`)).statusCode).toBe(404);
    expect(((await send(t, t.bob, "POST", "/api/plan/generate", { from: DAY })).json() as Json).entries).toEqual([]); // B has no meals; A's plan is untouched
    expect(await t.plan()).toHaveLength(21);
    await send(t, t.alice, "PUT", "/api/shopping/check", { name: "flocons", unit: "g", checked: true });
    expect((await send(t, t.bob, "POST", "/api/shopping/buy", {})).json()).toEqual({ bought: 0, skipped: [] });
    expect((await t.shopping()).find((l) => l.name === "flocons")!.checked).toBe(true);
  });

  it("deleting an account erases its plan and ticks", async () => {
    const t = await setup();
    await t.generate();
    await send(t, t.alice, "PUT", "/api/shopping/check", { name: "flocons", unit: "g", checked: true });
    await send(t, t.alice, "DELETE", "/api/me", { confirm: "alice@example.test" });
    for (const tbl of ["plan_entries", "shopping_checks"]) expect((t.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get() as { n: number }).n, tbl).toBe(0);
  });

  it("stops a runaway client from filling the plan", async () => {
    const t = await setup();
    let last = 200;
    for (let i = 0; i < 205 && last === 200; i++) {
      const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
      await t.range(t.alice, [d, "lunch"], [d, "lunch"]); // the range moves, one meal at a time
      last = (await send(t, t.alice, "PUT", `/api/plan/${d}/lunch`, { mealId: t.id("Riz"), from: "2026-01-01" })).statusCode;
    }
    expect(last).toBe(409);
  });

  it("A's range is A's own, and deleting an account erases it", async () => {
    const t = await setup();
    expect(((await send(t, t.bob, "GET", "/api/plan")).json() as Json).range).toBeNull();
    await send(t, t.alice, "DELETE", "/api/me", { confirm: "alice@example.test" });
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM plan_settings").get() as { n: number }).n).toBe(0);
  });
});

describe("editing a meal and liking it", () => {
  const DAY = "2026-12-17";
  const setup = async () => {
    const ctx = await people();
    const imp = (await send(ctx, ctx.alice, "POST", "/api/meals/import", { mode: "add", doc: {
      format: "diet-tracker/meals@1",
      meals: [
        { name: "Riz sauté", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "œuf", quantity: 2, unit: "piece" }] },
        { name: "Pâtes", slots: ["lunch", "dinner"], ingredients: [{ name: "pâtes", quantity: 90, unit: "g" }] },
      ],
    } })).json() as Json;
    const id = (n: string) => imp.meals.find((m: Json) => m.name === n).id as string;
    const edit = (cookie: string, mealId: string, meal: Json | null, extra: Json = {}) =>
      send(ctx, cookie, "PUT", `/api/meals/${mealId}`, { doc: { format: "diet-tracker/meals@1", meals: meal ? [meal] : [] , ...extra } });
    const list = async (cookie = ctx.alice) => ((await send(ctx, cookie, "GET", "/api/meals")).json() as Json).meals as Json[];
    return { ...ctx, id, edit, list };
  };
  const riz = (over: Json = {}) => ({ name: "Riz cantonais", slots: ["lunch", "dinner"], ingredients: [{ name: "riz", quantity: 100, unit: "g" }, { name: "petit pois", quantity: 50, unit: "g" }], ...over });

  it("rewrites a meal in place: new name, moments and ingredients, same id", async () => {
    const t = await setup();
    const r = await t.edit(t.alice, t.id("Riz sauté"), riz());
    expect(r.statusCode).toBe(200);
    const m = ((r.json() as Json).meals as Json[]).find((x) => x.id === t.id("Riz sauté"))!;
    expect(m).toMatchObject({ name: "Riz cantonais", slots: ["lunch", "dinner"], liked: false });
    expect(m.ingredients.map((i: Json) => i.name)).toEqual(["riz", "petit pois"]); // order kept, the egg is gone
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM meal_ingredients").get() as { n: number }).n).toBe(3); // 2 + 1, no orphan
    expect(await t.list()).toHaveLength(2);
  });

  it("keeps what points at the meal: the plan, the 'j'aime', and the history follows the new name", async () => {
    const t = await setup();
    const rizId = t.id("Riz sauté");
    await send(t, t.alice, "PUT", "/api/plan/range", { start: { day: DAY, slot: "lunch" }, end: { day: DAY, slot: "lunch" } });
    await send(t, t.alice, "PUT", `/api/plan/${DAY}/lunch`, { mealId: rizId, from: DAY });
    await send(t, t.alice, "PUT", `/api/meals/${rizId}/like`, { liked: true });
    await send(t, t.alice, "POST", `/api/meals/${rizId}/done`, { slot: "lunch", day: "2026-12-16" });
    await t.edit(t.alice, rizId, riz());
    const plan = ((await send(t, t.alice, "GET", `/api/plan?from=${DAY}`)).json() as Json).entries as Json[];
    expect(plan).toMatchObject([{ slot: "lunch", mealId: rizId, mealName: "Riz cantonais" }]);
    expect((await t.list()).find((m) => m.id === rizId)!.liked).toBe(true);
    const s = ((await send(t, t.alice, "GET", `/api/suggestion?slot=lunch&day=${DAY}`)).json() as Json).candidates as Json[];
    expect(s.find((c) => c.meal.id === rizId)).toMatchObject({ lastDone: "2026-12-16", recent: true }); // still remembered under the new name
  });

  it("refuses a name another meal already has, and changes nothing", async () => {
    const t = await setup();
    const r = await t.edit(t.alice, t.id("Riz sauté"), riz({ name: "pâtes" }));
    expect([r.statusCode, r.json()]).toEqual([409, { error: "name_taken" }]);
    expect((await t.list()).map((m) => m.name)).toEqual(["Pâtes", "Riz sauté"]);
    expect((await t.edit(t.alice, t.id("Riz sauté"), riz({ name: "RIZ SAUTÉ" }))).statusCode).toBe(200); // its own name, other case: fine
  });

  it("checks the document like an import, and wants exactly one meal", async () => {
    const t = await setup();
    const bad = await t.edit(t.alice, t.id("Pâtes"), riz({ slots: ["brunch"], ingredients: [{ name: "x", quantity: -1, unit: "g" }] }));
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as Json).error).toBe("invalid_document");
    expect(((bad.json() as Json).detail as string[]).length).toBeGreaterThan(0);
    expect((await t.edit(t.alice, t.id("Pâtes"), null)).statusCode).toBe(400); // no meal
    const two = { format: "diet-tracker/meals@1", meals: [riz(), riz({ name: "Autre" })] };
    expect((await send(t, t.alice, "PUT", `/api/meals/${t.id("Pâtes")}`, { doc: two })).statusCode).toBe(400);
    expect((await send(t, t.alice, "PUT", `/api/meals/${t.id("Pâtes")}`, { doc: two, extra: 1 })).statusCode).toBe(400);
    expect((await t.list()).map((m) => m.name)).toEqual(["Pâtes", "Riz sauté"]); // untouched
  });

  it("is only for the signed-in person's own meals", async () => {
    const t = await setup();
    expect((await t.edit(t.bob, t.id("Pâtes"), riz())).statusCode).toBe(404);
    expect((await send(t, t.bob, "PUT", `/api/meals/${t.id("Pâtes")}/like`, { liked: true })).statusCode).toBe(404);
    expect((await t.edit(t.alice, "no-such-meal", riz())).statusCode).toBe(404);
    expect((await t.app.inject({ method: "PUT", url: `/api/meals/${t.id("Pâtes")}`, payload: {} } as never)).statusCode).toBe(401);
    expect((await t.list()).find((m) => m.name === "Pâtes")!.liked).toBe(false);
  });

  it("a liked meal comes first among equals, and survives replacing all meals", async () => {
    const t = await setup();
    const url = `/api/suggestion?slot=lunch&day=${DAY}`;
    const order = async () => (((await send(t, t.alice, "GET", url)).json() as Json).candidates as Json[]).map((c) => c.meal.name);
    await send(t, t.alice, "POST", "/api/stock/import", { mode: "replace", doc: stock([["riz", 500, "g"], ["œuf", 4, "piece"], ["pâtes", 500, "g"]]) });
    expect(await order()).toEqual(["Pâtes", "Riz sauté"]); // alphabetical when nothing else tells them apart
    await send(t, t.alice, "PUT", `/api/meals/${t.id("Riz sauté")}/like`, { liked: true });
    expect(await order()).toEqual(["Riz sauté", "Pâtes"]);
    const swapped = ((await send(t, t.alice, "PUT", `/api/meals/${t.id("Riz sauté")}/like`, { liked: false })).json() as Json).meals;
    expect(swapped.find((m: Json) => m.name === "Riz sauté").liked).toBe(false);
    await send(t, t.alice, "PUT", `/api/meals/${t.id("Pâtes")}/like`, { liked: true });
    await send(t, t.alice, "POST", "/api/meals/import", { mode: "replace", doc: meals(["pâtes", "Soupe"]) });
    const after = await t.list();
    expect(after.map((m) => [m.name, m.liked])).toEqual([["pâtes", true], ["Soupe", false]]);
    expect((await send(t, t.alice, "PUT", `/api/meals/${after[0]!.id}/like`, { liked: "yes" })).statusCode).toBe(400);
  });

  it("a feasible meal still comes before a liked one that cannot be cooked", async () => {
    const t = await setup();
    await send(t, t.alice, "POST", "/api/stock/import", { mode: "replace", doc: stock([["pâtes", 500, "g"]]) });
    await send(t, t.alice, "PUT", `/api/meals/${t.id("Riz sauté")}/like`, { liked: true });
    const c = (((await send(t, t.alice, "GET", `/api/suggestion?slot=lunch&day=${DAY}`)).json() as Json).candidates as Json[]).map((x) => x.meal.name);
    expect(c).toEqual(["Pâtes", "Riz sauté"]);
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

  it("old recipes are history only: never proposed, and an import replacing them keeps the liked ones", async () => {
    const t = await people();
    await load(t);
    await send(t, t.alice, "POST", "/api/meals/import", { doc: { format: "diet-tracker/meals@1", meals: [{ name: "Riz au poulet", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }, { name: "poulet", quantity: 120, unit: "g" }] }] }, mode: "add" });
    expect((await get(t)).proposals.every((x: Json) => x.kind === "generated")).toBe(true);
    const p = (await get(t)).proposals[0];
    await send(t, t.alice, "POST", "/api/proposals/like", { slot: "lunch", day: "2026-12-21", name: p.name, items: asItems(p) });
    const r = (await send(t, t.alice, "POST", "/api/meals/import", { doc: { format: "diet-tracker/meals@1", meals: [{ name: "Autre", slots: ["dinner"], ingredients: [{ name: "sel", quantity: 1, unit: "g" }] }] }, mode: "replace" })).json() as Json;
    expect(r.removed).toBe(1);
    expect(r.meals.map((m: Json) => m.origin).sort()).toEqual(["legacy", "liked"]);
    const liked = r.meals.find((m: Json) => m.origin === "liked");
    const edit = await send(t, t.alice, "PUT", `/api/meals/${liked.id}`, { doc: { format: "diet-tracker/meals@1", meals: [{ name: "Changé", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 1, unit: "g" }] }] } });
    expect(edit.json()).toEqual({ error: "recipe_frozen" });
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
