import { GEAR_STATE, gearStateText } from '../modes/battleRoyale/battleRoyaleState.js';
import { abilityStateText } from '../ui/abilityText.js';
import { roundRect, wrapText } from './canvasPanel.js';

/**
 * The headset's instrument panel (xr/VRHud.jsx), the part under the ship's own gauges: the
 * ship's ability, large enough to be read with a glance down - and, in a match, what the pilot
 * carries, a chip a piece in up to two rows. Both are always there, so neither needs a menu opened. Drawn in the
 * panel's own pixels.
 */

/** The colour of an ability's state: ready, running (or a warhead waiting for the button), recharging. */
const ABILITY_TONES = Object.freeze({ ready: '#7dffa8', active: '#ffb648', armed: '#ffb648', cooldown: '#dcecff' });
const PLAIN = 'rgba(190, 225, 255, 0.85)';
const DIM = 'rgba(200, 215, 230, 0.6)';

/** How tall the ability's box is. */
export const ABILITY_BLOCK_HEIGHT = 64;

/**
 * The ship's ability in a box of its own: its name, in large what it is doing (ready / the
 * seconds its effect has left / the seconds until it is back), and a bar - time left while it
 * runs, the recharge after. A passive one: its name, and that it is one. Nothing for a ship with neither.
 * @param {object} hud the HUD's ship state (`ability`, `passive`)
 * @param {{ x: number, y: number, width: number, font: string }} place the box's top left corner and width
 */
export function drawAbilityBlock(ctx, hud, t, { x, y, width, font }) {
    const { ability } = hud;
    if (!ability && !hud.passive) return;
    const tone = ability ? ABILITY_TONES[ability.state] : DIM;
    const ready = ability?.state === 'ready';
    const inner = width - 24;

    roundRect(ctx, x, y, width, ABILITY_BLOCK_HEIGHT, 10);
    ctx.fillStyle = ready ? 'rgba(125, 255, 168, 0.14)' : 'rgba(120, 190, 255, 0.07)';
    ctx.fill();
    ctx.globalAlpha = ability ? (ready ? 0.95 : 0.6) : 0.35;
    ctx.strokeStyle = tone;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.textBaseline = 'alphabetic';
    const state = ability ? abilityStateText(t, ability) : t('hud.ability.passive');
    ctx.textAlign = 'right';
    ctx.font = ability ? `800 31px ${font}` : `600 20px ${font}`;
    ctx.fillStyle = tone;
    const baseline = ability ? y + 33 : y + ABILITY_BLOCK_HEIGHT / 2 + 7;
    ctx.fillText(state, x + width - 12, baseline);
    const stateWidth = ctx.measureText(state).width;

    ctx.textAlign = 'left';
    ctx.font = `600 20px ${font}`;
    ctx.fillStyle = ability ? '#e8f6ff' : PLAIN;
    ctx.fillText(wrapText(ctx, t(`ability.${ability?.id ?? hud.passive}.name`), inner - stateWidth - 14)[0] ?? '', x + 12, ability ? y + 30 : baseline);
    if (!ability) return;

    const charge = Math.max(0, Math.min(1, ability.charge));
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(x + 12, y + 42, inner, 12);
    ctx.fillStyle = ability.state === 'cooldown' ? 'rgba(190, 225, 255, 0.55)' : tone;
    ctx.fillRect(x + 12, y + 42, inner * charge, 12);
}

/** How tall a chip of the gear rows is, and how far apart the rows' tops are. */
export const GEAR_CHIP_HEIGHT = 30;
export const GEAR_ROW_PITCH = 36;
const CHIP_GAP = 7;
const CHIP_PADDING = 8;

/** Which chips go first when the rows are short of room: what is on, what is about to be, what waits its turn, what is gone. */
const GEAR_RANK = Object.freeze([GEAR_STATE.ACTIVE, GEAR_STATE.WAITING, GEAR_STATE.FITTED, GEAR_STATE.READY, GEAR_STATE.SPENT]);

const CHIP_LOOKS = Object.freeze({
    [GEAR_STATE.ACTIVE]: { fill: 'rgba(125, 255, 168, 0.2)', stroke: '#7dffa8', text: '#7dffa8' },
    [GEAR_STATE.WAITING]: { fill: 'rgba(255, 182, 72, 0.1)', stroke: 'rgba(255, 182, 72, 0.75)', text: '#ffb648' },
    [GEAR_STATE.READY]: { fill: 'rgba(89, 208, 255, 0.1)', stroke: 'rgba(89, 208, 255, 0.6)', text: '#d7eeff' },
    [GEAR_STATE.SPENT]: { fill: 'rgba(0, 0, 0, 0)', stroke: 'rgba(190, 225, 255, 0.28)', text: 'rgba(200, 215, 230, 0.6)' },
    // The spoils of a plundered station, in the pirates' colour: at work for as long as the ship lasts.
    [GEAR_STATE.FITTED]: { fill: 'rgba(255, 174, 66, 0.16)', stroke: '#ffae42', text: '#ffd28a' },
});

/** What a chip says: the piece's short name, how many are left when more than one, and what it is doing (a piece that is gone is struck out instead). */
export function gearChipText(t, entry) {
    const state = entry.state === GEAR_STATE.SPENT ? '' : gearStateText(t, entry);
    return [t(`mp.equipment.${entry.item}.short`), entry.count > 1 ? `×${entry.count}` : '', state].filter(Boolean).join(' ');
}

/**
 * The chips laid out in rows `widths` wide (one width a row), most telling first (GEAR_RANK;
 * within a rank the usual order): a chip that does not fit a row starts the next, and one that
 * fits none is left out. `measure(text)` gives a text's width.
 * @returns {{ entry: object, text: string, width: number, row: number, left: number }[]} `left` from the row's start
 */
export function fitGearChips(loadout, t, widths, measure) {
    const ranked = [...loadout].sort((a, b) => GEAR_RANK.indexOf(a.state) - GEAR_RANK.indexOf(b.state));
    const chips = [];
    let row = 0;
    let used = 0;
    for (const entry of ranked) {
        const text = gearChipText(t, entry);
        const width = Math.ceil(measure(text)) + 2 * CHIP_PADDING;
        const fits = () => used + (used > 0 ? CHIP_GAP : 0) + width <= widths[row];
        // A chip too wide for what is left of a row starts the next one.
        while (row < widths.length - 1 && !fits()) {
            row += 1;
            used = 0;
        }
        if (!fits()) continue;
        const left = used + (used > 0 ? CHIP_GAP : 0);
        chips.push({ entry, text, width, row, left });
        used = left + width;
    }
    return chips;
}

/**
 * What the pilot carries (`loadout`: describeLoadout), as chips in rows: lit, with its
 * seconds, while a piece is on; amber while memory metal counts down; struck out once a piece
 * is used up and none is left. With nothing to show: that they carry nothing.
 * @param {{ x: number, y: number, widths: number[], font: string }} place the first row's top left corner and the room each row has
 */
export function drawGearRows(ctx, loadout, t, { x, y, widths, font }) {
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    if (loadout.length === 0) {
        ctx.font = `600 16px ${font}`;
        ctx.fillStyle = 'rgba(160, 215, 255, 0.5)';
        ctx.fillText(`${t('mp.hud.equipment')} · ${t('mp.loadout.none')}`, x, y + 21);
        return;
    }
    ctx.font = `600 16px ${font}`;
    for (const chip of fitGearChips(loadout, t, widths, (text) => ctx.measureText(text).width)) {
        const look = CHIP_LOOKS[chip.entry.state];
        const left = x + chip.left;
        const top = y + chip.row * GEAR_ROW_PITCH;
        roundRect(ctx, left, top, chip.width, GEAR_CHIP_HEIGHT, 6);
        ctx.fillStyle = look.fill;
        ctx.fill();
        ctx.strokeStyle = look.stroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = look.text;
        ctx.fillText(chip.text, left + CHIP_PADDING, top + 21);
        if (chip.entry.state === GEAR_STATE.SPENT) {
            ctx.beginPath();
            ctx.moveTo(left + 5, top + GEAR_CHIP_HEIGHT / 2 + 0.5);
            ctx.lineTo(left + chip.width - 5, top + GEAR_CHIP_HEIGHT / 2 + 0.5);
            ctx.strokeStyle = 'rgba(255, 130, 140, 0.75)';
            ctx.stroke();
        }
    }
}
