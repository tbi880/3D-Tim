import { Vector3 } from 'three';
import { GAME_EVENTS } from '../EventBus.js';
import { clamp } from '../math.js';
import { applyDamage } from './damage.js';
import { damageObstacle } from './obstacles.js';
import { endStealth } from './stealth.js';
import { isAdrift } from './tidalStress.js';

const scratchCentre = new Vector3();
const scratchFrom = new Vector3();
const scratchNormal = new Vector3();
const scratchMotion = new Vector3();
const scratchStep = new Vector3();
const scratchOwn = new Vector3();

const COLLISION_DAMAGE_COOLDOWN = 0.6;
/** Damage from ramming an asteroid at cruise speed: a base amount plus some per metre of rock, capped. */
const ROCK_DAMAGE_BASE = 8;
const ROCK_DAMAGE_PER_METRE = 1.3;
const ROCK_DAMAGE_MAX = 95;
/** Hull points lost per unit of closing speed (clamped), so a scrape stings but rarely kills. */
const COLLISION_DAMAGE_PER_SPEED = 0.11;
/** How far (metres) a ship stopped by a hull is left off it, so that it starts its next step clear. */
const SKIN = 0.05;
/** Most times in one step a ship is pushed out of one hull it is caught in (a corner can take two). */
const PUSH_ROUNDS = 3;
/** The kinds of hull no ship can fly through: what flies is held out of them, and pilots plan their way round them. */
export const SOLID_KINDS = new Set(['capital', 'station', 'module', 'object']);

/** World position of one of a ship's collision spheres (see Ship.collisionSpheres). */
function sphereCentre(ship, sphere, out) {
    return out.copy(sphere.centre).applyQuaternion(ship.quaternion).add(ship.position);
}

/**
 * True for a ship that flies itself - a pilot's, a fighter, a bomber, a ship of the line with
 * engines (even one holding still) - and so is held out of the great hulls. Not one that cannot
 * move (a station, a wreck), a part bolted to another hull, one still dropping out of warp, or a
 * great hull the black hole has taken out of anybody's hands.
 */
function flies(ship) {
    if (!ship.alive || ship.arriving || ship.parent || isAdrift(ship)) return false;
    const { behavior, maxSpeed } = ship.cls;
    return behavior === 'player' || behavior === 'fighter' || behavior === 'bomber' || (behavior === 'capital' && maxSpeed > 0);
}

/** True for a hull no ship can fly through, as it stands now (not one still dropping out of warp). */
function isSolid(ship) {
    return SOLID_KINDS.has(ship.cls.kind) && ship.alive && !ship.arriving;
}

/** The world's solid hulls this step (isSolid), gathered once for every ship that is held out of them. */
const solids = [];

/**
 * What a ship that runs into a hull does: with its way into the hull (along the hull's face
 * `normal`) taken out of its velocity it slides along it. A pilot's ship bounces off instead,
 * loses half its speed and - `harm` - some hull, at most once every COLLISION_DAMAGE_COOLDOWN.
 */
function meetHull(world, ship, other, normal, point, harm) {
    const closing = -scratchMotion.subVectors(ship.velocity, other.velocity).dot(normal);
    if (closing <= 0) return;
    if (!ship.isPlayer) {
        ship.velocity.addScaledVector(normal, closing);
        return;
    }
    ship.velocity.addScaledVector(normal, closing * 1.4);
    ship.speed *= 0.5;
    if (!harm || world.time < ship.collisionReadyAt) return;
    ship.collisionReadyAt = world.time + COLLISION_DAMAGE_COOLDOWN;
    applyDamage(world, ship, clamp(closing * COLLISION_DAMAGE_PER_SPEED, 3, 18), { point });
    // Whatever it was hiding under, a ship that runs into something is seen.
    endStealth(world, ship);
    world.events.emit(GAME_EVENTS.PLAYER_COLLISION, { speed: closing, ship });
}

/**
 * Holds one ship out of one great hull, after this step's move (`step` seconds). Each of its
 * collision spheres is followed along the way it went relative to the hull this step: where
 * that ran into the hull, it is put back where it touched. Then, whatever still overlaps the
 * hull (a hull that moved into it, a ship that was put there) is pushed out by the shortest way.
 */
function keepOutOf(world, ship, other, step, harm) {
    // This step's move as the hull saw it (the hull's own move taken off).
    scratchStep.subVectors(ship.velocity, other.velocity).multiplyScalar(step);
    const moved = scratchStep.length();
    for (const sphere of ship.collisionSpheres) {
        sphereCentre(ship, sphere, scratchCentre);
        // A sphere that moved less than half its size cannot have passed into a hull it was clear
        // of: what overlaps is found below. Only a longer step is followed along its way.
        scratchFrom.copy(scratchCentre).sub(scratchStep);
        const t = moved > sphere.radius * 0.5 ? other.solidSweep(scratchFrom, scratchCentre, sphere.radius, scratchNormal) : Infinity;
        if (t < 1) {
            // Back to where it touched, and a hair off the face.
            ship.position.addScaledVector(scratchStep, t - 1).addScaledVector(scratchNormal, SKIN);
            sphereCentre(ship, sphere, scratchCentre);
            meetHull(world, ship, other, scratchNormal, scratchCentre, harm);
        }
        for (let round = 0; round < PUSH_ROUNDS; round++) {
            const distance = other.solidDistance(scratchCentre, sphere.radius, scratchNormal);
            if (distance >= sphere.radius) break;
            ship.position.addScaledVector(scratchNormal, sphere.radius - distance + SKIN);
            sphereCentre(ship, sphere, scratchCentre);
            meetHull(world, ship, other, scratchNormal, scratchCentre, harm);
        }
    }
}

/**
 * Holds `ship` out of every great hull in its world: see keepOutOf. `harm`: a pilot's ship that
 * hits one loses some hull (where its device only shows what the host decides, nothing is harmed).
 * `hulls`: the world's solid hulls, if the caller has gathered them already.
 */
export function keepOutOfHulls(world, ship, step, harm = true, hulls = null) {
    ship.collisionReadyAt ??= 0;
    const moved = ship.velocity.length() * step;
    for (const other of hulls ?? world.ships) {
        // (Not itself, nor a part bolted to it.)
        if (other === ship || other.parent === ship || (!hulls && !isSolid(other))) continue;
        const reach = other.solidRadius + ship.boundingRadius + moved + other.velocity.length() * step + 1;
        if (ship.position.distanceToSquared(other.position) > reach * reach) continue;
        keepOutOf(world, ship, other, step, harm);
    }
}

/**
 * No ship flies through a great hull: every ship that flies (see `flies`) is held out of them,
 * after the step's move. A pilot's ship bounces off and is scraped; a computer-flown one slides
 * along (its pilot means to steer round them: aiPilot.js avoidHulls). Pilots' ships also
 * smash rocks they fly into, and pay for it.
 *
 * While the story has the helm (warp, docking) a pilot's ship flies a scripted path: it may
 * pass through a hangar door into a hull, and is not held out or scraped on the way.
 * @param {import('../World.js').World} world
 * @param {number} step seconds of this step
 */
export function resolveCollisions(world, step) {
    solids.length = 0;
    for (const ship of world.ships) if (isSolid(ship)) solids.push(ship);
    for (const ship of world.ships) {
        if (!flies(ship) || (ship.isPlayer && world.controlsLocked)) continue;
        if (solids.length > 0) keepOutOfHulls(world, ship, step, true, solids);
        if (ship.isPlayer) hitRocks(world, ship);
    }
    solids.length = 0;
}

/** A pilot's ship that touches a rock smashes it, and pays for it: more for a bigger rock, more at speed. */
function hitRocks(world, player) {
    for (const obstacle of world.obstacles) {
        if (!obstacle.alive) continue;
        const outer = obstacle.radius + player.boundingRadius;
        if (obstacle.position.distanceToSquared(player.position) > outer * outer) continue;
        const touching = player.collisionSpheres.some((sphere) => {
            const reach = obstacle.radius + sphere.radius;
            return sphereCentre(player, sphere, scratchOwn).distanceToSquared(obstacle.position) <= reach * reach;
        });
        if (!touching) continue;
        const speedFactor = 0.45 + 0.55 * Math.min(1.5, player.velocity.length() / Math.max(1, player.cls.maxSpeed));
        damageObstacle(world, obstacle, Infinity, obstacle.position);
        applyDamage(world, player, clamp(ROCK_DAMAGE_BASE + obstacle.radius * ROCK_DAMAGE_PER_METRE, 0, ROCK_DAMAGE_MAX) * speedFactor, {
            point: obstacle.position,
        });
        endStealth(world, player);
        world.events.emit(GAME_EVENTS.PLAYER_COLLISION, { speed: player.speed, ship: player });
    }
}
