import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { World } from '../../src/game/core/World.js';
import { BREAK_APART, breakupPose, breakupSeconds, breaksApartAt, pieceCount, pieceMotion, wreckTurn } from '../../src/game/scene/effects/breakup.js';
import { pieceHearts, splitHull } from '../../src/game/scene/effects/hullPieces.js';

/**
 * The end of a great hull (scene/effects/breakup.js, hullPieces.js): it comes apart, its
 * pieces go on turning the same way at different rates, and the great explosion takes them.
 */

function wreckOf(classId, spin = [0, 0, 0]) {
    const world = new World({ seed: 5 });
    world.setSector('cinder');
    const ship = world.spawnShip(classId, { position: [0, 0, 0], faction: 'umbra' });
    ship.spin.fromArray(spin);
    return ship;
}

/** A model of two meshes: a long box of many small plates in two materials, and a tower set on it, turned and scaled. */
function model() {
    const root = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(40, 20, 400, 4, 2, 40), [new THREE.MeshBasicMaterial({ name: 'hull' }), new THREE.MeshBasicMaterial({ name: 'glow' })]);
    hull.geometry.clearGroups();
    const corners = hull.geometry.index.count;
    hull.geometry.addGroup(0, corners - 300, 0);
    hull.geometry.addGroup(corners - 300, 300, 1);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 3, 3, 3).toNonIndexed(), new THREE.MeshBasicMaterial({ name: 'hull' }));
    tower.position.set(0, 30, -150);
    tower.scale.set(20, 40, 20);
    tower.rotation.y = 0.4;
    const mount = new THREE.Group();
    mount.position.set(0, 0, 10);
    mount.add(tower);
    root.add(hull, mount);
    return { root, hull, tower };
}

const trianglesOf = (object) => {
    let triangles = 0;
    object.traverse((node) => {
        if (node.isMesh) triangles += (node.geometry.index ? node.geometry.index.count : node.geometry.attributes.position.count) / 3;
    });
    return triangles;
};

test('a hull is shared out among its pieces: every triangle to one of them, none cut, none left over', () => {
    const { root, hull, tower } = model();
    const whole = trianglesOf(root);
    const pieces = splitHull(root, 5, 3);
    assert.equal(pieces.length, 5);
    assert.equal(pieces.reduce((sum, piece) => sum + trianglesOf(piece.object), 0), whole);
    for (const piece of pieces) assert.ok(trianglesOf(piece.object) > whole * 0.03, 'no piece is a crumb');

    // The pieces share the model's vertices and materials: only their lists of triangles are new.
    const parts = [];
    pieces.forEach((piece) => piece.object.traverse((node) => { if (node.isMesh) parts.push(node); }));
    for (const part of parts) {
        const source = part.geometry.attributes.position === hull.geometry.attributes.position ? hull : tower;
        assert.equal(part.geometry.attributes.position, source.geometry.attributes.position);
        assert.equal(part.material, source.material);
        assert.ok(part.geometry.index, 'each has its own list');
    }
    // Both of the hull's materials are still drawn, by the groups of each piece.
    const glowing = parts.filter((part) => Array.isArray(part.material)).reduce((sum, part) => sum + part.geometry.groups.filter((group) => group.materialIndex === 1).reduce((n, group) => n + group.count, 0), 0);
    assert.equal(glowing, 300);
    // The model itself is left as it was.
    assert.equal(trianglesOf(root), whole);
    assert.equal(hull.parent, root);
});

test('the pieces lie along the hull, each where its triangles are, and a mesh keeps its place in its piece', () => {
    const { root, tower } = model();
    const pieces = splitHull(root, 4, 1);
    const along = pieces.map((piece) => piece.centre.z);
    assert.deepEqual([...along].sort((a, b) => a - b), along, 'in order along the hull\'s length');
    assert.ok(along[0] < -100 && along[3] > 60, `from one end to the other: ${along.map((z) => z.toFixed(0))}`);

    // The tower stands where it stood: its piece's mesh carries the tower's whole placing under the root.
    root.updateMatrixWorld(true);
    const towerParts = [];
    pieces.forEach((piece) => piece.object.traverse((node) => { if (node.isMesh && node.geometry.attributes.position === tower.geometry.attributes.position) towerParts.push(node); }));
    assert.ok(towerParts.length >= 1);
    for (const part of towerParts) assert.ok(part.matrix.equals(tower.matrixWorld));
    const where = towerParts[0].geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(towerParts[0].matrix);
    assert.ok(where.distanceTo(new THREE.Vector3(0, 30, -140)) < 1e-6);
});

test('the same hull breaks the same way every time, and another salt breaks it another way', () => {
    const first = splitHull(model().root, 5, 7).map((piece) => trianglesOf(piece.object));
    const again = splitHull(model().root, 5, 7).map((piece) => trianglesOf(piece.object));
    const other = splitHull(model().root, 5, 8).map((piece) => trianglesOf(piece.object));
    assert.deepEqual(again, first);
    assert.notDeepEqual(other, first);
    assert.equal(pieceHearts(6, 2, 4).length, 6);
    assert.deepEqual(splitHull(new THREE.Group(), 4), [], 'nothing to break');
});

test('a hull comes apart part of the way to its end: a great one into more pieces', () => {
    const carrier = wreckOf('penumbra');
    const frigate = wreckOf('harrier');
    assert.ok(Math.abs(breaksApartAt(carrier) - breakupSeconds(carrier) * BREAK_APART.at) < 1e-9);
    assert.ok(breaksApartAt(carrier) > 1.5 && breaksApartAt(carrier) < breakupSeconds(carrier) * 0.5);
    assert.equal(pieceCount(carrier), BREAK_APART.hugePieces);
    assert.equal(pieceCount(frigate), BREAK_APART.pieces);
    carrier.breakupSeconds = 7;
    assert.ok(Math.abs(breaksApartAt(carrier) - 2.1) < 1e-9, 'a staged ending keeps its own time');
});

test('the pieces turn the same way the hull was turning, each at its own rate, and draw apart', () => {
    const ship = wreckOf('penumbra', [0, 0.2, 0]);
    const axis = new THREE.Vector3();
    assert.equal(wreckTurn(ship, axis), 0.2);
    assert.deepEqual(axis.toArray(), [0, 1, 0]);

    const count = pieceCount(ship);
    const after4 = Array.from({ length: count }, (_, index) => ({ ...pieceMotion(ship, index, count, 4, 0, {}) }));
    // In the world a piece turns by what the wreck turns (0.2 rad/s) and its own on top of that.
    const rates = after4.map((motion) => 0.2 + motion.turn / 4);
    assert.ok(rates.every((rate) => rate > 0), `all the same way round: ${rates.map((rate) => rate.toFixed(2))}`);
    assert.equal(new Set(rates.map((rate) => rate.toFixed(4))).size, count, 'no two at the same rate');
    assert.ok(Math.abs(Math.min(...rates) - 0.2 * BREAK_APART.turns[0]) < 1e-9 && Math.abs(Math.max(...rates) - 0.2 * BREAK_APART.turns[1]) < 1e-9);
    assert.ok(after4.every((motion) => motion.drift > ship.boundingRadius * 0.1 && motion.scale === 1), 'they have drawn apart, and are whole');
    assert.ok(new Set(after4.map((motion) => motion.drift.toFixed(2))).size > 1);
    assert.deepEqual({ ...pieceMotion(ship, 0, count, 0, 0, {}) }, { turn: 0, drift: 0, scale: 1 }, 'they start as the hull was');
});

test('a hull that was not turning when it died still breaks into pieces that turn one way', () => {
    const ship = wreckOf('penumbra');
    const axis = new THREE.Vector3();
    assert.equal(wreckTurn(ship, axis), BREAK_APART.leastRate);
    assert.ok(Math.abs(axis.length() - 1) < 1e-9);
    const count = pieceCount(ship);
    const turns = Array.from({ length: count }, (_, index) => pieceMotion(ship, index, count, 3, 0, {}).turn);
    assert.ok(turns.every((turn) => turn > 0) && new Set(turns.map((turn) => turn.toFixed(4))).size === count);
});

test('the great explosion does not make the pieces vanish: they are thrown out, turn faster, and burn away inside it', () => {
    const ship = wreckOf('penumbra', [0, 0.2, 0]);
    const count = pieceCount(ship);
    const apart = breakupSeconds(ship) - breaksApartAt(ship);
    const at = (after) => ({ ...pieceMotion(ship, 2, count, apart + after, after, {}) });
    const before = at(0);
    const early = at(BREAK_APART.linger * BREAK_APART.consumed * 0.9);
    const late = at(BREAK_APART.linger * 0.8);
    assert.equal(early.scale, 1, 'still whole in the first of the fire');
    assert.ok(early.drift > before.drift + ship.boundingRadius * 0.1, 'and thrown out by it');
    assert.ok(late.scale < 0.5 && late.scale > 0, 'then burning away');
    assert.equal(at(BREAK_APART.linger).scale, 0, 'and gone');
    assert.ok(late.turn > early.turn && early.turn > before.turn);

    // The wreck as a whole goes on as it was going all that time.
    const pose = new THREE.Quaternion();
    const position = new THREE.Vector3();
    ship.velocity.set(0, 0, -50);
    breakupPose(ship, breakupSeconds(ship) + 2, position, pose);
    assert.ok(Math.abs(position.z + 50 * (breakupSeconds(ship) + 2)) < 1e-6);
});
