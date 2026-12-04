import * as THREE from 'three';
import { EFFECTS } from '../../config/gameConfig.js';

/**
 * How a destroyed capital ship or station behaves between the killing blow and the last of
 * its wreckage. The simulation has already removed it; the scene keeps its hull. ShipsLayer
 * (the hull and its pieces) and ExplosionsLayer (the fire) both use these functions, so the
 * flames stay on the hull and the blasts come where it breaks.
 *
 * The end of a great hull has three parts (`HULL_END`):
 *
 *  1. ADRIFT AND BURNING. For the first half and more of the time the hull is whole: its
 *     lights fail, it drifts and turns over with nothing to steady it, fires take hold in
 *     more and more places and small explosions go off here and there. Nothing comes off
 *     it but sparks and scraps.
 *  2. BREAKING UP. Then it breaks, one great piece at a time, each along a line that shows
 *     white-hot a moment before it gives and with a heavy explosion as it does. The pieces
 *     are solid - cut through, with the decks inside them laid open (effects/hullFracture.js) -
 *     and go on turning the way the hull was turning, each at a rate of its own, drawing away
 *     from one another.
 *  3. THE GREAT EXPLOSION. Last, the reactor: at the heart of the wreck, with its wave of
 *     fire. What was nearest is burnt up in it; every other piece breaks into smaller ones,
 *     which are thrown outwards, tumbling, as big as they ever were. They cool, go dark, and
 *     a long while later fade from sight far from where the ship died.
 */
export const HULL_END = Object.freeze({
    /** The first great piece comes away this share of the way from the hull's death to the great explosion, and the last this share. */
    breaks: Object.freeze([0.56, 0.9]),
    /** A hull is cut into this many cells, gathered into this many great pieces; a very large one (`EFFECTS.hugeExplosionSize`) into more. */
    cells: 9,
    pieces: 3,
    hugeCells: 14,
    hugePieces: 5,
    /** The slowest great piece turns at this many times the rate the hull was turning at, the fastest at this many: all the same way round. */
    turns: Object.freeze([0.35, 2.4]),
    /** A hull that was hardly turning when it died (radians a second) is taken to turn at least this fast. */
    leastRate: 0.14,
    /** The very greatest hulls turn over this share as far as a frigate does (`EFFECTS.breakupTumble`) before the great explosion. */
    leastTumble: 0.45,
    /** Each great piece draws away from the rest at between these shares of the hull's size a second. */
    drift: Object.freeze([0.03, 0.065]),
    /** A break shows as a glowing line for this many seconds before the piece comes away. */
    crack: 1.4,
    /** Seconds a fresh break takes to cool from white-hot to dull. */
    cools: 9,
    /** The hull's lights flicker from this many seconds after its death and have failed by this many (or by its first break, if that is sooner)... */
    lights: Object.freeze([0.5, 3.6]),
    /** ...down to this share of them, on emergency power, which lasts until the great explosion. */
    emergency: 0.38,
    /** How burnt the hull's paint is when the great explosion comes (0 not at all, 1 black), and after it. */
    scorch: Object.freeze([0.5, 0.68]),
    /** In the great explosion this many cells - those nearest it - are burnt up, between these seconds after it. */
    consumed: 1,
    hugeConsumed: 2,
    burnt: Object.freeze([0.1, 0.75]),
    /** The other cells are thrown out from it at between these shares of the hull's size a second (the lightest fastest)... */
    thrown: Object.freeze([0.05, 0.22]),
    /**
     * ...and the blast itself parts them at once: in its first moments each is flung as far ahead
     * of that steady flight as it would otherwise take `lead` seconds to go (nine tenths of it
     * within `within` x 2.3 seconds), so the wreck is seen to burst in the explosion, not to come
     * apart at leisure seconds after it.
     */
    blast: Object.freeze({ lead: 1.7, within: 0.32 }),
    /** ...tumbling at between these radians a second, each about a line of its own. */
    tumble: Object.freeze([0.07, 0.34]),
    /** They are there for this long after the great explosion (a very large hull's for longer), and fade from sight over the last `fades` seconds of it. */
    linger: 16,
    hugeLinger: 22,
    fades: 4.5,
});

const scratchSpin = new THREE.Quaternion();
const scratchEuler = new THREE.Euler();
const scratchAxis = new THREE.Vector3();

/** True for a hull big enough that it counts as "very largest" (it breaks into more pieces, and dies in more blasts). */
const isHuge = (ship) => ship.boundingRadius * 1.3 > EFFECTS.hugeExplosionSize;

/** A number from 0 to 1 that is the hull's own (by its id) and different for each `salt`. */
const own = (ship, salt) => {
    const value = Math.sin(ship.id * 12.9898 + salt * 78.233) * 43758.5453;
    return value - Math.floor(value);
};

const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

/**
 * Seconds from death to the great explosion: by the hull's size, unless a staged ending has set
 * its own (`ship.breakupSeconds`) or its class has (`breakupSeconds` in config/shipClasses.js: a
 * hull that is long in dying, like the pirates' battleship).
 */
export function breakupSeconds(ship) {
    if (ship.breakupSeconds > 0) return ship.breakupSeconds;
    if (ship.cls.breakupSeconds > 0) return ship.cls.breakupSeconds;
    return isHuge(ship) ? EFFECTS.hugeBreakupSeconds : EFFECTS.breakupSeconds;
}

/** Seconds from a hull's death to its first break: until then it is whole. */
export function breaksApartAt(ship) {
    return breakupSeconds(ship) * HULL_END.breaks[0];
}

/** How many cells a hull is cut into, and how many great pieces they are gathered into. */
export function cellCount(ship) {
    return isHuge(ship) ? HULL_END.hugeCells : HULL_END.cells;
}

export function pieceCount(ship) {
    return isHuge(ship) ? HULL_END.hugePieces : HULL_END.pieces;
}

/** Seconds the wreckage is there after the great explosion. */
export function lingerSeconds(ship) {
    return isHuge(ship) ? HULL_END.hugeLinger : HULL_END.linger;
}

/**
 * When great piece `index` of `count` comes away, in seconds from the hull's death. Piece 0
 * is the heart of the wreck, which the others break from: it "comes away" only in the great
 * explosion. The pieces are numbered outwards from the heart, and the outermost goes first.
 */
export function breakTime(ship, index, count) {
    const seconds = breakupSeconds(ship);
    if (index <= 0 || count < 2) return seconds;
    const [first, last] = HULL_END.breaks;
    const order = count - 1 - index;
    return seconds * (count > 2 ? first + (last - first) * (order / (count - 2)) : first);
}

/**
 * How a dying hull's pieces turn: about `axis` (written into; the world's axes), at the
 * returned radians a second for a piece that turns as the hull did. It is the way the hull
 * was turning over when it died; one that was not turning gets a way of its own (from its id).
 */
export function wreckTurn(ship, axis) {
    const rate = ship.spin.length();
    if (rate > 1e-4) axis.copy(ship.spin).divideScalar(rate);
    else axis.set(Math.sin(ship.id * 1.9), Math.cos(ship.id * 1.3) * 0.6, Math.cos(ship.id * 1.9)).normalize();
    return Math.max(rate, HULL_END.leastRate);
}

/**
 * Where a great piece has got to `apart` seconds after it came away, beyond what the wreck as
 * a whole has done (`breakupPose`, which goes on turning at `ship.spin`). It goes on so for
 * good: the great explosion adds to it (`cellFlight`), it does not start anything again.
 * @param {number} index which piece, 0..count-1 (the heart of the wreck is 0: it neither turns nor draws away)
 * @param {object} out written into and returned
 * @returns {{
 *   turn: number,   radians it has turned about the wreck's axis (`wreckTurn`) more than the wreck itself: never backwards in the world
 *   drift: number,  metres it has drawn away from the heart of the wreck
 * }}
 */
export function pieceMotion(ship, index, count, apart, out) {
    out.turn = 0;
    out.drift = 0;
    if (index <= 0 || !(apart > 0)) return out;
    const { turns, drift } = HULL_END;
    const carried = ship.spin.length();
    const rate = Math.max(carried, HULL_END.leastRate);
    const others = count - 1;
    const last = Math.max(1, others - 1);
    // Each piece its own place between slowest and fastest, and between nearest and farthest: which is which is the hull's own.
    const turning = (((index - 1) * last + ship.id) % others) / last;
    const going = ((index - 1 + ship.id * 3) % others) / last;
    const pace = (turns[0] + (turns[1] - turns[0]) * Math.min(1, turning)) * rate;
    out.turn = Math.max(0, pace - carried) * apart;
    out.drift = ship.boundingRadius * (drift[0] + (drift[1] - drift[0]) * Math.min(1, going)) * apart;
    return out;
}

/**
 * Where one cell has got to `after` seconds after the great explosion, beyond what its great
 * piece is doing: thrown straight out from the explosion, and tumbling.
 * @param {number} index which cell, 0..count-1
 * @param {number} weight how much of the hull it is (0..1): a light piece is thrown faster and tumbles faster
 * @param {object} out written into and returned
 * @param {THREE.Vector3} [axis] gets the line it tumbles about, in the axes it is drawn in
 * @returns {{ thrown: number, tumble: number }} metres out from the explosion, and radians turned
 */
export function cellFlight(ship, index, count, weight, after, out, axis = null) {
    out.thrown = 0;
    out.tumble = 0;
    if (axis) axis.set(own(ship, index * 5 + 3) - 0.5, own(ship, index * 5 + 4) - 0.5, own(ship, index * 5 + 5) - 0.5).normalize();
    if (!(after > 0)) return out;
    const { thrown, tumble } = HULL_END;
    // An even share of the hull is 1 / count: half that is light, twice that heavy.
    const heavy = smooth((Math.log2(Math.max(1e-6, weight * count)) + 1) / 2);
    const speed = thrown[1] + (thrown[0] - thrown[1]) * heavy;
    out.thrown = ship.boundingRadius * speed * (0.8 + 0.4 * own(ship, index * 3 + 1)) * after;
    out.tumble = (tumble[1] + (tumble[0] - tumble[1]) * heavy) * (0.7 + 0.6 * own(ship, index * 3 + 2)) * after;
    return out;
}

/**
 * How many seconds of its steady flight (`cellFlight`) the blast has flung a cell ahead by,
 * `after` seconds after the great explosion: nothing at the moment itself, all of
 * `HULL_END.blast.lead` within a second or so. (Its speed in the long run is what it was.)
 */
export function blastLead(after) {
    if (!(after > 0)) return 0;
    const { lead, within } = HULL_END.blast;
    return lead * (1 - Math.exp(-after / within));
}

/**
 * How far gone from sight a cell is `after` seconds after the great explosion (0 all there,
 * 1 gone). One the explosion burns up (`burnt`) goes inside its fire at once; the rest fade
 * a long while later, not all at the same moment.
 */
export function cellFade(ship, index, burnt, after) {
    if (!(after > 0)) return 0;
    if (burnt) return smooth((after - HULL_END.burnt[0]) / (HULL_END.burnt[1] - HULL_END.burnt[0]));
    const ends = lingerSeconds(ship) - 2.5 * own(ship, index * 7 + 6);
    return smooth((after - (ends - HULL_END.fades)) / HULL_END.fades);
}

/**
 * How much of its lights a dying hull still has `elapsed` seconds after its death: all of
 * them at first, then the mains fail - flickering, whole sections dropping out and coming
 * back - down to emergency power (`HULL_END.emergency`), which holds, with a drop-out now and
 * then, until the great explosion puts everything out.
 */
export function lightsLeft(ship, elapsed) {
    const [from, by] = HULL_END.lights;
    if (elapsed <= from) return 1;
    const seconds = breakupSeconds(ship);
    if (elapsed >= seconds) return 0;
    const out = Math.min(by, Math.max(from + 0.3, breaksApartAt(ship)));
    const gone = Math.min(1, (elapsed - from) / (out - from));
    const beat = Math.sin(elapsed * 31 + ship.id) * Math.sin(elapsed * 12.7 + ship.id * 1.3);
    const level = 1 - (1 - HULL_END.emergency) * gone * gone;
    const dropped = gone < 1 ? beat < gone * 1.2 - 0.6 : beat > 0.72;
    return level * (dropped ? 0.15 : 1) * smooth((seconds - elapsed) / 0.7);
}

/** How burnt the hull's paint is `elapsed` seconds after its death (0 not at all .. 1 black). */
export function scorch(ship, elapsed) {
    const seconds = breakupSeconds(ship);
    const [before, after] = HULL_END.scorch;
    if (elapsed <= seconds) return before * smooth(elapsed / seconds);
    return before + (after - before) * smooth((elapsed - seconds) / 1.5);
}

/**
 * How hot a break is: 1 white-hot as it opens, cooling to nothing over `HULL_END.cools`
 * seconds. `since` is seconds since it opened; before that (below zero) the break shows as a
 * line that grows hot over the last `HULL_END.crack` seconds.
 */
export function breakHeat(since) {
    if (since < 0) return smooth(1 + since / HULL_END.crack) * 0.85;
    return Math.max(0, 1 - since / HULL_END.cools) ** 1.6;
}

/**
 * Where the dying hull is `elapsed` seconds after its death. With no attitude control it
 * begins to turn over at once, faster and faster until the great explosion; each ship rolls
 * its own way. A hull that was already turning over when it died (`ship.spin`: a black hole's
 * pull had it) goes on turning as it was, under that. After the great explosion there is no
 * hull to turn: what is given then is where it was, drifting on, turned as it was at the end -
 * the place its pieces fly from, each with the turning it had (`wreckSpin`).
 */
export function breakupPose(ship, elapsed, position, quaternion) {
    const seconds = breakupSeconds(ship);
    const progress = Math.min(1, elapsed / seconds);
    const way = (salt) => (((ship.id * 9301 + salt * 49297) % 233280) / 233280 < 0.5 ? -1 : 1);
    position.copy(ship.position).addScaledVector(ship.velocity, elapsed);
    // Sinks away slightly as it goes.
    position.y -= ship.boundingRadius * 0.05 * progress * progress;
    // (From nothing - a hull already turning goes on as it was, with no jolt - but plain to see within seconds, and still gathering at the end.)
    // (A staged ending that gives it only a second or two turns it less far in that time.)
    // The greater the hull the more slowly it goes over: a station kilometres across does not swing about like a frigate.
    const ponderous = Math.min(1, Math.max(HULL_END.leastTumble, 1.25 - ship.boundingRadius / 4000));
    const turn = EFFECTS.breakupTumble * ponderous * Math.min(1, 0.55 + 0.45 * seconds / EFFECTS.breakupSeconds) * progress ** 1.5;
    scratchEuler.set(turn * 0.45 * way(1), turn * 0.3 * way(2), turn * way(3));
    quaternion.copy(ship.quaternion).multiply(scratchSpin.setFromEuler(scratchEuler));
    const rate = ship.spin.length();
    if (rate > 1e-4) quaternion.premultiply(scratchSpin.setFromAxisAngle(scratchAxis.copy(ship.spin).divideScalar(rate), rate * Math.min(elapsed, seconds)));
}

const scratchBefore = new THREE.Quaternion();
const scratchNow = new THREE.Quaternion();
const scratchPlace = new THREE.Vector3();

/**
 * How fast the dying hull is turning over `elapsed` seconds after its death: `out` gets the
 * line it turns about (the world's axes) times its radians a second. What its pieces carry
 * off with them when the great explosion parts them.
 */
export function wreckSpin(ship, elapsed, out) {
    const moment = 0.05;
    const at = Math.min(elapsed, breakupSeconds(ship));
    breakupPose(ship, at - moment, scratchPlace, scratchBefore);
    breakupPose(ship, at, scratchPlace, scratchNow);
    scratchNow.multiply(scratchBefore.invert());
    if (scratchNow.w < 0) scratchNow.set(-scratchNow.x, -scratchNow.y, -scratchNow.z, -scratchNow.w);
    const half = Math.sqrt(Math.max(0, 1 - scratchNow.w * scratchNow.w));
    if (half < 1e-9) return out.set(0, 0, 0);
    return out.set(scratchNow.x, scratchNow.y, scratchNow.z).multiplyScalar(2 * Math.atan2(half, scratchNow.w) / (half * moment));
}

/**
 * What ShipsLayer and ExplosionsLayer tell one another of a dying hull, from the moment its
 * pieces are drawn (models/BrokenHull.jsx puts it here). Until then - or for good, for a hull
 * whose model never loaded - the blasts fall anywhere on the hull.
 *
 *   breaks      where each great piece breaks from the rest, in the order they go: `at` (seconds from the hull's death),
 *               `place` (the middle of the break; the ship's own axes, metres) and `along` (a few places on it)
 *   heart       where the great explosion is (the ship's own axes)
 *   carry       (point) moves a place on the hull (the ship's own axes, as the hull was whole) to where the piece it
 *               is on has got to; false once that piece is gone from sight
 *   flying      every cell: `position` (the axes the wreck is drawn in), `weight` (its share of the hull, 0..1),
 *               `burnt` (the great explosion burns it up) and `gone` (0 all there .. 1 faded from sight)
 *   fireLights  the fires that light the wreck's skin: ExplosionsLayer writes them every frame (models/wreckMaterials.js)
 * @type {WeakMap<object, { breaks: { at: number, place: THREE.Vector3, along: THREE.Vector3[] }[], heart: THREE.Vector3,
 *   carry(point: THREE.Vector3): boolean, flying: { position: THREE.Vector3, weight: number, burnt: boolean, gone: number }[], fireLights: Float32Array }>}
 */
export const wreckPlans = new WeakMap();
