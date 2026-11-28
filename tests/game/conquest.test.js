import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, PLAYER_FACTIONS, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { CONQUEST } from '../../src/game/config/conquest.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { BR_EVENT, BR_REQUEST } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { EVENT_TONE, clockText, conquestStandings, eventAlerts, isConquest, protectionText, sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../../src/game/modes/battleRoyale/collapse.js';
import { planSide } from '../../src/game/modes/battleRoyale/strategy.js';
import { ConquestClock } from '../../src/game/modes/conquest/ConquestClock.js';
import { CONQUEST_MODE, ConquestMode, conquestWinner, oreMined } from '../../src/game/modes/conquest/ConquestMode.js';
import { PROTECTED_SIDES, ProtectionDirector, sideBehind } from '../../src/game/modes/conquest/protection.js';
import { DEFAULT_GAME_MODE, GAME_MODES, GAME_MODE_ORDER, gameModeOf, knownGameMode } from '../../src/game/modes/index.js';
import { MATCH_PHASE } from '../../src/game/net/match/matchState.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { createTestMatch, createTestServer, plainHolds } from './support/matchHarness.js';

/**
 * Conquest: the evacuation's rules with no collapse, settled on a clock by the ore each side's
 * stations have mined (modes/conquest/). Played on a bare server, as the evacuation's own tests are.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const [INNERMOST, SECOND, THIRD] = PLANETS;

/** A conquest match with every pilot put on a chosen side at a chosen planet, engines stopped, and no garrisons anywhere. */
function arrange(seats, settings = {}) {
    const names = Object.keys(seats);
    const game = createTestServer(names, { start: { mode: CONQUEST_MODE, settings } });
    const { server, mode } = game;
    // (The sides are the scene's, not the deal's: nobody keeps a kit the deal gave them as a pirate.)
    plainHolds(mode);
    const told = new Map();
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) {
            if (ship.alive && !ship.isPlayer && !ship.invulnerable && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
        }
        place.hangars = [];
    }
    for (const [name, [faction, planet]] of Object.entries(seats)) {
        const contestant = mode.contestants.get(name);
        const { pilot } = contestant;
        pilot.zone.world.removeShip(pilot.ship);
        contestant.faction = faction;
        contestant.start = mode.places.get(planet);
        const ship = mode.launch(contestant, contestant.start, { warpIn: false });
        ship.throttle = 0;
        const heard = [];
        told.set(name, heard);
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { heard.push(entry); tell(...entry); };
    }
    mode.sidesAtStart = new Set(Object.values(seats).map(([faction]) => faction));
    game.ship = (name) => server.pilots.get(name).ship;
    game.who = (name) => mode.contestants.get(name);
    game.ask = (name, request, data = {}) => mode.onRequest(server.pilots.get(name), request, data);
    game.state = (name) => mode.describeState(server.pilots.get(name));
    game.told = (name, event) => told.get(name).filter((entry) => entry[0] === WORLD_EVENT.MODE && entry[1] === event).map((entry) => entry[2]);
    game.take = (name) => {
        const ship = game.ship(name);
        ship.position.copy(mode.placeOf(game.who(name)).station.mouth);
        ship.velocity.set(0, 0, 0);
        game.ask(name, BR_REQUEST.DOCK);
        game.run(game.who(name).dock.seconds + 0.2);
    };
    game.moveTo = (name, planet) => {
        const contestant = game.who(name);
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
    };
    game.shootDown = (name) => destroyShip(server.pilots.get(name).zone.world, game.ship(name), null);
    /** Lets the stations that are held mine for a while: long enough for each to have yielded ore. */
    game.mine = (seconds = CONQUEST.ore.seconds + 2) => game.run(seconds);
    /** Jumps the match's clock to `left` seconds before its end (nothing is mined in the time leapt over). */
    game.skipToLeft = (left) => { server.time = mode.startedAt + mode.clock.endsAt - left; game.run(0.1); };
    return game;
}

test('conquest is a mode of its own, offered after the evacuation', () => {
    assert.deepEqual(GAME_MODE_ORDER, [DEFAULT_GAME_MODE, CONQUEST_MODE]);
    assert.equal(gameModeOf({ mode: CONQUEST_MODE }), GAME_MODES.conquest);
    assert.ok(GAME_MODES.conquest.createRules({ mode: CONQUEST_MODE, seed: 1, settings: {}, players: [] }) instanceof ConquestMode);
    assert.equal(knownGameMode(CONQUEST_MODE), CONQUEST_MODE);
    assert.equal(knownGameMode('somethingElse'), DEFAULT_GAME_MODE);
    assert.equal(CONQUEST.seconds, 900, 'a match is settled after fifteen minutes');
});

test('the clock counts fifteen minutes down, and no planet ever falls in', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    assert.ok(game.mode.clock instanceof ConquestClock);
    assert.equal(game.state('ann').mode, CONQUEST_MODE);
    assert.equal(game.state('ann').conquest.seconds, 900);
    game.run(5);
    assert.equal(game.state('ann').conquest.left, 895);
    game.skipToLeft(30);
    const state = game.state('ann');
    assert.equal(state.phase, MATCH_PHASE.PLAYING);
    assert.equal(state.finalStand, null);
    for (const planet of state.planets) {
        assert.equal(planet.status, PLANET_STATUS.SAFE);
        assert.equal(planet.changesIn, null);
        assert.equal(planet.fallsAt, null);
    }
    assert.ok(game.ship('ann').alive && game.ship('bo').alive, 'nothing drains a ship anywhere');
});

test('a station that is held yields a unit of ore every ten seconds: two stations, twice that', () => {
    assert.deepEqual(CONQUEST.ore, { seconds: 10, amount: 1 });
    assert.deepEqual([0, 9.9, 10, 19.99, 20, 605].map(oreMined), [0, 0, 1, 1, 2, 60]);
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    const ore = () => game.state('bo').conquest.ore;
    game.run(30);
    assert.deepEqual(ore(), { [DAWN]: 0, [UMBRA]: 0, [PIRATE]: 0 }, 'nothing is mined by a side that holds nothing');
    game.take('ann');
    const first = ore()[DAWN];
    game.run(30);
    assert.equal(ore()[DAWN] - first, 3, 'one station: 1 every 10 seconds');
    game.moveTo('ann', THIRD);
    game.take('ann');
    const second = ore()[DAWN];
    game.run(30);
    assert.equal(ore()[DAWN] - second, 6, 'two stations: 2 every 10 seconds');
    assert.equal(ore()[UMBRA], 0);
    // What a device makes of it: the ore, the stations and so what is being mined now.
    const dawn = conquestStandings(sanitizeBattleRoyaleState(game.state('bo'))).find((side) => side.faction === DAWN);
    assert.deepEqual([dawn.ore, dawn.planets, dawn.rate, dawn.leading], [ore()[DAWN], 2, 2, true]);
});

test('when time is up the side that has mined the most ore has won', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.moveTo('ann', THIRD);
    game.take('ann');
    game.take('bo');
    assert.deepEqual(game.state('bo').conquest.tally, { [DAWN]: 2, [UMBRA]: 1, [PIRATE]: 0 });
    game.run(60);
    const { ore } = game.state('bo').conquest;
    assert.ok(ore[UMBRA] >= 6 && ore[DAWN] >= 2 * ore[UMBRA], `the Federation mines with two stations: ${JSON.stringify(ore)}`);
    game.skipToLeft(1);
    assert.equal(game.mode.result, null, 'not before the clock is out');
    game.run(1.2);
    assert.equal(game.mode.result.winner, DAWN);
    const state = game.state('bo');
    assert.equal(state.phase, MATCH_PHASE.OVER);
    assert.equal(state.winner, DAWN);
    assert.equal(state.conquest.left, 0);
    assert.equal(state.record.length, 2, 'the match goes on record as any other does');
});

test('a planet can be taken back: it mines for whoever holds it, and what was mined before stays', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, INNERMOST] });
    game.take('ann');
    assert.equal(game.state('ann').conquest.tally[DAWN], 1);
    game.take('bo');
    assert.deepEqual(game.state('ann').conquest.tally, { [DAWN]: 0, [UMBRA]: 1, [PIRATE]: 0 });
    const kept = game.state('ann').conquest.ore[DAWN];
    assert.ok(kept >= 1, 'the Federation held it while the Umbra were taking it');
    game.run(60);
    const { ore } = game.state('ann').conquest;
    assert.equal(ore[DAWN], kept, 'a side that has lost its station mines nothing more, and keeps what it has');
    assert.ok(ore[UMBRA] >= 5 && ore[UMBRA] > ore[DAWN]);
    game.skipToLeft(0);
    game.run(0.2);
    assert.equal(game.mode.result.winner, UMBRA);
});

test('holding a station at the end is not enough: a side that held more for longer has mined more', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, INNERMOST] });
    game.take('ann');
    game.run(120);
    // In the last seconds the Umbra take it: theirs when the clock runs out, but the ore is the Federation's.
    game.skipToLeft(20);
    game.take('bo');
    assert.deepEqual(game.state('ann').conquest.tally, { [DAWN]: 0, [UMBRA]: 1, [PIRATE]: 0 });
    game.skipToLeft(0);
    game.run(0.2);
    assert.equal(game.mode.result.winner, DAWN);
});

test('sides that have mined as much are told apart by the stations they hold at the end; nobody wins if that is the same too', () => {
    assert.equal(conquestWinner({ [DAWN]: 30, [UMBRA]: 42, [PIRATE]: 12 }, { [DAWN]: 3, [UMBRA]: 2, [PIRATE]: 1 }), UMBRA, 'ore first, whoever holds more now');
    assert.equal(conquestWinner({ [DAWN]: 0, [UMBRA]: 0, [PIRATE]: 0 }, { [DAWN]: 0, [UMBRA]: 0, [PIRATE]: 0 }), null);
    assert.equal(conquestWinner({ [DAWN]: 40, [UMBRA]: 40, [PIRATE]: 12 }, { [DAWN]: 1, [UMBRA]: 2, [PIRATE]: 3 }), UMBRA, 'level: the stations held');
    assert.equal(conquestWinner({ [DAWN]: 40, [UMBRA]: 40, [PIRATE]: 40 }, { [DAWN]: 2, [UMBRA]: 2, [PIRATE]: 1 }), null, 'level in that too');

    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.run(20);
    game.take('bo');
    const { ore, tally } = game.state('ann').conquest;
    assert.equal(tally[DAWN], tally[UMBRA]);
    assert.ok(ore[DAWN] >= ore[UMBRA] + 2, 'the Federation has held its station for longer, and mined more');
    game.skipToLeft(0);
    game.run(0.2);
    assert.equal(game.mode.result.winner, DAWN);

    const nobody = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    nobody.skipToLeft(0);
    nobody.run(0.2);
    assert.deepEqual(nobody.mode.result.winner, null);
    assert.equal(nobody.state('ann').phase, MATCH_PHASE.OVER);
});

test('who holds a planet is known to everybody, what stands there only to a side with eyes on it', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, THIRD] });
    game.take('ann');
    const seen = game.state('bo').planets.find((planet) => planet.id === INNERMOST);
    assert.equal(seen.known, false);
    assert.equal(seen.owner, DAWN);
    assert.equal(seen.forces, null);
    const clean = sanitizeBattleRoyaleState(game.state('bo'));
    assert.equal(clean.planets.find((planet) => planet.id === INNERMOST).owner, DAWN, 'and a device keeps it');
    assert.deepEqual(game.told('bo', BR_EVENT.PLANET_TAKEN), [{ planet: INNERMOST, faction: DAWN, former: null }]);
    assert.deepEqual(game.told('ann', BR_EVENT.PLANET_TAKEN), [], 'whoever is there was told it was captured');
});

test('nobody is out of a conquest match: a side with every pilot down comes back, and keeps what it holds', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.shootDown('ann');
    game.run(1);
    assert.deepEqual(game.state('ann').out, []);
    assert.equal(game.mode.result, null, 'the last side flying has not won');
    assert.equal(game.mode.places.get(INNERMOST).owner, DAWN);
    const { respawn } = game.state('ann').you;
    assert.deepEqual(respawn.stations, [INNERMOST]);
    assert.equal(respawn.reentry, null);
    game.run(CONQUEST.respawn.wait);
    game.ask('ann', BR_REQUEST.RESPAWN, { at: INNERMOST });
    assert.ok(game.who('ann').alive);
});

test('a pilot whose side holds no station jumps back into the system where it entered it', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.moveTo('ann', THIRD);
    game.shootDown('ann');
    game.run(1);
    const { respawn } = game.state('ann').you;
    assert.deepEqual(respawn.stations, []);
    assert.equal(respawn.reentry, INNERMOST);
    assert.equal(sanitizeBattleRoyaleState(game.state('ann')).you.respawn.reentry, INNERMOST);
    game.run(CONQUEST.respawn.wait - 2);
    assert.equal(game.who('ann').alive, false, 'not before the wait is over');
    game.run(1.5);
    assert.ok(game.who('ann').alive);
    assert.equal(game.who('ann').pilot.zone.id, INNERMOST);
    assert.deepEqual(game.told('ann', BR_EVENT.REENTERED), [{ planet: INNERMOST }]);
    assert.ok(game.state('ann').you.jump.cooldown <= BATTLE_ROYALE.respawn.jumpCooldown, 'with the short charge of a ship that has come back');
});

test('the wait to come back grows more slowly than in the evacuation, and stops growing', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    const waits = [0, 1, 2, 3, 4, 5, 9].map((respawns) => game.mode.respawnWait(respawns));
    assert.deepEqual(waits, [10, 15, 20, 25, 30, 30, 30]);
});

test('everybody is told how long is left, at the moments worth it', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.skipToLeft(601);
    assert.deepEqual(game.told('ann', BR_EVENT.TIME_LEFT), []);
    game.run(2);
    assert.deepEqual(game.told('ann', BR_EVENT.TIME_LEFT), [{ seconds: 600 }]);
    game.skipToLeft(301);
    game.run(2);
    game.skipToLeft(61);
    game.run(2);
    game.skipToLeft(11);
    game.run(2);
    assert.deepEqual(game.told('bo', BR_EVENT.TIME_LEFT).map((entry) => entry.seconds), [600, 300, 60, 10]);
});

test('a quick room plays a shorter match', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] }, { pace: 'quick' });
    assert.equal(game.state('ann').conquest.seconds, Math.round(900 * BATTLE_ROYALE.paces.quick.timeScale));
});

test('a conquest match is handed on to another device with its clock and its count', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.run(30);
    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    const before = game.state('bo').conquest;
    let time = game.server.time;
    const mode = gameModeOf(game.info).createRules(game.info);
    const server = new MatchServer({ info: game.info, mode, now: () => time, checkpoint });
    server.start();
    time += 1 / 30;
    server.update(1 / 30);
    const after = mode.describeState(server.pilots.get('bo')).conquest;
    assert.ok(mode.clock instanceof ConquestClock);
    assert.equal(after.seconds, before.seconds);
    assert.ok(Math.abs(after.left - before.left) <= 1);
    assert.deepEqual(after.tally, before.tally);
    assert.ok(before.ore[DAWN] >= 3 && after.ore[DAWN] - before.ore[DAWN] >= 0 && after.ore[DAWN] - before.ore[DAWN] <= 1, 'what was mined is not lost');
});

test('the computer-flown sides spread over the whole system instead of making for the gate', () => {
    const place = (orbit, extra = {}) => ({
        id: PLANETS[orbit], orbit, mine: false, swallowed: false, safeFor: Infinity, beingTaken: false, enemy: 0, friends: 0, units: 0, pilots: 0, underFire: false, losses: 0, ...extra,
    });
    const situation = {
        places: PLANETS.map((_, orbit) => place(orbit, orbit === 4 ? { mine: true, units: 1 } : {})),
        front: 0, gateOrbit: PLANETS.length - 1, flying: 2, fallen: 0, holdsStation: true, timing: { cooldown: 60, spool: 3 },
        units: [
            { key: 'a', orbit: 4, readyIn: 0, reach: 1, strength: 1, squad: false, current: null, fixed: null },
            { key: 'b', orbit: 4, readyIn: 0, reach: 1, strength: 1, squad: false, current: null, fixed: null },
        ],
    };
    const evacuation = planSide(situation);
    const conquest = planSide(situation, CONQUEST.strategy);
    const takes = (plan) => plan.tasks.filter((task) => task.task === 'take').map((task) => task.orbit);
    assert.deepEqual(takes(evacuation), [0, 1, 2], 'the evacuation keeps to the planets the collapse is coming for');
    assert.deepEqual(takes(conquest), [0, 1, 2, 3, 5], 'conquest goes for every station it does not hold');
    const worth = new Set(conquest.tasks.filter((task) => task.task === 'take').map((task) => task.priority));
    assert.equal(worth.size, 1, 'and none is worth more for lying further out');

    // The side's last pilot in the air does not hide: nobody is ever out.
    const alone = { ...situation, flying: 1, fallen: 1, units: [situation.units[0]] };
    assert.equal(planSide(alone).orders.get('a').task, 'hide');
    assert.notEqual(planSide(alone, CONQUEST.strategy).orders.get('a').task, 'hide');
});

test('a match of bots is fought to the clock, and somebody has mined ore by the end', () => {
    const game = createTestServer(['ann'], { start: { mode: CONQUEST_MODE, settings: { bots: 'fill', pace: 'quick' } } });
    const { mode } = game;
    game.run(mode.clock.endsAt + 1, 1 / 20);
    assert.ok(mode.result, 'the match is over when the clock is');
    const { tally, ore } = mode.describeState(game.server.pilots.get('ann')).conquest;
    assert.ok(Object.values(tally).reduce((sum, planets) => sum + planets, 0) > 0, `somebody took a planet: ${JSON.stringify(tally)}`);
    assert.ok(Object.values(ore).reduce((sum, mined) => sum + mined, 0) > 0, `and it mined for them: ${JSON.stringify(ore)}`);
    assert.equal(mode.result.winner, conquestWinner(ore, tally));
    assert.deepEqual([...mode.outSides], []);
});

test('every device of a conquest match shows the clock and the count, and - nobody ahead - the result as soon as time is up', () => {
    const match = createTestMatch(['host', 'ann'], { start: { mode: CONQUEST_MODE, settings: { pace: 'quick' } } });
    match.run(1);
    const [ann] = match.clients;
    assert.ok(isConquest(ann.ui.match));
    assert.equal(ann.ui.match.conquest.seconds, 270);
    assert.equal(ann.match.presenter.conquest, true);
    const standings = conquestStandings(ann.ui.match);
    assert.deepEqual(standings.map((side) => side.faction), PLAYER_FACTIONS);
    assert.ok(standings.every((side) => !side.leading), 'nobody leads before anybody holds anything');

    const { mode } = match.server;
    match.server.time = mode.startedAt + mode.clock.endsAt;
    match.advanceClock(mode.clock.endsAt);
    match.run(1);
    assert.equal(ann.ui.match.phase, MATCH_PHASE.OVER);
    assert.equal(ann.ui.phase, 'matchover', 'a draw has no ending to play first (conquestStory.test.js has the one a winner gets)');
    assert.equal(ann.ui.matchOutro ?? null, null);
});

test('clocks read as minutes and seconds', () => {
    assert.equal(clockText(900), '15:00');
    assert.equal(clockText(59.2), '1:00');
    assert.equal(clockText(5), '0:05');
    assert.equal(clockText(-3), '0:00');
});

// ---- Protection for the side that is behind (modes/conquest/protection.js) ----------------------

const { protection: PROTECTION } = CONQUEST;
/** A conquest match with its protection on (the tests' matches have no events unless they ask), and a way to its moments. */
function arrangeProtected(seats, settings = {}) {
    const game = arrange(seats, { events: 'all', ...settings });
    const { server, mode } = game;
    /** Jumps the match's clock to just before the next moment a side may be protected, and plays over it. */
    game.toProtection = () => {
        server.time = mode.startedAt + mode.protection.pending[0] - 0.05;
        game.run(0.2);
    };
    return game;
}

test('the side that is behind is the one of the Federation and the Umbra that has mined less ore; level, nobody', () => {
    assert.deepEqual(PROTECTED_SIDES, [DAWN, UMBRA]);
    assert.equal(sideBehind({ dawn: 2, umbra: 1, pirate: 0 }), UMBRA);
    assert.equal(sideBehind({ dawn: 0, umbra: 3, pirate: 1 }), DAWN);
    assert.equal(sideBehind({ dawn: 1, umbra: 1, pirate: 0 }), null, 'level: nobody is behind');
    assert.equal(sideBehind({ dawn: 0, umbra: 0, pirate: 4 }), null, 'what the pirates hold is not looked at');
    assert.equal(sideBehind({ dawn: 3, umbra: 2, pirate: 0 }), UMBRA, 'nor that they hold least of all');
    assert.equal(sideBehind({ dawn: 0, umbra: 2 }, [DAWN]), null, 'nobody to be behind');

    // In a match it is the ore that is weighed, not the stations held at that moment.
    const game = arrangeProtected({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.run(60);
    game.take('bo');
    game.moveTo('bo', THIRD);
    game.take('bo');
    const { tally, ore } = game.state('ann').conquest;
    assert.ok(tally[UMBRA] > tally[DAWN] && ore[UMBRA] < ore[DAWN]);
    assert.equal(game.mode.sideToProtect(), UMBRA);
});

test('protection comes twice a match, at a moment of chance between minutes 5 and 7 and between 12 and 14', () => {
    assert.deepEqual(PROTECTION.windows, [[300, 420], [720, 840]]);
    assert.equal(PROTECTION.seconds, 60);
    assert.equal(PROTECTION.reward, 2);
    assert.ok(PROTECTION.windows.at(-1)[1] + PROTECTION.seconds <= CONQUEST.seconds, 'the last one is over before the match is');
    const firsts = new Set();
    for (let seed = 1; seed <= 200; seed++) {
        const { pending } = new ProtectionDirector({ timing: PROTECTION, seed });
        assert.equal(pending.length, 2);
        pending.forEach((at, index) => assert.ok(at >= PROTECTION.windows[index][0] && at <= PROTECTION.windows[index][1], `seed ${seed}: ${at}`));
        firsts.add(Math.floor(pending[0] / 10));
    }
    assert.ok(firsts.size >= 10, 'not the same moment every match');
    // A room's pace scales when it comes; a room with no events has none.
    const quick = new ProtectionDirector({ timing: PROTECTION, seed: 3, timeScale: 0.3 });
    assert.ok(quick.pending[0] >= 90 && quick.pending[0] <= 126 && quick.pending[1] >= 216 && quick.pending[1] <= 252);
    assert.deepEqual(new ProtectionDirector({ timing: PROTECTION, seed: 3, enabled: false }).pending, []);
    assert.deepEqual(arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] }, { events: 'none' }).mode.protection.pending, []);
});

test('while a side is protected, taking a station pays its pilots double - and nobody else', () => {
    const game = arrangeProtected({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND], cy: [PIRATE, THIRD], di: [DAWN, PLANETS[3]] });
    const { mode } = game;
    const { capture } = BATTLE_ROYALE;
    // The Federation takes a planet before any of it: paid as always.
    const before = game.who('ann').inventory.picks;
    game.take('ann');
    assert.deepEqual([game.who('ann').points, game.who('ann').summons, game.who('ann').inventory.picks - before], [capture.points, capture.summons, capture.picks]);
    assert.deepEqual(game.told('ann', BR_EVENT.REWARD), [{ points: capture.points, summons: capture.summons, share: 1 }]);
    assert.equal(game.state('bo').conquest.protection, null);

    // The moment comes: the Umbra have mined less, and everybody is told they are protected.
    game.mine();
    const score = game.who('bo').score;
    const picks = game.who('bo').inventory.picks;
    game.toProtection();
    assert.equal(mode.protection.faction, UMBRA);
    for (const name of ['ann', 'bo', 'cy', 'di']) {
        assert.deepEqual(game.told(name, BR_EVENT.PROTECTION_START), [{ faction: UMBRA, seconds: PROTECTION.seconds }], name);
        const told = game.state(name).conquest.protection;
        assert.equal(told.faction, UMBRA);
        assert.ok(told.left <= PROTECTION.seconds && told.left >= PROTECTION.seconds - 1);
    }

    // What the Umbra take now pays double: points, calls, choices of equipment and score.
    game.take('bo');
    const bo = game.who('bo');
    assert.deepEqual([bo.points, bo.summons, bo.inventory.picks - picks, bo.score - score], [capture.points * 2, capture.summons * 2, capture.picks * 2, capture.score * 2]);
    assert.deepEqual(game.told('bo', BR_EVENT.REWARD), [{ points: capture.points * 2, summons: capture.summons * 2, share: 2 }]);
    // (What settles the match is not doubled: a station is one station, and yields what any does.)
    assert.equal(game.state('bo').conquest.tally[UMBRA], 1);
    const mined = game.state('bo').conquest.ore[UMBRA];
    game.run(20);
    assert.equal(game.state('bo').conquest.ore[UMBRA] - mined, 2);
    // It stays the Umbra's however the count turns meanwhile - and it is nobody else's: not the pirates', not the Federation's.
    assert.equal(mode.protection.faction, UMBRA);
    game.take('cy');
    assert.deepEqual(game.told('cy', BR_EVENT.REWARD), [{ points: capture.piratePoints, summons: 0, share: 1 }]);
    game.take('di');
    assert.deepEqual(game.told('di', BR_EVENT.REWARD), [{ points: capture.points, summons: capture.summons, share: 1 }]);

    // A minute after it started it is over, and everybody is told so.
    game.run(PROTECTION.seconds - 20);
    assert.equal(mode.protection.faction, null);
    assert.equal(game.state('ann').conquest.protection, null);
    for (const name of ['ann', 'bo', 'cy', 'di']) assert.deepEqual(game.told(name, BR_EVENT.PROTECTION_END), [{ faction: UMBRA }], name);
    game.moveTo('bo', PLANETS[4]);
    game.take('bo');
    assert.deepEqual(game.told('bo', BR_EVENT.REWARD).at(-1), { points: capture.points, summons: capture.summons, share: 1 });
});

test('level, nobody is protected that time; the second time looks again', () => {
    const game = arrangeProtected({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND], cy: [PIRATE, THIRD] });
    const { mode } = game;
    // The pirates alone hold a planet: the other two are level, and that the pirates lead them both changes nothing.
    game.take('cy');
    game.mine();
    game.toProtection();
    assert.equal(mode.protection.faction, null);
    assert.equal(mode.protection.pending.length, 1, 'that time is gone');
    assert.deepEqual(game.told('ann', BR_EVENT.PROTECTION_START), []);
    assert.equal(game.state('ann').conquest.protection, null);
    // By the second time the Umbra hold one, and it has mined for them: now the Federation is behind.
    game.take('bo');
    game.mine();
    game.toProtection();
    assert.equal(mode.protection.faction, DAWN);
    assert.deepEqual(game.told('cy', BR_EVENT.PROTECTION_START), [{ faction: DAWN, seconds: PROTECTION.seconds }]);
    assert.ok(mode.clock.left >= PROTECTION.seconds, 'with its whole minute before the clock runs out');
    // A pilot who has turned pirate flies for the pirates: no double pay for what they take.
    game.who('ann').faction = PIRATE;
    game.moveTo('ann', PLANETS[3]);
    game.take('ann');
    assert.deepEqual(game.told('ann', BR_EVENT.REWARD), [{ points: BATTLE_ROYALE.capture.piratePoints, summons: 0, share: 1 }]);
});

test('a side with nobody flying for it is not weighed, and a clock that leaps over a protection has missed it', () => {
    // Only the Federation and pirates are in this match: nobody for the Federation to be behind.
    const lonely = arrangeProtected({ ann: [DAWN, INNERMOST], cy: [PIRATE, THIRD] });
    lonely.take('cy');
    lonely.toProtection();
    assert.equal(lonely.mode.protection.faction, null);

    const game = arrangeProtected({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.skipToLeft(5);
    assert.equal(game.mode.protection.faction, null);
    assert.deepEqual(game.mode.protection.pending, []);
    assert.deepEqual(game.told('bo', BR_EVENT.PROTECTION_START), []);
});

test('a protection that is on is handed on to another device, as it stands', () => {
    const game = arrangeProtected({ ann: [DAWN, INNERMOST], bo: [UMBRA, SECOND] });
    game.take('ann');
    game.mine();
    game.toProtection();
    game.run(20);
    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    const before = game.state('bo').conquest.protection;
    let time = game.server.time;
    const mode = gameModeOf(game.info).createRules(game.info);
    const server = new MatchServer({ info: game.info, mode, now: () => time, checkpoint });
    server.start();
    time += 1 / 30;
    server.update(1 / 30);
    const after = mode.describeState(server.pilots.get('bo')).conquest.protection;
    assert.equal(after.faction, UMBRA);
    assert.ok(Math.abs(after.left - before.left) <= 1 && after.left < PROTECTION.seconds - 15);
    assert.equal(mode.captureShare(UMBRA), 2);
    assert.equal(mode.captureShare(DAWN), 1);
    assert.deepEqual(mode.protection.pending, game.mode.protection.pending, 'and the one still to come');

    // What a checkpoint says is checked as it is read: nothing is invented from it.
    const director = new ProtectionDirector({ timing: PROTECTION, seed: 1 });
    director.restore({ pending: [800, 'soon', 760, 770, 780], active: { faction: PIRATE, endsAt: 500 } }, 450);
    assert.deepEqual(director.pending, [760, 770]);
    assert.equal(director.active, null, 'never the pirates');
    director.restore({ pending: [], active: { faction: DAWN, endsAt: 5000 } }, 450);
    assert.equal(director.active, null, 'nor for longer than it lasts');
    director.restore(null, 450);
    assert.deepEqual([director.pending, director.active], [[], null]);
});

test('every device shows who is protected and for how long, and reads nothing into a state that says it badly', () => {
    const match = createTestMatch(['host', 'ann'], { start: { mode: CONQUEST_MODE, settings: { events: 'all' } } });
    match.run(1);
    const { mode } = match.server;
    const [ann] = match.clients;
    assert.equal(ann.ui.match.conquest.protection, null);
    // The host's side holds a planet and has mined with it, the other has not.
    const hostSide = mode.contestants.get('host').faction;
    const annSide = mode.contestants.get('ann').faction;
    assert.notEqual(hostSide, annSide);
    mode.places.get(INNERMOST).owner = hostSide;
    mode.held[hostSide] = 5 * CONQUEST.ore.seconds;
    const at = mode.protection.pending[0];
    match.server.time = mode.startedAt + at - 0.05;
    match.advanceClock(at - 0.05);
    match.run(1);
    for (const device of [match.host, ann]) {
        const shown = device.ui.match.conquest.protection;
        assert.equal(shown.faction, annSide);
        assert.ok(shown.left > PROTECTION.seconds - 3 && shown.left <= PROTECTION.seconds);
    }
    // The lines a HUD's alerts get: for the side it helps, and for the other.
    const t = (key, params) => `${key}:${JSON.stringify(params ?? {})}`;
    const yours = eventAlerts(t, ann.ui.match, null).find((line) => line.tone === EVENT_TONE.PROTECTION);
    const theirs = eventAlerts(t, match.host.ui.match, null).find((line) => line.tone === EVENT_TONE.PROTECTION);
    assert.ok(yours.text.startsWith('mp.protection.alert.yours:') && yours.text.includes(`"seconds":${ann.ui.match.conquest.protection.left}`));
    assert.ok(theirs.text.startsWith('mp.protection.alert.other:') && theirs.text.includes(`mp.faction.${annSide}`));
    assert.equal(protectionText(t, { faction: DAWN, left: 9 }, PIRATE), 'mp.protection.alert.other:{"faction":"mp.faction.dawn:{}","seconds":9}');

    const raw = mode.describeState(match.server.pilots.get('ann'));
    const clean = (protection) => sanitizeBattleRoyaleState({ ...raw, conquest: { ...raw.conquest, protection } }).conquest.protection;
    assert.deepEqual(clean({ faction: UMBRA, left: 12.9 }), { faction: UMBRA, left: 12 });
    for (const bad of [null, 'dawn', { faction: 'nobody', left: 10 }, { faction: DAWN, left: -1 }, { faction: DAWN }]) assert.equal(clean(bad), null);
});
