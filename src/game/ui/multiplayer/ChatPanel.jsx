import { useEffect, useRef, useState } from 'react';
import { CHAT, CHAT_CHANNEL, CHAT_PHRASES } from '../../net/match/chat.js';
import { FEED_TYPE } from '../../net/match/feed.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import { feedSegments } from '../feedText.js';

/**
 * Talking to the other players of a match, on the page (state/MatchChat.js keeps this
 * player's end of it; net/match/chat.js has the rules). What is said shows on the message
 * feed (ui/MessageFeed.jsx) for a few seconds like any other line; this is where a player
 * answers, and reads back what the feed has already taken down.
 *
 * `ChatButton` opens it (GameHud puts it with the match's buttons; the Enter key does the
 * same: GameSession.openChat). `ChatPanel` is the window: the channel - to the player's own
 * side, or to everybody in the system - the last lines said, a row of ready phrases, the box
 * to type in, and the list of the other people in the match, each of whom can be muted.
 * Saying something closes it: the pilot is flying.
 *
 * Keys, with the box in focus: Enter says it (with nothing typed: closes), Tab switches the
 * channel, Escape closes. Nothing typed here reaches the ship (input/InputController.js
 * leaves a text box's keys alone), nor the match's other key listeners. (A key let go here is
 * still heard: one that was held down when the window opened must not stay held.)
 *
 * `compact` (a phone): a bar along the top edge, where the on-screen keyboard does not reach;
 * the box is not focused until the player touches it, so the phrases can be had without the
 * keyboard coming up.
 */

const TAB = 'Tab';
const ENTER = 'Enter';
const ESCAPE = 'Escape';
/** Lines of the history a phone's bar has room for. */
const COMPACT_HISTORY = 3;

export function ChatButton({ session }) {
    const t = useT();
    const open = useGameStore((state) => state.chat.open);
    return (
        <button type="button" className={`eod-match-button eod-match-button--chat ${open ? 'eod-match-button--on' : ''}`} onClick={() => (open ? session.chat.close() : session.openChat())}>
            <kbd>{t('mp.chat.key')}</kbd>{t('mp.chat.open')}
        </button>
    );
}

/** One line of the history, painted from the same pieces as the feed's. */
function HistoryLine({ line, compact }) {
    const t = useT();
    return (
        <div className={`eod-chat-line ${line.you ? 'eod-chat-line--own' : ''}`}>
            {feedSegments(t, { type: FEED_TYPE.CHAT, ...line }, { compact }).map((piece, index) => (
                <span key={index} className={`eod-feed-${piece.role} eod-feed-tone--${piece.tone}`}>{piece.text}</span>
            ))}
        </div>
    );
}

/** The player's own switches for talking aloud (state/MatchVoice.js): voice at all, and the channel everybody is on. */
function VoiceSwitches({ session }) {
    const t = useT();
    const voice = useGameStore((state) => state.voice);
    const flip = (name, on) => (
        <button type="button" className="eod-chat-chip" aria-pressed={on} onClick={() => session.updateSettings({ [name]: !on })}>
            {t(`mp.voice.switch.${name}`)} · {t(on ? 'mp.voice.on' : 'mp.voice.off')}
        </button>
    );
    return (
        <li className="eod-chat-switches">
            {flip('voice', voice.enabled)}
            {voice.enabled && flip('voiceAll', voice.hearAll)}
        </li>
    );
}

/**
 * The other people in the match (computer-flown players say nothing), each with a switch to stop hearing them -
 * what they write and what they say aloud - under the player's switches for talking aloud.
 */
function PlayerList({ session, muted }) {
    const t = useT();
    const players = useGameStore((state) => state.match?.players);
    const me = session.match?.localPlayerId ?? null;
    const others = (players ?? []).filter((player) => !player.bot && player.id !== me);
    return (
        <ul className="eod-chat-players">
            <VoiceSwitches session={session} />
            {others.length === 0 && <li><span className="eod-chat-note">{t('mp.chat.noPlayers')}</span></li>}
            {others.map((player) => {
                const isMuted = muted.includes(player.id);
                return (
                    <li key={player.id} className={isMuted ? 'eod-chat-player--muted' : ''}>
                        <span className={`eod-feed-name eod-feed-tone--${player.faction}`}>{player.name}</span>
                        <button type="button" className="eod-chat-chip" aria-pressed={isMuted} onClick={() => session.chat.setMuted(player.id, !isMuted)}>
                            {t(isMuted ? 'mp.chat.unmute' : 'mp.chat.mute')}
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

export default function ChatPanel({ session, compact = false }) {
    const chat = useGameStore((state) => state.chat);
    const inMatch = useGameStore((state) => Boolean(state.match?.you));
    const t = useT();
    const [text, setText] = useState('');
    const [listOpen, setListOpen] = useState(false);
    const boxRef = useRef(null);
    const historyRef = useRef(null);
    const open = chat.open && inMatch;
    const lines = compact ? chat.history.slice(-COMPACT_HISTORY) : chat.history;

    // The newest line is the one to see.
    useEffect(() => {
        const list = historyRef.current;
        if (list) list.scrollTop = list.scrollHeight;
    }, [open, lines.length, listOpen]);

    if (!open) return null;
    const { chat: talk } = session;
    const close = () => {
        setText('');
        setListOpen(false);
        talk.close();
    };
    const say = (said) => {
        if (talk.say(said).ok) close();
    };
    const onKeyDown = (event) => {
        // What is typed here is nobody else's key (the story's "any key skips", a browser's own Tab).
        event.stopPropagation();
        // (An input method composing a word uses Enter to settle it: that is not "send".)
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === ENTER) {
            event.preventDefault();
            if (text.trim().length === 0) close();
            else say({ text });
        } else if (event.key === ESCAPE) {
            event.preventDefault();
            close();
        } else if (event.key === TAB) {
            event.preventDefault();
            talk.switchChannel();
        }
    };
    const notice = chat.notice ? t(`mp.chat.${chat.notice.reason}`, { seconds: chat.notice.seconds ?? 0 }) : null;

    return (
        <div className={`eod-panel eod-chat ${compact ? 'eod-chat--compact' : ''} eod-chat--${chat.channel}`} role="dialog" aria-label={t('mp.chat.title')}>
            <div className="eod-chat-head">
                <div className="eod-chat-channels" role="radiogroup" aria-label={t('mp.chat.channel')}>
                    {Object.values(CHAT_CHANNEL).map((channel) => (
                        <button
                            key={channel} type="button" role="radio" aria-checked={chat.channel === channel}
                            className={`eod-chat-channel ${chat.channel === channel ? 'eod-chat-channel--on' : ''}`}
                            title={t(`mp.chat.channelHint.${channel}`)}
                            onClick={() => { talk.setChannel(channel); boxRef.current?.focus(); }}
                        >
                            {t(`mp.chat.tag.${channel}`)}
                        </button>
                    ))}
                </div>
                <span className="eod-chat-hint">{t(`mp.chat.channelHint.${chat.channel}`)}</span>
                <button type="button" className={`eod-chat-chip ${listOpen ? 'eod-chat-chip--on' : ''}`} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
                    {t('mp.chat.players')}{chat.muted.length > 0 && <b>{chat.muted.length}</b>}
                </button>
                <button type="button" className="eod-chat-close" aria-label={t('mp.chat.close')} onClick={close}>×</button>
            </div>
            {listOpen ? <PlayerList session={session} muted={chat.muted} /> : (
                <div ref={historyRef} className="eod-chat-history" role="log">
                    {lines.length === 0 ? <p className="eod-chat-note">{t('mp.chat.empty')}</p>
                        : lines.map((line) => <HistoryLine key={line.id} line={line} compact={compact} />)}
                </div>
            )}
            <div className="eod-chat-phrases" aria-label={t('mp.chat.phrases')}>
                {CHAT_PHRASES.map((phrase) => (
                    <button key={phrase} type="button" className="eod-chat-chip" onClick={() => say({ phrase })}>{t(`mp.chat.phrase.${phrase}`)}</button>
                ))}
            </div>
            <form className="eod-chat-form" onSubmit={(event) => { event.preventDefault(); say({ text }); }}>
                <input
                    ref={boxRef} className="eod-chat-box" type="text" value={text} maxLength={CHAT.maxLength}
                    // (A phone's keyboard comes up when the box is touched, not before.)
                    autoFocus={!compact} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send"
                    placeholder={t(`mp.chat.placeholder.${chat.channel}`)} aria-label={t(`mp.chat.placeholder.${chat.channel}`)}
                    onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
                />
                <button type="submit" className="eod-chat-send" disabled={text.trim().length === 0}>{t('mp.chat.send')}</button>
            </form>
            {notice ? <p className="eod-chat-note eod-chat-note--warn" role="status">{notice}</p>
                : !compact && <p className="eod-chat-note">{t('mp.chat.hint')}</p>}
        </div>
    );
}
