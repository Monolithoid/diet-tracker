import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config";
import { openDb } from "../src/db";

describe("database", () => {
  it("applies its migrations once and keeps the data on reopening", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const a = openDb(path);
    a.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@example.test', 1)").run();
    a.close();
    const b = openDb(path);
    expect(b.prepare("SELECT email FROM users").all()).toEqual([{ email: "a@example.test" }]);
    expect(b.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 }); // all migrations, once
    b.close();
  });

  it("keeps the meals and the journal when upgrading from migration 3 to 4 (breakfast)", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const old = openDb(path, 3);
    old.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@example.test', 1)").run();
    old.prepare("INSERT INTO meals (id, user_id, name, name_key, lunch, dinner, created_at, updated_at) VALUES ('m1', 'u1', 'Riz', 'riz', 1, 0, 1, 1)").run();
    old.prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES ('l1', 'u1', 'Riz', 'riz', 'lunch', '2026-12-16', 1)").run();
    old.close();
    const now = openDb(path);
    expect(now.prepare("SELECT lunch, dinner, breakfast FROM meals").all()).toEqual([{ lunch: 1, dinner: 0, breakfast: 0 }]);
    expect(now.prepare("SELECT slot, day FROM meal_log").all()).toEqual([{ slot: "lunch", day: "2026-12-16" }]);
    now.prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES ('l2', 'u1', 'Café', 'café', 'breakfast', '2026-12-17', 2)").run();
    expect(() => now.prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES ('l3', 'u1', 'x', 'x', 'brunch', '2026-12-17', 2)").run()).toThrow();
    now.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(now.prepare("SELECT COUNT(*) AS n FROM meal_log").get()).toEqual({ n: 0 }); // the cascade survived the rebuild
    now.close();
  });

  it("refuses a database made by a newer version", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const a = openDb(path);
    a.exec("PRAGMA user_version = 99");
    a.close();
    expect(() => openDb(path)).toThrow(/newer/);
  });

  it("enforces foreign keys", () => {
    const db = openDb(":memory:");
    expect(() => db.prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES ('h', 'nobody', 1, 2)").run()).toThrow();
  });

  it("every table holding a person's data points at users with ON DELETE CASCADE", () => {
    const db = openDb(":memory:");
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
    const exempt = new Set(["users", "login_attempts"]); // accounts themselves, and sign-in attempts before any account is known
    for (const t of tables.filter((n) => !exempt.has(n))) {
      const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all() as { table: string; from: string; on_delete: string }[];
      const own = fks.find((f) => f.table === "users" && f.from === "user_id");
      expect(own, `${t} must have user_id REFERENCES users(id)`).toBeTruthy();
      expect(own!.on_delete, `${t}.user_id must be ON DELETE CASCADE`).toBe("CASCADE");
    }
  });
});

describe("migration 11 (food sheets)", () => {
  it("keeps the stock of version 10 and links nothing until a sheet exists", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const old = openDb(path, 10);
    old.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@example.test', 1)").run();
    old.prepare("INSERT INTO stock_items (id, user_id, name, name_key, quantity, unit, fresh, updated_at) VALUES ('s1', 'u1', 'Riz', 'riz', 500, 'g', 1, 1)").run();
    old.close();
    const now = openDb(path);
    expect(now.prepare("SELECT name, quantity, fresh, food_id, expires_on FROM stock_items").all()).toEqual([{ name: "Riz", quantity: 500, fresh: 1, food_id: null, expires_on: null }]);
    expect(now.prepare("SELECT COUNT(*) AS n FROM foods").get()).toEqual({ n: 0 });
    now.prepare("INSERT INTO foods (id, user_id, name, name_key, category, unit, reference_quantity, kcal, standard_portion, min_portion, max_portion, updated_at) VALUES ('f1', 'u1', 'Riz', 'riz', 'starches', 'g', 100, 350, 80, 40, 120, 1)").run();
    now.prepare("UPDATE stock_items SET food_id = 'f1'").run();
    now.prepare("DELETE FROM foods").run(); // a sheet removed never removes the stock line
    expect(now.prepare("SELECT food_id FROM stock_items").get()).toEqual({ food_id: null });
    expect(() => now.prepare("INSERT INTO foods (id, user_id, name, name_key, category, unit, reference_quantity, kcal, standard_portion, min_portion, max_portion, updated_at) VALUES ('f2', 'u1', 'x', 'x', 'sweets', 'g', 1, 1, 1, 1, 1, 1)").run()).toThrow();
    now.close();
  });
});

describe("migration 12 (settings, exact meals, origin)", () => {
  it("keeps the meals of version 11 as legacy and starts without settings", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const old = openDb(path, 11);
    old.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@example.test', 1)").run();
    old.prepare("INSERT INTO meals (id, user_id, name, name_key, lunch, dinner, created_at, updated_at) VALUES ('m1', 'u1', 'Riz', 'riz', 1, 0, 1, 1)").run();
    old.prepare("INSERT INTO meal_log (id, user_id, meal_name, name_key, slot, day, done_at) VALUES ('l1', 'u1', 'Riz', 'riz', 'lunch', '2026-12-16', 1)").run();
    old.close();
    const now = openDb(path);
    expect(now.prepare("SELECT origin FROM meals").all()).toEqual([{ origin: "legacy" }]);
    expect(now.prepare("SELECT COUNT(*) AS n FROM user_settings").get()).toEqual({ n: 0 });
    now.prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit, points, category) VALUES ('u1', 'm1', 0, 'riz', 'riz', 80, 'g', 5.6, 'starches')").run();
    now.prepare("INSERT INTO meal_ingredients (user_id, meal_id, position, name, name_key, quantity, unit) VALUES ('u1', 'm1', 1, 'sel', 'sel', 1, 'g')").run();
    expect(now.prepare("SELECT points, category FROM meal_ingredients ORDER BY position").all()).toEqual([{ points: 5.6, category: "starches" }, { points: null, category: null }]);
    now.prepare("INSERT INTO meal_log_items (user_id, log_id, position, name, name_key, category, quantity, unit, points) VALUES ('u1', 'l1', 0, 'riz', 'riz', 'starches', 80, 'g', 5.6)").run();
    expect(() => now.prepare("UPDATE meals SET origin = 'generated'").run()).toThrow();
    now.prepare("DELETE FROM meal_log").run(); // the exact meal follows its journal line
    expect(now.prepare("SELECT COUNT(*) AS n FROM meal_log_items").get()).toEqual({ n: 0 });
    now.close();
  });
});

describe("migration 13 (expenditure)", () => {
  it("adds the settings columns without changing saved settings, and a per-day table that goes with the account", () => {
    const path = join(mkdtempSync(join(tmpdir(), "diet-db-")), "diet.db");
    const old = openDb(path, 12);
    old.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@example.test', 1)").run();
    old.prepare("INSERT INTO user_settings (user_id, breakfast_budget, lunch_budget, dinner_budget, tolerance, foods_per_split, structures) VALUES ('u1', 8, 12, 10, 10, 3, '{}')").run();
    old.close();
    const now = openDb(path);
    expect(now.prepare("SELECT daily_expenditure, deficit FROM user_settings").get()).toEqual({ daily_expenditure: null, deficit: 0 });
    now.prepare("INSERT INTO day_expenditure (user_id, day, kcal) VALUES ('u1', '2026-12-21', 2400)").run();
    expect(() => now.prepare("INSERT INTO day_expenditure (user_id, day, kcal) VALUES ('u1', '2026-12-22', 50)").run()).toThrow();
    now.prepare("DELETE FROM users").run();
    expect(now.prepare("SELECT COUNT(*) AS n FROM day_expenditure").get()).toEqual({ n: 0 });
    now.close();
  });
});

describe("configuration", () => {
  const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", PUBLIC_URL: "https://diet.example.test/", ADMIN_EMAIL: "a@example.test" };

  it("reads a complete production configuration", () => {
    const c = readConfig({ NODE_ENV: "production", ...google, TRUST_PROXY: "1", DIET_DATA_DIR: "/data" });
    expect(readConfig({ ...google }).trustProxy).toBe(0);
    expect(c.signIn.auth?.publicUrl).toBe("https://diet.example.test");
    expect(c.trustProxy).toBe(1); // one hop, never `true`
    expect(c.dataDir).toBe("/data");
    // The host folder variable of a deployment must never decide where the container writes.
    expect(readConfig({ ...google, DATA_DIR: "/opt/diet/data" }).dataDir).toBe("./data");
    expect(c.signIn.adminEmail).toBe("a@example.test");
  });

  it("refuses to start without the Google settings, and names what is missing", () => {
    expect(() => readConfig({ NODE_ENV: "production" })).toThrow(/GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, PUBLIC_URL, ADMIN_EMAIL/);
    expect(() => readConfig({ ...google, ADMIN_EMAIL: "" })).toThrow(/ADMIN_EMAIL/);
  });

  it("refuses http and paths in the public address in production", () => {
    expect(() => readConfig({ NODE_ENV: "production", ...google, PUBLIC_URL: "http://diet.example.test" })).toThrow(/https/);
    expect(() => readConfig({ ...google, PUBLIC_URL: "https://diet.example.test/app" })).toThrow(/no path/);
    expect(readConfig({ ...google, PUBLIC_URL: "http://localhost:3000" }).signIn.auth?.publicUrl).toBe("http://localhost:3000");
  });

  it("allows the development user outside production only", () => {
    expect(readConfig({ DEV_USER_EMAIL: "dev@example.test" }).signIn.devUserEmail).toBe("dev@example.test");
    expect(() => readConfig({ NODE_ENV: "production", DEV_USER_EMAIL: "dev@example.test" })).toThrow(/production/);
  });
});
