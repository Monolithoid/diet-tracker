import { describe, expect, it } from "vitest";
import {
  AI_PROMPT_FR,
  parseAll,
  FORMAT_SPEC_MD,
  exampleMeals,
  exampleMealsMarkdown,
  exampleStock,
  exampleStockMarkdown,
  exampleStock2Markdown,
  formatIssue,
  humanPath,
  mealsJsonSchema,
  parseImport,
  parseMeals,
  parseStock,
  stockJsonSchema,
  stock2JsonSchema,
  defaultPortions,
  toJson,
  toMarkdown,
  type FormatIssue,
} from "../src/index";

const issuesOf = (r: { ok: boolean; issues?: FormatIssue[] }) => (r.ok ? [] : (r.issues ?? []));
const texts = (r: { ok: boolean; issues?: FormatIssue[] }) => issuesOf(r).map(formatIssue);

describe("JSON", () => {
  it("parses the published examples", () => {
    const m = parseMeals(JSON.stringify(exampleMeals));
    const s = parseStock(JSON.stringify(exampleStock));
    expect(m.ok && m.source).toBe("json");
    expect(s.ok && s.value.items).toHaveLength(4);
  });

  it("detects meals or stock from the format field", () => {
    const r = parseImport(JSON.stringify(exampleStock));
    expect(r.ok && r.value.kind).toBe("stock");
  });

  it("explains syntax errors", () => {
    const r = parseImport('{"format": ');
    expect(texts(r)[0]).toMatch(/^JSON invalide/);
  });

  it("asks for a known format field", () => {
    const r = parseImport('{"meals": []}');
    expect(texts(r)[0]).toContain("format : valeur attendue");
  });

  it("lists every problem at once, with readable paths", () => {
    const bad = {
      format: "diet-tracker/meals@1",
      meals: [
        { name: "A", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 80, unit: "g" }] },
        {
          name: "B",
          slots: ["brunch"],
          mood: "great",
          ingredients: [
            { name: "sel", quantity: 1, unit: "g" },
            { name: "pain", quantity: -2, unit: "tranche" },
            { name: "x", unit: "g" },
          ],
        },
      ],
    };
    const t = texts(parseMeals(JSON.stringify(bad)));
    expect(t).toContain('repas n°2, moment n°1 : valeur attendue : "breakfast", "lunch" ou "dinner"');
    expect(t).toContain("repas n°2 : champ inconnu : mood");
    expect(t).toContain("repas n°2, ingrédient n°2, quantité : doit être au moins 0.001");
    expect(t).toContain('repas n°2, ingrédient n°2, unité : valeur attendue : "g", "ml" ou "piece"');
    expect(t).toContain("repas n°2, ingrédient n°3, quantité : champ obligatoire manquant");
  });

  it("refuses unknown fields", () => {
    const r = parseStock(JSON.stringify({ ...exampleStock, extra: 1 }));
    expect(texts(r)).toContain("champ inconnu : extra");
  });

  it("refuses duplicates, and says when the unit differs", () => {
    const meals = {
      format: "diet-tracker/meals@1",
      meals: [
        { name: "Riz", slots: ["lunch"], ingredients: [{ name: "œuf", quantity: 1, unit: "piece" }, { name: "Œuf ", quantity: 2, unit: "piece" }] },
        { name: " riz", slots: ["dinner"], ingredients: [{ name: "x", quantity: 1, unit: "g" }] },
      ],
    };
    const t = texts(parseMeals(JSON.stringify(meals)));
    expect(t).toContain("repas n°2, nom : doublon : « riz » existe déjà (repas n°1)");
    expect(t.some((x) => x.includes("repas n°1, ingrédient n°2, nom") && x.includes("additionne"))).toBe(true);

    const stock = { format: "diet-tracker/stock@1", items: [{ name: "lait", quantity: 1000, unit: "ml" }, { name: "Lait", quantity: 2, unit: "piece" }] };
    const s = texts(parseStock(JSON.stringify(stock)));
    expect(s.some((x) => x.includes("autre unité") && x.includes("ml"))).toBe(true);
  });

  it("refuses text about the other kind", () => {
    expect(texts(parseMeals(JSON.stringify(exampleStock)))).toEqual(["ce texte décrit du stock, pas des repas"]);
    expect(texts(parseStock(exampleMealsMarkdown))).toEqual(["ce texte décrit des repas, pas du stock"]);
  });

  it("reports an empty paste and an unrecognised one", () => {
    expect(texts(parseImport("   "))).toEqual(["le texte est vide"]);
    expect(texts(parseImport("bonjour, voici mes repas"))[0]).toContain("aucun document reconnu");
  });
});

describe("pasted text from an AI", () => {
  it("accepts a single code fence", () => {
    const r = parseMeals("```json\n" + JSON.stringify(exampleMeals) + "\n```");
    expect(r.ok && r.extracted).toBe(false);
  });

  it("extracts the first fence from the chatter and says so", () => {
    const text = `Voici tes repas !\n\n\`\`\`json\n${JSON.stringify(exampleMeals)}\n\`\`\`\n\nBon appétit.`;
    const r = parseMeals(text);
    expect(r.ok && r.extracted).toBe(true);
    const md = parseStock(`Ton stock :\n\`\`\`markdown\n${exampleStockMarkdown}\`\`\`\n`);
    expect(md.ok && md.source === "markdown" && md.extracted).toBe(true);
  });
});

describe("Markdown", () => {
  it("parses the published examples", () => {
    const m = parseMeals(exampleMealsMarkdown);
    expect(m.ok && m.source).toBe("markdown");
    expect(m.ok && m.value).toEqual(exampleMeals);
    const s = parseStock(exampleStockMarkdown);
    expect(s.ok && s.value).toEqual(exampleStock);
  });

  it("round-trips JSON <-> Markdown", () => {
    for (const doc of [exampleMeals, exampleStock]) {
      const back = parseImport(toMarkdown(doc));
      expect(back.ok && back.value.doc).toEqual(doc);
      const again = parseImport(toJson(doc));
      expect(again.ok && again.value.doc).toEqual(doc);
    }
  });

  it("accepts decimal commas, accents, case and the English piece", () => {
    const r = parseStock("# STOCK\n\n- 0,5 ml huile\n- 2 Piece Œuf\n- 1.5 g sel\n");
    expect(r.ok && r.value.items).toEqual([
      { name: "huile", quantity: 0.5, unit: "ml" },
      { name: "Œuf", quantity: 2, unit: "piece" },
      { name: "sel", quantity: 1.5, unit: "g" },
    ]);
    const m = parseMeals("# Repas\n## Soupe\nMoments : Soir\n- 1 pièce poireau\n");
    expect(m.ok && m.value.meals[0]!.slots).toEqual(["dinner"]);
  });

  it("refuses a missing title, with its line", () => {
    expect(texts(parseImport("# Courses\n- 1 g x"))).toEqual(["ligne 1 : la première ligne doit être `# Repas`, `# Stock`, `# Structures` ou `# Réglages`"]);
  });

  it("names the line of each unreadable line", () => {
    const text = "# Repas\n\n## Pâtes\nMoments : midi, goûter\n- 80 g pâtes\n- une pincée de sel\n- 2 cuillère huile\n- x g beurre\n- sel\nremarque libre\n";
    const t = texts(parseMeals(text));
    expect(t).toContain("ligne 4 : moment « goûter » inconnu (petit-déjeuner, midi ou soir)");
    expect(t).toContain("ligne 6 : quantité « une » invalide : un nombre positif (ex. 80 ou 0,5)");
    expect(t).toContain("ligne 6 : unité « pincée » inconnue (g, ml ou pièce)");
    expect(t).toContain("ligne 7 : unité « cuillère » inconnue (g, ml ou pièce)");
    expect(t.some((x) => x.startsWith("ligne 8 : quantité « x » invalide"))).toBe(true);
    expect(t.some((x) => x.startsWith("ligne 9 : ligne d'ingrédient attendue"))).toBe(true);
    expect(t.some((x) => x.startsWith("ligne 10 : ligne non reconnue"))).toBe(true);
  });

  it("reports structure problems against the line of the meal", () => {
    const t = texts(parseMeals("# Repas\n\n## Vide\nMoments : midi\n\n## Sans moment\n- 1 g x\n"));
    expect(t).toContain("ligne 3 : ingrédients : au moins 1 élément(s)");
    expect(t).toContain("ligne 6 : moments : au moins 1 élément(s)");
    expect(texts(parseMeals("# Repas\n"))).toEqual(["ligne 1 : repas : au moins 1 élément(s)"]);
  });

  it("refuses a duplicate stock line", () => {
    const t = texts(parseStock("# Stock\n- 1 g riz\n- 2 g Riz\n"));
    expect(t[0]).toMatch(/^ligne 3 : « Riz » déjà indiqué/);
  });

  it("refuses an ingredient before any meal", () => {
    expect(texts(parseMeals("# Repas\n- 1 g riz\n"))).toEqual(["ligne 2 : attendu : un titre de repas `## Nom du repas`"]);
  });
});

describe("hardening (review findings)", () => {
  const stock = (name: string, quantity = 1) => JSON.stringify({ format: "diet-tracker/stock@1", items: [{ name, quantity, unit: "g" }] });

  it("refuses line breaks and control characters in names, so a name cannot forge lines", () => {
    for (const name of ["riz\n- 5 g sel", "a\rb", "tab\tbed", "x\u0085y"]) {
      expect(parseStock(stock(name)).ok).toBe(false);
    }
    const t = texts(parseStock(stock("riz\n- 5 g sel")));
    expect(t).toContain("article n°1, nom : ne doit pas contenir de retour à la ligne ni de caractère de contrôle");
    const meal = JSON.stringify({ format: "diet-tracker/meals@1", meals: [{ name: "Riz\nMoments : soir", slots: ["lunch"], ingredients: [{ name: "riz", quantity: 1, unit: "g" }] }] });
    expect(parseMeals(meal).ok).toBe(false);
  });

  it("reads both documents when an AI answers with two code blocks", () => {
    const two = `\`\`\`json\n${JSON.stringify(exampleStock)}\n\`\`\`\n\n\`\`\`json\n${JSON.stringify(exampleMeals)}\n\`\`\``;
    const all = parseAll(two);
    expect(all.map((r) => r.ok && r.value.kind)).toEqual(["stock", "meals"]);
    expect(all.every((r) => r.ok && r.extracted === false)).toBe(true);
    expect(parseMeals(two).ok && parseStock(two).ok).toBe(true);
    expect(texts(parseImport(two))[0]).toContain("2 documents trouvés");
    const chatter = `Voici :\n${two}\nBon appétit`;
    expect(parseAll(chatter).every((r) => r.ok && r.extracted)).toBe(true);
    expect(parseStock(chatter).ok).toBe(true);
  });

  it("finds the fence even when the answer starts with a heading", () => {
    const r = parseMeals("# Mes repas de la semaine\n```markdown\n" + exampleMealsMarkdown + "```\n");
    expect(r.ok && r.extracted).toBe(true);
  });

  it("numbers lines like the paste box, even inside a fence or after blank lines", () => {
    expect(texts(parseStock("\n\n```markdown\n# Stock\n- 80 kg riz\n```"))).toEqual(["ligne 5 : unité « kg » inconnue (g, ml ou pièce)"]);
    expect(texts(parseStock("Voici\n\n```markdown\n# Stock\n- 1 g riz\n- 2 g riz\n```"))[0]).toMatch(/^ligne 6 :/);
    expect(texts(parseStock("\n\n# Stock\n- 80 kg riz"))).toEqual(["ligne 4 : unité « kg » inconnue (g, ml ou pièce)"]);
  });

  it("refuses duplicate moments", () => {
    const m = JSON.stringify({ format: "diet-tracker/meals@1", meals: [{ name: "A", slots: ["lunch", "lunch"], ingredients: [{ name: "x", quantity: 1, unit: "g" }] }] });
    expect(texts(parseMeals(m))).toContain("repas n°1, moments : moment en double");
  });

  it("keeps quantities that survive the Markdown round trip", () => {
    expect(parseStock(stock("sel", 1e-7)).ok).toBe(false);
    const ok = parseStock(stock("sel", 0.001));
    expect(ok.ok && toMarkdown(ok.value)).toContain("- 0.001 g sel");
    const back = parseImport(toMarkdown(ok.ok ? ok.value : exampleStock));
    expect(back.ok && back.value.doc).toEqual(ok.ok && ok.value);
  });

  it("helps with the most common typing mistakes", () => {
    expect(texts(parseStock("# Stock\n- 80g riz basmati"))).toEqual(["ligne 2 : écris un espace entre la quantité et l'unité : `- 80 g riz`"]);
    const plural = parseStock("# Stock\n- 2 pièces œufs");
    expect(plural.ok && plural.value.items[0]).toEqual({ name: "œufs", quantity: 2, unit: "piece" });
  });

  it("explains JSON syntax errors in French, with the line", () => {
    const t = texts(parseImport('{\n  "format": "diet-tracker/stock@1",\n  "items": [,]\n}'));
    expect(t[0]).toMatch(/^JSON invalide : erreur de syntaxe près de la ligne 3/);
    expect(texts(parseImport("[1, 2]"))).toEqual(["le document doit être un objet `{ ... }`, pas une liste `[ ... ]`"]);
  });
});

describe("humanPath", () => {
  it("translates JSON paths", () => {
    expect(humanPath("items[2].unit")).toBe("article n°3, unité");
    expect(humanPath("")).toBe("");
    expect(humanPath("ligne 5")).toBe("ligne 5");
  });
});

describe("published documentation", () => {
  it("contains the examples, so the tests of the examples are tests of the page", () => {
    expect(FORMAT_SPEC_MD).toContain(toJson(exampleMeals));
    expect(FORMAT_SPEC_MD).toContain(exampleStock2Markdown.trimEnd());
  });

  it("every JSON and Markdown block of the spec parses", () => {
    const blocks = [...FORMAT_SPEC_MD.matchAll(/```(json|markdown)\n([\s\S]*?)\n```/g)];
    expect(blocks.length).toBe(9);
    for (const [, , body] of blocks) expect(parseImport(body!).ok).toBe(true);
  });

  it("the prompt names the units and refuses medical advice", () => {
    expect(AI_PROMPT_FR).toContain("g, ml et pièce");
    expect(AI_PROMPT_FR).toContain("aucun conseil médical");
  });

  it("publishes strict JSON Schemas", () => {
    for (const s of [mealsJsonSchema, stockJsonSchema, stock2JsonSchema]) {
      expect(s.type).toBe("object");
      expect(s.additionalProperties).toBe(false);
    }
  });
});

describe("breakfast", () => {
  const md = (w: string) => `# Repas\n\n## Flocons\nMoments : ${w}\n- 50 g flocons d'avoine\n`;
  it("reads petit-déjeuner in the usual spellings, alone or with other slots", () => {
    for (const w of ["petit-déjeuner", "Petit déjeuner", "petit-dejeuner", "matin"]) {
      const r = parseMeals(md(w));
      expect(r.ok && r.value.meals[0]!.slots, w).toEqual(["breakfast"]);
    }
    const all = parseMeals(md("soir, petit-déjeuner, midi"));
    expect(all.ok && all.value.meals[0]!.slots).toEqual(["breakfast", "lunch", "dinner"]); // always in day order
  });
  it("goes round: Markdown -> document -> Markdown, and JSON accepts breakfast", () => {
    const r = parseMeals(md("petit-déjeuner, soir"));
    if (!r.ok) throw new Error("should parse");
    expect(toMarkdown(r.value)).toContain("Moments : petit-déjeuner, soir");
    expect(parseMeals(toJson(r.value)).ok).toBe(true);
  });
  it("still refuses an unknown slot, and says which are known", () => {
    expect(texts(parseMeals(md("goûter")))[0]).toMatch(/inconnu \(petit-déjeuner, midi ou soir\)/);
  });
});

describe("fresh mark in a Markdown stock", () => {
  it("reads and writes it; an unknown mark after `|` is refused", () => {
    const r = parseStock("# Stock\n\n- 200 g poulet | frais\n- 1 g sel | Longue conservation");
    expect(r.ok && r.value.items).toEqual([
      { name: "poulet", quantity: 200, unit: "g", fresh: true },
      { name: "sel", quantity: 1, unit: "g", fresh: false },
    ]);
    expect(r.ok && r.value.format).toBe("diet-tracker/stock@1");
    expect(texts(parseStock("# Stock\n- 1 g thé | vert"))[0]).toMatch(/^ligne 2 : « vert » non reconnu après le nom/);
    expect(r.ok && toMarkdown(r.value)).toContain("- 200 g poulet | frais\n- 1 g sel\n");
  });
});

describe("stock@2", () => {
  const line = "- 300 g brocoli | légumes | 34 kcal/100 g | repas 150 (100-250) | achat par 500 | frais | péremption 2026-12-28";
  it("reads the marks of a line in any order", () => {
    const r = parseStock(`# Stock\n\n${line}\n- 6 pièce œuf | protéines | 70 kcal/pièce | moments midi, petit-déjeuner | aimé`);
    expect(r.ok && r.value.format).toBe("diet-tracker/stock@2");
    expect(r.ok && r.value.items).toEqual([
      { name: "brocoli", quantity: 300, unit: "g", category: "vegetables", kcal: 34, referenceQuantity: 100, standardPortion: 150, minPortion: 100, maxPortion: 250, purchaseLot: 500, fresh: true, expiresOn: "2026-12-28" },
      { name: "œuf", quantity: 6, unit: "piece", category: "proteins", kcal: 70, referenceQuantity: 1, slots: ["breakfast", "lunch"], liked: true },
    ]);
    const shuffled = parseStock("# Stock\n- 300 g brocoli | péremption 2026-12-28 | frais | 34 kcal/100 g | légumes");
    expect(shuffled.ok && shuffled.value.items[0]).toMatchObject({ category: "vegetables", kcal: 34, fresh: true, expiresOn: "2026-12-28" });
  });
  it("round-trips Markdown <-> JSON", () => {
    const r = parseStock(`# Stock\n\n${line}\n`);
    if (!r.ok) throw new Error("should parse");
    expect(toMarkdown(r.value)).toContain(line);
    const back = parseImport(toJson(r.value));
    expect(back.ok && back.value.kind === "stock" && back.value.doc).toEqual(r.value);
    const again = parseImport(toMarkdown(r.value));
    expect(again.ok && again.value.kind === "stock" && again.value.doc).toEqual(r.value);
  });
  it("accepts JSON stock@2 and still accepts stock@1", () => {
    const v2 = { format: "diet-tracker/stock@2", items: [{ name: "riz", quantity: 1, unit: "g", category: "starches", kcal: 350, referenceQuantity: 100 }] };
    expect(parseStock(JSON.stringify(v2)).ok).toBe(true);
    expect(parseStock(JSON.stringify({ format: "diet-tracker/stock@1", items: [{ name: "riz", quantity: 1, unit: "g" }] })).ok).toBe(true);
  });
  it("says what is wrong, with the line", () => {
    const t = (md: string) => texts(parseStock(md))[0];
    expect(t("# Stock\n- 1 g riz | féculents | féculents")).toMatch(/^ligne 2 : « catégorie » est indiqué deux fois/);
    expect(t("# Stock\n- 1 g riz | 350 kcal/100 ml")).toMatch(/^ligne 2 : les calories sont données pour des ml/);
    expect(t("# Stock\n- 1 g riz | péremption 2026-02-30")).toMatch(/^ligne 2 : péremption « 2026-02-30 » invalide/);
    expect(t("# Stock\n- 1 g riz | repas 100 (150-200)")).toMatch(/^ligne 2 : .*minimale ≤ standard ≤ maximale/);
    expect(t("# Stock\n- 1 g riz | moments goûter")).toMatch(/moment « goûter » inconnu/);
    expect(t("# Stock\n- 1 g riz | bio")).toMatch(/« bio » non reconnu après le nom/);
  });
  it("refuses kcal without reference and bad JSON fields", () => {
    const item = (extra: object) => JSON.stringify({ format: "diet-tracker/stock@2", items: [{ name: "riz", quantity: 1, unit: "g", ...extra }] });
    expect(parseStock(item({ kcal: 350 })).ok).toBe(false);
    expect(parseStock(item({ minPortion: 1, maxPortion: 2 })).ok).toBe(false);
    expect(parseStock(item({ category: "sweets" })).ok).toBe(false);
    expect(parseStock(item({ expiresOn: "demain" })).ok).toBe(false);
    expect(parseStock(item({ stock: 1 })).ok).toBe(false);
  });
  it("derives default portions", () => {
    expect(defaultPortions("g", 100)).toEqual({ standardPortion: 100, minPortion: 50, maxPortion: 200 });
    expect(defaultPortions("piece", 2)).toEqual({ standardPortion: 2, minPortion: 1, maxPortion: 4 });
  });
});
