import { GAME_MODE_ORDER, gameModeText, knownGameMode } from '../../config/gameModes.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import './multiplayer.css';

/**
 * Which multiplayer mode to play (config/gameModes.js): a button for each, the chosen one lit,
 * with a line on what each is. Where it is shown decides what the choice is of - the mode a
 * quick match, a new room or a training match will be (the title screen's multiplayer menu,
 * the lobby before a room, the training setup), or what a room plays (its host, in the room).
 */

/** The mode the pilot last chose to play (the `multiplayerMode` setting). */
export function useChosenMode() {
    return useGameStore((state) => knownGameMode(state.settings.multiplayerMode));
}

/**
 * @param {object} props
 * @param {string} props.value the mode chosen now
 * @param {(mode: string) => void} props.onChoose
 * @param {boolean} [props.disabled] it only shows what is chosen
 * @param {boolean} [props.compact] names only, on one line (inside a room, on a phone)
 */
export default function ModeChoice({ value, onChoose, disabled = false, compact = false }) {
    const t = useT();
    return (
        <div className={`eod-mode-choice ${compact ? 'eod-mode-choice--compact' : ''}`} role="radiogroup" aria-label={t('mp.mode.label')}>
            <span className="eod-mode-label">{t('mp.mode.label')}</span>
            {GAME_MODE_ORDER.map((mode) => {
                const text = gameModeText(mode);
                const chosen = mode === value;
                return (
                    <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={chosen}
                        className={`eod-button eod-mode ${chosen ? 'eod-mode--chosen' : ''}`}
                        disabled={disabled && !chosen}
                        onClick={() => { if (!chosen && !disabled) onChoose(mode); }}
                    >
                        {t(text.name)}
                        {!compact && <small>{t(text.hint)}</small>}
                    </button>
                );
            })}
        </div>
    );
}
