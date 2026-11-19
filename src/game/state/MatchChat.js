import { CHAT, CHAT_CHANNEL, ChatLimiter, cleanChatBody, isChatChannel } from '../net/match/chat.js';

/** Why something was not said (`MatchChat.say`'s `reason`). */
export const CHAT_REFUSAL = Object.freeze({
    /** There was nothing in it to say. */
    EMPTY: 'empty',
    /** The player has said a lot in a short time: `seconds` until they may again. */
    WAIT: 'wait',
    /** There is no match, or no link to its host just now. */
    OFFLINE: 'offline',
    /** Nothing sent from where the player is reaches anybody (the game mode's `cutOff`: inside a black hole). */
    CUT_OFF: 'cutOff',
});

const defaultNow = () => performance.now() / 1000;

/**
 * A player's end of the talk in a match (net/match/chat.js): the channel they speak on, the
 * window they type in (open or not - the page's ui/multiplayer/ChatPanel.jsx, the headset's
 * menu in xr/VRMatchMenu.js), the last lines said - to read back while it is open, since the
 * message feed takes each down after a few seconds - and the players they do not want to hear.
 *
 * What is said goes to the host (`send`); it is on screen once the host has passed it on, like
 * everybody else's (`hear`, from ClientMatch). A muted player's lines are dropped here, on this
 * device: the host and the other players know nothing of it.
 *
 * `onChange` is given the whole state as plain data whenever any of it changes (the store's `chat`):
 *   { open, channel, history: [{ id, from, channel, text, phrase, you }], muted: [playerId], notice }
 * `notice` is why the last thing was not said (`{ reason, seconds }`), or null.
 */
export class MatchChat {
    /**
     * @param {object} params
     * @param {(state: object) => void} params.onChange
     * @param {(channel: string, body: { text: string | null, phrase: string | null }) => boolean} params.send
     *        hands a line to the match's host; false if there is nobody to hand it to
     * @param {() => boolean} [params.cutOff] true while nothing the player sends would reach anybody:
     *        it is not sent, and they are told why
     * @param {() => number} [params.now] clock in seconds
     */
    constructor({ onChange, send, cutOff = () => false, now = defaultNow }) {
        this.onChange = onChange;
        this.send = send;
        this.cutOff = cutOff;
        this.now = now;
        this.limiter = new ChatLimiter();
        this.isOpen = false;
        this.channel = CHAT_CHANNEL.TEAM;
        this.history = [];
        /** Ids of the players this one does not want to hear. Kept from match to match while the page is open. */
        this.muted = new Set();
        this.notice = null;
        this.nextId = 1;
    }

    get state() {
        return { open: this.isOpen, channel: this.channel, history: this.history, muted: [...this.muted], notice: this.notice };
    }

    publish() {
        this.onChange(this.state);
    }

    /** Opens the window to type in (or the headset's menu of phrases), on `channel` if one is given. */
    open(channel = null) {
        if (isChatChannel(channel)) this.channel = channel;
        if (this.isOpen && channel === null) return;
        this.isOpen = true;
        this.notice = null;
        this.publish();
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.notice = null;
        this.publish();
    }

    setChannel(channel) {
        if (!isChatChannel(channel) || channel === this.channel) return;
        this.channel = channel;
        this.publish();
    }

    /** The side's channel if the open one is chosen, and the other way round. */
    switchChannel() {
        this.setChannel(this.channel === CHAT_CHANNEL.TEAM ? CHAT_CHANNEL.ALL : CHAT_CHANNEL.TEAM);
    }

    /**
     * Says something on the chosen channel: a text, or a ready phrase by its id.
     * @param {{ text?: string, phrase?: string }} said
     * @returns {{ ok: true } | { ok: false, reason: string, seconds?: number }}
     */
    say({ text = null, phrase = null }) {
        const body = cleanChatBody(text, phrase);
        if (!body) return this.refuse({ reason: CHAT_REFUSAL.EMPTY });
        if (this.cutOff()) return this.refuse({ reason: CHAT_REFUSAL.CUT_OFF });
        const now = this.now();
        const wait = this.limiter.waitAt(now);
        if (wait > 0) return this.refuse({ reason: CHAT_REFUSAL.WAIT, seconds: Math.ceil(wait) });
        if (!this.send(this.channel, body)) return this.refuse({ reason: CHAT_REFUSAL.OFFLINE });
        this.limiter.take(now);
        if (this.notice) {
            this.notice = null;
            this.publish();
        }
        return { ok: true };
    }

    refuse(notice) {
        // (Nothing to say is no news: the window just stays as it is.)
        if (notice.reason !== CHAT_REFUSAL.EMPTY) {
            this.notice = notice;
            this.publish();
        }
        return { ok: false, ...notice };
    }

    /**
     * A line the host passed on, as this player reads it (net/match/feed.js `readFor`).
     * Returns false if it is from a player this one has muted: it is not to be shown anywhere.
     */
    hear(line) {
        if (this.muted.has(line.from.id)) return false;
        const { from, channel, text, phrase, you } = line;
        this.history = [...this.history, { id: this.nextId++, from, channel, text, phrase, you }].slice(-CHAT.history);
        this.publish();
        return true;
    }

    isMuted(playerId) {
        return this.muted.has(playerId);
    }

    /** Stops hearing a player, or hears them again. What they said before stays in the history. */
    setMuted(playerId, muted) {
        if (typeof playerId !== 'string' || this.muted.has(playerId) === muted) return;
        if (muted) this.muted.add(playerId);
        else this.muted.delete(playerId);
        this.publish();
    }

    /** The match is over: nothing of what was said in it is kept. */
    reset() {
        this.isOpen = false;
        this.channel = CHAT_CHANNEL.TEAM;
        this.history = [];
        this.notice = null;
        this.limiter = new ChatLimiter();
        this.publish();
    }
}
