import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { STANCE, TASK, WarCouncil, fightingStrength, listTasks, planSide, route, shipStrength, stepToward } from '../../src/game/modes/battleRoyale/strategy.js';

/**
 * Where a side's computer-flown units go (modes/battleRoyale/strategy.js), planned from a
 * picture of the system drawn by hand: `picture` fills in a quiet system with nothing
 * anywhere, and a test says what is different.
 */

const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const [EMBER, RUST, HAVEN, VEIL, COLOSSUS, GATE] = PLANETS;
const { jump } = BATTLE_ROYALE;
const TUNING = BATTLE_ROYALE.strategy;

/**
 * A side's picture of the system. `places` overrides planets by id; `units` are placed with `at`.
 * Unless a test says otherwise, every planet from `front` outwards stands, holds no enemy, and
 * is nobody's - and those inside it have been swallowed. Whatever else is given (`stance`,
 * `leader`, `holdings`, `protected`) goes into the picture as it is.
 */
function picture({ places = {}, units = [], front = 0, flying = null, fallen = 0, holdsStation = null, ...more } = {}) {
    const list = PLANETS.map((id, orbit) => ({
        id, orbit, mine: false, swallowed: orbit < front, safeFor: orbit < front ? 0 : Infinity, beingTaken: false, enemy: 0, friends: 0, units: 0, pilots: 0, underFire: false, losses: 0,
        ...places[id],
    }));
    const pieces = units.map(({ at, ...unit }, index) => ({
        key: unit.squad ? `squad:${index + 1}` : `bot:${index + 1}`, orbit: PLANETS.indexOf(at), readyIn: 0, reach: 1, strength: 1, squad: false, current: null, fixed: null, ...unit,
    }));
    for (const unit of pieces) {
        list[unit.orbit].units += unit.strength;
        if (!unit.squad) list[unit.orbit].pilots += 1;
    }
    return {
        places: list,
        front,
        gateOrbit: PLANETS.length - 1,
        flying: flying ?? pieces.filter((unit) => !unit.squad).length,
        fallen,
        holdsStation: holdsStation ?? list.some((place) => place.mine),
        timing: { cooldown: jump.cooldown, spool: jump.spool },
        units: pieces,
        ...more,
    };
}

/** The orders of a plan, as [unit key, planet, task, urgent] rows. */
const plan = (situation) => [...planSide(situation).orders].map(([key, order]) => [key, order.planet, order.task, order.urgent]);
const sentTo = (rows, planet) => rows.filter((row) => row[1] === planet);

test('a station of the side being taken calls its units back - but not every one: the stargate keeps its watch', () => {
    const rows = plan(picture({
        front: 2,
        places: { [VEIL]: { mine: true, beingTaken: true, enemy: 1 }, [GATE]: { mine: true }, [COLOSSUS]: { enemy: null } },
        units: [{ at: GATE }, { at: GATE }, { at: GATE }, { at: GATE }],
    }));

    const defenders = sentTo(rows, VEIL);
    assert.ok(defenders.length >= 2, `${defenders.length} go back to the station being taken`);
    assert.ok(defenders.every(([, , task, urgent]) => task === TASK.DOCK_ALARM && urgent), 'at once');
    assert.ok(sentTo(rows, GATE).length >= 1, 'and the stargate\'s station is not left bare');
});

test('jobs are shared out, not piled into one place', () => {
    const rows = plan(picture({
        front: 1,
        places: { [RUST]: { mine: true }, [HAVEN]: { enemy: 1 }, [VEIL]: { enemy: 1 } },
        units: [{ at: RUST }, { at: RUST }, { at: RUST }, { at: RUST }, { at: RUST }],
    }));

    assert.equal(sentTo(rows, RUST).length, 1, 'one keeps watch at home');
    assert.ok(sentTo(rows, HAVEN).length >= 2 && sentTo(rows, VEIL).length >= 2, `both stations to take get enough: ${rows.map((row) => row[1])}`);
});

test('after taking a station a unit on its own moves on; a side with more keeps one on watch', () => {
    const beyond = { [HAVEN]: { mine: true }, [VEIL]: { enemy: null }, [COLOSSUS]: { enemy: null } };
    const alone = plan(picture({ front: 2, places: beyond, units: [{ at: HAVEN }] }));
    assert.deepEqual(alone, [['bot:1', VEIL, TASK.TAKE, false]], 'on to the next, once it is not in a fight');

    const pair = plan(picture({ front: 2, places: beyond, units: [{ at: HAVEN }, { at: HAVEN }] }));
    assert.deepEqual(pair.map((row) => row.slice(1, 3)).sort(), [[HAVEN, TASK.GUARD], [VEIL, TASK.TAKE]]);
});

test('outer stations wait until the collapse comes nearer; what the side holds is watched wherever it is', () => {
    const tasks = listTasks(picture({ front: 0, places: { [GATE]: { mine: true } }, units: [{ at: EMBER }, { at: EMBER }] }));
    const taken = tasks.filter((task) => task.task === TASK.TAKE).map((task) => task.planet);
    assert.deepEqual(taken, PLANETS.slice(0, TUNING.maxAhead + 1));
    assert.ok(tasks.some((task) => task.planet === GATE && task.task === TASK.GUARD));
});

test('nobody is sent through a planet that falls in before the drive has charged again - unless an overdrive chip jumps it', () => {
    const scene = (reach) => picture({
        places: { [HAVEN]: { safeFor: 40 }, [VEIL]: { mine: true, beingTaken: true, enemy: 1 }, [RUST]: { mine: true } },
        units: [{ at: RUST, reach }],
    });
    assert.notEqual(plan(scene(1))[0]?.[1], VEIL, 'stopping at the haven on the way would mean being there when it falls in');
    assert.deepEqual(plan(scene(2)), [['bot:1', VEIL, TASK.DOCK_ALARM, true]]);
});

test('a station of the side\'s own is no shelter on the way: nobody waits out the drive\'s charge where the collapse will catch them', () => {
    const scene = picture({
        places: { [HAVEN]: { mine: true, safeFor: 40 }, [VEIL]: { mine: true, beingTaken: true, enemy: 1 }, [RUST]: { mine: true } },
        units: [{ at: RUST }],
    });
    assert.equal(route(scene.units[0], { orbit: 3, task: TASK.DOCK_ALARM }, scene), null);
    assert.notEqual(plan(scene)[0]?.[1], VEIL);
});

test('nothing is done at a station of the side\'s own once its planet is about to fall in - it is not even watched', () => {
    const tasks = listTasks(picture({
        places: { [EMBER]: { mine: true, safeFor: 0 }, [RUST]: { mine: true, safeFor: TUNING.routeMargin - 1, enemy: 1 }, [HAVEN]: { mine: true, beingTaken: true, enemy: 1 } },
        units: [{ at: HAVEN }, { at: HAVEN }],
    }));
    assert.deepEqual(tasks.filter((task) => task.planet === EMBER || task.planet === RUST), []);
    assert.ok(tasks.some((task) => task.planet === HAVEN && task.task === TASK.DOCK_ALARM), 'a station that will stand still is defended');
});

test('a station taken to bring the fallen back must stand long enough for them to get away again', () => {
    const scene = (safeFor) => picture({ fallen: 2, holdsStation: false, places: { [RUST]: { safeFor, enemy: 0 } }, units: [{ at: EMBER }] });
    assert.ok(listTasks(scene(TUNING.doomSeconds + 60)).some((task) => task.planet === RUST && task.task === TASK.REVIVE));
    assert.ok(!listTasks(scene(TUNING.doomSeconds - 1)).some((task) => task.planet === RUST && task.task === TASK.REVIVE), 'not one that falls in soon');
    const late = scene(TUNING.doomSeconds + 1);
    assert.equal(route(late.units[0], { orbit: 1, task: TASK.REVIVE }, late), null, 'nor one the unit would reach too late to be worth it');
});

test('an overdrive chip does not wait for the charge on something urgent, and leaves the charge as it was for the next stop', () => {
    const scene = (reach) => picture({ units: [{ at: EMBER, readyIn: 20, reach }] });
    const urgent = (situation, orbit) => route(situation.units[0], { orbit, task: TASK.DOCK_ALARM }, situation);
    assert.deepEqual(urgent(scene(1), 1), { hops: 1, eta: 20 + jump.spool }, 'without a chip: the charge, then the spool');
    assert.deepEqual(urgent(scene(2), 1), { hops: 1, eta: jump.spool }, 'with one: at once, even to the next planet');
    assert.deepEqual(urgent(scene(2), 2), { hops: 1, eta: jump.spool }, 'or two orbits out');
    // Three orbits: two on the chip at once, then the next when the old charge is done - not a new minute after arriving.
    assert.deepEqual(urgent(scene(2), 3), { hops: 2, eta: 20 + jump.spool });
    // Nothing urgent: the chip is kept, and the drive waited for.
    const situation = scene(2);
    assert.deepEqual(route(situation.units[0], { orbit: 1, task: TASK.TAKE }, situation), { hops: 1, eta: 20 + jump.spool });
});

test('a jump\'s time is the drive\'s charge, the spool, and a full charge at every stop', () => {
    const situation = picture({ units: [{ at: EMBER, readyIn: 20 }] });
    assert.deepEqual(route(situation.units[0], { orbit: 2, task: TASK.TAKE }, situation), { hops: 2, eta: 20 + jump.spool + jump.cooldown + jump.spool });
    assert.equal(stepToward(1, 4), 2);
    assert.equal(stepToward(4, 1, 2), 2);
    assert.equal(stepToward(3, 3, 2), 3);
});

test('a side does not go looking for a fight it cannot win', () => {
    const rows = plan(picture({
        front: 1,
        places: { [RUST]: { mine: true }, [HAVEN]: { enemy: 6 }, [VEIL]: { enemy: 1 } },
        units: [{ at: RUST }, { at: RUST }],
    }));
    assert.deepEqual(sentTo(rows, HAVEN), [], 'six against two is not a fight to look for');
    assert.equal(sentTo(rows, VEIL).length, 1);
});

test('a unit caught where its side cannot win gets out at once', () => {
    const rows = plan(picture({
        front: 1,
        places: { [RUST]: { mine: true }, [HAVEN]: { enemy: 5, underFire: true } },
        units: [{ at: HAVEN }, { at: RUST }],
    }));
    const [caught] = rows.filter((row) => row[0] === 'bot:1');
    assert.notEqual(caught[1], HAVEN);
    assert.equal(caught[3], true, 'mid-fight or not');
});

test('a comrade outnumbered and under fire is helped', () => {
    const rows = plan(picture({
        front: 1,
        places: { [HAVEN]: { enemy: 3, friends: 1, pilots: 1, underFire: true }, [VEIL]: { mine: true } },
        units: [{ at: VEIL }, { at: VEIL }, { at: VEIL }],
    }));
    const helpers = sentTo(rows, HAVEN);
    assert.ok(helpers.length >= 2, `${helpers.length} go to help`);
    assert.ok(helpers.every(([, , task, urgent]) => task === TASK.RESCUE && urgent));
});

test('a pilot lost at a station of the side\'s is a sign of trouble there, seen or not', () => {
    const tasks = listTasks(picture({ places: { [HAVEN]: { mine: true, losses: 1 } }, units: [{ at: VEIL }] }));
    assert.deepEqual(tasks.filter((task) => task.planet === HAVEN).map((task) => task.task), [TASK.AVENGE]);
});

test('the side\'s last pilot in the air lies low while the others wait to come back', () => {
    const rows = plan(picture({
        front: 1,
        flying: 1,
        fallen: 2,
        places: { [RUST]: { mine: true }, [HAVEN]: { enemy: 2, underFire: true }, [VEIL]: { enemy: null }, [COLOSSUS]: { enemy: null }, [GATE]: { enemy: null } },
        units: [{ at: HAVEN }],
    }));
    assert.deepEqual(rows, [['bot:1', RUST, TASK.HIDE, true]]);
});

test('with no station to come back to, taking one is the only way to bring the fallen back: that is urgent', () => {
    const rows = plan(picture({ front: 2, fallen: 2, places: { [COLOSSUS]: { enemy: null } }, units: [{ at: VEIL }] }));
    const [[, planet, task, urgent]] = rows;
    assert.equal(task, TASK.REVIVE);
    assert.equal(urgent, true);
    assert.ok([VEIL, COLOSSUS].includes(planet), planet);
});

test('reinforcements keep the watch, so the pilots are free to take stations', () => {
    const rows = plan(picture({
        front: 1,
        places: { [RUST]: { mine: true }, [HAVEN]: { enemy: null }, [VEIL]: { enemy: null } },
        units: [{ at: RUST }, { at: RUST, squad: true, strength: 1.2 }],
    }));
    assert.deepEqual(rows.map((row) => row.slice(0, 3)).sort(), [['bot:1', HAVEN, TASK.TAKE], ['squad:2', RUST, TASK.GUARD]]);
});

test('a unit keeps the job it was given while nothing much better comes up: it does not dither', () => {
    const scene = (current) => picture({ front: 1, places: { [HAVEN]: { mine: true }, [RUST]: { enemy: null }, [VEIL]: { enemy: null } }, units: [{ at: HAVEN, current }] });
    assert.equal(plan(scene(null))[0][1], VEIL, 'the outer one is worth a little more');
    assert.equal(plan(scene(RUST))[0][1], RUST, 'but not enough to turn round for');
});

test('a unit that is jumping, docked or just called in stays bound to where it is going', () => {
    const rows = plan(picture({
        front: 1,
        places: { [VEIL]: { mine: true, beingTaken: true, enemy: 1 } },
        units: [{ at: RUST, fixed: HAVEN }, { at: RUST, fixed: RUST }],
    }));
    assert.deepEqual(rows.map((row) => row.slice(0, 2)), [['bot:1', HAVEN], ['bot:2', RUST]]);
});

test('a pilot of the side who is down comes back at the station nearest what it most needs doing', () => {
    const council = new WarCouncil(null, 'dawn');
    const stations = [{ orbit: 5 }, { orbit: 1 }, { orbit: 3 }];
    assert.equal(council.respawnPick(stations), stations[0], 'nothing pressing: the first one offered');
    council.tasks = [{ orbit: 2, task: TASK.DOCK_ALARM, priority: 100 }, { orbit: 5, task: TASK.TAKE, priority: 60 }];
    assert.equal(council.respawnPick(stations), stations[1]);
});

// ---- How a side goes about it: what it takes first, what it leaves alone, how it stands -------

test('of two stations to take, the one with fewer defenders in the way comes first', () => {
    const scene = (veil, colossus) => picture({
        front: 2, places: { [HAVEN]: { mine: true }, [VEIL]: { enemy: veil }, [COLOSSUS]: { enemy: colossus } }, units: [{ at: HAVEN }, { at: HAVEN }, { at: HAVEN }],
    });
    const worth = (situation, planet) => listTasks(situation).find((task) => task.planet === planet && task.task === TASK.TAKE).priority;
    const even = scene(1, 1);
    assert.ok(worth(even, COLOSSUS) > worth(even, VEIL), 'all else equal, the outer one');
    const guarded = scene(0, 2);
    assert.ok(worth(guarded, VEIL) > worth(guarded, COLOSSUS), 'but not past two defenders when the nearer one has none');
    assert.equal(TUNING.priority.takePerOrbit < TUNING.enemyCost, true);
});

test('a station nobody is minding takes one unit, however many the side has - the rest go on to the next', () => {
    const rows = plan(picture({
        front: 2,
        places: { [HAVEN]: { mine: true, friends: 1 }, [VEIL]: { enemy: 0, holder: 'umbra' }, [COLOSSUS]: { enemy: 0 }, [GATE]: { enemy: null } },
        units: [{ at: HAVEN }, { at: HAVEN }],
    }));
    assert.equal(sentTo(rows, VEIL).length, 1);
    assert.equal(sentTo(rows, COLOSSUS).length, 1);
    const tasks = listTasks(picture({ front: 2, places: { [VEIL]: { enemy: 0, holder: 'umbra' }, [COLOSSUS]: { enemy: 0 } }, units: [{ at: HAVEN }] }));
    const veil = tasks.find((task) => task.planet === VEIL);
    const colossus = tasks.find((task) => task.planet === COLOSSUS);
    assert.equal(veil.need, 1);
    assert.equal(veil.priority - colossus.priority, TUNING.priority.takeHeld - TUNING.priority.takePerOrbit, 'one that another side holds is its loss as well: worth more');
});

test('a station the side has never seen is not held against it: somebody goes to look', () => {
    const tasks = listTasks(picture({ front: 2, places: { [VEIL]: { enemy: null }, [COLOSSUS]: { enemy: 1 } }, units: [{ at: HAVEN }, { at: HAVEN }] }));
    const veil = tasks.find((task) => task.planet === VEIL);
    const colossus = tasks.find((task) => task.planet === COLOSSUS);
    assert.equal(veil.priority, TUNING.priority.take + TUNING.priority.takePerOrbit * 3 - TUNING.unknownCost);
    assert.equal(colossus.priority, TUNING.priority.take + TUNING.priority.takePerOrbit * 4 - TUNING.enemyCost);
});

test('nobody is sent to a fight the side has not gathered enough for: the job is dropped and its units go to the next', () => {
    // Two pilots hold the veil against the one unit that could go; the colossus is empty.
    const scene = (units) => picture({
        front: 2, places: { [HAVEN]: { mine: true, friends: 1 }, [VEIL]: { enemy: 2 }, [COLOSSUS]: { enemy: 0 } }, units,
    });
    const alone = planSide(scene([{ at: HAVEN }]));
    assert.deepEqual([...alone.orders].map(([, order]) => order.planet), [COLOSSUS]);
    // (With the colossus out of the picture too, one against two is still no fight to go to.)
    const nowhere = planSide(picture({ front: 2, places: { [HAVEN]: { mine: true, friends: 1 }, [VEIL]: { enemy: 2 }, [COLOSSUS]: { swallowed: true, safeFor: 0 }, [GATE]: { swallowed: true, safeFor: 0 } }, units: [{ at: HAVEN }] }));
    assert.ok(![...nowhere.orders.values()].some((order) => order.planet === VEIL), 'one against two is left alone');
    assert.ok(!nowhere.tasks.some((task) => task.planet === VEIL), 'and the job is off the list');
    // Three of them are enough, and go together.
    const three = plan(scene([{ at: HAVEN }, { at: HAVEN }, { at: HAVEN }]));
    assert.ok(sentTo(three, VEIL).length >= 2, `${sentTo(three, VEIL).length} go to the veil`);
});

test('a unit with nothing to do in front of an enemy it cannot beat goes to the nearest quiet planet', () => {
    const rows = plan(picture({
        front: 2,
        places: { [HAVEN]: { mine: true, friends: 1 }, [VEIL]: { enemy: 3 }, [COLOSSUS]: { swallowed: true, safeFor: 0 }, [GATE]: { swallowed: true, safeFor: 0 } },
        units: [{ at: VEIL }],
    }));
    assert.deepEqual(rows, [['bot:1', HAVEN, TASK.REGROUP, true]]);
});

test('a station of the side\'s being taken is answered whatever came with the ship in its dock: that one cannot fire back', () => {
    const scene = (enemy, strength) => picture({ front: 2, places: { [VEIL]: { mine: true, beingTaken: true, enemy } }, units: [{ at: VEIL, squad: true, strength }] });
    assert.deepEqual(plan(scene(1, 0.45)), [['squad:1', VEIL, TASK.DOCK_ALARM, true]], 'three small ships against the one in the dock');
    assert.ok(!listTasks(scene(4, 0.45)).some((task) => task.task === TASK.DOCK_ALARM), 'but not against that one and three more');
});

test('a comrade who is clamped on to a station is covered until it is theirs', () => {
    const scene = (veil) => picture({
        front: 2, places: { [HAVEN]: { mine: true, friends: 1 }, [VEIL]: { docking: true, friends: 1, pilots: 1, ...veil } }, units: [{ at: HAVEN }, { at: HAVEN }],
    });
    const held = plan(scene({ enemy: 0, holder: 'umbra' }));
    assert.ok(sentTo(held, VEIL).some(([, , task, urgent]) => task === TASK.ESCORT && urgent), 'another side\'s station: its alarm is sounding, its holders are on their way');
    const fought = plan(scene({ enemy: 1 }));
    assert.ok(sentTo(fought, VEIL).some(([, , task]) => task === TASK.ESCORT), 'or an enemy is there already');
    const quiet = listTasks(scene({ enemy: 0 }));
    assert.ok(!quiet.some((task) => task.task === TASK.ESCORT), 'nobody\'s station and nobody about: they need no help');
});

test('a watch is a watch, however small the ship that keeps it', () => {
    const rows = plan(picture({
        front: 2, places: { [HAVEN]: { mine: true }, [VEIL]: { enemy: null } }, units: [{ at: HAVEN }, { at: HAVEN, squad: true, strength: 0.3 }],
    }));
    assert.deepEqual(rows.map((row) => row.slice(0, 3)).sort(), [['bot:1', VEIL, TASK.TAKE], ['squad:2', HAVEN, TASK.GUARD]]);
});

test('a station is watched by its own garrison while enough of it stands', () => {
    const tasks = (friends) => listTasks(picture({ front: 2, places: { [HAVEN]: { mine: true, friends } }, units: [{ at: HAVEN }, { at: HAVEN }] }));
    assert.ok(!tasks(0.8).some((task) => task.task === TASK.GUARD));
    assert.ok(tasks(0.3).some((task) => task.task === TASK.GUARD));
});

test('a side that is behind keeps out of fights it has no clear edge in, and goes for what nobody is minding - on a chip, if need be', () => {
    // (The veil and the stargate's station are the side's and watched; the colossus between them is all there is to take.)
    const fight = (stance) => planSide(picture({
        front: 3, stance, places: { [VEIL]: { mine: true, friends: 1 }, [COLOSSUS]: { enemy: 2 }, [GATE]: { mine: true, friends: 2 } }, units: [{ at: VEIL }, { at: VEIL }],
    }));
    const going = (orders, planet) => [...orders.values()].filter((order) => order.planet === planet).length;
    assert.equal(going(fight(STANCE.EVEN).orders, COLOSSUS), 2, 'level, two go for two');
    assert.equal(going(fight(STANCE.BEHIND).orders, COLOSSUS), 0, 'behind, that is no fight to pick');

    const steal = (stance) => picture({
        front: 0, stance, places: { [EMBER]: { mine: true, friends: 1 }, [RUST]: { enemy: 2 }, [HAVEN]: { enemy: 0, holder: 'umbra' } }, units: [{ at: EMBER, reach: 2, readyIn: 30 }],
    });
    const behind = planSide(steal(STANCE.BEHIND));
    assert.deepEqual(behind.orders.get('bot:1'), { planet: HAVEN, task: TASK.TAKE, urgent: false, chip: true }, 'the one with a chip jumps past the fight');
    const way = route(steal(STANCE.BEHIND).units[0], behind.tasks.find((task) => task.planet === HAVEN), steal(STANCE.BEHIND));
    assert.deepEqual(way, { hops: 1, eta: jump.spool }, 'in one jump, without waiting for the drive');
    const level = planSide(steal(STANCE.EVEN));
    assert.equal(level.tasks.find((task) => task.planet === HAVEN).chip, false, 'a side that stands level keeps its chips');
    assert.equal(level.orders.get('bot:1').chip, undefined);
});

test('a side that is ahead presses: more for an attack, the enemy\'s last station first, two on watch where their pilots are next door', () => {
    const scene = (stance) => picture({
        front: 0,
        stance,
        holdings: { umbra: 1, pirate: 2 },
        places: {
            [EMBER]: { mine: true }, [RUST]: { enemy: 1, enemyPilots: 1, holder: 'umbra' }, [HAVEN]: { enemy: 1, holder: 'pirate' },
        },
        units: [{ at: EMBER }, { at: EMBER }, { at: EMBER }, { at: EMBER }],
    });
    const task = (situation, planet, kind) => listTasks(situation).find((each) => each.planet === planet && each.task === kind);
    assert.ok(task(scene(STANCE.AHEAD), RUST, TASK.TAKE).need > task(scene(STANCE.EVEN), RUST, TASK.TAKE).need);
    assert.equal(task(scene(STANCE.AHEAD), RUST, TASK.TAKE).priority - task(scene(STANCE.EVEN), RUST, TASK.TAKE).priority,
        TUNING.priority.lastStation + TUNING.enemyCost * (1 - TUNING.stance.ahead.enemyCost));
    assert.equal(task(scene(STANCE.AHEAD), EMBER, TASK.GUARD).need, TUNING.stance.ahead.guards);
    assert.equal(task(scene(STANCE.EVEN), EMBER, TASK.GUARD).need, 1);
});

test('how a side stands: behind or ahead of the best of the others, with a little slack before it changes its mind', () => {
    const council = new WarCouncil(null, 'pirate');
    const { behindBelow, aheadAbove, slack } = TUNING.stance;
    const stock = (mine) => council.takeStock({ pirate: mine, dawn: 10, umbra: 8 });
    assert.deepEqual(stock(10), { stance: STANCE.EVEN, leader: 'dawn' });
    assert.equal(stock(10 * behindBelow - 0.1).stance, STANCE.BEHIND);
    assert.equal(stock(10 * (behindBelow + slack) - 0.1).stance, STANCE.BEHIND, 'not out of it on a hair');
    assert.equal(stock(10 * (behindBelow + slack) + 0.1).stance, STANCE.EVEN);
    assert.equal(stock(10 * aheadAbove + 0.1).stance, STANCE.AHEAD);
    assert.equal(stock(10 * (aheadAbove - slack) + 0.1).stance, STANCE.AHEAD);
    assert.equal(stock(10 * (aheadAbove - slack) - 0.1).stance, STANCE.EVEN);
    assert.deepEqual(new WarCouncil(null, 'dawn').takeStock({ dawn: 4 }), { stance: STANCE.EVEN, leader: null }, 'alone, there is nobody to be behind');
});

test('a ship counts for what it was measured at, and a pilot\'s with a battered hull for less', () => {
    const ship = (classId, kind, more = {}) => ({ classId, cls: { kind }, isPlayer: false, parent: null, hullFraction: 1, ...more });
    const { strength } = TUNING;
    assert.equal(shipStrength(ship('harrier', 'capital')), strength.classes.harrier);
    assert.equal(shipStrength(ship('dawnbreaker', 'capital')), strength.capital, 'a class nobody measured: by its kind');
    assert.equal(shipStrength(ship('kestrel', 'fighter', { isPlayer: true })), strength.player);
    assert.equal(fightingStrength(ship('kestrel', 'fighter', { isPlayer: true, hullFraction: 0.5 })), strength.player * (1 - strength.hull / 2));
    assert.equal(fightingStrength(ship('harrier', 'capital', { hullFraction: 0.5 })), strength.classes.harrier, 'a computer-flown ship fights on as it is');
    // The garrisons, as the headless battles had them: about one pilot's worth each, the Federation's a little more.
    const garrison = (list) => list.reduce((sum, [classId, count]) => sum + count * strength.classes[classId], 0);
    const dawn = garrison(BATTLE_ROYALE.garrisons.dawn);
    const umbra = garrison(BATTLE_ROYALE.garrisons.umbra);
    assert.ok(dawn > 1 && dawn < 1.5 && umbra > 0.6 && umbra < 1 && dawn > umbra, `${dawn} / ${umbra}`);
});
