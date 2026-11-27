import { BATTLE_ROYALE } from './battleRoyale.js';

/**
 * Tuning for conquest, the second multiplayer mode: the same star system, the same three
 * sides, stations taken by docking as in the evacuation (config/battleRoyale.js: everything
 * not said here is that mode's) - but the sun holds. No planet falls in, nobody is ever out
 * of the match, and it lasts a fixed time: when the clock runs out the side that holds the
 * most planets has won. The rules that play this table are modes/conquest/.
 *
 * Times are seconds.
 */
export const CONQUEST = Object.freeze({
    /** How long a match is fought, from the moment the ships enter the system (a room's pace scales it, as it does the evacuation's waits). */
    seconds: 15 * 60,
    /** Seconds left at which every pilot is told how long is left. */
    warnings: Object.freeze([600, 300, 60, 10]),
    /** From this many seconds left the clock on a HUD reads as urgent, and a training match says what to do about it. */
    closing: 180,
    /**
     * Coming back after being shot down. The wait grows as in the evacuation, but more slowly
     * and only up to `maxWait`: a match that always lasts a quarter of an hour must not leave a
     * pilot looking at a clock for a tenth of it. A pilot whose side holds no station at all
     * is not stranded either: when their wait is over they jump back into the system at the
     * planet their side entered it at, as any ship arrives (`BATTLE_ROYALE.jump.arrival`).
     */
    respawn: Object.freeze({ wait: 10, waitStep: 5, maxWait: 30 }),
    /**
     * Where the computer-flown units go (modes/battleRoyale/strategy.js), in place of the same
     * entries of `BATTLE_ROYALE.strategy`: there is no collapse to keep ahead of and no gate to
     * make for, so every station is worth the same wherever it lies, none is too far out to go
     * for, and a side's last pilot in the air has no reason to hide - nobody is ever out.
     */
    strategy: Object.freeze({
        ...BATTLE_ROYALE.strategy,
        priority: Object.freeze({ ...BATTLE_ROYALE.strategy.priority, takePerOrbit: 0, guardPerOrbit: 0, gate: 0 }),
        maxAhead: Infinity,
        gateGuards: 1,
        lieLow: false,
    }),
    /**
     * What happens to the whole system during a match (`BATTLE_ROYALE.events`): in a quarter of
     * an hour there is time for both a solar flare and a supply pod, a few minutes apart - and
     * a pod never brings the shield against a black hole's pull, which nobody here has a use for
     * (nor does the quartermaster offer it: modes/battleRoyale/equipment.js `equipmentOffered`).
     */
    events: Object.freeze({
        ...BATTLE_ROYALE.events,
        count: 2,
        drop: Object.freeze({ ...BATTLE_ROYALE.events.drop, cargo: Object.freeze(BATTLE_ROYALE.events.drop.cargo.filter((item) => item !== 'gravityShield')) }),
    }),
    /**
     * The story before a match (modes/battleRoyale/introShow.js): one act of the evacuation's
     * four - the flight across the system, past every planet and the station at each, which is
     * worth taking - with words of its own (two lines: what this is, then what to do) and no
     * black hole in its sky. `lines`, `goalFrom` and `sides` as in `BATTLE_ROYALE.intro`.
     */
    intro: Object.freeze({
        ...BATTLE_ROYALE.intro,
        acts: Object.freeze(['road']),
        seconds: BATTLE_ROYALE.intro.road.seconds,
        lines: Object.freeze([0, 3.2]),
        goalFrom: 1,
        sides: 0,
        road: Object.freeze({ ...BATTLE_ROYALE.intro.road, hole: Object.freeze({ ...BATTLE_ROYALE.intro.road.hole, size: 0 }) }),
    }),
});
