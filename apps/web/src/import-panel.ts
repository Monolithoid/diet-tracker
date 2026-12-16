import {
  formatIssue,
  parseAll,
  toJson,
  toMarkdown,
  type ImportDoc,
  type Ingredient,
  type ParseResult,
  type Slot,
} from "@diet/shared";
import { el } from "./dom";

const UNIT_FR = { g: "g", ml: "ml", piece: "pièce" } as const;
const SLOT_FR: Record<Slot, string> = { lunch: "midi", dinner: "soir" };
const KIND_FR = { meals: "Repas", stock: "Stock" } as const;
const SOURCE_FR = { json: "JSON", markdown: "Markdown" } as const;

const qty = (i: Ingredient) => `${i.quantity} ${UNIT_FR[i.unit]}`;

function preview(doc: ImportDoc): HTMLElement {
  if (doc.kind === "stock") {
    const rows = doc.doc.items.map((i) => el("tr", {}, el("td", {}, i.name), el("td", {}, qty(i))));
    return el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Article"), el("th", {}, "Quantité"))), el("tbody", {}, ...rows));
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

async function copy(text: string, button: HTMLButtonElement) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copié";
  } catch {
    button.textContent = "Copie impossible";
  }
  setTimeout(() => (button.textContent = label), 1500);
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
  const n = kind === "meals" ? r.value.doc.meals.length : r.value.doc.items.length;
  out.append(el("p", { class: "status ok" }, `${label}${KIND_FR[kind]} reconnus (${SOURCE_FR[r.source]}) : ${n} ${kind === "meals" ? "repas" : "article(s)"}.`));
  if (r.extracted) out.append(el("p", { class: "note" }, "Le document a été extrait du texte collé (bloc de code)."));
  out.append(preview(r.value));
  const json = el("button", { type: "button" }, "Copier en JSON");
  const md = el("button", { type: "button" }, "Copier en Markdown");
  json.onclick = () => void copy(toJson(doc), json);
  md.onclick = () => void copy(toMarkdown(doc), md);
  out.append(el("p", { class: "actions" }, json, md), el("p", { class: "note" }, "Aperçu seulement : l'enregistrement viendra avec les comptes."));
}

export function mountImportPanel(root: HTMLElement) {
  const input = el("textarea", { rows: 12, spellcheck: false, placeholder: "Colle ici des repas ou un stock, en JSON ou en Markdown…", ariaLabel: "Texte à importer" });
  const out = el("div", { class: "result", ariaLive: "polite" });
  let timer: number | undefined;
  const run = () => {
    if (!input.value.trim()) { out.replaceChildren(); return; }
    const all = parseAll(input.value);
    out.replaceChildren();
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
      "Colle le texte préparé par ton assistant IA : repas ou stock, JSON ou Markdown, le site reconnaît tout seul. ",
      el("a", { href: "/format" }, "Voir le format et le texte à donner à l'IA"),
      ".",
    ),
    input,
    out,
  );
}
