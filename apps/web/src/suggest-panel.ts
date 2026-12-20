import { SLOTS, slotForHour, type Candidate, type Missing, type Slot } from "@diet/shared";
import { getSuggestion, markDone } from "./api";
import { el } from "./dom";
import { iconButton } from "./icons";
import { errorText, lackText, nowDay, qty, SLOT_FR } from "./shared-ui";

/**
 * "Proposition du moment": the meals for breakfast, lunch or dinner, best first. A shortage is shown in red and never
 * blocks: "C'est fait" always works. `onChange` runs after the stock changed.
 */
export function mountSuggestPanel(root: HTMLElement, onChange: () => void): { show: (mealId: string, slot: Slot) => void } {
  let slot: Slot = slotForHour(new Date().getHours());
  let candidates: Candidate[] = [];
  let index = 0;
  let eaten: string | null = null; // name of the meal just validated: shown as finished instead of a new proposal
  const card = el("div", { class: "suggest" });
  const message = el("div", { role: "status" });

  // Answers can arrive out of order (slot switched, or "done" just before): only the latest request counts.
  let seq = 0;
  const load = async (keepOnError = false, pick?: string) => {
    const n = ++seq;
    try {
      const r = await getSuggestion(slot, nowDay(), pick);
      if (n !== seq) return;
      candidates = r.candidates;
      index = 0;
      if (!keepOnError) message.replaceChildren();
    } catch (e) {
      if (n !== seq) return;
      if (!keepOnError) candidates = [];
      message.append(el("p", { class: "status bad" }, errorText(e)));
    }
    render();
  };

  const afterDone = (name: string, missing: Missing[]) => {
    eaten = name;
    message.replaceChildren(
      el("p", { class: "status ok" }, `« ${name} » est noté fait, le stock est mis à jour.`),
      ...(missing.length
        ? [el("p", { class: "note" }, "Le stock ne couvrait pas tout (rien n'est bloqué, pense à le corriger) :"), el("ul", { class: "lack-list" }, ...missing.map((m) => el("li", { class: "lack" }, `${qty(m)} ${m.name} (${lackText(m)})`)))]
        : []),
    );
    onChange();
    void load(true);
  };
  const WHEN: Record<Slot, string> = { breakfast: "ce matin", lunch: "ce midi", dinner: "ce soir" };
  const picker = el("div", { class: "actions", role: "group", ariaLabel: "Moment du repas" });
  const pick = (s: Slot) => {
    if (s === slot) return;
    slot = s;
    eaten = null;
    message.replaceChildren();
    void load();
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
    const c = candidates[index];
    if (eaten !== null) {
      const again = el("button", { type: "button", class: "ghost" }, "Proposer un autre repas");
      again.onclick = () => {
        eaten = null;
        message.replaceChildren();
        render();
      };
      card.replaceChildren(head, picker, el("section", { class: "meal" }, el("h3", {}, "Bon appétit !"), el("p", { class: "status ok" }, `« ${eaten} » est validé pour ${WHEN[slot]}.`)), el("p", { class: "actions" }, again));
      return;
    }
    if (!c) {
      card.replaceChildren(head, el("p", { class: "note" }, `Aucun repas prévu pour ${SLOT_FR[slot]}. Importe des repas avec ce moment (« Moments : ${SLOT_FR[slot]} »).`), picker);
      return;
    }
    const missingBy = new Map(c.missing.map((m) => [m.name, m]));
    const done = iconButton("check", "C'est fait");
    done.onclick = async () => {
      done.disabled = true; // one click, one meal
      try {
        const r = await markDone(c.meal.id, slot, nowDay());
        afterDone(c.meal.name, r.missing);
      } catch (e) {
        done.disabled = false;
        message.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
      }
    };
    const other = iconButton("next", "Autre proposition", { cls: "ghost" });
    other.disabled = candidates.length < 2;
    other.onclick = () => {
      index = (index + 1) % candidates.length;
      render();
    };
    const note = c.feasible ? el("p", { class: "status ok" }, "Tu as tout ce qu'il faut.") : el("p", { class: "status bad" }, `Il manque ${c.missing.length} ingrédient(s) au stock, tu peux quand même le faire.`);
    card.replaceChildren(
      head,
      picker,
      el(
        "section",
        { class: "meal" },
        el("h3", {}, c.meal.name),
        c.recent ? el("p", { class: "note" }, `Déjà fait le ${c.lastDone}, proposé faute de mieux.`) : null,
        el("ul", {}, ...c.meal.ingredients.map((i) => {
          const m = missingBy.get(i.name);
          return el("li", { class: m ? "lack" : "" }, `${qty(i)} ${i.name}`, m ? ` (${lackText(m)})` : null);
        })),
        note,
        c.fresh.length ? el("p", { class: "note" }, `Frais à utiliser : ${c.fresh.join(", ")}.`) : null,
      ),
      el("p", { class: "actions" }, done, other),
      el("p", { class: "note" }, `${index + 1} / ${candidates.length}`),
    );
  }

  root.append(card, message);
  void load();
  return {
    /** The person chose this meal in their list: show it first, for that slot. */
    show(mealId: string, s: Slot) {
      slot = s;
      eaten = null;
      message.replaceChildren();
      void load(false, mealId);
    },
  };
}
