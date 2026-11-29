import { Quaternion, Vector3 } from 'three';
import { METEORS } from '../../config/gameConfig.js';
import { GAME_EVENTS } from '../EventBus.js';
import { WORLD_UP, clamp, createRng } from '../math.js';
import { SOLID_KINDS } from './collisions.js';
import { applyDamage, shrugsOff } from './damage.js';
import { damageObstacle } from './obstacles.js';
import { endStealth } from './stealth.js';

/**
 * A meteor shower: a stream of rocks, hundreds of them and of every size, that crosses one
 * stretch of a place - all the same way, each on a straight line at a speed of its own, so
 * where a rock will be is plain to anyone who looks (config/gameConfig.js METEORS).
 *
 * Nothing about a rock is kept but where it started and how fast it goes: every one is worked
 * out from the shower's seed (`MeteorShower`), and where it is now from the shower's age. So a
 * device that is told the seed, the middle of the stretch and when the alarm went draws the
 * very rocks the host flies, without another word - only the rocks that have broken up on
 * something have to be named (`gone`). What they break up on is for whoever runs the
 * simulation to say: `updateMeteors`, called by World.update.
 */

/** A boxed hull is looked at this often along a rock's step, at least (metres), and no more than this many times. */
const SAMPLE_SPACING = 8;
const MAX_SAMPLES = 8;
/** How many rocks a shower may have, whatever its tuning says: what a device is told of one is checked against it. */
export const MAX_METEORS = 4096;

/** A rock's place down the stream is reckoned from its speed alone, as if it flew dead along the axis: it may be this far out (metres). */
const ALONG_SLACK = 30;
const AXES = ['x', 'y', 'z'];

const scratchInverse = new Quaternion();
const scratchLocal = new Vector3();
const scratchStep = new Vector3();
const scratchAcross = new Vector3();
const scratchOver = new Vector3();
const scratchHeading = new Vector3();
const scratchHead = new Vector3();
const scratchTail = new Vector3();
const scratchVelocity = new Vector3();
const scratchSample = new Vector3();
const scratchPoint = new Vector3();

/** What a rock of `radius` metres does to a ship it hits (METEORS.damage). */
export function meteorDamage(radius, config = METEORS) {
    const { base, perMetre, most } = config.damage;
    return Math.min(most, base + radius * perMetre);
}

export class MeteorShower {
    /**
     * @param {object} params
     * @param {number} params.seed every rock comes from it
     * @param {Vector3 | number[]} params.centre the middle of the stretch the stream crosses
     * @param {object} [params.config] METEORS
     */
    constructor({ seed, centre, config = METEORS }) {
        this.seed = seed >>> 0;
        this.centre = Array.isArray(centre) ? new Vector3().fromArray(centre) : centre.clone();
        this.config = config;
        const rng = createRng(this.seed);

        /** The way the whole stream is going (unit). */
        const azimuth = rng() * Math.PI * 2;
        const elevation = (rng() * 2 - 1) * config.elevation;
        this.direction = new Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
        const across = scratchAcross.crossVectors(this.direction, WORLD_UP).normalize();
        const over = scratchOver.crossVectors(across, this.direction).normalize();

        const count = Math.min(MAX_METEORS, Math.max(0, Math.floor(config.count)));
        const [slowest, fastest] = config.speed;
        const [smallest, biggest] = config.radius;
        const rocks = [];
        for (let serial = 0; serial < count; serial++) {
            // One after another across the middle, evenly through the shower's time.
            const crossesAt = config.warning + (config.seconds * (serial + rng())) / count;
            const speed = slowest + (fastest - slowest) * rng();
            // Most are small, a few are great. (No Math.pow: every device must make the same rock.)
            const size = rng();
            const radius = smallest + (biggest - smallest) * size * size * Math.sqrt(size);
            // (Between evenly by room and evenly by distance from the axis: a little thicker in the middle. No Math.pow, as above.)
            const share = rng();
            const off = config.corridor * Math.sqrt(share * Math.sqrt(share));
            const turn = rng() * Math.PI * 2;
            const heading = scratchHeading.copy(this.direction)
                .addScaledVector(across, (rng() * 2 - 1) * config.spread)
                .addScaledVector(over, (rng() * 2 - 1) * config.spread)
                .normalize();
            const start = scratchPoint.copy(this.centre)
                .addScaledVector(across, off * Math.cos(turn))
                .addScaledVector(over, off * Math.sin(turn))
                .addScaledVector(heading, -config.approach);
            rocks.push({
                serial,
                spawn: crossesAt - config.approach / speed,
                until: crossesAt + config.runOut / speed,
                radius,
                speed,
                tumble: rng(),
                origin: start.toArray(),
                velocity: heading.clone().multiplyScalar(speed).toArray(),
            });
        }
        // In the order they come into being, so the ones in flight are a run of the list.
        rocks.sort((a, b) => a.spawn - b.spawn || a.serial - b.serial);

        this.count = count;
        /** For each rock: the shower's age at which it comes into being, and at which it has flown out. */
        this.spawn = Float64Array.from(rocks, (rock) => rock.spawn);
        this.until = Float64Array.from(rocks, (rock) => rock.until);
        this.radius = Float32Array.from(rocks, (rock) => rock.radius);
        this.speed = Float64Array.from(rocks, (rock) => rock.speed);
        /** 0..1, a rock's own: how it is turned and how it tumbles, for whoever draws it. */
        this.tumble = Float32Array.from(rocks, (rock) => rock.tumble);
        this.origin = Float64Array.from(rocks.flatMap((rock) => rock.origin));
        this.velocity = Float64Array.from(rocks.flatMap((rock) => rock.velocity));
        /** 1 for a rock that has broken up on something. */
        this.gone = new Uint8Array(count);
        /** The age at which the last rock has flown out: the shower is over. */
        this.duration = rocks.reduce((latest, rock) => Math.max(latest, rock.until), 0);

        /** The world's time at which the alarm went (the shower's age is counted from it). */
        this.startTime = 0;
        /** Seconds since the alarm, as whoever runs or shows the shower last set it (`advance`). */
        this.age = -Infinity;
        /** The rocks that may be in flight are `first` .. `next - 1` (some of them gone, or flown out already). */
        this.first = 0;
        this.next = 0;
        /** Where the simulation runs: what each rock will break on of the things that do not move, and when (`planShower`). */
        this.plan = null;
    }

    /** Moves the shower on (or back: a replay) to `age` seconds after its alarm. */
    advance(age) {
        if (age < this.age) {
            this.first = 0;
            this.next = 0;
        }
        this.age = age;
        const { spawn, until, gone, count } = this;
        while (this.next < count && spawn[this.next] <= age) this.next += 1;
        while (this.first < this.next && (gone[this.first] || until[this.first] <= age)) this.first += 1;
    }

    /** True while rock `index` is in flight at the shower's age. */
    isFlying(index) {
        return index >= this.first && index < this.next && !this.gone[index] && this.until[index] > this.age;
    }

    /** Where rock `index` is at the shower's age, into `out`. */
    positionOf(index, out) {
        const { origin, velocity } = this;
        const flown = this.age - this.spawn[index];
        const at = index * 3;
        return out.set(origin[at] + velocity[at] * flown, origin[at + 1] + velocity[at + 1] * flown, origin[at + 2] + velocity[at + 2] * flown);
    }

    velocityOf(index, out) {
        const { velocity } = this;
        const at = index * 3;
        return out.set(velocity[at], velocity[at + 1], velocity[at + 2]);
    }

    /** How many rocks are in flight now. */
    get flying() {
        let flying = 0;
        for (let index = this.first; index < this.next; index++) {
            if (!this.gone[index] && this.until[index] > this.age) flying += 1;
        }
        return flying;
    }

    /** How far `point` is from the stream's axis, in metres. */
    distanceFromAxis(point) {
        const offset = scratchSample.copy(point).sub(this.centre);
        return offset.addScaledVector(this.direction, -offset.dot(this.direction)).length();
    }

    /** The point `distance` metres up the stream from its middle: where the rocks come from, for a mark on a HUD. */
    radiant(distance, out) {
        return out.copy(this.centre).addScaledVector(this.direction, -distance);
    }

    /** The shower as plain data, for another device to build the same one from (`fromDescription`). */
    describe() {
        const gone = [];
        for (let index = 0; index < this.count; index++) {
            if (this.gone[index]) gone.push(index);
        }
        return { seed: this.seed, at: this.centre.toArray(), start: this.startTime, gone };
    }

    /**
     * The shower another device describes, or null if what it says makes no sense.
     * @param {unknown} data from `describe`
     * @param {object} [config] METEORS
     */
    static fromDescription(data, config = METEORS) {
        const at = data?.at;
        if (!Number.isInteger(data?.seed) || data.seed < 0 || !Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite) || !Number.isFinite(data.start)) return null;
        const shower = new MeteorShower({ seed: data.seed, centre: at, config });
        shower.startTime = data.start;
        if (Array.isArray(data.gone)) {
            for (const index of data.gone.slice(0, MAX_METEORS)) shower.strike(index);
        }
        return shower;
    }

    /** Rock `index` has broken up. Returns whether there was such a rock, still whole. */
    strike(index) {
        if (!Number.isInteger(index) || index < 0 || index >= this.count || this.gone[index]) return false;
        this.gone[index] = 1;
        return true;
    }
}

/** True for a hull that never moves: a station, a gate, a wreck. Where a rock will meet one is known before it sets out. */
const isFixed = (ship) => ship.cls.behavior === 'static' && !ship.parent;

/**
 * Seconds along a rock's line - from `origin`, at `velocity` - until a ball of `radius` first
 * touches `ship`'s hull, or Infinity if it never does. (The hull's boxes are grown by the
 * radius: a little early past an edge, never late.)
 */
function secondsToHull(ship, origin, velocity, radius) {
    if (!ship.boxes) return secondsToBall(ship.position, ship.radius + radius, origin, velocity);
    const inverse = scratchInverse.copy(ship.quaternion).invert();
    const from = scratchLocal.copy(origin).sub(ship.position).applyQuaternion(inverse);
    const step = scratchStep.copy(velocity).applyQuaternion(inverse);
    let best = Infinity;
    for (const { centre, half } of ship.boxes) {
        let near = -Infinity;
        let far = Infinity;
        for (const axis of AXES) {
            const start = from[axis] - centre[axis];
            const reach = half[axis] + radius;
            if (Math.abs(step[axis]) < 1e-9) {
                if (Math.abs(start) > reach) near = Infinity;
                continue;
            }
            const first = (-reach - start) / step[axis];
            const second = (reach - start) / step[axis];
            near = Math.max(near, Math.min(first, second));
            far = Math.min(far, Math.max(first, second));
        }
        if (near <= far && far >= 0) best = Math.min(best, Math.max(near, 0));
    }
    return best;
}

/** The same for a ball of `reach` metres about `centre` (the two radii together). */
function secondsToBall(centre, reach, origin, velocity) {
    const offset = scratchLocal.copy(centre).sub(origin);
    const speedSq = velocity.lengthSq();
    const along = offset.dot(velocity) / speedSq;
    const missSq = offset.lengthSq() - along * along * speedSq;
    if (missSq > reach * reach) return Infinity;
    const half = Math.sqrt((reach * reach - missSq) / speedSq);
    if (along + half < 0) return Infinity;
    return Math.max(0, along - half);
}

/**
 * What a rock will break on if nothing that moves gets in its way first - a hull that never
 * moves, or one of the place's own rocks - and when: worked out once for every rock, not looked
 * for at every step (a station is dozens of boxes, and most of a shower may be bound for it).
 * `at[index]` is the shower's age at which rock `index` gets there (Infinity: it meets nothing).
 */
function planShower(world, shower) {
    const { corridor, approach, spread } = shower.config;
    // (A rock strays from the axis by its heading's spread, over the whole of its run.)
    const reach = corridor + approach * spread * 2 + shower.config.radius[1];
    const plan = {
        at: new Float64Array(shower.count).fill(Infinity),
        target: new Array(shower.count).fill(null),
        hulls: world.ships.filter((ship) => ship.alive && isFixed(ship)).map((ship) => ({ ship, position: ship.position.clone(), quaternion: ship.quaternion.clone() })),
        rocks: world.obstacles.filter((obstacle) => obstacle.alive && shower.distanceFromAxis(obstacle.position) <= reach + obstacle.radius),
    };
    for (let index = shower.first; index < shower.count; index++) {
        if (!shower.gone[index]) planRock(shower, plan, index, Math.max(shower.age, shower.spawn[index]));
    }
    return plan;
}

/** Rock `index`'s way from where it is at `age` on: the first thing in `plan` it will meet, and when. */
function planRock(shower, plan, index, age) {
    const radius = shower.radius[index];
    const velocity = shower.velocityOf(index, scratchVelocity);
    const flown = age - shower.spawn[index];
    const at = index * 3;
    const origin = scratchHead.set(
        shower.origin[at] + velocity.x * flown, shower.origin[at + 1] + velocity.y * flown, shower.origin[at + 2] + velocity.z * flown,
    );
    let soonest = shower.until[index] - age;
    let target = null;
    for (const hull of plan.hulls) {
        if (!hull.ship.alive) continue;
        const seconds = secondsToHull(hull.ship, origin, velocity, radius);
        if (seconds < soonest) [soonest, target] = [seconds, hull.ship];
    }
    for (const rock of plan.rocks) {
        if (!rock.alive) continue;
        const seconds = secondsToBall(rock.position, rock.radius + radius, origin, velocity);
        if (seconds < soonest) [soonest, target] = [seconds, rock];
    }
    plan.at[index] = target ? age + soonest : Infinity;
    plan.target[index] = target;
}

/**
 * False once a hull the plan counted on has moved, or the place has hulls that never move which
 * the plan has not seen (`fixed`: how many there are now): it is worked out again.
 */
function planHolds(plan, fixed) {
    let standing = 0;
    for (const { ship, position, quaternion } of plan.hulls) {
        if (!ship.alive) continue;
        standing += 1;
        if (ship.position.distanceToSquared(position) > 1 || Math.abs(ship.quaternion.dot(quaternion)) < 0.999999) return false;
    }
    return standing === fixed;
}

/**
 * A rock of the shower breaks up on a ship. A fighter takes it like any hit: shield first,
 * then hull. A great hull - a ship of the line, a mothership, a station, what is bolted on to
 * them - takes it on its shield and on nothing else: the rock breaks on bare armour and does
 * no more than that. Whatever cannot be hurt at all still breaks the rock.
 */
function strikeShip(world, shower, index, ship, point) {
    const radius = shower.radius[index];
    shower.gone[index] = 1;
    const shield = !ship.invulnerable && ship.shield > 0 && !shrugsOff(ship, null);
    const velocity = shower.velocityOf(index, new Vector3());
    // (Before the hit itself is announced: whoever shows the hit knows by then what it was.)
    world.events.emit(GAME_EVENTS.METEOR_IMPACT, { index, position: point.clone(), radius, velocity, target: ship, shield });
    /** When a rock last hit this ship: a ship that dies of it was not shot down by anybody (the rules ask). */
    ship.meteorStruckAt = world.time;
    applyDamage(world, ship, meteorDamage(radius, shower.config), { point, hullMult: SOLID_KINDS.has(ship.cls.kind) ? 0 : 1 });
    if (ship.isPlayer) {
        // Whatever it was hiding under, a ship a rock has broken on is seen.
        endStealth(world, ship);
        world.events.emit(GAME_EVENTS.PLAYER_COLLISION, { speed: velocity.length(), ship });
    }
}

/** Both break: the shower's rock is gone, and the place's takes what a ship would have taken. */
function strikeRock(world, shower, index, obstacle, point) {
    const radius = shower.radius[index];
    shower.gone[index] = 1;
    world.events.emit(GAME_EVENTS.METEOR_IMPACT, { index, position: point.clone(), radius, velocity: shower.velocityOf(index, new Vector3()), target: null, shield: false });
    damageObstacle(world, obstacle, meteorDamage(radius, shower.config), point);
}

/**
 * Where on the stretch `tail` -> `head` (flown at `velocity` in `seconds`) a rock of `radius`
 * first touches `ship`, into `out` - the point of the hull it touches - or null if it does not.
 */
function touchOnShip(ship, tail, velocity, seconds, speed, radius, out) {
    const reach = ship.boundingRadius + radius;
    // The point of the stretch nearest the ship's centre.
    const offset = scratchSample.copy(ship.position).sub(tail);
    const nearest = seconds > 0 ? clamp(offset.dot(velocity) / (speed * speed), 0, seconds) : 0;
    scratchSample.copy(tail).addScaledVector(velocity, nearest);
    if (scratchSample.distanceToSquared(ship.position) > reach * reach) return null;
    // A hull that is a ball: that nearest point is where it is touched, if anywhere.
    if (!ship.boxes) return ship.closestPoint(scratchSample, out);
    const length = speed * seconds;
    // A hull of boxes: nowhere near the whole stretch, or looked at along it, tail first.
    if (ship.distanceToPoint(scratchSample, radius + length) > radius + length) return null;
    const samples = Math.min(MAX_SAMPLES, Math.max(1, Math.ceil(length / Math.max(radius, SAMPLE_SPACING))));
    for (let sample = 0; sample <= samples; sample++) {
        scratchSample.copy(tail).addScaledVector(velocity, (seconds * sample) / samples);
        if (ship.distanceToPoint(scratchSample, radius) <= radius) return ship.closestPoint(scratchSample, out);
    }
    return null;
}

/** The ships that move and are near enough to the stream for a rock to meet them this step, and how far down the stream each is. */
const nearShips = [];
const nearAlong = [];

/** @returns {number} how many hulls that never move the place has (they are the plan's, not looked at here) */
function findNearShips(world, shower) {
    const { corridor, approach, runOut, spread } = shower.config;
    const stray = corridor + approach * spread * 2 + shower.config.radius[1];
    let fixed = 0;
    nearShips.length = 0;
    nearAlong.length = 0;
    for (const ship of world.ships) {
        if (!ship.alive) continue;
        if (isFixed(ship)) {
            fixed += 1;
            continue;
        }
        if (ship.arriving) continue;
        const offset = scratchSample.copy(ship.position).sub(shower.centre);
        const along = offset.dot(shower.direction);
        const reach = stray + ship.boundingRadius;
        if (along < -approach - reach || along > runOut + reach || offset.lengthSq() - along * along > reach * reach) continue;
        nearShips.push(ship);
        nearAlong.push(along);
    }
    return fixed;
}

/**
 * Flies the place's meteor shower (World `meteors`) on by `dt` seconds and breaks its rocks
 * on whatever they meet on the way: any ship - whoever flies it, a computer or a person - and
 * the place's own rocks. Shots go through them: nothing aims at a rock that is gone in a blink.
 */
export function updateMeteors(world, dt) {
    const shower = world.meteors;
    if (!shower) return;
    shower.advance(world.time - shower.startTime);
    if (shower.first >= shower.next) return;
    const fixed = findNearShips(world, shower);
    if (!shower.plan || !planHolds(shower.plan, fixed)) shower.plan = planShower(world, shower);
    const { plan } = shower;
    const { spawn, until, gone, radius: radii, speed: speeds, age } = shower;
    const { approach } = shower.config;
    for (let index = shower.first; index < shower.next; index++) {
        if (gone[index] || until[index] <= age) continue;
        const radius = radii[index];
        const speed = speeds[index];
        const flown = age - spawn[index];
        // The stretch flown in this step (less, for a rock that has only just come into being).
        const seconds = Math.min(dt, flown);

        // What moves and is near: only a ship about as far down the stream as the rock is worth a closer look.
        if (nearShips.length > 0) {
            const along = flown * speed - approach;
            let struck = false;
            for (let near = 0; near < nearShips.length; near++) {
                const ship = nearShips[near];
                if (Math.abs(along - nearAlong[near]) > ship.boundingRadius + radius + speed * seconds + ALONG_SLACK || !ship.alive) continue;
                const head = shower.positionOf(index, scratchHead);
                const velocity = shower.velocityOf(index, scratchVelocity);
                const tail = scratchTail.copy(head).addScaledVector(velocity, -seconds);
                const point = touchOnShip(ship, tail, velocity, seconds, speed, radius, scratchPoint);
                if (!point) continue;
                strikeShip(world, shower, index, ship, point);
                struck = true;
                break;
            }
            if (struck) continue;
        }

        // What does not move: the rock is there when the plan says, unless what it was bound for is gone - then it flies on.
        if (plan.at[index] > age) continue;
        const target = plan.target[index];
        if (!target.alive) {
            planRock(shower, plan, index, age - seconds);
            if (plan.at[index] > age) continue;
        }
        const met = plan.target[index];
        const velocity = shower.velocityOf(index, scratchVelocity);
        const where = shower.positionOf(index, scratchHead).addScaledVector(velocity, plan.at[index] - age);
        if (met.cls) strikeShip(world, shower, index, met, met.closestPoint(where, scratchPoint));
        else strikeRock(world, shower, index, met, scratchPoint.copy(where));
    }
}
