import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ABILITY_PHASE } from '../../src/game/config/abilities.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { applyDamage, destroyShip } from '../../src/game/core/systems/damage.js';
import { applyPilotAction } from '../../src/game/core/systems/pilotActions.js';
import { endStealth, startStealth } from '../../src/game/core/systems/stealth.js';
import { isValidTarget } from '../../src/game/core/systems/targeting.js';
import { World } from '../../src/game/core/World.js';

/**
 * A stealth coating (core/systems/stealth.js) in a bare world: a cloak a ship is given from
 * outside, whatever its own ability is. What gives one out - the battle royale's nano coating -
 * is in battleRoyale.test.js.
 */

const STEP = 1 / 60;
const { UMBRA } = FACTION;
const idle = () => ({ yaw: 0, pitch: 0, roll: 0, throttle: 0, throttleTarget: null, boost: false, firePrimary: false, fireSecondary: false });

function scene(classId = 'kestrel') {
    const world = new World({ seed: 1 });
    const ship = world.spawnShip(classId, { position: [0, 0, 0], facing: [0, 0, -1] });
    const controls = idle();
    const events = [];
    world.events.on(GAME_EVENTS.ABILITY, (event) => events.push([event.ship, event.ability, event.phase]));
    const run = (seconds) => {
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) world.update(STEP, controls);
    };
    return { world, ship, controls, events, run };
}

test('a coated ship is cloaked for as long as it was given, and everybody is told as of a cloak', () => {
    const { world, ship, events, run } = scene();
    startStealth(world, ship, 4);
    assert.deepEqual([ship.cloaked, ship.stealth], [true, 4]);
    assert.equal(isValidTarget(ship), false);
    assert.deepEqual(events, [[ship, 'cloak', ABILITY_PHASE.START]]);

    run(3.9);
    assert.equal(ship.cloaked, true);
    run(0.2);
    assert.deepEqual([ship.cloaked, ship.stealth], [false, 0]);
    assert.deepEqual(events, [[ship, 'cloak', ABILITY_PHASE.START], [ship, 'cloak', ABILITY_PHASE.END]]);

    endStealth(world, ship);
    assert.equal(events.length, 2, 'a ship that is not hidden has nothing to end');
});

test('nothing fires on a coated ship, but a blast around it and a rock in its way hurt as ever', () => {
    const { world, ship, run } = scene();
    const raider = world.spawnShip('raider', { position: [0, 0, -500], facing: [0, 0, 1] });
    startStealth(world, ship, 6);
    run(5);
    assert.deepEqual([ship.hull, ship.shield], [ship.maxHull, ship.maxShield], 'five seconds in front of a raider\'s guns');
    assert.equal(raider.target, null);

    applyDamage(world, ship, 30, { source: raider });
    assert.ok(ship.shield < ship.maxShield, 'it is hidden, not armoured');
    assert.equal(ship.cloaked, true, 'and being hurt does not show it');
    run(1.5);
    assert.equal(ship.cloaked, false);
    run(4);
    assert.ok(raider.target === ship || ship.shield < ship.maxShield - 30, 'seen again, it is fought again');
});

test('its own guns, its own warhead and whatever it runs into give a coated ship away', () => {
    let game = scene();
    startStealth(game.world, game.ship, 10);
    game.controls.firePrimary = true;
    game.run(0.1);
    assert.equal(game.ship.cloaked, false, 'beams');

    game = scene();
    startStealth(game.world, game.ship, 10);
    game.controls.fireSecondary = true;
    game.run(0.1);
    assert.equal(game.ship.cloaked, false, 'torpedoes');

    game = scene('kestrel');
    startStealth(game.world, game.ship, 10);
    applyPilotAction(game.world, game.ship, 'ability');
    assert.equal(game.ship.cloaked, false, 'the breach torpedo');

    game = scene();
    const wall = game.world.spawnShip('harrier', { position: [0, 0, -400], facing: [1, 0, 0], faction: UMBRA, aiMode: 'hold' });
    wall.weaponsOnline = false;
    startStealth(game.world, game.ship, 10);
    game.ship.speed = 200;
    game.ship.throttle = 1;
    game.controls.throttle = 1;
    game.controls.throttleTarget = 1;
    game.run(4);
    assert.ok(game.ship.hull < game.ship.maxHull || game.ship.shield < game.ship.maxShield, 'it hit the frigate');
    assert.equal(game.ship.cloaked, false, 'a collision');
});

test('an ability that does not attack leaves the coating on, and its end does not take the coating with it', () => {
    const { world, ship, run } = scene('swift');
    startStealth(world, ship, 10);
    applyPilotAction(world, ship, 'ability');
    assert.ok(ship.effect('overdrive'));
    assert.equal(ship.cloaked, true, 'the dash is no attack');
    run(ship.ability.def.duration + 0.5);
    assert.equal(ship.effect('overdrive'), null);
    assert.equal(ship.cloaked, true, 'the dash ending is not the coating ending');
});

test('a coating does not outlive its ship', () => {
    const { world, ship, events } = scene();
    startStealth(world, ship, 10);
    destroyShip(world, ship, null);
    world.update(STEP, idle());
    assert.equal(events.filter(([, , phase]) => phase === ABILITY_PHASE.END).length, 0, 'nothing "shows again" where a wreck is');
});
