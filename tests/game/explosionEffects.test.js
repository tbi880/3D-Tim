import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color, Quaternion, Vector3 } from 'three';
import { FireballSystem } from '../../src/game/scene/effects/FireballSystem.js';
import { Flare, flareMoment } from '../../src/game/scene/effects/Flare.js';
import { StreakSystem } from '../../src/game/scene/effects/StreakSystem.js';
import { noiseTexture } from '../../src/game/scene/effects/noiseTexture.js';

/**
 * The parts an explosion is made of (scene/effects): what each does from frame to frame. How
 * they are painted is in their shaders, and that is looked at in a browser.
 */

test('the noise the fire is made of is one small repeating square, the same on every device', () => {
    const texture = noiseTexture();
    assert.equal(noiseTexture(), texture, 'made once, shared');
    const { data, width, height } = texture.image;
    assert.deepEqual([width, height, data.length], [256, 256, 256 * 256 * 4]);
    // Random enough: every level is there, and the mean is in the middle.
    let sum = 0;
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) { sum += data[i]; seen.add(data[i]); }
    assert.ok(seen.size > 250);
    assert.ok(Math.abs(sum / (data.length / 4) - 127.5) < 3);
    assert.deepEqual([data[0], data[1], data[1000]], [228, 115, 72], 'and always the same numbers');
});

test('a flare is up in an instant and gone in a moment; its streak outlasts its point', () => {
    assert.deepEqual(flareMoment(0), { strength: 0, streak: 0 });
    assert.deepEqual(flareMoment(1), { strength: 0, streak: 0 });
    let peakAt = 0;
    for (let step = 1; step < 100; step++) {
        const now = flareMoment(step / 100);
        assert.ok(now.strength >= 0 && now.strength <= 1 && now.streak >= 0 && now.streak <= 1);
        if (now.strength > flareMoment(peakAt / 100).strength) peakAt = step;
        if (step > 10) assert.ok(now.streak > now.strength, 'the streak lingers');
    }
    assert.ok(peakAt <= 8, 'brightest almost at once');
    assert.ok(flareMoment(0.5).strength < 0.1, 'and all but gone by half its time');
});

test('one flare: lit where the blast is, always facing the eye, out when its time is up', () => {
    const flare = new Flare();
    assert.equal(flare.mesh.visible, false);
    const eye = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.9);
    flare.update(0.1, eye);
    assert.equal(flare.mesh.visible, false);

    flare.start(new Vector3(5, 6, 7), 800, 0.5, new Color(0.8, 0.9, 1), 2);
    assert.equal(flare.mesh.visible, true);
    assert.deepEqual(flare.mesh.position.toArray(), [5, 6, 7]);
    assert.equal(flare.mesh.scale.x, 800, 'as wide as its streak is long');
    flare.update(0.02, eye);
    const { uniforms } = flare.material;
    assert.ok(flare.mesh.quaternion.angleTo(eye) < 1e-9, 'its streak lies level with the picture, however the eye is turned');
    const early = uniforms.strength.value;
    assert.ok(early > 0.5, 'twice as bright as an ordinary one');
    flare.update(0.2, eye);
    assert.ok(uniforms.strength.value < early * 0.5);
    flare.update(0.4, eye);
    assert.equal(flare.mesh.visible, false);
    flare.dispose();
});

test('burning fragments fly out from the blast, slow down, cool and go out - and nothing is drawn when none is left', () => {
    const streaks = new StreakSystem(64);
    assert.equal(streaks.mesh.visible, false);
    const origin = new Vector3(100, 0, 0);
    const drift = new Vector3(0, 0, 50);
    streaks.emit(origin, { count: 40, speed: 300, life: 2, width: 1, drift });
    assert.equal(streaks.mesh.visible, true);
    const heads = streaks.attributes.streakHead.array;
    const velocities = streaks.attributes.streakVelocity.array;
    const states = streaks.attributes.streakState.array;
    const speedOf = (i) => Math.hypot(velocities[i * 3], velocities[i * 3 + 1], velocities[i * 3 + 2] - 50);
    const first = Array.from({ length: 40 }, (_, i) => speedOf(i));
    assert.ok(Math.max(...first) <= 300 + 1e-3 && Math.min(...first) >= 99, 'none faster than asked, none hanging about');
    // More slow ones than fast: the fast are what the eye follows.
    assert.ok(first.filter((speed) => speed < 200).length > first.filter((speed) => speed >= 200).length);

    streaks.update(0.5);
    assert.equal(streaks.alive, 40);
    for (let i = 0; i < 40; i++) {
        const away = Math.hypot(heads[i * 3] - 100, heads[i * 3 + 1], heads[i * 3 + 2] - 25);
        assert.ok(away > 30, 'well away from where it started (which went with what blew up)');
        assert.ok(speedOf(i) < first[i], 'slowing');
        assert.ok(states[i * 4 + 1] > 0 && states[i * 4 + 1] < 1, 'cooling');
    }
    for (let step = 0; step < 30; step++) streaks.update(0.1);
    assert.equal(streaks.alive, 0);
    assert.equal(streaks.mesh.visible, false, 'nothing left to draw');
    for (let i = 0; i < 40; i++) assert.equal(states[i * 4 + 1], 0);

    // Full: a new one takes the place of the oldest. And a jump elsewhere puts them all out.
    streaks.emit(origin, { count: 100, speed: 300, life: 2, width: 1 });
    streaks.update(0.1);
    assert.equal(streaks.alive, 64);
    streaks.clear();
    assert.equal(streaks.mesh.visible, false);
    streaks.dispose();
});

test('fire is drawn farthest first, so that the smoke of a near ball covers the fire of a far one', () => {
    const fire = new FireballSystem(8);
    const still = new Vector3();
    const at = [300, -50, 900, 120];
    for (const z of at) fire.spawn(new Vector3(0, 0, z), still, { radius: 10, life: 5 });
    fire.update(0.1, new Vector3(0, 0, 0));
    assert.equal(fire.geometry.instanceCount, 4);
    const drawn = Array.from({ length: 4 }, (_, slot) => fire.attributes.puffPosition.array[slot * 3 + 2]);
    assert.deepEqual(drawn, [900, 300, 120, -50]);
    // From the other side, the other way round.
    fire.update(0.1, new Vector3(0, 0, 2000));
    assert.deepEqual(Array.from({ length: 4 }, (_, slot) => fire.attributes.puffPosition.array[slot * 3 + 2]), [-50, 120, 300, 900]);
    // Each keeps its own state through the shuffle: radius grows with age, whichever slot it is drawn from.
    const radii = Array.from({ length: 4 }, (_, slot) => fire.attributes.puffState.array[slot * 4]);
    assert.ok(radii.every((radius) => radius > 10 && radius < 20));

    // One burns out: the rest are still drawn, in order.
    fire.spawn(new Vector3(0, 0, 500), still, { radius: 10, life: 0.15 });
    fire.update(0.1, new Vector3(0, 0, 0));
    assert.equal(fire.geometry.instanceCount, 5);
    fire.update(0.1, new Vector3(0, 0, 0));
    assert.equal(fire.geometry.instanceCount, 4);
    assert.deepEqual(Array.from({ length: 4 }, (_, slot) => fire.attributes.puffPosition.array[slot * 3 + 2]), [900, 300, 120, -50]);
    fire.clear();
    assert.equal(fire.geometry.instanceCount, 0);
    fire.dispose();
});
