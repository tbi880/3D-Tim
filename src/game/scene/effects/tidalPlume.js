import { Vector3 } from 'three';

/**
 * The course of what a black hole draws off a planet - its air, its cloud, its dust - across
 * the sky of the place the planet is seen from (scene/TidalPlume.jsx draws it).
 *
 * The stream leaves the planet along the straight line to the hole. The hole is as far off as
 * the sun was, the planet only a few of its own radii away, so that line passes close by the
 * eye: in the sky the stream runs along the great circle from the planet to the hole, widest
 * where it passes nearest (often right overhead), and comes down to a thread at the hole.
 * All of it is worked out from where the two really are; nothing here is drawn or timed.
 */

/**
 * The stream's width, in the planet's radii. It leaves the whole face the planet turns to the
 * hole (1), is drawn in to a neck within a radius or so of travel (`GATHERED`, by `GATHERS_OVER`
 * radii), thins on from there (by `THINS_OVER` radii) and is never less than a thread (`THREAD`).
 */
const GATHERED = 0.4;
const GATHERS_OVER = 0.8;
const THINS_OVER = 4;
const THREAD = 0.05;
/** The stream is not followed nearer the hole's middle than this (radians): the hole's own dark covers the rest. */
const SHORT_OF_HOLE = 0.035;
/** With the hole this near the planet in the sky (radians) there is no course across the sky to speak of. */
const TOO_NEAR = 0.15;

/**
 * How big each body of a sky is really drawn, in kilometres, by the body's entry in
 * config/sectors.js: whoever draws the bodies measures it (scene/SectorBackdrop.jsx). A
 * model's globe is seldom exactly the size its sector says, and the stream must leave the
 * globe that is seen.
 */
export const drawnRadiusKm = new WeakMap();

const scratchSide = new Vector3();
const scratchNormal = new Vector3();

/**
 * The body of a sector's sky that a black hole there would be seen tearing at: the one that
 * fills most of the sky (config/sectors.js `backdrop`). Null for a sky with none.
 */
export function nearestBody(backdrop) {
    let nearest = null;
    for (const body of backdrop ?? []) {
        if (!nearest || body.radiusKm / body.distanceKm > nearest.radiusKm / nearest.distanceKm) nearest = body;
    }
    return nearest;
}

/**
 * The stream's course as a row of stations along it, from the planet's middle to the hole.
 * @param {object} place
 * @param {THREE.Vector3} place.toPlanet unit direction of the planet in the sky
 * @param {THREE.Vector3} place.toHole unit direction of the hole in the sky
 * @param {number} place.radiusKm the planet's radius
 * @param {number} place.distanceKm from the eye to the planet's middle
 * @param {number} [steps] how many stretches the course is cut into
 * @returns {{
 *   sweep: number,                 radians of sky from the planet to the hole
 *   normal: THREE.Vector3,         unit, square to the course: the stream's width lies along it
 *   stations: { along: number, direction: THREE.Vector3, half: number }[]
 *                                  `along` 0..1 of `sweep`, `half` the stream's half-width there (radians)
 * } | null} null where the hole stands so nearly behind the planet that there is no course to draw
 */
export function plumeCourse({ toPlanet, toHole, radiusKm, distanceKm }, steps = 64) {
    const sweep = toPlanet.angleTo(toHole);
    if (!(sweep > TOO_NEAR)) return null;
    // The course lies in the plane of the two directions: `side` is the way along it at the planet.
    const side = scratchSide.copy(toHole).addScaledVector(toPlanet, -Math.cos(sweep));
    // (A hole exactly opposite the planet leaves the plane open: any will do.)
    if (side.lengthSq() < 1e-8) side.set(-toPlanet.y, toPlanet.x, 0).addScaledVector(toPlanet, -toPlanet.dot(side));
    side.normalize();
    const normal = scratchNormal.crossVectors(toPlanet, side).normalize().clone();
    const reach = sweep - SHORT_OF_HOLE;
    const stations = [];
    for (let step = 0; step <= steps; step++) {
        const angle = (reach * step) / steps;
        // The eye, the planet's middle and the point of the stream seen at `angle` make a triangle
        // whose angle at that point is what is left of the sweep (the law of sines).
        const left = Math.sin(sweep - angle);
        const travelled = (distanceKm * Math.sin(angle)) / left;
        const away = (distanceKm * Math.sin(sweep)) / left;
        const radii = travelled / radiusKm;
        const width = radiusKm * ((1 - GATHERED - THREAD) * Math.exp(-radii / GATHERS_OVER) + GATHERED * Math.exp(-radii / THINS_OVER) + THREAD);
        stations.push({
            along: angle / sweep,
            direction: new Vector3().copy(toPlanet).multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle)),
            half: Math.atan(width / away),
        });
    }
    return { sweep, normal, stations };
}
