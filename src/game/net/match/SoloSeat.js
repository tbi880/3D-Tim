import { WORLD } from '../../config/gameConfig.js';
import { HostSeat } from './HostSeat.js';

/**
 * A clock that only moves when it is told to: seconds of match played, not seconds gone by.
 * @returns {{ now: () => number, advance: (seconds: number) => void }}
 */
export function createSteppedClock() {
    let time = 0;
    return {
        now: () => time,
        advance(seconds) {
            time += seconds;
        },
    };
}

/**
 * The seat of a match with nobody else in it (a training match: lobby/LanMultiplayer.js
 * `startTraining`): the server and the player's own client on one device, as in HostSeat, and
 * no other device anywhere.
 *
 * Nobody waits on such a match, so it can stand still - for a card that teaches something
 * (state/MatchCoach.js), for the menu - and go on from where it was. That is what its clock is
 * for: the server and the client are both given `clock.now`, and it moves only as the seat is
 * updated. To either of them a match that stood still for a minute lost no time at all.
 *
 * It plugs into GameSession.beginMatch like any other seat.
 */
export class SoloSeat extends HostSeat {
    /**
     * @param {object} params HostSeat's (`server`, `createClient`, `localPlayerId`), and:
     * @param {{ now: () => number, advance: (seconds: number) => void }} params.clock the clock the
     *        server and the client were built on (createSteppedClock)
     */
    constructor({ clock, ...seat }) {
        super(seat);
        this.clock = clock;
    }

    /** Nobody else is kept waiting when this page is not drawn: the match simply stands still (lobby/hostHeartbeat.js). */
    get isHost() {
        return false;
    }

    /** True: the game may stop this match and go on with it later (GameSession `canFreeze`). */
    get solo() {
        return true;
    }

    /** The side the player asked to try, if this is a training match (the match's `settings.training`); else null. */
    get training() {
        return this.client.info.settings.training ?? null;
    }

    /** The match's state as the player's device has it (net/match/matchState.js), or null before the host's first word. */
    get state() {
        return this.client.state;
    }

    update(dt, controls) {
        // A frame that took long is a match that ran slow, not one that leapt ahead.
        const step = Math.min(dt, WORLD.maxStep);
        this.clock.advance(step);
        super.update(step, controls);
    }
}
