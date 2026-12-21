import { describe, expect, it } from "vitest";
import {
  AI_PROMPT_FR,
  parseAll,
  FORMAT_SPEC_MD,
  exampleStock,
  exampleStockMarkdown,
  exampleStock2Markdown,
  exampleStructures,
  exampleStructuresMarkdown,
  formatIssue,
  humanPath,
  parseImport,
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
    const s = parseStock(JSON.stringify(exampleStock));
    expect(s.ok && s.source).toBe("json");
    expect(s.ok && s.value.items).toHaveLength(4);
  });

  it("detects the kind of document from the format field", () => {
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
      format: "diet-tracker/stock@1",
      items: [
        { name: "riz", quantity: 80, unit: "g" },
        { name: "pain", quantity: -2, unit: "tranche", mood: "great" },
        { name: "x", unit: "g" },
      ],
    };
    const t = texts(parseStock(JSON.stringify(bad)));
    expect(t).toContain("article n°2 : champ inconnu : mood");
    expect(t).toContain("article n°2, quantité : doit être au moins 0.001");
    expect(t).toContain('article n°2, unité : valeur attendue : "g", "ml" ou "piece"');
    expect(t).toContain("article n°3, quantité : champ obligatoire manquant");
  });

  it("refuses unknown fields", () => {
    const r = parseStock(JSON.stringify({ ...exampleStock, extra: 1 }));
    expect(texts(r)).toContain("champ inconnu : extra");
  });

  it("refuses duplicates, and says when the unit differs", () => {
    const stock = { format: "diet-tracker/stock@1", items: [{ name: "lait", quantity: 1000, unit: "ml" }, { name: "Lait", quantity: 2, unit: "piece" }] };
    const s = texts(parseStock(JSON.stringify(stock)));
    expect(s.some((x) => x.includes("autre unité") && x.includes("ml"))).toBe(true);
  });

  it("refuses text about the other kind", () => {
    expect(texts(parseStock(exampleStructuresMarkdown))).toEqual(["ce texte décrit des structures de repas, pas du stock"]);
  });

  it("reports an empty paste and an unrecognised one", () => {
    expect(texts(parseImport("   "))).toEqual(["le texte est vide"]);
    expect(texts(parseImport("bonjour, voici mes repas"))[0]).toContain("aucun document reconnu");
  });
});

describe("pasted text from an AI", () => {
  it("accepts a single code fence", () => {
    const r = parseStock("```json\n" + JSON.stringify(exampleStock) + "\n```");
    expect(r.ok && r.extracted).toBe(false);
  });

  it("extracts the first fence from the chatter and says so", () => {
    const text = `Voici ton stock !\n\n\`\`\`json\n${JSON.stringify(exampleStock)}\n\`\`\`\n\nBon appétit.`;
    const r = parseStock(text);
    expect(r.ok && r.extracted).toBe(true);
    const md = parseStock(`Ton stock :\n\`\`\`markdown\n${exampleStockMarkdown}\`\`\`\n`);
    expect(md.ok && md.source === "markdown" && md.extracted).toBe(true);
  });
});

describe("Markdown", () => {
  it("parses the published examples", () => {
    const s = parseStock(exampleStockMarkdown);
    expect(s.ok && s.value).toEqual(exampleStock);
  });

  it("round-trips JSON <-> Markdown", () => {
    for (const doc of [exampleStock]) {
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
  });

  it("refuses a missing title, with its line", () => {
    expect(texts(parseImport("# Courses\n- 1 g x"))).toEqual(["ligne 1 : la première ligne doit être `# Stock`, `# Structures` ou `# Réglages`"]);
  });

  it("names the line of each unreadable line", () => {
    const text = "# Stock\n\n- 80 g pâtes\n- une pincée de sel\n- 2 cuillère huile\n- x g beurre\n- sel\nremarque libre\n";
    const t = texts(parseStock(text));
    expect(t).toContain("ligne 4 : quantité « une » invalide : un nombre positif (ex. 80 ou 0,5)");
    expect(t).toContain("ligne 4 : unité « pincée » inconnue (g, ml ou pièce)");
    expect(t).toContain("ligne 5 : unité « cuillère » inconnue (g, ml ou pièce)");
    expect(t.some((x) => x.startsWith("ligne 6 : quantité « x » invalide"))).toBe(true);
    expect(t.some((x) => x.startsWith("ligne 7 : ligne d'ingrédient attendue"))).toBe(true);
    expect(t.some((x) => x.startsWith("ligne 8 : ligne d'ingrédient attendue"))).toBe(true);
  });

  it("refuses a duplicate stock line", () => {
    const t = texts(parseStock("# Stock\n- 1 g riz\n- 2 g Riz\n"));
    expect(t[0]).toMatch(/^ligne 3 : « Riz » déjà indiqué/);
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
  });

  it("reads both documents when an AI answers with two code blocks", () => {
    const two = `\`\`\`json\n${JSON.stringify(exampleStock)}\n\`\`\`\n\n\`\`\`json\n${JSON.stringify(exampleStructures)}\n\`\`\``;
    const all = parseAll(two);
    expect(all.map((r) => r.ok && r.value.kind)).toEqual(["stock", "structures"]);
    expect(all.every((r) => r.ok && r.extracted === false)).toBe(true);
    expect(parseStock(two).ok).toBe(true);
    expect(texts(parseImport(two))[0]).toContain("2 documents trouvés");
    const chatter = `Voici :\n${two}\nBon appétit`;
    expect(parseAll(chatter).every((r) => r.ok && r.extracted)).toBe(true);
    expect(parseStock(chatter).ok).toBe(true);
  });

  it("finds the fence even when the answer starts with a heading", () => {
    const r = parseStock("# Mon stock\n```markdown\n" + exampleStockMarkdown + "```\n");
    expect(r.ok && r.extracted).toBe(true);
  });

  it("numbers lines like the paste box, even inside a fence or after blank lines", () => {
    expect(texts(parseStock("\n\n```markdown\n# Stock\n- 80 kg riz\n```"))).toEqual(["ligne 5 : unité « kg » inconnue (g, ml ou pièce)"]);
    expect(texts(parseStock("Voici\n\n```markdown\n# Stock\n- 1 g riz\n- 2 g riz\n```"))[0]).toMatch(/^ligne 6 :/);
    expect(texts(parseStock("\n\n# Stock\n- 80 kg riz"))).toEqual(["ligne 4 : unité « kg » inconnue (g, ml ou pièce)"]);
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
    expect(FORMAT_SPEC_MD).toContain(toJson(exampleStock));
    expect(FORMAT_SPEC_MD).toContain(exampleStock2Markdown.trimEnd());
  });

  it("every JSON and Markdown block of the spec parses", () => {
    const blocks = [...FORMAT_SPEC_MD.matchAll(/```(json|markdown)\n([\s\S]*?)\n```/g)];
    expect(blocks.length).toBe(7);
    for (const [, , body] of blocks) expect(parseImport(body!).ok).toBe(true);
  });

  it("the prompt names the units and refuses medical advice", () => {
    expect(AI_PROMPT_FR).toContain("g, ml et pièce");
    expect(AI_PROMPT_FR).toContain("aucun conseil médical");
  });

  it("publishes strict JSON Schemas", () => {
    for (const s of [stockJsonSchema, stock2JsonSchema]) {
      expect(s.type).toBe("object");
      expect(s.additionalProperties).toBe(false);
    }
  });
});

describe("the old meals documents", () => {
  const GONE = "l'import de repas n'existe plus : le site compose les repas à partir de ton stock (colle plutôt un stock, des structures ou des réglages)";
  const meals = { format: "diet-tracker/meals@1", meals: [{ name: "Soupe", slots: ["dinner"], ingredients: [{ name: "poireau", quantity: 1, unit: "piece" }] }] };
  it("a pasted meals@1 JSON is answered that meal import is gone", () => {
    expect(texts(parseImport(JSON.stringify(meals)))).toEqual([`format : ${GONE}`]);
    expect(texts(parseImport("```json\n" + JSON.stringify(meals) + "\n```"))).toEqual([`format : ${GONE}`]);
  });
  it("so is a `# Repas` Markdown, whatever follows", () => {
    expect(texts(parseImport("# Repas\n\n## Soupe\nMoments : soir\n- 1 pièce poireau\n"))).toEqual([`ligne 1 : ${GONE}`]);
    expect(texts(parseImport("# repas"))).toEqual([`ligne 1 : ${GONE}`]);
  });
  it("in a paste with several documents only that one is refused", () => {
    const all = parseAll(`\`\`\`json\n${JSON.stringify(exampleStock)}\n\`\`\`\n\n\`\`\`json\n${JSON.stringify(meals)}\n\`\`\``);
    expect(all.map((r) => r.ok)).toEqual([true, false]);
  });
  it("the specification no longer mentions meals documents", () => {
    expect(FORMAT_SPEC_MD).not.toContain("meals@1");
    expect(FORMAT_SPEC_MD).not.toContain("# Repas");
    expect(FORMAT_SPEC_MD).not.toContain("meals.schema");
  });
});
