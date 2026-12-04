import { BATTLE_ROYALE, MAX_PLAYERS, STAR_SYSTEM } from '../config/battleRoyale.js';
import { GAME_MODE_ORDER, gameModeText, knownGameMode } from '../config/gameModes.js';
import { PLAYER_SHIPS } from '../config/playerShips.js';
import { MATCH_ACTION, MATCH_PANEL, OUTRO_ACT } from '../modes/battleRoyale/BattleRoyalePresenter.js';
import { clockText, conquestScoreText, dropMapText, introWords, isConquest, jumpChoice, matchOutcome, meteorMapText, raidMapText, planetStateText, rankPlayers, reentryText, respawnBlockedKey, rosterBySide } from '../modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../modes/battleRoyale/collapse.js';
import { EQUIPMENT, EQUIPMENT_ORDER, EQUIPMENT_TEXT_PARAMS, equipmentOffered } from '../modes/battleRoyale/equipment.js';
import { LAN_STATUS, LOBBY_SCOPE, ROOM_STATE, ROOM_VISIBILITY } from '../net/lobby/LanMultiplayer.js';
import { useLanStore } from '../net/lobby/lanStore.js';
import { CHAT_PHRASES } from '../net/match/chat.js';
import { FEED_TYPE } from '../net/match/feed.js';
import { MATCH_PHASE } from '../net/match/matchState.js';
import { LINK_STATUS } from '../net/transport/PeerLink.js';
import { PHASE } from '../state/GameSession.js';
import { TUTORIAL_STATE } from '../state/Tutorial.js';
import { feedText } from '../ui/feedText.js';
import { isStoryShown, matchMenuPlace } from './menuPlacement.js';
import { recordLine } from './VRAccountMenu.js';
import { exitVR } from './vrState.js';
import { drawStarMap, fallFrame, respawnMarks } from './vrStarMap.js';

/**
 * Multiplayer inside the headset: the LAN lobby, and in a match the star map (with the
 * beacon on it), the equipment, what to say to the other players, where to come back after
 * being shot down, the menu and the result. The flat page's screens for these (ui/
 * multiplayer) cannot be seen in VR; these are the same choices as rows for VRMenu, which
 * draws them and moves the selection (see there for what a row is).
 *
 * In flight a press of A opens the star map (there are no comms lines to skip in a match),
 * and keeping A down docks at a station or lets go of it.
 */

const cycle = (list, current, step) => list[(list.indexOf(current) + step + list.length) % list.length];
const ORBITS = STAR_SYSTEM.planets.map((planet) => planet.id);
/**
 * Rows that fit, at a comfortable height, under the star map on the menu of a pilot who is down
 * with the two lines of rules above it (xr/VRMenu.js lays the panel out); with more, the rules go.
 */
const RESPAWN_ROWS_WITH_RULES = 6;

/**
 * True while the player's ship is lost and the menu of where to come back (or of whom to
 * watch, once their side is out) is up - not while they have put it away to watch somebody fly,
 * nor while the replay of their own last flight is on (it comes back when that ends; A ends it).
 */
function isDownMenuOpen(state) {
    const you = state.match?.you;
    // (Nor while a card of a training match has the game stopped: the card is read first, with the controllers its own.)
    const cardUp = state.tutorial?.state === TUTORIAL_STATE.ASK;
    return Boolean(you) && !you.alive && (Boolean(you.respawn) || you.out) && !state.matchWatchView && !state.matchReplay?.playing && !cardUp;
}

/** True when a multiplayer panel should be up over the flight view: the story, the map, what to say, where to come back once shot down. */
export function isMatchMenuOpen(state) {
    const { match } = state;
    return Boolean(match) && (match.intro != null || Boolean(state.matchOutro) || Boolean(state.matchPanel) || Boolean(state.chat?.open) || isDownMenuOpen(state));
}

/**
 * The multiplayer menu for the current state, or null when the game's own menus apply.
 * @param {object} game { session, sound, lan }
 * @param {object} state the game store
 * @param {(key: string, params?: object) => string} t
 * @param {{ lobbyOpen: boolean, setLobbyOpen: (open: boolean) => void, openShipPage: () => void,
 *   commsPlayers: boolean, setCommsPlayers: (open: boolean) => void }} view whether the player opened
 *   the LAN lobby from the VR title menu, the way to the ship page (VRMenu.buildShipPage), and whether,
 *   on the menu of things to say, the list of players to mute is open
 */
export function buildMatchMenu(game, state, t, view) {
    const { session, lan } = game;
    const lanState = useLanStore.getState();
    const exitItem = { label: t('ui.vr.exit'), select: () => exitVR() };

    if (session.phase === PHASE.TITLE) {
        if (lanState.room) return lobbyRoom(game, state, lanState, t, view, exitItem);
        if (view.lobbyOpen) return lobbyBrowser(game, state, lanState, t, view, exitItem);
        return null;
    }
    const match = state.match;
    if (!match) return null;
    if (session.phase === PHASE.MATCH_OVER) return result(lan, lanState, state, t, exitItem);
    if (session.phase === PHASE.PAUSED) {
        // A training match stands still under its menu, and the menu switches its teaching cards off and on.
        const training = state.matchTraining;
        const coaching = () => session.match?.presenter?.setCoaching(!training.coaching);
        return {
            key: 'match:menu',
            title: t('mp.pause.title'),
            lines: [t(training ? 'mp.training.pauseNote' : 'mp.pause.note')],
            columns: t('ui.vr.controls').split(' · '),
            items: [
                { label: t('ui.resume'), select: () => session.resume() },
                ...(training ? [{ label: t('mp.training.coaching'), value: t(training.coaching ? 'ui.on' : 'ui.off'), left: coaching, right: coaching, select: coaching }] : []),
                { label: t('mp.pause.leave'), select: () => lan.leaveRoom() },
                exitItem,
            ],
        };
    }
    if (session.phase !== PHASE.PLAYING || !match.you) return null;
    if (state.matchOutro) return ending(state, t);
    const presenter = session.match?.presenter;
    if (match.intro != null) return introduction(presenter, state, t);
    if (!presenter) return null;
    // Something to say to the others: opened from the map or from the menu of a pilot who is down, and over both.
    if (state.chat?.open) return comms(session, state, match, t, view);
    if (state.matchPanel === MATCH_PANEL.MAP) return starMap(session, presenter, match, t);
    if (state.matchPanel === MATCH_PANEL.EQUIPMENT) return equipment(presenter, match, t);
    // Shot down: the choice of where to come back stays up until the pilot is (the map can be looked at
    // meanwhile, and it is put away to watch a comrade fly).
    if (isDownMenuOpen(state)) return respawn(session, presenter, match, t, state.matchReplay);
    return null;
}

// ---- The lobby --------------------------------------------------------------------------------

/**
 * The player's ship as a row: left and right change it, the trigger opens the ship page with
 * everything about it. `editable` false (the room is playing a match): it only shows.
 */
function shipRow(game, state, t, view, editable = true) {
    const { session, lan } = game;
    const ships = PLAYER_SHIPS.map((entry) => entry.classId);
    const ship = state.settings.playerShip;
    const change = (step) => () => {
        if (!editable) return;
        session.updateSettings({ playerShip: cycle(ships, ship, step) });
        lan.pushProfile();
    };
    return {
        id: 'ship', label: t('mp.lan.ship'), sub: `${t(`playerShip.${ship}.role`)} · ${t('ui.vr.shipDetails')}`, value: t(`ship.${ship}`),
        left: change(-1), right: change(1), select: () => { if (editable) view.openShipPage(); },
    };
}

/**
 * The mode to play as a row: left and right step through the modes (config/gameModes.js).
 * `mode`: the one chosen now - the player's own choice, or in a room what the room plays.
 */
function modeRow(lan, mode, t) {
    const change = (step) => () => lan.setGameMode(cycle(GAME_MODE_ORDER, mode, step));
    const text = gameModeText(mode);
    return { id: 'mode', label: t('mp.mode.label'), sub: t(text.hint), value: t(text.name), left: change(-1), right: change(1), select: change(1) };
}

function lobbyBrowser(game, state, lanState, t, view, exitItem) {
    const { lan, sound } = game;
    const global = lanState.scope === LOBBY_SCOPE.GLOBAL;
    const mode = knownGameMode(state.settings.multiplayerMode);
    const lines = [t(gameModeText(mode).rules)];
    if (lanState.error) lines.push(t(lanState.error));
    if (lanState.status === LAN_STATUS.CONNECTING) lines.push(t('mp.lan.connecting'));
    const items = [];
    if (lanState.status === LAN_STATUS.OFFLINE) items.push({ label: t('mp.lan.retry'), select: () => lan.open() });
    if (lanState.status === LAN_STATUS.ONLINE && global) {
        // Anywhere: quick match or a private room. (A friend's code needs a keyboard: that is on the flat page.)
        if (lanState.matching) {
            lines.push(t('mp.global.searching'));
            items.push({ label: t('mp.global.cancel'), select: () => lan.leaveRoom() });
        } else {
            lines.push(t('mp.global.note'));
            items.push({ label: t('mp.global.quickMatch'), sub: t('mp.global.quickMatchHint'), select: () => { sound.unlock(); lan.quickMatch(); } });
            items.push({ label: t('mp.global.private'), sub: t('mp.global.privateHint'), select: () => { sound.unlock(); lan.createPrivateRoom(); } });
        }
    } else if (lanState.status === LAN_STATUS.ONLINE) {
        for (const room of lanState.rooms) {
            items.push({ label: `${t('mp.lan.join')} · ${room.hostName}`, sub: room.hostDeviceName, value: `${room.playerCount} / ${room.maxPlayers}`, select: () => lan.joinRoom(room.code) });
        }
        items.push({ label: t('mp.lan.create'), sub: lanState.rooms.length === 0 ? t('mp.lan.noRooms') : null, select: () => lan.createRoom() });
    }
    // What to play (a quick match finds a room of that mode, a room opened here plays it) and the ship to
    // go in with, chosen before a room is: a quick match may start soon after it is found.
    if (lanState.status === LAN_STATUS.ONLINE && !lanState.matching) items.push(modeRow(lan, mode, t), shipRow(game, state, t, view));
    items.push({ label: t('ui.back'), select: () => { lan.close(); view.setLobbyOpen(false); } }, exitItem);
    return { key: `lan:browser:${lanState.scope}`, title: t(global ? 'mp.global.title' : 'mp.lan.title'), lines, items };
}

function lobbyRoom(game, state, lanState, t, view, exitItem) {
    const { lan, sound } = game;
    const { room, me, links } = lanState;
    const self = room.players.find((player) => player.playerId === me?.playerId);
    const inLobby = room.state === ROOM_STATE.LOBBY;
    // A public room starts itself, on a countdown, once everybody is ready: no start, no options for its host, who says "ready" like the others.
    const isPublic = room.visibility === ROOM_VISIBILITY.PUBLIC;
    const alone = room.players.length === 1;
    // Linked to somebody is enough to be ready: the match is given to a device everybody reaches. (Alone, there is nobody to link to.)
    const linked = alone || Object.values(links).includes(LINK_STATUS.OPEN);
    const lines = [`${t(`mp.room.${room.visibility ?? ROOM_VISIBILITY.NETWORK}`)} · ${t(gameModeText(room.mode).name)} · ${t('mp.lan.roomCode')}  ${room.code}`];
    if (isPublic && inLobby) {
        const seconds = lanState.startsAt === null ? null : Math.max(0, Math.ceil((lanState.startsAt - Date.now()) / 1000));
        lines.push(seconds !== null ? t(lan.canStartAlone ? 'mp.global.startsInAlone' : 'mp.global.startsIn', { seconds })
            : !linked ? t('mp.global.linking')
                : !self?.ready ? t(alone ? 'mp.global.readyAlone' : 'mp.global.readyFirst')
                    : !room.players.every((player) => player.ready) ? t('mp.global.waitingReady')
                        : t('mp.global.waiting', { count: room.players.length, max: room.maxPlayers }));
        if (lan.isHost) lines.push(t('mp.global.hostNote'));
    }
    for (const player of room.players) {
        const ready = player.ready ? t('mp.lan.ready') : t('mp.lan.notReady');
        lines.push(`${player.displayName}${player.isHost ? ` (${t('mp.lan.host')})` : ''} · ${player.deviceName} · ${t(`ship.${player.shipClassId}`)} · ${ready}`);
    }
    if (lanState.error) lines.push(t(lanState.error));
    if (!inLobby) lines.push(t('mp.lan.matchRunning'));
    // (Sides are dealt when the match starts: whoever is dealt into the pirates has a piece of everything, whatever is chosen below.)
    if (inLobby) lines.push(t('mp.lan.loadoutPirate'));

    const items = [shipRow(game, state, t, view, inLobby)];
    // The quartermaster: one piece to take along, or none yet (it can be chosen in the match).
    const pieces = [null, ...equipmentOffered(knownGameMode(room.mode))];
    const piece = lanState.loadout.equipment;
    const pieceRow = (step) => () => { if (inLobby) lan.setLoadout({ equipment: cycle(pieces, piece, step) }); };
    items.push({
        label: t('mp.equipment.title'),
        sub: piece ? t(`mp.equipment.${piece}.text`, EQUIPMENT_TEXT_PARAMS[piece]) : t('mp.lan.loadoutLater'),
        value: piece ? t(`mp.equipment.${piece}.name`) : '—',
        left: pieceRow(-1), right: pieceRow(1), select: pieceRow(1),
    });
    const readyItem = {
        label: self?.ready ? t('mp.lan.setNotReady') : t('mp.lan.setReady'),
        sub: !linked ? t(`mp.lan.link.${Object.values(links).includes(LINK_STATUS.CONNECTING) ? LINK_STATUS.CONNECTING : LINK_STATUS.CLOSED}`)
            : isPublic ? t('mp.global.readyHint') : t('mp.lan.waitingForHost'),
        disabled: !inLobby || !linked,
        select: () => { sound.unlock(); lan.setReady(!self?.ready); },
    };
    if (isPublic && lan.isHost) {
        // Nothing to set and nothing to start: "ready", like everybody - and, with nobody else here, the countdown need not be waited out.
        items.push(readyItem);
        if (lan.canStartAlone) {
            items.push({
                label: t('mp.global.startNow'),
                sub: t('mp.global.startNowHint', { count: BATTLE_ROYALE.bots.fillTo - 1 }),
                select: () => { sound.unlock(); lan.startMatch(); },
            });
        }
    } else if (lan.isHost) {
        if (inLobby) items.push(modeRow(lan, knownGameMode(room.mode), t));
        const paces = Object.keys(BATTLE_ROYALE.paces);
        const pace = room.settings?.pace ?? BATTLE_ROYALE.defaultPace;
        const paceRow = (step) => () => lan.setOptions({ settings: { ...room.settings, pace: cycle(paces, pace, step) } });
        items.push({ label: t('mp.lan.pace'), sub: t(gameModeText(room.mode).paceHint[pace] ?? `mp.lan.paceHint.${pace}`), value: t(`mp.lan.pace.${pace}`), left: paceRow(-1), right: paceRow(1), select: paceRow(1) });
        // Empty seats: taken by computer-flown players, or left empty.
        const botSettings = ['fill', 'none'];
        const bots = room.settings?.bots ?? BATTLE_ROYALE.bots.defaultSetting;
        const botsRow = (step) => () => lan.setOptions({ settings: { ...room.settings, bots: cycle(botSettings, bots, step) } });
        const seats = { count: BATTLE_ROYALE.bots.fillTo };
        items.push({ label: t('mp.lan.bots'), sub: t('mp.lan.botsHint', seats), value: t(`mp.lan.bots.${bots}`, seats), left: botsRow(-1), right: botsRow(1), select: botsRow(1) });
        items.push({
            label: t('mp.lan.start'),
            sub: lan.canStart ? null : t('mp.lan.startWaiting'),
            disabled: !lan.canStart,
            select: () => { sound.unlock(); lan.startMatch(); },
        });
    } else {
        items.push(readyItem);
        if (!linked) items.push({ label: t('mp.lan.linkRetry'), select: () => lan.retryLink() });
    }
    // The host can put a player out, in any kind of room.
    if (lan.isHost && inLobby) {
        for (const player of room.players) {
            if (!player.isHost) items.push({ label: `${t('mp.lan.kick')} · ${player.displayName}`, value: player.ready ? t('mp.lan.ready') : t('mp.lan.notReady'), select: () => lan.kick(player.playerId) });
        }
    }
    items.push({ label: isPublic && inLobby ? t('mp.global.cancel') : t('mp.lan.leave'), select: () => lan.leaveRoom() }, exitItem);
    return { key: 'lan:room', title: t(lanState.scope === LOBBY_SCOPE.GLOBAL ? 'mp.global.title' : 'mp.lan.title'), lines, items };
}

// ---- The story before a match, and its ending -------------------------------------------------

/**
 * The story before a match (ui/multiplayer/MatchCinematic.jsx in the headset). While the pilot
 * watches it, it plays all round them with its words as a caption (xr/vrCaption.js), so this
 * panel is not shown (menuPlacement.js): it is open only so that a press of A or a trigger
 * skips the story. Skipped, it shows what there is to know while the others watch on: the
 * three sides with their pilots, and how many have skipped.
 */
function introduction(presenter, state, t) {
    const { match } = state;
    const place = matchMenuPlace(state, false);
    if (isStoryShown(state)) {
        return { key: 'match:intro:show', title: '', lines: [], items: [{ label: t('mp.intro.skipVR'), select: () => presenter?.skipIntro() }], footer: '', place };
    }
    const words = introWords(match);
    const lines = [t(words.brief), t(words.goal)];
    for (const side of rosterBySide(match)) {
        const count = side.players.length === 0 ? t('mp.intro.noPilots')
            : side.players.length === 1 ? t('mp.intro.onePilot') : t('mp.intro.pilots', { count: side.players.length });
        const yours = side.faction === match.you?.faction ? ` (${t('mp.intro.yours')})` : '';
        const names = side.players.map((player) => player.name).join(', ');
        lines.push(`${t(`mp.faction.${side.faction}`)}${yours} · ${count}${names ? `: ${names}` : ''}`);
    }
    if (match.skip) lines.push(t('mp.intro.waiting', match.skip));
    lines.push(t('mp.intro.entering', { seconds: match.intro }));
    return { key: 'match:intro', title: t(words.title), lines, items: [], footer: '', place };
}

/**
 * The ending: the show plays straight ahead with nothing over it, so this panel is not shown
 * (menuPlacement.js). It is open all the same, so that the controllers work the menu, not the
 * ship; the result comes up in front once the show is over.
 */
function ending(state, t) {
    const outro = state.matchOutro;
    const kind = !outro.winner ? 'none' : outro.won ? 'won' : 'lost';
    const faction = outro.winner ? t(`mp.faction.${outro.winner}`) : '';
    const words = outro.words ?? (outro.act === OUTRO_ACT.FALL ? `mp.outro.fall.${kind}` : `mp.outro.${kind}`);
    return {
        key: `match:outro:${outro.act}:${kind}`,
        title: t(`${words}.title`),
        lines: [t(`${words}.text`, { faction })],
        items: [],
        footer: '',
        tone: outro.won ? 'victory' : 'failure',
        place: matchMenuPlace(state, false),
    };
}

// ---- In a match -------------------------------------------------------------------------------

function planetLine(planet, match, t) {
    const station = planet.owner ? t('mp.map.station', { faction: t(`mp.faction.${planet.owner}`) }) : t('mp.map.stationFree');
    // Conquest: no planet falls in, and whose a station is everybody knows.
    if (isConquest(match)) return planet.known ? `${t('mp.map.forces', planet.forces)} · ${station}` : `${t('mp.conquest.map.unknown')} · ${station}`;
    const timer = planet.changesIn === null ? ''
        : ` · ${t(planet.status === PLANET_STATUS.SAFE ? 'mp.hud.fallsIn' : 'mp.hud.goneIn', { seconds: planet.changesIn })}`;
    const intel = planet.known ? `${t('mp.map.forces', planet.forces)} · ${station}` : t('mp.map.unknown');
    return `${t(`mp.hud.status.${planet.status}`)}${timer} · ${intel}`;
}

function starMap(session, presenter, match, t) {
    const { you } = match;
    const here = match.planets.find((planet) => planet.id === you.planet);
    const orbitsTo = (planet) => Math.abs(ORBITS.indexOf(planet.id) - ORBITS.indexOf(you.planet));
    const close = () => presenter.setPanel(null);
    const items = [];
    // (Docking is not here: in the headset it is A, kept down - see XRGamepadInput.js.)
    // (What is at each planet is on the map above; the rows only say where a jump - or a beacon - can go.)
    for (const planet of match.planets) {
        const jump = jumpChoice(you, orbitsTo(planet));
        if (!jump) continue;
        // Going on the chip before the drive has charged: say what it costs.
        const value = jump.block ? t(jump.block.key, jump.block.params)
            : jump.overdrive && you.jump.cooldown > 0 ? t('mp.map.overdriveCharging', { seconds: you.jump.cooldown }) : planetStateText(t, match, planet);
        items.push({
            label: `${jump.overdrive ? t('mp.map.overdrive') : t('mp.map.jump')} · ${t(`mp.planet.${planet.id}`)}`,
            planet: planet.id,
            value,
            disabled: Boolean(jump.block),
            select: () => presenter.jumpTo(planet.id),
        });
    }
    if (you.alive && you.equipment[EQUIPMENT.BEACON] > 0) {
        for (const planet of match.planets) {
            if (orbitsTo(planet) !== 1 || planet.beacon) continue;
            items.push({
                label: `${t('mp.map.beacon')} · ${t(`mp.planet.${planet.id}`)}`,
                planet: planet.id,
                value: `×${you.equipment[EQUIPMENT.BEACON]}`,
                select: () => presenter.launchBeacon(planet.id),
            });
        }
    }
    items.push(
        // (Said from here, the map is put away with it: the pilot is back at the helm at once.)
        commsRow(session, t, close),
        { label: t('mp.vr.gear'), value: you.picks > 0 ? t('mp.equipment.picks', { count: you.picks }) : carriedLine(you, t), select: () => presenter.setPanel(MATCH_PANEL.EQUIPMENT) },
        {
            label: t('mp.hud.refit'), value: String(you.points), disabled: !you.alive || you.points === 0,
            select: () => { close(); session.handleAction(MATCH_ACTION.REFIT); },
        },
        // (While the pirates vote on a call: yes and no in its place, for a pilot who has not answered.)
        ...(you.raidVote ? [
            {
                label: t('mp.raid.vote.agree'), value: `${you.raidVote.agreed}/${you.raidVote.voters} · ${you.raidVote.left}s`, disabled: you.raidVote.you,
                select: () => { close(); session.handleAction(MATCH_ACTION.SUMMON); },
            },
            { label: t('mp.raid.vote.refuse'), disabled: you.raidVote.you, select: () => { close(); session.handleAction(MATCH_ACTION.SUMMON_NO); } },
        ] : [{
            label: t('mp.hud.summon'), value: String(you.summons), disabled: !you.alive || you.summons === 0,
            select: () => { close(); session.handleAction(MATCH_ACTION.SUMMON); },
        }]),
        { label: t('mp.map.close'), select: close },
    );
    const lines = [`${t(`mp.faction.${you.faction}`)} · ${here ? `${t(`mp.planet.${here.id}`)} · ${planetLine(here, match, t)}` : ''}`];
    // Conquest: how long is left, and the ore each side has mined.
    if (isConquest(match)) lines.push(t('mp.conquest.map.score', { time: clockText(match.conquest.left), ...match.conquest.ore }));
    if (match.finalStand !== null) lines.push(t('mp.map.finalStand', { seconds: match.finalStand }));
    // What is happening to the whole system: a pod (where, and what is in it - the map marks the planet), a meteor shower (where), else a flare.
    const { flare = null, drop = null, meteors = null } = match.events ?? {};
    if (drop) lines.push(`${t(`mp.planet.${drop.planet}`)} · ${dropMapText(t, drop)}`);
    else if (meteors) lines.push(`${t(`mp.planet.${meteors.planet}`)} · ${meteorMapText(t, meteors)}`);
    else if (flare) lines.push(t(flare.in > 0 ? 'mp.flare.mapComing' : 'mp.flare.map', { seconds: flare.in > 0 ? flare.in : flare.left }));
    // A pirate battleship that has come for a station the pilot's side has eyes on: the first there is.
    const raided = match.planets.find((planet) => planet.raid && raidMapText(t, planet.raid));
    if (raided) lines.push(`${t(`mp.planet.${raided.id}`)} · ${raidMapText(t, raided.raid)}`);
    return {
        key: 'match:map',
        title: t('mp.map.title'),
        lines,
        // The whole system at a glance, as on the flat page; redrawn whenever anything on it changes.
        // The planet a jump or beacon row goes to is framed while the row is selected.
        // (And several times a second while a planet on it is falling into the black hole.)
        diagram: (ctx, x, y, width, row) => drawStarMap(ctx, x, y, width, match, t, { focus: row?.planet ?? null, clock: presenter.fallClock }),
        diagramKey: JSON.stringify([match.planets, you.planet, fallFrame(presenter.fallClock)]),
        items,
    };
}

// ---- Talking to the other players --------------------------------------------------------------

/**
 * The row that leads to the menu of things to say; its value is the channel it would be said on.
 * `before` runs first: the window this row is on, closing.
 */
function commsRow(session, t, before = null) {
    return {
        id: 'comms',
        label: t('mp.vr.comms'),
        value: t(`mp.chat.tag.${session.chat.channel}`),
        select: () => {
            before?.();
            session.openChat();
        },
    };
}

/** Lines said lately that the menu has room for above its rows, and the characters of each that fit on one row of the panel. */
const COMMS_HISTORY = 2;
const COMMS_LINE_LENGTH = 34;

/** A line cut to one row of the panel: the menu's eleven rows need the room (the feed showed it whole). */
function oneRow(text) {
    const characters = Array.from(text);
    // (A Chinese character is about twice as wide as a Latin letter.)
    let width = 0;
    const kept = [];
    for (const character of characters) {
        width += character.charCodeAt(0) > 0x2e7f ? 1 : 0.5;
        if (width > COMMS_LINE_LENGTH) return `${kept.join('').trimEnd()}…`;
        kept.push(character);
    }
    return text;
}

/**
 * What to say to the other players (ui/multiplayer/ChatPanel.jsx in the headset, where nothing
 * can be typed): the channel - the player's own side, or everybody in the system - and a row
 * for each ready phrase (net/match/chat.js); picking one says it and puts the menu away. Above
 * them, the last few lines said. A row sets how the pilot takes part in the talking aloud (the
 * left stick, kept clicked, is the key to speak: xr/XRGamepadInput.js). A second page lists the
 * other people in the match, each of whom can be muted - what they write and what they say.
 * (State: state/MatchChat.js and state/MatchVoice.js, the store's `chat` and `voice`.)
 */
function comms(session, state, match, t, view) {
    const { chat } = session;
    const { channel, history, muted, notice } = state.chat;
    const close = () => {
        view.setCommsPlayers(false);
        chat.close();
    };
    if (view.commsPlayers) {
        const me = session.match?.localPlayerId ?? null;
        const others = match.players.filter((player) => !player.bot && player.id !== me);
        return {
            key: 'match:comms:players',
            title: t('mp.vr.commsMute'),
            lines: others.length === 0 ? [t('mp.chat.noPlayers')] : [],
            items: [
                ...others.map((player) => {
                    const isMuted = muted.includes(player.id);
                    const toggle = () => chat.setMuted(player.id, !isMuted);
                    return { label: player.name, sub: t(`mp.faction.${player.faction}`), value: isMuted ? t('mp.chat.muted') : '—', select: toggle, left: toggle, right: toggle };
                }),
                { label: t('mp.vr.commsBack'), select: () => view.setCommsPlayers(false) },
            ],
        };
    }
    const lines = history.slice(-COMMS_HISTORY).map((line) => oneRow(feedText(t, { type: FEED_TYPE.CHAT, ...line })));
    if (notice) lines.push(t(`mp.chat.${notice.reason}`, { seconds: notice.seconds ?? 0 }));
    else if (lines.length === 0) lines.push(t('mp.vr.commsNote'));
    const flip = () => chat.switchChannel();
    // Talking aloud: on, on but deaf to the channel everybody is on, or off (the player's settings; state/MatchVoice.js).
    const { voice } = state;
    const listening = !voice.enabled ? 'off' : voice.hearAll ? 'all' : 'team';
    const listen = (step) => () => {
        const next = cycle(['all', 'team', 'off'], listening, step);
        session.updateSettings({ voice: next !== 'off', voiceAll: next !== 'team' });
    };
    return {
        key: 'match:comms',
        title: t('mp.chat.title'),
        lines,
        items: [
            // (No second line under a row here: with eleven rows there is no room for one.)
            { label: t('mp.chat.channel'), value: t(`mp.chat.tag.${channel}`), left: flip, right: flip, select: flip },
            ...CHAT_PHRASES.map((phrase) => ({ label: t(`mp.chat.phrase.${phrase}`), select: () => { if (chat.say({ phrase }).ok) close(); } })),
            { label: t('mp.vr.voice'), value: t(`mp.vr.voice.${listening}`), left: listen(-1), right: listen(1), select: listen(1) },
            { label: t('mp.vr.commsMute'), value: muted.length > 0 ? String(muted.length) : null, select: () => view.setCommsPlayers(true) },
            { label: t('mp.map.close'), select: close },
        ],
    };
}

/** What the pilot carries, in a few words: "Beacon ×1 · Overdrive chip ×1", or a dash for nothing. */
function carriedLine(you, t) {
    const carried = EQUIPMENT_ORDER.filter((item) => you.equipment[item] > 0);
    return carried.length === 0 ? '—' : carried.map((item) => `${t(`mp.equipment.${item}.name`)} ×${you.equipment[item]}`).join(' · ');
}

/** The quartermaster's stores (ui/multiplayer/EquipmentPanel.jsx in the headset): a row for each piece. */
function equipment(presenter, match, t) {
    const { you } = match;
    const items = equipmentOffered(match.mode).map((item) => ({
        label: t(`mp.equipment.${item}.name`),
        sub: t(`mp.equipment.${item}.text`, EQUIPMENT_TEXT_PARAMS[item]),
        value: `×${you.equipment[item]}`,
        disabled: you.picks === 0 || you.equipment[item] >= BATTLE_ROYALE.equipment.stack,
        select: () => presenter.pickEquipment(item),
    }));
    items.push(
        { label: t('mp.map.title'), select: () => presenter.setPanel(MATCH_PANEL.MAP) },
        { label: t('mp.map.close'), select: () => presenter.setPanel(null) },
    );
    const effects = Object.entries(you.effects).filter(([, seconds]) => seconds > 0).map(([item, seconds]) => t(`mp.equipment.effect.${item}`, { seconds }));
    return {
        key: 'match:equipment',
        title: t('mp.equipment.title'),
        // (What is on right now goes on one line: six pieces and two more rows need the room.)
        // A pilot dealt into the pirates, with nothing to choose just now: why they carry a piece of everything.
        lines: [
            you.picks > 0 ? t('mp.equipment.picks', { count: you.picks }) : t(you.kitted ? 'mp.equipment.noPicksPirate' : 'mp.equipment.noPicks'),
            ...(effects.length > 0 ? [effects.join(' · ')] : []),
        ],
        items,
    };
}

/**
 * Shot down (ui/multiplayer/MatchHud.jsx RespawnPrompt in the headset): the wait, the star map
 * with the stations the side holds marked on it (the one the pilot is sent to if the clock
 * runs out, those that may be chosen, and those that may not: being taken, or about to be
 * swallowed), then a row for each station that may be chosen - the first is the default -
 * the replay of the pilot's last flight (`replay`, the store's `matchReplay`, while there is
 * one to show: choosing it puts the menu away until it is over) and the comrades to watch.
 * The station or comrade whose row is selected is framed on the map. The station rows are there during the wait too, but cannot be chosen yet. The gear
 * row leads to the equipment (and from there to the whole star map, with what is at the
 * pilot's planet).
 *
 * The map takes no more of the view than the rows did: it is drawn into the same panel, the
 * line saying what the trigger does moves to the panel's foot, and when there are many rows
 * the rules make room for them.
 */
function respawn(session, presenter, match, t, replay) {
    const { you } = match;
    const replayRows = replay ? [{
        id: 'replay', label: t('mp.replay.watch'), value: t('mp.replay.length', { seconds: replay.seconds }), select: () => presenter.startReplay(),
    }] : [];
    if (you.out) {
        return {
            key: 'match:out',
            title: t('mp.out.title'),
            lines: [t('mp.out.text')],
            // (No map here: every pilot still flying, of any side, may be watched - up to nine rows.)
            items: [...replayRows, ...watchRows(presenter, match, t), commsRow(session, t), { label: t('mp.map.title'), select: () => presenter.setPanel(MATCH_PANEL.MAP) }],
            tone: 'failure',
        };
    }
    const comeback = you.respawn;
    const conquest = isConquest(match);
    const ready = comeback.wait === 0;
    // Conquest, and the pilot's side holds no station: nothing to choose - they jump back in where it entered the system.
    const reentry = comeback.reentry ?? null;
    const open = comeback.stations.length > 0;
    const none = !open && comeback.contested.length === 0 && comeback.falling.length === 0;
    const headline = reentry ? reentryText(t, comeback)
        : !ready ? t('mp.respawn.waiting', { seconds: comeback.wait })
        : none ? t('mp.respawn.noStation')
            : !open ? t(respawnBlockedKey(comeback)) : t('mp.respawn.choose', { seconds: comeback.choose ?? 0 });
    const statusOf = (planetId) => match.planets.find((planet) => planet.id === planetId)?.status ?? PLANET_STATUS.SAFE;
    // (Stations being taken or about to fall in are marked on the map, not listed: they cannot be chosen.)
    const items = comeback.stations.map((planetId, index) => {
        // (Conquest: no planet falls in, so there is nothing to say of one but that it is the default.)
        const status = conquest ? null : t(`mp.hud.status.${statusOf(planetId)}`);
        return {
            id: `respawn:${planetId}`,
            planet: planetId,
            label: t('mp.respawn.station', { planet: t(`mp.planet.${planetId}`) }),
            value: [status, index === 0 ? t('mp.respawn.default') : null].filter(Boolean).join(' · ') || null,
            disabled: !ready,
            select: () => presenter.respawnAt(planetId),
        };
    });
    items.push(...replayRows, ...watchRows(presenter, match, t), commsRow(session, t), {
        label: t('mp.vr.gear'),
        value: you.picks > 0 ? t('mp.equipment.picks', { count: you.picks }) : carriedLine(you, t),
        select: () => presenter.setPanel(MATCH_PANEL.EQUIPMENT),
    });
    // With more rows than fit under the map, the two lines of rules give way to them (the headline stays).
    const lines = [headline];
    if (items.length <= RESPAWN_ROWS_WITH_RULES) {
        lines.push(reentry ? t('mp.conquest.respawn.reentryText', { planet: t(`mp.planet.${reentry}`), next: comeback.next })
            : none ? t('mp.respawn.noStationText') : t(conquest ? 'mp.conquest.respawn.text' : 'mp.respawn.text', { next: comeback.next }));
    }
    if (match.finalStand !== null) lines.push(t('mp.map.finalStand', { seconds: match.finalStand }));
    const marks = respawnMarks(comeback);
    return {
        // A new key when the stations can be chosen, and when one starts or stops being taken or
        // starts to fall: the selection goes back to the first one offered, never left on one that cannot be chosen.
        key: `match:respawn:${ready && open ? 'ready' : 'waiting'}:${comeback.contested.join()}:${comeback.falling.join()}`,
        title: t('mp.hud.dead'),
        lines,
        diagram: (ctx, x, y, width, row) => drawStarMap(ctx, x, y, width, match, t, { marks, focus: row?.planet ?? null, clock: presenter.fallClock }),
        diagramKey: JSON.stringify([match.planets, you.planet, marks, fallFrame(presenter.fallClock)]),
        items,
        footer: ready && open ? t('mp.respawn.vrFooter') : undefined,
        tone: 'failure',
    };
}

/**
 * A row for each pilot a player who is down may watch (their comrades in the air; anybody once
 * their side is out): choosing one puts the menu away and the view behind that ship. A brings
 * the menu back. And a row that stops watching.
 */
function watchRows(presenter, match, t) {
    const { you } = match;
    const rows = presenter.watchCandidates().map((id) => {
        const player = match.players.find((entry) => entry.id === id);
        const mate = you.team.find((entry) => entry.id === id);
        return {
            id: `watch:${id}`,
            planet: mate?.planet ?? null,
            label: t('mp.vr.watch', { name: player?.name ?? id }),
            sub: player && player.faction !== you.faction ? t(`mp.faction.${player.faction}`) : null,
            value: you.watching === id ? '◉' : mate?.planet ? t(`mp.planet.${mate.planet}`) : null,
            select: () => {
                presenter.watch(id);
                presenter.setWatchView(true);
            },
        };
    });
    if (you.watching) rows.push({ label: t('mp.vr.watchStop'), select: () => presenter.watch(null) });
    return rows;
}

/** The result, with the way back to the lobby. */
function result(lan, lanState, state, t, exitItem) {
    const { match } = state;
    const outcome = matchOutcome(t, match);
    const lines = [outcome.text];
    // Conquest: the ore each side had mined when the clock ran out.
    if (isConquest(match) && match.phase === MATCH_PHASE.OVER) lines.push(conquestScoreText(t, match));
    // What the match did for the pilot's record (experience, rank), or that a guest's match is not kept.
    const record = !state.matchTraining && match.phase === MATCH_PHASE.OVER ? recordLine(t, lanState, match.matchId) : null;
    if (record) lines.push(record);
    const players = match.players?.length ? rankPlayers(match) : [];
    players.slice(0, MAX_PLAYERS).forEach((player, index) => {
        lines.push(`${index + 1}. ${player.name} · ${t(`mp.faction.${player.faction}`)} · ${player.score.toLocaleString()}`);
    });
    const online = Boolean(lanState.room) && lanState.status === LAN_STATUS.ONLINE;
    // A training match has no lobby to go back to: it says what a match online will be like, and offers another.
    const training = Boolean(state.matchTraining);
    const items = [];
    if (training) {
        lines.push(t('mp.training.result.note'));
        items.push({ label: t('mp.training.result.again'), select: () => lan.restartTraining() });
    }
    if (online && lan.isHost) items.push({ label: t('mp.result.backToLobby'), select: () => lan.returnToLobby() });
    else if (online) lines.push(t('mp.result.waitingForHost'));
    items.push({ label: t(training ? 'mp.training.result.leave' : 'mp.result.leave'), select: () => lan.leaveRoom() }, exitItem);
    return { key: `match:result:${outcome.titleKey}`, title: outcome.title, lines, items, tone: outcome.tone, place: matchMenuPlace(state, true) };
}
