import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { RATING_ORDER } from '../../src/game/config/playerShips.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { BR_REQUEST } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { EQUIPMENT_ORDER } from '../../src/game/modes/battleRoyale/equipment.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { createControls, encodeInput } from '../../src/game/net/codec/inputPacket.js';
import { NET } from '../../src/game/net/netConfig.js';
import { MSG } from '../../src/game/net/protocol.js';
import { MATCH_PHASE } from '../../src/game/net/match/matchState.js';
import { normalizeMatchInfo } from '../../src/game/net/match/matchInfo.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { createMemoryLinkPair } from '../../src/game/net/transport/MemoryLink.js';
import { arenaRules, createTestMatch, matchStart, serverShipOf, shipOf } from './support/matchHarness.js';

/**
 * What a player with a modified client can and cannot do to a match. Each test plays the
 * cheat: it writes straight onto the link, past the game's own client code.
 */

const withDrone = () => arenaRules({ populate: (zone) => zone.world.spawnShip('drone', { position: [700, 300, 3600], facing: [0, 0, 1] }) });
const arenaWorld = (match) => match.server.zones.get('arena').world;
const say = (link, message) => link.sendMessage(JSON.stringify(message));

/** A server whose one player, "ann", is a bare link ("mallory") instead of the game's client code. */
function serverWithRawClient() {
    let time = 0;
    const info = normalizeMatchInfo(matchStart(['ann']));
    const server = new MatchServer({ info, mode: arenaRules(), now: () => time });
    const [serverEnd, mallory] = createMemoryLinkPair({ clock: () => time });
    server.attachLink('ann', serverEnd);
    server.start();
    const received = [];
    mallory.onMessage = (text) => received.push(JSON.parse(text));
    const pump = (seconds) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 1 / 60) {
            time += 1 / 60;
            serverEnd.deliver();
            server.update(1 / 60);
            mallory.deliver();
        }
    };
    return { server, serverEnd, mallory, received, pump };
}

test('a link from someone who is not in the match is refused', () => {
    const { server } = serverWithRawClient();
    const [strangerEnd] = createMemoryLinkPair();
    assert.equal(server.attachLink('mallory', strangerEnd), false);
    assert.equal(server.pilots.has('mallory'), false);
});

test('a client must say hello for this very match before it is told anything', () => {
    const { server, mallory, received, pump } = serverWithRawClient();
    mallory.onState = () => received.push({ t: 'snapshot' });

    pump(0.5);
    assert.deepEqual(received, [], 'nothing is sent to a link that has not asked');

    say(mallory, { t: MSG.HELLO, v: NET.protocolVersion, m: 'some-other-match' });
    say(mallory, { t: MSG.HELLO, v: NET.protocolVersion + 1, m: server.info.matchId });
    pump(0.5);
    assert.deepEqual(received.map((message) => [message.t, message.reason]), [[MSG.REFUSED, 'match'], [MSG.REFUSED, 'version']]);

    say(mallory, { t: MSG.HELLO, v: NET.protocolVersion, m: server.info.matchId });
    pump(0.5);
    assert.equal(received[2].t, MSG.WELCOME, 'the right hello is answered with the world');
    assert.equal(received[2].you, 'ann');
    assert.equal(received[2].ships.length, 1);
    assert.ok(received.some((message) => message.t === 'snapshot'), 'and snapshots follow');
});

test('inputs cannot fly a ship faster or turn it harder than the game allows', () => {
    const fair = createTestMatch(['host', 'ann'], { rules: arenaRules() });
    const cheat = createTestMatch(['host', 'ann'], { rules: arenaRules() });
    fair.run(0.5);
    cheat.run(0.5);
    fair.clients[0].controls.yaw = 1;
    fair.clients[0].controls.throttle = 1;
    fair.clients[0].controls.boost = true;
    // The cheat asks for a hundred times the deflection and floods inputs ten at a time.
    const ann = cheat.clients[0];
    let seq = 1e6;
    const honest = { speed: 0, turn: 0 };
    const cheater = { speed: 0, turn: 0 };
    for (let i = 0; i < 180; i++) {
        fair.step();
        for (let n = 0; n < 10; n++) ann.link.sendState(encodeInput(seq++, { ...createControls(), yaw: 100, throttle: 100, boost: true }));
        cheat.step();
        honest.speed = Math.max(honest.speed, serverShipOf(fair.server, 'ann').speed);
        honest.turn = Math.max(honest.turn, serverShipOf(fair.server, 'ann').angularVelocity.length());
        cheater.speed = Math.max(cheater.speed, serverShipOf(cheat.server, 'ann').speed);
        cheater.turn = Math.max(cheater.turn, serverShipOf(cheat.server, 'ann').angularVelocity.length());
    }

    assert.ok(cheater.speed <= honest.speed + 0.01, `never faster than an honest pilot flat out (${cheater.speed.toFixed(1)} vs ${honest.speed.toFixed(1)} m/s)`);
    assert.ok(cheater.turn <= honest.turn + 1e-3, 'never a tighter turn than full stick');
    // Flooding buys nothing either: inputs over the budget are simply not flown.
    assert.equal(cheat.server.pilots.get('ann').guard.strikes, 0);
});

test('a client cannot report its own position: the host only reads controls', () => {
    const match = createTestMatch(['host', 'ann'], { rules: arenaRules() });
    match.run(0.5);
    const ann = match.clients[0];
    const before = serverShipOf(match.server, 'ann').position.clone();

    // The client "teleports" its copy; its next snapshots pull it straight back.
    ann.world.player.position.set(9000, 9000, 9000);
    match.run(1);

    assert.ok(serverShipOf(match.server, 'ann').position.distanceTo(before) < 200, 'the real ship never left');
    assert.ok(ann.world.player.position.distanceTo(serverShipOf(match.server, 'ann').position) < 5, 'and the client is back in line');
});

test('made-up reliable messages do nothing to the world and count against the sender', () => {
    const match = createTestMatch(['host', 'ann'], { rules: withDrone() });
    match.run(0.5);
    const ann = match.clients[0];
    const drone = arenaWorld(match).ships.find((ship) => ship.classId === 'drone');
    const hostShip = serverShipOf(match.server, 'host');

    const forged = [
        ['destroy', drone.id, 1],
        { t: 'batch', e: [['destroy', drone.id, 1]] },
        { t: 'batch', e: [['score', 99999, 'drone', 99999]] },
        { t: 'welcome', ships: [] },
        { t: 'action', a: 'destroyShip', target: hostShip.id },
        { t: 'match', phase: 'victory' },
        'kill everyone',
    ];
    for (const message of forged) ann.link.sendMessage(typeof message === 'string' ? message : JSON.stringify(message));
    match.run(0.5);

    assert.equal(drone.alive, true);
    assert.equal(drone.hullFraction, 1);
    assert.equal(hostShip.alive, true);
    assert.equal(match.host.ui.match.phase, MATCH_PHASE.PLAYING);
    assert.equal(match.server.pilots.get('ann').guard.strikes, forged.length);
});

test('a client that floods rubbish is dropped and the others play on', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { rules: arenaRules() });
    match.run(0.5);
    const [ann, bo] = match.clients;

    for (let i = 0; i < NET.maxStrikes; i++) ann.link.sendState(new ArrayBuffer(5));
    match.run(0.5);

    assert.equal(ann.link.isOpen, false, 'the host hung up');
    assert.equal(serverShipOf(match.server, 'ann'), null);
    assert.equal(match.host.ui.match.players.some((player) => player.id === 'ann'), false);
    assert.equal(match.server.pilots.get('ann').gone, true);
    assert.equal(bo.ui.match.phase, MATCH_PHASE.PLAYING);
    assert.ok(shipOf(bo.world, 'bo'));
});

test('actions only ever act on the sender\'s own ship', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { rules: withDrone() });
    match.run(0.5);
    const [ann] = match.clients;

    // There is no field for "which ship": extra ones are dropped by the host.
    say(ann.link, { t: MSG.ACTION, a: 'power:attack', ship: serverShipOf(match.server, 'bo').id, pilotId: 'bo' });
    match.run(0.3);

    assert.equal(serverShipOf(match.server, 'ann').powerMode, 'attack');
    assert.equal(serverShipOf(match.server, 'bo').powerMode, 'balanced');
    assert.equal(serverShipOf(match.server, 'host').powerMode, 'balanced');
});

test('a dead player\'s inputs and actions fly nothing', () => {
    const match = createTestMatch(['host', 'ann'], { rules: withDrone() });
    match.run(0.5);
    const ann = match.clients[0];
    destroyShip(arenaWorld(match), serverShipOf(match.server, 'ann'));
    match.run(0.3);

    say(ann.link, { t: MSG.ACTION, a: 'cycleTarget' });
    ann.link.sendState(encodeInput(1e6, { ...createControls(), firePrimary: true, fireSecondary: true }));
    match.run(1);

    assert.equal(serverShipOf(match.server, 'ann'), null);
    assert.equal(arenaWorld(match).projectiles.filter((projectile) => projectile.owner.pilotId === 'ann').length, 0);
    assert.equal(arenaWorld(match).ships.find((ship) => ship.classId === 'drone').hullFraction, 1);
});

test('a corrupt snapshot or batch from the host cannot crash a client', () => {
    const match = createTestMatch(['host', 'ann'], { rules: withDrone() });
    match.run(0.5);
    const ann = match.clients[0];
    const shipsBefore = ann.world.ships.length;

    const rubbish = [
        '{"t":"batch","e":"nope"}',
        '{"t":"batch","e":[null, 5, "x", [], ["spawn", null], ["spawn", {"id":999,"classId":"no-such-ship"}], ["spawn", {"id":998,"classId":"drone","position":[0,"a",0],"quaternion":[0,0,0,1]}]]}',
        '{"t":"batch","e":[["destroy", 123456, 0], ["remove", "x", 1], ["hit", 1, "a", 0, 0, 0, 5], ["gone", 77, 1, 0, 0, 0], ["rock", -5], ["lance", 1, 99, 1]]}',
        '{"t":"batch","e":[["stage", "enterTitle"], ["stage", "newGame", "x"], ["stage", "setHint", {"evil":true}], ["match", {"phase":"nonsense","players":[]}], ["score", "many"]]}',
        '{"t":"batch","e":[["fire", {"id":5,"kind":"nuke","weaponId":"playerBeam","ownerId":1,"position":[0,0,0],"velocity":[0,0,0],"life":1}]]}',
        'not json at all',
    ];
    for (const text of rubbish) ann.serverLink.sendMessage(text);
    ann.serverLink.sendState(new ArrayBuffer(7));
    ann.serverLink.sendState(new Uint8Array(400).fill(255).buffer);
    match.run(0.5);

    assert.equal(ann.world.ships.length, shipsBefore, 'nothing was added or removed');
    assert.equal(ann.session.phase, 'playing', 'and the client did not leave the match or change screens');
    assert.equal(ann.ui.match.phase, MATCH_PHASE.PLAYING);
});

// ---- Requests to the game mode's rules ----------------------------------------------------------

/**
 * A battle royale in which "mal" is a bare link, written to by the test. "ally" flies on mal's side, at the same
 * planet; "vic" on the other, at the next one. Neither of them does anything.
 */
function royaleWithRawClient() {
    let time = 0;
    const info = normalizeMatchInfo(matchStart(['mal', 'vic', 'ally']));
    const mode = gameModeOf(info).createRules(info);
    const server = new MatchServer({ info, mode, now: () => time });
    const [serverEnd, mallory] = createMemoryLinkPair({ clock: () => time });
    server.attachLink('mal', serverEnd);
    server.start();
    const planets = STAR_SYSTEM.planets.map((planet) => planet.id);
    for (const [name, faction, planet] of [['mal', FACTION.DAWN, planets[1]], ['ally', FACTION.DAWN, planets[1]], ['vic', FACTION.UMBRA, planets[2]]]) {
        const contestant = mode.contestants.get(name);
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        contestant.faction = faction;
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
    }
    mode.sidesAtStart = new Set([FACTION.DAWN, FACTION.UMBRA]);
    say(mallory, { t: MSG.HELLO, v: NET.protocolVersion, m: info.matchId });
    const step = () => {
        time += 1 / 30;
        serverEnd.deliver();
        server.update(1 / 30);
        mallory.deliver();
    };
    return { info, mode, server, mallory, step };
}

test('whatever a device asks of the battle royale\'s rules, in whatever shape, it takes nothing it has not earned and breaks nothing', (t) => {
    const { mode, server, mallory, step } = royaleWithRawClient();
    const warned = t.mock.method(console, 'warn', () => {});
    const planets = STAR_SYSTEM.planets.map((planet) => planet.id);
    const mal = mode.contestants.get('mal');
    const vic = mode.contestants.get('vic');
    for (let warm = 0; warm < 30; warm++) step();
    assert.equal(server.pilots.get('mal').joined, true);

    // What a request may name, and what it may not: ids that exist, ids of other people's things, names every object
    // has, and values of every other type JSON can carry.
    const words = [...planets, ...EQUIPMENT_ORDER, ...RATING_ORDER, 'vic', 'mal', 'ally', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'x'.repeat(80)];
    const values = [...words, null, true, false, 0, 1, -1, 99, 1e308, 0.5, [], [planets[1]], ['vic'], {}, { id: 'vic' }, { to: planets[1] },
        Object.fromEntries(RATING_ORDER.map((rating) => [rating, 99])), { [RATING_ORDER[0]]: -5 }, { __proto__: null, constructor: 9 }];
    const fields = ['to', 'at', 'id', 'item', 'added', 'points', 'pilot', 'faction', 'kills', 'score'];
    const names = [...Object.values(BR_REQUEST), 'grant', 'win', 'kill', 'capture', 'setFaction', 'giveUp'];
    let seed = 20261127;
    const pick = (list) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return list[seed % list.length];
    };

    const levels = (upgrades) => Object.values(upgrades).reduce((sum, value) => sum + value, 0);
    const held = (who) => who.inventory.picks + levels(who.inventory.describe()) + levels(who.inventory.describeSpent());
    const record = (who) => JSON.stringify({
        faction: who.faction, points: who.points, summons: who.summons, kills: who.kills, score: who.score, deaths: who.deaths,
        picks: who.inventory.picks, equipment: who.inventory.describe(), upgrades: who.pilot.upgrades, dock: who.dock, jump: who.jump, alive: who.alive,
    });
    const owners = () => JSON.stringify([...mode.places.values()].map((place) => place.owner));
    const shipsOf = (id) => [...server.zones.values()].flatMap((zone) => zone.world.ships).filter((ship) => ship.alive && ship.pilotId === id);
    const before = { vic: record(vic), ally: record(mode.contestants.get('ally')), owners: owners(), faction: mal.faction, held: held(mal) };
    assert.equal(before.held, BATTLE_ROYALE.equipment.startingPicks);
    let downAt = null;

    const check = (asked) => {
        const said = JSON.stringify(asked);
        assert.equal(warned.mock.callCount(), 0, `the rules threw on ${said}`);
        assert.equal(mal.points + levels(server.pilots.get('mal').upgrades), 0, `refit points out of nowhere after ${said}`);
        assert.ok(held(mal) <= before.held, `equipment out of nowhere after ${said}`);
        assert.deepEqual([mal.summons, mal.kills, mal.score, mal.deaths, mal.faction], [0, 0, 0, 0, before.faction], `a score, a call or a side changed after ${said}`);
        assert.equal(record(vic), before.vic, `another player's record changed after ${said}`);
        assert.equal(owners(), before.owners, `a station changed hands after ${said}`);
        assert.ok(shipsOf('mal').length <= 1, `two ships for one pilot after ${said}`);
        assert.equal(shipsOf('vic').length, 1);
        assert.equal(record(mode.contestants.get('ally')), before.ally, `a comrade's record changed after ${said}`);
        assert.equal(mode.result, null, `the match was decided after ${said}`);
        assert.ok(mal.watching === null || mal.watching === 'ally', `watching somebody they may not after ${said}`);
        if (mal.jump) assert.ok(mode.map.areNeighbours(mode.placeOf(mal).planet.id, mal.jump.to), `a jump further than the drive goes after ${said}`);
        // Back in a ship before the wait was over, or anywhere but a station their side holds? Neither.
        if (downAt !== null && mal.alive) assert.fail(`back from being shot down after ${said}: their side holds no station`);
    };

    const fuzz = (rounds) => {
        for (let round = 0; round < rounds; round++) {
            const data = {};
            for (let count = pick([0, 1, 1, 2, 3]); count > 0; count--) data[pick(fields)] = pick(values);
            const asked = { t: MSG.REQUEST, k: pick(names), d: data };
            // (The skip of the introduction and the dock are real things a pilot may do; the rest of what is asked must come to nothing.)
            mallory.sendMessage(JSON.stringify(asked));
            step();
            check(asked);
        }
    };

    fuzz(900);
    // Shot down: now the same from a pilot with no ship - coming back, watching, and everything else again.
    destroyShip(server.pilots.get('mal').zone.world, server.pilots.get('mal').ship, null);
    downAt = server.time;
    step();
    assert.equal(mal.alive, false);
    assert.equal(mal.deaths, 1);
    mal.deaths = 0;
    fuzz(900);
    // What a pilot who is down may ask for, they get: to watch their comrade fly - and nobody else.
    say(mallory, { t: MSG.REQUEST, k: BR_REQUEST.WATCH, d: { id: 'ally' } });
    step();
    assert.equal(mal.watching, 'ally');
    say(mallory, { t: MSG.REQUEST, k: BR_REQUEST.WATCH, d: { id: 'vic' } });
    step();
    assert.notEqual(mal.watching, 'vic');
    assert.equal(server.pilots.get('mal').gone, false, 'well-formed requests, however senseless, are refused one by one: nobody is dropped for asking');
});

test('rules that throw on what a device sent cost that device a strike, not everybody the match', (t) => {
    const warned = t.mock.method(console, 'warn', () => {});
    const rules = arenaRules();
    rules.onRequest = (pilot, name) => { if (name === 'boom') throw new TypeError('the rules had not thought of this'); };
    const match = createTestMatch(['host', 'mallory', 'bo'], { rules });
    match.run(0.5);
    const [mallory, bo] = match.clients;

    say(mallory.link, { t: MSG.REQUEST, k: 'boom' });
    match.run(0.5);
    assert.equal(warned.mock.callCount(), 1);
    assert.equal(match.server.pilots.get('mallory').guard.strikes, 1);
    assert.equal(bo.session.world.player?.alive, true, 'the match goes on');
    assert.equal(mallory.session.world.player?.alive, true, 'for the sender too, this once');

    // Keeping at it is no way to take the host down either: the device is dropped like any that sends rubbish.
    for (let second = 0; second < 6; second++) {
        for (let count = 0; count < 10; count++) say(mallory.link, { t: MSG.REQUEST, k: 'boom' });
        match.run(1);
    }
    assert.equal(match.server.pilots.get('mallory').gone, true);
    assert.equal(match.server.pilots.get('bo').gone, false);
    assert.equal(bo.session.world.player?.alive, true);
});
