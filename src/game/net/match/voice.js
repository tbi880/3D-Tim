import { isChatChannel } from './chat.js';

/**
 * Players talking to each other aloud: the rules both ends go by. (In writing: chat.js.)
 *
 * The sound itself never goes near the host: it travels from the speaker's device straight
 * to each listener's, on the link the two devices already have (transport/PeerLink.js keeps
 * a line for it; net/voice/VoiceRadio.js puts the microphone on it and plays what comes in).
 * What the host does is say WHO is speaking TO WHOM:
 *
 *   - A device asks to speak on a channel - its player's own side, or everybody
 *     (`MSG.VOICE { c }`, and again every `refresh` seconds for as long as the player holds
 *     the key), and says when they have let go (`c: null`).
 *   - The host decides (`MatchServer.talk`): a pilot the game mode says may not talk (one who
 *     is down: `mayTalk`) is refused, and the audience is worked out from the side the speaker
 *     is on now, as for what is written.
 *   - It tells the speaker's device whom to send its microphone to, and each listener's device
 *     that this player is speaking to them (`WORLD_EVENT.VOICE`).
 *
 * A device opens its microphone only to the devices the host named, and plays what a device
 * sends only while the host says that player is speaking to it (state/MatchVoice.js). So a
 * pilot who is down is not heard whatever their device does, nobody is heard on a side's
 * channel they are not of, and a player who has been muted is simply not played.
 *
 * Nothing spoken is recorded or kept, by any device or by the host.
 */
export const VOICE = Object.freeze({
    /** Seconds between a speaking device's reminders to the host that its player is still speaking. */
    refresh: 2,
    /**
     * Seconds after the last word from a speaker's device (to the host), or from the host
     * about a speaker (to a listener), that the speaking is taken to be over: a device that
     * went away mid-sentence, a "stopped" that was lost with a host.
     */
    timeout: 5,
    /** A player may start speaking this often (`burst` times in any `window` seconds): the key is not a toy. */
    starts: Object.freeze({ burst: 12, window: 10 }),
    /** Most devices a speaker is told to send to. */
    maxTargets: 16,
});

/** Why the host has a speaker stop, or does not let them start (the `why` of a WORLD_EVENT.VOICE entry). */
export const VOICE_REFUSAL = Object.freeze({
    /** The game mode says this pilot may not talk now: they are down. */
    DOWN: 'down',
    /** They have started speaking too many times in a short while. */
    BUSY: 'busy',
    /** Nothing they send gets out of where they are (the game mode's `cutOff`: inside a black hole). */
    CUT_OFF: 'cutOff',
});

const REFUSALS = new Set(Object.values(VOICE_REFUSAL));
const MAX_ID_LENGTH = 64;
const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;

/**
 * Checks a `WORLD_EVENT.VOICE` entry from the host, `[kind, playerId, channel, extra]`. Returns
 * `{ id, channel, to, why }` or null:
 *   channel  the channel `id` is speaking on, or null: they have stopped
 *   to       for the speaker's own device, speaking: the ids of the players whose devices are to hear them
 *   why      for the speaker's own device, stopped by the host: VOICE_REFUSAL, or null
 */
export function sanitizeVoiceEvent(playerId, channel, extra) {
    if (!isId(playerId)) return null;
    if (channel != null && !isChatChannel(channel)) return null;
    const details = extra !== null && typeof extra === 'object' && !Array.isArray(extra) ? extra : {};
    const to = channel != null && Array.isArray(details.to) ? details.to.filter(isId).slice(0, VOICE.maxTargets) : null;
    const why = channel == null && REFUSALS.has(details.why) ? details.why : null;
    return { id: playerId, channel: channel ?? null, to, why };
}
