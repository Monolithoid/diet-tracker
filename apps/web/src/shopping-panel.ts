import { addDays, inRange, MAX_RANGE_MEALS, PLAN_DAYS, pointFromIndex, pointIndex, slotForHour, SLOTS, type MealPoint, type PlanEntry, type PlanRange, type ShoppingLine, type Slot, type StoredMeal } from "@diet/shared";
import { buyChecked, checkShopping, generatePlan, getMeals, getPlan, getShopping, putRange, removePlanEntry, setPlanEntry } from "./api";
import { el } from "./dom";
import { errorText, nowDay, qty, SLOT_FR } from "./shared-ui";

const SHORT: Record<Slot, string> = { breakfast: "Matin", lunch: "Midi", dinner: "Soir" };
const at = (day: string) => new Date(`${day}T12:00:00`);
const dayLabel = (day: string) => at(day).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const dayShort = (day: string) => at(day).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
const pointLabel = (p: MealPoint) => `${dayShort(p.day)} ${SLOT_FR[p.slot]}`;
const LAST = PLAN_DAYS * 3 - 1; // the grid is a sliding week: 21 meals, numbered 0..20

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
  let range: PlanRange | null = null;
  let base = today(); // first day of the week shown
  const baseIndex = () => pointIndex({ day: base, slot: "breakfast" });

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
      lines = (await getShopping()).lines;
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

  /** From now to the end of the week, unless the person already chose something that is not over. */
  const defaultRange = (): PlanRange => {
    const start = nowPoint();
    return { start, end: pointFromIndex(Math.min(pointIndex(start) + LAST, pointIndex({ day: start.day, slot: "breakfast" }) + LAST)) };
  };

  const save = async (next: PlanRange) => {
    try {
      const r = await putRange(next);
      range = r.range;
      entries = r.entries;
      message.replaceChildren();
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
      if (!range || pointIndex(range.end) < pointIndex(nowPoint())) {
        // Nothing chosen yet, or everything chosen is over: propose from now on.
        range = (await putRange(defaultRange())).range;
        await reloadPlan();
      }
      base = range!.start.day;
    } catch (e) {
      fail(e);
    }
    renderAll();
    await loadShopping();
  };

  // ---- Choosing the meals to plan ----

  /** Relative numbers 0..20 of the first and last meal in the week shown. */
  const rel = (p: MealPoint) => pointIndex(p) - baseIndex();

  const renderRange = () => {
    if (!range) return;
    const first = Math.max(0, Math.min(LAST, rel(range.start)));
    const last = Math.max(first, Math.min(LAST, rel(range.end)));
    const slider = (label: string, value: number, onChange: (v: number) => void) => {
      const input = el("input", { type: "range", min: "0", max: String(LAST), step: "1", value: String(value), ariaLabel: label });
      const out = el("output", {}, pointLabel(pointFromIndex(baseIndex() + value)));
      input.oninput = () => (out.textContent = pointLabel(pointFromIndex(baseIndex() + Number(input.value))));
      input.onchange = () => onChange(Number(input.value));
      return el("label", { class: "range-row" }, el("span", {}, label), input, out);
    };
    const commit = (f: number, l: number) => void save({ start: pointFromIndex(baseIndex() + f), end: pointFromIndex(baseIndex() + l) });
    // Moving the week: keep what is still inside, or take the whole new week if nothing is.
    const move = (day: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < today()) return;
      const oldRange = range!;
      base = day;
      const lo = baseIndex();
      const keep = pointIndex(oldRange.end) >= lo && pointIndex(oldRange.start) <= lo + LAST;
      const f = keep ? Math.max(lo, pointIndex(oldRange.start)) : lo;
      const l = keep ? Math.min(lo + LAST, pointIndex(oldRange.end)) : lo + LAST;
      void save({ start: pointFromIndex(f), end: pointFromIndex(l) });
    };
    const date = el("input", { type: "date", value: base, min: today(), ariaLabel: "Premier jour affiché" });
    date.onchange = () => move(date.value);
    const prev = el("button", { type: "button", class: "ghost" }, "‹ jour");
    const next = el("button", { type: "button", class: "ghost" }, "jour ›");
    prev.disabled = base <= today();
    prev.onclick = () => move(addDays(base, -1));
    next.onclick = () => move(addDays(base, 1));
    const count = last - first + 1;
    rangeBox.replaceChildren(
      el("p", { class: "range-days" }, el("span", {}, "Semaine qui commence le "), date, prev, next),
      slider("Premier repas", first, (v) => commit(v, Math.max(v, last))),
      slider("Dernier repas", last, (v) => commit(Math.min(v, first), v)),
      el("p", { class: "note" }, `${count} repas à planifier, du ${pointLabel(pointFromIndex(baseIndex() + first))} au ${pointLabel(pointFromIndex(baseIndex() + last))} (au plus ${MAX_RANGE_MEALS}, une semaine glissante). Pars en vacances ou fais tes courses en avance : choisis le premier et le dernier repas.`),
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
    const days = Array.from({ length: PLAN_DAYS }, (_, n) => addDays(base, n));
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

  const renderList = () => {
    if (!lines.length) {
      listBox.replaceChildren(el("p", { class: "note" }, entries.length ? "Rien à acheter : ton stock couvre ces repas." : "Fais d'abord un plan : la liste en découle."));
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
          return el("li", {}, el("label", {}, box, ` ${qty(l)} ${l.name}`));
        }),
      ),
      el("p", { class: "actions" }, buy),
      el("p", { class: "note" }, "Coche ce que tu as acheté : « Ajouter les cochés au stock » l'ajoute au stock, et la ligne disparaît de la liste."),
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
