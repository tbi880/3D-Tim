/**
 * What a pilot hears of a black hole pulling their ship apart (multiplayer: the planet they are
 * at is falling in, World `tide`): not the sound of being fired on - nothing is firing - but
 * the hull itself, as somebody inside it hears metal being bent: a strain that never stops
 * while the pull lasts, and over it, now and then and more and more often, the hull groaning -
 * one long heave that swells, labours and rings out. Nothing is struck: no blows, no clatter.
 * (The debris that does strike the hull, and the canopy cracking, are another matter:
 * state/TidalDamage.js, heard through SoundEngine `onTideStrike`.)
 *
 * This is only what is heard when; SoundEngine makes the sounds.
 */

/** How hard the hull is heard to strain from the moment the pull starts (0..1): the drain is at full rate from the first second. */
const STRESS_LEAST = 0.3;
/** Seconds between two of the hull's groans: at the least strain, and with the ship about to come apart (a groan lasts six or seven seconds: one runs into the next, and at the end they lie three deep). */
const GAP_SLACK = 4;
const GAP_TAUT = 2;
/** Each gap is this much shorter or longer than that, by chance. */
const GAP_SPREAD = 0.4;
/** The first noise comes this soon after the pull takes hold (seconds). */
const FIRST_GAP = 0.25;

export const STRAIN_NOISE = Object.freeze({
    /** One heave of the hull (audio/metalStress.js). */
    GROAN: 'groan',
});

/**
 * 0..1 how hard the pull of a black hole is on the hull of the ship flown on this device.
 * Nothing unless that ship is there, alive and unshielded (`tideProof`: a gravity shield keeps
 * the pull off, and the drain with it) at a planet that is falling in or has been swallowed.
 * @param {import('../core/World.js').World} world
 */
export function hullStress(world) {
    const ship = world.player;
    if (!ship?.alive || ship.arriving || ship.tideProof) return 0;
    const { falling, strain } = world.tide;
    if (!(falling > 0)) return 0;
    return Math.min(1, STRESS_LEAST + (1 - STRESS_LEAST) * Math.max(0, strain));
}

/** When the hull's groans come: seldom under a little strain, one on top of another near the end. */
export class StrainNoises {
    /** @param {() => number} [random] 0..1, for the tests */
    constructor(random = Math.random) {
        this.random = random;
        /** Seconds until the next noise; null while the hull is under no strain. */
        this.wait = null;
    }

    /**
     * @param {number} dt seconds since the last call
     * @param {number} stress `hullStress`
     * @returns {{ kind: string, strength: number }[]} the noises that start now (usually none)
     */
    update(dt, stress) {
        if (!(stress > 0)) {
            this.wait = null;
            return NONE;
        }
        if (this.wait === null) this.wait = FIRST_GAP;
        this.wait -= Math.max(0, dt);
        if (this.wait > 0) return NONE;
        const { random } = this;
        const gap = GAP_SLACK + (GAP_TAUT - GAP_SLACK) * stress;
        this.wait = gap * (1 - GAP_SPREAD + 2 * GAP_SPREAD * random());
        return [{ kind: STRAIN_NOISE.GROAN, strength: stress * (0.7 + 0.3 * random()) }];
    }
}

const NONE = Object.freeze([]);
