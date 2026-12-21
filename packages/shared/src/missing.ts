import { CATEGORIES, CATEGORY_LABELS, type Category } from "./points";
import type { StoredStockItem } from "./api";
import type { Structures } from "./structures";

/** Stock lines whose food has no sheet yet: the composer ignores them until they get one. */
export const missingSheets = (items: StoredStockItem[]): StoredStockItem[] => items.filter((i) => i.category === undefined);

/**
 * Categories a structure asks for (at least one food) but of which no food is known. Known = a sheet,
 * whether the food is in stock or used up.
 */
export function emptyCategories(items: StoredStockItem[], structures: Structures): Category[] {
  const known = new Set(items.flatMap((i) => (i.category ? [i.category] : [])));
  const wanted = new Set([...structures.breakfast, ...structures.meal].filter((e) => e.min >= 1).map((e) => e.category));
  return CATEGORIES.filter((c) => wanted.has(c) && !known.has(c));
}

export const emptyCategoryMessage = (c: Category) => `Aucun aliment connu en ${CATEGORY_LABELS[c]} : ajoute-en au stock, avec sa fiche (catégorie et calories).`;

const unitWord = (u: string) => (u === "piece" ? "pièce" : u);

/**
 * The text to paste into the person's own AI assistant to get the missing sheets. It names their foods, says exactly
 * what to answer, and needs no link (the address is only an extra for assistants that can open one).
 */
export function missingSheetsPrompt(items: StoredStockItem[], specUrl?: string): string {
  const list = missingSheets(items).map((i) => `- ${i.quantity} ${unitWord(i.unit)} ${i.name}`);
  return `Tu m'aides à compléter les fiches de mes aliments pour un site de suivi alimentaire.

Voici les aliments de mon stock dont la fiche manque (garde le nom, la quantité et l'unité tels quels) :
${list.join("\n")}

Pour chacun, donne :
- sa catégorie : ${CATEGORIES.map((c) => CATEGORY_LABELS[c]).join(", ")} ;
- ses calories pour une quantité de référence, dans l'unité de la ligne (ex. \`34 kcal/100 g\`, \`70 kcal/pièce\`) ;
- la portion d'un repas dans cette unité : standard, minimum et maximum (ex. \`repas 150 (100-250)\`).
Si tu ne connais pas une valeur ou si un aliment est ambigu, pose-moi la question au lieu de l'inventer. Ne donne aucun conseil médical.

Réponds par un seul document Markdown, seul dans un bloc de code, une ligne par aliment, exactement dans cette forme :

\`\`\`markdown
# Stock
- 300 g brocoli | légumes | 34 kcal/100 g | repas 150 (100-250)
- 6 pièce œuf | protéines | 70 kcal/pièce | repas 2 (1-3)
\`\`\`

Règles : unités g, ml ou pièce uniquement (pas de conversion), un aliment par ligne, aucune autre ligne ni phrase dans le bloc.${specUrl ? `\n\nSpécification complète, si tu peux ouvrir des liens : ${specUrl}` : ""}
`;
}
