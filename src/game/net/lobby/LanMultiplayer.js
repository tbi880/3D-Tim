import { knownGameMode } from '../../config/gameModes.js';
import { gameModeOf } from '../../modes/index.js';
import { ClientMatch } from '../match/ClientMatch.js';
import { HostSeat } from '../match/HostSeat.js';
import { normalizeMatchInfo } from '../match/matchInfo.js';
import { SoloSeat, createSteppedClock } from '../match/SoloSeat.js';
import { NET, cleanIceServers } from '../netConfig.js';
import { MSG } from '../protocol.js';
import { MatchServer } from '../server/MatchServer.js';
import { LINK_STATUS } from '../transport/PeerLink.js';
import { LOBBY_ERROR } from './LobbyClient.js';
import { MatchRejoin } from './MatchRejoin.js';
import { packSnapshot, unpackSnapshot } from './matchSnapshot.js';

/** Values of the backend's LanRoomState. */
export const ROOM_STATE = Object.freeze({ LOBBY: 'Lobby', IN_MATCH: 'InMatch' });

/** Values of the backend's LanRoomVisibility: who can find a room (anybody with its code can join it). */
export const ROOM_VISIBILITY = Object.freeze({
    /** Listed to the players on the network it was created from. */
    NETWORK: 'Network',
    /** Filled by quick match from anywhere; the server starts it once enough players are in. */
    PUBLIC: 'Public',
    /** Code only. */
    PRIVATE: 'Private',
});

/** Which multiplayer the player opened from the title screen. */
export const LOBBY_SCOPE = Object.freeze({
    /** Players on one Wi-Fi: rooms on this network are listed. */
    LAN: 'lan',
    /** Players anywhere: quick match, or a room's code. */
    GLOBAL: 'global',
});

export const LAN_STATUS = Object.freeze({ OFFLINE: 'offline', CONNECTING: 'connecting', ONLINE: 'online' });

/** Errors this side raises itself, next to the server's `lan.*` codes (all have text in the i18n files). */
export const LAN_ERROR = Object.freeze({
    ROOM_CLOSED: 'lan.roomClosed', NO_LINK: 'lan.noLink', LINK_FAILED: 'lan.linkFailed',
    /** The host put this player out of the room. */
    KICKED: 'lan.kicked',
    /** Quick match: no host could be reached, in any of the rooms tried. */
    NO_HOST_REACHABLE: 'lan.noHostReachable',
});

const MAX_NAME_LENGTH = 20;
/** Who the player is in a training match: it has no lobby server to say. */
export const TRAINEE_ID = 'trainee';
/** Seconds before a joining player's device tries again to reach the host after a failed attempt. */
const RELINK_DELAY = 1.5;
const RELINK_ATTEMPTS = 3;
/** Seconds between a change in this device's links and its report of them to the lobby server. */
const REPORT_DELAY = 1;
/** Seconds without a word from the host after which the link to it is taken to carry nothing (see `takeOver`). */
const QUIET_HOST_LINK = 2;
/** Quick match: rooms whose host this device could not reach that are tried before giving up. */
const MATCH_ROOMS_TRIED = 3;

export const initialLanState = () => ({
    /** LAN_STATUS: the connection to the lobby server. */
    status: LAN_STATUS.OFFLINE,
    /** Code of the last thing that went wrong (a `lan.*` i18n key), or null. */
    error: null,
    /** Who the lobby server takes this device to be: { playerId, isGuest, accountName }. */
    me: null,
    /** Rooms on this network that can be joined (LanRoomSummaryDTO). */
    rooms: [],
    /** The room this device is in (LanRoomStateDTO), or null. */
    room: null,
    /** Links to other devices by player id (LINK_STATUS): on the host one per player, elsewhere the one to the host. */
    links: {},
    /** The name this player goes by. */
    pilotName: '',
    /** What the player takes into the next match: { equipment } - a piece of the mode's equipment, or null. */
    loadout: { equipment: null },
    /** LOBBY_SCOPE: which multiplayer the player opened. */
    scope: LOBBY_SCOPE.LAN,
    /** True from asking for a quick match until the match starts (or the player gives up): rooms come and go by themselves. */
    matching: false,
    /** A public room's countdown: the time (`Date.now()` milliseconds) the server starts the match at, or null. */
    startsAt: null,
    /**
     * What the lobby server made of the last match (`onMatchSettled`): `{ matchId, queue, status, mine }`, where `mine` is
     * what it gave this player's account (experience, level, rank), or null for a guest. Null until a match is settled.
     */
    settlement: null,
    /** While a page loaded afresh finds its way back to the match it was in, or has found there is none: REJOIN (MatchRejoin.js); else null. */
    rejoining: null,
});

/** How long after a report of a match's end failed to reach the lobby server it is tried again (seconds), and how often. */
const RESULT_RETRY_DELAYS = Object.freeze([2, 5, 10]);

/** A number the lobby server sent, or 0. */
const numberOr0 = (value) => (Number.isFinite(value) ? value : 0);

/**
 * The lobby server's settlement of a match, as this player sees it: checked, with their own line picked out.
 * Null for something that is not a settlement.
 */
export function readSettlement(raw, playerId) {
    if (!raw || typeof raw !== 'object' || typeof raw.matchId !== 'string') return null;
    const line = (Array.isArray(raw.players) ? raw.players : []).find((player) => player?.playerId === playerId);
    return {
        matchId: raw.matchId,
        queue: String(raw.queue ?? ''),
        status: String(raw.status ?? ''),
        mine: line ? {
            outcome: String(line.outcome ?? ''),
            xpGained: numberOr0(line.xpGained),
            level: Math.max(1, numberOr0(line.level)),
            levelXp: numberOr0(line.levelXp),
            levelXpNeeded: numberOr0(line.levelXpNeeded),
            leveledUp: Boolean(line.leveledUp),
            ladderChange: numberOr0(line.ladderChange),
            tier: typeof line.tier === 'string' ? line.tier : null,
            division: numberOr0(line.division),
            points: numberOr0(line.points),
            placementsLeft: numberOr0(line.placementsLeft),
        } : null,
    };
}

/**
 * Multiplayer, from the lobby to the match and back: the one object the menus talk to. It
 * serves both kinds (LOBBY_SCOPE): players on one Wi-Fi, who see each other's rooms, and
 * players anywhere, who are matched into public rooms or share a room's code. The rooms,
 * the links and the match are the same; only how a room is found differs. (The names say
 * "LAN" because that came first.)
 *
 * It keeps three things in step:
 *  - the lobby server (LobbyClient): which rooms exist, who is in this one, who is ready;
 *  - the links between the devices (PeerLink): every device in a room connects straight to
 *    every other as soon as it enters, so a link that will not work shows up in the lobby
 *    and not when the match starts - and, in a quick match, sends this device on to another
 *    room by itself;
 *  - the game session: when the server announces a match, the host's device starts a
 *    MatchServer and every device a ClientMatch on the same GameSession the campaign uses.
 *
 *
 * Whose device runs a match is not whoever owns the room. Every device measures how fast it
 * simulates and its round trip to each of the others, and reports it; the lobby server
 * gives the match to the best of them. And because every device is linked to every other,
 * the match can outlive that device: if it is lost, the next in the line it kept (it also
 * kept them supplied with checkpoints of the whole match) builds a server from the last
 * checkpoint, tells the others, and they turn to it ("Who runs the match" below). Across the
 * internet the lobby server is the referee of that: the host sends it a snapshot every second,
 * and a device that has lost the host asks it what to do ("The lobby server as referee").
 *
 * A match outlasts the page it is played on, too: a device whose page is loaded afresh comes
 * back into the ship that waited for it (`resumeMatch`, MatchRejoin.js).
 *
 * It has no React in it; the menus read its state from a store (`store.set` / `store.get`).
 */
export class LanMultiplayer {
    /**
     * @param {object} params
     * @param {import('../../state/GameSession.js').GameSession} params.session
     * @param {{ set: (partial: object) => void, get: () => object }} params.store holds `initialLanState()`
     * @param {(handlers: object) => import('./LobbyClient.js').LobbyClient} params.createLobby
     * @param {(options: object) => object} params.createLink builds a PeerLink ({ initiator, sendSignal, onStatus })
     * @param {{ name: string, kind: string }} params.device from describeDevice
     * @param {{ load: () => string, save: (name: string) => void }} params.nameStore remembers the player's name
     * @param {{ load: () => object, save: (loadout: object) => void }} [params.loadoutStore] remembers the player's loadout
     * @param {object} [params.timers] { setTimeout, clearTimeout }
     * @param {() => number} [params.now] wall clock in milliseconds (a public room's countdown, round trips between devices)
     * @param {() => number} [params.measureStepCost] how fast this device simulates (lobby/hostFitness.js); slow to run, so asked once
     * @param {EventTarget | null} [params.networkEvents] says `online` when this device's network is back (the browser window)
     * @param {import('./matchTicket.js').MatchTicketStore | null} [params.tickets] where the match being played is kept
     *        track of outside the page, to come back to if the page is loaded afresh (default: nowhere)
     */
    constructor({
        session, store, createLobby, createLink, device, nameStore, loadoutStore = null, timers = globalThis, now = Date.now, measureStepCost = () => 0,
        networkEvents = typeof globalThis.addEventListener === 'function' ? globalThis : null, tickets = null,
    }) {
        this.session = session;
        this.networkEvents = networkEvents;
        /** The network is back: a lobby connection being tried again is tried now. */
        this.onNetworkBack = () => {
            const retry = this.lobbyRetry;
            if (!retry || retry.trying) return;
            this.timers.clearTimeout(retry.timer);
            this.rejoinLobby(retry);
        };
        this.store = store;
        this.createLink = createLink;
        this.device = device;
        this.nameStore = nameStore;
        this.loadoutStore = loadoutStore;
        this.timers = timers;
        this.now = now;
        /** STUN / TURN servers from the lobby server, for every link this device opens. */
        this.iceServers = cleanIceServers(null);
        /** Quick match: codes of rooms whose host this device could not reach. */
        this.unreachableRooms = [];
        this.measureStepCost = measureStepCost;
        /** Milliseconds this device takes for a step of the benchmark simulation; null until measured. */
        this.stepCost = null;
        /** @type {Map<string, object>} player id -> link: one to every other player in the room */
        this.links = new Map();
        /** Links this device is trying again, by player id: { timer, attempts }. */
        this.relinks = new Map();
        /** Round trip in milliseconds to each linked player, as last measured. */
        this.peerRtt = new Map();
        /**
         * When something last came over the link to each player, by `now`: its opening, or a message while no match
         * uses it (the pings every couple of seconds). A link the match uses is the match's to watch.
         */
        this.heardAt = new Map();
        this.pingTimer = null;
        this.reportTimer = null;
        /** The match server, while this device is hosting a match. */
        this.server = null;
        /** This device's own client in the match being played (on the host's device too), or null. */
        this.client = null;
        /** The player whose device runs the match being played. */
        this.matchHostId = null;
        /** While the match being played is a training match (`startTraining`): how it was asked for, `{ side, name }`. No room, no links, no lobby server. Else null. */
        this.training = null;
        /** While looking for a new host: { tried: Set of player ids, timer }. */
        this.succession = null;
        /** The latest term of the match the lobby server has ruled on, as far as this device has heard (see `onMatchHost`). */
        this.refereeTerm = 0;
        /** While this device's client has lost its host and the lobby server is asked about it: { since, timer, asking, renewedAt }. */
        this.hostSearch = null;
        /** True while a snapshot is on its way to the lobby server (the next waits for it). */
        this.uploading = false;
        /** While trying to get back to the lobby server during a match: { attempt, timer }. */
        this.lobbyRetry = null;
        /** A report of a match's end that has not reached the lobby server yet: { matchId, result, attempt, timer }. */
        this.resultReport = null;
        /** Called when the lobby server has settled a match this device played in (the account's career has changed). */
        this.onSettled = null;
        /** Keeps track of the match outside the page, and brings a page loaded afresh back into it. */
        this.rejoin = new MatchRejoin(this, tickets);
        this.lobby = createLobby({
            onRoomUpdated: (room) => this.onRoomUpdated(room),
            onRoomClosed: () => this.onRoomClosed(),
            onRoomListChanged: (rooms) => this.store.set({ rooms: Array.isArray(rooms) ? rooms : [] }),
            onMatchStarted: (start) => this.onMatchStarted(start),
            onSignal: (signal) => this.onSignal(signal),
            onKicked: () => this.onKicked(),
            onMatchHostChanged: (ruling) => this.onMatchHost(ruling),
            onMatchSettled: (settlement) => this.onMatchSettled(settlement),
            onDisconnected: () => this.onDisconnected(),
            onResumeToken: (token) => this.rejoin.noteToken(token),
        });
        store.set({ pilotName: cleanName(nameStore.load()), loadout: cleanLoadout(loadoutStore?.load()) });
    }

    get state() {
        return this.store.get();
    }

    get isHost() {
        const { room, me } = this.state;
        return Boolean(room && me && room.hostPlayerId === me.playerId);
    }

    get inMatch() {
        return Boolean(this.session.match);
    }

    // ---- The lobby server --------------------------------------------------------------------

    /**
     * Connects to the lobby server (as the signed-in account, or as a guest), lists the rooms
     * on this network and asks which STUN / TURN servers to use.
     * @param {string} [scope] LOBBY_SCOPE: which multiplayer the player opened
     */
    async open(scope = this.state.scope) {
        this.store.set({ scope });
        if (this.state.status !== LAN_STATUS.OFFLINE) return;
        this.store.set({ status: LAN_STATUS.CONNECTING, error: null });
        try {
            this.stepCost ??= this.measureStepCost();
            const me = await this.lobby.connect();
            const rooms = await this.lobby.listRooms();
            // Without the server's list the default STUN servers still connect most devices.
            this.iceServers = cleanIceServers(await this.lobby.getIceServers().catch(() => null));
            this.store.set({ status: LAN_STATUS.ONLINE, me, rooms });
        } catch (error) {
            this.store.set({ status: LAN_STATUS.OFFLINE, error: codeOf(error) });
        }
    }

    /**
     * Leaves the room and the lobby server. (A match being played is not left by this - its
     * ticket stays, and a page that comes back in time is back in it: leaving a match is `leaveRoom`.)
     */
    async close() {
        this.rejoin.stop();
        this.stopLobbyRetry();
        this.dropLinks();
        this.unreachableRooms = [];
        await this.lobby.disconnect();
        this.store.set({ ...initialLanState(), pilotName: this.state.pilotName, loadout: this.state.loadout, scope: this.state.scope });
    }

    /** Connects again as whoever is signed in now (after the player signed in or out). */
    async reopen() {
        if (this.state.room) return;
        await this.close();
        await this.open();
    }

    /** Runs a lobby request; a refusal becomes `error` in the store instead of an exception. */
    async attempt(request) {
        this.store.set({ error: null });
        try {
            return await request();
        } catch (error) {
            this.store.set({ error: codeOf(error) });
            return null;
        }
    }

    profile() {
        return {
            displayName: this.state.pilotName,
            deviceName: this.device.name,
            deviceKind: this.device.kind,
            shipClassId: this.session.settings.playerShip,
            // Two games that speak different versions cannot play each other: the lobby keeps them apart.
            protocol: NET.protocolVersion,
        };
    }

    // ---- Rooms -------------------------------------------------------------------------------

    /**
     * The mode this player has chosen to play (config/gameModes.js; the session's `multiplayerMode`
     * setting, kept between visits): what a room they open, a quick match they ask for and a
     * training match they start are. A room they join plays what its host chose.
     */
    get gameMode() {
        return knownGameMode(this.session.settings.multiplayerMode);
    }

    /** Chooses the mode to play. The host of a room that is still gathering changes what the room plays with it. */
    setGameMode(mode) {
        const chosen = knownGameMode(mode);
        if (chosen !== this.session.settings.multiplayerMode) this.session.updateSettings({ multiplayerMode: chosen });
        const { room } = this.state;
        // (A public room was found by its mode: it plays what everybody in it asked for.)
        const mine = room && this.isHost && room.state === ROOM_STATE.LOBBY && room.visibility !== ROOM_VISIBILITY.PUBLIC;
        if (mine && room.mode !== chosen) return this.setOptions({ mode: chosen });
        return Promise.resolve(null);
    }

    /** Opens a room for the chosen mode: one listed to this network by default; `options.visibility` (ROOM_VISIBILITY) says otherwise. */
    async createRoom(options = {}) {
        const asked = { mode: this.gameMode, ...options };
        this.enterRoom(await this.attempt(() => this.lobby.createRoom(this.profile(), asked)));
    }

    /**
     * The lobby server's answer to creating or joining a room. A room that has been joined
     * is also announced to everybody in it, and by the time the answer is read newer news of
     * it may already be here: the answer only counts if nothing else has said so yet.
     */
    enterRoom(room) {
        if (room && this.state.room?.code !== room.code) this.onRoomUpdated(room);
    }

    /** Opens a room nobody finds by themselves: for friends anywhere who are given its code. */
    createPrivateRoom() {
        return this.createRoom({ visibility: ROOM_VISIBILITY.PRIVATE });
    }

    /**
     * Quick match: asks the lobby server for the best public room that is gathering players
     * (it opens one if there is none). Finding a room that works is this device's business: one
     * that closes, or whose host cannot be reached, is swapped for another. In the room every
     * player says when they are ready - its host too, who is one only by having come first; the
     * server starts the match once everybody has - and, after a longer wait, for a player nobody
     * has joined (`canStartAlone`).
     */
    async quickMatch() {
        this.unreachableRooms = [];
        this.store.set({ matching: true });
        await this.seekMatch();
    }

    async seekMatch() {
        const criteria = { mode: this.gameMode, avoid: this.unreachableRooms };
        const room = await this.attempt(() => this.lobby.quickMatch(this.profile(), criteria));
        if (room) this.enterRoom(room);
        else this.store.set({ matching: false });
    }

    async joinRoom(code) {
        this.enterRoom(await this.attempt(() => this.lobby.joinRoom(code, this.profile())));
    }

    /** Leaves the room - and, in a quick match, stops looking for another. (A training match has no room: leaving it only ends it.) */
    async leaveRoom() {
        if (this.training) {
            this.endMatch();
            return;
        }
        this.dropLinks();
        this.store.set({ room: null, links: {}, matching: false, startsAt: null });
        if (this.inMatch) this.endMatch();
        await this.attempt(() => this.lobby.leaveRoom());
        await this.refreshRooms();
    }

    /** Asks for the list of rooms again (it is also pushed by the server whenever it changes). */
    async refreshRooms() {
        try {
            this.store.set({ rooms: await this.lobby.listRooms() });
        } catch {
            // Not being able to refresh is not worth an error on screen: the list is pushed as well.
        }
    }

    setReady(ready) {
        return this.attempt(() => this.lobby.setReady(ready));
    }

    /** Host: puts a player out of the room (in the lobby; they cannot come back into this room). */
    kick(playerId) {
        return this.attempt(() => this.lobby.kickPlayer(playerId));
    }

    /** Changes the name the player goes by, here and in the room if they are in one. */
    setPilotName(name) {
        const pilotName = cleanName(name);
        this.nameStore.save(pilotName);
        this.store.set({ pilotName });
        return this.pushProfile();
    }

    /**
     * Changes what the player takes into the next match. It stays on this device: nobody in
     * the room is told, and the game mode asks the host for it when the match begins.
     */
    setLoadout(changes) {
        const loadout = cleanLoadout({ ...this.state.loadout, ...changes });
        this.loadoutStore?.save(loadout);
        this.store.set({ loadout });
    }

    /** Tells the room about a change to the player's name or ship (the ship is the session's `playerShip` setting). */
    pushProfile() {
        if (!this.state.room || this.state.room.state !== ROOM_STATE.LOBBY) return Promise.resolve(null);
        return this.attempt(() => this.lobby.updateProfile(this.profile()));
    }

    /** Host: changes the room's options ({ mode, settings, maxPlayers }; what is left out stays). */
    setOptions(options) {
        return this.attempt(() => this.lobby.updateOptions(options));
    }

    /** Owner: true when the match can start: everybody is ready and this device is linked to every other. */
    get canStart() {
        const { room, links } = this.state;
        if (!this.isHost || room.state !== ROOM_STATE.LOBBY) return false;
        return room.players.every((player) => player.isHost || (player.ready && links[player.playerId] === LINK_STATUS.OPEN));
    }

    /**
     * True for a player alone in a public room who has said they are ready: nobody else has
     * turned up yet, and they need not wait out the room's countdown (the server gives one
     * player longer, for somebody to join) - `startMatch` begins the match now, with
     * computer-flown players in every other seat.
     */
    get canStartAlone() {
        const { room } = this.state;
        return this.isHost && room.state === ROOM_STATE.LOBBY && room.visibility === ROOM_VISIBILITY.PUBLIC
            && room.players.length === 1 && room.players[0].ready;
    }

    startMatch() {
        return this.attempt(() => this.lobby.startMatch());
    }

    /** Host: ends the match for everybody and reopens the lobby. */
    returnToLobby() {
        return this.attempt(() => this.lobby.endMatch());
    }

    // ---- What the lobby server tells us ------------------------------------------------------

    onRoomUpdated(room) {
        const seconds = room.startsInSeconds;
        this.store.set({ room, startsAt: Number.isFinite(seconds) ? this.now() + Math.max(0, seconds) * 1000 : null });
        // The host has ended the match: back to the lobby with everybody else - and then the
        // links follow the room again, also for those who dropped off its list during the match.
        if (room.state === ROOM_STATE.LOBBY && this.inMatch) this.endMatch();
        this.syncLinks(room);
        // On the device that runs the match: a player who is away and whose place the room no longer keeps -
        // they left it, or the server gave them up - is not coming back, and is out now, not when the grace runs out.
        if (this.server && this.inMatch && room.state === ROOM_STATE.IN_MATCH) {
            const kept = new Set(room.players.map((player) => player.playerId));
            this.server.dropAwayUnless((playerId) => kept.has(playerId));
        }
    }

    onRoomClosed() {
        const seeking = this.state.matching && !this.inMatch;
        this.dropLinks();
        this.store.set({ room: null, links: {}, startsAt: null, error: seeking ? null : LAN_ERROR.ROOM_CLOSED });
        if (this.inMatch) this.endMatch();
        // A quick match whose room went away before it started (its host left) simply looks for another.
        if (seeking) this.seekMatch();
        else this.refreshRooms();
    }

    /** The host has put this player out of the room. They are not looking for another: that is theirs to ask for. */
    onKicked() {
        this.dropLinks();
        this.store.set({ room: null, links: {}, matching: false, startsAt: null, error: LAN_ERROR.KICKED });
        if (this.inMatch) this.endMatch();
        this.refreshRooms();
    }

    /**
     * The lobby server is gone. A match in progress does not need it - the devices talk to
     * each other - so it plays on, and this device tries to get its place back (the server
     * keeps it for a while; see `rejoinLobby`). Otherwise the lobby is over.
     */
    onDisconnected() {
        if (!this.inMatch) this.dropLinks();
        this.store.set({ status: LAN_STATUS.OFFLINE, me: this.inMatch ? this.state.me : null, room: this.inMatch ? this.state.room : null, rooms: [], error: LOBBY_ERROR.OFFLINE });
        if (this.inMatch) this.retryLobbySoon();
    }

    retryLobbySoon() {
        if (this.lobbyRetry) return;
        this.lobbyRetry = { attempt: 0, timer: null, trying: false };
        // The browser says when the network is back (another Wi-Fi, mobile data): it is tried at once then.
        this.networkEvents?.addEventListener('online', this.onNetworkBack);
        this.scheduleLobbyRetry();
    }

    scheduleLobbyRetry() {
        const retry = this.lobbyRetry;
        const delay = NET.lobbyRetryDelays[retry.attempt];
        if (delay === undefined) {
            this.stopLobbyRetry();
            return;
        }
        retry.attempt += 1;
        retry.timer = this.timers.setTimeout(() => this.rejoinLobby(retry), delay * 1000);
    }

    stopLobbyRetry() {
        if (!this.lobbyRetry) return;
        this.timers.clearTimeout(this.lobbyRetry.timer);
        this.lobbyRetry = null;
        this.networkEvents?.removeEventListener('online', this.onNetworkBack);
    }

    /**
     * Connects to the lobby server again and takes back this device's place: the same player,
     * in the same room, in the same match - so the others can reach it again (links are made
     * through the server) and, across the internet, the server can be asked who runs the match.
     * A place that is gone (too long away) is not replaced by a new one: a match in progress
     * has no use for a stranger, so the device plays on without the lobby.
     */
    async rejoinLobby(retry) {
        if (this.lobbyRetry !== retry || retry.trying) return;
        if (!this.inMatch || this.state.status !== LAN_STATUS.OFFLINE) {
            this.stopLobbyRetry();
            return;
        }
        let back = null;
        retry.trying = true;
        try {
            back = await this.lobby.resume(this.rejoin.tokens);
        } catch {
            back = null;
        }
        retry.trying = false;
        if (this.lobbyRetry !== retry) return;
        if (!back) {
            this.scheduleLobbyRetry();
            return;
        }
        this.stopLobbyRetry();
        if (!back.room || !this.inMatch || back.me?.playerId !== this.state.me?.playerId) {
            await this.lobby.disconnect();
            return;
        }
        this.store.set({ status: LAN_STATUS.ONLINE, error: null, me: back.me });
        this.rejoin.settleTokens();
        this.onRoomUpdated(back.room);
        if (back.match) await this.onMatchHost(back.match);
    }

    /**
     * Called once the game has loaded: if this device was in a match when its page went away
     * (reloaded, closed and opened again), takes it back into the match (MatchRejoin.js).
     * @returns {Promise<boolean>} whether it is on its way back in
     */
    resumeMatch() {
        return this.rejoin.run();
    }

    /** The player gives the way back up, or has read that there was none. */
    dismissRejoin() {
        return this.rejoin.dismiss();
    }

    onMatchStarted(start) {
        const info = normalizeMatchInfo(start);
        const localPlayerId = this.state.me.playerId;
        const createClient = (link) => this.createClient(info, link);
        this.stopResultReport();
        this.store.set({ matching: false, startsAt: null, settlement: null, rejoining: null });
        this.matchHostId = info.hostPlayerId;
        this.succession = null;
        this.refereeTerm = 0;

        // The lobby server has chosen whose device runs the match: maybe this one, maybe not the room owner's.
        if (info.hostPlayerId === localPlayerId) {
            this.server = this.createServer(info, { hostPlayerId: localPlayerId });
            for (const [playerId, link] of this.links) {
                if (link.isOpen) this.server.attachLink(playerId, link);
            }
            this.session.beginMatch(new HostSeat({ server: this.server, createClient, localPlayerId }));
            this.rejoin.remember();
            return;
        }
        const link = this.links.get(info.hostPlayerId);
        if (!link?.isOpen) {
            this.matchHostId = null;
            this.store.set({ error: LAN_ERROR.NO_LINK });
            return;
        }
        this.session.beginMatch(createClient(link));
        this.rejoin.remember();
    }

    /**
     * This device's own client in a match (`this.client` from here on).
     * @param {object} info the match (normalizeMatchInfo)
     * @param {object | null} link the link to its host; null for a device that is back in the match and has yet to reach it
     * @param {object} [options]
     * @param {object | null} [options.loadout] what the player takes into the match (default: what they chose in the lobby)
     * @param {() => void} [options.onPlaced] called once the host's first welcome has put the device in the match
     */
    createClient(info, link, { loadout = this.state.loadout, onPlaced = null } = {}) {
        // Players anywhere are further apart than players on one Wi-Fi: their ships are drawn a little later, and smoother for it;
        // and a host across the internet that goes quiet for a moment is given longer before it is given up.
        const { global } = this;
        this.client = new ClientMatch({
            info, link, onPlaced,
            localPlayerId: this.state.me.playerId,
            interpolationDelay: global ? NET.internetInterpolationDelay : NET.interpolationDelay,
            hostLostTimeout: global ? NET.internetHostLostTimeout : NET.hostLostTimeout,
            presenter: gameModeOf(info).createPresenter(loadout),
            onHostLost: () => this.onHostLost(),
            linkReport: () => this.fitness(),
            onDecided: (state) => this.reportResult(info.matchId, state),
        });
        return this.client;
    }

    // ---- The match's end, for the record ------------------------------------------------------

    /**
     * Tells the lobby server how the match ended, as this device was told by its host: who won,
     * and every pilot's part (the match's `record`). Every device does: the server did not see the
     * match, and settles it - experience, rank, the account's history - on what most of them
     * say, so no one device's word decides it. A report that does not get through (the lobby
     * connection is being made again) is tried a few more times.
     */
    reportResult(matchId, state) {
        if (!Array.isArray(state?.record) || !this.state.room) return;
        this.stopResultReport();
        this.resultReport = { matchId, result: { winner: state.winner ?? null, players: state.record }, attempt: 0, timer: null };
        this.sendResultReport(this.resultReport);
    }

    async sendResultReport(report) {
        try {
            await this.lobby.reportMatchResult(report.matchId, report.result);
        } catch (error) {
            // Refused is refused (the match is settled already, or is not this room's any more); unreachable is worth another try.
            const delay = codeOf(error) === LOBBY_ERROR.OFFLINE ? RESULT_RETRY_DELAYS[report.attempt] : undefined;
            if (this.resultReport !== report) return;
            if (delay === undefined) {
                this.resultReport = null;
                return;
            }
            report.attempt += 1;
            report.timer = this.timers.setTimeout(() => this.sendResultReport(report), delay * 1000);
            return;
        }
        if (this.resultReport === report) this.resultReport = null;
    }

    stopResultReport() {
        if (this.resultReport) this.timers.clearTimeout(this.resultReport.timer);
        this.resultReport = null;
    }

    /** The lobby server has settled a match: what it gave this player's account is kept for the results screen. */
    onMatchSettled(raw) {
        const settlement = readSettlement(raw, this.state.me?.playerId);
        if (!settlement) return;
        this.store.set({ settlement });
        this.onSettled?.(settlement);
    }

    createServer(info, options) {
        // A player whose link breaks keeps their ship for a while, to come back to: their network may only be catching
        // its breath, or their page being loaded afresh. (A player who leaves the room is out at once: `onRoomUpdated`.)
        const server = new MatchServer({ info, mode: gameModeOf(info).createRules(info), rejoinGrace: NET.rejoinGrace, ...options });
        // A device that has taken the match over says so on every link; one that hears of a later takeover stands down.
        server.onTakeover = (fromPlayerId, term, hostPlayerId) => this.onTakeoverNotice(fromPlayerId, term, hostPlayerId);
        if (this.global) server.onSnapshotDue = () => { this.sendSnapshot(server); };
        // Its own checkpoints, kept outside the page: what this device goes on from if its page is the one that is lost.
        server.onCheckpoint = (text) => this.rejoin.keepCheckpoint(text);
        return server;
    }

    // ---- A training match ---------------------------------------------------------------------

    /**
     * Starts a training match: the player's first match, alone on this device, on the side they
     * asked to try (config/battleRoyale.js `training`). Nothing of the lobby is in it - no room,
     * no other device, no server to ask - so it starts at once, with the computer flying every
     * other seat, and it can stand still (net/match/SoloSeat.js). The ship is the session's
     * `playerShip` setting and the equipment the lobby's `loadout`, as in any match.
     * @param {string} side the side to fly for (the mode's `settings.training`)
     * @param {object} [options]
     * @param {string} [options.name] what the player is called in it (default: the name they go by)
     * @param {number} [options.seed] the match's seed (default: drawn by chance)
     * @param {string} [options.mode] the mode to learn (default: the one the player has chosen to play)
     * @returns {boolean} false if it could not be started (the player is in a room, or in a match)
     */
    startTraining(side, { name = this.state.pilotName, seed = Math.floor(Math.random() * 0x7fffffff), mode: asked = this.gameMode } = {}) {
        if (this.state.room || this.inMatch) return false;
        const info = normalizeMatchInfo({
            matchId: `training-${seed}`,
            seed,
            hostPlayerId: TRAINEE_ID,
            mode: knownGameMode(asked),
            settings: { training: side },
            players: [{ playerId: TRAINEE_ID, displayName: name, shipClassId: this.session.settings.playerShip }],
        });
        const mode = gameModeOf(info);
        const clock = createSteppedClock();
        const server = new MatchServer({ info, mode: mode.createRules(info), now: clock.now });
        const createClient = (link) => new ClientMatch({
            info, localPlayerId: TRAINEE_ID, link, now: clock.now, presenter: mode.createPresenter(this.state.loadout),
        });
        this.training = { side, name, mode: info.mode };
        this.store.set({ matching: false, startsAt: null, error: null });
        this.session.beginMatch(new SoloSeat({ server, createClient, localPlayerId: TRAINEE_ID, clock }));
        return true;
    }

    /** Ends the training match being played and starts another like it: the same side and mode, a new draw of everything else. */
    restartTraining() {
        const asked = this.training;
        if (!asked) return false;
        this.endMatch();
        return this.startTraining(asked.side, { name: asked.name, mode: asked.mode });
    }

    endMatch() {
        this.training = null;
        this.server = null;
        this.client = null;
        this.matchHostId = null;
        this.refereeTerm = 0;
        this.clearSuccession();
        this.stopHostSearch();
        this.stopLobbyRetry();
        // (Nothing is left to come back to: the ticket is torn up.)
        this.rejoin.forget();
        this.store.set({ rejoining: null });
        this.session.enterTitle();
        // The match had the links' packets; in the lobby they are this controller's again.
        for (const [playerId, link] of this.links) this.watchLink(playerId, link);
    }

    // ---- Links between the devices -----------------------------------------------------------

    /**
     * Keeps the links in step with who is in the room: one to every other player. Of two
     * players the one who joined later reaches for the other, so both ends never call at once.
     *
     * While a match is on, a player missing from the room keeps their link. The room is the
     * lobby server's list, and a device whose connection to the lobby server dropped (a blip
     * of its network, a phone between masts) is taken off it - while its link, and its place
     * in the match, are fine. A player who really leaves closes their links themselves
     * (`leaveRoom`), and a device that is gone loses its link with it; either way the match
     * hears of it from the link.
     */
    syncLinks(room) {
        const { me } = this.state;
        if (!me) return;
        const order = room.players.map((player) => player.playerId);
        const mine = order.indexOf(me.playerId);
        for (const playerId of [...this.links.keys()]) {
            if (!order.includes(playerId) && !(this.inMatch && this.links.get(playerId).isOpen)) this.dropLink(playerId);
        }
        for (const playerId of [...this.relinks.keys()]) {
            if (!order.includes(playerId)) this.forgetRelink(playerId);
        }
        // (A player whose connection to the server is lost cannot be signalled until they are back.)
        const away = new Set(room.players.filter((player) => player.connected === false).map((player) => player.playerId));
        order.slice(0, Math.max(0, mine)).forEach((playerId) => {
            if (!this.links.has(playerId) && !this.relinks.has(playerId) && !away.has(playerId)) this.openLink(playerId, true);
        });
        this.keepPinging();
    }

    /** True when this device is the one that calls `playerId` (it joined the room after them). */
    calls(playerId) {
        const order = this.state.room?.players.map((player) => player.playerId) ?? [];
        const theirs = order.indexOf(playerId);
        return theirs !== -1 && theirs < order.indexOf(this.state.me?.playerId);
    }

    openLink(playerId, initiator) {
        this.dropLink(playerId);
        const link = this.createLink({
            initiator,
            iceServers: this.iceServers,
            sendSignal: (type, payload) => { this.lobby.sendSignal(playerId, type, payload).catch(() => {}); },
            onStatus: (status) => this.onLinkStatus(playerId, link, status),
        });
        this.links.set(playerId, link);
        this.watchLink(playerId, link);
        this.publishLinks();
        return link;
    }

    /**
     * Takes a link's messages while no match is using it: the pings that measure the round
     * trip, and a device saying it has taken a match over. (A link the match is using - the
     * one to its host, or on the host all of them - is the match's until it ends.)
     */
    watchLink(playerId, link) {
        if (this.inMatch && (this.server || playerId === this.matchHostId)) return;
        link.onState = null;
        link.onMessage = (text) => this.onPeerMessage(playerId, link, text);
    }

    onLinkStatus(playerId, link, status) {
        if (this.links.get(playerId) !== link) return;
        if (status === LINK_STATUS.OPEN) {
            this.heardAt.set(playerId, this.now());
            this.forgetRelink(playerId);
            this.unreachableRooms = [];
            // A device that linked up late (or again) joins the match that is running - unless its player is out of it by now.
            if (this.server && this.inMatch && !this.server.attachLink(playerId, link)) link.sendMessage(JSON.stringify({ t: MSG.REFUSED, reason: 'gone' }));
            // The new link to the host this device's client was waiting for: it turns to it.
            const { client } = this;
            if (!this.server && this.inMatch && client?.migrating && playerId === this.matchHostId && client.link !== link) client.switchLink(link);
            // A device that links up in the middle of a match may not know whose it is now (it is back on a page loaded
            // afresh, and on one Wi-Fi the lobby server is not told of a takeover): it is told, if the match has changed hands.
            const term = this.server?.term ?? client?.term ?? 0;
            if (this.inMatch && term >= 1 && this.matchHostId && playerId !== this.matchHostId && (this.server || !client?.migrating)) {
                link.sendMessage(JSON.stringify({ t: MSG.TAKEOVER, n: term, h: this.matchHostId }));
            }
        } else if (status === LINK_STATUS.CLOSED) {
            this.links.delete(playerId);
            this.peerRtt.delete(playerId);
            this.heardAt.delete(playerId);
            if (this.calls(playerId) && !this.inMatch) this.scheduleRelink(playerId);
        }
        this.publishLinks();
        this.reportFitnessSoon();
    }

    /** A link this device called for and that failed is tried a few more times before it is given up. */
    scheduleRelink(playerId) {
        const relink = this.relinks.get(playerId) ?? { timer: null, attempts: 0 };
        this.relinks.set(playerId, relink);
        if (relink.attempts >= RELINK_ATTEMPTS) {
            this.onUnreachable();
            return;
        }
        relink.attempts += 1;
        this.timers.clearTimeout(relink.timer);
        relink.timer = this.timers.setTimeout(() => {
            if (this.calls(playerId) && !this.links.has(playerId)) this.openLink(playerId, true);
        }, RELINK_DELAY * 1000);
    }

    forgetRelink(playerId) {
        const relink = this.relinks.get(playerId);
        if (!relink) return;
        this.timers.clearTimeout(relink.timer);
        this.relinks.delete(playerId);
    }

    /**
     * A player could not be reached. One missing link is not the end - the match is given
     * to a device everybody reaches - but a device that reaches nobody cannot play here: in a
     * quick match it moves on to another room, otherwise it says so.
     */
    onUnreachable() {
        if (this.links.size > 0) return;
        if (this.state.matching) this.tryAnotherRoom();
        else this.store.set({ error: LAN_ERROR.LINK_FAILED });
    }

    /**
     * Quick match: nobody in this room can be reached from here (networks that will not let
     * each other in, and no relay). Others may be: leave, and ask for a room that is not one
     * of those already tried - a few times, then say so.
     */
    async tryAnotherRoom() {
        const { room } = this.state;
        if (room) this.unreachableRooms.push(room.code);
        const givingUp = this.unreachableRooms.length >= MATCH_ROOMS_TRIED;
        this.dropLinks();
        this.store.set({ room: null, links: {}, startsAt: null });
        await this.lobby.leaveRoom().catch(() => {});
        if (!this.state.matching) return;
        if (givingUp) this.store.set({ matching: false, error: LAN_ERROR.NO_HOST_REACHABLE });
        else await this.seekMatch();
    }

    /** Tries the links that failed again from scratch (the lobby's "retry" button). */
    retryLink() {
        const { room } = this.state;
        if (!room) return;
        for (const playerId of [...this.relinks.keys()]) this.forgetRelink(playerId);
        this.store.set({ error: null });
        this.syncLinks(room);
    }

    onSignal(signal) {
        const { room, me } = this.state;
        const from = signal?.fromPlayerId;
        if (!room || typeof from !== 'string' || typeof signal.type !== 'string' || typeof signal.payload !== 'string') return;
        if (from === me?.playerId || !room.players.some((player) => player.playerId === from)) return;
        // An offer starts a link (again, if that player's device is retrying) - but only from a player who is the one to call.
        // During a match either may call (a client whose link to its host broke calls it again): then an offer is taken
        // unless this device has an offer of its own on the way to that player - of two at once, the caller's wins.
        if (signal.type === 'offer') {
            const mine = this.links.get(from);
            if (this.calls(from) && !(this.inMatch && mine?.status !== LINK_STATUS.CONNECTING)) return;
            this.openLink(from, false);
        }
        this.links.get(from)?.handleSignal(signal.type, signal.payload);
    }

    dropLink(playerId) {
        const link = this.links.get(playerId);
        if (!link) return;
        this.links.delete(playerId);
        this.peerRtt.delete(playerId);
        this.heardAt.delete(playerId);
        link.close();
        this.publishLinks();
    }

    dropLinks() {
        for (const playerId of [...this.relinks.keys()]) this.forgetRelink(playerId);
        for (const playerId of [...this.links.keys()]) this.dropLink(playerId);
        this.timers.clearTimeout(this.pingTimer);
        this.timers.clearTimeout(this.reportTimer);
        this.pingTimer = null;
        this.reportTimer = null;
    }

    publishLinks() {
        this.store.set({ links: Object.fromEntries([...this.links].map(([playerId, link]) => [playerId, link.status])) });
    }

    // ---- How good a host this device would be ------------------------------------------------

    /** Pings every link the match is not using, every couple of seconds, for as long as there are links. */
    keepPinging() {
        if (this.pingTimer !== null || this.links.size === 0) return;
        this.pingTimer = this.timers.setTimeout(() => {
            this.pingTimer = null;
            const ping = JSON.stringify({ t: MSG.LINK_PING, n: this.now() });
            for (const [playerId, link] of this.links) {
                const busy = this.inMatch && (this.server || playerId === this.matchHostId);
                if (link.isOpen && !busy) link.sendMessage(ping);
            }
            this.keepPinging();
        }, NET.pingInterval * 1000);
    }

    /** A message on a link no match is using: a ping, its answer, or news of a takeover. */
    onPeerMessage(playerId, link, text) {
        let message;
        try {
            message = JSON.parse(text);
        } catch {
            return;
        }
        if (!message || typeof message !== 'object') return;
        this.heardAt.set(playerId, this.now());
        if (message.t === MSG.LINK_PING && Number.isFinite(message.n)) {
            if (link.isOpen) link.sendMessage(JSON.stringify({ t: MSG.LINK_PONG, n: message.n }));
        } else if (message.t === MSG.LINK_PONG && Number.isFinite(message.n)) {
            const rtt = Math.round(this.now() - message.n);
            if (rtt >= 0 && rtt < 60000) {
                this.peerRtt.set(playerId, rtt);
                this.reportFitnessSoon();
            }
        } else if (message.t === MSG.TAKEOVER) {
            this.onTakeoverNotice(playerId, message.n, message.h);
        }
    }

    /**
     * What this device knows of its fitness to run a match: how fast it simulates, and its
     * round trip to each player it is linked to (to the match's host, as the match measures it).
     */
    fitness() {
        const rtt = Object.fromEntries(this.peerRtt);
        if (this.client && !this.server && this.matchHostId && Number.isFinite(this.client.rtt)) rtt[this.matchHostId] = this.client.rtt;
        return { stepCost: this.stepCost ?? 0, rtt };
    }

    /** Tells the lobby server, which chooses the host when the match starts. A moment's wait gathers changes that come together. */
    reportFitnessSoon() {
        if (this.reportTimer !== null || !this.state.room || this.inMatch) return;
        this.reportTimer = this.timers.setTimeout(() => {
            this.reportTimer = null;
            if (!this.state.room || this.state.room.state !== ROOM_STATE.LOBBY) return;
            const { stepCost, rtt } = this.fitness();
            this.lobby.reportFitness({ stepCostMs: stepCost, rttMs: rtt }).catch(() => {});
        }, REPORT_DELAY * 1000);
    }

    // ---- Who runs the match when its host is lost --------------------------------------------

    /**
     * This device's client has lost the host. The host named who comes next (and kept them in
     * checkpoints): follow that line. Returns true: the client waits to be given another host.
     */
    onHostLost() {
        if (!this.inMatch || !this.client || this.server) return false;
        // Across the internet, with the lobby server there to ask, it is the referee.
        if (this.refereed) this.askReferee();
        else this.walkSuccession();
        return true;
    }

    walkSuccession() {
        // (Called again if the device this one turned to is lost as well: that one is crossed off too.)
        const tried = this.succession?.tried ?? new Set();
        tried.add(this.matchHostId);
        this.clearSuccession();
        this.succession = { tried, timer: null };
        this.followSuccession();
    }

    /**
     * Turns to the first device in the line that can still be reached - which may be this one.
     * Every device walks the same line, so they arrive at the same device; one that does not
     * answer in time is passed over.
     */
    followSuccession() {
        const { client, succession } = this;
        if (!client || !succession) return;
        const me = this.state.me.playerId;
        for (const playerId of client.succession) {
            if (succession.tried.has(playerId)) continue;
            if (playerId === me) {
                // Across the internet a device that can reach none of the others (nor the lobby server) has most likely
                // been cut off itself: it does not start a match of its own, but waits to hear from the server again.
                if (this.global && !this.reachesOthers(succession.tried)) {
                    this.clearSuccession();
                    this.searchForHost();
                    return;
                }
                if (this.takeOver()) return;
                succession.tried.add(me);
                continue;
            }
            if (this.links.get(playerId)?.isOpen) {
                this.turnTo(playerId);
                succession.timer = this.timers.setTimeout(() => {
                    // Still no welcome from them: they are gone too, or have no checkpoint. On down the line.
                    if (this.succession !== succession || !client.migrating) return;
                    succession.tried.add(playerId);
                    this.followSuccession();
                }, NET.takeoverTimeout * 1000);
                return;
            }
        }
        this.clearSuccession();
        client.giveUp();
    }

    clearSuccession() {
        if (this.succession) this.timers.clearTimeout(this.succession.timer);
        this.succession = null;
    }

    /** True if a link to another player than those in `except` is open and has been heard from lately. */
    reachesOthers(except) {
        const now = this.now();
        for (const [playerId, link] of this.links) {
            if (except.has(playerId) || !link.isOpen) continue;
            if (now - (this.heardAt.get(playerId) ?? -Infinity) <= NET.linkTimeout * 1000) return true;
        }
        return false;
    }

    /** Makes `playerId`'s device this client's host: asks it for the world over the link there already is to it. */
    turnTo(playerId) {
        this.matchHostId = playerId;
        this.client.switchLink(this.links.get(playerId));
    }

    /**
     * This device is next in line: it builds a server from the last checkpoint the old host
     * sent it, takes every link it has for it, and tells the others. The match goes on from
     * the checkpoint - a few seconds back. Returns false if it cannot (it has no checkpoint).
     */
    takeOver({ term = null, snapshot = null } = {}) {
        const { client, session } = this;
        const me = this.state.me.playerId;
        const lostHost = this.matchHostId !== me ? this.matchHostId : null;
        // What there is to go on from - the old host's last checkpoint, the lobby server's last snapshot (JSON text) -
        // newest first. Without either there is nothing (a server made without one would start the match afresh).
        const candidates = [client.latestCheckpoint, snapshot].map(readCheckpoint).filter(Boolean).sort((a, b) => b.time - a.time);
        let server = null;
        for (const { checkpoint } of candidates) {
            try {
                server = this.createServer(client.info, { hostPlayerId: me, checkpoint, term: term ?? client.term + 1 });
                server.start();
                break;
            } catch {
                // One this device cannot read: the other may do (and the next in line may have a better one).
                server = null;
            }
        }
        if (!server) return false;
        // First this device's own client turns to the new server (letting go of the link it had
        // to the old host); only then are the links given to the server - that one among them.
        this.server = server;
        this.matchHostId = me;
        client.term = server.term;
        this.clearSuccession();
        session.replaceMatch(new HostSeat({ server, client, localPlayerId: me }));
        // Across the internet a link to the old host that has gone quiet is let go: it may carry nothing now and everything
        // that waited later, the old host's own traffic among it. That device makes a new link when it is back (`followHost`).
        // One still heard is kept: the old host hears of the takeover on it, and turns to this device over it.
        if (this.global && lostHost && !client.heardWithin(QUIET_HOST_LINK)) this.dropLink(lostHost);
        for (const [playerId, link] of this.links) {
            if (link.isOpen) server.attachLink(playerId, link);
        }
        // Whoever cannot be reached from here is out of the match - the device that was lost, first of all. (Across the
        // internet they are away instead: back in their ship if their device comes back in time.)
        for (const pilot of [...server.pilots.values()]) {
            if (!pilot.bot && pilot.id !== me && !pilot.link) server.linkLost(pilot.id);
        }
        const notice = JSON.stringify({ t: MSG.TAKEOVER, n: server.term, h: me });
        for (const link of this.links.values()) {
            if (link.isOpen) link.sendMessage(notice);
        }
        this.stopHostSearch();
        // The server hears of the new host at once: its first snapshot.
        if (this.refereed) this.sendSnapshot(server);
        return true;
    }

    /** This device was running the match and another one does now: its own copy is thrown away, and it plays on as a client. */
    standDown() {
        const { server } = this;
        if (!server) return;
        this.server = null;
        server.dispose();
        this.session.replaceMatch(this.client);
        for (const [playerId, other] of this.links) this.watchLink(playerId, other);
    }

    /**
     * A device says the match is `hostPlayerId`'s now, in term `term`. News of a later term
     * than this device knows wins: a client turns to the new host at once (without waiting to
     * miss the old one), and a device that was running the match itself - it had only stalled,
     * or was cut off from the others - stands down and becomes a client again.
     *
     * Two devices can take over in the same term (each noticed the loss before hearing of the
     * other). Then the one whose player id sorts first is the host, on every device alike.
     *
     * Across the internet, while the lobby server can be asked, its word alone says who runs
     * the match (it tells the whole room): news like this is then only one device's claim -
     * one that went on alone, say, while it could not reach the server - and is left to it.
     */
    onTakeoverNotice(fromPlayerId, term, hostPlayerId) {
        const { client } = this;
        if (!this.inMatch || !client || !Number.isInteger(term)) return;
        // It came over the link from that device: that link works.
        if (this.links.has(fromPlayerId)) this.heardAt.set(fromPlayerId, this.now());
        if (this.refereed) return;
        const me = this.state.me.playerId;
        if (typeof hostPlayerId !== 'string' || hostPlayerId === me || hostPlayerId === this.matchHostId) return;
        const sameTermButFirst = term === client.term && term > 0 && typeof this.matchHostId === 'string' && hostPlayerId < this.matchHostId;
        if (term < client.term || (term === client.term && !sameTermButFirst)) return;
        client.term = term;
        this.clearSuccession();
        const previousHost = this.matchHostId;
        const link = this.links.get(hostPlayerId);

        if (this.server) {
            // Stand down: the server here is a match nobody is in any more.
            this.standDown();
        } else if (previousHost && previousHost !== hostPlayerId && previousHost !== fromPlayerId) {
            // The old host may not have heard (it is why it was replaced): pass the news on.
            const old = this.links.get(previousHost);
            if (old?.isOpen) old.sendMessage(JSON.stringify({ t: MSG.TAKEOVER, n: term, h: hostPlayerId }));
        }
        // Across the internet a link that is not there is made.
        if (this.global) {
            this.followHost(hostPlayerId);
            return;
        }
        if (!link?.isOpen) {
            // (A device that is just back in the match may still be linking up: it turns to the host as the link opens.)
            if (link?.status !== LINK_STATUS.CONNECTING) {
                client.giveUp();
                return;
            }
            this.matchHostId = hostPlayerId;
            client.awaitHost();
            this.searchForHost();
            return;
        }
        if (previousHost && previousHost !== hostPlayerId) {
            const old = this.links.get(previousHost);
            this.matchHostId = hostPlayerId;
            if (old) this.watchLink(previousHost, old);
        }
        this.turnTo(hostPlayerId);
    }

    // ---- The lobby server as referee (across the internet) -----------------------------------
    //
    // Across the internet a device cannot tell a host that is gone from a link to it that is
    // broken, and devices that guess differently each go on with a match of their own. So there
    // the lobby server rules: the host sends it a snapshot of the whole match every second (its
    // sign of life, and what another device goes on from), and a client that has lost the host
    // asks it. If the host is still sending, the client's link to it is what broke, and is made
    // again; if not, the server gives the match to the next in line, in a new term, with its
    // snapshot, and tells the room. A host that was replaced meanwhile hears it in the answer to
    // its next snapshot, stands down, and joins the new host as a client - its player's ship has
    // been kept for it (NET.rejoinGrace). Without the server (this device cannot reach it) the
    // devices settle it among themselves, as on one Wi-Fi.

    /** True for a match among players anywhere. */
    get global() {
        return this.state.scope === LOBBY_SCOPE.GLOBAL;
    }

    /** True when the lobby server can be asked who runs the match: across the internet, while connected to it. */
    get refereed() {
        return this.global && this.state.status === LAN_STATUS.ONLINE;
    }

    /**
     * The host's snapshot for the lobby server (MatchServer.onSnapshotDue), with its line of
     * succession. It goes without the snapshot if that cannot be packed small enough: it is
     * the host's sign of life all the same. The answer says who runs the match.
     */
    async sendSnapshot(server) {
        if (this.uploading || this.server !== server || !this.refereed) return;
        this.uploading = true;
        try {
            let packed = server.canMigrate ? await packSnapshot(JSON.stringify(server.capture())) : null;
            if (packed && packed.length > NET.serverSnapshotMaxChars) packed = null;
            const ruling = await this.lobby.putMatchSnapshot(server.info.matchId, server.term, packed, server.succession);
            if (this.server === server) await this.onMatchHost(ruling);
        } catch {
            // Not this time (the server is out of reach for a moment): the next snapshot goes in a second.
        } finally {
            this.uploading = false;
        }
    }

    /** This device's client has lost its host: the server is asked who runs the match (if it cannot be, the devices settle it). */
    async askReferee() {
        const { client } = this;
        if (!client || this.server) return;
        this.searchForHost();
        const search = this.hostSearch;
        if (search.asking) return;
        search.asking = true;
        let ruling = null;
        try {
            ruling = await this.lobby.reportHostLost(client.info.matchId, client.term);
        } catch {
            ruling = null;
        }
        search.asking = false;
        if (this.client !== client || this.server || !this.inMatch) return;
        if (ruling) await this.onMatchHost(ruling);
        else this.walkSuccession();
    }

    /**
     * Keeps after the match's host until one welcomes this client: the server is asked again
     * every NET.takeoverTimeout seconds (the device it named may not be able to take over, or
     * the link to it may not come up), for NET.hostSearch seconds - then the match ends here.
     */
    searchForHost() {
        if (this.hostSearch) return;
        const search = { since: this.now(), timer: null, asking: false, renewedAt: -Infinity };
        this.hostSearch = search;
        const check = () => {
            if (this.hostSearch !== search) return;
            const { client } = this;
            if (!client || this.server || !client.migrating) {
                this.hostSearch = null;
                return;
            }
            if (this.now() - search.since > NET.hostSearch * 1000) {
                this.hostSearch = null;
                client.giveUp();
                return;
            }
            if (this.refereed) this.askReferee();
            search.timer = this.timers.setTimeout(check, NET.takeoverTimeout * 1000);
        };
        search.timer = this.timers.setTimeout(check, NET.takeoverTimeout * 1000);
    }

    stopHostSearch() {
        if (this.hostSearch) this.timers.clearTimeout(this.hostSearch.timer);
        this.hostSearch = null;
    }

    /**
     * The lobby server's word on who runs the match: its answer to a snapshot or to a lost
     * host, or news to the whole room. Older news than this device has heard from the server is
     * ignored. If it names this device, it takes the match over (from the server's snapshot, or
     * its own checkpoint if that is newer); if it names another, a host here stands down, and
     * the client turns to that one.
     *
     * The server's terms only go up. A device's own can have run ahead of them - a takeover the
     * devices settled among themselves while it could not be asked - and the server's word
     * stands all the same: that is how two hosts that each went on alone become one again.
     */
    async onMatchHost(ruling) {
        const { client } = this;
        if (!this.inMatch || !client || !ruling || ruling.matchId !== client.info.matchId) return;
        const { term, hostPlayerId } = ruling;
        if (!Number.isInteger(term) || typeof hostPlayerId !== 'string') return;
        if (term < this.refereeTerm) return;
        this.refereeTerm = term;
        if (hostPlayerId === this.state.me?.playerId) {
            if (this.server) return;
            const snapshot = await unpackSnapshot(ruling.snapshot);
            // (Things may have moved on while it was unpacked.)
            if (this.client !== client || this.server || this.refereeTerm > term) return;
            this.takeOver({ term, snapshot });
            return;
        }
        this.standDown();
        client.term = Math.max(client.term, term);
        this.followHost(hostPlayerId);
    }

    /**
     * Makes `playerId`'s device this client's host. Over the link there is to it, if that has
     * been heard from lately - or, if there is none, or it is the one that went quiet, or it may
     * have died without closing (this device was cut off, or its match had it), over a new one
     * this device calls for (the client stands still until it opens and the host's welcome
     * comes). A host that is the same and still heard is left alone. Without the lobby server
     * no link can be made (it carries the offers): the client listens on the one there is, and
     * the server is asked again once it is back (`rejoinLobby`, `searchForHost`).
     */
    followHost(playerId) {
        const { client } = this;
        const previous = this.matchHostId;
        if (playerId === previous && !client.migrating) return;
        const link = this.links.get(playerId);
        const quiet = playerId === previous && link === client.link;
        const heard = this.now() - (this.heardAt.get(playerId) ?? -Infinity) <= NET.linkTimeout * 1000;
        this.matchHostId = playerId;
        this.searchForHost();
        const search = this.hostSearch;
        if (link?.isOpen && !quiet && heard) {
            client.switchLink(link);
        } else if (link?.status === LINK_STATUS.CONNECTING) {
            client.awaitHost();
        } else if (this.state.status !== LAN_STATUS.ONLINE) {
            if (link?.isOpen && !quiet) client.switchLink(link);
            else if (!link?.isOpen) client.awaitHost();
        } else if (!quiet || this.now() - search.renewedAt >= NET.internetHostLostTimeout * 1000) {
            // (A link made again is given a while to show it works before it is made again.)
            search.renewedAt = this.now();
            client.awaitHost();
            this.openLink(playerId, true);
        }
        if (previous && previous !== playerId) {
            const old = this.links.get(previous);
            if (old) this.watchLink(previous, old);
        }
    }
}

/** A checkpoint's JSON text as `{ checkpoint, time }`, or null if it is not JSON of an object. */
function readCheckpoint(text) {
    if (typeof text !== 'string') return null;
    try {
        const checkpoint = JSON.parse(text);
        if (!checkpoint || typeof checkpoint !== 'object') return null;
        return { checkpoint, time: Number.isFinite(checkpoint.time) ? checkpoint.time : -1 };
    } catch {
        return null;
    }
}

function codeOf(error) {
    return typeof error?.code === 'string' ? error.code : LOBBY_ERROR.UNKNOWN;
}

/** The name as it will be shown (the lobby server cleans it again; this is so the input shows the same). */
export function cleanName(name) {
    return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
}

/** A loadout as the controller keeps it. What a piece of equipment is, is the game mode's to check. */
export function cleanLoadout(loadout) {
    const equipment = loadout?.equipment;
    return { equipment: typeof equipment === 'string' && equipment.length <= 32 ? equipment : null };
}
