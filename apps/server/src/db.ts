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
  // 4: breakfast. A CHECK cannot be altered in SQLite, so the journal is rebuilt (its rows are kept).
  `
ALTER TABLE meals ADD COLUMN breakfast INTEGER NOT NULL DEFAULT 0 CHECK (breakfast IN (0, 1));
CREATE TABLE meal_log_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meal_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner')),
  day TEXT NOT NULL,
  done_at INTEGER NOT NULL
);
INSERT INTO meal_log_new SELECT id, user_id, meal_name, name_key, slot, day, done_at FROM meal_log;
DROP TABLE meal_log;
ALTER TABLE meal_log_new RENAME TO meal_log;
CREATE INDEX meal_log_user_meal ON meal_log(user_id, name_key, day);
`,
  // 5: the plan of the week and the ticked shopping lines
  `
CREATE TABLE plan_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner')),
  meal_id TEXT NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  UNIQUE (user_id, day, slot)
);
CREATE TABLE shopping_checks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name_key TEXT NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  PRIMARY KEY (user_id, name_key, unit)
);
`,
  // 6: "j'aime bien": a meal the person likes is proposed first among equals
  `
ALTER TABLE meals ADD COLUMN liked INTEGER NOT NULL DEFAULT 0 CHECK (liked IN (0, 1));
`,
  // 7: the meals the person wants planned, from the first to the last (a trip, shopping in advance...)
  `
CREATE TABLE plan_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  start_day TEXT NOT NULL,
  start_slot TEXT NOT NULL CHECK (start_slot IN ('breakfast', 'lunch', 'dinner')),
  end_day TEXT NOT NULL,
  end_slot TEXT NOT NULL CHECK (end_slot IN ('breakfast', 'lunch', 'dinner'))
);
`,
  // 8: what the admin page shows instead of the person's name
  `
ALTER TABLE users ADD COLUMN nickname TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;
`,
  // 9: the Google profile photo, shown to its owner only
  `
ALTER TABLE users ADD COLUMN picture TEXT;
`,
  // 10: fresh stock is eaten first; what was already there counts as long-keeping until the person says otherwise
  `
ALTER TABLE stock_items ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0 CHECK (fresh IN (0, 1));
`,
  // 11: food sheets (what is told once about a food) and a best-before date on stock lines. A sheet outlives its
  // stock line (a used-up food stays known). Existing lines have no sheet yet: they are linked by name when one appears.
  `
CREATE TABLE foods (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('vegetables','starches','proteins','fruits','fats','drinks','supplements')),
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  reference_quantity REAL NOT NULL CHECK (reference_quantity > 0),
  kcal REAL NOT NULL CHECK (kcal >= 0),
  standard_portion REAL NOT NULL CHECK (standard_portion > 0),
  min_portion REAL NOT NULL CHECK (min_portion > 0),
  max_portion REAL NOT NULL CHECK (max_portion > 0),
  slots TEXT,
  purchase_lot REAL CHECK (purchase_lot IS NULL OR purchase_lot > 0),
  liked INTEGER NOT NULL DEFAULT 0 CHECK (liked IN (0, 1)),
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name_key)
);
ALTER TABLE stock_items ADD COLUMN food_id TEXT REFERENCES foods(id) ON DELETE SET NULL;
ALTER TABLE stock_items ADD COLUMN expires_on TEXT;
`,
  // 12: the points budgets and meal structures of one person (health data), the exact meals eaten, and where a
  // meal comes from. The last migration of the generated-meals work: the later steps only change code, so a
  // revert of one of them still starts on this database.
  `
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  breakfast_budget INTEGER NOT NULL CHECK (breakfast_budget BETWEEN 1 AND 200),
  lunch_budget INTEGER NOT NULL CHECK (lunch_budget BETWEEN 1 AND 200),
  dinner_budget INTEGER NOT NULL CHECK (dinner_budget BETWEEN 1 AND 200),
  tolerance REAL NOT NULL CHECK (tolerance BETWEEN 0 AND 50),
  foods_per_split INTEGER NOT NULL CHECK (foods_per_split BETWEEN 2 AND 4),
  structures TEXT NOT NULL
);
CREATE TABLE meal_log_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  log_id TEXT NOT NULL REFERENCES meal_log(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  category TEXT CHECK (category IS NULL OR category IN ('vegetables','starches','proteins','fruits','fats','drinks','supplements')),
  quantity REAL NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  points REAL NOT NULL
);
CREATE INDEX meal_log_items_log ON meal_log_items(log_id);
CREATE INDEX meal_log_items_user ON meal_log_items(user_id, name_key);
ALTER TABLE meals ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy' CHECK (origin IN ('legacy', 'liked'));
-- A liked generated meal keeps its quantities and its points as they were (frozen): old rows have neither.
ALTER TABLE meal_ingredients ADD COLUMN points REAL;
ALTER TABLE meal_ingredients ADD COLUMN category TEXT CHECK (category IS NULL OR category IN ('vegetables','starches','proteins','fruits','fats','drinks','supplements'));
`,
  // 13: the dinner follows what the day cost: an average expenditure and a deficit (kcal, health data) in the settings, and
  // the expenditure of one particular day when the person changes it.
  `
ALTER TABLE user_settings ADD COLUMN daily_expenditure INTEGER CHECK (daily_expenditure IS NULL OR daily_expenditure BETWEEN 800 AND 10000);
ALTER TABLE user_settings ADD COLUMN deficit INTEGER NOT NULL DEFAULT 0 CHECK (deficit BETWEEN 0 AND 2000);
CREATE TABLE day_expenditure (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  kcal INTEGER NOT NULL CHECK (kcal BETWEEN 800 AND 10000),
  PRIMARY KEY (user_id, day)
);
`,
  // 14: the quantity to always have of a stock line: below it, the shopping list asks for it.
  `
ALTER TABLE stock_items ADD COLUMN min_quantity REAL CHECK (min_quantity IS NULL OR min_quantity > 0);
`,
  // 15: the barcodes a person has taught: which article, how much in the packet. Keyed like the food (name and unit),
  // so they survive a stock replaced from a document.
  `
CREATE TABLE barcodes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name_key TEXT NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  quantity REAL NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, code)
);
`,
];

/** `upTo` stops after that many migrations: only for tests that check an upgrade from an older database. */
export function openDb(path: string, upTo = MIGRATIONS.length): DB {
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const done = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (done > MIGRATIONS.length) throw new Error(`database is newer (${done}) than this server (${MIGRATIONS.length})`);
  for (let v = done; v < upTo; v++) {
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
