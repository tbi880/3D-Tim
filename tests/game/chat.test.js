import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import en from '../../src/game/i18n/en.js';
import { translate } from '../../src/game/i18n/index.js';
import zh from '../../src/game/i18n/zh.js';
import { PacketError } from '../../src/game/net/codec/binary.js';
import {
    CHAT, CHAT_CHANNEL, CHAT_PHRASES, ChatLimiter, chatAudience, cleanChatBody, cleanChatText, isChatChannel, isChatPhrase,
} from '../../src/game/net/match/chat.js';
import { FEED_TYPE, FEED_WEIGHT, describeChat, readFor, sanitizeFeedMessage } from '../../src/game/net/match/feed.js';
import { NET } from '../../src/game/net/netConfig.js';
import { MSG, WORLD_EVENT, parseClientMessage } from '../../src/game/net/protocol.js';
import { CHAT_REFUSAL, MatchChat } from '../../src/game/state/MatchChat.js';
import { MESSAGE_FEED, MessageFeed } from '../../src/game/state/MessageFeed.js';
import { FEED_ROLE, feedSegments, feedText } from '../../src/game/ui/feedText.js';
import { FEED_MAX_WIDTH, FEED_RIGHT, SAID_ROWS, drawMessageFeed } from '../../src/game/xr/vrMessageFeed.js';
import { createTestMatch, createTestServer } from './support/matchHarness.js';

/**
 * What the players of a match say to each other in writing (net/match/chat.js): a device
 * sends only a channel and what is said; the host works out who says it and who hears it,
 * and puts it on those players' message feeds; a device keeps the last lines to read back
 * and drops those of players its own player has muted (state/MatchChat.js).
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const { TEAM, ALL } = CHAT_CHANNEL;
const [, SECOND, THIRD] = STAR_SYSTEM.planets.map((planet) => planet.id);
const tZh = (key, params) => translate('zh', key, params);
const tEn = (key, params) => translate('en', key, params);
const parse = (message) => parseClientMessage(JSON.stringify(message));

// ---- The rules both ends go by ----------------------------------------------------------------

test('a text is tidied before it is said: one line, nothing unreadable, no longer than the limit', () => {
    assert.equal(cleanChatText('  hold   the\n\tgate  '), 'hold the gate');
    assert.equal(cleanChatText('守住\u0000星门‮'), '守住 星门', 'controls and direction marks are not for reading');
    assert.equal(cleanChatText('a​b'), 'a b');
    for (const nothing of ['', '   ', '\n​\u0007', null, undefined, 7, {}, ['hi']]) assert.equal(cleanChatText(nothing), null);
    const long = cleanChatText('长'.repeat(CHAT.maxLength + 30));
    assert.equal(Array.from(long).length, CHAT.maxLength);
    // Cut by character, not by half of one.
    const faces = cleanChatText('😀'.repeat(CHAT.maxLength + 5));
    assert.equal(Array.from(faces).length, CHAT.maxLength);
    assert.ok(Array.from(faces).every((face) => face === '😀'));
});

test('what is said is a text or a ready phrase - one of the two, and a phrase this build knows', () => {
    assert.deepEqual(cleanChatBody(' hi ', undefined), { text: 'hi', phrase: null });
    assert.deepEqual(cleanChatBody(undefined, 'help'), { text: null, phrase: 'help' });
    assert.equal(cleanChatBody('hi', 'help'), null, 'not both');
    assert.equal(cleanChatBody(undefined, 'selfDestruct'), null);
    assert.equal(cleanChatBody(undefined, 'toString'), null);
    assert.equal(cleanChatBody(undefined, undefined), null);
    assert.equal(cleanChatBody('  ', null), null);
    assert.ok(CHAT_PHRASES.every(isChatPhrase));
    assert.ok(isChatChannel(TEAM) && isChatChannel(ALL) && !isChatChannel('umbra') && !isChatChannel(undefined));
});

test('every ready phrase and everything the chat window says has its words, in both languages', () => {
    const keys = [
        ...CHAT_PHRASES.map((phrase) => `mp.chat.phrase.${phrase}`),
        ...[TEAM, ALL].flatMap((channel) => [`mp.chat.tag.${channel}`, `mp.chat.tagShort.${channel}`, `mp.chat.channelHint.${channel}`, `mp.chat.placeholder.${channel}`]),
        ...[CHAT_REFUSAL.WAIT, CHAT_REFUSAL.OFFLINE].map((reason) => `mp.chat.${reason}`),
        'mp.chat.title', 'mp.chat.open', 'mp.chat.key', 'mp.chat.channel', 'mp.chat.send', 'mp.chat.close', 'mp.chat.hint', 'mp.chat.empty',
        'mp.chat.phrases', 'mp.chat.players', 'mp.chat.mute', 'mp.chat.unmute', 'mp.chat.muted', 'mp.chat.noPlayers',
        'mp.vr.comms', 'mp.vr.commsMute', 'mp.vr.commsBack', 'mp.vr.commsNote',
    ];
    for (const key of keys) {
        assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh ${key}`);
        assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en ${key}`);
    }
    assert.equal(tZh('mp.chat.wait', { seconds: 4 }), '说得太快了，4 秒后再发');
});

test('a speaker may say five things in any ten seconds, and no more', () => {
    const limiter = new ChatLimiter();
    for (let said = 0; said < CHAT.burst; said++) assert.ok(limiter.take(said * 0.1), `line ${said + 1}`);
    assert.equal(limiter.take(1), false);
    assert.ok(Math.abs(limiter.waitAt(1) - (CHAT.window - 1)) < 1e-9, 'until the first of them is ten seconds old');
    assert.equal(limiter.take(CHAT.window - 0.01), false);
    assert.ok(limiter.take(CHAT.window + 0.01), 'then one more');
    assert.equal(limiter.take(CHAT.window + 0.02), false, 'and only one: the second is not yet ten seconds old');
    // One that was refused is not counted against the speaker.
    const patient = new ChatLimiter({ burst: 1, window: 10 });
    assert.ok(patient.take(0));
    for (let time = 1; time < 10; time++) assert.equal(patient.take(time), false);
    assert.ok(patient.take(10));
    // A clock that starts again (the match taken over by another device) does not lock anybody out.
    const moved = new ChatLimiter();
    for (let said = 0; said < CHAT.burst; said++) moved.take(1000 + said);
    assert.equal(moved.waitAt(3), 0);
});

test('who hears a line: the speaker\'s side on its channel, everybody on the open one - never a computer-flown player', () => {
    const pilots = [
        { id: 'ann', bot: false, side: DAWN }, { id: 'bo', bot: false, side: DAWN }, { id: 'cy', bot: false, side: UMBRA },
        { id: 'bot:1', bot: true, side: DAWN }, { id: 'loner', bot: false, side: null }, { id: 'drifter', bot: false, side: null },
    ];
    const sideOf = (pilot) => pilot.side;
    const heardBy = (speaker, channel) => chatAudience(pilots, pilots.find((pilot) => pilot.id === speaker), channel, sideOf).map((pilot) => pilot.id);
    assert.deepEqual(heardBy('ann', TEAM), ['ann', 'bo']);
    assert.deepEqual(heardBy('cy', TEAM), ['cy'], 'alone on their side: only they see it');
    assert.deepEqual(heardBy('ann', ALL), ['ann', 'bo', 'cy', 'loner', 'drifter']);
    assert.deepEqual(heardBy('loner', TEAM), ['loner'], 'no side is not a side: two players without one do not share a channel');
});

// ---- From a device to the host -----------------------------------------------------------------

test('a device says a channel and what is said - nothing about who it is or who should hear', () => {
    assert.deepEqual(parse({ t: MSG.CHAT, c: TEAM, x: '  fall   back ' }), { t: MSG.CHAT, channel: TEAM, text: 'fall back', phrase: null });
    assert.deepEqual(parse({ t: MSG.CHAT, c: ALL, p: 'thanks' }), { t: MSG.CHAT, channel: ALL, text: null, phrase: 'thanks' });
    // Whatever else it puts in is not passed on.
    assert.deepEqual(parse({ t: MSG.CHAT, c: ALL, x: 'gg', from: 'admin', faction: UMBRA, to: ['bo'] }), { t: MSG.CHAT, channel: ALL, text: 'gg', phrase: null });
    for (const bad of [
        { t: MSG.CHAT, x: 'hi' }, { t: MSG.CHAT, c: 'umbra', x: 'hi' }, { t: MSG.CHAT, c: TEAM }, { t: MSG.CHAT, c: TEAM, x: '   ' },
        { t: MSG.CHAT, c: TEAM, x: 7 }, { t: MSG.CHAT, c: TEAM, x: ['hi'] }, { t: MSG.CHAT, c: TEAM, p: 'nuke' }, { t: MSG.CHAT, c: TEAM, x: 'hi', p: 'help' },
    ]) assert.throws(() => parse(bad), PacketError, JSON.stringify(bad));
    // The longest text there is still fits in a message.
    const longest = JSON.stringify({ t: MSG.CHAT, c: TEAM, x: '😀'.repeat(CHAT.maxLength) });
    assert.ok(longest.length <= NET.maxEventLength, `${longest.length} characters`);
    assert.equal(Array.from(parseClientMessage(longest).text).length, CHAT.maxLength);
});

/** A match of four people - two of the Federation, one Umbra, one pirate - and what each device has been shown. */
function fourPlayers() {
    const match = createTestMatch(['host', 'ann', 'bo', 'pip']);
    match.run(0.5);
    const { server } = match;
    const { mode } = server;
    const sides = { host: DAWN, ann: DAWN, bo: UMBRA, pip: PIRATE };
    for (const [name, faction] of Object.entries(sides)) mode.contestants.get(name).faction = faction;
    const device = (name) => match.devices.find((each) => each.id === name);
    // Every device's own limiter on the match's clock, like the host's.
    for (const each of match.devices) each.session.chat.now = match.clock;
    const chatOn = (name) => (device(name).ui.feed ?? []).filter((line) => line.type === FEED_TYPE.CHAT);
    const say = (name, channel, said) => {
        device(name).session.chat.setChannel(channel);
        const result = device(name).session.chat.say(said);
        match.run(0.2);
        return result;
    };
    const heard = (text) => match.devices.filter((each) => chatOn(each.id).some((line) => line.text === text || line.phrase === text)).map((each) => each.id);
    return { match, server, mode, device, chatOn, say, heard };
}

test('what is said on a side\'s channel reaches that side\'s players and nobody else; on the open one, everybody', () => {
    const { say, heard, chatOn } = fourPlayers();
    assert.deepEqual(say('ann', TEAM, { text: 'gate in two minutes' }), { ok: true });
    assert.deepEqual(heard('gate in two minutes'), ['host', 'ann']);
    say('bo', TEAM, { text: 'alone here' });
    assert.deepEqual(heard('alone here'), ['bo']);
    say('pip', ALL, { text: 'nice shot' });
    assert.deepEqual(heard('nice shot'), ['host', 'ann', 'bo', 'pip']);
    say('host', TEAM, { phrase: 'help' });
    assert.deepEqual(heard('help'), ['host', 'ann']);
    // Each line says who said it, on which side, on which channel - as the host knows them.
    const [line] = chatOn('host');
    assert.deepEqual(line.from, { id: 'ann', name: 'ann', faction: DAWN });
    assert.equal(line.channel, TEAM);
    assert.equal(line.you, null);
    assert.equal(chatOn('ann')[0].you, 'speaker');
});

test('the host goes by the link the words came in on: no other name, no other side\'s channel', () => {
    const { match, device, heard, chatOn, server } = fourPlayers();
    // Bo's device, changed to claim it is Ann and to address the Federation.
    device('bo').match.send({ t: MSG.CHAT, c: TEAM, x: 'this is ann, fall back', from: { id: 'ann', name: 'ann', faction: DAWN }, faction: DAWN, to: ['host', 'ann'] });
    match.run(0.2);
    assert.deepEqual(heard('this is ann, fall back'), ['bo'], 'on the channel of the side Bo is on');
    assert.deepEqual(chatOn('bo')[0].from, { id: 'bo', name: 'bo', faction: UMBRA });
    // A channel that is not one is a malformed packet: a strike, and nothing said.
    const before = server.pilots.get('bo').guard.strikes;
    device('bo').match.send({ t: MSG.CHAT, c: DAWN, x: 'psst' });
    match.run(0.2);
    assert.deepEqual(heard('psst'), []);
    assert.equal(server.pilots.get('bo').guard.strikes, before + 1);
});

test('a pilot who changes sides changes channel with them', () => {
    const { mode, say, heard } = fourPlayers();
    say('ann', TEAM, { text: 'before' });
    assert.deepEqual(heard('before'), ['host', 'ann']);
    // Ann has shot at her own side once too often.
    mode.contestants.get('ann').faction = PIRATE;
    say('ann', TEAM, { text: 'after' });
    assert.deepEqual(heard('after'), ['ann', 'pip'], 'the pirates hear her now, the Federation no longer');
    say('host', TEAM, { text: 'where is ann' });
    assert.deepEqual(heard('where is ann'), ['host']);
});

test('a pilot who is down still talks with their side, and one who has left hears nothing', () => {
    const { match, server, mode, say, heard } = fourPlayers();
    const ann = mode.contestants.get('ann');
    ann.pilot.zone.world.removeShip(ann.pilot.ship);
    match.run(0.3);
    say('ann', TEAM, { text: 'i am down' });
    assert.deepEqual(heard('i am down'), ['host', 'ann']);
    say('host', TEAM, { text: 'coming for the station' });
    assert.deepEqual(heard('coming for the station'), ['host', 'ann']);
    server.removePlayer('pip');
    say('bo', ALL, { text: 'pip is gone' });
    assert.deepEqual(heard('pip is gone'), ['host', 'ann', 'bo']);
});

test('the host passes on five lines in ten seconds from one player; the rest are dropped, without a strike', () => {
    const { match, device, server, chatOn } = fourPlayers();
    const bo = server.pilots.get('bo');
    // Bo's device, changed not to wait.
    for (let said = 1; said <= 12; said++) device('bo').match.send({ t: MSG.CHAT, c: ALL, x: `spam ${said}` });
    match.run(0.3);
    assert.deepEqual(chatOn('host').map((line) => line.text), ['spam 1', 'spam 2', 'spam 3', 'spam 4', 'spam 5']);
    assert.equal(bo.guard.strikes, 0, 'talking too much is not an attack');
    // Others are not held back by it.
    device('ann').match.send({ t: MSG.CHAT, c: ALL, x: 'quiet, bo' });
    match.run(CHAT.window);
    assert.equal(chatOn('host').length, 0, 'the lines have gone from the feed by now');
    device('bo').match.send({ t: MSG.CHAT, c: ALL, x: 'sorry' });
    match.run(0.3);
    assert.deepEqual(chatOn('host').map((line) => line.text), ['sorry']);
});

test('computer-flown players are not told what is said, and say nothing', () => {
    const game = createTestServer(['ann'], { start: { settings: { bots: 'fill' } } });
    const { server } = game;
    const told = [];
    for (const pilot of server.pilots.values()) {
        pilot.joined = true;
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { if (entry[0] === WORLD_EVENT.FEED && entry[1] === FEED_TYPE.CHAT) told.push(pilot.id); tell(...entry); };
    }
    assert.ok([...server.pilots.values()].filter((pilot) => pilot.bot).length >= 5);
    assert.equal(server.say(server.pilots.get('ann'), { channel: ALL, text: 'anybody there?', phrase: null }), true);
    assert.deepEqual(told, ['ann']);
});

test('a game mode without sides still has the open channel; its side channel reaches only the speaker', () => {
    const rules = {
        setup(server) { this.server = server; server.addZone('arena', 'cinder'); },
        update() {}, onShipDestroyed() {}, onRequest() {},
        describeState: () => ({ mode: 'arena', phase: 'playing', players: [] }),
    };
    const { server } = createTestServer(['ann', 'bo'], { rules });
    const told = [];
    for (const pilot of server.pilots.values()) {
        pilot.joined = true;
        pilot.tell = (...entry) => told.push([pilot.id, entry[2].text]);
    }
    server.say(server.pilots.get('ann'), { channel: TEAM, text: 'to my side', phrase: null });
    server.say(server.pilots.get('ann'), { channel: ALL, text: 'to all', phrase: null });
    assert.deepEqual(told, [['ann', 'to my side'], ['ann', 'to all'], ['bo', 'to all']]);
});

// ---- On a device ---------------------------------------------------------------------------------

const said = (from, channel, body) => ({ type: FEED_TYPE.CHAT, ...describeChat({ id: from, name: from }, DAWN, channel, { text: null, phrase: null, ...body }) });

test('a device checks a line the host passed on, and tidies its text again', () => {
    const good = describeChat({ id: 'ann', name: 'Ann' }, DAWN, TEAM, { text: 'hold the gate', phrase: null });
    assert.deepEqual(sanitizeFeedMessage(FEED_TYPE.CHAT, good), { type: FEED_TYPE.CHAT, from: { id: 'ann', name: 'Ann', faction: DAWN }, channel: TEAM, text: 'hold the gate', phrase: null });
    assert.equal(sanitizeFeedMessage(FEED_TYPE.CHAT, { ...good, text: 'a‮b\nc' }).text, 'a b c');
    assert.equal(Array.from(sanitizeFeedMessage(FEED_TYPE.CHAT, { ...good, text: 'x'.repeat(5000) }).text).length, CHAT.maxLength);
    assert.equal(sanitizeFeedMessage(FEED_TYPE.CHAT, { ...good, from: { ...good.from, name: 'N'.repeat(300) } }).from.name.length, 40);
    assert.equal(sanitizeFeedMessage(FEED_TYPE.CHAT, { ...good, from: { ...good.from, faction: null } }).from.faction, null, 'a match without sides');
    for (const bad of [
        { ...good, from: null }, { ...good, from: 'ann' }, { ...good, from: { ...good.from, id: '' } }, { ...good, from: { ...good.from, name: 7 } },
        { ...good, from: { ...good.from, faction: 'neutral' } }, { ...good, from: { ...good.from, faction: 'martians' } },
        { ...good, channel: 'umbra' }, { ...good, text: '  ' }, { ...good, text: null }, { ...good, text: null, phrase: 'nuke' }, { ...good, phrase: 'help' },
    ]) assert.equal(sanitizeFeedMessage(FEED_TYPE.CHAT, bad), null, JSON.stringify(bad));
});

test('a line that was said weighs more than a kill among others, and stays up ten seconds', () => {
    const line = readFor(said('ann', TEAM, { text: 'hello' }), 'bo');
    assert.equal(line.weight, FEED_WEIGHT.SAID);
    assert.ok(FEED_WEIGHT.SAID > FEED_WEIGHT.PILOT && FEED_WEIGHT.SAID < FEED_WEIGHT.OWN);
    assert.equal(line.you, null);
    assert.equal(readFor(said('ann', TEAM, { text: 'hello' }), 'ann').you, 'speaker');
    const feed = new MessageFeed({ onChange: () => {} });
    const kept = feed.post(line);
    assert.equal(kept.until - kept.at, MESSAGE_FEED.typeSeconds.chat);
    assert.equal(MESSAGE_FEED.typeSeconds.chat, 10);
    feed.update(9.9);
    assert.equal(feed.lines.length, 1);
    feed.update(0.2);
    assert.equal(feed.lines.length, 0);
});

test('a line reads: the channel, who said it, what - a ready phrase in the reader\'s own language', () => {
    const typed = readFor(said('Ann', TEAM, { text: 'hold the gate' }), 'bo');
    assert.equal(feedText(tEn, typed), 'TEAM Ann: hold the gate');
    assert.equal(feedText(tZh, typed), '阵营 Ann: hold the gate');
    assert.equal(feedText(tZh, typed, { compact: true }), '队 Ann: hold the gate', 'a phone keeps the channel, shorter');
    const phrase = readFor(said('Ann', ALL, { phrase: 'retreat' }), 'bo');
    assert.equal(feedText(tEn, phrase), 'ALL Ann: The planet is going, get out!');
    assert.equal(feedText(tZh, phrase), '全体 Ann: 行星要塌了，快撤！');
    const [tag, name, words] = feedSegments(tEn, typed);
    assert.deepEqual([tag.role, name.role, words.role], [FEED_ROLE.TAG, FEED_ROLE.NAME, FEED_ROLE.SAID]);
    assert.deepEqual([tag.tone, name.tone], [DAWN, DAWN], 'the side\'s channel in the side\'s colour');
    assert.equal(feedSegments(tEn, phrase)[0].tone, 'muted', 'the open channel in nobody\'s');
    assert.ok(feedSegments(tEn, readFor(said('TheLongestNameAnyoneEverTyped', ALL, { text: 'x' }), 'bo'))[1].text.length <= 15);
});

/** A chat end with a clock and a host of its own. */
function chatEnd({ accept = true } = {}) {
    const sent = [];
    const states = [];
    let time = 0;
    const chat = new MatchChat({ onChange: (state) => states.push(state), send: (channel, body) => { if (accept) sent.push({ channel, ...body }); return accept; }, now: () => time });
    return { chat, sent, states, wait: (seconds) => { time += seconds; }, last: () => states.at(-1) };
}

test('the player\'s end: a channel, a window that opens and closes, and what is said goes to the host', () => {
    const { chat, sent, last } = chatEnd();
    assert.equal(chat.channel, TEAM, 'the side\'s channel unless the player chooses the other');
    chat.open();
    assert.deepEqual(last(), { open: true, channel: TEAM, history: [], muted: [], notice: null });
    assert.deepEqual(chat.say({ text: '  on my   way ' }), { ok: true });
    chat.switchChannel();
    assert.equal(last().channel, ALL);
    chat.say({ phrase: 'thanks' });
    assert.deepEqual(sent, [{ channel: TEAM, text: 'on my way', phrase: null }, { channel: ALL, text: null, phrase: 'thanks' }]);
    chat.open(TEAM);
    assert.equal(last().channel, TEAM, 'opened on a channel');
    chat.setChannel('umbra');
    assert.equal(chat.channel, TEAM);
    chat.close();
    assert.equal(last().open, false);
    // Nothing to say is not sent, and is no news.
    assert.deepEqual(chat.say({ text: '   ' }), { ok: false, reason: CHAT_REFUSAL.EMPTY });
    assert.deepEqual(chat.say({ phrase: 'nuke' }), { ok: false, reason: CHAT_REFUSAL.EMPTY });
    assert.equal(sent.length, 2);
    assert.equal(last().notice, null);
});

test('the player\'s end does not send what the host would drop, and says how long to wait', () => {
    const { chat, sent, wait, last } = chatEnd();
    for (let line = 0; line < CHAT.burst; line++) assert.ok(chat.say({ text: `line ${line}` }).ok);
    wait(4);
    assert.deepEqual(chat.say({ text: 'one too many' }), { ok: false, reason: CHAT_REFUSAL.WAIT, seconds: 6 });
    assert.deepEqual(last().notice, { reason: CHAT_REFUSAL.WAIT, seconds: 6 });
    assert.equal(sent.length, CHAT.burst);
    wait(6.01);
    assert.ok(chat.say({ text: 'now' }).ok);
    assert.equal(last().notice, null, 'the notice goes once something is said');
    // With no host to hand it to, nothing counts as said.
    const offline = chatEnd({ accept: false });
    assert.deepEqual(offline.chat.say({ text: 'hello?' }), { ok: false, reason: CHAT_REFUSAL.OFFLINE });
    assert.equal(offline.chat.limiter.said.length, 0);
});

test('the last thirty lines are kept to read back, and a muted player is not heard at all', () => {
    const { chat, last } = chatEnd();
    for (let line = 1; line <= CHAT.history + 5; line++) assert.equal(chat.hear(readFor(said('ann', TEAM, { text: `line ${line}` }), 'me')), true);
    assert.equal(last().history.length, CHAT.history);
    assert.equal(last().history.at(-1).text, `line ${CHAT.history + 5}`);
    assert.equal(last().history[0].text, 'line 6');
    assert.equal(new Set(last().history.map((line) => line.id)).size, CHAT.history);
    chat.setMuted('ann', true);
    assert.deepEqual(last().muted, ['ann']);
    assert.equal(chat.hear(readFor(said('ann', ALL, { text: 'can you hear me' }), 'me')), false);
    assert.equal(last().history.at(-1).text, `line ${CHAT.history + 5}`, 'nothing added');
    assert.equal(chat.hear(readFor(said('bo', ALL, { text: 'i can' }), 'me')), true);
    chat.setMuted('ann', false);
    assert.equal(chat.hear(readFor(said('ann', ALL, { text: 'again' }), 'me')), true);
    // The match over: nothing of it is kept - but whom the player muted is.
    chat.setMuted('bo', true);
    chat.open(ALL);
    chat.reset();
    assert.deepEqual(last(), { open: false, channel: TEAM, history: [], muted: ['bo'], notice: null });
});

test('in a match, a muted player\'s lines reach neither the feed nor the history - on that device only', () => {
    const { device, say, chatOn } = fourPlayers();
    device('host').session.chat.setMuted('ann', true);
    say('ann', ALL, { text: 'hello all' });
    assert.equal(chatOn('host').length, 0);
    assert.equal(device('host').ui.chat.history.length, 0);
    assert.equal(chatOn('bo').length, 1);
    assert.deepEqual(device('bo').ui.chat.history.map((line) => line.text), ['hello all']);
    say('bo', ALL, { text: 'hello ann' });
    assert.deepEqual(device('host').ui.chat.history.map((line) => line.text), ['hello ann']);
});

test('Enter opens the window in a match - not while its story is told, and not outside one', () => {
    const { device, match } = fourPlayers();
    const { session, ui } = device('ann');
    session.handleAction('skip');
    assert.equal(ui.chat.open, true);
    session.chat.close();
    // The match's ending has the screen to itself: the window shuts, and stays shut.
    session.openChat();
    assert.equal(session.match.presenter.canChat(), true);
    session.match.presenter.canChat = () => false;
    match.step();
    assert.equal(ui.chat.open, false);
    session.handleAction('skip');
    assert.equal(ui.chat.open, false);
    delete session.match.presenter.canChat;
    // Leaving the match forgets what was said in it.
    session.chat.hear(readFor(said('bo', ALL, { text: 'bye' }), 'ann'));
    assert.equal(ui.chat.history.length, 1);
    session.dropMatch();
    assert.equal(ui.chat.history.length, 0);
    session.handleAction('skip');
    assert.equal(ui.chat.open, false, 'no match: the key skips a comms line, as ever');
});

test('before anybody is in the system the story is being told: nothing is typed over it', () => {
    const match = createTestMatch(['host', 'ann'], { start: { settings: { intro: 'play' } } });
    match.run(1);
    const [, ann] = match.devices;
    assert.ok(ann.ui.match.intro != null);
    ann.session.handleAction('skip');
    assert.equal(ann.ui.chat?.open ?? false, false);
});

// ---- In the headset ------------------------------------------------------------------------------

/** A pretend canvas that writes down the text drawn, and where (through translate). */
function recordingContext() {
    const texts = [];
    const state = { font: '10px sans-serif', globalAlpha: 1, x: 0, y: 0 };
    const stack = [];
    const measure = (text) => [...String(text)].length * 7;
    const methods = {
        measureText: (text) => ({ width: measure(text) }),
        save: () => stack.push({ ...state }),
        restore: () => Object.assign(state, stack.pop()),
        translate: (x, y) => { state.x += x; state.y += y; },
        fillText: (text, x) => texts.push({ text, left: state.x + x, right: state.x + x + measure(text), y: state.y }),
    };
    const ctx = new Proxy(state, {
        get: (target, name) => (name in methods ? methods[name] : name in target ? target[name] : () => {}),
        set: (target, name, value) => { target[name] = value; return true; },
    });
    return { ctx, texts };
}

const kept = (line, id) => ({ ...line, id, at: 0, until: 10 });

test('in the headset a long line runs on under itself, three rows at most, inside the column - and the next line stands under it', () => {
    const { ctx, texts } = recordingContext();
    const long = 'the planet is falling in get to the gate now and hold the station until the countdown ends everybody';
    const lines = [
        kept(readFor(said('Ann', TEAM, { text: long }), 'me'), 1),
        kept(readFor(said('Bo', ALL, { phrase: 'roger' }), 'me'), 2),
    ];
    drawMessageFeed(ctx, lines, tEn, 1);
    for (const drawn of texts) {
        assert.ok(drawn.right <= FEED_RIGHT + 0.01, `"${drawn.text}" ends at ${drawn.right}`);
        assert.ok(drawn.left >= FEED_RIGHT - FEED_MAX_WIDTH - 0.01, `"${drawn.text}" starts at ${drawn.left}`);
    }
    const rows = [...new Set(texts.map((drawn) => drawn.y))].sort((a, b) => a - b);
    assert.equal(rows.length, SAID_ROWS + 1, 'three rows of the long line, one of the short');
    const first = texts.filter((drawn) => drawn.y === rows[0]).map((drawn) => drawn.text);
    assert.deepEqual(first.slice(0, 2), ['T', 'Ann:'], 'channel and speaker lead the first row');
    const wrapped = texts.filter((drawn) => drawn.y < rows[SAID_ROWS] && !['T', 'Ann:'].includes(drawn.text)).map((drawn) => drawn.text);
    assert.ok(wrapped.at(-1).endsWith('…'), 'cut where the room ends');
    assert.ok(long.startsWith(wrapped.slice(0, -1).join(' ')), 'nothing lost or doubled between rows');
    assert.deepEqual(texts.filter((drawn) => drawn.y === rows[SAID_ROWS]).map((drawn) => drawn.text), ['A', 'Bo:', 'Roger']);
});

test('in the headset a short line takes one row, like a kill', () => {
    const { ctx, texts } = recordingContext();
    drawMessageFeed(ctx, [kept(readFor(said('Ann', TEAM, { text: '收到，马上到' }), 'me'), 1)], tZh, 1);
    assert.deepEqual(texts.map((drawn) => drawn.text), ['队', 'Ann:', '收到，马上到']);
    assert.equal(new Set(texts.map((drawn) => drawn.y)).size, 1);
});

test('in the headset a word that does not fit beside the speaker starts the next row whole', () => {
    const { ctx, texts } = recordingContext();
    drawMessageFeed(ctx, [kept(readFor(said('PirateKingOfTheRim', ALL, { text: 'congratulations everybody' }), 'me'), 1)], tEn, 1);
    const rows = [...new Set(texts.map((drawn) => drawn.y))].sort((a, b) => a - b);
    assert.deepEqual(texts.filter((drawn) => drawn.y === rows[0]).map((drawn) => drawn.text), ['A', 'PirateKingOfT…:']);
    assert.deepEqual(rows.slice(1).map((y) => texts.filter((drawn) => drawn.y === y).map((drawn) => drawn.text)), [['congratulations'], ['everybody']]);
    for (const drawn of texts) assert.ok(drawn.right <= FEED_RIGHT + 0.01 && drawn.left >= FEED_RIGHT - FEED_MAX_WIDTH - 0.01, drawn.text);
});
