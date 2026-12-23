import { emptyCategories, emptyCategoryMessage, formatIssue, missingSheets, missingSheetsPrompt, parseStock, type AnyStockDoc, type SettingsResponse, type StoredStockItem } from "@diet/shared";
import { ApiError, getSettings, importStock } from "./api";
import { el, rows } from "./dom";
import { copy, errorText, UNIT_FR } from "./shared-ui";

/**
 * "Fiches manquantes", at the top of the stock page and only when needed: the foods the composer cannot use yet, a text
 * to get their sheets from one's own AI, and the categories with no food at all. `update` follows the stock; the block
 * is only rebuilt when what it says changes, so a pasted answer is not lost. `onSaved` gets the stock after a save.
 */
export function mountSheetsBlock(root: HTMLElement, onSaved: (items: StoredStockItem[]) => void) {
  const done = el("div", { role: "status" });
  const body = el("div");
  let items: StoredStockItem[] = [];
  let settings: SettingsResponse | null = null;
  let shown = "";

  const render = () => {
    const missing = missingSheets(items);
    const warnings = settings && items.length ? emptyCategories(items, settings.structures).map(emptyCategoryMessage) : [];
    const state = JSON.stringify([missing.map((i) => [i.name, i.quantity, i.unit]), warnings]);
    if (state === shown) return;
    shown = state;
    const parts: (Node | null)[] = [];
    if (warnings.length) parts.push(rows(warnings.map((w) => [w]), "issues"));
    if (!missing.length) {
      body.replaceChildren(...parts.filter((p): p is Node => p !== null));
      return;
    }

    const table = el(
      "div",
      { class: "table-wrap" },
      el("table", {}, el("thead", {}, el("tr", {}, ...["Article", "Quantité"].map((h) => el("th", {}, h)))), el("tbody", {}, ...missing.map((i) => el("tr", {}, el("td", {}, i.name), el("td", {}, `${i.quantity} ${UNIT_FR[i.unit]}`))))),
    );
    const prompt = missingSheetsPrompt(items, `${location.origin}/format.md`);
    const copyBtn = el("button", { type: "button" }, "Copier le texte pour mon IA");
    copyBtn.onclick = () => void copy(prompt, copyBtn);
    const input = el("textarea", { rows: 10, spellcheck: false, placeholder: "Colle ici la réponse de ton IA (un document # Stock)…", ariaLabel: "Réponse de l'IA" });
    const out = el("div", { class: "result", ariaLive: "polite" });

    const check = () => {
      out.replaceChildren();
      if (!input.value.trim()) return;
      const r = parseStock(input.value);
      if (!r.ok) {
        out.append(el("p", { class: "status bad" }, `${r.issues.length} problème(s) : rien n'est enregistré.`), rows(r.issues.map((i) => [formatIssue(i)]), "issues"));
        return;
      }
      const doc: AnyStockDoc = r.value;
      const save = el("button", { type: "button" }, `Enregistrer ${doc.items.length} fiche(s)`);
      save.onclick = async () => {
        save.disabled = true;
        try {
          const res = await importStock(doc, "sheets");
          done.replaceChildren(
            el("p", { class: "status ok" }, `${res.updated} fiche(s) enregistrée(s)${res.skipped.length ? `, ${res.skipped.length} ignorée(s)` : ""}. Les quantités du stock n'ont pas changé.`),
            ...(res.skipped.length ? [rows(res.skipped.map((s) => [`« ${s.name} » ignoré`, s.reason]), "issues")] : []),
          );
          shown = ""; // a fresh form, even if the same foods still lack a sheet
          onSaved(res.items);
        } catch (e) {
          save.disabled = false;
          const lines = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]) : [];
          out.append(el("p", { class: "status bad" }, lines.length ? "Le serveur a refusé ce document :" : errorText(e)), ...(lines.length ? [rows(lines.map((l) => [l]), "issues")] : []));
        }
      };
      out.append(el("p", { class: "status ok" }, `${doc.items.length} ligne(s) reconnue(s).`), el("p", { class: "actions" }, save), el("p", { class: "note" }, "Seules les fiches sont enregistrées : tes quantités, dates et conservation ne changent pas."));
    };
    let timer: number | undefined;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = window.setTimeout(check, 200);
    });

    parts.push(
      el("h2", {}, "Fiches manquantes"),
      el("p", {}, `${missing.length} article(s) sans fiche : le site ne les utilise ni pour composer des repas ni pour les courses.`),
      table,
      el("h3", {}, "1. Demande les fiches à ton IA"),
      el("p", { class: "note" }, "Ce texte contient tes aliments et le format de réponse attendu. Colle-le dans ton assistant IA (celui que tu utilises déjà : il reste chez toi)."),
      el("p", { class: "actions" }, copyBtn),
      el("h3", {}, "2. Colle sa réponse"),
      input,
      out,
    );
    body.replaceChildren(...parts.filter((p): p is Node => p !== null));
  };

  root.append(done, body);
  void getSettings().then(
    (r) => {
      settings = r;
      render();
    },
    () => {}, // without the settings, only the category warnings are missing
  );
  return {
    update(next: StoredStockItem[]) {
      items = next;
      render();
    },
  };
}
