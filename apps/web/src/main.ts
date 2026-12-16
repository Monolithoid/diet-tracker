import "./styles.css";
import type { Me } from "@diet/shared";
import { mountAdminPanel } from "./admin-panel";
import { ApiError, deleteMe, getMe, logout } from "./api";
import { el } from "./dom";
import { mountImportPanel } from "./import-panel";

const app = document.getElementById("app")!;

const LOGIN_MESSAGES: Record<string, string> = {
  denied: "Ce compte Google n'est pas dans la liste des personnes autorisées. Demande à l'administrateur de t'inviter.",
  failed: "La connexion a échoué. Réessaie.",
};

function showLogin() {
  const reason = new URLSearchParams(location.search).get("login");
  const why = reason ? LOGIN_MESSAGES[reason] : undefined;
  app.replaceChildren(
    el("h1", {}, "diet-tracker"),
    el("p", {}, "Des idées de repas selon ton stock, et la liste de courses. Accès sur invitation."),
    el("p", { class: "status bad", role: "alert" }, why ?? ""),
    el("p", {}, el("a", { class: "button", href: "/auth/login" }, "Se connecter avec Google")),
    el("p", { class: "note" }, el("a", { href: "/format" }, "Format d'import (page publique)")),
  );
}

function deleteAccountBox(me: Me): HTMLElement {
  const input = el("input", { type: "email", placeholder: me.email, ariaLabel: "Ton adresse e-mail pour confirmer", autocomplete: "off" });
  const msg = el("p", { class: "status bad", role: "alert" });
  const go = el("button", { type: "submit", class: "danger" }, "Supprimer définitivement");
  const form = el("form", {}, el("p", {}, `Cela efface ton compte et toutes tes données. Tape ton adresse (${me.email}) pour confirmer.`), input, go, msg);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await deleteMe(input.value);
      location.href = "/";
    } catch (e) {
      msg.textContent = e instanceof ApiError && e.code === "last_admin" ? "Tu es le dernier administrateur : nomme-en un autre d'abord." : "Adresse incorrecte ou suppression impossible.";
    }
  };
  return el("details", { class: "delete" }, el("summary", {}, "Supprimer mon compte"), form);
}

function showApp(me: Me) {
  const main = el("div");
  const link = (href: string, text: string) => el("a", { href }, text);
  const out = el("button", { type: "button" }, "Se déconnecter");
  out.onclick = () => void logout().finally(() => (location.href = "/"));
  const header = el(
    "header",
    {},
    el("nav", {}, link("#/", "Importer"), me.role === "admin" ? link("#/admin", "Administration") : null, link("/format", "Format")),
    el("span", { class: "who" }, me.name ?? me.email),
    out,
  );
  const route = () => {
    main.replaceChildren();
    if (location.hash === "#/admin" && me.role === "admin") mountAdminPanel(main, me);
    else mountImportPanel(main);
  };
  window.addEventListener("hashchange", route);
  app.replaceChildren(header, main, deleteAccountBox(me));
  route();
}

getMe().then(
  (me) => (me ? showApp(me) : showLogin()),
  () => app.replaceChildren(el("p", { class: "status bad" }, "Le serveur ne répond pas. Réessaie dans un instant.")),
);
