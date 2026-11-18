import { MESSAGE_FEED, lineOpacity, shownLines } from '../state/MessageFeed.js';
import { FEED_ROLE, feedSegments } from '../ui/feedText.js';
import { voiceRows } from '../ui/voiceText.js';
import { roundRect, wrapText } from './canvasPanel.js';

/**
 * The message feed inside the headset (the flat page's is ui/MessageFeed.jsx): a match's news
 * - who shot whom down - as a short column in the upper right of the head-up text pane, some
 * 20 to 35 degrees right of the line of sight and 8 to 18 above it: read with a glance, and
 * over nothing the pilot flies by. It is narrow enough to stay right of the warnings that
 * come up in the middle of the pane at that height, and starts under the objective. Each line
 * holds for the seconds the feed keeps it and fades out at the end; with none there is nothing here.
 * What a player said (net/match/chat.js) is the one line that may be long: it runs on under
 * itself, to `SAID_ROWS` rows at most, and the lines after it stand lower.
 *
 * Drawn in the pane's logical pixels (640 x 480). A line that holds is the same picture frame
 * after frame, so the pane is uploaded again only while one comes in or fades.
 */

/** The column's right edge (the comrades' column is as far in from the left edge) and the top of its first line (px). */
export const FEED_RIGHT = 614;
export const FEED_TOP = 96;
/**
 * No line is wider than this - the pane's middle, where the warnings are, begins left of it.
 * One that would be is told a shorter way (`FITS`), and squeezed if the shortest is still too wide.
 */
export const FEED_MAX_WIDTH = 172;
/** The ways a line is told, the roomiest first: all of it, an arrow for the weapon, and the sides left to the colours. */
const FITS = Object.freeze([{}, { weapons: false }, { compact: true }]);
const ROW_HEIGHT = 17;
const ROW_GAP = 3;
/** What a player said: the rows it may take, and the height of each after the first (px). */
export const SAID_ROWS = 3;
const SAID_ROW_HEIGHT = 13;
const PADDING = 6;
const PIECE_GAP = 5;
/** Steps the fading is drawn in: fewer different pictures, fewer uploads. */
const OPACITY_STEPS = 8;

const TONES = Object.freeze({
    dawn: '#59d0ff',
    umbra: '#cf7dff',
    pirate: '#ffb648',
    muted: 'rgba(205, 225, 240, 0.72)',
    warn: '#ff9a5c',
    plain: 'rgba(238, 246, 255, 0.96)',
});
/** A line's strip: [fill, edge] - plain, the player's own kill, the player's own end. */
const STRIPS = Object.freeze({
    plain: ['rgba(4, 12, 22, 0.5)', 'rgba(140, 190, 230, 0.4)'],
    speaker: ['rgba(4, 12, 22, 0.62)', 'rgba(225, 240, 255, 0.75)'],
    killer: ['rgba(58, 40, 4, 0.72)', '#ffb648'],
    victim: ['rgba(60, 6, 18, 0.72)', '#ff4b6e'],
});

const fontOf = (role, family) => (role === FEED_ROLE.NAME ? `700 11px ${family}` : role === FEED_ROLE.TAG ? `600 9px ${family}` : `500 10px ${family}`);
const INNER_WIDTH = FEED_MAX_WIDTH - 2 * PADDING;
/** A tag is boxed: this much room either side of its text. */
const TAG_INSET = 3;

/** The pieces of a line with the width each takes, and the width of them all together. */
function measure(ctx, pieces, family) {
    let width = 0;
    const measured = pieces.map((piece, index) => {
        ctx.font = fontOf(piece.role, family);
        const own = ctx.measureText(piece.text).width + (piece.role === FEED_ROLE.TAG ? 2 * TAG_INSET : 0);
        width += own + (index > 0 ? PIECE_GAP : 0);
        return { ...piece, width: own };
    });
    return { pieces: measured, width };
}

/**
 * A line laid out for the column: `rows` of measured pieces (one row, but for what a player
 * said), the width of the widest and how much it is squeezed to fit.
 *
 * A line with nothing long in it is told the roomiest way that fits (`FITS`), on one row. What
 * a player said keeps its channel and its speaker on the first row, short, and the words run
 * on from there: the rest of the first row, then whole rows under it - cut with an ellipsis
 * after `SAID_ROWS`.
 */
function layOut(ctx, t, line, family) {
    const short = feedSegments(t, line, { compact: true });
    const said = short.find((piece) => piece.role === FEED_ROLE.SAID);
    if (!said) {
        let layout = null;
        for (const fit of FITS) {
            layout = measure(ctx, feedSegments(t, line, fit), family);
            if (layout.width <= INNER_WIDTH) break;
        }
        return { rows: [layout.pieces], width: layout.width, squeeze: Math.min(1, INNER_WIDTH / layout.width) };
    }
    const lead = measure(ctx, short.filter((piece) => piece !== said), family);
    ctx.font = fontOf(FEED_ROLE.SAID, family);
    // (A speaker's name is cut short by feedText: the lead always leaves the words some room.)
    const firstWidth = Math.max(40, INNER_WIDTH - lead.width - PIECE_GAP);
    let [first = ''] = wrapText(ctx, said.text, firstWidth);
    // A word that does not fit beside the speaker is not cut in two for it: the words start on the next row.
    const after = said.text[first.length];
    if (after !== undefined && after !== ' ' && !/[\s\u2e80-\uffff]/.test(first)) first = '';
    const rest = said.text.slice(first.length).trimStart();
    const texts = [...(first ? [first] : []), ...(rest ? wrapText(ctx, rest, INNER_WIDTH) : [])];
    // (The speaker alone on the first row leaves one row fewer for the words.)
    const room = first ? SAID_ROWS : SAID_ROWS - 1;
    if (texts.length > room) {
        texts.length = room;
        let last = texts[room - 1];
        while (last.length > 1 && ctx.measureText(`${last}…`).width > INNER_WIDTH) last = last.slice(0, -1);
        texts[room - 1] = `${last.trimEnd()}…`;
    }
    const piece = (text) => ({ ...said, text, width: ctx.measureText(text).width });
    const rows = first ? texts.map((text, index) => (index === 0 ? [...lead.pieces, piece(text)] : [piece(text)])) : [lead.pieces, ...texts.map((text) => [piece(text)])];
    const widths = rows.map((row) => row.reduce((sum, each, index) => sum + each.width + (index > 0 ? PIECE_GAP : 0), 0));
    return { rows, width: Math.max(...widths), squeeze: 1 };
}

const heightOf = (layout) => ROW_HEIGHT + (layout.rows.length - 1) * SAID_ROW_HEIGHT;

/** Paints one laid-out line as a strip ending at `right`: its backing, the edge at its right, and its rows of pieces. */
function paintStrip(ctx, layout, right, top, [fill, edge], family) {
    const width = layout.width * layout.squeeze + 2 * PADDING;
    const height = heightOf(layout);
    roundRect(ctx, right - width, top, width, height, 3);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.fillStyle = edge;
    ctx.fillRect(right - 2, top, 2, height);

    layout.rows.forEach((pieces, row) => {
        ctx.save();
        ctx.translate(right - width + PADDING, top + ROW_HEIGHT / 2 + 0.5 + row * SAID_ROW_HEIGHT);
        ctx.scale(layout.squeeze, 1);
        let x = 0;
        for (const piece of pieces) {
            const color = TONES[piece.tone] ?? TONES.muted;
            ctx.font = fontOf(piece.role, family);
            if (piece.role === FEED_ROLE.TAG) {
                ctx.strokeStyle = color;
                ctx.lineWidth = 0.8;
                ctx.strokeRect(x + 0.5, -6, piece.width - 1, 12);
                ctx.fillStyle = color;
                ctx.fillText(piece.text, x + TAG_INSET, 0);
            } else {
                ctx.fillStyle = color;
                ctx.fillText(piece.text, x, 0);
            }
            x += piece.width + PIECE_GAP;
        }
        ctx.restore();
    });
}

/** Rows of the voice strip shown at most. */
export const VOICE_ROWS = 3;
/** What stands at the head of a row of the voice strip in the headset: plain marks, which every headset's font has. */
const VR_VOICE_MARKS = Object.freeze({ own: '●', other: '◆' });
/** The voice strip's rows, by whose they are: [fill, edge]. */
const VOICE_STRIPS = Object.freeze({
    live: ['rgba(6, 46, 28, 0.78)', '#9dffb0'],
    wait: STRIPS.plain,
    warn: ['rgba(46, 24, 6, 0.78)', '#ff9a5c'],
});

/**
 * Who is speaking aloud (ui/voiceText.js; the page's is ui/multiplayer/VoicePanel.jsx): a row
 * for the player while they are on the air - or why they are not - and one for each player
 * speaking to them, at the head of the feed's column. Returns the height it took (0 with
 * nobody speaking): the feed's lines start that much lower.
 * @param {CanvasRenderingContext2D} ctx the head-up text pane, in logical pixels
 * @param {object} voice the game store's `voice`
 * @param {(key: string, params?: object) => string} t
 * @param {object} [options] `players`, `side`, `muted` (as ui/voiceText.js `voiceRows`), `font`, `right`, `top`
 */
export function drawVoiceStrip(ctx, voice, t, { players = [], side = null, muted = [], font = 'sans-serif', right = FEED_RIGHT, top = FEED_TOP } = {}) {
    // (Three rows at most: with the feed under them the column must not grow down into the view ahead.)
    const rows = voiceRows(t, voice, { players, side, muted, compact: true, marks: VR_VOICE_MARKS }).slice(0, VOICE_ROWS);
    if (rows.length === 0) return 0;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 1;
    let y = top;
    for (const row of rows) {
        const measured = measure(ctx, row.pieces, font);
        const layout = { rows: [measured.pieces], width: measured.width, squeeze: Math.min(1, INNER_WIDTH / measured.width) };
        paintStrip(ctx, layout, right, y, VOICE_STRIPS[row.own] ?? STRIPS.plain, font);
        y += ROW_HEIGHT + ROW_GAP;
    }
    ctx.restore();
    return y - top;
}

/**
 * Draws the feed's lines (those there is room for), newest lowest, each ending at `right`.
 * @param {CanvasRenderingContext2D} ctx the head-up text pane, in logical pixels
 * @param {object[]} lines the feed's lines (the game store's `feed`)
 * @param {(key: string, params?: object) => string} t
 * @param {number} time the feed's clock (`session.feed.time`)
 * @param {object} [options]
 * @param {string} [options.font] the font family
 * @param {number} [options.right] @param {number} [options.top] where the column stands
 * @param {number} [options.rows] lines shown at most
 */
export function drawMessageFeed(ctx, lines, t, time, { font = 'sans-serif', right = FEED_RIGHT, top = FEED_TOP, rows = MESSAGE_FEED.rows.vr } = {}) {
    const shown = shownLines(lines, rows);
    if (shown.length === 0) return;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let y = top;
    for (const line of shown) {
        const layout = layOut(ctx, t, line, font);
        const height = heightOf(layout);
        const lineTop = y;
        // (A line that has faded to nothing still keeps its place: the ones under it do not jump.)
        y += height + ROW_GAP;
        const opacity = Math.ceil(lineOpacity(line, time) * OPACITY_STEPS) / OPACITY_STEPS;
        if (opacity <= 0) continue;
        ctx.globalAlpha = opacity;
        paintStrip(ctx, layout, right, lineTop, STRIPS[line.you] ?? STRIPS.plain, font);
    }
    ctx.restore();
}
