/** True on phones and tablets, where there is no keyboard to play with. */
export const isTouch = matchMedia("(pointer: coarse)").matches;

/**
 * On-screen controls. Buttons with `data-hold` hold that key in `keys` while a finger is on them,
 * and a finger may slide from one to another; `onPress` hears each key as it goes down. Buttons
 * with `data-tap` call `onPress` with their key when tapped.
 */
export function touchControls(keys: Set<string>, onPress: (key: string) => void) {
  const root = document.getElementById("touch")!;
  root.hidden = false;
  const fingers = new Map<number, string | null>();
  const holdAt = (x: number, y: number) =>
    (document.elementFromPoint(x, y)?.closest("[data-hold]") as HTMLElement | null)?.dataset.hold ?? null;

  /** Moves a finger onto `key`, or off every button with null; `lift` ends its touch. */
  const sync = (finger: number, key: string | null, lift = false) => {
    const before = new Set(fingers.values());
    if (lift) fingers.delete(finger);
    else fingers.set(finger, key);
    const now = new Set(fingers.values());
    for (const el of root.querySelectorAll<HTMLElement>("[data-hold]")) {
      const k = el.dataset.hold!;
      const on = now.has(k);
      el.classList.toggle("on", on);
      if (on) keys.add(k);
      else keys.delete(k);
      if (on && !before.has(k)) onPress(k);
    }
  };

  root.addEventListener("pointerdown", (e) => {
    const key = holdAt(e.clientX, e.clientY);
    if (!key) return;
    e.preventDefault();
    // Keeps the finger's moves coming here as it slides between the buttons of a pad.
    (e.target as HTMLElement).closest(".pad")!.setPointerCapture(e.pointerId);
    sync(e.pointerId, key);
  });
  root.addEventListener("pointermove", (e) => {
    if (fingers.has(e.pointerId)) sync(e.pointerId, holdAt(e.clientX, e.clientY));
  });
  for (const type of ["pointerup", "pointercancel"]) {
    root.addEventListener(type, (e) => sync((e as PointerEvent).pointerId, null, true));
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-tap]")) {
    el.addEventListener("click", () => onPress(el.dataset.tap!));
  }
}
