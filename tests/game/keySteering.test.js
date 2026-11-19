import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { InputController, KEY_STEERING_ACTION } from '../../src/game/input/InputController.js';
import en from '../../src/game/i18n/en.js';
import zh from '../../src/game/i18n/zh.js';
import { GameSession, PHASE } from '../../src/game/state/GameSession.js';
import { STEERING, defaultSettings, loadSettings, saveSettings } from '../../src/game/state/saveGame.js';

/**
 * Steering on a computer: the mouse is a stick around the middle of the screen, and the arrow
 * keys steer too. An arrow key pressed in flight takes the steering over - from then on the
 * mouse does not steer (its buttons still fire) until the setting is given back in a menu.
 * First the input controller with stand-in events, then the session that keeps the setting.
 */

const storage = new Map();
globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
};
globalThis.HTMLInputElement = class {};
globalThis.HTMLTextAreaElement = class {};
globalThis.window = { innerWidth: 1600, innerHeight: 900 };

beforeEach(() => storage.clear());

const key = (code, more = {}) => ({ code, target: {}, repeat: false, preventDefault() {}, ...more });
const mouseAt = (clientX, clientY) => ({ pointerType: 'mouse', clientX, clientY });
const mouseButton = (button) => ({ pointerType: 'mouse', button });
/** The mouse well to the right of the middle and above it: a steady turn right and up. */
const OFF_CENTRE = mouseAt(800 + 200, 450 - 100);

/** An input controller wired the way the page wires it, to a stand-in for the session's settings. */
function createInput({ steering = STEERING.MOUSE, flying = true, invertY = false } = {}) {
    const state = { steering, flying, invertY, actions: [] };
    const input = new InputController({
        onAction: (action) => {
            state.actions.push(action);
            if (action === KEY_STEERING_ACTION) state.steering = STEERING.KEYS;
        },
        getInvertY: () => state.invertY,
        getThrottle: () => (state.flying ? 0.5 : null),
        getKeySteering: () => state.steering === STEERING.KEYS,
    });
    return { input, state };
}

test('each arrow key steers its own way, and lets go when it comes up', () => {
    const { input } = createInput();
    const expected = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    for (const [code, [yaw, pitch]] of Object.entries(expected)) {
        input.handleKeyDown(key(code));
        const controls = input.getControls();
        assert.deepEqual([controls.yaw, controls.pitch], [yaw, pitch], code);
        input.handleKeyUp(key(code));
    }
    const controls = input.getControls();
    assert.deepEqual([controls.yaw, controls.pitch], [0, 0], 'no key down, no turn');
});

test('the mouse steers until an arrow key is pressed; after that it does not', () => {
    const { input, state } = createInput();
    input.handlePointerMove(OFF_CENTRE);
    let controls = input.getControls();
    assert.ok(controls.yaw > 0.3 && controls.pitch > 0.1, 'the mouse is a stick around the middle of the screen');

    input.handleKeyDown(key('ArrowLeft'));
    assert.deepEqual(state.actions, [KEY_STEERING_ACTION], 'the keyboard asks for the steering');
    controls = input.getControls();
    assert.deepEqual([controls.yaw, controls.pitch], [-1, 0], 'the key alone: nothing of the mouse is left in the turn');

    input.handleKeyUp(key('ArrowLeft'));
    controls = input.getControls();
    assert.deepEqual([controls.yaw, controls.pitch], [0, 0], 'the mouse resting off-centre no longer turns the ship');

    input.handlePointerMove(mouseAt(100, 800));
    controls = input.getControls();
    assert.deepEqual([controls.yaw, controls.pitch], [0, 0], 'nor does moving it');
});

test('the steering is asked for once, not on every press or while a key repeats', () => {
    const { input, state } = createInput();
    input.handleKeyDown(key('ArrowUp'));
    input.handleKeyDown(key('ArrowUp', { repeat: true }));
    input.handleKeyUp(key('ArrowUp'));
    input.handleKeyDown(key('ArrowRight'));
    assert.deepEqual(state.actions, [KEY_STEERING_ACTION]);
});

test('only the arrow keys take the steering: flying with W, A, S, D and the mouse stays as it was', () => {
    const { input, state } = createInput();
    input.handlePointerMove(OFF_CENTRE);
    for (const code of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ShiftLeft', 'KeyF', 'Space']) input.handleKeyDown(key(code));
    assert.deepEqual(state.actions, []);
    assert.ok(input.getControls().yaw > 0.3, 'the mouse still steers');
});

test('an arrow key pressed with no ship to fly (a menu, shot down) changes nothing', () => {
    const { input, state } = createInput({ flying: false });
    input.handleKeyDown(key('ArrowDown'));
    assert.deepEqual(state.actions, []);
    assert.equal(state.steering, STEERING.MOUSE);
});

test('with the keys steering, the mouse buttons still fire and the other keys still work', () => {
    const { input, state } = createInput({ steering: STEERING.KEYS });
    input.handlePointerMove(OFF_CENTRE);
    input.handlePointerDown(mouseButton(0));
    input.handlePointerDown(mouseButton(2));
    input.handleKeyDown(key('KeyD'));
    input.handleKeyDown(key('KeyW'));
    input.handleKeyDown(key('KeyR'));
    input.handleKeyDown(key('KeyT'));
    input.handleKeyDown(key('Escape'));
    const controls = input.getControls();
    assert.equal(controls.firePrimary, true, 'left button: beams');
    assert.equal(controls.fireSecondary, true, 'right button: torpedo');
    assert.equal(controls.roll, 1);
    assert.equal(controls.throttle, 1);
    assert.deepEqual([controls.yaw, controls.pitch], [0, 0]);
    assert.deepEqual(state.actions, ['targetCrosshair', 'cycleTarget', 'pause'], 'locking and the pause menu are as before');
    input.handlePointerUp(mouseButton(0));
    assert.equal(input.getControls().firePrimary, false);
});

test('given back to the mouse, the steering is where the mouse really is', () => {
    const { input, state } = createInput({ steering: STEERING.KEYS });
    input.handlePointerMove(OFF_CENTRE);
    assert.equal(input.getControls().yaw, 0);
    state.steering = STEERING.MOUSE;
    const controls = input.getControls();
    assert.ok(controls.yaw > 0.3 && controls.pitch > 0.1, 'the mouse was followed all along');
    state.invertY = true;
    assert.ok(input.getControls().pitch < -0.1, 'and "invert pitch" still turns it over');
});

test('the on-screen stick of a touch screen is not the mouse: it steers whatever the setting', () => {
    const { input } = createInput({ steering: STEERING.KEYS });
    input.setTouchStick(0.5, -0.25);
    const controls = input.getControls();
    assert.deepEqual([controls.yaw, controls.pitch], [0.5, -0.25]);
});

test('in a headset an arrow key does not touch the setting (the mouse does not steer there anyway)', () => {
    const { input, state } = createInput();
    input.setXRControls({ yaw: 0, pitch: 0, roll: 0, throttle: 0 });
    input.handleKeyDown(key('ArrowLeft'));
    assert.deepEqual(state.actions, []);
});

// ---- The session keeps the choice ----------------------------------------------------------

function createSession(settings = {}) {
    const ui = {};
    const session = new GameSession({
        ui: { set: (partial) => Object.assign(ui, partial) },
        settings: { ...defaultSettings(), locale: 'en', muted: true, tutorial: false, ...settings },
    });
    return { session, ui };
}

test('the session switches the setting to the keys, saves it and says so once', () => {
    const { session, ui } = createSession();
    session.newGame();
    assert.equal(session.phase, PHASE.PLAYING);
    assert.equal(session.settings.steering, STEERING.MOUSE);

    session.handleAction(KEY_STEERING_ACTION);
    assert.equal(session.settings.steering, STEERING.KEYS);
    assert.equal(ui.settings.steering, STEERING.KEYS, 'the menus show it');
    assert.equal(ui.toast.key, 'ui.steeringTaken');
    assert.equal(loadSettings().steering, STEERING.KEYS, 'and it is remembered for the next visit');

    ui.toast = null;
    session.handleAction(KEY_STEERING_ACTION);
    assert.equal(ui.toast, null, 'nothing is said a second time');

    session.updateSettings({ steering: STEERING.MOUSE });
    assert.equal(loadSettings().steering, STEERING.MOUSE, 'the menu row gives the mouse back');
});

test('a new pilot starts with the mouse steering, and a steering setting that makes no sense is put back to it', () => {
    assert.equal(defaultSettings().steering, STEERING.MOUSE);
    assert.equal(loadSettings().steering, STEERING.MOUSE, 'nothing saved yet');
    saveSettings({ steering: 'gamepad' });
    assert.equal(loadSettings().steering, STEERING.MOUSE);
    saveSettings({ steering: STEERING.KEYS });
    assert.equal(loadSettings().steering, STEERING.KEYS);
});

test('the words for it exist in both languages', () => {
    for (const texts of [en, zh]) {
        for (const textKey of ['ui.steering', 'ui.steering.mouse', 'ui.steering.keys', 'ui.steeringHint.mouse', 'ui.steeringHint.keys', 'ui.steeringTaken']) {
            assert.equal(typeof texts[textKey], 'string', textKey);
        }
    }
});
