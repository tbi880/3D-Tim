import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACTION } from '../../src/game/config/gameConfig.js';
import en from '../../src/game/i18n/en.js';
import { translate } from '../../src/game/i18n/index.js';
import zh from '../../src/game/i18n/zh.js';
import { PacketError } from '../../src/game/net/codec/binary.js';
import { CHAT_CHANNEL } from '../../src/game/net/match/chat.js';
import { VOICE, VOICE_REFUSAL, sanitizeVoiceEvent } from '../../src/game/net/match/voice.js';
import { MSG, WORLD_EVENT, parseClientMessage } from '../../src/game/net/protocol.js';
import { LINK_STATUS, PeerLink } from '../../src/game/net/transport/PeerLink.js';
import { VoiceRadio } from '../../src/game/net/voice/VoiceRadio.js';
import { MIC, MatchVoice, VOICE_NOTICE } from '../../src/game/state/MatchVoice.js';
import { voiceRows } from '../../src/game/ui/voiceText.js';
import { FEED_RIGHT, FEED_MAX_WIDTH, drawVoiceStrip } from '../../src/game/xr/vrMessageFeed.js';
import { TALK_HOLD_SECONDS, XRGamepadInput } from '../../src/game/xr/XRGamepadInput.js';
import { FakeWire } from './support/fakeWebRTC.js';
import { createTestMatch, createTestServer } from './support/matchHarness.js';

/**
 * Players talking aloud (net/match/voice.js). The sound goes from device to device on the
 * links they already have; the host says who is speaking to whom, a device sends its
 * microphone only where the host said and plays only whom the host named - and a pilot who
 * is down is not let on the air.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const { TEAM, ALL } = CHAT_CHANNEL;
const tZh = (key, params) => translate('zh', key, params);
const tEn = (key, params) => translate('en', key, params);
const parse = (message) => parseClientMessage(JSON.stringify(message));
const settle = async () => { for (let turn = 0; turn < 4; turn++) await Promise.resolve(); };

/** A device's microphone and loudspeaker, pretended: it writes down what it is told. */
function fakeRadio({ answer = MIC.LIVE } = {}) {
    return {
        answer,
        targets: null,
        audible: [],
        prepared: 0,
        released: 0,
        prepare() { this.prepared += 1; return Promise.resolve(this.answer); },
        setTargets(ids) { this.targets = ids ? [...ids] : null; },
        setAudible(ids) { this.audible = [...ids].sort(); },
        release() { this.released += 1; this.targets = null; this.audible = []; },
    };
}

// ---- The words that travel ----------------------------------------------------------------------

test('a device says it is speaking on a channel, or has stopped - nothing else', () => {
    assert.deepEqual(parse({ t: MSG.VOICE, c: TEAM }), { t: MSG.VOICE, channel: TEAM });
    assert.deepEqual(parse({ t: MSG.VOICE, c: ALL, to: ['bo'], from: 'ann' }), { t: MSG.VOICE, channel: ALL });
    assert.deepEqual(parse({ t: MSG.VOICE, c: null }), { t: MSG.VOICE, channel: null });
    for (const bad of [{ t: MSG.VOICE }, { t: MSG.VOICE, c: 'umbra' }, { t: MSG.VOICE, c: 1 }, { t: MSG.VOICE, c: [TEAM] }]) {
        assert.throws(() => parse(bad), PacketError, JSON.stringify(bad));
    }
});

test('a device checks the host\'s word about a speaker', () => {
    assert.deepEqual(sanitizeVoiceEvent('ann', TEAM, null), { id: 'ann', channel: TEAM, to: null, why: null });
    assert.deepEqual(sanitizeVoiceEvent('ann', ALL, { to: ['bo', 7, '', 'cy'] }), { id: 'ann', channel: ALL, to: ['bo', 'cy'], why: null });
    assert.deepEqual(sanitizeVoiceEvent('ann', null, { why: VOICE_REFUSAL.DOWN, to: ['bo'] }), { id: 'ann', channel: null, to: null, why: VOICE_REFUSAL.DOWN });
    assert.equal(sanitizeVoiceEvent('ann', null, { why: 'because' }).why, null);
    assert.equal(sanitizeVoiceEvent('ann', ALL, { to: Array.from({ length: 40 }, (_, n) => `p${n}`) }).to.length, VOICE.maxTargets);
    for (const [id, channel] of [['', TEAM], [7, TEAM], ['x'.repeat(65), TEAM], ['ann', 'umbra'], ['ann', 3]]) assert.equal(sanitizeVoiceEvent(id, channel, null), null);
});

test('everything the voice says on screen has its words, in both languages', () => {
    const keys = [
        'mp.voice.title', 'mp.voice.talk', 'mp.voice.keys', 'mp.voice.hint', 'mp.voice.onAir', 'mp.voice.asking', 'mp.voice.connecting',
        ...[...Object.values(VOICE_NOTICE), ...Object.values(VOICE_REFUSAL)].map((reason) => `mp.voice.notice.${reason}`),
        'mp.voice.switch.voice', 'mp.voice.switch.voiceAll', 'mp.voice.on', 'mp.voice.off',
        'mp.vr.voice', 'mp.vr.voice.all', 'mp.vr.voice.team', 'mp.vr.voice.off',
    ];
    for (const key of keys) {
        assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh ${key}`);
        assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en ${key}`);
    }
});

// ---- A whole match --------------------------------------------------------------------------------

/**
 * Four people - two of the Federation, one Umbra, one pirate - each device with a pretended
 * radio whose microphone was allowed before, and everything on the match's clock.
 */
function fourPlayers() {
    const match = createTestMatch(['host', 'ann', 'bo', 'pip']);
    match.run(0.5);
    const { server } = match;
    const { mode } = server;
    const sides = { host: DAWN, ann: DAWN, bo: UMBRA, pip: PIRATE };
    for (const [name, faction] of Object.entries(sides)) mode.contestants.get(name).faction = faction;
    const device = (name) => match.devices.find((each) => each.id === name);
    const radios = {};
    for (const each of match.devices) {
        const { voice } = each.session;
        voice.now = match.clock;
        // (The test sessions have the game's sound off, which silences the other players too.)
        each.session.updateSettings({ muted: false });
        radios[each.id] = fakeRadio();
        voice.setRadio(radios[each.id]);
        voice.mic = MIC.LIVE;
    }
    const press = (name, channel) => { device(name).session.handleAction(`talk:${channel}`); match.run(0.2); };
    const release = (name) => { device(name).session.handleAction('talk:stop'); match.run(0.2); };
    const voiceOf = (name) => device(name).ui.voice;
    /** Who each device plays. */
    const playing = () => Object.fromEntries(match.devices.map((each) => [each.id, radios[each.id].audible]));
    const shootDown = (name) => {
        const contestant = mode.contestants.get(name);
        contestant.alive = false;
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
    };
    return { match, server, mode, device, radios, press, release, voiceOf, playing, shootDown };
}

test('speaking to the side: the microphone goes to the side\'s devices and only they play it', () => {
    const { radios, press, release, voiceOf, playing } = fourPlayers();
    press('ann', TEAM);
    assert.equal(voiceOf('ann').onAir, TEAM);
    assert.deepEqual(radios.ann.targets, ['host'], 'the microphone is on the link to her comrade alone');
    assert.deepEqual(playing(), { host: ['ann'], ann: [], bo: [], pip: [] });
    assert.deepEqual(voiceOf('host').talkers, [{ id: 'ann', channel: TEAM }]);
    assert.deepEqual(voiceOf('bo').talkers, [], 'the other sides are not even told');
    release('ann');
    assert.equal(voiceOf('ann').onAir, null);
    assert.equal(radios.ann.targets, null);
    assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: [] });
    assert.deepEqual(voiceOf('host').talkers, []);
});

test('speaking to everybody: every other person\'s device plays it', () => {
    const { radios, press, release, playing } = fourPlayers();
    press('bo', ALL);
    assert.deepEqual([...radios.bo.targets].sort(), ['ann', 'host', 'pip']);
    assert.deepEqual(playing(), { host: ['bo'], ann: ['bo'], bo: [], pip: ['bo'] });
    // Two at once, on different channels.
    press('host', TEAM);
    assert.deepEqual(playing(), { host: ['bo'], ann: ['bo', 'host'], bo: [], pip: ['bo'] });
    release('bo');
    assert.deepEqual(playing(), { host: [], ann: ['host'], bo: [], pip: [] });
});

test('the microphone is not opened before the host has answered, nor to anybody it did not name', () => {
    const { match, device, radios, voiceOf } = fourPlayers();
    device('ann').session.handleAction(`talk:${TEAM}`);
    assert.equal(voiceOf('ann').pressing, TEAM);
    assert.equal(voiceOf('ann').onAir, null);
    assert.equal(radios.ann.targets, null, 'nothing leaves the device yet');
    match.run(0.2);
    assert.deepEqual(radios.ann.targets, ['host']);
    // A host's answer that comes after the key was let go opens nothing.
    device('ann').session.handleAction('talk:stop');
    device('ann').session.voice.heard({ id: 'ann', channel: TEAM, to: ['host', 'bo'], why: null }, 'ann');
    assert.equal(radios.ann.targets, null);
});

test('a device plays nobody the host has not named: a changed device cannot talk its way on to another side\'s channel', () => {
    const { match, device, playing, server } = fourPlayers();
    // Bo's device, changed: it says it speaks on the Federation's channel...
    const before = server.pilots.get('bo').guard.strikes;
    device('bo').match.send({ t: MSG.VOICE, c: DAWN });
    match.run(0.2);
    assert.equal(server.pilots.get('bo').guard.strikes, before + 1, 'not a channel: a malformed packet');
    assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: [] });
    // ...and on its own side's, which is all the host will hear of: the Federation's devices play nothing.
    device('bo').match.send({ t: MSG.VOICE, c: TEAM, to: ['host', 'ann'] });
    match.run(0.2);
    assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: [] });
    assert.equal(server.pilots.get('bo').talk.heard.size, 0);
});

test('a pilot who is down is not let on the air, and one shot down mid-sentence is cut off - until they are back in a ship', () => {
    const { match, mode, device, radios, press, voiceOf, playing, shootDown } = fourPlayers();
    press('ann', TEAM);
    assert.deepEqual(playing().host, ['ann']);
    shootDown('ann');
    match.run(0.2);
    assert.equal(voiceOf('ann').onAir, null);
    assert.equal(voiceOf('ann').pressing, null, 'the key has to be pressed again');
    assert.equal(radios.ann.targets, null, 'her microphone is off every link');
    assert.deepEqual(playing().host, [], 'and her comrade\'s device plays her no more');
    assert.deepEqual(voiceOf('ann').notice, { reason: VOICE_REFUSAL.DOWN });
    // Pressing while down: refused, on either channel.
    for (const channel of [TEAM, ALL]) {
        device('ann').session.handleAction('talk:stop');
        press('ann', channel);
        assert.equal(voiceOf('ann').onAir, null, channel);
        assert.equal(radios.ann.targets, null);
        assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: [] });
    }
    // Down, she still hears the others.
    press('host', TEAM);
    assert.deepEqual(playing().ann, ['host']);
    // Back in a ship, she is heard again.
    const contestant = mode.contestants.get('ann');
    mode.launch(contestant, mode.placeOf(mode.contestants.get('host')), { warpIn: false });
    match.run(0.3);
    device('ann').session.handleAction('talk:stop');
    press('ann', TEAM);
    assert.equal(voiceOf('ann').onAir, TEAM);
    assert.ok(playing().host.includes('ann'));
});

test('a speaker whose device falls silent is taken off the air after five seconds; one that keeps saying so stays on', () => {
    const { match, device, press, voiceOf, playing, server } = fourPlayers();
    press('ann', TEAM);
    match.run(VOICE.timeout * 2);
    assert.deepEqual(playing().host, ['ann'], 'the device reminds the host while the key is down');
    assert.equal(voiceOf('host').talkers.length, 1);
    // Her device stops talking to the host (it froze, say) with the key still down.
    device('ann').session.voice.send = () => true;
    match.run(VOICE.timeout - 1);
    assert.deepEqual(playing().host, ['ann']);
    match.run(1.5);
    assert.equal(server.pilots.get('ann').talk, null);
    assert.deepEqual(playing().host, []);
    assert.deepEqual(voiceOf('host').talkers, []);
});

test('a listener\'s device lets a speaker go by itself when the host says nothing more of them', () => {
    const { match, device, radios } = fourPlayers();
    const { voice } = device('host').session;
    voice.heard({ id: 'ann', channel: TEAM, to: null, why: null }, 'host');
    assert.deepEqual(radios.host.audible, ['ann']);
    match.run(VOICE.timeout + 0.5);
    assert.deepEqual(radios.host.audible, [], 'a "stopped" lost with a host does not leave the line open');
});

test('a pilot who changes sides while speaking is heard by the new side from the next reminder on', () => {
    const { match, mode, press, playing, radios } = fourPlayers();
    press('ann', TEAM);
    assert.deepEqual(playing(), { host: ['ann'], ann: [], bo: [], pip: [] });
    mode.contestants.get('ann').faction = PIRATE;
    match.run(VOICE.refresh + 0.3);
    assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: ['ann'] });
    assert.deepEqual(radios.ann.targets, ['pip']);
});

test('a player who leaves mid-sentence is off everybody\'s list at once', () => {
    const { match, server, press, playing, voiceOf } = fourPlayers();
    press('bo', ALL);
    assert.deepEqual(playing().host, ['bo']);
    server.removePlayer('bo');
    match.run(0.2);
    assert.deepEqual(playing(), { host: [], ann: [], bo: [], pip: [] });
    assert.deepEqual(voiceOf('ann').talkers, []);
});

test('muting a player silences what they say aloud too, at once - on that device only', () => {
    const { device, press, playing, voiceOf } = fourPlayers();
    press('ann', ALL);
    assert.deepEqual(playing(), { host: ['ann'], ann: [], bo: ['ann'], pip: ['ann'] });
    device('bo').session.chat.setMuted('ann', true);
    assert.deepEqual(playing(), { host: ['ann'], ann: [], bo: [], pip: ['ann'] });
    assert.equal(voiceRows(tEn, voiceOf('bo'), { muted: device('bo').ui.chat.muted }).length, 0, 'nor is she shown as speaking');
    device('bo').session.chat.setMuted('ann', false);
    assert.deepEqual(playing().bo, ['ann']);
});

test('the player\'s own switches: no open channel, no voice at all, the game\'s sound off', () => {
    const { device, press, release, playing, radios, voiceOf } = fourPlayers();
    press('bo', ALL);
    press('host', TEAM);
    assert.deepEqual(playing().ann, ['bo', 'host']);
    device('ann').session.updateSettings({ voiceAll: false });
    assert.deepEqual(playing().ann, ['host'], 'the side\'s channel is still heard');
    device('ann').session.updateSettings({ muted: true });
    assert.deepEqual(playing().ann, []);
    device('ann').session.updateSettings({ muted: false, voice: false });
    assert.deepEqual(playing().ann, []);
    assert.equal(voiceOf('ann').enabled, false);
    // Switched off, the key does nothing.
    release('host');
    press('ann', TEAM);
    assert.equal(voiceOf('ann').pressing, null);
    assert.equal(radios.ann.targets, null);
    assert.deepEqual(playing().host, ['bo'], 'her comrade hears Bo, still speaking - not her');
    device('ann').session.updateSettings({ voice: true, voiceAll: true });
    assert.deepEqual(playing().ann, ['bo']);
});

test('switching voice off while speaking takes the player off the air', () => {
    const { device, press, playing, radios, match } = fourPlayers();
    press('ann', TEAM);
    device('ann').session.updateSettings({ voice: false });
    assert.equal(radios.ann.targets, null);
    match.run(0.2);
    assert.deepEqual(playing().host, []);
});

test('the key is not a toy: a dozen starts in ten seconds, then the host says wait', () => {
    const { match, device, voiceOf, server } = fourPlayers();
    const { session } = device('ann');
    for (let start = 0; start < VOICE.starts.burst; start++) {
        session.handleAction(`talk:${TEAM}`);
        match.run(0.1);
        assert.equal(voiceOf('ann').onAir, TEAM, `start ${start + 1}`);
        session.handleAction('talk:stop');
        match.run(0.1);
    }
    session.handleAction(`talk:${TEAM}`);
    match.run(0.1);
    assert.equal(voiceOf('ann').onAir, null);
    assert.deepEqual(voiceOf('ann').notice, { reason: VOICE_REFUSAL.BUSY });
    assert.equal(server.pilots.get('ann').guard.strikes, 0);
    // Holding the key through its reminders is one start.
    match.run(VOICE.starts.window);
    session.handleAction('talk:stop');
    session.handleAction(`talk:${ALL}`);
    match.run(VOICE.refresh * 3);
    assert.equal(voiceOf('ann').onAir, ALL);
});

test('the key counts in flight only: not over the match\'s story, not in a menu, not outside a match', () => {
    const { match, device, radios, voiceOf } = fourPlayers();
    const { session } = device('ann');
    session.match.presenter.canChat = () => false;
    session.handleAction(`talk:${TEAM}`);
    match.run(0.2);
    assert.equal(voiceOf('ann').pressing, null);
    delete session.match.presenter.canChat;
    session.handleAction(`talk:${TEAM}`);
    match.run(0.2);
    assert.equal(voiceOf('ann').onAir, TEAM);
    session.togglePause();
    match.run(0.2);
    assert.equal(voiceOf('ann').onAir, null, 'a pause lets go of the key');
    assert.equal(radios.ann.targets, null);
    session.togglePause();
    // The match over: the microphone goes back to the browser.
    session.dropMatch();
    assert.equal(radios.ann.released, 1);
    assert.equal(voiceOf('ann').mic, MIC.IDLE);
    session.handleAction(`talk:${TEAM}`);
    assert.equal(voiceOf('ann').pressing, null);
});

test('computer-flown players are told of no speaker and are nobody\'s target', () => {
    const { server } = createTestServer(['ann', 'bo'], { start: { settings: { bots: 'fill' } } });
    const told = [];
    for (const pilot of server.pilots.values()) {
        if (!pilot.bot) pilot.joined = true;
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { if (entry[0] === WORLD_EVENT.VOICE) told.push([pilot.id, ...entry.slice(1)]); tell(...entry); };
    }
    // (Both in ships: the match has started.)
    assert.equal(server.talk(server.pilots.get('ann'), ALL), true);
    assert.deepEqual(told, [['bo', 'ann', ALL], ['ann', 'ann', ALL, { to: ['bo'] }]]);
});

test('a game mode with no say in it lets everybody talk', () => {
    const rules = {
        setup(server) { this.server = server; server.addZone('arena', 'cinder'); },
        update() {}, onShipDestroyed() {}, onRequest() {},
        describeState: () => ({ mode: 'arena', phase: 'playing', players: [] }),
    };
    const { server } = createTestServer(['ann', 'bo'], { rules });
    for (const pilot of server.pilots.values()) pilot.joined = true;
    assert.equal(server.talk(server.pilots.get('ann'), ALL), true);
    assert.deepEqual([...server.pilots.get('ann').talk.heard].map((pilot) => pilot.id), ['bo']);
    assert.equal(server.talk(server.pilots.get('ann'), TEAM), true, 'no sides: the side\'s channel reaches nobody, and is no offence');
    assert.equal(server.pilots.get('ann').talk.heard.size, 0);
});

// ---- The player's end, by itself ----------------------------------------------------------------

function voiceEnd({ radio = fakeRadio(), accept = true } = {}) {
    const sent = [];
    const states = [];
    let time = 0;
    const voice = new MatchVoice({ onChange: (state) => states.push(state), send: (channel) => { if (accept) sent.push(channel); return accept; }, now: () => time });
    voice.setRadio(radio);
    return { voice, radio, sent, states, wait: (seconds) => { time += seconds; voice.update(seconds); }, last: () => states.at(-1) };
}

test('the first press asks the browser for the microphone; allowed before, the player is speaking at once', async () => {
    const { voice, radio, sent, last } = voiceEnd();
    assert.equal(last().mic, MIC.IDLE);
    voice.press(TEAM);
    assert.equal(last().mic, MIC.ASKING);
    assert.deepEqual(sent, [], 'the host is not asked before there is a microphone');
    await settle();
    assert.equal(radio.prepared, 1);
    assert.equal(last().mic, MIC.LIVE);
    assert.deepEqual(sent, [TEAM]);
    voice.heard({ id: 'me', channel: TEAM, to: ['ann'], why: null }, 'me');
    assert.deepEqual(radio.targets, ['ann']);
    assert.equal(last().onAir, TEAM);
    voice.release();
    assert.deepEqual(sent, [TEAM, null]);
    assert.equal(radio.targets, null);
    // From then on the microphone is there.
    voice.press(ALL);
    assert.deepEqual(sent, [TEAM, null, ALL]);
    assert.equal(radio.prepared, 1);
});

test('a microphone the browser had to ask for takes the key press with it: the player presses again', async () => {
    const radio = fakeRadio();
    const end = voiceEnd({ radio });
    let answer;
    radio.prepare = () => new Promise((resolve) => { answer = resolve; });
    end.voice.press(TEAM);
    end.wait(3);
    answer(MIC.LIVE);
    await settle();
    assert.equal(end.last().mic, MIC.LIVE);
    assert.equal(end.last().pressing, null);
    assert.deepEqual(end.sent, []);
    end.voice.press(TEAM);
    assert.deepEqual(end.sent, [TEAM]);
});

test('a microphone that is refused, or is not there, says so - and nothing is asked of the host', async () => {
    for (const [answer, reason] of [[MIC.DENIED, VOICE_NOTICE.DENIED], [MIC.UNAVAILABLE, VOICE_NOTICE.UNAVAILABLE]]) {
        const { voice, sent, last, wait } = voiceEnd({ radio: fakeRadio({ answer }) });
        voice.press(TEAM);
        await settle();
        assert.equal(last().mic, answer);
        assert.equal(last().pressing, null);
        assert.deepEqual(last().notice, { reason });
        assert.deepEqual(sent, []);
        wait(5);
        assert.equal(last().notice, null, 'the notice goes after a few seconds');
    }
    // No radio at all (single player, a test): the key says there is none.
    const bare = voiceEnd({ radio: null });
    assert.equal(bare.last()?.mic ?? MIC.UNAVAILABLE, MIC.UNAVAILABLE);
    bare.voice.press(TEAM);
    assert.deepEqual(bare.last().notice, { reason: VOICE_NOTICE.UNAVAILABLE });
    // And with no host to tell, nothing is opened.
    const offline = voiceEnd({ accept: false });
    offline.voice.mic = MIC.LIVE;
    offline.voice.press(TEAM);
    assert.equal(offline.last().pressing, null);
    assert.deepEqual(offline.last().notice, { reason: VOICE_NOTICE.OFFLINE });
});

test('letting go while the browser is still asking leaves nothing open', async () => {
    const { voice, sent, last, radio } = voiceEnd();
    voice.press(ALL);
    voice.release();
    await settle();
    assert.equal(last().mic, MIC.LIVE);
    assert.equal(last().pressing, null);
    assert.deepEqual(sent, []);
    assert.equal(radio.targets, null);
});

test('who is speaking, as rows: the player first, then the others with their channel - in the reader\'s language', () => {
    const players = [{ id: 'ann', name: 'Ann', faction: DAWN }, { id: 'bo', name: 'BoTheVeryLongNamedPilot', faction: UMBRA }];
    const base = { enabled: true, hearAll: true, mic: MIC.LIVE, pressing: null, onAir: null, talkers: [], notice: null };
    const text = (t, voice, options) => voiceRows(t, voice, { players, side: DAWN, ...options }).map((row) => row.pieces.map((piece) => piece.text).join(' '));
    assert.deepEqual(text(tEn, base), []);
    assert.deepEqual(text(tEn, { ...base, pressing: TEAM, onAir: TEAM }), ['🎙 TEAM Speaking']);
    assert.deepEqual(text(tZh, { ...base, pressing: ALL, onAir: ALL }), ['🎙 全体 正在讲话']);
    assert.deepEqual(text(tZh, { ...base, pressing: TEAM, mic: MIC.ASKING }), ['🎙 请允许使用麦克风，然后再按一次']);
    assert.deepEqual(text(tZh, { ...base, notice: { reason: VOICE_REFUSAL.DOWN } }), ['🎙 阵亡时不能讲话，回到舰上后恢复']);
    const talking = { ...base, talkers: [{ id: 'ann', channel: TEAM }, { id: 'bo', channel: ALL }] };
    assert.deepEqual(text(tEn, talking), ['🔊 TEAM Ann', '🔊 ALL BoTheVeryLong…']);
    assert.deepEqual(text(tZh, talking, { compact: true }), ['🔊 队 Ann', '🔊 全 BoTheVeryLong…']);
    assert.deepEqual(text(tEn, { ...talking, hearAll: false }), ['🔊 TEAM Ann']);
    assert.deepEqual(text(tEn, talking, { muted: ['ann'] }), ['🔊 ALL BoTheVeryLong…']);
    assert.deepEqual(text(tEn, { ...talking, enabled: false }), []);
    const [row] = voiceRows(tEn, talking, { players, side: DAWN });
    assert.deepEqual(row.pieces.map((piece) => piece.tone), [DAWN, DAWN, DAWN]);
});

test('in the headset the speakers stand at the head of the feed\'s column, inside it, and say how much room they took', () => {
    const texts = [];
    const state = { font: '', x: 0, y: 0 };
    const stack = [];
    const methods = {
        measureText: (text) => ({ width: [...String(text)].length * 7 }),
        save: () => stack.push({ ...state }),
        restore: () => Object.assign(state, stack.pop()),
        translate: (x, y) => { state.x += x; state.y += y; },
        fillText: (text, x) => texts.push({ text, left: state.x + x, right: state.x + x + [...String(text)].length * 7, y: state.y }),
    };
    const ctx = new Proxy(state, { get: (target, name) => (name in methods ? methods[name] : name in target ? target[name] : () => {}), set: (target, name, value) => { target[name] = value; return true; } });
    const voice = { enabled: true, hearAll: true, mic: MIC.LIVE, pressing: TEAM, onAir: TEAM, talkers: [{ id: 'ann', channel: ALL }], notice: null };
    const height = drawVoiceStrip(ctx, voice, tEn, { players: [{ id: 'ann', name: 'Ann', faction: UMBRA }], side: DAWN });
    assert.ok(height > 30 && height < 50, `two rows: ${height}`);
    assert.deepEqual(texts.map((drawn) => drawn.text), ['●', 'T', 'Speaking', '◆', 'A', 'Ann']);
    for (const drawn of texts) assert.ok(drawn.right <= FEED_RIGHT + 0.01 && drawn.left >= FEED_RIGHT - FEED_MAX_WIDTH - 0.01, drawn.text);
    assert.equal(drawVoiceStrip(ctx, { ...voice, pressing: null, onAir: null, talkers: [] }, tEn), 0);
});

// ---- The microphone and the loudspeaker ---------------------------------------------------------

/** Links, a microphone and players, pretended. */
function radioSetUp(ids = ['ann', 'bo', 'cy']) {
    const links = new Map(ids.map((id) => [id, { id, mic: undefined, calls: 0, remoteVoice: { kind: 'audio', of: id }, setMicrophone(track) { this.mic = track; this.calls += 1; } }]));
    const track = { kind: 'audio', enabled: true, readyState: 'live', stopped: false, stop() { this.stopped = true; this.readyState = 'ended'; } };
    const asked = [];
    const mediaDevices = { getUserMedia: async (constraints) => { asked.push(constraints); return { getAudioTracks: () => [track], getTracks: () => [track] }; } };
    const players = [];
    const createPlayer = (remote) => { const player = { track: remote, on: false, closed: false, setOn(on) { this.on = on; }, close() { this.closed = true; } }; players.push(player); return player; };
    const radio = new VoiceRadio({ links: () => links, mediaDevices, createPlayer });
    const on = () => players.filter((player) => player.on && !player.closed).map((player) => player.track.of).sort();
    return { radio, links, track, asked, players, on };
}

test('the radio asks for a microphone with echo cancelling on, once, and keeps it shut until somebody is to hear', async () => {
    const { radio, track, asked, links } = radioSetUp();
    assert.equal(await radio.prepare(), MIC.LIVE);
    assert.equal(await radio.prepare(), MIC.LIVE);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    assert.equal(track.enabled, false, 'shut: nothing leaves the device');
    radio.sync();
    assert.ok([...links.values()].every((link) => !link.mic), 'and on no link');
});

test('speaking puts the microphone on the links to those who are to hear, and on no other', async () => {
    const { radio, track, links } = radioSetUp();
    await radio.prepare();
    radio.setTargets(['ann', 'cy', 'nobody']);
    assert.equal(track.enabled, true);
    assert.deepEqual([...links.values()].map((link) => link.mic ?? null), [track, null, track]);
    radio.setTargets(['ann']);
    assert.deepEqual([...links.values()].map((link) => link.mic ?? null), [track, null, null]);
    radio.setTargets(null);
    assert.equal(track.enabled, false);
    assert.deepEqual([...links.values()].map((link) => link.mic ?? null), [null, null, null]);
    // A link is only told when what it carries changes.
    const calls = links.get('ann').calls;
    radio.sync();
    radio.sync();
    assert.equal(links.get('ann').calls, calls);
    // Without a microphone there is nothing to put on a link.
    const bare = radioSetUp();
    bare.radio.setTargets(['ann']);
    assert.ok([...bare.links.values()].every((link) => !link.mic));
});

test('listening: a player for each device\'s line, silent but for those the player is to hear', () => {
    const { radio, links, players, on } = radioSetUp();
    radio.setAudible(['bo']);
    assert.equal(players.length, 3);
    assert.deepEqual(on(), ['bo']);
    radio.setAudible(['ann', 'cy']);
    assert.deepEqual(on(), ['ann', 'cy']);
    radio.setAudible([]);
    assert.deepEqual(on(), []);
    // A link that comes later is taken up at the next look; one that goes takes its player with it.
    links.set('dee', { remoteVoice: { kind: 'audio', of: 'dee' }, setMicrophone() {} });
    radio.setAudible(['dee', 'ann']);
    assert.deepEqual(on(), ['ann', 'dee']);
    links.delete('ann');
    radio.sync();
    assert.deepEqual(on(), ['dee']);
    assert.equal(players.find((player) => player.track.of === 'ann').closed, true);
    // A link with no line for sound (an old browser) is simply never played.
    links.set('old', { remoteVoice: null });
    radio.setAudible(['old', 'dee']);
    assert.deepEqual(on(), ['dee']);
});

test('the match over, the microphone goes back to the browser and nobody is played', async () => {
    const { radio, track, links, players } = radioSetUp();
    await radio.prepare();
    radio.setTargets(['ann']);
    radio.setAudible(['bo']);
    radio.release();
    assert.equal(track.stopped, true);
    assert.equal(links.get('ann').mic, null);
    assert.ok(players.every((player) => player.closed));
    // The next match asks for it again.
    track.readyState = 'live';
    track.stopped = false;
    assert.equal(await radio.prepare(), MIC.LIVE);
});

test('a microphone the player refuses, and a browser that has none', async () => {
    const refused = new VoiceRadio({ links: () => new Map(), mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } } });
    assert.equal(await refused.prepare(), MIC.DENIED);
    const broken = new VoiceRadio({ links: () => new Map(), mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error('gone'), { name: 'NotFoundError' }); } } });
    assert.equal(await broken.prepare(), MIC.UNAVAILABLE);
    assert.equal(await new VoiceRadio({ links: () => new Map(), mediaDevices: undefined }).prepare(), MIC.UNAVAILABLE);
    assert.equal(await new VoiceRadio({ links: () => new Map(), mediaDevices: {} }).prepare(), MIC.UNAVAILABLE);
});

// ---- The link's line for sound --------------------------------------------------------------------

function linkPair(wire = new FakeWire()) {
    const ends = {};
    const signal = (to) => (type, payload) => wire.queue.push(() => ends[to].handleSignal(type, payload));
    ends.caller = new PeerLink({ initiator: true, sendSignal: signal('answerer'), RTCPeerConnection: wire.RTCPeerConnection });
    ends.answerer = new PeerLink({ initiator: false, sendSignal: signal('caller'), RTCPeerConnection: wire.RTCPeerConnection });
    return { wire, ...ends };
}

test('every link has a line for sound from its first handshake, open both ways, with nothing on it', async () => {
    const { wire, caller, answerer } = linkPair();
    await wire.settle();
    assert.equal(caller.status, LINK_STATUS.OPEN);
    assert.equal(answerer.status, LINK_STATUS.OPEN);
    assert.equal(caller.voiceLine.direction, 'sendrecv');
    assert.equal(answerer.voiceLine.direction, 'sendrecv', 'the answering side takes the line up both ways before it answers');
    assert.equal(caller.remoteVoice.kind, 'audio');
    assert.equal(answerer.remoteVoice.kind, 'audio');
    assert.equal(caller.remoteVoice.source, null);
    assert.equal(answerer.remoteVoice.source, null);
});

test('a microphone goes on the line and comes off it without a new handshake - either way round', async () => {
    const { wire, caller, answerer } = linkPair();
    await wire.settle();
    const offers = wire.peers.map((peer) => [peer.localDescription.sdp, peer.remoteDescription.sdp]);
    const mine = { kind: 'audio', label: 'caller\'s microphone' };
    const theirs = { kind: 'audio', label: 'answerer\'s microphone' };
    caller.setMicrophone(mine);
    await settle();
    assert.equal(answerer.remoteVoice.source, mine);
    assert.equal(caller.remoteVoice.source, null);
    answerer.setMicrophone(theirs);
    await settle();
    assert.equal(caller.remoteVoice.source, theirs);
    caller.setMicrophone(null);
    await settle();
    assert.equal(answerer.remoteVoice.source, null);
    assert.deepEqual(wire.peers.map((peer) => [peer.localDescription.sdp, peer.remoteDescription.sdp]), offers, 'the same handshake as before');
    // A closed link takes no microphone.
    caller.close();
    const before = caller.voiceLine.sender.replaced.length;
    caller.setMicrophone(mine);
    assert.equal(caller.voiceLine.sender.replaced.length, before);
});

test('a browser that cannot give a link a line for sound still gets a link', async () => {
    const wire = new FakeWire();
    const Plain = class extends wire.RTCPeerConnection {};
    Plain.prototype.addTransceiver = undefined;
    Plain.prototype.getTransceivers = undefined;
    const ends = {};
    const signal = (to) => (type, payload) => wire.queue.push(() => ends[to].handleSignal(type, payload));
    ends.caller = new PeerLink({ initiator: true, sendSignal: signal('answerer'), RTCPeerConnection: Plain });
    ends.answerer = new PeerLink({ initiator: false, sendSignal: signal('caller'), RTCPeerConnection: Plain });
    await wire.settle();
    assert.equal(ends.caller.status, LINK_STATUS.OPEN);
    assert.equal(ends.answerer.status, LINK_STATUS.OPEN);
    assert.equal(ends.caller.voiceLine, null);
    assert.equal(ends.answerer.remoteVoice, null);
    ends.caller.setMicrophone({ kind: 'audio' });
});

// ---- The headset's key ----------------------------------------------------------------------------

function controllers() {
    const button = () => ({ pressed: false, value: 0 });
    const pad = () => ({ buttons: Array.from({ length: 6 }, button), axes: [0, 0, 0, 0] });
    const pads = { left: pad(), right: pad() };
    const flight = [];
    const state = { menuOpen: false, present: true };
    const input = new XRGamepadInput({
        input: { setXRControls() {} },
        onFlightAction: (action) => flight.push(action),
        onMenuAction: () => {},
        isMenuOpen: () => state.menuOpen,
        getInvertY: () => false,
    });
    const session = { get inputSources() { return state.present ? [{ handedness: 'left', gamepad: pads.left }, { handedness: 'right', gamepad: pads.right }] : []; } };
    const run = (seconds, dt = 1 / 60) => { for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += dt) input.update(session, dt); };
    const stick = (down) => { pads.left.buttons[3].pressed = down; };
    return { flight, state, run, stick };
}

test('the left stick, kept clicked, is the key to speak for as long as it is down; a quick click still re-centres the seat', () => {
    const pads = controllers();
    pads.stick(true);
    pads.run(0.1);
    assert.deepEqual(pads.flight, [], 'not yet one or the other');
    pads.stick(false);
    pads.run(0.05);
    assert.deepEqual(pads.flight, ['recenter']);
    pads.stick(true);
    pads.run(TALK_HOLD_SECONDS + 0.1);
    assert.deepEqual(pads.flight, ['recenter', 'talk']);
    pads.run(3);
    assert.deepEqual(pads.flight, ['recenter', 'talk'], 'once, however long it is held');
    pads.stick(false);
    pads.run(0.05);
    assert.deepEqual(pads.flight, ['recenter', 'talk', 'talkEnd'], 'and no re-centring after it');
});

test('a menu that opens does not cut a pilot off, and a controller that goes to sleep lets go of the key', () => {
    const pads = controllers();
    pads.stick(true);
    pads.run(TALK_HOLD_SECONDS + 0.1);
    pads.state.menuOpen = true;
    pads.run(1);
    assert.deepEqual(pads.flight, ['talk']);
    pads.state.present = false;
    pads.run(0.1);
    assert.deepEqual(pads.flight, ['talk', 'talkEnd']);
    pads.state.present = true;
    pads.stick(false);
    pads.run(0.1);
    assert.deepEqual(pads.flight, ['talk', 'talkEnd'], 'nothing more when it comes back');
});
