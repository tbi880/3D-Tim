import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SoundEngine } from '../../src/game/audio/SoundEngine.js';
import { STRAIN_NOISE, StrainNoises, hullStress } from '../../src/game/audio/hullStrain.js';
import { HULL_MODES, HULL_SAMPLE_RATE, HULL_SOUNDS, HullSound, HullSoundWorks } from '../../src/game/audio/metalStress.js';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import { applyDamage, drainShip } from '../../src/game/core/systems/damage.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { createTestMatch, plainHolds } from './support/matchHarness.js';

/**
 * A black hole's pull on a pilot's ship is not a hit (core/systems/damage.js `drainShip`):
 * nothing of being fired on is shown or heard for it. What is heard is the hull straining
 * (audio/hullStrain.js, audio/SoundEngine.js).
 */

const [INNERMOST] = STAR_SYSTEM.planets.map((planet) => planet.id);

/** The first planet starts to fall in `lead` seconds from now; the others not for a long time. */
function bringFallForward(match, lead) {
    const { clock } = match.server.mode;
    clock.schedule[0].startsAt = clock.time + lead;
    clock.schedule[0].goneAt = clock.schedule[0].startsAt + BATTLE_ROYALE.collapse.collapsing;
    clock.schedule.slice(1).forEach((entry, index) => { entry.startsAt = 50000 + index * 1000; entry.goneAt = entry.startsAt + 30; });
}

/** Puts every player of a test match at a planet, engines stopped. */
function gather(match, planet) {
    const { mode } = match.server;
    // (Nobody with the shield against the pull that a pilot dealt into the pirates starts with.)
    plainHolds(mode);
    for (const contestant of mode.contestants.values()) {
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        mode.launch(contestant, mode.places.get(planet), { warpIn: false }).throttle = 0;
    }
}

test('the black hole\'s drain is no hit: the ship loses what it loses and nothing is announced as striking it', () => {
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], local: false });
    const hits = [];
    world.events.on(GAME_EVENTS.HIT, (hit) => hits.push(hit));

    // Through the shield and on into the hull, a little at a time as the collapse takes it.
    const whole = ship.shield + ship.hull;
    for (let step = 0; step < 400 && ship.shield + ship.hull > whole * 0.3; step++) {
        world.time += 0.05;
        drainShip(world, ship, whole * 0.01);
    }
    assert.ok(ship.shield === 0 && ship.hull < ship.maxHull, 'it took the shield and went on into the hull');
    assert.equal(ship.lastDamagedAt, world.time, 'the ship knows it is being hurt');
    assert.deepEqual(hits, [], 'but nothing hit it');

    // A shot still does.
    const gunner = world.spawnShip('raider', { position: [0, 0, -400] });
    applyDamage(world, ship, 5, { source: gunner, point: ship.position.clone() });
    assert.equal(hits.length, 1);
});

test('devices at a planet that is falling in see their ships drained, and are told of no hits', () => {
    const match = createTestMatch(['host', 'ann']);
    gather(match, INNERMOST);
    match.run(0.5);
    const hits = match.devices.map((device) => {
        const seen = [];
        device.world.events.on(GAME_EVENTS.HIT, (hit) => seen.push(hit));
        return seen;
    });
    bringFallForward(match, 0.2);
    for (let step = 0; step < 16; step++) match.run(0.5);

    for (const [index, device] of match.devices.entries()) {
        const own = device.world.player;
        assert.ok(own.alive && own.shield < own.maxShield, `${device.id} is losing its shield to the pull`);
        assert.deepEqual(hits[index], [], `${device.id} is shown nothing striking anybody`);
        assert.ok(hullStress(device.world) > 0, `${device.id} hears its hull`);
    }
});

test('a hull strains from the moment the pull has it, harder as the planet goes - but not behind a gravity shield, not dead, not elsewhere', () => {
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0] });
    assert.equal(world.player, ship);
    assert.equal(hullStress(world), 0, 'nothing is pulling');

    Object.assign(world.tide, { falling: 0.001, strain: 0 });
    const first = hullStress(world);
    assert.ok(first >= 0.2 && first < 0.5, 'heard at once: the drain is at full rate from the first second');
    Object.assign(world.tide, { falling: 0.6, strain: 0.33 });
    const later = hullStress(world);
    Object.assign(world.tide, { falling: 1, strain: 1 });
    assert.ok(first < later && later < hullStress(world));
    assert.equal(hullStress(world), 1);

    ship.tideProof = true;
    assert.equal(hullStress(world), 0, 'a gravity shield keeps the pull off, and its sound');
    ship.tideProof = false;
    ship.alive = false;
    assert.equal(hullStress(world), 0);
    ship.alive = true;
    Object.assign(world.tide, { falling: 0, strain: 0 });
    assert.equal(hullStress(world), 0);
});

test('on a device, a pilot whose gravity shield is on hears nothing of the pull', () => {
    const match = createTestMatch(['host', 'ann']);
    gather(match, INNERMOST);
    match.server.mode.contestants.get('host').inventory.counts[EQUIPMENT.GRAVITY_SHIELD] = 1;
    match.run(0.5);
    bringFallForward(match, 0.2);
    for (let step = 0; step < 8; step++) match.run(0.5);
    const [host, ann] = match.devices;
    assert.ok(ann.world.tide.falling > 0);
    assert.ok(hullStress(ann.world) > 0);
    if (host.world.player.tideProof) assert.equal(hullStress(host.world), 0);
    else assert.fail('the shield should have come on by itself');
});

/** `seconds` of the hull's noises under a steady strain, called thirty times a second. */
function listen(stress, seconds, random) {
    const noises = new StrainNoises(random);
    const heard = [];
    for (let time = 0; time < seconds; time += 1 / 30) heard.push(...noises.update(1 / 30, stress));
    return heard;
}

/** Always the same "chance", so two runs can be compared. */
function dice(seed) {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
    };
}

test('the hull\'s groans: none without strain, the first at once, and more and more often as it comes apart', () => {
    assert.deepEqual(listen(0, 30, dice(1)), []);

    const noises = new StrainNoises(dice(2));
    let first = null;
    for (let step = 1; step <= 30 && first === null; step++) if (noises.update(1 / 30, 0.3).length > 0) first = step / 30;
    assert.ok(first !== null && first <= 0.5, 'the pull is heard as soon as it takes hold');

    const slack = listen(0.3, 120, dice(3));
    const taut = listen(1, 120, dice(3));
    assert.ok(slack.length >= 25 && slack.length <= 50, `${slack.length} in two minutes at the start`);
    assert.ok(taut.length > slack.length * 1.5, `${taut.length} in two minutes at the end`);
    // A groan lasts five or six seconds: at the end they lie one on top of another, but not a dozen deep.
    assert.ok(taut.length <= 120);
    for (const noise of [...slack, ...taut]) {
        assert.equal(noise.kind, STRAIN_NOISE.GROAN);
        assert.ok(noise.strength > 0 && noise.strength <= 1);
    }
    const mean = (list) => list.reduce((sum, noise) => sum + noise.strength, 0) / list.length;
    assert.ok(mean(taut) > mean(slack) * 2, 'and the hull is louder about it at the end');
});

test('the hull falls silent when the pull lets go, and starts again at once when it comes back', () => {
    const noises = new StrainNoises(dice(4));
    let count = 0;
    for (let step = 0; step < 300; step++) count += noises.update(1 / 30, 0.8).length;
    assert.ok(count > 0);
    for (let step = 0; step < 300; step++) assert.deepEqual(noises.update(1 / 30, 0), []);
    let again = null;
    for (let step = 1; step <= 30 && again === null; step++) if (noises.update(1 / 30, 0.8).length > 0) again = step;
    assert.ok(again !== null && again <= 15);
});

// ---- The sounds themselves (audio/metalStress.js) ----------------------------------------------

/** How strongly `pitch` (Hz) sounds in `samples`: its power in half-second pieces (two hertz wide), averaged. */
function strengthAt(samples, pitch, sampleRate = HULL_SAMPLE_RATE) {
    const piece = Math.floor(sampleRate / 2);
    let power = 0;
    let pieces = 0;
    for (let from = 0; from + piece <= samples.length; from += piece) {
        let re = 0;
        let im = 0;
        for (let i = 0; i < piece; i++) {
            const angle = (2 * Math.PI * pitch * i) / sampleRate;
            const shaped = samples[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / piece));
            re += shaped * Math.cos(angle);
            im += shaped * Math.sin(angle);
        }
        power += re * re + im * im;
        pieces += 1;
    }
    return Math.sqrt(power / pieces);
}
const loudness = (samples, from = 0, to = samples.length) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / (to - from));
};
const second = (seconds) => Math.floor(seconds * HULL_SAMPLE_RATE);

test('a groan is the hull\'s own notes sounding, not a tune: it swells, labours unevenly, and rings out to nothing', () => {
    const groan = new HullSound({ kind: 'groan', seconds: 6, seed: 5 }).finishNow();
    assert.equal(groan.length, second(6));
    assert.ok(groan.every(Number.isFinite));
    let peak = 0;
    for (const value of groan) peak = Math.max(peak, Math.abs(value));
    assert.ok(peak > 0.8 && peak <= 0.9001, 'as loud as it can be without clipping');

    // The notes of the hull stand far out of what lies between them: that is what makes it metal.
    for (const [pitch, between] of [[124.6, 140], [227.8, 252], [782.3, 715], [782.3, 900]]) {
        assert.ok(strengthAt(groan, pitch) > strengthAt(groan, between) * 4, `${pitch} Hz rings; ${between} Hz does not`);
    }
    // Low and dark: next to nothing of it is up where a blow or a squeal would be.
    assert.ok(strengthAt(groan, 124.6) > strengthAt(groan, 1564) * 3);

    // Its shape: from nothing, up within a second, uneven while the force is on, then dying away for more than a second.
    assert.ok(loudness(groan, 0, second(0.1)) < loudness(groan, second(1), second(3)) * 0.2);
    const body = [];
    for (let at = 0.75; at < 3.25; at += 0.25) body.push(loudness(groan, second(at), second(at + 0.25)));
    assert.ok(Math.max(...body) > Math.min(...body) * 1.3, 'now more, now less');
    assert.ok(Math.min(...body) > loudness(groan, second(1), second(3)) * 0.3, 'but never gone while the force is on');
    const ringing = loudness(groan, second(4.2), second(4.6));
    assert.ok(ringing > 0 && ringing < loudness(groan, second(1), second(3)) * 0.5, 'the force has let go: what is left is ringing');
    assert.ok(loudness(groan, second(5.8), second(6)) < ringing * 0.2, 'and that dies away');
    assert.ok(Math.abs(groan.at(-1)) < 0.01, 'to nothing: no click when it stops');
});

test('the steady strain goes round without a seam, and no two sounds are alike - but each is the same every time', () => {
    const texture = new HullSound({ kind: 'texture', seconds: 3, seed: 7 }).finishNow();
    let step = 0;
    for (let i = 1; i < texture.length; i++) step += Math.abs(texture[i] - texture[i - 1]);
    step /= texture.length;
    assert.ok(Math.abs(texture[0] - texture.at(-1)) < step * 4, 'its end runs into its beginning');
    // As loud at the start of the round as in the middle: it is already sounding when it comes round.
    assert.ok(loudness(texture, 0, second(0.5)) > loudness(texture, second(1), second(2)) * 0.5);

    const again = new HullSound({ kind: 'texture', seconds: 3, seed: 7 }).finishNow();
    assert.deepEqual(again, texture);
    const other = new HullSound({ kind: 'texture', seconds: 3, seed: 8 }).finishNow();
    assert.notDeepEqual(other, texture);
});

test('a device makes the sounds a little at a time, and ends with the same sounds as making them at once', () => {
    let clock = 0;
    // Every look at the clock costs a millisecond: each call to `work(2)` gets about two pieces done.
    const works = new HullSoundWorks(() => (clock += 1));
    let calls = 0;
    while (!works.work(2)) {
        calls += 1;
        assert.ok(calls < 5000);
    }
    assert.ok(calls > 20, 'not all in one frame');
    assert.equal(works.done, true);
    assert.equal(works.groans.length, HULL_SOUNDS.filter((sound) => sound.kind === 'groan').length);
    assert.ok(works.groans.length >= 3, 'enough of them not to hear the same one over and over');
    const [first] = HULL_SOUNDS.filter((sound) => sound.kind === 'groan');
    assert.deepEqual(works.groans[0], new HullSound(first).finishNow());
    assert.equal(works.texture.length, second(HULL_SOUNDS.find((sound) => sound.kind === 'texture').seconds));
    // Light enough for a phone: the notes of every sound, at a rate that leaves nothing out.
    assert.ok(HULL_SAMPLE_RATE >= 4 * Math.max(...HULL_MODES.map(([pitch]) => pitch)));
    assert.ok(HULL_SOUNDS.reduce((sum, sound) => sum + sound.seconds, 0) * HULL_SAMPLE_RATE * HULL_MODES.length < 15e6);
});

// ---- Playing them ---------------------------------------------------------------------------------

/** A stand-in for a browser's audio: every node is counted, and every setting keeps what it was last told. */
function fakeAudio() {
    const made = { oscillator: 0, source: 0 };
    const param = (value = 0) => ({
        value,
        target: null,
        setValueAtTime(to) { this.value = to; },
        linearRampToValueAtTime(to) { this.ramp = to; },
        exponentialRampToValueAtTime() {},
        setTargetAtTime(to) { this.target = to; },
    });
    const node = (extra = {}) => ({ connect(next) { this.into = next; return next; }, start(when, from = 0) { this.started = true; this.startedAt = from; }, stop() {}, ...extra });
    const context = {
        currentTime: 0,
        sampleRate: 8000,
        createOscillator: () => { made.oscillator += 1; return node({ type: 'sine', frequency: param(440) }); },
        createGain: () => node({ gain: param(1) }),
        createBiquadFilter: () => node({ type: 'lowpass', frequency: param(350), Q: param(1) }),
        createBufferSource: () => { made.source += 1; const source = node({ buffer: null, loop: false, playbackRate: param(1) }); made.last = source; return source; },
        createBuffer: (channels, length, sampleRate) => { const data = new Float32Array(length); return { length, sampleRate, duration: length / sampleRate, getChannelData: () => data }; },
        createConvolver: () => node({ buffer: null }),
        decodeAudioData(data, resolve, reject) { if (data.bad) reject(new Error('not a sound')); else resolve(recordingOf(data.level ?? 0.25)); },
    };
    return { context, made };
}

/** A recording as a browser hands it over once decoded: seven seconds, steadily as loud as `level` (root mean square). */
function recordingOf(level, seconds = 7, sampleRate = 8000) {
    const data = new Float32Array(seconds * sampleRate);
    for (let i = 0; i < data.length; i++) data[i] = i % 2 ? level : -level;
    return { length: data.length, sampleRate, duration: seconds, numberOfChannels: 1, getChannelData: () => data };
}

/** A sound engine with its voices built on the stand-in, as `unlock` builds them in a browser - the hull's sounds already made. */
function engineOn({ context }, { made = true } = {}) {
    const engine = new SoundEngine({ assetBaseUrl: '' });
    engine.context = context;
    engine.master = context.createGain();
    engine.noiseBuffer = engine.createNoiseBuffer();
    engine.beamVoice = engine.createBeamVoice();
    engine.engineVoice = engine.createEngineVoice();
    engine.strainVoice = engine.createStrainVoice();
    if (made) engine.installHullSounds({ texture: new Float32Array(800), groans: [new Float32Array(1600), new Float32Array(2400), new Float32Array(3200)] });
    return engine;
}

test('in a black hole\'s pull the pilot hears the hull strain and groan; out of it, or with the game stopped, nothing', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio);
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    world.spawnShip('kestrel', { position: [0, 0, 0] });
    const groans = [];
    engine.groan = (strength) => groans.push(strength);
    const run = (seconds, active = true) => {
        for (let time = 0; time < seconds; time += 1 / 30) {
            audio.context.currentTime += 1 / 30;
            engine.update(world, active);
        }
    };
    const { gain, bus, loop } = engine.strainVoice;
    assert.ok(loop.loop && loop.started && loop.into === gain, 'the steady strain goes round and round, ready');

    run(5);
    assert.equal(gain.gain.target, 0, 'an ordinary flight is quiet');
    assert.equal(groans.length, 0);

    Object.assign(world.tide, { falling: 0.2, strain: 0.11 });
    run(90);
    const early = gain.gain.target;
    const pitch = loop.playbackRate.target;
    assert.ok(early > 0, 'the strain comes up');
    assert.ok(groans.length > 0, 'and the hull groans over it');

    Object.assign(world.tide, { falling: 1, strain: 1 });
    const before = groans.length;
    run(90);
    assert.ok(gain.gain.target > early && loop.playbackRate.target > pitch, 'louder and higher as the ship comes apart');
    assert.ok(groans.length - before > before * 1.25, 'and groaning more often');

    // The menu is open, or the game is otherwise not being played: silence, and no groans saved up for later.
    const paused = groans.length;
    run(10, false);
    assert.equal(gain.gain.target, 0);
    assert.equal(groans.length, paused);

    run(2);
    Object.assign(world.tide, { falling: 0, strain: 0 });
    run(1);
    assert.equal(gain.gain.target, 0, 'and it stops when the pilot gets away');
    assert.equal(bus.gain.target, 0, 'with whatever groan had begun');
    Object.assign(world.tide, { falling: 0.5, strain: 0.3 });
    run(1);
    assert.ok(bus.gain.target > 0, 'and is heard again when the pull is back');
});

test('a groan is one of the made sounds played into the hull - never the same twice running, lower or higher, bending as it goes', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio);
    const { made } = audio;
    const { bus, groans } = engine.strainVoice;
    const before = { ...made };
    const played = [];
    for (let count = 0; count < 12; count++) {
        engine.groan(0.8);
        const source = made.last;
        assert.ok(groans.includes(source.buffer) && source.started);
        assert.equal(source.into.into, bus, 'heard through the hull, not straight out');
        assert.ok(source.playbackRate.value > 0.8 && source.playbackRate.value < 1.2);
        assert.ok(source.playbackRate.ramp !== source.playbackRate.value, 'it bends');
        played.push(groans.indexOf(source.buffer));
    }
    assert.deepEqual([made.oscillator - before.oscillator, made.source - before.source], [0, 12], 'nothing is synthesised on the spot: a groan costs one source');
    assert.ok(played.every((index, at) => at === 0 || index !== played[at - 1]));
    assert.ok(new Set(played).size === groans.length, 'all of them get their turn');
    // A louder groan for a harder pull; one too faint to hear is not played at all.
    engine.groan(0.2);
    const faint = made.last.into.gain.value;
    engine.groan(1);
    assert.ok(made.last.into.gain.value > faint);
    const count = made.source;
    engine.groan(0);
    assert.equal(made.source, count);
});

test('until the sounds are made there is nothing to play - and they are made between frames, a little each', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio, { made: false });
    let clock = 0;
    engine.hullWorks = new HullSoundWorks(() => (clock += 1));
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    world.spawnShip('kestrel', { position: [0, 0, 0] });
    Object.assign(world.tide, { falling: 1, strain: 1 });
    const sources = audio.made.source;
    engine.groan(1);
    assert.equal(audio.made.source, sources, 'no groan yet, and no error');

    let frames = 0;
    while (engine.hullWorks && frames < 5000) {
        audio.context.currentTime += 1 / 60;
        engine.update(world, true);
        frames += 1;
    }
    assert.ok(frames > 20 && frames < 5000, `made over ${frames} frames`);
    assert.ok(engine.strainVoice.loop?.started && engine.strainVoice.groans.length >= 3);
    assert.equal(engine.strainVoice.groans[0].sampleRate, HULL_SAMPLE_RATE);
});

// ---- The recording Tim chose --------------------------------------------------------------------

test('with the recording, a groan of the hull is the recording - as loud as a made one however loud it was recorded - and nothing made plays under it', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio);
    const { made } = audio;
    const { direct, gain, bus } = engine.strainVoice;
    const recording = recordingOf(0.25);
    engine.installHullRecording(recording);

    const levels = [];
    const joins = [];
    for (let count = 0; count < 60; count++) {
        const before = made.source;
        let from = null;
        engine.groan(1);
        const source = made.last;
        assert.equal(made.source, before + 1, 'one source a groan');
        assert.equal(source.buffer, recording);
        assert.equal(source.into.into, direct, 'heard as it is: not through the made hull');
        assert.ok(source.playbackRate.value >= 0.9 && source.playbackRate.value <= 1.1);
        levels.push(source.into.gain.value);
        from = source.startedAt;
        joins.push(from);
    }
    // Mostly all of it; now and then joined part of the way in, coming up from nothing.
    const whole = joins.filter((from) => from === 0).length;
    assert.ok(whole > 25 && whole < 60, `${whole} of 60 from the start`);
    assert.ok(joins.every((from) => from >= 0 && from <= recording.duration / 2));
    assert.ok(levels.some((level) => level < 0.001), 'a groan joined part of the way in fades up');

    // The same loudness whatever the recording's own: one made twice as loud is played half as hard.
    const loudOf = (level) => { engine.installHullRecording(recordingOf(level)); return engine.strainVoice.recordingGain * level; };
    assert.ok(Math.abs(loudOf(0.5) - loudOf(0.05)) < 1e-6);
    engine.installHullRecording(recordingOf(0));
    assert.ok(Number.isFinite(engine.strainVoice.recordingGain), 'a silent file does not blow anything up');

    // In the pull: the recording is the whole of the sound.
    engine.installHullRecording(recording);
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    world.spawnShip('kestrel', { position: [0, 0, 0] });
    Object.assign(world.tide, { falling: 1, strain: 1 });
    for (let frame = 0; frame < 60; frame++) { audio.context.currentTime += 1 / 30; engine.update(world, true); }
    assert.equal(gain.gain.target, 0, 'no made strain under the recording');
    assert.ok(direct.gain.target > 0 && bus.gain.target > 0);
    Object.assign(world.tide, { falling: 0, strain: 0 });
    for (let frame = 0; frame < 30; frame++) { audio.context.currentTime += 1 / 30; engine.update(world, true); }
    assert.equal(direct.gain.target, 0, 'and it is not left to finish once the pilot is away');
});

test('the recording is fetched from the assets; where it cannot be had, the hull\'s sounds are made instead', async () => {
    const asked = [];
    const fileOf = (response) => (url) => { asked.push(url); return Promise.resolve(response); };

    const there = engineOn(fakeAudio(), { made: false });
    there.assetBaseUrl = 'https://assets.example/';
    await there.loadHullRecording(fileOf({ ok: true, arrayBuffer: async () => ({ level: 0.3 }) }));
    assert.deepEqual(asked, ['https://assets.example/game/sound/metal-stress.mp3']);
    assert.ok(there.strainVoice.recording, 'the recording is in use');
    assert.equal(there.hullWorks, null, 'and nothing is made');

    for (const failure of [
        fileOf({ ok: false, status: 404 }),
        fileOf({ ok: true, arrayBuffer: async () => ({ bad: true }) }),
        () => Promise.reject(new Error('offline')),
    ]) {
        const without = engineOn(fakeAudio(), { made: false });
        await without.loadHullRecording(failure);
        assert.equal(without.strainVoice.recording, null);
        assert.ok(without.hullWorks, 'the made sounds are on their way instead');
    }
});

