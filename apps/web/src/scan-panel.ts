import type { StoredBarcode, StoredStockItem } from "@diet/shared";
import { getBarcodes, getStock, saveBarcode, scanIntoStock } from "./api";
import { listenBarcodes } from "./barcode";
import { el, rows } from "./dom";
import { errorText, nowDay, qty, UNIT_FR } from "./shared-ui";

/** Scanning purchases one after the other, then adding them all to the stock at once. */
export function mountScanPanel(root: HTMLElement) {
  let codes: StoredBarcode[] = [];
  let items: StoredStockItem[] = [];
  const counts = new Map<string, number>(); // known codes scanned, in the order first seen
  const unknown: string[] = [];
  let ready = false;
  const early: string[] = []; // read before the known codes arrived

  const camera = el("div");
  const message = el("div", { role: "status" });
  const unknownBox = el("div");
  const listBox = el("div");
  const validate = el("button", { type: "button" }, "Ajouter au stock");

  const say = (text: string, kind: "ok" | "bad", extra: Node[] = []) => message.replaceChildren(el("p", { class: `status ${kind}` }, text), ...extra);
  const known = (code: string) => codes.find((c) => c.code === code);
  const count = (code: string, by: number) => {
    const n = (counts.get(code) ?? 0) + by;
    if (n > 0) counts.set(code, n);
    else counts.delete(code);
    renderList();
  };

  const onCode = (code: string) => {
    if (!ready) return void early.push(code);
    message.replaceChildren();
    if (known(code)) count(code, 1);
    else if (!unknown.includes(code)) {
      unknown.push(code);
      if (unknown.length === 1) renderUnknown();
    }
  };

  const renderList = () => {
    const lines = [...counts].map(([code, n]) => {
      const c = known(code)!;
      const less = el("button", { type: "button", class: "ghost", ariaLabel: `Retirer un paquet de ${c.name}` }, "−");
      less.onclick = () => count(code, -1);
      const more = el("button", { type: "button", class: "ghost", ariaLabel: `Ajouter un paquet de ${c.name}` }, "+");
      more.onclick = () => count(code, 1);
      return [el("span", {}, c.name, el("small", { class: "note" }, `${n} × ${qty(c)}`)), `+${qty({ quantity: Math.round(n * c.quantity * 1000) / 1000, unit: c.unit })}`, less, more];
    });
    listBox.replaceChildren(lines.length ? rows(lines) : el("p", { class: "note" }, "Rien de scanné pour le moment."));
    const packs = [...counts.values()].reduce((a, b) => a + b, 0);
    validate.textContent = packs ? `Ajouter au stock (${packs} paquet${packs > 1 ? "s" : ""})` : "Ajouter au stock";
    validate.disabled = !packs;
  };

  /** The first code nothing is known about: which article, how much in the packet. Remembered for next time. */
  const renderUnknown = () => {
    const code = unknown[0];
    if (code === undefined) return unknownBox.replaceChildren();
    const next = () => {
      unknown.shift();
      renderUnknown();
    };
    const ignore = el("button", { type: "button", class: "ghost" }, "Ignorer");
    ignore.onclick = next;
    const title = el("strong", {}, `Code inconnu : ${code}`);
    if (!items.length) return unknownBox.replaceChildren(el("div", { class: "suggest" }, title, el("p", {}, "Ajoute d'abord l'article au ", el("a", { href: "#stock" }, "stock"), "."), ignore));
    const article = el("select", { ariaLabel: "Article" }, el("option", { value: "" }, "— article —"), ...items.map((i) => el("option", { value: i.id }, `${i.name} (${UNIT_FR[i.unit]})`)));
    article.required = true;
    const quantity = el("input", { type: "number", min: "0.001", step: "any", required: true, ariaLabel: "Quantité du paquet", placeholder: "quantité du paquet" });
    const keep = el("button", { type: "submit" }, "Retenir et ajouter");
    const form = el("form", { class: "suggest invite" }, title, article, quantity, keep, ignore);
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      keep.disabled = true;
      try {
        codes = (await saveBarcode({ code, itemId: article.value, quantity: Number(quantity.value) })).barcodes;
        count(code, 1);
        next();
      } catch (e) {
        keep.disabled = false;
        say(errorText(e), "bad");
      }
    };
    unknownBox.replaceChildren(form);
  };

  validate.onclick = async () => {
    validate.disabled = true;
    const sent = [...counts].map(([code, n]) => ({ code, count: n }));
    try {
      const r = await scanIntoStock({ lines: sent, day: nowDay() });
      // Only what was sent leaves the list: something scanned meanwhile stays.
      for (const l of sent) count(l.code, -l.count);
      items = r.items;
      say(`${r.added} article(s) ajouté(s) au stock.`, "ok", r.skipped.length ? [rows(r.skipped.map((s) => [`« ${s.name} » non ajouté`, s.reason]), "issues")] : []);
    } catch (e) {
      say(errorText(e), "bad");
      renderList();
    }
  };

  renderList();
  root.append(
    el("h1", {}, "Scanner des achats"),
    el("p", {}, el("a", { href: "#stock" }, "Retour au stock")),
    camera,
    el("p", { class: "note" }, "Une douchette marche en même temps : scanne, sans rien toucher."),
    message,
    unknownBox,
    listBox,
    el("p", { class: "actions" }, validate),
  );
  listenBarcodes(camera, onCode);
  Promise.all([getBarcodes(), getStock()]).then(
    ([b, s]) => {
      codes = b.barcodes;
      items = s.items;
      ready = true;
      early.splice(0).forEach(onCode);
    },
    (e) => say(errorText(e), "bad"),
  );
}
