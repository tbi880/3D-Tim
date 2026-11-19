import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLIGHT_LOG, PLAYBACK } from '../../src/game/config/flightLog.js';
import { SECTORS } from '../../src/game/config/sectors.js';
import { TIDE_STRESS } from '../../src/game/config/tidalStress.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { lookRotation } from '../../src/game/core/math.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { GameSession, PHASE } from '../../src/game/state/GameSession.js';
import { loadSave } from '../../src/game/state/saveGame.js';
import { BeatRunner } from '../../src/game/story/BeatRunner.js';
import { checkpoint } from '../../src/game/story/beats.js';
import { CAMPAIGN } from '../../src/game/story/campaign.js';
import { flightLog } from '../../src/game/story/flightLog.js';

/**
 * The black box's flight log (story/flightLog.js, config/flightLog.js), played headlessly in a
 * real session: the world is borrowed, the pilot's ship is the player's to fly and cannot be
 * saved, and the present comes back as it was left.
 */

const storage = new Map();
globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
};

const STEP = 1 / 30;
const IDLE = Object.freeze({ yaw: 0, pitch: 0, roll: 0, throttle: 0, throttleTarget: null, boost: false, firePrimary: false, fireSecondary: false });
const { timing } = FLIGHT_LOG;

/**
 * A session at the buoy, about to play the log (and then to save, as the prologue does).
 * `reads`: the player reads every line to its end; otherwise each is skipped as it comes up.
 */
function atTheBuoy({ ship = 'swift', reads = false } = {}) {
    storage.clear();
    const ui = {};
    const session = new GameSession({
        ui: { set: (partial) => Object.assign(ui, partial) },
        settings: { locale: 'en', difficulty: 'captain', playerShip: ship, muted: true, invertY: false, tutorial: false },
    });
    session.newGame();
    const { world } = session;
    world.spawnShip('buoy', { tags: ['buoy'], position: [0, -30, -1600], persistent: true });
    const own = world.player;
    own.position.set(40, -10, -1400);
    own.hull = own.maxHull * 0.8;
    session.director.scene.musicId = 'calm';
    session.director.main = new BeatRunner([flightLog(), checkpoint('prologue-blackbox')]);

    const said = [];
    const cues = [];
    session.events.on('comms', ({ line }) => { if (line) said.push(line.textKey); });
    session.events.on('cue', ({ id }) => cues.push(id));
    /** Seconds the log has been playing (0 before it opens). */
    const playing = { seconds: 0 };
    const run = (seconds, controls = IDLE) => {
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) {
            if (!reads) session.comms.skip();
            session.update(STEP, { ...IDLE, ...controls });
            if (session.playback && world.player?.alive) playing.seconds += STEP;
        }
    };
    /** Runs until `done()`; false if it never came within `limit` seconds. */
    const until = (done, limit = 200, controls = IDLE) => {
        for (let elapsed = 0; elapsed < limit; elapsed += STEP) {
            if (done()) return true;
            run(STEP, controls);
        }
        return done();
    };
    const intoTheLog = () => assert.ok(until(() => session.playback === PLAYBACK.FLIGHT_LOG, 10), 'the log opens');
    return { session, world, ui, own, said, cues, playing, run, until, intoTheLog };
}

test('the log borrows the world: another ship, another place, and it says so', () => {
    const { session, world, ui, own, intoTheLog, run } = atTheBuoy();
    run(timing.cut * 0.5);
    assert.equal(session.playback, null, 'the picture goes dark first');
    assert.ok(world.screenFade > 0.2 && world.controlsLocked);
    intoTheLog();
    assert.equal(ui.playback, PLAYBACK.FLIGHT_LOG);
    assert.equal(world.sectorId, FLIGHT_LOG.sectorId);
    assert.notEqual(world.player, own, 'the pilot\'s ship is flown, not the player\'s own');
    assert.equal(world.player.classId, FLIGHT_LOG.ship.classId);
    assert.equal(world.player.hullFraction, 1);
    assert.equal(world.controlsLocked, false, 'and it is the player who flies it');
    assert.ok(!world.findByTag('buoy'), 'nothing of the present is in the log');
    assert.equal(world.ships.filter((ship) => ship.classId === 'lanternStation').length, 1);
    assert.equal(world.ships.filter((ship) => ship.classId === 'penumbra').length, 1);
    assert.equal(ui.titleCard?.chapterId, FLIGHT_LOG.cards.opens);
    assert.ok(world.singularity.size > 0 && world.tide.falling > 0, 'the planet is already falling in');
    assert.equal(ui.objective?.key, FLIGHT_LOG.objective.shielded);
    assert.ok(ui.objective.params.seconds > timing.shieldFails - 3);
});

test('the sector of the log has its sun where the black hole of the present stands', () => {
    const sun = SECTORS[FLIGHT_LOG.sectorId].light.sunDirection;
    const hole = SECTORS.collapse.backdrop[0].direction;
    assert.deepEqual(sun, hole);
});

test('under the gravity shield the ship answers the helm and nothing of the pull reaches it', () => {
    const { world, intoTheLog, run } = atTheBuoy();
    intoTheLog();
    const pilot = world.player;
    const before = pilot.quaternion.clone();
    const from = pilot.position.clone();
    run(4, { yaw: 1, throttle: 1 });
    assert.ok(before.angleTo(pilot.quaternion) > 1, 'it turned as it was told to');
    assert.ok(from.distanceTo(pilot.position) > 150, 'and flew on');
    run(timing.shieldFails - 8);
    assert.equal(pilot.tideProof, true);
    assert.equal(pilot.tidePull, 0);
    assert.equal(pilot.hullFraction, 1);
    assert.equal(pilot.shieldFraction, 1);
});

test('the planet is swallowed, the squadron gets away, and everything left there is lost before the shield gives out', () => {
    const { world, cues, playing, intoTheLog, run, until } = atTheBuoy();
    intoTheLog();
    const station = world.ships.find((ship) => ship.classId === 'lanternStation');
    const home = station.position.clone();
    const squadron = world.ships.filter((ship) => ship !== world.player && (ship.classId === 'dart' || ship.classId === 'harrier'));
    assert.equal(squadron.length, FLIGHT_LOG.squadron.length + 1);
    const flashes = [];
    world.events.on(GAME_EVENTS.SHIP_REMOVED, ({ ship, flash }) => { if (flash) flashes.push(ship.classId); });
    run(10);
    assert.equal(flashes.length, FLIGHT_LOG.squadron.length, 'each of the squadron jumps away');
    assert.ok(!cues.includes('swallowed'));
    assert.ok(until(() => cues.includes('swallowed'), 30));
    assert.ok(Math.abs(playing.seconds - timing.swallowedAt) < 0.2, `swallowed ${playing.seconds.toFixed(2)} s in`);
    assert.ok(world.tide.flash > 0.5);
    const lost = [];
    world.events.on(GAME_EVENTS.SHIP_DESTROYED, ({ ship }) => lost.push(ship.classId));
    run(5);
    assert.ok(station.alive && station.position.distanceTo(home) > 100, 'the station is dragged towards the hole');
    assert.ok(station.position.clone().sub(home).normalize().dot(world.singularity.direction) > 0.999);
    run(timing.shieldFails - playing.seconds - 0.5);
    assert.deepEqual(lost.sort(), ['harrier', 'lanternStation', 'penumbra'], 'the frigate, the station and the carrier have gone in');
    assert.equal(world.player.hullFraction, 1, 'and the pilot has only watched');
    assert.ok(world.singularity.size > 0.9, 'the hole has the sky');
});

test('what cannot get away turns over, out of control: the stranded hulls from the first, the station once its planet is gone - the squadron flies on until it jumps', () => {
    const { world, playing, intoTheLog, run } = atTheBuoy();
    intoTheLog();
    const station = world.ships.find((ship) => ship.classId === 'lanternStation');
    const carrier = world.ships.find((ship) => ship.classId === 'penumbra');
    const wingmen = world.ships.filter((ship) => ship.classId === 'harrier' && ship.hullFraction === 1);
    assert.equal(wingmen.length, 2);
    const stood = station.quaternion.clone();
    const headed = carrier.quaternion.clone();
    const flown = wingmen.map((ship) => ship.quaternion.clone());
    run(4);
    assert.ok(carrier.tidePull > 0.1 && carrier.spin.length() > 0.02, 'the carrier is turning over');
    assert.ok(headed.angleTo(carrier.quaternion) > 0.05);
    wingmen.forEach((ship, index) => {
        assert.equal(ship.tidePull, 0);
        assert.ok(flown[index].angleTo(ship.quaternion) < 1e-9, 'a wingman holds its heading');
    });
    run(timing.swallowedAt - playing.seconds - 1);
    assert.ok(headed.angleTo(carrier.quaternion) > 0.6, `by the time the planet goes the carrier has turned right over: ${headed.angleTo(carrier.quaternion)}`);
    assert.ok(stood.angleTo(station.quaternion) < 1e-9, 'the station has not stirred');
    run(6);
    assert.ok(station.alive && stood.angleTo(station.quaternion) > 0.2, `with its planet gone the station turns over too: ${stood.angleTo(station.quaternion)}`);
});

test('the shield gives out: the helm goes, the canopy cracks, the instruments fail and the ship is lost - with the player still flying it', () => {
    const { session, world, ui, said, cues, playing, intoTheLog, run, until } = atTheBuoy();
    intoTheLog();
    const pilot = world.player;
    run(timing.shieldFails + 0.5);
    assert.equal(pilot.tideProof, false);
    assert.ok(pilot.tidePull > 0.9);
    assert.ok(cues.includes(FLIGHT_LOG.cues.shieldGone));
    assert.equal(ui.objective?.key, FLIGHT_LOG.objective.falling);
    run(timing.shieldDrain);
    assert.ok(pilot.shield <= 0 && pilot.hullFraction > 0.9, 'the shield is stripped first');

    // Each stage of the damage comes while the player still has the stick, and shows as it does in a match.
    const stages = [];
    let turnedAtLast = 0;
    assert.ok(until(() => {
        if (session.tidal.stage > (stages.at(-1) ?? 0)) stages.push(session.tidal.stage);
        if (session.tidal.stage === 3 && pilot.alive) turnedAtLast = Math.max(turnedAtLast, Math.abs(pilot.angularVelocity.z));
        return !pilot.alive;
    }, 60, { yaw: -1, throttle: 1, boost: true }));
    assert.deepEqual(stages, [1, 2, 3]);
    assert.ok(turnedAtLast > 0.5, 'it tumbles whatever the helm says');
    assert.ok(session.tidal.cracks === 3 || session.tidal.incoming.length > 0, 'the canopy is cracked through');
    const nominal = timing.shieldFails + timing.shieldDrain + timing.hullDrain;
    assert.ok(Math.abs(playing.seconds - nominal) < 1, `lost ${playing.seconds.toFixed(1)} s in (lines skipped: ${nominal} s)`);
    const { lines } = FLIGHT_LOG;
    assert.deepEqual(said, [lines.opening.key, lines.shield.key, lines.swallowed.key, lines.station.key, lines.shieldGone.key, ...lines.broadcast]);

    // It is not the player's loss.
    run(timing.wreck + 0.2);
    assert.ok(cues.includes(FLIGHT_LOG.cues.ends));
    assert.equal(session.phase, PHASE.PLAYING);
    assert.equal(session.failureReason, null);
    assert.equal(ui.gameOverReason ?? null, null);
});

test('once the shield is gone the hole has the ship, nose away and engines wide open or not', () => {
    const { world, intoTheLog, run } = atTheBuoy();
    intoTheLog();
    const pilot = world.player;
    const hole = world.singularity.direction.clone();
    const towardsHole = () => pilot.position.dot(hole);
    const flying = { throttle: 1 };
    // Under the shield: nose straight away from the hole at full throttle, and it gets away from it.
    run(timing.shieldFails - 6);
    lookRotation(hole.clone().negate(), pilot.quaternion);
    let from = towardsHole();
    run(5, flying);
    assert.ok(towardsHole() - from < -500, 'under the shield it flies where it is pointed');
    // The shield goes. The engines still push the same way, as hard as before...
    run(1 + timing.shieldDrain + timing.hullDrain * 0.5, flying);
    assert.ok(pilot.alive);
    assert.ok(pilot.velocity.dot(hole) < -100, 'the engines are still pushing it away');
    // ...and it goes backwards into the hole all the same, faster every second.
    from = towardsHole();
    run(2, flying);
    const first = towardsHole() - from;
    from = towardsHole();
    run(2, flying);
    const second = towardsHole() - from;
    assert.ok(first > 0, `it loses ground (${first.toFixed(0)} m in two seconds)`);
    assert.ok(second > first + 20, 'and loses it faster');
});

test('a player who reads every line hears the broadcast out: the hull holds by a thread until the last words', () => {
    const { session, world, said, playing, intoTheLog, until } = atTheBuoy({ reads: true });
    intoTheLog();
    const pilot = world.player;
    const lastWords = FLIGHT_LOG.lines.broadcast.at(-1);
    // While the last words are up, the hull goes no lower than the thread.
    let least = 1;
    let heard = false;
    assert.ok(until(() => {
        const up = session.comms.current?.textKey === lastWords;
        heard ||= up;
        if (up) least = Math.min(least, pilot.hullFraction);
        return heard && !up;
    }, 120), 'the last words are said, to their end');
    assert.ok(pilot.alive, 'and the ship is there to the end of them');
    assert.ok(Math.abs(least - timing.holdHull) < 1e-6, `held at the thread, no lower (${least})`);
    assert.ok(until(() => !pilot.alive, 2), 'then it goes at once');
    const nominal = timing.shieldFails + timing.shieldDrain + timing.hullDrain;
    assert.ok(playing.seconds > nominal && playing.seconds <= nominal + timing.holdSeconds + 0.5, `lost ${playing.seconds.toFixed(1)} s in`);
    assert.equal(said.at(-1), lastWords);
    assert.ok(timing.holdHull < TIDE_STRESS.stages.at(-1), 'the thread is below the last stage of the damage');
});

test('the hull does not wait for ever: with the last words never read to their end, it goes when the hold runs out', () => {
    const { session, world, playing, intoTheLog, until } = atTheBuoy({ reads: true });
    intoTheLog();
    const pilot = world.player;
    // Paused comms: the line on screen never ends.
    const lastWords = FLIGHT_LOG.lines.broadcast.at(-1);
    assert.ok(until(() => session.comms.current?.textKey === lastWords, 120));
    session.comms.current.duration = 1e9;
    assert.ok(until(() => !pilot.alive, 60));
    const latest = timing.shieldFails + timing.shieldDrain + timing.hullDrain + timing.holdSeconds;
    assert.ok(Math.abs(playing.seconds - latest) < 1, `lost ${playing.seconds.toFixed(1)} s in, of ${latest} at the latest`);
});

test('afterwards the present is back as it was left, and the story is saved on this side of it', () => {
    const control = atTheBuoy();
    const { session, world, ui, own, intoTheLog, until, run } = atTheBuoy();
    const placed = own.position.clone();
    const turned = own.quaternion.clone();
    const dice = world.rng;
    // Where it lay when the log took the world (it coasts on while the picture goes dark).
    assert.ok(until(() => {
        if (session.playback) return true;
        placed.copy(own.position);
        turned.copy(own.quaternion);
        return false;
    }, 10), 'the log opens');
    assert.ok(until(() => session.playback === null, 120), 'the log ends');
    run(STEP);
    assert.equal(world.sectorId, 'collapse');
    assert.equal(ui.playback, null);
    const back = world.player;
    assert.equal(back.classId, 'swift');
    assert.ok(back.alive);
    // (To within the one step it flew between this test's last look at it and the log taking the world.)
    assert.ok(back.position.distanceTo(placed) < 5 && back.quaternion.angleTo(turned) < 1e-6, `where it lay, as it lay (${back.position.distanceTo(placed).toFixed(2)} m off)`);
    assert.ok(Math.abs(back.hullFraction - 0.8) < 1e-9, 'with the hull it had');
    assert.ok(world.findByTag('buoy'), 'the buoy is there');
    assert.equal(world.ships.length, 2, 'and nothing of the log');
    assert.equal(world.singularity.size, 0);
    assert.deepEqual(world.tide, { strain: 0, falling: 0, cracked: 0, broken: 0, ripped: 0, stream: 0, drained: 0, flash: 0 });
    assert.equal(session.tidal.stage, 0);
    assert.equal(session.tidal.cracks, 0, 'the player\'s own canopy is whole');
    assert.equal(ui.objective, null);
    assert.equal(ui.titleCard?.chapterId, FLIGHT_LOG.cards.ends);
    assert.equal(world.rng, dice);
    assert.deepEqual([world.rng(), world.rng(), world.rng()], [control.world.rng(), control.world.rng(), control.world.rng()], 'the campaign\'s dice were not thrown in the log');
    // The picture comes up, the helm is handed back, and the checkpoint is written.
    assert.ok(world.screenFade > 0.9 && world.controlsLocked);
    assert.ok(until(() => session.director.finished, 10));
    assert.equal(world.screenFade, 0);
    assert.equal(world.controlsLocked, false);
    assert.equal(loadSave()?.checkpointId, 'prologue-blackbox');
    assert.equal(loadSave().world.sectorId, 'collapse');
    assert.equal(session.stats.kills, 0);
    assert.equal(session.stats.losses, 0);
    run(1);
    assert.equal(session.phase, PHASE.PLAYING);
});

test('a ship lost some other way in the log ends it the same', () => {
    const { session, world, said, intoTheLog, run, until } = atTheBuoy();
    intoTheLog();
    run(6);
    destroyShip(world, world.player, null);
    run(0.5);
    assert.equal(session.failureReason, null);
    assert.ok(until(() => session.playback === null, 10));
    assert.equal(world.sectorId, 'collapse');
    assert.ok(world.player.alive);
    assert.equal(session.phase, PHASE.PLAYING);
    assert.ok(!said.includes(FLIGHT_LOG.lines.broadcast[0]), 'the broadcast was never made');
});

test('nothing shot down in the log is the player\'s kill, and its seconds are not the player\'s time', () => {
    const { session, world, intoTheLog, run } = atTheBuoy();
    intoTheLog();
    const time = session.stats.time;
    run(3);
    assert.equal(session.stats.time, time);
    const carrier = world.ships.find((ship) => ship.classId === 'penumbra');
    destroyShip(world, carrier, world.player);
    run(0.2);
    assert.equal(session.stats.kills, 0);
    assert.equal(session.stats.score, 0);
});

test('the view cannot be changed in the log, and leaving for the title screen leaves nothing of it behind', () => {
    const { session, world, ui, intoTheLog, run } = atTheBuoy();
    intoTheLog();
    const view = session.settings.cameraMode;
    session.handleAction('toggleView');
    assert.equal(session.settings.cameraMode, view);
    run(timing.shieldFails + 6);
    assert.ok(world.tide.strain > 0);
    session.enterTitle();
    assert.equal(session.playback, null);
    assert.equal(ui.playback, null);
    assert.equal(world.sectorId, 'collapse');
    assert.equal(world.singularity.size, 0);
    assert.equal(world.tide.strain, 0);
    session.newGame();
    run(2);
    assert.equal(world.player.classId, 'swift');
    assert.equal(world.player.tidePull, 0);
    assert.equal(session.phase, PHASE.PLAYING);
});

test('the prologue plays the log once the buoy is reached, and saves after it', () => {
    const at = (type, id) => CAMPAIGN.findIndex((beat) => beat.type === type && (id === undefined || beat.id === id));
    const log = at('flightLog');
    assert.ok(log > at('checkpoint', 'prologue-log'), 'after the buoy\'s checkpoint');
    assert.equal(CAMPAIGN[log + 1].type, 'checkpoint');
    assert.equal(CAMPAIGN[log + 1].id, 'prologue-blackbox');
    assert.ok(log < at('warp'), 'and before the jump out of the Collapse');
});
