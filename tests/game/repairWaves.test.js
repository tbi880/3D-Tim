import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { ABILITIES } from '../../src/game/config/abilities.js';
import { World } from '../../src/game/core/World.js';
import { MAX_SHELLS, RepairWaves, waveFade, waveGrowth } from '../../src/game/scene/effects/RepairWaves.js';

/**
 * The picture of the Peregrine's repair wave (scene/effects/RepairWaves.js), as far as it is
 * plain logic: how a shell grows and fades, that it stays with its ship, and the pool.
 */

const VIEW = { pixelHeight: 1080, fov: 68 };
const { radius } = ABILITIES.repairWave;

function shipAt(position) {
    const world = new World({ seed: 1 });
    return world.spawnShip('peregrine', { position, facing: [0, 0, -1] });
}
const shown = (waves) => waves.shells.filter((shell) => shell.mesh.visible);
const strengthOf = (shell) => shell.material.uniforms.strength.value;

test('a shell grows fast off the hull and eases to its edge, bright at once and gone as it gets there', () => {
    assert.equal(waveGrowth(0), 0);
    assert.equal(waveGrowth(1), 1);
    assert.ok(waveGrowth(0.25) > 0.4, 'nearly half way in the first quarter');
    for (let step = 1; step <= 20; step++) assert.ok(waveGrowth(step / 20) > waveGrowth((step - 1) / 20));
    assert.equal(waveFade(1), 0);
    assert.ok(waveFade(0.1) > 0.8);
    assert.ok(waveFade(0.5) < waveFade(0.1) && waveFade(0.9) < waveFade(0.5));
    for (const value of [-1, 2, 0.5]) assert.ok(Number.isFinite(waveGrowth(value)) && Number.isFinite(waveFade(value)));
});

test('the first wave goes out to where the repairs reach and stays with its ship; the ones after it are fainter', () => {
    const waves = new RepairWaves();
    const ship = shipAt([100, 0, 0]);
    waves.wave(ship, radius, true);
    waves.update(0.1, VIEW);
    const [first] = shown(waves);
    assert.equal(shown(waves).length, 1);
    assert.equal(waves.points.visible, true, 'its motes are drawn');
    const brightness = strengthOf(first);

    ship.position.set(400, 50, -900);
    waves.update(0.5, VIEW);
    assert.ok(first.mesh.position.equals(new Vector3(400, 50, -900)), 'it follows the ship');
    assert.ok(first.mesh.scale.x > radius * 0.5 && first.mesh.scale.x < radius);
    assert.ok(strengthOf(first) < brightness);

    waves.wave(ship, radius, false);
    waves.update(0.1, VIEW);
    const pulse = shown(waves).find((shell) => shell !== first);
    assert.ok(strengthOf(pulse) < brightness * 0.6, 'a fainter wave');

    // A ship that is gone leaves its wave where it was.
    ship.alive = false;
    ship.position.set(0, 0, 0);
    waves.update(0.1, VIEW);
    assert.ok(first.mesh.position.equals(new Vector3(400, 50, -900)));

    waves.update(0.45, VIEW);
    assert.ok(Math.abs(first.mesh.scale.x - radius) < radius * 0.02, 'out to the edge');
    waves.update(2, VIEW);
    assert.equal(shown(waves).length, 0, 'then gone');
    waves.update(3, VIEW);
    assert.equal(waves.points.visible, false, 'and nothing is drawn once the motes have gone out');
    waves.dispose();
});

test('a mended ship gets a small shell of its own, and more waves than there are shells reuse the oldest', () => {
    const waves = new RepairWaves();
    const ship = shipAt([0, 0, 0]);
    waves.mend(ship);
    waves.update(0.2, VIEW);
    const [shell] = shown(waves);
    assert.ok(shell.mesh.scale.x < ship.boundingRadius * 2 && shell.mesh.scale.x > ship.boundingRadius);
    waves.update(1, VIEW);
    assert.equal(shown(waves).length, 0);

    for (let n = 0; n < MAX_SHELLS + 5; n++) waves.wave(ship, radius, false);
    waves.update(0.1, VIEW);
    assert.equal(shown(waves).length, MAX_SHELLS);
    waves.clear();
    assert.equal(shown(waves).length, 0);
    waves.dispose();
});
