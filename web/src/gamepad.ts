/**
 * A game controller in the standard (Xbox) layout, read through the Gamepad API.
 *
 * On the slope the left stick steers by how far it is pushed, the triggers tuck and plough, and
 * the face buttons stand in for keys. Menu moves the controller into the settings panel, where the
 * d-pad walks between its controls; on the start page it walks between the links.
 */

const A = 0, B = 1, X = 2, Y = 3, LB = 4, RB = 5, LT = 6, RT = 7, VIEW = 8, MENU = 9;
const UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;

const STEER_DEADZONE = 0.15;
const STICK_PRESS = 0.6;
const REPEAT_DELAY = 0.35;
const REPEAT_EVERY = 0.12;

/** The keys the buttons stand in for, as `act` in the game hears them. */
export type PadKey = " " | "r" | "t" | "c" | "p" | "prev-run" | "next-run";
const PRESSES: [number, PadKey][] = [[A, " "], [B, "r"], [X, "t"], [Y, "c"], [VIEW, "p"], [LB, "prev-run"], [RB, "next-run"]];

const FOCUSABLE = "a[href], button:not([hidden]), select, input";

// Xbox's browser drives a mouse pointer with the controller unless the page asks for the pad itself.
const nav = navigator as Navigator & { gamepadInputEmulation?: string };
if ("gamepadInputEmulation" in nav) nav.gamepadInputEmulation = "gamepad";

const shown = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

/** True on the first frame a direction is held, then again after a pause, then steadily. */
class Repeater {
  private held = 0;
  private next = 0;
  fire(dir: number, now: number) {
    if (dir !== this.held) {
      this.held = dir;
      this.next = now + REPEAT_DELAY;
      return dir !== 0;
    }
    if (!dir || now < this.next) return false;
    this.next = now + REPEAT_EVERY;
    return true;
  }
}

/** Moves focus between the shown controls inside `root`; `focused` is the one the pad is on. */
class Walker {
  focused: HTMLElement | null = null;
  constructor(private root: () => HTMLElement) {}

  targets() {
    return [...this.root().querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => shown(el));
  }

  step(by: number) {
    const all = this.targets();
    const i = this.focused ? all.indexOf(this.focused) : -1;
    this.focus(all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + by))] ?? null);
  }

  focus(el: HTMLElement | null) {
    this.focused?.classList.remove("pad-focus");
    this.focused = el;
    if (!el) return;
    el.classList.add("pad-focus");
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }
}

function firstPad() {
  return navigator.getGamepads?.().find((p): p is Gamepad => !!p && p.connected) ?? null;
}

/** Calls `onConnect` once a controller is seen, now or when one is plugged in later. */
function whenConnected(onConnect: () => void) {
  let seen = false;
  const go = () => {
    if (seen) return;
    seen = true;
    document.documentElement.classList.add("pad");
    onConnect();
  };
  addEventListener("gamepadconnected", go);
  if (firstPad()) go();
}

/** The start page: the d-pad or stick walks between the links and A follows one. */
export function padMenu() {
  const walker = new Walker(() => document.body);
  const repeat = new Repeater();
  let wasA = true;
  whenConnected(() => {
    const frame = () => {
      requestAnimationFrame(frame);
      const pad = firstPad();
      if (!pad) return;
      const down = (i: number) => (pad.buttons[i]?.value ?? 0) > 0.5;
      const y = pad.axes[1] ?? 0, x = pad.axes[0] ?? 0;
      const back = down(UP) || down(LEFT) || y < -STICK_PRESS || x < -STICK_PRESS;
      const fwd = down(DOWN) || down(RIGHT) || y > STICK_PRESS || x > STICK_PRESS;
      if (repeat.fire(back ? -1 : fwd ? 1 : 0, performance.now() / 1000)) walker.step(back ? -1 : 1);
      if (down(A) && !wasA && walker.focused) walker.focused.click();
      wasA = down(A);
    };
    walker.step(0);
    requestAnimationFrame(frame);
  });
}

/** The slope: read once a frame with `poll`, like the VR controllers. */
export class Controller {
  /** Steer from the left stick or d-pad (−1 … 1); tuck and plough from the triggers, A, or the stick. */
  readonly input = { steer: 0, tuck: 0, brake: 0, glance: false };
  connected = false;
  /** True while the controller is in the settings panel rather than on the slope. */
  inPanel = false;
  private pressed: boolean[] = [];
  private presses: PadKey[] = [];
  private readonly walk = new Repeater();
  private readonly adjust = new Repeater();
  private readonly panel: Walker;
  private adjusted: HTMLInputElement | null = null;

  constructor(panel: () => HTMLElement, private onPanel: (open: boolean) => void, onConnect: () => void) {
    this.panel = new Walker(panel);
    whenConnected(() => {
      this.connected = true;
      onConnect();
    });
  }

  /** The buttons pressed since the last call. */
  takePresses(): PadKey[] {
    return this.presses.splice(0);
  }

  poll() {
    const pad = this.connected ? firstPad() : null;
    const input = this.input;
    input.steer = input.tuck = input.brake = 0;
    input.glance = false;
    if (!pad) return;
    const now = performance.now() / 1000;
    const down = (i: number) => (pad.buttons[i]?.value ?? 0) > 0.5;
    const hit = (i: number) => down(i) && !this.pressed[i];
    const [lx, ly, ry] = [pad.axes[0] ?? 0, pad.axes[1] ?? 0, pad.axes[3] ?? 0];

    if (hit(MENU)) this.setPanel(!this.inPanel);
    if (this.inPanel) {
      this.drivePanel(down, hit, now);
    } else {
      const stick = Math.abs(lx) < STEER_DEADZONE ? 0 : Math.sign(lx) * (Math.abs(lx) - STEER_DEADZONE) / (1 - STEER_DEADZONE);
      input.steer = Math.max(-1, Math.min(1, stick + (down(RIGHT) ? 1 : 0) - (down(LEFT) ? 1 : 0)));
      input.tuck = down(RT) || down(A) || down(UP) || ly < -STICK_PRESS ? 1 : 0;
      input.brake = down(LT) || down(DOWN) || ly > STICK_PRESS ? 1 : 0;
      input.glance = ry > STICK_PRESS;
      for (const [button, key] of PRESSES) if (hit(button)) this.presses.push(key);
    }
    this.pressed = pad.buttons.map((b) => b.value > 0.5);
  }

  private setPanel(open: boolean) {
    this.inPanel = open;
    this.commitRange();
    this.panel.focus(null);
    if (open) this.panel.step(0);
    else (document.activeElement as HTMLElement | null)?.blur();
    this.onPanel(open);
  }

  private drivePanel(down: (i: number) => boolean, hit: (i: number) => boolean, now: number) {
    if (hit(B)) {
      this.setPanel(false);
      return;
    }
    const vertical = (down(DOWN) ? 1 : 0) - (down(UP) ? 1 : 0);
    if (this.walk.fire(vertical, now)) {
      this.commitRange();
      this.panel.step(vertical);
    }
    const el = this.panel.focused;
    const horizontal = (down(RIGHT) ? 1 : 0) - (down(LEFT) ? 1 : 0);
    if (this.adjust.fire(horizontal, now) && el) {
      if (el instanceof HTMLSelectElement) {
        const i = Math.max(0, Math.min(el.options.length - 1, el.selectedIndex + horizontal));
        if (i !== el.selectedIndex) {
          el.selectedIndex = i;
          el.dispatchEvent(new Event("change"));
          this.panel.focus(el);
        }
      } else if (el instanceof HTMLInputElement && el.type === "range") {
        if (horizontal > 0) el.stepUp(5);
        else el.stepDown(5);
        el.dispatchEvent(new Event("input"));
        this.adjusted = el;
      }
    }
    // A range redraws its effect when let go of, as it does when a mouse releases it.
    if (!horizontal) this.commitRange();
    if (hit(A) && el && !(el instanceof HTMLSelectElement) && !(el instanceof HTMLInputElement)) el.click();
  }

  private commitRange() {
    this.adjusted?.dispatchEvent(new Event("change"));
    this.adjusted = null;
  }
}
