import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE } from '../../src/game/config/battleRoyale.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { lookRotation } from '../../src/game/core/math.js';
import { World } from '../../src/game/core/World.js';
import { Exodus } from '../../src/game/modes/battleRoyale/introShow.js';
import {
    TIDAL_STRETCH, TIDAL_THINNING, halfLength, isRipped, leadingEnd, ripPose, ripSeconds, ripShape, tidalShape,
} from '../../src/game/scene/effects/tidalRip.js';

const INTRO = BATTLE_ROYALE.intro;
const OUTRO = BATTLE_ROYALE.outro;

/** A ship as the shows leave it when it is torn apart: nose out of the hole, falling into it, drawn out. */
function doomed(classId, { tidal = 1, hole = new Vector3(0, 0, -1), speed = 300 } = {}) {
    const ship = new World().spawnShip(classId, { position: [100, 50, -2000] });
    lookRotation(hole.clone().negate(), ship.quaternion);
    ship.velocity.copy(hole).multiplyScalar(speed);
    ship.tidal = tidal;
    return ship;
}

test('a hull in the tide is drawn out longer and thinner the further in it is, and is whole out of it', () => {
    assert.deepEqual(tidalShape(0), { along: 1, across: 1 });
    assert.deepEqual(tidalShape(1), { along: 1 + TIDAL_STRETCH, across: 1 - TIDAL_THINNING });
    let last = tidalShape(0);
    for (let tidal = 0.1; tidal <= 1.0001; tidal += 0.1) {
        const shape = tidalShape(tidal);
        assert.ok(shape.along > last.along && shape.across < last.across);
        last = shape;
    }
    // Never more than fully drawn out, whatever it is handed.
    assert.deepEqual(tidalShape(3), tidalShape(1));
    assert.deepEqual(tidalShape(undefined), tidalShape(0));
});

test('only a ship the tide had hold of when it died is torn apart', () => {
    assert.equal(isRipped(doomed('harrier', { tidal: 0 })), false);
    assert.equal(isRipped(doomed('harrier', { tidal: 0.3 })), true);
    assert.equal(isRipped(doomed('dart', { tidal: 1 })), true, 'a small ship too');
});

test('torn apart, a hull goes on from the very shape it died in - never back to a whole one', () => {
    for (const classId of ['harrier', 'dart', 'warden', 'raider', 'kestrel']) {
        for (const tidal of [1, 0.4]) {
            const ship = doomed(classId, { tidal });
            const died = tidalShape(tidal);
            assert.deepEqual(ripShape(ship, 0), died, `${classId}: the first frame of its end is the last of its life`);
            const seconds = ripSeconds(ship);
            let last = died;
            for (let step = 1; step <= 40; step++) {
                const shape = ripShape(ship, (seconds * step) / 40);
                assert.ok(shape.along > last.along, `${classId}: only ever longer`);
                assert.ok(shape.across <= last.across && shape.across > 0, `${classId}: only ever thinner, and still there`);
                assert.ok(shape.along > 1 && shape.across < 1, `${classId}: never whole again`);
                last = shape;
            }
            assert.ok(last.along >= died.along * 2, 'drawn right out by the end');
            assert.ok(last.across <= died.across * 0.05, 'to a thread');
            // And it does not hang there first: it is already moving in the first tenth of it.
            assert.ok(ripShape(ship, seconds * 0.1).along > died.along * 1.05);
            assert.deepEqual(ripShape(ship, seconds * 5), last, 'and no further once it is over');
        }
    }
});

test('a big hull takes longer to tear apart than a small one, and neither takes long', () => {
    const fighter = ripSeconds(doomed('dart'));
    const frigate = ripSeconds(doomed('harrier'));
    assert.ok(fighter >= 0.5 && fighter < frigate && frigate <= 2);
});

test('a torn hull falls on the way it was going, does not tumble, and it is the end the hole has that is drawn away', () => {
    const hole = new Vector3(-0.3, 0.2, -1).normalize();
    const ship = doomed('harrier', { hole });
    const position = new Vector3();
    const facing = new Quaternion();
    const scale = new Vector3();
    assert.equal(leadingEnd(ship), 1, 'nose out of the hole: its tail is what the hole has');
    ripPose(ship, 0, position, facing, scale);
    assert.ok(position.distanceTo(ship.position) < 1e-9, 'it starts where it died');
    assert.deepEqual(scale.toArray(), [1 - TIDAL_THINNING, 1 - TIDAL_THINNING, 1 + TIDAL_STRETCH]);

    const seconds = ripSeconds(ship);
    const reach = halfLength(ship);
    const axis = new Vector3(0, 0, 1).applyQuaternion(ship.quaternion);
    const ends = (elapsed) => {
        ripPose(ship, elapsed, position, facing, scale);
        assert.ok(facing.angleTo(ship.quaternion) < 1e-9, 'no tumbling');
        // Where the two ends of the hull are, measured towards the hole from where the fall alone would have its middle.
        const middle = position.clone().sub(ship.position).addScaledVector(ship.velocity, -elapsed).dot(hole);
        assert.ok(Math.abs(axis.dot(hole) - 1) < 1e-9);
        return { far: middle - reach * scale.z, near: middle + reach * scale.z };
    };
    const first = ends(0);
    let last = first;
    for (let step = 1; step <= 20; step++) {
        const now = ends((seconds * step) / 20);
        assert.ok(Math.abs(now.far - first.far) < 1e-6, 'the far end stays where the fall has it');
        assert.ok(now.near > last.near, 'the near end runs on into the hole');
        last = now;
    }

    // A ship falling in nose first is held by its nose.
    const diver = doomed('harrier', { hole });
    lookRotation(hole, diver.quaternion);
    assert.equal(leadingEnd(diver), -1);
    ripPose(diver, seconds, position, facing, scale);
    assert.ok(position.clone().sub(diver.position).addScaledVector(diver.velocity, -seconds).dot(hole) > 0, 'drawn towards the hole all the same');
});

test('the story\'s straggler is drawn out faster and faster until it gives, and is gone before the act goes dark', () => {
    const show = new Exodus(INTRO.fall);
    const { straggler } = INTRO.fall;
    const tornAt = straggler.torn * INTRO.fall.seconds;
    const position = new Vector3();
    const facing = new Quaternion();
    // Still gathering speed when it gives: no pause between being drawn out and being torn apart.
    const drawn = (time) => show.placeStraggler(time, position, facing).tidal;
    const early = drawn(tornAt - straggler.stretch * 0.5) - drawn(tornAt - straggler.stretch * 0.6);
    const late = drawn(tornAt - 1e-6) - drawn(tornAt - straggler.stretch * 0.1);
    assert.ok(late > early * 1.5);
    assert.equal(drawn(tornAt), 1);

    const ship = doomed(straggler.classId);
    assert.ok(SHIP_CLASSES[straggler.classId].kind === 'capital');
    const gone = tornAt + ripSeconds(ship);
    assert.ok(gone <= INTRO.fall.seconds - INTRO.fall.dark - 0.3, 'the last of it is seen before the picture darkens');
});

test('in the system\'s fall every ship is torn apart before the picture is black', () => {
    const { fall } = OUTRO;
    const last = fall.tearing[1] * fall.seconds;
    // The last to go are the nearest, and those are the small ones (BattleRoyalePresenter.stageFleets).
    assert.ok(last + ripSeconds(doomed('dart')) <= fall.seconds - fall.dark * 0.5);
});
