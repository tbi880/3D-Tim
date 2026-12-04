import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE } from '../../src/game/config/battleRoyale.js';
import { FACTION, PLAYER } from '../../src/game/config/gameConfig.js';
import { PLAYER_SHIPS } from '../../src/game/config/playerShips.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { forwardOf, lookRotation, upOf } from '../../src/game/core/math.js';
import { Ship } from '../../src/game/core/Ship.js';
import { AutoHelm } from '../../src/game/core/systems/autoHelm.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { IDLE_CONTROLS, helmRates, updatePlayerFlight } from '../../src/game/core/systems/playerFlight.js';
import en from '../../src/game/i18n/en.js';
import zh from '../../src/game/i18n/zh.js';
import { InputController } from '../../src/game/input/InputController.js';
import { MATCH_ACTION, MATCH_PANEL } from '../../src/game/modes/battleRoyale/BattleRoyalePresenter.js';
import { quantizeControls } from '../../src/game/net/codec/inputPacket.js';
import { createTestMatch } from './support/matchHarness.js';

/**
 * A docked ship is held nose to the station's door. When the station lets go of it - taken, or
 * the pilot letting go - the pilot's device turns it about by itself, nose out along the lane it
 * came in by, by holding its stick: so no faster than that ship turns. The pilot takes the helm
 * back by steering. First the helm alone, then the pilot's hands as a device reports them,
 * then a whole match.
 */

const TUNING = BATTLE_ROYALE.station.noseOut;
const DEG = Math.PI / 180;
const STEP = 1 / 60;
const LANE = new Vector3(0.3, 0.1, 1).normalize();
/** How a docked ship is held, and the way out. */
const BERTH = lookRotation(LANE, new Quaternion());
const OUT = lookRotation(LANE.clone().negate(), new Quaternion());
const CLASS_IDS = PLAYER_SHIPS.map((ship) => ship.classId);

function berthed(classId, attitude = BERTH) {
    const ship = new Ship(classId, SHIP_CLASSES[classId]);
    ship.quaternion.copy(attitude);
    ship.throttle = 0;
    return ship;
}

/**
 * Flies `ship` under `helm` the way a device does (the stick rounded as it is sent to the host)
 * until the helm is let go, the turn is done, or `limit` seconds have passed.
 * @returns {{ seconds: number, peak: { pitch: number, yaw: number, roll: number }, overshoot: number }}
 *   `peak`: the fastest it turned about each axis, as a share of that ship's own rate; `overshoot`: radians past the heading
 */
function turn(ship, helm, { controls = () => IDLE_CONTROLS, limit = 40, until = () => helm.settled } = {}) {
    const rates = helmRates(ship.cls, {});
    const peak = { pitch: 0, yaw: 0, roll: 0 };
    const sent = {};
    let seconds = 0;
    let closest = Infinity;
    let overshoot = 0;
    while (seconds < limit && helm.engaged && !until(seconds)) {
        const flown = quantizeControls(helm.steer(ship, controls(seconds), STEP), sent);
        updatePlayerFlight({}, ship, flown, STEP);
        seconds += STEP;
        peak.pitch = Math.max(peak.pitch, Math.abs(ship.angularVelocity.x) / rates.pitch);
        peak.yaw = Math.max(peak.yaw, Math.abs(ship.angularVelocity.y) / rates.yaw);
        peak.roll = Math.max(peak.roll, Math.abs(ship.angularVelocity.z) / rates.roll);
        const left = ship.quaternion.angleTo(helm.heading);
        if (left < closest) closest = left;
        else overshoot = Math.max(overshoot, left - closest);
    }
    return { seconds, peak, overshoot };
}

test('every ship turns about as fast as its own helm turns it - never faster - and ends nose out, wings level', () => {
    const times = {};
    for (const classId of CLASS_IDS) {
        const ship = berthed(classId);
        const helm = new AutoHelm(TUNING);
        helm.engage(ship, OUT);
        assert.equal(helm.turning, true);
        const { seconds, peak, overshoot } = turn(ship, helm);
        const halfCircle = Math.PI / helmRates(ship.cls, {}).yaw;

        assert.equal(helm.settled, true, `${classId}: it gets there`);
        assert.equal(helm.turning, false);
        assert.ok(forwardOf(ship.quaternion, new Vector3()).angleTo(LANE.clone().negate()) < 2 * DEG, `${classId}: nose out along the lane`);
        assert.ok(upOf(ship.quaternion, new Vector3()).angleTo(upOf(OUT, new Vector3())) < 2 * DEG, `${classId}: the right way up`);
        assert.ok(peak.yaw <= 1.0001, `${classId}: never faster than its own yaw rate (${peak.yaw})`);
        assert.ok(peak.yaw > 0.99, `${classId}: and as fast as that in the middle of the turn`);
        assert.ok(peak.pitch < 0.02 && peak.roll < 0.02, `${classId}: a flat turn - no pitching, no rolling`);
        assert.ok(seconds >= halfCircle, `${classId}: half a circle cannot take less than its turn rate allows`);
        assert.ok(seconds < halfCircle + 1.5, `${classId}: ${seconds.toFixed(2)} s for a half circle of ${halfCircle.toFixed(2)} s`);
        assert.ok(overshoot < 3 * DEG, `${classId}: it does not swing past (${(overshoot / DEG).toFixed(2)} deg)`);
        times[classId] = seconds;
    }
    assert.ok(times.swift < times.peregrine && times.peregrine < times.kestrel && times.kestrel < times.shrike && times.shrike < times.bulwark,
        `the nimble ones first, the Bulwark last: ${JSON.stringify(times)}`);
    assert.ok(times.bulwark > 3 * times.swift);
});

test('the turn starts gently and ends gently: the hull speeds up into it and slows down out of it', () => {
    const ship = berthed('kestrel');
    const helm = new AutoHelm(TUNING);
    helm.engage(ship, OUT);
    const rate = helmRates(ship.cls, {}).yaw;
    turn(ship, helm, { until: (seconds) => seconds >= 0.1 });
    assert.ok(Math.abs(ship.angularVelocity.y) < rate * 0.5, 'not at full rate at once');
    turn(ship, helm, { until: (seconds) => seconds >= 1 });
    assert.ok(Math.abs(ship.angularVelocity.y) > rate * 0.95, 'at full rate in the middle');
    turn(ship, helm, { until: () => ship.quaternion.angleTo(OUT) < 5 * DEG });
    assert.ok(Math.abs(ship.angularVelocity.y) < rate * 0.5, 'slowing as the lane comes round');
});

test('a ship let go before it was drawn straight is turned the short way, and still ends level', () => {
    for (const classId of CLASS_IDS) {
        const askew = BERTH.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0.5).normalize(), 0.9));
        const ship = berthed(classId, askew);
        const before = ship.quaternion.angleTo(OUT);
        const helm = new AutoHelm(TUNING);
        helm.engage(ship, OUT);
        const { peak } = turn(ship, helm);
        assert.equal(helm.settled, true, classId);
        assert.ok(ship.quaternion.angleTo(OUT) < 2 * DEG, classId);
        assert.ok(before > 90 * DEG, 'it had far to go');
        assert.ok(peak.yaw <= 1.0001 && peak.pitch <= 1.0001 && peak.roll <= 1.0001, `${classId}: within its own rates about every axis`);
    }
    // Straight behind is as near by either side: it goes by the side it already leans to.
    for (const [lean, side] of [[0.03, 'left'], [-0.03, 'right']]) {
        const ship = berthed('kestrel', BERTH.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), lean)));
        const helm = new AutoHelm(TUNING);
        helm.engage(ship, OUT);
        turn(ship, helm, { until: (seconds) => seconds >= 0.5 });
        // (Yaw to the right is a turn about the ship's "up" the negative way.)
        assert.equal(ship.angularVelocity.y > 0 ? 'left' : 'right', side);
    }
});

test('once on its heading the ship is kept there until the pilot steers; throttle, afterburner and guns are the pilot\'s all along', () => {
    const ship = berthed('kestrel');
    const helm = new AutoHelm(TUNING);
    helm.engage(ship, OUT);
    const held = { ...IDLE_CONTROLS, throttle: 1, boost: true, firePrimary: true, fireSecondary: true, throttleTarget: 0.8 };
    const flown = helm.steer(ship, held, STEP);
    assert.deepEqual(
        [flown.throttle, flown.boost, flown.firePrimary, flown.fireSecondary, flown.throttleTarget],
        [1, true, true, true, 0.8],
    );
    assert.notEqual(flown.yaw, 0, 'only the stick is held');

    turn(ship, helm);
    assert.equal(helm.settled, true);
    turn(ship, helm, { limit: 20, until: () => false });
    assert.equal(helm.engaged, true, 'still held, however long nobody steers');
    assert.ok(ship.quaternion.angleTo(OUT) < 1 * DEG);

    const steering = { ...IDLE_CONTROLS, pitch: 0.4 };
    assert.equal(helm.steer(ship, steering, STEP), steering, 'the pilot\'s own controls, untouched');
    assert.equal(helm.engaged, false);
    assert.equal(helm.takenBack, false, 'the turn was done: nothing was interrupted');
});

test('the pilot takes the helm back in the middle of the turn by steering - and it is not taken again', () => {
    for (const axis of ['yaw', 'pitch', 'roll']) {
        const ship = berthed('bulwark');
        const helm = new AutoHelm(TUNING);
        helm.engage(ship, OUT);
        turn(ship, helm, { until: (seconds) => seconds >= 2 });
        assert.equal(helm.turning, true);
        const steering = { ...IDLE_CONTROLS, [axis]: -0.3 };
        assert.equal(helm.steer(ship, steering, STEP), steering, axis);
        assert.equal(helm.engaged, false);
        assert.equal(helm.takenBack, true);
        assert.equal(helm.steer(ship, IDLE_CONTROLS, STEP), IDLE_CONTROLS, 'letting go of the stick does not hand it back');
        assert.ok(ship.quaternion.angleTo(OUT) > 90 * DEG, 'the ship is where the pilot took it');
    }
    // Throttle and triggers are not steering.
    const ship = berthed('kestrel');
    const helm = new AutoHelm(TUNING);
    helm.engage(ship, OUT);
    turn(ship, helm, { controls: () => ({ ...IDLE_CONTROLS, throttle: 1, boost: true, firePrimary: true }) });
    assert.equal(helm.settled, true);
});

test('another ship than the one taken in hand is not turned, and a hull that does not answer is given up', () => {
    const ship = berthed('kestrel');
    const helm = new AutoHelm(TUNING);
    helm.engage(ship, OUT);
    const next = berthed('kestrel');
    assert.equal(helm.steer(next, IDLE_CONTROLS, STEP), IDLE_CONTROLS);
    assert.equal(helm.engaged, false);

    // A helm a black hole has: the stick is held over, and nothing comes of it.
    helm.engage(ship, OUT);
    const patience = (Math.PI / helmRates(ship.cls, {}).yaw) * TUNING.patience + TUNING.grace;
    let seconds = 0;
    while (helm.engaged && seconds < patience + 5) {
        helm.steer(ship, IDLE_CONTROLS, STEP);
        seconds += STEP;
    }
    assert.equal(helm.engaged, false);
    assert.ok(Math.abs(seconds - patience) < 0.1, `given up after ${patience.toFixed(1)} s`);
});

// ---- The pilot's hands, as a device reports them (input/InputController.js) ------------------------

globalThis.HTMLInputElement ??= class {};
globalThis.HTMLTextAreaElement ??= class {};
globalThis.window ??= { innerWidth: 1600, innerHeight: 900 };

const key = (code) => ({ code, target: {}, repeat: false, preventDefault() {} });
const mouseAt = (clientX, clientY) => ({ pointerType: 'mouse', clientX, clientY });

function createInput({ keySteering = false, invertY = false } = {}) {
    const state = { keySteering };
    const input = new InputController({
        onAction: () => {},
        getInvertY: () => invertY,
        getThrottle: () => 0.5,
        getKeySteering: () => state.keySteering,
    });
    return { input, state };
}

test('a device says what the pilot\'s hands are doing: a key or a stick is a hand on the helm, a mouse is only where it is', () => {
    const { input, state } = createInput();
    assert.deepEqual(input.getControls().steer, { direct: false, pointerX: 0, pointerY: 0 });

    input.handlePointerMove(mouseAt(800 + 200, 450 - 100));
    let controls = input.getControls();
    assert.equal(controls.steer.direct, false, 'a mouse off centre steers, but is not a hand moving');
    assert.ok(controls.steer.pointerX > 0.3 && controls.steer.pointerY > 0.1);
    assert.equal(controls.yaw, controls.steer.pointerX);

    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD']) {
        const fresh = createInput().input;
        fresh.handleKeyDown(key(code));
        assert.equal(fresh.getControls().steer.direct, true, code);
        fresh.handleKeyUp(key(code));
        assert.equal(fresh.getControls().steer.direct, false, `${code} let go`);
    }
    for (const code of ['KeyW', 'KeyS', 'ShiftLeft', 'KeyF', 'Space']) {
        const fresh = createInput().input;
        fresh.handleKeyDown(key(code));
        assert.equal(fresh.getControls().steer.direct, false, `${code} does not steer`);
    }

    // The touch stick, and a headset's controllers.
    input.setTouchStick(0, 0.2);
    assert.equal(input.getControls().steer.direct, true);
    input.setTouchStick(0, 0);
    assert.equal(input.getControls().steer.direct, false);
    input.setXRControls({ yaw: 0, pitch: 0, roll: 0, throttle: 0.6, boost: true, firePrimary: true, fireSecondary: false });
    controls = input.getControls();
    assert.equal(controls.steer.direct, false, 'throttle and triggers are not steering');
    assert.deepEqual([controls.steer.pointerX, controls.steer.pointerY], [0, 0], 'in a headset the mouse does not steer');
    input.setXRControls({ yaw: 0, pitch: 0, roll: -0.5, throttle: 0, boost: false, firePrimary: false, fireSecondary: false });
    assert.equal(input.getControls().steer.direct, true);
    input.setXRControls(null);

    // With the arrow keys in charge the mouse has no stick at all.
    state.keySteering = true;
    controls = input.getControls();
    assert.deepEqual([controls.steer.pointerX, controls.steer.pointerY, controls.steer.direct], [0, 0, false]);
});

test('a mouse resting off centre does not take the helm back; moving it does, and so does any key or stick at once', () => {
    const start = (input) => {
        const ship = berthed('kestrel');
        const helm = new AutoHelm(TUNING);
        helm.engage(ship, OUT);
        const fly = (seconds) => turn(ship, helm, { controls: () => input.getControls(), until: (elapsed) => elapsed >= seconds });
        return { ship, helm, fly };
    };

    // Resting well off centre, and trembling a little under the hand: the turn is flown to its end, and kept.
    let { input } = createInput();
    input.handlePointerMove(mouseAt(800 + 220, 450 - 90));
    let scene = start(input);
    scene.fly(1);
    input.handlePointerMove(mouseAt(800 + 226, 450 - 86));
    scene.fly(6);
    assert.equal(scene.helm.settled, true, 'nose out, in spite of where the mouse rests');
    assert.ok(scene.ship.quaternion.angleTo(OUT) < 2 * DEG);
    // Moved on purpose: the helm is the pilot's, with the mouse where it is.
    input.handlePointerMove(mouseAt(800 + 290, 450 - 90));
    const flown = scene.helm.steer(scene.ship, input.getControls(), STEP);
    assert.equal(scene.helm.engaged, false);
    assert.equal(flown.yaw, input.getControls().yaw);
    assert.ok(flown.yaw > 0.5);

    // Moved in the middle of the turn.
    ({ input } = createInput());
    scene = start(input);
    scene.fly(1);
    assert.equal(scene.helm.turning, true);
    input.handlePointerMove(mouseAt(800 - 150, 450));
    scene.fly(0.1);
    assert.equal(scene.helm.engaged, false);
    assert.equal(scene.helm.takenBack, true);

    // A key, the touch stick, a controller's stick: at once.
    const hands = [
        (device) => device.handleKeyDown(key('ArrowLeft')),
        (device) => device.handleKeyDown(key('KeyD')),
        (device) => device.setTouchStick(0.3, 0),
        (device) => device.setXRControls({ yaw: 0.4, pitch: 0, roll: 0, throttle: 0, boost: false, firePrimary: false, fireSecondary: false }),
    ];
    for (const hand of hands) {
        ({ input } = createInput());
        scene = start(input);
        scene.fly(1);
        hand(input);
        scene.fly(STEP);
        assert.equal(scene.helm.engaged, false);
    }

    // A window that had the pilot's eyes (no hands are reported under it) is shut with the mouse somewhere else: that is where it rests now.
    ({ input } = createInput());
    input.handlePointerMove(mouseAt(800 + 100, 450));
    scene = start(input);
    scene.fly(0.5);
    turn(scene.ship, scene.helm, { until: (elapsed) => elapsed >= 0.5 });
    input.handlePointerMove(mouseAt(800 - 300, 450 + 200));
    scene.fly(0.5);
    assert.equal(scene.helm.engaged, true, 'the mouse was moved to use the window, not to steer');
    input.handlePointerMove(mouseAt(800 - 200, 450 + 200));
    scene.fly(STEP);
    assert.equal(scene.helm.engaged, false);
});

// ---- A whole match ------------------------------------------------------------------------------

/** Ann at a planet with nothing else flying there, her device's presenter, and the host's word on her ship. */
function annAtAStation(start = {}) {
    const match = createTestMatch(['host', 'ann'], { start: { settings: { pace: 'quick', bots: 'none' }, ...start } });
    match.run(0.5);
    const [ann] = match.clients;
    const { mode } = match.server;
    const contestant = mode.contestants.get('ann');
    const place = mode.placeOf(contestant);
    for (const ship of [...place.zone.world.ships]) if (!ship.isPlayer && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
    const hostShip = () => match.server.pilots.get('ann').ship;
    const way = { out: forwardOf(place.station.ship.quaternion, new Vector3()), in: forwardOf(place.station.berthQuaternion, new Vector3()) };
    const nose = (ship = hostShip()) => forwardOf(ship.quaternion, new Vector3());
    const dock = () => {
        hostShip().position.copy(place.station.mouth);
        hostShip().velocity.set(0, 0, 0);
        match.run(0.3);
        ann.session.handleAction(MATCH_ACTION.DOCK);
    };
    return { match, ann, mode, contestant, place, hostShip, way, nose, dock, presenter: ann.match.presenter };
}

test('the way out is the station\'s own nose: back down the lane, the way ships that come back leave it', () => {
    const { place, way, mode } = annAtAStation();
    assert.ok(way.out.angleTo(way.in) > 179 * DEG, 'the opposite of how a docked ship is held');
    assert.ok(way.out.angleTo(mode.stationExit(place).facing) < 0.01 * DEG);
    // From the berth that way lies the far end of the approach lane, clear of the tower.
    const along = place.station.berth.clone().addScaledVector(way.out, 500);
    assert.ok(place.station.ship.solidDistance(along) > 200);
});

test('a station taken: the ship that took it is turned nose out by itself, on the host and on the pilot\'s screen, at its own turn rate', () => {
    const { match, ann, place, hostShip, way, nose, dock, presenter } = annAtAStation();
    dock();
    match.run(BATTLE_ROYALE.station.seconds - 1);
    assert.ok(ann.ui.match.you.dock.left > 0, 'still docked');
    assert.ok(nose().angleTo(way.in) < 1 * DEG, 'held nose to the door');
    assert.equal(presenter.noseOut.engaged, false, 'nothing turns it while the station has it');
    assert.equal(ann.session.missionHud().objective.key, 'mp.objective.docking');

    match.run(1.5);
    assert.equal(place.owner, ann.ui.match.you.faction, 'taken');
    assert.equal(presenter.noseOut.turning, true);
    assert.equal(ann.session.missionHud().objective.key, 'mp.objective.noseOut', 'the pilot is told what the ship is doing');

    // About a second in: turning at the Kestrel's own yaw rate, no faster.
    match.run(1);
    const rate = PLAYER.yawRate * (SHIP_CLASSES.kestrel.handling?.turn ?? 1);
    assert.ok(Math.abs(hostShip().angularVelocity.y) > rate * 0.9 && Math.abs(hostShip().angularVelocity.y) <= rate * 1.001);

    match.run(Math.PI / rate + 1);
    assert.ok(nose().angleTo(way.out) < 2 * DEG, 'nose out, as the host has it');
    assert.ok(nose(ann.world.player).angleTo(way.out) < 2 * DEG, 'and as the pilot sees it');
    assert.ok(hostShip().position.distanceTo(place.station.berth) < 5, 'turned where it stood');
    assert.equal(presenter.noseOut.settled, true);
    assert.notEqual(ann.session.missionHud().objective.key, 'mp.objective.noseOut', 'the line goes when the turn is done');

    // The pilot opens the throttle: straight out down the lane, clear of the station.
    ann.controls.throttleTarget = 1;
    match.run(4);
    const gone = hostShip().position.clone().sub(place.station.berth);
    assert.ok(gone.length() > 200);
    assert.ok(gone.angleTo(way.out) < 2 * DEG, 'out along the lane');
    assert.equal(hostShip().hullFraction, 1);
});

test('letting go by hand turns the ship out as well; steering takes the helm back, and the ship is the pilot\'s from there', () => {
    const { match, ann, hostShip, way, nose, dock, presenter } = annAtAStation();
    dock();
    match.run(4);
    assert.ok(nose().angleTo(way.in) < 1 * DEG);
    ann.session.handleAction(MATCH_ACTION.DOCK);
    match.run(1.5);
    assert.equal(ann.ui.match.you.dock.left, null, 'let go');
    assert.equal(presenter.noseOut.turning, true);
    const turned = nose().angleTo(way.in);
    assert.ok(turned > 30 * DEG, 'coming about');

    // A touch of the stick the other way: the helm is the pilot's.
    const before = Math.sign(hostShip().angularVelocity.y);
    ann.controls.pitch = 1;
    match.run(0.1);
    assert.equal(presenter.noseOut.engaged, false);
    assert.equal(presenter.noseOut.takenBack, true);
    assert.notEqual(ann.session.missionHud().objective.key, 'mp.objective.noseOut');
    ann.controls.pitch = 0;
    match.run(3);
    assert.equal(presenter.noseOut.engaged, false, 'not taken again once the stick is let go');
    assert.ok(Math.abs(hostShip().angularVelocity.y) < 0.02, `the turn has stopped (it was going ${before > 0 ? 'left' : 'right'})`);
    assert.ok(nose().angleTo(way.out) > 30 * DEG, 'left where the pilot put it');

    // Docking again and letting go again turns it again.
    dock();
    match.run(3);
    ann.session.handleAction(MATCH_ACTION.DOCK);
    match.run(0.5);
    assert.equal(presenter.noseOut.turning, true);
});

test('each ship is turned at its own rate: the Swift is out long before the Bulwark', () => {
    const seconds = {};
    for (const classId of ['swift', 'bulwark']) {
        const { match, ann, way, nose, dock, presenter } = annAtAStation({
            players: ['host', 'ann'].map((name) => ({ playerId: name, displayName: name, shipClassId: name === 'ann' ? classId : 'kestrel', loadout: { upgrades: {}, equipment: [] } })),
        });
        assert.equal(ann.world.player.classId, classId);
        dock();
        match.run(4);
        ann.session.handleAction(MATCH_ACTION.DOCK);
        match.run(0.3);
        assert.equal(presenter.noseOut.turning, true, classId);
        let elapsed = 0;
        while (presenter.noseOut.turning && elapsed < 30) {
            match.step();
            elapsed += STEP;
        }
        assert.equal(presenter.noseOut.settled, true, classId);
        assert.ok(nose().angleTo(way.out) < 2 * DEG, classId);
        seconds[classId] = elapsed;
    }
    const half = (classId) => Math.PI / (PLAYER.yawRate * SHIP_CLASSES[classId].handling.turn);
    assert.ok(seconds.swift < half('swift') + 1.5, JSON.stringify(seconds));
    assert.ok(seconds.bulwark > half('bulwark') - 1 && seconds.bulwark < half('bulwark') + 1.5, JSON.stringify(seconds));
});

test('the turn goes on under the star map, with whatever the pilot does there; a ship leaving by a jump is not turned', () => {
    const { match, ann, mode, contestant, way, nose, dock, presenter } = annAtAStation();
    dock();
    match.run(4);
    ann.session.handleAction(MATCH_ACTION.DOCK);
    match.run(0.3);
    ann.session.handleAction(MATCH_ACTION.MAP);
    assert.equal(ann.ui.matchPanel, MATCH_PANEL.MAP);
    // (A stick left over while the map is up is not flown, so it is not steering either.)
    ann.controls.yaw = -1;
    match.run(5);
    assert.equal(presenter.noseOut.settled, true);
    assert.ok(nose().angleTo(way.out) < 2 * DEG);
    ann.controls.yaw = 0;
    ann.session.handleAction(MATCH_ACTION.MAP);
    match.run(0.5);
    assert.equal(presenter.noseOut.engaged, true);

    // Docked again, and off by a jump: the station lets go, and the ship is left as it is to go.
    ann.controls.pitch = 1;
    match.run(0.1);
    ann.controls.pitch = 0;
    assert.equal(presenter.noseOut.engaged, false);
    contestant.jumpReadyAt = -Infinity;
    dock();
    match.run(3);
    assert.ok(ann.ui.match.you.dock.left > 0);
    const next = ann.ui.match.planets.find((planet) => planet.id !== ann.ui.match.you.planet && mode.jumpRefusal(contestant, planet.id) === null);
    assert.ok(next, 'somewhere to jump to');
    presenter.jumpTo(next.id);
    match.run(0.5);
    assert.equal(ann.ui.match.you.dock.left, null, 'leaving is letting go');
    assert.equal(ann.ui.match.you.jump.to, next.id);
    assert.equal(presenter.noseOut.engaged, false);
    assert.ok(nose().angleTo(way.in) < 2 * DEG, 'as the station held it');
});

test('a ship shot down at the dock leaves nothing behind: the pilot\'s next ship is not turned', () => {
    const { match, ann, mode, contestant, place, hostShip, dock, presenter } = annAtAStation();
    dock();
    match.run(2);
    assert.ok(ann.ui.match.you.dock.left > 0);
    const lost = hostShip();
    destroyShip(place.zone.world, lost, null);
    match.run(0.5);
    assert.equal(ann.ui.match.you.alive, false);
    assert.equal(presenter.noseOut.engaged, false);

    mode.launch(contestant, place, { warpIn: false });
    match.run(1);
    assert.equal(ann.ui.match.you.alive, true);
    assert.notEqual(hostShip(), lost);
    assert.ok(ann.world.player?.alive, 'a new ship on the pilot\'s device');
    assert.equal(presenter.noseOut.engaged, false, 'it was never docked');
});

test('the line that says so is there in both languages', () => {
    for (const text of [en, zh]) assert.ok(text['mp.objective.noseOut']?.length > 10);
});
