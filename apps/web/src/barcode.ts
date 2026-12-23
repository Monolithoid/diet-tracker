import { el } from "./dom";

/**
 * Reading barcodes: the phone camera and a USB or Bluetooth scanner both end in the same `onCode(digits)`.
 * Everything stops by itself once `box` has left the page.
 */
export function listenBarcodes(box: HTMLElement, onCode: (code: string) => void, { keys = true, camera = true } = {}) {
  if (keys) listenKeys(box, onCode);
  if (camera) watchCamera(box, onCode);
}

/** A scanner types like a keyboard: digits, then Enter. */
function listenKeys(box: HTMLElement, onCode: (code: string) => void) {
  let typed = "";
  let last = 0;
  let attached = false;
  const onKey = (ev: KeyboardEvent) => {
    if (!box.isConnected) {
      // Not on the page yet, or gone: only a box that was there and left stops listening.
      if (attached) document.removeEventListener("keydown", onKey, true);
      return;
    }
    attached = true;
    // A field being filled keeps what is typed in it.
    const target = ev.target as HTMLElement;
    if (target.matches("textarea, select, input:not([type=checkbox])") || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.timeStamp - last > 2000) typed = "";
    last = ev.timeStamp;
    // By physical key: on an AZERTY keyboard an unshifted scanner would otherwise type "&é\"'(" for "12345".
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(ev.code)?.[1] ?? (/^\d$/.test(ev.key) ? ev.key : undefined);
    if (digit !== undefined) typed += digit;
    else if (ev.key === "Enter" && typed.length >= 4) {
      ev.preventDefault(); // the focused button must not be pressed by the scanner
      onCode(typed);
      typed = "";
    } else if (ev.key !== "Shift") typed = "";
  };
  document.addEventListener("keydown", onKey, true);
}

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}

/** The camera, where the browser can read barcodes by itself (Chrome on Android); elsewhere only a line saying so. */
function watchCamera(box: HTMLElement, onCode: (code: string) => void) {
  const say = (text: string) => box.replaceChildren(el("p", { class: "note" }, text));
  const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (!Native || !navigator.mediaDevices?.getUserMedia) return say("Ce navigateur ne lit pas les codes-barres avec la caméra : utilise une douchette.");
  const video = el("video", { class: "scan-video", muted: true, playsInline: true, ariaLabel: "Caméra : vise le code-barres" });
  box.replaceChildren(video);
  /** A code counts once while it stays in view: it must disappear before it counts again. */
  const seen = new Map<string, number>();
  const run = async () => {
    const detector = new Native({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    try {
      video.srcObject = stream;
      await video.play();
      while (box.isConnected) {
        await new Promise((r) => setTimeout(r, 200));
        if (document.hidden) continue;
        for (const { rawValue } of await detector.detect(video).catch(() => [])) {
          const now = Date.now();
          const before = seen.get(rawValue);
          seen.set(rawValue, now);
          if (before === undefined || now - before > 1500) {
            navigator.vibrate?.(60);
            onCode(rawValue);
          }
        }
      }
    } finally {
      for (const t of stream.getTracks()) t.stop();
    }
  };
  // The page is not attached yet while it is being built.
  setTimeout(() => void run().catch(() => say("Caméra indisponible ou refusée. Une douchette fonctionne quand même.")), 0);
}
