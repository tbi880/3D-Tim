import { PLANET_STATUS } from '../battleRoyale/collapse.js';

/**
 * The clock of a conquest match: it counts down to the moment the match is settled, and
 * that is all it does. It answers everything the evacuation's rules ask their collapse clock
 * (modes/battleRoyale/collapse.js CollapseClock) - no planet ever falls in, there is no last
 * stand - so those rules run on it as they are.
 */
export class ConquestClock {
    /**
     * @param {object} params
     * @param {number} params.seconds how long the match lasts (CONQUEST.seconds)
     * @param {number} [params.timeScale] multiplies it (a match's pace)
     */
    constructor({ seconds, timeScale = 1 }) {
        /** When the match is settled, in seconds since the ships entered the system. */
        this.endsAt = seconds * timeScale;
        this.time = 0;
    }

    /** The timetable, to be handed to another device (see `resume`). */
    capture() {
        return { endsAt: this.endsAt };
    }

    /** A clock that goes on from a captured timetable, or null if `data` is not one. */
    static resume(data) {
        if (!Number.isFinite(data?.endsAt) || data.endsAt <= 0) return null;
        const clock = new ConquestClock({ seconds: data.endsAt });
        return clock;
    }

    /** Moves the clock to `time` (seconds since the match started). */
    advanceTo(time) {
        this.time = time;
    }

    /** Seconds until the match is settled (0 once it is time). */
    get left() {
        return Math.max(0, this.endsAt - this.time);
    }

    // ---- What the evacuation's rules ask of a collapse clock: nothing ever falls in ------------

    statusOf() {
        return PLANET_STATUS.SAFE;
    }

    secondsToChange() {
        return null;
    }

    secondsToSwallowed() {
        return null;
    }

    secondsSinceSwallowed() {
        return null;
    }

    timetableOf() {
        return null;
    }

    get finalStand() {
        return false;
    }

    get finalStandLeft() {
        return null;
    }
}
