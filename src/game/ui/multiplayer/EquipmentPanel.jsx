import { BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { SPOIL } from '../../config/weapons.js';
import { EQUIPMENT, EQUIPMENT_TEXT_PARAMS, equipmentOffered } from '../../modes/battleRoyale/equipment.js';
import { useGameStore, useT } from '../../state/gameStore.js';

/**
 * The quartermaster's stores (battle royale): the pieces of single-use equipment, what
 * the pilot carries, and - while they have a choice to spend - a button to take each.
 * Opened with I or the HUD's button; the same list is shown in the lobby for the piece a
 * pilot takes into the match (EquipmentList).
 */

export const EQUIPMENT_ICONS = Object.freeze({
    [EQUIPMENT.BEACON]: '🛰️',
    [EQUIPMENT.GRAVITY_SHIELD]: '🌀',
    [EQUIPMENT.EMERGENCY_SHIELD]: '🛡️',
    [EQUIPMENT.OVERDRIVE]: '⚡',
    [EQUIPMENT.MEMORY_METAL]: '🔩',
    [EQUIPMENT.NANO_COATING]: '👻',
    // The spoils of a plundered station (config/weapons.js SPOIL): no store sells them, but a HUD lists them with what a pilot carries.
    [SPOIL.HYPER_BEAM]: '🔆',
    [SPOIL.EROSION_TORPEDO]: '☣️',
    [SPOIL.OVERBURNER]: '🔥',
});

/**
 * The pieces as cards.
 * @param {object} props
 * @param {(item: string) => import('react').ReactNode} props.action what goes under each card's text (a button, a count...)
 * @param {string | null} [props.selected] the piece to show as chosen
 * @param {readonly string[]} [props.recommended] pieces to mark as worth taking first (a training match: config/battleRoyale.js `training.gear`)
 * @param {string} [props.mode] the mode the pieces are for (config/gameModes.js): each offers its own (equipment.js `equipmentOffered`)
 */
export function EquipmentList({ action, selected = null, recommended = [], mode = undefined }) {
    const t = useT();
    return (
        <ul className="eod-gear-list">
            {equipmentOffered(mode).map((item) => (
                <li key={item} className={`eod-gear-card ${selected === item ? 'eod-gear-card--chosen' : ''} ${recommended.includes(item) ? 'eod-gear-card--recommended' : ''}`}>
                    {recommended.includes(item) && <em className="eod-gear-recommended">{t('mp.training.gear.recommended')}</em>}
                    <span className="eod-gear-icon" aria-hidden="true">{EQUIPMENT_ICONS[item]}</span>
                    <strong>{t(`mp.equipment.${item}.name`)}</strong>
                    <p>{t(`mp.equipment.${item}.text`, EQUIPMENT_TEXT_PARAMS[item])}</p>
                    {action(item)}
                </li>
            ))}
        </ul>
    );
}

/**
 * Which pieces a pilot of `side` does well to take, in a line: shown with the list wherever
 * the stores are open in a training match, or before one (config/battleRoyale.js `training.gear`).
 */
export function GearAdvice({ side }) {
    const t = useT();
    return (
        <p className="eod-training-advice">
            <b>{t('mp.training.gear.title')}</b>
            {t(`mp.training.gear.${side}`)}
        </p>
    );
}

/**
 * @param {object} props
 * @param {import('../../state/GameSession.js').GameSession} props.session
 */
export default function EquipmentPanel({ session }) {
    const you = useGameStore((state) => state.match?.you);
    const mode = useGameStore((state) => state.match?.mode);
    // In a training match the stores say which pieces suit the pilot's side.
    const training = useGameStore((state) => Boolean(state.matchTraining));
    const t = useT();
    const presenter = session.match?.presenter;
    if (!you || !presenter) return null;

    return (
        <div className="eod-screen eod-screen--overlay eod-gear">
            <h2 className="eod-screen-heading eod-refit-title">{t('mp.equipment.title')}</h2>
            {/* A pilot dealt into the pirates started with a piece of everything - and what they chose before the match was never bought. */}
            <p className={`eod-screen-text ${you.kitted ? 'eod-gear-hint--pirate' : ''}`}>{t(you.kitted ? 'mp.equipment.hintPirate' : 'mp.equipment.hint')}</p>
            <p className={`eod-gear-picks ${you.picks > 0 ? 'eod-gear-picks--some' : ''}`}>
                {you.picks > 0 ? t('mp.equipment.picks', { count: you.picks }) : t('mp.equipment.noPicks')}
            </p>
            {training && <GearAdvice side={you.faction} />}
            <EquipmentList
                mode={mode}
                recommended={training ? BATTLE_ROYALE.training.gear[you.faction] : undefined}
                action={(item) => (
                    <>
                        <small>{t('mp.equipment.carried', { count: you.equipment[item] })}</small>
                        <button
                            type="button"
                            className="eod-button eod-button--primary"
                            disabled={you.picks === 0 || you.equipment[item] >= BATTLE_ROYALE.equipment.stack}
                            onClick={() => presenter.pickEquipment(item)}
                        >
                            {t('mp.equipment.take')}
                        </button>
                    </>
                )}
            />
            <div className="eod-menu">
                <button type="button" className="eod-button" onClick={() => presenter.setPanel(null)}>{t('mp.map.close')}</button>
            </div>
        </div>
    );
}
