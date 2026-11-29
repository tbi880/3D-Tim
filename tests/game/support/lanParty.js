import { DEVICE_KIND } from '../../../src/game/net/lobby/deviceInfo.js';
import { LOBBY_SCOPE, LanMultiplayer, initialLanState } from '../../../src/game/net/lobby/LanMultiplayer.js';
import { LobbyError } from '../../../src/game/net/lobby/LobbyClient.js';
import { MatchTicketStore } from '../../../src/game/net/lobby/matchTicket.js';
import { FakeLobbyServer, FakeNetwork } from './fakeLobby.js';
import { createTestSession, idle } from './matchHarness.js';

/**
 * Devices for the tests of multiplayer from the lobby to the match and back: each a session,
 * a store and a LanMultiplayer controller, meeting on a fake lobby server and a fake network
 * (fakeLobby.js). The helpers gather them the ways the tests keep needing: in a room on one
 * Wi-Fi, as strangers anywhere, with their reports in, in a match the lobby server referees.
 */

/** How fast each test device says it simulates (milliseconds a step); the others say 0.5. */
export const STEP_COSTS = { Tim: 3, Ann: 0.1, Bo: 1, Cy: 2 };

/** A browser's storage (sessionStorage, localStorage) in memory. */
export class FakeStorage {
    constructor(entries = []) {
        this.entries = new Map(entries);
    }

    get length() { return this.entries.size; }
    key(index) { return [...this.entries.keys()][index] ?? null; }
    getItem(key) { return this.entries.get(key) ?? null; }
    setItem(key, value) { this.entries.set(key, String(value)); }
    removeItem(key) { this.entries.delete(key); }
    /** What a tab made by duplicating this one starts with. */
    copy() { return new FakeStorage(this.entries); }
}

/**
 * One browser, as far as a match's ticket cares (net/lobby/matchTicket.js): the storage its
 * tabs share, and its Web Locks. `tab()` opens a tab in it - a storage of its own - and
 * `page(tab)` loads a page in a tab: what that page is given as `navigator.locks`, with `close()`
 * for when the page goes away (its locks are let go, as the browser does).
 */
export class FakeBrowser {
    constructor() {
        this.shared = new FakeStorage();
        /** Lock names held, by the page holding each. */
        this.held = new Map();
    }

    tab(storage = new FakeStorage()) {
        return { browser: this, storage, page: this.page() };
    }

    page() {
        const { held } = this;
        const page = {
            request(name, options, callback) {
                if (held.has(name)) return Promise.resolve(callback(null));
                held.set(name, page);
                return Promise.resolve(callback({ name }));
            },
            async query() {
                return { held: [...held.keys()].map((name) => ({ name })) };
            },
            close() {
                for (const [name, holder] of [...held]) if (holder === page) held.delete(name);
            },
        };
        return page;
    }
}

/**
 * One device: a session, a store and a controller on the shared fake lobby and network - in a
 * tab of a browser of its own (`tab`: a FakeBrowser's, to put it in a given one), where it keeps
 * the ticket of the match it is in. `kill()` is its page going away: nothing on it runs any more.
 */
export function device(server, network, name, ship = 'kestrel', tab = new FakeBrowser().tab()) {
    const { session, ui } = createTestSession({ playerShip: ship });
    let state = initialLanState();
    const store = { set: (partial) => { state = { ...state, ...partial }; }, get: () => state };
    let saved = name;
    let savedLoadout = null;
    let alive = true;
    network.tabs = (network.tabs ?? 0) + 1;
    const tabName = `tab-${network.tabs}`;
    const tickets = new MatchTicketStore({
        tabStorage: tab.storage, sharedStorage: tab.browser.shared, locks: tab.page, now: () => network.clockMs,
        timers: { setTimeout: (callback) => setImmediate(callback) }, createId: () => tabName,
    });
    /** The device's end of the lobby server as the fake server knows it (the controller's own is `lan.lobby`: this, until the page is gone). */
    let connection = null;
    const createLobby = (handlers) => {
        connection = server.createLobby(handlers);
        // A page that is gone asks the server nothing more, whatever of it is still called.
        return new Proxy(connection, {
            get: (target, key) => (!alive && typeof target[key] === 'function' ? async () => { throw new LobbyError('lan.offline'); } : target[key]),
        });
    };
    const lan = new LanMultiplayer({
        session, store, createLobby, createLink: (options) => network.createLink({ ...options, owner: name }),
        device: { name: `${name}'s device`, kind: DEVICE_KIND.DESKTOP },
        nameStore: { load: () => saved, save: (value) => { saved = value; } },
        loadoutStore: { load: () => savedLoadout, save: (value) => { savedLoadout = value; } },
        timers: {
            setTimeout: (callback) => {
                const timer = () => { if (alive) callback(); };
                network.timers.push(timer);
                return timer;
            },
            clearTimeout: (timer) => { network.timers = network.timers.filter((other) => other !== timer); },
        },
        now: () => network.clockMs,
        measureStepCost: () => STEP_COSTS[name] ?? 0.5,
        networkEvents: network.events,
        tickets,
    });
    return {
        name, ship, lan, session, ui, tab, tickets, controls: idle(),
        get state() { return state; }, get savedName() { return saved; }, get savedLoadout() { return savedLoadout; },
        get connection() { return connection; },
        kill() {
            alive = false;
            tab.page.close();
        },
    };
}

export function lanParty(names) {
    const server = new FakeLobbyServer();
    const network = new FakeNetwork();
    network.timers = [];
    /** What the browser window says of the devices' network ('online'). */
    network.events = new EventTarget();
    /** The wall clock every device reads (milliseconds). */
    network.clockMs = 1_000_000;
    const devices = names.map((name) => device(server, network, name));
    const settle = () => new Promise((resolve) => { setImmediate(resolve); });
    const run = (seconds) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 1 / 60) {
            network.pump();
            for (const each of devices) each.session.update(1 / 60, each.controls);
        }
    };
    const fireTimers = () => { for (const timer of network.timers.splice(0)) timer(); };
    /** A device drops off the face of the earth: its links close and nothing on it runs any more. */
    const lose = (gone) => {
        devices.splice(devices.indexOf(gone), 1);
        gone.kill();
        for (const link of [...gone.lan.links.values()]) link.close();
    };
    /**
     * A device's page goes away and a new one is loaded: in the same tab (a reload - what the tab kept is still
     * there), or with `newTab` in a new tab of the same browser (the old one was closed). The page that is gone
     * runs nothing more, its links close, and - unless `unnoticed` - the lobby server sees its connection go.
     * Returns the device the new page is: it has yet to be told to look for its match (`lan.resumeMatch()`).
     */
    const reload = (old, { newTab = false, unnoticed = false } = {}) => {
        const playerId = old.state.me?.playerId;
        if (playerId && !unnoticed) server.drop(playerId);
        lose(old);
        const { browser } = old.tab;
        const fresh = device(server, network, old.name, old.ship, newTab ? browser.tab() : { browser, storage: old.tab.storage, page: browser.page() });
        devices.push(fresh);
        return fresh;
    };
    return { server, network, devices, settle, run, fireTimers, lose, reload };
}

/** Everybody online, the first hosting a room the others have joined and are linked to. */
export async function gathered(names) {
    const party = lanParty(names);
    const [host, ...guests] = party.devices;
    for (const each of party.devices) await each.lan.open();
    // Only the people: what the computer-flown players do is tested with the rules (battleRoyale.test.js).
    await host.lan.createRoom({ mode: 'battleRoyale', settings: { pace: 'quick', intro: 'skip', bots: 'none' } });
    for (const guest of guests) await guest.lan.joinRoom(host.state.room.code);
    await party.settle();
    return { ...party, host, guests };
}

/** Players anywhere, online in the global lobby; nobody is in a room yet. */
export async function strangers(names) {
    const party = lanParty(names);
    for (const each of party.devices) await each.lan.open(LOBBY_SCOPE.GLOBAL);
    /** Lets promises and (failed link) timers run until things have settled. */
    party.settleLinks = async (rounds = 8) => {
        for (let round = 0; round < rounds; round++) {
            await party.settle();
            party.fireTimers();
        }
        await party.settle();
    };
    return party;
}

/**
 * Tim (the room's owner, on a slow device), Ann (a fast one) and whoever else, in Tim's room,
 * linked, their reports in, everybody ready. Ann's device is the best host.
 */
export async function measured(names = ['Tim', 'Ann', 'Bo']) {
    const party = await gathered(names);
    // Links are up: the pings go out, their answers come back, and the reports follow.
    for (let round = 0; round < 3; round++) {
        party.fireTimers();
        party.network.clockMs += 20;
        party.network.pump();
        await party.settle();
    }
    for (const guest of party.guests) await guest.lan.setReady(true);
    party.byName = Object.fromEntries(party.devices.map((each) => [each.state.pilotName, each]));
    party.idOf = (name) => party.byName[name].state.me.playerId;
    return party;
}

/**
 * Strangers in one public room, its match started: the first of them runs it (nothing has been
 * reported, so the lobby's line is the joining order). `play` runs the devices and lets what
 * goes to and from the lobby server arrive.
 */
export async function refereedMatch(names) {
    const party = await strangers(names);
    const { server, network, devices } = party;
    server.now = () => network.clockMs;
    for (const each of devices) await each.lan.quickMatch();
    await party.settle();
    [...server.rooms.values()][0].settings = { pace: 'quick', intro: 'skip', bots: 'none' };
    // (In a public room everybody says they are ready: its host too.)
    for (const each of devices) await each.lan.setReady(true);
    server.startDueRooms();
    party.byName = Object.fromEntries(devices.map((each) => [each.state.pilotName, each]));
    party.idOf = (name) => party.byName[name].state.me.playerId;
    party.play = async (seconds) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 0.25) {
            party.run(0.25);
            network.clockMs += 250;
            // (Packing and unpacking snapshots runs on the thread pool: give it a moment of real time.)
            for (let round = 0; round < 4; round++) await new Promise((resolve) => { setTimeout(resolve, 1); });
        }
    };
    await party.play(2);
    return party;
}

export const humans = (each) => each.ui.match.players.filter((player) => !player.bot).map((player) => player.name).sort();

/**
 * The network under a link is gone (a device moved from Wi-Fi to mobile data, say): nothing gets through either way,
 * and neither end hears of the other closing it - each still takes it to be open until it closes its own end.
 */
export function killQuietly(link) {
    for (const end of [link.end, link.end.peer]) {
        end.deliver = () => { end.inbox.length = 0; };
        end.close = () => {
            if (!end.isOpen) return;
            end.isOpen = false;
            end.onClose?.();
        };
    }
    return link.end;
}
