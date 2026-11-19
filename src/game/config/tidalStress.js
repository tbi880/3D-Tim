/**
 * What a black hole's pull does to a pilot's ship beyond draining it (multiplayer: the planet
 * the ship is at is falling in, or has been swallowed - modes/battleRoyale): the less hull is
 * left, the less the helm answers, and at last the hull turns over and over by itself.
 *
 * The rules are core/systems/tidalStress.js (the flight model reads them on the host and on
 * the pilot's own device alike); what the pilot sees and hears of it - the cracked canopy, the
 * instruments failing, debris striking the hull - is scene/effects/tidalDamage.js.
 */
export const TIDE_STRESS = Object.freeze({
    /**
     * The three marks on the hull gauge (fraction of the hull left) at which the damage shows
     * a stage worse: the canopy cracks, the cracks spread and the ship starts to tumble, the
     * canopy is crazed all over and the instruments fail.
     */
    stages: Object.freeze([0.75, 0.5, 0.25]),
    /**
     * The pull must have this much hold of the place (World `tide.strain`, 0..1) before what
     * the hull has lost counts in full: it comes on over the first seconds of a fall, and a
     * ship that arrives already damaged is not thrown about from the first instant.
     */
    takesHold: 0.08,
    /** With the hull whole, the helm is this much heavier at the hardest pull (0..1 of its turn rates). */
    heavy: 0.1,
    /**
     * How much of its turn rates the helm has lost with this much hull left, in a straight
     * line between the marks: [hull left, share lost].
     */
    helmLost: Object.freeze([[1, 0], [0.75, 0.2], [0.5, 0.45], [0.25, 0.8], [0, 0.9]]),
    /** The helm also answers later: with all of it lost, this slowly (a share of the ship's own quickness). */
    slowest: 0.3,
    /**
     * The tumble: radians a second the hull turns by itself with this much hull left
     * ([hull left, rate], a straight line between). Nothing above the second mark; just
     * under it a pilot can still hold the ship against it, and before long cannot.
     */
    tumble: Object.freeze([[0.5, 0], [0.25, 0.9], [0, 1.6]]),
    /**
     * The axis it tumbles about, in the ship's own axes: mostly a roll, with the nose
     * wandering - `wander` radians of that wandering for all of the hull lost, so the tumble
     * is never a steady spin. (Which way round is the pilot's own, and the same every time.)
     */
    roll: 0.82,
    nose: 0.5,
    wander: 14,
});

/** The warning the pilot reads at each stage of the damage (i18n keys), first stage first. */
export const TIDE_ALERTS = Object.freeze(['hud.tideCracked', 'hud.tideTumble', 'hud.tideFailed']);
