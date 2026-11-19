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
    /**
     * A great hull that the computer flies - a frigate, a mothership, a station - has nobody at
     * a helm to fight the pull: it does not shake, it is turned. From the first of the pull it
     * starts to turn over, out of control, faster the harder it is pulled
     * (core/systems/tidalStress.js `updateAdrift`), and burns as it goes (scene/ExplosionsLayer.jsx).
     */
    adrift: Object.freeze({
        /** Hulls of this size (bounding radius, metres) and more. Smaller ones are flown, or shaken (scene/ShipsLayer.jsx). */
        hull: 60,
        /**
         * Radians a second a hull of `size` metres turns at the hardest pull; a bigger one
         * slower and a smaller one faster by the power `slowing` of how much: a 3 km station
         * about 12 degrees a second, a 1.7 km mothership 15, a 140 m frigate 35.
         */
        rate: 0.26,
        size: 1700,
        slowing: 0.35,
        /** Seconds a hull at rest takes to be turning that fast: nothing that size starts with a jerk. */
        builds: 3.5,
        /**
         * The axis it turns about, in its own axes: end over end and round, with a roll under
         * it - and wandering, `wander` radians for every radian turned, so it is never a steady spin.
         */
        roll: 0.55,
        yaw: 0.8,
        wander: 0.7,
        /** Its engines are dead: it drifts on the way it was going, losing this share of its speed a second. */
        slows: 0.25,
    }),
    /**
     * Such a hull burns while the pull is on the place, on every device that shows it (only a
     * picture): `blasts` explosions a second at the hardest pull among the hulls there, each
     * `blastSize` of its hull's size (modes/battleRoyale/planetFall.js `blastOnHull`); and up to
     * `burning` places on each hull that go on burning, each flame `flameSize` of the hull's size
     * and never more than `largestFlame` metres, `flames` of them a second among all the hulls
     * (scene/ExplosionsLayer.jsx).
     */
    fires: Object.freeze({
        blasts: 4,
        blastSize: Object.freeze([0.04, 0.12]),
        burning: 7,
        flameSize: Object.freeze([0.03, 0.06]),
        largestFlame: 200,
        flames: 30,
    }),
});

/** The warning the pilot reads at each stage of the damage (i18n keys), first stage first. */
export const TIDE_ALERTS = Object.freeze(['hud.tideCracked', 'hud.tideTumble', 'hud.tideFailed']);
