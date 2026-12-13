import { MESH_FLOATS } from "./meshes";

/** Pose order in skier.bin. */
const POSES = 3;
const [READY, TUCK, PLOUGH] = [0, 1, 2];
const POS_SCALE = 1 / 4096;

/**
 * The skier in its modelled poses (models/skier, packed by tools/pack_skier.py), facing +x with
 * the skis on y = 0, blended vertex by vertex into a mesh for `RealView.setSkier`.
 */
export class SkierModel {
  private readonly blendPos: Float32Array;
  private readonly blendNor: Float32Array;

  private constructor(
    private readonly indices: Uint16Array,
    private readonly pos: Float32Array[],
    private readonly nor: Float32Array[],
    private readonly colours: Uint8Array,
  ) {
    this.blendPos = new Float32Array(pos[0].length);
    this.blendNor = new Float32Array(nor[0].length);
  }

  static async load(url: string): Promise<SkierModel> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const buf = await res.arrayBuffer();
    const view = new DataView(buf);
    if (new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== "SKI1") throw new Error(`${url}: not a skier model`);
    const v = view.getUint16(4, true), poses = view.getUint16(6, true), n = view.getUint32(8, true);
    if (poses !== POSES) throw new Error(`${url}: ${poses} poses, expected ${POSES}`);
    let at = 12;
    const pos: Float32Array[] = [], nor: Float32Array[] = [];
    for (let p = 0; p < poses; p++, at += v * 6) pos.push(Float32Array.from(new Int16Array(buf.slice(at, at + v * 6)), (c) => c * POS_SCALE));
    for (let p = 0; p < poses; p++, at += v * 3) nor.push(Float32Array.from(new Int8Array(buf, at, v * 3), (c) => c / 127));
    const colours = new Uint8Array(buf, at, v * 3);
    at += v * 3;
    const indices = new Uint16Array(buf.slice(at, at + n * 2));
    return new SkierModel(indices, pos, nor, colours);
  }

  /** A mesh to pass to `pose`, with the colours already in place. */
  newMesh(): Float32Array {
    const mesh = new Float32Array(this.indices.length * MESH_FLOATS);
    this.indices.forEach((i, k) => {
      for (let c = 0; c < 3; c++) mesh[k * MESH_FLOATS + 6 + c] = this.colours[i * 3 + c] / 255;
    });
    return mesh;
  }

  /**
   * Poses `mesh` (from `newMesh`): `tuck` and `plough` are how far, 0 to 1, to move from the ready
   * stance towards each; their sum should stay within 1.
   */
  pose(mesh: Float32Array, tuck: number, plough: number) {
    const { pos, nor, blendPos, blendNor } = this;
    for (let k = 0; k < blendPos.length; k++) {
      const p = pos[READY][k], n = nor[READY][k];
      blendPos[k] = p + tuck * (pos[TUCK][k] - p) + plough * (pos[PLOUGH][k] - p);
      blendNor[k] = n + tuck * (nor[TUCK][k] - n) + plough * (nor[PLOUGH][k] - n);
    }
    this.indices.forEach((i, k) => {
      const o = k * MESH_FLOATS;
      for (let c = 0; c < 3; c++) {
        mesh[o + c] = blendPos[i * 3 + c];
        mesh[o + 3 + c] = blendNor[i * 3 + c];
      }
    });
  }
}
