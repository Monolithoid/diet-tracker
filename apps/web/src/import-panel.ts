import { CATEGORY_LABELS, formatIssue, parseAll, toJson, toMarkdown, type ImportDoc, type ParseResult, type StockImportMode } from "@diet/shared";
import { ApiError, importMeals, importSettings, importStock, importStructures } from "./api";
import { el } from "./dom";
import { copy, errorText, qty, SLOT_FR } from "./shared-ui";

const KIND_FR = { meals: "Repas", stock: "Stock", structures: "Structures", settings: "Réglages" } as const;
const STRUCTURE_FR = { breakfast: "Petit-déjeuner", meal: "Déjeuner et dîner" } as const;
const BUDGET_FR = { breakfast: "Budget petit-déjeuner", lunch: "Budget déjeuner", dinner: "Budget dîner" } as const;
const SOURCE_FR = { json: "JSON", markdown: "Markdown" } as const;

function preview(doc: ImportDoc): HTMLElement {
  if (doc.kind === "stock") {
    const rows = doc.doc.items.map((i) => el("tr", {}, el("td", {}, i.name, i.fresh ? " (frais)" : null), el("td", {}, qty(i))));
    return el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Article"), el("th", {}, "Quantité"))), el("tbody", {}, ...rows));
  }
  if (doc.kind === "structures") {
    return el(
      "div",
      {},
      ...(["breakfast", "meal"] as const).flatMap((k) => {
        const rows = doc.doc.structures[k]?.map((e) => el("tr", {}, el("td", {}, CATEGORY_LABELS[e.category]), el("td", {}, `${e.min}-${e.max}`), el("td", {}, `${e.share} %`)));
        return rows ? [el("h3", {}, STRUCTURE_FR[k]), el("table", {}, el("thead", {}, el("tr", {}, ...["Catégorie", "Aliments", "Part du budget"].map((h) => el("th", {}, h)))), el("tbody", {}, ...rows))] : [];
      }),
    );
  }
  if (doc.kind === "settings") {
    const d = doc.doc;
    const rows: [string, string][] = [
      ...(["breakfast", "lunch", "dinner"] as const).flatMap((k): [string, string][] => (d.budgets?.[k] !== undefined ? [[BUDGET_FR[k], `${d.budgets[k]} points`]] : [])),
      ...(d.tolerance !== undefined ? ([["Tolérance", `${d.tolerance} %`]] as [string, string][]) : []),
      ...(d.foodsPerSplit !== undefined ? ([["Aliments par répartition", String(d.foodsPerSplit)]] as [string, string][]) : []),
    ];
    return el("table", {}, el("tbody", {}, ...rows.map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, v)))));
  }
  return el(
    "div",
    { class: "meals" },
    ...doc.doc.meals.map((m) =>
      el(
        "section",
        { class: "meal" },
        el("h3", {}, m.name),
        el("p", { class: "slots" }, m.slots.map((s) => SLOT_FR[s]).join(" · ")),
        el("ul", {}, ...m.ingredients.map((i) => el("li", {}, `${qty(i)} ${i.name}`))),
      ),
    ),
  );
}

/** Saving buttons for one valid document, and what happened. */
function saveBox(value: ImportDoc): HTMLElement {
  const box = el("div", { class: "save" });
  const result = el("div", { role: "status" });
  const setBusy = (busy: boolean) => box.querySelectorAll("button").forEach((b) => (b.disabled = busy));
  const fail = (e: unknown) => {
    setBusy(false);
    const lines = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]) : [];
    result.replaceChildren(el("p", { class: "status bad" }, lines.length ? "Le serveur a refusé ce document :" : errorText(e)), ...(lines.length ? [el("ul", { class: "issues" }, ...lines.map((l) => el("li", {}, l)))] : []));
  };
  const done = (summary: string, ...extra: (Node | string)[]) => {
    setBusy(true);
    result.replaceChildren(el("p", { class: "status ok" }, summary), ...extra.map((x) => (typeof x === "string" ? el("p", { class: "note" }, x) : x)));
  };

  if (value.kind === "meals") {
    const run = async (mode: StockImportMode) => {
      setBusy(true); // a second click must not import twice
      try {
        const r = await importMeals(value.doc, mode);
        const skipped = r.skipped.length ? [el("ul", { class: "issues" }, ...r.skipped.map((s) => el("li", {}, `« ${s.name} » ignoré : ${s.reason}`)))] : [];
        done(`${r.created} repas ajouté(s)${mode === "replace" ? `, ${r.removed} ancien(s) effacé(s)` : ""}${r.skipped.length ? `, ${r.skipped.length} ignoré(s)` : ""}.`, ...skipped, el("a", { href: "#meals" }, "Voir mes repas"));
      } catch (e) {
        fail(e);
      }
    };
    const add = el("button", { type: "button" }, "Ajouter à mes repas");
    const replace = el("button", { type: "button", class: "ghost" }, "Remplacer tous mes repas");
    const confirm = el("div", { class: "confirm" });
    add.onclick = () => void run("add");
    replace.onclick = () => {
      const yes = el("button", { type: "button", class: "danger" }, "Oui, remplacer");
      const no = el("button", { type: "button", class: "ghost" }, "Annuler");
      yes.onclick = () => void run("replace");
      no.onclick = () => confirm.replaceChildren();
      confirm.replaceChildren(el("p", {}, "Cela efface tous tes repas actuels (et donc le plan de la semaine) et les remplace par ce document. Ton historique « fait » est gardé."), yes, no);
    };
    box.append(el("p", { class: "actions" }, add, replace), confirm, el("p", { class: "note" }, "« Ajouter » garde tes repas : un repas du même nom est laissé tel quel. « Remplacer » repart de ce document."));
  } else if (value.kind === "structures" || value.kind === "settings") {
    const apply = el("button", { type: "button" }, value.kind === "structures" ? "Appliquer ces structures" : "Appliquer ces réglages");
    apply.onclick = async () => {
      setBusy(true);
      try {
        if (value.kind === "structures") await importStructures(value.doc);
        else await importSettings(value.doc);
        done("Enregistré.", el("a", { href: "#settings" }, "Voir mes réglages"));
      } catch (e) {
        fail(e);
      }
    };
    box.append(el("p", { class: "actions" }, apply), el("p", { class: "note" }, "Ce que le document donne remplace ce qui est enregistré ; ce qu'il ne donne pas reste comme avant."));
  } else {
    const run = async (mode: StockImportMode) => {
      setBusy(true); // a second click must not add everything twice
      try {
        const r = await importStock(value.doc, mode);
        const skipped = r.skipped.length ? [el("ul", { class: "issues" }, ...r.skipped.map((s) => el("li", {}, `« ${s.name} » ignoré : ${s.reason}`)))] : [];
        done(`${r.added} article(s) ajouté(s), ${r.updated} mis à jour${r.skipped.length ? `, ${r.skipped.length} ignoré(s)` : ""}.`, ...skipped, el("a", { href: "#stock" }, "Voir mon stock"));
      } catch (e) {
        fail(e);
      }
    };
    const add = el("button", { type: "button" }, "Ajouter à mon stock");
    const replace = el("button", { type: "button", class: "ghost" }, "Remplacer mon stock");
    const confirm = el("div", { class: "confirm" });
    add.onclick = () => void run("add");
    replace.onclick = () => {
      const yes = el("button", { type: "button", class: "danger" }, "Oui, remplacer");
      const no = el("button", { type: "button", class: "ghost" }, "Annuler");
      yes.onclick = () => void run("replace");
      no.onclick = () => confirm.replaceChildren();
      confirm.replaceChildren(el("p", {}, "Cela efface ton stock actuel (articles épuisés compris) et le remplace par ce document."), yes, no);
    };
    box.append(el("p", { class: "actions" }, add, replace), confirm, el("p", { class: "note" }, "« Ajouter » additionne les quantités ; « Remplacer » repart de ce document."));
  }
  box.append(result);
  return box;
}

function renderResult(out: HTMLElement, r: ParseResult<ImportDoc>, label = "") {
  if (!r.ok) {
    const where = r.source ? ` (${SOURCE_FR[r.source]})` : "";
    out.append(
      el("p", { class: "status bad" }, `${label}${r.issues.length} problème(s)${where} : rien n'est importé.`),
      el("ul", { class: "issues" }, ...r.issues.map((i) => el("li", {}, formatIssue(i)))),
    );
    return;
  }
  const { kind, doc } = r.value;
  const count =
    r.value.kind === "meals" ? `${r.value.doc.meals.length} repas` : r.value.kind === "stock" ? `${r.value.doc.items.length} article(s)` : r.value.kind === "structures" ? `${Object.keys(r.value.doc.structures).length} structure(s)` : "réglages à appliquer";
  out.append(el("p", { class: "status ok" }, `${label}${KIND_FR[kind]} reconnus (${SOURCE_FR[r.source]}) : ${count}.`));
  if (r.extracted) out.append(el("p", { class: "note" }, "Le document a été extrait du texte collé (bloc de code)."));
  out.append(preview(r.value), saveBox(r.value));
  const json = el("button", { type: "button", class: "ghost" }, "Copier en JSON");
  const md = el("button", { type: "button", class: "ghost" }, "Copier en Markdown");
  json.onclick = () => void copy(toJson(doc), json);
  md.onclick = () => void copy(toMarkdown(doc), md);
  out.append(el("p", { class: "actions" }, json, md));
}

export function mountImportPanel(root: HTMLElement) {
  const input = el("textarea", { rows: 12, spellcheck: false, placeholder: "Colle ici des repas, un stock, des structures ou des réglages, en JSON ou en Markdown…", ariaLabel: "Texte à importer" });
  const out = el("div", { class: "result", ariaLive: "polite" });
  let timer: number | undefined;
  const run = () => {
    out.replaceChildren();
    if (!input.value.trim()) return;
    const all = parseAll(input.value);
    all.forEach((r, i) => renderResult(out, r, all.length > 1 ? `Document ${i + 1} : ` : ""));
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(run, 200);
  });
  root.append(
    el("h1", {}, "Importer"),
    el(
      "p",
      {},
      "Colle le texte préparé par ton assistant IA : repas, stock, structures ou réglages, JSON ou Markdown, le site reconnaît tout seul. ",
      el("a", { href: "/format" }, "Voir le format et le texte à donner à l'IA"),
      ".",
    ),
    input,
    out,
  );
}
