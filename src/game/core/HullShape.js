import { HULL_SHAPES } from '../config/hullShapes.js';

/**
 * The solid of a great hull - a mothership, a station, a ship of the line - as its model shows
 * it: what a ship cannot fly through. It is the union of convex pieces traced from the model
 * (tools/game-models/hulls), each the set of points behind all of its planes, in the hull's
 * own axes. A ship's hit boxes (Ship `boxes`) stay what shots and guns go by; this is only
 * where ships may be.
 *
 * Every test is in the hull's own axes and asks only of the pieces near the point or the line
 * (a grid over the hull lists which). Distances are by the planes: exact inside a piece, and
 * outside never more than the true distance - near a piece's edges and corners a ship is held
 * a little further off than the hull itself (a sphere meets a corner up to 0.7 of its radius
 * early). So a test can only err towards keeping a ship out.
 */

/** Cells of the grid over a hull, along its longest side. */
const GRID_CELLS = 40;
/** Quarter metres in a packed plane's distance; a normal's parts are in 1/32767ths (build_hulls.mjs `pack`). */
const DISTANCE_STEP = 0.25;
const NORMAL_STEP = 32767;
/** A line this nearly parallel to a plane is taken to run along it. */
const PARALLEL = 1e-9;

function bytesOf(base64) {
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return new DataView(bytes.buffer);
}

/**
 * Reads a packed hull (config/hullShapes.js).
 * @returns {{ pieces: number, first: Uint32Array, outer: Uint8Array, planes: Float64Array, boxes: Float64Array }}
 *   `first[k]`..`first[k + 1]` are piece k's planes in `planes` (nx, ny, nz, d each: n.p <= d
 *   inside), of which the first `outer[k]` face out of the hull (the others lie against another
 *   piece); `boxes` its bounds (min x y z, max x y z)
 */
export function decodeHullShape(data) {
    const counts = bytesOf(data.counts);
    const bounds = bytesOf(data.bounds);
    const packed = bytesOf(data.planes);
    const first = new Uint32Array(data.pieces + 1);
    const outer = new Uint8Array(data.pieces);
    for (let k = 0; k < data.pieces; k++) {
        first[k + 1] = first[k] + counts.getUint8(k * 2);
        outer[k] = counts.getUint8(k * 2 + 1);
    }
    const planes = new Float64Array(first[data.pieces] * 4);
    for (let i = 0; i < first[data.pieces]; i++) {
        const nx = packed.getInt16(i * 8, true) / NORMAL_STEP;
        const ny = packed.getInt16(i * 8 + 2, true) / NORMAL_STEP;
        const nz = packed.getInt16(i * 8 + 4, true) / NORMAL_STEP;
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
        // (The packed distance is for the packed normal: dividing both by its length keeps the plane.)
        planes[i * 4] = nx / length;
        planes[i * 4 + 1] = ny / length;
        planes[i * 4 + 2] = nz / length;
        planes[i * 4 + 3] = (packed.getInt16(i * 8 + 6, true) * DISTANCE_STEP) / length;
    }
    const boxes = new Float64Array(data.pieces * 6);
    for (let i = 0; i < data.pieces * 6; i++) boxes[i] = bounds.getInt16(i * 2, true);
    return { pieces: data.pieces, first, outer, planes, boxes };
}

export class HullShape {
    /** @param {ReturnType<typeof decodeHullShape>} decoded */
    constructor({ pieces, first, outer, planes, boxes }) {
        this.pieces = pieces;
        this.first = first;
        this.outer = outer;
        this.planes = planes;
        this.boxes = boxes;
        /** Bounds of the whole hull, and the radius round its centre that holds it all. */
        this.lo = [Infinity, Infinity, Infinity];
        this.hi = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < pieces; k++) {
            for (let a = 0; a < 3; a++) {
                this.lo[a] = Math.min(this.lo[a], boxes[k * 6 + a]);
                this.hi[a] = Math.max(this.hi[a], boxes[k * 6 + 3 + a]);
            }
        }
        this.radius = Math.hypot(
            Math.max(-this.lo[0], this.hi[0]), Math.max(-this.lo[1], this.hi[1]), Math.max(-this.lo[2], this.hi[2]),
        );
        this.buildGrid();
        /** Which pieces the current test has already looked at (a test asks each piece once). */
        this.seen = new Uint32Array(pieces);
        this.visit = 0;
        /** The plane a test last found, for the normal it reports. */
        this.normal = [0, 0, 0];
    }

    /** Lists, for every cell of a grid over the hull, the pieces whose bounds reach into it. */
    buildGrid() {
        const { lo, hi, boxes, pieces } = this;
        this.cell = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / GRID_CELLS;
        this.dims = [0, 1, 2].map((a) => Math.max(1, Math.ceil((hi[a] - lo[a]) / this.cell)));
        const [nx, ny, nz] = this.dims;
        const counts = new Uint32Array(nx * ny * nz + 1);
        const range = (k, a) => [this.cellOf(boxes[k * 6 + a], a), this.cellOf(boxes[k * 6 + 3 + a], a)];
        const eachCell = (k, visit) => {
            const [x0, x1] = range(k, 0);
            const [y0, y1] = range(k, 1);
            const [z0, z1] = range(k, 2);
            for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) visit(x + nx * (y + ny * z));
        };
        for (let k = 0; k < pieces; k++) eachCell(k, (cell) => counts[cell + 1]++);
        for (let c = 0; c < nx * ny * nz; c++) counts[c + 1] += counts[c];
        this.cellStart = counts.slice();
        this.cellPieces = new Uint16Array(counts[nx * ny * nz]);
        const fill = counts;
        for (let k = 0; k < pieces; k++) eachCell(k, (cell) => { this.cellPieces[fill[cell]++] = k; });
    }

    /** The grid cell (along axis `a`) a coordinate falls in, clamped to the grid. */
    cellOf(value, a) {
        const index = Math.floor((value - this.lo[a]) / this.cell);
        return index < 0 ? 0 : index >= this.dims[a] ? this.dims[a] - 1 : index;
    }

    /** A new mark for `seen`: every test asks each piece at most once. */
    beginVisit() {
        if (++this.visit === 0xffffffff) {
            this.seen.fill(0);
            this.visit = 1;
        }
        return this.visit;
    }

    /**
     * Calls `test(k)` once for every piece whose bounds come within `reach` of the box from
     * (x0, y0, z0) to (x1, y1, z1); stops early when `test` returns true.
     */
    near(x0, y0, z0, x1, y1, z1, reach, test) {
        this.scan(x0, y0, z0, x1, y1, z1, reach, test, this.beginVisit());
    }

    /**
     * The same along the line from A to B: piece by piece of it, so a long line looks only at
     * the cells along it, not at every cell of the box round it.
     */
    nearLine(ax, ay, az, bx, by, bz, reach, test) {
        const visit = this.beginVisit();
        const length = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2);
        // (Bits no shorter than the reach either: with a long reach, bits a cell long would each
        // look at nearly all the same cells as the one before.)
        const bits = Math.max(1, Math.ceil(length / Math.max(this.cell, reach)));
        for (let i = 0; i < bits; i++) {
            const t0 = i / bits;
            const t1 = (i + 1) / bits;
            const x0 = ax + (bx - ax) * t0;
            const y0 = ay + (by - ay) * t0;
            const z0 = az + (bz - az) * t0;
            const x1 = ax + (bx - ax) * t1;
            const y1 = ay + (by - ay) * t1;
            const z1 = az + (bz - az) * t1;
            if (this.scan(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1), reach, test, visit)) return;
        }
    }

    /** near()'s search, under the mark `visit`; true if `test` stopped it. */
    scan(x0, y0, z0, x1, y1, z1, reach, test, visit) {
        const { lo, hi } = this;
        if (x1 < lo[0] - reach || x0 > hi[0] + reach || y1 < lo[1] - reach || y0 > hi[1] + reach || z1 < lo[2] - reach || z0 > hi[2] + reach) return false;
        const { seen, cellStart, cellPieces, pieces } = this;
        const [nx, ny] = this.dims;
        const cx0 = this.cellOf(x0 - reach, 0);
        const cx1 = this.cellOf(x1 + reach, 0);
        const cy0 = this.cellOf(y0 - reach, 1);
        const cy1 = this.cellOf(y1 + reach, 1);
        const cz0 = this.cellOf(z0 - reach, 2);
        const cz1 = this.cellOf(z1 + reach, 2);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) * (cz1 - cz0 + 1) > pieces) {
            // More cells to look through than the hull has pieces (a long reach, a small hull): each piece instead.
            for (let k = 0; k < pieces; k++) {
                if (seen[k] === visit || !this.pieceNear(k, x0, y0, z0, x1, y1, z1, reach)) continue;
                seen[k] = visit;
                if (test(k)) return true;
            }
            return false;
        }
        for (let z = cz0; z <= cz1; z++) {
            for (let y = cy0; y <= cy1; y++) {
                for (let x = cx0; x <= cx1; x++) {
                    const cell = x + nx * (y + ny * z);
                    for (let n = cellStart[cell]; n < cellStart[cell + 1]; n++) {
                        const k = cellPieces[n];
                        if (seen[k] === visit || !this.pieceNear(k, x0, y0, z0, x1, y1, z1, reach)) continue;
                        seen[k] = visit;
                        if (test(k)) return true;
                    }
                }
            }
        }
        return false;
    }

    /** Whether piece k's bounds come within `reach` of the box from (x0, y0, z0) to (x1, y1, z1). */
    pieceNear(k, x0, y0, z0, x1, y1, z1, reach) {
        const { boxes } = this;
        const b = k * 6;
        return x1 >= boxes[b] - reach && x0 <= boxes[b + 3] + reach && y1 >= boxes[b + 1] - reach && y0 <= boxes[b + 4] + reach
            && z1 >= boxes[b + 2] - reach && z0 <= boxes[b + 5] + reach;
    }

    /**
     * How far a point is outside piece k, by its planes (negative: how deep inside); the way out
     * is left in `normal`. Off to the side of a slender piece no plane may face the point
     * squarely, and the piece's box gives the truer distance: whichever is greater (both never
     * exceed the truth). Only its outer planes (`outer`) when `outerOnly`: how deep the point
     * is under the hull's own skin there, and the way out through it.
     */
    pieceDistance(k, x, y, z, outerOnly = false) {
        const { planes, first, normal, boxes } = this;
        let worst = -Infinity;
        let at = first[k] * 4;
        const end = outerOnly ? first[k] + this.outer[k] : first[k + 1];
        for (let i = first[k] * 4; i < end * 4; i += 4) {
            const d = planes[i] * x + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3];
            if (d > worst) {
                worst = d;
                at = i;
            }
        }
        normal[0] = planes[at];
        normal[1] = planes[at + 1];
        normal[2] = planes[at + 2];
        if (outerOnly) return worst;
        const b = k * 6;
        const ox = x < boxes[b] ? x - boxes[b] : x > boxes[b + 3] ? x - boxes[b + 3] : 0;
        const oy = y < boxes[b + 1] ? y - boxes[b + 1] : y > boxes[b + 4] ? y - boxes[b + 4] : 0;
        const oz = z < boxes[b + 2] ? z - boxes[b + 2] : z > boxes[b + 5] ? z - boxes[b + 5] : 0;
        const offBox = Math.sqrt(ox * ox + oy * oy + oz * oz);
        // (Within the box this says nothing: the planes have it.)
        if (offBox > 0 && offBox > worst) {
            normal[0] = ox / offBox;
            normal[1] = oy / offBox;
            normal[2] = oz / offBox;
            return offBox;
        }
        return worst;
    }

    /**
     * Signed distance from a point (hull axes) to the hull: negative inside it. Anything over
     * `limit` comes back as more than `limit`, not exactly. `outNormal` (optional, [x, y, z])
     * gets the way out: the face of the nearest piece that the point is beyond - or, inside it,
     * the outer face of that piece it is least deep under, and the distance is how deep.
     */
    distance(x, y, z, limit = Infinity, outNormal = null) {
        let best = Infinity;
        let nearest = -1;
        const { normal, boxes } = this;
        const consider = (k) => {
            const d = this.pieceDistance(k, x, y, z);
            if (d < best) {
                best = d;
                nearest = k;
                if (outNormal) {
                    outNormal[0] = normal[0];
                    outNormal[1] = normal[1];
                    outNormal[2] = normal[2];
                }
            }
            return false;
        };
        const span = (2 * limit) / this.cell + 1;
        if (span * span * span < this.pieces) {
            this.near(x, y, z, x, y, z, limit, consider);
        } else {
            // Asked about more of the grid than there are pieces: every piece whose box is within reach.
            for (let k = 0; k < this.pieces; k++) {
                const b = k * 6;
                const ox = Math.max(boxes[b] - x, 0, x - boxes[b + 3]);
                const oy = Math.max(boxes[b + 1] - y, 0, y - boxes[b + 4]);
                const oz = Math.max(boxes[b + 2] - z, 0, z - boxes[b + 5]);
                if (ox * ox + oy * oy + oz * oz <= limit * limit) consider(k);
            }
        }
        if (nearest < 0) return limit + 1;
        // Inside: the way out is through the hull's skin, not into the piece next door.
        if (best < 0 && this.outer[nearest] > 0) {
            best = this.pieceDistance(nearest, x, y, z, true);
            if (outNormal) {
                outNormal[0] = normal[0];
                outNormal[1] = normal[1];
                outNormal[2] = normal[2];
            }
        }
        return best;
    }

    /**
     * Where a sphere of `radius` moving from A to B (hull axes) first touches the hull: the
     * fraction of the way (0..1), with the face it meets in `outNormal`; Infinity if it does
     * not. A sphere that already touches a piece at A is not stopped by it (see `distance`).
     */
    sweep(ax, ay, az, bx, by, bz, radius, outNormal) {
        const dx = bx - ax;
        const dy = by - ay;
        const dz = bz - az;
        let best = Infinity;
        const { planes, first, boxes } = this;
        this.nearLine(ax, ay, az, bx, by, bz, radius, (k) => {
            // The line against the piece grown by the radius (its planes pushed out by it): the
            // sphere is in touch while the line is behind every plane - and inside the piece's
            // box grown as much, which is the piece too (pieceDistance).
            let enter = -Infinity;
            let leave = 1;
            let entered = -1;
            const b = k * 6;
            for (let a = 0; a < 3; a++) {
                const from = a === 0 ? ax : a === 1 ? ay : az;
                const step = a === 0 ? dx : a === 1 ? dy : dz;
                const low = boxes[b + a] - radius;
                const high = boxes[b + 3 + a] + radius;
                if (step > -PARALLEL && step < PARALLEL) {
                    if (from < low || from > high) return false;
                    continue;
                }
                const near = ((step > 0 ? low : high) - from) / step;
                const far = ((step > 0 ? high : low) - from) / step;
                if (near > enter) {
                    enter = near;
                    // (A face of the box as the way in, as a code below the planes' indices: -2 - 2 x axis
                    // for its low face, met going up the axis; one less for its high face.)
                    entered = -2 - a * 2 - (step > 0 ? 0 : 1);
                }
                if (far < leave) leave = far;
            }
            for (let i = first[k] * 4; i < first[k + 1] * 4; i += 4) {
                const start = planes[i] * ax + planes[i + 1] * ay + planes[i + 2] * az - planes[i + 3] - radius;
                const along = planes[i] * dx + planes[i + 1] * dy + planes[i + 2] * dz;
                if (along > -PARALLEL && along < PARALLEL) {
                    if (start > 0) return false;
                    continue;
                }
                const t = -start / along;
                if (along < 0) {
                    if (t > enter) {
                        enter = t;
                        entered = i;
                    }
                } else if (t < leave) {
                    leave = t;
                }
            }
            // Already in touch at A (no face to come in through): that is `distance`'s to sort out.
            if (enter <= 0 || enter > leave || enter >= best) return false;
            best = enter;
            if (entered >= 0) {
                outNormal[0] = planes[entered];
                outNormal[1] = planes[entered + 1];
                outNormal[2] = planes[entered + 2];
            } else {
                // Through a face of the box (the code above): its outward normal.
                const face = -2 - entered;
                outNormal[0] = 0;
                outNormal[1] = 0;
                outNormal[2] = 0;
                outNormal[face >> 1] = face & 1 ? 1 : -1;
            }
            return false;
        });
        return best;
    }
}

const shapes = new Map();

/** The hull shape of a model (a ship class's `model`), or null for a model without one. Built once. */
export function hullShapeOf(modelId) {
    if (!shapes.has(modelId)) shapes.set(modelId, HULL_SHAPES[modelId] ? new HullShape(decodeHullShape(HULL_SHAPES[modelId])) : null);
    return shapes.get(modelId);
}
