import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { MATCH_ACTION, MATCH_PANEL } from '../../src/game/modes/battleRoyale/BattleRoyalePresenter.js';
import { FlightTape, TAPE, TAPE_STATE } from '../../src/game/net/match/FlightTape.js';
import { MSG } from '../../src/game/net/protocol.js';
import { createMemoryLinkPair } from '../../src/game/net/transport/MemoryLink.js';
import { arenaRules, createTestMatch, serverShipOf, shipOf } from './support/matchHarness.js';

/**
 * The death replay: a pilot who has been shot down can watch the last seconds of the flight
 * again. Their own device kept them (FlightTape), and shows them through the code that
 * showed them the first time (ClientMatch `beginReplay`); the host is asked for nothing but,
 * at the end, the place as it is now.
 */

const FRAME = 1 / 60;

// ---- The tape -----------------------------------------------------------------------------------

/** Rolls a tape for `seconds`, hearing a snapshot every other frame; `describe` counts the keyframes asked for. */
function roll(tape, seconds, heard = []) {
    for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += FRAME) {
        if (heard.length % 2 === 0) tape.snapshot(`s${heard.length}`);
        heard.push(tape.time);
        tape.advance(FRAME, () => ({ sectorId: 'cinder', ships: [], shots: [], rocks: [] }));
    }
    return heard;
}

test('a tape that is not rolling keeps nothing', () => {
    const tape = new FlightTape();
    tape.snapshot('s');
    tape.event(['hit']);
    tape.advance(1, () => assert.fail('no keyframe is taken'));
    assert.equal(tape.state, TAPE_STATE.IDLE);
    assert.deepEqual([tape.items.length, tape.keyframes.length, tape.clip], [0, 0, null]);
    tape.lost(1, 2);
    assert.equal(tape.hasClip, false, 'nor is there anything to lose');
});

test('a rolling tape keeps the last seconds and lets go of what is older', () => {
    const tape = new FlightTape();
    tape.start();
    roll(tape, 30);
    const span = tape.time - tape.keyframes[0].at;
    // (Between two keyframes nothing is let go of: up to two of their intervals more than the ten seconds.)
    assert.ok(span >= TAPE.seconds && span <= TAPE.seconds + 2 * (TAPE.keyframeEvery + FRAME), `about ten seconds are kept: ${span}`);
    assert.ok(tape.keyframes.length <= TAPE.seconds / TAPE.keyframeEvery + 2, `${tape.keyframes.length} keyframes`);
    assert.ok(tape.items.every((item) => item.at >= tape.keyframes[0].at - TAPE.lead), 'nothing from before the first keyframe but the lead');
    assert.ok(tape.items.some((item) => item.at < tape.keyframes[0].at), 'which is kept');
    assert.ok(tape.items.length < (TAPE.seconds + 2) * 30 + 5, `${tape.items.length} items`);
});

test('a ship lost: the tape runs on for the tail, then stands still, and says what there is to watch', () => {
    const tape = new FlightTape();
    tape.start();
    roll(tape, 20);
    const lostAt = tape.time;
    tape.event(['destroy', 7, 9]);
    tape.lost(7, 9);
    assert.equal(tape.state, TAPE_STATE.ENDING);
    const first = tape.keyframes[0].at;
    assert.ok(lostAt - first >= TAPE.seconds && lostAt - first <= TAPE.seconds + TAPE.keyframeEvery + FRAME, `cut to the last ten seconds: ${lostAt - first}`);

    roll(tape, 1);
    assert.equal(tape.state, TAPE_STATE.ENDING, 'still taking the blast');
    assert.equal(tape.keyframes[0].at, first, 'and nothing more is let go of');
    roll(tape, TAPE.tail);
    assert.equal(tape.state, TAPE_STATE.KEPT);
    const held = tape.items.length;
    tape.snapshot('late');
    tape.event(['hit']);
    roll(tape, 5);
    assert.equal(tape.items.length, held, 'a tape that is kept takes nothing more');

    const { clip } = tape;
    assert.deepEqual([clip.shipId, clip.killerId, clip.lostAt, clip.from], [7, 9, lostAt, first]);
    assert.ok(Math.abs(clip.until - (lostAt + TAPE.tail)) < 1e-9);
    assert.equal(clip.start, tape.keyframes[0]);
    assert.ok(clip.items.some((item) => item.event?.[0] === 'destroy' && item.at === lostAt), 'the loss itself is on it');
});

test('leaving the place wipes a rolling tape, ends one that is running out, and leaves a kept one alone; a new ship starts afresh', () => {
    const rolling = new FlightTape();
    rolling.start();
    roll(rolling, 3);
    rolling.stop();
    assert.deepEqual([rolling.state, rolling.items.length, rolling.keyframes.length], [TAPE_STATE.IDLE, 0, 0]);

    const ending = new FlightTape();
    ending.start();
    roll(ending, 3);
    ending.lost(1, 0);
    roll(ending, 0.5);
    ending.stop();
    assert.equal(ending.state, TAPE_STATE.KEPT);
    assert.ok(Math.abs(ending.clip.until - ending.clip.lostAt - 0.5) < 1e-6, 'as far as it got');
    ending.stop();
    assert.equal(ending.state, TAPE_STATE.KEPT);
    assert.ok(ending.clip);

    ending.start();
    assert.deepEqual([ending.state, ending.clip, ending.items.length, ending.time], [TAPE_STATE.ROLLING, null, 0, 0]);
});

test('a ship lost before a single keyframe was taken leaves nothing to watch', () => {
    const tape = new FlightTape();
    tape.start();
    tape.lost(1, 2);
    assert.equal(tape.state, TAPE_STATE.ROLLING);
    assert.equal(tape.clip, null);
});

// ---- A whole match, with nothing but the machinery -------------------------------------------------

const DRONE_AT = [0, 200, 2600];
/** Ann and the host in the arena with one drone; Ann flies a curve for a while, so there is a flight to tape. */
function arena({ latency = 0.03, seconds = 14 } = {}) {
    const match = createTestMatch(['host', 'ann'], {
        latency,
        rules: arenaRules({ populate: (zone) => zone.world.spawnShip('drone', { position: DRONE_AT, facing: [0, 0, 1] }) }),
    });
    const [ann] = match.clients;
    const zone = match.server.zones.values().next().value;
    const drone = zone.world.ships.find((ship) => ship.classId === 'drone');
    match.run(1);
    Object.assign(ann.controls, { throttleTarget: 1, yaw: 0.25 });
    Object.assign(match.host.controls, { throttleTarget: 0.6, pitch: 0.1 });
    if (seconds > 1) match.run(seconds - 1);
    return { match, ann, zone, drone };
}

/** What Ann's device sends the host, by kind of message, from here on. */
function tapMessages(ann) {
    const sent = [];
    const send = ann.link.sendMessage.bind(ann.link);
    ann.link.sendMessage = (text) => {
        sent.push(JSON.parse(text).t);
        send(text);
    };
    return sent;
}

/** Runs frames until Ann's replay is over (at most `limit` seconds), calling `each` after every frame of it. Returns the seconds it took. */
function watchReplay(match, ann, each = () => {}, limit = 30) {
    let frames = 0;
    while (ann.match.replay && frames < limit * 60) {
        match.step();
        frames += 1;
        if (ann.match.replay) each();
    }
    assert.equal(ann.match.replay, null, 'the replay ends by itself');
    return frames / 60;
}

test('a pilot\'s device tapes the flight only while they have a ship, and only the last seconds of it', () => {
    const { match, ann, zone } = arena({ seconds: 25 });
    const { tape } = ann.match;
    assert.equal(tape.state, TAPE_STATE.ROLLING);
    const span = tape.time - tape.keyframes[0].at;
    assert.ok(span >= TAPE.seconds && span < TAPE.seconds + 1.1, `the last ten seconds: ${span}`);
    const start = tape.keyframes[0];
    assert.equal(start.sectorId, 'cinder');
    assert.deepEqual(start.ships.map((ship) => ship.pilotId ?? ship.classId).sort(), ['ann', 'drone', 'host']);
    assert.ok(start.ships.every((ship) => ann.match.index.ships.get(ship.id)?.classId === ship.classId), 'ships are named by the host\'s ids');
    assert.ok(tape.items.filter((item) => item.snapshot).length > 250, 'the host\'s snapshots, as they came');
    const bytes = tape.items.reduce((sum, item) => sum + (item.snapshot?.byteLength ?? 0), 0);
    assert.ok(bytes < 200_000, `a small place costs little: ${bytes} bytes`);

    // Shot down and left alone: the tape ends, and no more is taken.
    destroyShip(zone.world, serverShipOf(match.server, 'ann'), null);
    match.run(TAPE.tail + 1);
    assert.equal(tape.state, TAPE_STATE.KEPT);
    const kept = tape.items.length;
    match.run(3);
    assert.equal(tape.items.length, kept);
    assert.equal(ann.match.canReplay, true);
    assert.equal(match.host.match.canReplay, false, 'nothing to show a pilot who still flies');
    assert.equal(match.host.match.beginReplay(), false);
});

test('the replay shows the flight again as it was seen the first time, ends with the ship destroyed, and then the place as it is now comes back', () => {
    const { match, ann, zone, drone } = arena();
    // What Ann's device shows of the host's ship and of her own, moment by moment on the tape's clock.
    const seen = [];
    const record = () => seen.push({ at: ann.match.tape.time, host: shipOf(ann.world, 'host').position.clone(), hull: shipOf(ann.world, 'host').hull });
    for (let i = 0; i < 60 * 11; i++) {
        match.step();
        record();
    }
    const victim = serverShipOf(match.server, 'ann');
    const diedAt = victim.position.clone();
    destroyShip(zone.world, victim, drone);
    match.run(TAPE.tail + 0.5);
    assert.equal(ann.world.player?.alive, false);
    const sent = tapMessages(ann);

    assert.equal(ann.match.beginReplay(), true);
    assert.equal(ann.match.beginReplay(), false, 'one at a time');
    const { clip } = ann.match.replay;
    assert.ok(clip.lostAt - clip.from >= TAPE.seconds && clip.lostAt - clip.from < TAPE.seconds + 1, `ten seconds before the end: ${clip.lostAt - clip.from}`);
    assert.equal(ann.world.player, null, 'nobody is at a helm in a replay');
    assert.equal(ann.world.spectating?.pilotId, 'ann', 'the view follows the ship that was lost');
    assert.equal(ann.world.spectatingFoe?.classId, 'drone', 'and the ship that destroys it is pointed out');
    assert.equal(ann.world.spectating.target, ann.world.spectatingFoe, 'as its target, for the HUD to name');
    assert.deepEqual(ann.world.ships.filter((ship) => ship.alive).map((ship) => ship.pilotId ?? ship.classId).sort(), ['ann', 'drone', 'host']);

    let destroyed = null;
    let killer = null;
    ann.world.events.on(GAME_EVENTS.SHIP_DESTROYED, (event) => {
        if (event.ship.pilotId !== 'ann') return;
        destroyed = event.ship.position.clone();
        killer = event.killer;
    });
    let worst = 0;
    let compared = 0;
    let last = null;
    const seconds = watchReplay(match, ann, () => {
        const { time } = ann.match.replay;
        const hostShip = shipOf(ann.world, 'host');
        // The same moment the first time round (the frames of the two showings need not line up: the nearest one).
        const then = seen.reduce((best, entry) => (Math.abs(entry.at - time) < Math.abs(best.at - time) ? entry : best));
        if (hostShip && Math.abs(then.at - time) < 0.02 && time > clip.from + 0.5) {
            worst = Math.max(worst, hostShip.position.distanceTo(then.host));
            compared += 1;
        }
        if (ann.world.spectating) last = ann.world.spectating.position.clone();
    });
    assert.ok(compared > 400, `${compared} moments compared`);
    assert.ok(worst < 8, `the host's ship is where it was shown the first time (worst ${worst.toFixed(2)} m)`);
    assert.ok(destroyed, 'the ship is destroyed again');
    assert.ok(destroyed.distanceTo(diedAt) < 30, `where it was destroyed: ${destroyed.distanceTo(diedAt).toFixed(1)} m off`);
    assert.equal(killer?.classId, 'drone', 'by the ship that did it');
    assert.ok(last.distanceTo(diedAt) < 30, 'the view was on it to the end');
    assert.ok(Math.abs(seconds - (clip.until - clip.from)) < 0.1, `it lasts as long as the tape: ${seconds}`);

    // Back to the match: the host is asked once for the place as it is, and nothing else was sent for the replay.
    assert.equal(ann.match.welcomed, false);
    match.run(0.5);
    assert.equal(ann.match.welcomed, true);
    assert.deepEqual([...new Set(sent)].sort(), [MSG.HELLO, MSG.PING].sort());
    assert.equal(sent.filter((kind) => kind === MSG.HELLO).length, 1);
    assert.deepEqual(ann.world.ships.filter((ship) => ship.alive).map((ship) => ship.pilotId ?? ship.classId).sort(), ['drone', 'host']);
    assert.ok(shipOf(ann.world, 'host').position.distanceTo(serverShipOf(match.server, 'host').position) < 30, 'the host\'s ship where it is now');
    assert.equal(ann.world.spectating, null);
    assert.equal(ann.world.spectatingFoe, null);
    assert.equal(ann.match.canReplay, true, 'and the tape is still there to be watched again');
});

test('what happens in the place during a replay is not in the picture, and is found done afterwards', () => {
    const { match, ann, zone, drone } = arena();
    destroyShip(zone.world, serverShipOf(match.server, 'ann'), null);
    match.run(TAPE.tail + 0.5);
    assert.equal(ann.match.beginReplay(), true);
    assert.equal(ann.world.spectatingFoe, null, 'nobody did it: nobody is pointed out');
    match.run(2);

    // The drone is shot down now; on the tape it flies on.
    destroyShip(zone.world, drone, serverShipOf(match.server, 'host'));
    match.run(3);
    assert.ok(ann.match.replay);
    assert.ok(ann.world.ships.some((ship) => ship.alive && ship.classId === 'drone'), 'still there in the replay');

    // The pilot has seen enough.
    ann.match.endReplay();
    assert.equal(ann.match.replay, null);
    match.run(0.5);
    assert.equal(ann.match.welcomed, true);
    assert.deepEqual(ann.world.ships.filter((ship) => ship.alive).map((ship) => ship.pilotId ?? ship.classId), ['host']);
});

test('a pilot the host puts in a ship again during a replay gets the helm at once', () => {
    const { match, ann, zone } = arena();
    destroyShip(zone.world, serverShipOf(match.server, 'ann'), null);
    match.run(1);
    assert.equal(ann.match.beginReplay(), true, 'the tape need not have run out');
    match.run(2);
    assert.ok(ann.match.replay);

    match.server.spawnPilotShip(match.server.pilots.get('ann'), zone, { position: [300, 0, 0], facing: [0, 0, -1] });
    match.run(0.5);
    assert.equal(ann.match.replay, null);
    assert.equal(ann.world.player?.pilotId, 'ann');
    assert.equal(ann.world.player.alive, true);
    assert.equal(ann.world.spectating, null);
    assert.equal(ann.world.controlsLocked, false);
    assert.ok(ann.world.player.position.distanceTo(serverShipOf(match.server, 'ann').position) < 5);
    assert.equal(ann.match.tape.state, TAPE_STATE.ROLLING, 'and the tape rolls for the new flight');
    assert.equal(ann.match.canReplay, false);
    // The helm answers.
    const before = serverShipOf(match.server, 'ann').quaternion.clone();
    Object.assign(ann.controls, { yaw: 1, throttleTarget: 0 });
    match.run(1);
    assert.ok(serverShipOf(match.server, 'ann').quaternion.angleTo(before) > 0.3);
});

test('shots in flight when the replay starts are in it, and nothing is heard to fire them again', () => {
    const { match, ann, zone, drone } = arena({ seconds: 3 });
    // Ann fires a torpedo at the drone and is shot down while it flies.
    const onServer = serverShipOf(match.server, 'ann');
    onServer.position.set(DRONE_AT[0], DRONE_AT[1], DRONE_AT[2] + 1500);
    onServer.quaternion.set(0, 0, 0, 1);
    Object.assign(ann.controls, { yaw: 0, throttleTarget: 0 });
    match.run(0.5);
    zone.world.setPlayerTarget(drone, onServer);
    ann.controls.fireSecondary = true;
    match.run(0.2);
    ann.controls.fireSecondary = false;
    match.run(0.8);
    assert.ok(ann.match.index.projectiles.size > 0, 'a torpedo on its way');
    assert.ok(ann.match.tape.keyframes.at(-1).shots.length > 0, 'and on the tape\'s last keyframe');

    // (A tape that keeps almost nothing: the replay starts at a keyframe with the torpedo already in flight.)
    ann.match.tape.seconds = 0.2;
    match.run(0.6);
    destroyShip(zone.world, onServer, drone);
    match.run(0.5);
    let fired = 0;
    ann.world.events.on(GAME_EVENTS.WEAPON_FIRED, () => { fired += 1; });
    assert.equal(ann.match.beginReplay(), true);
    assert.ok(ann.match.replay.clip.start.shots.length > 0);
    assert.ok(ann.world.projectiles.some((projectile) => projectile.alive && projectile.kind === 'torpedo'), 'it flies in the replay');
    assert.equal(fired, 0);
});

test('the host\'s own pilot can watch theirs too: the match runs on under it for everybody', () => {
    const { match, ann, zone } = arena();
    const { host } = match;
    destroyShip(zone.world, serverShipOf(match.server, 'host'), serverShipOf(match.server, 'ann'));
    match.run(TAPE.tail + 0.5);
    assert.equal(host.match.beginReplay(), true);
    assert.equal(host.world.spectating?.pilotId, 'host');
    assert.equal(host.world.spectatingFoe?.pilotId, 'ann', 'a player did it: that player\'s ship is pointed out');

    const before = serverShipOf(match.server, 'ann').position.clone();
    const shownBefore = ann.world.player.position.clone();
    match.run(3);
    assert.ok(host.match.replay);
    assert.ok(serverShipOf(match.server, 'ann').position.distanceTo(before) > 100, 'Ann flies on, on the host\'s device');
    assert.ok(ann.world.player.position.distanceTo(shownBefore) > 100, 'and on her own');
    assert.equal(ann.match.welcomed, true);
    watchReplay(match, host);
    match.run(0.5);
    assert.ok(shipOf(host.world, 'ann').position.distanceTo(serverShipOf(match.server, 'ann').position) < 30, 'afterwards the host sees her where she is');
});

test('a replay does not outlast the host it was started under: the next host\'s welcome is the picture', () => {
    const { match, ann, zone } = arena();
    destroyShip(zone.world, serverShipOf(match.server, 'ann'), null);
    match.run(1);
    assert.equal(ann.match.beginReplay(), true);
    match.run(1);
    const at = ann.match.replay.time;

    // The host falls silent; while another is found the tape stands still.
    ann.match.onHostLost = () => true;
    ann.match.hostLost();
    for (let i = 0; i < 30; i++) ann.session.update(FRAME, ann.controls);
    assert.equal(ann.match.replay.time, at);

    const [nearEnd, farEnd] = createMemoryLinkPair({ clock: match.clock });
    ann.match.switchLink(nearEnd);
    assert.equal(ann.match.replay, null);
    assert.equal(ann.world.spectating, null);
    farEnd.deliver();
    assert.equal(ann.match.canReplay, false, 'nor is another started before the new host has answered');
});

// ---- The battle royale: the button, the wait, the comeback ----------------------------------------

/** A battle royale on real devices with nothing computer-flown and every player on one side (so one going down does not put it out). */
function comrades(names = ['host', 'ann']) {
    const match = createTestMatch(names, { start: { settings: { pace: 'quick' } } });
    match.run(0.5);
    const mode = match.server.mode;
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) if (!ship.isPlayer && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
    }
    const side = mode.contestants.get('ann').faction;
    for (const contestant of mode.contestants.values()) {
        contestant.faction = side;
        match.server.setShipFaction(contestant.pilot.zone, contestant.pilot.ship, side);
    }
    mode.sidesAtStart = new Set([side]);
    const [ann] = match.clients;
    const seat = mode.contestants.get('ann');
    const from = mode.placeOf(seat);
    // A station of their side's to come back at.
    const home = mode.places.get(mode.map.neighbours(from.planet.id)[0]);
    home.owner = side;
    return { match, mode, ann, seat, from, home };
}

test('shot down in a match: the HUD offers the replay, key K shows it and ends it, and the wait to come back runs on meanwhile', () => {
    const { match, ann, seat, from } = comrades();
    assert.equal(ann.ui.matchReplay, null, 'nothing to offer a pilot who flies');
    match.run(12);
    destroyShip(from.zone.world, seat.pilot.ship, null);
    match.run(1);
    assert.equal(ann.ui.match.you.alive, false);
    assert.deepEqual(ann.ui.matchReplay, { playing: false, seconds: 10 });
    const wait = ann.ui.match.you.respawn.wait;
    const respawnAt = seat.respawnAt;

    ann.match.presenter.setPanel(MATCH_PANEL.MAP);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(0.2);
    assert.equal(ann.ui.matchReplay.playing, true);
    assert.equal(ann.ui.matchReplay.run, 1);
    assert.equal(ann.ui.matchReplay.foe, false);
    assert.ok(ann.ui.matchReplay.seconds > 10 && ann.ui.matchReplay.seconds <= 10.6 + 1.5, `how long it is: ${ann.ui.matchReplay.seconds}`);
    assert.equal(ann.ui.matchPanel, null, 'the map is out of its way');
    assert.equal(ann.ui.hud.watching, 'ann', 'the ship panels read the lost ship\'s own instruments, as they were');
    assert.equal(ann.ui.hud.alive, true);
    const left = ann.ui.matchReplay.left;

    match.run(3);
    assert.ok(ann.ui.matchReplay.left <= left - 2, 'what is left counts down');
    assert.ok(ann.ui.match.you.respawn.wait <= wait - 3, `the wait ran on: ${ann.ui.match.you.respawn.wait} from ${wait}`);
    assert.equal(seat.respawnAt, respawnAt, 'the host\'s clock for it was not touched');
    assert.equal(seat.alive, false);

    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(0.5);
    assert.deepEqual(ann.ui.matchReplay, { playing: false, seconds: 10 }, 'ended, and there to be seen again');
    assert.equal(ann.match.welcomed, true);
    assert.equal(ann.ui.hud, null, 'no ship panels for a pilot without a ship');

    // A second showing runs to its end by itself.
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(0.2);
    assert.equal(ann.ui.matchReplay.run, 2);
    match.run(ann.ui.matchReplay.seconds + 1);
    assert.deepEqual(ann.ui.matchReplay, { playing: false, seconds: 10 });
    assert.equal(ann.match.welcomed, true);
});

test('coming back during a replay ends it: the dock key takes the station offered, and there is a ship to fly', () => {
    const { match, ann, seat, from, home } = comrades();
    match.run(6);
    destroyShip(from.zone.world, seat.pilot.ship, null);
    match.run(BATTLE_ROYALE.respawn.wait + 0.5);
    assert.equal(ann.ui.match.you.respawn.wait, 0);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(1);
    assert.equal(ann.ui.matchReplay.playing, true);
    assert.ok(ann.ui.match.you.respawn.choose > 0, 'the clock to choose is running');

    ann.session.handleAction(MATCH_ACTION.DOCK);
    match.run(1);
    assert.equal(ann.ui.match.you.alive, true);
    assert.equal(ann.ui.matchReplay, null);
    assert.equal(ann.match.replay, null);
    assert.equal(ann.world.sectorId, home.zone.sectorId);
    assert.equal(ann.world.player?.pilotId, 'ann');
    assert.equal(ann.world.player.alive, true);
    assert.equal(ann.match.tape.state, TAPE_STATE.ROLLING);
});

test('a pilot who lets the clock run out during a replay is sent out all the same, and flies', () => {
    const { match, ann, seat, from, home } = comrades();
    match.run(6);
    destroyShip(from.zone.world, seat.pilot.ship, null);
    match.run(BATTLE_ROYALE.respawn.wait + BATTLE_ROYALE.respawn.choose - 3);
    assert.equal(seat.alive, false);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(1);
    assert.equal(ann.ui.matchReplay.playing, true);
    match.run(4);
    assert.equal(seat.alive, true, 'the host did not wait for the replay');
    assert.equal(ann.match.replay, null);
    assert.equal(ann.ui.matchReplay, null);
    assert.equal(ann.world.sectorId, home.zone.sectorId);
    assert.equal(ann.world.player?.alive, true);
});

test('asking to watch a comrade during a replay ends it for the comrade\'s flight', () => {
    const { match, ann, seat, from } = comrades(['host', 'ann', 'bo']);
    match.run(6);
    destroyShip(from.zone.world, seat.pilot.ship, null);
    match.run(1);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(1);
    assert.equal(ann.world.spectating?.pilotId, 'ann');

    ann.match.presenter.watch('host');
    match.run(1);
    assert.equal(ann.match.replay, null);
    assert.equal(ann.ui.match.you.watching, 'host');
    assert.equal(ann.world.spectating?.pilotId, 'host');
    assert.equal(ann.ui.hud.watching, 'host');
    assert.equal(ann.world.spectatingFoe, null);

    // Watching, the replay can still be asked for; when it is over the comrade is on screen again.
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(1);
    assert.equal(ann.world.spectating?.pilotId, 'ann');
    ann.session.handleAction(MATCH_ACTION.MAP);
    match.run(1);
    assert.equal(ann.match.replay, null);
    assert.equal(ann.ui.matchPanel, null, 'the key only ended the replay');
    assert.equal(ann.world.spectating?.pilotId, 'host');
});

test('the match being decided ends a replay, and the tape with it', () => {
    const { match, mode, ann, seat, from } = comrades();
    match.run(6);
    destroyShip(from.zone.world, seat.pilot.ship, null);
    match.run(1);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(1);
    assert.equal(ann.ui.matchReplay.playing, true);

    mode.finish(seat.faction);
    match.run(1);
    assert.ok(ann.ui.matchOutro, 'the ending has the screen');
    assert.equal(ann.match.replay, null);
    assert.equal(ann.ui.matchReplay, null);
    assert.equal(ann.match.canReplay, false);
    ann.session.handleAction(MATCH_ACTION.REPLAY);
    match.run(0.2);
    assert.equal(ann.match.replay, null);
});
