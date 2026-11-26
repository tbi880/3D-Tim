import * as signalR from '@microsoft/signalr';
import { create } from 'zustand';
import { signalRConnectionURL, stageOfENV } from '../../../Settings';
import { useAuthStore } from '../../../hooks/useAuthStore';
import { STORAGE_KEYS } from '../../config/gameConfig.js';
import { isTouchDevice } from '../../input/device.js';
import { careerChanged } from '../account/accountStore.js';
import { PeerLink } from '../transport/PeerLink.js';
import { VoiceRadio } from '../voice/VoiceRadio.js';
import { describeDevice } from './deviceInfo.js';
import { measureStepCost } from './hostFitness.js';
import { LAN_STATUS, LanMultiplayer, initialLanState } from './LanMultiplayer.js';
import { LobbyClient } from './LobbyClient.js';
import { MatchTicketStore } from './matchTicket.js';

/**
 * Where LAN multiplayer meets the browser: the store the lobby screens read, and the one
 * place that knows the lobby server's address, SignalR, WebRTC, the microphone and the site's sign-in.
 * Everything else in net/ is given these and runs just as well in Node.
 */

/** State of LAN multiplayer for the menus (see initialLanState in LanMultiplayer.js). */
export const useLanStore = create(() => initialLanState());

/**
 * The lobby hub's address. In production it lives beside the site's other hubs. In
 * development the page is often opened from another device on the Wi-Fi (a phone, a
 * headset), for which "localhost" is itself - so the game asks its own origin, and the dev
 * server passes the request on to the backend (see `server.proxy` in vite.config.js).
 */
const LOBBY_PATH = '/connect/echoes-lan';
const lobbyUrl = stageOfENV === 'prod' ? `${signalRConnectionURL}/echoes-lan` : LOBBY_PATH;

/** The site account's token if the player is signed in and it has not expired; otherwise they play as a guest. */
function accountToken() {
    const { token, tokenExp } = useAuthStore.getState();
    return token && (!tokenExp || tokenExp > Date.now() / 1000) ? token : null;
}

const nameStore = {
    load() {
        try {
            return localStorage.getItem(STORAGE_KEYS.pilotName) ?? '';
        } catch {
            return '';
        }
    },
    save(name) {
        try {
            localStorage.setItem(STORAGE_KEYS.pilotName, name);
        } catch {
            // Private mode: the name lasts as long as the page.
        }
    },
};

const loadoutStore = {
    load() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEYS.loadout) ?? 'null');
        } catch {
            return null;
        }
    },
    save(loadout) {
        try {
            localStorage.setItem(STORAGE_KEYS.loadout, JSON.stringify(loadout));
        } catch {
            // Private mode: the choice lasts as long as the page.
        }
    },
};

/** Stops following the site's sign-in for the multiplayer built before (the page was mounted again). */
let stopFollowingAccount = null;

/** `window.sessionStorage` or `window.localStorage`, or null where the browser will not let the page have it. */
function browserStorage(name) {
    try {
        return window[name] ?? null;
    } catch {
        return null;
    }
}

/**
 * Where the match being played is kept track of outside the page (lobby/matchTicket.js). One
 * for the page, however often the game is opened on it: it holds the lock that says this tab is alive.
 */
let pageTickets = null;
function matchTickets() {
    pageTickets ??= new MatchTicketStore({
        tabStorage: browserStorage('sessionStorage'),
        sharedStorage: browserStorage('localStorage'),
        locks: typeof navigator !== 'undefined' ? navigator.locks ?? null : null,
    });
    return pageTickets;
}

/** Builds LAN multiplayer for one visit to the game. */
export function createLanMultiplayer(session) {
    useLanStore.setState(initialLanState());
    const lan = new LanMultiplayer({
        session,
        store: { set: (partial) => useLanStore.setState(partial), get: () => useLanStore.getState() },
        createLobby: (handlers) => new LobbyClient({ url: lobbyUrl, getToken: accountToken, signalR, handlers }),
        createLink: (options) => new PeerLink(options),
        device: describeDevice(navigator.userAgent, isTouchDevice()),
        nameStore,
        loadoutStore,
        measureStepCost,
        tickets: matchTickets(),
    });
    // Players talk over the links the devices already have: the session's voice gets this device's microphone and loudspeaker.
    session.voice.setRadio(new VoiceRadio({ links: () => lan.links }));
    // The lobby server has settled a match for this player's account: its level, rank and history have changed.
    lan.onSettled = (settlement) => { if (settlement.mine) careerChanged(); };
    // Signed in or out while connected to the lobby: the connection is made again as who the player is now
    // (`reopen` leaves a room alone: there the player is who they came in as until they leave it).
    stopFollowingAccount?.();
    stopFollowingAccount = useAuthStore.subscribe((state, before) => {
        if (state.token !== before.token && useLanStore.getState().status === LAN_STATUS.ONLINE) lan.reopen();
    });
    return lan;
}
