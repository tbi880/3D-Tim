import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TIDE_ALERTS, TIDE_STRESS } from '../../src/game/config/tidalStress.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import en from '../../src/game/i18n/en.js';
import zh from '../../src/game/i18n/zh.js';
import { SoundEngine } from '../../src/game/audio/SoundEngine.js';
import { CANOPY, CHIP_SPOTS, CRACK_IMPACTS, GLASS, buildCracks, canopyPoint, crackGrowthAt } from '../../src/game/scene/effects/canopyCracks.js';
import { TidalDamage } from '../../src/game/state/TidalDamage.js';

/**
 * What a pilot sees and hears of a black hole's pull breaking their ship (state/TidalDamage.js):
 * the canopy cracks a stage at a time, each stage opened by a blow; lesser debris knocks and
 * chips; the instruments fail at the last. None of it without the pull, and cracked glass stays
 * cracked until the hull is mended or the pilot has a new ship.
 */

const STEP = 1 / 30;

/** A pilot's ship with no shield, its damage tracker, and every strike that was thrown or landed. */
function pilot(random = () => 0.5) {
    const world = new World({ seed: 1 });
    world.setSector('cinder');
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann' });
    ship.shield = 0;
    const tidal = new TidalDamage(world.events, random);
    const thrown = [];
    const landed = [];
    world.events.on(GAME_EVENTS.TIDE_INCOMING, ({ strike }) => thrown.push(strike));
    world.events.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => landed.push(strike));
    const run = (seconds) => {
        for (let time = 0; time < seconds; time += STEP) tidal.update(world, STEP);
    };
    const set = (hull, pull) => {
        ship.hull = ship.maxHull * hull;
        ship.tidePull = pull;
    };
    return { world, ship, tidal, thrown, landed, run, set };
}

const blows = (strikes) => strikes.filter((strike) => strike.stage > 0);

test('away from a black hole a damaged ship has a whole canopy, clear instruments and nothing striking it', () => {
    const { tidal, landed, thrown, run, set } = pilot();
    set(0.1, 0);
    run(30);
    assert.equal(tidal.stage, 0);
    assert.equal(tidal.cracks, 0);
    assert.equal(tidal.growth, 0);
    assert.equal(tidal.dread, 0);
    assert.ok(!tidal.failed);
    assert.equal(thrown.length + landed.length, 0);
});

test('in the pull each mark of the hull gauge (75%, 50%, 25%) opens with a blow on the canopy, and the cracks run out from it', () => {
    const { tidal, thrown, landed, run, set } = pilot();
    set(0.9, 1);
    run(2);
    assert.equal(tidal.stage, 0, 'above three quarters of the hull the glass holds');
    assert.equal(blows(thrown).length, 0);

    set(0.74, 1);
    run(STEP);
    assert.equal(tidal.stage, 1);
    assert.equal(tidal.cracks, 0, 'the glass is whole until the blow lands');
    assert.equal(blows(thrown).length, 1, 'the blow is seen coming');
    assert.deepEqual(blows(thrown)[0].spot, CRACK_IMPACTS[0]);
    run(1);
    assert.equal(blows(landed).length, 1);
    assert.equal(tidal.cracks, 1);
    assert.ok(tidal.growth > 0 && tidal.growth < crackGrowthAt(1), 'the cracks are still running');
    run(3);
    assert.equal(tidal.growth, crackGrowthAt(1), 'and stop where the first stage ends');
    assert.equal(blows(thrown).length, 1, 'one blow for one stage');

    set(0.49, 1);
    run(4);
    assert.equal(tidal.stage, 2);
    assert.equal(tidal.cracks, 2);
    assert.deepEqual(blows(landed).map((strike) => strike.stage), [1, 2]);
    assert.equal(tidal.growth, crackGrowthAt(2));
    assert.ok(!tidal.failed);

    set(0.2, 1);
    run(4);
    assert.equal(tidal.stage, 3);
    assert.ok(tidal.failed, 'under a quarter of the hull the instruments fail');
    assert.equal(tidal.cracks, 3);
    assert.equal(tidal.growth, 1, 'the cracks are at their worst');
    assert.deepEqual(blows(landed).map((strike) => strike.spot), CRACK_IMPACTS.slice());
});

test('a hull that falls through two marks at once still cracks a stage at a time', () => {
    const { tidal, landed, run, set } = pilot();
    set(0.2, 1);
    run(0.3);
    assert.equal(tidal.stage, 3);
    assert.equal(tidal.cracks, 0);
    run(6);
    assert.deepEqual(blows(landed).map((strike) => strike.stage), [1, 2, 3]);
    assert.equal(tidal.cracks, 3);
    assert.equal(tidal.growth, 1);
});

test('lesser debris strikes the oftener the harder the pull, and not at all while the planet has barely begun to fall', () => {
    const count = (pull) => {
        const { landed, run, set } = pilot();
        set(1, pull);
        run(60);
        return landed.filter((strike) => strike.stage === 0).length;
    };
    assert.equal(count(0.1), 0);
    const [light, hard] = [count(0.3), count(1)];
    assert.ok(light >= 3, `a few in a minute of a light pull (${light})`);
    assert.ok(hard > light * 3, `many more in the worst of it (${hard} against ${light})`);
});

test('debris that strikes the canopy leaves a chip, each in its own place; elsewhere it only knocks', () => {
    let turn = 0;
    // By turns: a strike on the glass, a strike elsewhere.
    const { tidal, landed, run, set } = pilot(() => ((turn++ % 4) < 2 ? 0.1 : 0.9));
    set(1, 1);
    run(40);
    const onGlass = landed.filter((strike) => strike.glass);
    const elsewhere = landed.filter((strike) => !strike.glass);
    assert.ok(onGlass.length >= 3 && elsewhere.length >= 3);
    assert.equal(tidal.chips, Math.min(CHIP_SPOTS.length, onGlass.length));
    onGlass.forEach((strike, index) => {
        assert.equal(strike.chip, index);
        assert.deepEqual(strike.spot, CHIP_SPOTS[index]);
    });
    assert.ok(elsewhere.every((strike) => strike.chip === -1 && strike.spot === null));
    assert.ok(landed.every((strike) => strike.strength > 0 && strike.strength <= 1));
    assert.equal(tidal.cracks, 0, 'chips are not cracks: the hull is whole');

    run(400);
    assert.equal(tidal.chips, CHIP_SPOTS.length, 'the canopy has room for so many chips and no more');
});

test('out of the pull the instruments clear at once, but cracked glass stays cracked until the hull is mended', () => {
    const { ship, tidal, thrown, run, set } = pilot();
    set(0.2, 1);
    run(8);
    assert.equal(tidal.cracks, 3);
    assert.ok(tidal.dread > 0.5);

    // Jumped away (or behind a gravity shield): no pull.
    set(0.2, 0);
    const before = thrown.length;
    run(3);
    assert.equal(tidal.stage, 0);
    assert.ok(!tidal.failed);
    assert.ok(tidal.dread < 0.01, 'the picture clears');
    assert.equal(tidal.cracks, 3, 'the cracks are still there');
    assert.equal(tidal.growth, 1);
    assert.equal(thrown.length, before, 'and nothing more is thrown at the ship');

    // The hull is mended past the second mark: only the first stage's cracks are left.
    ship.hull = ship.maxHull * 0.6;
    run(1);
    assert.equal(tidal.cracks, 1);
    assert.equal(tidal.growth, crackGrowthAt(1));
    ship.hull = ship.maxHull;
    run(1);
    assert.equal(tidal.cracks, 0);
    assert.equal(tidal.growth, 0);
});

test('a hull mended while the pull lasts keeps its cracks: glass does not heal in the storm', () => {
    const { ship, tidal, run, set } = pilot();
    set(0.4, 1);
    run(6);
    assert.equal(tidal.cracks, 2);
    ship.hull = ship.maxHull * 0.9;
    run(2);
    assert.equal(tidal.stage, 0, 'the instruments follow the gauge');
    assert.equal(tidal.cracks, 2);
});

test('a new ship has a whole canopy; a dead one is struck no more', () => {
    const { world, ship, tidal, thrown, run, set } = pilot(() => 0.1);
    set(0.2, 1);
    run(8);
    assert.equal(tidal.cracks, 3);
    assert.ok(tidal.chips > 0);

    ship.alive = false;
    const before = thrown.length;
    run(5);
    assert.equal(tidal.stage, 0);
    assert.equal(tidal.incoming.length, 0);
    assert.equal(thrown.length, before);
    assert.ok(tidal.dread < 0.01);

    const next = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann' });
    assert.equal(world.player, next);
    run(STEP);
    assert.equal(tidal.cracks, 0);
    assert.equal(tidal.chips, 0);
    assert.equal(tidal.growth, 0);
});

test('a ship still arriving out of warp is not yet in the pull', () => {
    const { ship, tidal, thrown, run, set } = pilot();
    set(0.2, 1);
    ship.warpTimer = 60;
    assert.ok(ship.arriving);
    run(5);
    assert.equal(tidal.stage, 0);
    assert.equal(thrown.length, 0);
});

test('the picture darkens only under half the hull, and more the less hull is left', () => {
    const dreadAt = (hull, pull = 1) => {
        const { tidal, run, set } = pilot();
        set(hull, pull);
        run(6);
        return tidal.dread;
    };
    assert.equal(dreadAt(0.8), 0);
    assert.equal(dreadAt(0.5), 0);
    assert.ok(dreadAt(0.25) > 0.45 && dreadAt(0.25) < 0.55);
    assert.ok(dreadAt(0.02) > 0.9);
    assert.equal(dreadAt(0.1, 0), 0, 'never without the pull');
});

// ---- The cracks themselves ------------------------------------------------------------------------

test('the cracks are the same every time, and every piece lies in the glass', () => {
    const cracks = buildCracks();
    assert.deepEqual(buildCracks(), cracks);
    assert.ok(cracks.lines.length > 300 && cracks.lines.length < 4000, `a few hundred pieces, light enough for a phone (${cracks.lines.length})`);
    for (const line of cracks.lines) {
        for (const [az, el] of [[line.ax, line.ay], [line.bx, line.by]]) {
            assert.ok(Math.abs(az) <= GLASS.az + 1e-9 && el >= GLASS.elLow - 1e-9 && el <= GLASS.elHigh + 1e-9);
        }
        assert.ok(line.birth >= 0 && line.birth <= 1);
        assert.ok(line.wa > 0 && line.wb > 0);
    }
});

test('each stage of the cracks begins where its blow lands and adds to the one before', () => {
    const { lines, frost } = buildCracks();
    const cracks = lines.filter((line) => line.chip < 0);
    const stages = CRACK_IMPACTS.length;
    const shownAt = (growth) => cracks.filter((line) => line.birth <= growth);
    let before = 0;
    for (let stage = 1; stage <= stages; stage++) {
        const shown = shownAt(crackGrowthAt(stage));
        assert.ok(shown.length > before * 1.3, `stage ${stage} shows more than the last (${shown.length} after ${before})`);
        before = shown.length;
        // The first pieces of the stage start at its blow.
        const [cx, cy] = CRACK_IMPACTS[stage - 1];
        const first = cracks.filter((line) => line.birth > crackGrowthAt(stage - 1) && line.birth <= crackGrowthAt(stage - 1) + 0.01);
        assert.ok(first.length >= 9);
        assert.ok(first.some((line) => Math.hypot(line.ax - cx, line.ay - cy) < 1e-9));
        assert.ok(frost.some((patch) => patch.chip < 0 && patch.x === cx && patch.y === cy && Math.abs(patch.birth - crackGrowthAt(stage - 1)) < 1e-9));
    }
    assert.equal(before, cracks.length, 'by the end every crack is there');
    assert.equal(shownAt(0).length, 0, 'and a whole canopy has none');

    // At the worst the cracks reach across the glass; after the first blow they are a star round it.
    const reach = (shown, [cx, cy]) => Math.max(...shown.map((line) => Math.hypot(line.bx - cx, line.by - cy)));
    assert.ok(reach(shownAt(crackGrowthAt(1)), CRACK_IMPACTS[0]) < 30);
    const spanAz = (shown) => Math.max(...shown.map((line) => line.bx)) - Math.min(...shown.map((line) => line.bx));
    assert.ok(spanAz(shownAt(1)) > 120, 'from one side of the canopy to the other');
});

test('every chip is a small star of its own, at its own spot', () => {
    const { lines, frost } = buildCracks();
    CHIP_SPOTS.forEach(([cx, cy], chip) => {
        const own = lines.filter((line) => line.chip === chip);
        assert.ok(own.length >= 5);
        assert.ok(own.every((line) => Math.hypot(line.bx - cx, line.by - cy) < 6), 'small');
        assert.ok(frost.some((patch) => patch.chip === chip && patch.x === cx && patch.y === cy));
    });
    // The blows and the chips keep clear of the reticle (dead ahead), and of each other.
    const spots = [...CRACK_IMPACTS, ...CHIP_SPOTS];
    for (const [az, el] of spots) assert.ok(Math.hypot(az, el) > 9, `[${az}, ${el}] is not on the reticle`);
    for (let i = 0; i < spots.length; i++) {
        for (let j = i + 1; j < spots.length; j++) assert.ok(Math.hypot(spots[i][0] - spots[j][0], spots[i][1] - spots[j][1]) > 6);
    }
});

test('the canopy the cracks lie on is outside the cabin and before the pilot', () => {
    const point = { x: 0, y: 0, z: 0 };
    for (const [az, el] of [...CRACK_IMPACTS, ...CHIP_SPOTS, [0, 0], [-GLASS.az, 0], [GLASS.az, 30], [0, GLASS.elHigh]]) {
        canopyPoint(az, el, point);
        // On the dome...
        const onDome = ((point.x - CANOPY.centre[0]) / CANOPY.radii[0]) ** 2 + ((point.y - CANOPY.centre[1]) / CANOPY.radii[1]) ** 2 + ((point.z - CANOPY.centre[2]) / CANOPY.radii[2]) ** 2;
        assert.ok(Math.abs(onDome - 1) < 1e-9);
        // ...along the line of sight, well clear of the pilot's face.
        const distance = Math.hypot(point.x, point.y, point.z);
        assert.ok(distance > 1.2, `${az}, ${el}: ${distance}`);
        assert.ok(Math.abs(Math.asin(point.y / distance) * 180 / Math.PI - el) < 1e-6);
        if (Math.abs(az) < 80) assert.ok(point.z < 0);
    }
});

// ---- What the pilot is told and hears ---------------------------------------------------------------

test('each stage has its warning, in both languages', () => {
    assert.equal(TIDE_ALERTS.length, TIDE_STRESS.stages.length);
    for (const key of TIDE_ALERTS) {
        assert.ok(typeof en[key] === 'string' && en[key].length > 0, key);
        assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, key);
    }
});

/** A stand-in for a browser's audio (as in hullStrain.test.js), counting what is played into the cabin and into the world. */
function fakeAudio() {
    const param = (value = 0) => ({
        value,
        target: null,
        setValueAtTime(to) { this.value = to; },
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
        setTargetAtTime(to) { this.target = to; },
    });
    const played = [];
    const node = (extra = {}) => ({ connect(next) { this.into = next; return next; }, start() { played.push(this); }, stop() {}, ...extra });
    const context = {
        currentTime: 0,
        sampleRate: 8000,
        state: 'running',
        destination: node(),
        createOscillator: () => node({ kind: 'oscillator', type: 'sine', frequency: param(440) }),
        createGain: () => node({ gain: param(1) }),
        createBiquadFilter: () => node({ type: 'lowpass', frequency: param(350), Q: param(1) }),
        createBufferSource: () => node({ kind: 'source', buffer: null, loop: false, playbackRate: param(1) }),
        createBuffer: (channels, length, sampleRate) => { const data = new Float32Array(length); return { length, sampleRate, duration: length / sampleRate, getChannelData: () => data }; },
        createConvolver: () => node({ buffer: null }),
        decodeAudioData(data, resolve, reject) { reject(new Error('no recording here')); },
        close() {},
    };
    /** Where a sound that was started ends up: follows its connections to the last node before the speakers. */
    const outOf = (source) => {
        let at = source;
        while (at.into && at.into !== context.destination) at = at.into;
        return at;
    };
    return { context, played, outOf };
}

test('the pilot hears the debris strike, the glass crack, the alarm and at the last the air going', async () => {
    const audio = fakeAudio();
    const engine = new SoundEngine({ assetBaseUrl: '' });
    const realWindow = globalThis.window;
    const realFetch = globalThis.fetch;
    globalThis.window = { AudioContext: function AudioContext() { return audio.context; } };
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    try {
        engine.unlock();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
    } finally {
        globalThis.window = realWindow;
        globalThis.fetch = realFetch;
    }
    const { world, tidal, run, set } = pilot();
    const session = { world, tidal, settings: { muted: false }, events: { on: () => () => {} } };
    engine.attach(session);
    const frames = (seconds, active = true) => {
        for (let time = 0; time < seconds; time += STEP) {
            audio.context.currentTime += STEP;
            tidal.update(world, STEP);
            engine.update(world, active);
        }
    };
    const { leak } = engine.tideVoice;
    const alarms = () => audio.played.filter((sound) => sound.kind === 'oscillator' && audio.outOf(sound) === engine.cabin).length;
    const wide = engine.muffle.frequency.value;

    // An ordinary flight, however battered the ship: none of it.
    set(0.1, 0);
    frames(5);
    assert.equal(alarms(), 0);
    assert.equal(leak.gain.target, 0);
    assert.equal(engine.muffle.frequency.target, wide);

    // The first stage: a blow, and the glass cracks - but no alarm yet.
    set(0.7, 0.1);
    const before = audio.played.length;
    frames(3);
    assert.ok(audio.played.length - before >= 8, 'the blow, the crack and the cracks running');
    assert.equal(alarms(), 0);

    // From the stage the ship begins to tumble the master alarm sounds, again and again.
    set(0.4, 0.1);
    frames(6);
    const slow = alarms();
    assert.ok(slow >= 6, `the alarm (${slow})`);
    assert.equal(leak.gain.target, 0);
    assert.equal(engine.muffle.frequency.target, wide, 'the cabin still has its air');

    // The last stage: faster, the air hissing out, and the world heard as through a wall.
    set(0.2, 0.1);
    frames(6);
    assert.ok(alarms() - slow > slow * 1.5, 'the alarm quickens');
    assert.ok(leak.gain.target > 0);
    assert.ok(engine.muffle.frequency.target < 2000);

    // The game stopped (a menu), or the ship out of the pull: quiet, and clear again.
    const sounded = alarms();
    frames(4, false);
    assert.equal(alarms(), sounded);
    assert.equal(leak.gain.target, 0);
    assert.equal(engine.muffle.frequency.target, wide);
    set(0.2, 0);
    run(1);
    frames(4);
    assert.equal(alarms(), sounded);
    assert.equal(leak.gain.target, 0);

    // Muted is muted, the cabin's sounds too.
    engine.setMuted(true);
    assert.equal(engine.master.gain.value, 0);
    assert.equal(engine.cabin.gain.value, 0);
    engine.dispose();
});
