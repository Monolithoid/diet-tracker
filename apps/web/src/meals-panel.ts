import { formatIssue, MEALS_FORMAT, missingFor, parseMeals, slotForHour, SLOTS, toMarkdown, type MealsDoc, type Slot, type StoredMeal, type StoredStockItem } from "@diet/shared";
import { ApiError, deleteMeal, getMeals, getStock, likeMeal, updateMeal } from "./api";
import { el } from "./dom";
import { iconButton, setIconButton } from "./icons";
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

  /** The card being edited: a meal can be listed under several periods, only the clicked one opens. */
  let editing: string | null = null;

  const toggleLike = async (m: StoredMeal) => {
    try {
      meals = (await likeMeal(m.id, !m.liked)).meals;
      message.textContent = "";
    } catch (e) {
      message.textContent = errorText(e);
    }
    render();
  };

  /** Edit one meal as Markdown, like the import: type, see the problems, save. */
  const editor = (m: StoredMeal, key: string) => {
    const md = toMarkdown({ format: MEALS_FORMAT, meals: [{ name: m.name, slots: m.slots, ingredients: m.ingredients }] });
    const area = el("textarea", { rows: Math.min(18, md.split("\n").length + 1), spellcheck: false, ariaLabel: `Modifier ${m.name}` });
    area.value = md;
    const out = el("div", { ariaLive: "polite" });
    const save = el("button", { type: "button" }, "Enregistrer");
    const cancel = el("button", { type: "button", class: "ghost" }, "Annuler");
    let doc: MealsDoc | null = null;
    const check = () => {
      doc = null;
      out.replaceChildren();
      // The `# Repas` title line is only there to tell the site what the text is: add it back if it was erased
      // (and take it out of the line numbers of the problems).
      const text = area.value;
      const added = !/^\s*(#\s+repas\b|[{[`])/i.test(text);
      const r = parseMeals(added ? `# Repas\n${text}` : text);
      const shift = (line: string) => (added ? line.replace(/ligne (\d+)/, (_, n: string) => `ligne ${Math.max(1, Number(n) - 1)}`) : line);
      if (!r.ok) out.append(el("p", { class: "status bad" }, `${r.issues.length} problème(s) : rien n'est enregistré.`), el("ul", { class: "issues" }, ...r.issues.map((i) => el("li", {}, shift(formatIssue(i))))));
      else if (r.value.meals.length !== 1) out.append(el("p", { class: "status bad" }, "Un seul repas à la fois ici : garde un seul titre « ## Nom du repas »."));
      else doc = r.value;
      save.disabled = doc === null;
    };
    area.addEventListener("input", check);
    cancel.onclick = () => {
      editing = null;
      render();
    };
    save.onclick = async () => {
      if (!doc) return;
      save.disabled = true; // one click, one save
      try {
        meals = (await updateMeal(m.id, doc)).meals;
        editing = null;
        message.textContent = "";
        render();
      } catch (e) {
        const lines = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]) : [];
        out.replaceChildren(el("p", { class: "status bad" }, lines.length ? "Le serveur a refusé ce texte :" : errorText(e)), ...(lines.length ? [el("ul", { class: "issues" }, ...lines.map((l) => el("li", {}, l)))] : []));
        save.disabled = false;
      }
    };
    check();
    return el("section", { class: "meal editing", id: `meal-${key}` }, el("h4", {}, "Modifier le repas"), el("p", { class: "note" }, "Change le nom, les moments ou les ingrédients. Le plan, le « j'aime » et l'historique du repas sont gardés."), area, out, el("p", { class: "actions" }, save, cancel));
  };

  const mealCard = (m: StoredMeal, slot: Slot) => {
    const key = `${m.id}-${slot}`;
    if (editing === key) return editor(m, key);
    const choose = iconButton("play", `Choisir pour ${WHEN[slot]}`);
    choose.onclick = () => {
      suggest.show(m.id, slot);
      suggestBox.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const edit = iconButton("gear", "Modifier", { cls: "ghost" });
    edit.onclick = () => {
      editing = key;
      render();
    };
    const like = el("button", { type: "button", class: "like" + (m.liked ? " on" : "") }, m.liked ? "♥" : "♡");
    like.title = m.liked ? "Tu l'aimes bien : proposé en premier à égalité (clique pour retirer)" : "J'aime bien : proposé en premier à égalité";
    like.setAttribute("aria-label", m.liked ? `Retirer « j'aime » de ${m.name}` : `J'aime bien ${m.name}`);
    like.setAttribute("aria-pressed", String(m.liked));
    like.onclick = () => void toggleLike(m);
    // Two steps: a deleted meal is gone for good, from every period.
    const remove = iconButton("trash", "Supprimer ce repas de toutes les périodes", { cls: "ghost bad" });
    let armed: number | undefined;
    remove.onclick = async () => {
      if (armed === undefined) {
        setIconButton(remove, "trash", "Confirmer la suppression", "Confirmer");
        armed = window.setTimeout(() => {
          setIconButton(remove, "trash", "Supprimer ce repas de toutes les périodes");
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
      el("div", { class: "meal-head" }, el("h4", {}, m.name), like),
      m.slots.length > 1 ? el("p", { class: "slots" }, "Aussi : " + m.slots.filter((s) => s !== slot).map((s) => SLOT_FR[s]).join(" · ")) : null,
      el("ul", {}, ...m.ingredients.map((i) => {
        const lack = missingFor({ ingredients: [i] }, stock)[0];
        return el("li", { class: lack ? "lack" : "" }, `${qty(i)} ${i.name}`, lack ? ` (${lackText(lack)})` : null);
      })),
      el("p", { class: "actions" }, choose, edit, remove),
    );
  };

  /** One row per period, the current one first; each row slides sideways. */
  const periodRow = (slot: Slot, group: StoredMeal[], current: boolean) => {
    const scroller = el("div", { class: "meals-row", tabIndex: 0, ariaLabel: `Repas : ${SLOT_TITLE[slot]}` }, ...group.map((m) => mealCard(m, slot)));
    const slide = (dir: number) => scroller.scrollBy({ left: dir * scroller.clientWidth * 0.8, behavior: "smooth" });
    const left = el("button", { type: "button", class: "ghost slide" }, "‹");
    const right = el("button", { type: "button", class: "ghost slide" }, "›");
    left.setAttribute("aria-label", `${SLOT_TITLE[slot]} : défiler vers la gauche`);
    right.setAttribute("aria-label", `${SLOT_TITLE[slot]} : défiler vers la droite`);
    left.onclick = () => slide(-1);
    right.onclick = () => slide(1);
    return el(
      "section",
      { class: "period-block" },
      el("div", { class: "period-head" }, el("h3", { class: "period" }, `${SLOT_TITLE[slot]} (${group.length})${current ? " · en cours" : ""}`), el("span", { class: "slides" }, left, right)),
      scroller,
    );
  };

  const render = () => {
    if (!meals.length) {
      list.replaceChildren(el("p", { class: "note" }, "Aucun repas pour l'instant. Importe-les depuis l'onglet ", el("a", { href: "#import" }, "Importer"), " : ton assistant IA peut les préparer (voir le ", el("a", { href: "/format" }, "format"), ")."));
      copy.replaceChildren();
      return;
    }
    // The period of the moment first; a meal that suits several periods is listed under each of them.
    const now = slotForHour(new Date().getHours());
    const order = [now, ...SLOTS.filter((s) => s !== now)];
    list.replaceChildren(
      ...order.flatMap((slot) => {
        const group = meals.filter((m) => m.slots.includes(slot));
        return group.length ? [periodRow(slot, group, slot === now)] : [];
      }),
    );
    copy.replaceChildren(copyButtons("meals", () => meals));
  };

  const listTitle = el("h2", {}, "Tous mes repas");
  root.append(el("h1", {}, "Repas"), suggestBox, listTitle, el("p", { class: "note" }, "La période en cours est en haut ; fais glisser chaque ligne sur le côté. ▶ met un repas dans la proposition du haut, l'engrenage le corrige en Markdown, ♡ dit « j'aime bien ». En rouge : ce qui manque au stock (information seulement, rien n'est interdit)."), message, list, copy);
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
