#!/usr/bin/env node
/**
 * Traces the solid of every great hull - the motherships, the stations, the ships of the line -
 * from the model the game draws, as the convex pieces that ships cannot fly through
 * (src/game/core/HullShape.js), and writes them to src/game/config/hullShapes.js:
 *
 *   node hulls/build_hulls.mjs                 # every hull in HULLS (from tools/game-models)
 *   node hulls/build_hulls.mjs eclipse forge   # some of them
 *
 * How (README.md has the why):
 *   1. The model's triangles, placed as the game places it (scene/models/ShipModel.jsx).
 *   2. Voxels: every cube a triangle touches is solid, and so is everything inside the hull
 *      (what the outside cannot reach once gaps narrower than `closing` voxels are shut).
 *   3. The solid is split into parts until each part's convex hull holds no air further than
 *      `tolerance` metres from the solid: at a neck of the shape where there is one, else in half.
 *   4. Each part becomes the convex hull of the model's own surface inside it (not of its voxels),
 *      so a flat or gently curved hull is matched to the metre.
 *   5. Every piece is checked: no point of the model's surface may lie outside the pieces.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder } from 'meshoptimizer';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const ASSETS = path.join(REPO, 'public/assets');
const OUTPUT = path.join(REPO, 'src/game/config/hullShapes.js');

/**
 * The hulls, by model id (a ship class's `model`), and how they are traced:
 *   file      - the model, under public/assets (the file the game draws)
 *   placement - scale / rotation / position as scene/models/ShipModel.jsx MODEL_OVERRIDES has them
 *               (generated models are built in metres, nose to -Z: none needed)
 *   skip      - materials that are not hull (Lantern's guide lights hang in open space)
 *   voxel     - edge of a voxel (metres): fine enough to see the hull's gaps and necks
 *   tolerance - how much air (metres) a piece may hold beyond the hull - in a corner, say,
 *               where the pieces bridge it. Smaller is closer to the model, and more pieces.
 *   closing   - gaps in the model narrower than about twice this many voxels are shut before
 *               its inside is filled (open ends, seams), and are part of the solid
 */
const HULLS = {
    eclipse: { file: 'game/eclipse-transformed.glb', voxel: 12, tolerance: 36, closing: 3 },
    lanternStation: { file: 'game/station/lantern-station-transformed.glb', skip: ['guideLight'], voxel: 16, tolerance: 48, closing: 3 },
    forge: { file: 'game/forge-transformed.glb', voxel: 12, tolerance: 36, closing: 3 },
    stargate: { file: 'game/stargate-transformed.glb', voxel: 10, tolerance: 30, closing: 2 },
    dawnbreaker: { file: 'ship-upgrade-transformed.glb', placement: { scale: 1287, rotation: [0, Math.PI, 0] }, voxel: 6, tolerance: 18, closing: 2 },
    warden: { file: 'game/warden-transformed.glb', voxel: 4, tolerance: 12, closing: 2 },
    harrier: { file: 'game/harrier-transformed.glb', voxel: 3, tolerance: 9, closing: 2 },
    corvette: { file: 'game/corvette-transformed.glb', voxel: 1.5, tolerance: 4.5, closing: 2 },
    wreck: { file: 'game/wreck-transformed.glb', voxel: 2, tolerance: 6, closing: 2 },
    // The pirates' battleship (tools/game-models/pirate_fleet.py): its container racks and radiators are what take the pieces.
    marauder: { file: 'game/marauder-transformed.glb', voxel: 5, tolerance: 15, closing: 2 },
};

// ---- The model ----------------------------------------------------------------------------

/** Every triangle of the model as the game places it, in the ship's own axes: Float64Array [ax ay az bx by bz cx cy cz]*. */
async function readTriangles(file, { scale = 1, rotation = [0, 0, 0], position = [0, 0, 0] } = {}, skip = []) {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
        'draco3d.decoder': await draco3d.createDecoderModule(),
        'meshopt.decoder': MeshoptDecoder,
    });
    await MeshoptDecoder.ready;
    const doc = await io.read(path.join(ASSETS, file));
    const place = new Matrix4().compose(new Vector3(...position), new Quaternion().setFromEuler(new Euler(...rotation)), new Vector3(scale, scale, scale));
    const out = [];
    const matrix = new Matrix4();
    const vertex = [0, 0, 0];
    const point = new Vector3();
    for (const scene of doc.getRoot().listScenes()) {
        scene.traverse((node) => {
            const mesh = node.getMesh();
            if (!mesh) return;
            matrix.fromArray(node.getWorldMatrix()).premultiply(place);
            for (const primitive of mesh.listPrimitives()) {
                if (primitive.getMode() !== 4 || skip.includes(primitive.getMaterial()?.getName())) continue;
                const positions = primitive.getAttribute('POSITION');
                const indices = primitive.getIndices();
                const count = indices ? indices.getCount() : positions.getCount();
                for (let i = 0; i < count; i++) {
                    positions.getElement(indices ? indices.getScalar(i) : i, vertex);
                    point.fromArray(vertex).applyMatrix4(matrix);
                    out.push(point.x, point.y, point.z);
                }
            }
        });
    }
    return Float64Array.from(out);
}

// ---- Voxels -------------------------------------------------------------------------------

const EMPTY = 0;
const SURFACE = 1;
const INSIDE = 2;

/** Separating-axis test of a triangle against an axis-aligned cube (Akenine-Möller). */
function triangleTouchesCube(centre, half, a, b, c) {
    const v0 = [a[0] - centre[0], a[1] - centre[1], a[2] - centre[2]];
    const v1 = [b[0] - centre[0], b[1] - centre[1], b[2] - centre[2]];
    const v2 = [c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]];
    const edges = [
        [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]],
        [v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2]],
        [v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2]],
    ];
    for (const e of edges) {
        for (const axis of [[0, -e[2], e[1]], [e[2], 0, -e[0]], [-e[1], e[0], 0]]) {
            const p0 = axis[0] * v0[0] + axis[1] * v0[1] + axis[2] * v0[2];
            const p1 = axis[0] * v1[0] + axis[1] * v1[1] + axis[2] * v1[2];
            const p2 = axis[0] * v2[0] + axis[1] * v2[1] + axis[2] * v2[2];
            const reach = half * (Math.abs(axis[0]) + Math.abs(axis[1]) + Math.abs(axis[2]));
            if (Math.min(p0, p1, p2) > reach || Math.max(p0, p1, p2) < -reach) return false;
        }
    }
    for (let q = 0; q < 3; q++) {
        if (Math.min(v0[q], v1[q], v2[q]) > half || Math.max(v0[q], v1[q], v2[q]) < -half) return false;
    }
    const e0 = edges[0];
    const e1 = edges[1];
    const n = [e0[1] * e1[2] - e0[2] * e1[1], e0[2] * e1[0] - e0[0] * e1[2], e0[0] * e1[1] - e0[1] * e1[0]];
    const d = n[0] * v0[0] + n[1] * v0[1] + n[2] * v0[2];
    const reach = half * (Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]));
    return Math.abs(d) <= reach;
}

/**
 * The voxels of a model: `cells` (EMPTY / SURFACE / INSIDE), and for every SURFACE voxel the
 * triangles that touch it (`touching.get(index)`).
 */
function voxelise(triangles, size) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < triangles.length; i += 3) {
        for (let a = 0; a < 3; a++) {
            lo[a] = Math.min(lo[a], triangles[i + a]);
            hi[a] = Math.max(hi[a], triangles[i + a]);
        }
    }
    // Two voxels of air all round, so that the outside is one connected space.
    const origin = lo.map((value) => value - 2 * size);
    const dims = [0, 1, 2].map((a) => Math.ceil((hi[a] - lo[a]) / size) + 4);
    const [nx, ny] = dims;
    const cells = new Uint8Array(dims[0] * dims[1] * dims[2]);
    const touching = new Map();
    const centre = [0, 0, 0];
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    const c = [0, 0, 0];
    for (let t = 0; t < triangles.length / 9; t++) {
        for (let q = 0; q < 3; q++) {
            a[q] = triangles[t * 9 + q];
            b[q] = triangles[t * 9 + 3 + q];
            c[q] = triangles[t * 9 + 6 + q];
        }
        const from = [0, 1, 2].map((q) => Math.max(0, Math.floor((Math.min(a[q], b[q], c[q]) - origin[q]) / size)));
        const to = [0, 1, 2].map((q) => Math.min(dims[q] - 1, Math.floor((Math.max(a[q], b[q], c[q]) - origin[q]) / size)));
        for (let z = from[2]; z <= to[2]; z++) {
            for (let y = from[1]; y <= to[1]; y++) {
                for (let x = from[0]; x <= to[0]; x++) {
                    centre[0] = origin[0] + (x + 0.5) * size;
                    centre[1] = origin[1] + (y + 0.5) * size;
                    centre[2] = origin[2] + (z + 0.5) * size;
                    if (!triangleTouchesCube(centre, size / 2, a, b, c)) continue;
                    const index = x + nx * (y + ny * z);
                    cells[index] = SURFACE;
                    let list = touching.get(index);
                    if (!list) touching.set(index, (list = []));
                    list.push(t);
                }
            }
        }
    }
    return { cells, touching, dims, origin, size };
}

/** The six neighbours of every voxel not on the grid's edge, as index offsets. */
const neighbourOffsets = ([nx, ny]) => [1, -1, nx, -nx, nx * ny, -nx * ny];

/** Every voxel the outside reaches without passing through `walls`, flooding from the grid's corner. */
function floodOutside(walls, dims) {
    const outside = new Uint8Array(walls.length);
    const offsets = neighbourOffsets(dims);
    const [nx, ny, nz] = dims;
    let queue = new Int32Array(1 << 20);
    let head = 0;
    let tail = 0;
    const push = (index) => {
        if (outside[index] || walls[index]) return;
        outside[index] = 1;
        if (tail === queue.length) {
            queue = queue.copyWithin(0, head, tail);
            tail -= head;
            head = 0;
            if (tail === queue.length) {
                const bigger = new Int32Array(queue.length * 2);
                bigger.set(queue);
                queue = bigger;
            }
        }
        queue[tail++] = index;
    };
    push(0);
    while (head < tail) {
        const index = queue[head++];
        const x = index % nx;
        const y = Math.floor(index / nx) % ny;
        const z = Math.floor(index / (nx * ny));
        if (x > 0) push(index + offsets[1]);
        if (x < nx - 1) push(index + offsets[0]);
        if (y > 0) push(index + offsets[3]);
        if (y < ny - 1) push(index + offsets[2]);
        if (z > 0) push(index + offsets[5]);
        if (z < nz - 1) push(index + offsets[4]);
    }
    return outside;
}

/** One step of growth: every voxel next to a marked one is marked too (never one in `stop`). */
function grow(marked, dims, stop = null) {
    const grown = marked.slice();
    const offsets = neighbourOffsets(dims);
    const [nx, ny, nz] = dims;
    for (let z = 1; z < nz - 1; z++) {
        for (let y = 1; y < ny - 1; y++) {
            for (let x = 1; x < nx - 1; x++) {
                const index = x + nx * (y + ny * z);
                if (marked[index] || (stop && stop[index])) continue;
                for (const offset of offsets) {
                    if (marked[index + offset]) {
                        grown[index] = 1;
                        break;
                    }
                }
            }
        }
    }
    return grown;
}

/**
 * Marks the inside of the hull INSIDE: whatever the outside cannot reach. Gaps narrower than
 * about twice `closing` voxels are first shut (the surface is grown that far), so a hull with
 * seams or open ends still has an inside; the growth is then given back to the outside.
 */
function fillInside(voxels, closing) {
    const { cells, dims } = voxels;
    let walls = cells;
    for (let step = 0; step < closing; step++) walls = grow(walls, dims);
    let outside = floodOutside(walls, dims);
    for (let step = 0; step < closing; step++) outside = grow(outside, dims, cells);
    for (let i = 0; i < cells.length; i++) if (cells[i] === EMPTY && !outside[i]) cells[i] = INSIDE;
}

/** Felzenszwalb & Huttenlocher's squared distance transform of one line (in place). */
function distanceLine(f, n, v, z, d) {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
        if (f[q] === Infinity) continue;
        let s;
        for (;;) {
            const p = v[k];
            s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
            if (f[p] !== Infinity && s <= z[k]) {
                k--;
                if (k < 0) break;
                continue;
            }
            break;
        }
        if (k < 0 || f[v[0]] === Infinity) {
            k = 0;
            v[0] = q;
            z[0] = -Infinity;
            z[1] = Infinity;
            continue;
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
    }
    if (f[v[0]] === Infinity) {
        for (let q = 0; q < n; q++) d[q] = Infinity;
        return;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        const p = v[k];
        d[q] = (q - p) * (q - p) + f[p];
    }
}

/** Distance of every voxel to the nearest solid one, in voxels (exact Euclidean). */
function distanceToSolid(voxels) {
    const { cells, dims } = voxels;
    const [nx, ny, nz] = dims;
    const field = new Float32Array(cells.length);
    for (let i = 0; i < cells.length; i++) field[i] = cells[i] === EMPTY ? Infinity : 0;
    const longest = Math.max(nx, ny, nz);
    const f = new Float64Array(longest);
    const d = new Float64Array(longest);
    const v = new Int32Array(longest);
    const z = new Float64Array(longest + 1);
    const strides = [1, nx, nx * ny];
    for (let axis = 0; axis < 3; axis++) {
        const n = dims[axis];
        const stride = strides[axis];
        const [u, w] = [0, 1, 2].filter((a) => a !== axis);
        for (let j = 0; j < dims[w]; j++) {
            for (let i = 0; i < dims[u]; i++) {
                const start = i * strides[u] + j * strides[w];
                for (let q = 0; q < n; q++) f[q] = field[start + q * stride];
                distanceLine(f, n, v, z, d);
                for (let q = 0; q < n; q++) field[start + q * stride] = d[q];
            }
        }
    }
    for (let i = 0; i < field.length; i++) field[i] = Math.sqrt(field[i]);
    return field;
}

// ---- Splitting the solid into convex parts --------------------------------------------------

/**
 * Splits the solid voxels into parts each of whose convex hull holds no air further than
 * `limit` voxels from the solid. Returns the parts as lists of voxel indices.
 */
function decompose(voxels, distance, limit) {
    const { cells, dims } = voxels;
    const [nx, ny] = dims;
    const nxy = nx * ny;
    const coordinate = [(i) => i % nx, (i) => Math.floor(i / nx) % ny, (i) => Math.floor(i / nxy)];
    const mark = new Int32Array(cells.length);
    let markId = 0;
    const parts = [];

    const boundsOf = (list) => {
        const lo = [Infinity, Infinity, Infinity];
        const hi = [-Infinity, -Infinity, -Infinity];
        for (const i of list) {
            for (let a = 0; a < 3; a++) {
                const value = coordinate[a](i);
                if (value < lo[a]) lo[a] = value;
                if (value > hi[a]) hi[a] = value;
            }
        }
        return [lo, hi];
    };

    /** Planes ([nx, ny, nz, d]: n.p <= d, in voxel units) of the hull of the part's voxels, or null. */
    const voxelHull = (list) => {
        markId++;
        for (const i of list) mark[i] = markId;
        // Only voxels at the part's edge can be corners of its hull, and of each column (along z)
        // only the first and last.
        const corners = [];
        const seen = new Set();
        for (const i of list) {
            if (mark[i - nxy] === markId && mark[i + nxy] === markId) continue;
            const x = coordinate[0](i);
            const y = coordinate[1](i);
            const z = coordinate[2](i);
            for (let c = 0; c < 8; c++) {
                const key = `${x + (c & 1)},${y + ((c >> 1) & 1)},${z + ((c >> 2) & 1)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                corners.push(new Vector3(x + (c & 1), y + ((c >> 1) & 1), z + ((c >> 2) & 1)));
            }
        }
        try {
            return new ConvexHull().setFromPoints(corners).faces.map((face) => [face.normal.x, face.normal.y, face.normal.z, face.constant]);
        } catch {
            return null;
        }
    };

    /** True when the hull holds a voxel of air further than `limit` from the solid. */
    const holdsAir = (planes, [lo, hi]) => {
        for (let z = lo[2]; z <= hi[2]; z++) {
            for (let y = lo[1]; y <= hi[1]; y++) {
                for (let x = lo[0]; x <= hi[0]; x++) {
                    if (distance[x + nx * y + nxy * z] <= limit) continue;
                    const px = x + 0.5;
                    const py = y + 0.5;
                    const pz = z + 0.5;
                    let inside = true;
                    for (const [a, b, c, d] of planes) {
                        if (a * px + b * py + c * pz > d + 1e-6) {
                            inside = false;
                            break;
                        }
                    }
                    if (inside) return true;
                }
            }
        }
        return false;
    };

    /** The part's pieces that are not joined to each other (face to face). */
    const connectedPieces = (list) => {
        markId++;
        for (const i of list) mark[i] = markId;
        const offsets = neighbourOffsets(dims);
        const pieces = [];
        for (const start of list) {
            if (mark[start] !== markId) continue;
            const piece = [start];
            mark[start] = -markId;
            for (let k = 0; k < piece.length; k++) {
                for (const offset of offsets) {
                    const next = piece[k] + offset;
                    if (mark[next] === markId) {
                        mark[next] = -markId;
                        piece.push(next);
                    }
                }
            }
            pieces.push(piece);
        }
        return pieces;
    };

    /**
     * Where to cut a part in two: across its thinnest slice (a neck between two bulkier
     * stretches) if it has one, preferring cuts across its longer sides and near its middle.
     */
    const cutOf = (list, [lo, hi]) => {
        const extents = [0, 1, 2].map((a) => hi[a] - lo[a] + 1);
        const longest = Math.max(...extents);
        let best = null;
        for (let axis = 0; axis < 3; axis++) {
            const n = extents[axis];
            if (n < 2) continue;
            const counts = new Int32Array(n);
            for (const i of list) counts[coordinate[axis](i) - lo[axis]]++;
            const leftPeak = new Int32Array(n);
            const rightPeak = new Int32Array(n);
            for (let s = 0; s < n; s++) leftPeak[s] = Math.max(s > 0 ? leftPeak[s - 1] : 0, counts[s]);
            for (let s = n - 1; s >= 0; s--) rightPeak[s] = Math.max(s < n - 1 ? rightPeak[s + 1] : 0, counts[s]);
            const from = Math.max(1, Math.floor(n * 0.15));
            const to = Math.min(n - 1, Math.ceil(n * 0.85));
            for (let s = from; s <= to; s++) {
                const neck = counts[s] / Math.max(1, Math.min(leftPeak[s - 1], rightPeak[s]));
                const score = neck + 0.15 * Math.abs(s / n - 0.5) - 0.1 * (n / longest);
                if (!best || score < best.score) best = { axis, at: lo[axis] + s, score };
            }
        }
        return best;
    };

    const split = (list) => {
        const bounds = boundsOf(list);
        const [lo, hi] = bounds;
        const volume = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
        // (A part spanning millions of voxels is never one piece: no need to build its hull to find out.)
        if (list.length === 1 || (volume < 4e6 && (() => {
            const planes = voxelHull(list);
            return planes && !holdsAir(planes, bounds);
        })())) {
            parts.push(list);
            return;
        }
        const pieces = connectedPieces(list);
        if (pieces.length > 1) {
            for (const piece of pieces) split(piece);
            return;
        }
        const cut = cutOf(list, bounds);
        if (!cut) {
            parts.push(list);
            return;
        }
        const below = [];
        const above = [];
        for (const i of list) (coordinate[cut.axis](i) < cut.at ? below : above).push(i);
        split(below);
        split(above);
    };

    const solid = [];
    for (let i = 0; i < cells.length; i++) if (cells[i] !== EMPTY) solid.push(i);
    split(solid);
    return parts;
}

// ---- The pieces ---------------------------------------------------------------------------

/** Sutherland-Hodgman: the part of a polygon on the low (keepBelow) or high side of an axis plane. */
function clipToAxis(polygon, axis, value, keepBelow) {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const da = keepBelow ? value - a[axis] : a[axis] - value;
        const db = keepBelow ? value - b[axis] : b[axis] - value;
        if (da >= 0) out.push(a);
        if ((da >= 0) !== (db >= 0)) {
            const t = da / (da - db);
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
        }
    }
    return out;
}

/**
 * The convex hull of the model inside a part: the surface triangles clipped to the part's
 * surface voxels, and the corners of its inside voxels. Planes [nx, ny, nz, d] (n.p <= d) in
 * metres, coplanar faces merged, and the hull's corners.
 */
function tightHull(part, voxels, triangles) {
    const { cells, touching, dims, origin, size } = voxels;
    const [nx, ny] = dims;
    const nxy = nx * ny;
    const inPart = new Set(part);
    const points = [];
    const seen = new Set();
    const add = (p) => {
        const key = `${p[0].toFixed(3)},${p[1].toFixed(3)},${p[2].toFixed(3)}`;
        if (seen.has(key)) return;
        seen.add(key);
        points.push(new Vector3(p[0], p[1], p[2]));
    };
    for (const i of part) {
        const x = i % nx;
        const y = Math.floor(i / nx) % ny;
        const z = Math.floor(i / nxy);
        const lo = [origin[0] + x * size, origin[1] + y * size, origin[2] + z * size];
        const hi = [lo[0] + size, lo[1] + size, lo[2] + size];
        if (cells[i] === INSIDE) {
            // Only where the part ends: an inside voxel walled in by the part adds nothing.
            if ([1, -1, nx, -nx, nxy, -nxy].every((offset) => inPart.has(i + offset))) continue;
            for (let c = 0; c < 8; c++) add([c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]]);
            continue;
        }
        for (const t of touching.get(i) ?? []) {
            let polygon = [0, 1, 2].map((v) => [triangles[t * 9 + v * 3], triangles[t * 9 + v * 3 + 1], triangles[t * 9 + v * 3 + 2]]);
            for (let a = 0; a < 3 && polygon.length; a++) {
                polygon = clipToAxis(polygon, a, lo[a], false);
                if (polygon.length) polygon = clipToAxis(polygon, a, hi[a], true);
            }
            for (const p of polygon) add(p);
        }
    }
    if (points.length < 4) return null;
    let hull;
    try {
        hull = new ConvexHull().setFromPoints(points);
    } catch {
        return null;
    }
    if (!hull.faces.length) return null;
    const planes = [];
    for (const face of hull.faces) {
        const plane = [face.normal.x, face.normal.y, face.normal.z, face.constant];
        if (!planes.some((q) => q[0] * plane[0] + q[1] * plane[1] + q[2] * plane[2] > 0.99999 && Math.abs(q[3] - plane[3]) < 0.01)) planes.push(plane);
    }
    const corners = hull.vertices.map((vertex) => [vertex.point.x, vertex.point.y, vertex.point.z]);
    return { planes, corners };
}

/** Most planes a piece may keep (each is a sum in every test against it, every frame). */
const MOST_PLANES = 40;

/**
 * A piece with fewer planes: as few of the hull's face directions as hold it to within `slack`
 * metres of the hull - spread over the sphere of directions (each next one the face direction
 * furthest from all chosen so far, starting with the biggest face's), each pushed out as far
 * as the hull's corners need, so the piece always holds the whole hull. At most MOST_PLANES.
 */
function simplifyPiece({ planes, corners }, slack) {
    if (planes.length <= 6) return planes;
    const support = (n) => Math.max(...corners.map((p) => n[0] * p[0] + n[1] * p[1] + n[2] * p[2]));
    // A face's size: how many of the hull's corners lie on it.
    const weight = planes.map((plane) => corners.filter((p) => Math.abs(plane[0] * p[0] + plane[1] * p[1] + plane[2] * p[2] - plane[3]) < 0.05).length);
    const order = [planes.indexOf(planes[weight.indexOf(Math.max(...weight))])];
    const nearest = planes.map((plane) => plane[0] * planes[order[0]][0] + plane[1] * planes[order[0]][1] + plane[2] * planes[order[0]][2]);
    while (order.length < Math.min(planes.length, MOST_PLANES)) {
        let next = -1;
        for (let i = 0; i < planes.length; i++) if (!order.includes(i) && (next < 0 || nearest[i] < nearest[next])) next = i;
        order.push(next);
        for (let i = 0; i < planes.length; i++) {
            nearest[i] = Math.max(nearest[i], planes[i][0] * planes[next][0] + planes[i][1] * planes[next][1] + planes[i][2] * planes[next][2]);
        }
    }
    const counts = [];
    for (let count = 6; count < order.length; count += count < 16 ? 2 : 4) counts.push(count);
    counts.push(order.length);
    let best = null;
    for (const count of counts) {
        const kept = order.slice(0, count).map((i) => [planes[i][0], planes[i][1], planes[i][2], support(planes[i])]);
        const vertices = polytopeVertices(kept);
        if (!vertices) continue;
        let reach = 0;
        for (const v of vertices) for (const p of planes) reach = Math.max(reach, p[0] * v[0] + p[1] * v[1] + p[2] * v[2] - p[3]);
        best = kept;
        if (reach <= slack) break;
    }
    return best ?? (planes.length <= MOST_PLANES ? planes : null);
}

/** The part of a polygon on the inner side of a plane (n.p <= d). */
function clipToPlane(polygon, [a, b, c, d]) {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
        const p = polygon[i];
        const q = polygon[(i + 1) % polygon.length];
        const dp = d - (a * p[0] + b * p[1] + c * p[2]);
        const dq = d - (a * q[0] + b * q[1] + c * q[2]);
        if (dp >= 0) out.push(p);
        if ((dp >= 0) !== (dq >= 0)) {
            const t = dp / (dp - dq);
            out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
        }
    }
    return out;
}

/** How far out a polytope is followed before it counts as not bounded (metres). */
const UNBOUNDED = 1e5;

/**
 * The faces of the polytope { p : n.p <= d for every plane } as polygons (a vast square on
 * each plane, cut down by all the others), or null if it is not bounded.
 */
function polytopeFaces(planes) {
    const faces = [];
    for (let i = 0; i < planes.length; i++) {
        const [a, b, c, d] = planes[i];
        const u = Math.abs(a) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const s = [b * u[2] - c * u[1], c * u[0] - a * u[2], a * u[1] - b * u[0]];
        const length = Math.hypot(...s);
        for (let k = 0; k < 3; k++) s[k] /= length;
        const t = [b * s[2] - c * s[1], c * s[0] - a * s[2], a * s[1] - b * s[0]];
        const centre = [a * d, b * d, c * d];
        let polygon = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([p, q]) => [0, 1, 2].map((k) => centre[k] + UNBOUNDED * (p * s[k] + q * t[k])));
        for (let j = 0; j < planes.length && polygon.length; j++) if (j !== i) polygon = clipToPlane(polygon, planes[j]);
        if (polygon.length < 3) continue;
        if (polygon.some((p) => Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])) > UNBOUNDED * 0.5)) return null;
        polygon.plane = planes[i];
        faces.push(polygon);
    }
    return faces.length >= 4 ? faces : null;
}

/** Corners of the polytope { p : n.p <= d for every plane }, or null if it is not bounded. */
function polytopeVertices(planes) {
    return polytopeFaces(planes)?.flat() ?? null;
}

/**
 * Puts each piece's outer planes first and counts them (`outer`): a plane is inner when most of
 * its face lies against another piece (a step out of it is still inside the hull), as where the
 * solid was cut in two. A ship caught inside a piece is pushed out through an outer face, the
 * way out of the hull, never through an inner one into the piece beside it.
 */
function sortFaces(pieces) {
    const inside = (p, except) => pieces.some((other) => other !== except
        && p[0] >= other.lo[0] && p[0] <= other.hi[0] && p[1] >= other.lo[1] && p[1] <= other.hi[1] && p[2] >= other.lo[2] && p[2] <= other.hi[2]
        && other.planes.every(([a, b, c, d]) => a * p[0] + b * p[1] + c * p[2] <= d));
    for (const piece of pieces) {
        const faces = polytopeFaces(piece.planes) ?? [];
        const against = new Map();
        for (const face of faces) {
            let covered = 0;
            let total = 0;
            for (let i = 1; i + 1 < face.length; i++) {
                const [a, b, c] = [face[0], face[i], face[i + 1]];
                for (const [u, v] of [[1 / 3, 1 / 3], [0.1, 0.1], [0.8, 0.1], [0.1, 0.8], [0.45, 0.45], [0.45, 0.1], [0.1, 0.45]]) {
                    const p = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v + face.plane[k]);
                    total += 1;
                    if (inside(p, piece)) covered += 1;
                }
            }
            against.set(face.plane, total > 0 && covered / total > 0.5);
        }
        const outer = piece.planes.filter((plane) => !against.get(plane));
        const inner = piece.planes.filter((plane) => against.get(plane));
        piece.planes = [...outer, ...inner];
        piece.outer = outer.length;
    }
}

// ---- Packing ------------------------------------------------------------------------------

/** Quarter metres in a plane's distance; a normal's parts are in 1/32767ths. */
const DISTANCE_STEP = 0.25;
const NORMAL_STEP = 32767;

/**
 * The pieces as the game reads them (core/HullShape.js decodeHullShape): per piece how many
 * planes it has and how many of them (the first) are outer, its bounds (whole metres, rounded
 * outwards), and every plane as four Int16s -
 * the normal, and its distance in DISTANCE_STEPs, rounded outwards so the piece never shrinks.
 */
function pack(pieces) {
    const counts = new Uint8Array(pieces.length * 2);
    const bounds = new Int16Array(pieces.length * 6);
    const planeCount = pieces.reduce((sum, piece) => sum + piece.planes.length, 0);
    const planes = new Int16Array(planeCount * 4);
    let k = 0;
    pieces.forEach((piece, index) => {
        if (piece.planes.length > 255) throw new Error('A piece with more than 255 planes');
        counts[index * 2] = piece.planes.length;
        counts[index * 2 + 1] = piece.outer;
        for (let a = 0; a < 3; a++) {
            bounds[index * 6 + a] = Math.floor(piece.lo[a]);
            bounds[index * 6 + 3 + a] = Math.ceil(piece.hi[a]);
        }
        for (const [a, b, c, d] of piece.planes) {
            const qa = Math.round(a * NORMAL_STEP);
            const qb = Math.round(b * NORMAL_STEP);
            const qc = Math.round(c * NORMAL_STEP);
            // The rounded normal turns the plane a little: pushing it out by what that can move
            // the piece's farthest corner keeps the whole piece behind it.
            const turned = (Math.abs(qa / NORMAL_STEP - a) + Math.abs(qb / NORMAL_STEP - b) + Math.abs(qc / NORMAL_STEP - c)) * piece.reach;
            planes[k++] = qa;
            planes[k++] = qb;
            planes[k++] = qc;
            planes[k++] = Math.ceil((d + turned) / DISTANCE_STEP);
        }
    });
    const base64 = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');
    return { pieces: pieces.length, counts: base64(counts), bounds: base64(bounds), planes: base64(planes) };
}

// ---- Checking -----------------------------------------------------------------------------

/** Signed distance of a point to the pieces (by their planes: exact inside, never more than the truth outside). */
function shapeDistance(pieces, p) {
    let best = Infinity;
    for (const piece of pieces) {
        if (p[0] < piece.lo[0] - best || p[0] > piece.hi[0] + best || p[1] < piece.lo[1] - best || p[1] > piece.hi[1] + best
            || p[2] < piece.lo[2] - best || p[2] > piece.hi[2] + best) continue;
        let worst = -Infinity;
        for (const [a, b, c, d] of piece.planes) worst = Math.max(worst, a * p[0] + b * p[1] + c * p[2] - d);
        best = Math.min(best, worst);
    }
    return best;
}

/** Distance from a point to a triangle (Ericson, Real-Time Collision Detection 5.1.5). */
function distanceToTriangle(p, triangles, o) {
    const a = [triangles[o], triangles[o + 1], triangles[o + 2]];
    const ab = [triangles[o + 3] - a[0], triangles[o + 4] - a[1], triangles[o + 5] - a[2]];
    const ac = [triangles[o + 6] - a[0], triangles[o + 7] - a[1], triangles[o + 8] - a[2]];
    const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const at = (u, v) => Math.hypot(p[0] - (a[0] + ab[0] * u + ac[0] * v), p[1] - (a[1] + ab[1] * u + ac[1] * v), p[2] - (a[2] + ab[2] * u + ac[2] * v));
    const d1 = dot(ab, ap);
    const d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return at(0, 0);
    const bp = [ap[0] - ab[0], ap[1] - ab[1], ap[2] - ab[2]];
    const d3 = dot(ab, bp);
    const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return at(1, 0);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
    const cp = [ap[0] - ac[0], ap[1] - ac[1], ap[2] - ac[2]];
    const d5 = dot(ab, cp);
    const d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return at(0, 1);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return at(1 - w, w);
    }
    const denom = 1 / (va + vb + vc);
    return at(vb * denom, vc * denom);
}

/** How far the pieces' outer faces stand off the model: distances (m) by share of their area. */
function standOff(pieces, triangles, cell) {
    const lo = [Infinity, Infinity, Infinity];
    for (let i = 0; i < triangles.length; i += 3) for (let a = 0; a < 3; a++) lo[a] = Math.min(lo[a], triangles[i + a]);
    const grid = new Map();
    const key = (x, y, z) => `${x},${y},${z}`;
    for (let t = 0; t < triangles.length / 9; t++) {
        const from = [0, 1, 2].map((a) => Math.floor((Math.min(triangles[t * 9 + a], triangles[t * 9 + 3 + a], triangles[t * 9 + 6 + a]) - lo[a]) / cell));
        const to = [0, 1, 2].map((a) => Math.floor((Math.max(triangles[t * 9 + a], triangles[t * 9 + 3 + a], triangles[t * 9 + 6 + a]) - lo[a]) / cell));
        for (let z = from[2]; z <= to[2]; z++) for (let y = from[1]; y <= to[1]; y++) for (let x = from[0]; x <= to[0]; x++) {
            const k = key(x, y, z);
            if (!grid.has(k)) grid.set(k, []);
            grid.get(k).push(t);
        }
    }
    const nearest = (p, reach) => {
        let best = reach;
        const c = [0, 1, 2].map((a) => Math.floor((p[a] - lo[a]) / cell));
        const r = Math.ceil(reach / cell);
        for (let z = c[2] - r; z <= c[2] + r; z++) for (let y = c[1] - r; y <= c[1] + r; y++) for (let x = c[0] - r; x <= c[0] + r; x++) {
            for (const t of grid.get(key(x, y, z)) ?? []) best = Math.min(best, distanceToTriangle(p, triangles, t * 9));
        }
        return best;
    };
    const samples = [];
    for (const piece of pieces) {
        for (const face of polytopeFaces(piece.planes) ?? []) {
            for (let i = 1; i + 1 < face.length; i++) {
                const [a, b, c] = [face[0], face[i], face[i + 1]];
                const area = 0.5 * Math.hypot(
                    (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
                    (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
                    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
                );
                const count = Math.max(1, Math.min(12, Math.round((4 * area) / (cell * cell))));
                for (let s = 0; s < count; s++) {
                    let u = (s * 0.618034 + 0.31) % 1;
                    let v = (s * 0.381966 + 0.17) % 1;
                    if (u + v > 1) {
                        u = 1 - u;
                        v = 1 - v;
                    }
                    const p = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v);
                    // A face against another piece is not on the outside: a step out of it is still inside.
                    const out = [0, 1, 2].map((k) => p[k] + face.plane[k]);
                    const covered = pieces.some((other) => other !== piece
                        && out[0] >= other.lo[0] && out[0] <= other.hi[0] && out[1] >= other.lo[1] && out[1] <= other.hi[1] && out[2] >= other.lo[2] && out[2] <= other.hi[2]
                        && other.planes.every(([na, nb, nc, d]) => na * out[0] + nb * out[1] + nc * out[2] <= d));
                    if (covered) continue;
                    samples.push([nearest(p, 2 * cell), area / count]);
                }
            }
        }
    }
    samples.sort((x, y) => x[0] - y[0]);
    const total = samples.reduce((sum, [, w]) => sum + w, 0);
    const at = (share) => {
        let sum = 0;
        for (const [d, w] of samples) if ((sum += w) >= share * total) return d;
        return samples.at(-1)?.[0] ?? 0;
    };
    return { median: at(0.5), p90: at(0.9), p99: at(0.99) };
}

/**
 * How well the pieces fit the model: how much of the model's surface lies outside them (it
 * should be none), and how far their faces stand off the surface, by area.
 */
function report(pieces, triangles) {
    let rng = 7;
    const random = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
    let area = 0;
    let outside = 0;
    let deepest = 0;
    for (let t = 0; t < triangles.length / 9; t++) {
        const o = t * 9;
        const ab = [triangles[o + 3] - triangles[o], triangles[o + 4] - triangles[o + 1], triangles[o + 5] - triangles[o + 2]];
        const ac = [triangles[o + 6] - triangles[o], triangles[o + 7] - triangles[o + 1], triangles[o + 8] - triangles[o + 2]];
        const triangleArea = 0.5 * Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]);
        if (!(triangleArea > 0)) continue;
        const samples = Math.max(1, Math.min(40, Math.round(triangleArea / 400)));
        for (let s = 0; s < samples; s++) {
            let u = random();
            let v = random();
            if (u + v > 1) {
                u = 1 - u;
                v = 1 - v;
            }
            const p = [0, 1, 2].map((a) => triangles[o + a] + ab[a] * u + ac[a] * v);
            const d = shapeDistance(pieces, p);
            area += triangleArea / samples;
            if (d > 1) outside += triangleArea / samples;
            deepest = Math.max(deepest, d);
        }
    }
    return { outsidePercent: (100 * outside) / area, deepest };
}

// ---- Main ---------------------------------------------------------------------------------

async function build(id, spec) {
    const started = performance.now();
    const triangles = await readTriangles(spec.file, spec.placement, spec.skip);
    const voxels = voxelise(triangles, spec.voxel);
    fillInside(voxels, spec.closing);
    const distance = distanceToSolid(voxels);
    const parts = decompose(voxels, distance, spec.tolerance / spec.voxel);
    const pieces = [];
    for (const part of parts) {
        const hull = tightHull(part, voxels, triangles);
        if (!hull) continue;
        const lo = [0, 1, 2].map((a) => Math.min(...hull.corners.map((p) => p[a])));
        const hi = [0, 1, 2].map((a) => Math.max(...hull.corners.map((p) => p[a])));
        const box = [[1, 0, 0, hi[0]], [-1, 0, 0, -lo[0]], [0, 1, 0, hi[1]], [0, -1, 0, -lo[1]], [0, 0, 1, hi[2]], [0, 0, -1, -lo[2]]];
        let planes = simplifyPiece(hull, spec.voxel / 2) ?? box;
        // A hull of points that all but lie in a plane can come out open at its edges, or as a
        // sliver reaching far past them: its box closes it (the hull lies inside its box, so the
        // box takes nothing of it away).
        const pastBox = (vertices) => !vertices || vertices.some((v) => [0, 1, 2].some((a) => v[a] < lo[a] - 1 || v[a] > hi[a] + 1));
        if (pastBox(polytopeVertices(planes))) planes = [...planes, ...box.filter((side) => !planes.some((plane) => plane[0] * side[0] + plane[1] * side[1] + plane[2] * side[2] > 0.99999))];
        if (!polytopeVertices(planes)) planes = box;
        const vertices = polytopeVertices(planes) ?? hull.corners;
        for (const v of vertices) {
            for (let a = 0; a < 3; a++) {
                lo[a] = Math.min(lo[a], v[a]);
                hi[a] = Math.max(hi[a], v[a]);
            }
        }
        const reach = Math.max(...vertices.map((v) => Math.hypot(...v)));
        pieces.push({ planes, lo, hi, reach });
    }
    sortFaces(pieces);
    const fit = report(pieces, triangles);
    const off = standOff(pieces, triangles, Math.max(4, spec.tolerance));
    const packed = pack(pieces);
    const planeCount = pieces.reduce((sum, piece) => sum + piece.planes.length, 0);
    console.log(`${id}: ${triangles.length / 9} triangles -> ${pieces.length} pieces, ${planeCount} planes `
        + `(${Math.round((packed.counts.length + packed.bounds.length + packed.planes.length) / 1024)} KB); `
        + `surface outside the pieces ${fit.outsidePercent.toFixed(2)}% (deepest ${fit.deepest.toFixed(1)} m); `
        + `pieces stand off the model by ${off.median.toFixed(1)} m (half their outside), ${off.p90.toFixed(1)} m (90%), ${off.p99.toFixed(1)} m (99%); `
        + `${((performance.now() - started) / 1000).toFixed(1)} s`);
    return { voxel: spec.voxel, tolerance: spec.tolerance, ...packed };
}

function writeModule(shapes) {
    const lines = Object.entries(shapes).sort(([a], [b]) => a.localeCompare(b)).map(([id, shape]) => `    ${id}: Object.freeze(${JSON.stringify(shape)}),`);
    const text = `/**
 * The solid of every great hull as its model shows it: convex pieces that ships cannot fly
 * through (core/HullShape.js). GENERATED by tools/game-models/hulls/build_hulls.mjs from the
 * models in public/assets - do not edit; run it again after a model changes.
 *
 * By model id (a ship class's \`model\`): \`pieces\` how many, \`counts\` each one's number of planes
 * and how many of those (its first) face out of the hull rather than against another piece
 * (Uint8 x2), \`bounds\` each one's box (Int16 x6: min x y z, max x y z, metres), \`planes\` every
 * plane (Int16 x4: the outward normal in 1/32767ths, how far out it lies in quarter metres),
 * all base64; \`voxel\` and \`tolerance\` (metres) are what it was traced at.
 */
export const HULL_SHAPES = Object.freeze({
${lines.join('\n')}
});
`;
    fs.writeFileSync(OUTPUT, text);
}

async function main() {
    const requested = process.argv.slice(2);
    const ids = requested.length ? requested : Object.keys(HULLS);
    for (const id of ids) if (!HULLS[id]) throw new Error(`No hull "${id}" (known: ${Object.keys(HULLS).join(', ')})`);
    // Hulls not rebuilt this time keep what they had.
    let shapes = {};
    if (fs.existsSync(OUTPUT)) shapes = { ...(await import(`${OUTPUT}?${Date.now()}`)).HULL_SHAPES };
    for (const id of ids) shapes[id] = await build(id, HULLS[id]);
    writeModule(shapes);
    console.log(`wrote ${path.relative(REPO, OUTPUT)}`);
}

await main();
