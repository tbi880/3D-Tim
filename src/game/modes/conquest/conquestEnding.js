import { Quaternion, Vector3 } from 'three';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { createRng, lookRotation } from '../../core/math.js';
import { WARP_IN_DISTANCE } from '../../scene/effects/warpPath.js';
import { eyeAtStation, fleetAhead, smooth } from './conquestShow.js';

/**
 * How a conquest match ends, as each device stages it once the host has named the winner
 * (CONQUEST.outro) - there is none after a draw. One stage, three acts of words:
 *
 *  - the spoils: the winner's ring is whole over the station - the system is theirs and its
 *    veins are mined out. Their fleet stands in a firing line (whoever won sees the rest of it
 *    drop out of warp and fall in); the fleets of every other side hang before it with dead
 *    engines, turning slowly, out of the ore that would have been their fuel.
 *  - the purge: every gun of the firing line draws a line of light to its mark and charges.
 *    One shot, at one ship, alone. Then volley after volley, faster and faster, through the
 *    small craft - and at last the whole line together at the flagships, which burn under it
 *    and break up.
 *  - the last of it: the wrecks. Whoever won looks at them from the line. For whoever did not
 *    there is one ship left - their own: a single line of light comes round to it, and the
 *    picture goes dark with the shot.
 *
 * Whoever won sits in the firing line and watches it fire. Everybody else sits in their own dead
 * ship among the drifting fleets, looking at the guns. Nobody's own ship ever turns (a headset
 * wearer sits in it).
 *
 * This is only the choreography - where everything is at any moment, and who fires at whom -
 * so that it can be checked without a screen. ConquestEndingStage.js puts it on the stage.
 */

/** The acts in the order they are played; the seconds of each are `CONQUEST.outro[act].seconds`. */
export const CONQUEST_ENDING_ACT = Object.freeze({ SPOILS: 'spoils', PURGE: 'purge', LAST: 'last' });

/** What a gun is doing to its mark (`fire` of `Reckoning.shots` is told which): taking aim, a cannon's burst, or the long fire of the whole line at a flagship. */
export const GUN = Object.freeze({ AIM: 'aim', FIRE: 'fire', POUR: 'pour' });

/** What can be heard and felt at a moment of it (`Reckoning.moments`): guns charging for `seconds`, a volley of `seconds`, the whole line's fire. */
export const MOMENT = Object.freeze({ CHARGE: 'charge', VOLLEY: 'volley', FINALE: 'finale' });

const FORWARD = new Vector3(0, 0, -1);
const scratchTurn = new Quaternion();

export class Reckoning {
    /**
     * @param {object} options
     * @param {{ position: Vector3, quaternion: Quaternion, lane: Vector3 }} options.station where the station stands (station.js `stationPose`)
     * @param {object} options.timing CONQUEST.outro
     * @param {boolean} options.won whether the viewer is of the winning side
     * @param {{ faction: string, classes: string[], pilots?: number }[]} options.near the fleets on the viewer's side of the picture,
     *   their own side's first: the winner's if they won, every other side's if not. Each fleet's
     *   flagship comes first, then `pilots` ships that players flew, then its escorts; the
     *   viewer's own ship is not listed.
     * @param {{ faction: string, classes: string[], pilots?: number }[]} options.far the fleets across from them: the others' if they won, the winner's if not
     */
    constructor({ station, timing, won, near, far }) {
        const { spoils, purge, last } = timing;
        this.timing = timing;
        this.won = won;
        /** The second each act starts at, and the whole of it. */
        this.starts = { [CONQUEST_ENDING_ACT.SPOILS]: 0, [CONQUEST_ENDING_ACT.PURGE]: spoils.seconds, [CONQUEST_ENDING_ACT.LAST]: spoils.seconds + purge.seconds };
        this.seconds = spoils.seconds + purge.seconds + last.seconds;
        const eye = eyeAtStation(station, timing);
        Object.assign(this, { seat: eye.seat, look: eye.look, view: eye.view });
        /** Where the winner's ring hangs: over the station's tower. */
        this.mark = eye.mark;
        const { right, up } = eye;
        // Always the same scatter.
        const rng = createRng(4409);

        /**
         * Every ship of the ending: the viewer's own first, then each near fleet's, then each far
         * fleet's, in the order they were given (`flagship`: the first of its fleet; `escort`: one
         * of those that came with it, not a player's). `winner`: it is in the firing line (`landsAt`:
         * the second it drops out of warp into it; null: it is there from the start). A ship
         * that is not is a mark: `gun` is the place in `ships` of the one that shoots it,
         * `firedAt` the second it does (`poured`: it is a flagship, and the whole line does),
         * `fallsAt` the second it is lost.
         */
        this.ships = [{ classId: null, faction: near[0]?.faction ?? null, viewer: true, winner: won, position: this.seat, quaternion: this.view, landsAt: null }];
        const add = (fleet, index, position, winner) => this.ships.push({
            classId: fleet.classes[index], faction: fleet.faction, viewer: false, winner, position, quaternion: new Quaternion(), landsAt: null,
            flagship: index === 0, escort: index > (fleet.pilots ?? 0),
        });

        // The near fleets: in front of the eye, as near as shows them (a fleet of small ships is seen from near).
        let reach = 0;
        near.forEach((fleet, wing) => {
            const farther = timing.near.apart ** wing;
            const layout = { ...timing.near, at: timing.near.at[wing % timing.near.at.length], distance: timing.near.distance * farther, nearest: timing.near.nearest * farther };
            const { ahead, places } = fleetAhead(fleet.classes, eye, layout, rng);
            reach = Math.max(reach, ahead);
            fleet.classes.forEach((classId, index) => add(fleet, index, places[index], won));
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
                add(fleet, index, centre.clone().addScaledVector(right, offset[0]).addScaledVector(up, offset[1]).addScaledVector(this.look, offset[2]), !won);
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
        // Whoever won sees the rest of their fleet come: the escorts drop out of warp into the line, one after
        // another, from behind the eye and past it. (Seen from the other side they would come nose first - a ship
        // out of warp is a streak kilometres long along its nose, and that is not to go through the eye: there
        // the line is whole from the start.)
        if (won) {
            // (One whose streak would pass too near the eye all the same is there already.)
            const clears = (ship) => {
                const nose = FORWARD.clone().applyQuaternion(ship.quaternion);
                const to = this.seat.clone().sub(ship.position);
                const down = Math.max(-WARP_IN_DISTANCE, Math.min(0, to.dot(nose)));
                return to.addScaledVector(nose, -down).length() > spoils.clear + (SHIP_CLASSES[ship.classId]?.radius ?? 0);
            };
            const late = guns.filter((ship) => ship.escort && clears(ship));
            const [first, final] = spoils.arrive;
            late.forEach((ship, turn) => { ship.landsAt = first + (final - first) * (late.length > 1 ? turn / (late.length - 1) : 0); });
        }

        // (The viewer's own guns stay out of it: a cannon's light from where the eye is would be all the picture.)
        const gunPlaces = this.ships.map((ship, index) => (ship.winner && !ship.viewer ? index : -1)).filter((index) => index >= 0);
        const from = this.starts[CONQUEST_ENDING_ACT.PURGE];
        /** The second the guns start to take aim. */
        this.aimAt = from + purge.aim;
        /** The second each volley is fired: the one shot first, then the volleys. */
        this.volleys = [purge.first, ...purge.volleys].map((second) => from + second);
        /** The second the whole line opens up at the flagships, and for how long it pours it on. */
        this.finaleAt = from + purge.finale.at;
        this.pours = purge.finale.seconds;

        // The marks. The flagships are for the end; the rest go volley by volley, the farthest from the eye
        // first and the nearest last - but the one shot at the start is for the one nearest the middle of the picture.
        const offAxis = (ship) => {
            const to = ship.position.clone().sub(this.seat);
            const ahead = to.dot(this.look);
            return to.addScaledVector(this.look, -ahead).length() / Math.max(1, ahead);
        };
        const others = marks.filter((ship) => !ship.viewer);
        let great = others.filter((ship) => ship.flagship);
        let small = others.filter((ship) => !great.includes(ship)).sort((a, b) => b.position.distanceToSquared(this.seat) - a.position.distanceToSquared(this.seat));
        // (No flagship among them: the nearest two stand in for one.)
        if (great.length === 0) [small, great] = [small.slice(0, -2), small.slice(-2)];
        const example = small.reduce((best, ship) => (best === null || offAxis(ship) < offAxis(best) ? ship : best), null);
        const rest = small.filter((ship) => ship !== example);
        const [delay, each] = purge.fall;
        const shoot = (ship, volley, turn, rank) => Object.assign(ship, {
            volley, poured: false, gun: gunPlaces.length > 0 ? gunPlaces[turn % gunPlaces.length] : -1,
            firedAt: this.volleys[volley], fallsAt: this.volleys[volley] + delay + each * rank,
        });
        if (example) shoot(example, 0, 0, 0);
        const rolling = this.volleys.length - 1;
        const ranks = this.volleys.map(() => 0);
        rest.forEach((ship, turn) => {
            const volley = 1 + Math.min(rolling - 1, Math.floor(turn * rolling / Math.max(1, rest.length)));
            shoot(ship, volley, turn + 1, ranks[volley]++);
        });
        great.forEach((ship, turn) => Object.assign(ship, {
            volley: this.volleys.length, poured: true, gun: gunPlaces.length > 0 ? gunPlaces[turn % gunPlaces.length] : -1,
            firedAt: this.finaleAt, fallsAt: this.finaleAt + purge.finale.fall + each * 4 * turn,
        }));
        /** The places in `ships` of the guns, and of the flagships the whole line burns at the end. */
        this.guns = gunPlaces;
        this.great = great.map((ship) => this.ships.indexOf(ship));

        /** The second the viewer's own ship is shot, and is lost, if they lost: alone, after everything else. */
        this.ownAimedAt = null;
        this.ownFallsAt = null;
        if (!won) {
            const own = this.ships[0];
            const at = this.starts[CONQUEST_ENDING_ACT.LAST];
            this.ownAimedAt = at + last.aim;
            Object.assign(own, { volley: this.volleys.length + 1, poured: false, gun: gunPlaces[0] ?? -1, firedAt: at + last.shot, fallsAt: at + last.shot + delay });
            this.ownFallsAt = own.fallsAt;
        }
        /** The second the picture has gone dark for good. */
        this.darkAt = won ? this.seconds : Math.min(this.seconds, this.ownFallsAt + timing.dark);

        /**
         * What is heard and felt, in order: `{ at, what, seconds }` (MOMENT) - the guns charging
         * until they fire, each volley, and the whole line's fire.
         */
        this.moments = [
            { at: this.aimAt, what: MOMENT.CHARGE, seconds: this.volleys[0] - this.aimAt },
            ...this.volleys.map((at) => ({ at, what: MOMENT.VOLLEY, seconds: purge.burst })),
            { at: this.volleys.at(-1) + purge.burst, what: MOMENT.CHARGE, seconds: this.finaleAt - this.volleys.at(-1) - purge.burst },
            { at: this.finaleAt, what: MOMENT.FINALE, seconds: this.pours },
            ...(won ? [] : [
                { at: this.ownAimedAt, what: MOMENT.CHARGE, seconds: this.ships[0].firedAt - this.ownAimedAt },
                { at: this.ships[0].firedAt, what: MOMENT.VOLLEY, seconds: purge.burst },
            ]),
        ].filter((moment) => moment.seconds > 0);
    }

    /** Which act's words are up. */
    act(elapsed) {
        if (elapsed < this.starts[CONQUEST_ENDING_ACT.PURGE]) return CONQUEST_ENDING_ACT.SPOILS;
        return elapsed < this.starts[CONQUEST_ENDING_ACT.LAST] ? CONQUEST_ENDING_ACT.PURGE : CONQUEST_ENDING_ACT.LAST;
    }

    /**
     * Where a ship is `elapsed` seconds in, written into `position` and `quaternion`: place 0 is
     * the viewer's own (the eye: it drifts forward, slowly, and never turns), the firing line
     * holds still and whatever is adrift turns over. (One of the line that is still to come: where
     * it will stop - the streak of its arrival is the scene's to draw.)
     * @returns {{ due: boolean, left: number, shot: boolean }} whether it is there yet (all but
     *   the line's late arrivals always are), the seconds until it stops (0: it has), and
     *   whether it has been shot by now
     */
    placeShip(index, elapsed, position, quaternion) {
        const ship = this.ships[index];
        position.copy(ship.position);
        quaternion.copy(ship.quaternion);
        if (ship.viewer) position.addScaledVector(this.look, this.timing.drift * elapsed);
        else if (ship.axis) quaternion.premultiply(scratchTurn.setFromAxisAngle(ship.axis, ship.rate * elapsed));
        const shot = !ship.winner && elapsed >= ship.fallsAt;
        if (ship.landsAt === null) return { due: true, left: 0, shot };
        return { due: elapsed >= ship.landsAt - this.timing.spoils.warp, left: Math.max(0, ship.landsAt - elapsed), shot };
    }

    /**
     * What the firing line is doing at this moment: `fire(gun, mark, what, share)` is called with
     * two places in `ships` for every line of light - `GUN.AIM` while a gun takes aim at its
     * mark (`share` 0..1: how nearly it is ready), `GUN.FIRE` for the `burst` its cannon fires,
     * and `GUN.POUR` while the whole line burns a flagship (every gun, shared out between the
     * flagships; `share` 0..1: how far through).
     */
    shots(elapsed, fire) {
        if (elapsed < this.aimAt) return;
        const { purge } = this.timing;
        for (let index = 0; index < this.ships.length; index++) {
            const mark = this.ships[index];
            if (mark.winner || mark.gun < 0 || mark.poured) continue;
            // (A gun takes aim once its last volley is over; the viewer's own ship is aimed at only at the very end.)
            const aimsAt = mark.viewer ? this.ownAimedAt : mark.volley === 0 ? this.aimAt : this.volleys[mark.volley - 1] + purge.burst;
            if (elapsed >= mark.firedAt) {
                if (elapsed < mark.firedAt + purge.burst) fire(mark.gun, index, GUN.FIRE, 1);
            } else if (elapsed >= aimsAt) {
                fire(mark.gun, index, GUN.AIM, (elapsed - aimsAt) / Math.max(1e-6, mark.firedAt - aimsAt));
            }
        }
        if (this.great.length === 0) return;
        if (elapsed < this.finaleAt) {
            // The flagships are in the sights from the first: one gun each, until the whole line turns to them.
            for (const index of this.great) fire(this.ships[index].gun, index, GUN.AIM, (elapsed - this.aimAt) / Math.max(1e-6, this.finaleAt - this.aimAt));
        } else if (elapsed < this.finaleAt + this.pours) {
            const share = (elapsed - this.finaleAt) / this.pours;
            this.guns.forEach((gun, turn) => fire(gun, this.great[turn % this.great.length], GUN.POUR, share));
        }
    }

    /** 0..1 how dark the screen is: up from black on the station, and dark at the end - for whoever lost, as their own ship goes. */
    fade(elapsed) {
        const { cut, dark } = this.timing;
        return Math.max(Math.max(0, 1 - elapsed / cut), smooth((elapsed - (this.darkAt - dark)) / dark));
    }
}
