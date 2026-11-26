import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { LAN_STATUS, LOBBY_SCOPE } from '../../src/game/net/lobby/LanMultiplayer.js';
import { REJOIN } from '../../src/game/net/lobby/MatchRejoin.js';
import { MatchTicketStore, cleanTicket } from '../../src/game/net/lobby/matchTicket.js';
import { NET } from '../../src/game/net/netConfig.js';
import { PHASE } from '../../src/game/state/GameSession.js';
import { FakeBrowser, device, gathered, measured, refereedMatch, strangers } from './support/lanParty.js';
import { arenaRules, createTestMatch } from './support/matchHarness.js';

// A device's page goes away in the middle of a match - reloaded, put away by a phone, closed by
// mistake - and a new one is loaded. These are the ways back in: the ticket kept outside the
// page (net/lobby/matchTicket.js) and what a page that finds one does (net/lobby/MatchRejoin.js).

// ---- The ticket ------------------------------------------------------------------------------

const TICKET = { tokens: ['secret-1'], playerId: 'p2', matchId: 'match-9', roomCode: 'ABCDE', scope: 'global' };

/** A page in `tab` (a FakeBrowser's): its ticket store, with a clock the test moves. */
function ticketPage(tab, clock, name = 'tab-x') {
    return new MatchTicketStore({
        tabStorage: tab.storage, sharedStorage: tab.browser.shared, locks: tab.page, now: () => clock.ms,
        timers: { setTimeout: (callback) => setImmediate(callback) }, createId: () => name,
    });
}

test('a ticket outlasts a reload of its tab, and is gone once the match is over', async () => {
    const browser = new FakeBrowser();
    const clock = { ms: 5_000_000 };
    const tab = browser.tab();
    const page = ticketPage(tab, clock, 'tab-a');
    assert.equal(await page.load(), null, 'nothing kept yet');

    page.save(TICKET);
    assert.deepEqual(await page.load(), { v: 1, tab: 'tab-a', ...TICKET, seenAt: clock.ms });

    // The page is loaded afresh in the same tab: the old page's lock is let go, the tab's storage is still there.
    tab.page.close();
    const reloaded = ticketPage({ ...tab, page: browser.page() }, clock, 'never-used');
    assert.equal((await reloaded.load()).matchId, 'match-9');
    assert.equal(reloaded.tab, 'tab-a', 'the tab is the tab it was');

    reloaded.clear();
    assert.equal(await reloaded.load(), null);
    assert.equal(browser.shared.length, 0, 'nothing is left behind for another tab either');
});

test('a new tab takes the ticket of a tab that is gone - with the checkpoint beside it - and never that of a tab still playing', async () => {
    const browser = new FakeBrowser();
    const clock = { ms: 5_000_000 };
    const first = browser.tab();
    const playing = ticketPage(first, clock, 'tab-a');
    await playing.ready;
    playing.save(TICKET);
    playing.saveCheckpoint('{"matchId":"match-9"}');

    // A second tab of the same browser, while the first is in its match: two tabs must not be one player.
    const second = browser.tab();
    const other = ticketPage(second, clock, 'tab-b');
    assert.equal(await other.load(), null);
    assert.equal(other.loadCheckpoint(), null);

    // The first tab is closed. Now its ticket is the taking of whichever tab comes next.
    first.page.close();
    clock.ms += 30_000;
    const taken = await other.load();
    assert.equal(taken.tab, 'tab-b');
    assert.deepEqual(taken.tokens, ['secret-1']);
    assert.equal(other.loadCheckpoint(), '{"matchId":"match-9"}');

    // ...and nobody else's: a third tab finds nothing, while the second lives.
    assert.equal(await ticketPage(browser.tab(), clock, 'tab-c').load(), null);
});

test('a tab made by duplicating one in a match does not take itself for that player', async () => {
    const browser = new FakeBrowser();
    const clock = { ms: 5_000_000 };
    const original = browser.tab();
    const page = ticketPage(original, clock, 'tab-a');
    await page.ready;
    page.save(TICKET);

    // The browser copies the tab's storage - its name and its ticket - into the new tab.
    const copy = ticketPage(browser.tab(original.storage.copy()), clock, 'tab-copy');
    assert.equal(await copy.load(), null);
    assert.equal(copy.tab, 'tab-copy', 'it has a name of its own');
    assert.equal((await page.load()).tab, 'tab-a', 'and the original keeps its ticket');
});

test('a ticket nothing has been noted on for long, or that is not one, is thrown away', async () => {
    const browser = new FakeBrowser();
    const clock = { ms: 5_000_000 };
    const tab = browser.tab();
    const page = ticketPage(tab, clock, 'tab-a');
    await page.ready;
    page.save(TICKET);

    clock.ms += NET.ticketMaxAge * 1000 - 1;
    assert.ok(await page.load());
    clock.ms += 2;
    assert.equal(await page.load(), null);
    assert.equal(browser.shared.length, 0);

    for (const junk of [null, 7, 'ticket', {}, { ...TICKET, v: 99 }, { ...TICKET, v: 1, tab: 't', seenAt: clock.ms, tokens: [] },
        { ...TICKET, v: 1, tab: 't', seenAt: clock.ms, scope: 'elsewhere' }, { ...TICKET, v: 1, tab: 't', seenAt: 'now' },
        { ...TICKET, v: 1, tab: 't', seenAt: clock.ms, matchId: 'x'.repeat(200) }]) {
        assert.equal(cleanTicket(junk, clock.ms, 60_000), null);
    }
    assert.equal(cleanTicket({ ...TICKET, v: 1, tab: 't', seenAt: clock.ms, tokens: ['a', 'b', 'c', 'd', 7] }, clock.ms, 60_000).tokens.length, 3, 'a few tokens at the most');
});

test('a browser without locks, or without storage, keeps what it can and never breaks the game', async () => {
    const clock = { ms: 5_000_000 };
    // No Web Locks: the tab's own storage only - another tab cannot tell a tab that is gone from one that is playing.
    const browser = new FakeBrowser();
    const tab = browser.tab();
    const page = new MatchTicketStore({ tabStorage: tab.storage, sharedStorage: browser.shared, locks: null, now: () => clock.ms, createId: () => 'tab-a' });
    await page.ready;
    page.save(TICKET);
    const elsewhere = new MatchTicketStore({ tabStorage: browser.tab().storage, sharedStorage: browser.shared, locks: null, now: () => clock.ms, createId: () => 'tab-b' });
    assert.equal(await elsewhere.load(), null);
    const reloaded = new MatchTicketStore({ tabStorage: tab.storage, sharedStorage: browser.shared, locks: null, now: () => clock.ms, createId: () => 'never' });
    assert.equal((await reloaded.load()).matchId, 'match-9');

    // No storage at all (private mode that refuses it), or storage that throws: nothing is kept, nothing is thrown.
    const refusing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('denied'); }, key() { throw new Error('denied'); }, get length() { throw new Error('denied'); } };
    for (const storage of [null, refusing]) {
        const bare = new MatchTicketStore({ tabStorage: storage, sharedStorage: storage, locks: null, now: () => clock.ms, createId: () => 'tab-z' });
        await bare.ready;
        bare.save(TICKET);
        bare.saveCheckpoint('{}');
        assert.equal(await bare.load(), null);
        assert.equal(bare.loadCheckpoint(), null);
        bare.clear();
    }
});

// ---- Back into a match across the internet ----------------------------------------------------

const idsOf = (each) => each.ui.match.players.filter((player) => !player.bot).map((player) => player.id).sort();

/**
 * Plays on until `settled()` (a few seconds at the most). What a device takes a match over from is unpacked on
 * the thread pool, in real time: how many of the test's steps that takes is the machine's business.
 */
async function playUntil(party, settled, seconds = 6) {
    for (let elapsed = 0; elapsed < seconds && !settled(); elapsed += 0.25) await party.play(0.25);
}

/** The new page of `old`'s device finds its match again; `play` then lets the links and the host's welcome arrive. */
async function comeBack(party, old, options) {
    const fresh = party.reload(old, options);
    party.byName[old.name] = fresh;
    const onItsWay = await fresh.lan.resumeMatch();
    return { fresh, onItsWay };
}

test('a player whose page is reloaded is back in the same ship, with the kills, the points and the equipment they had', async () => {
    const party = await refereedMatch(['Tim', 'Ann', 'Bo']);
    const { server, idOf, byName: { Tim: tim, Ann: ann }, play } = party;
    const annId = idOf('Ann');
    const pilot = tim.lan.server.pilots.get(annId);
    const contestant = tim.lan.server.mode.contestants.get(annId);
    Object.assign(contestant, { kills: 3, score: 1250, points: 2 });
    assert.equal(contestant.inventory.pick(EQUIPMENT.MEMORY_METAL), true);
    await play(0.5);
    const ship = pilot.ship;
    assert.equal(ann.ui.match.you.equipment[EQUIPMENT.MEMORY_METAL], 1);

    const fresh = party.reload(ann);
    party.byName.Ann = fresh;
    await play(1);
    assert.ok(pilot.awayUntil > 0, 'while she is away her place is kept...');
    assert.equal(pilot.ship, ship);
    assert.equal(ship.alive, true, '...and her ship flies on with nobody at the helm');
    assert.equal(fresh.session.phase, PHASE.TITLE);

    assert.equal(await fresh.lan.resumeMatch(), true);
    assert.equal(fresh.state.rejoining, REJOIN.RETURNING, 'the page says it is on its way back until the host has put her in her ship');
    assert.equal(fresh.state.scope, LOBBY_SCOPE.GLOBAL);
    await play(1);

    assert.equal(fresh.state.me.playerId, annId, 'the same player to the lobby server');
    assert.equal(fresh.state.status, LAN_STATUS.ONLINE);
    assert.equal(fresh.state.rejoining, null);
    assert.equal(fresh.session.phase, PHASE.PLAYING);
    assert.equal(fresh.lan.matchHostId, idOf('Tim'));
    assert.equal(fresh.lan.client.migrating, false);
    assert.equal(pilot.awayUntil, null);
    assert.equal(pilot.ship, ship, 'the same ship: nothing was spawned for her');
    assert.equal(fresh.session.world.player?.alive, true);
    assert.equal(fresh.session.world.player.pilotId, annId);
    const you = fresh.ui.match.players.find((player) => player.id === annId);
    assert.deepEqual([you.kills, you.score], [3, 1250]);
    assert.equal(fresh.ui.match.you.points, 2);
    assert.equal(fresh.ui.match.you.equipment[EQUIPMENT.MEMORY_METAL], 1);
    assert.equal(fresh.ui.match.you.picks, 0, 'the lobby\'s choice of equipment is not asked for a second time');
    assert.deepEqual(idsOf(tim), [idOf('Tim'), annId, idOf('Bo')].sort(), 'nobody ever saw her leave');
    assert.equal(server.roomOf(annId).players.find((player) => player.playerId === annId).connected, true);

    // And she flies it: her new page's controls reach the ship the host kept.
    const before = ship.position.clone();
    fresh.controls.throttleTarget = 1;
    await play(2);
    assert.ok(ship.position.distanceTo(before) > 20, 'the ship answers her helm');
    assert.ok(ship.position.distanceTo(fresh.session.world.player.position) < 60, 'and her page shows it where the host has it');
});

test('a tab closed by mistake and opened again finds the match too; a second tab opened beside a tab that is playing does not', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { idOf, byName: { Tim: tim, Ann: ann }, play, server, network } = party;
    const annId = idOf('Ann');

    // Another tab of Ann's browser, opened while her first one plays: it is nobody in this match.
    const beside = device(server, network, 'Ann', 'kestrel', ann.tab.browser.tab());
    assert.equal(await beside.lan.resumeMatch(), false);
    assert.equal(beside.state.rejoining, null);
    beside.kill();

    const { fresh, onItsWay } = await comeBack(party, ann, { newTab: true });
    assert.equal(onItsWay, true);
    await play(1);
    assert.equal(fresh.state.me.playerId, annId);
    assert.equal(fresh.session.world.player?.pilotId, annId);
    assert.equal(tim.lan.server.pilots.get(annId).link?.isOpen, true);
});

test('a device back before the lobby server has noticed its old page go is that player all the same', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { idOf, byName: { Tim: tim, Ann: ann }, play, server } = party;
    const annId = idOf('Ann');

    const { fresh, onItsWay } = await comeBack(party, ann, { unnoticed: true });
    assert.equal(onItsWay, true);
    await play(1);

    assert.equal(fresh.state.me.playerId, annId);
    assert.equal(fresh.session.world.player?.pilotId, annId);
    assert.equal(server.clients.get(annId), fresh.connection, 'the old connection is replaced');
    assert.equal(tim.lan.server.pilots.get(annId).link?.isOpen, true);
});

test('the device that ran the match comes back as a player of whoever took it over', async () => {
    const party = await refereedMatch(['Tim', 'Ann', 'Bo']);
    const { idOf, byName: { Tim: tim, Ann: ann, Bo: bo }, play } = party;
    const timId = idOf('Tim');
    assert.ok(tim.lan.server);

    const fresh = party.reload(tim);
    party.byName.Tim = fresh;
    await playUntil(party, () => ann.lan.server && !bo.lan.client.migrating);
    assert.ok(ann.lan.server, 'Ann, next in line, has the match by the time Tim\'s page is back');
    const pilot = ann.lan.server.pilots.get(timId);
    assert.ok(pilot.awayUntil > 0 && pilot.ship?.alive, 'and Tim\'s ship in it');

    assert.equal(await fresh.lan.resumeMatch(), true);
    await playUntil(party, () => fresh.state.rejoining === null);
    await play(0.5);

    assert.equal(fresh.lan.server, null, 'the match is not handed back');
    assert.equal(fresh.lan.matchHostId, idOf('Ann'));
    assert.equal(fresh.lan.client.term, 1);
    assert.equal(fresh.session.phase, PHASE.PLAYING);
    assert.equal(fresh.session.world.player?.pilotId, timId);
    assert.equal(pilot.awayUntil, null);
    assert.equal(fresh.state.rejoining, null);
    for (const each of [ann, bo, fresh]) assert.deepEqual(idsOf(each), [timId, idOf('Ann'), idOf('Bo')].sort());
});

/** One person in a private room across the internet, the computer flying the other seats: nobody else could run their match. */
async function aloneWithBots() {
    const party = await strangers(['Tim']);
    const { server, network, devices: [tim] } = party;
    server.now = () => network.clockMs;
    await tim.lan.createPrivateRoom();
    [...server.rooms.values()][0].settings = { pace: 'quick', intro: 'skip' };
    await tim.lan.startMatch();
    party.byName = { Tim: tim };
    party.play = async (seconds) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 0.25) {
            party.run(0.25);
            network.clockMs += 250;
            for (let round = 0; round < 4; round++) await new Promise((resolve) => { setTimeout(resolve, 1); });
        }
    };
    await party.play(3);
    return party;
}

test('a player alone with the computer-flown ones gets their own match back: it goes on from the lobby server\'s snapshot', async () => {
    const party = await aloneWithBots();
    const { server, byName: { Tim: tim }, play } = party;
    const timId = tim.state.me.playerId;
    const { matchId } = tim.lan.server.info;
    const bots = tim.ui.match.players.filter((player) => player.bot).length;
    assert.ok(bots > 0);
    tim.lan.server.mode.contestants.get(timId).kills = 4;
    await play(1.5);
    const timeBefore = tim.ui.match.time;
    const sentBefore = server.snapshots.length;
    assert.ok(sentBefore > 0);

    const { fresh, onItsWay } = await comeBack(party, tim);
    assert.equal(onItsWay, true);
    await playUntil(party, () => fresh.state.rejoining === null);
    await play(0.5);

    assert.ok(fresh.lan.server, 'there is nobody else: the match runs on his device again');
    assert.equal(fresh.lan.server.info.matchId, matchId);
    assert.equal(fresh.lan.server.term, 0, 'in the same term - nobody took it over');
    assert.equal(fresh.session.phase, PHASE.PLAYING);
    assert.equal(fresh.state.rejoining, null);
    assert.equal(fresh.session.world.player?.pilotId, timId);
    assert.equal(fresh.ui.match.players.filter((player) => player.bot).length, bots, 'the computer-flown players are all still in it');
    assert.equal(fresh.ui.match.players.find((player) => player.id === timId).kills, 4);
    assert.ok(fresh.ui.match.time >= timeBefore - 2, `a second or two back at the most (${timeBefore} -> ${fresh.ui.match.time})`);
    await play(2);
    assert.ok(server.snapshots.length > sentBefore, 'and its snapshots go to the lobby server as before');
    assert.equal(server.snapshots.at(-1).playerId, timId);
});

test('a place the lobby server has given up is not come back to: the page says so, and the ticket is torn up', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { idOf, byName: { Tim: tim, Ann: ann }, play, server } = party;
    const annId = idOf('Ann');

    const fresh = party.reload(ann);
    party.byName.Ann = fresh;
    await play(0.5);
    // Too long away: the server stops keeping her place - and with that she is out on the host as well, at once.
    server.giveUp(annId);
    await play(0.5);
    assert.equal(tim.lan.server.pilots.get(annId).gone, true);

    assert.equal(await fresh.lan.resumeMatch(), false);
    assert.equal(fresh.state.rejoining, REJOIN.FAILED);
    assert.equal(fresh.state.status, LAN_STATUS.OFFLINE);
    assert.equal(fresh.state.room, null);
    assert.equal(fresh.session.phase, PHASE.TITLE);
    assert.equal(await fresh.tickets.load(), null);

    await fresh.lan.dismissRejoin();
    assert.equal(fresh.state.rejoining, null);
    assert.equal(await fresh.lan.resumeMatch(), false, 'and there is nothing to try a second time');
    assert.equal(fresh.state.rejoining, null);
});

test('a player whose ship the host has let go is told the match is over for them', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { idOf, byName: { Tim: tim, Ann: ann }, play } = party;
    const annId = idOf('Ann');

    const fresh = party.reload(ann);
    party.byName.Ann = fresh;
    await play(0.5);
    // The host's own grace has run out, though the lobby server still keeps her seat.
    tim.lan.server.removePlayer(annId);

    assert.equal(await fresh.lan.resumeMatch(), true);
    await play(1);
    assert.equal(fresh.ui.match.phase, 'disconnected');
    assert.equal(fresh.session.phase, PHASE.MATCH_OVER);
    assert.equal(fresh.state.rejoining, null, 'the result is on screen, not "returning"');
});

test('a lobby server that cannot be reached at first is tried again; giving up on the way leaves the match', async () => {
    const party = await refereedMatch(['Tim', 'Ann', 'Bo']);
    const { idOf, byName: { Tim: tim, Ann: ann, Bo: bo }, play, server, fireTimers, settle } = party;
    const annId = idOf('Ann');
    const boId = idOf('Bo');

    const fresh = party.reload(ann);
    party.byName.Ann = fresh;
    server.offline = true;
    const trying = fresh.lan.resumeMatch();
    await settle();
    assert.equal(fresh.state.rejoining, REJOIN.RETURNING);
    assert.equal(fresh.state.status, LAN_STATUS.CONNECTING);
    // Nothing yet: the next try waits its seconds.
    server.offline = false;
    fireTimers();
    assert.equal(await trying, true);
    await play(1);
    assert.equal(fresh.session.world.player?.pilotId, annId);

    // Bo's page comes back too, and Bo would rather not: giving up while on the way is leaving.
    const second = party.reload(bo);
    party.byName.Bo = second;
    server.offline = true;
    const tryingToo = second.lan.resumeMatch();
    await settle();
    await second.lan.dismissRejoin();
    server.offline = false;
    fireTimers();
    assert.equal(await tryingToo, false);
    assert.equal(second.state.rejoining, null);
    assert.equal(second.session.phase, PHASE.TITLE);
    assert.equal(await second.tickets.load(), null);
    assert.equal(tim.lan.server.pilots.get(boId).gone, false, 'the host waits out the grace: the lobby server was never told');
});

test('leaving a match is not dropping out of it: the ticket goes, and the host lets the ship go at once', async () => {
    const party = await refereedMatch(['Tim', 'Ann', 'Bo']);
    const { idOf, byName: { Tim: tim, Ann: ann }, play } = party;
    const annId = idOf('Ann');
    assert.equal((await ann.tickets.load()).matchId, tim.lan.server.info.matchId, 'while she plays, her ticket is kept');

    await ann.lan.leaveRoom();
    await play(0.5);

    assert.equal(await ann.tickets.load(), null);
    assert.equal(tim.lan.server.pilots.get(annId).gone, true, 'no two minutes of an empty ship for the others');
    assert.equal(await ann.lan.resumeMatch(), false);
});

test('when the match ends and everybody is back in the lobby there is nothing left to come back to', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { byName: { Tim: tim, Ann: ann }, play } = party;
    assert.ok(await tim.tickets.load());

    await tim.lan.returnToLobby();
    await play(0.25);

    for (const each of [tim, ann]) {
        assert.equal(each.session.phase, PHASE.TITLE);
        assert.equal(await each.tickets.load(), null);
    }
});

test('a token the server took without this device hearing of it is not the end: the ones kept beside it are tried', async () => {
    const party = await refereedMatch(['Tim', 'Ann']);
    const { idOf, byName: { Ann: ann }, play, server } = party;
    const annId = idOf('Ann');
    const seat = server.roomOf(annId).players.find((player) => player.playerId === annId);

    // Her connection dropped and a new one took the place - but its answer never reached her page before that went away:
    // the server knows her by the new connection's token, her page had only noted it beside the old one.
    ann.lan.rejoin.noteToken('token-of-the-lost-connection');
    seat.token = 'token-of-the-lost-connection';
    const kept = (await ann.tickets.load()).tokens;
    assert.equal(kept.length, 2);
    assert.equal(kept[0], 'token-of-the-lost-connection');

    const { fresh, onItsWay } = await comeBack(party, ann);
    assert.equal(onItsWay, true);
    await play(1);
    assert.equal(fresh.session.world.player?.pilotId, annId);
    assert.equal((await fresh.tickets.load()).tokens.length, 1, 'once the server has answered, only the token that counts is kept');
});

// ---- On one Wi-Fi ------------------------------------------------------------------------------

test('on one Wi-Fi a player whose page is reloaded is back in their ship too', async () => {
    const party = await gathered(['Tim', 'Ann']);
    const { host: tim, guests: [ann], run, settle } = party;
    await ann.lan.setReady(true);
    await tim.lan.startMatch();
    run(2);
    const annId = ann.state.me.playerId;
    const pilot = tim.lan.server.pilots.get(annId);
    const ship = pilot.ship;

    const fresh = party.reload(ann);
    run(1);
    assert.equal(pilot.gone, false, 'her ship waits on one Wi-Fi as well');
    assert.equal(await fresh.lan.resumeMatch(), true);
    await settle();
    run(1);

    assert.equal(fresh.state.scope, LOBBY_SCOPE.LAN);
    assert.equal(fresh.session.world.player?.pilotId, annId);
    assert.equal(pilot.ship, ship);
    assert.equal(pilot.awayUntil, null);
    assert.equal(fresh.state.rejoining, null);
});

test('on one Wi-Fi the device that ran the match hears from the others who has it now, and joins them', async () => {
    const party = await measured(['Tim', 'Ann', 'Bo']);
    const { host: tim, byName: { Ann: ann, Bo: bo }, run, settle, idOf } = party;
    await tim.lan.startMatch();
    run(4);
    assert.ok(ann.lan.server, 'Ann\'s device is the best host');
    const annId = idOf('Ann');

    // Ann's page is reloaded: Bo, next in line, takes the match over - which the lobby server is never told on one Wi-Fi.
    const fresh = party.reload(ann);
    run(1);
    assert.ok(bo.lan.server);
    assert.equal(bo.lan.server.term, 1);

    assert.equal(await fresh.lan.resumeMatch(), true);
    await settle();
    run(1);

    assert.equal(fresh.lan.server, null, 'she does not start the match again beside theirs');
    assert.equal(fresh.lan.matchHostId, idOf('Bo'));
    assert.equal(fresh.session.phase, PHASE.PLAYING);
    assert.equal(fresh.session.world.player?.pilotId, annId);
    assert.equal(bo.lan.server.pilots.get(annId).awayUntil, null);
    for (const each of [tim, bo, fresh]) assert.deepEqual(idsOf(each), [idOf('Tim'), annId, idOf('Bo')].sort());
});

test('on one Wi-Fi a player alone with the computer-flown ones goes on from the checkpoint their own device kept', async () => {
    const party = await gathered(['Tim']);
    const { host: tim, run, settle, server } = party;
    [...server.rooms.values()][0].settings = { pace: 'quick', intro: 'skip' };
    await tim.lan.startMatch();
    run(7);
    const timId = tim.state.me.playerId;
    const bots = tim.ui.match.players.filter((player) => player.bot).length;
    assert.ok(bots > 0);
    assert.ok(tim.tickets.loadCheckpoint(), 'the host keeps a checkpoint of its own, with nobody to send one to');
    const timeBefore = tim.ui.match.time;

    const fresh = party.reload(tim);
    assert.equal(await fresh.lan.resumeMatch(), true);
    await settle();
    run(1);

    assert.ok(fresh.lan.server);
    assert.equal(fresh.session.phase, PHASE.PLAYING);
    assert.equal(fresh.session.world.player?.pilotId, timId);
    assert.equal(fresh.ui.match.players.filter((player) => player.bot).length, bots);
    assert.ok(fresh.ui.match.time >= timeBefore - NET.checkpointInterval - 1, 'a checkpoint back at the most');
    assert.equal(fresh.state.rejoining, null);
});

// ---- The match server ------------------------------------------------------------------------

test('a player who is away is out at once when nobody keeps their place any more - and not before', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { rules: arenaRules() });
    const { server } = match;
    server.rejoinGrace = NET.rejoinGrace;
    match.run(1);

    match.clients[0].serverLink.close();
    match.run(0.5);
    const ann = server.pilots.get('ann');
    assert.ok(ann.awayUntil > 0 && !ann.gone);

    // Bo is in the match with a link: whatever the room's list says, a player who is flying is not put out by it.
    server.dropAwayUnless((playerId) => playerId === 'ann');
    assert.equal(ann.gone, false);
    server.dropAwayUnless(() => false);
    assert.equal(ann.gone, true);
    assert.equal(server.pilots.get('bo').gone, false);
    assert.equal(server.pilots.get('host').gone, false);
});

test('a host with nobody to send a checkpoint to still writes one, for itself', () => {
    const match = createTestMatch(['host'], { start: { settings: { bots: 'fill' } } });
    const kept = [];
    match.server.onCheckpoint = (text) => kept.push(text);
    match.run(NET.checkpointInterval * 2 + 0.5);

    assert.ok(kept.length >= 2);
    const checkpoint = JSON.parse(kept.at(-1));
    assert.equal(checkpoint.matchId, match.server.info.matchId);
    assert.ok(checkpoint.pilots.some((pilot) => pilot.bot));
});
