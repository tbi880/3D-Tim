import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { EFFECTS } from '../../src/game/config/gameConfig.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { World } from '../../src/game/core/World.js';
import {
    HULL_END, blastLead, breakHeat, breakTime, breakupPose, breakupSeconds, breaksApartAt, cellCount, cellFade, cellFlight, lightsLeft, lingerSeconds,
    pieceCount, pieceMotion, scorch, wreckSpin, wreckTurn,
} from '../../src/game/scene/effects/breakup.js';
import { fractureHull, fractureJob, fractureOf, workOnFractures } from '../../src/game/scene/effects/hullFracture.js';

/**
 * The end of a great hull (scene/effects/breakup.js, hullFracture.js). It burns adrift and
 * whole; then it breaks, a great piece at a time, into pieces that are solid - cut through,
 * closed by the faces of their breaks; then the great explosion throws every piece out, as
 * big as it ever was, to fade a long while later.
 */

function wreckOf(classId, spin = [0, 0, 0]) {
    const world = new World({ seed: 5 });
    world.setSector('cinder');
    const ship = world.spawnShip(classId, { position: [0, 0, 0], faction: 'umbra' });
    ship.spin.fromArray(spin);
    return ship;
}

/** A closed box, long as a ship is long, of many small plates in two materials. */
function boxModel() {
    const root = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(40, 20, 400, 4, 2, 40), [new THREE.MeshBasicMaterial({ name: 'hull' }), new THREE.MeshBasicMaterial({ name: 'glow' })]);
    hull.geometry.clearGroups();
    const corners = hull.geometry.index.count;
    hull.geometry.addGroup(0, corners - 300, 0);
    hull.geometry.addGroup(corners - 300, 300, 1);
    root.add(hull);
    return { root, hull };
}

/** A ball set off-centre under a turned and scaled mount: what a model's nodes do to its meshes. */
function ballModel() {
    const root = new THREE.Group();
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ name: 'hull' }));
    ball.scale.setScalar(100);
    ball.rotation.y = 0.4;
    const mount = new THREE.Group();
    mount.position.set(30, 0, 10);
    mount.add(ball);
    root.add(mount);
    return root;
}

/** Adds to `into` the sum of a mesh's triangles as areas with their directions, their plain area, and the volume they close (if they close one). */
function measure(geometry, matrix, into) {
    const { position } = geometry.attributes;
    const { index } = geometry;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const normal = new THREE.Vector3();
    for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(position, index.getX(i));
        b.fromBufferAttribute(position, index.getX(i + 1));
        c.fromBufferAttribute(position, index.getX(i + 2));
        if (matrix) [a, b, c].forEach((corner) => corner.applyMatrix4(matrix));
        normal.crossVectors(b.sub(a), c.sub(a)).multiplyScalar(0.5);
        into.sum.add(normal);
        into.area += normal.length();
        into.volume += a.dot(normal) / 3;
    }
    return into;
}

/** One cell measured: its skin, and the faces of its breaks. */
function measureCell(cell) {
    const skin = { sum: new THREE.Vector3(), area: 0, volume: 0 };
    cell.object.traverse((node) => {
        if (node.isMesh) measure(node.geometry, node.matrix, skin);
    });
    const all = { sum: skin.sum.clone(), area: skin.area, volume: skin.volume };
    for (const faces of [cell.faces, cell.innerFaces]) if (faces) measure(faces, null, all);
    return { skin, all };
}

test('a hull is cut into solid pieces: each closed by the faces of its breaks, and together all of the hull', () => {
    const { root, hull } = boxModel();
    const before = hull.geometry.index.count;
    const { cells, groups, radius, spacing } = fractureHull(root, { cells: 8, groups: 3, salt: 3 });
    assert.equal(cells.length, 8);
    assert.equal(groups.length, 3);
    assert.ok(radius > 190 && radius < 215 && spacing > 0);

    let skinArea = 0;
    let volume = 0;
    let open = 0;
    for (const cell of cells) {
        const { skin, all } = measureCell(cell);
        skinArea += skin.area;
        open += skin.sum.length() > skin.area * 0.02 ? 1 : 0;
        volume += all.volume;
        assert.ok(cell.faces || cell.innerFaces, 'every piece of a hull cut in eight has a break');
        // A closed thing's faces, each taken with the way it looks, sum to nothing.
        assert.ok(all.sum.length() < all.area * 0.004, `closed: open by ${(all.sum.length() / all.area * 100).toFixed(2)} % of its surface`);
        assert.ok(all.volume > 40 * 20 * 400 * 0.02, 'no piece is a crumb');
    }
    assert.ok(open >= 2, 'which the skin alone does not do: the end of a hull cut off is a cup');
    // Nothing of the hull's skin is lost or doubled, and the pieces hold what the hull held.
    assert.ok(Math.abs(skinArea - 2 * (40 * 20 + 40 * 400 + 20 * 400)) < 1, `skin: ${skinArea.toFixed(1)}`);
    assert.ok(Math.abs(volume - 40 * 20 * 400) < 40 * 20 * 400 * 0.004, `volume: ${volume.toFixed(0)}`);
    assert.ok(Math.abs(cells.reduce((sum, cell) => sum + cell.weight, 0) - 1) < 1e-6);

    // The model itself is left as it was, and the pieces are drawn with its own materials.
    assert.equal(hull.geometry.index.count, before);
    assert.equal(hull.parent, root);
    const materials = new Set();
    cells.forEach((cell) => cell.object.traverse((node) => {
        if (node.isMesh) [].concat(node.material).forEach((material) => materials.add(material));
    }));
    assert.deepEqual([...materials].map((material) => material.name).sort(), ['glow', 'hull']);
});

test('the faces of a break carry what its inside is drawn from, and the breaks between great pieces are told from those within one', () => {
    const { cells, groups } = fractureHull(boxModel().root, { cells: 8, groups: 3, salt: 3 });
    let outer = 0;
    let inner = 0;
    for (const cell of cells) {
        for (const faces of [cell.faces, cell.innerFaces]) {
            if (!faces) continue;
            for (const name of ['position', 'normal', 'breakDepth', 'breakPlane']) assert.ok(faces.attributes[name], name);
            assert.ok(faces.index.count >= 3);
        }
        outer += cell.faces ? 1 : 0;
        inner += cell.innerFaces ? 1 : 0;
        // A piece meets other great pieces only where it has a face for it.
        assert.equal(cell.touches.length > 0, Boolean(cell.faces));
        assert.ok(cell.touches.every((group) => group !== cell.group && group >= 0 && group < groups.length));
    }
    assert.ok(outer >= 2 && inner >= 2, `breaks of both kinds: ${outer} and ${inner}`);
    // The great pieces are numbered outwards from the heart of the hull, and share out its cells.
    const far = groups.map((group) => group.centre.length());
    assert.equal(Math.min(...far), far[0]);
    assert.deepEqual(groups.flatMap((group) => group.cells).sort((a, b) => a - b), cells.map((cell, index) => index));
    assert.ok(Math.abs(groups.reduce((sum, group) => sum + group.weight, 0) - 1) < 1e-6);
});

test('a mesh keeps its place in its piece, however its model has it turned and scaled', () => {
    const { cells } = fractureHull(ballModel(), { cells: 10, groups: 4, salt: 2 });
    let volume = 0;
    for (const cell of cells) {
        const { all } = measureCell(cell);
        volume += all.volume;
        assert.ok(all.sum.length() < all.area * 0.006);
        assert.ok(cell.centre.distanceTo(new THREE.Vector3(30, 0, 10)) < 100, 'in the model\'s axes, where the ball is');
    }
    // (A ball of 24 by 16 flat faces holds a little less than a true one.)
    const ball = (4 / 3) * Math.PI * 100 ** 3;
    assert.ok(volume > ball * 0.95 && volume < ball, `volume: ${(volume / ball).toFixed(3)} of a ball`);
});

test('the same hull breaks the same way every time, done at once or a little each frame; another salt breaks it another way', () => {
    const centres = (result) => result.cells.map((cell) => cell.centre.toArray().map((value) => value.toFixed(6)).join());
    const first = fractureHull(boxModel().root, { cells: 8, groups: 3, salt: 3 });
    const other = fractureHull(boxModel().root, { cells: 8, groups: 3, salt: 4 });
    assert.notDeepEqual(centres(other), centres(first));

    // Clocked so that every look at the time is a millisecond later: each step does one slice of the work.
    let clock = 0;
    const job = fractureJob(boxModel().root, { cells: 8, groups: 3, salt: 3 }, () => (clock += 1));
    let steps = 0;
    while (!job.step(0.5)) steps += 1;
    assert.ok(steps > 10, `in many slices: ${steps}`);
    assert.ok(job.done && job.result);
    assert.deepEqual(centres(job.result), centres(first));
    assert.deepEqual(job.result.cells.map((cell) => measureCell(cell).all.area.toFixed(3)), first.cells.map((cell) => measureCell(cell).all.area.toFixed(3)));

    // Asked for ahead of time, a model's pieces are made once and kept, and got on with a little at a time.
    const { root } = boxModel();
    const waiting = fractureOf(root, 8, 3, 3);
    assert.equal(fractureOf(root, 8, 3, 3), waiting);
    assert.notEqual(fractureOf(root, 8, 3, 4), waiting);
    for (let n = 0; n < 5000 && !waiting.done; n++) workOnFractures(5);
    assert.ok(waiting.done);
    assert.deepEqual(centres(waiting.result), centres(first));
    assert.equal(fractureHull(new THREE.Group(), { cells: 4, groups: 2 }).cells.length, 0, 'nothing to break');
});

test('for the first half and more of its end a hull is whole; then it breaks a great piece at a time, the outermost first', () => {
    const carrier = wreckOf('penumbra');
    const frigate = wreckOf('harrier');
    assert.equal(breakupSeconds(carrier), EFFECTS.hugeBreakupSeconds);
    assert.equal(breakupSeconds(frigate), EFFECTS.breakupSeconds);
    assert.equal(pieceCount(carrier), HULL_END.hugePieces);
    assert.equal(cellCount(carrier), HULL_END.hugeCells);
    assert.equal(pieceCount(frigate), HULL_END.pieces);
    assert.equal(cellCount(frigate), HULL_END.cells);

    for (const ship of [carrier, frigate]) {
        const seconds = breakupSeconds(ship);
        const count = pieceCount(ship);
        const times = Array.from({ length: count }, (_, index) => breakTime(ship, index, count));
        assert.equal(times[0], seconds, 'the heart of the wreck holds until the great explosion');
        assert.ok(Math.abs(Math.min(...times) - breaksApartAt(ship)) < 1e-9);
        assert.ok(breaksApartAt(ship) >= seconds * 0.5, 'whole for half its end and more');
        // (The outermost piece is the last numbered.)
        for (let index = 2; index < count; index++) assert.ok(times[index] < times[index - 1]);
        assert.ok(Math.max(...times.slice(1)) <= seconds * HULL_END.breaks[1] + 1e-9, 'all of them before the end');
    }
    carrier.breakupSeconds = 7;
    assert.ok(Math.abs(breaksApartAt(carrier) - 7 * HULL_END.breaks[0]) < 1e-9, 'a staged ending keeps its own time');
});

test('every capital ship and station is adrift and burning for five to ten seconds before its first piece comes away', () => {
    const world = new World({ seed: 5 });
    world.setSector('cinder');
    let great = 0;
    for (const [classId, cls] of Object.entries(SHIP_CLASSES)) {
        if (cls.kind !== 'capital' && cls.kind !== 'station') continue;
        const ship = world.spawnShip(classId, { position: [great * 30000, 0, 0], faction: 'umbra' });
        great += 1;
        assert.ok(breaksApartAt(ship) >= 5 && breaksApartAt(ship) <= 10, `${classId}: ${breaksApartAt(ship).toFixed(1)} s`);
        assert.ok(breakupSeconds(ship) - breaksApartAt(ship) >= 4, `${classId}: and breaking up for a while after that`);
    }
    assert.ok(great >= 8);
});

test('the pieces turn the same way the hull was turning, each at its own rate, and draw apart - none of them any smaller', () => {
    const ship = wreckOf('penumbra', [0, 0.2, 0]);
    const axis = new THREE.Vector3();
    assert.equal(wreckTurn(ship, axis), 0.2);
    assert.deepEqual(axis.toArray(), [0, 1, 0]);

    const count = pieceCount(ship);
    const after4 = Array.from({ length: count }, (_, index) => ({ ...pieceMotion(ship, index, count, 4, {}) }));
    assert.deepEqual(after4[0], { turn: 0, drift: 0 }, 'the heart of the wreck goes as the wreck goes');
    // In the world a piece turns by what the wreck turns (0.2 rad/s) and its own on top of that.
    const rates = after4.slice(1).map((motion) => 0.2 + motion.turn / 4);
    assert.ok(rates.every((rate) => rate >= 0.2 - 1e-9), `all the same way round: ${rates.map((rate) => rate.toFixed(2))}`);
    assert.ok(new Set(rates.map((rate) => rate.toFixed(4))).size >= count - 2, 'at rates of their own');
    assert.ok(Math.abs(Math.max(...rates) - 0.2 * HULL_END.turns[1]) < 1e-9);
    assert.ok(after4.slice(1).every((motion) => motion.drift > ship.boundingRadius * 0.1), 'they have drawn apart');
    assert.ok(new Set(after4.slice(1).map((motion) => motion.drift.toFixed(2))).size > 1);
    assert.ok(after4.every((motion) => !('scale' in motion)), 'and nothing says how much smaller to draw them');
    assert.deepEqual({ ...pieceMotion(ship, 2, count, 0, {}) }, { turn: 0, drift: 0 }, 'they start as the hull was');
    assert.deepEqual({ ...pieceMotion(ship, 2, count, -3, {}) }, { turn: 0, drift: 0 }, 'and before they come away they are the hull');
});

test('a hull that was not turning when it died still breaks into pieces that turn one way', () => {
    const ship = wreckOf('penumbra');
    const axis = new THREE.Vector3();
    assert.equal(wreckTurn(ship, axis), HULL_END.leastRate);
    assert.ok(Math.abs(axis.length() - 1) < 1e-9);
    const count = pieceCount(ship);
    const turns = Array.from({ length: count - 1 }, (_, index) => pieceMotion(ship, index + 1, count, 3, {}).turn);
    assert.ok(turns.every((turn) => turn > 0) && new Set(turns.map((turn) => turn.toFixed(4))).size === count - 1);
});

test('the great explosion throws the pieces out - the light ones fastest - and they are long in sight: they fade, they do not shrink', () => {
    const ship = wreckOf('penumbra', [0, 0.2, 0]);
    const cells = cellCount(ship);
    const axis = new THREE.Vector3();
    assert.deepEqual({ ...cellFlight(ship, 3, cells, 1 / cells, 0, {}, axis) }, { thrown: 0, tumble: 0 }, 'until then they are where their piece is');
    assert.ok(Math.abs(axis.length() - 1) < 1e-9, 'each has a line of its own to tumble about');
    const light = { ...cellFlight(ship, 3, cells, 0.3 / cells, 2, {}) };
    const heavy = { ...cellFlight(ship, 3, cells, 3 / cells, 2, {}) };
    assert.ok(light.thrown > heavy.thrown * 2 && light.tumble > heavy.tumble * 2);
    const R = ship.boundingRadius;
    assert.ok(heavy.thrown >= R * HULL_END.thrown[0] * 2 * 0.8 - 1e-6 && light.thrown <= R * HULL_END.thrown[1] * 2 * 1.2 + 1e-6);
    assert.ok(Math.abs(cellFlight(ship, 3, cells, 1 / cells, 6, {}).thrown - 3 * cellFlight(ship, 3, cells, 1 / cells, 2, {}).thrown) < 1e-6, 'steadily: nothing slows them');
    // And the blast parts them at once: most of a second and a half's flight in the first half second, all of it soon after - and no more than that.
    assert.equal(blastLead(0), 0);
    assert.ok(blastLead(0.5) > 0.75 * HULL_END.blast.lead, `${blastLead(0.5)} s of flight ahead after half a second`);
    assert.ok(blastLead(3) > 0.99 * HULL_END.blast.lead && blastLead(30) <= HULL_END.blast.lead);
    assert.ok(HULL_END.blast.lead >= 1 && HULL_END.blast.lead <= 3);

    // What the explosion burns up is gone inside its fire; everything else is all there for many seconds, then fades.
    const linger = lingerSeconds(ship);
    assert.equal(linger, HULL_END.hugeLinger);
    assert.equal(lingerSeconds(wreckOf('harrier')), HULL_END.linger);
    assert.equal(cellFade(ship, 3, true, 0), 0);
    assert.equal(cellFade(ship, 3, true, HULL_END.burnt[1]), 1);
    for (let index = 0; index < cells; index++) {
        assert.equal(cellFade(ship, index, false, 0), 0);
        assert.equal(cellFade(ship, index, false, linger - HULL_END.fades - 2.6), 0, 'whole for a long while');
        assert.equal(cellFade(ship, index, false, linger), 1, 'and gone by the end');
        let last = 0;
        for (let after = 0; after <= linger; after += 0.25) {
            const gone = cellFade(ship, index, false, after);
            assert.ok(gone >= last && gone <= 1);
            last = gone;
        }
    }
    assert.ok(new Set(Array.from({ length: cells }, (_, index) => cellFade(ship, index, false, linger - 3).toFixed(3))).size > 3, 'not all at the same moment');
});

test('a dying hull turns over from the first, a greater one more slowly; after the great explosion there is no hull left to turn', () => {
    const frigate = wreckOf('harrier');
    const station = wreckOf('lanternStation');
    const position = new THREE.Vector3();
    const turned = (ship, elapsed) => {
        const pose = new THREE.Quaternion();
        breakupPose(ship, elapsed, position, pose);
        return pose.angleTo(ship.quaternion);
    };
    const seconds = breakupSeconds(frigate);
    assert.equal(turned(frigate, 0), 0);
    assert.ok(turned(frigate, seconds * 0.3) > 0.15, 'plain to see in the first seconds');
    assert.ok(turned(frigate, seconds * 0.5) > turned(frigate, seconds * 0.3) && turned(frigate, seconds) > turned(frigate, seconds * 0.5) * 2, 'and gathering');
    assert.ok(turned(frigate, seconds) > 0.9 && turned(frigate, seconds) < Math.PI * 0.75);
    assert.ok(turned(station, breakupSeconds(station)) < turned(frigate, seconds) * 0.6, 'a station does not swing about like a frigate');
    assert.ok(turned(station, breakupSeconds(station)) > 0.3);

    // Afterwards: turned as it was at the end, drifting on - the place its pieces fly from.
    frigate.velocity.set(0, 0, -50);
    const atEnd = turned(frigate, seconds);
    assert.ok(Math.abs(turned(frigate, seconds + 5) - atEnd) < 1e-9);
    assert.ok(Math.abs(position.z + 50 * (seconds + 5)) < 1e-6);

    // What the pieces carry off: the turning the hull had at the end, in the world's axes.
    const spin = wreckSpin(frigate, seconds, new THREE.Vector3());
    const before = new THREE.Quaternion();
    const after = new THREE.Quaternion();
    breakupPose(frigate, seconds - 0.2, position, before);
    breakupPose(frigate, seconds, position, after);
    assert.ok(Math.abs(spin.length() - before.angleTo(after) / 0.2) < spin.length() * 0.12, `as fast as it was turning: ${spin.length().toFixed(3)}`);
    assert.ok(spin.clone().sub(wreckSpin(frigate, seconds + 4, new THREE.Vector3())).length() < 1e-9, 'and no faster for the waiting');

    // One that a black hole had turning goes on turning so, under its own going over.
    const adrift = wreckOf('harrier', [0, 0.3, 0]);
    const still = wreckOf('harrier');
    assert.ok(wreckSpin(adrift, 2, new THREE.Vector3()).length() > wreckSpin(still, 2, new THREE.Vector3()).length() + 0.1);
});

test('its lights fail to emergency power and go out in the great explosion; its paint burns; its breaks open white-hot and cool', () => {
    const ship = wreckOf('harrier');
    const seconds = breakupSeconds(ship);
    assert.equal(lightsLeft(ship, 0), 1);
    assert.equal(lightsLeft(ship, HULL_END.lights[0]), 1);
    assert.equal(lightsLeft(ship, seconds), 0);
    assert.equal(lightsLeft(ship, seconds + 3), 0);
    let most = 0;
    let lit = 0;
    let looks = 0;
    for (let elapsed = HULL_END.lights[1]; elapsed < seconds - 1; elapsed += 0.05) {
        const left = lightsLeft(ship, elapsed);
        assert.ok(left >= 0 && left <= HULL_END.emergency + 1e-9);
        most = Math.max(most, left);
        lit += left > HULL_END.emergency * 0.9 ? 1 : 0;
        looks += 1;
    }
    assert.ok(Math.abs(most - HULL_END.emergency) < 1e-9, 'emergency power, no more');
    assert.ok(lit > looks * 0.6 && lit < looks, 'which holds, but for a drop-out now and then');

    let last = 0;
    for (let elapsed = 0; elapsed <= seconds + 4; elapsed += 0.25) {
        const burnt = scorch(ship, elapsed);
        assert.ok(burnt >= last - 1e-9 && burnt <= HULL_END.scorch[1] + 1e-9);
        last = burnt;
    }
    assert.equal(scorch(ship, 0), 0);
    assert.ok(Math.abs(scorch(ship, seconds) - HULL_END.scorch[0]) < 1e-9);
    assert.ok(Math.abs(last - HULL_END.scorch[1]) < 1e-9);

    assert.equal(breakHeat(-HULL_END.crack - 0.1), 0, 'nothing shows before a break begins to give');
    assert.ok(breakHeat(-0.2) > 0.4 && breakHeat(-0.2) < 1, 'a glowing line as it gives');
    assert.equal(breakHeat(0), 1);
    assert.ok(breakHeat(2) < breakHeat(1) && breakHeat(1) < 1);
    assert.equal(breakHeat(HULL_END.cools), 0);
});
