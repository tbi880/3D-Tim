import { Quaternion, Vector3 } from 'three';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { createRng, lookRotation } from '../../core/math.js';
import { eyeAtStation, fleetAhead, smooth } from './conquestShow.js';

/**
 * How a conquest match ends, as each device stages it once the host has named the winner
 * (CONQUEST.outro) - there is none after a draw. One stage, two acts of words:
 *
 *  - the spoils: the winner's ring is whole over the station - the system is theirs and its
 *    veins are mined out. Their fleet stands in a firing line; the fleets of every other side
 *    hang before it with dead engines, turning slowly, out of the ore that would have been
 *    their fuel: they can go nowhere.
 *  - the purge: the firing line takes aim - a thin line of light from each gun to its mark -
 *    and fires its light cannon together, volley after volley, until nothing of the others is
 *    left.
 *
 * Whoever won sits in the firing line and watches it fire. Everybody else sits in their own dead
 * ship among the drifting fleets, looking at the guns: theirs is the last ship to go, and the
 * picture goes dark with it. Nobody's own ship ever turns (a headset wearer sits in it).
 *
 * This is only the choreography - where everything is at any moment, and who fires at whom -
 * so that it can be checked without a screen. ConquestEndingStage.js puts it on the stage.
 */

/** The acts in the order they are played; the seconds of each are `CONQUEST.outro[act].seconds`. */
export const CONQUEST_ENDING_ACT = Object.freeze({ SPOILS: 'spoils', PURGE: 'purge' });

/** What a gun is doing to its mark: `fire` of `Reckoning.shots` is told which. */
export const GUN = Object.freeze({ AIM: 'aim', FIRE: 'fire' });

const scratchTurn = new Quaternion();

export class Reckoning {
    /**
     * @param {object} options
     * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} options.station where the station stands (station.js `stationPose`)
     * @param {object} options.timing CONQUEST.outro
     * @param {boolean} options.won whether the viewer is of the winning side
     * @param {{ faction: string, classes: string[] }[]} options.near the fleets on the viewer's side of the picture,
     *   their own side's first: the winner's if they won, every other side's if not. Each fleet's
     *   flagship comes first; the viewer's own ship is not listed.
     * @param {{ faction: string, classes: string[] }[]} options.far the fleets across from them: the others' if they won, the winner's if not
     */
    constructor({ station, timing, won, near, far }) {
        this.timing = timing;
        this.won = won;
        this.spoils = timing.spoils.seconds;
        this.seconds = timing.spoils.seconds + timing.purge.seconds;
        const eye = eyeAtStation(station, timing);
        Object.assign(this, { seat: eye.seat, look: eye.look, view: eye.view });
        /** Where the winner's ring hangs: over the station's tower. */
        this.mark = eye.mark;
        const { right, up } = eye;
        // Always the same scatter.
        const rng = createRng(4409);

        /**
         * Every ship of the ending: the viewer's own first, then each near fleet's, then each far
         * fleet's, in the order they were given. `winner`: it is in the firing line. A ship that
         * is not is a mark: `gun` is the place in `ships` of the one that shoots it, `volley`
         * which volley does, `fallsAt` the second it is lost.
         */
        this.ships = [{ classId: null, faction: near[0]?.faction ?? null, viewer: true, winner: won, position: this.seat, quaternion: this.view }];
        const add = (fleet, classId, position, winner) => this.ships.push({ classId, faction: fleet.faction, viewer: false, winner, position, quaternion: new Quaternion() });

        // The near fleets: in front of the eye, as near as shows them (a fleet of small ships is seen from near).
        let reach = 0;
        near.forEach((fleet, wing) => {
            const farther = timing.near.apart ** wing;
            const layout = { ...timing.near, at: timing.near.at[wing % timing.near.at.length], distance: timing.near.distance * farther, nearest: timing.near.nearest * farther };
            const { ahead, places } = fleetAhead(fleet.classes, eye, layout, rng);
            reach = Math.max(reach, ahead);
            fleet.classes.forEach((classId, index) => add(fleet, classId, places[index], won));
        });
        // The far fleets: beyond them, each round its flagship, which stands off the line of sight (one alone: nearly on it).
        const [x, y, z] = timing.far.spread;
        far.forEach((fleet, wing) => {
            const [sideways, above] = far.length > 1 ? timing.far.at[wing % timing.far.at.length] : timing.far.alone;
            // (A big flagship stands farther off: it is not to fill the picture.)
            const beyond = Math.max(reach + timing.far.gap, (SHIP_CLASSES[fleet.classes[0]]?.radius ?? 0) * timing.far.distance);
            const centre = this.seat.clone().addScaledVector(this.look, beyond).addScaledVector(right, sideways * beyond).addScaledVector(up, above * beyond);
            fleet.classes.forEach((classId, index) => {
                // The escorts stand round their flagship, and nearer the eye than it: where they can be seen.
                const offset = index === 0 ? [0, 0, 0] : [(rng() - 0.5) * 2 * x, (rng() - 0.5) * 2 * y, -rng() * z];
                add(fleet, classId, centre.clone().addScaledVector(right, offset[0]).addScaledVector(up, offset[1]).addScaledVector(this.look, offset[2]), !won);
            });
        });

        const middle = (ships) => ships.reduce((sum, ship) => sum.add(ship.position), new Vector3()).divideScalar(Math.max(1, ships.length));
        const guns = this.ships.filter((ship) => ship.winner);
        const marks = this.ships.filter((ship) => !ship.winner);
        const [slowest, fastest] = timing.tumble;
        const aim = middle(marks.length > 0 ? marks : guns);
        for (const ship of this.ships) {
            if (ship.viewer) continue;
            if (ship.winner) {
                // The firing line: every nose at the drifting fleets.
                const to = aim.clone().sub(ship.position);
                lookRotation(to.lengthSq() > 1 ? to.normalize() : this.look, ship.quaternion, up);
            } else {
                // Adrift: however it was left when the engines died, and turning over slowly.
                ship.quaternion.setFromAxisAngle(new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(), rng() * Math.PI * 2);
                ship.axis = new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize();
                ship.rate = slowest + (fastest - slowest) * rng();
            }
        }

        // The volleys: the farthest from the eye first and the nearest last - a viewer who lost is the very last.
        const { purge } = timing;
        /** The second each volley is fired. */
        this.volleys = purge.volleys.map((share) => this.spoils + purge.seconds * share);
        const order = marks
            .map((ship) => ({ ship, far: ship.viewer ? -1 : ship.position.distanceToSquared(this.seat) }))
            .sort((a, b) => b.far - a.far)
            .map(({ ship }) => ship);
        // (The viewer's own guns stay out of it: a cannon's light from where the eye is would be all the picture.)
        const gunPlaces = this.ships.map((ship, index) => (ship.winner && !ship.viewer ? index : -1)).filter((index) => index >= 0);
        const [first, each] = purge.fall;
        const ranks = this.volleys.map(() => 0);
        order.forEach((ship, turn) => {
            ship.volley = Math.min(this.volleys.length - 1, Math.floor(turn * this.volleys.length / Math.max(1, order.length)));
            ship.gun = gunPlaces.length > 0 ? gunPlaces[turn % gunPlaces.length] : -1;
            ship.fallsAt = this.volleys[ship.volley] + first + each * ranks[ship.volley]++;
        });
        /** The second the viewer's own ship is lost, if they lost: after everybody else's. */
        this.ownFallsAt = null;
        if (!won) {
            const last = Math.max(this.volleys.at(-1), ...marks.filter((ship) => !ship.viewer).map((ship) => ship.fallsAt));
            this.ownFallsAt = this.ships[0].fallsAt = last + purge.own;
        }
        /** The second the picture has gone dark for good. */
        this.darkAt = won ? this.seconds : Math.min(this.seconds, this.ownFallsAt + timing.dark);
    }

    /** Which act's words are up. */
    act(elapsed) {
        return elapsed < this.spoils ? CONQUEST_ENDING_ACT.SPOILS : CONQUEST_ENDING_ACT.PURGE;
    }

    /**
     * Where a ship is `elapsed` seconds in, written into `position` and `quaternion`: place 0 is
     * the viewer's own (the eye: it drifts forward, slowly, and never turns), the firing line
     * holds still and whatever is adrift turns over.
     * @returns {boolean} whether it has been shot by now
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        position.copy(ship.position);
        quaternion.copy(ship.quaternion);
        if (ship.viewer) position.addScaledVector(this.look, this.timing.drift * elapsed);
        else if (ship.axis) quaternion.premultiply(scratchTurn.setFromAxisAngle(ship.axis, ship.rate * elapsed));
        return !ship.winner && elapsed >= ship.fallsAt;
    }

    /**
     * What the firing line is doing at this moment: `fire(gun, mark, what, share)` is called with
     * two places in `ships` for every line of light - `GUN.AIM` while a gun takes aim at its
     * mark (`share` 0..1: how nearly it is ready), `GUN.FIRE` for the `burst` its cannon fires.
     */
    shots(elapsed, fire) {
        const { purge } = this.timing;
        for (let index = 0; index < this.ships.length; index++) {
            const mark = this.ships[index];
            if (mark.winner || mark.gun < 0) continue;
            const firedAt = this.volleys[mark.volley];
            const aimsAt = mark.volley === 0 ? this.spoils + purge.seconds * purge.aim : this.volleys[mark.volley - 1] + purge.burst;
            if (elapsed >= firedAt) {
                if (elapsed < firedAt + purge.burst) fire(mark.gun, index, GUN.FIRE, 1);
            } else if (elapsed >= aimsAt) {
                fire(mark.gun, index, GUN.AIM, (elapsed - aimsAt) / Math.max(1e-6, firedAt - aimsAt));
            }
        }
    }

    /** 0..1 how dark the screen is: up from black on the station, and dark at the end - for whoever lost, as their own ship goes. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.darkAt - dark)) / dark));
    }
}
