import * as THREE from 'three';
import { EFFECTS } from '../../config/gameConfig.js';

/**
 * How a destroyed capital ship behaves between the killing blow and its final explosion.
 * The simulation has already removed it; the scene keeps its hull, powerless, drifting and
 * slowly starting to tumble while it burns. ShipsLayer (the hull) and ExplosionsLayer (the
 * fires) both use these functions, so the flames stay on the hull.
 */

const scratchSpin = new THREE.Quaternion();
const scratchEuler = new THREE.Euler();
const scratchAxis = new THREE.Vector3();

/**
 * The end of a great hull, in order: it burns and turns over; small explosions walk along it;
 * it comes apart; the pieces go on turning the way the hull was turning, each at a rate of its
 * own, and draw away from one another; then the great explosion, in which they are thrown out
 * and burnt up.
 */
export const BREAK_APART = Object.freeze({
    /** The hull comes apart this share of the way from its death to the great explosion. */
    at: 0.3,
    /** Into this many pieces; a very large hull (`EFFECTS.hugeExplosionSize`) into more. */
    pieces: 4,
    hugePieces: 6,
    /** The slowest piece turns at this many times the rate the hull was turning at, the fastest at this many: all the same way round. */
    turns: Object.freeze([0.3, 2.6]),
    /** A hull that was hardly turning when it died (radians a second) is taken to turn at least this fast. */
    leastRate: 0.14,
    /** Each piece draws away from the middle of the hull at between these shares of the hull's size a second. */
    drift: Object.freeze([0.03, 0.08]),
    /**
     * After the great explosion the pieces are still there, inside the fire, for `linger`
     * seconds - thrown out at about `thrown` of the hull's size a second, turning twice as
     * fast - and from `consumed` of that time on they burn away to nothing.
     */
    linger: 2.8,
    thrown: 0.22,
    consumed: 0.35,
});

/** True for a hull big enough that it counts as "very largest" (it breaks into more pieces, and dies in more blasts). */
const isHuge = (ship) => ship.boundingRadius * 1.3 > EFFECTS.hugeExplosionSize;

/** Seconds from a hull's death to its coming apart. */
export function breaksApartAt(ship) {
    return breakupSeconds(ship) * BREAK_APART.at;
}

/** How many pieces a hull comes apart into. */
export function pieceCount(ship) {
    return isHuge(ship) ? BREAK_APART.hugePieces : BREAK_APART.pieces;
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
    return Math.max(rate, BREAK_APART.leastRate);
}

const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

/**
 * Where one piece of a broken hull has got to, beyond what the wreck as a whole has done
 * (`breakupPose`, which goes on turning at `ship.spin`).
 * @param {import('../../core/Ship.js').Ship} ship
 * @param {number} index which piece, 0..count-1
 * @param {number} count how many pieces there are
 * @param {number} apart seconds since the hull came apart
 * @param {number} after seconds since the great explosion (0 before it)
 * @param {object} out written into and returned
 * @returns {{
 *   turn: number,   radians it has turned about the wreck's axis (`wreckTurn`) more than the wreck itself: never backwards in the world
 *   drift: number,  metres it has drawn away from the middle of the hull
 *   scale: number,  1 until the fire starts to take it, 0 once it is burnt up
 * }}
 */
export function pieceMotion(ship, index, count, apart, after, out) {
    const { turns, drift, linger, thrown, consumed } = BREAK_APART;
    const carried = ship.spin.length();
    const rate = Math.max(carried, BREAK_APART.leastRate);
    const last = Math.max(1, count - 1);
    // Each piece its own place between slowest and fastest, and between nearest and farthest: which is which is the hull's own.
    const turning = ((index * last + ship.id) % count) / last;
    const going = ((index + ship.id * 3) % count) / last;
    const own = (turns[0] + (turns[1] - turns[0]) * turning) * rate;
    out.turn = (own - carried) * apart + own * after;
    out.drift = ship.boundingRadius * ((drift[0] + (drift[1] - drift[0]) * going) * apart + thrown * (0.6 + 0.8 * going) * after);
    out.scale = 1 - smooth((after / linger - consumed) / (1 - consumed));
    return out;
}

/** Seconds from death to the final explosion: by the hull's size, unless a staged ending has set its own (`ship.breakupSeconds`). */
export function breakupSeconds(ship) {
    if (ship.breakupSeconds > 0) return ship.breakupSeconds;
    return isHuge(ship) ? EFFECTS.hugeBreakupSeconds : EFFECTS.breakupSeconds;
}

/**
 * Where the dying hull is `elapsed` seconds after its death. With no attitude control the
 * tumble starts imperceptibly and keeps building; each ship rolls its own way. A hull that
 * was already turning over when it died (`ship.spin`: a black hole's pull had it) goes on
 * turning as it was, under that.
 */
export function breakupPose(ship, elapsed, position, quaternion) {
    const seconds = breakupSeconds(ship);
    const progress = Math.min(1, elapsed / seconds);
    const way = (salt) => (((ship.id * 9301 + salt * 49297) % 233280) / 233280 < 0.5 ? -1 : 1);
    position.copy(ship.position).addScaledVector(ship.velocity, elapsed);
    // Sinks away slightly as it goes.
    position.y -= ship.boundingRadius * 0.05 * progress * progress;
    const turn = EFFECTS.breakupTumble * progress * progress;
    scratchEuler.set(turn * 0.45 * way(1), turn * 0.3 * way(2), turn * way(3));
    quaternion.copy(ship.quaternion).multiply(scratchSpin.setFromEuler(scratchEuler));
    const rate = ship.spin.length();
    if (rate > 1e-4) quaternion.premultiply(scratchSpin.setFromAxisAngle(scratchAxis.copy(ship.spin).divideScalar(rate), rate * elapsed));
}
