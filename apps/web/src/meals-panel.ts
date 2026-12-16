import { missingFor, type StoredMeal, type StoredStockItem } from "@diet/shared";
import { deleteMeal, getMeals, getStock } from "./api";
import { el } from "./dom";
import { mountSuggestPanel } from "./suggest-panel";
import { copyButtons, errorText, lackText, qty, SLOT_FR } from "./shared-ui";

export function mountMealsPanel(root: HTMLElement) {
  let meals: StoredMeal[] = [];
  let stock: StoredStockItem[] = [];

  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div");
  const copy = el("div");

  const render = () => {
    if (!meals.length) {
      list.replaceChildren(el("p", { class: "note" }, "Aucun repas pour l'instant. Importe-les depuis l'onglet ", el("a", { href: "#import" }, "Importer"), " : ton assistant IA peut les préparer (voir le ", el("a", { href: "/format" }, "format"), ")."));
      copy.replaceChildren();
      return;
    }
    list.replaceChildren(
      el(
        "div",
        { class: "meals" },
        ...meals.map((m) => {
          // Two steps: a deleted meal is gone for good.
          const remove = el("button", { type: "button", class: "ghost" }, "Supprimer");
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
            el("h3", {}, m.name),
            el("p", { class: "slots" }, m.slots.map((s) => SLOT_FR[s]).join(" · ")),
            el(
              "ul",
              {},
              ...m.ingredients.map((i) => {
                const lack = missingFor({ ingredients: [i] }, stock)[0];
                return el("li", { class: lack ? "lack" : "" }, `${qty(i)} ${i.name}`, lack ? ` (${lackText(lack)})` : null);
              }),
            ),
            remove,
          );
        }),
      ),
    );
    copy.replaceChildren(copyButtons("meals", () => meals));
  };

  const suggestBox = el("div");
  const listTitle = el("h2", {}, "Tous mes repas");
  root.append(el("h1", {}, "Repas"), suggestBox, listTitle, el("p", { class: "note" }, "Tes repas enregistrés. En rouge : ce qui manque au stock (information seulement, rien n'est interdit)."), message, list, copy);
  const refresh = () =>
    Promise.all([getMeals(), getStock()]).then(
      ([m, st]) => {
        meals = m.meals;
        stock = st.items;
        render();
      },
      (e) => (message.textContent = errorText(e)),
    );
  mountSuggestPanel(suggestBox, () => void refresh());
  void refresh();
}
