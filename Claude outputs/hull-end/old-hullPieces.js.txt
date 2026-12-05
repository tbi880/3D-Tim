import * as THREE from 'three';
import { createRng } from '../../core/math.js';

/**
 * A hull broken into pieces: a model's triangles shared out among a few lumps of it, so that
 * each lump can be drawn, moved and turned by itself (scene/ShipsLayer.jsx `BrokenHull`).
 *
 * Nothing is cut. Every triangle goes whole to the lump whose heart it is nearest, so a
 * break runs along the edges of the plating - ragged, as torn metal is - and the pieces
 * share the model's own vertices and materials: only a list of triangles each is new.
 */

const scratchPoint = new THREE.Vector3();
const scratchBox = new THREE.Box3();
const scratchMatrix = new THREE.Matrix4();
const AXES = ['x', 'y', 'z'];

/**
 * Where the hearts of the pieces lie, in a box that runs from -1 to 1 each way: strung out
 * along `long` (0, 1, 2: the hull's longest side) and thrown off it to the sides, so no break
 * is a clean slice across the hull. The same for the same `salt` every time.
 * @returns {THREE.Vector3[]}
 */
export function pieceHearts(count, long = 2, salt = 1) {
    const rng = createRng(salt * 7919 + count);
    return Array.from({ length: count }, (_, index) => {
        const heart = new THREE.Vector3((rng() * 2 - 1) * 0.7, (rng() * 2 - 1) * 0.7, (rng() * 2 - 1) * 0.7);
        heart[AXES[long]] = -1 + (2 * index + 1 + (rng() - 0.5) * 0.9) / count;
        return heart;
    });
}

/** Which of `hearts` a point (in the same box) is nearest. */
function nearest(hearts, x, y, z) {
    let best = 0;
    let least = Infinity;
    for (let i = 0; i < hearts.length; i++) {
        const heart = hearts[i];
        const distance = (x - heart.x) ** 2 + (y - heart.y) ** 2 + (z - heart.z) ** 2;
        if (distance < least) {
            least = distance;
            best = i;
        }
    }
    return best;
}

/**
 * Breaks a model into `count` pieces (fewer, if some would be empty).
 * @param {THREE.Object3D} root the model as loaded; left as it is
 * @param {number} count how many pieces
 * @param {number} [salt] another number, another way of breaking
 * @returns {{ object: THREE.Group, centre: THREE.Vector3 }[]} each piece - its meshes, placed as
 *   they are under `root` - and its middle, in `root`'s own axes. A piece's meshes use the
 *   model's materials as they are: swap them as for the whole model.
 */
export function splitHull(root, count, salt = 1) {
    root.updateMatrixWorld(true);
    const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const meshes = [];
    const bounds = new THREE.Box3();
    root.traverse((node) => {
        // (Flames and the like that bend with a skeleton belong to a ship that still flies.)
        if (!node.isMesh || node.isSkinnedMesh || !node.geometry?.attributes.position) return;
        const placed = new THREE.Matrix4().multiplyMatrices(toRoot, node.matrixWorld);
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        bounds.union(scratchBox.copy(node.geometry.boundingBox).applyMatrix4(placed));
        meshes.push({ node, placed });
    });
    if (meshes.length === 0 || bounds.isEmpty()) return [];

    const middle = bounds.getCenter(new THREE.Vector3());
    const half = bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5).max(scratchPoint.setScalar(1e-6));
    const long = half.x >= half.y && half.x >= half.z ? 0 : half.y >= half.z ? 1 : 2;
    const hearts = pieceHearts(count, long, salt);
    /** Which piece a point of the model (in `root`'s axes) belongs to. */
    const pieceOf = (point) => nearest(hearts, (point.x - middle.x) / half.x, (point.y - middle.y) / half.y, (point.z - middle.z) / half.z);

    const pieces = hearts.map(() => ({ object: new THREE.Group(), centre: new THREE.Vector3(), weight: 0 }));
    const place = (piece, mesh, placed) => {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(placed);
        piece.object.add(mesh);
    };

    for (const { node, placed } of meshes) {
        const { geometry } = node;
        const position = geometry.attributes.position;
        // Many copies of one part drawn at once go whole, with whichever piece their middle is in.
        if (node.isInstancedMesh) {
            const piece = pieces[pieceOf(scratchBox.copy(geometry.boundingBox).applyMatrix4(placed).getCenter(scratchPoint))];
            const copy = node.clone();
            place(piece, copy, placed);
            piece.centre.addScaledVector(scratchPoint, position.count);
            piece.weight += position.count;
            continue;
        }

        // Each vertex's piece, once; a triangle goes with its first corner.
        const owner = new Uint8Array(position.count);
        const sums = pieces.map(() => new THREE.Vector3());
        const counts = new Uint32Array(pieces.length);
        for (let i = 0; i < position.count; i++) {
            scratchPoint.fromBufferAttribute(position, i).applyMatrix4(placed);
            owner[i] = pieceOf(scratchPoint);
            sums[owner[i]].add(scratchPoint);
            counts[owner[i]] += 1;
        }
        const index = geometry.index;
        const corners = index ? index.count : position.count;
        const cornerAt = index ? (i) => index.getX(i) : (i) => i;
        const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: corners, materialIndex: 0 }];
        const lists = pieces.map(() => ({ indices: [], groups: [] }));
        for (const group of groups) {
            const starts = lists.map((list) => list.indices.length);
            const end = Math.min(corners, group.start + group.count);
            for (let i = group.start; i + 2 < end; i += 3) {
                const a = cornerAt(i);
                lists[owner[a]].indices.push(a, cornerAt(i + 1), cornerAt(i + 2));
            }
            lists.forEach((list, k) => {
                if (list.indices.length > starts[k]) list.groups.push({ start: starts[k], count: list.indices.length - starts[k], materialIndex: group.materialIndex ?? 0 });
            });
        }
        lists.forEach((list, k) => {
            if (list.indices.length === 0) return;
            const part = new THREE.BufferGeometry();
            for (const [name, attribute] of Object.entries(geometry.attributes)) part.setAttribute(name, attribute);
            part.setIndex(position.count > 65535 ? new THREE.Uint32BufferAttribute(list.indices, 1) : new THREE.Uint16BufferAttribute(list.indices, 1));
            if (Array.isArray(node.material)) list.groups.forEach((group) => part.addGroup(group.start, group.count, group.materialIndex));
            // The whole model's bounds: more than the piece needs, never less.
            part.boundingBox = geometry.boundingBox.clone();
            if (!geometry.boundingSphere) geometry.computeBoundingSphere();
            part.boundingSphere = geometry.boundingSphere.clone();
            const mesh = new THREE.Mesh(part, node.material);
            mesh.name = node.name;
            place(pieces[k], mesh, scratchMatrix.copy(placed));
            pieces[k].centre.add(sums[k]);
            pieces[k].weight += counts[k];
        });
    }

    return pieces
        .filter((piece) => piece.weight > 0)
        .map((piece) => ({ object: piece.object, centre: piece.centre.divideScalar(piece.weight) }));
}
