/**
 * What a pilot hears of a black hole pulling their ship apart (multiplayer: the planet they are
 * at is falling in, World `tide`): not the sound of being fired on - nothing is firing - but
 * the hull itself. A low groan that never stops while the pull lasts, and over it, now and
 * then and more and more often, plating creaking as it is dragged across its frames and
 * something metal letting go with a clang.
 *
 * This is only what is heard when; SoundEngine makes the sounds.
 */

/** How hard the hull is heard to strain from the moment the pull starts (0..1): the drain is at full rate from the first second. */
const STRESS_LEAST = 0.3;
/** Seconds between two of the hull's noises: at the least strain, and with the ship about to come apart. */
const GAP_SLACK = 2.4;
const GAP_TAUT = 0.42;
/** Each gap is this much shorter or longer than that, by chance. */
const GAP_SPREAD = 0.4;
/** The first noise comes this soon after the pull takes hold (seconds). */
const FIRST_GAP = 0.25;
/** Of the hull's noises, this share are creaks; the rest are clangs. */
const CREAKS = 0.55;
/** Above this strain a noise is sometimes two at once: this often at the very end. */
const DOUBLE_FROM = 0.6;
const DOUBLE_MOST = 0.5;

export const STRAIN_NOISE = Object.freeze({
    /** Plating dragged across its frame: a rising or falling squeal that stutters. */
    CREAK: 'creak',
    /** Something metal struck or let go: a ringing clang. */
    CLANG: 'clang',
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

/** When the hull's noises come: seldom under a little strain, one on top of another near the end. */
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
        const noise = () => ({ kind: random() < CREAKS ? STRAIN_NOISE.CREAK : STRAIN_NOISE.CLANG, strength: stress * (0.7 + 0.3 * random()) });
        const noises = [noise()];
        const doubled = DOUBLE_MOST * Math.max(0, (stress - DOUBLE_FROM) / (1 - DOUBLE_FROM));
        if (random() < doubled) noises.push(noise());
        return noises;
    }
}

const NONE = Object.freeze([]);
