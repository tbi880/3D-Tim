import { CHAT_CHANNEL, isChatChannel } from '../net/match/chat.js';
import { VOICE } from '../net/match/voice.js';

/** How the microphone stands. */
export const MIC = Object.freeze({
    /** Not asked for yet: the browser asks the player the first time they press the key. */
    IDLE: 'idle',
    /** The browser is asking the player. */
    ASKING: 'asking',
    /** Granted, and ready. */
    LIVE: 'live',
    /** The player, or the browser's settings, said no. */
    DENIED: 'denied',
    /** There is none, or no way of using one here (no radio: single player, a test). */
    UNAVAILABLE: 'unavailable',
});

/** Why the player is not speaking although they pressed the key (`notice.reason`; the host's VOICE_REFUSAL values too). */
export const VOICE_NOTICE = Object.freeze({
    DENIED: 'denied',
    UNAVAILABLE: 'unavailable',
    OFFLINE: 'offline',
});

/** Seconds a notice stays up. */
const NOTICE_SECONDS = 4;
/** A microphone that took longer than this to be had was asked for on screen, by the browser (seconds). */
const PROMPT_SECONDS = 0.7;
/** Seconds between two looks at the links: one that has just opened gets the microphone, or is listened to. */
const SYNC_SECONDS = 1;

const defaultNow = () => performance.now() / 1000;

/**
 * A player's end of the talking aloud in a match (net/match/voice.js): the key they hold to
 * speak, the microphone, who is speaking to them - and the two switches that are theirs
 * alone: voice on or off, and whether they listen to the open channel.
 *
 * It decides; the `radio` does (net/voice/VoiceRadio.js: the microphone, and the sound of
 * the other devices). The order of things when the player holds the key:
 *
 *   press(channel)   the microphone is asked for if it has not been (the browser's own
 *                    question: once it is answered the player presses again), then the host
 *                    is asked (`send`), and reminded every VOICE.refresh seconds
 *   heard(...)       the host answers: this player is on the air to these devices - only now
 *                    is the microphone put on those links - or is not (shot down)
 *   release()        the microphone is taken off every link at once, and the host told
 *
 * And for everybody else: `heard` says who is speaking to this player; the radio plays that
 * player's device for as long as the host says so (and for VOICE.timeout seconds at most
 * without word of them), unless this player has muted them, switched voice off, or - for
 * the open channel - does not listen to it.
 *
 * `onChange` is given the state as plain data whenever it changes (the store's `voice`):
 *   { enabled, hearAll, mic, pressing, onAir, talkers: [{ id, channel }], notice }
 */
export class MatchVoice {
    /**
     * @param {object} params
     * @param {(state: object) => void} params.onChange
     * @param {(channel: string | null) => boolean} params.send tells the match's host the player is speaking on
     *        `channel`, or has stopped (null); false if there is nobody to tell
     * @param {(playerId: string) => boolean} [params.isMuted] whether the player has muted that one (state/MatchChat.js)
     * @param {() => number} [params.now] clock in seconds
     */
    constructor({ onChange, send, isMuted = () => false, now = defaultNow }) {
        this.onChange = onChange;
        this.send = send;
        this.isMuted = isMuted;
        this.now = now;
        /** The device's microphone and loudspeaker (net/voice/VoiceRadio.js), or null where there is none. */
        this.radio = null;
        this.enabled = true;
        this.hearAll = true;
        /** The game's sound is off altogether (the player's setting): nobody is played. */
        this.silenced = false;
        this.mic = MIC.UNAVAILABLE;
        /** The channel whose key the player is holding, or null. */
        this.pressing = null;
        /** The channel the host has this player speaking on, and the players whose devices hear them. */
        this.onAir = null;
        this.targets = [];
        /** Who is speaking to this player: id -> { channel, until }. */
        this.talkers = new Map();
        this.notice = null;
        this.refreshIn = 0;
        this.syncIn = 0;
        this.lastPublished = '';
    }

    get state() {
        return {
            enabled: this.enabled,
            hearAll: this.hearAll,
            mic: this.mic,
            pressing: this.pressing,
            onAir: this.onAir,
            talkers: [...this.talkers].map(([id, { channel }]) => ({ id, channel })),
            notice: this.notice ? { reason: this.notice.reason } : null,
        };
    }

    publish() {
        const { state } = this;
        const signature = JSON.stringify(state);
        if (signature === this.lastPublished) return;
        this.lastPublished = signature;
        this.onChange(state);
    }

    /** Gives this end its microphone and loudspeaker, or (null) takes them away. */
    setRadio(radio) {
        if (this.radio === radio) return;
        this.stop(false);
        this.radio?.release();
        this.radio = radio;
        this.mic = radio ? MIC.IDLE : MIC.UNAVAILABLE;
        this.publish();
    }

    /** The player's own switches (saved with their settings). */
    configure({ enabled = this.enabled, hearAll = this.hearAll, silenced = this.silenced }) {
        this.enabled = Boolean(enabled);
        this.hearAll = Boolean(hearAll);
        this.silenced = Boolean(silenced);
        if (!this.enabled) this.stop(true);
        this.applyGates();
        this.publish();
    }

    /** The player holds the key to speak on `channel` (CHAT_CHANNEL). */
    press(channel) {
        if (!isChatChannel(channel) || this.pressing === channel || !this.enabled) return;
        if (this.pressing !== null) this.stop(true);
        if (!this.radio) {
            this.tell(VOICE_NOTICE.UNAVAILABLE);
            return;
        }
        this.notice = null;
        this.pressing = channel;
        if (this.mic === MIC.LIVE) this.ask();
        else if (this.mic !== MIC.ASKING) this.askForMicrophone();
        this.publish();
    }

    /** The player has let go of the key. */
    release() {
        if (this.pressing === null) return;
        this.stop(true);
        this.publish();
    }

    askForMicrophone() {
        const { radio } = this;
        const askedAt = this.now();
        this.mic = MIC.ASKING;
        radio.prepare().then((answer) => {
            if (this.radio !== radio) return;
            this.mic = answer;
            if (answer !== MIC.LIVE) {
                this.pressing = null;
                this.tell(answer === MIC.DENIED ? VOICE_NOTICE.DENIED : VOICE_NOTICE.UNAVAILABLE);
                return;
            }
            // Answered at once, the browser had nothing to ask (it was allowed before): the player is
            // still holding the key, and speaks. If it did ask, its question took the key press with it -
            // the key may have come up unseen - so the player presses again.
            if (this.pressing !== null && this.now() - askedAt <= PROMPT_SECONDS) this.ask();
            else this.pressing = null;
            this.publish();
        });
    }

    /** Asks the host to put the player on the air (or reminds it that they still are). */
    ask() {
        this.refreshIn = VOICE.refresh;
        if (this.send(this.pressing)) return;
        this.pressing = null;
        this.offAir();
        this.tell(VOICE_NOTICE.OFFLINE);
    }

    /** Off the air at once: the microphone leaves every link. With `say`, the host is told. */
    stop(say) {
        const wasAsked = this.pressing !== null && this.mic === MIC.LIVE;
        this.pressing = null;
        this.offAir();
        if (say && wasAsked) this.send(null);
    }

    offAir() {
        this.onAir = null;
        this.targets = [];
        this.radio?.setTargets(null);
    }

    tell(reason) {
        this.notice = { reason, until: this.now() + NOTICE_SECONDS };
        this.publish();
    }

    /**
     * The host's word about a speaker (net/match/voice.js `sanitizeVoiceEvent`): about this
     * player (`localPlayerId`), whether and to whom they are on the air; about another, that
     * they are speaking to this player, or have stopped.
     */
    heard({ id, channel, to, why }, localPlayerId) {
        if (id === localPlayerId) {
            if (channel !== null && channel === this.pressing && this.mic === MIC.LIVE) {
                this.onAir = channel;
                this.targets = to ?? [];
                this.radio?.setTargets(this.targets);
            } else {
                // Stopped by the host (shot down mid-sentence), refused, or an answer that comes after the key was let go.
                if (channel === null && this.pressing !== null) this.pressing = null;
                this.offAir();
                if (why) this.notice = { reason: why, until: this.now() + NOTICE_SECONDS };
            }
        } else if (channel === null) {
            this.talkers.delete(id);
            this.applyGates();
        } else {
            this.talkers.set(id, { channel, until: this.now() + VOICE.timeout });
            this.applyGates();
        }
        this.publish();
    }

    /** The players the radio plays: those speaking to this player whom they have a mind to hear. */
    audible() {
        if (!this.enabled || this.silenced) return [];
        return [...this.talkers].filter(([id, { channel }]) => !this.isMuted(id) && (channel !== CHAT_CHANNEL.ALL || this.hearAll)).map(([id]) => id);
    }

    /** Opens and shuts the other devices' sound to match who is speaking. (Also when the player mutes somebody.) */
    applyGates() {
        this.radio?.setAudible(this.audible());
    }

    update(dt) {
        const now = this.now();
        let changed = false;
        for (const [id, talker] of this.talkers) {
            if (now < talker.until) continue;
            this.talkers.delete(id);
            changed = true;
        }
        if (this.notice && now >= this.notice.until) {
            this.notice = null;
            changed = true;
        }
        if (this.pressing !== null && this.mic === MIC.LIVE) {
            this.refreshIn -= dt;
            if (this.refreshIn <= 0) this.ask();
        }
        this.syncIn -= dt;
        if (changed || this.syncIn <= 0) {
            this.syncIn = SYNC_SECONDS;
            this.radio?.setTargets(this.onAir !== null ? this.targets : null);
            this.applyGates();
        }
        if (changed) this.publish();
    }

    /** The match is over: off the air, nobody speaking, and the microphone given back to the browser. */
    reset() {
        this.stop(false);
        this.talkers.clear();
        this.notice = null;
        this.radio?.release();
        if (this.radio) this.mic = MIC.IDLE;
        this.publish();
    }
}
