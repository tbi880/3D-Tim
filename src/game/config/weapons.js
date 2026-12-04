/**
 * Weapon definitions. A ship class lists weapon ids from this table.
 *
 * type:
 *   'beam'    - instant-hit energy beam (drawn from `mounts`, local offsets, if given). Tracks a target inside `arcDeg` (fixed mounts) or
 *               anywhere in range (`turret: true`). `duty: [on, off]` makes AI beams pulse.
 *   'bolt'    - travelling energy bolt. `burst` shots are fired `cooldown` apart, then the
 *               weapon rests for `burstPause`. `sweep: true`: a rapid-fire turret on a mount of
 *               its own that hoses its target instead of aiming single shots (`marauderGatling`).
 *   'torpedo' - slow, homing, destructible warhead.
 *   'lance'   - capital "super weapon": a telegraphed charge followed by a sweeping beam.
 *
 * shieldMult / hullMult scale damage against shields and hull, giving each weapon a job:
 * beams strip shields, torpedoes break hulls.
 *
 * The player's beams always outreach their own torpedoes (about 3 km against 1.8 km, both scaled
 * by the ship's `weaponRange`): beams work from stand-off range, torpedoes are a closing blow.
 * The one exception is the Kestrel's ability, the breach torpedo, which flies about 5.4 km.
 */

/** How fast the player's torpedo flies, in metres a second. */
const PLAYER_TORPEDO_SPEED = 420;
/** Seconds of fuel in the player's torpedo: 420 m/s for 4.3 s is about 1.8 km. */
const PLAYER_TORPEDO_LIFETIME = 4.3;

/**
 * The spoils of a plundered station (multiplayer: modes/battleRoyale/spoils.js), as far as they
 * change a pilot's weapons and engines: what the beams and the afterburner are multiplied by,
 * and the warhead that takes the ordinary torpedo's place.
 */
export const SPOIL = Object.freeze({
    /** The beams do more damage. */
    HYPER_BEAM: 'hyperBeam',
    /** The ordinary torpedo is a heavier one that leaves the hull it hits being eaten. */
    EROSION_TORPEDO: 'erosionTorpedo',
    /** The afterburner is faster. */
    OVERBURNER: 'overburner',
});
/** The order they are always listed in. */
export const SPOIL_ORDER = Object.freeze([SPOIL.HYPER_BEAM, SPOIL.EROSION_TORPEDO, SPOIL.OVERBURNER]);
/** A ship carries them as bits of one number (Ship `spoils`): that is how they cross the wire. */
export const SPOIL_BIT = Object.freeze({ [SPOIL.HYPER_BEAM]: 1, [SPOIL.EROSION_TORPEDO]: 2, [SPOIL.OVERBURNER]: 4 });
const ALL_SPOILS = SPOIL_ORDER.reduce((mask, spoil) => mask | SPOIL_BIT[spoil], 0);
/** The bits for a list of spoils; and the list for some bits (anything that is not one of them is dropped). */
export const spoilsMask = (list) => (Array.isArray(list) ? list : []).reduce((mask, spoil) => mask | (SPOIL_BIT[spoil] ?? 0), 0);
export const spoilsOf = (mask) => SPOIL_ORDER.filter((spoil) => (mask & SPOIL_BIT[spoil]) !== 0);
export const cleanSpoilsMask = (mask) => (Number.isInteger(mask) ? mask & ALL_SPOILS : 0);

export const SPOILS = Object.freeze({
    beamDamage: 1.5,
    torpedoDamage: 2,
    /**
     * Seconds a hull goes on being eaten, and the share of all it is (shield and hull) it loses each
     * second for every warhead that has landed in that time (each new one adds its share and starts
     * the seconds again for all of them): by its pilot's power mode; `other` for a small craft the computer flies, which has no
     * such switch; `great` for a great hull (a ship of the line, a mothership, a part bolted to
     * one) - a share of all a battleship is would be more than every gun in the fight together.
     */
    erosion: Object.freeze({ seconds: 3, perSecond: Object.freeze({ attack: 0.03, balanced: 0.02, defense: 0.01 }), other: 0.02, great: 0.004 }),
    boostSpeed: 1.25,
});

const DAWN_BEAM = '#ffb648';
const PIRATE_BOLT = '#ffb347';
const PIRATE_BEAM = '#ff8a3c';
const PIRATE_TORPEDO = '#ffd36b';
const DAWN_TORPEDO = '#7fd8ff';
const UMBRA_BOLT = '#ff3d81';
const UMBRA_BEAM = '#c04dff';
const UMBRA_TORPEDO = '#b6ff3d';

export const WEAPONS = Object.freeze({
    // ---- Player -------------------------------------------------------------------------
    playerBeam: {
        type: 'beam', range: 3000, dps: 36, arcDeg: 26, energyPerSecond: 21,
        // Weak against bare hull on purpose: once the shield is down the torpedoes finish the job.
        shieldMult: 1.3, hullMult: 0.4, color: DAWN_BEAM, width: 0.34,
        // Twin emitters under the Kestrel's nose (see build_kestrel); both beams converge on the target.
        mounts: [[-3.6, -0.9, -8], [3.6, -0.9, -8]],
    },
    playerTorpedo: {
        // Poor against shields on purpose (0.4: a Kestrel's warhead takes 60 off a shield, 225 off
        // bare hull): the beams have to open the way first.
        type: 'torpedo', speed: PLAYER_TORPEDO_SPEED, turnRate: 1.9, damage: 150, shieldMult: 0.4, hullMult: 1.5,
        // 420 m/s for 4.3 s: about 1.8 km of fuel, well short of the beams' 3 km.
        lifetime: PLAYER_TORPEDO_LIFETIME, cooldown: 0.7, capacity: 6, reloadTime: 4.5, lockConeDeg: 40,
        radius: 2.2, hp: 30, color: DAWN_TORPEDO, mount: [0, -1.2, -9],
    },

    erosionTorpedo: {
        // What leaves a pilot's tube in place of the ordinary torpedo while the ship carries the
        // nano erosion warheads (spoils of a plundered station: config/battleRoyale.js `spoils`):
        // the same torpedo with twice the warhead, and the hull it lands on goes on being eaten
        // for a few seconds (`erosion`: core/systems/erosion.js). Loaded, counted and reloaded as
        // the ordinary torpedo is - it is the same tube.
        type: 'torpedo', speed: PLAYER_TORPEDO_SPEED, turnRate: 1.9, damage: 150 * SPOILS.torpedoDamage, shieldMult: 0.4, hullMult: 1.5,
        lifetime: PLAYER_TORPEDO_LIFETIME, lockConeDeg: 40,
        radius: 2.4, hp: 30, color: '#9dff4a', mount: [0, -1.2, -9],
        erosion: SPOILS.erosion,
    },

    // ---- Player abilities (config/abilities.js) ------------------------------------------------
    breachTorpedo: {
        // The Kestrel's ability. On the hull it meets it lands like an ordinary torpedo; what
        // matters is the blast (`breach`), wherever it goes off - on a hull, on a rock, at the end
        // of its fuel, or where its pilot sets it off: every ship within `radius` metres loses
        // its shield and cannot raise it again for `shieldDownSeconds`. `hitsAllies` false spares
        // the launching ship and its own side (the ship it was locked on is never spared).
        // Shot down on the way, it does nothing.
        // Half as fast again as the ordinary torpedo with twice its fuel: 630 m/s for 8.6 s is
        // about 5.4 km, three times as far. It homes on a lock well off the nose.
        type: 'torpedo', speed: PLAYER_TORPEDO_SPEED * 1.5, turnRate: 2.4, damage: 150, shieldMult: 0.4, hullMult: 1.5,
        lifetime: PLAYER_TORPEDO_LIFETIME * 2, lockConeDeg: 75,
        radius: 2.6, hp: 60, color: '#ffa24a', mount: [0, -1.2, -9],
        breach: { ability: 'breachTorpedo', radius: 1500, shieldDownSeconds: 10, hitsAllies: false },
    },
    focusLance: {
        // The Shrike's ability: fired with the beam trigger while the ability lasts. It tracks
        // inside the same ring as the beams, to a fixed 20 km whatever the ship's `weaponRange`.
        // Its damage is the ability's (true damage: see 'lance' in config/abilities.js).
        type: 'beam', range: 20000, arcDeg: 26, color: '#8ff2ff', width: 1.5,
        mounts: [[0, -0.6, -11]],
    },

    // ---- Dawn fleet (allies) ------------------------------------------------------------
    // Allies carry the story, harass Umbra and soak up fire, but the kills are the player's:
    // their damage to Umbra ships is cut (ALLIES.damageVsShips in gameConfig.js).
    dartBolt: {
        type: 'bolt', speed: 680, damage: 7, cooldown: 0.16, burst: 4, burstPause: 1.5,
        range: 900, spreadDeg: 1.4, color: DAWN_BEAM,
    },
    frigateBeam: {
        type: 'beam', turret: true, range: 1700, dps: 24, duty: [2.2, 2.4],
        shieldMult: 1.3, hullMult: 0.8, color: DAWN_BEAM, width: 3,
    },
    frigateTorpedo: {
        type: 'torpedo', turret: true, range: 3200, speed: 340, turnRate: 1.2, damage: 120,
        shieldMult: 0.55, hullMult: 1.5, lifetime: 14, cooldown: 7.5, radius: 3.4, hp: 30,
        color: DAWN_TORPEDO, targets: 'capital',
    },
    pointDefenseBeam: {
        type: 'beam', turret: true, range: 1500, dps: 40, duty: [1.6, 1.1],
        shieldMult: 1.2, hullMult: 1, color: DAWN_BEAM, width: 2, targets: 'smallFirst',
    },

    // ---- Pirates (multiplayer: the raiding party a pirate calls, config/battleRoyale.js `raid`) ----
    jackalBolt: {
        type: 'bolt', speed: 660, damage: 6, cooldown: 0.17, burst: 4, burstPause: 1.9,
        range: 950, spreadDeg: 1.5, color: PIRATE_BOLT,
    },
    marauderGatling: {
        // The battleship's gun turrets: rapid-fire cannon bolted on all round the hull, each with
        // a side of the sky of its own (config/shipClasses.js `gunMounts`: where it stands and
        // which way it looks; it fires at nothing more than `arcDeg` off that). A turret picks its
        // own small craft - never a great hull: those are the beam's and the torpedoes' - and
        // hoses it: it swings on to the target no faster than `slewDeg` a second, and what leaves
        // its barrels is no aimed shot but a stream that wanders round the mark (`sweepDeg` either
        // way, `sweepRate` times a second, and `spreadDeg` of scatter on top). So a bolt does
        // little and most of them miss - but there are a dozen a second from every turret that
        // bears, for seconds on end, and a ship that flies straight down the stream is cut up.
        // They reach 1500 m: a pilot's beams and torpedoes reach further.
        type: 'bolt', turret: true, sweep: true, rapid: true, targets: 'small',
        speed: 900, damage: 3, cooldown: 0.12, burst: 40, burstPause: 1.8,
        range: 1500, arcDeg: 100, slewDeg: 55, sweepDeg: 1.2, sweepRate: 0.8, spreadDeg: 0.7, radius: 1.2, color: PIRATE_BOLT,
        // How each bolt is drawn (scene/ProjectilesLayer.jsx): a tracer `length` metres long and `width` either
        // side of its line, with a light of `head` metres at its tip - a cannon's, seen from across the fight.
        tracer: Object.freeze({ length: 64, width: 2.3, head: 3.2 }),
    },
    marauderBeam: {
        type: 'beam', turret: true, range: 1900, dps: 14, duty: [1.8, 3],
        shieldMult: 1.2, hullMult: 0.8, color: PIRATE_BEAM, width: 4, targets: 'capitalFirst',
    },
    marauderTorpedo: {
        type: 'torpedo', turret: true, range: 3000, speed: 320, turnRate: 1.1, damage: 120,
        shieldMult: 0.55, hullMult: 1.5, lifetime: 14, cooldown: 9, radius: 3.6, hp: 30,
        color: PIRATE_TORPEDO, targets: 'capital',
    },

    // ---- Umbra --------------------------------------------------------------------------
    // Tuned against the player ships' toughest hulls: fighters can kill an unwary pilot.
    droneBolt: {
        type: 'bolt', speed: 620, damage: 4, cooldown: 0.22, burst: 3, burstPause: 1.75,
        range: 860, spreadDeg: 1.6, color: UMBRA_BOLT,
    },
    raiderBolt: {
        type: 'bolt', speed: 660, damage: 7, cooldown: 0.17, burst: 4, burstPause: 1.75,
        range: 1000, spreadDeg: 1.2, color: UMBRA_BOLT,
    },
    lancerTorpedo: {
        type: 'torpedo', range: 2400, speed: 210, turnRate: 0.9, damage: 110, shieldMult: 0.6,
        hullMult: 1.3, lifetime: 30, cooldown: 14, radius: 4.5, hp: 28, color: UMBRA_TORPEDO,
        aimConeDeg: 30,
    },
    turretBolt: {
        type: 'bolt', turret: true, speed: 600, damage: 5, cooldown: 0.25, burst: 3,
        burstPause: 2.6, range: 2000, spreadDeg: 2, radius: 1.6, color: UMBRA_BOLT,
    },
    eclipseCannon: {
        // Must track a target for `lockTime` seconds before firing; the HUD warns the player meanwhile.
        type: 'bolt', turret: true, speed: 560, damage: 11.5, cooldown: 0.22, burst: 4,
        burstPause: 3, range: 2600, spreadDeg: 1.1, radius: 3, color: UMBRA_BOLT, lockTime: 2,
    },
    cruiserBeam: {
        type: 'beam', turret: true, range: 1500, dps: 10.5, duty: [1.5, 3.4],
        shieldMult: 1.2, hullMult: 0.8, color: UMBRA_BEAM, width: 3, targets: 'capitalFirst',
    },
    carrierBeam: {
        // The Penumbra carrier's own gun: a heavier cruiser beam that only engages ships of the line.
        type: 'beam', turret: true, range: 2200, dps: 12, duty: [1.8, 3.2],
        shieldMult: 1.2, hullMult: 0.8, color: UMBRA_BEAM, width: 5, targets: 'capital',
    },
    eclipseLance: {
        type: 'lance', range: 16000, dps: 75, chargeTime: 4.5, fireTime: 3, cooldown: 13,
        slewRate: 0.05, corridorRadius: 120, shieldMult: 1, hullMult: 1, color: UMBRA_BEAM,
        // The emitter ball at the Eclipse's bow (the `lance` marker in modelManifest.json).
        width: 90, mount: [0, -148, -1300],
    },
});
