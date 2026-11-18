import { CHAT_CHANNEL } from '../net/match/chat.js';
import { MIC } from '../state/MatchVoice.js';
import { FEED_ROLE, FEED_TONE } from './feedText.js';

/**
 * Who is speaking aloud in a match (state/MatchVoice.js, the store's `voice`), as rows of
 * pieces of text - the same pieces as a line of the message feed (ui/feedText.js), so the
 * page (ui/multiplayer/VoicePanel.jsx) and the headset (xr/vrMessageFeed.js) paint them the
 * same way. The player's own row comes first: on the air (and to whom), the microphone being
 * asked for, or why they are not heard; then a row for each player speaking to them, with
 * the channel they speak on. A player who is not to be heard (muted, or on the open channel
 * while this player does not listen to it) has no row.
 *
 * A row is `{ key, own, pieces }`; `own` is 'live' (on the air), 'wait' or 'warn' for the
 * player's own row, null for another's.
 */

/** What stands at the head of a row: the player's own microphone, and somebody else's voice. */
export const VOICE_MARKS = Object.freeze({ own: '🎙', other: '🔊' });

const MAX_NAME = 14;
const shorten = (name) => (name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name);
const channelTag = (t, channel, side, compact) => ({
    text: t(`mp.chat.${compact ? 'tagShort' : 'tag'}.${channel}`),
    tone: channel === CHAT_CHANNEL.TEAM ? side : FEED_TONE.MUTED,
    role: FEED_ROLE.TAG,
});

/**
 * @param {(key: string, params?: object) => string} t
 * @param {object} voice the store's `voice`
 * @param {object} [options]
 * @param {{ id: string, name: string, faction: string }[]} [options.players] the match's players (for names and colours)
 * @param {string | null} [options.side] the player's own side (the colour of their side's channel)
 * @param {string[]} [options.muted] ids of the players this one has muted
 * @param {boolean} [options.compact] short channel tags
 * @param {{ own: string, other: string }} [options.marks]
 */
export function voiceRows(t, voice, { players = [], side = null, muted = [], compact = false, marks = VOICE_MARKS } = {}) {
    const rows = [];
    const mark = (text, tone) => ({ text, tone, role: FEED_ROLE.LINK });
    const words = (text, tone = FEED_TONE.PLAIN) => ({ text, tone, role: FEED_ROLE.TEXT });
    const ownSide = side ?? FEED_TONE.MUTED;
    if (voice.notice) {
        rows.push({ key: 'own', own: 'warn', pieces: [mark(marks.own, FEED_TONE.WARN), words(t(`mp.voice.notice.${voice.notice.reason}`), FEED_TONE.WARN)] });
    } else if (voice.onAir !== null) {
        rows.push({ key: 'own', own: 'live', pieces: [mark(marks.own, FEED_TONE.PLAIN), channelTag(t, voice.onAir, ownSide, compact), words(t('mp.voice.onAir'))] });
    } else if (voice.pressing !== null) {
        const asking = voice.mic === MIC.ASKING;
        rows.push({ key: 'own', own: 'wait', pieces: [mark(marks.own, FEED_TONE.MUTED), words(t(asking ? 'mp.voice.asking' : 'mp.voice.connecting'), FEED_TONE.MUTED)] });
    }
    if (!voice.enabled) return rows;
    for (const { id, channel } of voice.talkers) {
        if (muted.includes(id) || (channel === CHAT_CHANNEL.ALL && !voice.hearAll)) continue;
        const player = players.find((entry) => entry.id === id);
        const tone = player?.faction ?? FEED_TONE.MUTED;
        rows.push({
            key: id,
            own: null,
            pieces: [mark(marks.other, tone), channelTag(t, channel, tone, compact), { text: shorten(player?.name ?? id), tone, role: FEED_ROLE.NAME }],
        });
    }
    return rows;
}
