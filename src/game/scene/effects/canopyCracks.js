import { createRng } from '../../core/math.js';

/**
 * The cracks in the canopy of a ship a black hole is pulling apart (state/TidalDamage.js says
 * when; scene/CanopyCracks.jsx draws them).
 *
 * Worked out once, as lines: a crack is a jagged run of short straight pieces, each a thin
 * quad when drawn, so the picture is as sharp in a headset or on a large screen as on a
 * phone and costs no texture. Every piece knows when it appears (`birth`, 0..1), so one
 * number - how far the damage has got - draws the cracks running across the glass rather than
 * swapping one picture for the next.
 *
 * The glass is measured in degrees as the pilot sees it: `az` to the right of dead ahead,
 * `el` above it.
 *
 * Three blows, one for each stage of the damage (config/tidalStress.js): each opens a star
 * of cracks where it lands; the earlier stars run on as the later blows come, and after the
 * third they reach the canopy's edges. Small chips, where lesser debris has struck, are stars
 * of their own that appear one by one.
 */

/** Where the three blows land ([az, el] in degrees): all within what a flat screen shows of the glass, clear of the reticle. */
export const CRACK_IMPACTS = Object.freeze([[-27, 17], [25, 2], [4, 27]]);
/** Where lesser debris chips the glass, in the order the chips appear. */
export const CHIP_SPOTS = Object.freeze([[14, 20], [-12, -6], [-40, 4], [38, 22], [-8, 29], [46, -8], [-22, -12], [10, -11], [-46, 24], [30, 30]]);
/** The glass ends here: left and right of dead ahead, and from just under the dashboard's cowl to overhead (degrees). */
export const GLASS = Object.freeze({ az: 85, elLow: -19, elHigh: 75 });

/** Half the width of a crack where it starts and at its tip, and of the lesser cracks that fork off it (degrees). */
const WIDTH = 0.085;
const TIP_WIDTH = 0.03;
const BRANCH_WIDTH = 0.055;
/** A crack is laid in pieces about this long (degrees), each turned a little from the last. */
const STEP = [1.3, 3.2];
const WANDER = 0.2;
/** How far a star's cracks have run when its own stage is done, and by the end of each later stage (degrees: least, most). */
const FIRST_REACH = [12, 24];
const NEXT_REACH = [30, 52];
const LAST_REACH = [70, 120];
/** A blow's own cracks have run out this far through its stage (0..1 of the stage); the older stars' cracks run on over the same time. */
const RUN = 0.55;
/** Chance per piece that a lesser crack forks off, and how long those are (degrees). */
const FORK_CHANCE = 0.15;
const FORK_REACH = [5, 20];
/** The rings that join a star's cracks round the blow, as a spider's web (degrees from it), and the chance each stretch of a ring is there. */
const RINGS = [2.6, 5.6, 9.5];
const RING_CHANCE = 0.62;

/**
 * The canopy as the cracks see it, in the cabin's model (metres, the pilot's eye at the origin,
 * -z ahead): a dome standing on the cabin's waist over its plan (tools/game-models/vr-cockpit
 * `HALF_WIDTH`, `FRONT_DEPTH`, the roof's height above the waist), a hand's breadth outside
 * the shell - so the cowl, the dashboard and the canopy's frame all stand before the cracks.
 */
export const CANOPY = Object.freeze({ centre: Object.freeze([0, -0.55, -0.69]), radii: Object.freeze([2.4, 2.2, 1.34]) });

/**
 * Where the line of sight `az` degrees right of dead ahead and `el` above it meets the canopy,
 * in the cabin's model (the same sum as CanopyCracks' shader does).
 * @param {{ x: number, y: number, z: number }} out written into and returned
 */
export function canopyPoint(az, el, out) {
    const [a, e] = [(az * Math.PI) / 180, (el * Math.PI) / 180];
    const dir = [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
    let od = 0;
    let dd = 0;
    let oo = 0;
    for (let i = 0; i < 3; i++) {
        const o = -CANOPY.centre[i] / CANOPY.radii[i];
        const d = dir[i] / CANOPY.radii[i];
        od += o * d;
        dd += d * d;
        oo += o * o;
    }
    const t = (-od + Math.sqrt(Math.max(0, od * od - dd * (oo - 1)))) / dd;
    out.x = dir[0] * t;
    out.y = dir[1] * t;
    out.z = dir[2] * t;
    return out;
}

const inGlass = (az, el) => Math.abs(az) <= GLASS.az && el >= GLASS.elLow && el <= GLASS.elHigh;

/**
 * @param {number} [seed] the same cracks for the same number
 * @returns {{
 *   lines: { ax, ay, bx, by, wa, wb, birth, shade, chip }[],   one straight piece of a crack: its two ends (degrees), half its width
 *       at each, when it appears (0..1), how bright it catches the light (0..1), and for a chip its number (else -1)
 *   frost: { x, y, radius, birth, chip }[]                     the glass crushed white where something struck
 * }}
 */
export function buildCracks(seed = 20261119) {
    const rng = createRng(seed);
    const between = ([least, most]) => least + (most - least) * rng();
    const lines = [];
    const frost = [];
    const stages = CRACK_IMPACTS.length;

    /**
     * One crack from (x, y) heading `angle`, `reach` degrees long. `birthAt(d)` says when the
     * crack has run `d` degrees. Returns the points it passed, for the rings and forks.
     */
    const run = (x, y, angle, reach, birthAt, width, tip, chip = -1, forks = true) => {
        const points = [{ x, y, d: 0, angle }];
        let heading = angle;
        let d = 0;
        while (d < reach) {
            const step = Math.min(between(STEP), reach - d);
            // It wanders, but keeps to its line on the whole.
            heading += (rng() - 0.5) * 2 * WANDER + (angle - heading) * 0.25;
            const nx = x + Math.cos(heading) * step;
            const ny = y + Math.sin(heading) * step;
            if (!inGlass(nx, ny)) break;
            const share = (d + step * 0.5) / reach;
            lines.push({
                ax: x, ay: y, bx: nx, by: ny,
                wa: width + (tip - width) * (d / reach), wb: width + (tip - width) * ((d + step) / reach),
                birth: birthAt(d), shade: rng(), chip,
            });
            d += step;
            x = nx;
            y = ny;
            points.push({ x, y, d, angle: heading });
            if (forks && d > 3 && share < 0.85 && rng() < FORK_CHANCE) {
                const from = d;
                const side = rng() < 0.5 ? 1 : -1;
                const forkReach = between(FORK_REACH);
                run(x, y, heading + side * (0.4 + rng() * 0.55), forkReach, (along) => birthAt(from + along) + 0.004, BRANCH_WIDTH, TIP_WIDTH * 0.8, chip, false);
            }
        }
        return points;
    };

    CRACK_IMPACTS.forEach(([cx, cy], index) => {
        const start = index / stages;
        const span = 1 / stages;
        frost.push({ x: cx, y: cy, radius: 3.4, birth: start, chip: -1 });
        // Crushed glass right where it struck: a burst of short cracks.
        for (let spoke = 0; spoke < 16; spoke++) {
            run(cx, cy, rng() * Math.PI * 2, 0.5 + rng() * 1.6, () => start + 0.002, WIDTH * 1.2, TIP_WIDTH, -1, false);
        }
        const rays = 9 + Math.floor(rng() * 4);
        const turn = rng() * Math.PI * 2;
        const star = [];
        for (let ray = 0; ray < rays; ray++) {
            const angle = turn + ((ray + (rng() - 0.5) * 0.6) / rays) * Math.PI * 2;
            // How far this crack has got by the end of each stage from its own on: the last blow's cracks go all the way at once.
            const reaches = [];
            for (let stage = index; stage < stages; stage++) {
                reaches.push(stage === stages - 1 ? between(LAST_REACH) : stage === index ? between(FIRST_REACH) : between(NEXT_REACH));
            }
            for (let i = 1; i < reaches.length; i++) reaches[i] = Math.max(reaches[i], reaches[i - 1] + 4);
            const birthAt = (d) => {
                let from = 0;
                for (let i = 0; i < reaches.length; i++) {
                    if (d <= reaches[i] || i === reaches.length - 1) {
                        const share = Math.min(1, (d - from) / Math.max(1e-6, reaches[i] - from));
                        return start + i * span + (0.004 + share * RUN) * span;
                    }
                    from = reaches[i];
                }
                return 1;
            };
            star.push(run(cx, cy, angle, reaches[reaches.length - 1], birthAt, WIDTH, TIP_WIDTH));
        }
        // The web: stretches of rings between neighbouring cracks.
        for (const radius of RINGS) {
            for (let ray = 0; ray < star.length; ray++) {
                if (rng() > RING_CHANCE) continue;
                const at = (points) => points.find((point) => point.d >= radius * (0.85 + rng() * 0.3));
                const [a, b] = [at(star[ray]), at(star[(ray + 1) % star.length])];
                if (!a || !b) continue;
                const birth = start + (0.02 + (radius / FIRST_REACH[1]) * RUN) * span + 0.01;
                // Bowed in a little towards the blow, in two pieces.
                const mx = (a.x + b.x) / 2 + (cx - (a.x + b.x) / 2) * 0.12;
                const my = (a.y + b.y) / 2 + (cy - (a.y + b.y) / 2) * 0.12;
                lines.push({ ax: a.x, ay: a.y, bx: mx, by: my, wa: BRANCH_WIDTH, wb: BRANCH_WIDTH, birth, shade: rng(), chip: -1 });
                lines.push({ ax: mx, ay: my, bx: b.x, by: b.y, wa: BRANCH_WIDTH, wb: BRANCH_WIDTH, birth, shade: rng(), chip: -1 });
            }
        }
    });

    CHIP_SPOTS.forEach(([cx, cy], chip) => {
        frost.push({ x: cx, y: cy, radius: 1.1, birth: 0, chip });
        const spokes = 5 + Math.floor(rng() * 4);
        const turn = rng() * Math.PI * 2;
        for (let spoke = 0; spoke < spokes; spoke++) {
            run(cx, cy, turn + ((spoke + (rng() - 0.5) * 0.7) / spokes) * Math.PI * 2, 1.2 + rng() * 3.2, () => 0, BRANCH_WIDTH, TIP_WIDTH, chip, false);
        }
    });

    return { lines, frost };
}

/** How far the cracks have got (0..1) once the damage has reached `stage` (0..3) and they have finished running. */
export function crackGrowthAt(stage) {
    return Math.min(1, Math.max(0, stage) / CRACK_IMPACTS.length);
}
