/**
 * Procedural foliage textures, drawn once into an atlas of 4 × 2 square cells. Everything is
 * grey: the renderer tints it with the species' season colour. Transparent pixels between
 * needles and leaves give the ragged, see-through silhouettes of real crowns.
 */

export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 2;
const CELL = 512;

/** Atlas cells, numbered row by row from the top left. */
export const Cell = {
  /** A spruce branch: attached at the left edge, centre height, reaching to the right. */
  spruceBranch: 0,
  /** A clump of pine needle tufts, centred. */
  pineTuft: 1,
  /** Hanging birch twigs in leaf, centred. */
  birchLeaves: 2,
  /** Bare birch twigs: the winter version of `birchLeaves`, one cell to the right. */
  birchTwigs: 3,
  /** A low dwarf shrub (blueberry, heather) seen from the side, rooted at the bottom centre. */
  shrub: 4,
  /** A tuft of grass and sedge, rooted at the bottom centre. */
  grass: 5,
  /**
   * Birch bark unrolled: U once round the trunk, V from the top (0) to the foot (1). Stretched
   * along a whole trunk, so its marks are drawn very short vertically.
   */
  birchBark: 6,
  /**
   * A ski's topsheet, in colour: U across the ski, V from the tip (0) to the tail (1). Drawn in
   * the ski's own proportions and squeezed into the square cell.
   */
  skiTop: 7,
} as const;

/** UV of a point (u, v in 0..1, v down) inside an atlas cell. */
export function atlasUv(cell: number, u: number, v: number): [number, number] {
  const [cx, cy] = [cell % ATLAS_COLS, Math.floor(cell / ATLAS_COLS)];
  return [(cx + u) / ATLAS_COLS, (cy + v) / ATLAS_ROWS];
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const grey = (v: number, a = 1) => {
  const c = Math.round(Math.max(0, Math.min(255, v)));
  return `rgba(${c},${c},${c},${a})`;
};

function line(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, width: number, colour: string) {
  g.strokeStyle = colour;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

/** Short needles on both sides of a twig from (x0, y0) to (x1, y1). */
function needledTwig(g: CanvasRenderingContext2D, rnd: () => number, x0: number, y0: number, x1: number, y1: number, len: number, shade: number) {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const L = Math.hypot(dx, dy);
  const [ux, uy] = [dx / L, dy / L];
  line(g, x0, y0, x1, y1, 2.2, grey(shade * 0.45));
  for (let t = 0; t < L; t += 2.6) {
    const taper = 1 - (t / L) * 0.45;
    for (const side of [-1, 1]) {
      const a = side * (0.9 + rnd() * 0.5);
      const [c, s] = [Math.cos(a), Math.sin(a)];
      // Needles point forward along the twig and out to the side.
      const [nx, ny] = [ux * c - uy * s, ux * s + uy * c];
      const l = len * taper * (0.7 + rnd() * 0.5);
      const [px, py] = [x0 + ux * t, y0 + uy * t];
      line(g, px, py, px + nx * l, py + ny * l, 1.6, grey(shade * (0.7 + rnd() * 0.4)));
    }
  }
}

function spruceBranch(g: CanvasRenderingContext2D) {
  const rnd = seeded(11);
  const [x0, y0, x1] = [8, CELL / 2, CELL - 12];
  const along = (t: number): [number, number] => [x0 + (x1 - x0) * t, y0 + Math.sin(t * Math.PI * 0.9) * 10 + t * t * 26];
  for (let t = 0.04; t < 0.97; t += 0.035) {
    const [px, py] = along(t);
    const side = Math.round(t / 0.035) % 2 === 0 ? -1 : 1;
    // Side twigs are longest a third of the way out and hang a little.
    const len = CELL * 0.36 * Math.sin(Math.PI * Math.min(1, t * 1.25)) * (0.75 + rnd() * 0.4) + 18;
    const a = side * (0.75 + rnd() * 0.35);
    const [ex, ey] = [px + Math.cos(a) * len, py + Math.sin(a) * len + len * 0.15];
    needledTwig(g, rnd, px, py, ex, ey, 13, 200 + rnd() * 40);
    // Second-order twigs off the outer half of each side twig.
    for (let k = 0; k < 2; k++) {
      const f = 0.4 + rnd() * 0.4;
      const [sx, sy] = [px + (ex - px) * f, py + (ey - py) * f];
      const b = a + side * (0.6 + rnd() * 0.4) * (k ? -1 : 1);
      needledTwig(g, rnd, sx, sy, sx + Math.cos(b) * len * 0.3, sy + Math.sin(b) * len * 0.3, 11, 210 + rnd() * 40);
    }
  }
  const [mx, my] = along(0);
  const [ex, ey] = along(1);
  needledTwig(g, rnd, mx, my, ex, ey, 14, 190);
}

function pineTuft(g: CanvasRenderingContext2D) {
  const rnd = seeded(23);
  const c = CELL / 2;
  // Many small brushes of long needles at twig tips, scattered through a rough disc.
  for (let k = 0; k < 60; k++) {
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(rnd()) * CELL * 0.33;
    const [tx, ty] = [c + Math.cos(a) * r, c + Math.sin(a) * r];
    const dir = rnd() * Math.PI * 2;
    line(g, tx - Math.cos(dir) * 20, ty - Math.sin(dir) * 20, tx, ty, 2, grey(110));
    for (let i = 0; i < 40; i++) {
      const b = dir + (rnd() - 0.5) * 2.8;
      const l = 22 + rnd() * 34;
      line(g, tx, ty, tx + Math.cos(b) * l, ty + Math.sin(b) * l, 1.6, grey(150 + rnd() * 100));
    }
  }
}

function birchLeaves(g: CanvasRenderingContext2D) {
  const rnd = seeded(37);
  const c = CELL / 2;
  /** A small, pointed leaf hanging from (x, y) in direction a. */
  const leaf = (x: number, y: number, a: number, len: number, shade: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.fillStyle = grey(shade);
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(len * 0.45, -len * 0.42, len, 0);
    g.quadraticCurveTo(len * 0.45, len * 0.42, 0, 0);
    g.fill();
    g.restore();
  };
  // A ragged outline, so the card reads as a lumpy mass of leaves rather than a disc.
  const lobes = [rnd(), rnd(), rnd()].map((v) => v * Math.PI * 2);
  const reach = (a: number) => CELL * 0.44 * (0.8 + 0.08 * Math.sin(3 * a + lobes[0]) + 0.07 * Math.sin(5 * a + lobes[1]) + 0.05 * Math.sin(7 * a + lobes[2]));
  // Fine twigs, mostly hidden, sagging a little at their ends.
  for (let k = 0; k < 16; k++) {
    const a = rnd() * Math.PI * 2;
    const len = reach(a) * (0.6 + rnd() * 0.35);
    let [x, y] = [c + Math.cos(a) * 20, c + Math.sin(a) * 20];
    for (let s = 1; s <= 8; s++) {
      const f = s / 8;
      const [nx, ny] = [c + Math.cos(a) * len * f, c + Math.sin(a) * len * f + f * f * 18];
      line(g, x, y, nx, ny, 1.6 - f, grey(70));
      [x, y] = [nx, ny];
    }
  }
  // Leaves come in sprays of a few short shoots, each a hanging cluster of 3-6 leaves; sprays
  // differ in shade, which breaks the crown into lit and shaded clumps with sky between them.
  for (let k = 0; k < 150; k++) {
    const a = rnd() * Math.PI * 2;
    const r = Math.pow(rnd(), 0.4) * reach(a) * 0.95;
    const [sx, sy] = [c + Math.cos(a) * r, c + Math.sin(a) * r];
    const sprayShade = 140 + rnd() * 90;
    for (let j = 0, n = 3 + Math.floor(rnd() * 4); j < n; j++) {
      const [px, py] = [sx + (rnd() - 0.5) * 40, sy + (rnd() - 0.5) * 34];
      if (Math.hypot(px - c, py - c) > reach(Math.atan2(py - c, px - c))) continue;
      for (let i = 0, m = 4 + Math.floor(rnd() * 4); i < m; i++) {
        const la = Math.PI / 2 + (rnd() - 0.5) * 4;
        leaf(px, py, la, 10 + rnd() * 5, sprayShade + (rnd() - 0.5) * 50);
      }
    }
  }
}

function birchTwigs(g: CanvasRenderingContext2D) {
  const rnd = seeded(41);
  const c = CELL / 2;
  const twig = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    const [nx, ny] = [x + Math.cos(a) * len, y + Math.sin(a) * len];
    line(g, x, y, nx, ny, w, grey(130 + rnd() * 60));
    if (depth === 0) return;
    for (let k = 0; k < (depth > 3 ? 2 : 3); k++) {
      // Fine twigs hang: their direction drifts downward.
      const b = a + (rnd() - 0.5) * 1.3 + 0.25;
      twig(nx, ny, b, len * (0.55 + rnd() * 0.2), Math.max(1.3, w * 0.7), depth - 1);
    }
  };
  for (let k = 0; k < 16; k++) twig(c, c, rnd() * Math.PI * 2, CELL * 0.17, 2.4, 5);
}

function shrub(g: CanvasRenderingContext2D) {
  const rnd = seeded(53);
  const [cx, by] = [CELL / 2, CELL - 4];
  for (let k = 0; k < 40; k++) {
    // Stems fan up and out from the root, bending outward, leafy along their upper part.
    let [x, y] = [cx + (rnd() - 0.5) * 60, by];
    let a = -Math.PI / 2 + (rnd() - 0.5) * 2.2;
    const steps = 14 + Math.floor(rnd() * 14);
    for (let s = 0; s < steps; s++) {
      a += (rnd() - 0.5) * 0.35 + (a < -Math.PI / 2 ? -0.02 : 0.02);
      const [nx, ny] = [x + Math.cos(a) * 12, y + Math.sin(a) * 12];
      line(g, x, y, nx, ny, 2, grey(90));
      if (s > 3 && rnd() < 0.8) {
        g.save();
        g.translate(nx + (rnd() - 0.5) * 10, ny + (rnd() - 0.5) * 10);
        g.rotate(rnd() * Math.PI * 2);
        g.fillStyle = grey(140 + rnd() * 110);
        g.beginPath();
        g.ellipse(0, 0, 8 + rnd() * 4, 5 + rnd() * 2, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      [x, y] = [nx, ny];
      if (y < 30 || x < 20 || x > CELL - 20) break;
    }
  }
}

function grass(g: CanvasRenderingContext2D) {
  const rnd = seeded(67);
  const [cx, by] = [CELL / 2, CELL - 2];
  for (let k = 0; k < 160; k++) {
    // Blades lean out from the tuft and droop at the tips.
    const x0 = cx + (rnd() - 0.5) * 120;
    const lean = (x0 - cx) / 60 + (rnd() - 0.5) * 1.2;
    const len = CELL * (0.35 + rnd() * 0.55);
    g.strokeStyle = grey(120 + rnd() * 130);
    g.lineWidth = 2 + rnd() * 1.5;
    g.beginPath();
    g.moveTo(x0, by);
    g.quadraticCurveTo(x0 + lean * len * 0.25, by - len * 0.7, x0 + lean * len * 0.6, by - len * (0.85 - Math.abs(lean) * 0.2));
    g.stroke();
  }
}

function birchBark(g: CanvasRenderingContext2D) {
  const rnd = seeded(79);
  g.fillStyle = grey(236);
  g.fillRect(0, 0, CELL, CELL);
  // Faint vertical streaks of grey and cream.
  for (let i = 0; i < 120; i++) {
    g.fillStyle = grey(205 + rnd() * 45, 0.35);
    g.fillRect(rnd() * CELL, 0, 2 + rnd() * 8, CELL);
  }
  // Lenticels: thin dark dashes running round the trunk.
  for (let i = 0; i < 900; i++) {
    g.fillStyle = grey(40 + rnd() * 60, 0.85);
    g.fillRect(rnd() * CELL, rnd() * CELL * 0.95, 20 + rnd() * 90, 1 + rnd() * 1.2);
  }
  // Dark patches where old branches were shed.
  for (let i = 0; i < 18; i++) {
    const [x, y] = [rnd() * CELL, rnd() * CELL * 0.85];
    g.fillStyle = grey(35, 0.9);
    g.beginPath();
    g.ellipse(x, y, 25 + rnd() * 35, 2 + rnd() * 2.5, 0, 0, Math.PI * 2);
    g.fill();
  }
  // The foot: dark, deeply cracked bark, reaching higher on some sides than others.
  g.fillStyle = grey(45);
  g.beginPath();
  g.moveTo(0, CELL);
  for (let x = 0; x <= CELL; x += 16) g.lineTo(x, CELL * (0.955 - 0.035 * rnd()));
  g.lineTo(CELL, CELL);
  g.fill();
  for (let i = 0; i < 60; i++) {
    g.fillStyle = grey(15 + rnd() * 25);
    g.fillRect(rnd() * CELL, CELL * (0.93 + rnd() * 0.04), 4 + rnd() * 10, CELL * 0.07);
  }
}

let cached: HTMLCanvasElement | null = null;

function skiTop(g: CanvasRenderingContext2D) {
  const [W, H] = [120, 2280];
  const sheet = document.createElement("canvas");
  [sheet.width, sheet.height] = [W, H];
  const c = sheet.getContext("2d")!;
  // Champagne metallic, brighter along the middle.
  const metal = c.createLinearGradient(0, 0, W, 0);
  metal.addColorStop(0, "#a99a74");
  metal.addColorStop(0.5, "#ddd2ae");
  metal.addColorStop(1, "#a49470");
  c.fillStyle = metal;
  c.fillRect(0, 0, W, H);
  const panel = (y0: number, y1: number, slant: number) => {
    c.fillStyle = "#16171a";
    c.beginPath();
    c.moveTo(0, y0);
    c.lineTo(W, y0);
    c.lineTo(W, y1 - slant);
    c.lineTo(0, y1);
    c.closePath();
    c.fill();
  };
  const word = (text: string, yMid: number, length: number, colour: string) => {
    c.save();
    c.translate(W / 2 + 4, yMid);
    // Read from the tail towards the tip, letter tops to the left.
    c.rotate(-Math.PI / 2);
    c.font = "900 84px system-ui, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.scale(length / c.measureText(text).width, 1);
    c.fillStyle = colour;
    c.fillText(text, 0, 0);
    c.restore();
  };
  // Tip: a black guard with an orange notch, then a black panel with the name and a badge.
  panel(0, 760, 140);
  word("HAKADAL", 430, 520, "#f2efe6");
  c.strokeStyle = "#e0662a";
  c.lineWidth = 9;
  c.beginPath();
  c.arc(30, 150, 34, -1.2, 1.9);
  c.stroke();
  c.fillStyle = "#e0662a";
  c.fillRect(18, 128, 22, 10);
  c.fillRect(18, 162, 22, 10);
  c.fillStyle = "#050505";
  c.fillRect(0, 0, W, 36);
  c.fillStyle = "#e0662a";
  c.beginPath();
  c.moveTo(W / 2 - 9, 0);
  c.lineTo(W / 2 + 9, 0);
  c.lineTo(W / 2, 22);
  c.fill();
  // A thin orange pinstripe down the champagne.
  c.fillStyle = "#c9581f";
  c.fillRect(14, 760, 4, 1180);
  // Binding plate, toe and heel pieces.
  c.fillStyle = "#1b1c1f";
  c.fillRect(22, 1080, W - 44, 420);
  c.fillStyle = "#d4561f";
  c.fillRect(22, 1080, W - 44, 50);
  c.fillRect(22, 1460, W - 44, 40);
  // Tail panel with a second word.
  c.fillStyle = "#16171a";
  c.beginPath();
  c.moveTo(0, 1960);
  c.lineTo(W, 1800);
  c.lineTo(W, H);
  c.lineTo(0, H);
  c.fill();
  word("VARING", 2060, 380, "#f2efe6");
  // Dark bevel along both edges.
  c.fillStyle = "rgba(40,36,30,0.7)";
  c.fillRect(0, 0, 4, H);
  c.fillRect(W - 4, 0, 4, H);
  g.drawImage(sheet, 0, 0, CELL, CELL);
}

export function foliageAtlas(): HTMLCanvasElement {
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = CELL * ATLAS_COLS;
  canvas.height = CELL * ATLAS_ROWS;
  const g = canvas.getContext("2d")!;
  g.lineCap = "round";
  const draws: [number, (g: CanvasRenderingContext2D) => void][] = [
    [Cell.spruceBranch, spruceBranch],
    [Cell.pineTuft, pineTuft],
    [Cell.birchLeaves, birchLeaves],
    [Cell.birchTwigs, birchTwigs],
    [Cell.shrub, shrub],
    [Cell.grass, grass],
    [Cell.birchBark, birchBark],
    [Cell.skiTop, skiTop],
  ];
  for (const [cell, draw] of draws) {
    g.save();
    g.translate((cell % ATLAS_COLS) * CELL, Math.floor(cell / ATLAS_COLS) * CELL);
    g.beginPath();
    g.rect(0, 0, CELL, CELL);
    g.clip();
    draw(g);
    g.restore();
  }
  cached = canvas;
  return canvas;
}
