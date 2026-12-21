import { CATEGORY_LABELS, missingSheets, UNITS, type StoredStockItem, type Unit } from "@diet/shared";
import { addStock, deleteStock, getStock, updateStock } from "./api";
import { el } from "./dom";
import { iconButton } from "./icons";
import { copyButtons, errorText, UNIT_FR } from "./shared-ui";

/** Today in the browser's time zone, written like the best-before dates. */
const today = () => new Date().toLocaleDateString("sv-SE");

export function mountStockPanel(root: HTMLElement) {
  let items: StoredStockItem[] = [];
  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div", { class: "table-wrap" });
  const copy = el("div");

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
    const rows = items.map((i) => {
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
      return el("tr", { class: out || expired ? "lack" : "" }, el("td", {}, i.name, out ? " (épuisé)" : null), el("td", {}, category), el("td", {}, input), el("td", {}, UNIT_FR[i.unit]), el("td", {}, kcal), el("td", {}, keeping), el("td", {}, expiry), el("td", { class: "row-actions" }, used, remove));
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
