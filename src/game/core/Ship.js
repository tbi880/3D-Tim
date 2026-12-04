import { Vector3, Quaternion } from 'three';
import { abilityOf, passiveOf } from '../config/abilities.js';
import { PLAYER } from '../config/gameConfig.js';
import { cleanSpoilsMask } from '../config/weapons.js';
import { hullShapeOf } from './HullShape.js';
import { clamp, hypot3 } from './math.js';

let nextShipId = 1;

const scratchLocal = new Vector3();
const scratchCandidate = new Vector3();
const scratchNormal = [0, 0, 0];
const AXES = ['x', 'y', 'z'];
/** Metres a bounding-sphere shortcut must clear a caller's limit by (see Ship.distanceToPoint). */
const BOUND_MARGIN = 0.01;

/** Builds the list of hit boxes ({ centre, half } in the ship's own axes) from a class definition. */
function createBoxes(cls) {
    if (cls.hitBoxes) {
        return cls.hitBoxes.map(([cx, cy, cz, hx, hy, hz]) => ({ centre: new Vector3(cx, cy, cz), half: new Vector3(hx, hy, hz) }));
    }
    if (cls.halfExtents) return [{ centre: new Vector3(), half: new Vector3().fromArray(cls.halfExtents) }];
    return null;
}

function overallHalfExtents(boxes) {
    const half = new Vector3();
    for (const box of boxes) {
        for (const axis of AXES) half[axis] = Math.max(half[axis], Math.abs(box.centre[axis]) + box.half[axis]);
    }
    return half;
}

/** One sphere for small craft; for box hulls a row of spheres down each box's long axis. */
function createCollisionSpheres(boxes, radius) {
    if (!boxes) return [{ centre: new Vector3(), radius }];
    const spheres = [];
    for (const { centre, half } of boxes) {
        const sphereRadius = Math.max(half.x, half.y);
        const count = Math.max(1, Math.ceil(half.z / sphereRadius));
        for (let i = 0; i < count; i++) {
            const along = count === 1 ? 0 : -half.z + sphereRadius + (i * (2 * half.z - 2 * sphereRadius)) / (count - 1);
            spheres.push({ centre: new Vector3(centre.x, centre.y, centre.z + along), radius: sphereRadius });
        }
    }
    return spheres;
}

// The box helpers below spell the three axes out: they run for every ship near every shot,
// pilot and turret each frame, and `point[axis]` lookups by name cost several times as much.

function clampToBox(point, { centre, half }, out) {
    out.x = clamp(point.x, centre.x - half.x, centre.x + half.x);
    out.y = clamp(point.y, centre.y - half.y, centre.y + half.y);
    out.z = clamp(point.z, centre.z - half.z, centre.z + half.z);
    return out;
}

/** Slab test: distance along a ray (in the ship's axes) to a box, or Infinity. */
function raycastBox(origin, direction, box) {
    let near = -Infinity;
    let far = Infinity;
    for (const axis of AXES) {
        const start = origin[axis] - box.centre[axis];
        const step = direction[axis];
        if (Math.abs(step) < 1e-9) {
            if (Math.abs(start) > box.half[axis]) return Infinity;
            continue;
        }
        const t1 = (-box.half[axis] - start) / step;
        const t2 = (box.half[axis] - start) / step;
        near = Math.max(near, Math.min(t1, t2));
        far = Math.min(far, Math.max(t1, t2));
        if (near > far) return Infinity;
    }
    return far < 0 ? Infinity : Math.max(near, 0);
}
const scratchInverse = new Quaternion();
const scratchDirection = new Vector3();

/**
 * One ship (or ship-like object) in the simulation. It is a plain data holder: behaviour
 * lives in core/systems/*, and rendering reads these fields every frame.
 */
export class Ship {
    /**
     * @param {string} classId key in SHIP_CLASSES
     * @param {object} cls the class definition
     * @param {object} [options] per-instance overrides (see World.spawnShip)
     */
    constructor(classId, cls, options = {}) {
        this.id = nextShipId++;
        this.classId = classId;
        this.cls = cls;
        this.faction = options.faction ?? cls.faction;
        this.nameKey = options.nameKey ?? cls.nameKey;
        /** Proper name shown instead of the class name (e.g. "Harrier"). */
        this.callsign = options.callsign ?? null;
        this.group = options.group ?? null;
        this.tags = new Set(options.tags ?? []);
        /** Persistent ships are written into checkpoints and restored on load. */
        this.persistent = options.persistent ?? false;
        this.isPlayer = cls.behavior === 'player';
        this.isProjectile = false;

        this.position = new Vector3();
        this.quaternion = new Quaternion();
        this.velocity = new Vector3();
        this.speed = 0;
        this.throttle = this.isPlayer ? PLAYER.startThrottle : 1;

        /**
         * Hit shape. Small craft are spheres of `radius`. Larger ships are one or more boxes
         * that turn with the ship: `halfExtents` [x, y, z] is a single box around the centre,
         * `hitBoxes` [[cx, cy, cz, hx, hy, hz], ...] is several (hull, blades, towers...).
         */
        this.radius = cls.radius;
        this.boxes = createBoxes(cls);
        /** Half size of the whole ship (x = half width, y = half height, z = half length), or null for spheres. */
        this.halfExtents = this.boxes ? overallHalfExtents(this.boxes) : null;
        /** Radius of the sphere that encloses the whole hit shape (markers, effects, spacing). */
        this.boundingRadius = this.halfExtents ? this.halfExtents.length() : cls.radius;
        /** Spheres (local centre + radius) that stand in for the hull when it runs into a great hull. */
        this.collisionSpheres = createCollisionSpheres(this.boxes, cls.radius);
        /**
         * A great hull's solid as its model shows it (core/HullShape.js): what no ship can fly
         * through. Null for small craft and for hulls without one (their hit shape stands in).
         */
        this.solid = cls.kind === 'fighter' ? null : hullShapeOf(cls.model);
        /** Radius round the centre that holds the whole solid. */
        this.solidRadius = this.solid ? this.solid.radius : this.boundingRadius;

        this.maxHull = cls.hull;
        this.hull = cls.hull * clamp(options.hullFraction ?? 1, 0.01, 1);
        /** Damage can never take the hull below this (used for story-protected ships). */
        this.minHull = 0;
        this.maxShield = cls.shield;
        this.shield = cls.shield;
        this.shieldCooldown = 0;
        /** Seconds the shield is held down, unable to come back (a breach torpedo's blast: systems/damage.js `stripShield`). */
        this.shieldDown = 0;
        /**
         * True while nothing can lock the ship or fire on it (the cloak ability, or a stealth
         * coating: `stealth`). Kept by systems/abilities.js and systems/stealth.js where the ship
         * is simulated, by the host's snapshots on other devices.
         */
        this.cloaked = false;
        /** Seconds a stealth coating still hides the ship (0: none): a cloak it was given, not its own ability (systems/stealth.js). */
        this.stealth = 0;

        this.alive = true;
        this.invulnerable = options.invulnerable ?? cls.invulnerable ?? false;
        this.targetable = options.targetable ?? cls.targetable ?? true;

        /** Weapon runtime states, created by systems/weapons.js. */
        this.weapons = [];
        this.weaponsOnline = options.weaponsOnline ?? true;
        /** Current target: a Ship, or a Projectile for point-defence weapons. */
        this.target = null;

        this.ai = {
            mode: options.aiMode ?? cls.ai?.mode ?? 'normal',
            state: 'attack',
            stateTimer: 0,
            retargetTimer: 0,
            forcedTargetTag: options.targetTag ?? null,
            /** Hostiles further away than this (metres) are ignored until they attack; Infinity = hunt anything in the sector. */
            engageRange: options.engageRange ?? Infinity,
            wantsFire: false,
            firedThisFrame: false,
            breakDirection: new Vector3(),
            /** Personal preference noise so a squadron does not all pick the same target. */
            bias: 1,
            /** With `mode` 'course': where the ship is flying to and stops, `{ to: Vector3, facing: Vector3 | null }` (systems/aiPilot.js updateCourse). */
            course: null,
        };

        /** Modules are mounted on a parent ship at a fixed local offset. */
        this.parent = null;
        this.mountOffset = null;

        this.spawnTime = 0;
        /** Seconds left of the warp-in animation (see `arriving`), and its total length. */
        this.warpTimer = 0;
        this.warpDuration = 1;
        this.lastDamagedAt = -Infinity;
        /** World time of the last hit absorbed by shields (drives the shield shimmer). */
        this.lastShieldHitAt = -Infinity;
        this.lastAttacker = null;
        this.hitEffectTimer = 0;
        /** Set when the ship is told to leave; it is removed once this reaches zero. */
        this.despawnTimer = null;
        /** Seconds this hull takes to break up once destroyed, where a staged ending needs other than its size gives (scene/effects/breakup.js); null otherwise. Only drawn. */
        this.breakupSeconds = null;
        /** True for a ship with nothing left to burn: its engines are dark (a staged ending's dead fleets). Only drawn. */
        this.powerless = false;
        /** True while the pull of a black hole bearing down on the place (World `tide`) does not show on this hull: a pilot's gravity shield is on. Only drawn. */
        this.tideProof = false;
        /** True while that gravity shield is to be seen round the hull (scene/effects/EquipmentEffects.js). Only drawn. */
        this.tideShell = false;
        /**
         * True while an emergency shield - a game mode's equipment - holds this hull: no hit takes
         * it below its floor (`minHull`). The rules are the mode's; this is what every device is
         * told (SHIP_FLAG.LAST_STAND) and what is drawn round the hull.
         */
        this.lastStand = false;
        /**
         * True while the ship's jump drive spools up to leave the place (a game mode's jump), and
         * `jumpBoosted` when it is an overdrive chip that drives it. Told to every device
         * (SHIP_FLAG.JUMPING, WORLD_EVENT.EFFECT) and drawn; nothing else reads them.
         */
        this.jumping = false;
        this.jumpBoosted = false;
        /**
         * 0..1 how hard a black hole pulls at this ship right now (0: not at all - none there, or
         * a gravity shield holds it off). A pilot's ship: its helm fails and it tumbles by this
         * and by the hull it has left. A great hull the computer flies: it turns over, out of
         * control (both core/systems/tidalStress.js). Set every step by the game mode on the
         * host, and by its presenter for the ship flown on a device.
         */
        this.tidePull = 0;
        /**
         * How the hull is turning by itself, radians a second about the world's axes (zero: it is
         * not): a great hull adrift in a black hole's pull (core/systems/tidalStress.js
         * `updateAdrift`; on a client, read off the host's snapshots). Its wreck goes on turning
         * so (scene/effects/breakup.js). `tumbled`: radians it has turned so far.
         */
        this.spin = new Vector3();
        this.tumbled = 0;

        // Player-only state.
        /**
         * Who flies this ship in a multiplayer match (a player id), or null in single player.
         * Every player ship is `isPlayer`; `world.player` is the one flown on this device.
         */
        this.pilotId = options.pilotId ?? null;
        /** Refit levels this ship was built with ({ rating: levels }, core/refit.js). */
        this.upgrades = options.upgrades ?? null;
        /**
         * The spoils fitted to this ship (config/weapons.js SPOIL_BIT, as bits; 0: none): stronger
         * beams, a heavier torpedo that eats the hull it hits, a faster afterburner. A game mode
         * fits them (multiplayer: modes/battleRoyale/spoils.js); the weapons and the flight model read them.
         */
        this.spoils = cleanSpoilsMask(options.spoils ?? 0);
        /** While a hull is being eaten by erosion warheads (core/systems/erosion.js): { left, stacks, source, weapon }; null while it is not. */
        this.erosion = null;
        /** Held controls (see IDLE_CONTROLS), refreshed every frame by whoever has the helm. */
        this.controls = null;
        /** Whether a ship-mounted cannon is on this ship this step: 0 no, 1 tracking, 2 locked. */
        this.cannonLock = 0;
        /** True while the ship is past the sector's edge and the helm is being nudged back. */
        this.outOfBounds = false;
        this.energy = PLAYER.energyMax;
        this.energyRegenDelay = 0;
        this.boost = 1;
        this.boosting = false;
        this.powerMode = 'balanced';
        this.angularVelocity = new Vector3();
        this.beamFiring = false;
        /**
         * The ship's active ability (config/abilities.js, systems/abilities.js), or null for a
         * class without one: its definition, seconds until it can be used again, seconds its
         * effect still lasts, and - for the torpedo - the warhead in flight (`armed` while it
         * can be set off; `projectile` only where the ship is simulated).
         */
        const ability = abilityOf(cls);
        this.ability = ability ? { def: ability, cooldown: 0, active: 0, armed: false, projectile: null } : null;
        /** The definition of the ship's passive ability (config/abilities.js PASSIVES), or null. */
        this.passive = passiveOf(cls);
    }

    /** The definition of the ship's ability while its effect of `kind` is running, else null. */
    effect(kind) {
        const ability = this.ability;
        return ability && ability.active > 0 && ability.def.kind === kind ? ability.def : null;
    }

    /** True while the ship's own ability keeps its weapons from firing (`disarms` in config/abilities.js). */
    get disarmed() {
        const ability = this.ability;
        return Boolean(ability && ability.active > 0 && ability.def.disarms);
    }

    hasTag(tag) {
        return this.tags.has(tag);
    }

    get hullFraction() {
        return this.maxHull > 0 ? this.hull / this.maxHull : 0;
    }

    get shieldFraction() {
        return this.maxShield > 0 ? this.shield / this.maxShield : 0;
    }

    /** Half the ship's length along its nose axis (0 for spherical small craft). */
    get halfLength() {
        return this.halfExtents ? this.halfExtents.z : 0;
    }

    /** True while the ship is still dropping out of warp: it cannot act or be hit yet. */
    get arriving() {
        return this.warpTimer > 0;
    }

    /** Writes `point` in the ship's own axes into `out`. */
    worldToLocal(point, out) {
        return out.copy(point).sub(this.position).applyQuaternion(scratchInverse.copy(this.quaternion).invert());
    }

    /**
     * The point of the hull closest to `point`. For a point inside the hull this is the
     * point itself, so the result is always "somewhere on or in the ship".
     */
    closestPoint(point, out) {
        if (!this.boxes) {
            out.copy(point).sub(this.position);
            const distance = out.length();
            if (distance > this.radius) out.multiplyScalar(this.radius / distance);
            return out.add(this.position);
        }
        this.worldToLocal(point, scratchLocal);
        let bestDistanceSq = Infinity;
        for (const box of this.boxes) {
            clampToBox(scratchLocal, box, scratchCandidate);
            const distanceSq = scratchCandidate.distanceToSquared(scratchLocal);
            if (distanceSq < bestDistanceSq) {
                bestDistanceSq = distanceSq;
                out.copy(scratchCandidate);
            }
        }
        return out.applyQuaternion(this.quaternion).add(this.position);
    }

    /**
     * Signed distance from `point` to the hull surface (negative when inside).
     *
     * `limit` is for callers that only care whether the point is within some distance: a point
     * plainly further than that from the whole ship gets the cheap distance to its bounding
     * sphere instead (still more than `limit`, never less than the true distance would be), and
     * the hull's boxes are not looked at. Comparisons against `limit` come out exactly as with
     * the true distance; the margin keeps rounding from ever deciding one.
     * @param {Vector3} point
     * @param {number} [limit]
     */
    distanceToPoint(point, limit = Infinity) {
        if (!this.boxes) return this.position.distanceTo(point) - this.radius;
        if (limit !== Infinity) {
            const outside = this.position.distanceTo(point) - this.boundingRadius;
            if (outside > limit + BOUND_MARGIN) return outside;
        }
        this.worldToLocal(point, scratchLocal);
        let best = Infinity;
        for (const box of this.boxes) {
            const dx = Math.abs(scratchLocal.x - box.centre.x) - box.half.x;
            const dy = Math.abs(scratchLocal.y - box.centre.y) - box.half.y;
            const dz = Math.abs(scratchLocal.z - box.centre.z) - box.half.z;
            const outside = hypot3(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0));
            best = Math.min(best, outside + Math.min(Math.max(dx, dy, dz), 0));
        }
        return best;
    }

    /**
     * Signed distance from `point` to what no ship can fly through: the great hull's traced
     * solid (`solid`), or for a hull without one its hit shape. Negative inside. Anything further
     * than `limit` comes back as more than `limit`, not exactly. `outNormal` (a Vector3,
     * optional) gets the way out, in world axes: the face the point is beyond, or least deep behind.
     * @param {Vector3} point
     * @param {number} [limit]
     * @param {Vector3 | null} [outNormal]
     */
    solidDistance(point, limit = Infinity, outNormal = null) {
        if (limit !== Infinity) {
            const outside = this.position.distanceTo(point) - this.solidRadius;
            if (outside > limit + BOUND_MARGIN) return outside;
        }
        if (!this.solid) {
            const distance = this.distanceToPoint(point, limit);
            if (outNormal) {
                this.closestPoint(point, outNormal);
                // Deep inside the hit shape the closest point is the point itself: out from the centre, then.
                if (outNormal.distanceToSquared(point) < 1e-6) outNormal.copy(this.position);
                outNormal.subVectors(point, outNormal).normalize();
            }
            return distance;
        }
        this.worldToLocal(point, scratchLocal);
        const distance = this.solid.distance(scratchLocal.x, scratchLocal.y, scratchLocal.z, limit, outNormal ? scratchNormal : null);
        if (outNormal) outNormal.fromArray(scratchNormal).applyQuaternion(this.quaternion);
        return distance;
    }

    /**
     * Where a sphere of `radius` moving in a straight line from `from` to `to` (world axes, this
     * hull taken as standing still) first touches what no ship can fly through (solidDistance):
     * the fraction of the way, 0..1, with the face it meets in `outNormal` (world axes); Infinity
     * if it does not. A sphere already in touch at `from` is not stopped here: solidDistance
     * finds it.
     */
    solidSweep(from, to, radius, outNormal) {
        this.worldToLocal(from, scratchLocal);
        const ax = scratchLocal.x;
        const ay = scratchLocal.y;
        const az = scratchLocal.z;
        this.worldToLocal(to, scratchLocal);
        let t;
        if (this.solid) {
            t = this.solid.sweep(ax, ay, az, scratchLocal.x, scratchLocal.y, scratchLocal.z, radius, scratchNormal);
        } else {
            t = this.sweepHitShape(ax, ay, az, scratchLocal.x, scratchLocal.y, scratchLocal.z, radius, scratchNormal);
        }
        if (t !== Infinity) outNormal.fromArray(scratchNormal).applyQuaternion(this.quaternion);
        return t;
    }

    /** solidSweep against the hit shape (own axes): its boxes, or its sphere, grown by `radius`. */
    sweepHitShape(ax, ay, az, bx, by, bz, radius, outNormal) {
        const dx = bx - ax;
        const dy = by - ay;
        const dz = bz - az;
        if (!this.boxes) {
            // |A + tD| = R: the smaller root, if it lies ahead.
            const reach = this.radius + radius;
            const a = dx * dx + dy * dy + dz * dz;
            const b = ax * dx + ay * dy + az * dz;
            const c = ax * ax + ay * ay + az * az - reach * reach;
            if (c <= 0 || a < 1e-12 || b >= 0) return Infinity;
            const root = b * b - a * c;
            if (root < 0) return Infinity;
            const t = (-b - Math.sqrt(root)) / a;
            if (t > 1) return Infinity;
            outNormal[0] = (ax + dx * t) / reach;
            outNormal[1] = (ay + dy * t) / reach;
            outNormal[2] = (az + dz * t) / reach;
            return t;
        }
        const start = [ax, ay, az];
        const along = [dx, dy, dz];
        let best = Infinity;
        for (const box of this.boxes) {
            let enter = -Infinity;
            let leave = 1;
            let axis = -1;
            let sign = 0;
            for (let a = 0; a < 3; a++) {
                const centre = box.centre.getComponent(a);
                const half = box.half.getComponent(a) + radius;
                const from = start[a] - centre;
                const step = along[a];
                if (Math.abs(step) < 1e-12) {
                    if (Math.abs(from) > half) {
                        enter = Infinity;
                        break;
                    }
                    continue;
                }
                // Coming in through the face on the side it starts on.
                const near = ((step > 0 ? -half : half) - from) / step;
                const far = ((step > 0 ? half : -half) - from) / step;
                if (near > enter) {
                    enter = near;
                    axis = a;
                    sign = step > 0 ? -1 : 1;
                }
                leave = Math.min(leave, far);
            }
            if (axis < 0 || enter <= 0 || enter > leave || enter >= best) continue;
            best = enter;
            outNormal[0] = axis === 0 ? sign : 0;
            outNormal[1] = axis === 1 ? sign : 0;
            outNormal[2] = axis === 2 ? sign : 0;
        }
        return best;
    }

    /**
     * Distance along a ray (unit `direction`) to where it first meets the hull,
     * or Infinity if it misses. A ray that starts inside the hull returns 0.
     */
    raycast(origin, direction) {
        if (!this.boxes) {
            scratchLocal.copy(this.position).sub(origin);
            const along = scratchLocal.dot(direction);
            const offAxisSq = scratchLocal.lengthSq() - along * along;
            const radiusSq = this.radius * this.radius;
            if (offAxisSq > radiusSq) return Infinity;
            const entry = along - Math.sqrt(radiusSq - offAxisSq);
            if (entry >= 0) return entry;
            return along + Math.sqrt(radiusSq - offAxisSq) >= 0 ? 0 : Infinity;
        }
        this.worldToLocal(origin, scratchLocal);
        scratchDirection.copy(direction).applyQuaternion(scratchInverse);
        let best = Infinity;
        for (const box of this.boxes) best = Math.min(best, raycastBox(scratchLocal, scratchDirection, box));
        return best;
    }
}
