import { z } from "zod";
import { budgetSchema, deficitSchema, expenditureSchema, foodsPerSplitSchema, toleranceSchema, type Budgets } from "./settings";
import { CATEGORIES, CATEGORY_LABELS, type Category } from "./points";
import { structureSchema, type Structure, type StructureEntry, type StructureKey } from "./structures";
import type { FormatIssue } from "./issues";

/**
 * Two small documents next to `# Repas` and `# Stock`, both optional and pasted like them:
 * `# Structures` (what a meal is made of) and `# Réglages` (budgets and tolerance). Whatever a
 * document gives replaces the saved value; whatever it leaves out stays as it was.
 */
export const STRUCTURES_FORMAT = "diet-tracker/structures@1";
export const SETTINGS_FORMAT = "diet-tracker/settings@1";

export const structuresDocSchema = z.strictObject({
  format: z.literal(STRUCTURES_FORMAT),
  structures: z
    .strictObject({ breakfast: structureSchema.optional(), meal: structureSchema.optional() })
    .refine((s) => s.breakfast !== undefined || s.meal !== undefined, "au moins une structure (breakfast ou meal)"),
});
export type StructuresDoc = z.infer<typeof structuresDocSchema>;

export const settingsDocSchema = z
  .strictObject({
    format: z.literal(SETTINGS_FORMAT),
    budgets: z
      .strictObject({ breakfast: budgetSchema.optional(), lunch: budgetSchema.optional(), dinner: budgetSchema.optional() })
      .refine((b) => Object.keys(b).length > 0, "au moins un budget")
      .optional(),
    tolerance: toleranceSchema.optional(),
    foodsPerSplit: foodsPerSplitSchema.optional(),
    /** `null` switches the dinner back to its fixed budget. */
    dailyExpenditure: expenditureSchema.nullable().optional(),
    deficit: deficitSchema.optional(),
  })
  .refine((d) => Object.keys(d).some((k) => k !== "format"), { message: "au moins un réglage (budgets, tolerance, foodsPerSplit, dailyExpenditure ou deficit)", path: ["format"] });
export type SettingsDoc = z.infer<typeof settingsDocSchema>;

export const structuresJsonSchema = z.toJSONSchema(structuresDocSchema);
export const settingsJsonSchema = z.toJSONSchema(settingsDocSchema);

// ---- Markdown ----

const normWord = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
const num = (x: string) => Number(x.replace(",", "."));

export interface SettingsMd {
  doc: Record<string, unknown>;
  /** JSON path -> 1-based line of the paste box, to report schema errors against the right line. */
  lines: Map<string, number>;
  issues: FormatIssue[];
}

const STRUCTURE_WORDS: Record<string, StructureKey> = {
  "petit-dejeuner": "breakfast",
  "petit dejeuner": "breakfast",
  matin: "breakfast",
  "dejeuner et diner": "meal",
  "midi et soir": "meal",
  "dejeuner-diner": "meal",
  repas: "meal",
};
const CATEGORY_WORDS = new Map<string, Category>(CATEGORIES.map((c) => [normWord(CATEGORY_LABELS[c]), c]));
export const STRUCTURE_LABELS: Record<StructureKey, string> = { breakfast: "Petit-déjeuner", meal: "Déjeuner et dîner" };
const STRUCTURE_HELP = "titre attendu : `## Petit-déjeuner` ou `## Déjeuner et dîner`";
const ENTRY_HELP = "ligne attendue : `- féculents | 1-1 | 35 %` (catégorie, nombre d'aliments min-max, part du budget)";

/** Lines after `# Structures`; `from` is the index of the first line after the title. */
export function parseStructuresMarkdown(lines: string[], from: number, lineOffset: number): SettingsMd {
  const issues: FormatIssue[] = [];
  const at = (n: number) => `ligne ${n + 1 + lineOffset}`;
  const lineOf = new Map<string, number>([["structures", from + lineOffset]]);
  const structures: Partial<Record<StructureKey, StructureEntry[]>> = {};
  let key: StructureKey | null = null;
  for (let i = from; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    const h2 = /^##\s+(\S.*)$/.exec(t);
    if (h2) {
      key = STRUCTURE_WORDS[normWord(h2[1]!)] ?? null;
      if (!key) issues.push({ path: at(i), message: `structure « ${h2[1]} » inconnue (${STRUCTURE_HELP})` });
      else if (structures[key]) { issues.push({ path: at(i), message: `la structure « ${h2[1]} » est déjà donnée plus haut` }); key = null; }
      else { structures[key] = []; lineOf.set(`structures.${key}`, i + 1 + lineOffset); }
      continue;
    }
    if (!/^[-*]\s/.test(t)) { issues.push({ path: at(i), message: key ? ENTRY_HELP : STRUCTURE_HELP }); continue; }
    if (!key) { if (!issues.some((x) => x.path === at(i))) issues.push({ path: at(i), message: `ligne hors d'une structure (${STRUCTURE_HELP})` }); continue; }
    const [cat, range, share, ...more] = t.replace(/^[-*]\s+/, "").split("|").map((x) => x.trim());
    const category = CATEGORY_WORDS.get(normWord(cat ?? ""));
    const r = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(range ?? "");
    const s = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(share ?? "");
    if (!category) issues.push({ path: at(i), message: `catégorie « ${cat} » inconnue (${CATEGORIES.map((c) => CATEGORY_LABELS[c]).join(", ")})` });
    else if (!r || !s || more.length) issues.push({ path: at(i), message: ENTRY_HELP });
    else {
      const list = structures[key]!;
      lineOf.set(`structures.${key}[${list.length}]`, i + 1 + lineOffset);
      list.push({ category, min: Number(r[1]), max: r[2] === undefined ? Number(r[1]) : Number(r[2]), share: num(s[1]!) });
    }
  }
  return { doc: { format: STRUCTURES_FORMAT, structures }, lines: lineOf, issues };
}

const SETTING_KEYS: Record<string, string> = {
  "budget petit-dejeuner": "budgets.breakfast",
  "budget petit dejeuner": "budgets.breakfast",
  "budget dejeuner": "budgets.lunch",
  "budget midi": "budgets.lunch",
  "budget diner": "budgets.dinner",
  "budget soir": "budgets.dinner",
  tolerance: "tolerance",
  "aliments par repartition": "foodsPerSplit",
  "depense journaliere": "dailyExpenditure",
  "depense moyenne": "dailyExpenditure",
  deficit: "deficit",
};
const SETTING_HELP = "ligne attendue : `- Budget déjeuner : 12 points`, `- Tolérance : 10 %`, `- Aliments par répartition : 3`, `- Dépense journalière : 2300 kcal` ou `- Déficit : 300 kcal`";

/** Lines after `# Réglages`. */
export function parseSettingsMarkdown(lines: string[], from: number, lineOffset: number): SettingsMd {
  const issues: FormatIssue[] = [];
  const at = (n: number) => `ligne ${n + 1 + lineOffset}`;
  const lineOf = new Map<string, number>([["format", from + lineOffset]]);
  const doc: { format: string; budgets?: Record<string, number>; tolerance?: number; foodsPerSplit?: number; dailyExpenditure?: number; deficit?: number } = { format: SETTINGS_FORMAT };
  const seen = new Set<string>();
  for (let i = from; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t) continue;
    const m = /^(?:[-*]\s+)?([^:]+?)\s*:\s*(\S.*)$/.exec(t);
    if (!m) { issues.push({ path: at(i), message: SETTING_HELP }); continue; }
    const path = SETTING_KEYS[normWord(m[1]!)];
    if (!path) { issues.push({ path: at(i), message: `réglage « ${m[1]} » inconnu (${SETTING_HELP})` }); continue; }
    const v = /^(\d+(?:[.,]\d+)?)\s*(points?|pts|%|kcal)?$/i.exec(m[2]!.trim());
    const unit = v?.[2] ? (v[2] === "%" ? "%" : v[2].toLowerCase() === "kcal" ? "kcal" : "points") : "";
    const allowed = path.startsWith("budgets.") ? "points" : path === "tolerance" ? "%" : path === "dailyExpenditure" || path === "deficit" ? "kcal" : "";
    if (!v || (unit && unit !== allowed)) {
      issues.push({ path: at(i), message: `valeur « ${m[2]} » invalide : un nombre${allowed ? `, seul ou suivi de « ${allowed} »` : " sans unité"} (ex. ${path.startsWith("budgets.") ? "12 ou 12 points" : path === "tolerance" ? "10 ou 10 %" : allowed === "kcal" ? "2300 ou 2300 kcal" : "3"})` });
      continue;
    }
    if (seen.has(path)) { issues.push({ path: at(i), message: `« ${m[1]} » est déjà indiqué plus haut` }); continue; }
    seen.add(path);
    lineOf.set(path, i + 1 + lineOffset);
    if (path.startsWith("budgets.")) {
      lineOf.set("budgets", lineOf.get("budgets") ?? i + 1 + lineOffset);
      (doc.budgets ??= {})[path.slice(8)] = num(v[1]!);
    } else if (path === "tolerance") doc.tolerance = num(v[1]!);
    else if (path === "dailyExpenditure") doc.dailyExpenditure = num(v[1]!);
    else if (path === "deficit") doc.deficit = num(v[1]!);
    else doc.foodsPerSplit = num(v[1]!);
  }
  return { doc, lines: lineOf, issues };
}

// ---- Export ----

const SLOT_LABEL: Record<keyof Budgets, string> = { breakfast: "petit-déjeuner", lunch: "déjeuner", dinner: "dîner" };

export function structuresToMarkdown(doc: StructuresDoc): string {
  const blocks = (["breakfast", "meal"] as const).flatMap((k) => {
    const s: Structure | undefined = doc.structures[k];
    return s ? [`## ${STRUCTURE_LABELS[k]}\n${s.map((e) => `- ${CATEGORY_LABELS[e.category]} | ${e.min}-${e.max} | ${e.share} %`).join("\n")}\n`] : [];
  });
  return `# Structures\n\n${blocks.join("\n")}`;
}

export function settingsToMarkdown(doc: SettingsDoc): string {
  const out: string[] = [];
  for (const k of ["breakfast", "lunch", "dinner"] as const) if (doc.budgets?.[k] !== undefined) out.push(`- Budget ${SLOT_LABEL[k]} : ${doc.budgets[k]} points`);
  if (doc.tolerance !== undefined) out.push(`- Tolérance : ${doc.tolerance} %`);
  if (doc.foodsPerSplit !== undefined) out.push(`- Aliments par répartition : ${doc.foodsPerSplit}`);
  if (doc.dailyExpenditure !== undefined && doc.dailyExpenditure !== null) out.push(`- Dépense journalière : ${doc.dailyExpenditure} kcal`);
  if (doc.deficit !== undefined) out.push(`- Déficit : ${doc.deficit} kcal`);
  return `# Réglages\n\n${out.join("\n")}\n`;
}
