import { useState } from 'react';
import { BATTLE_ROYALE, MAX_PLAYERS, PLAYER_FACTIONS, SIDE_SEATS } from '../../config/battleRoyale.js';
import { GAME_MODE, gameModeText } from '../../config/gameModes.js';
import { isPirate } from '../../modes/battleRoyale/allegiance.js';
import { useLanStore } from '../../net/lobby/lanStore.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import Hangar from '../Hangar.jsx';
import { hangarImage } from '../hangarImages.js';
import { shipAbilityText } from '../shipText.js';
import { EquipmentList, GearAdvice } from './EquipmentPanel.jsx';
import ModeChoice, { useChosenMode } from './ModeChoice.jsx';
import './multiplayer.css';

/**
 * The way into a training match (config/battleRoyale.js `training`): a pilot's first
 * multiplayer match, played alone. Three screens, opened from the title screen's multiplayer
 * menu (ui/Menus.jsx) - which asks a pilot who has never been here whether this is their first
 * time (TrainingQuestion) - and then: which side to try (the one thing a match online never
 * asks), and the ship and the piece of equipment to take, with a word on which pieces suit
 * that side. Nobody is waited for: the last button starts the match.
 *
 * The match teaches the mode the pilot has chosen to play (ModeChoice.jsx) - the evacuation or
 * conquest, each with cards of its own (modes/battleRoyale/TrainingCoach.js) - and the first
 * screen says which, and lets them change it.
 *
 * In a headset the same choices are rows of xr/VRTrainingMenu.js.
 */

/**
 * "First time in multiplayer?" - asked once, of a pilot who has not answered it yet. And
 * (`conquest`) "first time in conquest?", of one who knows multiplayer and chooses that mode
 * for the first time: it is played differently enough to be worth a training match of its own.
 */
export function TrainingQuestion({ conquest = false, onYes, onNo, onBack }) {
    const t = useT();
    return (
        <div className="eod-menu eod-menu--modes eod-training-ask">
            <h2 className="eod-hangar-title">{t(conquest ? 'mp.conquest.ask.title' : 'mp.training.ask.title')}</h2>
            <p className="eod-training-text">{t(conquest ? 'mp.conquest.ask.text' : 'mp.training.ask.text')}</p>
            <button type="button" className="eod-button eod-button--primary" onClick={onYes}>
                {t('mp.training.ask.yes')}
                <small>{t('mp.training.ask.yesHint')}</small>
            </button>
            <button type="button" className="eod-button" onClick={onNo}>{t('mp.training.ask.no')}</button>
            <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
        </div>
    );
}

/** The mode to learn, and the three sides as cards: what flying for each is like, and a button to take it. */
function SideChoice({ lan, onPick, onBack }) {
    const mode = useChosenMode();
    const t = useT();
    return (
        <div className="eod-lan eod-training">
            <h2 className="eod-hangar-title">{t('mp.training.side.title')}</h2>
            <ModeChoice value={mode} onChoose={(chosen) => lan.setGameMode(chosen)} />
            <p className="eod-mode-rules">{t(gameModeText(mode).rules)}</p>
            <p className="eod-training-text">{t('mp.training.side.text')}</p>
            <ul className="eod-training-sides">
                {PLAYER_FACTIONS.map((side) => (
                    <li key={side} className={`eod-training-side eod-training-side--${side}`}>
                        <strong className={`eod-side--${side}`}>{t(`mp.faction.${side}`)}</strong>
                        <em>{t(`mp.training.side.tag.${side}`)}</em>
                        <p>{t(`mp.training.side.${side}`, { pilots: SIDE_SEATS[side] })}</p>
                        {/* (Conquest: what the side's strength means for taking and holding planets.) */}
                        {mode === GAME_MODE.CONQUEST && <p className="eod-training-side-plan">{t(`mp.conquest.side.${side}`)}</p>}
                        <button type="button" className="eod-button eod-button--primary" onClick={() => onPick(side)}>{t('mp.training.side.pick')}</button>
                    </li>
                ))}
            </ul>
            <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
        </div>
    );
}

/** The ship the pilot flies, and the way to the page where it is chosen (as in the lobby). */
function ShipRow({ onOpen }) {
    const ship = useGameStore((state) => state.settings.playerShip);
    const t = useT();
    return (
        <button type="button" className="eod-lan-ship" onClick={onOpen}>
            <img src={hangarImage(ship, 'side')} alt="" draggable={false} />
            <span className="eod-lan-ship-text">
                <small>{t('mp.lan.ship')}</small>
                <strong>{t(`ship.${ship}`)} <i>{t(`playerShip.${ship}.role`)}</i></strong>
                <small>{shipAbilityText(t, ship).heading}</small>
            </span>
            <em>{t('mp.ship.open')}</em>
        </button>
    );
}

/**
 * The ship and the piece of equipment for the match, and the button that starts it. A pilot who
 * tries the pirates has nothing to choose from the stores: they start with a piece of
 * everything (BATTLE_ROYALE.pirates), and the list shows that instead.
 */
function Loadout({ lan, side, onShipPage, onStart, onChangeSide, onBack }) {
    const chosen = useLanStore((state) => state.loadout.equipment);
    const mode = useChosenMode();
    const t = useT();
    const kitted = isPirate(side);
    return (
        <div className="eod-lan eod-training">
            <h2 className="eod-hangar-title">{t('mp.training.setup.title', { faction: t(`mp.faction.${side}`) })} · {t(gameModeText(mode).name)}</h2>
            <p className="eod-training-text">{t(kitted ? 'mp.training.setup.textKit' : 'mp.training.setup.text', { bots: MAX_PLAYERS - 1 })}</p>
            <ShipRow onOpen={onShipPage} />
            <div className="eod-lan-loadout">
                <h3 className="eod-lan-heading">{t(kitted ? 'mp.lan.loadoutKit' : 'mp.lan.loadout')}</h3>
                <GearAdvice side={side} />
                {kitted ? (
                    <>
                        <EquipmentList mode={mode} action={() => <small className="eod-gear-issued">{t('mp.equipment.issued', { count: BATTLE_ROYALE.pirates.kit })}</small>} />
                        <p className="eod-gear-pirate">{t('mp.lan.loadoutKitNote')}</p>
                    </>
                ) : (
                    <>
                        <EquipmentList
                            mode={mode}
                            selected={chosen}
                            recommended={BATTLE_ROYALE.training.gear[side]}
                            action={(item) => (
                                <button
                                    type="button"
                                    className={`eod-button ${chosen === item ? 'eod-button--primary' : ''}`}
                                    aria-pressed={chosen === item}
                                    onClick={() => lan.setLoadout({ equipment: chosen === item ? null : item })}
                                >
                                    {chosen === item ? t('mp.equipment.chosen') : t('mp.equipment.take')}
                                </button>
                            )}
                        />
                        {!chosen && <p className="eod-lan-empty">{t('mp.lan.loadoutLater')}</p>}
                    </>
                )}
            </div>
            <div className="eod-lan-actions">
                <button type="button" className="eod-button eod-button--primary" onClick={onStart}>{t('mp.training.setup.start')}</button>
                <button type="button" className="eod-button" onClick={onChangeSide}>{t('mp.training.setup.changeSide')}</button>
                <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
            </div>
        </div>
    );
}

/**
 * @param {object} props
 * @param {import('../../net/lobby/LanMultiplayer.js').LanMultiplayer} props.lan
 * @param {import('../../state/GameSession.js').GameSession} props.session
 * @param {string | null} props.side the side chosen so far (PLAYER_FACTIONS), or null while it is being chosen
 * @param {(side: string | null) => void} props.onSide
 * @param {() => void} props.onStart starts the match, on `side`
 * @param {() => void} props.onBack back to the multiplayer menu
 */
export default function TrainingSetup({ lan, session, side, onSide, onStart, onBack }) {
    const t = useT();
    /** While the ship page is open: the ship the pilot had on opening it, which Back gives them again. Null while it is closed. */
    const [shipBefore, setShipBefore] = useState(null);

    if (!side) return <SideChoice lan={lan} onPick={onSide} onBack={onBack} />;
    if (shipBefore !== null) {
        const cancel = () => {
            if (session.settings.playerShip !== shipBefore) session.updateSettings({ playerShip: shipBefore });
            setShipBefore(null);
        };
        return (
            <Hangar
                session={session}
                title={t('mp.ship.title')}
                confirmLabel={t('ui.hangar.confirm')}
                onConfirm={() => setShipBefore(null)}
                onBack={cancel}
            />
        );
    }
    return (
        <Loadout
            lan={lan}
            side={side}
            onShipPage={() => setShipBefore(session.settings.playerShip)}
            onStart={onStart}
            onChangeSide={() => onSide(null)}
            onBack={onBack}
        />
    );
}
