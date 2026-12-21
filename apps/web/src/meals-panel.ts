import { CATEGORY_LABELS, type StoredMeal } from "@diet/shared";
import { deleteMeal, getMeals, likeMeal } from "./api";
import { el } from "./dom";
import { iconButton, setIconButton } from "./icons";
import { mountSuggestPanel } from "./suggest-panel";
import { copyButtons, errorText, qty, SLOT_FR } from "./shared-ui";

/**
 * The Repas tab: the proposal of the moment, then the recipes the person liked (generated meals kept with their
 * quantities and points), then the history (the older recipes, no longer proposed).
 */
export function mountMealsPanel(root: HTMLElement) {
  const suggestBox = el("div");
  let meals: StoredMeal[] = [];

  const message = el("p", { class: "status bad", role: "alert" });
  const likedList = el("div");
  const history = el("div");
  const copy = el("div");

  const run = async (action: () => Promise<{ meals: StoredMeal[] }>) => {
    try {
      meals = (await action()).meals;
      message.textContent = "";
    } catch (e) {
      message.textContent = errorText(e);
    }
    render();
  };

  /** Two steps: a deleted recipe is gone for good. */
  const deleteButton = (m: StoredMeal) => {
    const remove = iconButton("trash", `Supprimer ${m.name}`, { cls: "ghost bad" });
    let armed: number | undefined;
    remove.onclick = () => {
      if (armed === undefined) {
        setIconButton(remove, "trash", "Confirmer la suppression", "Confirmer");
        armed = window.setTimeout(() => {
          setIconButton(remove, "trash", `Supprimer ${m.name}`);
          armed = undefined;
        }, 4000);
        return;
      }
      clearTimeout(armed);
      void run(() => deleteMeal(m.id));
    };
    return remove;
  };

  const likedCard = (m: StoredMeal) => {
    const like = el("button", { type: "button", class: "like" + (m.liked ? " on" : "") }, m.liked ? "♥" : "♡");
    like.title = m.liked ? "Proposé quand ton stock le permet (clique pour retirer)" : "Retiré des propositions (clique pour remettre)";
    like.setAttribute("aria-label", m.liked ? `Retirer « j'aime » de ${m.name}` : `J'aime ${m.name}`);
    like.setAttribute("aria-pressed", String(m.liked));
    like.onclick = () => void run(() => likeMeal(m.id, !m.liked));
    return el(
      "section",
      { class: "meal" },
      el("div", { class: "meal-head" }, el("h4", {}, m.name), like),
      el("p", { class: "slots" }, m.slots.map((s) => SLOT_FR[s]).join(" · ")),
      el("ul", {}, ...m.ingredients.map((i) => el("li", {}, `${qty(i)} ${i.name}`))),
      el("p", { class: "actions" }, deleteButton(m)),
    );
  };

  const render = () => {
    const liked = meals.filter((m) => m.origin === "liked");
    const old = meals.filter((m) => m.origin === "legacy");
    likedList.replaceChildren(
      el("h2", {}, `Mes recettes aimées (${liked.length})`),
      liked.length
        ? el("div", { class: "meals" }, ...liked.map(likedCard))
        : el("p", { class: "note" }, "Aucune pour l'instant. Quand une proposition te plaît, clique sur « ♡ J'aime » : elle est gardée avec ses quantités et ses points, et proposée en premier quand ton stock le permet."),
    );
    history.replaceChildren(
      ...(old.length
        ? [
            el("h2", {}, `Historique : anciennes recettes (${old.length})`),
            el("p", { class: "note" }, "Elles ne sont plus proposées ; elles restent ici comme mémoire."),
            el("ul", {}, ...old.map((m) => el("li", {}, m.name, " ", deleteButton(m)))),
          ]
        : []),
    );
    copy.replaceChildren(...(old.length ? [copyButtons("meals", () => old)] : []));
  };

  root.append(el("h1", {}, "Repas"), suggestBox, message, likedList, history, copy);
  const refresh = () =>
    getMeals().then(
      (m) => {
        meals = m.meals;
        render();
      },
      (e) => (message.textContent = errorText(e)),
    );
  mountSuggestPanel(suggestBox, () => void refresh());
  void refresh();
}
