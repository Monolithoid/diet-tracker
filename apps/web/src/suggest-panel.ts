import { CATEGORY_LABELS, KCAL_PER_POINT, SLOTS, dinnerBudget, slotForHour, type EatenMeal, type Missing, type Proposal, type ProposalsResponse, type Slot } from "@diet/shared";
import { doneComposed, getProposals, likeComposed, markDone, replaceIngredient, replacementOptions, setExpenditure } from "./api";
import { el } from "./dom";
import { iconButton } from "./icons";
import { errorText, lackText, nowDay, qty, SLOT_FR } from "./shared-ui";

const WHEN: Record<Slot, string> = { breakfast: "ce matin", lunch: "ce midi", dinner: "ce soir" };
const pts = (n: number) => `${Math.round(n * 10) / 10} pt${n >= 2 ? "s" : ""}`;

/**
 * "Proposition du moment": a meal composed from the stock and the budget of points, best first; the recipes the person
 * liked and can make now come before. A shortage is shown and never blocks: "C'est fait" always works. `onChange` runs
 * after the stock or the recipes changed.
 */
export function mountSuggestPanel(root: HTMLElement, onChange: () => void) {
  let slot: Slot = slotForHour(new Date().getHours());
  let data: ProposalsResponse | null = null;
  let proposals: Proposal[] = [];
  let index = 0;
  let eaten: EatenMeal | null = null; // the meal just validated, with its quantities: shown as finished instead of a new proposal
  let liked = new Set<string>(); // composed meals liked in this view: the button turns into a mark
  let before = new Map<Proposal, Proposal>(); // a proposal made by a replacement -> the one it replaced (undo, one step at a time)
  const card = el("div", { class: "suggest" });
  const message = el("div", { role: "status" });

  // Answers can arrive out of order (slot switched, or "done" just before): only the latest request counts.
  let seq = 0;
  const load = async (keepOnError = false) => {
    const n = ++seq;
    try {
      const r = await getProposals(slot, nowDay());
      if (n !== seq) return;
      data = r;
      proposals = r.proposals;
      before = new Map();
      index = 0;
      eaten = r.eaten ?? null; // noted from another session (or this one): shown as done
      if (!keepOnError) message.replaceChildren();
    } catch (e) {
      if (n !== seq) return;
      if (!keepOnError) {
        data = null;
        proposals = [];
      }
      message.append(el("p", { class: "status bad" }, errorText(e)));
    }
    render();
  };

  const afterDone = (p: Proposal, missing: Missing[]) => {
    const name = p.name;
    eaten = { name, items: p.items.map(({ name: n, quantity, unit, points }) => ({ name: n, quantity, unit, points })) };
    message.replaceChildren(
      el("p", { class: "status ok" }, `« ${name} » est noté fait, le stock est mis à jour.`),
      ...(missing.length
        ? [el("p", { class: "note" }, "Le stock ne couvrait pas tout (rien n'est bloqué, pense à le corriger) :"), el("ul", { class: "lack-list" }, ...missing.map((m) => el("li", { class: "lack" }, `${qty(m)} ${m.name} (${lackText(m)})`)))]
        : []),
    );
    onChange();
    void load(true);
  };
  const picker = el("div", { class: "actions", role: "group", ariaLabel: "Moment du repas" });
  const pick = (s: Slot) => {
    if (s === slot) return;
    slot = s;
    eaten = null;
    message.replaceChildren();
    void load();
  };

  const emptyNote = (d: ProposalsResponse): HTMLElement => {
    const why = d.empty;
    if (why?.reason === "no_sheets") return el("p", { class: "note" }, "Aucun aliment de ton stock n'a de fiche (catégorie et calories). ", el("a", { href: "#sheets" }, "Compléter les fiches"), ".");
    if (why?.reason === "no_food")
      return el("p", { class: "note" }, `Il manque des aliments connus en ${(why.categories ?? []).map((c) => CATEGORY_LABELS[c]).join(", ")} : ajoute-en au stock avec leur fiche. `, el("a", { href: "#sheets" }, "Fiches"));
    return el("p", { class: "note" }, `Aucune combinaison équilibrée avec ton stock actuel (entre ${d.budget.min} et ${d.budget.max} points). Ajoute des aliments, ou ajuste ton budget dans `, el("a", { href: "#settings" }, "Réglages"), ".");
  };

  /** For every meal: the kcal the budgets come from. Average expenditure, deficit and its part per meal, the day's total, and this meal. */
  const kcalBox = (d: ProposalsResponse): HTMLElement | null => {
    const k = d.kcal;
    if (!k) return null;
    const row = (label: string, value: string) => [el("dt", {}, label), el("dd", {}, value)];
    return el(
      "dl",
      { class: "kcal" },
      ...(k.average === undefined ? [] : row("Dépense moyenne", `${k.average} kcal${k.custom ? ` (${k.expenditure} aujourd'hui)` : ""}`)),
      ...row("Déficit", `−${k.deficit} kcal, soit −${k.deficitPerMeal} kcal par repas`),
      ...row("Journée", `${k.total} kcal (${Math.round((k.total / KCAL_PER_POINT) * 10) / 10} pts)`),
      ...row("Ce repas", `${Math.round(d.budget.target * KCAL_PER_POINT)} kcal (${pts(d.budget.target)})`),
    );
  };

  /** Dinner only: what the day cost (the average, or what the person gave for today) and how the budget follows from it. */
  const energyBox = (d: ProposalsResponse): HTMLElement | null => {
    const e = d.energy;
    if (!e) return null;
    // The slider covers the usual range, widened so the current value and the average are always on it.
    const lo = Math.min(1500, e.expenditure, e.average);
    const hi = Math.max(4000, e.expenditure, e.average);
    const slider = el("input", { type: "range", min: String(lo), max: String(hi), step: "50", value: String(e.expenditure), ariaLabel: "Dépense calorique du jour en kcal" });
    const value = el("strong", {}, `${e.expenditure} kcal`);
    const sum = el("p", { class: "note", role: "status" });
    const explain = (kcal: number) => {
      value.textContent = `${kcal} kcal`;
      const left = dinnerBudget(kcal, e.deficit, e.eaten);
      sum.textContent = `${kcal === e.average ? `Moyenne ${e.average} kcal` : `${kcal} kcal (moyenne ${e.average})`} − déficit ${e.deficit} kcal − ${pts(e.eaten)} déjà au petit-déjeuner et au déjeuner = ${pts(left)} pour le dîner.`;
    };
    explain(e.expenditure);
    slider.oninput = () => explain(Number(slider.value)); // the sum follows the thumb; the meal is recomposed when it is released
    slider.onchange = () => void save(Number(slider.value));
    const save = async (kcal: number | null) => {
      try {
        await setExpenditure(nowDay(), kcal);
        await load(true);
      } catch (err) {
        message.replaceChildren(el("p", { class: "status bad" }, errorText(err)));
      }
    };
    const reset = e.custom ? el("button", { type: "button", class: "ghost" }, `Revenir à la moyenne (${e.average})`) : null;
    if (reset) reset.onclick = () => void save(null);
    return el(
      "section",
      { class: "energy" },
      el("div", { class: "energy-head" }, el("label", {}, "Dépense du jour"), value),
      slider,
      el("div", { class: "energy-scale" }, el("small", {}, String(lo)), el("small", {}, `moyenne ${e.average}`), el("small", {}, String(hi))),
      sum,
      reset ? el("p", { class: "actions" }, reset) : null,
    );
  };

  /** One ingredient: its quantity and points, and a way to swap it for another food of the same category. */
  const ingredientRow = (p: Proposal, i: Proposal["items"][number]) => {
    const row = el("li", {}, `${qty(i)} ${i.name} `, el("small", { class: "note" }, `${CATEGORY_LABELS[i.category]} · ${pts(i.points)}`));
    if (p.kind === "liked") return row; // a liked recipe keeps its quantities
    const swap = iconButton("die", `Remplacer ${i.name}`, { cls: "ghost" });
    const options = el("span", { class: "swap" });
    swap.onclick = async () => {
      // What the click was about: the answer is only used if the list is still the same one (slot, "done", other proposal).
      const [at, forSlot] = [seq, slot];
      swap.disabled = true;
      try {
        const { options: names } = await replacementOptions(forSlot, nowDay(), p, i.name);
        if (at !== seq || !proposals.includes(p)) return;
        if (!names.length) {
          options.replaceChildren(el("small", { class: "note" }, "Aucun autre aliment ne convient."));
          return;
        }
        const select = el("select", { ariaLabel: `Remplacer ${i.name} par` }, ...names.map((n) => el("option", { value: n }, n)));
        const go = el("button", { type: "button" }, "Remplacer");
        const cancel = el("button", { type: "button", class: "ghost" }, "Annuler");
        cancel.onclick = () => options.replaceChildren();
        go.onclick = async () => {
          go.disabled = true;
          try {
            const r = await replaceIngredient(forSlot, nowDay(), p, i.name, select.value);
            const where = proposals.indexOf(p);
            if (at !== seq || where < 0) return;
            if (r.proposal) {
              before.set(r.proposal, p);
              proposals[where] = r.proposal;
              render();
            } else options.replaceChildren(el("small", { class: "note" }, "Ce remplacement ne tient pas dans le budget."));
          } catch (e) {
            go.disabled = false;
            message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
          }
        };
        options.replaceChildren(select, go, cancel);
      } catch (e) {
        message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
      } finally {
        swap.disabled = false;
      }
    };
    row.append(swap, options);
    return row;
  };

  function render() {
    picker.replaceChildren(
      ...SLOTS.map((s) => {
        const b = el("button", { type: "button", class: s === slot ? "" : "ghost" }, SLOT_FR[s]);
        b.setAttribute("aria-pressed", String(s === slot));
        b.onclick = () => pick(s);
        return b;
      }),
    );
    const head = el("h2", {}, `Proposition pour ${WHEN[slot]}`);
    const p = proposals[index];
    if (eaten !== null) {
      const again = el("button", { type: "button", class: "ghost" }, "Proposer un autre repas");
      again.onclick = () => {
        eaten = null;
        message.replaceChildren();
        render();
      };
      card.replaceChildren(head, picker, el(
          "section",
          { class: "meal" },
          el("h3", {}, "Bon appétit !"),
          el("p", { class: "status ok" }, `« ${eaten.name} » est validé pour ${WHEN[slot]}.`),
          eaten.items.length ? el("ul", {}, ...eaten.items.map((i) => el("li", {}, `${qty(i)} ${i.name} `, el("small", { class: "note" }, pts(i.points))))) : null,
        ), el("p", { class: "actions" }, again));
      return;
    }
    if (!p) {
      card.replaceChildren(head, data ? emptyNote(data) : el("p", { class: "note" }, "Chargement…"), ...(data ? [kcalBox(data) ?? "", energyBox(data) ?? ""] : []), picker);
      return;
    }
    const done = iconButton("check", "C'est fait");
    done.onclick = async () => {
      done.disabled = true; // one click, one meal
      try {
        const r = p.kind === "liked" ? await markDone(p.mealId!, slot, nowDay()) : await doneComposed(slot, nowDay(), p);
        afterDone(p, r.missing);
      } catch (e) {
        done.disabled = false;
        message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
      }
    };
    const other = iconButton("next", "Autre proposition", { cls: "ghost" });
    other.disabled = proposals.length < 2;
    other.onclick = () => {
      index = (index + 1) % proposals.length;
      render();
    };
    const key = p.items.map((i) => `${i.name}:${i.quantity}`).join("|");
    const original = before.get(p);
    const undo = original
      ? (() => {
          const b = el("button", { type: "button", class: "ghost" }, "Annuler le remplacement");
          b.onclick = () => {
            proposals[index] = original;
            before.delete(p);
            message.replaceChildren();
            render();
          };
          return b;
        })()
      : null;
    const like =
      p.kind === "liked" || liked.has(key)
        ? el("span", { class: "note" }, "♥ recette aimée")
        : (() => {
            const b = el("button", { type: "button", class: "like" }, "♡ J'aime");
            b.title = "Garder ce repas comme recette, avec ses quantités et ses points";
            b.onclick = async () => {
              b.disabled = true;
              try {
                await likeComposed(slot, nowDay(), p);
                liked.add(key);
                onChange();
                render();
              } catch (e) {
                b.disabled = false;
                message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
              }
            };
            return b;
          })();
    card.replaceChildren(
      head,
      picker,
      kcalBox(data!) ?? "",
      energyBox(data!) ?? "",
      el(
        "section",
        { class: "meal" },
        el("div", { class: "meal-head" }, el("h3", {}, p.name), like),
        el("p", { class: "note" }, `${p.kind === "liked" ? "Recette aimée · " : ""}${pts(p.points)} (budget ${data!.budget.target}${data!.budget.deficitShare ? `, dont −${data!.budget.deficitShare} pt de déficit` : ""}, entre ${data!.budget.min} et ${data!.budget.max})`),
        el("ul", {}, ...p.items.map((i) => ingredientRow(p, i))),
        p.urgent.length ? el("p", { class: "note" }, `À utiliser d'abord : ${p.urgent.join(", ")}.`) : null,
      ),
      el("p", { class: "actions" }, done, other, undo),
      el("p", { class: "note" }, `${index + 1} / ${proposals.length}`),
    );
  }

  root.append(card, message);
  void load();
}
