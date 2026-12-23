/** Small line icons drawn with SVG elements (nothing is parsed from text). */
const NS = "http://www.w3.org/2000/svg";

export type IconName = "play" | "gear" | "trash" | "check" | "next" | "edit" | "die" | "plus" | "meal" | "stock" | "cart" | "import" | "admin" | "format" | "lock" | "barcode" | "install";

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
    case "die": {
      // A board-game die, slightly tilted, as if just thrown.
      const g = node("g", { transform: "rotate(-14 12 12)" });
      g.append(node("rect", { x: "3.5", y: "3.5", width: "17", height: "17", rx: "3.5" }));
      for (const [cx, cy] of [[8, 8], [16, 8], [8, 16], [16, 16]]) g.append(node("circle", { cx: String(cx), cy: String(cy), r: "1.45", fill: "currentColor", stroke: "none" }));
      return [g];
    }
    case "edit":
      return [path("M4 20h4L19 9l-4-4L4 16z"), path("M13.5 6.5l4 4")];
    case "plus":
      return [path("M12 5v14"), path("M5 12h14")];
    case "meal":
      return [path("M7 3v6a2 2 0 0 0 4 0V3"), path("M9 11v10"), path("M17 21V3c-2 1-3.5 3.5-3.5 7 0 1.5 1 2.5 3.5 2.5")];
    case "stock":
      return [path("M3 8l9-5 9 5v8l-9 5-9-5z"), path("M3 8l9 5 9-5"), path("M12 13v8")];
    case "cart":
      return [path("M3 4h2.5l2 11h10l2-8H7"), node("circle", { cx: "9", cy: "19.5", r: "1.5" }), node("circle", { cx: "17", cy: "19.5", r: "1.5" })];
    case "import":
      return [path("M12 4v11"), path("M7.5 10.5L12 15l4.5-4.5"), path("M4 19h16")];
    case "admin":
      return [path("M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z")];
    case "lock":
      return [node("rect", { x: "5", y: "11", width: "14", height: "9", rx: "1.5" }), path("M8 11V8a4 4 0 0 1 8 0v3")];
    case "barcode":
      // Corner marks of a viewfinder around bars.
      return [path("M3 7V5h3M18 5h3v2M21 17v2h-3M6 19H3v-2"), path("M7 8v8M9.5 8v8M13 8v8M17 8v8")];
    case "install":
      return [node("rect", { x: "6", y: "2.5", width: "12", height: "19", rx: "2" }), path("M12 7v8"), path("M9 12l3 3 3-3")];
    case "format":
      return [path("M7 3h7l4 4v14H7z"), path("M14 3v4h4"), path("M9.5 12h5M9.5 16h5")];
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
