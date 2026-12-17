import type { Me } from "@diet/shared";
import { ApiError, deleteMe, saveProfile } from "./api";
import { el } from "./dom";

function profileBox(me: Me, onSaved: (m: Me) => void): HTMLElement {
  const nick = el("input", { type: "text", maxLength: 30, value: me.nickname ?? "", placeholder: me.name ?? "surnom", ariaLabel: "Surnom" });
  const avatar = el("input", { type: "text", class: "avatar-input", maxLength: 8, value: me.avatar ?? "", placeholder: "🙂", ariaLabel: "Avatar (un emoji)" });
  const msg = el("p", { class: "status", role: "status" });
  const form = el(
    "form",
    { class: "profile" },
    el("label", {}, "Surnom"),
    el(
      "div",
      { class: "nick" },
      me.picture ? el("img", { class: "photo", src: me.picture, alt: "", referrerPolicy: "no-referrer" }) : null,
      nick,
      el("button", { type: "submit" }, "Enregistrer"),
    ),
    el("small", { class: "hint" }, "Affiché dans le menu à la place de ton nom Google. Vide : ton nom Google."),
    el("label", {}, "Avatar"),
    el("div", { class: "nick" }, avatar),
    el("small", { class: "hint" }, "Un emoji. L'administrateur voit ton surnom et cet avatar, jamais ton nom ni ta photo."),
    msg,
  );
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    msg.className = "status";
    try {
      onSaved(await saveProfile(nick.value.trim() || null, avatar.value.trim() || null));
      msg.className = "status ok";
      msg.textContent = "Enregistré.";
    } catch {
      msg.className = "status bad";
      msg.textContent = "Enregistrement impossible.";
    }
  };
  return form;
}

function deleteAccountBox(me: Me): HTMLElement {
  const input = el("input", { type: "email", placeholder: me.email, ariaLabel: "Ton adresse e-mail pour confirmer", autocomplete: "off" });
  const msg = el("p", { class: "status bad", role: "alert" });
  const form = el(
    "form",
    { hidden: true },
    el("p", {}, `Tape ton adresse (${me.email}) pour confirmer.`),
    input,
    el("button", { type: "submit", class: "danger" }, "Supprimer définitivement"),
    msg,
  );
  const ask = el("button", { type: "button", class: "ghost bad" }, "Supprimer mon compte");
  ask.onclick = () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await deleteMe(input.value);
      location.href = "/";
    } catch (e) {
      msg.textContent =
        e instanceof ApiError && e.code === "last_admin" ? "Tu es le dernier administrateur : nomme-en un autre d'abord." : "Adresse incorrecte ou suppression impossible.";
    }
  };
  return el(
    "section",
    { class: "delete" },
    el("h2", {}, "Supprimer mon compte"),
    el("p", {}, "Efface définitivement tes repas, ton stock, ta liste de courses et ton accès. Pour revenir, il faudra être réinvité."),
    ask,
    form,
  );
}

export function mountSettingsPanel(root: HTMLElement, me: Me, onProfile: (m: Me) => void) {
  root.append(el("h1", {}, "Réglages"), profileBox(me, onProfile), deleteAccountBox(me));
}
