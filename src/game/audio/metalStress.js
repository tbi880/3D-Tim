/**
 * The sound of a hull being bent: what somebody inside a ship hears of a force outside that is
 * too much for its plating. Made here as plain numbers (no browser needed), played by SoundEngine.
 *
 * How it is made was taken from measuring a recording of metal under stress. Such a sound is
 * not a note that slides, and nothing in it is struck. A big piece of metal has a great many
 * notes of its own that do not fit together (`HULL_MODES`), each ringing on for a second or
 * more; a force that rubs and drags at it without rhythm keeps them all sounding, now these,
 * now those swelling up and dying back; and when the force lets go, the last few ring out by
 * themselves. So: one stream of noise (the force), pushed harder and softer as the load
 * shifts, fed to every note; each note taking more or less of it from moment to moment.
 *
 * Two kinds are made. A `texture` is the steady strain: it goes on for as long as the pull
 * lasts, and is made to be played round and round: its end runs into its beginning. A `groan` is one heave of the hull: it
 * swells up, labours, and rings out.
 */

/**
 * The notes of the hull: [pitch (Hz), how loud beside the others (dB), how long it rings on -
 * as the width of the note (Hz): the narrower, the longer].
 */
export const HULL_MODES = Object.freeze([
    // Felt more than heard.
    [17.1, -4, 1.6], [32.5, -3, 1.6], [43.1, -13, 2], [48.1, -15, 1.6], [64.6, -14, 1.5],
    // The body of it.
    [76.8, -9, 2], [86.3, -10, 1.8], [88.7, -8, 1.8], [97.2, -13, 1.4], [99.1, -14, 1.6], [103.8, -15, 2],
    [113, -12, 1.6], [117.3, -10, 1.4], [120, -13, 1.3], [124.6, -8, 2],
    [154.8, -15, 1.3], [179.2, -16, 1.4], [190.6, -16, 1.2], [193.2, -19, 1.4],
    [206.9, -15, 1.5], [211.2, -17, 1.8], [218.6, -16, 2.4], [221.8, -15, 2.4], [227.8, -14, 1.4],
    // Its edge.
    [278.4, -20, 1.2], [286.6, -21, 1.1], [290.2, -18, 0.8], [330.8, -19, 1.3], [365, -20, 1.4], [368.4, -21, 1.6],
    [404, -23, 1.6], [437, -24, 1.8], [468, -24, 1.7], [498, -23, 1.6], [531.7, -21, 0.9], [566, -26, 1.8], [612, -26, 2], [655, -26, 2],
    // What sings.
    [782.3, -16, 0.75], [1043, -25, 1.6], [1271, -25, 1.5], [1564, -27, 1.4],
]);
/** The notes that ring longest (narrowest): a groan ends on two of these singing by themselves. */
const SINGERS = Object.freeze(HULL_MODES.filter(([pitch, , width]) => width < 1 && pitch > 200).map(([pitch]) => pitch));

/** The sounds are made at this many numbers a second: nothing in them is higher than a fifth of it. */
export const HULL_SAMPLE_RATE = 8000;

/** Seconds a sound is given to ring out after the force has let go (the longest notes are still dying then). */
const RING_OUT = 2.6;
/** Seconds the force takes to let go. */
const LET_GO = 0.35;

/** A stream of chance, 0..1, that is the same every time for the same `seed`. */
export function chanceFrom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

/**
 * One sound in the making. `step()` does a little of the work and returns true while there is
 * more (so that a device can make it between frames); `samples` is the sound once there is not.
 */
export class HullSound {
    /**
     * @param {object} options
     * @param {'texture' | 'groan'} options.kind
     * @param {number} options.seconds how long it is: a texture's round, or a groan with its ringing out
     * @param {number} options.seed which one of all the sounds it could be
     * @param {number} [options.sampleRate]
     */
    constructor({ kind, seconds, seed, sampleRate = HULL_SAMPLE_RATE }) {
        this.kind = kind;
        this.sampleRate = sampleRate;
        this.random = chanceFrom(seed);
        const isTexture = kind === 'texture';
        /** Numbers in the sound, and until when the force is on: all the way round for a texture, which has no end. */
        this.length = Math.floor(seconds * sampleRate);
        this.forced = isTexture ? this.length : Math.max(1, this.length - Math.floor(RING_OUT * sampleRate));
        this.work = new Float32Array(this.length);
        this.note = new Float32Array(this.length);
        this.swell = new Float32Array(this.length);
        this.force = null;
        this.next = 0;
        this.samples = null;
        /** A groan's last word: the notes that swell as the force lets go, and are left ringing. */
        const first = Math.floor(this.random() * SINGERS.length);
        this.singers = isTexture ? [] : [SINGERS[first], SINGERS[(first + 1 + Math.floor(this.random() * (SINGERS.length - 1))) % SINGERS.length]];
    }

    get done() {
        return this.samples !== null;
    }

    /** Does the next piece of the work. Returns true while there is more to do. */
    step() {
        if (this.done) return false;
        if (!this.force) this.force = this.makeForce();
        else if (this.next < HULL_MODES.length) this.addNote(HULL_MODES[this.next++]);
        else this.finish();
        return !this.done;
    }

    /** Does all of it at once. */
    finishNow() {
        while (this.step());
        return this.samples;
    }

    /**
     * The force on the hull, number by number: noise - there is no rhythm in it - times how hard
     * it is pushing. A texture's push wanders; a groan's comes up, labours unevenly and lets go.
     */
    makeForce() {
        const { length, forced, sampleRate, random, kind } = this;
        const round = kind === 'texture';
        const force = new Float32Array(length);
        // How hard, as a line through points about a fifth of a second apart (a texture's last point is its first again).
        const count = Math.max(2, Math.round(forced / (sampleRate * 0.2)));
        const pace = forced / count;
        const points = Array.from({ length: count + 1 }, () => 0.45 + 0.55 * random());
        if (round) points[count] = points[0];
        const rise = Math.floor(sampleRate * (0.35 + 0.3 * random()));
        const letGo = Math.floor(sampleRate * LET_GO);
        for (let i = 0; i < forced; i++) {
            const at = i / pace;
            const index = Math.min(count - 1, Math.floor(at));
            let push = points[index] + (points[index + 1] - points[index]) * smooth(at - index);
            if (!round) push *= smooth(i / rise) * smooth((forced - i) / letGo);
            force[i] = (random() * 2 - 1) * push;
        }
        return force;
    }

    /**
     * One note of the hull, sounded by the force and added to the sound: it takes more of the
     * force at some moments than at others (that is what shifts the colour of the whole), and
     * rings on by itself after each.
     */
    addNote([pitch, level, width]) {
        const { length, forced, sampleRate, random, force, note, swell, work, kind } = this;
        const round = kind === 'texture';
        // How much of the force it takes: a little always, and now and then a great deal for a second or so.
        const least = 0.12 + 0.2 * random();
        swell.fill(least);
        const seconds = forced / sampleRate;
        const heaves = Math.max(1, Math.round(seconds * (0.45 + 0.5 * random())));
        for (let h = 0; h < heaves; h++) {
            const span = Math.floor(sampleRate * (0.5 + 1.1 * random()));
            const from = Math.floor(random() * forced - span * 0.3);
            const height = 0.6 + 1.2 * random();
            for (let i = from; i < from + span; i++) {
                // (A texture's heave that runs off its end comes in again at its beginning.)
                const at = round ? ((i % forced) + forced) % forced : i;
                if (at < 0 || at >= forced) continue;
                swell[at] += height * 0.5 * (1 - Math.cos(2 * Math.PI * (i - from) / span));
            }
        }
        // One of those a groan ends on takes all it can get as the force lets go.
        if (this.singers.includes(pitch)) {
            const span = Math.floor(sampleRate * 1.3);
            for (let i = Math.max(0, forced - span); i < forced; i++) swell[i] += 5 * smooth((i - (forced - span)) / (span * 0.7));
        }
        // The note itself: it answers the force at its own pitch and dies away at its own rate.
        const r = Math.exp(-Math.PI * width / sampleRate);
        const a = 2 * r * Math.cos(2 * Math.PI * pitch / sampleRate);
        const b = r * r;
        let last = 0;
        let before = 0;
        // A texture is already ringing when it begins - with what the end of its round left - so that its end runs into its start.
        if (round) {
            for (let i = Math.max(0, length - Math.floor(RING_OUT * 2 * sampleRate)); i < length; i++) {
                const now = force[i] * swell[i] + a * last - b * before;
                before = last;
                last = now;
            }
        }
        let power = 0;
        for (let i = 0; i < length; i++) {
            const now = force[i] * swell[i] + a * last - b * before;
            before = last;
            last = now;
            note[i] = now;
            power += now * now;
        }
        const scale = 10 ** (level / 20) / Math.sqrt(power / length + 1e-20);
        for (let i = 0; i < length; i++) work[i] += note[i] * scale;
    }

    /** Sets how loud the whole is: as loud as can be without clipping. */
    finish() {
        const { length, work } = this;
        let peak = 0;
        for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(work[i]));
        const scale = peak > 0 ? 0.9 / peak : 0;
        for (let i = 0; i < length; i++) work[i] *= scale;
        this.samples = work;
        this.work = null;
        this.note = null;
        this.swell = null;
        this.force = null;
    }
}

/** What a device makes for itself, once: the steady strain, and a handful of different groans. */
export const HULL_SOUNDS = Object.freeze([
    { kind: 'texture', seconds: 8, seed: 11 },
    { kind: 'groan', seconds: 6.2, seed: 21 },
    { kind: 'groan', seconds: 5.2, seed: 22 },
    { kind: 'groan', seconds: 7, seed: 23 },
    { kind: 'groan', seconds: 4.8, seed: 24 },
]);

/**
 * The making of all of them, a little at a time: `work(milliseconds)` goes on for about that
 * long and returns true once everything is made (`texture`, `groans`).
 */
export class HullSoundWorks {
    /** @param {() => number} [now] a clock in milliseconds */
    constructor(now = () => performance.now()) {
        this.now = now;
        this.sounds = HULL_SOUNDS.map((sound) => new HullSound(sound));
        this.at = 0;
    }

    get done() {
        return this.at >= this.sounds.length;
    }

    work(milliseconds) {
        const until = this.now() + milliseconds;
        while (!this.done) {
            if (!this.sounds[this.at].step()) this.at += 1;
            if (this.now() >= until) break;
        }
        return this.done;
    }

    get texture() {
        return this.sounds.find((sound) => sound.kind === 'texture').samples;
    }

    get groans() {
        return this.sounds.filter((sound) => sound.kind === 'groan').map((sound) => sound.samples);
    }
}
