/**
 * The black box in the prologue's log buoy: the last flight of a Federation pilot, played back
 * with the player at that pilot's helm (story/flightLog.js). Nothing of it is a film: the
 * ship answers the player from the first second to the last, and none of it can be changed.
 *
 * It is the end a pilot meets in a battle royale match (modes/battleRoyale) who stays at a
 * planet the black hole takes: under a gravity shield they watch the planet, its station and
 * the ships there go in; the shield gives out; the pull takes the helm, breaks the canopy and
 * the instruments (config/tidalStress.js), and at last the hull. How the planet's fall looks
 * is that mode's own choreography (planetFall.js, `BATTLE_ROYALE.collapse.show`), on a clock
 * of the log's own; the numbers here are when things happen on that clock, in seconds.
 */
export const FLIGHT_LOG = Object.freeze({
    /** Where it happened (config/sectors.js): the planet in its sky is the one that falls in. */
    sectorId: 'helionFall',
    /** The world's dice while the log plays: the campaign's own are put back afterwards, as they were. */
    seed: 40427,

    /** The pilot's ship - the fleet's workhorse, whatever the player flies - and how it starts: its nose a little off the station, engines low. */
    ship: Object.freeze({ classId: 'kestrel', position: Object.freeze([0, 0, 0]), facing: Object.freeze([0.1, -0.02, -1]), throttle: 0.3 }),

    /** The planet's station, ahead and below, its dock towards the pilot (the model's dock opens to its -z). */
    station: Object.freeze({ classId: 'lanternStation', position: Object.freeze([500, -1100, -5400]), dockFaces: Object.freeze([0, 0, 1]) }),

    /**
     * The pilot's squadron, round them: each jumps away `jumps` seconds in (a flash, and it is
     * gone). The drive that would have taken the pilot with them is the one that was shot out.
     */
    squadron: Object.freeze([
        Object.freeze({ classId: 'dart', position: Object.freeze([-120, 30, -260]), jumps: 3.2 }),
        Object.freeze({ classId: 'dart', position: Object.freeze([150, -20, -340]), jumps: 4.4 }),
        Object.freeze({ classId: 'harrier', position: Object.freeze([520, 90, -1150]), jumps: 5.8 }),
        Object.freeze({ classId: 'dart', position: Object.freeze([-40, 70, -480]), jumps: 7 }),
        Object.freeze({ classId: 'harrier', position: Object.freeze([-640, -140, -1500]), jumps: 8.6 }),
    ]),
    /**
     * The ships that do not get away, and go the way everything left at a swallowed planet goes:
     * a frigate of the pilot's own side with its engines dead, and the enemy's mothership far
     * off towards the hole. Neither fires a shot; `breakup`: seconds its dying hull burns before the blast.
     */
    stranded: Object.freeze([
        Object.freeze({ classId: 'harrier', position: Object.freeze([-950, 180, -1900]), facing: Object.freeze([0.5, 0.1, 1]), hull: 0.8 }),
        Object.freeze({ classId: 'penumbra', position: Object.freeze([-3000, 900, -7600]), facing: Object.freeze([0.6, -0.1, 1]), hull: 1, breakup: 7 }),
    ]),

    timing: Object.freeze({
        /** The picture goes dark on the present, and comes up on the log. */
        cut: 1.2,
        opens: 1.8,
        /**
         * The planet takes `collapsing` seconds to fall in, as in a match (`BATTLE_ROYALE.collapse`
         * is not read for this: the log keeps its own time); the log opens with that well under
         * way, and the planet is swallowed `swallowedAt` seconds in.
         */
        collapsing: 30,
        swallowedAt: 20,
        /** The gravity shield gives out. Until then nothing of the pull reaches the ship. */
        shieldFails: 40,
        /** From then: seconds the pull takes to strip the ship's shield, then seconds to take its hull. */
        shieldDrain: 4,
        hullDrain: 24,
        /**
         * The hull holds at this share until the pilot's last words are out - a player who reads
         * every line hears the end of the broadcast - but never more than `holdSeconds` longer.
         */
        holdHull: 0.03,
        holdSeconds: 12,
        /** Seconds the wreck is watched, then seconds into the dark, seconds of dark over the present, and seconds back into it. */
        wreck: 2.6,
        dark: 1,
        silence: 1.8,
        back: 1.6,
    }),

    /**
     * Metres per second per second the pilot's own ship is dragged towards the hole once the
     * shield is gone, whatever its engines do: about ten seconds on, the drag is more than a
     * Kestrel's engines at full throttle, and at the end more than its afterburner.
     */
    drag: 14,

    /**
     * What the pilot says into the log (i18n keys; the speaker is config/characters.js `lark`):
     * the first lines at their second on the log's clock, the rest when what they speak of happens.
     */
    lines: Object.freeze({
        opening: Object.freeze({ at: 1.5, key: 'prologue.lark.log1' }),
        shield: Object.freeze({ at: 11, key: 'prologue.lark.log2' }),
        /** Seconds after the planet is swallowed, and after the station breaks up. */
        swallowed: Object.freeze({ after: 1.5, key: 'prologue.lark.log3' }),
        station: Object.freeze({ after: 0.5, key: 'prologue.lark.log4' }),
        shieldGone: Object.freeze({ key: 'prologue.lark.log5' }),
        /** The broadcast: a part at each stage of the damage (config/tidalStress.js `stages`). */
        broadcast: Object.freeze(['prologue.lark.log6', 'prologue.lark.log7', 'prologue.lark.log8']),
    }),

    /** What the HUD's objective line reads under the shield (`{seconds}` left of it) and after. */
    objective: Object.freeze({ shielded: 'objective.logShield', falling: 'objective.logFalling' }),
    /** The title cards at its beginning and its end (`chapter.<id>.title` / `.subtitle`). */
    cards: Object.freeze({ opens: 'flightLog', ends: 'flightLogEnd' }),
    /** Sounds (audio/SoundEngine.js playCue): the recording starts, the gravity shield gives out, the recording breaks off. */
    cues: Object.freeze({ opens: 'logOpen', shieldGone: 'alarm', swallowed: 'swallowed', ends: 'logLost' }),
});

/** What the session calls a recording being played back with the player at its helm (GameSession `playback`). */
export const PLAYBACK = Object.freeze({ FLIGHT_LOG: 'flightLog' });
