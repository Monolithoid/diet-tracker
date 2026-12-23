import type { FastifyInstance } from "fastify";

export type Lang = "fr" | "en";
export const LANGS: Lang[] = ["fr", "en"];

/** First supported language of an `Accept-Language` header, by quality; French (the site's language) when none matches. */
export function pickLang(header: string | undefined): Lang {
  const ranked = (header ?? "")
    .split(",")
    .map((part, i) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = /^\s*q=([0-9.]+)\s*$/.exec(params.join(";"));
      return { tag: tag.trim().toLowerCase(), q: q ? Number(q[1]) : 1, i };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of ranked) {
    const base = tag.split("-")[0];
    if (base === "fr" || base === "en") return base;
  }
  return "fr";
}

interface Text {
  title: string;
  lead: string;
  home: string;
  switchLabel: string;
  sections: { h: string; body: string[] }[]; // each entry is a paragraph, or a list when it starts with "- "
}

const TEXTS: Record<Lang, Text> = {
  fr: {
    title: "Confidentialité",
    lead: "Cette page explique quelles données le site garde sur toi, pourquoi, et comment les supprimer.",
    home: "Retour au site",
    switchLabel: "Langue",
    sections: [
      {
        h: "Qui peut utiliser le site",
        body: ["L'accès se fait sur invitation. Seule la page de format d'import et cette page sont publiques ; tout le reste demande une connexion."],
      },
      {
        h: "Ce que le site garde",
        body: [
          "- Ton compte Google : adresse e-mail, nom et photo de profil. Ils servent à te reconnaître et à t'afficher dans le menu ; la photo n'est montrée qu'à toi.",
          "- Ton pseudo et ton avatar, si tu en choisis.",
          "- Ton stock (avec la fiche de chaque aliment), les recettes que tu as aimées, les codes-barres que tu as associés à tes articles, la plage de repas de tes courses, ta liste de courses cochée et l'historique des repas validés (quantités et points) : c'est ce que tu saisis, importes ou valides. La caméra, si tu l'autorises pour scanner, est lue sur ton appareil : aucune image n'est envoyée.",
          "- Tes budgets de points, ta tolérance et la structure de tes repas, avec les calories de tes aliments : ce sont des données de santé, que toi seul vois.",
          "- Des dates de connexion et de dernière visite, pour la page d'administration.",
          "- Un cookie de session (httpOnly, 30 jours) qui te garde connecté. Le site n'utilise aucun cookie publicitaire ni de mesure d'audience.",
        ],
      },
      {
        h: "Qui y a accès",
        body: [
          "Toi seul vois tes repas et ton stock. La personne qui administre le site voit les comptes (adresse e-mail, nom, rôle, dates de connexion), jamais le contenu de tes repas ni de ton stock, ni tes budgets.",
          "Le contenu de tes repas et de ton stock n'est pas écrit dans les journaux du serveur. Tes données ne sont ni vendues, ni partagées, ni utilisées pour de la publicité.",
        ],
      },
      {
        h: "Google",
        body: ["La connexion passe par Google (OAuth). Google reçoit le fait que tu te connectes à ce site ; consulte sa propre politique de confidentialité pour ce qu'il en fait. Le site ne charge aucune ressource d'un autre site."],
      },
      {
        h: "Supprimer tes données",
        body: ["Dans Réglages, « Supprimer mon compte » efface ton compte et tout ce qui y est lié (repas, stock, courses, historique, sessions) immédiatement et définitivement. Les sauvegardes éventuelles de l'hébergeur peuvent conserver une copie un temps limité."],
      },
      {
        h: "Pas un avis médical",
        body: ["Les suggestions de repas sont générales et ne remplacent pas l'avis d'un professionnel de santé."],
      },
      {
        h: "Questions",
        body: ["Pour toute question ou demande sur tes données, adresse-toi à la personne qui t'a invité·e sur le site."],
      },
    ],
  },
  en: {
    title: "Privacy",
    lead: "This page explains what data the site keeps about you, why, and how to delete it.",
    home: "Back to the site",
    switchLabel: "Language",
    sections: [
      {
        h: "Who can use the site",
        body: ["Access is by invitation. Only the import-format page and this page are public; everything else requires signing in."],
      },
      {
        h: "What the site keeps",
        body: [
          "- Your Google account: e-mail address, name and profile picture. They are used to recognise you and show you in the menu; the picture is shown to you only.",
          "- Your nickname and avatar, if you choose them.",
          "- Your stock (with the sheet of each food), the recipes you liked, the barcodes you linked to your articles, the range of meals of your shopping list, your ticked shopping items and the history of validated meals (quantities and points): whatever you type, import or validate. The camera, if you allow it for scanning, is read on your device: no image is sent.",
          "- Your points budgets, tolerance, meal structure, daily expenditure and deficit, with the calories of your foods: this is health data, and only you can see it.",
          "- Sign-in and last-visit dates, for the administration page.",
          "- A session cookie (httpOnly, 30 days) that keeps you signed in. The site uses no advertising cookies and no analytics.",
        ],
      },
      {
        h: "Who can see it",
        body: [
          "Only you see your meals and stock. The person who runs the site sees accounts (e-mail address, name, role, sign-in dates), never the content of your meals or stock, nor your budgets.",
          "The content of your meals and stock is not written to the server logs. Your data is not sold, shared or used for advertising.",
        ],
      },
      {
        h: "Google",
        body: ["Sign-in goes through Google (OAuth). Google learns that you sign in to this site; see its own privacy policy for what it does with that. The site loads no resources from other sites."],
      },
      {
        h: "Deleting your data",
        body: ["In Settings, “Delete my account” erases your account and everything attached to it (meals, stock, shopping, history, sessions) immediately and permanently. Backups kept by the hosting provider, if any, may hold a copy for a limited time."],
      },
      {
        h: "Not medical advice",
        body: ["Meal suggestions are general and do not replace the advice of a health professional."],
      },
      {
        h: "Questions",
        body: ["For any question or request about your data, contact the person who invited you to the site."],
      },
    ],
  },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function blocks(body: string[]): string {
  const out: string[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length) out.push(`<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`);
    items = [];
  };
  for (const line of body) {
    if (line.startsWith("- ")) items.push(line.slice(2));
    else {
      flush();
      out.push(`<p>${esc(line)}</p>`);
    }
  }
  flush();
  return out.join("\n");
}

export function privacyHtml(lang: Lang): string {
  const t = TEXTS[lang];
  const other = LANGS.map((l) => (l === lang ? `<strong aria-current="true">${l.toUpperCase()}</strong>` : `<a href="/privacy/${l}" hreflang="${l}" lang="${l}">${l.toUpperCase()}</a>`)).join(" · ");
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#131311">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" hreflang="fr" href="/privacy/fr"><link rel="alternate" hreflang="en" href="/privacy/en">
<title>${esc(t.title)} — diet-tracker</title>
<style>
 :root{color-scheme:dark;--bg:#131311;--card:#1d1d1a;--line:#36362f;--fg:#fdecd6;--acc:#c5e713}
 body{font-family:system-ui,sans-serif;background:var(--bg);color:var(--fg);max-width:46rem;margin:0 auto;padding:1rem;line-height:1.55}
 a{color:var(--acc)} h1,h2{line-height:1.2} .brand{display:block;width:min(24rem,100%);height:auto;margin:0 0 1rem}
 nav{display:flex;gap:.75rem;align-items:center;justify-content:space-between;border:1px solid var(--line);background:var(--card);border-radius:.5rem;padding:.5rem 1rem;margin:0 0 1rem}
</style></head><body>
<a href="/"><img class="brand" src="/logo-wide.png" alt="Darkbouff — No Eat Run" width="1200" height="248"></a>
<nav aria-label="${esc(t.switchLabel)}"><a href="/">${esc(t.home)}</a><span>${esc(t.switchLabel)} : ${other}</span></nav>
<h1>${esc(t.title)}</h1>
<p>${esc(t.lead)}</p>
${t.sections.map((s) => `<h2>${esc(s.h)}</h2>\n${blocks(s.body)}`).join("\n")}
</body></html>`;
}

/**
 * `/privacy` follows the browser's language; `/privacy/fr` and `/privacy/en` are fixed, and the page links to both, so
 * a wrong guess is one click away. No script: the page is plain HTML.
 */
export function registerPrivacy(app: FastifyInstance) {
  const base = {
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  app.get("/privacy", async (req, reply) => {
    const lang = pickLang(req.headers["accept-language"]);
    return reply.headers({ ...base, vary: "Accept-Language", "content-language": lang }).type("text/html; charset=utf-8").send(privacyHtml(lang));
  });
  app.get<{ Params: { lang: string } }>("/privacy/:lang", async (req, reply) => {
    const lang = LANGS.find((l) => l === req.params.lang);
    if (!lang) return reply.status(404).send({ error: "not_found" });
    return reply.headers({ ...base, "content-language": lang }).type("text/html; charset=utf-8").send(privacyHtml(lang));
  });
}
