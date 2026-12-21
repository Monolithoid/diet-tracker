import { describe, expect, it } from "vitest";
import { DEFAULT_STRUCTURES, emptyCategories, emptyCategoryMessage, missingSheets, missingSheetsPrompt, parseStock, type StoredStockItem } from "../src";

const line = (name: string, extra: Partial<StoredStockItem> = {}): StoredStockItem => ({ id: name, name, quantity: 100, unit: "g", ...extra });
const sheet = { category: "starches", kcal: 350, referenceQuantity: 100 } as const;

describe("missing sheets", () => {
  it("lists the lines without a sheet, used-up ones included", () => {
    const items = [line("riz", sheet), line("brocoli"), line("sel", { quantity: 0 })];
    expect(missingSheets(items).map((i) => i.name)).toEqual(["brocoli", "sel"]);
  });

  it("builds a prompt that names the foods and shows the answer to give", () => {
    const p = missingSheetsPrompt([line("riz", sheet), line("brocoli", { quantity: 300 }), line("œuf", { quantity: 6, unit: "piece" })], "https://diet.example.test/format.md");
    expect(p).toContain("- 300 g brocoli\n- 6 pièce œuf");
    expect(p).not.toContain("- 100 g riz"); // it has a sheet already
    expect(p).toContain("légumes, féculents, protéines");
    expect(p).toContain("https://diet.example.test/format.md");
    expect(missingSheetsPrompt([line("x")])).not.toContain("Spécification complète");
  });

  it("the example in the prompt is itself a document the site reads", () => {
    const block = /```markdown\n([\s\S]*?)\n```/.exec(missingSheetsPrompt([line("x")]))![1]!;
    const r = parseStock(block);
    expect(r.ok && r.value.format).toBe("diet-tracker/stock@2");
    expect(r.ok && (r.value.items as { category?: string }[]).map((i) => i.category)).toEqual(["vegetables", "proteins"]);
  });

  it("warns about a category the structures ask for and no food fills", () => {
    const items = [line("riz", sheet), line("brocoli", { category: "vegetables", kcal: 34, referenceQuantity: 100, quantity: 0 }), line("pomme")];
    expect(emptyCategories(items, DEFAULT_STRUCTURES)).toEqual(["proteins", "fruits", "drinks"]); // fats and supplements are optional in both structures
    expect(emptyCategoryMessage("proteins")).toBe("Aucun aliment connu en protéines : ajoute-en au stock, avec sa fiche (catégorie et calories).");
    expect(emptyCategories([], { breakfast: [{ category: "fruits", min: 0, max: 1, share: 100 }], meal: [{ category: "fruits", min: 0, max: 1, share: 100 }] })).toEqual([]);
  });
});
