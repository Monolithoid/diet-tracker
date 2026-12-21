import { emptyCategories, emptyCategoryMessage, formatIssue, missingSheets, missingSheetsPrompt, parseStock, type AnyStockDoc, type SettingsResponse, type StoredStockItem } from "@diet/shared";
import { ApiError, getSettings, getStock, importStock } from "./api";
import { el } from "./dom";
import { copy, errorText, UNIT_FR } from "./shared-ui";

/** "Fiches manquantes": the foods of the stock the composer cannot use yet, and a text to get their sheets from one's own AI. */
export function mountSheetsPanel(root: HTMLElement) {
  const body = el("div");
  let items: StoredStockItem[] = [];
  let settings: SettingsResponse | null = null;

  const render = () => {
    const missing = missingSheets(items);
    const warnings = settings ? emptyCategories(items, settings.structures).map(emptyCategoryMessage) : [];
    const parts: (Node | null)[] = [];
    if (warnings.length) parts.push(el("ul", { class: "issues" }, ...warnings.map((w) => el("li", {}, w))));
    if (!missing.length) {
      parts.push(el("p", { class: "status ok" }, items.length ? "Tous les articles de ton stock ont une fiche." : "Ton stock est vide : rien à compléter."));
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
        out.append(el("p", { class: "status bad" }, `${r.issues.length} problème(s) : rien n'est enregistré.`), el("ul", { class: "issues" }, ...r.issues.map((i) => el("li", {}, formatIssue(i)))));
        return;
      }
      const doc: AnyStockDoc = r.value;
      const save = el("button", { type: "button" }, `Enregistrer ${doc.items.length} fiche(s)`);
      save.onclick = async () => {
        save.disabled = true;
        try {
          const res = await importStock(doc, "sheets");
          items = res.items;
          const skipped = res.skipped.length ? [el("ul", { class: "issues" }, ...res.skipped.map((s) => el("li", {}, `« ${s.name} » ignoré : ${s.reason}`)))] : [];
          await reload();
          body.prepend(el("p", { class: "status ok" }, `${res.updated} fiche(s) enregistrée(s)${res.skipped.length ? `, ${res.skipped.length} ignorée(s)` : ""}. Les quantités du stock n'ont pas changé.`), ...skipped);
        } catch (e) {
          save.disabled = false;
          const lines = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]) : [];
          out.append(el("p", { class: "status bad" }, lines.length ? "Le serveur a refusé ce document :" : errorText(e)), ...(lines.length ? [el("ul", { class: "issues" }, ...lines.map((l) => el("li", {}, l)))] : []));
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
      el("p", {}, `${missing.length} article(s) sans fiche : le site ne les utilise ni pour composer des repas ni pour les courses.`),
      table,
      el("h2", {}, "1. Demande les fiches à ton IA"),
      el("p", { class: "note" }, "Ce texte contient tes aliments et le format de réponse attendu. Colle-le dans ton assistant IA (celui que tu utilises déjà : il reste chez toi)."),
      el("p", { class: "actions" }, copyBtn),
      el("h2", {}, "2. Colle sa réponse"),
      input,
      out,
    );
    body.replaceChildren(...parts.filter((p): p is Node => p !== null));
  };

  const reload = async () => {
    try {
      [items, settings] = [(await getStock()).items, await getSettings()];
      render();
    } catch (e) {
      body.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
    }
  };

  root.append(el("h1", {}, "Fiches manquantes"), el("p", { class: "note" }, "Chaque aliment a besoin d'une fiche (catégorie, calories, portion d'un repas), donnée une seule fois."), body);
  void reload();
}
