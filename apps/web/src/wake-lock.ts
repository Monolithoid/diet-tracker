/**
 * Keeps the screen on while the app is in front. The browser drops the lock when the page is hidden,
 * and may refuse it (battery saver): it is then asked again on the next return or tap.
 */
export function keepScreenOn() {
  if (!("wakeLock" in navigator)) return;
  let lock: WakeLockSentinel | undefined;
  let asking = false;
  const inFront = () => !document.hidden && document.hasFocus();
  const update = async () => {
    if (asking) return;
    asking = true;
    try {
      if (inFront() && (!lock || lock.released)) lock = await navigator.wakeLock.request("screen");
      // Looked at again after the wait: the window may have been left in the meantime.
      if (!inFront()) await lock?.release();
    } catch {
      // Refused: the screen sleeps as usual.
    } finally {
      asking = false;
    }
  };
  for (const type of ["focus", "blur"]) window.addEventListener(type, () => void update());
  document.addEventListener("visibilitychange", () => void update());
  document.addEventListener("pointerdown", () => void update());
  void update();
}
