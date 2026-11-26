import assert from 'node:assert/strict';
import test from 'node:test';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { cleanMatchRecord, sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { readSettlement } from '../../src/game/net/lobby/LanMultiplayer.js';
import { MATCH_PHASE } from '../../src/game/net/match/matchState.js';
import { DEVICE_KIND } from '../../src/game/net/lobby/deviceInfo.js';
import { LanMultiplayer, initialLanState } from '../../src/game/net/lobby/LanMultiplayer.js';
import { FakeLobbyServer, FakeNetwork } from './support/fakeLobby.js';
import { createTestServer, createTestSession, idle, serverShipOf } from './support/matchHarness.js';

/**
 * The match's record: what goes down of a match once it is decided - who won, and every
 * pilot's part - and how it reaches the lobby server, which keeps the accounts' careers
 * (the backend's EchoesMatchRecorder). The host takes it once, every device is told the same,
 * and every device reports it.
 */

const DAWN = FACTION.DAWN;
const UMBRA = FACTION.UMBRA;
const PIRATE = FACTION.PIRATE;

/** A match of three people and nobody else, each on a side of their own, in the system and flying. */
function threeSides() {
    const game = createTestServer(['ann', 'bo', 'cy'], { start: { settings: { intro: 'skip', bots: 'none' } } });
    game.run(0.5);
    const sides = { ann: DAWN, bo: UMBRA, cy: PIRATE };
    for (const [id, faction] of Object.entries(sides)) {
        game.mode.contestants.get(id).faction = faction;
        serverShipOf(game.server, id).faction = faction;
    }
    const of = (id) => game.mode.contestants.get(id);
    const ship = (id) => serverShipOf(game.server, id);
    const zone = (id) => game.server.pilots.get(id).zone;
    /** `by` hits `whom`; then `killer` (null: nobody) destroys `whom`'s ship. */
    const hit = (by, whom) => game.mode.onDamage(zone(whom), ship(whom), ship(by), 10);
    const down = (whom, killer) => {
        const lost = ship(whom);
        const shooter = killer ? ship(killer) : null;
        lost.alive = false;
        game.mode.onShipDestroyed(zone(whom), lost, shooter);
    };
    return { ...game, of, ship, hit, down };
}

// ---- Who shot whom down, and who helped ---------------------------------------------------------

test('shooting a pilot down is a pilot kill; hitting them shortly before somebody else does is an assist', () => {
    const { of, hit, down } = threeSides();

    hit('ann', 'bo');
    hit('cy', 'bo');
    down('bo', 'cy');

    assert.deepEqual([of('cy').kills, of('cy').pilotKills, of('cy').assists], [1, 1, 0], 'the one who shot them down has the kill, not an assist as well');
    assert.deepEqual([of('ann').kills, of('ann').pilotKills, of('ann').assists], [0, 0, 1]);
    assert.deepEqual([of('bo').deaths, of('bo').assists], [1, 0]);
});

test('a hit long before the end, a hit from the victim\'s own side, and a ship nobody shot down give no assist', () => {
    const { run, of, hit, down, ship } = threeSides();

    hit('ann', 'bo');
    run(11);
    down('bo', 'cy');
    assert.equal(of('ann').assists, 0, 'too long ago');

    // Ann turns to Cy's side, having hit Cy: no assist for helping to shoot down one of her own.
    hit('ann', 'cy');
    of('ann').faction = PIRATE;
    ship('ann').faction = PIRATE;
    down('cy', null);
    assert.equal(of('ann').assists, 0);
    assert.equal(of('cy').deaths, 1);
});

test('an assist is for the ship that was lost: the next one starts with nobody having hit it', () => {
    const { of, hit, down } = threeSides();
    hit('ann', 'bo');
    down('bo', 'cy');

    assert.equal(of('ann').assists, 1);
    assert.equal(of('bo').hitBy.size, 0);
});

test('a ship with no pilot counts as a kill but not as a pilot kill', () => {
    const { mode, server, of, ship } = threeSides();
    const zone = [...server.zones.values()].find((each) => each.world.ships.some((other) => other.alive && !other.isPlayer && other.faction !== FACTION.NEUTRAL));
    const npc = zone.world.ships.find((each) => each.alive && !each.isPlayer && each.faction !== FACTION.NEUTRAL);

    npc.alive = false;
    mode.onShipDestroyed(zone, npc, ship('ann'));

    assert.deepEqual([of('ann').kills, of('ann').pilotKills], [1, 0]);
});

// ---- The record ----------------------------------------------------------------------------------

test('the record is taken when the match is decided: every pilot, those who left included, and never changed after', () => {
    const { mode, server, of, hit, down } = threeSides();
    hit('ann', 'bo');
    down('bo', 'cy');
    // Cy walks out while the pirates are still in it; Bo's side is put out, and then Bo leaves.
    server.removePlayer('cy');
    mode.outSides.add(UMBRA);
    server.removePlayer('bo');
    assert.equal(mode.describeState(server.pilots.get('ann')).record, null, 'nothing before the end');

    mode.finish(DAWN);
    const { record } = mode.result;
    of('ann').kills += 5;
    of('ann').deaths += 5;

    const line = (id) => record.find((entry) => entry.id === id);
    assert.deepEqual(record.map((entry) => entry.id).sort(), ['ann', 'bo', 'cy']);
    assert.deepEqual(line('ann'), { id: 'ann', name: 'ann', classId: line('ann').classId, bot: false, faction: DAWN, kills: 0, pilotKills: 0, deaths: 0, assists: 1, score: 0, left: false, early: false });
    assert.deepEqual([line('cy').pilotKills, line('cy').left, line('cy').early], [1, true, true], 'left a side that was still in the match');
    assert.deepEqual([line('bo').deaths, line('bo').left, line('bo').early], [1, true, false], 'left once there was nothing more to do');
    assert.deepEqual(mode.describeState(server.pilots.get('ann')).record, record, 'and every device is told it');
    assert.equal(mode.describeState(server.pilots.get('ann')).players.length, 1, 'while the scoreboard still lists who is there');
});

test('the record survives a hand-over of the match, and what a device is sent of it is checked', () => {
    const { mode, server } = threeSides();
    mode.finish(null);
    const saved = JSON.parse(JSON.stringify(mode.saveState()));
    assert.deepEqual(saved.result.record, mode.result.record);
    assert.deepEqual(cleanMatchRecord(saved.result.record), mode.result.record);

    const state = sanitizeBattleRoyaleState(JSON.parse(JSON.stringify(mode.describeState(server.pilots.get('ann')))));
    assert.deepEqual(state.record, mode.result.record);

    assert.equal(cleanMatchRecord(null), null);
    assert.equal(cleanMatchRecord([]), null);
    const [mangled] = cleanMatchRecord([{ id: 7, faction: 'nobody', kills: -3, pilotKills: 'many', deaths: 2.9, early: true }]);
    assert.deepEqual(mangled, { id: '7', name: '', classId: '', bot: false, faction: DAWN, kills: 0, pilotKills: 0, deaths: 2, assists: 0, score: 0, left: false, early: false });
    assert.equal(cleanMatchRecord(Array.from({ length: 40 }, (_, index) => ({ id: `p${index}` }))).length, 16);
});

// ---- Reporting it --------------------------------------------------------------------------------

function device(server, network, name) {
    const { session, ui } = createTestSession({ playerShip: 'kestrel' });
    let state = initialLanState();
    const store = { set: (partial) => { state = { ...state, ...partial }; }, get: () => state };
    const lan = new LanMultiplayer({
        session, store, createLobby: server.createLobby, createLink: (options) => network.createLink({ ...options, owner: name }),
        device: { name: `${name}'s device`, kind: DEVICE_KIND.DESKTOP },
        nameStore: { load: () => name, save: () => {} },
        timers: { setTimeout: (callback) => { network.timers.push(callback); return callback; }, clearTimeout: (callback) => { network.timers = network.timers.filter((timer) => timer !== callback); } },
        now: () => network.clockMs,
        networkEvents: new EventTarget(),
    });
    return { lan, session, ui, controls: idle(), get state() { return state; } };
}

/** Three devices in a match on the fake lobby; `hostDevice` is the one running it. */
async function inMatch() {
    const server = new FakeLobbyServer();
    const network = new FakeNetwork();
    network.timers = [];
    network.clockMs = 1_000_000;
    const devices = ['Tim', 'Ann', 'Bo'].map((name) => device(server, network, name));
    const [owner, ...guests] = devices;
    const settle = () => new Promise((resolve) => { setImmediate(resolve); });
    const run = (seconds) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 1 / 60) {
            network.pump();
            for (const each of devices) each.session.update(1 / 60, each.controls);
        }
    };
    for (const each of devices) await each.lan.open();
    await owner.lan.createRoom({ mode: 'battleRoyale', settings: { pace: 'quick', intro: 'skip', bots: 'none' } });
    for (const guest of guests) await guest.lan.joinRoom(owner.state.room.code);
    await settle();
    for (const guest of guests) await guest.lan.setReady(true);
    await owner.lan.startMatch();
    run(1);
    const hostDevice = devices.find((each) => each.lan.server);
    const fireTimers = () => { for (const timer of network.timers.splice(0)) timer(); };
    return { server, network, devices, hostDevice, settle, run, fireTimers };
}

test('when the match is decided every device reports the same record to the lobby server, once', async () => {
    const { server, devices, hostDevice, settle, run } = await inMatch();
    const { mode } = hostDevice.lan.server;
    const winner = mode.contestants.get(devices[0].state.me.playerId).faction;

    mode.finish(winner);
    run(0.5);
    await settle();
    run(0.5);
    await settle();

    assert.equal(server.results.length, 3);
    assert.deepEqual(server.results.map((entry) => entry.playerId).sort(), devices.map((each) => each.state.me.playerId).sort());
    const [first, ...others] = server.results;
    assert.equal(first.matchId, devices[0].state.room.matchId);
    assert.equal(first.result.winner, winner);
    assert.deepEqual(first.result.players, JSON.parse(JSON.stringify(mode.result.record)));
    for (const other of others) assert.deepEqual(other.result, first.result, 'every device says the same');
    for (const each of devices) assert.equal(each.ui.match.phase, MATCH_PHASE.OVER);
});

test('a report that cannot reach the lobby server is tried again; one the server refuses is not', async () => {
    const { server, network, devices, hostDevice, settle, run, fireTimers } = await inMatch();
    server.offline = true;

    hostDevice.lan.server.mode.finish(null);
    run(0.5);
    await settle();
    assert.equal(server.results.length, 0);
    assert.equal(network.timers.length >= 3, true, 'each device waits to try again');

    server.offline = false;
    fireTimers();
    await settle();
    assert.equal(server.results.length, 3);
    assert.ok(devices.every((each) => each.lan.resultReport === null));

    // Refused (the room has moved on): nothing is tried again.
    const [tim] = devices;
    const before = network.timers.length;
    tim.lan.reportResult('some-other-match', { winner: null, record: [{ id: 'x' }] });
    await settle();
    assert.equal(network.timers.length, before);
    assert.equal(tim.lan.resultReport, null);
});

test('a state without a record (an older host) and a device with no room report nothing', async () => {
    const { server, devices } = await inMatch();
    const [tim] = devices;

    tim.lan.reportResult('m', { winner: null, record: null });
    tim.lan.store.set({ room: null });
    tim.lan.reportResult('m', { winner: null, record: [{ id: 'x' }] });

    assert.equal(server.results.length, 0);
    assert.equal(tim.lan.resultReport, null);
});

test('the server\'s settlement is kept for the results screen as this player\'s own line', async () => {
    const { server, devices } = await inMatch();
    const [tim, ann] = devices;
    const room = server.roomOf(tim.state.me.playerId);
    const settled = [];
    tim.lan.onSettled = (settlement) => settled.push(settlement);

    server.settle(room, {
        matchId: room.matchId, queue: 'Ranked', status: 'Completed',
        players: [{ playerId: tim.state.me.playerId, outcome: 'Win', xpGained: 140, level: 3, levelXp: 20, levelXpNeeded: 250, leveledUp: true, ladderChange: 24, tier: 'silver', division: 4, points: 24, placementsLeft: 0 }],
    });

    assert.deepEqual(tim.state.settlement, {
        matchId: room.matchId, queue: 'Ranked', status: 'Completed',
        mine: { outcome: 'Win', xpGained: 140, level: 3, levelXp: 20, levelXpNeeded: 250, leveledUp: true, ladderChange: 24, tier: 'silver', division: 4, points: 24, placementsLeft: 0 },
    });
    assert.equal(settled.length, 1);
    assert.equal(ann.state.settlement.mine, null, 'a guest is told of the match, and has nothing of their own in it');

    assert.equal(readSettlement(null, 'p'), null);
    assert.equal(readSettlement({ players: [] }, 'p'), null);
    assert.deepEqual(readSettlement({ matchId: 'm', players: [{ playerId: 'p', level: 'x', tier: 9 }] }, 'p').mine,
        { outcome: '', xpGained: 0, level: 1, levelXp: 0, levelXpNeeded: 0, leveledUp: false, ladderChange: 0, tier: null, division: 0, points: 0, placementsLeft: 0 });
});
