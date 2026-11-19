import { Vector3 } from 'three';
import { TARGETING } from '../../config/gameConfig.js';
import { degToRad, forwardOf } from '../math.js';
import { areHostile, mayAttack } from './damage.js';

const scratchForward = new Vector3();
const scratchToTarget = new Vector3();
const scratchRayPoint = new Vector3();

export function isValidTarget(target) {
    // A cloaked ship (config/abilities.js) is there, but nothing can hold a lock on it.
    return Boolean(target && target.alive && target.targetable !== false && !target.arriving && !target.cloaked);
}

/**
 * False when `target` is further from `ship` than anything can be seen while a solar flare has
 * the sensors (World `flare.sensorRange`, hull to hull: a big ship is seen by its nearest plate).
 * Always true otherwise.
 */
export function isInSensorRange(world, ship, target) {
    const { sensorRange } = world.flare;
    if (sensorRange === Infinity) return true;
    // (A torpedo that is locked on to be shot down has no hull to measure to.)
    const distance = target.isProjectile ? target.position.distanceTo(ship.position) : target.distanceToPoint(ship.position, sensorRange);
    return distance <= sensorRange;
}

/**
 * The point on a target that a gunner looking along `forward` from `origin` would aim at.
 * For small targets this is their centre; for capital ships it is the point of the hull
 * nearest to the line of sight, so "aiming at the stern" works.
 */
export function aimPointOn(target, origin, forward, out) {
    if (target.isProjectile || !target.halfExtents) return out.copy(target.position);
    const along = Math.max(0, scratchToTarget.copy(target.position).sub(origin).dot(forward));
    scratchRayPoint.copy(origin).addScaledVector(forward, along);
    return target.closestPoint(scratchRayPoint, out);
}

/**
 * Angle (rad) between `forward` and the nearest edge of the target as seen from `origin`.
 * 0 means the line of sight passes through the target.
 */
export function angleOffAxis(target, origin, forward, aimPoint) {
    scratchToTarget.copy(aimPoint).sub(origin);
    const distance = scratchToTarget.length();
    if (distance < 1e-3) return 0;
    const angle = Math.acos(Math.min(1, Math.max(-1, scratchToTarget.dot(forward) / distance)));
    // Box hulls already return an aim point on the hull itself, so they need no extra allowance.
    const angularRadius = target.halfExtents ? 0 : Math.atan2(target.radius, distance);
    return Math.max(0, angle - angularRadius);
}

/** Hostile ships a player ship (default: the local one) is allowed to lock, nearest first. */
export function getLockCandidates(world, player = world.player) {
    if (!player) return [];
    const candidates = [];
    for (const ship of world.ships) {
        if (!isValidTarget(ship) || !areHostile(player, ship)) continue;
        const distance = ship.position.distanceTo(player.position);
        if (distance > TARGETING.lockRange || !isInSensorRange(world, player, ship)) continue;
        candidates.push({ ship, distance });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates.map((entry) => entry.ship);
}

/**
 * The hostile ship closest to the crosshair, or null if none is inside the cone.
 * `forward` (unit vector) looks along another line instead of the nose: in VR, where the
 * pilot is looking. `player` is the ship doing the looking (default: the local one).
 */
export function findTargetNearCrosshair(world, coneDeg = TARGETING.crosshairConeDeg, forward = null, player = world.player) {
    if (!player) return null;
    if (forward) scratchForward.copy(forward);
    else forwardOf(player.quaternion, scratchForward);
    const maxAngle = degToRad(coneDeg);
    const aimPoint = new Vector3();
    let best = null;
    let bestAngle = maxAngle;
    for (const ship of getLockCandidates(world, player)) {
        aimPointOn(ship, player.position, scratchForward, aimPoint);
        const angle = angleOffAxis(ship, player.position, scratchForward, aimPoint);
        if (angle < bestAngle) {
            bestAngle = angle;
            best = ship;
        }
    }
    return best;
}

/**
 * A ship the player may attack but is not hostile to (friendly fire: one of their own side's
 * computer-flown ships), if one is almost exactly under the crosshair.
 */
export function findFriendlyUnderCrosshair(world, forward = null, player = world.player) {
    if (!player) return null;
    if (forward) scratchForward.copy(forward);
    else forwardOf(player.quaternion, scratchForward);
    const maxAngle = degToRad(TARGETING.friendlyConeDeg);
    const aimPoint = new Vector3();
    let best = null;
    let bestAngle = maxAngle;
    for (const ship of world.ships) {
        if (ship === player || !isValidTarget(ship) || areHostile(player, ship) || !mayAttack(world, player, ship)) continue;
        if (ship.position.distanceTo(player.position) > TARGETING.lockRange || !isInSensorRange(world, player, ship)) continue;
        aimPointOn(ship, player.position, scratchForward, aimPoint);
        const angle = angleOffAxis(ship, player.position, scratchForward, aimPoint);
        if (angle < bestAngle) {
            bestAngle = angle;
            best = ship;
        }
    }
    return best;
}

export function findNearestHostile(world, ship, filter = null) {
    let best = null;
    let bestDistance = Infinity;
    for (const other of world.ships) {
        if (!isValidTarget(other) || !areHostile(ship, other)) continue;
        if (filter && !filter(other)) continue;
        const distance = other.position.distanceToSquared(ship.position);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = other;
        }
    }
    return best;
}
