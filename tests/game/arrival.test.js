import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { BATTLE_ROYALE, PLAYER_FACTIONS, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION, WORLD } from '../../src/game/config/gameConfig.js';
import { SECTORS } from '../../src/game/config/sectors.js';
import { createRng, forwardOf } from '../../src/game/core/math.js';
import { arrivalSpot, chooseArrival, doorstepOf, hasWayIn, isClearRun, roomAt, scatterAround, threatAt } from '../../src/game/modes/battleRoyale/arrival.js';
import { carrierIdOf } from '../../src/game/modes/battleRoyale/carriers.js';
import { buildStation } from '../../src/game/modes/battleRoyale/station.js';
import { Zone } from '../../src/game/net/server/Zone.js';
import { createTestMatch, createTestServer, serverShipOf, shipOf } from './support/matchHarness.js';

/**
 * Where ships drop out of warp at a planet (BATTLE_ROYALE.jump.arrival,
 * modes/battleRoyale/arrival.js): never at one known spot, always clear of hulls, rocks and
 * guns, with a straight run to the dock - and together, for ships that arrive together.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const PLANETS = STAR_SYSTEM.planets;
const { arrival: LAYOUT, scatter: SCATTER } = BATTLE_ROYALE.jump;
/** The furthest two ships that arrived together can be from each other. */
const TOGETHER = SCATTER * 2;

/** A match on a bare server with its garrisons standing, and every pilot's ship taken out of the way. */
function emptySystem(seed = 3, names = ['ann', 'bo', 'cy']) {
    const game = createTestServer(names, { start: { seed, settings: { bots: 'none' } } });
    for (const contestant of game.mode.contestants.values()) contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
    return game;
}

/** A planet with its station and nothing else: no garrison, nobody's ship. */
function bareStation(sectorId) {
    const zone = new Zone(sectorId, sectorId, { seed: 3, difficulty: BATTLE_ROYALE.difficulty });
    return { world: zone.world, station: buildStation(zone, BATTLE_ROYALE.station) };
}

const startOf = (sectorId) => new Vector3().fromArray(SECTORS[sectorId].playerStart.position);

test('the arrival field lies round the station, outside its ring, on the side the approach lane leaves by', () => {
    const { station } = bareStation('cinder');
    const rng = createRng(11);
    const local = new Vector3();
    let [left, right, low, high] = [0, 0, Infinity, -Infinity];
    for (let i = 0; i < 400; i++) {
        station.ship.worldToLocal(arrivalSpot(station, LAYOUT, rng), local);
        const flat = Math.hypot(local.x, local.z);
        assert.ok(flat >= LAYOUT.distance[0] - 1 && flat <= LAYOUT.distance[1] + 1, `${flat.toFixed(0)} m from the station's middle`);
        assert.ok(local.y >= LAYOUT.height[0] - 1 && local.y <= LAYOUT.height[1] + 1, `${local.y.toFixed(0)} m over the ring`);
        const angle = Math.atan2(local.x, -local.z);
        assert.ok(Math.abs(angle) <= LAYOUT.arc + 1e-6, 'never behind the tower');
        if (angle < -LAYOUT.arc / 2) left += 1;
        if (angle > LAYOUT.arc / 2) right += 1;
        low = Math.min(low, flat);
        high = Math.max(high, flat);
    }
    assert.ok(left > 60 && right > 60, `both ends of the arc are used: ${left} and ${right} of 400`);
    assert.ok(high - low > (LAYOUT.distance[1] - LAYOUT.distance[0]) * 0.9, 'and all of its depth');
    assert.ok(LAYOUT.distance[0] > 2700, 'outside the ring (its rim is 2.6 km out)');
    assert.ok(LAYOUT.arc >= Math.PI / 2 && LAYOUT.arc < Math.PI * 0.8, 'wider than anybody can watch, but not behind the tower');
});

test('at every planet, whoever arrives comes out clear of every hull and rock, out of reach of every gun, with a straight run to the dock', () => {
    const { mode } = emptySystem();
    const rng = createRng(21);
    const { guardRange } = BATTLE_ROYALE.garrisons;
    const { alertRange } = BATTLE_ROYALE.carrier;
    for (const planet of PLANETS) {
        const place = mode.places.get(planet.id);
        const { world } = place.zone;
        const doorstep = doorstepOf(place.station, LAYOUT);
        for (const faction of PLAYER_FACTIONS) {
            for (let i = 0; i < 60; i++) {
                const spot = chooseArrival(world, place.station, faction, LAYOUT, rng);
                const where = `${planet.id}, ${faction}`;
                assert.ok(spot.length() <= WORLD.arenaRadius - LAYOUT.edge, `${where}: inside the sector`);
                assert.ok(roomAt(world, spot) >= LAYOUT.clearance, `${where}: ${roomAt(world, spot).toFixed(0)} m of room`);
                assert.ok(threatAt(world, spot, faction) >= LAYOUT.standoff, `${where}: ${threatAt(world, spot, faction).toFixed(0)} m from the nearest gun`);
                assert.ok(isClearRun(world, spot, doorstep, LAYOUT.runClearance), `${where}: nothing between it and the dock`);
                assert.ok(place.station.ship.distanceToPoint(spot) > 500, `${where}: well off the station`);
            }
        }
    }
    // What "out of reach" has to cover: a garrison on guard, a mothership's alarm, a pilot's beam - even for the ship put furthest off the spot.
    assert.ok(LAYOUT.standoff - SCATTER > guardRange);
    assert.ok(LAYOUT.standoff - SCATTER > alertRange);
    assert.ok(LAYOUT.standoff - SCATTER > 3000);
});

test('a ship that comes out beside the ring comes out above it: the straight line to the dock passes over the rim', () => {
    const { world, station } = bareStation('cinder');
    const rng = createRng(5);
    const local = new Vector3();
    let beside = 0;
    for (let i = 0; i < 200; i++) {
        const spot = chooseArrival(world, station, DAWN, LAYOUT, rng);
        assert.equal(hasWayIn(world, station, spot, LAYOUT), true);
        station.ship.worldToLocal(spot, local);
        if (Math.abs(Math.atan2(local.x, -local.z)) < Math.PI / 3) continue;
        beside += 1;
        // (The rim stands a couple of hundred metres over the ring's plane, and the way in keeps `runClearance` off it.)
        assert.ok(local.y > 400, `beside the ring at ${local.y.toFixed(0)} m over it`);
    }
    assert.ok(beside > 40, `${beside} of 200 came out beside the ring`);
    // The rule that does it: a spot level with the ring and beside it has the rim in its way.
    const level = station.toWorld([4300, -120, 0], new Vector3());
    assert.equal(hasWayIn(world, station, level, LAYOUT), false);
    assert.equal(hasWayIn(world, station, station.toWorld([0, -120, -4300], new Vector3()), LAYOUT), true, 'up the lane, the gap in the ring is the way in');
});

test('nobody can tell where the next ship comes out: arrivals are spread over kilometres, and none where the last one was', () => {
    for (const planet of PLANETS) {
        const { world, station } = bareStation(planet.sectorId);
        const rng = createRng(77);
        const spots = Array.from({ length: 80 }, () => chooseArrival(world, station, DAWN, LAYOUT, rng));
        let span = 0;
        let nearestPair = Infinity;
        for (const [index, one] of spots.entries()) {
            for (const other of spots.slice(index + 1)) {
                span = Math.max(span, one.distanceTo(other));
                nearestPair = Math.min(nearestPair, one.distanceTo(other));
            }
        }
        assert.ok(span > 7000, `${planet.id}: ${span.toFixed(0)} m from one end to the other`);
        assert.ok(nearestPair > 1, `${planet.id}: no two the same`);
        // Whoever sits at the best single place to wait has most arrivals out of a beam's reach all the same.
        const covered = Math.max(...spots.map((one) => spots.filter((other) => one.distanceTo(other) < 3000).length));
        assert.ok(covered < spots.length * 0.75, `${planet.id}: ${covered} of ${spots.length} within 3 km of one place`);
    }
});

test('a ship lying in wait where everybody used to arrive, or where the last ship came out, has nobody arrive under its guns', () => {
    for (const planet of PLANETS) {
        const { world, station } = bareStation(planet.sectorId);
        const rng = createRng(31);
        const camper = world.spawnShip('kestrel', { faction: UMBRA, position: startOf(planet.sectorId), local: false });
        for (let i = 0; i < 60; i++) {
            const spot = chooseArrival(world, station, DAWN, LAYOUT, rng);
            assert.ok(camper.distanceToPoint(spot) >= LAYOUT.standoff, `${planet.id}: ${camper.position.distanceTo(spot).toFixed(0)} m from the ship in wait`);
            // It goes to wait where that one came out: the next comes out somewhere else.
            camper.position.copy(spot);
        }
        // Its own side still arrives wherever it likes: beside it, as likely as not.
        const friends = Array.from({ length: 60 }, () => chooseArrival(world, station, UMBRA, LAYOUT, rng));
        assert.ok(friends.some((spot) => camper.position.distanceTo(spot) < LAYOUT.standoff));
    }
});

test('where every spot is under somebody\'s guns the ship comes out at the one furthest from them, and still not in a hull', () => {
    const { world, station } = bareStation('cinder');
    const rng = createRng(9);
    // A picket line all through the field: nowhere in it is 3.5 km from every one of them.
    for (let x = -6000; x <= 6000; x += 2000) {
        for (let z = -6000; z <= 2000; z += 2000) {
            world.spawnShip('raider', { faction: UMBRA, position: station.toWorld([x, 600, z], new Vector3()), aiMode: 'hold' });
        }
    }
    const samples = Array.from({ length: 300 }, () => threatAt(world, arrivalSpot(station, LAYOUT, rng), DAWN));
    assert.ok(Math.max(...samples) < LAYOUT.standoff, 'no spot is out of reach');
    const typical = [...samples].sort((a, b) => a - b)[150];
    for (let i = 0; i < 30; i++) {
        const spot = chooseArrival(world, station, DAWN, LAYOUT, rng);
        assert.ok(threatAt(world, spot, DAWN) > typical, `${threatAt(world, spot, DAWN).toFixed(0)} m off, where a spot taken blindly is ${typical.toFixed(0)}`);
        assert.ok(roomAt(world, spot) >= LAYOUT.clearance);
    }
});

test('ships put round the spot they arrive at together keep clear of each other, and each has its own way in', () => {
    const { world, station } = bareStation('veil');
    const rng = createRng(13);
    for (let group = 0; group < 12; group++) {
        const centre = chooseArrival(world, station, DAWN, LAYOUT, rng);
        const ships = [];
        for (let i = 0; i < 6; i++) {
            const position = scatterAround(world, station, centre, SCATTER, LAYOUT, rng);
            assert.ok(position.distanceTo(centre) <= SCATTER + 1e-6);
            assert.ok(roomAt(world, position) >= LAYOUT.shipClearance, 'room to itself: no rock, no comrade');
            assert.equal(hasWayIn(world, station, position, LAYOUT), true);
            ships.push(world.spawnShip('kestrel', { faction: DAWN, position, local: false }));
        }
        for (const ship of ships) world.removeShip(ship);
    }
});

// ---- In a match ------------------------------------------------------------------------------

test('a side enters the system together, at a spot of its own, noses to the dock - and not where the lane ends', () => {
    let offTheLane = 0;
    for (let seed = 1; seed <= 12; seed++) {
        const { mode } = createTestServer(['ann', 'bo', 'cy', 'di', 'ed', 'flo'], { start: { seed, settings: { bots: 'none' } } });
        const flying = [...mode.contestants.values()];
        for (const one of flying) {
            const ship = one.pilot.ship;
            const place = mode.placeOf(one);
            assert.equal(place, one.start);
            const toDock = place.station.mouth.clone().sub(ship.position).normalize();
            assert.ok(forwardOf(ship.quaternion, new Vector3()).dot(toDock) > 0.999, 'its nose is to the dock');
            assert.equal(ship.throttle, 0, 'engines idle');
            if (ship.position.distanceTo(startOf(place.planet.sectorId)) > SCATTER * 2) offTheLane += 1;
            for (const other of flying) {
                if (other === one || mode.placeOf(other) !== place) continue;
                const apart = ship.position.distanceTo(other.pilot.ship.position);
                if (other.faction === one.faction) assert.ok(apart <= TOGETHER, `seed ${seed}: comrades ${apart.toFixed(0)} m apart`);
                else assert.ok(apart >= LAYOUT.standoff - TOGETHER, `seed ${seed}: two sides ${apart.toFixed(0)} m apart`);
            }
        }
    }
    assert.ok(offTheLane > 12 * 6 * 0.8, `${offTheLane} of 72 ships came out somewhere else than the old spot`);
});

/** A contestant's ship taken out of the match, as a jump does before the ship arrives. */
const lift = (contestant) => contestant.pilot.zone?.world.removeShip(contestant.pilot.ship);

test('comrades who jump within seconds of each other come out together; a ship that follows later comes out somewhere else', () => {
    const game = emptySystem(3, ['ann', 'bo']);
    const { mode } = game;
    const [ann, bo] = ['ann', 'bo'].map((id) => mode.contestants.get(id));
    bo.faction = ann.faction;
    const place = mode.places.get(PLANETS[2].id);

    const first = mode.launch(ann, place).position.clone();
    game.run(LAYOUT.together - 2);
    const second = mode.launch(bo, place).position.clone();
    assert.ok(first.distanceTo(second) <= TOGETHER, `${first.distanceTo(second).toFixed(0)} m apart`);
    assert.ok(first.distanceTo(second) >= LAYOUT.shipClearance, 'but not on top of each other');

    // Minutes later, one by one: each time somewhere nobody was told of.
    let furthest = 0;
    for (let jump = 0; jump < 8; jump++) {
        game.run(LAYOUT.together + 1);
        lift(ann);
        const next = mode.launch(ann, place).position;
        furthest = Math.max(furthest, next.distanceTo(first));
    }
    assert.ok(furthest > 3000, `${furthest.toFixed(0)} m from where the first two came out`);
});

test('a ship does not follow its comrade to a spot an enemy has got to meanwhile', () => {
    const game = emptySystem(3, ['ann', 'bo', 'cy']);
    const { mode } = game;
    const [ann, bo, cy] = ['ann', 'bo', 'cy'].map((id) => mode.contestants.get(id));
    [ann.faction, bo.faction, cy.faction] = [PIRATE, PIRATE, DAWN];
    const place = mode.places.get(PLANETS[2].id);
    for (const ship of [...place.zone.world.ships]) if (ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);

    const first = mode.launch(ann, place, { warpIn: false });
    const hunter = mode.launch(cy, place, { warpIn: false });
    hunter.position.copy(first.position).add(new Vector3(0, 300, 0));
    game.run(1);
    const second = mode.launch(bo, place, { warpIn: false });
    assert.ok(hunter.position.distanceTo(second.position) >= LAYOUT.standoff - SCATTER, `${hunter.position.distanceTo(second.position).toFixed(0)} m from the hunter`);
    assert.ok(second.position.distanceTo(first.position) > TOGETHER, 'not beside its comrade this time');
});

test('a squad of reinforcements jumps as one: its ships come out together, where a pilot of their side would', () => {
    const game = emptySystem(3, ['ann', 'bo', 'cy']);
    const { mode } = game;
    const caller = [...mode.contestants.values()].find((contestant) => contestant.faction !== PIRATE);
    const from = mode.places.get(PLANETS[1].id);
    const to = mode.places.get(PLANETS[2].id);
    mode.launch(caller, from, { warpIn: false });
    caller.summons = 1;
    mode.summon(caller);
    const [squad] = mode.squads;
    squad.arrive(mode, to);

    assert.equal(squad.ships.length, BATTLE_ROYALE.summon.count);
    const { world } = to.zone;
    for (const ship of squad.ships) {
        assert.ok(ship.arriving, 'out of warp, like anybody');
        assert.ok(squad.ships.every((other) => other.position.distanceTo(ship.position) <= TOGETHER));
        assert.ok(threatAt(world, ship.position, squad.faction) >= LAYOUT.standoff - SCATTER);
        assert.ok(to.station.ship.distanceToPoint(ship.position) > 500);
    }
    // A pilot of the same side who jumps there in the same moment comes out with them.
    lift(caller);
    const joined = mode.launch(caller, to);
    assert.ok(squad.ships.every((ship) => ship.position.distanceTo(joined.position) <= TOGETHER));
});

test('a mothership\'s guns and its alarm reach nobody who has just arrived', () => {
    const { mode } = emptySystem(3);
    const rng = createRng(3);
    let carriers = 0;
    for (const place of mode.places.values()) {
        const carrier = place.zone.world.ships.find((ship) => carrierIdOf(ship) !== null);
        if (!carrier) continue;
        carriers += 1;
        for (const faction of PLAYER_FACTIONS.filter((side) => side !== carrier.faction)) {
            for (let i = 0; i < 40; i++) {
                const spot = chooseArrival(place.zone.world, place.station, faction, LAYOUT, rng);
                const position = scatterAround(place.zone.world, place.station, spot, SCATTER, LAYOUT, rng);
                assert.ok(carrier.distanceToPoint(position) > BATTLE_ROYALE.carrier.alertRange, `${place.planet.id}: ${carrier.distanceToPoint(position).toFixed(0)} m from the mothership`);
            }
        }
    }
    assert.ok(carriers > 0);
});

test('where a ship comes out is the host\'s to say: every device shows it at the spot the host picked', () => {
    const match = createTestMatch(['host', 'ann'], { start: { seed: 5, settings: { intro: 'skip', bots: 'none', events: 'none' } } });
    match.run(3);
    for (const device of match.devices) {
        const mine = serverShipOf(match.server, device.id);
        const shown = shipOf(device.world, device.id);
        assert.ok(shown, `${device.id} has a ship`);
        assert.ok(shown.position.distanceTo(mine.position) < 5, `${device.id}: ${shown.position.distanceTo(mine.position).toFixed(1)} m from where the host has it`);
    }
    // And after a jump: out of warp at the spot the host picked there, on its own device and on that of a pilot who was there to see it.
    const { server } = match;
    const { mode } = server;
    const [hostSeat, annSeat] = ['host', 'ann'].map((id) => mode.contestants.get(id));
    const here = mode.placeOf(hostSeat);
    const next = mode.places.get(mode.map.planets[here.orbit + 1].id);
    lift(annSeat);
    mode.launch(annSeat, next, { warpIn: false });
    hostSeat.jumpReadyAt = 0;
    mode.requestJump(hostSeat, next.planet.id);
    match.run(BATTLE_ROYALE.jump.spool + 3);

    const landed = serverShipOf(server, 'host');
    assert.ok(mode.placeOf(hostSeat) === next, 'the jump was made');
    assert.ok(landed.position.distanceTo(startOf(next.planet.sectorId)) > SCATTER, 'not where the lane ends');
    for (const device of match.devices) {
        for (const id of ['host', 'ann']) {
            const shown = shipOf(device.world, id);
            assert.ok(shown, `${device.id} sees ${id}'s ship`);
            const off = shown.position.distanceTo(serverShipOf(server, id).position);
            assert.ok(off < 5, `${device.id} shows ${id} ${off.toFixed(1)} m from where the host has it`);
        }
    }
});
