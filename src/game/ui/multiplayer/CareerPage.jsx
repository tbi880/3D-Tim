import { useEffect, useState } from 'react';
import { loadLeaderboard, loadMatches, refreshCareer, useAccountStore, useSignedIn } from '../../net/account/accountStore.js';
import { gameModeText } from '../../config/gameModes.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import { clockText, ladderText, playTimeText, rankText, tierName, winRate } from '../careerText.js';
import './multiplayer.css';

/**
 * A pilot's record (opened from the multiplayer menu's account strip): the account's level,
 * rank and totals; its last matches, each with everybody who flew in it; and the season's
 * leaderboard. A guest sees the leaderboard only. Everything is read from the server each
 * time the page opens (net/account/accountStore.js); nothing is kept on the device.
 */

const TABS = Object.freeze({ OVERVIEW: 'overview', MATCHES: 'matches', LEADERBOARD: 'leaderboard' });

function Stat({ label, value, detail = null }) {
    return (
        <div className="eod-career-stat">
            <span>{label}</span>
            <strong>{value}</strong>
            {detail && <small>{detail}</small>}
        </div>
    );
}

/** A date the server sent (UTC), as the pilot's own calendar writes it. */
function useDate() {
    const locale = useGameStore((state) => state.settings.locale);
    return (iso, withTime = false) => {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-GB', withTime ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { year: 'numeric', month: 'short', day: 'numeric' });
    };
}

function Overview() {
    const career = useAccountStore((state) => state.career);
    const t = useT();
    const date = useDate();
    if (!career) return <p className="eod-lan-empty">{t('career.loading')}</p>;
    const { rank, season } = career;
    const rate = winRate(career.wins, career.losses);
    const rankedRate = winRate(rank.wins, rank.losses);
    const peak = tierName(t, rank.peakTier, rank.peakDivision);
    return (
        <div className="eod-career-overview">
            <div className="eod-career-level">
                <strong>{t('career.level', { level: career.level })}</strong>
                <div className="eod-career-bar" role="progressbar" aria-valuemin={0} aria-valuemax={career.levelXpNeeded} aria-valuenow={career.levelXp}>
                    <span style={{ width: `${Math.min(100, (career.levelXp / career.levelXpNeeded) * 100)}%` }} />
                </div>
                <small>{t('career.xp', { xp: career.levelXp, needed: career.levelXpNeeded })}</small>
            </div>
            <div className={`eod-career-rank ${rank.tier ? `eod-tier--${rank.tier}` : ''}`}>
                <span>{t('career.season', { number: season.number })} · {t('career.seasonEnds', { date: date(season.endsAt) })}</span>
                <strong>{rankText(t, rank)}</strong>
                <small>
                    {rank.position ? `${t('career.position', { position: rank.position })} · ` : ''}
                    {t('career.record', { wins: rank.wins, losses: rank.losses })}
                    {rankedRate !== null ? ` · ${t('career.winRate', { rate: rankedRate })}` : ''}
                    {peak ? ` · ${t('career.peak', { rank: peak })}` : ''}
                </small>
                {!rank.tier && <small>{t('career.placementHint', { needed: rank.placementsNeeded })}</small>}
            </div>
            <div className="eod-career-stats">
                <Stat label={t('career.stat.matches')} value={career.matchesPlayed} detail={t('career.record', { wins: career.wins, losses: career.losses })} />
                <Stat label={t('career.stat.winRate')} value={rate === null ? '—' : `${rate}%`} />
                <Stat label={t('career.stat.kda')} value={`${career.pilotKills} / ${career.deaths} / ${career.assists}`} detail={t('career.stat.shipKills', { count: career.shipKills })} />
                <Stat label={t('career.stat.playTime')} value={playTimeText(t, career.playSeconds)} />
                <Stat label={t('career.stat.money')} value={career.money.toLocaleString()} detail={t('career.stat.moneyHint')} />
            </div>
            <p className="eod-lan-rules">{t('career.rules')}</p>
        </div>
    );
}

/** One match of the history: a line, and under it - once opened - everybody who flew in it. */
function MatchRow({ match }) {
    const [open, setOpen] = useState(false);
    const t = useT();
    const date = useDate();
    const settled = match.status === 'Completed';
    const tone = !settled ? 'none' : match.outcome === 'Win' ? 'win' : match.outcome === 'Draw' || match.outcome === 'None' ? 'none' : 'loss';
    const ladder = ladderText(t, match);
    return (
        <li className={`eod-career-match eod-career-match--${tone}`}>
            <button type="button" className="eod-career-match-line" aria-expanded={open} onClick={() => setOpen(!open)}>
                <strong>{settled ? t(`career.match.outcome.${match.outcome}`) : t(`career.match.status.${match.status}`)}</strong>
                <span>
                    {t(`career.match.queue.${match.queue}`)} · {t(gameModeText(match.mode).name)}
                    <small>{date(match.endedAt, true)} · {clockText(match.durationSeconds)}</small>
                </span>
                <span>
                    {t(`ship.${match.shipClassId}`)}
                    {match.faction && <small className={`eod-side--${match.faction}`}>{t(`mp.faction.${match.faction}`)}</small>}
                </span>
                <span>
                    {match.pilotKills} / {match.deaths} / {match.assists}
                    <small>{t('career.stat.kda')}</small>
                </span>
                <span className="eod-career-match-gain">
                    {match.xpGained > 0 ? t('career.match.xp', { xp: match.xpGained }) : '—'}
                    {ladder && <small>{ladder}</small>}
                </span>
            </button>
            {open && (
                <table className="eod-result-table eod-career-pilots">
                    <thead>
                        <tr><th>{t('mp.result.pilot')}</th><th>{t('mp.hud.side')}</th><th>{t('mp.lan.ship')}</th><th>{t('career.stat.kda')}</th><th>{t('mp.result.score')}</th></tr>
                    </thead>
                    <tbody>
                        {match.players.map((pilot, index) => (
                            <tr key={index} className={`${pilot.isMe ? 'eod-result-me' : ''} ${pilot.faction && pilot.faction === match.winnerFaction ? 'eod-result-winner' : ''}`}>
                                <td>{pilot.name}{pilot.left ? ` · ${t('career.match.left')}` : ''}</td>
                                <td className={pilot.faction ? `eod-side--${pilot.faction}` : ''}>{pilot.faction ? t(`mp.faction.${pilot.faction}`) : '—'}</td>
                                <td>{t(`ship.${pilot.shipClassId}`)}</td>
                                <td>{pilot.pilotKills} / {pilot.deaths} / {pilot.assists}</td>
                                <td>{pilot.score.toLocaleString()}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </li>
    );
}

function Matches() {
    const matches = useAccountStore((state) => state.matches);
    const t = useT();
    if (!matches) return <p className="eod-lan-empty">{t('career.loading')}</p>;
    if (matches.length === 0) return <p className="eod-lan-empty">{t('career.matches.empty')}</p>;
    return <ul className="eod-career-matches">{matches.map((match) => <MatchRow key={match.id} match={match} />)}</ul>;
}

function Leaderboard() {
    const board = useAccountStore((state) => state.leaderboard);
    const t = useT();
    if (!board) return <p className="eod-lan-empty">{t('career.loading')}</p>;
    // The caller's own line is shown even when it is below the ones listed.
    const rows = board.me && !board.entries.some((entry) => entry.userId === board.me.userId) ? [...board.entries, board.me] : board.entries;
    return (
        <>
            <p className="eod-lan-heading">{t('career.season', { number: board.season.number })}</p>
            {rows.length === 0 ? <p className="eod-lan-empty">{t('career.board.empty')}</p> : (
                <table className="eod-result-table eod-career-board">
                    <thead>
                        <tr><th>{t('mp.result.rank')}</th><th>{t('mp.result.pilot')}</th><th>{t('career.board.level')}</th><th>{t('career.board.rank')}</th><th>{t('career.board.record')}</th></tr>
                    </thead>
                    <tbody>
                        {rows.map((entry) => (
                            <tr key={entry.userId} className={entry.userId === board.me?.userId ? 'eod-result-me' : ''}>
                                <td>{entry.position}</td>
                                <td>{entry.name}</td>
                                <td>{entry.level}</td>
                                <td className={`eod-tier--${entry.tier}`}>{tierName(t, entry.tier, entry.division)} · {t('account.rank.points', { points: entry.points })}</td>
                                <td>{t('career.record', { wins: entry.wins, losses: entry.losses })}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </>
    );
}

/**
 * @param {object} props
 * @param {() => void} props.onBack back to the multiplayer menu
 * @param {() => void} props.onSignIn opens the sign-in form (offered to a guest)
 */
export default function CareerPage({ onBack, onSignIn }) {
    const signedIn = useSignedIn();
    const error = useAccountStore((state) => state.error);
    const t = useT();
    const [chosen, setTab] = useState(TABS.OVERVIEW);
    const tab = signedIn ? chosen : TABS.LEADERBOARD;

    useEffect(() => {
        if (tab === TABS.OVERVIEW) refreshCareer();
        else if (tab === TABS.MATCHES) loadMatches();
        else loadLeaderboard();
    }, [tab, signedIn]);

    return (
        <div className="eod-lan eod-career">
            <h2 className="eod-hangar-title">{t(signedIn ? 'career.title' : 'career.tab.leaderboard')}</h2>
            {signedIn && (
                <div className="eod-career-tabs" role="tablist">
                    {Object.values(TABS).map((each) => (
                        <button key={each} type="button" role="tab" aria-selected={tab === each} className={`eod-button ${tab === each ? 'eod-button--primary' : ''}`} onClick={() => setTab(each)}>
                            {t(`career.tab.${each}`)}
                        </button>
                    ))}
                </div>
            )}
            {error && <p className="eod-lan-error" role="alert">{t(error)}</p>}
            {tab === TABS.OVERVIEW && <Overview />}
            {tab === TABS.MATCHES && <Matches />}
            {tab === TABS.LEADERBOARD && <Leaderboard />}
            {!signedIn && <p className="eod-lan-rules">{t('career.guestNote')}</p>}
            <div className="eod-lan-actions">
                {!signedIn && <button type="button" className="eod-button eod-button--primary" onClick={onSignIn}>{t('account.gate.signIn')}</button>}
                <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
            </div>
        </div>
    );
}
