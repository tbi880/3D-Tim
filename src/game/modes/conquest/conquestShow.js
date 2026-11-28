import { Quaternion, Vector3 } from 'three';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { createRng, lookRotation } from '../../core/math.js';
import { INTRO_ACT } from '../battleRoyale/introShow.js';

/**
 * The story before a conquest match, as each device stages it while the host counts the
 * seconds down (CONQUEST.intro). Three acts: the fleet of the player's own side drops out of
 * its jump into a system it has never seen, with its reserves all but gone; the system itself -
 * the flight across it, past every planet and the station at each, which mines the planet for
 * whoever holds it (the evacuation's road: introShow.js `Crossing`); and the others who want the
 * same ore - at a station the side holds their fleets drop out of jumps of their own, and the
 * shooting starts. It ends in the streaks of the jump that brings everybody into the match.
 *
 * As in the evacuation's story nobody is in the system yet: there is only an eye that goes in
 * a straight line at a steady pace and never turns.
 *
 * This is only the choreography - where everything is at any moment - so that it can be
 * checked without a screen. ConquestIntroStage.js puts it on the stage.
 */

/** The acts in the order they are played; each one's timing is `CONQUEST.intro[act]`. */
export const CONQUEST_ACT = Object.freeze({ ARRIVAL: 'arrival', ROAD: INTRO_ACT.ROAD, RIVALS: 'rivals' });

export const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

/** A fleet's list ([class, count], ...) as one class for each ship, in order. */
export const listed = (ships) => ships.flatMap(([classId, count]) => Array(count).fill(classId));

/** How much of its scatter off the line of sight a ship right at the eye would keep (see `fleetAhead`). */
const NEAR_NARROWING = 0.35;

/**
 * A fleet laid out ahead of an eye, the flagship (the first of `classes`) farthest and the
 * rest scattered round the line of sight between it and the eye - everything in shares of
 * how far ahead the flagship is, so a fleet of small ships is a small picture seen from near:
 * `distance` of the flagship's own radii (never nearer than `nearest` metres). The flagship is
 * `at` off the line of sight ([sideways, above]); the others at least `clear` aside and up to
 * `spread[0]` more, one side and then the other, up to `spread[1]` above or below, and up to
 * `spread[2]` nearer the eye than the flagship - the nearer, the less far aside.
 * @param {string[]} classes
 * @param {{ seat: Vector3, look: Vector3, right: Vector3, up: Vector3 }} eye where it is seen from
 * @param {{ distance: number, nearest: number, at: number[], clear: number, spread: number[] }} layout
 * @param {() => number} rng
 * @returns {{ ahead: number, places: Vector3[] }} how far ahead the flagship is (metres), and where each ship is
 */
export function fleetAhead(classes, { seat, look, right, up }, layout, rng) {
    const ahead = classes.length > 0 ? Math.max(layout.nearest, SHIP_CLASSES[classes[0]].radius * layout.distance) : layout.nearest;
    const [aside, above, nearer] = layout.spread;
    const scattered = (index) => {
        const [sideways, upwards, depth] = [(index % 2 === 0 ? -1 : 1) * (layout.clear + aside * rng()), (rng() - 0.5) * 2 * above, 1 - nearer * (0.2 + 0.8 * rng())];
        // (The nearer the eye, the less far off its line of sight: a ship that is near is still in the picture.)
        const narrowing = NEAR_NARROWING + (1 - NEAR_NARROWING) * depth;
        return [sideways * narrowing, upwards * narrowing, depth];
    };
    const places = classes.map((classId, index) => {
        const offset = index === 0 ? [layout.at[0], layout.at[1], 1] : scattered(index);
        return seat.clone().addScaledVector(right, offset[0] * ahead).addScaledVector(up, offset[1] * ahead).addScaledVector(look, offset[2] * ahead);
    });
    return { ahead, places };
}

/**
 * An eye off a station: where it sits and which way it looks, from a timing's `seat` and
 * `lookAt` (both in the station's axes as a ship flying in to dock has them: [sideways, above,
 * back down the approach lane], metres), and where the ring of whoever holds the station hangs
 * (`ring`: `at` in the station's own axes, over its tower, and its `radius`).
 * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} station where the station stands (station.js `stationPose`)
 * @param {{ seat: number[], lookAt: number[], ring: { at: number[], radius: number } }} timing
 * @returns {{ seat: Vector3, look: Vector3, view: Quaternion, right: Vector3, up: Vector3, mark: { position: Vector3, radius: number } }}
 */
export function eyeAtStation(station, timing) {
    const { lane } = station;
    // (A station's own +z is the way ships fly in to dock: its lane.)
    const stationRight = new Vector3(1, 0, 0).applyQuaternion(station.quaternion).negate();
    const stationUp = new Vector3(0, 1, 0).applyQuaternion(station.quaternion);
    const at = ([sideways, above, back]) => station.position.clone()
        .addScaledVector(stationRight, sideways).addScaledVector(stationUp, above).addScaledVector(lane, -back);
    const seat = at(timing.seat);
    const look = at(timing.lookAt).sub(seat).normalize();
    const view = lookRotation(look, new Quaternion());
    return {
        seat, look, view,
        right: new Vector3(1, 0, 0).applyQuaternion(view),
        up: new Vector3(0, 1, 0).applyQuaternion(view),
        mark: { position: new Vector3().fromArray(timing.ring.at).applyQuaternion(station.quaternion).add(station.position), radius: timing.ring.radius },
    };
}

/**
 * Act one: the arrival. The eye looks into the system and drifts that way; the ships of the
 * player's own side drop out of warp ahead of it, one after another - each comes in from behind
 * the eye as a streak, past it, and stops - and then they hang there on idling engines: this is
 * as far as what they have left has brought them.
 */
export class Arrival {
    /**
     * @param {object} options
     * @param {object} options.timing CONQUEST.intro.arrival
     * @param {string} options.side the player's own side: whose fleet it is
     */
    constructor({ timing, side }) {
        this.seconds = timing.seconds;
        this.timing = timing;
        this.side = side;
        this.seat = new Vector3().fromArray(timing.seat);
        this.look = new Vector3().fromArray(timing.look).normalize();
        this.view = lookRotation(this.look, new Quaternion());
        const right = new Vector3(1, 0, 0).applyQuaternion(this.view);
        const up = new Vector3(0, 1, 0).applyQuaternion(this.view);

        const classes = listed(timing.fleets[side] ?? []);
        const [first, last] = timing.lands;
        // (Always the same scatter.)
        const { places } = fleetAhead(classes, { seat: this.seat, look: this.look, right, up }, timing, createRng(3511));
        /** Every ship of the fleet, the flagship first: where it stops, and the second it does. */
        this.ships = classes.map((classId, index) => {
            const share = classes.length > 1 ? index / (classes.length - 1) : 0;
            return { classId, faction: side, position: places[index], landsAt: timing.seconds * (first + (last - first) * share) };
        });
    }

    /** Where the eye is: drifting into the system, slowly. */
    placeViewer(elapsed, position, quaternion) {
        position.copy(this.seat).addScaledVector(this.look, this.timing.drift * elapsed);
        quaternion.copy(this.view);
    }

    /**
     * Where a ship of the fleet is (its place once it has stopped: the streak of its arrival is
     * the scene's to draw), written into `position` and `quaternion`.
     * @returns {{ due: boolean, left: number }} whether its arrival has begun (before that it is
     *   not there at all), and the seconds until it stops (0: it has)
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        position.copy(ship.position).addScaledVector(this.look, this.timing.creep * Math.max(0, elapsed - ship.landsAt));
        quaternion.copy(this.view);
        return { due: elapsed >= ship.landsAt - this.timing.warp, left: Math.max(0, ship.landsAt - elapsed) };
    }

    /** 0..1 how dark the screen is: up from black as the story starts, and dark again before the next act. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.seconds - dark)) / dark));
    }
}

/** Seconds a ship that is hit takes to be lost, at the least, after the firing starts. */
const FIRST_FALL = 0.3;

/**
 * Act three: the rivals. The eye sits off a station the player's own side holds - its ring is
 * whole over the station - just behind the side's ships, which hold station there. The fleets
 * of the other sides drop out of warp beyond them, across the picture from either side; then everybody opens fire, a
 * ship falls on either side, and the picture goes out in the streaks of a jump.
 */
export class Standoff {
    /**
     * @param {object} options
     * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} options.station where the station stands (station.js `stationPose`)
     * @param {object} options.timing CONQUEST.intro.rivals
     * @param {number} options.warp seconds of jump streaks it ends in (CONQUEST.intro.warp)
     * @param {string} options.holder the side that holds the station: the player's own
     * @param {string[]} options.sides every side of a match (PLAYER_FACTIONS); those that are not the holder are the rivals
     */
    constructor({ station, timing, warp, holder, sides }) {
        this.seconds = timing.seconds;
        this.timing = timing;
        this.streaks = warp;
        this.holder = holder;
        const eye = eyeAtStation(station, timing);
        Object.assign(this, { seat: eye.seat, look: eye.look, view: eye.view });
        /** Where the holder's ring hangs: over the station's tower. */
        this.mark = eye.mark;
        const { right: viewRight, up: viewUp } = eye;
        // Always the same scatter.
        const rng = createRng(2617);
        const [fallsFirst, fallsLast] = timing.falls;
        const lastOf = (ships) => ships.at(-1);
        const { own, others } = timing;

        /** Every ship of the act, in order: the holder's first, then each rival fleet's. */
        this.ships = [];
        // The holder's ships: in front of the eye, as near as shows them (a fleet of small ships is seen from near).
        const ownClasses = listed(own.ships[holder] ?? []);
        const { ahead, places } = fleetAhead(ownClasses, eye, own, rng);
        // The rivals: beyond them, each fleet round its flagship, which stands off the line of sight on its own side.
        const rivals = sides.filter((faction) => faction !== holder);
        const centres = rivals.map((faction, wing) => {
            const [sideways, above] = others.at[wing % others.at.length];
            // (A big flagship stands farther off: it is not to fill the picture.)
            const flagship = SHIP_CLASSES[others.ships[faction]?.[0]?.[0]];
            const beyond = Math.max(ahead + others.gap, (flagship?.radius ?? 0) * others.distance);
            return this.seat.clone().addScaledVector(this.look, beyond).addScaledVector(viewRight, sideways * beyond).addScaledVector(viewUp, above * beyond);
        });
        const middle = (points) => points.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(Math.max(1, points.length));
        const ownCentre = middle(places);
        const theirCentre = centres.length > 0 ? middle(centres) : ownCentre.clone().addScaledVector(this.look, others.gap);
        // Noses to each other, across the gap.
        const facingThem = lookRotation(theirCentre.clone().sub(ownCentre).normalize(), new Quaternion(), viewUp);
        const guard = ownClasses.map((classId, index) => ({ classId, position: places[index], faction: holder, own: true, quaternion: facingThem, landsAt: null, fallsAt: null }));
        // (The flagship stays: it is a small one that is lost.)
        if (guard.length > 1) lastOf(guard).fallsAt = timing.seconds * fallsLast;
        this.ships.push(...guard);
        this.guards = guard.length;

        const [first, last] = others.lands;
        const arrivals = [];
        rivals.forEach((faction, wing) => {
            // Level across the picture towards the middle of it, the nose only a little towards the eye: a ship
            // that drops out of warp is a streak kilometres long along its nose, and that is not to go through the eye.
            const inward = viewRight.clone().multiplyScalar(ownCentre.clone().sub(centres[wing]).dot(viewRight) < 0 ? -1 : 1);
            const facingUs = lookRotation(inward.addScaledVector(this.look, -others.nose).normalize(), new Quaternion(), viewUp);
            const [x, y, z] = others.spread;
            const ships = listed(others.ships[faction] ?? []).map((classId, index) => {
                // The escorts stand round their flagship, and nearer the eye than it: where they can be seen.
                const offset = index === 0 ? [0, 0, 0] : [(rng() - 0.5) * 2 * x, (rng() - 0.5) * 2 * y, -rng() * z];
                const position = centres[wing].clone().addScaledVector(viewRight, offset[0]).addScaledVector(viewUp, offset[1]).addScaledVector(this.look, offset[2]);
                return { classId, position, faction, own: false, quaternion: facingUs, landsAt: 0, fallsAt: null };
            });
            if (ships.length > 1 && wing === 0) lastOf(ships).fallsAt = timing.seconds * fallsFirst;
            arrivals.push(...ships);
        });
        // One fleet's flagship, then the other's, then their escorts turn about: both are there before either is whole.
        arrivals
            .map((ship, index) => ({ ship, turn: arrivals.filter((other, before) => before < index && other.faction === ship.faction).length }))
            .sort((a, b) => a.turn - b.turn)
            .forEach(({ ship }, order, all) => {
                ship.landsAt = timing.seconds * (first + (last - first) * (all.length > 1 ? order / (all.length - 1) : 0));
            });
        this.ships.push(...arrivals);
        /** When the firing starts: once the last of them is there. */
        this.fireAt = Math.max(timing.seconds * timing.fire.from, ...arrivals.map((ship) => ship.landsAt));
        for (const ship of this.ships) if (ship.fallsAt !== null) ship.fallsAt = Math.max(ship.fallsAt, this.fireAt + FIRST_FALL);
    }

    /** Where the eye is: closing on the standoff, slowly. */
    placeViewer(elapsed, position, quaternion) {
        position.copy(this.seat).addScaledVector(this.look, this.timing.drift * elapsed);
        quaternion.copy(this.view);
    }

    /**
     * Where a ship is, written into `position` and `quaternion` (one that is arriving: where it
     * stops - the streak of its arrival is the scene's to draw).
     * @returns {{ due: boolean, left: number, fallen: boolean }} whether it is there yet (one of the
     *   holder's always is; a rival from the moment its arrival begins), the seconds until it
     *   stops (0: it has), and whether it has been shot down
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        position.copy(ship.position);
        quaternion.copy(ship.quaternion);
        const fallen = ship.fallsAt !== null && elapsed >= ship.fallsAt;
        if (ship.own) return { due: true, left: 0, fallen };
        return { due: elapsed >= ship.landsAt - this.timing.others.warp, left: Math.max(0, ship.landsAt - elapsed), fallen };
    }

    /**
     * Who is firing at whom at this moment: `fire(from, to)` is called with the two ships' places
     * in `ships` for every beam. Each of the holder's fires at one of the rivals and each rival
     * at one of the holder's - at whichever is next to fall, while one is - in bursts, each to
     * its own beat.
     */
    shots(elapsed, fire) {
        if (elapsed < this.fireAt) return;
        const { rate } = this.timing.fire;
        const standing = (index) => this.ships[index].fallsAt === null || elapsed < this.ships[index].fallsAt;
        const bursting = (index) => ((elapsed * rate + index * 0.37) % 1) < 0.55;
        const targetAmong = (from, to, turn) => {
            let doomed = -1;
            const live = [];
            for (let index = from; index < to; index++) {
                if (!standing(index)) continue;
                live.push(index);
                if (this.ships[index].fallsAt !== null && (doomed < 0 || this.ships[index].fallsAt < this.ships[doomed].fallsAt)) doomed = index;
            }
            if (live.length === 0) return -1;
            // Two in three at the one that is about to fall; the rest spread over the others.
            return doomed >= 0 && turn % 3 !== 2 ? doomed : live[turn % live.length];
        };
        for (let index = 0; index < this.ships.length; index++) {
            if (!standing(index) || !bursting(index)) continue;
            const target = index < this.guards ? targetAmong(this.guards, this.ships.length, index) : targetAmong(0, this.guards, index);
            if (target >= 0) fire(index, target);
        }
    }

    /** 0..1 strength of the jump's streaks: nothing until the last moments, then all the way. */
    warp(elapsed) {
        const share = (elapsed - (this.seconds - this.streaks)) / this.streaks;
        return share <= 0 ? 0 : Math.min(1, share) ** 2;
    }

    /** 0..1 how dark the screen is: up from black as the picture cuts to the station. The jump takes it at the end, not the dark. */
    fade(elapsed) {
        return Math.max(0, 1 - elapsed / this.timing.cut);
    }
}
