import { MEALS_FORMAT, type Missing, STOCK_FORMAT, STOCK2_FORMAT, type StockItem2, toJson, toMarkdown, type Ingredient, type StoredMeal, type StoredStockItem } from "@diet/shared";
import { ApiError } from "./api";
import { el } from "./dom";

export const UNIT_FR = { g: "g", ml: "ml", piece: "pièce" } as const;
export const SLOT_FR = { breakfast: "petit-déjeuner", lunch: "midi", dinner: "soir" } as const;
export const qty = (i: Pick<Ingredient, "quantity" | "unit">) => `${i.quantity} ${UNIT_FR[i.unit]}`;

const ERRORS: Record<string, string> = {
  unit_conflict: "Cet article est déjà au stock avec une autre unité (pas de conversion entre g, ml et pièce).",
  quantity_too_large: "Le total dépasserait 100000 : quantité refusée.",
  too_many_entries: "Trop d'entrées : réduis le plan ou la liste.",
  name_taken: "Un autre repas porte déjà ce nom.",
  out_of_range: "Ce repas est en dehors des repas à planifier : élargis la période.",
  no_range: "Choisis d'abord le premier et le dernier repas.",
  entry_done: "Ce repas est déjà fait : il ne change plus.",
  entry_not_found: "Cette ligne du plan n'existe plus.",
  too_many_meals: "Trop de repas : 500 au plus.",
  too_many_items: "Trop d'articles : 1000 au plus.",
  invalid_request: "Valeur invalide.",
  meal_not_found: "Ce repas n'existe plus.",
  item_not_found: "Cet article n'existe plus.",
  stale_proposal: "Ton stock a changé depuis cette proposition : demande-en une nouvelle.",
  recipe_frozen: "Cette recette garde ses quantités et ses points : elle ne se modifie pas.",
};

/** A short French message for a failed call. */
export const errorText = (e: unknown) => (e instanceof ApiError ? (ERRORS[e.code] ?? "Action refusée.") : "Erreur réseau : réessaie.");

/** Copies text, and tells the person on the button itself. */
export async function copy(text: string, button: HTMLButtonElement) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copié";
  } catch {
    button.textContent = "Copie impossible";
  }
  setTimeout(() => (button.textContent = label), 1500);
}

/** Stock as a document: `stock@2` when some line has a sheet or a date, else the plain `stock@1`. */
function stockDoc(items: StoredStockItem[]) {
  const clean = items.map(({ id: _id, ...line }) => line) as StockItem2[];
  const plain = clean.every((l) => Object.keys(l).every((k) => ["name", "quantity", "unit", "fresh"].includes(k)));
  return plain ? ({ format: STOCK_FORMAT, items: clean } as const) : ({ format: STOCK2_FORMAT, items: clean } as const);
}

/** "Copy as JSON / Markdown" buttons: what to give back to the AI assistant (used-up articles are left out: the format has no zero). */
export function copyButtons(what: "meals" | "stock", get: () => StoredMeal[] | StoredStockItem[]): HTMLElement {
  const doc = () =>
    what === "meals"
      ? ({ format: MEALS_FORMAT, meals: (get() as StoredMeal[]).map(({ name, slots, ingredients }) => ({ name, slots, ingredients })) } as const)
      : stockDoc((get() as StoredStockItem[]).filter((i) => i.quantity > 0));
  const label = what === "meals" ? "mes repas" : "mon stock";
  const json = el("button", { type: "button", class: "ghost" }, `Copier ${label} en JSON`);
  const md = el("button", { type: "button", class: "ghost" }, `Copier ${label} en Markdown`);
  json.onclick = () => void copy(toJson(doc()), json);
  md.onclick = () => void copy(toMarkdown(doc()), md);
  return el("p", { class: "actions" }, json, md);
}

/** "il manque 30 g", "pas au stock"…: information only, never a ban. */
export function lackText(m: Missing): string {
  if (m.kind === "absent") return "pas au stock";
  if (m.kind === "unit") return `au stock en ${UNIT_FR[m.stockUnit ?? m.unit]}, pas en ${UNIT_FR[m.unit]}`;
  return `il manque ${m.quantity} ${UNIT_FR[m.unit]}`;
}

/** Today as YYYY-MM-DD in the browser's time zone, and the slot for the current hour. */
export function nowDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
