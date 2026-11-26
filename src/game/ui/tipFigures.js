/**
 * The pictures on the flight tips' cards (config/tutorial.js TUTORIAL_TIPS, `figure`): a few
 * lines and two ships seen from above, saying at a glance what the card's words say.
 *
 * A picture is plain data - a list of shapes in a box of FIGURE_SIZE - so that the page and the
 * headset draw the very same one: ui/TipFigure.jsx as an SVG, xr/VRHud.jsx on its canvas. A
 * shape is one of
 *   { kind: 'path', d, fill?, stroke?, width?, dash?, opacity?, moving? }   `d` as in an SVG path, absolute
 *   { kind: 'circle', x, y, r, fill?, stroke?, width?, opacity? }
 *   { kind: 'text', x, y, key | text, size, fill, weight?, anchor? }        `key` is an i18n key; `anchor` 'middle' or 'end'
 * `moving` marks a dashed track a ship flies along: on the page its dashes run the way the ship
 * goes (hud.css); in a headset it stands still.
 *
 * Angles are in degrees, clockwise on the picture from "to the right" (y grows downwards).
 */

/** Width and height of every picture, in its own units. */
export const FIGURE_SIZE = Object.freeze([440, 168]);

const YOU = '#59d0ff';
const HOSTILE = '#ff4b6e';
const BEAM = '#ffb648';
const GOOD = '#7dffa8';
const INK = '#06131f';

/** Half the angle of the beams' ring as the picture shows it (the weapon's is 26 degrees). */
const RING_HALF_ANGLE = 24;

const round = (value) => Math.round(value * 10) / 10;
const radians = (degrees) => (degrees * Math.PI) / 180;
/** The point `distance` from (x, y) in direction `heading`. */
const along = (x, y, heading, distance) => [round(x + Math.cos(radians(heading)) * distance), round(y + Math.sin(radians(heading)) * distance)];

/** A ship seen from above: a dart with its nose at `heading`. */
function ship(x, y, heading, color, { size = 12, opacity = 1 } = {}) {
    const nose = along(x, y, heading, size);
    const left = along(x, y, heading - 145, size * 0.95);
    const notch = along(x, y, heading + 180, size * 0.35);
    const right = along(x, y, heading + 145, size * 0.95);
    return { kind: 'path', d: `M${nose} L${left} L${notch} L${right} Z`, fill: color, stroke: '#ffffff', width: 0.9, opacity };
}

/** The beams' ring as seen from above: the wedge ahead of the nose that they can fire into. */
function ring(x, y, heading, length) {
    const from = along(x, y, heading - RING_HALF_ANGLE, length);
    const to = along(x, y, heading + RING_HALF_ANGLE, length);
    return { kind: 'path', d: `M${round(x)} ${round(y)} L${from} A${length} ${length} 0 0 1 ${to} Z`, fill: 'rgba(89, 208, 255, 0.16)', stroke: 'rgba(89, 208, 255, 0.7)', width: 0.8, dash: [3, 2.5] };
}

/** A small arrowhead on a track, pointing the way the ship goes. */
function arrowhead(x, y, heading, color) {
    const tip = along(x, y, heading, 5);
    const left = along(x, y, heading - 140, 5);
    const right = along(x, y, heading + 140, 5);
    return { kind: 'path', d: `M${tip} L${left} L${right} Z`, fill: color };
}

/** A track a ship flies along: dashes that run its way on the page. */
const track = (d, color) => ({ kind: 'path', d, stroke: color, width: 1.4, dash: [5, 4], opacity: 0.85, moving: true });

/** The numbered step of a picture, as the card's words count them: a filled disc with its number. */
function step(x, y, number) {
    return [
        { kind: 'circle', x, y, r: 8.5, fill: GOOD, stroke: INK, width: 1 },
        { kind: 'text', x, y: y + 4.2, text: String(number), size: 12, weight: 800, fill: INK, anchor: 'middle' },
    ];
}

/** One half of a before-and-after picture: its frame and its heading. */
function panel(x, color, titleKey) {
    const [right, bottom] = [x + 212, FIGURE_SIZE[1] - 0.5];
    return [
        { kind: 'path', d: `M${x + 6} 0.5 H${right - 6} A6 6 0 0 1 ${right} 6.5 V${bottom - 6} A6 6 0 0 1 ${right - 6} ${bottom} H${x + 6} A6 6 0 0 1 ${x} ${bottom - 6} V6.5 A6 6 0 0 1 ${x + 6} 0.5 Z`, fill: 'rgba(255, 255, 255, 0.035)', stroke: color, width: 1, opacity: 0.75 },
        { kind: 'text', x: x + 10, y: 19, key: titleKey, size: 13, weight: 700, fill: color },
    ];
}

const label = (x, y, key, color, anchor = 'middle') => ({ kind: 'text', x, y, key, size: 11.5, weight: 700, fill: color, anchor });

/**
 * The `pursuit` tip. Left, what the pilot has been doing: going round with the enemy, which
 * stays outside the ring however long they turn. Right, what to do instead: (1) fly straight to
 * open the range, (2) turn hard, (3) the enemy is dead ahead, in the ring, under fire.
 */
function pursuitFigure() {
    // Left: both ships on one circle, the same way round, the enemy never ahead of the nose.
    const [cx, cy, r] = [104, 86, 42];
    const onCircle = (angle) => along(cx, cy, angle, r);
    const [youX, youY] = onCircle(150);
    const [foeX, foeY] = onCircle(300);
    const circling = [
        ...panel(0, HOSTILE, 'tutorial.pursuit.figure.bad'),
        track(`M${onCircle(168)} A${r} ${r} 0 0 1 ${onCircle(282)}`, YOU),
        track(`M${onCircle(318)} A${r} ${r} 0 0 1 ${onCircle(132)}`, HOSTILE),
        arrowhead(...onCircle(228), 318, YOU),
        arrowhead(...onCircle(45), 135, HOSTILE),
        ring(youX, youY, 240, 46),
        { ...label(34, 56, 'tutorial.pursuit.figure.ring', 'rgba(89, 208, 255, 0.9)'), size: 10.5, weight: 600 },
        ship(foeX, foeY, 30, HOSTILE),
        ship(youX, youY, 240, YOU),
        label(youX - 2, youY + 25, 'tutorial.pursuit.figure.you', YOU),
        label(foeX + 22, foeY - 10, 'tutorial.pursuit.figure.hostile', HOSTILE),
        { ...label(106, 158, 'tutorial.pursuit.figure.badNote', 'rgba(230, 243, 255, 0.85)'), size: 11, weight: 600 },
    ];

    // Right: out along the bottom, round at the far end, and back with the enemy in the ring.
    const [startX, runY, turnX, backY] = [248, 140, 392, 92];
    const turn = (runY - backY) / 2;
    const [endX, foeEndX] = [382, 306];
    const breaking = [
        ...panel(228, GOOD, 'tutorial.pursuit.figure.good'),
        ship(startX, runY, 0, YOU, { opacity: 0.4 }),
        track(`M${startX + 14} ${runY} H${turnX} A${turn} ${turn} 0 0 0 ${turnX} ${backY}`, YOU),
        arrowhead(354, runY, 0, YOU),
        track(`M246 60 Q258 ${backY} ${foeEndX - 14} ${backY}`, HOSTILE),
        ring(endX, backY, 180, 86),
        // The beams, on the enemy, and where they land.
        { kind: 'path', d: `M${endX - 13} ${backY} H${foeEndX + 12}`, stroke: BEAM, width: 2.6, opacity: 0.95 },
        { kind: 'circle', x: foeEndX + 11, y: backY, r: 5.5, fill: 'rgba(255, 182, 72, 0.55)' },
        ship(foeEndX, backY, 0, HOSTILE),
        ship(endX, backY, 180, YOU),
        ...step(314, runY, 1),
        ...step(turnX + turn + 1, (runY + backY) / 2, 2),
        ...step(346, backY - 17, 3),
        label(endX + 8, backY - 16, 'tutorial.pursuit.figure.you', YOU),
        label(foeEndX - 16, backY + 22, 'tutorial.pursuit.figure.hostile', HOSTILE, 'end'),
    ];
    return [...circling, ...breaking];
}

/** Every picture, by the name a tip gives as its `figure`. */
export const TIP_FIGURES = Object.freeze({
    pursuit: Object.freeze(pursuitFigure()),
});
