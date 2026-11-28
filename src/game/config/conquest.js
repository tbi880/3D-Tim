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
     * an hour there is time for two of them, a few minutes apart - whichever two chance draws of
     * a solar flare, a supply pod and a meteor shower - and
     * a pod never brings the shield against a black hole's pull, which nobody here has a use for
     * (nor does the quartermaster offer it: modes/battleRoyale/equipment.js `equipmentOffered`).
     */
    events: Object.freeze({
        ...BATTLE_ROYALE.events,
        count: 2,
        drop: Object.freeze({ ...BATTLE_ROYALE.events.drop, cargo: Object.freeze(BATTLE_ROYALE.events.drop.cargo.filter((item) => item !== 'gravityShield')) }),
    }),
    /**
     * Protection for the side that is behind (modes/conquest/protection.js): twice in a match
     * the host looks at how it stands and, for `seconds`, taking a station pays the pilots of
     * the side that holds fewer planets `reward` times what it pays otherwise
     * (`BATTLE_ROYALE.capture`: refit points, calls for reinforcements, choices of equipment and
     * score - not the count that settles the match: a planet is one planet, whoever takes it).
     *   windows   one entry for each time it comes: the stretch of the match ([from, to], seconds
     *             since the ships entered the system; a room's pace scales it) in which it starts,
     *             at a moment of chance. The second is over a minute before the clock runs out,
     *             so it always lasts its whole time.
     *   seconds   how long it lasts - whatever the room's pace: a station takes as long to take.
     * Which side: of the Federation and the Umbra, the one that holds fewer planets at that
     * moment - and it stays that side's until it is over, however the count turns meanwhile.
     * If they hold as many, nobody is protected that time. The pirates are never protected, and
     * what they hold is not looked at: a crew that lives off others' stations gets no help.
     * A room with no events (`events: 'none'`) has none of this either.
     */
    protection: Object.freeze({
        windows: Object.freeze([Object.freeze([5 * 60, 7 * 60]), Object.freeze([12 * 60, 14 * 60])]),
        seconds: 60,
        reward: 2,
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
