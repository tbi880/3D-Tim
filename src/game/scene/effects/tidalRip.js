import { Vector3 } from 'three';

/**
 * A hull in a black hole's tide (`ship.tidal`, the shows of a multiplayer match: the story
 * before it and the system's fall after it), and how it ends.
 *
 * Alive, it is drawn out nose to tail and thin (`tidalShape`). Destroyed while drawn out, it
 * is not put back together to burn like a ship shot down in battle: the picture goes on from
 * the very shape it died in (`ripShape`) - longer and thinner still, faster and faster, to a
 * thread, the end the hole has running away from the other - while blasts walk along it from
 * that end, and what is left streams on down the line it was drawn along. ShipsLayer (the
 * hull) and ExplosionsLayer (the fire) both use these functions, so the fire stays on the hull.
 */

/** A ship fully in the tide (`ship.tidal` = 1) is this many times longer, and has lost this much of its width. */
export const TIDAL_STRETCH = 3.2;
export const TIDAL_THINNING = 0.6;

/** Torn apart, the hull ends this many times longer again than it died... */
const RIP_LENGTHENING = 1.5;
/** ...this share of which it would gain at the speed it starts at (the rest is the pull growing); never quite still. */
const RIP_FIRST_SHARE = 0.6;
/** How its width goes to nothing: more than 1 is slowly at first (there is a hull to see burning) and all at once at the end. */
const RIP_THINNING = 2;
/** The least width a hull is drawn at (a share of its own): a thread, not nothing. */
const RIP_THREAD = 0.02;
/** Seconds a hull takes to be torn apart: a fighter's, each metre of a bigger hull's size adds a little, and the most. */
const RIP_SECONDS_LEAST = 0.7;
const RIP_SECONDS_PER_METRE = 1 / 140;
const RIP_SECONDS_MOST = 1.8;
/**
 * How fast the stuff of a hull being torn apart runs on towards the hole, per second and per
 * metre from the hull's far end: what is nearest the hole runs ahead of the rest.
 */
export const RIP_SHEAR = 0.35;

/**
 * How a hull `tidal` (0..1) of the way into the tide is drawn: `along` times its length, `across` times its width.
 * @param {number} tidal
 * @param {{ along: number, across: number }} [out]
 */
export function tidalShape(tidal, out = {}) {
    const drawn = Math.min(1, Math.max(0, tidal || 0));
    out.along = 1 + TIDAL_STRETCH * drawn;
    out.across = 1 - TIDAL_THINNING * drawn;
    return out;
}

/** True for a ship that was destroyed while the tide had hold of it: it is torn apart, it does not break up. */
export function isRipped(ship) {
    return ship.tidal > 0;
}

/** Seconds from such a ship's death until nothing of its hull is left. */
export function ripSeconds(ship) {
    return Math.min(RIP_SECONDS_MOST, Math.max(RIP_SECONDS_LEAST, 0.5 + ship.boundingRadius * RIP_SECONDS_PER_METRE));
}

/**
 * How the hull is drawn `elapsed` seconds after it was destroyed: from exactly the shape it
 * died in, only ever longer and thinner.
 * @param {{ along: number, across: number }} [out]
 */
export function ripShape(ship, elapsed, out = {}) {
    const progress = Math.min(1, Math.max(0, elapsed / ripSeconds(ship)));
    tidalShape(ship.tidal, out);
    out.along *= 1 + RIP_LENGTHENING * (RIP_FIRST_SHARE * progress + (1 - RIP_FIRST_SHARE) * progress * progress);
    out.across *= Math.max(RIP_THREAD, 1 - progress ** RIP_THINNING);
    return out;
}

const scratchShape = { along: 1, across: 1 };
const scratchAxis = new Vector3();

/** Half the hull's length, nose to tail (metres). */
export function halfLength(ship) {
    return ship.halfExtents ? ship.halfExtents.z : ship.radius;
}

/**
 * Which end of the hull the hole has: 1 when the ship is falling tail first (its own +z leads,
 * as with one still trying to fly out), -1 when nose first.
 */
export function leadingEnd(ship) {
    return scratchAxis.set(0, 0, 1).applyQuaternion(ship.quaternion).dot(ship.velocity) < 0 ? -1 : 1;
}

/**
 * Where the hull is `elapsed` seconds after it was destroyed, and its shape (as a scale in its
 * own axes: it is drawn out along its length). It falls on the way it was going and does not
 * tumble: the hole holds it by one end. That end is what is drawn away - the far end stays
 * where the fall has it - so the hull does not grow back towards whoever watches it go.
 * @param {import('three').Vector3} position
 * @param {import('three').Quaternion} quaternion
 * @param {import('three').Vector3} scale
 */
export function ripPose(ship, elapsed, position, quaternion, scale) {
    const died = tidalShape(ship.tidal, scratchShape).along;
    const { along, across } = ripShape(ship, elapsed, scratchShape);
    const leading = leadingEnd(ship);
    position.copy(ship.position).addScaledVector(ship.velocity, elapsed)
        .addScaledVector(scratchAxis.set(0, 0, 1).applyQuaternion(ship.quaternion), leading * halfLength(ship) * (along - died));
    quaternion.copy(ship.quaternion);
    scale.set(across, across, along);
}
