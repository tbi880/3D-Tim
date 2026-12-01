import { Vector3 } from 'three';
import { WORLD } from '../../config/gameConfig.js';
import { randomUnitVector } from '../../core/math.js';
import { SOLID_KINDS } from '../../core/systems/collisions.js';
import { areHostile } from '../../core/systems/damage.js';

/**
 * Where ships drop out of warp at a planet.
 *
 * Not at one spot: whoever knew the spot could wait at it with their guns trained on it. A
 * ship comes out somewhere in a wide field round the station - an arc of the sky on the side
 * its approach lane leaves by, outside the ring (`BATTLE_ROYALE.jump.arrival`) - at a spot
 * the host's device picks then and there: clear of every hull and rock, and out of reach of
 * every ship that would fire on it, with a straight run to the station's dock that nothing
 * stands in - where the place has such a spot (the nearest thing to it, where it has not).
 * Every device is told where by the ship itself, as it is of any ship: nothing of this is
 * worked out twice.
 *
 * Ships of one side that arrive together - a side entering the system, a squad of
 * reinforcements, comrades who jump within a few seconds of each other - come out together:
 * the first of them picks the spot (BattleRoyaleMode.arrivalPoint remembers it for a moment),
 * and each is put a little way off it (`scatterAround`).
 */

/** How many spots round a meeting point are tried for one with room for a ship. */
const SCATTER_TRIES = 8;
/** How much flatter than a ball the scatter of ships that arrive together is. */
const SCATTER_FLATTENING = 0.3;

/** How far apart the points of a run are at which its distance to the hulls is measured (metres). */
const RUN_STEP = 50;

const scratchSpot = new Vector3();
const scratchOffset = new Vector3();
const scratchRun = new Vector3();
const scratchPoint = new Vector3();
const scratchDoorstep = new Vector3();
const scratchLocal = [0, 0, 0];

const between = ([least, most], rng) => least + (most - least) * rng();

/**
 * A spot of the arrival field, by chance. In the station's own axes the field is a piece of a
 * thick ring lying round the station: `distance` metres from its middle, `arc` radians either
 * side of the far end of the approach lane (the station's -z), `height` metres over the plane
 * of its ring.
 * @param {{ toWorld: (local: number[], out: Vector3) => Vector3 }} station the planet's station (station.js)
 * @param {object} layout BATTLE_ROYALE.jump.arrival
 * @param {() => number} rng 0..1
 */
export function arrivalSpot(station, layout, rng, out = new Vector3()) {
    const angle = (rng() * 2 - 1) * layout.arc;
    const distance = between(layout.distance, rng);
    scratchLocal[0] = Math.sin(angle) * distance;
    scratchLocal[1] = between(layout.height, rng);
    scratchLocal[2] = -Math.cos(angle) * distance;
    return station.toWorld(scratchLocal, out);
}

/**
 * Metres of open space round `point`: to the nearest hull (any ship's, a station's or the
 * stargate's - a great hull's as its model shows it: Ship.solidDistance) or rock. Nothing
 * further off than `limit` is measured exactly.
 * @param {import('../../core/World.js').World} world
 */
export function roomAt(world, point, limit = Infinity) {
    let room = Infinity;
    for (const ship of world.ships) {
        if (ship.alive) room = Math.min(room, ship.solidDistance(point, limit));
    }
    for (const rock of world.obstacles) {
        if (rock.alive) room = Math.min(room, rock.position.distanceTo(point) - rock.radius);
    }
    return room;
}

/**
 * Metres from `point` to the nearest hull that would fire on a ship of `faction`: another
 * side's pilot, a garrison, a mothership or its guns - seen or hidden, landed or still
 * dropping out of warp. Infinity when there is none.
 * @param {import('../../core/World.js').World} world
 */
export function threatAt(world, point, faction, limit = Infinity) {
    const arriving = { faction };
    let nearest = Infinity;
    for (const ship of world.ships) {
        if (ship.alive && areHostile(arriving, ship)) nearest = Math.min(nearest, ship.distanceToPoint(point, limit));
    }
    return nearest;
}

/**
 * True when the straight line from `from` to `to` keeps `margin` metres from every hull of
 * the kind ships fly round: a station, the stargate, a ship of the line. Fighters are not
 * counted (they will have moved), nor are rocks: where a planet has a field of them it lies
 * all round the station, and no straight line through it is clear of every one - a pilot
 * steers round a rock there wherever they came from.
 * @param {import('../../core/World.js').World} world
 */
export function isClearRun(world, from, to, margin) {
    const length = from.distanceTo(to);
    if (length < 1e-6) return true;
    scratchRun.copy(to).sub(from).multiplyScalar(1 / length);
    for (const ship of world.ships) {
        if (!ship.alive || !SOLID_KINDS.has(ship.cls.kind)) continue;
        // (Only the stretch of the line that passes the hull's whole bulk needs a close look.)
        const nearest = Math.min(length, Math.max(0, scratchPoint.copy(ship.position).sub(from).dot(scratchRun)));
        const reach = ship.solidRadius + margin;
        if (scratchPoint.copy(from).addScaledVector(scratchRun, nearest).distanceTo(ship.position) > reach) continue;
        for (let along = Math.max(0, nearest - reach); along <= Math.min(length, nearest + reach); along += RUN_STEP) {
            if (ship.solidDistance(scratchPoint.copy(from).addScaledVector(scratchRun, along), margin) < margin) return false;
        }
    }
    return true;
}

/**
 * The dock's doorstep: the point `layout.doorstep` metres down the approach lane from the
 * dock's mouth, where a ship that did not come up the lane lines up on the door.
 * @param {{ mouth: Vector3, berth: Vector3 }} station the planet's station
 */
export function doorstepOf(station, layout, out = new Vector3()) {
    // (The berth is on the lane, just short of the door: the two give the lane's direction.)
    scratchOffset.copy(station.mouth).sub(station.berth).normalize();
    return out.copy(station.mouth).addScaledVector(scratchOffset, -layout.doorstep);
}

/**
 * True when a ship at `point` has a clear way in to the dock: a straight run to the dock's
 * doorstep (`layout.doorstep` metres down the approach lane from its mouth, where a ship
 * lines up on the door), and one towards the mouth itself as far as the doorstep is from it.
 * @param {{ mouth: Vector3, berth: Vector3 }} station the planet's station
 * @param {object} layout BATTLE_ROYALE.jump.arrival
 */
export function hasWayIn(world, station, point, layout) {
    if (!isClearRun(world, point, doorstepOf(station, layout, scratchDoorstep), layout.runClearance)) return false;
    const toMouth = point.distanceTo(station.mouth);
    if (toMouth <= layout.doorstep) return true;
    scratchDoorstep.copy(point).lerp(station.mouth, 1 - layout.doorstep / toMouth);
    return isClearRun(world, point, scratchDoorstep, layout.runClearance);
}

/** True when a ship at `point` is well inside the sector's soft edge (WORLD.arenaRadius). */
const insideSector = (point, edge) => point.length() <= WORLD.arenaRadius - edge;

/**
 * Metres between the straight line from `from` to `to` and the nearest rock (its surface);
 * nothing further off than `limit` is told apart.
 * @param {import('../../core/World.js').World} world
 */
export function rockRoomAlong(world, from, to, limit = Infinity) {
    const length = from.distanceTo(to);
    scratchRun.copy(to).sub(from).multiplyScalar(length > 1e-6 ? 1 / length : 0);
    let room = limit;
    for (const rock of world.obstacles) {
        if (!rock.alive) continue;
        const along = Math.min(length, Math.max(0, scratchPoint.copy(rock.position).sub(from).dot(scratchRun)));
        room = Math.min(room, scratchPoint.copy(from).addScaledVector(scratchRun, along).distanceTo(rock.position) - rock.radius);
    }
    return room;
}

/**
 * Picks where a ship of `faction` (or the first of several that arrive together) drops out
 * of warp. A good spot is inside the sector, has `clearance` metres of open space round it,
 * no hostile hull within `standoff` metres and a clear way in to the dock (hasWayIn). The
 * first good spot tried is taken if no rock is near its run to the dock either
 * (`runClearance`); at a planet with a field of rocks few runs are that clear, and of the
 * first `picks` good spots the one whose run keeps furthest from the rocks is taken. If none
 * of `tries` spots is good, the one that comes nearest to it: room first, then as far from
 * the nearest hostile hull as can be had, then the way in.
 * @param {import('../../core/World.js').World} world the planet's world
 * @param {object} station the planet's station (station.js)
 * @param {string} faction the side that arrives
 * @param {object} layout BATTLE_ROYALE.jump.arrival
 * @param {() => number} rng 0..1
 * @returns {Vector3}
 */
export function chooseArrival(world, station, faction, layout, rng) {
    const spot = new Vector3();
    const best = new Vector3();
    let bestScore = -Infinity;
    const good = new Vector3();
    let goodSpots = 0;
    let goodRockRoom = -Infinity;
    for (let attempt = 0; attempt < layout.tries && goodSpots < layout.picks; attempt++) {
        arrivalSpot(station, layout, rng, spot);
        const hasRoom = insideSector(spot, layout.edge) && roomAt(world, spot, layout.clearance) >= layout.clearance;
        const threat = Math.min(layout.standoff, threatAt(world, spot, faction, layout.standoff));
        const wayIn = hasRoom && hasWayIn(world, station, spot, layout);
        if (hasRoom && wayIn && threat >= layout.standoff) {
            goodSpots += 1;
            const rockRoom = rockRoomAlong(world, spot, doorstepOf(station, layout, scratchDoorstep), layout.runClearance);
            if (rockRoom > goodRockRoom) {
                goodRockRoom = rockRoom;
                good.copy(spot);
            }
            if (rockRoom >= layout.runClearance) break;
            continue;
        }
        // (A spot with room always beats one without, however near the guns; of two as safe, the one with a way in.)
        const score = (hasRoom ? layout.standoff * 2 : 0) + threat + (wayIn ? layout.standoff * 0.25 : 0);
        if (score > bestScore) {
            bestScore = score;
            best.copy(spot);
        }
    }
    return goodSpots > 0 ? good : best;
}

/**
 * Where one of the ships that arrive together at `centre` is put: up to `scatter` metres off
 * it (flattened, so they come out side by side more than stacked), at the first spot tried
 * with `clearance` metres of open space round it and a clear way in to the dock - the
 * roomiest of them, if none is both.
 * @param {import('../../core/World.js').World} world
 * @param {object} station the planet's station (station.js)
 * @param {Vector3} centre the spot they arrive at (chooseArrival)
 * @param {number} scatter BATTLE_ROYALE.jump.scatter
 * @param {object} layout BATTLE_ROYALE.jump.arrival
 * @param {() => number} rng 0..1
 * @returns {Vector3}
 */
export function scatterAround(world, station, centre, scatter, layout, rng) {
    const clearance = layout.shipClearance;
    const best = new Vector3();
    let bestRoom = -Infinity;
    for (let attempt = 0; attempt < SCATTER_TRIES; attempt++) {
        randomUnitVector(rng, scratchOffset);
        scratchOffset.y *= SCATTER_FLATTENING;
        scratchSpot.copy(centre).addScaledVector(scratchOffset, scatter * (0.3 + rng() * 0.7));
        const room = Math.min(clearance, roomAt(world, scratchSpot, clearance));
        const wayIn = room >= clearance && hasWayIn(world, station, scratchSpot, layout);
        if (room > bestRoom) {
            bestRoom = room;
            best.copy(scratchSpot);
        }
        if (wayIn) return best.copy(scratchSpot);
    }
    return best;
}
