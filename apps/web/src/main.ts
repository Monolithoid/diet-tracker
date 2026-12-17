import "./styles.css";
import type { Me } from "@diet/shared";
import { mountAdminPanel } from "./admin-panel";
import { ApiError, deleteMe, getMe, logout, saveProfile } from "./api";
import { el } from "./dom";
import { icon, iconButton, type IconName } from "./icons";
import { mountImportPanel } from "./import-panel";
import { mountMealsPanel } from "./meals-panel";
import { mountShoppingPanel } from "./shopping-panel";
import { mountStockPanel } from "./stock-panel";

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
      ),
    ),
  );
}

function profileBox(me: Me, onSaved: (m: Me) => void): HTMLElement {
  const avatar = el("input", { type: "text", class: "avatar-input", maxLength: 8, value: me.avatar ?? "", placeholder: "🙂", ariaLabel: "Avatar (un emoji)" });
  const nick = el("input", { type: "text", maxLength: 30, value: me.nickname ?? "", placeholder: "surnom", ariaLabel: "Surnom" });
  const msg = el("p", { class: "status bad", role: "alert" });
  const save = async () => {
    msg.textContent = "";
    try {
      onSaved(await saveProfile(nick.value.trim() || null, avatar.value.trim() || null));
    } catch {
      msg.textContent = "Enregistrement impossible.";
    }
  };
  avatar.onchange = () => void save();
  nick.onchange = () => void save();
  return el("div", { class: "profile" }, el("small", {}, "Surnom et avatar : c'est ce que voit l'administrateur"), el("div", { class: "nick" }, avatar, nick), msg);
}

function deleteAccountBox(me: Me): HTMLElement {
  const input = el("input", {
    type: "email",
    placeholder: me.email,
    ariaLabel: "Ton adresse e-mail pour confirmer",
    autocomplete: "off",
  });
  const msg = el("p", { class: "status bad", role: "alert" });
  const go = el(
    "button",
    { type: "submit", class: "danger" },
    "Supprimer définitivement",
  );
  const form = el(
    "form",
    {},
    el(
      "p",
      {},
      `Cela efface ton compte et toutes tes données. Tape ton adresse (${me.email}) pour confirmer.`,
    ),
    input,
    go,
    msg,
  );
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await deleteMe(input.value);
      location.href = "/";
    } catch (e) {
      msg.textContent =
        e instanceof ApiError && e.code === "last_admin"
          ? "Tu es le dernier administrateur : nomme-en un autre d'abord."
          : "Adresse incorrecte ou suppression impossible.";
    }
  };
  return el(
    "details",
    { class: "delete" },
    el("summary", {}, "Supprimer mon compte"),
    form,
  );
}

type Tab = "meals" | "stock" | "shopping" | "import" | "admin";

function showApp(me: Me) {
  const ICONS: Record<Tab, IconName> = {
    meals: "meal",
    stock: "stock",
    shopping: "cart",
    import: "import",
    admin: "admin",
  };
  const tabs: [Tab, string][] = [
    ["meals", "Repas"],
    ["stock", "Stock"],
    ["shopping", "Courses"],
    ["import", "Importer"],
    ...(me.role === "admin"
      ? ([["admin", "Administration"]] as [Tab, string][])
      : []),
  ];
  let tab: Tab =
    tabs.find(([id]) => id === location.hash.slice(1))?.[0] ?? "meals";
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
  const gear = iconButton("gear", "Réglages", { cls: "ghost" });
  const panel = profileBox(me, (m) => {
    Object.assign(me, m);
    fillWho();
  });
  panel.append(deleteAccountBox(me));
  panel.hidden = true;
  gear.setAttribute("aria-expanded", "false");
  gear.onclick = () => {
    panel.hidden = !panel.hidden;
    gear.setAttribute("aria-expanded", String(!panel.hidden));
  };
  const settings = el("div", { class: "settings" }, el("div", { class: "who-row" }, who, gear), panel);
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
    el(
      "div",
      { class: "account" },
      who,
      settings,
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
    else if (tab === "stock") mountStockPanel(main);
    else if (tab === "shopping") mountShoppingPanel(main);
    else mountMealsPanel(main);
  };
  const go = (next: Tab) => {
    tab = next;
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
    const next = tabs.find(([id]) => id === location.hash.slice(1))?.[0];
    if (next && next !== tab) go(next);
  });

  app.replaceChildren(topbar, scrim, drawer, main);
  setMenu(false);
  render();
}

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
