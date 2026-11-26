import { BATTLE_ROYALE, MAX_PLAYERS, PLAYER_FACTIONS, SIDE_SEATS } from '../config/battleRoyale.js';
import { PLAYER_SHIPS } from '../config/playerShips.js';
import { EQUIPMENT_ORDER, EQUIPMENT_TEXT_PARAMS } from '../modes/battleRoyale/equipment.js';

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

/** The row on the multiplayer menu that leads here, for whoever wants a training match (again). */
export function trainingRow(t, view) {
    return { id: 'training', label: t('mp.training.open'), sub: t('mp.training.openHint'), select: view.openTraining };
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
                sub: t(`mp.training.side.${side}`, { pilots: SIDE_SEATS[side] }),
                value: t(`mp.training.side.tag.${side}`),
                select: () => view.setSide(side),
            })),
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
    const pieces = [null, ...EQUIPMENT_ORDER];
    const piece = loadout.equipment;
    const changePiece = (step) => () => lan.setLoadout({ equipment: cycle(pieces, piece, step) });
    const pieceName = piece ? t(`mp.equipment.${piece}.name`) : '—';
    const recommended = Boolean(piece) && BATTLE_ROYALE.training.gear[side].includes(piece);
    const changeSide = (step) => () => view.setSide(cycle(PLAYER_FACTIONS, side, step));
    const start = () => {
        sound.unlock();
        view.launch(ship, () => {
            session.updateSettings({ multiplayerSeen: true });
            lan.startTraining(side, { name: pilotName || t('mp.lan.namePlaceholder') });
        });
    };
    return {
        key: 'training:setup',
        title: t('mp.training.setup.title', { faction: t(`mp.faction.${side}`) }),
        lines: [t('mp.training.setup.text', { bots: MAX_PLAYERS - 1 }), `${t('mp.training.gear.title')}: ${t(`mp.training.gear.${side}`)}`],
        items: [
            { label: t('mp.training.setup.start'), select: start },
            {
                id: 'ship', label: t('mp.lan.ship'), sub: `${t(`playerShip.${ship}.role`)} · ${t('ui.vr.shipDetails')}`, value: t(`ship.${ship}`),
                left: changeShip(-1), right: changeShip(1), select: view.openShipPage,
            },
            {
                label: t('mp.equipment.title'),
                sub: piece ? t(`mp.equipment.${piece}.text`, EQUIPMENT_TEXT_PARAMS[piece]) : t('mp.lan.loadoutLater'),
                value: recommended ? t('mp.training.setup.gearValue', { name: pieceName }) : pieceName,
                left: changePiece(-1), right: changePiece(1), select: changePiece(1),
            },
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
