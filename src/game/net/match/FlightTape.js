/**
 * The last seconds of a pilot's flight, kept on their own device so that the end of it can be
 * shown again once the ship is lost (ClientMatch `beginReplay`: the death replay).
 *
 * Nothing is asked of the host for it and nothing more travels: the tape holds what the host
 * told this device anyway - its snapshots, as they came, and the events of the place (ships
 * arriving and lost, hits, shots, abilities) - and, twice a second, a description of the place
 * as this device shows it at that moment (a "keyframe": every ship there, every shot in
 * flight, the rocks still standing). A replay builds the place from a keyframe and feeds what came after it through
 * the machinery that showed it the first time, so it is the same picture again.
 *
 * It rolls only while the pilot has a ship: it starts with the ship (`start`), keeps the last
 * `seconds` and lets go of what is older, and when the ship is destroyed (`lost`) runs on for
 * `tail` seconds - the blast, the wreck - and then stands still, kept until the pilot has a
 * ship again. A place that is left (a jump, another host) ends it: what was rolling is wiped,
 * what was running out is kept as far as it got (`stop`).
 *
 * Time on the tape is the device's own, counted in the frames the match ran (`advance`).
 * What it costs: a small description of the place twice a second while flying, and about ten
 * seconds of packets kept instead of dropped - a few hundred kilobytes.
 */

export const TAPE = Object.freeze({
    /** Seconds of flight kept before the ship is lost (a little more is shown: a replay starts at a keyframe). */
    seconds: 10,
    /** Seconds the tape runs on after the ship is lost. */
    tail: 2.5,
    /** Seconds between keyframes. */
    keyframeEvery: 0.5,
    /** Seconds of snapshots kept from before the keyframe a replay starts at, so its ships are moving from the first frame. */
    lead: 0.3,
});

export const TAPE_STATE = Object.freeze({
    /** Nothing on it, nothing being taken. */
    IDLE: 'idle',
    /** The pilot is flying: the last seconds are kept. */
    ROLLING: 'rolling',
    /** The ship is lost: running on for the tail. */
    ENDING: 'ending',
    /** Finished and standing still: there to be watched. */
    KEPT: 'kept',
});

export class FlightTape {
    /** @param {{ seconds?: number, tail?: number, keyframeEvery?: number, lead?: number }} [tuning] TAPE */
    constructor({ seconds = TAPE.seconds, tail = TAPE.tail, keyframeEvery = TAPE.keyframeEvery, lead = TAPE.lead } = {}) {
        this.seconds = seconds;
        this.tail = tail;
        this.keyframeEvery = keyframeEvery;
        this.lead = lead;
        this.state = TAPE_STATE.IDLE;
        /** Seconds since the tape started rolling. */
        this.time = 0;
        this.nextKeyframeAt = 0;
        /** `{ at, sectorId, ships, shots, rocks }` (ClientMatch `describePlace`), oldest first. */
        this.keyframes = [];
        /** What the host said, in the order it was heard: `{ at, snapshot }` (the packet) or `{ at, event }` (a batch entry). */
        this.items = [];
        /** When the ship was lost, and by the tape's end; null while it flies. */
        this.lostAt = null;
        this.endsAt = null;
        /** The host's id of the ship that was lost, and of the ship that destroyed it (0: none did). */
        this.shipId = 0;
        this.killerId = 0;
    }

    get rolling() {
        return this.state === TAPE_STATE.ROLLING;
    }

    /** True while what the host says is being kept. */
    get recording() {
        return this.state === TAPE_STATE.ROLLING || this.state === TAPE_STATE.ENDING;
    }

    /** True once a ship has been lost on it: there is something to watch. */
    get hasClip() {
        return this.state === TAPE_STATE.ENDING || this.state === TAPE_STATE.KEPT;
    }

    wipe() {
        this.time = 0;
        this.nextKeyframeAt = 0;
        this.keyframes = [];
        this.items = [];
        this.lostAt = null;
        this.endsAt = null;
        this.shipId = 0;
        this.killerId = 0;
    }

    /** The pilot has a ship: the tape rolls from here, and whatever was kept of the last one is gone. */
    start() {
        this.wipe();
        this.state = TAPE_STATE.ROLLING;
    }

    /**
     * The place the tape was taken at is no longer the one this device shows: a tape still
     * rolling is of no use (its ships are gone with the place) and is wiped; one that was
     * running out ends here; one that is kept stays.
     */
    stop() {
        if (this.state === TAPE_STATE.ROLLING) {
            this.wipe();
            this.state = TAPE_STATE.IDLE;
        } else if (this.state === TAPE_STATE.ENDING) {
            this.finish();
        }
    }

    /** Forgets everything. */
    discard() {
        this.wipe();
        this.state = TAPE_STATE.IDLE;
    }

    /** A snapshot packet from the host, as it came (it is not changed, only kept). */
    snapshot(data) {
        if (this.recording) this.items.push({ at: this.time, snapshot: data, event: null });
    }

    /** An event of the place (a WORLD_EVENT batch entry), as it came. */
    event(entry) {
        if (this.recording) this.items.push({ at: this.time, snapshot: null, event: entry });
    }

    /**
     * The pilot's ship has been destroyed: the tape is cut to the last `seconds` before this
     * moment (from the newest keyframe that is at least that old, or the first there is) and
     * runs on for the tail.
     * @param {number} shipId the host's id of the ship
     * @param {number} killerId the host's id of the ship that did it, 0 for none
     */
    lost(shipId, killerId) {
        if (this.state !== TAPE_STATE.ROLLING || this.keyframes.length === 0) return;
        this.state = TAPE_STATE.ENDING;
        this.lostAt = this.time;
        this.endsAt = this.time + this.tail;
        this.shipId = shipId;
        this.killerId = killerId || 0;
        this.trim();
    }

    /** Ends a tape that is running out here and now: it is there to be watched as far as it got. */
    finish() {
        if (this.state !== TAPE_STATE.ENDING) return;
        this.endsAt = Math.min(this.endsAt, this.time);
        this.state = TAPE_STATE.KEPT;
    }

    /**
     * A frame of the match has been shown. While the pilot flies, a keyframe is taken when one
     * is due (`describe()` returns the place as it stands: `{ sectorId, ships, shots, rocks }`) and
     * what is older than the tape keeps is let go of.
     * @param {number} dt seconds
     * @param {() => object} describe
     */
    advance(dt, describe) {
        if (this.state === TAPE_STATE.ROLLING) {
            this.time += dt;
            if (this.time < this.nextKeyframeAt) return;
            this.nextKeyframeAt = this.time + this.keyframeEvery;
            this.keyframes.push({ at: this.time, ...describe() });
            this.trim();
        } else if (this.state === TAPE_STATE.ENDING) {
            this.time += dt;
            if (this.time >= this.endsAt) this.finish();
        }
    }

    /** Lets go of the keyframes a replay would no longer start at, and of what was heard before the one it would. */
    trim() {
        const { keyframes, items } = this;
        const from = (this.lostAt ?? this.time) - this.seconds;
        let drop = 0;
        while (drop + 1 < keyframes.length && keyframes[drop + 1].at <= from) drop += 1;
        if (drop > 0) keyframes.splice(0, drop);
        const keep = keyframes[0].at - this.lead;
        let old = 0;
        while (old < items.length && items[old].at < keep) old += 1;
        if (old > 0) items.splice(0, old);
    }

    /**
     * What there is to watch, or null: the keyframe to build the place from, what was heard
     * since (and, before `from`, the few snapshots of the lead), and the times - on the tape's
     * own clock - it starts, the ship is lost and it ends.
     * @returns {{ start: object, items: object[], from: number, lostAt: number, until: number, shipId: number, killerId: number } | null}
     */
    get clip() {
        if (!this.hasClip) return null;
        const start = this.keyframes[0];
        return { start, items: this.items, from: start.at, lostAt: this.lostAt, until: this.endsAt, shipId: this.shipId, killerId: this.killerId };
    }
}
