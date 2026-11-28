import { BATTLE_ROYALE, MAX_PLAYERS, PLAYER_FACTIONS, SIDE_SEATS } from '../config/battleRoyale.js';
import { GAME_MODE, GAME_MODE_ORDER, gameModeText } from '../config/gameModes.js';
import { PLAYER_SHIPS } from '../config/playerShips.js';
import { isPirate } from '../modes/battleRoyale/allegiance.js';
import { EQUIPMENT_TEXT_PARAMS, equipmentOffered } from '../modes/battleRoyale/equipment.js';

/**
 * The way into a training match inside the headset (ui/multiplayer/TrainingSetup.jsx on the
 * flat page): whether this is the pilot's first time in multiplayer, which side to try, and
 * the ship and the piece of equipment to take - as rows for VRMenu, which draws them and
 * moves the selection (see there for what a row is). Nobody is waited for: the last row
 * starts the match.
 *
 * `view` is VRMenu's end of it: `side` (the side chosen so far, or null), `setSide`,
 * `openTraining` / `closeTraining`, `openShipPage`, `answerNo` (not the pilot's first time),
 * `back` (to the title menu), `launch(classId, start)` (starts a game once its ship's model is
 * in), and what the lobby keeps of the pilot: `loadout` ({ equipment }) and `pilotName`.
 * And the mode to play, which is the mode the match teaches: `mode`, `setMode`, and
 * `answerNoConquest` (the pilot knows conquest: they are not asked about it again).
 */

const cycle = (list, current, step) => list[(list.indexOf(current) + step + list.length) % list.length];

/** "First time in multiplayer?" - asked of a pilot who has not answered it yet. */
export function trainingQuestion(t, view, exitItem) {
    return {
        key: 'training:ask',
        title: t('mp.training.ask.title'),
        lines: [t('mp.training.ask.text')],
        items: [
            { label: t('mp.training.ask.yes'), sub: t('mp.training.ask.yesHint'), select: view.openTraining },
            { label: t('mp.training.ask.no'), select: view.answerNo },
            { label: t('ui.back'), select: view.back },
            exitItem,
        ],
    };
}

/**
 * "First time in conquest?" - asked of a pilot who knows multiplayer and has chosen that mode
 * for the first time. Back puts the mode back as it was.
 */
export function conquestQuestion(t, view, exitItem) {
    return {
        key: 'training:askConquest',
        title: t('mp.conquest.ask.title'),
        lines: [t('mp.conquest.ask.text')],
        items: [
            { label: t('mp.training.ask.yes'), sub: t('mp.training.ask.yesHint'), select: view.openTraining },
            { label: t('mp.training.ask.no'), select: view.answerNoConquest },
            { label: t('ui.back'), select: () => view.setMode(GAME_MODE.EVACUATION) },
            exitItem,
        ],
    };
}

/** The mode to play as a row: left and right step through the modes. On the multiplayer menu, and where a training match is set up. */
export function modeRow(t, view) {
    const change = (step) => () => view.setMode(cycle(GAME_MODE_ORDER, view.mode, step));
    const text = gameModeText(view.mode);
    return { id: 'mode', label: t('mp.mode.label'), sub: t(text.hint), value: t(text.name), left: change(-1), right: change(1), select: change(1) };
}

/** The row on the multiplayer menu that leads here, for whoever wants a training match (again). */
export function trainingRow(t, view) {
    return { id: 'training', label: t('mp.training.open'), sub: `${t('mp.training.openHint')} · ${t(gameModeText(view.mode).name)}`, select: view.openTraining };
}

/** Which side to try: a row for each, with what flying for it is like. */
function sideMenu(t, view, exitItem) {
    return {
        key: 'training:side',
        title: t('mp.training.side.title'),
        lines: [t('mp.training.side.text')],
        items: [
            ...PLAYER_FACTIONS.map((side) => ({
                label: t(`mp.faction.${side}`),
                // (Conquest: what the side's strength means for taking and holding planets.)
                sub: view.mode === GAME_MODE.CONQUEST ? t(`mp.conquest.side.${side}`) : t(`mp.training.side.${side}`, { pilots: SIDE_SEATS[side] }),
                value: t(`mp.training.side.tag.${side}`),
                select: () => view.setSide(side),
            })),
            modeRow(t, view),
            { label: t('ui.back'), select: view.closeTraining },
            exitItem,
        ],
    };
}

/** The ship and the piece of equipment for the match, and the row that starts it. */
function setupMenu(game, state, t, view, exitItem) {
    const { session, lan, sound } = game;
    const { side } = view;
    const ships = PLAYER_SHIPS.map((entry) => entry.classId);
    const ship = state.settings.playerShip;
    const changeShip = (step) => () => session.updateSettings({ playerShip: cycle(ships, ship, step) });
    // The quartermaster: one piece to take along, or none yet (it can be chosen in the match). The pieces that suit the side say so.
    const { loadout, pilotName } = view;
    const pieces = [null, ...equipmentOffered(view.mode)];
    const piece = loadout.equipment;
    const changePiece = (step) => () => lan.setLoadout({ equipment: cycle(pieces, piece, step) });
    const pieceName = piece ? t(`mp.equipment.${piece}.name`) : '—';
    const recommended = Boolean(piece) && BATTLE_ROYALE.training.gear[side].includes(piece);
    // A pilot who tries the pirates has nothing to choose: they start with a piece of everything (BATTLE_ROYALE.pirates).
    const kitted = isPirate(side);
    const storesRow = kitted
        ? { label: t('mp.equipment.title'), sub: t('mp.lan.loadoutKitNote'), value: t('mp.equipment.allIssued', { count: BATTLE_ROYALE.pirates.kit }) }
        : {
            label: t('mp.equipment.title'),
            sub: piece ? t(`mp.equipment.${piece}.text`, EQUIPMENT_TEXT_PARAMS[piece]) : t('mp.lan.loadoutLater'),
            value: recommended ? t('mp.training.setup.gearValue', { name: pieceName }) : pieceName,
            left: changePiece(-1), right: changePiece(1), select: changePiece(1),
        };
    const changeSide = (step) => () => view.setSide(cycle(PLAYER_FACTIONS, side, step));
    const start = () => {
        sound.unlock();
        view.launch(ship, () => {
            session.updateSettings({ multiplayerSeen: true, ...(view.mode === GAME_MODE.CONQUEST ? { conquestSeen: true } : {}) });
            lan.startTraining(side, { name: pilotName || t('mp.lan.namePlaceholder'), mode: view.mode });
        });
    };
    return {
        key: 'training:setup',
        title: `${t('mp.training.setup.title', { faction: t(`mp.faction.${side}`) })} · ${t(gameModeText(view.mode).name)}`,
        lines: [t(kitted ? 'mp.training.setup.textKit' : 'mp.training.setup.text', { bots: MAX_PLAYERS - 1 }), `${t('mp.training.gear.title')}: ${t(`mp.training.gear.${side}`)}`],
        items: [
            { label: t('mp.training.setup.start'), select: start },
            {
                id: 'ship', label: t('mp.lan.ship'), sub: `${t(`playerShip.${ship}.role`)} · ${t('ui.vr.shipDetails')}`, value: t(`ship.${ship}`),
                left: changeShip(-1), right: changeShip(1), select: view.openShipPage,
            },
            storesRow,
            { label: t('mp.training.setup.side'), value: t(`mp.faction.${side}`), left: changeSide(-1), right: changeSide(1), select: changeSide(1) },
            { label: t('ui.back'), select: () => view.setSide(null) },
            exitItem,
        ],
    };
}

/** The training match being set up: the choice of a side, then of ship and equipment. */
export function trainingMenu(game, state, t, view, exitItem) {
    return view.side ? setupMenu(game, state, t, view, exitItem) : sideMenu(t, view, exitItem);
}
