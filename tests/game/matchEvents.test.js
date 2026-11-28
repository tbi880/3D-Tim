import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { getLockCandidates } from '../../src/game/core/systems/targeting.js';
import { BR_EVENT, DROP_END } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { EVENT_TONE, dropMapText, eventAlerts, sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../../src/game/modes/battleRoyale/collapse.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { EventDirector, MATCH_EVENT, dropPoint, fairestOrbits } from '../../src/game/modes/battleRoyale/events.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { createTestMatch, createTestServer } from './support/matchHarness.js';

/**
 * What happens to the whole system during a battle royale (modes/battleRoyale/events.js): the
 * timetable by itself, then the rules that play it on a bare server, then what a device shows.
 * (Every other test runs with `events: 'none'`: support/matchHarness.js.)
 */

const { DAWN, UMBRA } = FACTION;
const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const [INNERMOST, SECOND, THIRD] = PLANETS;
const TIMING = BATTLE_ROYALE.events;
const { flare: FLARE, drop: DROP } = TIMING;

/** A timetable run in steps of a tenth of a second up to `until`: every turn of it, as [time, name, data]. */
function play(director, until, site = () => ({ planet: SECOND, at: [1, 2, 3] }), from = 0, stretch = () => ({ planet: THIRD, at: [4, 5, 6] })) {
    const turns = [];
    for (let tick = Math.round(from * 10); tick <= Math.round(until * 10); tick++) {
        for (const { name, data } of director.update(tick / 10, site, stretch)) turns.push([tick / 10, name, data]);
    }
    return turns;
}

/** The kind of event a turn of the timetable belongs to, by the name of its first word. */
const KIND_OF = Object.freeze({
    [BR_EVENT.FLARE_WARNING]: MATCH_EVENT.FLARE, [BR_EVENT.DROP_WARNING]: MATCH_EVENT.DROP, [BR_EVENT.METEOR_WARNING]: MATCH_EVENT.METEORS,
});
/** Nothing is happening to the system (the match state's `events`). */
const QUIET = Object.freeze({ flare: null, drop: null, meteors: null });

// ---- The timetable ---------------------------------------------------------------------------

test('a match has one event: a flare, a pod or a meteor shower, by chance, at a moment of chance in the middle of it', () => {
    assert.equal(TIMING.count, 1);
    const flareCourse = [BR_EVENT.FLARE_WARNING, BR_EVENT.FLARE_START, BR_EVENT.FLARE_END];
    const dropCourse = [BR_EVENT.DROP_WARNING, BR_EVENT.DROP_LANDED, BR_EVENT.DROP_LOST];
    const meteorCourse = [BR_EVENT.METEOR_WARNING, BR_EVENT.METEOR_START, BR_EVENT.METEOR_END];
    const kinds = new Set();
    const moments = new Set();
    for (let seed = 1; seed <= 40; seed++) {
        const director = new EventDirector({ timing: TIMING, seed });
        // Far longer than any match: there is still only the one.
        const turns = play(director, 3000);
        const names = turns.map(([, name]) => name);
        assert.ok([flareCourse, dropCourse, meteorCourse].some((course) => course.join() === names.join()), `seed ${seed}: ${names}`);
        const [[warnedAt]] = turns;
        assert.ok(warnedAt >= TIMING.at[0] && warnedAt <= TIMING.at[1] + 0.1, `seed ${seed}: the warning at ${warnedAt} s`);
        assert.deepEqual([director.left, director.nextAt, director.flare, director.drop, director.meteors], [0, Infinity, null, null, null]);
        kinds.add(names[0]);
        moments.add(Math.round(warnedAt / 60));
    }
    assert.deepEqual([...kinds].sort(), [BR_EVENT.DROP_WARNING, BR_EVENT.FLARE_WARNING, BR_EVENT.METEOR_WARNING], 'any of the kinds, from match to match');
    assert.ok(moments.size >= 4, 'early in one match, late in another');
    assert.ok(TIMING.at[0] >= 120, 'never while new pilots are finding their feet');
});

test('were a match to have more, they would come one at a time, with a rest between and the kinds in turns', () => {
    const timing = { ...TIMING, count: 6 };
    for (const seed of [1, 2, 3, 4, 5, 6]) {
        const director = new EventDirector({ timing, seed });
        const turns = play(director, 6000);
        assert.equal(turns.length, 18, `seed ${seed}: six events, three turns each`);
        const kinds = [];
        for (let at = 0; at < turns.length; at += 3) {
            kinds.push(KIND_OF[turns[at][1]]);
            assert.ok([BR_EVENT.FLARE_END, BR_EVENT.DROP_LOST, BR_EVENT.METEOR_END].includes(turns[at + 2][1]), 'each runs its whole course before the next is announced');
            if (at + 3 < turns.length) {
                const rest = turns[at + 3][0] - turns[at + 2][0];
                assert.ok(rest >= timing.interval[0] - 0.2 && rest <= timing.interval[1] + 0.2, `seed ${seed}: ${rest} s between events`);
            }
        }
        // Every kind has its turn before any comes again.
        const all = Object.values(MATCH_EVENT).sort();
        for (let at = 0; at < kinds.length; at += all.length) assert.deepEqual(kinds.slice(at, at + all.length).sort(), all, `seed ${seed}: ${kinds}`);
        assert.equal(director.nextAt, Infinity);
    }
});

test('a flare is warned of, lasts as long as it says, and a pod waits as long as it says', () => {
    const flares = new EventDirector({ timing: TIMING, seed: 3 });
    flares.bag = [MATCH_EVENT.FLARE];
    flares.nextAt = 10;
    const [warning, start, end] = play(flares, 60);
    assert.deepEqual(warning, [10, BR_EVENT.FLARE_WARNING, { seconds: FLARE.warning }]);
    assert.deepEqual(start, [10 + FLARE.warning, BR_EVENT.FLARE_START, { seconds: FLARE.seconds }]);
    assert.deepEqual(end, [10 + FLARE.warning + FLARE.seconds, BR_EVENT.FLARE_END, {}]);

    const pods = new EventDirector({ timing: TIMING, seed: 3 });
    pods.bag = [MATCH_EVENT.DROP];
    pods.nextAt = 10;
    const [coming, landed, lost] = play(pods, 200);
    assert.equal(coming[1], BR_EVENT.DROP_WARNING);
    assert.equal(coming[2].planet, SECOND);
    assert.ok(DROP.cargo.includes(coming[2].item));
    assert.equal(coming[2].seconds, DROP.warning);
    assert.deepEqual(landed, [10 + DROP.warning, BR_EVENT.DROP_LANDED, { planet: SECOND, item: coming[2].item, seconds: DROP.seconds }]);
    assert.deepEqual(lost, [10 + DROP.warning + DROP.seconds, BR_EVENT.DROP_LOST, { planet: SECOND, reason: DROP_END.EXPIRED }]);
});

test('the timetable says how things stand in whole seconds, flare on or pod landed at zero', () => {
    const director = new EventDirector({ timing: TIMING, seed: 3 });
    assert.deepEqual(director.describe(0), QUIET);
    director.bag = [MATCH_EVENT.FLARE];
    director.nextAt = 10;
    play(director, 12);
    assert.deepEqual(director.describe(12), { ...QUIET, flare: { in: FLARE.warning - 2, left: FLARE.seconds } });
    assert.equal(director.flareOn, false, 'the alarm is not the flare');
    play(director, 10 + FLARE.warning + 5, undefined, 12);
    assert.equal(director.flareOn, true);
    assert.deepEqual(director.describe(10 + FLARE.warning + 5), { ...QUIET, flare: { in: 0, left: FLARE.seconds - 5 } });
});

test('a pod with nowhere to drop becomes a flare; a slower match waits longer; a room without events has none', () => {
    const nowhere = new EventDirector({ timing: TIMING, seed: 3 });
    nowhere.bag = [MATCH_EVENT.DROP];
    nowhere.nextAt = 10;
    assert.equal(play(nowhere, 11, () => null)[0][1], BR_EVENT.FLARE_WARNING);

    const usual = new EventDirector({ timing: TIMING, seed: 5 });
    const slow = new EventDirector({ timing: TIMING, seed: 5, timeScale: 2 });
    assert.equal(slow.nextAt, usual.nextAt * 2);

    const none = new EventDirector({ timing: TIMING, seed: 5, enabled: false });
    assert.deepEqual(play(none, 3000), []);
    assert.deepEqual(play(new EventDirector({ timing: { ...TIMING, count: 0 }, seed: 5 }), 3000), []);
});

test('a timetable goes on from what another device saved, and takes no rubbish', () => {
    const director = new EventDirector({ timing: TIMING, seed: 3 });
    director.bag = [MATCH_EVENT.DROP, MATCH_EVENT.FLARE];
    director.nextAt = 10;
    play(director, 10 + DROP.warning + 4);
    const saved = JSON.parse(JSON.stringify(director.save()));
    const isPlanet = (id) => PLANETS.includes(id);

    const next = new EventDirector({ timing: TIMING, seed: 99 });
    next.restore(saved, 10 + DROP.warning + 4, isPlanet);
    assert.deepEqual(next.drop, director.drop, 'the pod is where it was, and already there: nothing is said twice');
    assert.deepEqual(next.bag, [MATCH_EVENT.FLARE]);
    assert.deepEqual(play(next, 10 + DROP.warning + 6, undefined, 10 + DROP.warning + 4), []);
    // The match has had its event: when the pod has gone, the new host does not draw another.
    assert.deepEqual([saved.left, saved.nextAt, next.left, next.nextAt], [0, null, 0, Infinity]);
    assert.deepEqual(play(next, 3000, undefined, 10 + DROP.warning + 6).map(([, name]) => name), [BR_EVENT.DROP_LOST]);
    // One that was still to come, comes when it was to.
    const early = new EventDirector({ timing: TIMING, seed: 3 });
    const waiting = new EventDirector({ timing: TIMING, seed: 99 });
    waiting.restore(JSON.parse(JSON.stringify(early.save())), 30, isPlanet);
    assert.deepEqual([waiting.left, waiting.nextAt], [1, early.nextAt]);

    const rubbish = new EventDirector({ timing: TIMING, seed: 99 });
    rubbish.restore({ nextAt: 'soon', bag: ['flare', 'meteor', {}], flare: [1, 'x'], drop: { planet: 'nowhere', item: 'nanoCoating', at: [0, 0, 0], landsAt: 5, leavesAt: 500 } }, 40, isPlanet);
    assert.deepEqual([rubbish.left, rubbish.nextAt], [0, Infinity], 'a timetable that does not say an event is left has none: nothing is invented');
    assert.deepEqual([rubbish.bag, rubbish.flare, rubbish.drop], [[MATCH_EVENT.FLARE], null, null]);
    rubbish.restore({ left: 99, nextAt: 'soon' }, 40, isPlanet);
    assert.equal(rubbish.left, TIMING.count, 'never more than a match has');
    assert.ok(Number.isFinite(rubbish.nextAt) && rubbish.nextAt > 40, 'a wait of its own');
    rubbish.restore({ left: -3, nextAt: 50 }, 40, isPlanet);
    assert.deepEqual([rubbish.left, rubbish.nextAt], [0, Infinity]);
    rubbish.restore({ drop: { planet: SECOND, item: 'a bomb', at: [0, 0, 0], landsAt: 5, leavesAt: 500 } }, 40, isPlanet);
    assert.equal(rubbish.drop, null);
    rubbish.restore({ drop: { planet: SECOND, item: 'nanoCoating', at: [0, NaN, 0], landsAt: 5, leavesAt: 500 } }, 40, isPlanet);
    assert.equal(rubbish.drop, null);
    rubbish.restore(null, 40, isPlanet);
    assert.deepEqual([rubbish.flare, rubbish.drop], [null, null]);

    // A flare that was on is on, quietly; one that is over is not brought back.
    const flares = new EventDirector({ timing: TIMING, seed: 1 });
    flares.restore({ nextAt: 0, flare: [30, 45] }, 40, isPlanet);
    assert.equal(flares.flareOn, true);
    assert.deepEqual(play(flares, 44, undefined, 40), []);
    flares.restore({ nextAt: 90, flare: [30, 45] }, 50, isPlanet);
    assert.equal(flares.flare, null);
});

// ---- Where a pod drops -----------------------------------------------------------------------

test('a pod drops where no side has the shorter way', () => {
    // One side at orbit 0, the other at orbit 4: the middle one.
    assert.deepEqual(fairestOrbits([0, 1, 2, 3, 4], [[0], [4]]), [2]);
    // Both at the same planet: that one (nobody has to jump), not a neighbour.
    assert.deepEqual(fairestOrbits([0, 1, 2, 3], [[1], [1]]), [1]);
    // The middle is not open (falling in): the two beside it are equally unfair, and equally far.
    assert.deepEqual(fairestOrbits([1, 3], [[0], [4]]), [1, 3]);
    // A side counts by its nearest pilot.
    assert.deepEqual(fairestOrbits([0, 1, 2, 3, 4], [[0, 4], [2]]), [1, 3]);
    // Three sides (people branded pirates are one).
    assert.deepEqual(fairestOrbits([0, 1, 2, 3, 4], [[0], [2], [4]]), [2]);
    // A side with nobody in the air has no say; with nobody at all, anywhere will do.
    assert.deepEqual(fairestOrbits([0, 1, 2], [[2], []]), [2]);
    assert.deepEqual(fairestOrbits([0, 1, 2], [[], []]), [0, 1, 2]);
});

test('a pod drops clear of the rocks, about the spot the layout names', () => {
    const station = { toWorld: (local, out) => out.fromArray(local).add(new Vector3(100, 0, 0)) };
    let calls = 0;
    const rng = () => [0.5, 0.5, 0.5, 0.9, 0.9, 0.9][calls++ % 6];
    // A rock right on the first spot tried (the middle of the scatter): the second is taken.
    const rock = { alive: true, position: new Vector3(100 + DROP.at[0], DROP.at[1], DROP.at[2]), radius: 80 };
    const point = dropPoint(station, DROP, rng, [rock]);
    assert.ok(point.distanceTo(rock.position) - rock.radius >= DROP.clearance);
    for (const axis of [0, 1, 2]) {
        const centre = DROP.at[axis] + (axis === 0 ? 100 : 0);
        assert.ok(Math.abs(point.getComponent(axis) - centre) <= DROP.scatter[axis] + 1e-6);
    }
    // No rocks: the first spot tried.
    calls = 0;
    assert.deepEqual(dropPoint(station, DROP, rng).toArray(), [100 + DROP.at[0], DROP.at[1], DROP.at[2]]);
    // A dead rock is no rock.
    calls = 0;
    assert.deepEqual(dropPoint(station, DROP, rng, [{ ...rock, alive: false }]).toArray(), [100 + DROP.at[0], DROP.at[1], DROP.at[2]]);
});

// ---- The rules -------------------------------------------------------------------------------

/**
 * A match with events, every pilot put on a chosen side at a chosen planet with the engines
 * stopped and nothing computer-flown about (as battleRoyale.test.js `arrange`).
 */
function arrange(seats, settings = {}) {
    const game = createTestServer(Object.keys(seats), { start: { settings: { events: 'on', ...settings } } });
    const { server, mode } = game;
    const told = new Map();
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) if (!ship.isPlayer && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
    }
    for (const [name, [faction, planet]] of Object.entries(seats)) {
        const contestant = mode.contestants.get(name);
        const { pilot } = contestant;
        pilot.zone.world.removeShip(pilot.ship);
        contestant.faction = faction;
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
        const heard = [];
        told.set(name, heard);
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { heard.push(entry); tell(...entry); };
    }
    mode.sidesAtStart = new Set(Object.values(seats).map(([faction]) => faction));
    game.ship = (name) => server.pilots.get(name).ship;
    game.who = (name) => mode.contestants.get(name);
    game.world = (planet) => mode.places.get(planet).zone.world;
    game.state = (name) => mode.describeState(server.pilots.get(name));
    game.told = (name, event) => told.get(name).filter((entry) => entry[0] === WORLD_EVENT.MODE && entry[1] === event).map((entry) => entry[2]);
    game.heard = (name) => told.get(name);
    /** The next event is this one, and its warning sounds now. */
    game.call = (kind) => {
        mode.events.bag = [kind];
        mode.events.left = 1;
        mode.events.nextAt = mode.clock.time;
        game.run(0.1);
    };
    return game;
}

test('a room with events has its one event in the middle of the match, the same for every side; a room without has none', () => {
    const game = arrange({ ann: [DAWN, PLANETS[4]], bo: [UMBRA, PLANETS[4]] });
    const { events } = game.mode;
    assert.deepEqual([events.enabled, events.left], [true, 1]);
    const due = events.nextAt;
    assert.ok(due >= TIMING.at[0] * game.mode.pace.timeScale && due <= TIMING.at[1] * game.mode.pace.timeScale, `due at ${due} s`);
    game.server.time = due - 2;
    game.run(1);
    assert.deepEqual(game.state('ann').events, QUIET, 'nothing until then');
    game.run(2);
    const { flare, drop, meteors } = game.state('ann').events;
    assert.ok(flare || drop || meteors, 'the event is on its way');
    assert.deepEqual(game.state('bo').events, game.state('ann').events, 'the same for both sides');
    const warnings = () => ['ann', 'bo'].map((name) => Object.keys(KIND_OF).reduce((heard, warning) => heard + game.told(name, warning).length, 0));
    assert.deepEqual(warnings(), [1, 1]);
    // And that was it: the rest of the match has none.
    game.run(TIMING.interval[1] + DROP.warning + DROP.seconds + 60);
    assert.deepEqual(game.state('ann').events, QUIET);
    assert.deepEqual(warnings(), [1, 1]);
    assert.deepEqual([events.left, events.nextAt], [0, Infinity]);

    const quiet = createTestServer(['ann', 'bo']);
    assert.equal(quiet.mode.events.enabled, false);
    quiet.run(60);
    assert.deepEqual([quiet.mode.events.left, quiet.mode.events.nextAt], [0, Infinity]);
    assert.deepEqual(quiet.mode.describeState(quiet.server.pilots.get('ann')).events, QUIET);
});

test('a solar flare: every device is warned, then every shield recharges slowly and nothing far off is locked', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD], cy: [UMBRA, SECOND] });
    const [ann, bo] = [game.ship('ann'), game.ship('bo')];
    const world = game.world(THIRD);
    bo.position.copy(ann.position).add(new Vector3(0, 0, -(FLARE.sensorRange + 600)));
    const recharge = (ship) => {
        ship.shield = ship.maxShield * 0.2;
        ship.shieldCooldown = 0;
        const before = ship.shield;
        game.run(1);
        return ship.shield - before;
    };
    const usual = recharge(ann);
    assert.ok(usual > 0);
    world.setPlayerTarget(bo, ann);
    assert.equal(ann.target ?? world.targetOf?.(ann), bo, 'locked from afar before the flare');

    game.call(MATCH_EVENT.FLARE);
    for (const name of ['ann', 'bo', 'cy']) assert.deepEqual(game.told(name, BR_EVENT.FLARE_WARNING), [{ seconds: FLARE.warning }], `${name} is warned, wherever they are`);
    assert.deepEqual(game.state('cy').events.flare, { in: FLARE.warning, left: FLARE.seconds });
    assert.equal(world.flare.shieldRegen, 1, 'the alarm changes nothing yet');
    assert.ok(getLockCandidates(world, ann).includes(bo));

    game.run(FLARE.warning + 0.2);
    for (const name of ['ann', 'bo', 'cy']) assert.deepEqual(game.told(name, BR_EVENT.FLARE_START), [{ seconds: FLARE.seconds }]);
    for (const planet of PLANETS) assert.deepEqual([game.world(planet).flare.shieldRegen, game.world(planet).flare.sensorRange], [FLARE.shieldRegen, FLARE.sensorRange], `${planet} is in it`);
    assert.equal(game.state('ann').events.flare.in, 0);
    const slowed = recharge(ann);
    assert.ok(Math.abs(slowed - usual * FLARE.shieldRegen) < usual * 0.02, `${slowed} against ${usual}`);
    // Sight: the far ship cannot be locked, and the lock that was held is lost; a near one can.
    assert.equal(getLockCandidates(world, ann).includes(bo), false);
    assert.notEqual(ann.target ?? world.targetOf?.(ann), bo);
    bo.position.copy(ann.position).add(new Vector3(0, 0, -(FLARE.sensorRange - 300)));
    assert.ok(getLockCandidates(world, ann).includes(bo));

    game.run(FLARE.seconds);
    for (const name of ['ann', 'bo', 'cy']) assert.equal(game.told(name, BR_EVENT.FLARE_END).length, 1);
    for (const planet of PLANETS) assert.deepEqual([game.world(planet).flare.shieldRegen, game.world(planet).flare.sensorRange], [1, Infinity]);
    assert.equal(game.state('ann').events.flare, null);
    bo.position.copy(ann.position).add(new Vector3(0, 0, -(FLARE.sensorRange + 600)));
    assert.ok(getLockCandidates(world, ann).includes(bo), 'sight is back');
    const after = recharge(ann);
    assert.ok(Math.abs(after - usual) < usual * 0.02);
});

test('a supply pod drops at the planet between the sides, and never at one about to fall in', () => {
    const game = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, PLANETS[4]] });
    // (The innermost planet is the first to go: by now it is close to its fall, but the middle one is not.)
    game.call(MATCH_EVENT.DROP);
    const [warning] = game.told('ann', BR_EVENT.DROP_WARNING);
    assert.equal(warning.planet, PLANETS[2], 'two jumps for each');
    assert.deepEqual(game.told('bo', BR_EVENT.DROP_WARNING), [warning]);
    assert.ok(DROP.cargo.includes(warning.item));
    const { drop } = game.state('bo').events;
    assert.deepEqual([drop.planet, drop.item, drop.in, drop.left], [PLANETS[2], warning.item, DROP.warning, DROP.seconds]);
    // High over the far end of the approach lane: out of the garrison's way, and not inside a rock.
    const place = game.mode.places.get(PLANETS[2]);
    const point = new Vector3().fromArray(drop.at);
    assert.ok(point.distanceTo(place.station.mouth) > 2000);
    for (const rock of place.zone.world.obstacles) assert.ok(rock.position.distanceTo(point) > rock.radius, 'not in a rock');

    // A planet that falls in before the pod has had its time is not chosen, however fair it is.
    const late = arrange({ ann: [DAWN, INNERMOST], bo: [UMBRA, INNERMOST] });
    late.server.time = late.mode.clock.schedule[0].startsAt - DROP.warning - DROP.safeFor + 2;
    late.run(0.1);
    late.call(MATCH_EVENT.DROP);
    assert.equal(late.told('ann', BR_EVENT.DROP_WARNING)[0].planet, SECOND, 'the nearest that will stand');
});

test('the first pilot to reach the pod has what is in it, and points; everybody hears who', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD], cy: [UMBRA, SECOND] });
    game.call(MATCH_EVENT.DROP);
    const { drop } = game.mode.events;
    assert.equal(drop.planet, THIRD, 'where both sides are');
    const point = new Vector3().fromArray(drop.at);
    const [ann, bo] = [game.ship('ann'), game.ship('bo')];
    // Waiting on the mark does not take it before it is there.
    ann.position.copy(point);
    bo.position.copy(point).add(new Vector3(DROP.range * 3, 0, 0));
    game.run(DROP.warning - 1);
    assert.deepEqual(game.told('ann', BR_EVENT.DROP_TAKEN), []);
    assert.equal(game.who('ann').inventory.counts[drop.item], 0);
    const score = game.who('ann').score;

    game.run(1.5);
    assert.equal(game.told('ann', BR_EVENT.DROP_LANDED).length, 1);
    const taken = { planet: THIRD, item: drop.item, faction: DAWN, name: game.who('ann').pilot.name, picked: false };
    assert.deepEqual(game.told('ann', BR_EVENT.DROP_TAKEN), [{ ...taken, you: true }]);
    assert.deepEqual(game.told('bo', BR_EVENT.DROP_TAKEN), [{ ...taken, you: false }]);
    assert.deepEqual(game.told('cy', BR_EVENT.DROP_TAKEN), [{ ...taken, you: false }], 'at another planet too');
    assert.equal(game.who('ann').inventory.counts[drop.item], 1);
    assert.equal(game.who('ann').score, score + DROP.score);
    assert.ok(game.heard('ann').some((entry) => entry[0] === WORLD_EVENT.SCORE && entry[1] === DROP.score && entry[2] === 'supplyPod'));
    assert.equal(game.state('bo').events.drop, null, 'the pod is gone');
    assert.equal(game.mode.events.drop, null);
    // Bo flies through the spot: there is nothing left to take.
    bo.position.copy(point);
    game.run(1);
    assert.equal(game.who('bo').inventory.counts[drop.item], 0);
    assert.deepEqual([game.mode.events.left, game.mode.events.nextAt], [0, Infinity], 'the match has had its event');
});

test('of two pilots at the pod the nearer has it; one who can carry no more of the piece chooses one instead', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call(MATCH_EVENT.DROP);
    const { drop } = game.mode.events;
    const point = new Vector3().fromArray(drop.at);
    const seat = game.who('bo');
    seat.inventory.counts[drop.item] = seat.inventory.stack;
    const picks = seat.inventory.picks;
    game.ship('ann').position.copy(point).add(new Vector3(DROP.range * 0.8, 0, 0));
    game.ship('bo').position.copy(point).add(new Vector3(-DROP.range * 0.3, 0, 0));
    game.run(DROP.warning + 0.5);

    assert.deepEqual(game.told('ann', BR_EVENT.DROP_TAKEN).map((data) => [data.faction, data.you, data.picked]), [[UMBRA, false, true]]);
    assert.equal(seat.inventory.counts[drop.item], seat.inventory.stack);
    assert.equal(seat.inventory.picks, picks + 1);
    assert.equal(game.state('bo').you.picks, picks + 1);
});

test('a pod nobody comes for leaves; one at a planet that is swallowed goes with it', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call(MATCH_EVENT.DROP);
    game.run(DROP.warning + DROP.seconds - 1);
    assert.equal(game.state('ann').events.drop.in, 0);
    assert.deepEqual(game.told('ann', BR_EVENT.DROP_LOST), []);
    game.run(1.5);
    assert.deepEqual(game.told('ann', BR_EVENT.DROP_LOST), [{ planet: THIRD, reason: DROP_END.EXPIRED }]);
    assert.equal(game.state('ann').events.drop, null);

    // (A pod is not sent to a planet about to fall in - but a timetable from another host may say one is there.)
    const doomed = arrange({ ann: [DAWN, PLANETS[3]], bo: [UMBRA, PLANETS[3]] });
    const gone = doomed.mode.clock.schedule[0].goneAt;
    doomed.server.time = gone - 3;
    doomed.run(0.1);
    doomed.mode.events.nextAt = Infinity;
    doomed.mode.events.drop = { planet: INNERMOST, item: EQUIPMENT.NANO_COATING, at: [0, 0, 0], landsAt: gone - 20, leavesAt: gone + 50, landed: true };
    doomed.run(2);
    assert.deepEqual(doomed.told('bo', BR_EVENT.DROP_LOST), []);
    doomed.run(2);
    assert.equal(doomed.mode.places.get(INNERMOST).status, PLANET_STATUS.SWALLOWED);
    assert.deepEqual(doomed.told('bo', BR_EVENT.DROP_LOST), [{ planet: INNERMOST, reason: DROP_END.SWALLOWED }]);
    assert.equal(doomed.mode.events.drop, null);
});

test('events go on when the host changes: a flare stays on, a pod stays where it is, and nothing is announced twice', () => {
    const resume = (game) => {
        const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
        const server = new MatchServer({ info: game.info, mode: gameModeOf(game.info).createRules(game.info), hostPlayerId: 'bo', checkpoint, term: 1, now: () => 0 });
        server.start();
        return server;
    };
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call(MATCH_EVENT.FLARE);
    game.run(FLARE.warning + 3);
    const next = resume(game);
    assert.equal(next.mode.events.flareOn, true);
    assert.deepEqual(next.mode.events.flare, game.mode.events.flare);
    next.update(1 / 30);
    assert.deepEqual([...next.zones.values()].map((zone) => zone.world.flare.shieldRegen), PLANETS.map(() => FLARE.shieldRegen));
    assert.equal(next.mode.events.nextAt, game.mode.events.nextAt);

    const pods = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    pods.call(MATCH_EVENT.DROP);
    pods.run(DROP.warning + 2);
    const after = resume(pods);
    assert.deepEqual(after.mode.events.drop, pods.mode.events.drop);
    assert.deepEqual(after.mode.describeState(after.pilots.get('ann')).events, pods.state('ann').events);
});

// ---- What a device is told, and shows -----------------------------------------------------------

test('the match state carries the events, and a device takes no rubbish for them', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call(MATCH_EVENT.DROP);
    const raw = JSON.parse(JSON.stringify(game.state('ann')));
    const clean = sanitizeBattleRoyaleState(raw);
    assert.deepEqual(clean.events, raw.events);

    const bent = (events) => sanitizeBattleRoyaleState({ ...raw, events })?.events;
    assert.deepEqual(bent(undefined), QUIET, 'an older host says nothing of them');
    assert.deepEqual(bent({ flare: { in: 'now', left: 3 }, drop: { ...raw.events.drop, planet: 'nowhere' } }), QUIET);
    assert.equal(bent({ drop: { ...raw.events.drop, item: 'a bomb' } }).drop, null);
    assert.equal(bent({ drop: { ...raw.events.drop, at: [0, 1] } }).drop, null);
    assert.deepEqual(bent({ flare: { in: 3, left: 15 } }).flare, { in: 3, left: 15 });
});

test('a HUD is given its lines: a flare for everybody, a pod on its way for everybody, a pod that is there for those at its planet', () => {
    const t = (key, params) => `${key}${params ? JSON.stringify(params) : ''}`;
    const drop = { planet: THIRD, item: EQUIPMENT.NANO_COATING, at: [0, 0, 0], in: 12, left: 75 };
    assert.deepEqual(eventAlerts(t, { events: { flare: null, drop: null } }, THIRD), []);
    assert.deepEqual(eventAlerts(t, {}, THIRD), [], 'a state without events');
    assert.deepEqual(eventAlerts(t, { events: { flare: { in: 5, left: 15 }, drop: null } }, THIRD), [{ tone: EVENT_TONE.FLARE, text: 'mp.flare.alert.coming{"seconds":5}' }]);
    assert.deepEqual(eventAlerts(t, { events: { flare: { in: 0, left: 9 }, drop: null } }, null), [{ tone: EVENT_TONE.FLARE, text: 'mp.flare.alert.on{"seconds":9}' }]);
    assert.deepEqual(eventAlerts(t, { events: { flare: null, drop } }, SECOND), [{ tone: EVENT_TONE.SUPPLY, text: `mp.drop.alert.coming{"planet":"mp.planet.${THIRD}","seconds":12}` }]);
    assert.deepEqual(eventAlerts(t, { events: { flare: null, drop: { ...drop, in: 0, left: 40 } } }, THIRD), [{ tone: EVENT_TONE.SUPPLY, text: 'mp.drop.alert.here{"seconds":40}' }]);
    assert.deepEqual(eventAlerts(t, { events: { flare: null, drop: { ...drop, in: 0, left: 40 } } }, SECOND), [], 'elsewhere it is on the map');
    assert.equal(dropMapText(t, drop), 'mp.drop.map.coming{"item":"mp.equipment.nanoCoating.short","seconds":12}');
    assert.equal(dropMapText(t, { ...drop, in: 0, left: 40 }), 'mp.drop.map.here{"item":"mp.equipment.nanoCoating.short","seconds":40}');
});

/** A whole match with events, two devices, nothing computer-flown about, both pilots at one planet on different sides. */
function devices() {
    const match = createTestMatch(['host', 'ann'], { start: { settings: { events: 'on' } } });
    match.run(0.5);
    const mode = match.server.mode;
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) if (!ship.isPlayer && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
    }
    const [hostSeat, annSeat] = ['host', 'ann'].map((id) => mode.contestants.get(id));
    const place = mode.placeOf(annSeat);
    hostSeat.pilot.zone.world.removeShip(hostSeat.pilot.ship);
    hostSeat.faction = annSeat.faction === DAWN ? UMBRA : DAWN;
    mode.launch(hostSeat, place, { warpIn: false });
    mode.sidesAtStart = new Set([DAWN, UMBRA]);
    const [ann] = match.clients;
    const toasts = [];
    const cues = [];
    const showToast = ann.session.showToast.bind(ann.session);
    ann.session.showToast = (key, params) => { toasts.push(key); showToast(key, params); };
    const playCue = ann.session.playCue.bind(ann.session);
    ann.session.playCue = (cue) => { cues.push(cue); playCue(cue); };
    match.run(0.5);
    const call = (kind) => {
        mode.events.bag = [kind];
        mode.events.left = 1;
        mode.events.nextAt = mode.clock.time;
        match.run(0.5);
    };
    return { match, mode, ann, place, annSeat, hostSeat, toasts, cues, call };
}

test('on a device: the flare is announced, glares, shortens what the HUD may show, and passes', () => {
    const { match, ann, toasts, cues, call } = devices();
    assert.deepEqual([ann.world.flare.sensorRange, ann.world.flare.glare], [Infinity, 0]);
    call(MATCH_EVENT.FLARE);
    assert.deepEqual(toasts, ['mp.flare.warning']);
    assert.deepEqual(cues, ['alarm']);
    assert.ok(ann.ui.match.events.flare.in > 0);
    assert.equal(ann.world.flare.sensorRange, Infinity, 'sight is whole until it is here');
    assert.ok(ann.world.flare.glare > 0 && ann.world.flare.glare < 0.5, 'a first glow');

    match.run(FLARE.warning + 1);
    assert.deepEqual(toasts, ['mp.flare.warning', 'mp.flare.start']);
    assert.deepEqual(cues, ['alarm', 'flare']);
    assert.equal(ann.ui.match.events.flare.in, 0);
    assert.equal(ann.world.flare.sensorRange, FLARE.sensorRange);
    assert.ok(ann.world.flare.glare > 0.8);
    assert.equal(match.host.world.flare.sensorRange, FLARE.sensorRange, "on the host's own screen too");

    match.run(FLARE.seconds + 3);
    assert.deepEqual(toasts, ['mp.flare.warning', 'mp.flare.start', 'mp.flare.end']);
    assert.equal(ann.ui.match.events.flare, null);
    assert.deepEqual([ann.world.flare.sensorRange, ann.world.flare.glare], [Infinity, 0]);
});

test('on a device: the pod is marked where it will drop, shown when it is there, and the marker goes back to the dock when it is taken', () => {
    const { match, mode, ann, place, annSeat, toasts, cues, call } = devices();
    assert.equal(ann.session.waypoint?.labelKey, 'mp.waypoint.dock');
    call(MATCH_EVENT.DROP);
    const { drop } = mode.events;
    assert.equal(drop.planet, place.planet.id, 'where both pilots are');
    assert.deepEqual(toasts, ['mp.drop.warning']);
    const point = new Vector3().fromArray(drop.at);
    assert.equal(ann.session.waypoint.labelKey, 'mp.waypoint.podComing');
    assert.ok(ann.session.waypoint.position.distanceTo(point) < 1, 'the mark is where the host says');
    assert.ok(ann.world.supplyPod && !ann.world.supplyPod.landed);
    assert.ok(ann.world.supplyPod.position.distanceTo(point) < 1);

    match.run(DROP.warning);
    assert.deepEqual(toasts, ['mp.drop.warning', 'mp.drop.landedHere']);
    assert.equal(ann.session.waypoint.labelKey, 'mp.waypoint.pod');
    assert.equal(ann.world.supplyPod.landed, true);
    assert.equal(ann.ui.match.events.drop.in, 0);

    const before = annSeat.inventory.counts[drop.item];
    annSeat.pilot.ship.position.copy(point);
    match.run(0.6);
    assert.equal(annSeat.inventory.counts[drop.item], before + 1);
    assert.deepEqual(toasts.slice(2), ['mp.drop.takenYou']);
    assert.ok(cues.includes('supply'));
    assert.equal(ann.world.supplyPod, null);
    assert.equal(ann.session.waypoint?.labelKey, 'mp.waypoint.dock', 'back to the dock');
    assert.equal(ann.ui.match.you.equipment[drop.item], before + 1);
});

// ---- Computer-flown players ------------------------------------------------------------------

test('a bot at the planet goes for the pod and takes it', () => {
    const game = createTestServer(['ann'], { start: { settings: { events: 'on', bots: 'fill' } } });
    const { mode } = game;
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) if (!ship.isPlayer && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
    }
    game.run(1);
    mode.events.bag = [MATCH_EVENT.DROP];
    mode.events.left = 1;
    mode.events.nextAt = mode.clock.time;
    game.run(0.2);
    const { drop } = mode.events;
    const here = [...mode.contestants.values()].filter((contestant) => contestant.pilot.bot && mode.placeOf(contestant)?.planet.id === drop.planet);
    assert.ok(here.length > 0, 'the pod drops where pilots are');
    const took = [];
    for (const contestant of mode.contestants.values()) {
        const tell = contestant.pilot.tell.bind(contestant.pilot);
        contestant.pilot.tell = (...entry) => { if (entry[1] === BR_EVENT.DROP_TAKEN && entry[2].you) took.push(contestant); tell(...entry); };
    }
    game.run(DROP.warning + 45);
    assert.equal(took.length, 1, 'somebody got there');
    assert.ok(took[0].pilot.bot);
    assert.equal(mode.events.drop, null);
});
