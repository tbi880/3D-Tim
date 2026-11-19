import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import en from '../../src/game/i18n/en.js';
import zh from '../../src/game/i18n/zh.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { PLANET_STATUS } from '../../src/game/modes/battleRoyale/collapse.js';
import { CHAT_CHANNEL } from '../../src/game/net/match/chat.js';
import { FEED_TYPE } from '../../src/game/net/match/feed.js';
import { VOICE_REFUSAL } from '../../src/game/net/match/voice.js';
import { MSG } from '../../src/game/net/protocol.js';
import { CHAT_REFUSAL, MatchChat } from '../../src/game/state/MatchChat.js';
import { MIC } from '../../src/game/state/MatchVoice.js';
import { createTestMatch } from './support/matchHarness.js';

/**
 * Nothing gets out of a black hole - no signal, no light. A pilot flying at a planet the hole
 * has swallowed can send nothing to the others, written or spoken (BattleRoyaleMode `cutOff`):
 * the host drops it, and their own device tells them so at once. What the others send still
 * reaches them.
 */

const { TEAM, ALL } = CHAT_CHANNEL;
const [INNERMOST, SECOND] = STAR_SYSTEM.planets.map((planet) => planet.id);

/** A device's microphone and loudspeaker, pretended (as in voice.test.js). */
function fakeRadio() {
    return {
        targets: null,
        audible: [],
        prepare() { return Promise.resolve(MIC.LIVE); },
        setTargets(ids) { this.targets = ids ? [...ids] : null; },
        setAudible(ids) { this.audible = [...ids].sort(); },
        release() { this.targets = null; this.audible = []; },
    };
}

/**
 * Ann and the host of the Federation, Bo of the Umbra: Ann at the innermost planet - with
 * gravity shields enough to outlast everything here - the other two at the next one. The
 * innermost planet starts to fall at once.
 */
function annAtTheHole() {
    const match = createTestMatch(['host', 'ann', 'bo']);
    match.run(0.5);
    const { server } = match;
    const { mode } = server;
    const place = (name, planet) => {
        const contestant = mode.contestants.get(name);
        contestant.faction = name === 'bo' ? FACTION.UMBRA : FACTION.DAWN;
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
    };
    place('ann', INNERMOST);
    place('host', SECOND);
    place('bo', SECOND);
    mode.contestants.get('ann').inventory.counts[EQUIPMENT.GRAVITY_SHIELD] = 9;
    const { clock } = mode;
    clock.schedule[0].startsAt = clock.time + 0.2;
    clock.schedule[0].goneAt = clock.schedule[0].startsAt + BATTLE_ROYALE.collapse.collapsing;
    clock.schedule.slice(1).forEach((entry, index) => { entry.startsAt = 50000 + index * 1000; entry.goneAt = entry.startsAt + 30; });

    const device = (name) => match.devices.find((each) => each.id === name);
    const radios = {};
    for (const each of match.devices) {
        each.session.chat.now = match.clock;
        each.session.voice.now = match.clock;
        each.session.updateSettings({ muted: false });
        radios[each.id] = fakeRadio();
        each.session.voice.setRadio(radios[each.id]);
        each.session.voice.mic = MIC.LIVE;
    }
    const say = (name, channel, said) => {
        device(name).session.chat.setChannel(channel);
        const result = device(name).session.chat.say(said);
        match.run(0.2);
        return result;
    };
    const heard = (text) => match.devices
        .filter((each) => (each.ui.feed ?? []).some((line) => line.type === FEED_TYPE.CHAT && (line.text === text || line.phrase === text)))
        .map((each) => each.id);
    const press = (name, channel) => { device(name).session.handleAction(`talk:${channel}`); match.run(0.2); };
    const release = (name) => { device(name).session.handleAction('talk:stop'); match.run(0.2); };
    const playing = () => Object.fromEntries(match.devices.map((each) => [each.id, radios[each.id].audible]));
    const statusOf = () => mode.places.get(INNERMOST).status;
    /** Runs the match until the innermost planet is swallowed. */
    const swallow = () => {
        match.run(BATTLE_ROYALE.collapse.collapsing + 1, 1 / 20);
        assert.equal(statusOf(), PLANET_STATUS.SWALLOWED);
    };
    return { match, server, mode, device, radios, say, heard, press, release, playing, statusOf, swallow };
}

test('while the planet is only falling, a pilot there is still heard', () => {
    const { match, say, heard, statusOf, press, release, playing } = annAtTheHole();
    match.run(3);
    assert.equal(statusOf(), PLANET_STATUS.COLLAPSING);
    assert.deepEqual(say('ann', TEAM, { text: 'the planet is going' }), { ok: true });
    assert.deepEqual(heard('the planet is going'), ['host', 'ann']);
    assert.deepEqual(say('ann', ALL, { text: 'everybody: it is going' }), { ok: true });
    assert.deepEqual(heard('everybody: it is going'), ['host', 'ann', 'bo']);
    press('ann', TEAM);
    assert.deepEqual(playing().host, ['ann']);
    release('ann');
});

test('from a swallowed planet nothing written gets out: the pilot is told so, and nobody reads it', () => {
    const { device, server, say, heard, swallow } = annAtTheHole();
    swallow();
    assert.ok(server.pilots.get('ann').ship.alive, 'her gravity shield keeps her ship whole - and still nothing gets out');
    for (const channel of [TEAM, ALL]) {
        assert.deepEqual(say('ann', channel, { text: `mayday on ${channel}` }), { ok: false, reason: CHAT_REFUSAL.CUT_OFF });
        assert.deepEqual(heard(`mayday on ${channel}`), [], 'not even on her own feed: it was never sent');
    }
    assert.deepEqual(say('ann', TEAM, { phrase: 'help' }), { ok: false, reason: CHAT_REFUSAL.CUT_OFF });
    assert.deepEqual(device('ann').ui.chat.notice, { reason: CHAT_REFUSAL.CUT_OFF }, 'the window says why');
    // It did not count against how much she may say.
    assert.equal(device('ann').session.chat.limiter.waitAt(device('ann').session.chat.now()), 0);
});

test('the host decides it, not the device: a changed device at a swallowed planet is not passed on either', () => {
    const { match, device, heard, swallow } = annAtTheHole();
    swallow();
    device('ann').match.send({ t: MSG.CHAT, c: ALL, x: 'can anybody hear me' });
    match.run(0.3);
    assert.deepEqual(heard('can anybody hear me'), []);
});

test('what the others send still falls in: the pilot at the swallowed planet reads and hears them', () => {
    const { say, heard, swallow, press, playing } = annAtTheHole();
    swallow();
    assert.deepEqual(say('host', TEAM, { text: 'ann, get out of there' }), { ok: true });
    assert.deepEqual(heard('ann, get out of there'), ['host', 'ann']);
    assert.deepEqual(say('bo', ALL, { text: 'one less of you' }), { ok: true });
    assert.deepEqual(heard('one less of you'), ['host', 'ann', 'bo']);
    press('bo', ALL);
    assert.deepEqual(playing().ann, ['bo']);
});

test('nor is anything spoken heard: the key is refused, and a pilot speaking as the planet goes is cut off mid-sentence', () => {
    const { match, device, radios, press, release, playing, swallow, statusOf } = annAtTheHole();
    match.run(BATTLE_ROYALE.collapse.collapsing - 2, 1 / 20);
    assert.equal(statusOf(), PLANET_STATUS.COLLAPSING);
    press('ann', ALL);
    assert.deepEqual(playing().host, ['ann'], 'heard while the planet is still there');
    assert.deepEqual(playing().bo, ['ann']);
    // She keeps the key down as the planet goes.
    match.run(4, 1 / 20);
    assert.equal(statusOf(), PLANET_STATUS.SWALLOWED);
    assert.deepEqual(playing().host, [], 'cut off');
    assert.deepEqual(playing().bo, []);
    assert.equal(device('ann').ui.voice.onAir, null);
    assert.equal(radios.ann.targets, null, 'her microphone is off every link');
    assert.deepEqual(device('ann').ui.voice.notice, { reason: VOICE_REFUSAL.CUT_OFF });
    // Pressing again: refused, on either channel.
    for (const channel of [TEAM, ALL]) {
        release('ann');
        press('ann', channel);
        assert.equal(device('ann').ui.voice.onAir, null, channel);
        assert.deepEqual(playing(), { host: [], ann: [], bo: [] });
    }
    swallow();
});

test('out of the hole she is heard again: jumped away, or down and in a clone bay', () => {
    const { match, mode, say, heard, swallow, press, playing, release } = annAtTheHole();
    swallow();
    assert.equal(say('ann', TEAM, { text: 'lost' }).ok, false);
    // Her gravity shield lets her jump: at the next planet she is in the world again.
    const ann = mode.contestants.get('ann');
    ann.pilot.zone.world.removeShip(ann.pilot.ship);
    mode.launch(ann, mode.places.get(SECOND), { warpIn: false });
    match.run(0.5);
    assert.deepEqual(say('ann', ALL, { text: 'i am out' }), { ok: true });
    assert.deepEqual(heard('i am out'), ['host', 'ann', 'bo']);
    press('ann', TEAM);
    assert.deepEqual(playing().host, ['ann']);
    release('ann');

    // Back in, and this time the hole takes her ship: a pilot who is down is somewhere else, and writes.
    ann.pilot.zone.world.removeShip(ann.pilot.ship);
    mode.launch(ann, mode.places.get(INNERMOST), { warpIn: false });
    match.run(0.5);
    assert.equal(say('ann', TEAM, { text: 'in again' }).ok, false);
    ann.alive = false;
    ann.pilot.zone.world.removeShip(ann.pilot.ship);
    match.run(0.5);
    assert.deepEqual(say('ann', TEAM, { text: 'i am down' }), { ok: true });
    assert.deepEqual(heard('i am down'), ['host', 'ann']);
});

test('the pilots elsewhere are not cut off by a planet that is gone', () => {
    const { say, heard, swallow } = annAtTheHole();
    swallow();
    assert.deepEqual(say('bo', ALL, { text: 'the first planet is gone' }), { ok: true });
    assert.deepEqual(heard('the first planet is gone'), ['host', 'ann', 'bo']);
});

test('the player\'s end asks before it sends, and says why in both languages', () => {
    let cut = true;
    const sent = [];
    const states = [];
    const chat = new MatchChat({ onChange: (state) => states.push(state), send: (channel, body) => { sent.push(body); return true; }, cutOff: () => cut, now: () => 0 });
    chat.open();
    assert.deepEqual(chat.say({ text: 'anybody' }), { ok: false, reason: CHAT_REFUSAL.CUT_OFF });
    assert.equal(sent.length, 0);
    assert.deepEqual(states.at(-1).notice, { reason: CHAT_REFUSAL.CUT_OFF });
    assert.ok(states.at(-1).open, 'the window stays open with what was typed');
    cut = false;
    assert.deepEqual(chat.say({ text: 'anybody' }), { ok: true });
    assert.equal(sent.length, 1);
    assert.equal(states.at(-1).notice, null);
    for (const key of [`mp.chat.${CHAT_REFUSAL.CUT_OFF}`, `mp.voice.notice.${VOICE_REFUSAL.CUT_OFF}`]) {
        assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh ${key}`);
        assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en ${key}`);
    }
});
