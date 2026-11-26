import { NET } from '../netConfig.js';

/**
 * What a device keeps of the match it is in, outside the page: a "ticket". A page that is
 * loaded afresh - reloaded, put away by a phone and brought back, closed by mistake and opened
 * again - has nothing of the match left in it, and to the lobby server a new connection is a
 * new player. The ticket is what says otherwise: the resume tokens the lobby server gave this
 * device (LobbyClient.resume), and which match they are for. With it the page takes its place
 * back and the match goes on in the ship that waited (lobby/MatchRejoin.js).
 *
 * It is kept in two places. The tab's own storage survives a reload and is nobody else's: a
 * page that finds a ticket there is the one that held it. The storage all the game's tabs
 * share survives the tab: a new tab may take a ticket from it - but only one whose tab is
 * gone, or two tabs would be one player and each would put the other out. A tab says it is
 * alive by holding a lock in its name for as long as its page lives (the Web Locks API; a
 * browser without it keeps tickets in the tab's storage only).
 *
 * The host's device keeps one more thing here: its last checkpoint of the match, to go on
 * from if its own page is the one that was lost and nobody else has the match.
 *
 * Nothing here knows the browser: the storages and the locks are handed in (lobby/lanStore.js).
 */

export const TICKET_VERSION = 1;
/** Resume tokens kept: the newest, and those before it the server may still know this device by. */
export const TICKET_TOKENS = 3;

const TICKET_KEY = 'echoesOfDawn.match.v1';
const CHECKPOINT_KEY = 'echoesOfDawn.match.checkpoint.v1';
const TAB_KEY = 'echoesOfDawn.tab.v1';
const TAB_LOCK = 'echoesOfDawn.tab.';
/** Milliseconds a new page waits for the page before it in the tab to let go of the tab's lock, before it takes itself for a copy. */
const LOCK_PATIENCE = 400;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 64;

/**
 * A ticket as read from storage, checked: `{ v, tab, tokens, playerId, matchId, roomCode, scope, seenAt }`,
 * or null for anything else - also for one nothing has been noted on for `maxAge` milliseconds.
 */
export function cleanTicket(raw, now, maxAge) {
    if (!raw || typeof raw !== 'object' || raw.v !== TICKET_VERSION) return null;
    const tokens = Array.isArray(raw.tokens) ? raw.tokens.filter(isId).slice(0, TICKET_TOKENS) : [];
    if (tokens.length === 0 || !isId(raw.tab) || !isId(raw.playerId) || !isId(raw.matchId) || !isId(raw.roomCode)) return null;
    if (raw.scope !== 'lan' && raw.scope !== 'global') return null;
    if (!Number.isFinite(raw.seenAt) || now - raw.seenAt > maxAge || raw.seenAt - now > maxAge) return null;
    return { v: TICKET_VERSION, tab: raw.tab, tokens, playerId: raw.playerId, matchId: raw.matchId, roomCode: raw.roomCode, scope: raw.scope, seenAt: raw.seenAt };
}

function read(storage, key) {
    try {
        return JSON.parse(storage?.getItem(key) ?? 'null');
    } catch {
        return null;
    }
}

/** Keeps `value` under `key` as JSON (or, `raw`, a text as it is); null takes the key away. */
function write(storage, key, value, raw = false) {
    try {
        if (value === null) storage?.removeItem(key);
        else storage?.setItem(key, raw ? value : JSON.stringify(value));
        return true;
    } catch {
        // Private mode, or full: the ticket then lasts as long as the page - as it did before there were tickets.
        return false;
    }
}

function keysOf(storage, prefix) {
    const keys = [];
    try {
        for (let index = 0; index < (storage?.length ?? 0); index++) {
            const key = storage.key(index);
            if (typeof key === 'string' && key.startsWith(prefix)) keys.push(key);
        }
    } catch {
        // Nothing to list.
    }
    return keys;
}

const defaultId = () => {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

export class MatchTicketStore {
    /**
     * @param {object} params
     * @param {Storage | null} params.tabStorage this tab's own (sessionStorage): outlasts a reload
     * @param {Storage | null} params.sharedStorage every tab's (localStorage): outlasts the tab
     * @param {{ request: Function, query: Function } | null} [params.locks] the Web Locks API (navigator.locks), or null
     * @param {() => number} [params.now] wall clock in milliseconds
     * @param {object} [params.timers] { setTimeout }
     * @param {() => string} [params.createId] a new tab's name
     * @param {number} [params.maxAge] seconds after which a ticket nothing was noted on is thrown away
     */
    constructor({ tabStorage, sharedStorage, locks = null, now = Date.now, timers = globalThis, createId = defaultId, maxAge = NET.ticketMaxAge }) {
        this.tabStorage = tabStorage;
        this.sharedStorage = sharedStorage;
        this.locks = locks;
        this.now = now;
        this.timers = timers;
        this.createId = createId;
        this.maxAge = maxAge * 1000;
        /** This tab's name: the same after a reload. Null until `ready` has settled. */
        this.tab = null;
        /** Settles once this page knows its tab's name and holds the tab's lock (see `claimTab`). */
        this.ready = this.claimTab();
    }

    /**
     * Finds this tab's name and takes the lock that says the tab is alive. A tab made by
     * duplicating another starts with a copy of its storage - its name and its ticket: the lock
     * is then held by the tab it was copied from, and this one takes a name of its own and
     * leaves the ticket alone.
     */
    async claimTab() {
        let tab = read(this.tabStorage, TAB_KEY);
        if (!isId(tab)) tab = null;
        if (tab && this.locks && !(await this.hold(tab))) {
            // (The page before this one in the tab may not have let go yet: once more, a moment later.)
            await new Promise((resolve) => { this.timers.setTimeout(resolve, LOCK_PATIENCE); });
            if (!(await this.hold(tab))) {
                tab = null;
                write(this.tabStorage, TICKET_KEY, null);
            }
        }
        if (!tab) {
            tab = this.createId();
            write(this.tabStorage, TAB_KEY, tab);
            if (this.locks) await this.hold(tab);
        }
        this.tab = tab;
    }

    /** Takes the lock of tab `tab` for as long as this page lives. False if another page holds it (or locks do not work here). */
    hold(tab) {
        return new Promise((resolve) => {
            try {
                Promise.resolve(this.locks.request(`${TAB_LOCK}${tab}`, { ifAvailable: true }, (lock) => {
                    resolve(Boolean(lock));
                    // Never settled: the lock is this page's until the page is gone.
                    return lock ? new Promise(() => {}) : undefined;
                })).catch(() => resolve(false));
            } catch {
                resolve(false);
            }
        });
    }

    /** The names of the tabs that are alive now, as far as the locks say; null if they cannot say. */
    async liveTabs() {
        if (!this.locks) return null;
        try {
            const { held = [] } = await this.locks.query();
            return new Set(held.map((lock) => lock.name).filter((name) => typeof name === 'string' && name.startsWith(TAB_LOCK)).map((name) => name.slice(TAB_LOCK.length)));
        } catch {
            return null;
        }
    }

    /**
     * The ticket this page may use, or null: this tab's own, or else the newest left behind by a
     * tab that is gone - which is then this tab's. Tickets too old to be of use are thrown away on the way.
     */
    async load() {
        await this.ready;
        const now = this.now();
        const own = cleanTicket(read(this.tabStorage, TICKET_KEY), now, this.maxAge);
        // (One that names another tab came with a copy of that tab's storage: it is that tab's.)
        if (own?.tab === this.tab) return own;
        write(this.tabStorage, TICKET_KEY, null);

        const live = await this.liveTabs();
        let best = null;
        const ticketed = new Set();
        for (const key of keysOf(this.sharedStorage, `${TICKET_KEY}.`)) {
            const ticket = cleanTicket(read(this.sharedStorage, key), now, this.maxAge);
            if (!ticket) {
                write(this.sharedStorage, key, null);
                continue;
            }
            ticketed.add(ticket.tab);
            // Without locks nobody can tell a tab that is gone from one that is playing: its ticket is left to it.
            if (!live || live.has(ticket.tab) || ticket.tab === this.tab) continue;
            if (!best || ticket.seenAt > best.ticket.seenAt) best = { key, ticket };
        }
        // (A checkpoint whose ticket is gone is of no use to anybody.)
        for (const key of keysOf(this.sharedStorage, `${CHECKPOINT_KEY}.`)) {
            if (!ticketed.has(key.slice(CHECKPOINT_KEY.length + 1))) write(this.sharedStorage, key, null);
        }
        if (!best) return null;
        // The ticket is this tab's now - and with it the checkpoint the tab that is gone kept, if it ran the match.
        const checkpoint = this.readText(`${CHECKPOINT_KEY}.${best.ticket.tab}`);
        write(this.sharedStorage, best.key, null);
        write(this.sharedStorage, `${CHECKPOINT_KEY}.${best.ticket.tab}`, null);
        if (checkpoint !== null) write(this.sharedStorage, `${CHECKPOINT_KEY}.${this.tab}`, checkpoint, true);
        return this.save(best.ticket);
    }

    readText(key) {
        try {
            return this.sharedStorage?.getItem(key) ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Keeps a ticket (as this tab's: `tab` and `seenAt` are filled in here).
     * @param {{ tokens: string[], playerId: string, matchId: string, roomCode: string, scope: string }} ticket
     */
    save(ticket) {
        if (!this.tab) return null;
        const kept = cleanTicket({ ...ticket, v: TICKET_VERSION, tab: this.tab, seenAt: this.now() }, this.now(), this.maxAge);
        if (!kept) return null;
        write(this.tabStorage, TICKET_KEY, kept);
        write(this.sharedStorage, `${TICKET_KEY}.${this.tab}`, kept);
        return kept;
    }

    /** The match is over for this device, or it left: nothing is kept. */
    clear() {
        write(this.tabStorage, TICKET_KEY, null);
        if (!this.tab) return;
        write(this.sharedStorage, `${TICKET_KEY}.${this.tab}`, null);
        write(this.sharedStorage, `${CHECKPOINT_KEY}.${this.tab}`, null);
    }

    /**
     * The host's own checkpoint of the match (MatchServer.capture() as JSON text): the newest
     * is kept. It says itself which match it is of; whoever goes on from it checks.
     */
    saveCheckpoint(text) {
        if (this.tab && typeof text === 'string') write(this.sharedStorage, `${CHECKPOINT_KEY}.${this.tab}`, text, true);
    }

    /** The checkpoint this tab kept (or took over with its ticket), or null. */
    loadCheckpoint() {
        return this.tab ? this.readText(`${CHECKPOINT_KEY}.${this.tab}`) : null;
    }
}
