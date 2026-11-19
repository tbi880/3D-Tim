import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { PLAYER } from '../../src/game/config/gameConfig.js';
import { TIDE_STRESS } from '../../src/game/config/tidalStress.js';
import { World } from '../../src/game/core/World.js';
import { IDLE_CONTROLS, updatePlayerFlight } from '../../src/game/core/systems/playerFlight.js';
import { tidalHandling, tidalHold, tidalStage } from '../../src/game/core/systems/tidalStress.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { createTestMatch, serverShipOf } from './support/matchHarness.js';

/**
 * A black hole's pull on a pilot's ship (config/tidalStress.js): the helm fails as the hull
 * goes, and under half the hull the ship tumbles. The same on the host and on the device
 * that flies the ship ahead of it.
 */

const [INNERMOST, SECOND] = STAR_SYSTEM.planets.map((planet) => planet.id);

function flyer(pilotId = 'ann') {
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId });
    ship.shield = 0;
    return { world, ship };
}

/** The ship with `hull` of its hull left, in a pull of `pull`. */
function inPull(ship, hull, pull = 1) {
    ship.hull = ship.maxHull * hull;
    ship.tidePull = pull;
    return tidalHandling(ship, {});
}

/** Flies `seconds` with `controls` held and returns how far the nose and the wings have turned from where they were (radians). */
function turned(world, ship, controls, seconds) {
    const before = ship.quaternion.clone();
    for (let t = 0; t < seconds; t += 1 / 60) updatePlayerFlight(world, ship, { ...IDLE_CONTROLS, ...controls }, 1 / 60);
    return before.angleTo(ship.quaternion);
}

/** The first planet starts to fall in `lead` seconds from now; the others not for a long time. */
function bringFallForward(match, lead) {
    const { clock } = match.server.mode;
    clock.schedule[0].startsAt = clock.time + lead;
    clock.schedule[0].goneAt = clock.schedule[0].startsAt + BATTLE_ROYALE.collapse.collapsing;
    clock.schedule.slice(1).forEach((entry, index) => { entry.startsAt = 50000 + index * 1000; entry.goneAt = entry.startsAt + 30; });
}

/** Puts every player of a test match at a planet, engines stopped. */
function gather(match, planet) {
    const { mode } = match.server;
    for (const contestant of mode.contestants.values()) {
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
    }
}

test('the damage has four stages, by the hull gauge: none, and one worse under each mark', () => {
    assert.deepEqual(TIDE_STRESS.stages, [0.75, 0.5, 0.25], 'the marks Tim set');
    assert.equal(tidalStage(1), 0);
    assert.equal(tidalStage(0.75), 0, 'at the mark is not under it');
    assert.equal(tidalStage(0.749), 1);
    assert.equal(tidalStage(0.5), 1);
    assert.equal(tidalStage(0.49), 2);
    assert.equal(tidalStage(0.25), 2);
    assert.equal(tidalStage(0.2), 3);
    assert.equal(tidalStage(0), 3);
});

test('away from a black hole a ship flies as it always did, however little hull it has', () => {
    const { world, ship } = flyer();
    ship.hull = ship.maxHull * 0.1;
    const handling = tidalHandling(ship, {});
    assert.deepEqual({ ...handling }, { helm: 1, quickness: 1, pitch: 0, yaw: 0, roll: 0 });
    assert.equal(turned(world, ship, {}, 2), 0, 'and does not turn by itself');
});

test('the helm is a little heavy from the first of the pull, and loses more with every part of the hull', () => {
    const { ship } = flyer();
    const whole = inPull(ship, 1, 0.3);
    assert.ok(whole.helm < 1 && whole.helm > 0.95, `a whole hull in a light pull: ${whole.helm}`);
    assert.ok(Math.abs(inPull(ship, 1).helm - (1 - TIDE_STRESS.heavy)) < 1e-9, 'at the hardest pull, a tenth heavier');

    let last = inPull(ship, 1);
    for (let hull = 0.95; hull >= 0; hull -= 0.05) {
        const now = { ...inPull(ship, hull) };
        assert.ok(now.helm < last.helm, `less helm at ${hull.toFixed(2)}`);
        assert.ok(now.quickness < last.quickness, `and slower to answer at ${hull.toFixed(2)}`);
        last = now;
    }
    // About what Tim was told: a fifth gone at the first mark, nearly half at the second, four fifths at the third.
    const lostAt = (hull) => 1 - inPull(ship, hull).helm / (1 - TIDE_STRESS.heavy);
    assert.ok(Math.abs(lostAt(0.75) - 0.2) < 1e-9);
    assert.ok(Math.abs(lostAt(0.5) - 0.45) < 1e-9);
    assert.ok(Math.abs(lostAt(0.25) - 0.8) < 1e-9);
    assert.ok(inPull(ship, 0).helm > 0, 'never all of it');
});

test('a ship that comes damaged into a pull just beginning is not thrown about at once', () => {
    const { ship } = flyer();
    assert.equal(tidalHold(0), 0);
    assert.equal(tidalHold(TIDE_STRESS.takesHold), 1);
    const first = { ...inPull(ship, 0.3, 0.004) };
    assert.ok(first.helm > 0.97, `nearly all the helm in the first moment: ${first.helm}`);
    assert.ok(Math.hypot(first.pitch, first.yaw, first.roll) < 0.02, 'and hardly a tumble');
    const held = inPull(ship, 0.3, TIDE_STRESS.takesHold);
    assert.ok(held.helm < 0.35, 'a few seconds on the pull has it');
});

test('the ship tumbles only under half its hull, harder the less is left, and never as a steady spin', () => {
    const { ship } = flyer();
    const rate = (hull) => { const h = inPull(ship, hull); return Math.hypot(h.pitch, h.yaw, h.roll); };
    assert.equal(rate(1), 0);
    assert.equal(rate(0.75), 0);
    assert.equal(rate(0.5), 0, 'not at the mark');
    assert.ok(rate(0.49) > 0, 'but under it');
    assert.ok(rate(0.4) < rate(0.3) && rate(0.3) < rate(0.1));
    assert.ok(Math.abs(rate(0.25) - 0.9) < 1e-9);
    assert.ok(rate(0) <= 1.6 + 1e-9, 'about ninety degrees a second at the very worst');

    const axis = (hull) => { const h = inPull(ship, hull); const r = Math.hypot(h.pitch, h.yaw, h.roll); return [h.pitch / r, h.yaw / r, h.roll / r]; };
    const [a, b] = [axis(0.4), axis(0.2)];
    assert.ok(Math.abs(a[2]) > 0.7 && Math.abs(b[2]) > 0.7, 'mostly a roll');
    assert.ok(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) > 0.2, 'with the nose wandering as the hull goes');
});

test('which way a ship tumbles is its pilot\'s own, and the same whenever it is asked', () => {
    const ann = flyer('ann').ship;
    const again = flyer('ann').ship;
    assert.deepEqual({ ...inPull(ann, 0.3) }, { ...inPull(again, 0.3) }, 'the host and the device agree');
    const ways = new Set(['ann', 'bo', 'cy', 'dee', 'eve', 'flo', 'gus', 'hal'].map((id) => Math.sign(inPull(flyer(id).ship, 0.3).roll)));
    assert.equal(ways.size, 2, 'some roll left, some right');
});

test('just under half the hull a pilot can hold the ship against the tumble; near the end no helm can', () => {
    const still = (hull) => {
        const { world, ship } = flyer();
        const tide = { ...inPull(ship, hull) };
        // The helm held hard against each part of the tumble.
        const against = { pitch: -Math.sign(tide.pitch), yaw: Math.sign(tide.yaw), roll: Math.sign(tide.roll) };
        const left = {
            pitch: Math.abs(tide.pitch) - PLAYER.pitchRate * tide.helm,
            yaw: Math.abs(tide.yaw) - PLAYER.yawRate * tide.helm,
            roll: Math.abs(tide.roll) - PLAYER.rollRate * tide.helm,
        };
        return { left, drift: turned(world, ship, {}, 1), fought: turned(world, ship, against, 1) };
    };
    const early = still(0.45);
    assert.ok(early.left.pitch < 0 && early.left.yaw < 0 && early.left.roll < 0, 'the helm has more than the tumble on every axis');
    assert.ok(early.drift > 0.05, 'left alone it turns');

    const late = still(0.15);
    assert.ok(late.left.roll > 0, 'the roll has more than the helm');
    assert.ok(late.drift > 0.5, `it turns fast by itself: ${late.drift}`);
    assert.ok(late.fought > 0.3, `and still turns with the helm hard against it: ${late.fought}`);
});

test('the flight model turns the ship by the tumble, and answers the helm with what is left of it', () => {
    const { world, ship } = flyer();
    const free = turned(world, ship, { yaw: 1 }, 1);
    const hurt = flyer();
    inPull(hurt.ship, 0.6);
    const heavy = turned(hurt.world, hurt.ship, { yaw: 1 }, 1);
    assert.ok(heavy < free * 0.75 && heavy > free * 0.4, `a helm with two thirds of the hull turns ${heavy.toFixed(2)} where a whole one turns ${free.toFixed(2)}`);
});

test('the host puts the pull on pilots\' ships at a planet that is falling in - not behind a gravity shield, not elsewhere', () => {
    const match = createTestMatch(['host', 'ann']);
    gather(match, INNERMOST);
    match.run(0.5);
    assert.equal(serverShipOf(match.server, 'ann').tidePull, 0, 'nothing is falling in yet');

    match.server.mode.contestants.get('host').inventory.counts[EQUIPMENT.GRAVITY_SHIELD] = 1;
    bringFallForward(match, 0.2);
    match.run(8);
    const ann = serverShipOf(match.server, 'ann');
    assert.ok(ann.tidePull > 0.05 && ann.tidePull < BATTLE_ROYALE.collapse.show.strain, `the pull is on ann's ship: ${ann.tidePull}`);
    assert.equal(serverShipOf(match.server, 'host').tidePull, 0, 'the gravity shield holds it off the host\'s');

    // Each device has the same pull on its own ship as the host has: it flies it by the same rules.
    const [hostDevice, annDevice] = match.devices;
    assert.ok(Math.abs(annDevice.world.player.tidePull - ann.tidePull) < 0.01, `ann's device: ${annDevice.world.player.tidePull}`);
    assert.equal(hostDevice.world.player.tidePull, 0);

    // A pilot who jumps away leaves it behind.
    const { mode } = match.server;
    const contestant = mode.contestants.get('ann');
    contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
    mode.launch(contestant, mode.places.get(SECOND), { warpIn: false });
    match.run(1);
    assert.equal(serverShipOf(match.server, 'ann').tidePull, 0);
    assert.equal(annDevice.world.player.tidePull, 0);
});

test('a ship tumbling in the pull is flown the same by the host and by its pilot\'s device', () => {
    const match = createTestMatch(['host', 'ann'], { latency: 0.06 });
    gather(match, INNERMOST);
    match.run(0.5);
    bringFallForward(match, 0.2);
    match.run(6);
    // Half the hull gone already: the tumble is on.
    const ship = serverShipOf(match.server, 'ann');
    ship.shield = 0;
    ship.hull = ship.maxHull * 0.4;
    const device = match.clients[0];
    device.controls.pitch = 0.4;
    let worst = 0;
    let turned = 0;
    let last = ship.quaternion.clone();
    for (let step = 0; step < 240; step++) {
        match.step();
        turned += last.angleTo(ship.quaternion);
        last = ship.quaternion.clone();
        if (step > 60 && ship.alive && device.world.player?.alive) worst = Math.max(worst, device.world.player.quaternion.angleTo(ship.quaternion));
    }
    assert.ok(turned > 1, `the ship has turned a long way: ${turned.toFixed(2)} rad`);
    // The device is a few frames ahead of the host (the link's delay), not pulled back and forth.
    assert.ok(worst < 0.25, `the device's ship stays with the host's: ${worst.toFixed(3)} rad apart at worst`);
});
