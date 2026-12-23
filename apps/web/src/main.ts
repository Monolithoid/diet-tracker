import "./styles.css";
import type { Me } from "@diet/shared";
import { mountAdminPanel } from "./admin-panel";
import { getMe, logout } from "./api";
import { el } from "./dom";
import { icon, type IconName } from "./icons";
import { mountImportPanel } from "./import-panel";
import { installButton } from "./install";
import { mountMealsPanel } from "./meals-panel";
import { mountSettingsPanel } from "./settings-panel";
import { mountShoppingPanel } from "./shopping-panel";
import { mountStockPanel } from "./stock-panel";
import { keepScreenOn } from "./wake-lock";

const app = document.getElementById("app")!;

const LOGIN_MESSAGES: Record<string, string> = {
  denied:
    "Ce compte Google n'est pas dans la liste des personnes autorisées. Demande à l'administrateur de t'inviter.",
  failed: "La connexion a échoué. Réessaie.",
};

function showLogin() {
  const reason = new URLSearchParams(location.search).get("login");
  const why = reason ? LOGIN_MESSAGES[reason] : undefined;
  app.replaceChildren(
    el(
      "div",
      { class: "login" },
      el("img", {
        src: "/logo-wide.png",
        alt: "Darkbouff — No Eat Run",
        width: 1200,
        height: 248,
      }),
      el(
        "p",
        {},
        "Des idées de repas selon ton stock, et la liste de courses. Accès sur invitation.",
      ),
      el("p", { class: "status bad", role: "alert" }, why ?? ""),
      el(
        "a",
        { class: "button", href: "/auth/login" },
        "Se connecter avec Google",
      ),
      el(
        "p",
        { class: "note" },
        el("a", { href: "/format" }, "Format d'import (page publique)"),
        " · ",
        el("a", { href: "/privacy" }, "Confidentialité"),
      ),
    ),
  );
}

type Tab = "meals" | "stock" | "shopping" | "import" | "settings" | "admin";

function showApp(me: Me) {
  const ICONS: Record<Tab, IconName> = {
    meals: "meal",
    stock: "stock",
    shopping: "cart",
    import: "import",
    settings: "gear",
    admin: "admin",
  };
  const tabs: [Tab, string][] = [
    ["meals", "Repas"],
    ["stock", "Stock"],
    ["shopping", "Courses"],
    ["import", "Importer"],
    ["settings", "Réglages"],
    ...(me.role === "admin"
      ? ([["admin", "Administration"]] as [Tab, string][])
      : []),
  ];
  // "#stock" is a tab; "#stock/<id>" is the page of one article. "#sheets" (the former tab) leads to the stock.
  const route = (): { tab: Tab | undefined; sub: string | undefined } => {
    const [name, sub] = location.hash.slice(1).split("/");
    return { tab: tabs.find(([id]) => id === (name === "sheets" ? "stock" : name))?.[0], sub: name === "stock" ? sub || undefined : undefined };
  };
  let tab: Tab = route().tab ?? "meals";
  let sub = route().sub;
  let open = false;

  const burger = el(
    "button",
    { type: "button", class: "burger" },
    el("span"),
    el("span"),
    el("span"),
  );
  const title = el("strong");
  const topbar = el(
    "header",
    { class: "topbar" },
    burger,
    el("img", { src: "/logo.png", alt: "", width: 32, height: 32 }),
    title,
  );
  const scrim = el("div", { class: "scrim", hidden: true });
  const drawer = el("nav", { class: "drawer", ariaLabel: "Menu" });
  const main = el("main");

  const out = el(
    "button",
    { type: "button", class: "ghost" },
    "Se déconnecter",
  );
  out.onclick = () => void logout().finally(() => (location.href = "/"));
  const tabButtons = tabs.map(([id, label]) => {
    const b = el(
      "button",
      { type: "button", class: "tab" },
      icon(ICONS[id]),
      label,
    );
    b.onclick = () => go(id);
    return [id, b] as const;
  });
  const who = el("span", { class: "who" });
  const fillWho = () =>
    who.replaceChildren(
      ...(me.picture ? [el("img", { class: "photo", src: me.picture, alt: "", referrerPolicy: "no-referrer" })] : []),
      `${me.avatar ? `${me.avatar} ` : ""}${me.nickname ?? me.name ?? me.email}`,
    );
  fillWho();
  drawer.append(
    el("img", {
      class: "brand",
      src: "/logo-wide.png",
      alt: "Darkbouff — No Eat Run",
    }),
    ...tabButtons.map(([, b]) => b),
    el(
      "a",
      { class: "tab", href: "/format" },
      icon("format"),
      "Format d'import",
    ),
    el("a", { class: "tab", href: "/privacy" }, icon("lock"), "Confidentialité"),
    installButton(),
    el(
      "div",
      { class: "account" },
      who,
      who,
      out,
    ),
    el("small", {}, "Suggestions générales, pas un avis médical."),
  );

  const setMenu = (next: boolean) => {
    open = next;
    drawer.classList.toggle("open", open);
    scrim.hidden = !open;
    drawer.toggleAttribute("inert", !open);
    burger.setAttribute("aria-expanded", String(open));
    burger.setAttribute(
      "aria-label",
      open ? "Masquer le menu" : "Afficher le menu",
    );
    if (open) tabButtons[0]?.[1].focus();
    else if (drawer.contains(document.activeElement)) burger.focus();
  };

  const render = () => {
    title.textContent = tabs.find(([id]) => id === tab)?.[1] ?? "";
    for (const [id, b] of tabButtons) b.classList.toggle("on", id === tab);
    main.replaceChildren();
    if (tab === "admin") mountAdminPanel(main, me);
    else if (tab === "import") mountImportPanel(main);
    else if (tab === "settings")
      mountSettingsPanel(main, me, (m) => {
        Object.assign(me, m);
        fillWho();
      });
    else if (tab === "stock") mountStockPanel(main, sub);
    else if (tab === "shopping") mountShoppingPanel(main);
    else mountMealsPanel(main);
  };
  const go = (next: Tab) => {
    tab = next;
    sub = undefined;
    history.replaceState(null, "", `#${next}`);
    setMenu(false);
    render();
  };

  burger.onclick = () => setMenu(!open);
  scrim.onclick = () => setMenu(false);
  document.addEventListener(
    "keydown",
    (ev) => ev.key === "Escape" && open && setMenu(false),
  );
  window.addEventListener("hashchange", () => {
    const next = route();
    if (!next.tab || (next.tab === tab && next.sub === sub)) return;
    ({ tab, sub } = { tab: next.tab, sub: next.sub });
    setMenu(false);
    render();
    window.scrollTo(0, 0);
  });

  // Another device may have changed the data while this page was in the background: show it again on return.
  // Only the tabs that show data, and never over something being typed.
  const REFRESH_AFTER_MS = 15_000;
  const REFRESHED: Tab[] = ["meals", "stock", "shopping"];
  let hiddenAt = 0;
  const typing = () => [...main.querySelectorAll<HTMLInputElement>("input:not([type=range]), textarea")].some((f) => (f.type === "checkbox" ? f.checked !== f.defaultChecked : f.value !== f.defaultValue));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt && Date.now() - hiddenAt >= REFRESH_AFTER_MS && REFRESHED.includes(tab) && sub === undefined && !typing()) render();
    hiddenAt = 0;
  });

  app.replaceChildren(topbar, scrim, drawer, main);
  setMenu(false);
  render();
}

keepScreenOn();
getMe().then(
  (me) => (me ? showApp(me) : showLogin()),
  () =>
    app.replaceChildren(
      el(
        "div",
        { class: "login" },
        el(
          "p",
          { class: "status bad" },
          "Le serveur ne répond pas. Réessaie dans un instant.",
        ),
      ),
    ),
);
