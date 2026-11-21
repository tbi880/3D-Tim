/**
 * What the players of a match say to each other, in writing: the rules both ends go by.
 *
 * A player says something on one of two channels - to their own side, or to everybody in
 * the system. Their device sends it to the host (`MSG.CHAT`, net/protocol.js); the host
 * checks it, works out who may hear it from the side the speaker is on NOW (the game mode's
 * `sideOf`), and puts it on those players' message feeds as a line of type `FEED_TYPE.CHAT`
 * (net/match/feed.js, `MatchServer.say`). So a device cannot speak on another side's channel
 * or under another name: it never says who it is or who is to hear it, only what it says.
 *
 * What is said is either a text the player typed, or one of a few ready phrases
 * (`CHAT_PHRASES`) sent by its id - a headset has no keyboard, and a phrase is read by
 * everyone in their own language (ui/feedText.js).
 *
 * Nothing said is kept anywhere but on the devices it was shown on, for as long as their
 * match lasts (state/MatchChat.js).
 */

export const CHAT_CHANNEL = Object.freeze({
    /** The speaker's own side: only its players hear it. */
    TEAM: 'team',
    /** Everybody in the system, whatever their side. */
    ALL: 'all',
});

const CHANNELS = new Set(Object.values(CHAT_CHANNEL));

export const isChatChannel = (channel) => CHANNELS.has(channel);

/**
 * The ready phrases, by id; their words are `mp.chat.phrase.<id>` (i18n). The order is the
 * order they are offered in. An id may be added at the end; one that is taken away would
 * leave an older build's phrase unsaid, no worse.
 */
export const CHAT_PHRASES = Object.freeze(['help', 'attack', 'defend', 'retreat', 'enemy', 'coming', 'roger', 'thanks']);

const PHRASES = new Set(CHAT_PHRASES);

export const isChatPhrase = (phrase) => PHRASES.has(phrase);

export const CHAT = Object.freeze({
    /** Longest text, in characters (code points) - after it has been tidied. */
    maxLength: 120,
    /**
     * A player may say `burst` things in any `window` seconds; more than that is not passed
     * on. The device knows the same numbers and does not send what would be dropped.
     */
    burst: 5,
    window: 10,
    /** Lines a device keeps to read back while the chat is open (state/MatchChat.js). */
    history: 30,
});

// Everything that is not for reading: C0 and C1 controls, zero-width and bidirectional
// marks (a line must not be able to rewrite the look of the one beside it), line and
// paragraph separators, the byte order mark.
// eslint-disable-next-line no-control-regex -- the control characters are what it is looking for
const UNREADABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/**
 * A text as it may be said: one line, nothing in it but what can be read, no longer than
 * `CHAT.maxLength`. Null if nothing is left of it, or it was not text to begin with.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function cleanChatText(raw) {
    if (typeof raw !== 'string') return null;
    const tidy = raw.replace(UNREADABLE, ' ').replace(/\s+/g, ' ').trim();
    if (tidy.length === 0) return null;
    // By code point: a cut must not leave half of a character behind.
    const points = Array.from(tidy);
    return points.length <= CHAT.maxLength ? tidy : points.slice(0, CHAT.maxLength).join('').trimEnd();
}

/**
 * What was said, in a known shape: `{ text, phrase }` with exactly one of them set - a
 * tidied text, or a phrase this build knows. Null for anything else.
 * @param {unknown} text @param {unknown} phrase
 */
export function cleanChatBody(text, phrase) {
    if (phrase != null) return text == null && isChatPhrase(phrase) ? { text: null, phrase } : null;
    const tidy = cleanChatText(text);
    return tidy === null ? null : { text: tidy, phrase: null };
}

/**
 * Keeps one speaker from flooding the others: at most `burst` lines in any `window` seconds.
 * The host has one for each player; a device has one for itself, so that it can say "wait"
 * instead of sending what the host would drop.
 */
export class ChatLimiter {
    /** @param {object} [limits] `burst` and `window` (seconds); default: CHAT's */
    constructor({ burst = CHAT.burst, window = CHAT.window } = {}) {
        this.burst = burst;
        this.window = window;
        /** When (the caller's clock, seconds) each of the last few lines was said. */
        this.said = [];
    }

    /** Seconds from `now` until the speaker may say something again (0: now). */
    waitAt(now) {
        this.forget(now);
        return this.said.length < this.burst ? 0 : Math.max(0, this.said[0] + this.window - now);
    }

    /** Counts a line said at `now`. Returns false - and counts nothing - if it is one too many. */
    take(now) {
        if (this.waitAt(now) > 0) return false;
        this.said.push(now);
        return true;
    }

    forget(now) {
        // (A clock that went back - a match taken over by another device - forgets everything.)
        this.said = this.said.filter((at) => at <= now && now - at < this.window);
    }
}

/**
 * Who hears a line: on the side's channel the players of the speaker's side (a speaker of no
 * side is heard by nobody but themself), on the open channel everybody. Computer-flown
 * players are never told: nobody is there to read it.
 * @param {Iterable<object>} pilots the match's pilots (`{ id, bot }`)
 * @param {object} speaker one of them
 * @param {string} channel CHAT_CHANNEL
 * @param {(pilot: object) => string | null} sideOf the side a pilot is on now
 * @returns {object[]}
 */
export function chatAudience(pilots, speaker, channel, sideOf) {
    const people = [...pilots].filter((pilot) => !pilot.bot);
    if (channel === CHAT_CHANNEL.ALL) return people;
    const side = sideOf(speaker);
    return people.filter((pilot) => pilot === speaker || (side !== null && sideOf(pilot) === side));
}
