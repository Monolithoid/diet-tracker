import type { AdminUser, Me } from "@diet/shared";
import { ApiError, inviteUser, listUsers, patchUser, removeInvitation } from "./api";
import { el } from "./dom";

const MESSAGES: Record<string, string> = {
  already_invited: "Cette adresse est déjà dans la liste.",
  invalid_request: "Adresse e-mail invalide.",
  cannot_modify_self: "Tu ne peux pas modifier ton propre compte.",
  has_signed_in: "Ce compte s'est déjà connecté : désactive-le plutôt que de le retirer.",
};

const when = (t: number | null) => (t === null ? "jamais" : new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }));

/** Accounts and activity only: this page has nothing to show of anyone's meals or stock. */
export function mountAdminPanel(root: HTMLElement, me: Me) {
  const message = el("p", { class: "status bad", role: "alert" });
  const table = el("div", { class: "table-wrap" });

  const run = async (action: () => Promise<{ users: AdminUser[] }>) => {
    message.textContent = "";
    try {
      render((await action()).users);
    } catch (e) {
      message.textContent = e instanceof ApiError ? (MESSAGES[e.code] ?? "Action refusée.") : "Erreur réseau.";
    }
  };

  const nickCell = (u: AdminUser) => {
    const avatar = el("input", { type: "text", class: "avatar-input", maxLength: 8, value: u.avatar ?? "", placeholder: "🙂", ariaLabel: "Avatar" });
    const nick = el("input", { type: "text", maxLength: 30, value: u.nickname ?? "", placeholder: "surnom", ariaLabel: "Surnom" });
    const save = () => void run(() => patchUser(u.id, { nickname: nick.value, avatar: avatar.value }));
    avatar.onchange = save;
    nick.onchange = save;
    return el("div", { class: "nick" }, avatar, nick);
  };

  const render = (users: AdminUser[]) => {
    const rows = users.map((u) => {
      const mine = u.id === me.id;
      const actions = el("td", { class: "row-actions" });
      if (!mine) {
        const toggle = el("button", { type: "button" }, u.active ? "Désactiver" : "Réactiver");
        toggle.onclick = () => void run(() => patchUser(u.id, { active: !u.active }));
        const role = el("button", { type: "button" }, u.role === "admin" ? "Retirer admin" : "Passer admin");
        role.onclick = () => void run(() => patchUser(u.id, { role: u.role === "admin" ? "user" : "admin" }));
        actions.append(toggle, role);
        if (u.lastLoginAt === null) {
          const remove = el("button", { type: "button" }, "Retirer l'invitation");
          remove.onclick = () => void run(() => removeInvitation(u.id));
          actions.append(remove);
        }
      }
      return el(
        "tr",
        { class: u.active ? "" : "off" },
        el("td", {}, u.email, mine ? " (toi)" : ""),
        el("td", {}, nickCell(u)),
        el("td", {}, u.role === "admin" ? "admin" : "utilisateur"),
        el("td", {}, u.active ? "actif" : "désactivé"),
        el("td", {}, when(u.lastLoginAt)),
        el("td", {}, when(u.lastSeenAt)),
        actions,
      );
    });
    table.replaceChildren(
      el(
        "table",
        {},
        el("thead", {}, el("tr", {}, ...["E-mail", "Avatar et surnom", "Rôle", "État", "Dernière connexion", "Dernière activité", ""].map((h) => el("th", {}, h)))),
        el("tbody", {}, ...rows),
      ),
    );
  };

  const email = el("input", { type: "email", required: true, placeholder: "adresse e-mail à inviter", ariaLabel: "Adresse e-mail à inviter", autocomplete: "off" });
  const role = el("select", { ariaLabel: "Rôle" }, el("option", { value: "user" }, "utilisateur"), el("option", { value: "admin" }, "admin"));
  const form = el("form", { class: "invite" }, email, role, el("button", { type: "submit" }, "Inviter"));
  form.onsubmit = (ev) => {
    ev.preventDefault();
    void run(() => inviteUser(email.value, role.value === "admin" ? "admin" : "user")).then(() => {
      if (!message.textContent) email.value = "";
    });
  };

  root.append(
    el("h1", {}, "Administration"),
    el("p", {}, "Seules les personnes de cette liste peuvent se connecter. Tu vois les comptes et leur activité, jamais leurs repas ni leur stock."),
    form,
    message,
    table,
  );
  void run(listUsers);
}
