import { addDays, PLAN_DAYS, SLOTS, type PlanEntry, type ShoppingLine, type Slot, type StoredMeal } from "@diet/shared";
import { buyChecked, checkShopping, generatePlan, getMeals, getPlan, getShopping, removePlanEntry, setPlanEntry } from "./api";
import { el } from "./dom";
import { errorText, nowDay, qty, SLOT_FR } from "./shared-ui";

const shortDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

/** The plan of the week (made by the site, editable) and the shopping list it gives. */
export function mountShoppingPanel(root: HTMLElement) {
  // Read again at every action: the page may stay open past midnight.
  const today = () => nowDay();
  let meals: StoredMeal[] = [];
  let entries: PlanEntry[] = [];
  let lines: ShoppingLine[] = [];

  const message = el("div", { role: "status" });
  let planSeq = 0; // only the latest plan answer is shown
  const pending = new Set<Promise<unknown>>(); // ticks still on their way
  const planBox = el("div");
  const listBox = el("div");

  const say = (text: string, kind: "ok" | "bad" = "bad", extra: Node[] = []) => message.replaceChildren(el("p", { class: `status ${kind}` }, text), ...extra);
  const fail = (e: unknown) => say(errorText(e));

  const loadShopping = async () => {
    try {
      lines = (await getShopping(today())).lines;
    } catch (e) {
      fail(e);
    }
    renderList();
  };
  const loadAll = async () => {
    try {
      [meals, entries] = await Promise.all([getMeals().then((r) => r.meals), getPlan(today()).then((r) => r.entries)]);
    } catch (e) {
      fail(e);
    }
    renderPlan();
    await loadShopping();
  };

  // ---- Plan ----

  /** One cell of the week table: the meal of a day and a period, changeable. */
  const planCell = (day: string, slot: Slot) => {
    const entry = entries.find((e) => e.day === day && e.slot === slot);
    const select = el("select", { ariaLabel: `${SLOT_FR[slot]} du ${dayLabel(day)}` });
    select.append(el("option", { value: "" }, "—"));
    const mine = meals.filter((m) => m.slots.includes(slot));
    const others = meals.filter((m) => !m.slots.includes(slot));
    const opts = (list: StoredMeal[]) => list.map((m) => el("option", { value: m.id }, m.name));
    select.append(...opts(mine));
    if (others.length) select.append(el("optgroup", { label: "Autres moments" }, ...opts(others)));
    select.value = entry?.mealId ?? "";
    select.disabled = entry?.done ?? false;
    select.onchange = async () => {
      try {
        if (select.value) await setPlanEntry(day, slot, select.value, today());
        else if (entry) await removePlanEntry(day, slot);
        message.replaceChildren();
        const n = ++planSeq;
        const fresh = (await getPlan(today())).entries;
        if (n !== planSeq) return;
        entries = fresh;
      } catch (e) {
        fail(e);
      }
      renderPlan();
      await loadShopping();
    };
    return el("td", { class: entry?.done ? "done" : "" }, select, entry?.done ? el("span", { class: "plan-done" }, "✓ fait") : null);
  };

  const renderPlan = () => {
    const days = Array.from({ length: PLAN_DAYS }, (_, n) => addDays(today(), n));
    const generate = el("button", { type: "button" }, entries.length ? "Refaire le plan" : "Générer le plan de la semaine");
    let armed = false;
    generate.onclick = async () => {
      if (entries.some((e) => !e.done) && !armed) {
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
        say(entries.length ? "Plan fait d'après ton stock et la rotation de 3 jours : change ce que tu veux." : "Aucun repas à planifier : importe des repas d'abord.", entries.length ? "ok" : "bad");
      } catch (e) {
        fail(e);
      }
      renderPlan();
      await loadShopping();
    };
    // Days across, the three meals down: one table, one line per meal, sliding sideways on a small screen.
    const head = el("tr", {}, el("th", { scope: "col" }, ""), ...days.map((d) => el("th", { scope: "col", class: d === today() ? "today" : "" }, shortDay(d))));
    const rows = SLOTS.map((slot) => el("tr", {}, el("th", { scope: "row" }, SLOT_FR[slot]), ...days.map((d) => planCell(d, slot))));
    planBox.replaceChildren(el("p", { class: "actions" }, generate), el("div", { class: "table-wrap plan-table" }, el("table", {}, el("thead", {}, head), el("tbody", {}, ...rows))));
  };

  // ---- Shopping list ----

  const renderList = () => {
    if (!lines.length) {
      listBox.replaceChildren(el("p", { class: "note" }, entries.length ? "Rien à acheter : ton stock couvre le plan." : "Fais d'abord un plan : la liste en découle."));
      return;
    }
    const buy = el("button", { type: "button" }, "Ajouter les cochés au stock");
    buy.disabled = !lines.some((l) => l.checked);
    buy.onclick = async () => {
      buy.disabled = true;
      await Promise.allSettled([...pending]); // a tick just made must be saved before buying
      try {
        const r = await buyChecked(today());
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
    el("p", { class: "note" }, "Le plan des 7 prochains jours (petit-déjeuner, midi, soir) est fait d'après ton stock ; tu peux changer chaque repas. La liste de courses est ce qui manque pour les repas pas encore faits."),
    message,
    el("h2", {}, "Liste de courses"),
    listBox,
    el("h2", {}, "Plan de la semaine"),
    planBox,
  );
  void loadAll();
}
