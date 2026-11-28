import { PLAYER_FACTIONS } from '../../config/battleRoyale.js';
import { createRng } from '../../core/math.js';
import { isPirate } from '../battleRoyale/allegiance.js';
import { BR_EVENT } from '../battleRoyale/battleRoyaleProtocol.js';

/**
 * Protection for the side that is behind in a conquest match (CONQUEST.protection): a couple
 * of times in a match, for a minute, taking a station pays that side's pilots double. This is
 * its timetable and its one rule - when it comes, for whom, and how far along it is. What it
 * does to a pilot's pay is the rules' (ConquestMode `captureShare`), and how it is shown the
 * presenter's and the HUDs'.
 *
 * The timetable is kept on the match's clock (seconds since the ships entered the system), on
 * the host's device alone; every device reads who is protected and for how long in the match
 * state (`conquest.protection`, battleRoyaleState.js), and hears of its start and its end as
 * mode events (BR_EVENT.PROTECTION_START, PROTECTION_END).
 *
 * It has random numbers of its own (from the match's seed), drawn once, before the match: the
 * rest of the match plays out the same with it as without, until somebody is paid double.
 */

/** The sides that can be protected: every side but the pirates. */
export const PROTECTED_SIDES = Object.freeze(PLAYER_FACTIONS.filter((faction) => !isPirate(faction)));

/**
 * The side that is behind: of `sides`, the one with the least to its name - null when two
 * of them have as little (nobody is behind), or when there is nobody to be behind (fewer than
 * two sides).
 * @param {Record<string, number>} tally how each side stands: the ore it has mined (ConquestMode `ore`), by side
 * @param {string[]} [sides] the sides compared (never the pirates: PROTECTED_SIDES)
 * @returns {string | null}
 */
export function sideBehind(tally, sides = PROTECTED_SIDES) {
    if (sides.length < 2) return null;
    let last = null;
    let tied = false;
    for (const faction of sides) {
        const count = tally[faction] ?? 0;
        if (last === null || count < last.count) {
            last = { faction, count };
            tied = false;
        } else if (count === last.count) {
            tied = true;
        }
    }
    return tied ? null : last.faction;
}

const finite = (value) => Number.isFinite(value);

/**
 * The timetable of a match's protection. `update` moves it on and says what has just turned;
 * `active` is the protection that is on - `{ faction, endsAt }` - else null. Times are seconds
 * on the match's clock.
 */
export class ProtectionDirector {
    /**
     * @param {object} params
     * @param {object} params.timing CONQUEST.protection
     * @param {number} [params.timeScale] multiplies the moments it comes at (a match's pace)
     * @param {number} [params.seed] for its own random numbers
     * @param {boolean} [params.enabled] false: it never comes
     */
    constructor({ timing, timeScale = 1, seed = 1, enabled = true }) {
        this.timing = timing;
        this.enabled = enabled;
        const rng = createRng(seed);
        /** The moments still to come at which a side may be protected, soonest first. */
        this.pending = enabled
            ? timing.windows.map(([from, to]) => (from + (to - from) * rng()) * timeScale).sort((a, b) => a - b)
            : [];
        this.active = null;
    }

    /** The side that is protected now, or null. */
    get faction() {
        return this.active?.faction ?? null;
    }

    /** How many times as much taking a station pays a pilot of `faction` right now. */
    shareOf(faction) {
        return this.active?.faction === faction ? this.timing.reward : 1;
    }

    /**
     * Moves the timetable on to `time`.
     * @param {number} time seconds on the match's clock
     * @param {() => string | null} chooseSide the side that is behind right now, or null when none is
     * @returns {{ name: string, data: object }[]} what has just turned, in order: BR_EVENT names with their data
     */
    update(time, chooseSide) {
        const news = [];
        if (this.active && time >= this.active.endsAt) {
            news.push({ name: BR_EVENT.PROTECTION_END, data: { faction: this.active.faction } });
            this.active = null;
        }
        while (this.pending.length > 0 && time >= this.pending[0]) {
            const at = this.pending.shift();
            const endsAt = at + this.timing.seconds;
            // (A clock that has leapt past the whole of one has missed it; and one never starts over another.)
            if (this.active || time >= endsAt) continue;
            const faction = chooseSide();
            // Level: nobody is behind, and nobody is told that nothing happened.
            if (!faction) continue;
            this.active = { faction, endsAt };
            news.push({ name: BR_EVENT.PROTECTION_START, data: { faction, seconds: Math.ceil(endsAt - time) } });
        }
        return news;
    }

    /** How it stands for the match state: `{ faction, left }` in whole seconds, or null (battleRoyaleState.js `conquest.protection`). */
    describe(time) {
        const { active } = this;
        return active ? { faction: active.faction, left: Math.max(0, Math.ceil(active.endsAt - time)) } : null;
    }

    /** The timetable as plain data, for another device to go on from (`restore`). */
    save() {
        return { pending: [...this.pending], active: this.active && { ...this.active } };
    }

    /**
     * Goes on from another device's timetable. What it says is checked as it is read: whatever
     * is missing or makes no sense is simply not there (a protection is lost, never invented).
     * @param {object} data from `save`
     * @param {number} time seconds on the match's clock, now
     */
    restore(data, time) {
        const most = this.enabled ? this.timing.windows.length : 0;
        this.pending = (Array.isArray(data?.pending) ? data.pending : []).filter(finite).sort((a, b) => a - b).slice(0, most);
        const active = data?.active;
        // (One that is on already is on here too, without another word: every device has heard of it.)
        this.active = this.enabled && PROTECTED_SIDES.includes(active?.faction) && finite(active.endsAt)
            && active.endsAt > time && active.endsAt - time <= this.timing.seconds
            ? { faction: active.faction, endsAt: active.endsAt }
            : null;
    }
}
