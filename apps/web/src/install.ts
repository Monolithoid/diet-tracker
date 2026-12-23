import { el } from "./dom";
import { icon } from "./icons";

/** Chromium's event, not in the DOM typings. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

let pending: InstallPromptEvent | undefined;
const button = el("button", { type: "button", class: "tab", hidden: true }, icon("install"), "Installer l'application");
const offer = (event: InstallPromptEvent | undefined) => {
  pending = event;
  button.hidden = !event;
};

// Listened to as soon as the module loads: the browser may announce it before the menu exists.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  offer(event as InstallPromptEvent);
});
window.addEventListener("appinstalled", () => offer(undefined));
button.onclick = () => {
  const event = pending;
  offer(undefined); // a prompt can only be shown once
  void event?.prompt();
};

/** Menu entry, shown only while the browser offers to install the app. */
export const installButton = () => button;
