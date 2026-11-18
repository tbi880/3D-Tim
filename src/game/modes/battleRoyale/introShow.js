import { Quaternion, Vector3 } from 'three';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { createRng, lookRotation } from '../../core/math.js';

/**
 * The story before a battle royale, as each device stages it while the host counts the
 * seconds down (BATTLE_ROYALE.intro). Four acts. The first two are the ending's two in reverse
 * (gateCeremony.js, systemFall.js): the dying sun, with the ships of every side running from
 * it and one that did not get away; then the stargate at the last planet, asleep, and the
 * fleets that guard it. The last two are what a side has to do about it: the road out, past
 * every planet and the station at each, which is worth taking; and the last stand, where the
 * side that holds the stargate's station when the countdown ends goes through - and it ends in
 * the streaks of the jump that brings everybody into the system.
 *
 * Nobody is in the system yet: there is no ship of the player's own, only an eye that goes
 * in a straight line at a steady pace and never turns (a view that turns by itself, or that
 * speeds up and slows down, is what makes people sick in a headset; the head is free to look
 * round).
 *
 * This is only the choreography - which act is on, where everything is, how the gate shows -
 * so that it can be checked without a screen. The presenter puts it on the stage (introStage.js).
 */

export const INTRO_ACT = Object.freeze({ FALL: 'fall', GATE: 'gate', ROAD: 'road', STAND: 'stand' });
/** The acts in the order they are played; each one's timing is `BATTLE_ROYALE.intro[act]`. */
export const INTRO_ACTS = Object.freeze([INTRO_ACT.FALL, INTRO_ACT.GATE, INTRO_ACT.ROAD, INTRO_ACT.STAND]);

const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

/**
 * 0..1 how far the tide has drawn a hull out, `share` of the way through the time it takes:
 * slowly at first and faster and faster, so that it is still gathering speed when the hull
 * gives - and the tearing apart (scene/effects/tidalRip.js) goes on from there without a pause.
 */
const drawnOut = (share) => Math.min(1, Math.max(0, share)) ** 2;

/**
 * Where the story stands `elapsed` seconds in.
 * @param {number} elapsed
 * @param {object} timing BATTLE_ROYALE.intro
 * @returns {{ act: string, at: number, line: number, sides: boolean }} the act that is on and the seconds
 *   into it, the line of the story that is up (0 the first), and whether the sides are shown yet
 */
export function introMoment(elapsed, timing) {
    const time = Math.min(timing.seconds, Math.max(0, elapsed));
    let act = INTRO_ACTS[0];
    let at = time;
    for (const next of INTRO_ACTS.slice(1)) {
        if (at < timing[act].seconds) break;
        at -= timing[act].seconds;
        act = next;
    }
    let line = 0;
    for (let index = 0; index < timing.lines.length; index++) {
        if (time >= timing.lines[index]) line = index;
    }
    return { act, at, line, sides: time >= timing.sides };
}

/**
 * The device's own clock of the story. The host says how many whole seconds are left, a few
 * times a second; between its words this clock runs by itself, so the picture moves smoothly,
 * and each word pulls it back if it has strayed - a device that was slow to draw, or whose
 * page was in the background, shows what everybody else is looking at.
 */
export class IntroClock {
    /**
     * @param {number} seconds the story's length (BATTLE_ROYALE.intro.seconds)
     * @param {number} [slack] seconds this clock may be off the host's word before it is put right
     */
    constructor(seconds, slack = 0.3) {
        this.seconds = seconds;
        this.slack = slack;
        this.elapsed = 0;
    }

    /** The host says `left` seconds are left, rounded up to a whole one: so the story is between `seconds - left` and a second more in. */
    hear(left) {
        if (!Number.isFinite(left)) return;
        const earliest = this.seconds - left;
        this.elapsed = Math.min(this.seconds, Math.max(0, Math.min(earliest + 1 + this.slack, Math.max(earliest - this.slack, this.elapsed))));
    }

    advance(dt) {
        this.elapsed = Math.min(this.seconds, this.elapsed + Math.max(0, dt));
    }
}

const scratch = new Vector3();

/**
 * Act one: the dying sun. The eye looks at the black hole and drifts towards it; the ships
 * come out of the depth, straight at it and past, under full burn; and far ahead one hangs
 * nose-out with its engines burning, goes backwards all the same, is drawn out and torn apart.
 */
export class Exodus {
    /**
     * @param {object} timing BATTLE_ROYALE.intro.fall
     */
    constructor(timing) {
        this.seconds = timing.seconds;
        this.timing = timing;
        /** Unit direction of the black hole: the line of sight, and the way everything falls. */
        this.hole = new Vector3().fromArray(timing.hole).normalize();
        this.seat = new Vector3().fromArray(timing.seat);
        this.view = lookRotation(this.hole, new Quaternion());
        /** A ship running from the hole: nose straight out of it. */
        this.fleeing = lookRotation(this.hole.clone().negate(), new Quaternion());
        const right = new Vector3(1, 0, 0).applyQuaternion(this.view);
        const up = new Vector3(0, 1, 0).applyQuaternion(this.view);

        // The runners: each on its own line beside the line of sight, passing the eye in turn. Always the same scatter.
        const rng = createRng(7919);
        const count = timing.cast.length;
        const [nearest, farthest] = timing.clear;
        const [first, last] = timing.passes;
        this.ships = timing.cast.map(([classId], index) => {
            const share = count > 1 ? index / (count - 1) : 0.5;
            // Round the line of sight by the golden angle, so no two come down the same side one after the other.
            const angle = index * 2.39996 + rng() * 0.6;
            const aside = nearest + (farthest - nearest) * rng() + SHIP_CLASSES[classId].radius;
            return {
                offset: new Vector3().addScaledVector(right, Math.cos(angle) * aside).addScaledVector(up, Math.sin(angle) * aside * 0.7),
                passesAt: timing.seconds * (first + (last - first) * share),
            };
        });

        const [sideways, above, ahead] = timing.straggler.from;
        this.straggler = this.seat.clone().addScaledVector(right, sideways).addScaledVector(up, above).addScaledVector(this.hole, ahead);
        this.tornAt = timing.straggler.torn * timing.seconds;
    }

    /** Where the eye is: creeping towards the hole, like everything. */
    placeViewer(elapsed, position, quaternion) {
        position.copy(this.seat).addScaledVector(this.hole, this.timing.drift * elapsed);
        quaternion.copy(this.view);
    }

    /**
     * Where one of the runners is. Returns true once it is well past the eye (and is gone).
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        // Metres ahead of the eye's first place, along the line of sight; it comes down to nothing and goes on behind.
        const ahead = this.timing.speed * (ship.passesAt - elapsed);
        position.copy(this.seat).add(ship.offset).addScaledVector(this.hole, ahead);
        quaternion.copy(this.fleeing);
        return ahead < -this.timing.behind;
    }

    /**
     * Where the one that did not get away is.
     * @returns {{ tidal: number, torn: boolean }} how far it is drawn out (0..1), and whether it has been torn apart
     */
    placeStraggler(elapsed, position, quaternion) {
        const { pull, stretch } = this.timing.straggler;
        position.copy(this.straggler).addScaledVector(this.hole, 0.5 * pull * elapsed * elapsed);
        quaternion.copy(this.fleeing);
        const torn = elapsed >= this.tornAt;
        return { tidal: torn ? 1 : drawnOut((elapsed - (this.tornAt - stretch)) / stretch), torn };
    }

    /** Metres per second the straggler is falling at: what its wreck keeps. */
    fallSpeed(elapsed) {
        return this.timing.straggler.pull * elapsed;
    }

    /** 0..1 how dark the screen is: up from black as the story starts, and dark again before the next act. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.seconds - dark)) / dark));
    }
}

/**
 * Act two: the way out. The eye sits back down the road to the stargate, a little to one side
 * and below it, and closes on it slowly. The two fleets that guard the gate wait either side
 * of the road, noses to the gate and half turned on each other; the pirates lie low under the
 * eye. The gate is asleep, and stirs once.
 */
export class GateVigil {
    /**
     * @param {object} options
     * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} options.gate where the gate stands (station.js `gatePose`)
     * @param {object} options.timing BATTLE_ROYALE.intro.gate
     * @param {{ asleep: number }} options.charge BATTLE_ROYALE.gate.charge
     */
    constructor({ gate, timing, charge }) {
        this.seconds = timing.seconds;
        this.timing = timing;
        this.asleep = charge.asleep;
        const { lane } = gate;
        const right = new Vector3(1, 0, 0).applyQuaternion(gate.quaternion);
        const up = new Vector3(0, 1, 0).applyQuaternion(gate.quaternion);
        const at = ([sideways, above, back]) => gate.position.clone()
            .addScaledVector(right, sideways).addScaledVector(up, above).addScaledVector(lane, -back);
        const inGateAxes = ([x, y, z]) => new Vector3().addScaledVector(right, x).addScaledVector(up, y).addScaledVector(lane, z);

        this.seat = at(timing.seat);
        this.look = gate.position.clone().sub(this.seat).normalize();
        this.view = lookRotation(this.look, new Quaternion());
        /** Unit direction of the black hole, far off: back the way everybody will come. */
        this.hole = inGateAxes(timing.hole).normalize();

        // The fleets: each scattered in its own box, always the same way; the big hulls stand where the list puts them first.
        const rng = createRng(4273);
        /** Every ship of the act, in order: { faction, classId, position, quaternion }. */
        this.ships = [];
        for (const [faction, fleet] of Object.entries(timing.fleets)) {
            const [sideways] = fleet.at;
            // Nose to the gate, turned towards the road between the fleets (those on it look straight ahead).
            const turn = Math.abs(sideways) < 200 ? 0 : -Math.sign(sideways) * timing.inward;
            const heading = lane.clone().multiplyScalar(Math.cos(turn)).addScaledVector(right, Math.sin(turn)).normalize();
            const quaternion = lookRotation(heading, new Quaternion(), up);
            const classes = fleet.ships.flatMap(([classId, count]) => Array(count).fill(classId));
            classes.forEach((classId, index) => {
                const [x, y, z] = fleet.spread;
                // The first of a fleet (its biggest) holds the middle; the rest stand round it.
                const offset = index === 0 ? [0, 0, 0] : [(rng() - 0.5) * 2 * x, (rng() - 0.5) * 2 * y, (rng() - 0.5) * 2 * z];
                const position = at([fleet.at[0] + offset[0], fleet.at[1] + offset[1], fleet.at[2] + offset[2]]);
                this.ships.push({ faction, classId, position, quaternion });
            });
        }
    }

    /** Where the eye is: closing on the gate, slowly. */
    placeViewer(elapsed, position, quaternion) {
        position.copy(this.seat).addScaledVector(this.look, this.timing.drift * elapsed);
        quaternion.copy(this.view);
    }

    /** Where a ship of the fleets is: holding station, creeping forward on idling engines. */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        scratch.set(0, 0, -1).applyQuaternion(ship.quaternion);
        position.copy(ship.position).addScaledVector(scratch, GateVigil.CREEP * elapsed);
        quaternion.copy(ship.quaternion);
    }

    /**
     * How the gate shows `elapsed` seconds in, written into `field` (World `gateField`): asleep,
     * but for the moment the story comes to it - then its field swells and a flash runs through it.
     */
    field(elapsed, field) {
        const { stir } = this.timing;
        const since = elapsed - stir.at * this.seconds;
        // Up quickly, down slowly.
        const swell = since < 0 ? 0 : smooth(since / 0.5) * (1 - smooth((since - 0.5) / stir.seconds));
        field.open = 0;
        field.shut = 0;
        field.charge = this.asleep + (stir.charge - this.asleep) * swell;
        field.pulse = since < 0 ? 0 : Math.exp(-since * 2.2);
        field.faction = null;
        return field;
    }

    /** 0..1 how dark the screen is: up from black as the picture cuts to the gate, and dark again before the next act. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.seconds - dark)) / dark));
    }
}

/** Metres per second the waiting fleets creep forward. */
GateVigil.CREEP = 6;

/** A point on the smooth curve from `from` to `to` (0..1 along it), leaving at slope `out` and arriving at slope `into`. */
const hermite = (from, to, out, into, share) => {
    const t2 = share * share;
    const t3 = t2 * share;
    return (2 * t3 - 3 * t2 + 1) * from + (t3 - 2 * t2 + share) * out + (-2 * t3 + 3 * t2) * to + (t3 - t2) * into;
};

/**
 * Act three: the road out. The eye leaves the black hole and crosses the whole system, from the
 * innermost planet to the last, in a straight line, looking half ahead and half at the planets
 * that lie beside that line: each comes into the picture small, crosses it and falls behind.
 * The eye hurries from planet to planet and slows right down by each - speeding up and slowing
 * down gently, never turning.
 *
 * Only the sky moves (`World.skyTravel` carries the eye past the planets); the eye itself
 * stays where it is. By each planet hangs its station - a hull placed on the line of sight to a
 * point beside the planet, as near as makes it a good part of the planet's width, so it grows
 * and passes with its planet - and round the station a ring fills in the colour of the
 * player's side as the eye comes up to it, whole as the planet reaches the middle: taken.
 *
 * Only a few stations stand at any moment (`hulls`): one whose planet is behind the eye becomes
 * one further down the road, far off and small still. The stargate hangs by the last one.
 */
export class Crossing {
    /**
     * @param {object} options
     * @param {object} options.timing BATTLE_ROYALE.intro.road
     * @param {{ direction: number[], distanceKm: number, radiusKm: number }[]} options.planets the planets in the sector's sky, innermost first
     * @param {number} options.stationSize metres across a station (its model's width)
     * @param {number} options.gateSize metres across the stargate
     * @param {{ asleep: number, lastStand: number }} options.charge BATTLE_ROYALE.gate.charge
     */
    constructor({ timing, planets, stationSize, gateSize, charge }) {
        this.seconds = timing.seconds;
        this.timing = timing;
        this.charge = charge;
        this.heading = new Vector3().fromArray(timing.heading).normalize();
        this.look = new Vector3().fromArray(timing.look).normalize();
        this.view = lookRotation(this.look, new Quaternion());
        const right = new Vector3(1, 0, 0).applyQuaternion(this.view);
        const up = new Vector3(0, 1, 0).applyQuaternion(this.view);
        /** How a station is turned: the plane of its ring tipped towards the eye, so it is seen as a ring. */
        const axis = up.clone().multiplyScalar(Math.cos(timing.station.tilt)).addScaledVector(this.look, -Math.sin(timing.station.tilt)).normalize();
        this.turned = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis);
        /** The stargate faces the eye: its ring is seen whole. */
        this.gateTurned = lookRotation(this.look.clone().negate(), new Quaternion(), up);
        /** Where the black hole is, in kilometres. */
        this.holeAt = new Vector3().fromArray(timing.hole.at);

        const beside = ([x, y, z], radiusKm) => new Vector3(x, y, z).multiplyScalar(radiusKm);
        /**
         * Each planet: where it is (kilometres), how far along the road the eye is when it is in the
         * middle of the picture, where its station hangs, and how many metres off the station's
         * hull is put for every kilometre the station's place is from the eye.
         */
        this.planets = planets.map((planet, index) => {
            const place = new Vector3().fromArray(planet.direction).normalize().multiplyScalar(planet.distanceKm);
            // In the middle of the picture: neither left nor right of the line of sight.
            const middle = place.dot(right) / this.heading.dot(right);
            const off = place.clone().addScaledVector(this.heading, -middle).length();
            return {
                place, middle, off,
                passesAt: timing.passes[index],
                station: place.clone().add(beside(timing.station.offset, planet.radiusKm)),
                reach: stationSize / (2 * timing.station.shown * planet.radiusKm),
            };
        });
        const last = this.planets.at(-1);
        this.gateAt = last.place.clone().add(beside(timing.gate.offset, planets.at(-1).radiusKm));
        /** The gate is put as near as shows it as wide as the station. */
        this.gateReach = last.reach * gateSize / stationSize;

        // The road as a run of legs: a gentle curve from the start to the first planet, a slow
        // steady stretch past it (`linger` seconds, the planet in the middle of the picture half way
        // through), a gentle curve to the next, and so on.
        this.legs = [];
        let from = { at: 0, along: 0, speed: timing.start };
        const leg = (to) => {
            this.legs.push({ from, to });
            from = to;
        };
        for (const planet of this.planets) {
            const speed = timing.slow * planet.off;
            const half = timing.linger / 2;
            leg({ at: planet.passesAt - half, along: planet.middle - speed * half, speed });
            leg({ at: planet.passesAt + half, along: planet.middle + speed * half, speed });
        }
    }

    /** How many station hulls the stage needs. */
    get hulls() {
        return Math.min(this.timing.hulls, this.planets.length);
    }

    /** Kilometres the eye has come along the road `elapsed` seconds in. */
    travelled(elapsed) {
        const time = Math.max(0, elapsed);
        const leg = this.legs.find(({ to }) => time <= to.at);
        if (!leg) {
            // Past the last planet: on at the pace it was passed at.
            const { to } = this.legs.at(-1);
            return to.along + to.speed * (time - to.at);
        }
        const { from, to } = leg;
        const span = to.at - from.at;
        return hermite(from.along, to.along, from.speed * span, to.speed * span, (time - from.at) / span);
    }

    /** Where the eye is: it stays put, looking half ahead and half aside. */
    placeViewer(elapsed, position, quaternion) {
        position.set(0, 0, 0);
        quaternion.copy(this.view);
    }

    /** How far the eye has come across the system, for the sky (metres; World `skyTravel`). */
    skyTravel(elapsed, out) {
        return out.copy(this.heading).multiplyScalar(this.travelled(elapsed) * 1000);
    }

    /** From the eye to a place in the system (kilometres), written into `out`. */
    toward(place, elapsed, out) {
        return out.copy(place).addScaledVector(this.heading, -this.travelled(elapsed));
    }

    /** True once a planet is behind the eye's shoulder: out of the picture for good. */
    passed(index, elapsed) {
        return this.toward(this.planets[index].place, elapsed, scratch).dot(this.look) < 0;
    }

    /**
     * Where one of the stage's station hulls stands: by the first planet of its turn that is not
     * yet behind the eye.
     * @returns {number} which planet's station it is now (0 the innermost)
     */
    placeHull(hull, elapsed, position, quaternion) {
        const count = this.hulls;
        let index = hull;
        while (index + count < this.planets.length && this.passed(index, elapsed)) index += count;
        this.placeStation(index, elapsed, position);
        quaternion.copy(this.turned);
        return index;
    }

    /** Where a planet's station hangs: on the line of sight to its place by the planet, near enough to be seen. */
    placeStation(index, elapsed, position) {
        const planet = this.planets[index];
        this.toward(planet.station, elapsed, position);
        return position.multiplyScalar(planet.reach);
    }

    /** Where the stargate hangs, by the last planet's station. */
    placeGate(elapsed, position, quaternion) {
        this.toward(this.gateAt, elapsed, position).multiplyScalar(this.gateReach);
        quaternion.copy(this.gateTurned);
    }

    /**
     * How the taking of a planet's station stands.
     * @returns {{ progress: number, taken: number }} how far round its ring has filled (0..1), and how far
     *   the word that it is taken has come up (0..1)
     */
    taking(index, elapsed) {
        const { passesAt } = this.planets[index];
        const lead = this.timing.taking;
        return { progress: Math.min(1, Math.max(0, 1 - (passesAt - elapsed) / lead)), taken: smooth((elapsed - passesAt) / 0.25) };
    }

    /** Unit direction of the black hole from the eye, written into `out`: beside the eye as it sets out, then behind. */
    holeDirection(elapsed, out) {
        return this.toward(this.holeAt, elapsed, out).normalize();
    }

    /** 0..1 how much of the sky the black hole has: less and less as the eye leaves it behind. */
    holeSize(elapsed) {
        return this.timing.hole.size * this.holeAt.length() / this.toward(this.holeAt, elapsed, scratch).length();
    }

    /** How the stargate at the end of the road shows, written into `field` (World `gateField`): waking as the eye comes to it. */
    field(elapsed, field) {
        const { asleep, lastStand } = this.charge;
        field.open = 0;
        field.shut = 0;
        field.pulse = 0;
        field.charge = asleep + (lastStand - asleep) * smooth(elapsed / this.seconds);
        field.faction = null;
        return field;
    }

    /** 0..1 how dark the screen is: up from black as the road starts, and dark again before the last act. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.seconds - dark)) / dark));
    }
}

/** How quickly the flash of a ship going through the gate dies away (1/s). */
const PULSE_DECAY = 2.6;
/** Seconds a ship of the guard takes to turn from the enemy to the gate before it runs. */
const TURN_SECONDS = 0.5;

/**
 * Act four: the last stand, and how a match is won. The eye is beyond the stargate, looking
 * back through it at the last station - held by the player's own side, whose ring is whole
 * round it - with the black hole in the sky behind. The side's ships guard the gate; the other sides
 * come up at it from the station and are shot down, one after another. Then the countdown is
 * out: the gate opens in the holder's colour and its ships come through it, past the eye and
 * away, while the hole takes the sky. It ends in the streaks of a jump.
 */
export class LastStand {
    /**
     * @param {object} options
     * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} options.gate where the gate stands (station.js `gatePose`)
     * @param {{ position: Vector3, quaternion: Quaternion }} options.station where the station it stands off is (station.js `stationPose`)
     * @param {object} options.timing BATTLE_ROYALE.intro.stand
     * @param {number} options.warp seconds of jump streaks it ends in (BATTLE_ROYALE.intro.warp)
     * @param {string} options.holder the side that holds the station: the player's own
     * @param {string[]} options.sides every side of a match (PLAYER_FACTIONS); those that are not the holder come to take the gate
     * @param {{ asleep: number }} options.charge BATTLE_ROYALE.gate.charge
     */
    constructor({ gate, station, timing, warp, holder, sides, charge }) {
        this.seconds = timing.seconds;
        this.timing = timing;
        this.streaks = warp;
        this.holder = holder;
        this.charge = charge;
        const { lane } = gate;
        const right = new Vector3(1, 0, 0).applyQuaternion(gate.quaternion);
        const up = new Vector3(0, 1, 0).applyQuaternion(gate.quaternion);
        const at = ([sideways, above, back]) => gate.position.clone()
            .addScaledVector(right, sideways).addScaledVector(up, above).addScaledVector(lane, -back);
        const inGateAxes = ([x, y, z]) => new Vector3().addScaledVector(right, x).addScaledVector(up, y).addScaledVector(lane, z);

        this.seat = at(timing.seat);
        this.look = at(timing.lookAt).sub(this.seat).normalize();
        this.view = lookRotation(this.look, new Quaternion());
        /** Unit direction of the black hole: beyond the station, the way everybody came. */
        this.hole = inGateAxes(timing.hole).normalize();
        /** Where the holder's ring hangs: over the station's tower. */
        this.mark = { position: new Vector3().fromArray(timing.mark.at).applyQuaternion(station.quaternion).add(station.position), radius: timing.mark.radius };

        const viewRight = new Vector3(1, 0, 0).applyQuaternion(this.view);
        const viewUp = new Vector3(0, 1, 0).applyQuaternion(this.view);
        const rng = createRng(6151);
        const listed = (ships) => ships.flatMap(([classId, count]) => Array(count).fill(classId));
        const scattered = ([x, y, z], first) => (first ? [0, 0, 0] : [(rng() - 0.5) * 2 * x, (rng() - 0.5) * 2 * y, (rng() - 0.5) * 2 * z]);
        /** Every ship of the act, in order: the guard first, then those that come at it. */
        this.ships = [];

        // The guard: in front of the gate, noses to the station and whoever comes up from it;
        // then each turns, and runs through the gate and past the eye - the small ones first.
        const facing = lookRotation(lane.clone().negate(), new Quaternion(), up);
        const guard = listed(timing.guard.ships[holder] ?? []);
        const [firstPast, lastPast] = timing.leaves;
        const [nearest, farthest] = timing.clear;
        guard.forEach((classId, index) => {
            const offset = scattered(timing.guard.spread, index === 0);
            const [sideways, above, back] = timing.guard.at;
            const post = at([sideways + offset[0], above + offset[1], back + offset[2]]);
            // Past the eye on the side it stands on, clear of it by its own size and a little more.
            const side = post.clone().sub(this.seat).dot(viewRight) >= 0 ? 1 : -1;
            const clearance = SHIP_CLASSES[classId].radius + nearest + (farthest - nearest) * rng();
            const beside = this.seat.clone().addScaledVector(viewRight, side * clearance).addScaledVector(viewUp, (rng() - 0.5) * clearance);
            const course = beside.clone().sub(post).normalize();
            const end = beside.clone().addScaledVector(course, timing.behind);
            // The biggest (the first) is the last through.
            const order = guard.length > 1 ? (guard.length - 1 - index) / (guard.length - 1) : 1;
            const arrives = timing.seconds * (firstPast + (lastPast - firstPast) * order);
            const leaves = timing.seconds * timing.opens[1];
            // How far along its run the gate is, and so the second it goes through.
            const toGate = gate.position.clone().sub(post).dot(lane) / Math.max(1e-6, end.clone().sub(post).dot(lane));
            this.ships.push({
                faction: holder, classId, guard: true, post, end, facing, leaves, arrives,
                running: lookRotation(course, new Quaternion(), up),
                throughAt: leaves + (arrives - leaves) * Math.min(1, Math.max(0, toGate)) ** (1 / timing.acceleration),
            });
        });
        this.guards = guard.length;

        // Those that come to take the gate: each other side up its own side of the road, shot down in turn.
        const raiders = [];
        sides.filter((faction) => faction !== holder).forEach((faction, wing) => {
            const aside = (wing % 2 === 0 ? -1 : 1) * timing.raid.aside;
            listed(timing.raid.ships[faction] ?? []).forEach((classId, index) => {
                const offset = scattered(timing.raid.spread, index === 0);
                const from = at([timing.raid.from[0] + aside + offset[0], timing.raid.from[1] + offset[1], timing.raid.from[2] + offset[2]]);
                const to = at([timing.raid.to[0] + aside * 0.5 + offset[0], timing.raid.to[1] + offset[1], timing.raid.to[2] + offset[2]]);
                raiders.push({ faction, classId, guard: false, from, to, running: lookRotation(to.clone().sub(from).normalize(), new Quaternion(), up) });
            });
        });
        // Turn about, one side and then the other, so neither wing is left for last.
        const [firstFalls, lastFalls] = timing.raid.falls;
        raiders
            .map((raider, index) => ({ raider, turn: raiders.filter((other, before) => before < index && other.faction === raider.faction).length }))
            .sort((a, b) => a.turn - b.turn)
            .forEach(({ raider }, order, all) => {
                raider.fallsAt = timing.seconds * (firstFalls + (lastFalls - firstFalls) * (all.length > 1 ? order / (all.length - 1) : 0.5));
            });
        this.ships.push(...raiders);
        /** When the last of those that came is shot down: the firing stops. */
        this.quietAt = raiders.reduce((latest, raider) => Math.max(latest, raider.fallsAt), 0);
    }

    /** Where the eye is: backing away from the gate, slowly. */
    placeViewer(elapsed, position, quaternion) {
        position.copy(this.seat).addScaledVector(this.look, -this.timing.drift * elapsed);
        quaternion.copy(this.view);
    }

    /**
     * Where a ship is, written into `position` and `quaternion`.
     * @returns {{ fallen: boolean, gone: boolean, running: boolean }} whether it has been shot down (one that
     *   came at the gate), is past the eye and away (one of the guard), and is under way
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        if (!ship.guard) {
            // It would have reached the gate as the act ends; it does not get that far.
            position.lerpVectors(ship.from, ship.to, Math.min(1, elapsed / this.seconds));
            quaternion.copy(ship.running);
            return { fallen: elapsed >= ship.fallsAt, gone: false, running: true };
        }
        const run = Math.min(1, Math.max(0, (elapsed - ship.leaves) / (ship.arrives - ship.leaves))) ** this.timing.acceleration;
        position.lerpVectors(ship.post, ship.end, run);
        quaternion.copy(ship.facing).slerp(ship.running, smooth((elapsed - (ship.leaves - TURN_SECONDS)) / TURN_SECONDS));
        return { fallen: false, gone: elapsed >= ship.arrives, running: elapsed > ship.leaves };
    }

    /**
     * Who is firing at whom at this moment: `fire(from, to)` is called with the two ships' places
     * in `ships` for every beam. The guard all fire at whichever of the others is next to fall;
     * each of the others fires at one of the guard. In bursts, each to its own beat.
     */
    shots(elapsed, fire) {
        const { from, rate } = this.timing.fire;
        if (elapsed < from * this.seconds || elapsed >= this.quietAt) return;
        const bursting = (index) => ((elapsed * rate + index * 0.37) % 1) < 0.55;
        let next = -1;
        for (let index = this.guards; index < this.ships.length; index++) {
            const raider = this.ships[index];
            if (elapsed >= raider.fallsAt) continue;
            if (next < 0 || raider.fallsAt < this.ships[next].fallsAt) next = index;
            if (this.guards > 0 && bursting(index)) fire(index, (index - this.guards) % this.guards);
        }
        if (next < 0) return;
        for (let index = 0; index < this.guards; index++) {
            if (bursting(index)) fire(index, next);
        }
    }

    /**
     * How the gate shows `elapsed` seconds in, written into `field` (World `gateField`): in the
     * colour of the side that holds the station, and thin - the station is seen through it -
     * until the countdown is out; then open; and a flash for each ship that goes through.
     */
    field(elapsed, field) {
        const [starts, open] = this.timing.opens;
        const opening = smooth((elapsed / this.seconds - starts) / (open - starts));
        let pulse = 0;
        for (let index = 0; index < this.guards; index++) {
            const since = elapsed - this.ships[index].throughAt;
            if (since >= 0) pulse = Math.max(pulse, Math.exp(-since * PULSE_DECAY));
        }
        field.open = opening;
        field.shut = 0;
        field.charge = this.charge.asleep + (1 - this.charge.asleep) * opening;
        field.pulse = pulse;
        field.faction = this.holder;
        return field;
    }

    /** 0..1 how much of the sky the black hole has: little while the gate is fought over, and then it comes on. */
    holeSize(elapsed) {
        const [first, last] = this.timing.holeSize;
        return first + (last - first) * Math.min(1, Math.max(0, elapsed / this.seconds)) ** 3;
    }

    /** 0..1 strength of the jump's streaks: nothing until the last moments, then all the way. */
    warp(elapsed) {
        const share = (elapsed - (this.seconds - this.streaks)) / this.streaks;
        return share <= 0 ? 0 : Math.min(1, share) ** 2;
    }

    /** 0..1 how dark the screen is: up from black as the picture cuts to the gate. The jump takes it at the end, not the dark. */
    fade(elapsed) {
        return Math.max(0, 1 - elapsed / this.timing.cut);
    }
}
