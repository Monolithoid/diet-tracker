import type { z } from "zod";

export interface FormatIssue {
  /** Where: a JSON path such as `meals[0].ingredients[1].unit`, or `ligne 12` for Markdown. */
  path: string;
  message: string;
}

const TYPE_FR: Record<string, string> = { number: "un nombre", int: "un nombre entier", string: "du texte", array: "une liste", object: "un objet", boolean: "vrai ou faux" };

/** "a, b ou c" */
const orList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ou ${xs[xs.length - 1]}`);

export function pathOf(p: PropertyKey[]): string {
  return p.reduce<string>((acc, k) => (typeof k === "number" ? `${acc}[${k}]` : acc ? `${acc}.${String(k)}` : String(k)), "");
}

function describe(issue: z.core.$ZodIssue): string {
  const i = issue as z.core.$ZodIssue & Record<string, unknown>;
  switch (issue.code) {
    case "invalid_type":
      if (/received undefined/.test(issue.message)) return "champ obligatoire manquant";
      return `attendu : ${TYPE_FR[String(i.expected)] ?? String(i.expected)}`;
    case "too_small":
      if (i.origin === "string") return Number(i.minimum) <= 1 ? "ne peut pas être vide" : `au moins ${i.minimum} caractères`;
      if (i.origin === "array") return `au moins ${i.minimum} élément(s)`;
      return `doit être au moins ${i.minimum}`;
    case "too_big":
      if (i.origin === "string") return `au plus ${i.maximum} caractères`;
      if (i.origin === "array") return `au plus ${i.maximum} éléments`;
      return `doit être au plus ${i.maximum}`;
    case "invalid_value":
      return `valeur attendue : ${orList((i.values as unknown[]).map((v) => JSON.stringify(v)))}`;
    case "invalid_format":
      return issue.message === "Invalid string: must match pattern /^[^\\p{Cc}]+$/u" ? "ne doit pas contenir de retour à la ligne ni de caractère de contrôle" : issue.message;
    case "unrecognized_keys":
      return `champ inconnu : ${(i.keys as string[]).join(", ")}`;
    default:
      return issue.message;
  }
}

export function fromZod(error: z.ZodError): FormatIssue[] {
  return error.issues.map((i) => ({ path: pathOf(i.path), message: describe(i) }));
}

const FIELD_FR: Record<string, string> = {
  format: "format", meals: "repas", items: "stock", name: "nom", slots: "moments", ingredients: "ingrédients",
  quantity: "quantité", unit: "unité",
};
const NOUN_FR: Record<string, string> = { meals: "repas", items: "article", ingredients: "ingrédient", slots: "moment" };

/** `meals[1].ingredients[2].unit` -> `repas n°2, ingrédient n°3, unité`. Markdown paths (`ligne 4`) pass through. */
export function humanPath(path: string): string {
  if (!path || /^ligne /.test(path)) return path;
  const parts: string[] = [];
  for (const seg of path.split(".")) {
    const m = /^([^[]+)((?:\[\d+\])*)$/.exec(seg);
    if (!m) { parts.push(seg); continue; }
    const key = m[1]!;
    const idx = [...m[2]!.matchAll(/\[(\d+)\]/g)].map((x) => Number(x[1]) + 1);
    if (idx.length) parts.push(`${NOUN_FR[key] ?? key} n°${idx.join(".")}`);
    else parts.push(FIELD_FR[key] ?? key);
  }
  return parts.join(", ");
}

/** One readable line per issue. */
export function formatIssue(i: FormatIssue): string {
  const where = humanPath(i.path);
  return where ? `${where} : ${i.message}` : i.message;
}
