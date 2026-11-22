import { Quaternion, Vector3 } from 'three';
import { PURSUIT_TIP } from '../config/tutorial.js';
import { degToRad, forwardOf } from '../core/math.js';
import { areHostile } from '../core/systems/damage.js';
import { aimPointOn, angleOffAxis, isInSensorRange, isValidTarget } from '../core/systems/targeting.js';
import { playerBeamRange } from '../core/systems/weapons.js';

const scratchForward = new Vector3();
const scratchAim = new Vector3();
const scratchLocal = new Vector3();
const scratchInverse = new Quaternion();

/** An enemy this close to dead astern (sideways part of its direction, of 1) is "behind": every way round leads to it. */
const ASTERN = 0.2;

/** What `chaseAngle` answers when the pilot is not turning after anybody. */
const NO_CHASE = -1;

/**
 * Watches for a pilot who keeps turning after an enemy and cannot bring the guns to bear: the
 * moment the `pursuit` tip is for (config/tutorial.js PURSUIT_TIP, shown by state/FlightTips.js).
 *
 * The beams fire at whatever hostile is inside their ring (the weapon's `arcDeg`) and in range,
 * so "cannot hit" is: no hostile in the ring. A frame counts as chasing when
 *  - nothing hostile is in the ring and in range (there is nothing the pilot could hit), and
 *  - the stick is well over (`stick`), on whatever steers: mouse, keys, touch stick, VR stick, and
 *  - it points at a hostile that is outside the ring and near enough to be the fight (`reach`).
 * Chasing adds to a clock; any other frame takes the same time off it, so letting go of the
 * stick for a moment does not start it over. A hit by the pilot does (`reset`).
 *
 * The tip is due when the clock reaches `seconds` and the nose has by then swung through more
 * than the angle the enemy was off it when the chase began. That second test is what tells an
 * enemy that out-turns the pilot from one that was simply far round: turning about to face a
 * ship that sits still, however slowly, ends with it in the ring before the nose has swung that
 * far.
 *
 * No story and no UI in here: it reads the world and the held controls.
 */
export class PursuitWatch {
    constructor() {
        /** Seconds on the clock. */
        this.seconds = 0;
        /** Radians the nose has swung through while chasing, since the clock left zero. */
        this.swept = 0;
        /** Radians the enemy was off the nose when the clock left zero. */
        this.startAngle = 0;
        /** Where the nose pointed on the last frame. */
        this.lastForward = new Vector3();
    }

    reset() {
        this.seconds = 0;
        this.swept = 0;
        this.startAngle = 0;
    }

    /**
     * Once a frame while the pilot flies.
     * @param {import('../core/World.js').World} world
     * @param {{ yaw: number, pitch: number }} controls the held controls (input/InputController.js)
     * @param {number} dt seconds since the last frame
     * @returns {boolean} true when the tip is due
     */
    update(world, controls, dt) {
        const player = world.player;
        const beam = player?.alive ? player.weapons.find((weapon) => weapon.def.type === 'beam') : null;
        if (!beam) {
            this.reset();
            return false;
        }
        forwardOf(player.quaternion, scratchForward);
        const angle = chaseAngle(world, player, beam.def, controls, scratchForward);
        if (angle === NO_CHASE) {
            this.seconds = Math.max(0, this.seconds - dt);
        } else {
            if (this.seconds === 0) {
                this.startAngle = angle;
                this.swept = 0;
            } else {
                this.swept += this.lastForward.angleTo(scratchForward);
            }
            this.seconds += dt;
        }
        this.lastForward.copy(scratchForward);
        return this.seconds >= PURSUIT_TIP.seconds && this.swept >= this.startAngle;
    }
}

/**
 * The angle off the nose (rad) of the enemy the pilot is turning after - of those the stick
 * points at, the one nearest the nose - or NO_CHASE: the stick is not over, it points at
 * nobody, or there is a hostile in the beams' ring to fire at.
 */
function chaseAngle(world, player, def, controls, forward) {
    const range = playerBeamRange(player, def);
    const reach = range * PURSUIT_TIP.reach;
    const arc = degToRad(def.arcDeg);
    const stick = Math.hypot(controls.yaw, controls.pitch);
    const origin = player.position;
    scratchInverse.copy(player.quaternion).invert();
    let best = NO_CHASE;
    for (const ship of world.ships) {
        if (!isValidTarget(ship) || !areHostile(player, ship) || !isInSensorRange(world, player, ship)) continue;
        const distance = ship.distanceToPoint(origin, reach);
        if (distance > reach) continue;
        aimPointOn(ship, origin, forward, scratchAim);
        const angle = angleOffAxis(ship, origin, forward, scratchAim);
        if (angle <= arc) {
            // In the ring: within range the beams have it, further off it is a matter of closing in, not of turning.
            if (distance <= range) return NO_CHASE;
            continue;
        }
        if (stick < PURSUIT_TIP.stick || (best !== NO_CHASE && angle >= best)) continue;
        // Where the enemy is in the ship's own axes: x to the right (yaw +), y up (pitch +), z astern.
        scratchLocal.copy(scratchAim).sub(origin).applyQuaternion(scratchInverse);
        const sideways = Math.hypot(scratchLocal.x, scratchLocal.y);
        const astern = scratchLocal.z > 0 && sideways < ASTERN * scratchLocal.length();
        const toward = scratchLocal.x * controls.yaw + scratchLocal.y * controls.pitch;
        if (astern || toward >= PURSUIT_TIP.towardCos * sideways * stick) best = angle;
    }
    return best;
}
