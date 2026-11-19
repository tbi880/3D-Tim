import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SoundEngine } from '../../src/game/audio/SoundEngine.js';
import { STRAIN_NOISE, StrainNoises, hullStress } from '../../src/game/audio/hullStrain.js';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import { applyDamage, drainShip } from '../../src/game/core/systems/damage.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { createTestMatch } from './support/matchHarness.js';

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

test('the hull\'s noises: none without strain, the first at once, and more and more often as it comes apart', () => {
    assert.deepEqual(listen(0, 30, dice(1)), []);

    const noises = new StrainNoises(dice(2));
    let first = null;
    for (let step = 1; step <= 30 && first === null; step++) if (noises.update(1 / 30, 0.3).length > 0) first = step / 30;
    assert.ok(first !== null && first <= 0.5, 'the pull is heard as soon as it takes hold');

    const slack = listen(0.3, 60, dice(3));
    const taut = listen(1, 60, dice(3));
    assert.ok(slack.length >= 20 && slack.length <= 50, `${slack.length} in a minute at the start`);
    assert.ok(taut.length > slack.length * 3, `${taut.length} in a minute at the end`);
    for (const noise of [...slack, ...taut]) {
        assert.ok(Object.values(STRAIN_NOISE).includes(noise.kind));
        assert.ok(noise.strength > 0 && noise.strength <= 1);
    }
    // Both kinds are heard, and the hull is louder about it at the end.
    for (const kind of Object.values(STRAIN_NOISE)) assert.ok(taut.some((noise) => noise.kind === kind) && slack.some((noise) => noise.kind === kind));
    const mean = (list) => list.reduce((sum, noise) => sum + noise.strength, 0) / list.length;
    assert.ok(mean(taut) > mean(slack) * 2);
});

test('the hull falls silent when the pull lets go, and starts again at once when it comes back', () => {
    const noises = new StrainNoises(dice(4));
    let count = 0;
    for (let step = 0; step < 90; step++) count += noises.update(1 / 30, 0.8).length;
    assert.ok(count > 0);
    for (let step = 0; step < 300; step++) assert.deepEqual(noises.update(1 / 30, 0), []);
    let again = null;
    for (let step = 1; step <= 30 && again === null; step++) if (noises.update(1 / 30, 0.8).length > 0) again = step;
    assert.ok(again !== null && again <= 15);
});

// ---- The sounds themselves ---------------------------------------------------------------------

/** A stand-in for a browser's audio: every node is counted, and every setting keeps what it was last told. */
function fakeAudio() {
    const made = { oscillator: 0, source: 0 };
    const param = (value = 0) => ({
        value,
        target: null,
        setValueAtTime(to) { this.value = to; },
        exponentialRampToValueAtTime() {},
        setTargetAtTime(to) { this.target = to; },
    });
    const node = (extra = {}) => ({ connect(next) { return next; }, start() {}, stop() {}, ...extra });
    const context = {
        currentTime: 0,
        sampleRate: 8000,
        createOscillator: () => { made.oscillator += 1; return node({ type: 'sine', frequency: param(440) }); },
        createGain: () => node({ gain: param(1) }),
        createBiquadFilter: () => node({ type: 'lowpass', frequency: param(350), Q: param(1) }),
        createBufferSource: () => { made.source += 1; return node({ buffer: null, loop: false }); },
        createBuffer: (channels, length) => ({ getChannelData: () => new Float32Array(length) }),
        createConvolver: () => node({ buffer: null }),
    };
    return { context, made };
}

/** A sound engine with its voices built on the stand-in, as `unlock` builds them in a browser. */
function engineOn({ context }) {
    const engine = new SoundEngine({ assetBaseUrl: '' });
    engine.context = context;
    engine.master = context.createGain();
    engine.noiseBuffer = engine.createNoiseBuffer();
    engine.beamVoice = engine.createBeamVoice();
    engine.engineVoice = engine.createEngineVoice();
    engine.strainVoice = engine.createStrainVoice();
    return engine;
}

test('in a black hole\'s pull the pilot hears the hull rumble, moan and sing; out of it, or with the game stopped, nothing', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio);
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    world.spawnShip('kestrel', { position: [0, 0, 0] });
    const moans = [];
    const songs = [];
    engine.moan = (strength) => moans.push(strength);
    engine.sing = (strength) => songs.push(strength);
    const run = (seconds, active = true) => {
        for (let time = 0; time < seconds; time += 1 / 30) {
            audio.context.currentTime += 1 / 30;
            engine.update(world, active);
        }
    };

    run(5);
    assert.equal(engine.strainVoice.gain.gain.target, 0, 'an ordinary flight is quiet');
    assert.deepEqual([moans.length, songs.length], [0, 0]);

    Object.assign(world.tide, { falling: 0.2, strain: 0.11 });
    run(20);
    const early = engine.strainVoice.gain.gain.target;
    const pitch = engine.strainVoice.low.frequency.target;
    assert.ok(early > 0, 'the rumble comes up');
    assert.ok(moans.length > 0 && songs.length > 0, 'and the hull moans, and its plates sing, over it');
    assert.ok(moans.length > songs.length, 'mostly it moans');

    Object.assign(world.tide, { falling: 1, strain: 1 });
    const before = moans.length + songs.length;
    run(20);
    assert.ok(engine.strainVoice.gain.gain.target > early && engine.strainVoice.low.frequency.target > pitch, 'louder and higher as the ship comes apart');
    assert.ok(moans.length + songs.length - before > before * 2);

    // The menu is open, or the game is otherwise not being played: silence, and no noises saved up for later.
    const paused = moans.length + songs.length;
    run(10, false);
    assert.equal(engine.strainVoice.gain.gain.target, 0);
    assert.equal(moans.length + songs.length, paused);

    run(2);
    Object.assign(world.tide, { falling: 0, strain: 0 });
    run(1);
    assert.equal(engine.strainVoice.gain.gain.target, 0, 'and it stops when the pilot gets away');
    assert.equal(engine.strainVoice.bus.gain.target, 0, 'with whatever moan had begun');
    Object.assign(world.tide, { falling: 0.5, strain: 0.3 });
    run(1);
    assert.ok(engine.strainVoice.bus.gain.target > 0, 'and is heard again when the pull is back');
});

test('a moan is one long sliding note with a tremor, a singing plate is several notes out of tune; nothing in either is struck, and all of it is heard through the hull', () => {
    const audio = fakeAudio();
    const engine = engineOn(audio);
    const { made } = audio;
    // Whatever the hull says goes into the hull's own way of being heard, not straight out.
    const into = [];
    engine.strainVoice.bus.heard = true;
    const connect = audio.context.createGain;
    audio.context.createGain = () => {
        const gain = connect();
        const plain = gain.connect;
        gain.connect = (next) => { if (next?.heard) into.push('bus'); if (next === engine.master) into.push('master'); return plain(next); };
        return gain;
    };
    let before = { ...made };
    engine.moan(0.8);
    assert.deepEqual([made.oscillator - before.oscillator, made.source - before.source], [2, 0], 'no burst of noise: no blow');
    before = { ...made };
    engine.sing(0.8);
    assert.deepEqual([made.oscillator - before.oscillator, made.source - before.source], [5, 0]);
    assert.deepEqual(into, ['bus', 'bus']);
    // Too faint to hear is not made at all.
    before = { ...made };
    engine.moan(0);
    engine.sing(0);
    assert.deepEqual(made, before);
});
