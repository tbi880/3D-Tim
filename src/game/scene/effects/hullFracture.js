import * as THREE from 'three';

/**
 * A hull broken into solid pieces.
 *
 * A ship's model is a skin: plating with nothing behind it. Shared out among pieces as it
 * is, it comes apart like paper - sheets with ragged edges and the far side of the hull seen
 * through every gap. Here it is broken as a solid thing breaks:
 *
 *  - The space the hull takes up is divided into cells round a few "hearts" set inside it
 *    (each point of the hull belongs to the heart it is nearest). The breaks between cells
 *    are not flat: space is bent a little before the nearest heart is looked for, so a break
 *    wanders as a real one does.
 *  - The skin is CUT along the breaks. A triangle that lies across one is divided, each part
 *    going to its own cell, so a break is a clean line through the plating and not a
 *    saw-tooth along the edges of triangles.
 *  - Every break is CLOSED. Where two cells part, the hull's cross-section there is found
 *    (the outline the skin draws on the break) and filled with a face: the inside of the
 *    ship, laid open. It is drawn with decks and bulkheads (scene/models/wreckMaterials.js)
 *    and is not flat either, but rough, as torn structure is. Each cell gets its own side of
 *    it, so a piece is a closed lump with thickness, whichever way it turns.
 *
 * The cells are gathered into a few great pieces (`groups`): what the hull first comes apart
 * into. In the last explosion every cell goes its own way.
 *
 * The work is done once for a model, a little at a time (`fractureJob().step(ms)`), so that
 * breaking up a station of a hundred thousand triangles never holds up a frame.
 *
 * Nothing here needs the models to be watertight (they are not: what cannot be seen has been
 * left out of them). Whether a point of a break is inside the hull is asked four ways - by
 * what the skin's outline does to its left, its right, above and below - and three must agree.
 */

/** How many squares the grid a break's face is built on has along its longer side. */
const GRID = 22;
/** How many of a model's vertices its hearts are found from. */
const SAMPLES = 2400;
/** A break wanders by this share of the distance between hearts, in swells this many times that distance long. */
const WANDER = 0.085;
const WANDER_LENGTH = 1.5;
/** The face of a break is rough: it stands in and out by this share of the distance between hearts. */
const RELIEF = 0.05;

// ---- Noise (the same numbers every time) -------------------------------------------------

function hash(x, y, z, salt) {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683) ^ Math.imul(salt, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise, 0..1, that changes once in a unit. */
function noise3(x, y, z, salt) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    let fx = x - xi;
    let fy = y - yi;
    let fz = z - zi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const a = hash(xi, yi, zi, salt);
    const b = hash(xi + 1, yi, zi, salt);
    const c = hash(xi, yi + 1, zi, salt);
    const d = hash(xi + 1, yi + 1, zi, salt);
    const e = hash(xi, yi, zi + 1, salt);
    const f = hash(xi + 1, yi, zi + 1, salt);
    const g = hash(xi, yi + 1, zi + 1, salt);
    const h = hash(xi + 1, yi + 1, zi + 1, salt);
    const low = a + (b - a) * fx + (c - a + (a - b - c + d) * fx) * fy;
    const high = e + (f - e) * fx + (g - e + (e - f - g + h) * fx) * fy;
    return low + (high - low) * fz;
}

/** How space is bent before the nearest heart is looked for: `out` gets how far the point (x, y, z) is moved. */
function makeWander(spacing, salt) {
    const reach = spacing * WANDER;
    const scale = 1 / (spacing * WANDER_LENGTH);
    const fine = scale * 2.7;
    return (x, y, z, out) => {
        out[0] = reach * (2 * noise3(x * scale, y * scale, z * scale, salt) - 1 + 0.35 * (2 * noise3(x * fine, y * fine, z * fine, salt + 3) - 1));
        out[1] = reach * (2 * noise3(x * scale, y * scale, z * scale, salt + 1) - 1 + 0.35 * (2 * noise3(x * fine, y * fine, z * fine, salt + 4) - 1));
        out[2] = reach * (2 * noise3(x * scale, y * scale, z * scale, salt + 2) - 1 + 0.35 * (2 * noise3(x * fine, y * fine, z * fine, salt + 5) - 1));
    };
}

// ---- Hearts --------------------------------------------------------------------------------

/**
 * Where the hearts of the cells lie: spread evenly through the hull, wherever the hull is
 * (a ring has them all round it, none in the empty middle), and inside it rather than on its
 * skin. `points` are some of its vertices (x, y, z, x, y, z...).
 * @returns {Float64Array} x, y, z of each heart
 */
export function findHearts(points, count, salt = 1) {
    const total = points.length / 3;
    const wanted = Math.max(1, Math.min(count, total));
    const hearts = new Float64Array(wanted * 3);
    const least = new Float64Array(total).fill(Infinity);
    // The first is a point of the hull's own choosing (by `salt`); each next, the point furthest from all so far.
    let next = Math.floor(hash(salt, 7, 13, 5) * total) % total;
    for (let k = 0; k < wanted; k++) {
        const hx = points[next * 3];
        const hy = points[next * 3 + 1];
        const hz = points[next * 3 + 2];
        hearts[k * 3] = hx;
        hearts[k * 3 + 1] = hy;
        hearts[k * 3 + 2] = hz;
        let far = -1;
        for (let i = 0; i < total; i++) {
            const d = (points[i * 3] - hx) ** 2 + (points[i * 3 + 1] - hy) ** 2 + (points[i * 3 + 2] - hz) ** 2;
            if (d < least[i]) least[i] = d;
            if (far < 0 || least[i] > least[far]) far = i;
        }
        next = far;
    }
    // Twice: each heart moves to the middle of the points that are nearest it - off the skin, into the hull.
    const sums = new Float64Array(wanted * 4);
    for (let round = 0; round < 2; round++) {
        sums.fill(0);
        for (let i = 0; i < total; i++) {
            const k = nearestHeart(hearts, wanted, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
            sums[k * 4] += points[i * 3];
            sums[k * 4 + 1] += points[i * 3 + 1];
            sums[k * 4 + 2] += points[i * 3 + 2];
            sums[k * 4 + 3] += 1;
        }
        for (let k = 0; k < wanted; k++) {
            if (sums[k * 4 + 3] === 0) continue;
            hearts[k * 3] = sums[k * 4] / sums[k * 4 + 3];
            hearts[k * 3 + 1] = sums[k * 4 + 1] / sums[k * 4 + 3];
            hearts[k * 3 + 2] = sums[k * 4 + 2] / sums[k * 4 + 3];
        }
    }
    return hearts;
}

function nearestHeart(hearts, count, x, y, z) {
    let best = 0;
    let least = Infinity;
    for (let k = 0; k < count; k++) {
        const d = (x - hearts[k * 3]) ** 2 + (y - hearts[k * 3 + 1]) ** 2 + (z - hearts[k * 3 + 2]) ** 2;
        if (d < least) {
            least = d;
            best = k;
        }
    }
    return best;
}

// ---- Cutting -------------------------------------------------------------------------------

/** True if point a comes before point b (any fixed order will do: it makes both sides of a cut work out the same point). */
const before = (a, b) => (a.x !== b.x ? a.x < b.x : a.y !== b.y ? a.y < b.y : a.z < b.z);

/** The point where the line a-b crosses from `fa` >= 0 to `fb` < 0 (or back). */
function crossing(a, fa, b, fb) {
    const first = before(a, b);
    const p = first ? a : b;
    const q = first ? b : a;
    const fp = first ? fa : fb;
    const fq = first ? fb : fa;
    const t = fp / (fp - fq);
    return {
        x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t,
        w0: p.w0 + (q.w0 - p.w0) * t, w1: p.w1 + (q.w1 - p.w1) * t, w2: p.w2 + (q.w2 - p.w2) * t, id: -1,
    };
}

/** What is left of a polygon where `values` (one for each corner) are not below zero. */
function clipPolygon(polygon, values) {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const fa = values[i];
        const fb = values[(i + 1) % polygon.length];
        if (fa >= 0) out.push(a);
        if ((fa >= 0) !== (fb >= 0)) out.push(crossing(a, fa, b, fb));
    }
    return out;
}

/** The same for a flat polygon of { u, v, ... } corners; `mix(a, b, t)` makes the corner a share `t` of the way from a to b. */
function clipFlat(polygon, value, mix) {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const fa = value(a);
        const fb = value(b);
        if (fa >= 0) out.push(a);
        if ((fa >= 0) !== (fb >= 0)) out.push(mix(a, b, fa / (fa - fb)));
    }
    return out;
}

// ---- The work ------------------------------------------------------------------------------

/**
 * @typedef {object} BrokenCell
 * @property {THREE.Group} object the cell's share of the model's meshes, placed as they are under the model's root; they use the model's own materials
 * @property {THREE.BufferGeometry | null} faces the faces of its breaks with cells of other great pieces (the model root's axes): `position`, `normal`,
 *   `breakDepth` (how far in from the skin, as a share of the distance between hearts) and `breakPlane` (the flat way the break faces)
 * @property {THREE.BufferGeometry | null} innerFaces the same for its breaks with cells of its own great piece: not seen until that comes apart
 * @property {number[]} touches the other great pieces it has a break with
 * @property {THREE.Vector3} centre its middle, in the root's axes
 * @property {number} group which great piece it belongs to
 * @property {number} weight how much of the hull it is (0..1)
 */

/**
 * Breaks a model up, a little at a time: a generator that yields between pieces of work and
 * returns the result (see `fractureJob` and `fractureHull`).
 * @param {THREE.Object3D} root the model as loaded; left as it is
 * @param {{ cells?: number, groups?: number, salt?: number }} [options] how many cells, gathered into how many great pieces
 * @returns {Generator<void, { cells: BrokenCell[], groups: { centre: THREE.Vector3, cells: number[], weight: number }[], spacing: number, centre: THREE.Vector3, radius: number }>}
 */
export function* fractureSteps(root, { cells: wantedCells = 8, groups: wantedGroups = 3, salt = 1 } = {}) {
    root.updateMatrixWorld(true);
    const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const scratch = new THREE.Vector3();
    const empty = { cells: [], groups: [], spacing: 0, centre: new THREE.Vector3(), radius: 0 };

    // -- The model's meshes, and every vertex in the root's axes.
    const meshes = [];
    const bounds = new THREE.Box3();
    root.traverse((node) => {
        // (Flames and the like that bend with a skeleton belong to a ship that still flies.)
        if (!node.isMesh || node.isSkinnedMesh || !node.geometry?.attributes.position) return;
        const placed = new THREE.Matrix4().multiplyMatrices(toRoot, node.matrixWorld);
        const position = node.geometry.attributes.position;
        const at = new Float32Array(position.count * 3);
        for (let i = 0; i < position.count; i++) {
            scratch.fromBufferAttribute(position, i).applyMatrix4(placed);
            at[i * 3] = scratch.x;
            at[i * 3 + 1] = scratch.y;
            at[i * 3 + 2] = scratch.z;
            bounds.expandByPoint(scratch);
        }
        meshes.push({ node, placed, position, at, count: position.count });
    });
    if (meshes.length === 0 || bounds.isEmpty()) return empty;
    yield;

    // -- Hearts, from a spread of the vertices.
    const vertices = meshes.reduce((sum, mesh) => sum + mesh.count, 0);
    const stride = Math.max(1, Math.floor(vertices / SAMPLES));
    const samples = [];
    for (const mesh of meshes) {
        for (let i = (mesh.count > stride ? Math.floor(stride / 2) : 0); i < mesh.count; i += stride) samples.push(mesh.at[i * 3], mesh.at[i * 3 + 1], mesh.at[i * 3 + 2]);
    }
    const hearts = findHearts(samples, wantedCells, salt);
    const count = hearts.length / 3;
    const centre = bounds.getCenter(new THREE.Vector3());
    const radius = bounds.getSize(new THREE.Vector3()).length() / 2;
    if (count < 2) return empty;
    let spacing = 0;
    for (let k = 0; k < count; k++) {
        let least = Infinity;
        for (let j = 0; j < count; j++) {
            if (j !== k) least = Math.min(least, Math.hypot(hearts[k * 3] - hearts[j * 3], hearts[k * 3 + 1] - hearts[j * 3 + 1], hearts[k * 3 + 2] - hearts[j * 3 + 2]));
        }
        spacing += least / count;
    }
    const wander = makeWander(spacing, salt * 31 + 7);
    const moved = [0, 0, 0];
    const heartSquare = new Float64Array(count);
    for (let k = 0; k < count; k++) heartSquare[k] = hearts[k * 3] ** 2 + hearts[k * 3 + 1] ** 2 + hearts[k * 3 + 2] ** 2;
    /** How much nearer the (bent) point is to heart `k` than to heart `j`: not below zero on k's side of their break. */
    const side = (x, y, z, k, j) => 2 * (x * (hearts[k * 3] - hearts[j * 3]) + y * (hearts[k * 3 + 1] - hearts[j * 3 + 1]) + z * (hearts[k * 3 + 2] - hearts[j * 3 + 2])) + heartSquare[j] - heartSquare[k];
    yield;

    // -- Every vertex bent, and whose cell it is in.
    for (const mesh of meshes) {
        mesh.bent = new Float32Array(mesh.count * 3);
        mesh.owner = new Uint8Array(mesh.count);
        for (let i = 0; i < mesh.count; i++) {
            const x = mesh.at[i * 3];
            const y = mesh.at[i * 3 + 1];
            const z = mesh.at[i * 3 + 2];
            wander(x, y, z, moved);
            mesh.bent[i * 3] = x + moved[0];
            mesh.bent[i * 3 + 1] = y + moved[1];
            mesh.bent[i * 3 + 2] = z + moved[2];
            mesh.owner[i] = nearestHeart(hearts, count, x + moved[0], y + moved[1], z + moved[2]);
            if (i % 8192 === 8191) yield;
        }
    }

    // -- The skin shared out, cut where it lies across a break.
    const cells = Array.from({ length: count }, () => ({ parts: [], faces: { position: [], normal: [], depth: [], plane: [], index: [], ranges: [] }, sum: new THREE.Vector3(), weight: 0 }));
    const longest = (spacing * 0.3) ** 2;
    for (const mesh of meshes) {
        const { node, bent, owner, at } = mesh;
        const geometry = node.geometry;
        // Many copies of one part drawn at once go whole, with whichever cell their middle is in.
        if (node.isInstancedMesh) {
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            geometry.boundingBox.getCenter(scratch).applyMatrix4(mesh.placed);
            const cell = cells[nearestHeart(hearts, count, scratch.x, scratch.y, scratch.z)];
            cell.parts.push({ mesh, whole: true });
            cell.sum.addScaledVector(scratch, mesh.count);
            cell.weight += mesh.count;
            continue;
        }
        const index = geometry.index;
        const corners = index ? index.count : mesh.count;
        const cornerAt = index ? (i) => index.getX(i) : (i) => i;
        const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: corners, materialIndex: 0 }];
        /** Each cell's share of this mesh: triangles by material group (a corner below zero is one of `cuts`), and the corners made by cutting. */
        const shares = cells.map(() => ({ lists: groups.map(() => []), cuts: [] }));
        const corner = (v) => ({ x: bent[v * 3], y: bent[v * 3 + 1], z: bent[v * 3 + 2], w0: 0, w1: 0, w2: 0, id: v });
        const values = [];
        let worked = 0;
        for (let g = 0; g < groups.length; g++) {
            const end = Math.min(corners, groups[g].start + groups[g].count);
            for (let i = groups[g].start; i + 2 < end; i += 3) {
                const a = cornerAt(i);
                const b = cornerAt(i + 1);
                const c = cornerAt(i + 2);
                const ka = owner[a];
                const kb = owner[b];
                const kc = owner[c];
                if (ka === kb && kb === kc) {
                    shares[ka].lists[g].push(a, b, c);
                    continue;
                }
                // Across a break. A triangle that is long beside the cells may reach into ones none of its corners is in.
                const size = Math.max(
                    (at[a * 3] - at[b * 3]) ** 2 + (at[a * 3 + 1] - at[b * 3 + 1]) ** 2 + (at[a * 3 + 2] - at[b * 3 + 2]) ** 2,
                    (at[b * 3] - at[c * 3]) ** 2 + (at[b * 3 + 1] - at[c * 3 + 1]) ** 2 + (at[b * 3 + 2] - at[c * 3 + 2]) ** 2,
                    (at[c * 3] - at[a * 3]) ** 2 + (at[c * 3 + 1] - at[a * 3 + 1]) ** 2 + (at[c * 3 + 2] - at[a * 3 + 2]) ** 2,
                );
                const pa = corner(a);
                const pb = corner(b);
                const pc = corner(c);
                pa.w0 = 1;
                pb.w1 = 1;
                pc.w2 = 1;
                for (let k = 0; k < count; k++) {
                    if (size <= longest && k !== ka && k !== kb && k !== kc) continue;
                    let polygon = [pa, pb, pc];
                    for (let j = 0; j < count && polygon.length >= 3; j++) {
                        if (j === k) continue;
                        let below = 0;
                        for (let n = 0; n < polygon.length; n++) {
                            values[n] = side(polygon[n].x, polygon[n].y, polygon[n].z, k, j);
                            if (values[n] < 0) below++;
                        }
                        if (below === 0) continue;
                        polygon = below === polygon.length ? [] : clipPolygon(polygon, values);
                    }
                    if (polygon.length < 3) continue;
                    const share = shares[k];
                    const ids = polygon.map((point) => {
                        if (point.id >= 0) return point.id;
                        share.cuts.push(a, b, c, point.w0, point.w1, point.w2);
                        return -(share.cuts.length / 6);
                    });
                    for (let n = 1; n + 1 < ids.length; n++) share.lists[g].push(ids[0], ids[n], ids[n + 1]);
                }
                if (++worked % 1500 === 0) yield;
            }
            yield;
        }
        shares.forEach((share, k) => {
            if (share.lists.some((list) => list.length > 0)) cells[k].parts.push({ mesh, groups, share });
        });
    }

    // -- The faces of the breaks: for each two cells that touch, the hull's cross-section between them, filled.
    const basisU = new THREE.Vector3();
    const basisV = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const middle = new THREE.Vector3();
    const triangleNormal = new THREE.Vector3();
    const edgeA = new THREE.Vector3();
    const edgeB = new THREE.Vector3();
    const vertexNormal = new THREE.Vector3();
    const normalMatrix = new THREE.Matrix3();
    const reach = radius * 4;
    for (let k = 0; k < count; k++) {
        for (let j = k + 1; j < count; j++) {
            normal.set(hearts[j * 3] - hearts[k * 3], hearts[j * 3 + 1] - hearts[k * 3 + 1], hearts[j * 3 + 2] - hearts[k * 3 + 2]);
            const apart = normal.length();
            if (apart < 1e-9) continue;
            normal.divideScalar(apart);
            middle.set((hearts[j * 3] + hearts[k * 3]) / 2, (hearts[j * 3 + 1] + hearts[k * 3 + 1]) / 2, (hearts[j * 3 + 2] + hearts[k * 3 + 2]) / 2);
            // u x v = the way from k to j: a face wound anticlockwise in (u, v) is seen from j's side.
            basisU.set(Math.abs(normal.x) < 0.8 ? 1 : 0, Math.abs(normal.x) < 0.8 ? 0 : 1, 0).cross(normal).normalize();
            basisV.crossVectors(normal, basisU);

            // Where on their break the two cells really meet: nearer to no third heart.
            let patch = [{ u: -reach, v: -reach }, { u: reach, v: -reach }, { u: reach, v: reach }, { u: -reach, v: reach }];
            const borders = [];
            for (let c = 0; c < count && patch.length >= 3; c++) {
                if (c === k || c === j) continue;
                const dx = hearts[c * 3] - hearts[k * 3];
                const dy = hearts[c * 3 + 1] - hearts[k * 3 + 1];
                const dz = hearts[c * 3 + 2] - hearts[k * 3 + 2];
                const g0 = -2 * (middle.x * dx + middle.y * dy + middle.z * dz) + heartSquare[c] - heartSquare[k];
                const gu = -2 * (basisU.x * dx + basisU.y * dy + basisU.z * dz);
                const gv = -2 * (basisV.x * dx + basisV.y * dy + basisV.z * dz);
                const steep = Math.hypot(gu, gv);
                if (steep < 1e-12) {
                    if (g0 < 0) patch = [];
                    continue;
                }
                const border = { a: gu / steep, b: gv / steep, c: g0 / steep };
                const value = (point) => border.a * point.u + border.b * point.v + border.c;
                if (patch.every((point) => value(point) >= 0)) continue;
                patch = clipFlat(patch, value, (p, q, t) => ({ u: p.u + (q.u - p.u) * t, v: p.v + (q.v - p.v) * t }));
                borders.push(border);
            }
            if (patch.length < 3) continue;
            let u0 = Infinity;
            let u1 = -Infinity;
            let v0 = Infinity;
            let v1 = -Infinity;
            for (const point of patch) {
                u0 = Math.min(u0, point.u);
                u1 = Math.max(u1, point.u);
                v0 = Math.min(v0, point.v);
                v1 = Math.max(v1, point.v);
            }

            // The outline the skin draws on the break (all of the break, not only the patch: what is inside it is told from the whole).
            const segments = [];   // au, av, bu, bv, then where its ends are in the root's axes (6): the hull's inside is on its left
            let su0 = Infinity;
            let su1 = -Infinity;
            let sv0 = Infinity;
            let sv1 = -Infinity;
            for (const mesh of meshes) {
                if (mesh.node.isInstancedMesh) continue;
                const { bent, at } = mesh;
                const geometry = mesh.node.geometry;
                const sides = (mesh.sides ??= new Float64Array(mesh.count));
                for (let i = 0; i < mesh.count; i++) sides[i] = side(bent[i * 3], bent[i * 3 + 1], bent[i * 3 + 2], j, k);
                const index = geometry.index;
                const corners = index ? index.count : mesh.count;
                const normals = geometry.attributes.normal ?? null;
                normalMatrix.getNormalMatrix(mesh.placed);
                const ends = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
                for (let i = 0; i + 2 < corners; i += 3) {
                    const a = index ? index.getX(i) : i;
                    const b = index ? index.getX(i + 1) : i + 1;
                    const c = index ? index.getX(i + 2) : i + 2;
                    const fa = sides[a] >= 0;
                    const fb = sides[b] >= 0;
                    const fc = sides[c] >= 0;
                    if (fa === fb && fb === fc) continue;
                    let found = 0;
                    for (let e = 0; e < 3 && found < 2; e++) {
                        let p = e === 0 ? a : e === 1 ? b : c;
                        let q = e === 0 ? b : e === 1 ? c : a;
                        if ((sides[p] >= 0) === (sides[q] >= 0)) continue;
                        // (The same end first whichever triangle asks: the point is the cut skin's own corner, to the last bit.)
                        const px = bent[p * 3];
                        const qx = bent[q * 3];
                        const first = px !== qx ? px < qx : bent[p * 3 + 1] !== bent[q * 3 + 1] ? bent[p * 3 + 1] < bent[q * 3 + 1] : bent[p * 3 + 2] < bent[q * 3 + 2];
                        if (!first) [p, q] = [q, p];
                        const t = sides[p] / (sides[p] - sides[q]);
                        const x = bent[p * 3] + (bent[q * 3] - bent[p * 3]) * t - middle.x;
                        const y = bent[p * 3 + 1] + (bent[q * 3 + 1] - bent[p * 3 + 1]) * t - middle.y;
                        const z = bent[p * 3 + 2] + (bent[q * 3 + 2] - bent[p * 3 + 2]) * t - middle.z;
                        const o = found * 5;
                        ends[o] = x * basisU.x + y * basisU.y + z * basisU.z;
                        ends[o + 1] = x * basisV.x + y * basisV.y + z * basisV.z;
                        ends[o + 2] = at[p * 3] + (at[q * 3] - at[p * 3]) * t;
                        ends[o + 3] = at[p * 3 + 1] + (at[q * 3 + 1] - at[p * 3 + 1]) * t;
                        ends[o + 4] = at[p * 3 + 2] + (at[q * 3 + 2] - at[p * 3 + 2]) * t;
                        found++;
                    }
                    if (found < 2) continue;
                    // Which way is out of the hull here: the way the triangle faces (as it is lit, if it is wound the other way).
                    edgeA.set(at[b * 3] - at[a * 3], at[b * 3 + 1] - at[a * 3 + 1], at[b * 3 + 2] - at[a * 3 + 2]);
                    edgeB.set(at[c * 3] - at[a * 3], at[c * 3 + 1] - at[a * 3 + 1], at[c * 3 + 2] - at[a * 3 + 2]);
                    triangleNormal.crossVectors(edgeA, edgeB);
                    if (normals) {
                        vertexNormal.fromBufferAttribute(normals, a).add(scratch.fromBufferAttribute(normals, b)).add(scratch.fromBufferAttribute(normals, c)).applyMatrix3(normalMatrix);
                        if (vertexNormal.dot(triangleNormal) < 0) triangleNormal.negate();
                    }
                    const outU = triangleNormal.dot(basisU);
                    const outV = triangleNormal.dot(basisV);
                    const du = ends[5] - ends[0];
                    const dv = ends[6] - ends[1];
                    const turn = outU * dv - outV * du;
                    if (turn === 0 || (du === 0 && dv === 0)) continue;
                    const from = turn > 0 ? 0 : 5;
                    const to = turn > 0 ? 5 : 0;
                    segments.push(ends[from], ends[from + 1], ends[to], ends[to + 1], ends[from + 2], ends[from + 3], ends[from + 4], ends[to + 2], ends[to + 3], ends[to + 4]);
                    su0 = Math.min(su0, ends[0], ends[5]);
                    su1 = Math.max(su1, ends[0], ends[5]);
                    sv0 = Math.min(sv0, ends[1], ends[6]);
                    sv1 = Math.max(sv1, ends[1], ends[6]);
                }
            }
            yield;
            // The grid: over the patch, no further than the outline reaches.
            u0 = Math.max(u0, su0);
            u1 = Math.min(u1, su1);
            v0 = Math.max(v0, sv0);
            v1 = Math.min(v1, sv1);
            if (segments.length === 0 || u1 - u0 < spacing * 0.01 || v1 - v0 < spacing * 0.01) continue;
            const square = Math.max(u1 - u0, v1 - v0) / GRID;
            // (Set off a little, so that no line of the grid runs along a straight side of the outline.)
            u0 -= square * 0.5173;
            v0 -= square * 0.4831;
            const columns = Math.ceil((u1 - u0) / square) + 2;
            const rows = Math.ceil((v1 - v0) / square) + 2;

            // Where the outline crosses each line of the grid.
            const across = Array.from({ length: rows }, () => []);   // { at: u, sign, segment, share }
            const along = Array.from({ length: columns }, () => []);  // { at: v, sign, segment, share }
            const total = segments.length / 10;
            for (let s = 0; s < total; s++) {
                const au = segments[s * 10];
                const av = segments[s * 10 + 1];
                const bu = segments[s * 10 + 2];
                const bv = segments[s * 10 + 3];
                if (av !== bv) {
                    const low = Math.max(0, Math.ceil((Math.min(av, bv) - v0) / square));
                    const high = Math.min(rows - 1, Math.floor((Math.max(av, bv) - v0) / square));
                    for (let r = low; r <= high; r++) {
                        const line = v0 + r * square;
                        if ((av <= line) === (bv <= line)) continue;
                        const share = (line - av) / (bv - av);
                        across[r].push({ at: au + (bu - au) * share, sign: bv > av ? 1 : -1, segment: s, share });
                    }
                }
                if (au !== bu) {
                    const low = Math.max(0, Math.ceil((Math.min(au, bu) - u0) / square));
                    const high = Math.min(columns - 1, Math.floor((Math.max(au, bu) - u0) / square));
                    for (let c = low; c <= high; c++) {
                        const line = u0 + c * square;
                        if ((au <= line) === (bu <= line)) continue;
                        const share = (line - au) / (bu - au);
                        along[c].push({ at: av + (bv - av) * share, sign: bu < au ? 1 : -1, segment: s, share });
                    }
                }
            }
            const byPlace = (p, q) => p.at - q.at;
            for (const list of across) list.sort(byPlace);
            for (const list of along) list.sort(byPlace);

            // Each corner of the grid: inside the hull if three of the four ways of asking say so.
            const votes = new Uint8Array(rows * columns);
            for (let r = 0; r < rows; r++) {
                const list = across[r];
                let sum = 0;
                for (const each of list) sum += each.sign;
                let passed = 0;
                let n = 0;
                for (let c = 0; c < columns; c++) {
                    const line = u0 + c * square;
                    while (n < list.length && list[n].at < line) passed += list[n++].sign;
                    if (sum - passed >= 1) votes[r * columns + c]++;
                    if (-passed >= 1) votes[r * columns + c]++;
                }
            }
            for (let c = 0; c < columns; c++) {
                const list = along[c];
                let sum = 0;
                for (const each of list) sum += each.sign;
                let passed = 0;
                let n = 0;
                for (let r = 0; r < rows; r++) {
                    const line = v0 + r * square;
                    while (n < list.length && list[n].at < line) passed += list[n++].sign;
                    if (sum - passed >= 1) votes[r * columns + c]++;
                    if (-passed >= 1) votes[r * columns + c]++;
                }
            }
            const inside = (r, c) => votes[r * columns + c] >= 3;
            // How far in from the skin each corner is, in squares (through the grid: good enough for shading and for the rough of the face).
            const deep = new Float32Array(rows * columns);
            let any = false;
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < columns; c++) {
                    if (!inside(r, c)) continue;
                    any = true;
                    deep[r * columns + c] = r === 0 || c === 0 || r === rows - 1 || c === columns - 1 ? 1 : 1e9;
                }
            }
            if (!any) continue;
            for (let pass = 0; pass < 2; pass++) {
                const forward = pass === 0;
                for (let n = 0; n < rows * columns; n++) {
                    const cellIndex = forward ? n : rows * columns - 1 - n;
                    if (deep[cellIndex] === 0) continue;
                    const r = Math.floor(cellIndex / columns);
                    const c = cellIndex - r * columns;
                    const rr = forward ? r - 1 : r + 1;
                    const cc = forward ? c - 1 : c + 1;
                    let least = deep[cellIndex];
                    if (rr >= 0 && rr < rows) least = Math.min(least, deep[rr * columns + c] + 1);
                    if (cc >= 0 && cc < columns) least = Math.min(least, deep[r * columns + cc] + 1);
                    if (rr >= 0 && rr < rows && cc >= 0 && cc < columns) least = Math.min(least, deep[rr * columns + cc] + 1.414);
                    const cb = forward ? c + 1 : c - 1;
                    if (rr >= 0 && rr < rows && cb >= 0 && cb < columns) least = Math.min(least, deep[rr * columns + cb] + 1.414);
                    deep[cellIndex] = least;
                }
            }

            // -- The face itself, square by square.
            const faceK = cells[k].faces;
            const faceJ = cells[j].faces;
            const startK = faceK.index.length;
            const startJ = faceJ.index.length;
            const made = new Map();
            const pairSalt = salt * 977 + k * 31 + j;
            const rough = spacing * RELIEF;
            const grain = 1 / (spacing * 0.3);
            const height = (u, v) => rough * ((1 - Math.abs(2 * noise3(u * grain, v * grain, 0.5, pairSalt) - 1)) * 1.2 - 0.6 + 0.7 * (noise3(u * grain * 2.9, v * grain * 2.9, 3.5, pairSalt) - 0.5));
            const borderDistance = (u, v) => {
                let least = Infinity;
                for (const border of borders) least = Math.min(least, border.a * u + border.b * v + border.c);
                return least;
            };
            const step = square * 0.35;
            /** Adds a corner of the face to both cells, and gives back its number. `fixed`: where it is, if it is a corner of the cut skin itself. */
            const add = (point) => {
                const { u, v } = point;
                const depth = point.depth * square;
                let x;
                let y;
                let z;
                let nx = normal.x;
                let ny = normal.y;
                let nz = normal.z;
                if (point.fixed) {
                    [x, y, z] = point.fixed;
                } else {
                    // Rough in the middle; true to the break at the skin and where a third cell begins, so the faces of a piece meet.
                    const fade = Math.min(1, Math.max(0, Math.min(depth, borderDistance(u, v)) / (square * 2.2)));
                    const ease = fade * fade * (3 - 2 * fade);
                    const h = height(u, v) * ease;
                    const hu = (height(u + step, v) - height(u - step, v)) / (2 * step) * ease;
                    const hv = (height(u, v + step) - height(u, v - step)) / (2 * step) * ease;
                    const bx = middle.x + basisU.x * u + basisV.x * v + normal.x * h;
                    const by = middle.y + basisU.y * u + basisV.y * v + normal.y * h;
                    const bz = middle.z + basisU.z * u + basisV.z * v + normal.z * h;
                    // (Unbent: back from the space the break is flat in to the model's own.)
                    x = bx;
                    y = by;
                    z = bz;
                    for (let n = 0; n < 3; n++) {
                        wander(x, y, z, moved);
                        x = bx - moved[0];
                        y = by - moved[1];
                        z = bz - moved[2];
                    }
                    nx -= basisU.x * hu + basisV.x * hv;
                    ny -= basisU.y * hu + basisV.y * hv;
                    nz -= basisU.z * hu + basisV.z * hv;
                    const length = Math.hypot(nx, ny, nz);
                    nx /= length;
                    ny /= length;
                    nz /= length;
                }
                const number = faceK.position.length / 3;
                const other = faceJ.position.length / 3;
                faceK.position.push(x, y, z);
                faceK.normal.push(nx, ny, nz);
                faceK.depth.push(depth / spacing);
                faceK.plane.push(normal.x, normal.y, normal.z);
                faceJ.position.push(x, y, z);
                faceJ.normal.push(-nx, -ny, -nz);
                faceJ.depth.push(depth / spacing);
                faceJ.plane.push(-normal.x, -normal.y, -normal.z);
                point.numbers = [number, other];
                return point;
            };
            const cornerPoint = (r, c) => {
                const key = r * columns + c;
                if (!made.has(key)) made.set(key, { u: u0 + c * square, v: v0 + r * square, depth: deep[key] });
                return made.get(key);
            };
            const fixedAt = (each) => {
                const o = each.segment * 10;
                return [
                    segments[o + 4] + (segments[o + 7] - segments[o + 4]) * each.share,
                    segments[o + 5] + (segments[o + 8] - segments[o + 5]) * each.share,
                    segments[o + 6] + (segments[o + 9] - segments[o + 6]) * each.share,
                ];
            };
            /** Where the outline crosses the grid's line between two corners (the crossing nearest the corner that is outside). */
            const crossingPoint = (list, low, high, outsideIsHigh, key, place) => {
                if (made.has(key)) return made.get(key);
                let chosen = null;
                for (const each of list) {
                    if (each.at <= low || each.at >= high) continue;
                    if (!chosen || outsideIsHigh) chosen = each;
                    if (!outsideIsHigh) break;
                }
                const where = chosen ? chosen.at : (low + high) / 2;
                const point = { ...place(where), depth: 0, fixed: chosen ? fixedAt(chosen) : null, segment: chosen ? chosen.segment : -1 };
                made.set(key, point);
                return point;
            };
            const segmentEnd = (s, last) => {
                const o = s * 10;
                return { u: segments[o + (last ? 2 : 0)], v: segments[o + (last ? 3 : 1)], depth: 0, fixed: [segments[o + (last ? 7 : 4)], segments[o + (last ? 8 : 5)], segments[o + (last ? 9 : 6)]], segment: s };
            };
            const emit = (a, b, c) => {
                for (const point of [a, b, c]) if (!point.numbers) add(point);
                faceK.index.push(a.numbers[0], b.numbers[0], c.numbers[0]);
                faceJ.index.push(a.numbers[1], c.numbers[1], b.numbers[1]);
            };
            const mixPoints = (p, q, t) => ({
                u: p.u + (q.u - p.u) * t, v: p.v + (q.v - p.v) * t, depth: p.depth + (q.depth - p.depth) * t,
                fixed: p.fixed && q.fixed ? [p.fixed[0] + (q.fixed[0] - p.fixed[0]) * t, p.fixed[1] + (q.fixed[1] - p.fixed[1]) * t, p.fixed[2] + (q.fixed[2] - p.fixed[2]) * t] : null,
            });
            const triangle = (a, b, c) => {
                // Only as far as the patch goes: beyond it the break is another pair's.
                let whole = true;
                for (const border of borders) {
                    const fa = border.a * a.u + border.b * a.v + border.c;
                    const fb = border.a * b.u + border.b * b.v + border.c;
                    const fc = border.a * c.u + border.b * c.v + border.c;
                    if (fa < 0 && fb < 0 && fc < 0) return;
                    if (fa < 0 || fb < 0 || fc < 0) whole = false;
                }
                if (whole) {
                    emit(a, b, c);
                    return;
                }
                let polygon = [a, b, c];
                for (const border of borders) {
                    polygon = clipFlat(polygon, (point) => border.a * point.u + border.b * point.v + border.c, mixPoints);
                    if (polygon.length < 3) return;
                }
                for (let n = 1; n + 1 < polygon.length; n++) emit(polygon[0], polygon[n], polygon[n + 1]);
            };
            const inSquare = (point, r, c) => point.u >= u0 + c * square - 1e-9 && point.u <= u0 + (c + 1) * square + 1e-9 && point.v >= v0 + r * square - 1e-9 && point.v <= v0 + (r + 1) * square + 1e-9;
            const shape = [];
            for (let r = 0; r + 1 < rows; r++) {
                for (let c = 0; c + 1 < columns; c++) {
                    const i0 = inside(r, c);
                    const i1 = inside(r, c + 1);
                    const i2 = inside(r + 1, c + 1);
                    const i3 = inside(r + 1, c);
                    if (!i0 && !i1 && !i2 && !i3) continue;
                    if (i0 && i1 && i2 && i3) {
                        triangle(cornerPoint(r, c), cornerPoint(r, c + 1), cornerPoint(r + 1, c + 1));
                        triangle(cornerPoint(r, c), cornerPoint(r + 1, c + 1), cornerPoint(r + 1, c));
                        continue;
                    }
                    // Round the square anticlockwise from a corner that is inside: its inside corners, and where the outline crosses its sides.
                    const flags = [i0, i1, i2, i3];
                    const start = flags.indexOf(true);
                    shape.length = 0;
                    let plain = true;
                    let leaving = null;
                    for (let n = 0; n < 4; n++) {
                        const e = (start + n) % 4;
                        const here = flags[e];
                        const next = flags[(e + 1) % 4];
                        if (here) shape.push(e === 0 ? cornerPoint(r, c) : e === 1 ? cornerPoint(r, c + 1) : e === 2 ? cornerPoint(r + 1, c + 1) : cornerPoint(r + 1, c));
                        if (here === next) continue;
                        let point;
                        if (e === 0) point = crossingPoint(across[r], u0 + c * square, u0 + (c + 1) * square, !next, rows * columns + r * columns + c, (w) => ({ u: w, v: v0 + r * square }));
                        else if (e === 1) point = crossingPoint(along[c + 1], v0 + r * square, v0 + (r + 1) * square, !next, 2 * rows * columns + r * columns + c + 1, (w) => ({ u: u0 + (c + 1) * square, v: w }));
                        else if (e === 2) point = crossingPoint(across[r + 1], u0 + c * square, u0 + (c + 1) * square, next, rows * columns + (r + 1) * columns + c, (w) => ({ u: w, v: v0 + (r + 1) * square }));
                        else point = crossingPoint(along[c], v0 + r * square, v0 + (r + 1) * square, next, 2 * rows * columns + r * columns + c, (w) => ({ u: u0 + c * square, v: w }));
                        if (here) {
                            leaving = point;
                        } else if (leaving && leaving.segment >= 0 && point.segment >= 0 && leaving.segment !== point.segment) {
                            // Between leaving the hull and coming back into it the outline may turn a corner inside this square: the face turns it too.
                            const first = segmentEnd(leaving.segment, true);
                            const last = segmentEnd(point.segment, false);
                            if (inSquare(first, r, c) && inSquare(last, r, c)) {
                                shape.push(first);
                                if (Math.hypot(first.u - last.u, first.v - last.v) > square * 1e-4) shape.push(last);
                                plain = false;
                            }
                        }
                        shape.push(point);
                    }
                    if (shape.length < 3) continue;
                    if (plain) {
                        for (let n = 1; n + 1 < shape.length; n++) triangle(shape[0], shape[n], shape[n + 1]);
                    } else {
                        const outline = shape.map((point) => new THREE.Vector2(point.u, point.v));
                        for (const [a, b, c2] of THREE.ShapeUtils.triangulateShape(outline, [])) triangle(shape[a], shape[b], shape[c2]);
                    }
                }
            }
            if (faceK.index.length > startK) {
                faceK.ranges.push({ other: j, start: startK, count: faceK.index.length - startK });
                faceJ.ranges.push({ other: k, start: startJ, count: faceJ.index.length - startJ });
            }
            yield;
        }
    }

    // -- Each cell's meshes built.
    const result = [];
    for (const cell of cells) {
        const object = new THREE.Group();
        for (const part of cell.parts) {
            const { mesh } = part;
            const { node, placed } = mesh;
            let made;
            if (part.whole) {
                made = node.clone();
            } else {
                const built = buildShare(node.geometry, mesh, part.groups, part.share, Array.isArray(node.material));
                made = new THREE.Mesh(built.geometry, node.material);
                cell.sum.add(built.sum);
                cell.weight += built.count;
            }
            made.name = node.name;
            made.matrixAutoUpdate = false;
            made.matrix.copy(placed);
            object.add(made);
            yield;
        }
        if (cell.weight === 0) continue;
        cell.made = { object, faces: null, innerFaces: null, touches: [], centre: cell.sum.divideScalar(cell.weight), group: 0, weight: cell.weight / vertices };
        result.push(cell.made);
    }
    if (result.length < 2) return empty;

    // -- The great pieces: the cells gathered round a few of their own number, the one nearest the middle of the hull first.
    const middles = [];
    for (const cell of result) middles.push(cell.centre.x, cell.centre.y, cell.centre.z);
    const leaders = findHearts(middles, Math.min(wantedGroups, result.length), salt + 11);
    const leaderCount = leaders.length / 3;
    for (const cell of result) cell.group = nearestHeart(leaders, leaderCount, cell.centre.x, cell.centre.y, cell.centre.z);
    let groups = Array.from({ length: leaderCount }, (_, g) => {
        const members = result.map((cell, index) => (cell.group === g ? index : -1)).filter((index) => index >= 0);
        const weight = members.reduce((sum, index) => sum + result[index].weight, 0);
        const middleOf = new THREE.Vector3();
        for (const index of members) middleOf.addScaledVector(result[index].centre, result[index].weight / Math.max(weight, 1e-9));
        return { centre: middleOf, cells: members, weight };
    }).filter((group) => group.cells.length > 0);
    const whole = new THREE.Vector3();
    for (const cell of result) whole.addScaledVector(cell.centre, cell.weight);
    groups = groups.sort((a, b) => a.centre.distanceToSquared(whole) - b.centre.distanceToSquared(whole));
    groups.forEach((group, g) => {
        for (const index of group.cells) result[index].group = g;
    });

    // -- Each cell's faces, as two lists over the same corners: those of breaks between great pieces, and those inside its own.
    for (const cell of cells) {
        if (!cell.made || cell.faces.index.length === 0) continue;
        const { position, normal: normals, depth, plane, index, ranges } = cell.faces;
        const outer = [];
        const inner = [];
        for (const range of ranges) {
            const other = cells[range.other].made;
            const between = other && other.group !== cell.made.group;
            if (between && !cell.made.touches.includes(other.group)) cell.made.touches.push(other.group);
            const list = between ? outer : inner;
            for (let n = range.start; n < range.start + range.count; n++) list.push(index[n]);
        }
        const attributes = {
            position: new THREE.Float32BufferAttribute(position, 3),
            normal: new THREE.Float32BufferAttribute(normals, 3),
            breakDepth: new THREE.Float32BufferAttribute(depth, 1),
            breakPlane: new THREE.Float32BufferAttribute(plane, 3),
        };
        const facesOf = (list) => {
            if (list.length === 0) return null;
            const faces = new THREE.BufferGeometry();
            for (const [name, attribute] of Object.entries(attributes)) faces.setAttribute(name, attribute);
            faces.setIndex(position.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(list, 1) : new THREE.Uint16BufferAttribute(list, 1));
            faces.computeBoundingSphere();
            faces.computeBoundingBox();
            return faces;
        };
        cell.made.faces = facesOf(outer);
        cell.made.innerFaces = facesOf(inner);
        yield;
    }
    return { cells: result, groups, spacing, centre: whole, radius };
}

/** One cell's share of one mesh, as a geometry of its own: the vertices it uses, and the ones made by cutting. */
function buildShare(geometry, mesh, groups, share, multi) {
    const count = mesh.count;
    const remap = new Int32Array(count).fill(-1);
    const used = [];
    for (const list of share.lists) {
        for (const v of list) {
            if (v >= 0 && remap[v] < 0) {
                remap[v] = used.length;
                used.push(v);
            }
        }
    }
    const cuts = share.cuts.length / 6;
    const total = used.length + cuts;
    const built = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
        const size = attribute.itemSize;
        // (An attribute packed in with others, or one kept as whole numbers, is copied out as plain fractions.)
        const plain = !attribute.isInterleavedBufferAttribute && attribute.array instanceof Float32Array;
        const array = new Float32Array(total * size);
        for (let n = 0; n < used.length; n++) {
            const v = used[n];
            if (plain) for (let s = 0; s < size; s++) array[n * size + s] = attribute.array[v * size + s];
            else for (let s = 0; s < size; s++) array[n * size + s] = attribute.getComponent(v, s);
        }
        for (let n = 0; n < cuts; n++) {
            const a = share.cuts[n * 6];
            const b = share.cuts[n * 6 + 1];
            const c = share.cuts[n * 6 + 2];
            const wa = share.cuts[n * 6 + 3];
            const wb = share.cuts[n * 6 + 4];
            const wc = share.cuts[n * 6 + 5];
            const o = (used.length + n) * size;
            let square = 0;
            for (let s = 0; s < size; s++) {
                const value = plain
                    ? wa * attribute.array[a * size + s] + wb * attribute.array[b * size + s] + wc * attribute.array[c * size + s]
                    : wa * attribute.getComponent(a, s) + wb * attribute.getComponent(b, s) + wc * attribute.getComponent(c, s);
                array[o + s] = value;
                square += value * value;
            }
            if (name === 'normal' && square > 0) {
                const length = Math.sqrt(square);
                for (let s = 0; s < size; s++) array[o + s] /= length;
            }
        }
        built.setAttribute(name, new THREE.BufferAttribute(array, size));
    }
    const indices = [];
    share.lists.forEach((list, g) => {
        if (list.length === 0) return;
        if (multi) built.addGroup(indices.length, list.length, groups[g].materialIndex ?? 0);
        for (const v of list) indices.push(v >= 0 ? remap[v] : used.length - v - 1);
    });
    built.setIndex(total > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : new THREE.Uint16BufferAttribute(indices, 1));
    built.computeBoundingSphere();
    built.computeBoundingBox();
    // Its middle, in the root's axes, from the vertices it was given whole.
    const sum = new THREE.Vector3();
    for (const v of used) {
        sum.x += mesh.at[v * 3];
        sum.y += mesh.at[v * 3 + 1];
        sum.z += mesh.at[v * 3 + 2];
    }
    return { geometry: built, sum, count: used.length };
}

/** Breaks a model up at once (tests, tools): see `fractureSteps`. */
export function fractureHull(root, options) {
    const steps = fractureSteps(root, options);
    for (;;) {
        const { done, value } = steps.next();
        if (done) return value;
    }
}

/**
 * The same work as a job that can be done a few milliseconds at a time.
 * @returns {{ done: boolean, result: ReturnType<typeof fractureHull> | null, step(ms: number): boolean }} `step` is true once it is done
 */
export function fractureJob(root, options, now = () => performance.now()) {
    const steps = fractureSteps(root, options);
    const job = {
        done: false,
        result: null,
        step(ms) {
            if (job.done) return true;
            const until = now() + ms;
            do {
                const { done, value } = steps.next();
                if (done) {
                    job.done = true;
                    job.result = value;
                    return true;
                }
            } while (now() < until);
            return false;
        },
    };
    return job;
}

// ---- Getting it done ahead of time ----------------------------------------------------------

/** Each model's jobs, by its loaded scene and then by "cells|groups|salt"; and those still to finish, in the order asked for. */
const jobsOf = new WeakMap();
const waiting = [];

/**
 * The job of breaking up a model one way (made the first time it is asked for, kept for
 * good: every ship of a class breaks the same way, on every device). It is worked on a
 * little each frame (`workOnFractures`), so by the time a hull dies its pieces are there.
 */
export function fractureOf(scene, cells, groups, salt) {
    if (!jobsOf.has(scene)) jobsOf.set(scene, new Map());
    const ways = jobsOf.get(scene);
    const key = `${cells}|${groups}|${salt}`;
    if (!ways.has(key)) {
        const job = fractureJob(scene, { cells, groups, salt });
        ways.set(key, job);
        waiting.push(job);
    }
    return ways.get(key);
}

/** Gives the oldest unfinished job `ms` milliseconds. */
export function workOnFractures(ms) {
    while (waiting.length > 0 && waiting[0].done) waiting.shift();
    if (waiting.length > 0) waiting[0].step(ms);
}
