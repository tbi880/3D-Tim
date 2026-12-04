import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE } from '../../src/game/config/battleRoyale.js';
import { EQUIPMENT_LOOK, SHIP_EFFECT } from '../../src/game/config/shipEffects.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import { applyDamage } from '../../src/game/core/systems/damage.js';
import { EQUIPMENT } from '../../src/game/modes/battleRoyale/equipment.js';
import { SHIP_FLAG, SnapshotEncoder, decodeSnapshot } from '../../src/game/net/codec/snapshotPacket.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { EquipmentEffects, MAX_GUARDS, guardWarning, jumpCharge, leapDistance, leapProgress } from '../../src/game/scene/effects/EquipmentEffects.js';
import { createTestMatch, plainHolds, serverShipOf, shipOf } from './support/matchHarness.js';

/**
 * A pilot's equipment at work is seen on every device at the place (config/shipEffects.js):
 * what the host tells about it - with each ship's position, and as moments - and the pool
 * that draws it (scene/effects/EquipmentEffects.js), as far as that is plain logic.
 */

const GEAR = BATTLE_ROYALE.equipment;
const VIEW = { position: new Vector3(0, 0, 500), quaternion: new Quaternion(), pixelHeight: 1080, fov: 68 };

/** A match of three with nothing computer-flown where they are: Tim hosts, Ann and Bo are at his planet on links of their own. */
function gathered() {
    const match = createTestMatch(['tim', 'ann', 'bo']);
    match.run(1);
    const { mode } = match.server;
    plainHolds(mode);
    const who = (id) => mode.contestants.get(id);
    const here = mode.placeOf(who('tim'));
    for (const ship of [...here.zone.world.ships]) if (!ship.isPlayer && !ship.invulnerable) here.zone.world.removeShip(ship);
    for (const id of ['ann', 'bo']) {
        const contestant = who(id);
        if (mode.placeOf(contestant) === here) continue;
        contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        mode.launch(contestant, here, { warpIn: false }).throttle = 0;
    }
    match.run(1);
    const [tim, ann, bo] = match.devices;
    /** A planet next to the one they are at. */
    const next = [...mode.places.values()].find((place) => place !== here && mode.map.areNeighbours(here.planet.id, place.planet.id)).planet.id;
    /** Everything a device's world announces under `event`, from now on. */
    const heard = (device, event) => {
        const list = [];
        device.world.events.on(event, (data) => list.push(data));
        return list;
    };
    return { match, mode, who, here, next, tim, ann, bo, heard };
}

// ---- What is told ----------------------------------------------------------------------------

test('a ship\'s position tells whether an emergency shield holds it and whether its jump drive is spooling up', () => {
    const world = new World();
    world.setSector('cinder');
    const ann = world.spawnShip('kestrel', { position: [10, 20, 30], pilotId: 'ann' });
    const bo = world.spawnShip('kestrel', { position: [60, 20, 30], pilotId: 'bo' });
    ann.lastStand = true;
    bo.jumping = true;
    const encoder = new SnapshotEncoder();
    encoder.captureWorld(world);
    const snapshot = decodeSnapshot(encoder.packetFor(0, 1, 0, null));
    const flagsOf = (ship) => snapshot.flags[snapshot.indexOf.get(ship.id)];
    assert.deepEqual([flagsOf(ann) & SHIP_FLAG.LAST_STAND, flagsOf(ann) & SHIP_FLAG.JUMPING], [SHIP_FLAG.LAST_STAND, 0]);
    assert.deepEqual([flagsOf(bo) & SHIP_FLAG.LAST_STAND, flagsOf(bo) & SHIP_FLAG.JUMPING], [0, SHIP_FLAG.JUMPING]);
    // Each a bit of its own in the one byte, with every bit that was there before.
    const bits = Object.values(SHIP_FLAG);
    assert.equal(new Set(bits).size, bits.length);
    assert.equal(bits.reduce((all, bit) => all | bit, 0), 255);
    assert.ok(flagsOf(ann) & SHIP_FLAG.TARGETABLE);
});

test('an emergency shield that has come on is seen by its pilot and by whoever is shooting at them, for as long as it holds', () => {
    const { match, mode, who, tim, ann } = gathered();
    who('ann').inventory.counts[EQUIPMENT.EMERGENCY_SHIELD] = 1;
    mode.armEmergencyShield(who('ann'));
    match.run(0.2);
    assert.equal(shipOf(tim.world, 'ann').lastStand, false, 'one that is only carried shows nothing');

    const victim = serverShipOf(match.server, 'ann');
    applyDamage(who('ann').pilot.zone.world, victim, 100000, { source: serverShipOf(match.server, 'tim') });
    match.run(0.5);
    assert.equal(victim.alive, true);
    assert.equal(victim.lastStand, true);
    // The one who fired sees it round the ship, and on what their instruments say of it.
    assert.equal(shipOf(tim.world, 'ann').lastStand, true);
    who('tim').pilot.zone.world.setPlayerTarget(victim, serverShipOf(match.server, 'tim'));
    match.run(0.5);
    assert.equal(tim.ui.target.guarded, true);
    // Its own pilot too.
    assert.equal(shipOf(ann.world, 'ann').lastStand, true);
    assert.equal(ann.ui.hud.lastStand, true);
    assert.equal(tim.ui.hud.lastStand, false);

    match.run(GEAR.emergencyShieldSeconds + 0.5);
    assert.equal(victim.lastStand, false);
    assert.equal(shipOf(tim.world, 'ann').lastStand, false);
    assert.equal(ann.ui.hud.lastStand, false);
    assert.equal(tim.ui.target.guarded, false);
});

test('a jump is seen spooling up by everybody at the place, and the ship is seen to leap away - once, where it was', () => {
    const { match, mode, who, next, tim, bo, heard } = gathered();
    // (Its own pilot is in the warp tunnel by then, and in another sky: theirs is the picture there always was.)
    const leaps = { tim: heard(tim, GAME_EVENTS.WARP_OUT), bo: heard(bo, GAME_EVENTS.WARP_OUT) };
    const flashes = heard(tim, GAME_EVENTS.WARP_FLASH);
    const boosts = heard(tim, GAME_EVENTS.SHIP_EFFECT);
    who('ann').jumpReadyAt = 0;
    mode.requestJump(who('ann'), next);
    match.run(0.5);
    assert.ok(who('ann').jump, 'the jump was taken');
    for (const device of [tim, bo]) {
        const seen = shipOf(device.world, 'ann');
        assert.deepEqual([seen.jumping, seen.jumpBoosted], [true, false], `on ${device.id}'s device`);
        assert.equal(shipOf(device.world, 'bo').jumping, false);
    }
    assert.equal(leaps.tim.length, 0, 'not yet');
    const from = serverShipOf(match.server, 'ann').position.clone();

    match.run(BATTLE_ROYALE.jump.spool + 0.5);
    assert.equal(shipOf(tim.world, 'ann'), null, 'gone from the place');
    for (const [id, list] of Object.entries(leaps)) assert.equal(list.length, 1, `${id}'s device saw it leap`);
    const [leap] = leaps.tim;
    assert.ok(leap.position.distanceTo(from) < 60, `${leap.position.distanceTo(from).toFixed(1)} m from where it was`);
    assert.ok(leap.size > 0 && leap.boosted === false && leap.quaternion.isQuaternion);
    assert.equal(flashes.length, 1, 'with the flash there always was');
    assert.deepEqual(boosts, [], 'an ordinary jump has nothing more to tell');
});

test('a jump on an overdrive chip is told as one: its light is another colour on every device', () => {
    const { match, mode, who, next, tim, bo, heard } = gathered();
    const leaps = heard(bo, GAME_EVENTS.WARP_OUT);
    const told = heard(tim, GAME_EVENTS.SHIP_EFFECT);
    who('ann').inventory.counts[EQUIPMENT.OVERDRIVE] = 1;
    // (The drive has not charged: only the chip lets it go.)
    who('ann').jumpReadyAt = match.server.time + 100;
    mode.requestJump(who('ann'), next);
    match.run(0.5);
    assert.equal(who('ann').jump?.overdrive, true);
    for (const device of [tim, bo]) assert.deepEqual([shipOf(device.world, 'ann').jumping, shipOf(device.world, 'ann').jumpBoosted], [true, true], `on ${device.id}'s device`);
    assert.deepEqual(told.map(({ ship, effect }) => [ship.pilotId, effect]), [['ann', SHIP_EFFECT.JUMP_BOOST]]);
    match.run(BATTLE_ROYALE.jump.spool + 0.5);
    assert.deepEqual(leaps.map((leap) => leap.boosted), [true]);
});

test('a ship that is only taken away is not seen to leap, and an effect a device does not know is nothing to it', () => {
    const { match, who, tim, heard } = gathered();
    const leaps = heard(tim, GAME_EVENTS.WARP_OUT);
    const flashes = heard(tim, GAME_EVENTS.WARP_FLASH);
    const effects = heard(tim, GAME_EVENTS.SHIP_EFFECT);
    const zoneWorld = who('ann').pilot.zone.world;
    // A newer host telling of something this device has never heard of.
    zoneWorld.events.emit(GAME_EVENTS.SHIP_EFFECT, { ship: serverShipOf(match.server, 'bo'), effect: 'somethingNew' });
    match.run(0.3);
    assert.deepEqual(effects, []);
    assert.equal(shipOf(tim.world, 'bo').alive, true);

    zoneWorld.removeShip(serverShipOf(match.server, 'bo'), { flash: true });
    zoneWorld.removeShip(serverShipOf(match.server, 'ann'));
    match.run(0.3);
    assert.deepEqual([shipOf(tim.world, 'ann'), shipOf(tim.world, 'bo')], [null, null]);
    assert.equal(flashes.length, 1);
    assert.equal(leaps.length, 0);
    // (The name an older device ignores: it must stay what it is.)
    assert.equal(WORLD_EVENT.EFFECT, 'fx');
});

test('a beacon is seen leaving the ship that sent it', () => {
    const { match, mode, who, next, tim, bo, heard } = gathered();
    const seen = [heard(tim, GAME_EVENTS.SHIP_EFFECT), heard(bo, GAME_EVENTS.SHIP_EFFECT)];
    mode.launchBeacon(who('ann'), next);
    match.run(0.3);
    assert.deepEqual(seen.map((list) => list.length), [0, 0], 'nobody has one to send');
    who('ann').inventory.counts[EQUIPMENT.BEACON] = 1;
    mode.launchBeacon(who('ann'), next);
    match.run(0.3);
    for (const list of seen) assert.deepEqual(list.map(({ ship, effect }) => [ship.pilotId, effect]), [['ann', SHIP_EFFECT.BEACON]]);
    // One planet is watched once: a second beacon is not spent on it, and nothing is seen.
    who('ann').inventory.counts[EQUIPMENT.BEACON] = 1;
    mode.launchBeacon(who('ann'), next);
    match.run(0.3);
    assert.equal(seen[0].length, 1);
});

test('a gravity shield is seen round its ship where the black hole pulls', () => {
    const { match, mode, who, here, tim, bo } = gathered();
    who('ann').gravityShieldUntil = match.server.time + GEAR.gravityShieldSeconds;
    match.server.publishState();
    match.run(0.5);
    assert.equal(shipOf(tim.world, 'ann').tideShell, false, 'nothing pulls here yet');
    // The fall of their planet begins.
    const { clock } = mode;
    clock.schedule.forEach((entry, orbit) => {
        entry.startsAt = orbit === here.orbit ? clock.time + 0.2 : 50000 + orbit * 1000;
        entry.goneAt = entry.startsAt + BATTLE_ROYALE.collapse.collapsing;
    });
    for (const id of ['tim', 'bo']) who(id).gravityShieldUntil = 0;
    match.run(1.5);
    for (const device of [tim, bo]) {
        assert.equal(shipOf(device.world, 'ann').tideShell, true, `on ${device.id}'s device`);
        const other = shipOf(device.world, device.id === 'tim' ? 'bo' : 'tim');
        if (other) assert.equal(other.tideShell, Boolean(mode.contestants.get(other.pilotId).gravityShieldUntil > match.server.time));
    }
});

// ---- The pictures ----------------------------------------------------------------------------

function pilots(count) {
    const world = new World({ seed: 1 });
    return { world, ships: Array.from({ length: count }, (_, index) => world.spawnShip('kestrel', { position: [index * 80, 0, 0], facing: [0, 0, -1], pilotId: `p${index}` })) };
}
const shown = (list) => list.filter((slot) => slot.mesh.visible);

test('how a jump charges, how a shield warns and how a hull leaps', () => {
    assert.equal(jumpCharge(0), 0);
    assert.equal(jumpCharge(EQUIPMENT_LOOK.jump.seconds), 1);
    assert.ok(EQUIPMENT_LOOK.jump.seconds <= BATTLE_ROYALE.jump.spool, 'full before the ship goes');
    for (let step = 1; step <= 20; step++) assert.ok(jumpCharge(step * 0.15) >= jumpCharge((step - 1) * 0.15));
    const lasts = GEAR.emergencyShieldSeconds;
    assert.equal(guardWarning(1, lasts), 0);
    assert.equal(guardWarning(lasts - EQUIPMENT_LOOK.guard.warning - 0.1, lasts), 0);
    assert.equal(guardWarning(lasts - 1, lasts), 1);
    assert.equal(guardWarning(5, 0), 0, 'a shield nobody knows the length of does not warn');
    assert.equal(leapProgress(0), 0);
    assert.equal(leapProgress(EQUIPMENT_LOOK.jump.leap), 1);
    assert.ok(leapDistance(EQUIPMENT_LOOK.jump.leap) > 1000, 'out of sight');
    assert.ok(leapDistance(EQUIPMENT_LOOK.jump.leap * 0.3) < leapDistance(EQUIPMENT_LOOK.jump.leap) * 0.1, 'slow off the mark, then gone');
    for (const value of [-1, 0.2, 99]) assert.ok([jumpCharge(value), guardWarning(value, lasts), leapProgress(value), leapDistance(value)].every(Number.isFinite));
});

test('a shell comes on round a ship whose emergency shield holds it, lights up where it is hit, and goes when the shield does', () => {
    const effects = new EquipmentEffects({ guardSeconds: GEAR.emergencyShieldSeconds });
    const { world, ships: [ann, bo] } = pilots(2);
    effects.update(0.1, world, VIEW);
    assert.equal(shown(effects.guards).length, 0);

    ann.lastStand = true;
    effects.update(0.1, world, VIEW);
    const [guard] = shown(effects.guards);
    assert.equal(shown(effects.guards).length, 1);
    assert.equal(guard.ship, ann);
    assert.ok(guard.mesh.position.distanceTo(ann.position) < 1e-9);
    assert.equal(shown(effects.bursts).length, 1, 'with a burst as it comes on');
    assert.ok(guard.uniforms.power.value > 0);

    // A hit on it is marked where it struck; one on a ship with no shield on is not.
    assert.equal(effects.hit(bo, bo.position.clone().add(new Vector3(0, 5, 0))), false);
    assert.equal(effects.hit(ann, ann.position.clone().add(new Vector3(0, 5, 0))), true);
    const marks = guard.uniforms.hits.value.filter((hit) => hit.w > 0);
    assert.equal(marks.length, 1);
    assert.ok(marks[0].y > 0.99, 'on top, where it struck');
    // A beam strikes many times a second: not every strike is a mark.
    for (let i = 0; i < 10; i++) effects.hit(ann, ann.position.clone().add(new Vector3(5, 0, 0)));
    assert.equal(guard.uniforms.hits.value.filter((hit) => hit.w > 0).length, 1);

    // In its last seconds it stutters.
    for (let t = 0; t < GEAR.emergencyShieldSeconds - 1.2; t += 0.1) effects.update(0.1, world, VIEW);
    assert.equal(guard.uniforms.warn.value, 1);

    ann.lastStand = false;
    for (let t = 0; t < 1; t += 0.05) effects.update(0.05, world, VIEW);
    assert.equal(shown(effects.guards).length, 0);
    assert.equal(guard.ship, null, 'and the shell is free for the next');
    for (const value of Object.values(guard.uniforms)) if (typeof value.value === 'number') assert.ok(Number.isFinite(value.value));
});

test('shells for jumps and gravity shields; nothing round a ship the pilot is not to see; never more than the pool holds', () => {
    const effects = new EquipmentEffects();
    const { world, ships } = pilots(MAX_GUARDS + 3);
    const [ann, bo, cy] = ships;
    ann.jumping = true;
    bo.tideShell = true;
    cy.jumping = true;
    cy.jumpBoosted = true;
    const hidden = (ship) => ship === bo;
    for (let t = 0; t < 1; t += 0.1) effects.update(0.1, world, VIEW, { hidden });
    assert.deepEqual(shown(effects.jumps).map((slot) => slot.ship.pilotId).sort(), ['p0', 'p2']);
    assert.equal(shown(effects.gravity).length, 0, 'the hidden one has none');
    const colourOf = (ship) => effects.jumps.find((slot) => slot.ship === ship).tint.getHexString();
    assert.notEqual(colourOf(ann), colourOf(cy), 'an overdrive chip burns another colour');
    const chargeOf = (ship) => effects.jumps.find((slot) => slot.ship === ship).uniforms.charge.value;
    const early = chargeOf(ann);
    for (let t = 0; t < 2; t += 0.1) effects.update(0.1, world, VIEW, { hidden });
    assert.ok(chargeOf(ann) > early && chargeOf(ann) <= 1);

    for (let t = 0; t < 1; t += 0.1) effects.update(0.1, world, VIEW);
    assert.equal(shown(effects.gravity).length, 1, 'seen once it is not hidden');
    // From the seat inside it a shell is larger and fainter.
    const outside = effects.gravity[0].uniforms.power.value;
    effects.update(0.1, world, VIEW, { inside: (ship) => ship === bo });
    assert.ok(effects.gravity[0].uniforms.power.value < outside);

    for (const ship of ships) ship.lastStand = true;
    for (let t = 0; t < 0.5; t += 0.1) effects.update(0.1, world, VIEW);
    assert.equal(shown(effects.guards).length, MAX_GUARDS);

    // The moments: none of them needs a slot that is not there, and a new sector starts clean.
    for (let i = 0; i < 12; i++) {
        effects.sweep(ships[i % ships.length], ['mend', 'coat', 'uncoat'][i % 3]);
        effects.beacon(ann);
        effects.leap({ position: ann.position.clone(), quaternion: ann.quaternion.clone(), size: ann.boundingRadius, boosted: i % 2 === 0 });
        effects.update(0.05, world, VIEW);
    }
    effects.clear();
    let visible = 0;
    effects.group.traverse((object) => { if (object !== effects.group && object.visible) visible += 1; });
    assert.equal(visible, 0);
    effects.dispose();
});
