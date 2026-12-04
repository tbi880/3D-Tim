import { Quaternion, Vector3, Euler } from 'three';
import { PLAYER, POWER_MODES, WORLD } from '../../config/gameConfig.js';
import { SPOIL, SPOILS, SPOIL_BIT } from '../../config/weapons.js';
import { approach, clamp, forwardOf } from '../math.js';
import { tidalHandling } from './tidalStress.js';

const scratchEuler = new Euler();
const scratchDelta = new Quaternion();
const scratchForward = new Vector3();
const scratchDesiredVelocity = new Vector3();
const scratchToCentre = new Vector3();
const scratchLocal = new Vector3();
const scratchInverse = new Quaternion();

/** Control state with nothing pressed (used while the helm is locked by the story). */
export const IDLE_CONTROLS = Object.freeze({
    yaw: 0, pitch: 0, roll: 0, throttle: 0, throttleTarget: null, boost: false, firePrimary: false, fireSecondary: false,
});

/**
 * Past the edge of the sector the helm is gently overridden so the nose swings back to
 * the centre. It keeps the fight in one place without an invisible wall.
 */
function applyBoundaryAssist(ship, turn) {
    const distance = ship.position.length();
    ship.outOfBounds = distance > WORLD.arenaRadius;
    if (!ship.outOfBounds) return;

    const strength = clamp((distance - WORLD.arenaRadius) / 600, 0, 1);
    scratchToCentre.copy(ship.position).multiplyScalar(-1 / distance);
    // Express "towards the centre" in the ship's own axes to derive pitch / yaw commands.
    scratchInverse.copy(ship.quaternion).invert();
    scratchLocal.copy(scratchToCentre).applyQuaternion(scratchInverse);
    const assistYaw = clamp(scratchLocal.x * 2, -1, 1);
    const assistPitch = clamp(scratchLocal.y * 2, -1, 1);
    // If the centre is directly behind, the local x / y components vanish: pick a side.
    const behind = scratchLocal.z > 0.9 ? 1 : 0;
    turn.yaw = turn.yaw * (1 - strength) + (assistYaw + behind) * strength;
    turn.pitch = turn.pitch * (1 - strength) + assistPitch * strength;
}

const turnCommand = { yaw: 0, pitch: 0 };
const scratchTide = { helm: 1, quickness: 1, pitch: 0, yaw: 0, roll: 0 };

/**
 * Arcade flight model for the player's ship.
 * `controls.yaw` / `pitch` / `roll` are -1..1 stick deflections (yaw + = nose right,
 * pitch + = nose up, roll + = roll right); `controls.throttle` is -1..1 (S / W) and
 * `controls.throttleTarget`, when not null, is an absolute 0..1 throttle setting.
 */
/** Multipliers every player ship starts from; a ship class overrides the ones it changes. */
const DEFAULT_HANDLING = Object.freeze({ turn: 1, acceleration: 1, boostDuration: 1, boostMultiplier: 1 });

/**
 * How fast a player's ship turns with its stick hard over, radians a second about each of its
 * axes: the baseline bent by the class's own `handling.turn` (a Swift's is not a Bulwark's).
 * What flies a ship by its stick (core/systems/autoHelm.js) measures its commands by these.
 * @param {object} cls the ship's class (as refitted: Ship `cls`)
 * @param {{ pitch: number, yaw: number, roll: number }} out
 */
export function helmRates(cls, out) {
    const turn = cls.handling?.turn ?? DEFAULT_HANDLING.turn;
    out.pitch = PLAYER.pitchRate * turn;
    out.yaw = PLAYER.yawRate * turn;
    out.roll = PLAYER.rollRate * turn;
    return out;
}

export function updatePlayerFlight(world, ship, controls, dt) {
    const mode = POWER_MODES[ship.powerMode];

    // --- Rotation ------------------------------------------------------------------------
    turnCommand.yaw = controls.yaw;
    turnCommand.pitch = controls.pitch;
    applyBoundaryAssist(ship, turnCommand);

    // The chosen ship bends the baseline handling (see `handling` in config/shipClasses.js).
    const handling = { ...DEFAULT_HANDLING, ...ship.cls.handling };
    // In a black hole's pull the helm has less and less to give, answers later, and at last
    // the hull turns over by itself whatever the helm says (tidalStress.js).
    const tide = tidalHandling(ship, scratchTide);
    const turn = handling.turn * tide.helm;
    const response = 1 - Math.exp(-PLAYER.turnResponse * tide.quickness * dt);
    const angular = ship.angularVelocity;
    angular.x += (turnCommand.pitch * PLAYER.pitchRate * turn + tide.pitch - angular.x) * response;
    angular.y += (-turnCommand.yaw * PLAYER.yawRate * turn + tide.yaw - angular.y) * response;
    angular.z += (-controls.roll * PLAYER.rollRate * turn + tide.roll - angular.z) * response;

    scratchEuler.set(angular.x * dt, angular.y * dt, angular.z * dt, 'YXZ');
    ship.quaternion.multiply(scratchDelta.setFromEuler(scratchEuler)).normalize();

    // --- Throttle and boost --------------------------------------------------------------
    if (controls.throttleTarget != null) {
        // A finger on a touch screen sets the throttle outright; ease towards it so it never jerks.
        ship.throttle = approach(ship.throttle, clamp(controls.throttleTarget, 0, 1), PLAYER.throttleRate * 2 * dt);
    } else {
        ship.throttle = clamp(ship.throttle + controls.throttle * PLAYER.throttleRate * dt, 0, 1);
    }

    const wantsBoost = controls.boost && ship.boost > 0;
    // After running dry the boost must recharge a little before it can be re-engaged.
    if (ship.boost <= 0) ship.boostLockout = true;
    if (ship.boost > 0.25) ship.boostLockout = false;
    // The overdrive ability (config/abilities.js): a dash past the afterburner's top speed. It
    // burns nothing from the tank, and shows as an afterburner (flames, the camera, the sound).
    const overdrive = ship.effect('overdrive');
    const burning = wantsBoost && !ship.boostLockout && !overdrive;
    ship.boosting = burning || Boolean(overdrive);
    ship.boost = clamp(
        ship.boost + (burning ? -dt / (PLAYER.boostDuration * handling.boostDuration) : dt / PLAYER.boostRecharge),
        0, 1,
    );

    const cruiseSpeed = ship.cls.maxSpeed * mode.engine;
    // (An overburner out of a plundered station - a multiplayer match's spoils - makes the afterburner faster still.)
    const overburn = ship.spoils & SPOIL_BIT[SPOIL.OVERBURNER] ? SPOILS.boostSpeed : 1;
    const boostSpeed = cruiseSpeed * PLAYER.boostMultiplier * handling.boostMultiplier * overburn;
    const targetSpeed = overdrive ? boostSpeed * overdrive.speedMult : ship.boosting ? boostSpeed : cruiseSpeed * ship.throttle;
    const acceleration = PLAYER.acceleration * handling.acceleration * (overdrive ? overdrive.accelerationMult : ship.boosting ? 2.5 : 1);
    ship.speed = approach(ship.speed, targetSpeed, acceleration * dt);

    // --- Velocity follows the nose with a little drift -----------------------------------
    forwardOf(ship.quaternion, scratchForward);
    scratchDesiredVelocity.copy(scratchForward).multiplyScalar(ship.speed);
    ship.velocity.lerp(scratchDesiredVelocity, 1 - Math.exp(-PLAYER.driftDamping * dt));
}
