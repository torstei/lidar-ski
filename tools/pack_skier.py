#!/usr/bin/env python3
"""Build the skier model for the game from its sculta sources in models/skier/.

    tools/pack_skier.py                 # needs sculta on PATH, or SCULTA=/path/to/sculta

Each pose file is prepended to skier.sculta and exported as glTF. The game blends between poses
vertex by vertex, so every pose must have the same mesh. sculta's vertex order and quad
diagonals can change with the pose, so each connected piece of each later pose is fitted
(affinely, as limbs stretch) onto the first pose and its vertices matched there by position and
normal; all poses then share the first pose's triangles. Output is web/public/skier.bin,
little-endian:

    "SKI1", u16 vertex count V, u16 pose count P, u32 index count I
    P x V x 3 i16    positions, 1/4096 m, mesh space (x forward, y up, z to the right)
    P x V x 3 i8     normals, x 127
    V x 3 u8         sRGB colour
    I x u16          triangle indices

Poses are in POSES order.
"""

import json
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "models" / "skier"
OUT = ROOT / "web" / "public" / "skier.bin"
POSES = ["ready", "tuck", "plough"]
POS_SCALE = 4096
# How far a matched vertex may sit from its fitted place, in metres.
MATCH_TOLERANCE = 0.01
# Metres of distance one unit of normal difference counts for, to tell apart vertices at one point.
NORMAL_WEIGHT = 0.005


def export(sculta: str, pose: str, glb: Path) -> None:
    source = (MODEL / f"pose_{pose}.sculta").read_text() + (MODEL / "skier.sculta").read_text()
    subprocess.run([sculta, "eval", "--strict", "--scene", "--out", str(glb), "-"], input=source.encode(), check=True, stdout=subprocess.DEVNULL)


def read_glb(path: Path):
    """Positions, normals, linear base colours and part names per vertex, and indices, over all nodes in order."""
    data = path.read_bytes()
    json_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + json_len])
    bin_start = 20 + json_len + 8
    blob = data[bin_start:]

    def accessor(i, width):
        a = gltf["accessors"][i]
        view = gltf["bufferViews"][a["bufferView"]]
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        fmt = {5126: "f", 5123: "H", 5125: "I"}[a["componentType"]]
        values = struct.unpack_from(f"<{a['count'] * width}{fmt}", blob, start)
        return [values[k : k + width] for k in range(0, len(values), width)] if width > 1 else list(values)

    positions, normals, colours, names, indices = [], [], [], [], []
    for node in gltf["nodes"]:
        m = node_matrix(node)
        for prim in gltf["meshes"][node["mesh"]]["primitives"]:
            base = len(positions)
            pos = [transform(m, p, 1) for p in accessor(prim["attributes"]["POSITION"], 3)]
            positions += pos
            normals += [unit(transform(m, n, 0)) for n in accessor(prim["attributes"]["NORMAL"], 3)]
            rgba = gltf["materials"][prim["material"]]["pbrMetallicRoughness"]["baseColorFactor"]
            colours += [rgba[:3]] * len(pos)
            names += [node.get("name", "?")] * len(pos)
            indices += [base + i for i in accessor(prim["indices"], 1)]
    return positions, normals, colours, names, indices


def node_matrix(node):
    """The node's local transform as a row-major 3x4 matrix (rotation and scale, then translation)."""
    if "matrix" in node:
        c = node["matrix"]
        return [[c[0], c[4], c[8], c[12]], [c[1], c[5], c[9], c[13]], [c[2], c[6], c[10], c[14]]]
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    sx, sy, sz = node.get("scale", [1, 1, 1])
    tx, ty, tz = node.get("translation", [0, 0, 0])
    r = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]
    return [[r[i][0] * sx, r[i][1] * sy, r[i][2] * sz, t] for i, t in enumerate((tx, ty, tz))]


def transform(m, p, w):
    return [m[i][0] * p[0] + m[i][1] * p[1] + m[i][2] * p[2] + m[i][3] * w for i in range(3)]


def unit(v):
    n = sum(c * c for c in v) ** 0.5 or 1
    return [c / n for c in v]


def components(indices, positions):
    """Vertex ids of each connected piece of the mesh, counting vertices at one point as joined."""
    v = len(positions)
    parent = list(range(v))

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for t in range(0, len(indices), 3):
        for k in (1, 2):
            parent[root(indices[t + k])] = root(indices[t])
    seen = {}
    for a, p in enumerate(positions):
        key = tuple(round(c, 5) for c in p)
        parent[root(a)] = root(seen.setdefault(key, a))
    pieces = {}
    for a in range(v):
        pieces.setdefault(root(a), []).append(a)
    return [np.array(p) for p in pieces.values()]


def affine_fit(src, dst):
    """Linear map and translation taking points src onto dst in the least-squares sense."""
    ones = np.ones((len(src), 1))
    m, *_ = np.linalg.lstsq(np.hstack([src, ones]), dst, rcond=None)
    return m[:3].T, m[3]


def first_guesses(src, dst):
    """Rough maps taking src onto dst, for when vertex order says little: the same order, and the
    principal axes of one shape laid on the other's, each way round."""
    yield affine_fit(src, dst)
    cs, cd = src.mean(axis=0), dst.mean(axis=0)
    es, us = np.linalg.eigh(np.cov((src - cs).T))
    ed, ud = np.linalg.eigh(np.cov((dst - cd).T))
    stretch = np.sqrt(np.maximum(ed, 1e-12) / np.maximum(es, 1e-12))
    for signs in ((1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1)):
        flip = np.sign(np.linalg.det(ud) * np.linalg.det(us))
        lin = ud @ np.diag(np.array(signs) * stretch * [1, 1, flip]) @ us.T
        yield lin, cd - cs @ lin.T


def match(base, pose, pieces, names, label):
    """For each vertex of the base mesh, the vertex of pose at the same place on the body."""
    (bp, bn), (pp, pn) = base, pose
    order = np.full(len(bp), -1)
    for piece in pieces:
        # Symmetric parts also fit turned end for end or mirrored, which would blend through themselves:
        # keep the same-order guess when it fits, and never take a mirror image.
        best = (np.inf, None)
        for lin, shift in first_guesses(pp[piece], bp[piece]):
            for _ in range(4):
                moved = pp[piece] @ lin.T + shift
                turned = pn[piece] @ np.linalg.inv(lin)
                turned /= np.linalg.norm(turned, axis=1, keepdims=True)
                cost = np.linalg.norm(bp[piece][:, None] - moved[None], axis=2) + NORMAL_WEIGHT * np.linalg.norm(bn[piece][:, None] - turned[None], axis=2)
                guess = piece[greedy(cost)]
                lin, shift = affine_fit(pp[guess], bp[piece])
            worst = np.linalg.norm(bp[piece] - (pp[guess] @ lin.T + shift), axis=1).max()
            if np.linalg.det(lin) > 0 and worst < best[0]:
                best = (worst, guess)
            if best[0] <= MATCH_TOLERANCE:
                break
        if best[0] > MATCH_TOLERANCE:
            sys.exit(f"pose {label}: {names[piece[0]]} does not fit the first pose (off by {best[0]:.3f} m)")
        order[piece] = best[1]
    return order


def greedy(cost):
    """A one-to-one assignment of rows to columns, cheapest pairs first."""
    pick = np.full(cost.shape[0], -1)
    taken = np.zeros(cost.shape[1], bool)
    for flat in np.argsort(cost, axis=None):
        r, c = divmod(int(flat), cost.shape[1])
        if pick[r] < 0 and not taken[c]:
            pick[r], taken[c] = c, True
    return pick


def srgb(c: float) -> int:
    s = 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return max(0, min(255, round(s * 255)))


def main() -> None:
    sculta = os.environ.get("SCULTA", "sculta")
    with tempfile.TemporaryDirectory() as tmp:
        meshes = []
        for pose in POSES:
            glb = Path(tmp) / f"{pose}.glb"
            export(sculta, pose, glb)
            meshes.append(read_glb(glb))

    _, _, colours, names, indices = meshes[0]
    v = len(colours)
    pieces = components(indices, meshes[0][0])
    base = (np.array(meshes[0][0]), np.array(meshes[0][1]))
    poses = [base]
    for pose, (pos, nor, *_) in zip(POSES[1:], meshes[1:]):
        if len(pos) != v:
            sys.exit(f"pose {pose} has {len(pos)} vertices, {POSES[0]} has {v}")
        pos, nor = np.array(pos), np.array(nor)
        order = match(base, (pos, nor), pieces, names, pose)
        poses.append((pos[order], nor[order]))
    if v > 0xFFFF:
        sys.exit(f"{v} vertices do not fit 16-bit indices")

    out = bytearray(b"SKI1")
    out += struct.pack("<HHI", v, len(POSES), len(indices))
    for pos, _ in poses:
        out += np.round(pos * POS_SCALE).astype("<i2").tobytes()
    for _, nor in poses:
        out += np.round(nor / np.linalg.norm(nor, axis=1, keepdims=True) * 127).astype("i1").tobytes()
    out += bytes(srgb(c) for rgb in colours for c in rgb)
    out += struct.pack(f"<{len(indices)}H", *indices)
    OUT.write_bytes(out)
    print(f"{OUT.relative_to(ROOT)}: {len(POSES)} poses, {v} vertices, {len(indices) // 3} triangles, {len(out)} bytes")


if __name__ == "__main__":
    main()
