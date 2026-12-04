import { PLAYER_FACTIONS } from '../../config/battleRoyale.js';
import { CONQUEST } from '../../config/conquest.js';
import { GAME_MODE } from '../../config/gameModes.js';
import { BattleRoyaleMode } from '../battleRoyale/BattleRoyaleMode.js';
import { BR_EVENT } from '../battleRoyale/battleRoyaleProtocol.js';
import { ConquestClock } from './ConquestClock.js';
import { PROTECTED_SIDES, ProtectionDirector, sideBehind } from './protection.js';

/** The id of this mode (modes/index.js GAME_MODES): what its rooms and its match states carry. */
export const CONQUEST_MODE = GAME_MODE.CONQUEST;

const noPlanets = () => Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, 0]));
/** The protection's random numbers are a run of their own (the match's seed, turned): drawing them changes nothing else. */
const PROTECTION_SEED = 0x9a07ec7d;

/**
 * The ore a side has mined that has held stations for `held` seconds, all told (two stations
 * for a minute: 120): `CONQUEST.ore.amount` for every whole `CONQUEST.ore.seconds` of it.
 * @param {number} held
 */
export function oreMined(held) {
    const { seconds, amount } = CONQUEST.ore;
    // (A hair's breadth short of a whole one after many small steps is a whole one.)
    return Math.floor(Math.max(0, held) / seconds + 1e-6) * amount;
}

/**
 * How a conquest match is settled: the side that has mined the most ore; between sides that
 * have mined as much, the one that holds more stations as the clock runs out; and if that is
 * the same too - in practice only when nobody ever took one - nobody.
 * @param {Record<string, number>} ore what each side has mined (`oreMined`), by side
 * @param {Record<string, number>} tally stations held now, by side
 * @returns {string | null} the winning side
 */
export function conquestWinner(ore, tally) {
    let best = null;
    let tied = false;
    for (const faction of PLAYER_FACTIONS) {
        const entry = { faction, ore: ore[faction] ?? 0, planets: tally[faction] ?? 0 };
        const order = best ? entry.ore - best.ore || entry.planets - best.planets : 1;
        if (order > 0) {
            best = entry;
            tied = false;
        } else if (order === 0) {
            tied = true;
        }
    }
    return best && !tied ? best.faction : null;
}

/**
 * The rules of conquest (the "rules" half of a game mode, see modes/index.js): the
 * evacuation's star system, sides, stations, garrisons, equipment, events and computer-flown
 * players (BattleRoyaleMode - everything not said here is that mode's), fought for a fixed
 * time over who holds what.
 *
 *   - The sun holds: no planet falls in, ever (ConquestClock).
 *   - A station is held as in the evacuation - by docking at it - and lost the same way. While
 *     a side holds it, it mines its planet for that side: CONQUEST.ore, so much every ten
 *     seconds for every station held (`oreMined`).
 *   - A match lasts CONQUEST.seconds from the moment the ships enter the system. When they are
 *     up, the side that has mined the most ore has won (`conquestWinner`).
 *   - Nobody is out of the match before that: a side whose pilots are all down goes on, and a
 *     pilot whose side holds no station jumps back into the system where it entered it.
 *   - How it stands is no secret: every pilot is told who holds which planet, what each side
 *     has mined, and of every planet that changes hands. (What ships are where is still for a
 *     side's own eyes.)
 *   - Twice in a match the side that is behind is protected for a minute: taking a station pays
 *     its pilots double (CONQUEST.protection, protection.js). Never the pirates.
 */
export class ConquestMode extends BattleRoyaleMode {
    constructor(info) {
        super(info);
        /** Seconds each side has held stations so far, summed over its stations: what its ore is counted from (`oreMined`). */
        this.held = noPlanets();
        /** The warnings of how long is left that are still to come (CONQUEST.warnings, as seconds of this match), soonest first. */
        this.warnings = CONQUEST.warnings.map((seconds) => seconds * this.pace.timeScale).sort((a, b) => b - a);
        /** When the side that is behind is protected, and which side that is (protection.js) - with random numbers of its own. */
        this.protection = new ProtectionDirector({
            timing: CONQUEST.protection, timeScale: this.pace.timeScale, seed: (info.seed ^ PROTECTION_SEED) >>> 0, enabled: info.settings.events !== 'none',
        });
    }

    get modeId() {
        return CONQUEST_MODE;
    }

    get strategyTuning() {
        return CONQUEST.strategy;
    }

    get botBase() {
        return CONQUEST.bots;
    }

    get introSeconds() {
        return CONQUEST.intro.seconds;
    }

    get eventTiming() {
        return CONQUEST.events;
    }

    createClock() {
        return new ConquestClock({ seconds: CONQUEST.seconds, timeScale: this.pace.timeScale });
    }

    resumeClock(data) {
        return ConquestClock.resume(data);
    }

    // ---- Every frame -------------------------------------------------------------------------

    update(dt) {
        const playing = !this.result && this.introLeft <= 0;
        super.update(dt);
        if (!playing || this.result) return;
        for (const place of this.places.values()) {
            if (place.owner) this.held[place.owner] += dt;
        }
        this.warnOfTime();
        this.updateProtection();
    }

    /** Tells everybody how long is left, at each of the moments worth it (a match that starts with less left than one of them skips it). */
    warnOfTime() {
        const { left } = this.clock;
        let due = null;
        while (this.warnings.length > 0 && left <= this.warnings[0]) due = this.warnings.shift();
        // (Taken over from another device late in a match: only the warning that is due now, not all it missed.)
        if (due !== null && left > 0) this.tellAll(BR_EVENT.TIME_LEFT, { seconds: Math.round(left) });
    }

    // ---- Protection for the side that is behind (protection.js) --------------------------------

    /**
     * The side to protect right now, or null when nobody is behind: of the Federation and the
     * Umbra - those of them with a pilot in the match - the one that has mined less ore. Level,
     * it is nobody; but a training match is there to show it, so there it is the trainee's side
     * (or, for a trainee who flies with the pirates, the side that has held stations for less).
     */
    sideToProtect() {
        const flown = new Set([...this.contestants.values()].filter((contestant) => !contestant.pilot.gone).map((contestant) => contestant.faction));
        const sides = PROTECTED_SIDES.filter((faction) => flown.has(faction));
        const behind = sideBehind(this.ore(), sides);
        if (behind || !this.training || sides.length < 2) return behind;
        if (sides.includes(this.training)) return this.training;
        return sides.reduce((least, faction) => (this.held[faction] < this.held[least] ? faction : least));
    }

    /** Moves the protection's timetable on, and tells everybody of each turn of it. */
    updateProtection() {
        const news = this.protection.update(this.clock.time, () => this.sideToProtect());
        for (const { name, data } of news) this.tellAll(name, data);
        if (news.length > 0) this.server.publishState();
    }

    /** Taking a station pays the pilots of the side that is protected `CONQUEST.protection.reward` times the usual. */
    captureShare(faction) {
        return this.protection.shareOf(faction);
    }

    // ---- Who holds what ----------------------------------------------------------------------

    /** What each side has mined so far (`oreMined`): the score. */
    ore() {
        return Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, oreMined(this.held[faction])]));
    }

    /**
     * How a side stands, for its war council (strategy.js `takeStock`): the ore it has mined and
     * what its stations will yield in the next `stance.horizon` seconds, on top of `stance.base`
     * - so that the first units of ore do not make anybody the leader. Everybody is told the
     * score, so every side's is the true one.
     */
    standing(faction, stations, tuning = this.strategyTuning) {
        const { horizon = 0, base = 0 } = tuning.stance ?? {};
        return base + oreMined(this.held[faction] + this.tally()[faction] * horizon);
    }

    /** Who holds which station is the score: every side knows it of every planet. */
    get ownersKnown() {
        return true;
    }

    /** Planets each side holds now: what it mines every `CONQUEST.ore.seconds` is as many times `CONQUEST.ore.amount`. */
    tally() {
        const tally = noPlanets();
        for (const place of this.places.values()) {
            if (place.owner) tally[place.owner] += 1;
        }
        return tally;
    }

    /** A planet changes hands: here the whole system hears of it, since that is the score. */
    capture(place, faction, options) {
        const former = place.owner;
        super.capture(place, faction, options);
        for (const contestant of this.contestants.values()) {
            // (Whoever is there was told it was taken, and the side that lost it that it was lost.)
            if (contestant.pilot.gone || contestant.pilot.zone === place.zone || contestant.faction === former) continue;
            this.tellMode(contestant.pilot, BR_EVENT.PLANET_TAKEN, { planet: place.planet.id, faction, former });
        }
    }

    // ---- Coming back -------------------------------------------------------------------------

    respawnWait(respawns) {
        const { wait, waitStep, maxWait } = CONQUEST.respawn;
        return Math.min(maxWait, wait + waitStep * respawns);
    }

    /**
     * Where a pilot who is down jumps back into the system when their side holds no station
     * at all: the planet it entered the system at. Null while it holds one - then they come
     * back there, or wait until nobody is taking it (as in the evacuation).
     */
    reentryPlace(contestant) {
        return this.holdsStation(contestant.faction) ? null : contestant.start;
    }

    updateRespawn(contestant) {
        if (contestant.alive || contestant.pilot.gone || contestant.respawnAt === null) return;
        const place = this.reentryPlace(contestant);
        if (!place) {
            super.updateRespawn(contestant);
            return;
        }
        contestant.chooseUntil = null;
        if (this.server.time < contestant.respawnAt) return;
        contestant.respawns += 1;
        // Out of warp, as any ship arrives: somewhere nobody is waiting for it.
        this.launch(contestant, place);
        contestant.jumpReadyAt = this.server.time + this.respawnJumpCooldown;
        this.tellMode(contestant.pilot, BR_EVENT.REENTERED, { planet: place.planet.id });
        this.server.publishState();
    }

    describeRespawn(you) {
        const respawn = super.describeRespawn(you);
        return respawn && { ...respawn, reentry: this.reentryPlace(you)?.planet.id ?? null };
    }

    // ---- Winning -----------------------------------------------------------------------------

    /** Nobody is out of a conquest match: a side with every pilot down comes back, and keeps what it holds. */
    checkEliminations() {}

    checkVictory() {
        if (this.result || this.clock.left > 0) return;
        this.finish(conquestWinner(this.ore(), this.tally()));
    }

    // ---- Handing the match on ----------------------------------------------------------------

    saveState() {
        return { ...super.saveState(), held: { ...this.held }, protection: this.protection.save() };
    }

    restoreState(server, checkpoint) {
        const held = checkpoint.mode?.held;
        for (const faction of PLAYER_FACTIONS) this.held[faction] = Number.isFinite(held?.[faction]) ? Math.max(0, held[faction]) : 0;
        super.restoreState(server, checkpoint);
        // The warnings this match has had are not given again.
        this.warnings = this.warnings.filter((seconds) => seconds < this.clock.left);
        this.protection.restore(checkpoint.mode?.protection, this.clock.time);
    }

    // ---- What each player is told ------------------------------------------------------------

    describeState(pilot) {
        const playing = this.introLeft <= 0;
        return {
            ...super.describeState(pilot),
            conquest: {
                seconds: Math.round(this.clock.endsAt),
                left: playing ? Math.ceil(this.clock.left) : Math.round(this.clock.endsAt),
                tally: this.tally(),
                ore: this.ore(),
                protection: playing ? this.protection.describe(this.clock.time) : null,
            },
        };
    }

    /** Who holds a planet is known to everybody (it is the score); what stands there still only to a side with eyes on it. */
    describePlace(place, you) {
        return { ...super.describePlace(place, you), owner: place.owner };
    }
}
