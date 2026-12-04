/**
 * What a ship's equipment is seen to do (scene/effects/EquipmentEffects.js), on every device
 * that has the ship in view - the pilot's own and everybody else's. None of it changes what
 * happens: the rules are the game mode's (modes/battleRoyale/BattleRoyaleMode.js); this is the
 * picture, and the names it is told by.
 *
 * Two things are told as a ship's state, many times a second with its position (net/codec/
 * snapshotPacket.js SHIP_FLAG): that an emergency shield holds its hull (`Ship.lastStand`) and
 * that its jump drive is spooling up (`Ship.jumping`). The rest are moments, told once
 * (GAME_EVENTS.SHIP_EFFECT; WORLD_EVENT.EFFECT) - the names below.
 */
export const SHIP_EFFECT = Object.freeze({
    /** The jump being spooled up is an overdrive chip's: it burns hotter, and looks it. */
    JUMP_BOOST: 'jumpBoost',
    /** A beacon probe has left the ship for a neighbouring planet. */
    BEACON: 'beacon',
});

export const SHIP_EFFECTS = Object.freeze(Object.values(SHIP_EFFECT));

/** Every number of the pictures a designer may want to change. Colours are '#rrggbb'. */
export const EQUIPMENT_LOOK = Object.freeze({
    /**
     * The emergency shield: a shell of amber plates round the hull for as long as it holds.
     * It stands `standoff` times the ordinary shield's size off the hull; it comes on with a
     * burst that runs out to `burst` times its size in `burstSeconds`; every hit on the ship
     * lights the plates round it; for its last `warning` seconds it stutters, and it goes out
     * in a scatter of sparks.
     */
    guard: Object.freeze({ color: '#ffb23a', hot: '#fff0c8', standoff: 1.12, burst: 2.6, burstSeconds: 0.7, warning: 3, fade: 0.35 }),
    /**
     * A jump drive spooling up: light drawn in to the hull from `reach` times its size, a shell
     * round it that brightens over `seconds` (the drive's spool, about), a glint off its nose.
     * Then the leap: the hull drawn out along its nose for `leap` seconds, a wake `wake` metres
     * long that fades in `wakeSeconds`.
     */
    jump: Object.freeze({ color: '#9fd4ff', boosted: '#ffa24a', seconds: 2.7, reach: 7, leap: 0.55, wake: 5200, wakeSeconds: 1.5 }),
    /** A gravity shield: a violet shell whose bands turn about the line to the black hole. */
    gravity: Object.freeze({ color: '#9b7bff', standoff: 1.3, fade: 0.6 }),
    /** Memory metal at work: a band of pale light that runs along the hull, stern to bow, in `seconds`. */
    mend: Object.freeze({ color: '#bff5df', seconds: 1.1 }),
    /** A nano coating going on (bow to stern) or coming off (stern to bow): scales that run over the hull in `seconds`. */
    coating: Object.freeze({ color: '#6fe3ff', seconds: 0.8 }),
    /** A beacon probe: it leaves along the ship's own up-and-forward, speeds up for `seconds` over `distance` metres, and is gone in a glint. */
    beacon: Object.freeze({ color: '#8dffc4', seconds: 1.7, distance: 2600 }),
});
