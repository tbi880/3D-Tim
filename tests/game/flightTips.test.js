import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { PURSUIT_TIP, TUTORIAL_ACTION, TUTORIAL_PLATFORM, TUTORIAL_TIPS } from '../../src/game/config/tutorial.js';
import { STORAGE_KEYS } from '../../src/game/config/gameConfig.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import en from '../../src/game/i18n/en.js';
import zh from '../../src/game/i18n/zh.js';
import { GameSession, PHASE } from '../../src/game/state/GameSession.js';
import { PursuitWatch } from '../../src/game/state/PursuitWatch.js';
import { loadSettings, saveSettings } from '../../src/game/state/saveGame.js';
import { TUTORIAL_STATE } from '../../src/game/state/Tutorial.js';
import { FIGURE_SIZE, TIP_FIGURES } from '../../src/game/ui/tipFigures.js';

/**
 * The flight tips: the one about an enemy that out-turns the pilot (state/PursuitWatch.js says
 * when it is due, state/FlightTips.js shows it once, state/Tutorial.js puts its card up).
 *
 * The enemy in these tests is held where the test wants it, frame after frame, relative to the
 * pilot's ship: "always 90 degrees to the right" is an enemy that turns as fast as the pilot does.
 */

const storage = new Map();
globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
};

const STEP = 1 / 30;
const IDLE = Object.freeze({ yaw: 0, pitch: 0, roll: 0, throttle: 0, throttleTarget: null, boost: false, firePrimary: false, fireSecondary: false });
const HARD_RIGHT = Object.freeze({ ...IDLE, yaw: 1 });

/** Where to hold a ship, in the pilot's own axes: x to the right, y up, z astern (metres). */
const RIGHT = Object.freeze([900, 0, 0]);
const AHEAD = Object.freeze([0, 0, -900]);

/** Puts `ship` at `local` (the pilot's axes) from the pilot's ship, standing still. */
function hold(world, ship, local) {
    ship.position.copy(new Vector3(...local).applyQuaternion(world.player.quaternion)).add(world.player.position);
    ship.velocity.set(0, 0, 0);
}

/** An enemy that fires at nobody, so that only the pilot's flying is under test. */
const spawnQuarry = (world) => world.spawnShip('raider', { position: [0, 0, -900], facing: [0, 0, 1], weaponsOnline: false });

/** A world with the pilot's ship and one enemy in it, and a watch on it. */
function createChase(playerShip = 'kestrel') {
    const world = new World({ difficultyId: 'captain' });
    world.spawnShip(playerShip, { position: [0, 0, 0], facing: [0, 0, -1] });
    world.player.throttle = 0;
    const quarry = spawnQuarry(world);
    const watch = new PursuitWatch();
    /**
     * Flies `seconds` on `controls`; `place(world)` puts the enemy where it belongs before each frame.
     * @returns {number | null} the seconds flown when the tip fell due, or null if it never did
     */
    const fly = (seconds, controls, place) => {
        let dueAt = null;
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) {
            place?.(world);
            world.update(STEP, controls);
            place?.(world);
            if (watch.update(world, controls, STEP) && dueAt === null) dueAt = elapsed + STEP;
        }
        return dueAt;
    };
    return { world, quarry, watch, fly };
}

test('an enemy that stays off the nose however hard the pilot turns: the tip is due after three seconds', () => {
    const { quarry, fly } = createChase();
    const dueAt = fly(5, HARD_RIGHT, (world) => hold(world, quarry, RIGHT));
    assert.ok(dueAt !== null, 'the tip fell due');
    assert.ok(dueAt >= PURSUIT_TIP.seconds && dueAt < PURSUIT_TIP.seconds + 0.2, `at ${dueAt} s`);
});

test('turning about to face an enemy that sits still is no chase, however slowly it is done', () => {
    for (const playerShip of ['kestrel', 'bulwark']) {
        const { world, quarry, fly } = createChase(playerShip);
        // (Dead astern and standing still in space: half the stick takes far more than three seconds to come round.)
        const astern = new Vector3(0, 0, 900).add(world.player.position);
        let nearest = Math.PI;
        const dueAt = fly(30, { ...IDLE, yaw: 0.6 }, () => {
            quarry.position.copy(astern);
            quarry.velocity.set(0, 0, 0);
            const toQuarry = quarry.position.clone().sub(world.player.position).normalize();
            nearest = Math.min(nearest, new Vector3(0, 0, -1).applyQuaternion(world.player.quaternion).angleTo(toQuarry));
        });
        assert.equal(dueAt, null, playerShip);
        assert.ok(nearest < 0.1, `${playerShip}: the nose came round to it`);
    }
});

test('no tip for a pilot who is not turning after the enemy', () => {
    const cases = {
        'stick let go': IDLE,
        'stick barely over': { ...IDLE, yaw: PURSUIT_TIP.stick - 0.1 },
        'turning away from it': { ...IDLE, yaw: -1 },
        'turning across it': { ...IDLE, pitch: 1 },
    };
    for (const [name, controls] of Object.entries(cases)) {
        const { quarry, fly } = createChase();
        assert.equal(fly(8, controls, (world) => hold(world, quarry, RIGHT)), null, name);
    }
});

test('no tip while there is an enemy in the ring to fire at, or the enemy is too far off to be the fight', () => {
    const inRing = createChase();
    const other = spawnQuarry(inRing.world);
    assert.equal(inRing.fly(8, HARD_RIGHT, (world) => {
        hold(world, inRing.quarry, RIGHT);
        hold(world, other, AHEAD);
    }), null, 'something to fire at');

    const far = createChase();
    assert.equal(far.fly(8, HARD_RIGHT, (world) => hold(world, far.quarry, [9000, 0, 0])), null, 'too far off');
});

test('letting go of the stick for a moment does not start the three seconds over', () => {
    const { quarry, fly } = createChase();
    const place = (world) => hold(world, quarry, RIGHT);
    assert.equal(fly(2, HARD_RIGHT, place), null);
    assert.equal(fly(0.5, IDLE, place), null);
    const dueAt = fly(3, HARD_RIGHT, place);
    assert.ok(dueAt !== null && dueAt < 2, `due ${dueAt} s after taking the stick again`);
});

// ---- In a session -------------------------------------------------------------------------

function createSession(settings = {}) {
    const ui = {};
    const session = new GameSession({
        ui: { set: (partial) => Object.assign(ui, partial) },
        settings: { locale: 'en', difficulty: 'captain', playerShip: 'kestrel', muted: true, invertY: false, tutorial: false, ...settings },
    });
    session.newGame();
    session.world.player.throttle = 0;
    const quarry = spawnQuarry(session.world);
    /** Flies `seconds` hard to the right after an enemy that stays 90 degrees to the right. */
    const chase = (seconds, controls = HARD_RIGHT) => {
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) {
            session.comms.skip();
            hold(session.world, quarry, RIGHT);
            session.update(STEP, controls);
        }
    };
    return { session, ui, quarry, chase };
}

test('the tip stops the game once, is remembered, and never comes back', () => {
    storage.clear();
    const { session, ui, chase } = createSession();
    chase(2.5);
    assert.equal(ui.tutorial, null, 'not yet');
    chase(1);
    assert.deepEqual(
        { id: ui.tutorial?.id, tip: ui.tutorial?.tip, kind: ui.tutorial?.kind, state: ui.tutorial?.state, platform: ui.tutorial?.platform },
        { id: 'pursuit', tip: true, kind: 'info', state: TUTORIAL_STATE.ASK, platform: TUTORIAL_PLATFORM.DESKTOP },
    );
    assert.equal(session.tutorial.frozen, true);
    assert.equal(session.tutorial.awaitsNext, true, 'in a headset A answers it');
    assert.deepEqual(session.settings.tipsSeen, ['pursuit']);
    assert.deepEqual(JSON.parse(storage.get(STORAGE_KEYS.settings)).tipsSeen, ['pursuit'], 'remembered on the device');
    assert.equal(session.settings.tutorial, false, 'the tutorial setting is not touched');

    // The game stands still behind the card, whatever the pilot holds, until they say they have read it.
    const time = session.world.time;
    chase(1);
    assert.equal(session.world.time, time);
    assert.equal(ui.tutorial?.id, 'pursuit');
    session.handleAction(TUTORIAL_ACTION.NEXT);
    assert.equal(ui.tutorial, null);
    assert.equal(session.tutorial.frozen, false);
    assert.equal(session.phase, PHASE.PLAYING);

    chase(10);
    assert.equal(ui.tutorial, null, 'shown once');
    assert.ok(session.world.time > time, 'the game went on');

    // Another visit, the settings read back from the device: still not shown.
    const again = createSession(loadSettings());
    again.chase(6);
    assert.equal(again.ui.tutorial, null);
});

test('Enter and "skip tutorial" both just close the tip; a headset or a phone gets the same card', () => {
    for (const action of ['skip', TUTORIAL_ACTION.SKIP]) {
        const { session, ui, chase } = createSession();
        chase(3.5);
        assert.equal(ui.tutorial?.id, 'pursuit');
        // (Putting a headset on with the card up keeps it, named for the new hands.)
        session.tutorial.setVR(true);
        assert.equal(ui.tutorial?.id, 'pursuit');
        assert.equal(ui.tutorial.platform, TUTORIAL_PLATFORM.VR);
        chase(0.5);
        session.handleAction(action);
        assert.equal(ui.tutorial, null, action);
        assert.equal(session.settings.tutorial, false);
        assert.equal(ui.toast ?? null, null, 'no "tutorial switched off" notice');
    }
});

test('a hit by the pilot on an enemy starts the three seconds over', () => {
    const { session, ui, quarry, chase } = createSession();
    chase(2.5);
    session.world.events.emit(GAME_EVENTS.HIT, { target: quarry, position: quarry.position, shield: true, amount: 1, source: session.world.player });
    chase(2.5);
    assert.equal(ui.tutorial, null, 'five seconds of turning, but a hit half way');
    chase(1);
    assert.equal(ui.tutorial?.id, 'pursuit');
});

test('somebody else\'s hit, or the pilot\'s on a friend, is not the pilot hitting the enemy', () => {
    const { session, ui, quarry, chase } = createSession();
    chase(2.5);
    const { player } = session.world;
    session.world.events.emit(GAME_EVENTS.HIT, { target: player, position: player.position, shield: true, amount: 1, source: quarry });
    session.world.events.emit(GAME_EVENTS.HIT, { target: quarry, position: quarry.position, shield: true, amount: 1 });
    chase(1);
    assert.equal(ui.tutorial?.id, 'pursuit');
});

test('the tip waits for the first-flight tutorial, and for the helm to be the pilot\'s', () => {
    // Tutorial on, in the prologue: the pilot is still being taught to steer.
    const learning = createSession({ tutorial: true });
    learning.session.tutorial.cancel();
    assert.equal(learning.session.director.scene.chapterId, null);
    learning.session.director.scene.chapterId = 'prologue';
    assert.equal(learning.session.tips.held, true);
    // (Switched back on in a later chapter, where it has nothing to teach, it holds nothing up.)
    learning.session.director.scene.chapterId = 'forge';
    assert.equal(learning.session.tips.held, false);

    const { session, ui, chase } = createSession();
    session.director.scene.chapterId = 'prologue';
    assert.equal(session.tips.held, false, 'tutorial done or skipped');
    session.world.controlsLocked = true;
    chase(5);
    assert.equal(ui.tutorial, null, 'the story has the helm');
    session.world.controlsLocked = false;
    session.beginPlayback('test');
    chase(5);
    assert.equal(ui.tutorial, null, 'a recording is being played back');
    session.endPlayback();
    chase(3.5);
    assert.equal(ui.tutorial?.id, 'pursuit');
});

test('a tip does not cut into a tutorial step, and there are none in a match', () => {
    const { session, ui } = createSession({ tutorial: true });
    session.tutorial.cancel();
    session.tutorial.begin(['objective']);
    assert.equal(ui.tutorial?.id, 'objective');
    assert.equal(session.tutorial.showTip('pursuit'), false);
    assert.equal(ui.tutorial?.id, 'objective');
    session.tutorial.cancel();
    assert.equal(session.tutorial.showTip('nonsense'), false);
    assert.equal(session.tutorial.showTip('pursuit'), true);
    session.tutorial.cancel();
    session.match = { update() {}, dispose() {}, missionHud: () => ({}) };
    assert.equal(session.tutorial.showTip('pursuit'), false);
    session.match = null;
});

test('switching the tutorial back on forgets the tips shown, so they can be shown again', () => {
    storage.clear();
    const { session, ui, chase } = createSession();
    chase(3.5);
    session.handleAction(TUTORIAL_ACTION.NEXT);
    assert.deepEqual(session.settings.tipsSeen, ['pursuit']);
    session.updateSettings({ tutorial: true });
    assert.deepEqual(session.settings.tipsSeen, []);
    assert.deepEqual(loadSettings().tipsSeen, []);
    // (The tutorial has nothing to teach outside the prologue: the tip is free to come up.)
    session.director.scene.chapterId = 'forge';
    chase(3.5);
    assert.equal(ui.tutorial?.id, 'pursuit');
    assert.equal(ui.tutorial.tip, true);
});

test('the list of tips shown survives settings that make no sense', () => {
    storage.clear();
    assert.deepEqual(loadSettings().tipsSeen, [], 'a new pilot has seen none');
    saveSettings({ tipsSeen: 'pursuit' });
    assert.deepEqual(loadSettings().tipsSeen, []);
    saveSettings({ tipsSeen: ['pursuit', 7, null] });
    assert.deepEqual(loadSettings().tipsSeen, ['pursuit']);
});

test('every tip has its words in both languages, for every kind of controls', () => {
    for (const dictionary of [en, zh]) {
        for (const tipId of Object.keys(TUTORIAL_TIPS)) {
            assert.ok(dictionary[`tutorial.${tipId}.title`], `tutorial.${tipId}.title`);
            assert.ok(dictionary[`tutorial.${tipId}.text`], `tutorial.${tipId}.text`);
        }
        for (const key of ['tutorial.tipHeader', 'tutorial.gotIt', 'tutorial.tipHint', 'tutorial.tipHint.touch', 'tutorial.tipHint.vr']) {
            assert.ok(dictionary[key], key);
        }
    }
});

test('every tip\'s picture is whole: shapes both renderers can draw, inside its box, with its words in both languages', () => {
    const [width, height] = FIGURE_SIZE;
    for (const [tipId, tip] of Object.entries(TUTORIAL_TIPS)) {
        if (!tip.figure) continue;
        const shapes = TIP_FIGURES[tip.figure];
        assert.ok(Array.isArray(shapes) && shapes.length > 0, `${tipId}: its picture exists`);
        for (const shape of shapes) {
            const where = `${tip.figure}: ${JSON.stringify(shape)}`;
            if (shape.kind === 'path') {
                // (Only what an SVG path and a canvas Path2D both read: commands and plain numbers.)
                assert.match(shape.d, /^M[-\d., MLHVAQZ]+$/, where);
                assert.ok(shape.fill || shape.stroke, where);
                // Every number of a path is a coordinate, a radius or a flag: none may leave the box.
                for (const number of shape.d.match(/-?\d+(\.\d+)?/g)) {
                    assert.ok(Number(number) >= 0 && Number(number) <= width, where);
                }
            } else if (shape.kind === 'circle') {
                assert.ok(shape.x - shape.r >= 0 && shape.x + shape.r <= width && shape.y - shape.r >= 0 && shape.y + shape.r <= height, where);
                assert.ok(shape.fill || shape.stroke, where);
            } else {
                assert.equal(shape.kind, 'text', where);
                assert.ok(shape.x >= 0 && shape.x <= width && shape.y >= shape.size * 0.7 && shape.y <= height, where);
                assert.ok(shape.size >= 10 && shape.fill, where);
                assert.ok([undefined, 'middle', 'end'].includes(shape.anchor), where);
                if (shape.key) {
                    for (const dictionary of [en, zh]) assert.ok(dictionary[shape.key], shape.key);
                } else {
                    assert.ok(shape.text, where);
                }
            }
        }
        // The steps the words count are on the picture, in order.
        const numbers = shapes.filter((shape) => shape.kind === 'text' && shape.text).map((shape) => shape.text);
        for (const dictionary of [en, zh]) {
            const counted = ['①', '②', '③'].filter((mark) => dictionary[`tutorial.${tipId}.text`].includes(mark)).length;
            assert.deepEqual(numbers, Array.from({ length: counted }, (_, index) => String(index + 1)), tipId);
        }
    }
});
