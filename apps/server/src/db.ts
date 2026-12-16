import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";

// Loaded through require: bundlers and Vitest do not know the `node:sqlite` built-in.
const { DatabaseSync: Database } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type DB = DatabaseSync;

/**
 * Migrations run in order, once each (`PRAGMA user_version` is the number already applied).
 * Rule for every table that holds a person's data (meals, stock...): a `user_id` column that
 * references `users(id) ON DELETE CASCADE`, so deleting an account deletes its data. A test
 * enforces it.
 */
const MIGRATIONS: string[] = [
  // 1: accounts and sign-in
  `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  last_seen_at INTEGER
);
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id);
CREATE TABLE login_attempts (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`,
  // 2: meals and stock, one set per person
  `
CREATE TABLE meals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  lunch INTEGER NOT NULL CHECK (lunch IN (0, 1)),
  dinner INTEGER NOT NULL CHECK (dinner IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name_key)
);
CREATE TABLE meal_ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meal_id TEXT NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece'))
);
CREATE INDEX meal_ingredients_meal ON meal_ingredients(meal_id);
CREATE INDEX meal_ingredients_user ON meal_ingredients(user_id, meal_id, position);
CREATE TABLE stock_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name_key)
);
`,
  // 3: what was cooked and when (rotation, history). Names are copied: the log outlives a deleted meal.
  `
CREATE TABLE meal_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meal_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('lunch', 'dinner')),
  day TEXT NOT NULL,
  done_at INTEGER NOT NULL
);
CREATE INDEX meal_log_user_meal ON meal_log(user_id, name_key, day);
`,
];

export function openDb(path: string): DB {
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const done = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (done > MIGRATIONS.length) throw new Error(`database is newer (${done}) than this server (${MIGRATIONS.length})`);
  for (let v = done; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return db;
}

/** Run `fn` in a transaction. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite already ended the transaction (e.g. disk full): keep the original error
    }
    throw e;
  }
}
