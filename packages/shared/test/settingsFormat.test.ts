import { describe, expect, it } from "vitest";
import { DEFAULT_STRUCTURES, formatIssue, parseAll, parseImport, parseSettings, parseStructures, toJson, toMarkdown, type FormatIssue } from "../src";

const texts = (r: { ok: boolean; issues?: FormatIssue[] }) => (r.ok ? [] : (r.issues ?? []).map(formatIssue));

describe("# Structures", () => {
  const md = `# Structures

## Petit-déjeuner
- féculents | 1-1 | 40 %
- protéines | 1-2 | 30 %
- fruits | 1 | 30 %

## Déjeuner et dîner
- légumes | 1-2 | 20 %
- féculents | 1-1 | 40 %
- protéines | 1-1 | 40 %
`;
  it("reads both structures from Markdown", () => {
    const r = parseStructures(md);
    expect(r.ok && r.source).toBe("markdown");
    expect(r.ok && r.value.structures.breakfast).toEqual([
      { category: "starches", min: 1, max: 1, share: 40 },
      { category: "proteins", min: 1, max: 2, share: 30 },
      { category: "fruits", min: 1, max: 1, share: 30 },
    ]);
    expect(r.ok && r.value.structures.meal).toHaveLength(3);
  });
  it("accepts only one structure, and round-trips Markdown <-> JSON", () => {
    const one = parseStructures("# Structures\n## Petit-déjeuner\n- féculents | 1-1 | 100 %");
    expect(one.ok && Object.keys(one.value.structures)).toEqual(["breakfast"]);
    const full = parseStructures(md);
    if (!full.ok) throw new Error("should parse");
    const again = parseImport(toMarkdown(full.value));
    expect(again.ok && again.value.kind === "structures" && again.value.doc).toEqual(full.value);
    const json = parseImport(toJson(full.value));
    expect(json.ok && json.value.kind === "structures" && json.value.doc).toEqual(full.value);
  });
  it("accepts the default structures as JSON", () => {
    expect(parseStructures(JSON.stringify({ format: "diet-tracker/structures@1", structures: DEFAULT_STRUCTURES })).ok).toBe(true);
  });
  it("refuses shares not adding to 100, with the line of the title", () => {
    const t = texts(parseStructures("# Structures\n\n## Petit-déjeuner\n- féculents | 1-1 | 40 %\n- fruits | 1-1 | 40 %"));
    expect(t[0]).toMatch(/^ligne 3 : .*la somme des parts doit faire 100 %/);
  });
  it("says what is wrong on each line", () => {
    const t = (m: string) => texts(parseStructures(m)).join("\n");
    expect(t("# Structures\n## Goûter\n- fruits | 1 | 100 %")).toMatch(/^ligne 2 : structure « Goûter » inconnue/);
    expect(t("# Structures\n## Petit-déjeuner\n- gâteaux | 1 | 100 %")).toMatch(/ligne 3 : catégorie « gâteaux » inconnue/);
    expect(t("# Structures\n## Petit-déjeuner\n- fruits | 2-1 | 100 %")).toMatch(/ligne 3 : .*minimum dépasse le maximum/);
    expect(t("# Structures\n## Petit-déjeuner\n- fruits | 1 | beaucoup")).toMatch(/ligne 3 : ligne attendue/);
    expect(t("# Structures\n- fruits | 1 | 100 %")).toMatch(/ligne 2 : ligne hors d'une structure/);
    expect(t("# Structures\n## Petit-déjeuner\n- fruits | 1 | 100 %\n## Petit déjeuner\n- fruits | 1 | 100 %")).toMatch(/ligne 4 : la structure/);
    expect(t("# Structures\n")).toMatch(/au moins une structure/);
  });
});

describe("# Réglages", () => {
  const md = "# Réglages\n\n- Budget petit-déjeuner : 8 points\n- Budget déjeuner : 12\n- Budget dîner : 10 points\n- Tolérance : 15 %\n- Aliments par répartition : 4\n";
  it("reads every setting", () => {
    const r = parseSettings(md);
    expect(r.ok && r.value).toEqual({ format: "diet-tracker/settings@1", budgets: { breakfast: 8, lunch: 12, dinner: 10 }, tolerance: 15, foodsPerSplit: 4 });
  });
  it("reads the average expenditure and the deficit, in kcal", () => {
    const r = parseSettings("# Réglages\n- Dépense journalière : 2300 kcal\n- Déficit : 300");
    expect(r.ok && r.value).toEqual({ format: "diet-tracker/settings@1", dailyExpenditure: 2300, deficit: 300 });
    expect(texts(parseSettings("# Réglages\n- Déficit : 300 %")).join()).toMatch(/invalide/);
    expect(parseSettings("# Réglages\n- Déficit : 5000").ok).toBe(false);
    const clear = parseSettings(JSON.stringify({ format: "diet-tracker/settings@1", dailyExpenditure: null }));
    expect(clear.ok && clear.value.dailyExpenditure).toBeNull();
  });
  it("a field given is the only one in the document (the rest stays as saved)", () => {
    const r = parseSettings("# Réglages\n- Tolérance : 5 %");
    expect(r.ok && r.value).toEqual({ format: "diet-tracker/settings@1", tolerance: 5 });
    const j = parseSettings(JSON.stringify({ format: "diet-tracker/settings@1", budgets: { lunch: 14 } }));
    expect(j.ok && j.value.budgets).toEqual({ lunch: 14 });
  });
  it("round-trips", () => {
    const r = parseSettings(md);
    if (!r.ok) throw new Error("should parse");
    const again = parseImport(toMarkdown(r.value));
    expect(again.ok && again.value.kind === "settings" && again.value.doc).toEqual(r.value);
  });
  it("says what is wrong", () => {
    const t = (m: string) => texts(parseSettings(m)).join("\n");
    expect(t("# Réglages\n- Budget goûter : 3")).toMatch(/^ligne 2 : réglage « Budget goûter » inconnu/);
    expect(t("# Réglages\n- Tolérance : beaucoup")).toMatch(/^ligne 2 : valeur « beaucoup » invalide/);
    expect(t("# Réglages\n- Budget déjeuner : 12 %")).toMatch(/^ligne 2 : valeur « 12 % » invalide : un nombre, seul ou suivi de « points »/);
    expect(t("# Réglages\n- Tolérance : 10 points")).toMatch(/suivi de « % »/);
    expect(t("# Réglages\n- Aliments par répartition : 3 points")).toMatch(/sans unité/);
    expect(t("# Réglages\n- Tolérance : 5\n- Tolérance : 6")).toMatch(/^ligne 3 : « Tolérance » est déjà indiqué/);
    expect(t("# Réglages\n- Aliments par répartition : 5")).toMatch(/^ligne 2 : .*au plus 4/);
    expect(t("# Réglages\n- Budget déjeuner : 0")).toMatch(/^ligne 2 : /);
    expect(t("# Réglages\n")).toMatch(/au moins un réglage/);
    expect(t("# Réglages\nn'importe quoi")).toMatch(/^ligne 2 : ligne attendue/);
  });
});

describe("pasted together", () => {
  it("reads stock, structures and settings from one paste, each in its block", () => {
    const text = "Voilà :\n```markdown\n# Stock\n- 1 g sel\n```\n```markdown\n# Structures\n## Petit-déjeuner\n- fruits | 1 | 100 %\n```\n```markdown\n# Réglages\n- Tolérance : 5 %\n```";
    const all = parseAll(text);
    expect(all.map((r) => (r.ok ? r.value.kind : "error"))).toEqual(["stock", "structures", "settings"]);
  });
  it("an unknown JSON format names the five known ones", () => {
    expect(texts(parseImport('{"format":"x"}'))[0]).toContain("structures@1");
  });
});
