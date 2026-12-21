import { MEALS_FORMAT, STOCK_FORMAT, type MealsDoc, type StockDoc } from "./core";
import { CATEGORIES, CATEGORY_LABELS } from "./points";
import { STOCK2_FORMAT, type StockDoc2 } from "./stock2";
import { DEFAULT_STRUCTURES } from "./structures";
import { SETTINGS_FORMAT, STRUCTURES_FORMAT, type SettingsDoc, type StructuresDoc } from "./settingsFormat";
import { DEFAULT_SETTINGS } from "./settings";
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

/** The stock as `stock@2` asks for it: each food is described once (category and calories), then lines can stay bare. */
export const exampleStock2: StockDoc2 = {
  format: STOCK2_FORMAT,
  items: [
    { name: "brocoli", quantity: 300, unit: "g", category: "vegetables", kcal: 34, referenceQuantity: 100, standardPortion: 150, minPortion: 100, maxPortion: 250, purchaseLot: 500, fresh: true, expiresOn: "2026-12-28" },
    { name: "riz", quantity: 1000, unit: "g", category: "starches", kcal: 350, referenceQuantity: 100, standardPortion: 80, minPortion: 40, maxPortion: 120 },
    { name: "œuf", quantity: 6, unit: "piece", category: "proteins", kcal: 70, referenceQuantity: 1, standardPortion: 2, minPortion: 1, maxPortion: 3, purchaseLot: 6, liked: true },
    { name: "huile d'olive", quantity: 500, unit: "ml", category: "fats", kcal: 900, referenceQuantity: 100 },
  ],
};

export const exampleStructures: StructuresDoc = { format: STRUCTURES_FORMAT, structures: DEFAULT_STRUCTURES };
export const exampleSettings: SettingsDoc = { format: SETTINGS_FORMAT, budgets: DEFAULT_SETTINGS.budgets, tolerance: DEFAULT_SETTINGS.tolerance, foodsPerSplit: DEFAULT_SETTINGS.foodsPerSplit };

export const exampleMealsMarkdown = toMarkdown(exampleMeals);
export const exampleStockMarkdown = toMarkdown(exampleStock);
export const exampleStock2Markdown = toMarkdown(exampleStock2);
export const exampleStructuresMarkdown = toMarkdown(exampleStructures);
export const exampleSettingsMarkdown = toMarkdown(exampleSettings);

/** The text an AI is asked to read: it explains both formats, with the examples above. */
export const FORMAT_SPEC_MD = `# Format d'import — diet-tracker

Ce document décrit comment écrire **des repas** et **un stock** (avec la fiche de chaque aliment), et facultativement **des structures de repas** et **des réglages** pour les coller dans le site.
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

## Stock — JSON (\`stock@2\`)

Champ \`format\` : \`${STOCK2_FORMAT}\`. Une ligne = un article : \`name\`, \`quantity\`, \`unit\`, puis des champs facultatifs.

- \`fresh\` : \`true\` pour un produit frais, à manger en premier ; absent ou \`false\` pour la longue conservation (surgelé, conserve, sec).
- \`expiresOn\` : date de péremption \`AAAA-MM-JJ\`. Passée, l'article ne compte plus.
- **Fiche de l'aliment**, à donner **la première fois** que l'aliment apparaît (ensuite une ligne avec seulement nom, quantité et unité suffit ; une ligne qui redonne des champs met la fiche à jour) :
  - \`category\` (obligatoire à la première apparition) : ${CATEGORIES.map((c) => `\`${c}\` (${CATEGORY_LABELS[c]})`).join(", ")} ;
  - \`kcal\` et \`referenceQuantity\` (obligatoires à la première apparition, toujours ensemble) : les calories pour la quantité de référence, dans l'unité de la ligne (ex. 34 kcal pour 100 g ; 70 kcal pour 1 pièce) ;
  - \`standardPortion\`, \`minPortion\`, \`maxPortion\` : la portion d'un repas, standard et limites (dans l'unité de la ligne, ex. 2 pièces d'œuf, de 1 à 3) ; sans \`minPortion\` / \`maxPortion\`, la moitié et le double du standard ; sans rien, le standard est la quantité de référence ;
  - \`slots\` : moments où l'aliment convient (tous par défaut) ; \`purchaseLot\` : taille du lot d'achat (les courses sont un multiple, ex. 500 g, 6 pièces) ; \`liked\` : \`true\` si la personne l'aime particulièrement.
- Un aliment sans catégorie ni calories, jamais décrit auparavant, est refusé avec un message.

\`\`\`json
${toJson(exampleStock2)}
\`\`\`

## Stock — Markdown (\`stock@2\`)

Première ligne \`# Stock\`, puis une ligne par article : \`- quantité unité nom\`, suivie de marques séparées par \`|\`, **dans n'importe quel ordre** :
la catégorie (${CATEGORIES.map((c) => CATEGORY_LABELS[c]).join(", ")}), \`34 kcal/100 g\` (ou \`70 kcal/pièce\`),
\`repas 150 (100-250)\` (standard, minimum-maximum ; ou \`repas 150\`), \`achat par 500\`, \`moments midi, soir\`, \`aimé\`,
\`frais\` (ou \`longue conservation\`), \`péremption 2026-12-28\`. Un nom ne contient pas de \`|\`.

\`\`\`markdown
${exampleStock2Markdown.trimEnd()}
\`\`\`

## Stock — ancien format (\`stock@1\`)

Toujours accepté : mêmes lignes sans fiche d'aliment (\`format\` : \`${STOCK_FORMAT}\`, \`fresh\` facultatif). Les articles sans fiche sont gardés
mais ne servent pas encore à composer des repas.

\`\`\`json
${toJson(exampleStock)}
\`\`\`

## Structures de repas (facultatif)

Ce que contient un repas : pour chaque catégorie, le nombre d'aliments (minimum et maximum) et sa **part du budget** en %
(la somme des parts d'une structure fait **100**, sinon le document est refusé). Deux structures : \`breakfast\` (petit-déjeuner)
et \`meal\` (déjeuner et dîner, qui ont la même structure mais pas le même budget). Catégories : ${CATEGORIES.map((c) => `\`${c}\` (${CATEGORY_LABELS[c]})`).join(", ")}.
Une structure donnée remplace celle du site ; une structure absente ne change pas. Format \`${STRUCTURES_FORMAT}\`.

\`\`\`json
${toJson(exampleStructures)}
\`\`\`

En Markdown : \`# Structures\`, un titre \`## Petit-déjeuner\` ou \`## Déjeuner et dîner\`, puis \`- catégorie | min-max | part %\`.

\`\`\`markdown
${exampleStructuresMarkdown.trimEnd()}
\`\`\`

## Réglages (facultatif)

Un budget de **points** par repas (1 point = 50 kcal), une tolérance en % autour du budget (0 à 50) et le nombre d'aliments (2, 3 ou 4) sur lesquels les courses répartissent une catégorie.
Le budget journalier est la somme des trois budgets : il n'est jamais saisi. Un champ donné remplace la valeur enregistrée ; un champ absent ne la change pas.
Format \`${SETTINGS_FORMAT}\` (\`budgets\` : \`breakfast\`, \`lunch\`, \`dinner\`, chacun facultatif).

\`\`\`json
${toJson(exampleSettings)}
\`\`\`

\`\`\`markdown
${exampleSettingsMarkdown.trimEnd()}
\`\`\`

Plusieurs documents (\`# Stock\`, \`# Structures\`, \`# Réglages\`…) peuvent être collés ensemble, chacun dans son bloc de code.

## Schémas JSON

- Repas : \`/format/meals.schema.json\`
- Stock : \`/format/stock2.schema.json\` (\`stock@2\`) et \`/format/stock.schema.json\` (\`stock@1\`)
- Structures : \`/format/structures.schema.json\` ; réglages : \`/format/settings.schema.json\`

## Avertissement

Les repas proposés sont des idées générales, pas un avis médical ou diététique.
`;

/** What to give to an AI so it asks questions, then writes the documents. */
export const AI_PROMPT_FR = `Tu m'aides à préparer mes repas et mon stock pour un site de suivi alimentaire.

1. Pose-moi tes questions une par une, en attendant ma réponse à chacune : mes repas habituels du petit-déjeuner, du midi et du soir, mes contraintes (allergies, régime, aliments évités), les quantités par portion, et le contenu de mon placard, de mon frigo et de mon congélateur.
2. Quand tu as assez d'informations, écris deux documents, chacun seul dans son bloc de code : d'abord les repas, puis le stock, exactement au format décrit dans la spécification qui t'est fournie, en texte à la suite de ce message ou à l'adresse indiquée (JSON ou Markdown, au choix, le même pour les deux). Si tu ne peux pas lire la spécification, dis-le-moi au lieu d'inventer un format.
3. Utilise uniquement les unités g, ml et pièce : convertis les cuillères, les boîtes et les sachets. Écris chaque ingrédient de la même façon dans les repas et dans le stock. Dans le stock, indique ce qui est frais (pas ce qui est surgelé, en conserve ou sec) et la date de péremption si elle existe. Pour chaque aliment, donne sa catégorie et ses calories (par 100 g, 100 ml ou pièce), ainsi que la portion d'un repas, comme le décrit la spécification ; si tu ne connais pas une valeur, demande-la-moi au lieu de l'inventer.
4. Ne donne aucun conseil médical : des idées de repas seulement.`;
