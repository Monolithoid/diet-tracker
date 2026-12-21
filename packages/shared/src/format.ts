import {
  MEALS_FORMAT,
  SLOTS,
  STOCK_FORMAT,
  mealsDocSchema,
  stockDocSchema,
  type Ingredient,
  type Meal,
  type MealsDoc,
  type Slot,
  type StockDoc,
  type Unit,
} from "./core";
import { fromZod, type FormatIssue } from "./issues";
import { CATEGORIES, CATEGORY_LABELS, type Category } from "./points";
import {
  parseSettingsMarkdown,
  parseStructuresMarkdown,
  SETTINGS_FORMAT,
  settingsDocSchema,
  settingsToMarkdown,
  STRUCTURES_FORMAT,
  structuresDocSchema,
  structuresToMarkdown,
  type SettingsDoc,
  type StructuresDoc,
} from "./settingsFormat";
import { isIsoDay, stockDoc2Schema, STOCK2_FORMAT, type StockDoc2, type StockItem2 } from "./stock2";

/**
 * Copy-and-paste formats: an AI (or a person) prepares meals or a stock in a strict text format,
 * and the site checks it before using it. JSON is the reference format; the same documents can be
 * written as Markdown with fixed fields. One paste box handles both, and both kinds of document.
 */
export type Source = "json" | "markdown";
export type Kind = "meals" | "stock" | "structures" | "settings";
export type ParseOk<T> = { ok: true; value: T; source: Source; extracted: boolean };
export type ParseFail = { ok: false; issues: FormatIssue[]; source?: Source };
export type ParseResult<T> = ParseOk<T> | ParseFail;
/** A stock document in either version: `stock@1` is still accepted, as a `stock@2` without sheets. */
export type AnyStockDoc = StockDoc | StockDoc2;
export type ImportDoc =
  | { kind: "meals"; doc: MealsDoc }
  | { kind: "stock"; doc: AnyStockDoc }
  | { kind: "structures"; doc: StructuresDoc }
  | { kind: "settings"; doc: SettingsDoc };

const KIND_FR: Record<Kind, string> = { meals: "des repas", stock: "du stock", structures: "des structures de repas", settings: "des réglages" };
const fail = (path: string, message: string, source?: Source): ParseFail => ({ ok: false, issues: [{ path, message }], ...(source ? { source } : {}) });

/** Names are compared lower-cased, with spaces collapsed and one Unicode form; accents are kept. */
export const normName = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const normWord = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// ---- Finding the documents in the pasted text ----

const FENCE = /```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/dg;

/** A piece of the pasted text that should hold one document. */
export interface Body {
  text: string;
  /** Lines before it in the pasted text, so errors can name the line of the paste box. */
  lineOffset: number;
  /** True when it was found among other text (an AI's chatter). */
  extracted: boolean;
}

const newlines = (s: string) => (s.match(/\n/g) ?? []).length;
const firstTitle = (t: string) => normWord(/^#\s+(\S.*)$/.exec(t.split(/\r?\n/, 1)[0] ?? "")?.[1] ?? "");

/**
 * The text itself when it starts like a document; otherwise every code fence in it (an AI often
 * answers with both documents, each in its own block). Null when nothing looks like a document.
 */
export function extractBodies(text: string): Body[] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lead = text.length - text.trimStart().length;
  const raw: Body = { text: trimmed, lineOffset: newlines(text.slice(0, lead)), extracted: false };
  const startsLikeDocument = trimmed.startsWith("{") || trimmed.startsWith("[") || (trimmed.startsWith("#") && ["repas", "stock", "structures", "reglages"].includes(firstTitle(trimmed)));
  if (startsLikeDocument) return [raw];

  const bodies: Body[] = [];
  for (const m of text.matchAll(FENCE)) {
    const [from] = m.indices![1]!;
    const inner = m[1]!;
    const skipped = inner.length - inner.trimStart().length;
    if (inner.trim()) bodies.push({ text: inner.trim(), lineOffset: newlines(text.slice(0, from + skipped)), extracted: false });
  }
  if (!bodies.length) return trimmed.startsWith("#") ? [raw] : null;
  const outside = text.replace(FENCE, "").trim();
  return bodies.map((b) => ({ ...b, extracted: outside !== "" }));
}

const NOT_FOUND =
  "aucun document reconnu : le texte doit commencer par `{` (JSON), ou par `# Repas`, `# Stock`, `# Structures` ou `# Réglages` (Markdown), éventuellement dans un bloc de code";

// ---- Checks beyond the schema ----

function checkMeals(doc: MealsDoc): FormatIssue[] {
  const issues: FormatIssue[] = [];
  const seen = new Map<string, number>();
  doc.meals.forEach((m, i) => {
    const key = normName(m.name);
    const first = seen.get(key);
    if (first !== undefined) issues.push({ path: `meals[${i}].name`, message: `doublon : « ${m.name} » existe déjà (repas n°${first + 1})` });
    else seen.set(key, i);
    issues.push(...duplicates(m.ingredients, `meals[${i}].ingredients`));
  });
  return issues;
}

function checkStock(doc: AnyStockDoc): FormatIssue[] {
  return duplicates(doc.items, "items");
}

function duplicates(list: Ingredient[], base: string): FormatIssue[] {
  const issues: FormatIssue[] = [];
  const seen = new Map<string, number>();
  list.forEach((x, i) => {
    const key = normName(x.name);
    const first = seen.get(key);
    if (first === undefined) { seen.set(key, i); return; }
    const other = list[first]!;
    const why =
      other.unit !== x.unit
        ? `déjà indiqué avec une autre unité (${other.unit === "piece" ? "pièce" : other.unit}) : pas de conversion entre g, ml et pièce, garde une seule ligne`
        : "déjà indiqué : additionne les quantités sur une seule ligne";
    issues.push({ path: `${base}[${i}].name`, message: `« ${x.name} » ${why}` });
  });
  return issues;
}

// ---- JSON ----

function readJson(body: string, lineOffset: number): ParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(body) as unknown, source: "json", extracted: false };
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    // Node gives either a position, or only the text around the error: find that text.
    let at = Number(/position (\d+)/.exec(message)?.[1] ?? NaN);
    if (Number.isNaN(at)) {
      const context = /^Unexpected token .*?, (?:\.\.\.)?"([\s\S]*)" is not valid JSON$/.exec(message)?.[1];
      const found = context ? body.indexOf(context) : -1;
      at = found >= 0 ? found : NaN;
    }
    let where = "";
    if (!Number.isNaN(at)) {
      const before = body.slice(0, at);
      where = ` près de la ligne ${newlines(before) + 1 + lineOffset}, colonne ${before.length - before.lastIndexOf("\n")}`;
    }
    return fail("", `JSON invalide : erreur de syntaxe${where} (virgule en trop ou manquante, guillemet oublié, commentaire, ou deux documents collés ensemble ?)`, "json");
  }
}

function kindOfJson(value: unknown): Kind | null {
  const f = typeof value === "object" && value !== null ? (value as { format?: unknown }).format : undefined;
  if (f === MEALS_FORMAT) return "meals";
  if (f === STOCK_FORMAT || f === STOCK2_FORMAT) return "stock";
  if (f === STRUCTURES_FORMAT) return "structures";
  if (f === SETTINGS_FORMAT) return "settings";
  return null;
}

function validate(kind: Kind, value: unknown, source: Source, locate?: (issue: FormatIssue) => FormatIssue): ParseResult<ImportDoc> {
  const map = (issues: FormatIssue[]) => (locate ? issues.map(locate) : issues);
  if (kind === "meals") {
    const r = mealsDocSchema.safeParse(value);
    if (!r.success) return { ok: false, issues: map(fromZod(r.error)), source };
    const issues = checkMeals(r.data);
    return issues.length ? { ok: false, issues: map(issues), source } : { ok: true, value: { kind, doc: r.data }, source, extracted: false };
  }
  if (kind === "structures" || kind === "settings") {
    const r = kind === "structures" ? structuresDocSchema.safeParse(value) : settingsDocSchema.safeParse(value);
    if (!r.success) return { ok: false, issues: map(fromZod(r.error)), source };
    return { ok: true, value: { kind, doc: r.data } as ImportDoc, source, extracted: false };
  }
  const v2 = typeof value === "object" && value !== null && (value as { format?: unknown }).format === STOCK2_FORMAT;
  const r = v2 ? stockDoc2Schema.safeParse(value) : stockDocSchema.safeParse(value);
  if (!r.success) return { ok: false, issues: map(fromZod(r.error)), source };
  const issues = checkStock(r.data);
  return issues.length ? { ok: false, issues: map(issues), source } : { ok: true, value: { kind, doc: r.data }, source, extracted: false };
}

// ---- Markdown ----

const UNIT_WORDS: Record<string, Unit> = { g: "g", ml: "ml", piece: "piece", pieces: "piece" };
const SLOT_WORDS: Record<string, Slot> = {
  "petit-dejeuner": "breakfast",
  "petit dejeuner": "breakfast",
  petitdejeuner: "breakfast",
  matin: "breakfast",
  midi: "lunch",
  soir: "dinner",
};
const UNIT_HELP = "g, ml ou pièce";
const LINE_HELP = "ligne d'ingrédient attendue : `- 80 g riz` (quantité, unité, nom)";

interface MdResult {
  kind: Kind;
  doc: Record<string, unknown>;
  /** JSON path -> 1-based Markdown line, to report schema errors against the right line. */
  lines: Map<string, number>;
  /** Problems found while reading the lines themselves. */
  issues: FormatIssue[];
}

function parseMarkdown(body: string, lineOffset: number): MdResult | ParseFail {
  const lines = body.split(/\r?\n/);
  const at = (n: number) => `ligne ${n + 1 + lineOffset}`;
  const num = (n: number) => n + 1 + lineOffset;
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  const title = /^#\s+(\S.*)$/.exec((lines[i] ?? "").trim());
  const word = title ? normWord(title[1]!) : "";
  if (word === "structures" || word === "reglages") {
    const r = word === "structures" ? parseStructuresMarkdown(lines, i + 1, lineOffset) : parseSettingsMarkdown(lines, i + 1, lineOffset);
    return { kind: word === "structures" ? "structures" : "settings", ...r };
  }
  if (word !== "repas" && word !== "stock") return fail(at(i), "la première ligne doit être `# Repas`, `# Stock`, `# Structures` ou `# Réglages`", "markdown");
  const kind: Kind = word === "repas" ? "meals" : "stock";

  const issues: FormatIssue[] = [];
  const lineOf = new Map<string, number>([[kind === "meals" ? "meals" : "items", i + 1 + lineOffset]]);
  const meals: { name: string; slots: Slot[]; ingredients: Ingredient[] }[] = [];
  const items: StockItem2[] = [];

  /** `- 80 g riz`; null (and an issue) when the line cannot be read. */
  const ingredient = (t: string, n: number): Ingredient | null => {
    const m = /^[-*]\s+(\S+)\s+(\S+)\s+(\S.*)$/.exec(t);
    if (!m) { issues.push({ path: at(n), message: LINE_HELP }); return null; }
    const [, q, u, name] = m as unknown as [string, string, string, string];
    if (/^\d+(?:[.,]\d+)?(?:g|ml|pieces?)$/.test(normWord(q))) {
      issues.push({ path: at(n), message: "écris un espace entre la quantité et l'unité : `- 80 g riz`" });
      return null;
    }
    const unit = UNIT_WORDS[normWord(u)];
    const quantityOk = /^\d+(?:[.,]\d+)?$/.test(q);
    if (!quantityOk) issues.push({ path: at(n), message: `quantité « ${q} » invalide : un nombre positif (ex. 80 ou 0,5)` });
    if (!unit) issues.push({ path: at(n), message: `unité « ${u} » inconnue (${UNIT_HELP})` });
    return quantityOk && unit ? { name: name.trim(), quantity: Number(q.replace(",", ".")), unit } : null;
  };

  let cur: (typeof meals)[number] | null = null;
  for (i += 1; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    const isItem = /^[-*]\s/.test(t);
    if (kind === "stock") {
      if (!isItem) { issues.push({ path: at(i), message: LINE_HELP }); continue; }
      // `- 300 g brocoli | légumes | 34 kcal/100 g | frais`: the first part is the stock line, the others are marks.
      const [head, ...marks] = t.split("|");
      const ing = ingredient(head!.trim(), i);
      const extra = ing ? stockMarks(marks, ing.unit, (message) => issues.push({ path: at(i), message })) : null;
      if (ing && extra) { lineOf.set(`items[${items.length}]`, num(i)); items.push({ ...ing, ...extra }); }
      continue;
    }
    const h2 = /^##\s+(\S.*)$/.exec(t);
    if (h2) {
      cur = { name: h2[1]!.trim(), slots: [], ingredients: [] };
      lineOf.set(`meals[${meals.length}]`, num(i));
      meals.push(cur);
    } else if (!cur) {
      issues.push({ path: at(i), message: "attendu : un titre de repas `## Nom du repas`" });
    } else if (/^moments?\s*:/.test(normWord(t))) {
      lineOf.set(`meals[${meals.length - 1}].slots`, num(i));
      for (const w of t.slice(t.indexOf(":") + 1).split(",").map((x) => x.trim()).filter(Boolean)) {
        const s = SLOT_WORDS[normWord(w)];
        if (!s) issues.push({ path: at(i), message: `moment « ${w} » inconnu (petit-déjeuner, midi ou soir)` });
        else if (!cur.slots.includes(s)) cur.slots.push(s);
      }
    } else if (isItem) {
      const ing = ingredient(t, i);
      if (ing) { lineOf.set(`meals[${meals.length - 1}].ingredients[${cur.ingredients.length}]`, num(i)); cur.ingredients.push(ing); }
    } else {
      issues.push({ path: at(i), message: "ligne non reconnue (attendu : `Moments : petit-déjeuner, midi, soir` ou `- 80 g riz`)" });
    }
  }

  const doc: Record<string, unknown> =
    kind === "meals"
      ? { format: MEALS_FORMAT, meals: meals.map(({ name, slots, ingredients }) => ({ name, slots: SLOTS.filter((s) => slots.includes(s)), ingredients })) }
      : { format: items.every(isV1Item) ? STOCK_FORMAT : STOCK2_FORMAT, items };
  return { kind, doc, lines: lineOf, issues };
}

/** A line with nothing but name, quantity, unit and conservation keeps the `stock@1` shape. */
const isV1Item = (x: StockItem2) => Object.keys(x).every((k) => ["name", "quantity", "unit", "fresh"].includes(k));

const CATEGORY_WORDS = new Map<string, Category>(CATEGORIES.map((c) => [normWord(CATEGORY_LABELS[c]), c]));
const nb = "(\\d+(?:[.,]\\d+)?)";
const toNum = (x: string) => Number(x.replace(",", "."));
const MARK_HELP = "marques reconnues : catégorie (légumes, féculents…), `34 kcal/100 g`, `repas 150 (100-250)`, `achat par 500`, `moments midi, soir`, `aimé`, `frais`, `péremption 2026-12-28`";

/** The `|` marks of a stock line, in any order. Null (after reporting) when one cannot be read. */
function stockMarks(marks: string[], unit: Unit, report: (message: string) => void): Partial<StockItem2> | null {
  const out: Partial<StockItem2> = {};
  let ok = true;
  const set = <K extends keyof StockItem2>(key: K, value: StockItem2[K], label: string) => {
    if (out[key] !== undefined) { report(`« ${label} » est indiqué deux fois`); ok = false; } else out[key] = value;
  };
  for (const raw of marks) {
    const m = raw.trim();
    const w = normWord(m).replace(/\s+/g, " ");
    let r: RegExpExecArray | null;
    const category = CATEGORY_WORDS.get(w);
    if (category) set("category", category, "catégorie");
    else if (w === "frais" || w === "longue conservation") set("fresh", w === "frais", "conservation");
    else if (w === "aime") set("liked", true, "aimé");
    else if ((r = new RegExp(`^${nb} kcal\\s*/\\s*(?:${nb}\\s*)?(g|ml|pieces?)$`).exec(w))) {
      const per = UNIT_WORDS[r[3]!]!;
      if (per !== unit) { report(`les calories sont données pour des ${per === "piece" ? "pièces" : per}, la ligne est en ${unit === "piece" ? "pièce" : unit} : pas de conversion`); ok = false; continue; }
      set("kcal", toNum(r[1]!), "calories");
      out.referenceQuantity = r[2] ? toNum(r[2]) : 1;
    } else if ((r = new RegExp(`^repas ${nb}(?:\\s*\\(\\s*${nb}\\s*[-–]\\s*${nb}\\s*\\))?$`).exec(w))) {
      set("standardPortion", toNum(r[1]!), "repas");
      if (r[2]) { out.minPortion = toNum(r[2]); out.maxPortion = toNum(r[3]!); }
    } else if ((r = new RegExp(`^achat par ${nb}$`).exec(w))) set("purchaseLot", toNum(r[1]!), "achat par");
    else if ((r = /^peremption (\S+)$/.exec(w))) {
      if (isIsoDay(r[1]!)) set("expiresOn", r[1]!, "péremption");
      else { report(`péremption « ${r[1]} » invalide : une date réelle écrite AAAA-MM-JJ (ex. 2026-12-28)`); ok = false; }
    } else if (/^moments? /.test(w)) {
      const slots: Slot[] = [];
      for (const word of m.slice(m.search(/\s/)).split(",").map((x) => x.trim()).filter(Boolean)) {
        const s = SLOT_WORDS[normWord(word)];
        if (!s) { report(`moment « ${word} » inconnu (petit-déjeuner, midi ou soir)`); ok = false; } else if (!slots.includes(s)) slots.push(s);
      }
      if (ok) set("slots", SLOTS.filter((x) => slots.includes(x)), "moments");
    } else { report(`« ${m} » non reconnu après le nom (${MARK_HELP})`); ok = false; }
  }
  return ok ? out : null;
}

const FIELD_HINT: [RegExp, string][] = [
  [/(^|\.)slots(\[\d+\])?$/, "moments"],
  [/(^|\.)ingredients$/, "ingrédients"],
  [/^meals$/, "repas"],
  [/^items$/, "articles"],
];

/** Map a JSON path to the Markdown line where it starts (longest known prefix), keeping the field name. */
function lineResolver(lines: Map<string, number>) {
  return (issue: FormatIssue): FormatIssue => {
    let p = issue.path;
    while (p) {
      const n = lines.get(p);
      if (n !== undefined) {
        const hint = FIELD_HINT.find(([re]) => re.test(issue.path))?.[1];
        return { path: `ligne ${n}`, message: hint ? `${hint} : ${issue.message}` : issue.message };
      }
      const cut = Math.max(p.lastIndexOf("."), p.lastIndexOf("["));
      p = cut <= 0 ? "" : p.slice(0, cut);
    }
    return issue;
  };
}

/** Checks a document that did not come from text (an API body): schema, then duplicates. */
export function validateMealsDoc(value: unknown): ParseResult<MealsDoc> {
  const r = validate("meals", value, "json");
  return r.ok && r.value.kind === "meals" ? { ...r, value: r.value.doc } : (r as ParseFail);
}
export function validateStockDoc(value: unknown): ParseResult<AnyStockDoc> {
  const r = validate("stock", value, "json");
  return r.ok && r.value.kind === "stock" ? { ...r, value: r.value.doc } : (r as ParseFail);
}

// ---- Entry points ----

function parseBody(b: Body): ParseResult<ImportDoc> {
  const { text, lineOffset, extracted } = b;
  if (text.startsWith("{") || text.startsWith("[")) {
    const raw = readJson(text, lineOffset);
    if (!raw.ok) return raw;
    if (Array.isArray(raw.value)) return fail("", "le document doit être un objet `{ ... }`, pas une liste `[ ... ]`", "json");
    const kind = kindOfJson(raw.value);
    if (!kind) return fail("format", `valeur attendue : "${MEALS_FORMAT}", "${STOCK_FORMAT}", "${STOCK2_FORMAT}", "${STRUCTURES_FORMAT}" ou "${SETTINGS_FORMAT}"`, "json");
    const r = validate(kind, raw.value, "json");
    return r.ok ? { ...r, extracted } : r;
  }
  const md = parseMarkdown(text, lineOffset);
  if ("ok" in md) return md;
  // Lines that cannot be read are reported first; the structure is checked once they are fixed.
  if (md.issues.length) return { ok: false, issues: md.issues, source: "markdown" };
  const r = validate(md.kind, md.doc, "markdown", lineResolver(md.lines));
  return r.ok ? { ...r, extracted } : r;
}

/**
 * Reads pasted text: JSON or Markdown, meals or stock, detected from the text itself. An AI's
 * answer with several documents gives one result per document, in order.
 */
export function parseAll(text: string): ParseResult<ImportDoc>[] {
  const bodies = extractBodies(text);
  if (!bodies) return [fail("", text.trim() ? NOT_FOUND : "le texte est vide")];
  return bodies.map(parseBody);
}

/** A single document; several documents in the text are refused (use `parseAll`, `parseMeals`, `parseStock`). */
export function parseImport(text: string): ParseResult<ImportDoc> {
  const all = parseAll(text);
  return all.length === 1 ? all[0]! : fail("", `${all.length} documents trouvés : colle-les un par un (ou utilise la zone de collage, qui les lit tous)`);
}

/** First successful document of the wanted kind; otherwise the most useful failure. */
function pick(text: string, kind: Kind): ParseResult<ImportDoc> {
  const all = parseAll(text);
  const hit = all.find((r) => r.ok && r.value.kind === kind);
  if (hit) return hit;
  const other = all.find((r): r is ParseOk<ImportDoc> => r.ok);
  if (other) return fail("", `ce texte décrit ${KIND_FR[other.value.kind]}, pas ${KIND_FR[kind]}`, other.source);
  return all.find((r): r is ParseFail => !r.ok)!;
}

/** The first document of the text that describes meals (the others are ignored). */
export function parseMeals(text: string): ParseResult<MealsDoc> {
  const r = pick(text, "meals");
  return r.ok && r.value.kind === "meals" ? { ...r, value: r.value.doc } : (r as ParseFail);
}
/** The first document of the text that describes meal structures. */
export function parseStructures(text: string): ParseResult<StructuresDoc> {
  const r = pick(text, "structures");
  return r.ok && r.value.kind === "structures" ? { ...r, value: r.value.doc } : (r as ParseFail);
}
/** The first document of the text that describes settings. */
export function parseSettings(text: string): ParseResult<SettingsDoc> {
  const r = pick(text, "settings");
  return r.ok && r.value.kind === "settings" ? { ...r, value: r.value.doc } : (r as ParseFail);
}
/** Checks a structures or settings document that did not come from text (an API body). */
export function validateStructuresDoc(value: unknown): ParseResult<StructuresDoc> {
  const r = validate("structures", value, "json");
  return r.ok && r.value.kind === "structures" ? { ...r, value: r.value.doc } : (r as ParseFail);
}
export function validateSettingsDoc(value: unknown): ParseResult<SettingsDoc> {
  const r = validate("settings", value, "json");
  return r.ok && r.value.kind === "settings" ? { ...r, value: r.value.doc } : (r as ParseFail);
}

/** The first document of the text that describes the stock (the others are ignored). */
export function parseStock(text: string): ParseResult<AnyStockDoc> {
  const r = pick(text, "stock");
  return r.ok && r.value.kind === "stock" ? { ...r, value: r.value.doc } : (r as ParseFail);
}

// ---- Export ----

export function toJson(doc: MealsDoc | AnyStockDoc | StructuresDoc | SettingsDoc): string {
  return JSON.stringify(doc, null, 2);
}

const slotWord = (s: Slot) => (s === "breakfast" ? "petit-déjeuner" : s === "lunch" ? "midi" : "soir");
const ingLine = (x: Ingredient) => `- ${x.quantity} ${x.unit === "piece" ? "pièce" : x.unit} ${x.name}`;

const unitWord = (u: Unit) => (u === "piece" ? "pièce" : u);

/** A stock line with all its marks, in the order the specification shows them. */
function stockLine(i: StockItem2): string {
  const marks: string[] = [];
  if (i.category) marks.push(CATEGORY_LABELS[i.category]);
  if (i.kcal !== undefined && i.referenceQuantity !== undefined) marks.push(`${i.kcal} kcal/${i.referenceQuantity} ${unitWord(i.unit)}`);
  if (i.standardPortion !== undefined) marks.push(`repas ${i.standardPortion}${i.minPortion !== undefined && i.maxPortion !== undefined ? ` (${i.minPortion}-${i.maxPortion})` : ""}`);
  if (i.purchaseLot !== undefined) marks.push(`achat par ${i.purchaseLot}`);
  if (i.slots) marks.push(`moments ${SLOTS.filter((x) => i.slots!.includes(x)).map(slotWord).join(", ")}`);
  if (i.liked) marks.push("aimé");
  if (i.fresh) marks.push("frais");
  if (i.expiresOn) marks.push(`péremption ${i.expiresOn}`);
  return [ingLine(i), ...marks].join(" | ");
}

export function toMarkdown(doc: MealsDoc | AnyStockDoc | StructuresDoc | SettingsDoc): string {
  if (doc.format === STRUCTURES_FORMAT) return structuresToMarkdown(doc);
  if (doc.format === SETTINGS_FORMAT) return settingsToMarkdown(doc);
  if ("meals" in doc) {
    const blocks = doc.meals.map(
      (m: Meal) => `## ${m.name}\nMoments : ${SLOTS.filter((x) => m.slots.includes(x)).map(slotWord).join(", ")}\n${m.ingredients.map(ingLine).join("\n")}\n`,
    );
    return `# Repas\n\n${blocks.join("\n")}`;
  }
  return `# Stock\n\n${doc.items.map((i) => stockLine(i)).join("\n")}\n`;
}
