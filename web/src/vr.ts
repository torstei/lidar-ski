import { invert, multiply, type Vec3 } from "./gl";
import type { EyeView, RealView } from "./real";

export async function vrSupported() {
  try {
    return !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-vr"));
  } catch {
    return false;
  }
}

/** Face buttons by the letter on them: A and B on the right controller, X and Y on the left. */
export type VrButton = "a" | "b" | "x" | "y";

/**
 * An immersive VR session. The headset drives the frame loop: each frame calls `onFrame`, which
 * reads `input`, steps the game, calls `place` with where the player's head is in the world, and
 * draws.
 */
export class Vr {
  /** Steer from either thumbstick (−1 … 1); tuck and brake from the stick or the triggers. */
  readonly input = { steer: 0, tuck: 0, brake: 0 };
  private pose: XRViewerPose | null = null;
  private held = new Set<VrButton>();
  private pressed: VrButton[] = [];

  private constructor(private readonly session: XRSession, private readonly real: RealView) {}

  static async enter(real: RealView, onFrame: (t: number, vr: Vr) => void, onEnd: () => void) {
    const session = await navigator.xr!.requestSession("immersive-vr");
    const gl = real.gl;
    await gl.makeXRCompatible();
    const scale = parseFloat(new URLSearchParams(location.search).get("vrscale") ?? "");
    const layer = new XRWebGLLayer(session, gl, { antialias: true, ...(scale > 0 ? { framebufferScaleFactor: scale } : {}) });
    // Lower resolution towards the edges of the lenses, where it can't be seen.
    if ("fixedFoveation" in layer) layer.fixedFoveation = 1;
    session.updateRenderState({ baseLayer: layer, depthNear: 0.25, depthFar: 25000 });
    // Origin at the head where the session starts, so seated and standing players both see from the skier's eyes.
    const space = await session.requestReferenceSpace("local");
    const vr = new Vr(session, real);
    session.addEventListener("end", () => {
      real.xr = null;
      onEnd();
    });
    const tick = (t: number, frame: XRFrame) => {
      session.requestAnimationFrame(tick);
      vr.pose = frame.getViewerPose(space) ?? null;
      vr.readControllers();
      onFrame(t, vr);
      // The headset's pose and framebuffer are only valid inside its own frames.
      vr.pose = null;
      real.xr = null;
    };
    session.requestAnimationFrame(tick);
    return vr;
  }

  exit() {
    return this.session.end();
  }

  /** Face buttons pressed since the last call. */
  presses(): VrButton[] {
    const p = this.pressed;
    this.pressed = [];
    return p;
  }

  /**
   * Puts the head's starting position at `eye` in mesh space, facing `forward` (mesh x, z), and
   * gives the renderer the eyes to draw. The horizon stays level: only the player's own head
   * pitches or rolls the view.
   */
  place(eye: Vec3, forward: [number, number]) {
    const layer = this.session.renderState.baseLayer!;
    if (!this.pose) {
      this.real.xr = null;
      return;
    }
    const [fx, fz] = forward;
    // A turn about the vertical taking the headset's forward, −z, to `forward`.
    const [c, s] = [-fz, -fx];
    const rig = new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, eye[0], eye[1], eye[2], 1]);
    const views = this.pose.views.map((v): EyeView => {
      const vp = layer.getViewport(v)!;
      const world = multiply(rig, v.transform.matrix);
      const proj = v.projectionMatrix;
      return {
        viewProj: multiply(proj, invert(world)),
        eye: [world[12], world[13], world[14]],
        viewport: [vp.x, vp.y, vp.width, vp.height],
        pxPerM: (proj[5] * vp.height) / 2,
      };
    });
    this.real.xr = { framebuffer: layer.framebuffer, views };
  }

  private readControllers() {
    let steer = 0, tuck = 0, brake = 0;
    const down = new Set<VrButton>();
    for (const src of this.session.inputSources) {
      const g = src.gamepad;
      if (!g) continue;
      const [x, y] = [g.axes[2] ?? 0, g.axes[3] ?? 0];
      if (Math.abs(x) > Math.abs(steer)) steer = x;
      const trigger = (g.buttons[0]?.value ?? 0) > 0.5;
      if (y < -0.6 || (trigger && src.handedness === "right")) tuck = 1;
      if (y > 0.6 || (trigger && src.handedness === "left")) brake = 1;
      const names: VrButton[] = src.handedness === "left" ? ["x", "y"] : ["a", "b"];
      names.forEach((n, i) => {
        if (g.buttons[4 + i]?.pressed) down.add(n);
      });
    }
    this.input.steer = Math.abs(steer) < 0.15 ? 0 : steer;
    this.input.tuck = tuck;
    this.input.brake = brake;
    for (const n of down) {
      if (!this.held.has(n)) this.pressed.push(n);
    }
    this.held = down;
  }
}
