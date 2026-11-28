import { conquestStandings, isConquest, matchOutcome, rankPlayers } from '../../modes/battleRoyale/battleRoyaleState.js';
import { MATCH_PHASE } from '../../net/match/matchState.js';
import { useLanStore } from '../../net/lobby/lanStore.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import { settlementLines } from '../careerText.js';

/**
 * The end of a match: who won (a conquest match: with the ore each side mined), the
 * players in order (the winning side first, by score), and the way back to the lobby - the host's to open for everybody. A training match has no
 * lobby to go back to: it says what a match online will be like, and offers another.
 */

/** A conquest match's final count: the ore each side had mined when the clock ran out (and the stations it held then), the winner's lit. */
function ConquestCount({ match }) {
    const t = useT();
    return (
        <div className="eod-result-count">
            {conquestStandings(match).map(({ faction, ore, planets }) => (
                <span key={faction} className={`eod-side--${faction} ${faction === match.winner ? 'eod-result-count--winner' : ''}`}>
                    <small>{t(`mp.faction.${faction}`)}</small>
                    <b>{ore}</b>
                    <small>{t('mp.conquest.result.ore')}</small>
                    <small className="eod-result-count-stations">{t('mp.conquest.result.stations', { count: planets })}</small>
                </span>
            ))}
        </div>
    );
}

/**
 * What the match did for the pilot's record, once the lobby server has settled it (the store's
 * `settlement`): experience, level, rank - or, for a guest, that nothing was kept. Who the
 * pilot is here is who the lobby server took them for when they connected.
 */
function RecordLines({ matchId }) {
    const me = useLanStore((state) => state.me);
    const settlement = useLanStore((state) => state.settlement);
    const t = useT();
    if (!me) return null;
    const lines = settlementLines(t, settlement?.matchId === matchId ? settlement : null, !me.isGuest);
    return (
        <div className="eod-result-record">
            {lines.map(({ text, tone }) => <p key={text} className={`eod-result-record-line eod-result-record-line--${tone}`}>{text}</p>)}
        </div>
    );
}

/**
 * @param {object} props
 * @param {import('../../net/lobby/LanMultiplayer.js').LanMultiplayer} props.lan
 */
export default function MatchResults({ lan }) {
    const match = useGameStore((state) => state.match);
    const online = useLanStore((state) => Boolean(state.room) && state.status === 'online');
    const training = useGameStore((state) => state.matchTraining);
    const t = useT();
    if (!match) return null;
    const { title, text, tone } = matchOutcome(t, match);
    const players = match.players?.length ? rankPlayers(match) : [];

    return (
        <div className={`eod-screen eod-screen--overlay eod-result eod-result--${tone}`}>
            <h2 className="eod-screen-heading">{title}</h2>
            <p className="eod-screen-text">{text}</p>
            {isConquest(match) && match.phase === MATCH_PHASE.OVER && <ConquestCount match={match} />}
            {players.length > 0 && (
                <table className="eod-result-table">
                    <thead>
                        <tr><th>{t('mp.result.rank')}</th><th>{t('mp.result.pilot')}</th><th>{t('mp.hud.side')}</th><th>{t('mp.result.kills')}</th><th>{t('mp.result.score')}</th></tr>
                    </thead>
                    <tbody>
                        {players.map((player, index) => (
                            <tr key={player.id} className={`${player.id === match.localId ? 'eod-result-me' : ''} ${player.faction === match.winner ? 'eod-result-winner' : ''}`}>
                                <td>{index + 1}</td>
                                <td>{player.name}</td>
                                <td className={`eod-side--${player.faction}`}>{t(`mp.faction.${player.faction}`)}</td>
                                <td>{player.kills}</td>
                                <td>{player.score.toLocaleString()}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {!training && match.phase === MATCH_PHASE.OVER && <RecordLines matchId={match.matchId} />}
            {training && <p className="eod-screen-footnote eod-training-note">{t('mp.training.result.note')}</p>}
            <div className="eod-menu">
                {training && (
                    <button type="button" className="eod-button eod-button--primary" onClick={() => lan.restartTraining()}>{t('mp.training.result.again')}</button>
                )}
                {online && lan.isHost && (
                    <button type="button" className="eod-button eod-button--primary" onClick={() => lan.returnToLobby()}>{t('mp.result.backToLobby')}</button>
                )}
                {online && !lan.isHost && <p className="eod-screen-footnote">{t('mp.result.waitingForHost')}</p>}
                <button type="button" className="eod-button" onClick={() => lan.leaveRoom()}>{t(training ? 'mp.training.result.leave' : 'mp.result.leave')}</button>
            </div>
        </div>
    );
}
