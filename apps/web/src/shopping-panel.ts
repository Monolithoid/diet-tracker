import { CATEGORY_LABELS, MAX_RANGE_MEALS, pointFromIndex, pointIndex, slotForHour, type MealPoint, type PlanRange, type ShoppingCategory, type ShoppingResponse, type Slot } from "@diet/shared";
import { buyChecked, checkShopping, getShopping, putRange } from "./api";
import { el, rows } from "./dom";
import { errorText, nowDay, qty, SLOT_FR } from "./shared-ui";

const at = (day: string) => new Date(`${day}T12:00:00`);
const dayShort = (day: string) => at(day).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
const pointLabel = (p: MealPoint) => `${dayShort(p.day)} ${SLOT_FR[p.slot]}`;
const pts = (n: number) => `${Math.round(n * 10) / 10} pt${n >= 2 ? "s" : ""}`;
const PLURAL: Record<Slot, string> = { breakfast: "petit(s)-déjeuner(s)", lunch: "déjeuner(s)", dinner: "dîner(s)" };
const MAX_START = 20; // the first meal is at most 7 days from now (21 meals: 0 = the current meal)
const BAR_END = MAX_START + MAX_RANGE_MEALS - 1; // the bar goes up to the last meal a range can reach

/**
 * The shopping list. The person chooses the first and the last meal to shop for (a trip, shopping in advance...), a
 * sliding week at most; the list is what the points of those meals need, category by category, minus the stock.
 */
export function mountShoppingPanel(root: HTMLElement) {
  // Read again at every action: the page may stay open past midnight.
  const nowPoint = (): MealPoint => ({ day: nowDay(), slot: slotForHour(new Date().getHours()) });
  const nowIndex = () => pointIndex(nowPoint());
  let range: PlanRange | null = null;
  let data: ShoppingResponse | null = null;

  const message = el("div", { role: "status" });
  const pending = new Set<Promise<unknown>>(); // ticks still on their way
  let buying = false; // a tick that lands during a purchase must not re-enable the button
  const rangeBox = el("div", { class: "range-box" });
  const listBox = el("div");

  const say = (text: string, kind: "ok" | "bad" = "bad", extra: Node[] = []) => message.replaceChildren(el("p", { class: `status ${kind}` }, text), ...extra);
  const fail = (e: unknown) => say(errorText(e));

  let seq = 0; // only the latest answer is shown
  const load = async () => {
    const n = ++seq;
    try {
      let r = await getShopping(nowPoint());
      if (n !== seq) return;
      if (!r.range || pointIndex(r.range.end) < nowIndex()) {
        // Nothing chosen yet, or everything chosen is over: from the current meal, for a sliding week.
        await putRange({ start: nowPoint(), end: pointFromIndex(nowIndex() + MAX_RANGE_MEALS - 1) });
        r = await getShopping(nowPoint());
        if (n !== seq) return;
      }
      data = r;
      range = r.range;
    } catch (e) {
      if (n !== seq) return;
      fail(e);
    }
    renderRange();
    renderList();
  };

  const save = async (next: PlanRange) => {
    try {
      range = (await putRange(next)).range;
      message.replaceChildren();
    } catch (e) {
      fail(e);
    }
    await load();
  };

  // ---- Choosing the meals to shop for: one bar, two handles (first and last meal) ----

  const renderRange = () => {
    if (!range) return;
    const origin = nowIndex();
    const label = (n: number) => pointLabel(pointFromIndex(origin + n));
    let s = Math.max(0, Math.min(MAX_START, pointIndex(range.start) - origin));
    let e = Math.max(s, Math.min(s + MAX_RANGE_MEALS - 1, pointIndex(range.end) - origin));
    const input = (value: number, name: string) => el("input", { type: "range", min: "0", max: String(BAR_END), step: "1", value: String(value), ariaLabel: name });
    const lo = input(s, "Premier repas");
    const hi = input(e, "Dernier repas");
    const fill = el("div", { class: "fill" });
    const from = el("output", { class: "from" });
    const to = el("output", { class: "to" });
    const count = el("output", {});
    const paint = () => {
      fill.style.left = `calc(11px + (100% - 22px) * ${s / BAR_END})`;
      fill.style.width = `calc((100% - 22px) * ${(e - s) / BAR_END})`;
      lo.value = String(s);
      hi.value = String(e);
      count.textContent = `${e - s + 1} repas`;
      from.textContent = label(s);
      to.textContent = label(e);
    };
    lo.oninput = () => {
      s = Math.min(Number(lo.value), MAX_START, e);
      e = Math.min(e, s + MAX_RANGE_MEALS - 1);
      paint();
    };
    hi.oninput = () => {
      e = Math.max(Number(hi.value), s);
      e = Math.min(e, s + MAX_RANGE_MEALS - 1);
      paint();
    };
    const commit = () => void save({ start: pointFromIndex(origin + s), end: pointFromIndex(origin + e) });
    lo.onchange = commit;
    hi.onchange = commit;
    paint();
    rangeBox.replaceChildren(
      el("div", { class: "range-head" }, el("span", {}, "Repas à prévoir"), count),
      el("div", { class: "range-line" }, from, el("div", { class: "dual" }, el("div", { class: "rail" }), fill, lo, hi), to),
    );
  };

  // ---- Shopping list ----

  const labelOf = (c: ShoppingCategory) => {
    const label = CATEGORY_LABELS[c.category];
    return label.charAt(0).toUpperCase() + label.slice(1);
  };

  /** `c` is absent for a line without a food sheet: no category, no points. */
  const line = (c: ShoppingCategory | null, p: ShoppingResponse["others"][number] & { points?: number; diversity?: boolean; minimum?: boolean }, buy: HTMLButtonElement) => {
    const box = el("input", { type: "checkbox", checked: p.checked, ariaLabel: `${qty(p)} ${p.name}` });
    box.onchange = async () => {
      const sent = checkShopping(p.name, p.unit, box.checked);
      pending.add(sent);
      box.disabled = true; // one request at a time per box
      try {
        await sent;
        p.checked = box.checked;
        buy.disabled = buying || !anyChecked();
      } catch (e) {
        box.checked = !box.checked;
        fail(e);
      } finally {
        pending.delete(sent);
        box.disabled = false;
      }
    };
    return [box, qty(p), el("span", {}, p.name, p.diversity ? el("small", { class: "note" }, "pour varier (facultatif)") : null, !c || p.minimum ? el("small", { class: "note" }, "minimum en stock") : null), el("small", { class: "note" }, c ? labelOf(c) : ""), el("small", { class: "note" }, p.points === undefined ? "" : pts(p.points))];
  };

  const anyChecked = () => !!data && [...data.categories.flatMap((c) => c.proposed), ...data.others].some((p) => p.checked);

  const renderList = () => {
    if (!data) return;
    const { remaining, categories, others, withoutSheet } = data;
    const summary = (["breakfast", "lunch", "dinner"] as const).map((s) => `${remaining[s]} ${PLURAL[s]}`).join(", ");
    const buy = el("button", { type: "button" }, "Ajouter les cochés au stock");
    buy.disabled = !anyChecked();
    buy.onclick = async () => {
      buy.disabled = true;
      buying = true;
      await Promise.allSettled([...pending]); // a tick just made must be saved before buying
      try {
        const r = await buyChecked(nowPoint());
        say(`${r.bought} aliment(s) ajouté(s) au stock.`, "ok", r.skipped.length ? [rows(r.skipped.map((s) => [`« ${s.name} » non ajouté`, s.reason]), "issues")] : []);
      } catch (e) {
        fail(e);
      }
      buying = false;
      await load();
    };
    // One list for everything, category after category (the essential foods of each before the optional ones).
    const lines = categories.flatMap((c) => [...c.proposed].sort((x, y) => Number(x.diversity ?? false) - Number(y.diversity ?? false)).map((p) => line(c, p, buy)));
    lines.push(...others.map((p) => line(null, p, buy)));
    const unknown = categories.filter((c) => c.unknown);
    listBox.replaceChildren(
      lines.length ? rows(lines, "shopping") : el("p", { class: "note" }, "Rien à acheter."),
      ...(lines.length ? [el("p", { class: "actions" }, buy)] : []),
      // Every explanation comes after the ingredients.
      ...unknown.map((c) => el("p", { class: "status bad" }, `Aucun aliment connu en ${labelOf(c)} : ajoute-en au stock avec sa fiche.`)),
      ...(categories.length
        ? [
            el(
              "table",
              { class: "rows needs" },
              el("thead", {}, el("tr", {}, ...["Catégorie", "Besoin", "Au stock", "À acheter"].map((h) => el("th", {}, h)))),
              el("tbody", {}, ...categories.map((c) => el("tr", {}, el("td", {}, labelOf(c)), el("td", {}, pts(c.need)), el("td", {}, pts(c.stock)), el("td", {}, pts(c.toBuy), c.surplus > 0 ? el("small", { class: "note" }, `+${pts(c.surplus)} de lot, reste au stock`) : null)))),
            ),
          ]
        : []),
      el("p", { class: "note" }, `Reste à prévoir : ${summary}.`),
      ...(withoutSheet > 0 ? [el("p", { class: "note" }, `${withoutSheet} article(s) du stock sans fiche ne comptent pas. `, el("a", { href: "#stock" }, "Compléter les fiches"), ".")] : []),
      ...(lines.length ? [el("p", { class: "note" }, "Coche ce que tu as acheté : « Ajouter les cochés au stock » ajoute la quantité affichée.")] : []),
      el("p", { class: "note" }, `Le premier repas est dans 7 jours au plus, et la période ne dépasse pas ${MAX_RANGE_MEALS} repas.`),
      el("p", { class: "note" }, "La liste vient de tes budgets en points et de ta structure de repas (", el("a", { href: "#settings" }, "Réglages"), "), moins ce que ton stock couvre. Les repas passés ou déjà faits ne comptent pas. S'y ajoute tout article sous son minimum (à régler dans le ", el("a", { href: "#stock" }, "Stock"), ")."),
    );
  };

  root.append(
    el("h1", {}, "Courses"),
    message,
    rangeBox,
    listBox,
  );
  void load();
}
