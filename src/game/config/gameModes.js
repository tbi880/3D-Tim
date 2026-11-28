/**
 * The multiplayer modes a pilot chooses between, by id - the id a room is opened with, a
 * quick match is asked for by and a match is recorded under. What each of them plays is
 * modes/index.js; this is only their names, light enough for the settings and the menus.
 */
export const GAME_MODE = Object.freeze({
    /** The evacuation: the sun is falling into a black hole, and the last side through the gate has won (it is a battle royale). */
    EVACUATION: 'battleRoyale',
    /** Conquest: the sun holds; a station that is held mines ore for its side, and after a quarter of an hour the side that has mined the most has won. */
    CONQUEST: 'conquest',
});

export const DEFAULT_GAME_MODE = GAME_MODE.EVACUATION;

/** The modes in the order they are offered. */
export const GAME_MODE_ORDER = Object.freeze([GAME_MODE.EVACUATION, GAME_MODE.CONQUEST]);

/** A mode's id if this build knows it, else the default mode's. */
export const knownGameMode = (id) => (GAME_MODE_ORDER.includes(id) ? id : DEFAULT_GAME_MODE);

/** The mode after `id` in the order they are offered (a menu row that steps through them). */
export const nextGameMode = (id) => GAME_MODE_ORDER[(GAME_MODE_ORDER.indexOf(knownGameMode(id)) + 1) % GAME_MODE_ORDER.length];

/**
 * The texts of each mode (i18n keys): its name, a line on what it is, its rules in a paragraph
 * (the lobby's), and what each pace a room can be set to does to it (`paceHint`, by pace:
 * config/battleRoyale.js `paces`).
 */
const GAME_MODE_TEXT = Object.freeze({
    [GAME_MODE.EVACUATION]: Object.freeze({
        name: 'mp.mode.battleRoyale', hint: 'mp.mode.battleRoyale.hint', rules: 'mp.lan.rules',
        paceHint: Object.freeze({ standard: 'mp.lan.paceHint.standard', quick: 'mp.lan.paceHint.quick' }),
    }),
    [GAME_MODE.CONQUEST]: Object.freeze({
        name: 'mp.mode.conquest', hint: 'mp.mode.conquest.hint', rules: 'mp.conquest.rules',
        paceHint: Object.freeze({ standard: 'mp.conquest.paceHint.standard', quick: 'mp.conquest.paceHint.quick' }),
    }),
});

/** The texts of mode `id` (of the default mode, for one this build does not know). */
export const gameModeText = (id) => GAME_MODE_TEXT[knownGameMode(id)];
