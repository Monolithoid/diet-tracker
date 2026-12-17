/** Small line icons drawn with SVG elements (nothing is parsed from text). */
const NS = "http://www.w3.org/2000/svg";

export type IconName = "play" | "gear" | "trash" | "check" | "next" | "plus";

const node = (tag: string, attrs: Record<string, string>) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const path = (d: string) => node("path", { d });

function shapes(name: IconName): Element[] {
  switch (name) {
    case "play":
      return [node("path", { d: "M7 4.5v15l13-7.5z", fill: "currentColor" })];
    case "gear": {
      const teeth = Array.from({ length: 8 }, (_, k) => {
        const a = (k * Math.PI) / 4;
        const p = (r: number) => `${(12 + r * Math.cos(a)).toFixed(2)} ${(12 + r * Math.sin(a)).toFixed(2)}`;
        return path(`M${p(7)}L${p(10.2)}`);
      });
      return [...teeth, node("circle", { cx: "12", cy: "12", r: "6.2" }), node("circle", { cx: "12", cy: "12", r: "2.4" })];
    }
    case "trash":
      return [path("M4 7h16"), path("M9 7V4h6v3"), path("M6 7l1 13h10l1-13"), path("M10 11v6"), path("M14 11v6")];
    case "check":
      return [path("M5 12.5l4.5 4.5L19 7.5")];
    case "next":
      return [path("M4 12h11"), path("M11 7l5 5-5 5"), path("M20 6v12")];
    case "plus":
      return [path("M12 5v14"), path("M5 12h14")];
  }
}

export function icon(name: IconName): SVGSVGElement {
  const svg = node("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false", class: "ico" }) as SVGSVGElement;
  svg.append(...shapes(name));
  return svg;
}

/** Puts an icon (and an optional visible text) in a button; `label` names it for screen readers and the tooltip. */
export function setIconButton(btn: HTMLButtonElement, name: IconName, label: string, text?: string) {
  btn.classList.add("icon");
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.replaceChildren(icon(name), ...(text ? [document.createTextNode(text)] : []));
}

export function iconButton(name: IconName, label: string, opts: { text?: string; cls?: string; type?: "button" | "submit" } = {}): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = opts.type ?? "button";
  if (opts.cls) b.classList.add(...opts.cls.split(" "));
  setIconButton(b, name, label, opts.text);
  return b;
}
