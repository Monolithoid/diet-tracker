import { CATEGORIES, CATEGORY_LABELS, missingSheets, SLOTS, UNITS, type PatchStock, type StoredStockItem, type Unit } from "@diet/shared";
import { addStock, ApiError, deleteStock, getStock, updateStock } from "./api";
import { el } from "./dom";
import { iconButton } from "./icons";
import { copyButtons, errorText, SLOT_FR, UNIT_FR } from "./shared-ui";

/** Today in the browser's time zone, written like the best-before dates. */
const today = () => new Date().toLocaleDateString("sv-SE");

export function mountStockPanel(root: HTMLElement) {
  let items: StoredStockItem[] = [];
  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div", { class: "table-wrap" });
  const copy = el("div");
  let editing: string | null = null; // id of the line whose details are open

  /** All the details of a line: conservation, date, and the food sheet. Saved together, on the line's food. */
  const editor = (i: StoredStockItem): HTMLElement => {
    const num = (v: number | undefined, label: string, extra: Record<string, string> = {}) => el("input", { type: "number", min: "0", step: "any", value: v === undefined ? "" : String(v), ariaLabel: `${label} de ${i.name}`, ...extra });
    const u = UNIT_FR[i.unit];
    const field = (label: string, input: HTMLElement, hint?: string) => el("label", { class: "field" }, el("span", {}, label), input, hint ? el("small", { class: "note" }, hint) : null);
    const date = el("input", { type: "date", value: i.expiresOn ?? "", ariaLabel: `Date de péremption de ${i.name}` });
    const category = el("select", { ariaLabel: `Catégorie de ${i.name}` }, el("option", { value: "" }, "— aucune —"), ...CATEGORIES.map((c) => el("option", { value: c }, CATEGORY_LABELS[c])));
    category.value = i.category ?? "";
    const kcal = num(i.kcal, "Calories");
    const ref = num(i.referenceQuantity, "Quantité de référence");
    const std = num(i.standardPortion, "Portion standard");
    const min = num(i.minPortion, "Portion minimale");
    const max = num(i.maxPortion, "Portion maximale");
    const lot = num(i.purchaseLot, "Lot d'achat");
    const slotBoxes = SLOTS.map((s) => {
      const box = el("input", { type: "checkbox", checked: i.slots ? i.slots.includes(s) : false, ariaLabel: `${SLOT_FR[s]} pour ${i.name}` });
      return [s, box, el("label", { class: "check" }, box, ` ${SLOT_FR[s]}`)] as const;
    });
    const liked = el("input", { type: "checkbox", checked: !!i.liked, ariaLabel: `${i.name} : aliment aimé` });
    const msg = el("p", { class: "status bad", role: "alert" });
    const save = el("button", { type: "submit" }, "Enregistrer");
    const cancel = el("button", { type: "button", class: "ghost" }, "Fermer");
    cancel.onclick = () => {
      editing = null;
      render();
    };
    const form = el(
      "form",
      { class: "editor" },
      el("div", { class: "grid" },
        field("Péremption", date, "vide : pas de date"),
        field("Catégorie", category),
        field(`Calories (kcal)`, kcal),
        field(`pour (${u})`, ref),
        field(`Portion standard (${u})`, std, "au repas"),
        field(`Minimale (${u})`, min),
        field(`Maximale (${u})`, max),
        field(`Lot d'achat (${u})`, lot, "on achète par multiples ; vide : au détail"),
      ),
      el("p", {}, el("span", { class: "note" }, "Moments où il convient (aucun coché : tous) : "), ...slotBoxes.map(([, , l]) => l), el("label", { class: "check" }, liked, " Aimé")),
      msg,
      el("p", { class: "actions" }, save, cancel),
    );
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const n = (inp: HTMLInputElement) => (inp.value.trim() === "" ? undefined : Number(inp.value));
      const checked = slotBoxes.filter(([, b]) => b.checked).map(([s]) => s);
      const patch: PatchStock = { expiresOn: date.value === "" ? null : date.value, purchaseLot: n(lot) ?? null, slots: checked.length && checked.length < SLOTS.length ? checked : null, liked: liked.checked };
      if (category.value) {
        const k = n(kcal);
        const r = n(ref);
        if (k === undefined || r === undefined) {
          msg.textContent = "Donne les calories et la quantité de référence (ex. 34 kcal pour 100 g).";
          return;
        }
        Object.assign(patch, { category: category.value as PatchStock["category"], kcal: k, referenceQuantity: r }, n(std) === undefined ? {} : { standardPortion: n(std) }, n(min) === undefined ? {} : { minPortion: n(min) }, n(max) === undefined ? {} : { maxPortion: n(max) });
      } else if (i.category) {
        msg.textContent = "Une catégorie est nécessaire pour garder la fiche.";
        return;
      } else {
        delete patch.liked;
        delete patch.slots;
        delete patch.purchaseLot;
      }
      save.disabled = true;
      try {
        items = (await updateStock(i.id, patch)).items;
        editing = null;
        message.textContent = "";
        render();
      } catch (e) {
        save.disabled = false;
        msg.textContent = e instanceof ApiError && e.code === "invalid_sheet" ? `Fiche refusée : ${(Array.isArray(e.detail) ? e.detail : []).join(" ; ") || "valeurs incohérentes"}` : errorText(e);
      }
    };
    return el("td", { colSpan: 8 }, form);
  };

  const run = async (action: () => Promise<{ items: StoredStockItem[] }>) => {
    message.textContent = "";
    try {
      items = (await action()).items;
      render();
    } catch (e) {
      message.textContent = errorText(e);
      // Whatever refused the change (stale value, line gone...): show what is really there now.
      items = await getStock().then((r) => r.items, () => items);
      render();
    }
  };

  const render = () => {
    if (!items.length) {
      list.replaceChildren(el("p", { class: "note" }, "Ton stock est vide. Importe-le depuis l'onglet ", el("a", { href: "#import" }, "Importer"), ", ou ajoute des articles ci-dessous."));
      copy.replaceChildren();
      return;
    }
    const rows = items.flatMap((i) => {
      const input = el("input", { type: "number", min: "0", step: "any", value: String(i.quantity), ariaLabel: `Quantité de ${i.name}` });
      input.onchange = () => {
        // An empty or invalid field must never mean "0" (which removes the line): put the old value back.
        if (input.value.trim() === "" || !input.checkValidity()) {
          input.value = String(i.quantity);
          return;
        }
        void run(() => updateStock(i.id, { quantity: Number(input.value), expectedQuantity: i.quantity }));
      };
      const used = el("button", { type: "button", class: "ghost" }, "Épuisé");
      used.title = "Mettre à 0 : l'article reste dans la liste";
      used.disabled = i.quantity <= 0;
      used.onclick = () => void run(() => updateStock(i.id, { quantity: 0, expectedQuantity: i.quantity }));
      const edit = iconButton("edit", `Modifier les détails de ${i.name}`, { cls: "ghost" });
      edit.setAttribute("aria-expanded", String(editing === i.id));
      edit.onclick = () => {
        editing = editing === i.id ? null : i.id;
        render();
      };
      const remove = iconButton("trash", `Retirer ${i.name} de la liste`, { cls: "ghost bad" });
      remove.onclick = () => void run(() => deleteStock(i.id));
      const keeping = el("select", { ariaLabel: `Conservation de ${i.name}` }, el("option", { value: "long" }, "Longue conservation"), el("option", { value: "fresh" }, "Frais"));
      keeping.value = i.fresh ? "fresh" : "long";
      keeping.onchange = () => void run(() => updateStock(i.id, { fresh: keeping.value === "fresh" }));
      const out = i.quantity <= 0;
      const category = i.category ? CATEGORY_LABELS[i.category] : "—";
      const kcal = i.kcal !== undefined && i.referenceQuantity !== undefined ? `${i.kcal} kcal / ${i.referenceQuantity} ${UNIT_FR[i.unit]}` : "—";
      const expired = i.expiresOn !== undefined && i.expiresOn < today();
      const expiry = i.expiresOn ? (expired ? `${i.expiresOn} (périmé)` : i.expiresOn) : "—";
      const row = el("tr", { class: out || expired ? "lack" : "" }, el("td", {}, i.name, out ? " (épuisé)" : null), el("td", {}, category), el("td", {}, input), el("td", {}, UNIT_FR[i.unit]), el("td", {}, kcal), el("td", {}, keeping), el("td", {}, expiry), el("td", { class: "row-actions" }, used, edit, remove));
      return editing === i.id ? [row, el("tr", { class: "editing" }, editor(i))] : [row];
    });
    list.replaceChildren(el("table", {}, el("thead", {}, el("tr", {}, ...["Article", "Catégorie", "Quantité", "Unité", "Calories", "Conservation", "Péremption", ""].map((h) => el("th", {}, h)))), el("tbody", {}, ...rows)));
    const lacking = missingSheets(items).length;
    copy.replaceChildren(
      ...(lacking ? [el("p", { class: "note" }, `${lacking} article(s) sans fiche. `, el("a", { href: "#sheets" }, "Compléter les fiches"))] : []),
      copyButtons("stock", () => items),
    );
  };

  const name = el("input", { type: "text", required: true, maxLength: 80, placeholder: "article (ex. riz)", ariaLabel: "Nom de l'article", autocomplete: "off" });
  const quantity = el("input", { type: "number", required: true, min: "0.001", step: "any", placeholder: "quantité", ariaLabel: "Quantité à ajouter" });
  const unit = el("select", { ariaLabel: "Unité" }, ...UNITS.map((u) => el("option", { value: u }, UNIT_FR[u])));
  const fresh = el("input", { type: "checkbox" });
  const submit = iconButton("plus", "Ajouter au stock", { type: "submit", cls: "big" });
  const form = el("form", { class: "invite" }, name, quantity, unit, el("label", { class: "check" }, fresh, " frais"), submit);
  form.onsubmit = (ev) => {
    ev.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    void run(() => addStock({ name: name.value.trim(), quantity: Number(quantity.value), unit: unit.value as Unit, ...(fresh.checked ? { fresh: true } : {}) })).then(() => {
      submit.disabled = false;
      if (!message.textContent) {
        name.value = "";
        quantity.value = "";
        fresh.checked = false;
      }
    });
  };

  root.append(
    el("h1", {}, "Stock"),
    el("p", { class: "note" }, "Ce que tu as. Un article à 0 reste dans la liste, en rouge (épuisé) ; « Épuisé » met un article à 0 d'un clic ; la corbeille le supprime. Ajouter un article déjà présent additionne les quantités. Les articles épuisés ne sont pas copiés. Marque « Frais » ce qui se garde peu : les repas composés l'utilisent en premier (surgelé, conserve et sec restent en longue conservation)."),
    form,
    message,
    list,
    copy,
  );
  void run(getStock);
}
