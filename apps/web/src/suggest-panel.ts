import { slotForHour, type Candidate, type Missing, type Slot } from "@diet/shared";
import { getSuggestion, markDone } from "./api";
import { el } from "./dom";
import { errorText, lackText, nowDay, qty, SLOT_FR } from "./shared-ui";

/**
 * "Proposition du moment": the meals for lunch or dinner, best first. A shortage is shown in red and never
 * blocks: "C'est fait" always works. `onChange` runs after the stock changed.
 */
export function mountSuggestPanel(root: HTMLElement, onChange: () => void) {
  let slot: Slot = slotForHour(new Date().getHours());
  let candidates: Candidate[] = [];
  let index = 0;
  const card = el("div", { class: "suggest" });
  const message = el("div", { role: "status" });

  // Answers can arrive out of order (slot switched, or "done" just before): only the latest request counts.
  let seq = 0;
  const load = async (keepOnError = false) => {
    const n = ++seq;
    try {
      const r = await getSuggestion(slot, nowDay());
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
    message.replaceChildren(
      el("p", { class: "status ok" }, `« ${name} » est noté fait, le stock est mis à jour.`),
      ...(missing.length
        ? [el("p", { class: "note" }, "Le stock ne couvrait pas tout (rien n'est bloqué, pense à le corriger) :"), el("ul", { class: "lack-list" }, ...missing.map((m) => el("li", { class: "lack" }, `${qty(m)} ${m.name} (${lackText(m)})`)))]
        : []),
    );
    onChange();
    void load(true);
  };
  const toggle = el("button", { type: "button", class: "ghost" }, "");
  toggle.onclick = () => {
    slot = slot === "lunch" ? "dinner" : "lunch";
    message.replaceChildren();
    void load();
  };

  function render() {
    toggle.textContent = slot === "lunch" ? "Plutôt ce soir" : "Plutôt ce midi";
    const head = el("h2", {}, `Proposition pour ${slot === "lunch" ? "ce midi" : "ce soir"}`);
    const c = candidates[index];
    if (!c) {
      card.replaceChildren(head, el("p", { class: "note" }, `Aucun repas prévu pour ${SLOT_FR[slot]}. Importe des repas avec ce moment (« Moments : ${SLOT_FR[slot]} »).`), el("p", { class: "actions" }, toggle));
      return;
    }
    const missingBy = new Map(c.missing.map((m) => [m.name, m]));
    const done = el("button", { type: "button" }, "C'est fait");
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
    const other = el("button", { type: "button", class: "ghost" }, "Autre proposition");
    other.disabled = candidates.length < 2;
    other.onclick = () => {
      index = (index + 1) % candidates.length;
      render();
    };
    const note = c.feasible ? el("p", { class: "status ok" }, "Tu as tout ce qu'il faut.") : el("p", { class: "status bad" }, `Il manque ${c.missing.length} ingrédient(s) au stock, tu peux quand même le faire.`);
    card.replaceChildren(
      head,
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
      ),
      el("p", { class: "actions" }, done, other, toggle),
      el("p", { class: "note" }, `${index + 1} / ${candidates.length}`),
    );
  }

  root.append(card, message);
  void load();
}
