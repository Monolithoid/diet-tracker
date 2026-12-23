import type { StoredBarcode, StoredStockItem } from "@diet/shared";
import { deleteBarcode, getBarcodes, saveBarcode } from "./api";
import { listenBarcodes } from "./barcode";
import { el, rows } from "./dom";
import { iconButton } from "./icons";
import { errorText, qty, UNIT_FR } from "./shared-ui";

/** The barcodes of one article, on its page. Saved one by one, apart from the rest of the sheet. */
export function barcodesBlock(item: StoredStockItem): HTMLElement {
  const message = el("p", { class: "status bad", role: "alert" });
  const list = el("div");
  const camera = el("div");
  const code = el("input", { type: "text", inputMode: "numeric", pattern: "\\d{4,32}", required: true, placeholder: "code-barres", ariaLabel: "Code-barres" });
  const quantity = el("input", { type: "number", min: "0.001", step: "any", required: true, placeholder: `quantité (${UNIT_FR[item.unit]})`, ariaLabel: "Quantité du paquet" });
  const form = el("form", { class: "invite" }, code, quantity, el("button", { type: "submit" }, "Ajouter le code"));
  const read = el("button", { type: "button", class: "ghost" }, "Lire le code avec la caméra");

  const fill = (value: string) => {
    code.value = value;
    camera.replaceChildren(); // the camera stops with its box
    quantity.focus();
  };
  read.onclick = () => {
    const box = el("div");
    camera.replaceChildren(box);
    listenBarcodes(box, fill, { keys: false }); // the scanner is already listened to
  };

  const render = (all: StoredBarcode[]) => {
    const mine = all.filter((c) => c.itemId === item.id);
    list.replaceChildren(
      mine.length
        ? rows(
            mine.map((c) => {
              const remove = iconButton("trash", `Retirer le code ${c.code}`, { cls: "ghost bad" });
              remove.onclick = () => void run(() => deleteBarcode(c.code));
              return [c.code, qty(c), remove];
            }),
          )
        : el("p", { class: "note" }, "Aucun code pour cet article."),
    );
  };
  const run = async (action: () => Promise<{ barcodes: StoredBarcode[] }>) => {
    message.textContent = "";
    try {
      render((await action()).barcodes);
      return true;
    } catch (e) {
      message.textContent = errorText(e);
      return false;
    }
  };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (await run(() => saveBarcode({ code: code.value, itemId: item.id, quantity: Number(quantity.value) }))) form.reset();
  };

  const block = el("section", {}, el("h2", {}, "Codes-barres"), list, form, el("p", {}, read), camera, message);
  // A scanner fills the code without touching anything; the camera only starts on demand here.
  const keys = el("div");
  block.append(keys);
  listenBarcodes(keys, fill, { camera: false });
  void run(getBarcodes);
  return block;
}
