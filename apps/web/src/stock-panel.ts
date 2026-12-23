import { CATEGORIES, CATEGORY_LABELS, SLOTS, UNITS, type Category, type PatchStock, type StoredStockItem, type Unit } from "@diet/shared";
import { addStock, ApiError, deleteStock, getStock, updateStock } from "./api";
import { el } from "./dom";
import { mountSheetsBlock } from "./sheets-panel";
import { barcodesBlock } from "./barcodes-block";
import { mountScanPanel } from "./scan-panel";
import { icon, iconButton } from "./icons";
import { copyButtons, errorText, SLOT_FR, UNIT_FR } from "./shared-ui";

/** Today in the browser's time zone, written like the best-before dates. */
const today = () => new Date().toLocaleDateString("sv-SE");

type Sort = "default" | "name" | "category";
const SORTS: [Sort, string][] = [["default", "Par défaut"], ["name", "Article"], ["category", "Catégorie"]];
let sort: Sort = "default"; // kept while the site stays open

const collator = new Intl.Collator("fr", { sensitivity: "base" });
const rank = (c: Category | undefined) => (c ? CATEGORIES.indexOf(c) : CATEGORIES.length); // without a sheet: last
const byName = (a: StoredStockItem, b: StoredStockItem) => collator.compare(a.name, b.name);
const ORDER: Record<Sort, (a: StoredStockItem, b: StoredStockItem) => number> = {
  // Category, then quantity (what runs out first), then article.
  default: (a, b) => rank(a.category) - rank(b.category) || a.quantity - b.quantity || byName(a, b),
  name: byName,
  category: (a, b) => rank(a.category) - rank(b.category) || byName(a, b),
};
const categoryName = (c: Category | undefined) => (c ? CATEGORY_LABELS[c].charAt(0).toUpperCase() + CATEGORY_LABELS[c].slice(1) : "Sans fiche");

/** The stock: the list, or with `id` the page holding every detail of one line. */
export function mountStockPanel(root: HTMLElement, id?: string) {
  if (id === "scan") return mountScanPanel(root);
  let items: StoredStockItem[] = [];
  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div", { class: "table-wrap" });
  const copy = el("div");
  const toList = () => (location.hash = "stock");
  let sheets: ReturnType<typeof mountSheetsBlock>;

  /** All the details of a line: conservation, date, and the food sheet. Saved together, on the line's food. */
  const editor = (i: StoredStockItem): HTMLElement => {
    const quantity = el("input", { type: "number", min: "0", step: "any", required: true, value: String(i.quantity), ariaLabel: `Quantité de ${i.name}` });
    const keeping = el("select", { ariaLabel: `Conservation de ${i.name}` }, el("option", { value: "long" }, "Longue conservation"), el("option", { value: "fresh" }, "Frais"));
    keeping.value = i.fresh ? "fresh" : "long";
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
    const least = num(i.minQuantity, "Minimum en stock");
    const slotBoxes = SLOTS.map((s) => {
      const box = el("input", { type: "checkbox", checked: i.slots ? i.slots.includes(s) : false, ariaLabel: `${SLOT_FR[s]} pour ${i.name}` });
      return [s, box, el("label", { class: "check" }, box, ` ${SLOT_FR[s]}`)] as const;
    });
    const liked = el("input", { type: "checkbox", checked: !!i.liked, ariaLabel: `${i.name} : aliment aimé` });
    const msg = el("p", { class: "status bad", role: "alert" });
    const save = el("button", { type: "submit" }, "Enregistrer");
    const cancel = el("button", { type: "button", class: "ghost" }, "Retour au stock");
    cancel.onclick = toList;
    const remove = iconButton("trash", `Retirer ${i.name} de la liste`, { cls: "ghost bad", text: "Supprimer" });
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await deleteStock(i.id);
        toList();
      } catch (e) {
        remove.disabled = false;
        msg.textContent = errorText(e);
      }
    };
    const form = el(
      "form",
      { class: "editor" },
      el("div", { class: "grid" },
        field(`Quantité (${u})`, quantity),
        field(`Minimum en stock (${u})`, least, "en dessous, ajouté aux courses"),
        field("Conservation", keeping),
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
      el("p", { class: "actions" }, save, cancel, remove),
    );
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const n = (inp: HTMLInputElement) => (inp.value.trim() === "" ? undefined : Number(inp.value));
      const checked = slotBoxes.filter(([, b]) => b.checked).map(([s]) => s);
      const patch: PatchStock = { expiresOn: date.value === "" ? null : date.value, purchaseLot: n(lot) ?? null, slots: checked.length && checked.length < SLOTS.length ? checked : null, liked: liked.checked, fresh: keeping.value === "fresh", minQuantity: n(least) ?? null };
      // The quantity is only sent when the person changed it, and refused if the stock moved meanwhile.
      if (Number(quantity.value) !== i.quantity) Object.assign(patch, { quantity: Number(quantity.value), expectedQuantity: i.quantity });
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
        await updateStock(i.id, patch);
        toList();
      } catch (e) {
        save.disabled = false;
        msg.textContent = e instanceof ApiError && e.code === "invalid_sheet" ? `Fiche refusée : ${(Array.isArray(e.detail) ? e.detail : []).join(" ; ") || "valeurs incohérentes"}` : errorText(e);
      }
    };
    return form;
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

  const order = el("div", { class: "actions sort", role: "group", ariaLabel: "Trier le stock" });
  const renderOrder = () =>
    order.replaceChildren(
      el("span", { class: "note" }, "Trier : "),
      ...SORTS.map(([key, label]) => {
        const b = el("button", { type: "button", class: key === sort ? "" : "ghost" }, label);
        b.setAttribute("aria-pressed", String(key === sort));
        b.onclick = () => {
          sort = key;
          render();
        };
        return b;
      }),
    );

  const line = (i: StoredStockItem) => {
    const input = el("input", { type: "number", min: "0", step: "any", value: String(i.quantity), ariaLabel: `Quantité de ${i.name}` });
    input.onchange = () => {
      // An empty or invalid field must never mean "0" (used up): put the old value back.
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
    const edit = iconButton("edit", `Modifier ${i.name}`, { cls: "ghost" });
    edit.onclick = () => (location.hash = `stock/${i.id}`);
    const expired = i.expiresOn !== undefined && i.expiresOn < today();
    const short = i.minQuantity !== undefined && i.quantity < i.minQuantity;
    const note = i.quantity <= 0 ? "épuisé" : expired ? "périmé" : short ? "sous le minimum" : null;
    return el("tr", { class: note ? "lack" : "" }, el("td", {}, i.name, note ? el("small", {}, note) : null), el("td", { class: "quantity" }, input, ` ${UNIT_FR[i.unit]}`), el("td", { class: "tool" }, used), el("td", { class: "tool" }, edit));
  };

  const render = () => {
    sheets.update(items);
    if (!items.length) {
      order.replaceChildren();
      list.replaceChildren(el("p", { class: "note" }, "Ton stock est vide. Importe-le depuis l'onglet ", el("a", { href: "#import" }, "Importer"), ", ou ajoute des articles ci-dessus."));
      copy.replaceChildren();
      return;
    }
    renderOrder();
    const sorted = [...items].sort(ORDER[sort]);
    // Sorted by category, each one gets a heading row: the list itself only shows the article and its quantity.
    const body = sorted.flatMap((i, k) => (sort !== "name" && (k === 0 || sorted[k - 1]!.category !== i.category) ? [el("tr", { class: "group" }, el("th", { colSpan: 4 }, categoryName(i.category))), line(i)] : [line(i)]));
    list.replaceChildren(el("table", { class: "rows stock" }, el("tbody", {}, ...body)));
    copy.replaceChildren(copyButtons("stock", () => items));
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

  if (id !== undefined) {
    const page = el("div", {}, el("p", { class: "note" }, "Chargement…"));
    root.append(page);
    void getStock().then(
      (r) => {
        const found = r.items.find((i) => i.id === id);
        const back = el("a", { href: "#stock" }, "Retour au stock");
        page.replaceChildren(...(found ? [el("h1", {}, found.name), editor(found), barcodesBlock(found)] : [el("p", { class: "status bad" }, "Cet article n'existe plus."), el("p", {}, back)]));
      },
      (e) => page.replaceChildren(el("p", { class: "status bad" }, errorText(e))),
    );
    return;
  }

  const sheetsBox = el("div");
  sheets = mountSheetsBlock(sheetsBox, (next) => {
    items = next;
    render();
  });
  root.append(
    el("h1", {}, "Stock"),
    el("p", {}, el("a", { class: "button scan-link", href: "#stock/scan", title: "Scanner des achats", ariaLabel: "Scanner des achats" }, icon("barcode"))),
    sheetsBox,
    form,
    message,
    order,
    list,
    copy,
    el("p", { class: "note" }, "Ce que tu as. Un article à 0 reste dans la liste, en rouge (épuisé) ; « Épuisé » met un article à 0 d'un clic ; le crayon ouvre tous ses paramètres, et la suppression. Donne un « minimum en stock » pour qu'un article soit toujours ajouté aux courses dès qu'il passe dessous (il n'est pas inclus dans la copie). Ajouter un article déjà présent additionne les quantités. Les articles épuisés ne sont pas copiés. Marque « Frais » ce qui se garde peu : les repas composés l'utilisent en premier (surgelé, conserve et sec restent en longue conservation)."),
  );
  void run(getStock);
}
