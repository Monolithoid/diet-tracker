import { CATEGORY_LABELS, KCAL_PER_POINT, SLOTS, dinnerBudget, mealTitle, slotForHour, type EatenMeal, type Missing, type Proposal, type ProposalsResponse, type Slot } from "@diet/shared";
import { doneComposed, getProposals, likeComposed, likeEaten, markDone, replaceIngredient, replacementOptions, setExpenditure } from "./api";
import { el, rows } from "./dom";
import { iconButton } from "./icons";
import { errorText, lackText, nowDay, qty, SLOT_FR } from "./shared-ui";

const WHEN: Record<Slot, string> = { breakfast: "ce matin", lunch: "ce midi", dinner: "ce soir" };
const pts = (n: number) => `${Math.round(n * 10) / 10} pt${n >= 2 ? "s" : ""}`;
const kcalOf = (points: number) => `${Math.round(points * KCAL_PER_POINT)} kcal`;
const sumPoints = (items: { points: number }[]) => Math.round(items.reduce((n, i) => n + i.points, 0) * 100) / 100;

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
    eaten = { name, items: p.items.map(({ name: n, quantity, unit, points }) => ({ name: n, quantity, unit, points })), liked: p.kind === "liked" };
    message.replaceChildren(
      el("p", { class: "status ok" }, `« ${name} » est noté fait, le stock est mis à jour.`),
      ...(missing.length
        ? [el("p", { class: "note" }, "Le stock ne couvrait pas tout (rien n'est bloqué, pense à le corriger) :"), rows(missing.map((m) => [qty(m), m.name, lackText(m)]), "lack")]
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
    if (why?.reason === "no_sheets") return el("p", { class: "note" }, "Aucun aliment de ton stock n'a de fiche (catégorie et calories). ", el("a", { href: "#stock" }, "Compléter les fiches"), ".");
    if (why?.reason === "no_food")
      return el("p", { class: "note" }, `Il manque des aliments connus en ${(why.categories ?? []).map((c) => CATEGORY_LABELS[c]).join(", ")} : ajoute-en au stock avec leur fiche. `, el("a", { href: "#stock" }, "Fiches"));
    return el("p", { class: "note" }, `Aucune combinaison équilibrée avec ton stock actuel (entre ${d.budget.min} et ${d.budget.max} points). Ajoute des aliments, ou ajuste ton budget dans `, el("a", { href: "#settings" }, "Réglages"), ".");
  };

  /** For every meal: the kcal the budgets come from. Average expenditure, deficit and its part per meal, the day's total, and this meal. */
  const kcalBox = (d: ProposalsResponse): HTMLElement | null => {
    const k = d.kcal;
    if (!k) return null;
    const columns: [string, string, string?][] = [
      ...(k.average === undefined ? [] : [["Dépense moyenne", `${k.average} kcal`, k.custom ? `${k.expenditure} aujourd'hui` : undefined] as [string, string, string?]]),
      ["Déficit", `−${k.deficit} kcal`, `−${k.deficitPerMeal} par repas`],
      ["Journée", `${k.total} kcal`, pts(k.total / KCAL_PER_POINT)],
      ["Ce repas", kcalOf(d.budget.target), pts(d.budget.target)],
    ];
    return el(
      "table",
      { class: "rows kcal" },
      el("thead", {}, el("tr", {}, ...columns.map(([label]) => el("th", {}, label)))),
      el("tbody", {}, el("tr", {}, ...columns.map(([, value, more]) => el("td", {}, value, more ? el("small", { class: "note" }, more) : null)))),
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

  /** Takes one ingredient out of the meal: the others keep their quantities, the total follows. */
  const remove = (p: Proposal, name: string) => {
    const items = p.items.filter((i) => i.name !== name);
    // A liked recipe without one of its foods is another meal: it is noted as a composed one.
    const next: Proposal = { kind: "generated", name: mealTitle(items.map((i) => i.name)), items, points: sumPoints(items), urgent: p.urgent.filter((n) => n !== name) };
    before.set(next, p);
    proposals[index] = next;
    message.replaceChildren();
    render();
  };

  /** One ingredient: quantity, food, kcal, then the die (another food of the same category) and the bin, each in its column. */
  const ingredientRows = (p: Proposal, i: Proposal["items"][number]) => {
    const options = el("td", { colSpan: 5, class: "swap" });
    const under = el("tr", { hidden: true }, options);
    const show = (...nodes: Node[]) => {
      options.replaceChildren(...nodes);
      under.hidden = !nodes.length;
    };
    let swap: HTMLButtonElement | null = null;
    if (p.kind !== "liked") {
      // A liked recipe keeps its quantities: no die.
      const die = (swap = iconButton("die", `Remplacer ${i.name}`, { cls: "ghost" }));
      die.onclick = async () => {
        // What the click was about: the answer is only used if the list is still the same one (slot, "done", other proposal).
        const [at, forSlot] = [seq, slot];
        die.disabled = true;
        try {
          const { options: names } = await replacementOptions(forSlot, nowDay(), p, i.name);
          if (at !== seq || !proposals.includes(p)) return;
          if (!names.length) {
            show(el("small", { class: "note" }, "Aucun autre aliment ne convient."));
            return;
          }
          const select = el("select", { ariaLabel: `Remplacer ${i.name} par` }, ...names.map((n) => el("option", { value: n }, n)));
          const go = el("button", { type: "button" }, "Remplacer");
          const cancel = el("button", { type: "button", class: "ghost" }, "Annuler");
          cancel.onclick = () => show();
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
              } else show(el("small", { class: "note" }, "Ce remplacement ne tient pas dans le budget."));
            } catch (e) {
              go.disabled = false;
              message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
            }
          };
          show(select, go, cancel);
        } catch (e) {
          message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
        } finally {
          die.disabled = false;
        }
      };
    }
    const bin = iconButton("trash", `Supprimer ${i.name} du repas`, { cls: "ghost bad" });
    bin.disabled = p.items.length < 2; // a meal has at least one food
    bin.onclick = () => remove(p, i.name);
    const row = el(
      "tr",
      {},
      el("td", { class: "num" }, qty(i)),
      el("td", {}, i.name, el("small", { class: "note" }, CATEGORY_LABELS[i.category])),
      el("td", { class: "num" }, kcalOf(i.points)),
      el("td", { class: "tool" }, swap),
      el("td", { class: "tool" }, bin),
    );
    return [row, under];
  };

  /** The ingredients of a proposal and, under them, what they add up to. */
  const mealTable = (p: Proposal) =>
    el(
      "table",
      { class: "rows ingredients" },
      el("tbody", {}, ...p.items.flatMap((i) => ingredientRows(p, i))),
      el("tfoot", {}, el("tr", {}, el("th", {}, "Total"), el("th", {}, pts(p.points)), el("th", { class: "num" }, kcalOf(p.points)), el("th", {}), el("th", {}))),
    );

  /** "J'aime" once the meal has been eaten. */
  const likeAfter = (meal: EatenMeal) => {
    if (meal.liked) return el("span", { class: "note" }, "♥ recette aimée");
    const b = el("button", { type: "button", class: "like" }, "♡ J'aime");
    b.title = "Garder ce repas comme recette, avec ses quantités et ses points";
    b.onclick = async () => {
      b.disabled = true;
      try {
        await likeEaten(slot, nowDay());
        meal.liked = true;
        onChange();
        render();
      } catch (e) {
        b.disabled = false;
        message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
      }
    };
    return b;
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
          el("div", { class: "meal-head" }, el("h3", {}, "Bon appétit !"), eaten.items.length ? likeAfter(eaten) : null),
          el("p", { class: "status ok" }, `« ${eaten.name} » est validé pour ${WHEN[slot]}.`),
          eaten.items.length ? rows([...eaten.items.map((i) => [qty(i), i.name, kcalOf(i.points)]), ["", el("strong", {}, "Total"), el("strong", {}, kcalOf(sumPoints(eaten.items)))]], "eaten") : null,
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
          const b = el("button", { type: "button", class: "ghost" }, "Annuler la modification");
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
        mealTable(p),
        p.urgent.length ? el("p", { class: "note" }, `À utiliser d'abord : ${p.urgent.join(", ")}.`) : null,
      ),
      el("p", { class: "actions" }, done, other, undo),
      el("p", { class: "note" }, `${index + 1} / ${proposals.length}`),
    );
  }

  root.append(card, message);
  void load();
}
