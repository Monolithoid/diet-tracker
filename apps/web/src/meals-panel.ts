import { missingFor, SLOTS, type Slot, type StoredMeal, type StoredStockItem } from "@diet/shared";
import { deleteMeal, getMeals, getStock } from "./api";
import { el } from "./dom";
import { mountSuggestPanel } from "./suggest-panel";
import { copyButtons, errorText, lackText, qty, SLOT_FR } from "./shared-ui";

const SLOT_TITLE: Record<Slot, string> = { breakfast: "Petit-déjeuner", lunch: "Midi", dinner: "Soir" };
const WHEN: Record<Slot, string> = { breakfast: "ce matin", lunch: "ce midi", dinner: "ce soir" };

export function mountMealsPanel(root: HTMLElement) {
  const suggestBox = el("div");
  let suggest: ReturnType<typeof mountSuggestPanel>;
  let meals: StoredMeal[] = [];
  let stock: StoredStockItem[] = [];

  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div");
  const copy = el("div");

  const mealCard = (m: StoredMeal, slot: Slot) => {
    const choose = el("button", { type: "button" }, `Choisir pour ${WHEN[slot]}`);
    choose.onclick = () => {
      suggest.show(m.id, slot);
      suggestBox.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    // Two steps: a deleted meal is gone for good, from every period.
    const remove = el("button", { type: "button", class: "ghost" }, "Supprimer");
    remove.title = "Supprime ce repas de toutes les périodes";
    let armed: number | undefined;
    remove.onclick = async () => {
      if (armed === undefined) {
        remove.textContent = "Confirmer la suppression";
        armed = window.setTimeout(() => {
          remove.textContent = "Supprimer";
          armed = undefined;
        }, 4000);
        return;
      }
      clearTimeout(armed);
      try {
        meals = (await deleteMeal(m.id)).meals;
        message.textContent = "";
      } catch (e) {
        message.textContent = errorText(e);
      }
      render();
    };
    return el(
      "section",
      { class: "meal" },
      el("h4", {}, m.name),
      m.slots.length > 1 ? el("p", { class: "slots" }, "Aussi : " + m.slots.filter((s) => s !== slot).map((s) => SLOT_FR[s]).join(" · ")) : null,
      el("ul", {}, ...m.ingredients.map((i) => {
        const lack = missingFor({ ingredients: [i] }, stock)[0];
        return el("li", { class: lack ? "lack" : "" }, `${qty(i)} ${i.name}`, lack ? ` (${lackText(lack)})` : null);
      })),
      el("p", { class: "actions" }, choose, remove),
    );
  };

  const render = () => {
    if (!meals.length) {
      list.replaceChildren(el("p", { class: "note" }, "Aucun repas pour l'instant. Importe-les depuis l'onglet ", el("a", { href: "#import" }, "Importer"), " : ton assistant IA peut les préparer (voir le ", el("a", { href: "/format" }, "format"), ")."));
      copy.replaceChildren();
      return;
    }
    // A meal that suits several periods is listed under each of them.
    list.replaceChildren(
      ...SLOTS.flatMap((slot) => {
        const group = meals.filter((m) => m.slots.includes(slot));
        if (!group.length) return [];
        return [el("h3", { class: "period" }, `${SLOT_TITLE[slot]} (${group.length})`), el("div", { class: "meals" }, ...group.map((m) => mealCard(m, slot)))];
      }),
    );
    copy.replaceChildren(copyButtons("meals", () => meals));
  };

  const listTitle = el("h2", {}, "Tous mes repas");
  root.append(el("h1", {}, "Repas"), suggestBox, listTitle, el("p", { class: "note" }, "Tes repas, rangés par période. « Choisir » les met dans la proposition du haut. En rouge : ce qui manque au stock (information seulement, rien n'est interdit)."), message, list, copy);
  const refresh = () =>
    Promise.all([getMeals(), getStock()]).then(
      ([m, st]) => {
        meals = m.meals;
        stock = st.items;
        render();
      },
      (e) => (message.textContent = errorText(e)),
    );
  suggest = mountSuggestPanel(suggestBox, () => void refresh());
  void refresh();
}
