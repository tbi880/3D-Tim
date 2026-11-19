import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { FlameWave, flameWaveMoment, wavePlane } from '../../src/game/scene/effects/FlameWave.js';

/**
 * The wave of fire that runs out from a great explosion (scene/effects/FlameWave.js): how it
 * spreads and burns out, and the plane it lies in. (How it is painted is a shader: that is
 * looked at in a browser, not here.)
 */

const normalOf = (plane) => new Vector3(0, 0, 1).applyQuaternion(plane);

test('a wave of fire spreads fast and then slower, to its full reach, and burns out as it gets there', () => {
    assert.ok(flameWaveMoment(0).reach < 0.15, 'it starts at the blast');
    assert.equal(flameWaveMoment(0).strength, 0, 'and is not there before it');
    assert.ok(Math.abs(flameWaveMoment(1).reach - 1) < 1e-9);
    assert.equal(flameWaveMoment(1).strength, 0, 'nothing is left to pop out of sight');

    let last = flameWaveMoment(0);
    let fastest = 0;
    let brightest = 0;
    for (let step = 1; step <= 100; step++) {
        const now = flameWaveMoment(step / 100);
        assert.ok(now.reach > last.reach, 'only ever outwards');
        assert.ok(now.strength >= 0 && now.strength <= 1);
        if (now.reach - last.reach > fastest) fastest = now.reach - last.reach;
        if (step > 50) assert.ok(now.reach - last.reach < fastest, 'slowing');
        if (now.strength > flameWaveMoment(brightest / 100).strength) brightest = step;
        last = { ...now };
    }
    assert.ok(brightest <= 10, 'brightest at the start');
    assert.ok(flameWaveMoment(0.5).reach > 0.75, 'most of the way out by half its time');
    // Out of range is the nearest end, not a wave that runs backwards or past its reach.
    assert.deepEqual(flameWaveMoment(-1), flameWaveMoment(0));
    assert.deepEqual(flameWaveMoment(3), flameWaveMoment(1));
});

test('a ship\'s wave spreads in the plane of its decks, however the wreck has tumbled', () => {
    const toEye = new Vector3(0.3, 0.8, 0.52).normalize();
    for (const hull of [new Quaternion(), new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 1.1)]) {
        const up = new Vector3(0, 1, 0).applyQuaternion(hull);
        const plane = wavePlane(hull, toEye, new Quaternion());
        assert.ok(Math.abs(normalOf(plane).dot(up)) > 0.9999, 'across the ship\'s own up');
    }
});

test('no wave is edge-on to whoever looks at it: it is turned towards them, as little as will do', () => {
    // Seen from exactly in the plane of the decks - a line - and from a little off it.
    const hull = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.4);
    const up = new Vector3(0, 1, 0).applyQuaternion(hull);
    const along = new Vector3(1, 0, 0).applyQuaternion(hull);
    for (const lift of [0, 0.05, -0.1]) {
        const toEye = along.clone().addScaledVector(up, lift).normalize();
        const plane = wavePlane(hull, toEye, new Quaternion());
        const facing = Math.abs(normalOf(plane).dot(toEye));
        assert.ok(facing > 0.33 && facing < 0.36, `turned to the eye by the least it may be (${facing.toFixed(3)})`);
        assert.ok(Math.abs(normalOf(plane).dot(up)) > 0.9, 'and still nearly the ship\'s own plane');
    }
    // Already well turned: left alone.
    const fair = along.clone().addScaledVector(up, 1).normalize();
    assert.ok(Math.abs(normalOf(wavePlane(hull, fair, new Quaternion())).dot(up)) > 0.9999);
});

test('a wave with no ship lies tipped away from the eye - an oval, not a circle on the screen - whichever way chance tips it', () => {
    const toEye = new Vector3(-0.4, 0.2, 0.89).normalize();
    const tilts = new Set();
    for (let seed = 1; seed <= 40; seed++) {
        let state = seed;
        const random = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
        const plane = wavePlane(null, toEye, new Quaternion(), random);
        const normal = normalOf(plane);
        assert.ok(Math.abs(normal.length() - 1) < 1e-9);
        const facing = Math.abs(normal.dot(toEye));
        assert.ok(facing > 0.33 && facing < 0.75, `neither flat on nor edge-on (${facing.toFixed(2)})`);
        tilts.add(normal.toArray().map((value) => value.toFixed(1)).join());
    }
    assert.ok(tilts.size > 10, 'not always the same way');
    // Chance that gives nothing to go by still gives a plane.
    const plane = wavePlane(null, toEye, new Quaternion(), () => 0.5);
    assert.ok(normalOf(plane).toArray().every(Number.isFinite));
});

test('one wave: started at the blast, it grows with what blew up still moving, and is gone when its time is up', () => {
    const wave = new FlameWave();
    assert.equal(wave.burning, false);
    assert.equal(wave.mesh.visible, false);
    wave.update(1);
    assert.equal(wave.mesh.visible, false, 'nothing to draw before it is started');

    const plane = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7);
    wave.start(new Vector3(100, 200, 300), plane, 900, 2, new Vector3(10, 0, 0));
    assert.ok(wave.burning && wave.mesh.visible);
    assert.ok(wave.mesh.quaternion.angleTo(plane) < 1e-9);
    const { uniforms } = wave.material;
    let size = wave.mesh.scale.x;
    assert.ok(size < 900 * 0.15);
    for (let step = 0; step < 19; step++) {
        wave.update(0.1);
        assert.ok(wave.mesh.scale.x > size && wave.mesh.scale.x <= 900);
        assert.ok(wave.mesh.scale.x === wave.mesh.scale.y, 'round: its unevenness is in the fire, not its shape');
        size = wave.mesh.scale.x;
        assert.ok(uniforms.progress.value > 0 && uniforms.progress.value < 1);
        assert.ok(uniforms.clock.value > 0, 'the fire boils');
    }
    assert.ok(size > 900 * 0.95);
    assert.ok(Math.abs(wave.mesh.position.x - (100 + 10 * 1.9)) < 1e-6, 'it goes where the wreck was going');
    wave.update(0.2);
    assert.equal(wave.burning, false);
    assert.equal(wave.mesh.visible, false);

    // Used again for the next explosion: a new fire, from the start.
    const seed = uniforms.seed.value;
    wave.start(new Vector3(), plane, 400, 1);
    assert.equal(uniforms.clock.value, 0);
    assert.notEqual(uniforms.seed.value, seed);
    assert.equal(wave.mesh.position.length(), 0);
    wave.stop();
    assert.equal(wave.mesh.visible, false);
    wave.dispose();
});
