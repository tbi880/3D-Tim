import { Vector3 } from 'three';
import { WORLD } from '../../config/gameConfig.js';
import { approach, forwardOf, randomRange, randomUnitVector, turnTowards, upOf } from '../math.js';
import { areHostile } from './damage.js';
import { isValidTarget } from './targeting.js';

/**
 * AI pilots. Each behaviour is a tiny state machine that only decides two things:
 * "which way do I want to point" and "do I want to fire"; steering and weapons are
 * handled by shared helpers so every ship type moves by the same rules.
 */

const scratchToTarget = new Vector3();
const scratchDesired = new Vector3();
const scratchForward = new Vector3();
const scratchUp = new Vector3();
const scratchAway = new Vector3();
const scratchRandom = new Vector3();
const scratchHeading = new Vector3();
const scratchAhead = new Vector3();
const scratchAlong = new Vector3();
const scratchSide = new Vector3();
/** Which way off a blocked heading a detour is looked for, in order: [up, side] (see DETOUR_ANGLES). */
const DETOUR_WAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const DEFAULT_PREFERENCES = ['fighter', 'capital'];
/** How far from a great hull (metres, beyond its own size) a pilot starts steering straight away from it. */
const AVOID_MARGIN = 110;
/**
 * How far ahead a pilot looks for a great hull in its way: so many seconds of its flight, and
 * so many of its turning circles (a slow-turning ship of the line looks further), beyond its own length.
 */
const LOOK_AHEAD_SECONDS = 2.5;
const LOOK_AHEAD_TURNS = 1.2;
/** Seconds between two looks ahead (a long line through a station's pieces is not asked every frame): what was seen is steered by meanwhile. */
const LOOK_AHEAD_EVERY = 0.2;
/**
 * How far (radians) a heading that runs into a hull is turned off its way to find one that
 * clears it, the least first: over the hull (by the ship's own up), under it, to either side.
 * Long hulls - a station's ring - are got past over or under, not followed round.
 */
const DETOUR_ANGLES = [0.35, 0.7, 1.05, 1.4];
/** Room (metres) a pilot means to leave between its hull and a great hull it flies past. */
const PASSING_ROOM = 35;
/** Ship kinds that pilots steer around (a part bolted to a hull is steered round with the hull). */
const AVOIDED_KINDS = new Set(['capital', 'station', 'object']);
/** Bolt speed assumed when leading a target (close enough for every fighter weapon). */
const LEAD_SPEED = 640;

/**
 * The kinds of ship a pilot goes for, most wanted first: its class's - or, where the
 * difficulty says every fleet goes for players first (`pilotsFirst`, a match), players and then
 * its class's. Torpedo bombers keep to the big ships they are built for.
 */
function preferencesOf(world, ship) {
    const prefers = ship.cls.ai?.prefers ?? DEFAULT_PREFERENCES;
    if (!world.difficulty.pilotsFirst || prefers[0] === 'player' || ship.cls.behavior === 'bomber') return prefers;
    return ['player', ...prefers.filter((kind) => kind !== 'player')];
}

function targetKindFor(prefers, other) {
    if (other.isPlayer && prefers.includes('player')) return 'player';
    if (other.cls.behavior === 'bomber' && prefers.includes('bomber')) return 'bomber';
    return other.cls.kind;
}

/** Scores every hostile by distance and class preference and returns the best one. */
function chooseTarget(world, ship) {
    const ai = ship.ai;
    if (ai.forcedTargetTag) {
        const forced = world.findByTag(ai.forcedTargetTag);
        if (isValidTarget(forced)) return forced;
    }
    const prefers = preferencesOf(world, ship);
    let best = null;
    let bestScore = Infinity;
    for (const other of world.ships) {
        if (!isValidTarget(other) || !areHostile(ship, other)) continue;
        // Modules and shielded hulls are the player's job; AI gunners ignore them.
        if (other.cls.kind === 'module' || other.invulnerable) continue;
        let rank = prefers.indexOf(targetKindFor(prefers, other));
        if (rank < 0) rank = prefers.length + 1;
        const distance = ship.position.distanceTo(other.position);
        // A ship on guard leaves alone whatever keeps its distance - unless it has been shot at.
        // (Nor does a gunner pick out what a solar flare hides from it: World `flare.sensorRange`.)
        if (distance > Math.min(ai.engageRange, world.flare.sensorRange) && ship.lastAttacker !== other) continue;
        // A stable per-pair jitter spreads a squadron over several targets.
        const jitter = 0.75 + (((ship.id * 31 + other.id * 17) % 10) / 10) * 0.5;
        const score = distance * (1 + rank * 0.8) * jitter;
        if (score < bestScore) {
            bestScore = score;
            best = other;
        }
    }
    return best;
}

function refreshTarget(world, ship, dt) {
    const ai = ship.ai;
    ai.retargetTimer -= dt;
    if (ai.retargetTimer > 0 && isValidTarget(ship.target) && !ship.target.invulnerable) return;
    ship.target = chooseTarget(world, ship);
    ai.retargetTimer = randomRange(world.rng, 2, 4);
}

/**
 * Turns a heading that runs into a hull's face (outward `normal`) along it: what of the heading
 * goes into the face is taken out - all of it once the face is near (`urgency` 0..1, 1 = right
 * there) - and the ship is sent along the face the way it already slants across it (straight
 * at it: over it, by its own up), and a little off it.
 */
function steerAlong(ship, desired, normal, urgency) {
    const into = desired.dot(normal);
    if (into < 0) desired.addScaledVector(normal, -into * Math.min(1, urgency * 1.5));
    scratchAlong.copy(scratchHeading).addScaledVector(normal, -scratchHeading.dot(normal));
    if (scratchAlong.lengthSq() < 0.04) upOf(ship.quaternion, scratchAlong).addScaledVector(normal, -scratchAlong.dot(normal));
    if (scratchAlong.lengthSq() > 1e-6) desired.addScaledVector(scratchAlong.normalize(), urgency);
    desired.addScaledVector(normal, 0.5 * urgency);
}

/**
 * A heading near `desired` (a unit heading the ship cannot fly along: it meets `hull`) that clears
 * the hull for `length` metres for a ship of `radius`: `desired` turned by the least of
 * DETOUR_ANGLES that does it - over the hull, under it, then either side. False if none does.
 */
function detourRound(ship, hull, desired, length, radius, out) {
    upOf(ship.quaternion, scratchUp);
    scratchUp.addScaledVector(desired, -scratchUp.dot(desired));
    if (scratchUp.lengthSq() < 1e-6) {
        // (Heading straight up or down: any way across it will do for "up".)
        scratchUp.set(Math.abs(desired.x) < 0.9 ? 1 : 0, Math.abs(desired.x) < 0.9 ? 0 : 1, 0);
        scratchUp.addScaledVector(desired, -scratchUp.dot(desired));
    }
    scratchUp.normalize();
    scratchSide.crossVectors(desired, scratchUp);
    for (const angle of DETOUR_ANGLES) {
        const along = Math.cos(angle);
        const off = Math.sin(angle);
        for (const [up, side] of DETOUR_WAYS) {
            out.copy(desired).multiplyScalar(along).addScaledVector(scratchUp, up * off).addScaledVector(scratchSide, side * off);
            scratchAhead.copy(ship.position).addScaledVector(out, length);
            if (hull.solidSweep(ship.position, scratchAhead, radius, scratchAway) >= 1) return true;
        }
    }
    return false;
}

/** Radius (metres) a pilot keeps its hull in, for planning its way: one sphere for small craft, the biggest of a long hull's. */
function sizeOf(ship) {
    let size = 0;
    for (const sphere of ship.collisionSpheres) size = Math.max(size, sphere.radius);
    return size;
}

/**
 * Bends `desired` - the way a pilot wants to go - round the great hulls. It is made a heading
 * (unit length) first; then
 *   - a hull the ship is close to (within AVOID_MARGIN beyond its own size) pushes it straight away;
 *   - a hull in its way (what it would meet flying on as it goes, for LOOK_AHEAD_SECONDS and
 *     LOOK_AHEAD_TURNS of its turning circles) turns the heading - the nearer, the harder - to
 *     the nearest way past it that is clear (over it, under it or round it: detourRound), or,
 *     if there is none, along its face and a little off it.
 * Whatever its pilot does, no ship flies through a hull (collisions.js holds it out): this is so
 * that it does not have to.
 */
export function avoidHulls(world, ship, desired) {
    if (desired.lengthSq() > 1e-12) desired.normalize();
    else forwardOf(ship.quaternion, desired);
    const speed = ship.velocity.length();
    if (speed > 1) scratchHeading.copy(ship.velocity).multiplyScalar(1 / speed);
    else forwardOf(ship.quaternion, scratchHeading);
    const pace = Math.max(speed, 20);
    const lookAhead = pace * LOOK_AHEAD_SECONDS + (pace / Math.max(0.05, ship.cls.turnRate || 1)) * LOOK_AHEAD_TURNS + ship.halfLength;
    const size = sizeOf(ship);
    const margin = AVOID_MARGIN + size;
    scratchAhead.copy(ship.position).addScaledVector(scratchHeading, lookAhead);
    // The hull a pilot is attacking (or that the part it is attacking is bolted to) is one it flies
    // at on purpose and breaks away from by its own rule (its `breakDistance`): it is not steered
    // off it from afar, or it would never line up a shot. Close in, it is pushed off like any other.
    const target = ship.target?.isProjectile ? null : ship.target;
    const attacking = target?.parent ?? target;
    // What lies ahead is looked for every LOOK_AHEAD_EVERY seconds (each ship at its own moment);
    // in between, what was found then is steered by.
    const ahead = (ship.ai.hullAhead ??= {
        next: world.time + (ship.id % 12) * (LOOK_AHEAD_EVERY / 12), met: 1, normal: new Vector3(), hull: null, detour: new Vector3(), detoured: false,
    });
    const looking = world.time >= ahead.next;
    if (looking) {
        ahead.next = world.time + LOOK_AHEAD_EVERY;
        ahead.met = 1;
        ahead.hull = null;
    }
    for (const other of world.ships) {
        if (!AVOIDED_KINDS.has(other.cls.kind) || other === ship || !other.alive || other.arriving) continue;
        const reach = other.solidRadius + lookAhead + margin;
        if (other.position.distanceToSquared(ship.position) > reach * reach) continue;
        const distance = other.solidDistance(ship.position, margin, scratchAway);
        if (distance < margin) desired.addScaledVector(scratchAway, (1 - Math.max(0, distance) / margin) * 3);
        if (!looking || other === attacking) continue;
        const met = other.solidSweep(ship.position, scratchAhead, size + PASSING_ROOM, scratchAway);
        if (met < ahead.met) {
            ahead.met = met;
            ahead.normal.copy(scratchAway);
            ahead.hull = other;
        }
    }
    if (looking && ahead.hull) {
        // The hull ahead: if the way the pilot wants to go meets it too, a way past it near that.
        scratchAhead.copy(ship.position).addScaledVector(desired, lookAhead);
        const blocked = ahead.hull.solidSweep(ship.position, scratchAhead, size + PASSING_ROOM, scratchAway) < 1;
        ahead.detoured = blocked && detourRound(ship, ahead.hull, desired, lookAhead, size + PASSING_ROOM, ahead.detour);
        if (!blocked) {
            ahead.detour.copy(desired);
            ahead.detoured = true;
        }
    }
    if (ahead.met >= 1) return;
    if (ahead.detoured) desired.lerp(ahead.detour, Math.min(1, (1 - ahead.met) * 2)).normalize();
    else steerAlong(ship, desired, ahead.normal, 1 - ahead.met);
}

/**
 * Bends `desired` - the way a pilot wants to go - round great hulls (avoidHulls) and rocks:
 * rocks close by push it away. Past the sector's edge it is turned back.
 */
export function avoidObstacles(world, ship, desired) {
    avoidHulls(world, ship, desired);
    for (const obstacle of world.obstacles) {
        if (!obstacle.alive) continue;
        const margin = obstacle.radius + 50;
        const distanceSq = obstacle.position.distanceToSquared(ship.position);
        if (distanceSq > margin * margin) continue;
        scratchAway.copy(ship.position).sub(obstacle.position).normalize();
        desired.addScaledVector(scratchAway, 2);
    }
    // Keep the fight inside the sector.
    const fromCentre = ship.position.length();
    if (fromCentre > WORLD.arenaRadius) desired.addScaledVector(ship.position, -2 / fromCentre);
}

/** Turns towards `desired` and flies forward at `throttle` (0..1) of top speed. */
function steer(world, ship, desired, throttle, dt) {
    avoidObstacles(world, ship, desired);
    if (desired.lengthSq() > 1e-6) turnTowards(ship.quaternion, desired.normalize(), ship.cls.turnRate * dt);
    ship.speed = approach(ship.speed, ship.cls.maxSpeed * throttle, ship.cls.acceleration * dt);
    forwardOf(ship.quaternion, ship.velocity).multiplyScalar(ship.speed);
}

function coast(ship, dt) {
    ship.speed = approach(ship.speed, 0, (ship.cls.acceleration || 10) * dt);
    forwardOf(ship.quaternion, ship.velocity).multiplyScalar(ship.speed);
}

function pickBreakDirection(world, ship, target) {
    const ai = ship.ai;
    forwardOf(ship.quaternion, scratchForward);
    randomUnitVector(world.rng, scratchRandom);
    ai.breakDirection.copy(ship.position).sub(target.position).normalize().multiplyScalar(0.35)
        .addScaledVector(scratchRandom, 0.9)
        .addScaledVector(scratchForward, 0.7)
        .normalize();
}

// ---- Behaviours -------------------------------------------------------------------------

/** Attack run until too close, break away for a few seconds, come back around. */
function updateFighter(world, ship, dt) {
    const ai = ship.ai;
    const target = ship.target;
    ai.wantsFire = false;
    if (!target) {
        coast(ship, dt);
        return;
    }
    const config = ship.cls.ai;
    scratchToTarget.copy(target.position).sub(ship.position);
    const distance = target.distanceToPoint(ship.position);
    ai.stateTimer -= dt;

    if (ai.state === 'break') {
        if (ai.stateTimer <= 0 || distance > 3200) ai.state = 'attack';
        steer(world, ship, scratchDesired.copy(ai.breakDirection), 1, dt);
        return;
    }

    // (Too close is too close to the hull as its model shows it, too: a great hull's reaches past its hit boxes.)
    if (Math.min(distance, target.solidDistance(ship.position, config.breakDistance)) < config.breakDistance) {
        ai.state = 'break';
        ai.stateTimer = randomRange(world.rng, 1.8, 3.4);
        pickBreakDirection(world, ship, target);
        return;
    }

    // Aim ahead of a moving target.
    const leadTime = Math.min(2, distance / LEAD_SPEED);
    scratchDesired.copy(target.position).addScaledVector(target.velocity, leadTime).sub(ship.position);
    forwardOf(ship.quaternion, scratchForward);
    const aimError = scratchForward.angleTo(scratchDesired);
    ai.wantsFire = distance < config.attackRange && aimError < 0.16;
    steer(world, ship, scratchDesired, 1, dt);
}

/** Close on a capital ship, launch a torpedo, run, repeat. */
function updateBomber(world, ship, dt) {
    const ai = ship.ai;
    const target = ship.target;
    ai.wantsFire = false;
    if (!target) {
        coast(ship, dt);
        return;
    }
    scratchToTarget.copy(target.position).sub(ship.position);
    ai.stateTimer -= dt;

    if (ai.state === 'retreat') {
        if (ai.stateTimer <= 0) ai.state = 'attack';
        steer(world, ship, scratchDesired.copy(ai.breakDirection), 1, dt);
        return;
    }

    if (ai.firedThisFrame) {
        ai.firedThisFrame = false;
        ai.state = 'retreat';
        ai.stateTimer = ship.cls.ai.retreatTime * randomRange(world.rng, 0.8, 1.2);
        pickBreakDirection(world, ship, target);
        ai.breakDirection.addScaledVector(scratchToTarget.normalize(), -1).normalize();
        return;
    }
    ai.wantsFire = true;
    steer(world, ship, scratchDesired.copy(scratchToTarget), 1, dt);
}

/** Close to stand-off range, then circle the target presenting a broadside. */
function updateCapital(world, ship, dt) {
    const ai = ship.ai;
    const target = ship.target;
    if (ai.mode === 'hold' || ship.cls.maxSpeed <= 0 || !target) {
        coast(ship, dt);
        return;
    }
    const standoff = ship.cls.ai?.standoff ?? 700;
    scratchToTarget.copy(target.position).sub(ship.position);
    const distance = scratchToTarget.length();
    scratchToTarget.multiplyScalar(1 / Math.max(distance, 1e-3));

    if (distance > standoff * 1.2) {
        steer(world, ship, scratchDesired.copy(scratchToTarget), 1, dt);
        return;
    }
    upOf(ship.quaternion, scratchUp);
    scratchDesired.crossVectors(scratchToTarget, scratchUp);
    if (scratchDesired.lengthSq() < 1e-4) scratchDesired.set(1, 0, 0);
    scratchDesired.normalize();
    if (distance < standoff * 0.7) scratchDesired.addScaledVector(scratchToTarget, -0.6);
    steer(world, ship, scratchDesired, 0.55, dt);
}

/**
 * How far from the end of its course (metres) a ship on one counts as there, and how slow (m/s).
 * (It brakes to be there: see updateCourse.)
 */
const COURSE_REACH = 6;
const COURSE_REST = 1.5;

/** True once a ship on a course (`ai.mode` 'course') has come to rest at the end of it. */
export function courseDone(ship) {
    const { course } = ship.ai;
    return Boolean(course) && ship.position.distanceTo(course.to) <= COURSE_REACH && ship.speed <= COURSE_REST;
}

/**
 * Seconds a ship on a course still needs to the end of it: what is left of its warp-in, getting
 * up to its speed from the speed it has, the run at that speed, and the braking at the end.
 */
export function courseSeconds(ship) {
    const { course } = ship.ai;
    if (!course) return 0;
    const { maxSpeed, acceleration } = ship.cls;
    const left = ship.position.distanceTo(course.to);
    if (left <= COURSE_REACH || maxSpeed <= 0) return 0;
    const speed = Math.min(ship.speed, maxSpeed);
    const gathering = (maxSpeed * maxSpeed - speed * speed) / (2 * acceleration);
    const braking = (maxSpeed * maxSpeed) / (2 * acceleration);
    const flying = left > gathering + braking
        ? (maxSpeed - speed) / acceleration + (left - gathering - braking) / maxSpeed + maxSpeed / acceleration
        // Too near to get up to speed: about what braking from here takes.
        : Math.sqrt((2 * left) / acceleration);
    return Math.max(0, ship.warpTimer) + flying;
}

/**
 * A ship on a course (`ai.mode` 'course', `ai.course.to` a point): it flies straight at that
 * point at its speed, whatever is going on round it - it steers round nothing and chases
 * nobody; its turrets fight for themselves - brakes so as to stop on it, and stays there,
 * turned the way `ai.course.facing` says if that is given. (A multiplayer match's raiding
 * battleship on its way to a station's dock: modes/battleRoyale/raids.js.)
 */
function updateCourse(ship, dt) {
    const { course } = ship.ai;
    ship.ai.wantsFire = false;
    scratchDesired.copy(course.to).sub(ship.position);
    const left = scratchDesired.length();
    const { maxSpeed, acceleration, turnRate } = ship.cls;
    if (left <= COURSE_REACH) {
        // There: what is left of its way is taken up, and it is held on the spot.
        ship.speed = approach(ship.speed, 0, acceleration * dt);
        if (course.facing) turnTowards(ship.quaternion, scratchHeading.copy(course.facing), turnRate * dt);
        ship.velocity.copy(scratchDesired).multiplyScalar(Math.min(1, 2 * dt) / Math.max(dt, 1e-6));
        return;
    }
    scratchDesired.multiplyScalar(1 / left);
    turnTowards(ship.quaternion, scratchDesired, turnRate * dt);
    // As fast as it can still stop from, at the most.
    const wanted = Math.min(maxSpeed, Math.sqrt(2 * acceleration * left));
    ship.speed = approach(ship.speed, wanted, acceleration * dt);
    // (Along the line to the point, not along the nose: a hull that was pushed off its line by another comes back to it.)
    ship.velocity.copy(scratchDesired).multiplyScalar(Math.min(ship.speed, left / Math.max(dt, 1e-6)));
}

/** Leaving the battle: fly straight out and vanish when the timer expires. */
function updateFleeing(world, ship, dt) {
    ship.ai.wantsFire = false;
    scratchDesired.copy(ship.position);
    if (scratchDesired.lengthSq() < 1) forwardOf(ship.quaternion, scratchDesired);
    steer(world, ship, scratchDesired, 1, dt);
}

export function updateAI(world, ship, dt) {
    const behavior = ship.cls.behavior;
    if (behavior === 'module' || behavior === 'static' || ship.arriving) return;
    if (ship.ai.mode === 'flee') {
        updateFleeing(world, ship, dt);
        return;
    }
    refreshTarget(world, ship, dt);
    if (ship.ai.mode === 'course' && ship.ai.course) {
        updateCourse(ship, dt);
        return;
    }
    switch (behavior) {
        case 'fighter': updateFighter(world, ship, dt); break;
        case 'bomber': updateBomber(world, ship, dt); break;
        case 'capital': updateCapital(world, ship, dt); break;
        default: break;
    }
}
