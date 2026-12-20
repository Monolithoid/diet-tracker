import { MEALS_FORMAT, STOCK_FORMAT, mealsJsonSchema, stockJsonSchema, type MealsDoc, type StockDoc } from "./core";
import { toJson, toMarkdown } from "./format";

/** Invented examples (never a real person's meals or pantry). The tests parse them, so they cannot go stale. */
export const exampleMeals: MealsDoc = {
  format: MEALS_FORMAT,
  meals: [
    {
      name: "Riz sauté aux légumes",
      slots: ["lunch", "dinner"],
      ingredients: [
        { name: "riz", quantity: 80, unit: "g" },
        { name: "œuf", quantity: 2, unit: "piece" },
        { name: "carotte", quantity: 1, unit: "piece" },
        { name: "huile d'olive", quantity: 10, unit: "ml" },
      ],
    },
    {
      name: "Flocons d'avoine au lait",
      slots: ["breakfast"],
      ingredients: [
        { name: "flocons d'avoine", quantity: 50, unit: "g" },
        { name: "lait", quantity: 200, unit: "ml" },
      ],
    },
    {
      name: "Omelette et salade",
      slots: ["dinner"],
      ingredients: [
        { name: "œuf", quantity: 3, unit: "piece" },
        { name: "salade verte", quantity: 100, unit: "g" },
      ],
    },
  ],
};

export const exampleStock: StockDoc = {
  format: STOCK_FORMAT,
  items: [
    { name: "riz", quantity: 1000, unit: "g" },
    { name: "œuf", quantity: 6, unit: "piece" },
    { name: "carotte", quantity: 4, unit: "piece", fresh: true },
    { name: "huile d'olive", quantity: 500, unit: "ml" },
  ],
};

export const exampleMealsMarkdown = toMarkdown(exampleMeals);
export const exampleStockMarkdown = toMarkdown(exampleStock);

/** The text an AI is asked to read: it explains both formats, with the examples above. */
export const FORMAT_SPEC_MD = `# Format d'import — diet-tracker

Ce document décrit comment écrire **des repas** et **un stock** pour les coller dans le site.
Il y a deux écritures équivalentes : **JSON** (référence) et **Markdown**. Le site reconnaît
tout seul laquelle est utilisée, et si le texte décrit des repas ou du stock.

## Règles communes

- Une seule unité par ingrédient, parmi : \`g\` (grammes), \`ml\` (millilitres), \`piece\` (Markdown : \`pièce\`).
  Pas d'autre unité (en Markdown, écris un espace entre la quantité et l'unité : \`80 g\`, pas \`80g\`) : convertis avant d'écrire (1 cuillère à soupe d'huile = 15 ml, 1 boîte de
  400 g = 400 g, une gousse d'ail = 1 pièce).
- Une quantité est un nombre entre 0,001 et 100000 (point ou virgule décimale en Markdown, sans notation scientifique).
- Un nom tient sur **une seule ligne** (pas de retour à la ligne), 80 caractères au plus pour un ingrédient, 100 pour un repas.
- Limites : 60 ingrédients par repas, 500 repas, 1000 articles de stock.
- Le **même ingrédient s'écrit de la même façon** (même nom, même unité) dans les repas et dans le
  stock ; le site compare les noms sans tenir compte des majuscules ni des espaces en trop.
- Un ingrédient ne doit apparaître qu'une fois par repas, et une fois dans le stock : additionne les quantités.
- Un repas a au moins un moment (\`petit-déjeuner\`, \`midi\`, \`soir\`, ou plusieurs) et au moins un ingrédient.
- Aucun champ ni aucune ligne en plus de ceux décrits ici : le site refuse ce qu'il ne connaît pas
  et indique la ligne ou le champ en cause.
- Écris le document seul, dans un bloc de code, sans phrase à l'intérieur.

## Repas — JSON

Champ \`format\` : \`${MEALS_FORMAT}\`. \`slots\` : \`breakfast\` (petit-déjeuner), \`lunch\` (midi) et/ou \`dinner\` (soir).

\`\`\`json
${toJson(exampleMeals)}
\`\`\`

## Repas — Markdown

Première ligne \`# Repas\`. Un titre \`## Nom du repas\` par repas, puis une ligne
\`Moments : midi, soir\` (ou \`petit-déjeuner\`, \`midi\`, \`soir\`, seuls ou à plusieurs), puis une ligne \`- quantité unité nom\` par ingrédient.

\`\`\`markdown
${exampleMealsMarkdown.trimEnd()}
\`\`\`

## Stock — JSON

Champ \`format\` : \`${STOCK_FORMAT}\`. \`fresh\` (facultatif) : \`true\` pour un produit frais, à manger en premier ;
absent ou \`false\` pour la longue conservation (surgelé, conserve, sec). Les repas qui utilisent du frais sont proposés d'abord.

\`\`\`json
${toJson(exampleStock)}
\`\`\`

## Stock — Markdown

Première ligne \`# Stock\`, puis une ligne \`- quantité unité nom\` par article, avec \`| frais\` à la fin
pour un produit frais.

\`\`\`markdown
${exampleStockMarkdown.trimEnd()}
\`\`\`

## Schémas JSON

- Repas : \`/format/meals.schema.json\`
- Stock : \`/format/stock.schema.json\`

## Avertissement

Les repas proposés sont des idées générales, pas un avis médical ou diététique.
`;

/** What to give to an AI so it asks questions, then writes the documents. */
export const AI_PROMPT_FR = `Tu m'aides à préparer mes repas et mon stock pour un site de suivi alimentaire.

1. Pose-moi tes questions une par une, en attendant ma réponse à chacune : mes repas habituels du petit-déjeuner, du midi et du soir, mes contraintes (allergies, régime, aliments évités), les quantités par portion, et le contenu de mon placard, de mon frigo et de mon congélateur.
2. Quand tu as assez d'informations, écris deux documents, chacun seul dans son bloc de code : d'abord les repas, puis le stock, exactement au format décrit dans la spécification qui t'est fournie, en texte à la suite de ce message ou à l'adresse indiquée (JSON ou Markdown, au choix, le même pour les deux). Si tu ne peux pas lire la spécification, dis-le-moi au lieu d'inventer un format.
3. Utilise uniquement les unités g, ml et pièce : convertis les cuillères, les boîtes et les sachets. Écris chaque ingrédient de la même façon dans les repas et dans le stock. Dans le stock, indique ce qui est frais (pas ce qui est surgelé, en conserve ou sec), comme le décrit la spécification.
4. Ne donne aucun conseil médical : des idées de repas seulement.`;
