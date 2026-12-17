import type { Me } from "@diet/shared";
import { ApiError, deleteMe, saveProfile } from "./api";
import { el } from "./dom";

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
  return el("div", { class: "profile" }, el("h2", {}, "Surnom et avatar"), el("p", {}, "C'est ce que voit l'administrateur à la place de ton nom."), el("div", { class: "nick" }, avatar, nick), msg);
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

export function mountSettingsPanel(root: HTMLElement, me: Me, onProfile: (m: Me) => void) {
  root.append(el("h1", {}, "Réglages"), profileBox(me, onProfile), deleteAccountBox(me));
}
