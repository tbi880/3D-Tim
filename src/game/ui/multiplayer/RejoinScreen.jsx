import { REJOIN } from '../../net/lobby/MatchRejoin.js';
import { useLanStore } from '../../net/lobby/lanStore.js';
import { useT } from '../../state/gameStore.js';

/**
 * What a page shows while it finds its way back into the match it was in when it went away
 * (reloaded, closed and opened again: net/lobby/MatchRejoin.js) - over the title screen, and
 * over the flight view until the match's host has put the player back in their ship - and,
 * if there was no way back, that there was none.
 *
 * @param {object} props
 * @param {import('../../net/lobby/LanMultiplayer.js').LanMultiplayer} props.lan
 */
export default function RejoinScreen({ lan }) {
    const rejoining = useLanStore((state) => state.rejoining);
    const t = useT();
    if (!rejoining) return null;
    const failed = rejoining === REJOIN.FAILED;
    return (
        <div className="eod-screen eod-screen--overlay eod-rejoin">
            <h2 className="eod-screen-heading">{t(failed ? 'mp.rejoin.failed.title' : 'mp.rejoin.title')}</h2>
            <p className="eod-screen-text">{t(failed ? 'mp.rejoin.failed.text' : 'mp.rejoin.text')}</p>
            <div className="eod-menu">
                <button type="button" className="eod-button" onClick={() => lan.dismissRejoin()}>{t(failed ? 'mp.rejoin.failed.ok' : 'mp.rejoin.giveUp')}</button>
            </div>
        </div>
    );
}
