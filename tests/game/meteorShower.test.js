import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { CONQUEST } from '../../src/game/config/conquest.js';
import { FACTION, METEORS } from '../../src/game/config/gameConfig.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import { createObstacle } from '../../src/game/core/systems/obstacles.js';
import { MAX_METEORS, MeteorShower, meteorDamage } from '../../src/game/core/systems/meteors.js';
import { BR_EVENT } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { EVENT_TONE, eventAlerts, meteorMapText, sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../../src/game/modes/battleRoyale/collapse.js';
import { EventDirector, MATCH_EVENT } from '../../src/game/modes/battleRoyale/events.js';
import { CONQUEST_MODE } from '../../src/game/modes/conquest/ConquestMode.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { FEED_TYPE, KILL_CAUSE } from '../../src/game/net/match/feed.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { feedText } from '../../src/game/ui/feedText.js';
import { TAPE } from '../../src/game/net/match/FlightTape.js';
import { arenaRules, createTestMatch, createTestServer, plainHolds, serverShipOf } from './support/matchHarness.js';

/**
 * The meteor shower (core/systems/meteors.js; the third of a match's events,
 * modes/battleRoyale/events.js): the rocks by themselves, what they break on in a bare world,
 * the rules that bring a shower to a planet, and what a device is told and shows.
 */

const { DAWN, UMBRA } = FACTION;
const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const [, SECOND, THIRD] = PLANETS;
const TIMING = BATTLE_ROYALE.events;
const SHOWER = TIMING.meteors;
const STEP = 1 / 60;

/** The first rock of `shower` that comes into being later than half a second after `age`. */
function rockDueAfter(shower, age) {
    for (let index = 0; index < shower.count; index++) {
        if (shower.spawn[index] > age + 0.5) return index;
    }
    throw new Error('no rock is still to come');
}

/** Where rock `index` will be `seconds` after it comes into being. */
function onPathOf(shower, index, seconds) {
    const at = index * 3;
    return new Vector3(
        shower.origin[at] + shower.velocity[at] * seconds, shower.origin[at + 1] + shower.velocity[at + 1] * seconds, shower.origin[at + 2] + shower.velocity[at + 2] * seconds,
    );
}

/** A bare world with a shower in its sky, as a multiplayer place has it (a `versus` difficulty). */
function sky(seed = 11) {
    const world = new World({ seed: 3 });
    world.difficulty = BATTLE_ROYALE.difficulty;
    const shower = world.beginMeteors(seed, [0, 0, 0]);
    const impacts = [];
    const hits = [];
    world.events.on(GAME_EVENTS.METEOR_IMPACT, (impact) => impacts.push(impact));
    world.events.on(GAME_EVENTS.HIT, (hit) => hits.push(hit));
    const run = (seconds) => {
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) world.update(STEP);
    };
    return { world, shower, impacts, hits, run };
}

/** Puts `ship` dead in the way of rock `index`, `ahead` seconds of the rock's flight from where it starts; every other rock is taken out of the sky. */
function inTheWayOf(shower, index, ship, ahead = 6) {
    ship.position.copy(onPathOf(shower, index, ahead));
    ship.velocity.set(0, 0, 0);
    ship.speed = 0;
    ship.throttle = 0;
    for (let other = 0; other < shower.count; other++) if (other !== index) shower.gone[other] = 1;
    return shower.spawn[index] + ahead;
}

// ---- The rocks ---------------------------------------------------------------------------------

test('a shower is the same rocks on every device, and other rocks from another seed', () => {
    const [one, two] = [new MeteorShower({ seed: 77, centre: [10, 20, 30] }), new MeteorShower({ seed: 77, centre: new Vector3(10, 20, 30) })];
    assert.equal(one.count, METEORS.count);
    for (const field of ['spawn', 'until', 'radius', 'speed', 'tumble', 'origin', 'velocity']) assert.deepEqual(one[field], two[field], field);
    assert.deepEqual(one.direction.toArray(), two.direction.toArray());
    const other = new MeteorShower({ seed: 78, centre: [10, 20, 30] });
    assert.notDeepEqual(other.origin, one.origin);
    assert.ok(other.direction.distanceTo(one.direction) > 0.01);
});

test('hundreds of rocks of every size, all the same way, each fast and on a straight line', () => {
    for (const seed of [1, 2, 3]) {
        const shower = new MeteorShower({ seed, centre: [0, 0, 0] });
        assert.ok(shower.count >= 500, 'a great many');
        assert.ok(Math.abs(shower.direction.length() - 1) < 1e-9);
        assert.ok(Math.abs(Math.asin(shower.direction.y)) <= METEORS.elevation + 1e-9, 'never steeply from above or below');
        const sizes = [...shower.radius].sort((a, b) => a - b);
        assert.ok(sizes[0] >= METEORS.radius[0] && sizes.at(-1) <= METEORS.radius[1]);
        assert.ok(sizes[Math.floor(sizes.length / 2)] < (METEORS.radius[0] + METEORS.radius[1]) / 3, 'most are small');
        assert.ok(sizes.at(-1) > METEORS.radius[1] * 0.85, 'a few are great');
        const heading = new Vector3();
        for (let index = 0; index < shower.count; index++) {
            const speed = shower.velocityOf(index, heading).length();
            assert.ok(speed >= METEORS.speed[0] - 1e-6 && speed <= METEORS.speed[1] + 1e-6);
            assert.ok(Math.abs(speed - shower.speed[index]) < 1e-6);
            assert.ok(heading.normalize().angleTo(shower.direction) <= METEORS.spread * Math.SQRT2 + 1e-6, 'its own heading is the stream\'s, near enough');
            if (index > 0) assert.ok(shower.spawn[index] >= shower.spawn[index - 1], 'in the order they come');
        }
        // Fast - but far faster than no fighter, and seen for many seconds before it is there.
        assert.ok(METEORS.speed[0] > 215 && METEORS.speed[1] < 215 * 3);
        assert.ok(METEORS.approach / METEORS.speed[1] >= 10, 'a rock is in the sky ten seconds before it reaches the middle');
    }
});

test('the rocks are in the sky from the alarm, cross the middle from the warning\'s end on, and are through when the timing says', () => {
    const shower = new MeteorShower({ seed: 5, centre: [100, 200, 300] });
    assert.ok(shower.spawn[0] >= 0, 'none before the alarm');
    assert.ok(shower.spawn[0] < 5, 'and the first soon after it: they are seen coming');
    const point = new Vector3();
    let first = Infinity;
    let last = -Infinity;
    let near = 0;
    for (let index = 0; index < shower.count; index++) {
        // When it crosses the plane through the middle, and how far from the axis.
        const crossesAt = shower.spawn[index] + METEORS.approach / shower.speed[index];
        first = Math.min(first, crossesAt);
        last = Math.max(last, crossesAt);
        shower.advance(crossesAt);
        const off = shower.distanceFromAxis(shower.positionOf(index, point));
        assert.ok(off <= METEORS.corridor + 1e-6, `rock ${index} is ${off} m from the axis`);
        if (off <= METEORS.corridor / 2) near += 1;
    }
    assert.ok(first >= METEORS.warning && first < METEORS.warning + 1);
    assert.ok(last <= METEORS.warning + METEORS.seconds + 1e-6);
    assert.ok(Math.abs(near / shower.count - 0.4) < 0.06, 'a little thicker in the middle: two in five of them on a quarter of the room');
    // Wide, and loose: the whole of a station's ring is under it, and a fighter has room between the rocks.
    assert.ok(METEORS.corridor >= 2000);
    assert.ok(METEORS.count / (Math.PI * METEORS.corridor ** 2) < 1e-4, 'fewer than one rock to a hundred metres square of the stream, over the whole shower');
    assert.ok(shower.duration <= SHOWER.warning + SHOWER.seconds, 'the all-clear is not given before the last rock is gone');
    assert.ok(SHOWER.warning + SHOWER.seconds - shower.duration < 3);
    assert.equal(SHOWER.warning, METEORS.warning);
});

test('which rocks are in flight follows the shower\'s age, forwards and back', () => {
    const shower = new MeteorShower({ seed: 5, centre: [0, 0, 0] });
    assert.equal(shower.flying, 0);
    shower.advance(METEORS.warning + METEORS.seconds / 2);
    const midway = shower.flying;
    assert.ok(midway > shower.count / 2, 'most of them at once, midway');
    assert.ok(shower.first < shower.next);
    shower.advance(shower.duration + 1);
    assert.equal(shower.flying, 0);
    // (A replay goes back.)
    shower.advance(METEORS.warning + METEORS.seconds / 2);
    assert.equal(shower.flying, midway);
    let index = shower.first;
    while (!shower.isFlying(index)) index += 1;
    assert.equal(shower.strike(index), true);
    assert.equal(shower.strike(index), false, 'a rock breaks once');
    assert.equal(shower.isFlying(index), false);
    assert.equal(shower.flying, midway - 1);
    assert.deepEqual([shower.strike(-1), shower.strike(shower.count), shower.strike(1.5), shower.strike('3')], [false, false, false, false]);
});

test('a shower is described so another device builds the same one, and a device takes no rubbish for one', () => {
    const shower = new MeteorShower({ seed: 4242, centre: [12, -34, 56] });
    shower.startTime = 321.5;
    shower.strike(7);
    shower.strike(300);
    const said = JSON.parse(JSON.stringify(shower.describe()));
    assert.deepEqual(said, { seed: 4242, at: [12, -34, 56], start: 321.5, gone: [7, 300] });
    const built = MeteorShower.fromDescription(said);
    assert.deepEqual(built.origin, shower.origin);
    assert.deepEqual(built.gone, shower.gone);
    assert.equal(built.startTime, 321.5);

    for (const bent of [null, undefined, 'a shower', {}, { ...said, seed: -1 }, { ...said, seed: 1.5 }, { ...said, at: [1, 2] }, { ...said, at: [1, 2, 'x'] }, { ...said, start: null }]) {
        assert.equal(MeteorShower.fromDescription(bent), null, JSON.stringify(bent));
    }
    const odd = MeteorShower.fromDescription({ ...said, gone: [7, 'x', -4, 1e9, 7, 9] });
    assert.deepEqual(odd.describe().gone, [7, 9], 'rocks that are not rocks of it are not gone');
    assert.ok(METEORS.count <= MAX_METEORS);
});

// ---- What a rock breaks on ---------------------------------------------------------------------

test('a rock that meets a fighter takes its shield, then its hull, and is gone; one that passes clear does nothing', () => {
    const { world, shower, impacts, hits, run } = sky();
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann', faction: DAWN });
    const bumps = [];
    world.events.on(GAME_EVENTS.PLAYER_COLLISION, (bump) => bumps.push(bump));
    const index = rockDueAfter(shower, 0);
    const meetsAt = inTheWayOf(shower, index, ship);
    const damage = meteorDamage(shower.radius[index]);
    assert.ok(damage > 0 && damage <= METEORS.damage.most);

    run(meetsAt - 1);
    assert.deepEqual([impacts.length, ship.shield, ship.hull], [0, ship.maxShield, ship.maxHull], 'not yet');
    run(1.5);
    assert.equal(impacts.length, 1);
    const [impact] = impacts;
    assert.deepEqual([impact.index, impact.target, impact.shield, impact.radius], [index, ship, true, shower.radius[index]]);
    assert.ok(impact.position.distanceTo(ship.position) <= ship.boundingRadius + 1e-6, 'where it touched the hull');
    assert.equal(shower.gone[index], 1);
    assert.equal(shower.isFlying(index), false);
    const lost = (ship.maxShield - ship.shield) + (ship.maxHull - ship.hull);
    assert.ok(Math.abs(lost - damage) < 1e-6, `a pilot's ship takes all of it: ${lost} of ${damage}`);
    assert.ok(ship.shield < ship.maxShield, 'the shield first');
    assert.deepEqual(hits.map((hit) => [hit.target, hit.shield]), [[ship, true]]);
    assert.equal(bumps.length, 1, 'and the pilot feels it');
    assert.ok(ship.meteorStruckAt > meetsAt - 0.5 && ship.meteorStruckAt <= world.time, 'the rules can ask when a rock last struck it');

    // The same rock, the ship a hundred metres to the side of its path: nothing.
    const clear = sky();
    const beside = clear.world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann', faction: DAWN });
    inTheWayOf(clear.shower, index, beside);
    const sideways = new Vector3().crossVectors(clear.shower.direction, new Vector3(0, 1, 0)).normalize();
    beside.position.addScaledVector(sideways, shower.radius[index] + beside.boundingRadius + 60);
    clear.run(meetsAt + 2);
    assert.deepEqual([clear.impacts.length, beside.shield, beside.hull], [0, beside.maxShield, beside.maxHull]);
});

test('a bigger rock hits harder, up to a limit; a hit on a bare hull comes off the hull', () => {
    assert.ok(meteorDamage(METEORS.radius[0]) < meteorDamage(20));
    assert.ok(meteorDamage(20) < meteorDamage(METEORS.radius[1]));
    assert.equal(meteorDamage(1000), METEORS.damage.most);
    // The biggest does not end a whole Kestrel by itself; two do.
    assert.ok(METEORS.damage.most < 130 + 120 && METEORS.damage.most * 2 > 130 + 120);

    const { world, shower, impacts, run } = sky();
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann', faction: DAWN });
    ship.shield = 0;
    ship.shieldCooldown = 1000;
    const index = rockDueAfter(shower, 0);
    const meetsAt = inTheWayOf(shower, index, ship);
    run(meetsAt + 0.5);
    assert.deepEqual([impacts.length, impacts[0].shield], [1, false]);
    assert.ok(Math.abs(ship.maxHull - ship.hull - meteorDamage(shower.radius[index])) < 1e-6);
});

test('computer-flown fighters are hit like anybody: by their fleet\'s toughness, and one that is too weak is destroyed by nobody', () => {
    const { world, shower, impacts } = sky();
    const drone = world.spawnShip('drone', { position: [0, 0, 0], faction: UMBRA });
    const destroyed = [];
    world.events.on(GAME_EVENTS.SHIP_DESTROYED, (end) => destroyed.push(end));
    // A big one, for a drone's 39 points of hull.
    let index = -1;
    for (let rock = 0; rock < shower.count && index < 0; rock++) if (shower.radius[rock] > 38 && shower.spawn[rock] > 1) index = rock;
    const meetsAt = inTheWayOf(shower, index, drone);
    // (It flies where its computer takes it: held in the rock's way here.)
    const hold = drone.position.clone();
    for (let elapsed = 0; elapsed < meetsAt + 0.5 && drone.alive; elapsed += STEP) {
        drone.position.copy(hold);
        world.update(STEP);
    }
    assert.equal(impacts.length, 1);
    assert.equal(impacts[0].target, drone);
    assert.equal(drone.alive, false);
    assert.deepEqual(destroyed.map(({ ship, killer }) => [ship, killer]), [[drone, null]]);
});

test('a great hull takes a rock on its shield and on nothing else, where the rock struck it', () => {
    for (const classId of ['harrier', 'corvette', 'penumbra']) {
        const { world, shower, impacts, hits } = sky();
        const hull = world.spawnShip(classId, { position: [0, 0, 0], faction: classId === 'harrier' ? DAWN : UMBRA });
        const index = rockDueAfter(shower, 0);
        const meetsAt = inTheWayOf(shower, index, hull, 8);
        const hold = hull.position.clone();
        const keep = (seconds) => {
            for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) {
                hull.position.copy(hold);
                hull.velocity.set(0, 0, 0);
                world.update(STEP);
            }
        };
        keep(meetsAt + 0.5);
        assert.equal(impacts.length, 1, classId);
        const [impact] = impacts;
        assert.deepEqual([impact.target, impact.shield], [hull, true], classId);
        assert.ok(hull.shield < hull.maxShield, `${classId}: the shield took it`);
        assert.equal(hull.hull, hull.maxHull, `${classId}: the hull did not`);
        // The shield lights where the rock struck: on the side the rock came from, not at the ship's middle.
        const [hit] = hits;
        assert.deepEqual([hit.target, hit.shield], [hull, true]);
        assert.ok(hit.position.distanceTo(impact.position) < 1e-6);
        assert.ok(hit.position.clone().sub(hull.position).dot(shower.direction) < 0, `${classId}: struck on the side facing the stream`);
        assert.ok(hull.distanceToPoint(hit.position) <= shower.radius[index] + 1, `${classId}: on its hull`);

        // With the shield gone a rock still breaks on it - and that is all it does.
        const next = sky();
        const bare = next.world.spawnShip(classId, { position: [0, 0, 0], faction: UMBRA });
        bare.shield = 0;
        bare.shieldCooldown = 1000;
        const again = inTheWayOf(next.shower, index, bare, 8);
        const stay = bare.position.clone();
        for (let elapsed = 0; elapsed < again + 0.5; elapsed += STEP) {
            bare.position.copy(stay);
            bare.velocity.set(0, 0, 0);
            next.world.update(STEP);
        }
        assert.deepEqual([next.impacts.length, next.impacts[0].shield, bare.hull], [1, false, bare.maxHull], `${classId}: bare armour`);
    }
});

test('a station breaks every rock that reaches it and takes no harm; a ship behind it is sheltered', () => {
    const { world, shower, impacts, run } = sky();
    const index = rockDueAfter(shower, 0);
    const station = world.spawnShip('lanternStation', { position: [0, 0, 0], faction: FACTION.NEUTRAL, invulnerable: true, targetable: false });
    // A piece of the station - the biggest of its boxes - stands in the rock's way; a fighter sits further along the same line, behind it.
    const biggest = station.boxes.reduce((best, box) => (box.half.x * box.half.y * box.half.z > best.half.x * best.half.y * best.half.z ? box : best));
    const meetsAt = inTheWayOf(shower, index, station, 8);
    station.position.sub(biggest.centre);
    const ship = world.spawnShip('kestrel', { position: onPathOf(shower, index, 8 + 6000 / shower.speed[index]).toArray(), pilotId: 'ann', faction: DAWN });
    ship.throttle = 0;
    assert.ok(station.distanceToPoint(onPathOf(shower, index, 8)) <= 0, 'the rock is bound for the hull itself');
    run(meetsAt + 14);
    assert.equal(impacts.length, 1);
    assert.equal(impacts[0].target, station);
    assert.ok(station.distanceToPoint(impacts[0].position) <= 1e-3, 'on its skin');
    assert.ok(impacts[0].position.clone().sub(station.position).dot(shower.direction) < 0, 'on the side the rock came from');
    assert.equal(station.hull, station.maxHull);
    assert.deepEqual([ship.shield, ship.hull], [ship.maxShield, ship.maxHull]);
});

test('a rock that meets one of the place\'s own rocks breaks with it', () => {
    const { world, shower, impacts, run } = sky();
    const index = rockDueAfter(shower, 0);
    for (let other = 0; other < shower.count; other++) if (other !== index) shower.gone[other] = 1;
    const small = createObstacle(onPathOf(shower, index, 5), 12, 0.3, null, 0);
    world.obstacles.push(small);
    const lost = [];
    world.events.on(GAME_EVENTS.OBSTACLE_DESTROYED, ({ obstacle }) => lost.push(obstacle));
    run(shower.spawn[index] + 5.5);
    assert.equal(impacts.length, 1);
    assert.deepEqual([impacts[0].target, impacts[0].index], [null, index]);
    assert.ok(impacts[0].position.distanceTo(small.position) <= small.radius + shower.radius[index] + 1e-6);
    assert.equal(shower.gone[index], 1);
    assert.deepEqual(lost, [small], 'a rock of twelve metres does not outlast it');
});

test('a rock whose way was barred by something that is gone flies on to what stands behind', () => {
    const { world, shower, impacts, run } = sky();
    const index = rockDueAfter(shower, 0);
    for (let other = 0; other < shower.count; other++) if (other !== index) shower.gone[other] = 1;
    const front = createObstacle(onPathOf(shower, index, 5), 12, 0.3, null, 0);
    const back = createObstacle(onPathOf(shower, index, 8), 12, 0.6, null, 1);
    world.obstacles.push(front, back);
    run(shower.spawn[index] + 2);
    // Somebody shoots the first rock away before the shower's rock is there.
    front.alive = false;
    run(6.5);
    assert.equal(impacts.length, 1);
    assert.ok(impacts[0].position.distanceTo(back.position) <= back.radius + shower.radius[index] + 1e-6);
});

// ---- The timetable -----------------------------------------------------------------------------

test('a shower is warned of, is there when the warning says, and is through when it says', () => {
    const director = new EventDirector({ timing: TIMING, seed: 3 });
    director.bag = [MATCH_EVENT.METEORS];
    director.nextAt = 10;
    const turns = [];
    for (let tick = 0; tick <= 1000; tick++) {
        for (const { name, data } of director.update(tick / 10, () => null, () => ({ planet: THIRD, at: [4, 5, 6] }))) turns.push([tick / 10, name, data]);
        if (tick === 150) {
            assert.deepEqual(director.describe(15), { flare: null, drop: null, meteors: { planet: THIRD, in: SHOWER.warning - 5, left: SHOWER.seconds } });
            const { meteors } = director;
            assert.deepEqual([meteors.planet, meteors.at, meteors.alarmAt, meteors.started], [THIRD, [4, 5, 6], 10, false]);
            assert.ok(Number.isInteger(meteors.seed) && meteors.seed >= 0);
        }
    }
    assert.deepEqual(turns, [
        [10, BR_EVENT.METEOR_WARNING, { planet: THIRD, seconds: SHOWER.warning }],
        [10 + SHOWER.warning, BR_EVENT.METEOR_START, { planet: THIRD, seconds: SHOWER.seconds }],
        [10 + SHOWER.warning + SHOWER.seconds, BR_EVENT.METEOR_END, { planet: THIRD }],
    ]);
    assert.deepEqual([director.meteors, director.left, director.nextAt], [null, 0, Infinity]);

    // With nowhere for one, a flare comes instead.
    const nowhere = new EventDirector({ timing: TIMING, seed: 3 });
    nowhere.bag = [MATCH_EVENT.METEORS];
    nowhere.nextAt = 10;
    assert.equal(nowhere.update(10, () => ({ planet: SECOND, at: [1, 2, 3] }), () => null)[0].name, BR_EVENT.FLARE_WARNING);
});

test('a timetable with a shower goes on from what another device saved, and takes no rubbish', () => {
    const director = new EventDirector({ timing: TIMING, seed: 3 });
    director.bag = [MATCH_EVENT.METEORS];
    director.nextAt = 10;
    director.update(10, () => null, () => ({ planet: THIRD, at: [4, 5, 6] }));
    director.update(10 + SHOWER.warning + 2, () => null, () => null);
    const saved = JSON.parse(JSON.stringify(director.save()));
    const isPlanet = (id) => PLANETS.includes(id);
    const next = new EventDirector({ timing: TIMING, seed: 9 });
    next.restore(saved, 10 + SHOWER.warning + 3, isPlanet);
    assert.deepEqual(next.meteors, director.meteors);
    assert.deepEqual(next.update(10 + SHOWER.warning + 4, () => null, () => null), [], 'what was announced is not announced again');

    const bent = (meteors, time = 20) => {
        const other = new EventDirector({ timing: TIMING, seed: 9 });
        other.restore({ ...saved, meteors }, time, isPlanet);
        return other.meteors;
    };
    assert.equal(bent({ ...saved.meteors, planet: 'nowhere' }), null);
    assert.equal(bent({ ...saved.meteors, seed: 'x' }), null);
    assert.equal(bent({ ...saved.meteors, at: [1, 2] }), null);
    assert.equal(bent({ ...saved.meteors, endsAt: null }), null);
    assert.equal(bent(saved.meteors, saved.meteors.endsAt + 1), null, 'one that is over is over');
    assert.equal(bent(saved.meteors, 12).started, false);
});

// ---- The rules ---------------------------------------------------------------------------------

/** A bare match with events (see matchEvents.test.js): the named players where the test wants them, no computer-flown ships. */
function arrange(seats, { mode: modeId, settings = {} } = {}) {
    const game = createTestServer(Object.keys(seats), { start: { ...(modeId ? { mode: modeId } : {}), settings: { events: 'on', ...settings } } });
    const { server, mode } = game;
    // (The sides are the test's to choose: nobody keeps what the deal gave a pirate.)
    plainHolds(mode);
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
    game.world = (planet) => mode.places.get(planet).zone.world;
    game.state = (name) => mode.describeState(server.pilots.get(name));
    game.told = (name, event) => told.get(name).filter((entry) => entry[0] === WORLD_EVENT.MODE && entry[1] === event).map((entry) => entry[2]);
    // (What the host puts on every device's message feed: nobody has a device here to hear it.)
    const said = [];
    const announce = server.announce.bind(server);
    server.announce = (type, data, ...audience) => { said.push([type, data]); announce(type, data, ...audience); };
    game.feed = () => said;
    game.call = (kind = MATCH_EVENT.METEORS) => {
        mode.events.bag = [kind];
        mode.events.left = 1;
        mode.events.nextAt = mode.clock.time;
        game.run(0.1);
    };
    return game;
}

test('a shower comes to a planet where a person is flying, across the lane to its station\'s dock; everybody hears of it', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD], cy: [UMBRA, THIRD] });
    game.call();
    const { meteors } = game.mode.events;
    assert.equal(meteors.planet, THIRD);
    for (const name of ['ann', 'bo', 'cy']) {
        assert.deepEqual(game.told(name, BR_EVENT.METEOR_WARNING), [{ planet: THIRD, seconds: SHOWER.warning }]);
        assert.deepEqual(game.state(name).events.meteors, { planet: THIRD, in: SHOWER.warning, left: SHOWER.seconds });
    }
    // The middle of the stretch: about the spot the timing names, in the station's own axes, in whole metres.
    const { station } = game.mode.places.get(THIRD);
    assert.ok(meteors.at.every(Number.isInteger));
    const local = station.ship.worldToLocal(new Vector3().fromArray(meteors.at), new Vector3());
    for (const axis of [0, 1, 2]) assert.ok(Math.abs(local.getComponent(axis) - SHOWER.at[axis]) <= SHOWER.scatter[axis] + 1);

    // Its rocks are in that planet's sky from the alarm, and in no other.
    for (const planet of PLANETS) {
        const shower = game.world(planet).meteors;
        if (planet !== THIRD) assert.equal(shower, null, planet);
        else assert.deepEqual([shower.seed, shower.centre.toArray()], [meteors.seed, meteors.at]);
    }
    const shower = game.world(THIRD).meteors;
    game.run(SHOWER.warning / 2);
    assert.ok(shower.flying > 50, 'seen coming, before they are there');
    assert.ok(Math.abs(shower.age - (game.mode.clock.time - meteors.alarmAt)) < 0.02, 'on the timetable\'s time');
    assert.equal(game.told('ann', BR_EVENT.METEOR_START).length, 0);
    game.run(SHOWER.warning / 2 + 0.2);
    assert.deepEqual(game.told('ann', BR_EVENT.METEOR_START), [{ planet: THIRD, seconds: SHOWER.seconds }]);
    assert.equal(game.state('ann').events.meteors.in, 0);

    game.run(SHOWER.seconds + 0.2);
    assert.deepEqual(game.told('cy', BR_EVENT.METEOR_END), [{ planet: THIRD }]);
    assert.equal(game.world(THIRD).meteors, null);
    assert.equal(game.state('ann').events.meteors, null);
    assert.deepEqual([game.mode.events.left, game.mode.events.nextAt], [0, Infinity]);
});

test('it comes where people are before where only computers fly, and never to a planet about to fall in', () => {
    for (let seed = 1; seed <= 6; seed++) {
        const game = createTestServer(['ann', 'bo'], { start: { seed, settings: { events: 'on', bots: 'fill' } } });
        const { mode } = game;
        const here = new Set(['ann', 'bo'].map((name) => mode.placeOf(mode.contestants.get(name)).planet.id));
        const site = mode.chooseMeteorSite(() => 0.99);
        assert.ok(here.has(site.planet), `seed ${seed}: at ${site.planet}, the people are at ${[...here]}`);
    }
    const game = arrange({ ann: [DAWN, PLANETS[0]], bo: [UMBRA, PLANETS[0]] });
    const { clock } = game.mode;
    // The innermost planet starts to fall in before a shower would be through there.
    clock.schedule[0].startsAt = clock.time + SHOWER.warning + SHOWER.seconds;
    clock.schedule[0].goneAt = clock.schedule[0].startsAt + BATTLE_ROYALE.collapse.collapsing;
    for (let draw = 0; draw < 20; draw++) assert.notEqual(game.mode.chooseMeteorSite(Math.random).planet, PLANETS[0]);
    // With every planet that can fall in about to, the last one - the stargate's - is the only place left for one.
    for (const entry of clock.schedule) entry.startsAt = clock.time + 5;
    for (let draw = 0; draw < 20; draw++) assert.equal(game.mode.chooseMeteorSite(Math.random).planet, PLANETS.at(-1));
    // And a planet whose station is gone has no approach for a stream to cross.
    game.mode.places.get(PLANETS.at(-1)).station.ship.alive = false;
    assert.equal(game.mode.chooseMeteorSite(Math.random), null);
    game.call();
    assert.equal(game.mode.events.meteors, null, 'with nowhere for one');
    assert.ok(game.mode.events.flare, 'a flare comes instead');
});

test('a pilot in the stream is hit, and one shot down by a rock is in the feed as broken by a meteor, nobody\'s kill', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call();
    const world = game.world(THIRD);
    const shower = world.meteors;
    const ann = game.ship('ann');
    const index = rockDueAfter(shower, shower.age);
    const meetsAt = inTheWayOf(shower, index, ann);
    ann.shield = 0;
    ann.shieldCooldown = 1000;
    ann.hull = 5;
    const hold = ann.position.clone();
    while (shower.age < meetsAt + 0.5 && ann.alive) {
        ann.position.copy(hold);
        game.run(STEP);
    }
    assert.equal(ann.alive, false);
    const who = game.mode.contestants.get('ann');
    assert.deepEqual([who.alive, who.deaths], [false, 1]);
    assert.deepEqual([game.mode.contestants.get('bo').kills, game.mode.contestants.get('bo').score], [0, 0], 'nobody is paid for it');
    const [[type, kill]] = game.feed();
    assert.equal(type, FEED_TYPE.KILL);
    assert.deepEqual([kill.killer, kill.cause, kill.victim.id], [null, KILL_CAUSE.METEOR, 'ann']);
    const t = (key) => key;
    assert.ok(feedText(t, { type, ...kill }).includes('mp.feed.cause.meteor'));
});

test('a shower at a planet that starts to fall in is over there and then', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call();
    game.run(SHOWER.warning + 3);
    assert.ok(game.world(THIRD).meteors);
    const { clock } = game.mode;
    const orbit = PLANETS.indexOf(THIRD);
    clock.schedule[orbit].startsAt = clock.time + 0.5;
    clock.schedule[orbit].goneAt = clock.time + 60;
    game.run(1);
    assert.equal(game.mode.places.get(THIRD).status, PLANET_STATUS.COLLAPSING);
    assert.equal(game.mode.events.meteors, null);
    assert.equal(game.world(THIRD).meteors, null);
    assert.deepEqual(game.told('ann', BR_EVENT.METEOR_END), [{ planet: THIRD }]);
    assert.equal(game.state('ann').events.meteors, null);
});

test('a shower goes on when the host changes: the same rocks, the broken ones still gone, nothing announced twice', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call();
    game.run(SHOWER.warning + 4);
    const before = game.world(THIRD).meteors;
    const index = before.first + 5;
    before.strike(index);
    const gone = before.describe().gone;
    assert.ok(gone.includes(index));

    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    assert.deepEqual(checkpoint.mode.meteorsGone, gone);
    const server = new MatchServer({ info: game.info, mode: gameModeOf(game.info).createRules(game.info), hostPlayerId: 'bo', checkpoint, term: 1, now: () => 0 });
    server.start();
    assert.deepEqual(server.mode.events.meteors, game.mode.events.meteors);
    // (The first step puts the shower back in its planet's sky; the second flies it.)
    server.update(1 / 30);
    server.update(1 / 30);
    const after = server.zones.get(THIRD).world.meteors;
    assert.deepEqual([after.seed, after.centre.toArray()], [before.seed, before.centre.toArray()]);
    assert.deepEqual(after.describe().gone.filter((rock) => gone.includes(rock)), gone, 'what had broken is still gone');
    assert.ok(Math.abs(after.age - (before.age + 2 / 30)) < 0.05, `and the rocks are where they were: ${after.age} after ${before.age}`);
    assert.deepEqual(after.origin, before.origin);
    for (const other of PLANETS) if (other !== THIRD) assert.equal(server.zones.get(other).world.meteors, null);
});

test('conquest has the shower too, by the same timing', () => {
    assert.deepEqual(CONQUEST.events.meteors, TIMING.meteors);
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] }, { mode: CONQUEST_MODE });
    game.call();
    assert.equal(game.mode.events.meteors.planet, THIRD);
    assert.ok(game.world(THIRD).meteors);
    assert.deepEqual(game.told('bo', BR_EVENT.METEOR_WARNING), [{ planet: THIRD, seconds: SHOWER.warning }]);
    game.run(SHOWER.warning + SHOWER.seconds + 0.3);
    assert.equal(game.world(THIRD).meteors, null);
    assert.equal(game.told('bo', BR_EVENT.METEOR_END).length, 1);
});

// ---- What a device is told, and shows ----------------------------------------------------------

test('the match state carries the shower, and a device takes no rubbish for it', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    game.call();
    const raw = JSON.parse(JSON.stringify(game.state('ann')));
    assert.deepEqual(sanitizeBattleRoyaleState(raw).events, raw.events);
    const bent = (meteors) => sanitizeBattleRoyaleState({ ...raw, events: { meteors } }).events.meteors;
    assert.equal(bent({ ...raw.events.meteors, planet: 'nowhere' }), null);
    assert.equal(bent({ planet: THIRD, in: 'soon', left: 3 }), null);
    assert.equal(bent('rocks'), null);
    assert.deepEqual(bent({ planet: THIRD, in: 3.7, left: -2, more: 1 }), { planet: THIRD, in: 3, left: 0 });
});

test('a HUD is given its line: where the shower is and for how long, and to get out of its way for a pilot who is there', () => {
    const t = (key, params) => `${key}${params ? JSON.stringify(params) : ''}`;
    const coming = { planet: THIRD, in: 12, left: 44 };
    const on = { planet: THIRD, in: 0, left: 30 };
    const line = (meteors, planet) => eventAlerts(t, { events: { flare: null, drop: null, meteors } }, planet);
    assert.deepEqual(line(coming, THIRD), [{ tone: EVENT_TONE.METEORS, text: `mp.meteors.alert.coming.here{"planet":"mp.planet.${THIRD}","seconds":12}` }]);
    assert.deepEqual(line(coming, SECOND), [{ tone: EVENT_TONE.METEORS, text: `mp.meteors.alert.coming.there{"planet":"mp.planet.${THIRD}","seconds":12}` }]);
    assert.deepEqual(line(on, THIRD), [{ tone: EVENT_TONE.METEORS, text: `mp.meteors.alert.on.here{"planet":"mp.planet.${THIRD}","seconds":30}` }]);
    assert.deepEqual(line(on, null), [{ tone: EVENT_TONE.METEORS, text: `mp.meteors.alert.on.there{"planet":"mp.planet.${THIRD}","seconds":30}` }]);
    assert.deepEqual(line(null, THIRD), []);
    assert.equal(meteorMapText(t, coming), 'mp.meteors.map.coming{"seconds":12}');
    assert.equal(meteorMapText(t, on), 'mp.meteors.map.on{"seconds":30}');
});

/** A whole match with events, two devices, nothing computer-flown about, both pilots at one planet on different sides. */
function devices(options = {}) {
    const match = createTestMatch(['host', 'ann'], { ...options, start: { settings: { events: 'on' } } });
    match.run(0.5);
    const mode = match.server.mode;
    plainHolds(mode);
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
    const call = () => {
        mode.events.bag = [MATCH_EVENT.METEORS];
        mode.events.left = 1;
        mode.events.nextAt = mode.clock.time;
        match.run(0.5);
    };
    return { match, mode, ann, place, annSeat, hostSeat, toasts, cues, call };
}

test('on a device: the alarm, the same rocks in the same places as the host flies, the way they come from marked, and the all-clear', () => {
    const { match, ann, place, toasts, cues, call } = devices();
    call();
    assert.deepEqual(toasts.filter((key) => key.startsWith('mp.meteors')), ['mp.meteors.warning.here']);
    assert.ok(cues.includes('alarm'));
    const hosted = place.zone.world.meteors;
    for (const device of match.devices) {
        const shown = device.world.meteors;
        assert.ok(shown, device.id);
        assert.deepEqual([shown.seed, shown.centre.toArray(), shown.startTime], [hosted.seed, hosted.centre.toArray(), hosted.startTime], device.id);
        assert.deepEqual(shown.origin, hosted.origin, device.id);
    }
    // Where the device draws a rock is where the host has it, to within what the rock flies in the moment the pictures differ by.
    match.run(SHOWER.warning / 2);
    const [mine, theirs] = [new Vector3(), new Vector3()];
    const shown = ann.world.meteors;
    const index = shown.first + 10;
    assert.ok(shown.isFlying(index) && hosted.isFlying(index));
    assert.ok(shown.positionOf(index, mine).distanceTo(hosted.positionOf(index, theirs)) < METEORS.speed[1] * 0.1);
    assert.ok(Math.abs(shown.age - hosted.age) < 0.1);

    // The marker: up the stream, where the rocks come from.
    const { waypoint } = ann.session;
    assert.deepEqual([waypoint.kind, waypoint.labelKey], ['meteors', 'mp.waypoint.meteors']);
    const from = hosted.radiant(SHOWER.radiant, new Vector3());
    assert.ok(waypoint.position.distanceTo(from) < 1e-6);
    assert.ok(from.clone().sub(hosted.centre).dot(hosted.direction) < 0);
    assert.equal(ann.ui.match.events.meteors.planet, place.planet.id);

    match.run(SHOWER.warning / 2 + 0.5);
    assert.ok(toasts.includes('mp.meteors.start.here'));
    assert.ok(cues.includes('meteors'));
    match.run(SHOWER.seconds + 0.5);
    assert.ok(toasts.includes('mp.meteors.end.here'));
    for (const device of match.devices) assert.equal(device.world.meteors, null, device.id);
    assert.notEqual(ann.session.waypoint?.kind, 'meteors', 'the marker is the dock\'s again');
});

test('on a device: a rock that breaks on a ship is gone there too, and the ship is seen to be hit where the host says', () => {
    const { match, mode, ann, place, annSeat, call } = devices();
    call();
    const hosted = place.zone.world.meteors;
    const ship = annSeat.pilot.ship;
    const index = rockDueAfter(hosted, hosted.age);
    const meetsAt = inTheWayOf(hosted, index, ship);
    const impacts = [];
    const hits = [];
    ann.world.events.on(GAME_EVENTS.METEOR_IMPACT, (impact) => impacts.push(impact));
    ann.world.events.on(GAME_EVENTS.HIT, (hit) => hits.push(hit));
    const hold = ship.position.clone();
    while (hosted.age < meetsAt + 0.6) {
        ship.position.copy(hold);
        ship.velocity.set(0, 0, 0);
        match.step();
    }
    assert.equal(hosted.gone[index], 1);
    assert.equal(ann.world.meteors.gone[index], 1);
    assert.equal(impacts.length, 1);
    const [impact] = impacts;
    assert.deepEqual([impact.index, impact.target, impact.shield], [index, ann.world.player, true]);
    assert.ok(Math.abs(impact.radius - hosted.radius[index]) < 1e-6);
    assert.ok(impact.velocity.distanceTo(hosted.velocityOf(index, new Vector3())) < 1e-6);
    assert.ok(impact.position.distanceTo(hold) <= ship.boundingRadius + 1);
    assert.deepEqual(hits.map((hit) => [hit.target, hit.shield]), [[ann.world.player, true]]);
    assert.ok(ann.world.player.shield < ann.world.player.maxShield);
    // (Only that one: the rocks this test took out of the host's sky still fly on the device, and break on nothing there.)
    assert.equal(mode.contestants.get('ann').alive, true);
});

test('a pilot who jumps in while the shower is on is told of it with the place: its rocks, and which have broken', () => {
    const { match, mode, ann, place, annSeat, call } = devices();
    // Ann is somewhere else when the alarm goes.
    const elsewhere = [...mode.places.values()].find((other) => other !== place);
    annSeat.pilot.zone.world.removeShip(annSeat.pilot.ship);
    mode.launch(annSeat, elsewhere, { warpIn: false });
    match.run(0.5);
    call();
    assert.equal(mode.events.meteors.planet, place.planet.id, 'where a person still is');
    assert.equal(ann.world.meteors, null);
    assert.equal(ann.ui.match.events.meteors.planet, place.planet.id, 'she hears of it all the same');
    match.run(SHOWER.warning);
    const hosted = place.zone.world.meteors;
    const broken = hosted.first + 4;
    hosted.strike(broken);

    annSeat.pilot.zone.world.removeShip(annSeat.pilot.ship);
    mode.launch(annSeat, place, { warpIn: false });
    match.run(0.5);
    const shown = ann.world.meteors;
    assert.ok(shown);
    assert.deepEqual([shown.seed, shown.startTime], [hosted.seed, hosted.startTime]);
    assert.equal(shown.gone[broken], 1);
    assert.ok(Math.abs(shown.age - hosted.age) < 0.1);
});

test('the replay of a flight has the shower in it, as it was: a rock that broke on the ship breaks on it again', () => {
    /** Ann is shot down by a rock `after` seconds into a shower, and watches it again. (The machinery alone, in an arena: no rules to end the match when a side's one pilot is down.) */
    const flight = (after) => {
        const match = createTestMatch(['host', 'ann'], { latency: 0.03, rules: arenaRules() });
        const [ann] = match.clients;
        const zone = match.server.zones.values().next().value;
        match.run(12);
        const ship = serverShipOf(match.server, 'ann');
        const hosted = zone.world.beginMeteors(31, ship.position.toArray());
        match.run(1);
        assert.deepEqual([ann.world.meteors?.seed, ann.world.meteors?.startTime], [31, hosted.startTime], 'every device at the place is told of a shower that begins');
        match.run(after - 1);
        const index = rockDueAfter(hosted, hosted.age - 4);
        const meetsAt = inTheWayOf(hosted, index, ship, Math.max(6, hosted.age - hosted.spawn[index] + 1));
        ship.shield = 0;
        ship.shieldCooldown = 1000;
        ship.hull = 3;
        const hold = ship.position.clone();
        while (hosted.age < meetsAt + 0.5 && ship.alive) {
            ship.position.copy(hold);
            ship.velocity.set(0, 0, 0);
            match.step();
        }
        assert.equal(ship.alive, false, 'the rock ends her flight');
        const brokeAt = hosted.age;
        match.run(TAPE.tail + 0.5);
        assert.equal(ann.world.meteors.gone[index], 1);
        assert.equal(ann.match.beginReplay(), true);
        return { match, ann, zone, hosted, index, brokeAt };
    };

    // The shower had been on longer than the tape is: it is in the tape's first picture.
    const { match, ann, zone, hosted, index, brokeAt } = flight(TAPE.seconds + 4);
    const replayed = ann.world.meteors;
    assert.ok(replayed, 'the tape has the shower');
    assert.deepEqual([replayed.seed, replayed.startTime], [hosted.seed, hosted.startTime]);
    assert.equal(replayed.gone[index], 0, 'as it was when the tape starts: the rock still whole');
    const impacts = [];
    ann.world.events.on(GAME_EVENTS.METEOR_IMPACT, (impact) => impacts.push(impact));
    match.run(0.5);
    assert.ok(replayed.age < brokeAt - TAPE.seconds + 2, `the tape's moment, not this one: ${replayed.age} of ${brokeAt}`);
    assert.ok(replayed.flying > 0);
    let frames = 0;
    while (ann.match.replay && frames++ < 60 * 20) match.step();
    assert.equal(ann.match.replay, null);
    assert.deepEqual(impacts.map((impact) => [impact.index, impact.target?.pilotId]), [[index, 'ann']]);

    // And when the shower is over the device is told that too.
    match.run(2);
    assert.ok(ann.world.meteors, 'back in the place as it is now, the shower is still on');
    zone.world.showMeteors(null);
    match.run(1.5);
    assert.equal(ann.world.meteors, null);

    // The alarm went while the tape was running: the sky is empty when the tape starts, and the shower comes in it as it came.
    const late = flight(5);
    assert.equal(late.ann.world.meteors, null);
    late.match.run(TAPE.seconds - 3);
    assert.equal(late.ann.world.meteors?.seed, late.hosted.seed);
});
