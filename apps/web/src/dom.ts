/** Tiny element builder. Text always goes through textContent: pasted text is never read as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], "style" | "children">> & { class?: string } = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const { class: cls, ...rest } = props;
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  Object.assign(node, rest);
  for (const c of children) if (c != null) node.append(c);
  return node;
}

type Cell = Node | string | null | undefined;

/** A table without visible lines, for what would otherwise be a bullet list: one row per entry, the cells aligned. */
export const rows = (entries: Cell[][], cls = "") =>
  el("table", { class: `rows ${cls}`.trim() }, el("tbody", {}, ...entries.map((cells) => el("tr", {}, ...cells.map((c) => el("td", {}, c))))));
