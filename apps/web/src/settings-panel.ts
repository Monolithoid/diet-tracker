import {
  CATEGORIES,
  CATEGORY_LABELS,
  KCAL_PER_POINT,
  SETTINGS_FORMAT,
  STRUCTURES_FORMAT,
  dailyBudget,
  type Category,
  type Me,
  type SettingsResponse,
  type Structure,
  type StructureKey,
} from "@diet/shared";
import { ApiError, deleteMe, getSettings, importSettings, importStructures, saveProfile } from "./api";
import { el } from "./dom";
import { errorText } from "./shared-ui";

const SLOT_BUDGETS = [
  ["breakfast", "Petit-déjeuner"],
  ["lunch", "Déjeuner"],
  ["dinner", "Dîner"],
] as const;
const STRUCTURE_TITLES: [StructureKey, string][] = [
  ["breakfast", "Petit-déjeuner"],
  ["meal", "Déjeuner et dîner"],
];

/** Budgets and tolerance: what a meal may weigh, in points (1 point = 50 kcal). Health data: only shown to its owner. */
function budgetsBox(cur: SettingsResponse, onSaved: (r: SettingsResponse) => void): HTMLElement {
  const num = (value: number, min: number, max: number, label: string) => el("input", { type: "number", min: String(min), max: String(max), step: "1", value: String(value), required: true, ariaLabel: label });
  const inputs = Object.fromEntries(SLOT_BUDGETS.map(([k, label]) => [k, num(cur.settings.budgets[k], 1, 200, `Budget ${label.toLowerCase()} en points`)])) as Record<(typeof SLOT_BUDGETS)[number][0], HTMLInputElement>;
  const tolerance = el("input", { type: "number", min: "0", max: "50", step: "1", value: String(cur.settings.tolerance), required: true, ariaLabel: "Tolérance en pourcentage" });
  const expenditure = el("input", { type: "number", min: "800", max: "10000", step: "50", value: cur.settings.dailyExpenditure === undefined ? "" : String(cur.settings.dailyExpenditure), placeholder: "non utilisée", ariaLabel: "Dépense journalière moyenne en kcal" });
  const deficit = el("input", { type: "number", min: "0", max: "2000", step: "50", value: String(cur.settings.deficit ?? 0), required: true, ariaLabel: "Déficit en kcal" });
  const split = el("select", { ariaLabel: "Aliments par répartition" }, ...[2, 3, 4].map((n) => el("option", { value: String(n) }, String(n))));
  split.value = String(cur.settings.foodsPerSplit);
  const total = el("p", { class: "note", role: "status" });
  const msg = el("p", { class: "status", role: "status" });
  const refresh = () => {
    const sum = dailyBudget({ breakfast: Number(inputs.breakfast.value) || 0, lunch: Number(inputs.lunch.value) || 0, dinner: Number(inputs.dinner.value) || 0 });
    total.textContent = `Budget journalier : ${sum} points (${sum * KCAL_PER_POINT} kcal). Calculé, jamais saisi.`;
  };
  for (const i of Object.values(inputs)) i.oninput = refresh;
  refresh();
  const form = el(
    "form",
    { class: "points" },
    el("h2", {}, "Budget de points"),
    el("p", { class: "note" }, `1 point = ${KCAL_PER_POINT} kcal. Chaque repas proposé vise son budget, à la tolérance près.`),
    ...SLOT_BUDGETS.map(([k, label]) => el("label", {}, `${label} : `, inputs[k], " points")),
    total,
    el("label", {}, "Tolérance : ", tolerance, " %"),
    el("label", {}, "Aliments par répartition (courses) : ", split),
    el("h3", {}, "Dîner selon la dépense"),
    el("p", { class: "note" }, "Avec une dépense moyenne, le dîner n'a plus de budget fixe : c'est la dépense du jour, moins le déficit, moins les points du petit-déjeuner et du déjeuner. Tu peux changer la dépense d'un jour dans la proposition du dîner. Laisse vide pour garder le budget fixe."),
    el("p", { class: "note" }, "Le déficit est retiré à parts égales de chaque repas : 300 kcal = 6 points, soit 2 points de moins par repas."),
    el("label", {}, "Dépense journalière moyenne : ", expenditure, " kcal"),
    el("label", {}, "Déficit : ", deficit, " kcal"),
    el("button", { type: "submit" }, "Enregistrer"),
    msg,
  );
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    msg.className = "status";
    try {
      const r = await importSettings({
        format: SETTINGS_FORMAT,
        budgets: { breakfast: Number(inputs.breakfast.value), lunch: Number(inputs.lunch.value), dinner: Number(inputs.dinner.value) },
        tolerance: Number(tolerance.value),
        foodsPerSplit: Number(split.value),
        dailyExpenditure: expenditure.value === "" ? null : Number(expenditure.value), // empty: the dinner goes back to its fixed budget
        deficit: Number(deficit.value),
      });
      onSaved(r);
      msg.className = "status ok";
      msg.textContent = "Enregistré.";
    } catch (e) {
      msg.className = "status bad";
      msg.textContent = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]).join(" ; ") : errorText(e);
    }
  };
  return form;
}

/** What a meal is made of: per category, how many foods and its share of the budget. The shares must add up to 100. */
function structuresBox(cur: SettingsResponse, onSaved: (r: SettingsResponse) => void): HTMLElement {
  const msg = el("p", { class: "status", role: "status" });
  const rows = new Map<StructureKey, Map<Category, { use: HTMLInputElement; min: HTMLInputElement; max: HTMLInputElement; share: HTMLInputElement }>>();
  const totals = new Map<StructureKey, HTMLElement>();
  const field = (value: number, label: string, step = "1") => el("input", { type: "number", min: "0", max: "100", step, value: String(value), ariaLabel: label });

  const read = (k: StructureKey): Structure =>
    CATEGORIES.flatMap((c) => {
      const r = rows.get(k)!.get(c)!;
      return r.use.checked ? [{ category: c, min: Number(r.min.value), max: Number(r.max.value), share: Number(r.share.value) }] : [];
    });
  const refresh = (k: StructureKey) => {
    const sum = read(k).reduce((n, e) => n + e.share, 0);
    totals.get(k)!.textContent = `Total des parts : ${Math.round(sum * 100) / 100} % ${Math.abs(sum - 100) < 0.005 ? "" : "(doit faire 100 %)"}`;
  };

  const tables = STRUCTURE_TITLES.map(([k, title]) => {
    const map = new Map<Category, { use: HTMLInputElement; min: HTMLInputElement; max: HTMLInputElement; share: HTMLInputElement }>();
    rows.set(k, map);
    const body = CATEGORIES.map((c) => {
      const e = cur.structures[k].find((x) => x.category === c);
      const use = el("input", { type: "checkbox", checked: !!e, ariaLabel: `${CATEGORY_LABELS[c]} dans ${title}` });
      const f = { use, min: field(e?.min ?? 0, `Minimum d'aliments, ${CATEGORY_LABELS[c]}`), max: field(e?.max ?? 1, `Maximum d'aliments, ${CATEGORY_LABELS[c]}`), share: field(e?.share ?? 0, `Part du budget, ${CATEGORY_LABELS[c]}`, "any") };
      map.set(c, f);
      for (const i of Object.values(f)) i.oninput = () => refresh(k);
      return el("tr", {}, el("td", {}, use), el("td", {}, CATEGORY_LABELS[c]), el("td", {}, f.min), el("td", {}, f.max), el("td", {}, f.share, " %"));
    });
    const total = el("p", { class: "note", role: "status" });
    totals.set(k, total);
    refresh(k);
    return [el("h3", {}, title), el("div", { class: "table-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, ...["", "Catégorie", "Min.", "Max.", "Part"].map((h) => el("th", {}, h)))), el("tbody", {}, ...body))), total];
  });

  const save = el("button", { type: "submit" }, "Enregistrer les structures");
  const form = el("form", { class: "points" }, el("h2", {}, "Structure des repas"), el("p", { class: "note" }, "Coche les catégories d'un repas, avec le nombre d'aliments (min. et max.) et sa part du budget. Le déjeuner et le dîner partagent la même structure."), ...tables.flat(), save, msg);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    msg.className = "status";
    try {
      const r = await importStructures({ format: STRUCTURES_FORMAT, structures: { breakfast: read("breakfast"), meal: read("meal") } });
      onSaved(r);
      msg.className = "status ok";
      msg.textContent = "Enregistré.";
    } catch (e) {
      msg.className = "status bad";
      msg.textContent = e instanceof ApiError && e.code === "invalid_document" && Array.isArray(e.detail) ? (e.detail as string[]).join(" ; ") : errorText(e);
    }
  };
  return form;
}

/** Loaded on its own: the profile and the account stay usable if this part fails. */
function pointsSection(): HTMLElement {
  const box = el("section", { class: "points-section" });
  const load = async () => {
    try {
      const cur = await getSettings();
      box.replaceChildren(budgetsBox(cur, () => undefined), structuresBox(cur, () => undefined));
    } catch (e) {
      box.replaceChildren(el("p", { class: "status bad" }, errorText(e)));
    }
  };
  void load();
  return box;
}

function profileBox(me: Me, onSaved: (m: Me) => void): HTMLElement {
  const nick = el("input", { type: "text", maxLength: 30, value: me.nickname ?? "", placeholder: me.name ?? "surnom", ariaLabel: "Surnom" });
  const avatar = el("input", { type: "text", class: "avatar-input", maxLength: 8, value: me.avatar ?? "", placeholder: "🙂", ariaLabel: "Avatar (un emoji)" });
  const msg = el("p", { class: "status", role: "status" });
  const form = el(
    "form",
    { class: "profile" },
    el("label", {}, "Surnom"),
    el(
      "div",
      { class: "nick" },
      me.picture ? el("img", { class: "photo", src: me.picture, alt: "", referrerPolicy: "no-referrer" }) : null,
      nick,
      el("button", { type: "submit" }, "Enregistrer"),
    ),
    el("small", { class: "hint" }, "Affiché dans le menu à la place de ton nom Google. Vide : ton nom Google."),
    el("label", {}, "Avatar"),
    el("div", { class: "nick" }, avatar),
    el("small", { class: "hint" }, "Un emoji. L'administrateur voit ton surnom et cet avatar, jamais ton nom ni ta photo."),
    msg,
  );
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    msg.className = "status";
    try {
      onSaved(await saveProfile(nick.value.trim() || null, avatar.value.trim() || null));
      msg.className = "status ok";
      msg.textContent = "Enregistré.";
    } catch {
      msg.className = "status bad";
      msg.textContent = "Enregistrement impossible.";
    }
  };
  return form;
}

function deleteAccountBox(me: Me): HTMLElement {
  const input = el("input", { type: "email", placeholder: me.email, ariaLabel: "Ton adresse e-mail pour confirmer", autocomplete: "off" });
  const msg = el("p", { class: "status bad", role: "alert" });
  const form = el(
    "form",
    { hidden: true },
    el("p", {}, `Tape ton adresse (${me.email}) pour confirmer.`),
    input,
    el("button", { type: "submit", class: "danger" }, "Supprimer définitivement"),
    msg,
  );
  const ask = el("button", { type: "button", class: "ghost bad" }, "Supprimer mon compte");
  ask.onclick = () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await deleteMe(input.value);
      location.href = "/";
    } catch (e) {
      msg.textContent =
        e instanceof ApiError && e.code === "last_admin" ? "Tu es le dernier administrateur : nomme-en un autre d'abord." : "Adresse incorrecte ou suppression impossible.";
    }
  };
  return el(
    "section",
    { class: "delete" },
    el("h2", {}, "Supprimer mon compte"),
    el("p", {}, "Efface définitivement tes repas, ton stock, ta liste de courses et ton accès. Pour revenir, il faudra être réinvité."),
    ask,
    form,
  );
}

export function mountSettingsPanel(root: HTMLElement, me: Me, onProfile: (m: Me) => void) {
  root.append(el("h1", {}, "Réglages"), profileBox(me, onProfile), pointsSection(), deleteAccountBox(me));
}
