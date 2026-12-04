import { BATTLE_ROYALE } from './battleRoyale.js';

/**
 * Tuning for conquest, the second multiplayer mode: the same star system, the same three
 * sides, stations taken by docking as in the evacuation (config/battleRoyale.js: everything
 * not said here is that mode's) - but the sun holds. No planet falls in, nobody is ever out
 * of the match, and it lasts a fixed time. A station that is held mines its planet for the
 * side that holds it, and the ore is what its fleet lives on: when the clock runs out the side
 * that has mined the most has won. The rules that play this table are modes/conquest/.
 *
 * Times are seconds.
 */
export const CONQUEST = Object.freeze({
    /** How long a match is fought, from the moment the ships enter the system (a room's pace scales it, as it does the evacuation's waits). */
    seconds: 15 * 60,
    /**
     * The score: every station a side holds yields `amount` of ore every `seconds` (two stations:
     * twice that; whatever the room's pace - the count is always read the same way). The ore a
     * side has mined by the time the clock runs out is what settles the match; level, the side
     * that holds more stations at that moment has won, and level in that too, nobody has.
     */
    ore: Object.freeze({ seconds: 10, amount: 1 }),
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
        /**
         * How a side stands is the ore (ConquestMode `standing`): what it has mined and what its
         * stations will yield in the next `horizon` seconds, on top of `base`. With six stations
         * and three sides the count swings further than pilots do, so the lines are drawn wider.
         */
        stance: Object.freeze({ ...BATTLE_ROYALE.strategy.stance, behindBelow: 0.7, aheadAbove: 1.4, horizon: 90, base: 12 }),
    }),
    /**
     * How the computer-flown players fly (modes/battleRoyale/bots.js), in place of the same
     * entries of `BATTLE_ROYALE.bots`: nobody is out of a conquest match and a ship that is lost
     * is back in seconds, at a station of its side's - so a bot does not wait for better odds
     * before a fight. What it holds is what counts, and a ship that waits holds nothing.
     * (Measured, in whole matches against bots that waited: those lost.)
     */
    bots: Object.freeze({ ...BATTLE_ROYALE.bots, engageOdds: 0 }),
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
     * the side that has mined less ore `reward` times what it pays otherwise
     * (`BATTLE_ROYALE.capture`: refit points, calls for reinforcements, choices of equipment and
     * a pilot's score - not the ore that settles the match: a station yields what it yields, whoever holds it).
     *   windows   one entry for each time it comes: the stretch of the match ([from, to], seconds
     *             since the ships entered the system; a room's pace scales it) in which it starts,
     *             at a moment of chance. The second is over a minute before the clock runs out,
     *             so it always lasts its whole time.
     *   seconds   how long it lasts - whatever the room's pace: a station takes as long to take.
     * Which side: of the Federation and the Umbra, the one that has mined less ore by that
     * moment - and it stays that side's until it is over, however the count turns meanwhile.
     * If they have mined as much, nobody is protected that time. The pirates are never protected,
     * and what they have mined is not looked at: a crew that lives off others' stations gets no help.
     * A room with no events (`events: 'none'`) has none of this either.
     */
    protection: Object.freeze({
        windows: Object.freeze([Object.freeze([5 * 60, 7 * 60]), Object.freeze([12 * 60, 14 * 60])]),
        seconds: 60,
        reward: 2,
    }),
    /**
     * The story before a match (modes/conquest/conquestShow.js, staged by ConquestIntroStage.js),
     * in three acts. The fleet of the player's own side drops out of its jump into a system it
     * has never seen, with its reserves all but gone (`arrival`); the system - the flight
     * across it past every planet and the station at each, which mines it for whoever holds it:
     * the evacuation's road, with no black hole in its sky and the word for a station that is
     * being worked under each ring (`road`); and the others who want the same ore: at a station
     * the side holds, their fleets drop out of jumps of their own, and the shooting starts
     * (`rivals`) - it ends in the streaks of the jump that brings everybody into the match.
     * `lines`, `goalFrom`, `sides`, `mark` and `warp` as in `BATTLE_ROYALE.intro`; the acts'
     * seconds add up to `seconds`.
     */
    intro: Object.freeze({
        ...BATTLE_ROYALE.intro,
        acts: Object.freeze(['arrival', 'road', 'rivals']),
        seconds: 18.5,
        lines: Object.freeze([0, 2.6, 5.2, 8.3, 11.7, 14, 16.2]),
        goalFrom: 6,
        sides: 11.5,
        /**
         * Act one, the arrival, in `sectorId`'s sky (the whole system in a row, as the road has
         * it): seen from `seat`, looking along `look` and drifting that way at `drift` metres a
         * second. The side's ships (`fleets`: [class, count], the flagship first) drop out of warp
         * ahead of the eye, one after another - they come in from behind it, past it - between
         * the shares `lands` of `seconds`, each a streak for `warp` seconds first; then they hang
         * there on idling engines, creeping on at `creep` metres a second.
         *
         * The flagship stops `distance` of its own radii ahead (never nearer than `nearest`
         * metres), `at` off the line of sight ([sideways, above], shares of that distance); the
         * others are scattered round the line of sight, in shares of it too: at least `clear`
         * aside and up to `spread[0]` more, up to `spread[1]` above or below, and up to
         * `spread[2]` nearer the eye than the flagship.
         */
        arrival: Object.freeze({
            seconds: 5,
            sectorId: BATTLE_ROYALE.intro.road.sectorId,
            seat: Object.freeze([0, 0, 0]),
            look: BATTLE_ROYALE.intro.road.look,
            drift: 9,
            fleets: Object.freeze({
                dawn: Object.freeze([['harrier', 1], ['dart', 5]]),
                umbra: Object.freeze([['warden', 1], ['corvette', 2], ['raider', 3]]),
                pirate: Object.freeze([['bulwark', 1], ['kestrel', 2], ['shrike', 2]]),
            }),
            distance: 4.2,
            nearest: 220,
            at: Object.freeze([0.1, -0.12]),
            clear: 0.1,
            spread: Object.freeze([0.3, 0.16, 0.72]),
            lands: Object.freeze([0.25, 0.64]),
            warp: 0.85,
            creep: 5,
            /** Seconds the picture takes to come up, and to go dark before the next act. */
            cut: 0.7,
            dark: 0.45,
        }),
        road: Object.freeze({ ...BATTLE_ROYALE.intro.road, hole: Object.freeze({ ...BATTLE_ROYALE.intro.road.hole, size: 0 }) }),
        /**
         * Act three, the rivals, at the station of `planet`, which the player's own side holds
         * and is mining (its ring is whole over the station's tower: `ring`, in the station's
         * own axes). The eye sits at `seat`, looking at `lookAt` (both in the station's axes as a
         * ship flying in to dock has them: [sideways, above, back down the approach lane], metres),
         * and drifts forward at `drift` metres a second.
         *
         * The side's ships (`own`) hold station in front of the eye, laid out as the arrival's
         * fleet is (`distance`, `nearest`, `at`, `clear`, `spread`: see `arrival`), noses to where
         * the others will come from. Each other side's fleet (`others.ships`) drops out of warp
         * `others.gap` metres beyond the side's flagship (and never nearer the eye than
         * `others.distance` of its own flagship's radii), between the shares `others.lands` of
         * `seconds`: its flagship `others.at` off the line of sight ([sideways, above] for the
         * first fleet and for the second, shares of its distance from the eye), its escorts in
         * the box `others.spread` round it (metres: aside, above or below, nearer the eye). They
         * come in across the picture, towards the side's ships from either side, their noses
         * turned `others.nose` towards the eye (a share of that heading: 0 is square across). Then both open fire (`fire`), a ship falls on either side
         * (`falls`: the last of the first rival fleet and the last of the side's own, at those
         * shares of `seconds`), and the picture goes out in the jump's streaks.
         */
        rivals: Object.freeze({
            seconds: 7,
            planet: 'haven',
            seat: Object.freeze([-900, 900, 6600]),
            lookAt: Object.freeze([500, 500, 3000]),
            drift: 8,
            ring: Object.freeze({ at: Object.freeze([0, 2500, 2200]), radius: 950 }),
            own: Object.freeze({
                ships: Object.freeze({
                    dawn: Object.freeze([['harrier', 1], ['dart', 4]]),
                    umbra: Object.freeze([['warden', 1], ['corvette', 1], ['raider', 3]]),
                    pirate: Object.freeze([['bulwark', 1], ['kestrel', 2], ['shrike', 2]]),
                }),
                distance: 4.2,
                nearest: 220,
                at: Object.freeze([-0.2, -0.16]),
                clear: 0.1,
                spread: Object.freeze([0.3, 0.14, 0.72]),
            }),
            others: Object.freeze({
                ships: Object.freeze({
                    dawn: Object.freeze([['harrier', 1], ['dart', 3]]),
                    umbra: Object.freeze([['warden', 1], ['corvette', 1], ['raider', 2]]),
                    pirate: Object.freeze([['bulwark', 1], ['kestrel', 2], ['shrike', 1]]),
                }),
                gap: 600,
                distance: 6.5,
                at: Object.freeze([Object.freeze([0.26, 0.05]), Object.freeze([-0.2, 0.17])]),
                spread: Object.freeze([220, 110, 320]),
                nose: 0.3,
                lands: Object.freeze([0.16, 0.4]),
                warp: 0.85,
            }),
            /** The fire between them: when it starts, how thick a beam is (metres), and bursts a second. */
            fire: Object.freeze({ from: 0.5, width: 9, rate: 2.2 }),
            falls: Object.freeze([0.68, 0.84]),
            /** Seconds the picture takes to come up. */
            cut: 0.4,
        }),
    }),

    /**
     * How a match ends once the host has named the winner (modes/conquest/conquestEnding.js; a
     * draw has no ending, only its result), at the station of `planet`: the winner's ring whole
     * over its tower (`ring`), their fleet in a firing line and every other side's adrift before
     * it with dead engines. The eye (`seat`, `lookAt`: as in the intro's last act) is the
     * viewer's own ship, drifting forward at `drift` metres a second: in the firing line if they
     * won, among the drifting fleets if not.
     *
     * Each side is shown by its ships in the match - `pilots` of its players' at the most - and
     * the fleet `fleets` gives it ([class, count], the flagship first). The fleets on the
     * viewer's side of the picture (`near`) are laid out in front of the eye as the intro's are
     * (`distance`, `nearest`, `clear`, `spread`: see `intro.arrival`; `at` for the first fleet
     * and for the second, which stands `apart` times as far off); those across from it (`far`)
     * `gap` metres beyond the farthest of them (`distance`, `at`, `spread`: see
     * `intro.rivals.others`; `alone`: where a single fleet's flagship is). `tumble`: how fast a
     * dead ship turns over (radians a second, slowest and fastest). `cut`, `dark`: seconds the
     * picture takes to come up, and to go dark.
     *
     * Three acts, each `seconds` long; every other time is seconds into its own act.
     *  - `spoils`: the picture and its words. Whoever won sees the escorts of their fleet drop
     *    out of warp into the line between `arrive[0]` and `arrive[1]`, each a streak for `warp`
     *    seconds first (but one whose streak would pass within `clear` metres of the eye: that
     *    one is there from the start).
     *  - `purge`: from `aim` every gun of the firing line draws a line of light (`aimWidth`
     *    metres) to its mark. At `first` one gun fires at one ship; then the `volleys`, a beam
     *    `width` metres thick for `burst` seconds each, through the small craft, the farthest
     *    first. A ship that is hit is lost `fall[0]` seconds later (each next one of the same
     *    volley `fall[1]` after the one before). `finale`: at `at` the whole line fires at the
     *    flagships together, up to `width` metres thick (at a hull of `hull` metres' radius or
     *    more: thinner at a smaller one), for `seconds`; they are lost `fall` seconds
     *    into it and break up for `breakup` seconds before the blast (a small ship's wreck:
     *    `breakup` of the act); all that time, every `strikes.every` seconds, a blast `size` of
     *    the hull's radius opens somewhere within `reach` of it.
     *  - `last`: the wrecks. For whoever lost, a gun takes aim at their own ship at `aim` and
     *    fires at `shot`.
     */
    outro: Object.freeze({
        planet: 'haven',
        seat: Object.freeze([-900, 900, 6600]),
        lookAt: Object.freeze([500, 500, 3000]),
        drift: 2.5,
        ring: Object.freeze({ at: Object.freeze([0, 2500, 2200]), radius: 950 }),
        pilots: 4,
        fleets: Object.freeze({
            dawn: Object.freeze([['harrier', 1], ['dart', 7]]),
            umbra: Object.freeze([['warden', 1], ['corvette', 2], ['raider', 5]]),
            pirate: Object.freeze([['bulwark', 1], ['kestrel', 4], ['shrike', 3]]),
        }),
        near: Object.freeze({
            distance: 4.2,
            nearest: 220,
            at: Object.freeze([Object.freeze([-0.2, -0.16]), Object.freeze([0.3, 0.12])]),
            apart: 1.25,
            clear: 0.1,
            spread: Object.freeze([0.3, 0.14, 0.72]),
        }),
        far: Object.freeze({
            gap: 320,
            distance: 4,
            at: Object.freeze([Object.freeze([0.26, 0.05]), Object.freeze([-0.2, 0.17])]),
            alone: Object.freeze([0.05, 0.1]),
            spread: Object.freeze([240, 120, 320]),
        }),
        tumble: Object.freeze([0.05, 0.18]),
        spoils: Object.freeze({ seconds: 6.5, arrive: Object.freeze([1.8, 5]), warp: 0.85, clear: 12 }),
        purge: Object.freeze({
            seconds: 12,
            aim: 0.5,
            aimWidth: 2.4,
            first: 2.8,
            volleys: Object.freeze([4.2, 5.1, 5.8, 6.4, 6.9]),
            width: 12,
            burst: 0.5,
            fall: Object.freeze([0.18, 0.05]),
            breakup: 1.4,
            finale: Object.freeze({
                at: 8.2, seconds: 1.8, width: 26, hull: 140, fall: 0.9, breakup: 2.3,
                strikes: Object.freeze({ every: 0.16, reach: 0.45, size: 0.3, color: '#ffb070' }),
            }),
        }),
        last: Object.freeze({ seconds: 4.5, aim: 0.6, shot: 2.6 }),
        cut: 0.6,
        dark: 0.9,
    }),
});
