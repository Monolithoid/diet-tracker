import { addDays, inRange, MAX_RANGE_MEALS, type IngredientNeed, pointFromIndex, pointIndex, slotForHour, SLOTS, type MealPoint, type PlanEntry, type PlanRange, type ShoppingLine, type Slot, type StoredMeal } from "@diet/shared";
import { buyChecked, checkShopping, generatePlan, getMeals, getPlan, getShopping, putRange, removePlanEntry, setPlanEntry } from "./api";
import { el } from "./dom";
import { errorText, nowDay, qty, SLOT_FR, UNIT_FR } from "./shared-ui";

const SHORT: Record<Slot, string> = { breakfast: "Matin", lunch: "Midi", dinner: "Soir" };
const at = (day: string) => new Date(`${day}T12:00:00`);
const dayLabel = (day: string) => at(day).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const dayShort = (day: string) => at(day).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
const pointLabel = (p: MealPoint) => `${dayShort(p.day)} ${SLOT_FR[p.slot]}`;
const MAX_START = 20; // the first meal is at most 7 days from now (21 meals: 0 = the current meal)
const BAR_END = MAX_START + MAX_RANGE_MEALS - 1; // the bar goes up to the last meal a range can reach

/**
 * The plan and the shopping list. The person chooses the first and the last meal to plan (a trip, shopping in
 * advance...), a sliding week at most; the table shows that week and never gets wider than the screen.
 */
export function mountShoppingPanel(root: HTMLElement) {
  // Read again at every action: the page may stay open past midnight.
  const today = () => nowDay();
  const nowPoint = (): MealPoint => ({ day: today(), slot: slotForHour(new Date().getHours()) });
  let meals: StoredMeal[] = [];
  let entries: PlanEntry[] = [];
  let lines: ShoppingLine[] = [];
  let covered: IngredientNeed[] = [];
  let range: PlanRange | null = null;

  const message = el("div", { role: "status" });
  let planSeq = 0; // only the latest plan answer is shown
  const pending = new Set<Promise<unknown>>(); // ticks still on their way
  const rangeBox = el("div", { class: "range-box" });
  const planBox = el("div");
  const listBox = el("div");

  const say = (text: string, kind: "ok" | "bad" = "bad", extra: Node[] = []) => message.replaceChildren(el("p", { class: `status ${kind}` }, text), ...extra);
  const fail = (e: unknown) => say(errorText(e));

  const loadShopping = async () => {
    try {
      ({ lines, covered } = await getShopping());
    } catch (e) {
      fail(e);
    }
    renderList();
  };
  const reloadPlan = async () => {
    const n = ++planSeq;
    const fresh = await getPlan();
    if (n !== planSeq) return false;
    range = fresh.range;
    entries = fresh.entries;
    return true;
  };

  const nowIndex = () => pointIndex(nowPoint());
  /** From the current meal for a sliding week, unless the person already chose something that is not over. */
  const defaultRange = (): PlanRange => ({ start: nowPoint(), end: pointFromIndex(nowIndex() + MAX_RANGE_MEALS - 1) });

  const save = async (next: PlanRange) => {
    try {
      const r = await putRange(next);
      const added = r.entries.length - entries.length;
      range = r.range;
      entries = r.entries;
      if (added > 0) say(`${added} repas ajouté(s) au plan d'après ton stock ; la liste de courses est à jour.`, "ok");
      else message.replaceChildren();
    } catch (e) {
      fail(e);
    }
    renderAll();
    await loadShopping();
  };

  const loadAll = async () => {
    try {
      meals = (await getMeals()).meals;
      await reloadPlan();
      if (!range || pointIndex(range.end) < nowIndex()) {
        // Nothing chosen yet, or everything chosen is over: propose from now on.
        range = (await putRange(defaultRange())).range;
        await reloadPlan();
      } else if (pointIndex(range.start) < nowIndex()) {
        // The first meal is behind us: the range now begins with the current meal.
        range = (await putRange({ start: nowPoint(), end: range.end })).range;
        await reloadPlan();
      }
    } catch (e) {
      fail(e);
    }
    renderAll();
    await loadShopping();
  };

  // ---- Choosing the meals to plan: one bar, two handles (first and last meal) ----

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
      el("div", { class: "range-head" }, el("span", {}, "Repas à planifier"), count),
      el("div", { class: "range-line" }, from, el("div", { class: "dual" }, el("div", { class: "rail" }), fill, lo, hi), to),
      el("p", { class: "note" }, `Le premier repas est dans 7 jours au plus, et la période ne dépasse pas ${MAX_RANGE_MEALS} repas.`),
    );
  };

  // ---- Plan: days across, the three meals down; wraps in height, never wider than the screen ----

  const planCell = (day: string, slot: Slot) => {
    const inside = range !== null && inRange(range, { day, slot });
    if (!inside) return el("td", { class: "out", title: "Hors de la période à planifier" }, el("span", { class: "cell-text" }, "·"));
    const entry = entries.find((e) => e.day === day && e.slot === slot);
    const text = el("span", { class: "cell-text" }, entry ? entry.mealName : "—", entry?.done ? el("span", { class: "plan-done" }, " ✓") : null);
    if (entry?.done) return el("td", { class: "done", title: "Déjà fait" }, text);
    // The real choice is a select laid invisibly over the text: tap the cell to change the meal.
    const select = el("select", { ariaLabel: `${SLOT_FR[slot]} du ${dayLabel(day)}` });
    select.append(el("option", { value: "" }, "— rien de prévu —"));
    const mine = meals.filter((m) => m.slots.includes(slot));
    const others = meals.filter((m) => !m.slots.includes(slot));
    const opts = (list: StoredMeal[]) => list.map((m) => el("option", { value: m.id }, m.name));
    select.append(...opts(mine));
    if (others.length) select.append(el("optgroup", { label: "Autres moments" }, ...opts(others)));
    select.value = entry?.mealId ?? "";
    select.onchange = async () => {
      try {
        if (select.value) await setPlanEntry(day, slot, select.value, today());
        else if (entry) await removePlanEntry(day, slot);
        message.replaceChildren();
        await reloadPlan();
      } catch (e) {
        fail(e);
      }
      renderAll();
      await loadShopping();
    };
    return el("td", { class: "pick" }, text, select);
  };

  const renderPlan = () => {
    const hasPlanned = entries.some((e) => !e.done);
    const generate = el("button", { type: "button" }, entries.length ? "Refaire le plan" : "Générer le plan");
    let armed = false;
    generate.onclick = async () => {
      if (hasPlanned && !armed) {
        armed = true;
        generate.textContent = "Confirmer : remplacer le plan (les repas faits restent)";
        setTimeout(() => {
          armed = false;
          generate.textContent = "Refaire le plan";
        }, 4000);
        return;
      }
      generate.disabled = true;
      try {
        entries = (await generatePlan(today())).entries;
        say(entries.length ? "Plan fait d'après ton stock : change ce que tu veux." : "Aucun repas à planifier : importe des repas d'abord.", entries.length ? "ok" : "bad");
      } catch (e) {
        fail(e);
      }
      renderAll();
      await loadShopping();
    };
    const first = range?.start.day ?? today();
    const last = range?.end.day ?? first;
    const days: string[] = [];
    for (let d = first; d <= last && days.length < 9; d = addDays(d, 1)) days.push(d);
    const head = el("tr", {}, el("th", { scope: "col" }, ""), ...days.map((d) => el("th", { scope: "col", class: d === today() ? "today" : "" }, dayShort(d))));
    const rows = SLOTS.map((slot) => el("tr", {}, el("th", { scope: "row" }, SHORT[slot]), ...days.map((d) => planCell(d, slot))));
    planBox.replaceChildren(el("p", { class: "actions" }, generate), el("div", { class: "plan-table" }, el("table", {}, el("thead", {}, head), el("tbody", {}, ...rows))));
  };

  const renderAll = () => {
    renderRange();
    renderPlan();
    renderList();
  };

  // ---- Shopping list ----

  /** What the stock takes off the ingredients it covers entirely. */
  const coveredBlock = (): Node[] =>
    covered.length
      ? [
          el("h3", {}, "Décompté du stock, rien à acheter"),
          el("ul", { class: "covered" }, ...covered.map((c) => el("li", {}, `${c.name} : ${qty({ quantity: c.fromStock, unit: c.unit })} pris sur le stock`))),
        ]
      : [];
  /** How a line to buy was worked out; nothing to say when the stock has none of it. */
  const detail = (l: ShoppingLine) => {
    const text = l.fromStock > 0 ? `besoin ${qty({ quantity: l.needed, unit: l.unit })}, ${qty({ quantity: l.fromStock, unit: l.unit })} décomptés du stock` : l.stockUnit ? `au stock en ${UNIT_FR[l.stockUnit]} : non décompté` : "";
    return text ? el("small", { class: "note" }, ` (${text})`) : null;
  };

  const renderList = () => {
    if (!lines.length) {
      listBox.replaceChildren(el("p", { class: "note" }, entries.length ? "Rien à acheter : ton stock couvre ces repas." : "Fais d'abord un plan : la liste en découle."), ...coveredBlock());
      return;
    }
    const buy = el("button", { type: "button" }, "Ajouter les cochés au stock");
    buy.disabled = !lines.some((l) => l.checked);
    buy.onclick = async () => {
      buy.disabled = true;
      await Promise.allSettled([...pending]); // a tick just made must be saved before buying
      try {
        const r = await buyChecked();
        say(`${r.bought} article(s) ajouté(s) au stock.`, "ok", r.skipped.length ? [el("ul", { class: "issues" }, ...r.skipped.map((s) => el("li", {}, `« ${s.name} » non ajouté : ${s.reason}`)))] : []);
      } catch (e) {
        fail(e);
      }
      await loadShopping();
    };
    listBox.replaceChildren(
      el(
        "ul",
        { class: "shopping" },
        ...lines.map((l) => {
          const box = el("input", { type: "checkbox", checked: l.checked, ariaLabel: `${qty(l)} ${l.name}` });
          box.onchange = async () => {
            const sent = checkShopping(l.name, l.unit, box.checked);
            pending.add(sent);
            try {
              await sent;
              l.checked = box.checked;
              buy.disabled = !lines.some((x) => x.checked);
            } catch (e) {
              box.checked = !box.checked;
              fail(e);
            } finally {
              pending.delete(sent);
            }
          };
          return el("li", {}, el("label", {}, box, el("span", {}, `${qty(l)} ${l.name}`, detail(l))));
        }),
      ),
      el("p", { class: "actions" }, buy),
      el("p", { class: "note" }, "Coche ce que tu as acheté : « Ajouter les cochés au stock » l'ajoute au stock, et la ligne disparaît de la liste."),
      ...coveredBlock(),
    );
  };

  root.append(
    el("h1", {}, "Courses"),
    el("p", { class: "note" }, "Choisis le premier et le dernier repas à prévoir (une semaine glissante au plus) : le plan est fait d'après ton stock et tu peux changer chaque repas. La liste de courses est ce qui manque pour ces repas, quand ils ne sont pas encore faits."),
    message,
    el("h2", {}, "Liste de courses"),
    listBox,
    el("h2", {}, "Plan"),
    rangeBox,
    planBox,
  );
  void loadAll();
}
