import { Quaternion, Vector3 } from 'three';
import { clamp } from '../math.js';
import { helmRates } from './playerFlight.js';

const scratchInverse = new Quaternion();
const scratchNose = new Vector3();
const scratchUp = new Vector3();
const scratchRates = { pitch: 0, yaw: 0, roll: 0 };

/** The heading counts as straight behind the ship within this much sideways (the sine of about 6 degrees). */
const DEAD_ASTERN = 0.1;
/** Below this much of the heading's "up" across the ship's own, there is nothing to level the wings by. */
const NO_HORIZON = 0.2;
/** Any stick deflection is the pilot's hand where a device does not say what its hands are doing. */
const hasDeflection = (controls) => controls.yaw !== 0 || controls.pitch !== 0 || controls.roll !== 0;

/**
 * A helm that turns a pilot's ship to a heading by itself - and gives it back the moment the
 * pilot steers.
 *
 * It does not move the ship: it holds the stick. Each frame it says what yaw, pitch and roll
 * the stick would need (-1..1, as `controls` in systems/playerFlight.js), and the ship is flown
 * with those like with any pilot's: so it turns exactly as fast as that ship turns, eases into
 * the turn and out of it as its hull does, and is told to the host as the pilot's own stick is
 * (nothing new goes over the wire, and the ship flown ahead of the host on the pilot's device
 * stays in step with it). Throttle, afterburner and triggers stay the pilot's throughout.
 *
 * Once on its heading it keeps the ship there until the pilot steers: a mouse resting off
 * centre must not swing the nose away again the moment the turn is done.
 *
 * What counts as steering is the pilot's hands, not the stick's position: `controls.steer`
 * (input/InputController.js) says whether a key or a stick is deflected (`direct`: that takes
 * the helm at once) and where the mouse has the stick (`pointerX`, `pointerY`: that takes it
 * only by moving - a mouse is always somewhere). Controls without it are taken at their word:
 * any deflection is the pilot's.
 */
export class AutoHelm {
    /**
     * @param {{ quickness: number, within: number, still: number, nudge: number, patience: number, grace: number }} tuning
     *        see BATTLE_ROYALE.station.noseOut
     */
    constructor(tuning) {
        this.tuning = tuning;
        /** The heading being turned to (the attitude the ship should end in), while the helm is held. */
        this.heading = new Quaternion();
        this.engaged = false;
        /** True once the ship is on its heading: it is only being kept there. */
        this.settled = false;
        /** True from the moment the pilot took the helm back in the middle of a turn, until the next turn. */
        this.takenBack = false;
        /** The ship in hand: another one (the pilot's next) is not turned. */
        this.ship = null;
        this.elapsed = 0;
        /** Which way round a heading straight behind is turned to: 1 right, -1 left. */
        this.side = 1;
        /** Where the mouse had the stick when the helm was taken (or when it was last heard of), or null. */
        this.pointer = null;
        /** What the ship is flown with while the helm is held (the pilot's controls, the stick replaced). */
        this.controls = { yaw: 0, pitch: 0, roll: 0, throttle: 0, throttleTarget: null, boost: false, firePrimary: false, fireSecondary: false };
    }

    /** True while the ship is being turned (not yet on its heading). */
    get turning() {
        return this.engaged && !this.settled;
    }

    /**
     * Takes the helm of `ship` to turn it to `heading`.
     * @param {import('../Ship.js').Ship} ship
     * @param {Quaternion} heading the attitude to end in
     */
    engage(ship, heading) {
        this.heading.copy(heading);
        this.ship = ship;
        this.engaged = true;
        this.settled = false;
        this.takenBack = false;
        this.elapsed = 0;
        this.pointer = null;
        // Straight behind is as near by the left as by the right: by the side it already leans to.
        scratchNose.set(0, 0, -1).applyQuaternion(heading).applyQuaternion(scratchInverse.copy(ship.quaternion).invert());
        this.side = scratchNose.x < 0 ? -1 : 1;
    }

    /** Gives the helm back. */
    release() {
        this.engaged = false;
        this.settled = false;
        this.ship = null;
        this.pointer = null;
    }

    /** True when the pilot's hands are steering: see the class's note on `controls.steer`. */
    pilotSteers(controls) {
        const hands = controls.steer;
        if (!hands) {
            // (A device that says nothing of its mouse now may again later: where it is then is where it rests.)
            this.pointer = null;
            return hasDeflection(controls);
        }
        if (hands.direct) return true;
        if (!this.pointer) {
            this.pointer = { x: hands.pointerX, y: hands.pointerY };
            return false;
        }
        return Math.hypot(hands.pointerX - this.pointer.x, hands.pointerY - this.pointer.y) > this.tuning.nudge;
    }

    /**
     * The controls `ship` is to be flown with this frame: the pilot's own once the helm is
     * theirs (again), else theirs with the stick held to the turn.
     * @param {import('../Ship.js').Ship} ship the pilot's ship
     * @param {object} controls what the pilot holds (see IDLE_CONTROLS)
     * @param {number} dt
     */
    steer(ship, controls, dt) {
        if (!this.engaged) return controls;
        if (ship !== this.ship) {
            this.release();
            return controls;
        }
        if (this.pilotSteers(controls)) {
            this.takenBack = !this.settled;
            this.release();
            return controls;
        }

        const { tuning } = this;
        const rates = helmRates(ship.cls, scratchRates);
        this.elapsed += dt;
        if (!this.settled) {
            const left = ship.quaternion.angleTo(this.heading);
            if (left < tuning.within && ship.angularVelocity.length() < tuning.still) {
                this.settled = true;
            } else if (!(rates.yaw > 0) || this.elapsed > (Math.PI / rates.yaw) * tuning.patience + tuning.grace) {
                // The hull does not answer (a black hole has its helm, say): it is the pilot's to fight.
                this.release();
                return controls;
            }
        }

        // Where the heading's nose and "up" are, as seen from the ship's own seat (nose -z, up +y, right +x).
        scratchInverse.copy(ship.quaternion).invert();
        const nose = scratchNose.set(0, 0, -1).applyQuaternion(this.heading).applyQuaternion(scratchInverse);
        const up = scratchUp.set(0, 1, 0).applyQuaternion(this.heading).applyQuaternion(scratchInverse);

        let yaw;
        if (nose.z > 0 && Math.abs(nose.x) < DEAD_ASTERN) {
            yaw = this.side * Math.PI;
        } else {
            yaw = Math.atan2(nose.x, -nose.z);
            this.side = yaw < 0 ? -1 : 1;
        }
        // How far the heading stands above the plane the ship yaws in. Ahead, the nose goes up to
        // it; behind, the nose goes down, so that the turn comes round on to it.
        const pitch = Math.asin(clamp(nose.y, -1, 1)) * Math.cos(yaw);
        // Wings level with the heading's.
        const roll = Math.hypot(up.x, up.y) > NO_HORIZON ? Math.atan2(up.x, up.y) : 0;

        // Hard over while there is far to go, eased off over the last of it: the angle left is
        // closed at `quickness` a second, as near as the hull's own turn rate lets it.
        const out = Object.assign(this.controls, controls);
        out.yaw = clamp((yaw * tuning.quickness) / rates.yaw, -1, 1);
        out.pitch = clamp((pitch * tuning.quickness) / rates.pitch, -1, 1);
        out.roll = clamp((roll * tuning.quickness) / rates.roll, -1, 1);
        return out;
    }
}
