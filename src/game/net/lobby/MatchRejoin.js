import { normalizeMatchInfo } from '../match/matchInfo.js';
import { NET, cleanIceServers } from '../netConfig.js';
import { LAN_STATUS } from './LanMultiplayer.js';
import { unpackSnapshot } from './matchSnapshot.js';
import { TICKET_TOKENS } from './matchTicket.js';

/** What the store's `rejoining` says while a page that was in a match finds its way back to it. */
export const REJOIN = Object.freeze({
    /** Reaching the lobby server, the match's host, the place in the match. */
    RETURNING: 'returning',
    /** The place is gone: the match is over, or the player was away too long. */
    FAILED: 'failed',
});

/**
 * Brings a device back to the match it was in when its page is loaded afresh - reloaded, put
 * away by a phone and brought back, closed by mistake and opened again. (A device whose page
 * lived through the trouble has other ways: its links are made again, its lobby connection is
 * taken back - LanMultiplayer's `followHost` and `rejoinLobby`.)
 *
 * While the match is played this keeps a ticket outside the page (lobby/matchTicket.js): the
 * resume tokens the lobby server gave the device, and which match they are for. A page that
 * finds one (`run`, called once when the game has loaded):
 *
 *  1. connects to the lobby server and takes its place back with a token: the same player, in
 *     the same room. The server answers with the match as it was announced, and who runs it now;
 *  2. starts the match again on this device - a client with no host yet, standing still;
 *  3. links to every other device in the room (it calls them: theirs to this device died with
 *     the old page), and turns to the one that runs the match. That device kept the player's
 *     ship flying while they were away (MatchServer's `rejoinGrace`), and its welcome puts them
 *     back in it: the same ship, where it is now, with the score, the equipment and the refit
 *     they had - none of that was ever on this device.
 *
 * If this device ran the match itself, somebody has usually taken it over meanwhile, and it
 * comes back as a player like any other. If nobody could - it was the only person in it - the
 * match is still its own to run: it goes on from the lobby server's last snapshot, or from the
 * checkpoint it kept beside its ticket, whichever is newer.
 *
 * It is the controller's helper, and works on the controller's own state: `lan`.
 */
export class MatchRejoin {
    /**
     * @param {import('./LanMultiplayer.js').LanMultiplayer} lan
     * @param {import('./matchTicket.js').MatchTicketStore | null} tickets where tickets are kept; null: nowhere (nothing outlasts the page)
     */
    constructor(lan, tickets) {
        this.lan = lan;
        this.tickets = tickets;
        /** The resume tokens this device may be known by, newest first (see `noteToken`). */
        this.tokens = [];
        /** True while a ticket is kept: from the start of a match until it is over for this device. */
        this.holding = false;
        /** The way back in progress (`run`): `{ cancelled }`, or null. */
        this.attempt = null;
        this.keepAliveTimer = null;
    }

    // ---- The ticket ---------------------------------------------------------------------------

    /**
     * The lobby server has given this device's connection a resume token. It is kept beside
     * those before it until the server has shown which one counts: a token is good once, and the
     * answer to using one can be lost.
     */
    noteToken(token) {
        if (typeof token !== 'string' || token.length === 0) return;
        this.tokens = [token, ...this.tokens.filter((other) => other !== token)].slice(0, TICKET_TOKENS);
        if (this.holding) this.write();
    }

    /** The server has answered to the newest token's connection: the older ones open nothing any more. */
    settleTokens() {
        this.tokens = this.tokens.slice(0, 1);
        if (this.holding) this.write();
    }

    /** A match has started (or this device is back in one): from now on it is kept track of outside the page. */
    remember() {
        if (!this.tickets) return;
        this.holding = true;
        this.write();
        this.keepAlive();
    }

    /** The match is over for this device - it ended, or the player left it: there is nothing to come back to. */
    forget() {
        this.stop();
        if (!this.holding) return;
        this.holding = false;
        this.tickets?.clear();
    }

    /**
     * This controller is done (its page goes on without it): a way back being tried is given up
     * and the ticket is noted on no more. The ticket itself stays - a later page may still use it.
     */
    stop() {
        if (this.attempt) this.attempt.cancelled = true;
        this.attempt = null;
        this.lan.timers.clearTimeout(this.keepAliveTimer);
        this.keepAliveTimer = null;
    }

    write() {
        const { lan } = this;
        const { me, room, scope } = lan.state;
        const matchId = lan.client?.info.matchId;
        if (!this.tickets || !me || !room || !matchId || this.tokens.length === 0) return;
        this.tickets.save({ tokens: this.tokens, playerId: me.playerId, matchId, roomCode: room.code, scope });
    }

    /** Notes every so often that this page is still in its match: a ticket nobody has noted anything on for long is thrown away unasked. */
    keepAlive() {
        const { timers } = this.lan;
        timers.clearTimeout(this.keepAliveTimer);
        this.keepAliveTimer = timers.setTimeout(() => {
            this.keepAliveTimer = null;
            if (!this.holding || !this.lan.inMatch) return;
            this.write();
            this.keepAlive();
        }, NET.ticketKeepAlive * 1000);
    }

    /** The host's own checkpoint (MatchServer.onCheckpoint), kept beside the ticket. */
    keepCheckpoint(text) {
        if (this.holding) this.tickets?.saveCheckpoint(text);
    }

    // ---- The way back -------------------------------------------------------------------------

    /**
     * Looks for a ticket and, if there is one, takes this device back into its match.
     * @returns {Promise<boolean>} whether the device is on its way into the match (its host's welcome is still to come)
     */
    async run() {
        const { lan, tickets } = this;
        if (!tickets || this.attempt || lan.inMatch || lan.state.room || lan.state.status !== LAN_STATUS.OFFLINE) return false;
        const attempt = { cancelled: false };
        this.attempt = attempt;
        const ticket = await tickets.load().catch(() => null);
        // (Whatever the player did meanwhile - opened a lobby, say - comes first.)
        if (!ticket || attempt.cancelled || lan.inMatch || lan.state.room || lan.state.status !== LAN_STATUS.OFFLINE) {
            if (this.attempt === attempt) this.attempt = null;
            return false;
        }
        this.tokens = [...ticket.tokens];
        this.holding = true;
        lan.store.set({ rejoining: REJOIN.RETURNING, scope: ticket.scope, status: LAN_STATUS.CONNECTING, error: null });

        const back = await this.takePlaceBack(attempt, ticket);
        if (attempt.cancelled) return false;
        if (!back) {
            this.fail();
            return false;
        }
        await this.enterMatch(attempt, back);
        if (this.attempt === attempt) this.attempt = null;
        return !attempt.cancelled;
    }

    /**
     * Reaches the lobby server and asks for the place the ticket is for. Null if the server will
     * not give it (the match is over, the player was away too long) or cannot be reached in
     * `NET.rejoinTryDelays`.
     */
    async takePlaceBack(attempt, ticket) {
        const { lan } = this;
        for (const delay of NET.rejoinTryDelays) {
            if (delay > 0) await new Promise((resolve) => { lan.timers.setTimeout(resolve, delay * 1000); });
            if (attempt.cancelled) return null;
            let back;
            try {
                // (The tokens as they are now: the new connection's own joins them as soon as it has one.)
                back = await lan.lobby.resume(this.tokens);
            } catch {
                // The server could not be asked: the place may well still be there.
                continue;
            }
            if (attempt.cancelled) return null;
            const ours = back?.room?.matchId === ticket.matchId && back.me?.playerId === ticket.playerId;
            return ours && back.start && back.match ? back : null;
        }
        return null;
    }

    /** There is no way back: the ticket is torn up, and the player is told. */
    fail() {
        const { lan } = this;
        this.forget();
        lan.lobby.disconnect().catch(() => {});
        lan.store.set({ rejoining: REJOIN.FAILED, status: LAN_STATUS.OFFLINE, me: null, room: null, links: {} });
    }

    /** The player has read that there was no way back, or gives the way back up: the title screen is theirs again. */
    async dismiss() {
        const { lan } = this;
        const returning = lan.state.rejoining === REJOIN.RETURNING;
        this.forget();
        lan.store.set({ rejoining: null });
        if (!returning) return;
        // Giving up on the way is leaving the match: the others should not wait for this player.
        await lan.leaveRoom();
        await lan.close();
    }

    /** The place is this device's again: the match starts on it once more, and it reaches for whoever runs it. */
    async enterMatch(attempt, back) {
        const { lan } = this;
        const me = back.me.playerId;
        lan.stepCost ??= lan.measureStepCost();
        lan.store.set({ status: LAN_STATUS.ONLINE, me: back.me, error: null, matching: false, startsAt: null });
        // Without the server's list the default STUN servers still connect most devices.
        lan.iceServers = cleanIceServers(await lan.lobby.getIceServers().catch(() => null));
        if (attempt.cancelled) return;

        const info = normalizeMatchInfo(back.start);
        const ruling = back.match;
        lan.matchHostId = ruling.hostPlayerId;
        lan.refereeTerm = ruling.term;
        lan.clearSuccession();
        // What the player chose in the lobby was asked for when the match began: it is in their hold, or spent.
        const client = lan.createClient(info, null, {
            loadout: null,
            onPlaced: () => { if (lan.client === client) lan.store.set({ rejoining: null }); },
        });
        client.term = ruling.term;
        lan.session.beginMatch(client);
        this.settleTokens();
        this.remember();

        // The links: this device calls everybody (theirs to it died with the old page; they answer a call made during a match).
        lan.onRoomUpdated(back.room);
        for (const player of back.room.players) {
            if (player.playerId !== me && player.connected !== false && !lan.links.has(player.playerId)) lan.openLink(player.playerId, true);
        }
        if (ruling.hostPlayerId === me) await this.resumeHosting(attempt, client, ruling, back.room);
        else lan.followHost(ruling.hostPlayerId);
    }

    /**
     * The lobby server still has this device down as the one that runs the match. Across the
     * internet that is the server's ruling - nobody took the match over, and it goes on here, in
     * the same term, from the server's snapshot or this device's own checkpoint. On one Wi-Fi
     * the server is not told of a takeover, and the others have most likely settled one among
     * themselves: whoever runs the match says so on the link this device makes to it
     * (`LanMultiplayer.onLinkStatus`), and only if nobody does is the match taken up here again.
     */
    async resumeHosting(attempt, client, ruling, room) {
        const { lan } = this;
        const me = lan.state.me.playerId;
        client.latestCheckpoint = this.tickets?.loadCheckpoint() ?? null;
        const snapshot = await unpackSnapshot(ruling.snapshot);
        if (attempt.cancelled || lan.client !== client || lan.server) return;
        const others = room.players.some((player) => player.playerId !== me && player.connected !== false);
        if ((lan.global || !others) && lan.takeOver({ term: ruling.term, snapshot })) return;

        // Somebody else may have it: the client waits to hear. (Nobody is this device's host until then.)
        lan.matchHostId = null;
        lan.searchForHost();
        lan.timers.setTimeout(() => {
            if (lan.client !== client || lan.server || !client.migrating || lan.matchHostId) return;
            lan.takeOver({ term: Math.max(client.term, ruling.term) + 1 });
        }, NET.takeoverTimeout * 1000);
    }
}
