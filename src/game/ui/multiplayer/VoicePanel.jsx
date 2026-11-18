import { MIC } from '../../state/MatchVoice.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import { voiceRows } from '../voiceText.js';

/**
 * Talking aloud to the other players of a match, on the page (state/MatchVoice.js keeps this
 * player's end; net/match/voice.js has the rules).
 *
 * `TalkButton` is the key to speak for a finger or a mouse: held down, the player speaks on
 * the channel the chat is set to (ui/multiplayer/ChatPanel.jsx); let go, they stop. On a
 * keyboard Z speaks to the player's side and X to everybody, held the same way
 * (input/InputController.js). GameHud puts it with the match's buttons.
 *
 * `VoiceStrip` says who is speaking: the player themself while they are on the air (or why
 * they are not), and everybody speaking to them. It stands over the message feed, and draws
 * nothing while nobody speaks.
 */

export function TalkButton({ session }) {
    const t = useT();
    const voice = useGameStore((state) => state.voice);
    const channel = useGameStore((state) => state.chat.channel);
    // (No radio at all: this device was not given one - there is nothing to offer.)
    if (!voice.enabled || (voice.mic === MIC.UNAVAILABLE && !voice.notice)) return null;
    const stop = () => session.handleAction('talk:stop');
    const state = voice.onAir !== null ? 'live' : voice.pressing !== null ? 'on' : 'idle';
    return (
        <button
            type="button" className={`eod-match-button eod-match-button--talk eod-match-button--talk-${state}`}
            title={t('mp.voice.hint')} aria-pressed={voice.pressing !== null}
            onPointerDown={(event) => {
                session.handleAction(`talk:${channel}`);
                try {
                    // (So that a finger sliding off the button is still the finger holding it.)
                    event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                    // A pointer that cannot be held on to: the button's own pointerup ends it.
                }
            }}
            onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
            // (A finger kept on a button is not asking for the browser's menu.)
            onContextMenu={(event) => event.preventDefault()}
        >
            <kbd>{t('mp.voice.keys')}</kbd><span aria-hidden="true">🎙</span>{t('mp.voice.talk')}
        </button>
    );
}

export function VoiceStrip({ compact = false }) {
    const t = useT();
    const voice = useGameStore((state) => state.voice);
    const players = useGameStore((state) => state.match?.players);
    const side = useGameStore((state) => state.match?.you?.faction ?? null);
    const muted = useGameStore((state) => state.chat.muted);
    const inMatch = useGameStore((state) => Boolean(state.match?.you));
    if (!inMatch) return null;
    const rows = voiceRows(t, voice, { players: players ?? [], side, muted, compact });
    if (rows.length === 0) return null;
    return (
        <div className={`eod-feed eod-voice ${compact ? 'eod-feed--compact' : ''}`} role="status" aria-label={t('mp.voice.title')}>
            {rows.map((row) => (
                <div key={row.key} className={`eod-feed-line eod-voice-line ${row.own ? `eod-voice-line--${row.own}` : ''}`}>
                    {row.pieces.map((piece, index) => <span key={index} className={`eod-feed-${piece.role} eod-feed-tone--${piece.tone}`}>{piece.text}</span>)}
                </div>
            ))}
        </div>
    );
}
