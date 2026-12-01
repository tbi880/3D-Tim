import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE, NPC_FACTIONS, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { HULL_SHAPES } from '../../src/game/config/hullShapes.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { hullShapeOf } from '../../src/game/core/HullShape.js';
import { createRng, randomRange, randomUnitVector } from '../../src/game/core/math.js';
import { Ship } from '../../src/game/core/Ship.js';
import { World } from '../../src/game/core/World.js';
import { SOLID_KINDS } from '../../src/game/core/systems/collisions.js';
import { berthCarrier } from '../../src/game/modes/battleRoyale/carriers.js';
import { stationGarrison } from '../../src/game/modes/battleRoyale/garrisons.js';
import { buildStation } from '../../src/game/modes/battleRoyale/station.js';
import { ShipPredictor } from '../../src/game/net/match/ShipPredictor.js';
import { Zone } from '../../src/game/net/server/Zone.js';
import { keepViewOutOfHulls } from '../../src/game/scene/hullClearance.js';

/**
 * No ship flies through a great hull - a mothership, a station, a ship of the line - and the hull
 * it is kept out of is the one its model shows (core/HullShape.js, traced from the models by
 * tools/game-models/hulls), not the hit boxes, which leave fins, keels and whole ends out.
 */

const STEP = 1 / 60;

/** How deep (metres) any of a ship's collision spheres is in `hull` (0: clear of it). */
function depthIn(ship, hull) {
    let depth = 0;
    for (const sphere of ship.collisionSpheres) {
        const centre = sphere.centre.clone().applyQuaternion(ship.quaternion).add(ship.position);
        depth = Math.max(depth, sphere.radius - hull.solidDistance(centre, sphere.radius + 1));
    }
    return depth;
}

test('every great hull has a shape traced from its model, every piece of it closed', () => {
    for (const [classId, cls] of Object.entries(SHIP_CLASSES)) {
        if (!SOLID_KINDS.has(cls.kind) || cls.kind === 'module' || cls.radius < 50) continue;
        const ship = new Ship(classId, cls);
        assert.ok(ship.solid, `${classId} (${cls.model}) has a hull shape`);
        assert.ok(ship.solidRadius >= ship.boundingRadius * 0.9, `${classId}: the shape holds the hull`);
    }
    for (const modelId of Object.keys(HULL_SHAPES)) {
        const shape = hullShapeOf(modelId);
        const far = shape.radius * 4;
        for (let k = 0; k < shape.pieces; k++) {
            // A piece open on some side would reach out to the far point: none is.
            for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0.6, 0.6, 0.53], [-0.6, -0.53, 0.6]]) {
                assert.ok(shape.pieceDistance(k, x * far, y * far, z * far) > shape.radius, `${modelId}: piece ${k} is closed`);
            }
        }
    }
});

test('a sphere swept at a hull meets it where it touches it, never out in open space (no piece reaches past its bounds)', () => {
    // From well clear of the hull, through some point of its bounds and out the other side. Where
    // the sweep stops, the sphere touches the hull: the distance there is its radius - up to
    // 1.73 (the root of 3) times that by a corner of a piece's box, which the sweep goes by too.
    const random = createRng(17);
    const normal = [0, 0, 0];
    for (const modelId of Object.keys(HULL_SHAPES)) {
        const shape = hullShapeOf(modelId);
        let hits = 0;
        for (let n = 0; n < 400; n++) {
            const radius = randomRange(random, 5, 150);
            const from = randomUnitVector(random, new Vector3()).multiplyScalar(shape.radius * 3 + radius * 2);
            const via = new Vector3(...[0, 1, 2].map((a) => randomRange(random, shape.lo[a], shape.hi[a])));
            const to = via.sub(from).multiplyScalar(2).add(from);
            const t = shape.sweep(from.x, from.y, from.z, to.x, to.y, to.z, radius, normal);
            if (t === Infinity) continue;
            hits += 1;
            const at = from.lerp(to, t);
            const distance = shape.distance(at.x, at.y, at.z, Infinity);
            assert.ok(distance > radius - 1 && distance < radius * Math.sqrt(3) + 1,
                `${modelId}: a sphere of ${radius.toFixed(0)} m stopped ${distance.toFixed(0)} m off the hull`);
        }
        assert.ok(hits > 100, `${modelId}: ${hits} sweeps met it`);
    }
});

test('the hull is where the model is: the ends, keels and fins the hit boxes left out are solid, and the ring is open', () => {
    const carrier = new Ship('penumbra', SHIP_CLASSES.penumbra);
    const station = new Ship('lanternStation', SHIP_CLASSES.lanternStation);
    // [ship, point, how far the hit boxes are from it]: the blade tips at the bow, the keel, a mast under the ring.
    for (const [ship, point, boxesAway] of [
        [carrier, [434, -155, -1690], 500], [carrier, [0, -900, 500], 350], [station, [2335, -1312, 190], 850],
    ]) {
        const at = new Vector3(...point);
        assert.ok(ship.distanceToPoint(at) > boxesAway, `${ship.classId} ${point}: the hit boxes miss it`);
        assert.ok(ship.solidDistance(at) < 3, `${ship.classId} ${point}: the hull does not`);
    }
    // Ships fly through the middle of the station's ring, and dock at its tower.
    assert.ok(station.solidDistance(new Vector3(0, 0, 0)) > 1000);
    const { mouth, berth } = BATTLE_ROYALE.station;
    assert.ok(station.solidDistance(new Vector3(...berth)) > SHIP_CLASSES.bulwark.radius * 3, 'a docked ship is held clear of the tower');
    assert.ok(station.solidDistance(new Vector3(...mouth)) > 20, 'the mouth of the dock is open');
});

test('a fighter sent through a mothership goes round it and is never inside it', () => {
    const world = new World({ seed: 5 });
    const carrier = world.spawnShip('penumbra', { position: [0, 0, 0], facing: [0, 0, -1], faction: FACTION.UMBRA, aiMode: 'hold', weaponsOnline: false });
    // Its prey is straight through the carrier, beyond its keel and blades.
    world.spawnShip('harrier', { position: [0, -300, 4200], facing: [0, 0, 1], faction: FACTION.DAWN, aiMode: 'hold', weaponsOnline: false });
    const drone = world.spawnShip('drone', { position: [0, -300, -4200], facing: [0, 0, 1], faction: FACTION.UMBRA });
    drone.ai.retargetTimer = Infinity;
    let deepest = 0;
    for (let t = 0; t < 70 && drone.position.z < 2600; t += STEP) {
        world.update(STEP);
        deepest = Math.max(deepest, depthIn(drone, carrier));
    }
    assert.ok(deepest < 0.5, `${deepest.toFixed(1)} m into the hull`);
    assert.ok(drone.position.z > 2600, 'it got past');
});

test('a pilot who flies at the station bounces off it, scraped, and is never inside it', () => {
    const world = new World({ seed: 3 });
    const station = world.spawnShip('lanternStation', { position: [0, 0, 0], facing: [0, 0, -1], invulnerable: true, targetable: false });
    // Full throttle at the tower's face, from the ring's middle.
    const pilot = world.spawnShip('kestrel', { position: [0, 300, 900], facing: [0, 0, 1] });
    const controls = { yaw: 0, pitch: 0, roll: 0, throttle: 1, throttleTarget: 1, boost: true, firePrimary: false, fireSecondary: false };
    let deepest = 0;
    let bumps = 0;
    world.events.on('playerCollision', () => { bumps += 1; });
    for (let t = 0; t < 12; t += STEP) {
        world.update(STEP, controls);
        deepest = Math.max(deepest, depthIn(pilot, station));
    }
    assert.ok(bumps > 0, 'it hit the tower');
    assert.ok(pilot.shield < pilot.maxShield || pilot.hull < pilot.maxHull, 'and was scraped');
    assert.ok(deepest < 0.5, `${deepest.toFixed(1)} m into the hull`);
});

test('a device flying its own ship ahead of the host keeps it out of a hull too, unharmed (the host decides that)', () => {
    const world = new World({ seed: 3 });
    const station = world.spawnShip('lanternStation', { position: [0, 0, 0], facing: [0, 0, -1], invulnerable: true, targetable: false });
    const pilot = world.spawnShip('swift', { position: [0, 300, 900], facing: [0, 0, 1] });
    const predictor = new ShipPredictor(world);
    const controls = { yaw: 0, pitch: 0, roll: 0, throttle: 1, throttleTarget: 1, boost: true, firePrimary: false, fireSecondary: false };
    let deepest = 0;
    for (let seq = 1; seq < 600; seq++) {
        predictor.step(pilot, seq, controls, STEP);
        deepest = Math.max(deepest, depthIn(pilot, station));
    }
    assert.ok(deepest < 0.5, `${deepest.toFixed(1)} m into the hull`);
    assert.equal(pilot.hull, pilot.maxHull);
    assert.ok(station.solidDistance(pilot.position) < 200, 'it got to the tower');
});

test('the chase camera never looks out from inside a hull: it comes in, short of the face', () => {
    const world = new World({ seed: 3 });
    const station = world.spawnShip('lanternStation', { position: [0, 0, 0], facing: [0, 0, -1], invulnerable: true, targetable: false });
    const pilot = world.spawnShip('kestrel', { position: [0, 300, 1500], facing: [0, 0, -1] });
    // Backing up to the tower: the camera behind the ship would be inside it.
    const camera = new Vector3(0, 310, 1800);
    assert.ok(station.solidDistance(camera) < 0);
    keepViewOutOfHulls(world, pilot, camera, 4);
    assert.ok(station.solidDistance(camera) > 3, 'out of the hull');
    assert.ok(camera.z > pilot.position.z && camera.z < 1800, 'between the ship and where it would have been');
    // With nothing in the way it stays where it is.
    const open = new Vector3(0, 310, 1100);
    keepViewOutOfHulls(world, pilot, open, 4);
    assert.deepEqual(open.toArray(), [0, 310, 1100]);
});

test('a mothership\'s fighters drop out from under its keel, never out of the middle of it', () => {
    const carrier = new Ship('penumbra', SHIP_CLASSES.penumbra);
    const hangar = new Vector3(...SHIP_CLASSES.penumbra.carrier.hangar);
    const gap = carrier.solidDistance(hangar);
    assert.ok(gap > SHIP_CLASSES.lancer.radius + 20 && gap < 150, `${gap.toFixed(0)} m below the keel`);
    // And no cannon of its is bolted on inside it.
    for (const mount of SHIP_CLASSES.penumbra.carrier.cannonMounts) assert.ok(carrier.solidDistance(new Vector3(...mount)) > 0);
});

test('no ship of a garrison starts inside another hull: the station, the mothership or a ship of its own side', () => {
    const isCarrier = ([classId]) => classId === BATTLE_ROYALE.carrier.classId;
    for (const planet of STAR_SYSTEM.planets) {
        const zone = new Zone(planet.sectorId, planet.sectorId, { seed: 7 });
        const station = buildStation(zone, BATTLE_ROYALE.station);
        NPC_FACTIONS.forEach((faction, id) => {
            const list = BATTLE_ROYALE.garrisons.gate[faction];
            stationGarrison(zone, station, faction, list.filter((entry) => !isCarrier(entry)), BATTLE_ROYALE.garrisons, false);
            if (list.some(isCarrier)) berthCarrier(zone, station, faction, BATTLE_ROYALE.carrier, id);
        });
        const ships = zone.world.ships.filter((ship) => !ship.parent);
        for (const ship of ships) {
            for (const hull of ships) {
                if (hull === ship || !SOLID_KINDS.has(hull.cls.kind)) continue;
                assert.ok(depthIn(ship, hull) <= 0, `${planet.id}: a ${ship.classId} inside the ${hull.classId}`);
            }
        }
    }
});

test('a hull that moves into a ship pushes it out the way it came, not through the hull', () => {
    const world = new World({ seed: 9 });
    const frigate = world.spawnShip('harrier', { position: [0, 0, 0], facing: [1, 0, 0], faction: FACTION.DAWN, aiMode: 'hold', weaponsOnline: false });
    const drone = world.spawnShip('drone', { position: [0, 30, 0], facing: [0, 0, -1], faction: FACTION.UMBRA, weaponsOnline: false });
    drone.ai.retargetTimer = Infinity;
    // Put a little way into the hull's top: out through the top it comes.
    world.update(STEP);
    assert.ok(depthIn(drone, frigate) < 0.5);
    assert.ok(drone.position.y > 30, 'out over the top');
    assert.ok(Math.abs(drone.position.x) < 5 && Math.abs(drone.position.z) < 50);
    // Turned any way, the same.
    frigate.quaternion.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.6));
    drone.position.set(-5, 25, 0);
    world.update(STEP);
    assert.ok(depthIn(drone, frigate) < 0.5);
});
