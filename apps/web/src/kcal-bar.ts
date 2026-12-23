import { el } from "./dom";

export interface KcalBar {
  /** Kcal already eaten today, this meal apart, and what this meal weighs. */
  already: number;
  meal: number;
  /** What the day may weigh: expenditure − deficit. */
  target: number;
  deficit: number;
  /** Left out when no average expenditure is set: no average line, nothing to drag. */
  average?: number;
  expenditure?: number;
  /** Called when the knob is released, or with null to go back to the average. */
  onExpenditure: (kcal: number | null) => void;
}

const STEP = 50;

/**
 * The day's kcal on one bar: eaten, this meal, the target (expenditure − deficit, the deficit hatched after it) and the
 * average expenditure. The knob lying on the bar is the day's expenditure: the target follows it while it moves.
 */
export function kcalBar(d: KcalBar): HTMLElement {
  const spent = d.expenditure ?? d.target + d.deficit;
  const total = d.already + d.meal;
  // The scale holds still while the knob moves: it leaves room above the average and above what is shown.
  const max = Math.ceil(Math.max((d.average ?? spent) * 1.35, spent * 1.05, total * 1.05) / 100) * 100;
  const min = Math.floor(Math.min(1500, spent, d.average ?? spent) / STEP) * STEP;
  const ratio = (kcal: number) => Math.max(0, Math.min(1, kcal / max));
  const pct = (kcal: number) => `${ratio(kcal) * 100}%`;

  const part = (cls: string, from: number, to: number) => {
    const node = el("div", { class: cls });
    node.style.left = pct(from);
    node.style.width = `${(ratio(to) - ratio(from)) * 100}%`;
    return node;
  };
  /** Centred on its value, but never past the ends of the bar. */
  const place = (node: HTMLElement, kcal: number) => {
    node.style.left = pct(kcal);
    node.style.transform = `translateX(-${ratio(kcal) * 100}%)`;
  };

  const sum = el("strong", {}, `${total} kcal`);
  const goal = el("span", { class: "note" });
  const rest = el("strong");
  const deficitZone = el("div", { class: "kbar-deficit" });
  const over = el("div", { class: "kbar-over" });
  const targetLine = el("div", { class: "kbar-line target" });
  const targetLabel = el("div", { class: "kbar-label target" });
  const spentText = el("strong");
  const track = el("div", { class: "kbar-track" }, deficitZone, part("kbar-already", 0, d.already), part("kbar-meal", d.already, total), over);
  const picture = el("div", { role: "img" }, track, targetLine, targetLabel);
  if (d.average !== undefined) {
    const line = el("div", { class: "kbar-line average" });
    line.style.left = pct(d.average);
    const label = el("div", { class: "kbar-label average" }, `moyenne ${d.average}`);
    place(label, d.average);
    picture.append(line, label);
  }

  const paint = (expenditure: number) => {
    const target = expenditure - d.deficit;
    const left = target - total;
    goal.textContent = ` / ${target} kcal`;
    rest.textContent = left >= 0 ? `reste ${left} kcal` : `dépassé de ${-left} kcal`;
    rest.className = left >= 0 ? "kbar-rest" : "kbar-rest lack";
    deficitZone.style.left = pct(target);
    deficitZone.style.width = `${(ratio(expenditure) - ratio(target)) * 100}%`;
    over.style.left = pct(target);
    over.style.width = `${Math.max(0, ratio(total) - ratio(target)) * 100}%`;
    targetLine.style.left = pct(target);
    targetLabel.textContent = `objectif ${target}`;
    place(targetLabel, target);
    spentText.textContent = `${expenditure} kcal`;
    picture.setAttribute("aria-label", `Total de la journée ${total} kcal, objectif ${target} kcal${d.average === undefined ? "" : `, dépense moyenne ${d.average} kcal`}`);
  };

  const graph = el("div", { class: "kbar-graph" }, picture);
  const legend = (cls: string, text: string) => el("span", {}, el("i", { class: cls }), text);
  const box = el(
    "section",
    { class: "kbar" },
    el("div", { class: "kbar-head" }, el("div", {}, sum, goal), rest),
    graph,
    el("div", { class: "kbar-legend note" }, legend("kbar-already", `Déjà mangé ${d.already}`), legend("kbar-meal", `Ce repas ${d.meal}`), ...(d.deficit ? [legend("kbar-deficit", `Déficit −${d.deficit}`)] : [])),
  );

  if (d.expenditure !== undefined && d.average !== undefined) {
    const { average } = d;
    // Same scale as the bar (from 0), so the knob sits on its value; what is out of range is brought back.
    const knob = el("input", { type: "range", class: "kbar-knob", min: "0", max: String(max), step: String(STEP), value: String(spent), ariaLabel: "Dépense calorique du jour en kcal" });
    const value = () => Math.max(min, Number(knob.value));
    knob.oninput = () => {
      knob.value = String(value());
      paint(value());
    };
    knob.onchange = () => d.onExpenditure(value());
    graph.append(knob);
    const reset = spent === average ? null : el("button", { type: "button", class: "ghost" }, "Moyenne");
    if (reset) {
      reset.title = `Revenir à la dépense moyenne (${average} kcal)`;
      reset.onclick = () => d.onExpenditure(null);
    }
    box.append(el("div", { class: "kbar-spent" }, el("span", {}, "Dépense du jour ", spentText), reset));
  }
  paint(spent);
  return box;
}
