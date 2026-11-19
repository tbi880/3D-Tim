import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE, PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { SECTORS } from '../../src/game/config/sectors.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { translate } from '../../src/game/i18n/index.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { BR_REQUEST } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { Crossing, Exodus, GateVigil, INTRO_ACT, INTRO_ACTS, IntroClock, LastStand, introMoment } from '../../src/game/modes/battleRoyale/introShow.js';
import { GATE_TAG, STATION_TAG, gatePose, stationPose } from '../../src/game/modes/battleRoyale/station.js';
import { MATCH_PHASE } from '../../src/game/net/match/matchState.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { MENU_PLACE, isMenuShown, isStoryShown, matchMenuPlace } from '../../src/game/xr/menuPlacement.js';
import { drawStoryCaption, storyCaption } from '../../src/game/xr/vrCaption.js';
import { createTestMatch, createTestServer } from './support/matchHarness.js';

/**
 * The story before a battle royale: a show in four acts that every device stages for itself
 * while the host counts the seconds (modes/battleRoyale/introShow.js, introStage.js), the
 * skipping of it - which the players do together - and its words in the headset.
 * (What the rules do meanwhile - nobody is in the system - is in battleRoyale.test.js.)
 */

const INTRO = BATTLE_ROYALE.intro;
const { DAWN, UMBRA, PIRATE } = FACTION;
const withIntro = { settings: { intro: 'play' } };
const GATE_SECTOR = STAR_SYSTEM.planets.find((planet) => planet.gate).sectorId;
const forwardOf = (quaternion) => new Vector3(0, 0, -1).applyQuaternion(quaternion);

// ---- The choreography ------------------------------------------------------------------------

/** The second each act starts at. */
const startOf = (act) => INTRO_ACTS.slice(0, INTRO_ACTS.indexOf(act)).reduce((sum, earlier) => sum + INTRO[earlier].seconds, 0);

test('the story is four acts that fill the introduction, with a line of words for every stretch of it', () => {
    assert.deepEqual(INTRO_ACTS, [INTRO_ACT.FALL, INTRO_ACT.GATE, INTRO_ACT.ROAD, INTRO_ACT.STAND]);
    assert.ok(Math.abs(INTRO_ACTS.reduce((sum, act) => sum + INTRO[act].seconds, 0) - INTRO.seconds) < 1e-9);
    assert.ok(INTRO.seconds <= 20, 'twenty seconds at the most');
    assert.deepEqual(introMoment(0, INTRO), { act: INTRO_ACT.FALL, at: 0, line: 0, sides: false });
    for (const act of INTRO_ACTS) {
        const from = startOf(act);
        const began = introMoment(from + 1, INTRO);
        assert.equal(began.act, act);
        assert.ok(Math.abs(began.at - 1) < 1e-9, 'each act counts its own seconds');
        assert.equal(introMoment(from + INTRO[act].seconds - 0.01, INTRO).act, act);
    }
    const end = introMoment(INTRO.seconds + 5, INTRO);
    assert.equal(end.act, INTRO_ACT.STAND);
    assert.equal(end.line, INTRO.lines.length - 1, 'past the end it stays on the last line');
    assert.equal(introMoment(-3, INTRO).line, 0);

    assert.equal(INTRO.lines[0], 0);
    INTRO.lines.forEach((at, index) => {
        const until = INTRO.lines[index + 1] ?? INTRO.seconds;
        assert.ok(until - at >= 2, `line ${index + 1} stays up long enough to be read`);
        assert.equal(introMoment(at + 0.01, INTRO).line, index);
        for (const locale of ['zh', 'en']) {
            const text = translate(locale, `mp.intro.line${index + 1}`);
            assert.ok(text && !text.startsWith('mp.'), `line ${index + 1} is written in ${locale}`);
        }
    });
    assert.equal(introMoment(INTRO.sides - 0.01, INTRO).sides, false);
    assert.equal(introMoment(INTRO.sides, INTRO).sides, true, 'the sides stand under the story from the second act on');
    assert.equal(INTRO.sides, startOf(INTRO_ACT.GATE));

    // What to do is said while it is shown: the stations on the road, the gate's at the last stand.
    assert.equal(INTRO.lines[INTRO.goalFrom], startOf(INTRO_ACT.ROAD), 'the first line of what to do comes up with the road');
    assert.equal(INTRO.lines.length - INTRO.goalFrom, 4, 'two lines on the road, two at the last stand');
    assert.equal(INTRO.lines[INTRO.goalFrom + 2], startOf(INTRO_ACT.STAND));
    for (const locale of ['zh', 'en']) {
        const goal = translate(locale, 'mp.intro.goal');
        assert.ok(goal && !goal.startsWith('mp.'), 'and it is all in one line for whoever skipped the show');
    }
});

test('a device\'s clock of the story runs by itself and is pulled back to the host\'s count', () => {
    const clock = new IntroClock(INTRO.seconds);
    for (let frame = 0; frame < 30; frame++) clock.advance(1 / 60);
    assert.ok(Math.abs(clock.elapsed - 0.5) < 1e-9, 'between the host\'s words it runs on');
    clock.hear(INTRO.seconds);
    assert.ok(Math.abs(clock.elapsed - 0.5) < 1e-9, 'a word that agrees changes nothing');

    // A page that was in the background for five seconds: the host is at "9 left".
    clock.hear(9);
    assert.ok(clock.elapsed >= INTRO.seconds - 9 - 0.31 && clock.elapsed <= INTRO.seconds - 8 + 0.31, `${clock.elapsed}`);
    // A device that ran ahead is pulled back the same way.
    clock.elapsed = 12;
    clock.hear(9);
    assert.ok(clock.elapsed <= INTRO.seconds - 8 + 0.31);

    clock.hear(NaN);
    clock.hear(undefined);
    assert.ok(Number.isFinite(clock.elapsed));
    clock.advance(1000);
    assert.equal(clock.elapsed, INTRO.seconds, 'and never runs past the end');
});

test('act one: the eye drifts at the black hole without ever turning, while ships run from it past the eye', () => {
    const show = new Exodus(INTRO.fall);
    const hole = new Vector3().fromArray(SECTORS[INTRO.fall.sectorId].backdrop[0].direction).normalize();
    assert.ok(show.hole.distanceTo(hole) < 1e-9, 'the hole is where the sector\'s sky has it');

    const eye = new Vector3();
    const facing = new Quaternion();
    const first = new Quaternion();
    show.placeViewer(0, eye, first);
    assert.ok(forwardOf(first).distanceTo(hole) < 1e-6, 'looking at it');
    const start = eye.clone();
    for (let time = 0; time <= show.seconds; time += 0.25) {
        show.placeViewer(time, eye, facing);
        assert.ok(facing.angleTo(first) < 1e-6, 'a view that turned by itself would sicken a pilot in a headset');
    }
    assert.ok(eye.distanceTo(start) / show.seconds <= 40, 'and it only creeps');

    // The runners: every one passes the eye during the act, clear of it, heading out of the hole.
    const position = new Vector3();
    const heading = new Quaternion();
    const passes = [];
    INTRO.fall.cast.forEach(([classId], index) => {
        let nearest = Infinity;
        let nearestAt = 0;
        let gone = false;
        for (let time = 0; time <= show.seconds + 2; time += 1 / 60) {
            show.placeViewer(Math.min(time, show.seconds), eye, facing);
            gone = show.placeShip(index, time, position, heading);
            const distance = position.distanceTo(eye);
            if (distance < nearest) {
                nearest = distance;
                nearestAt = time;
            }
        }
        assert.ok(forwardOf(heading).dot(hole) < -0.999, 'nose straight out of the hole');
        assert.ok(nearest >= INTRO.fall.clear[0] + SHIP_CLASSES[classId].radius - 1, `${classId} ${index} stays clear of the eye (${nearest.toFixed(0)} m)`);
        assert.ok(nearest <= INTRO.fall.clear[1] * 1.3 + SHIP_CLASSES[classId].radius, 'and close enough to be seen going by');
        assert.ok(gone, 'and is let go of once it is well behind');
        passes.push(nearestAt);
    });
    assert.deepEqual(passes, [...passes].sort((a, b) => a - b), 'one after another');
    assert.ok(passes[0] > 0.5 && passes.at(-2) < show.seconds, 'through the whole act');
});

test('act one: the one that did not get away falls into the hole and is lost, in time for its end to be seen', () => {
    const show = new Exodus(INTRO.fall);
    const position = new Vector3();
    const heading = new Quaternion();
    const from = new Vector3();
    show.placeStraggler(0, from, heading);
    assert.ok(forwardOf(heading).dot(show.hole) < -0.999, 'its nose is out of the hole, engines burning');

    const { straggler } = INTRO.fall;
    const lostAt = straggler.lost * show.seconds;
    let last = 0;
    for (let time = 0; time <= lostAt + 0.5; time += 0.1) {
        const lost = show.placeStraggler(time, position, heading);
        const fallen = position.clone().sub(from).dot(show.hole);
        assert.ok(fallen >= last - 1e-9, 'and it goes backwards all the same');
        assert.equal(lost, time >= lostAt);
        assert.ok(forwardOf(heading).dot(show.hole) < -0.999, 'nose out to the last');
        last = fallen;
    }
    assert.ok(lostAt >= 1, 'it is seen hanging there first');
    assert.ok(show.fallSpeed(lostAt) > 0, 'its wreck goes on falling');
    // It breaks up as a ship shot down does - burning, tumbling - and its blast is seen before the act goes dark.
    assert.ok(straggler.breakup >= 2);
    assert.ok(lostAt + straggler.breakup <= show.seconds - INTRO.fall.dark - 0.3);

    assert.equal(show.fade(0), 1, 'the picture comes up from black');
    assert.equal(show.fade(INTRO.fall.cut + 0.1), 0);
    assert.equal(show.fade(show.seconds), 1, 'and goes dark for the cut to the gate');
});

function vigil() {
    const gate = gatePose(SECTORS[GATE_SECTOR].playerStart, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);
    return { gate, show: new GateVigil({ gate, timing: INTRO.gate, charge: BATTLE_ROYALE.gate.charge }) };
}

test('act two: the eye closes on the stargate without turning, the fleets either side of the road to it', () => {
    const { gate, show } = vigil();
    const eye = new Vector3();
    const facing = new Quaternion();
    const first = new Quaternion();
    show.placeViewer(0, eye, first);
    const start = eye.clone();
    const toGate = gate.position.clone().sub(eye);
    assert.ok(forwardOf(first).angleTo(toGate) < 1e-6, 'looking straight at the gate');
    const distance = toGate.length();
    show.placeViewer(show.seconds, eye, facing);
    assert.ok(facing.angleTo(first) < 1e-6);
    assert.ok(eye.distanceTo(gate.position) < distance, 'closing on it');
    assert.ok(eye.distanceTo(start) / show.seconds <= 60, 'slowly');
    assert.ok(eye.distanceTo(gate.position) > SHIP_CLASSES.stargate.radius * 1.5, 'and still well short of it at the end');

    // The fleets: the guards either side of the road, the pirates under the eye, nobody in the eye's way.
    const right = new Vector3(1, 0, 0).applyQuaternion(gate.quaternion);
    const sideOf = (ship) => ship.position.clone().sub(gate.position).dot(right);
    const fleet = (faction) => show.ships.filter((ship) => ship.faction === faction);
    const count = (faction) => INTRO.gate.fleets[faction].ships.reduce((sum, [, ships]) => sum + ships, 0);
    for (const faction of [DAWN, UMBRA, PIRATE]) assert.equal(fleet(faction).length, count(faction));
    assert.equal(Math.sign(sideOf(fleet(DAWN)[0])), -Math.sign(sideOf(fleet(UMBRA)[0])), 'the two garrisons face each other across the road');
    const look = forwardOf(first);
    const position = new Vector3();
    const heading = new Quaternion();
    show.ships.forEach((ship, index) => {
        for (const time of [0, show.seconds]) {
            show.placeShip(index, time, position, heading);
            show.placeViewer(time, eye, facing);
            const ahead = position.clone().sub(eye).dot(look);
            assert.ok(ahead > 150, `${ship.classId} is in front of the eye`);
            assert.ok(position.distanceTo(eye) > SHIP_CLASSES[ship.classId].radius + 120, `${ship.classId} is clear of the eye`);
            assert.ok(forwardOf(heading).dot(gate.lane) > 0.5, 'nose to the gate');
        }
    });
    for (const ship of [...fleet(DAWN), ...fleet(UMBRA)]) {
        assert.ok(forwardOf(ship.quaternion).dot(right) * sideOf(ship) < 0, 'and half turned on the fleet across the road');
    }
    // Always the same picture, on every device.
    assert.deepEqual(vigil().show.ships.map((ship) => ship.position.toArray()), show.ships.map((ship) => ship.position.toArray()));
});

test('act two: the gate sleeps and stirs once', () => {
    const { show } = vigil();
    const { asleep } = BATTLE_ROYALE.gate.charge;
    const field = { charge: 9, open: 9, shut: 9, pulse: 9, faction: DAWN };
    show.field(0, field);
    assert.deepEqual(field, { charge: asleep, open: 0, shut: 0, pulse: 0, faction: null });

    let strongest = 0;
    for (let time = 0; time <= show.seconds; time += 0.05) {
        show.field(time, field);
        assert.equal(field.open, 0, 'it opens for nobody yet');
        assert.equal(field.shut, 0);
        strongest = Math.max(strongest, field.charge);
    }
    assert.ok(Math.abs(strongest - INTRO.gate.stir.charge) < 0.02, 'it stirs');
    show.field(show.seconds, field);
    assert.ok(Math.abs(field.charge - asleep) < 0.01, 'and sleeps again');

    assert.equal(show.fade(0), 1);
    assert.equal(show.fade(INTRO.gate.cut + 0.1), 0);
    assert.equal(show.fade(show.seconds), 1, 'and the picture goes dark for the cut to the road');
    assert.ok(forwardOf(show.view).dot(show.hole) < 0, 'the black hole is behind: where everybody will come from');
});

const ROAD_SKY = SECTORS[INTRO.road.sectorId];
const PLANETS = STAR_SYSTEM.planets.length;

const STATION_SIZE = SHIP_CLASSES[BATTLE_ROYALE.station.classId].radius * 2;

function crossing() {
    return new Crossing({ timing: INTRO.road, planets: ROAD_SKY.backdrop.slice(0, PLANETS), stationSize: STATION_SIZE, gateSize: SHIP_CLASSES.stargate.radius * 2, charge: BATTLE_ROYALE.gate.charge });
}

/** Degrees between the line of sight and a place `toward` the eye (a vector from the eye). */
const offAxis = (show, toward) => (show.look.angleTo(toward) * 180) / Math.PI;

test('act three: the eye leaves the black hole and crosses the whole system in a straight line, never turning, never going back', () => {
    const show = crossing();
    assert.ok(ROAD_SKY.backdrop.length >= PLANETS, 'the road\'s sky has every planet of the system in it');
    assert.equal(show.planets.length, PLANETS);
    assert.equal(INTRO.road.passes.length, PLANETS);

    const eye = new Vector3();
    const facing = new Quaternion();
    const first = new Quaternion();
    show.placeViewer(0, eye, first);
    assert.ok(forwardOf(first).distanceTo(show.look) < 1e-6);
    const turned = (show.look.angleTo(show.heading) * 180) / Math.PI;
    assert.ok(turned > 35 && turned < 75, `looking half ahead and half at the planets (${turned.toFixed(0)} degrees off the road)`);

    const travel = new Vector3();
    let last = -1;
    let lastSpeed = null;
    let fastest = 0;
    const step = 1 / 60;
    for (let time = 0; time <= show.seconds + 1e-9; time += step) {
        show.placeViewer(time, eye, facing);
        assert.ok(facing.angleTo(first) < 1e-6, 'a view that turned by itself would sicken a pilot in a headset');
        assert.equal(eye.length(), 0, 'the eye itself stays where it is: only the sky goes by');
        const along = show.travelled(time);
        assert.ok(along > last, `always outwards (${time.toFixed(2)} s)`);
        assert.ok(show.skyTravel(time, travel).distanceTo(show.heading.clone().multiplyScalar(along * 1000)) < 1e-3);
        const speed = (along - Math.max(0, last)) / step;
        // No lurch: the pace never changes by more than a part of itself from one frame to the next.
        if (lastSpeed !== null && time > 2 * step) assert.ok(Math.abs(speed - lastSpeed) < 30_000, `a gentle change of pace at ${time.toFixed(2)} s (${Math.round(speed - lastSpeed)})`);
        fastest = Math.max(fastest, speed);
        lastSpeed = speed;
        last = along;
    }

    // It sets out from beside the black hole, which is in the picture at first and then left behind.
    const hole = new Vector3();
    assert.ok(offAxis(show, show.holeDirection(0, hole)) < 15, 'the black hole is what the picture opens on');
    assert.ok(Math.abs(show.holeSize(0) - INTRO.road.hole.size) < 1e-9);
    assert.ok(offAxis(show, show.holeDirection(1.5, hole)) > 70, 'and it is soon behind the eye\'s shoulder');
    assert.ok(show.holeSize(show.seconds) < show.holeSize(0) * 0.2, 'small with distance');

    assert.equal(show.fade(0), 1);
    assert.equal(show.fade(INTRO.road.cut + 0.05), 0);
    assert.equal(show.fade(show.seconds), 1);
    assert.ok(fastest > 100_000, 'and between planets it hurries');
});

test('act three: every planet comes into the picture small, crosses it slowly in its turn, and is left behind', () => {
    const show = crossing();
    const toward = new Vector3();
    const { linger, slow, passes } = INTRO.road;
    assert.deepEqual([...passes], [...passes].sort((a, b) => a - b), 'innermost first');
    passes.forEach((at, index) => {
        if (index > 0) assert.ok(at - passes[index - 1] >= linger + 0.4, 'time to hurry on between two planets');
    });
    assert.ok(passes[0] >= 0.6 && passes.at(-1) + linger / 2 <= show.seconds, 'all of them within the act');

    ROAD_SKY.backdrop.slice(0, PLANETS).forEach((body, index) => {
        const planet = show.planets[index];
        const at = passes[index];
        const width = (time) => (2 * Math.asin(body.radiusKm / show.toward(planet.place, time, toward).length()) * 180) / Math.PI;

        // In the middle of the picture at its moment, filling a good part of it - not all of it.
        assert.ok(offAxis(show, show.toward(planet.place, at, toward)) < 6, `planet ${index} is in the middle of the picture at ${at} s`);
        assert.ok(width(at) > 20 && width(at) < 50, `planet ${index} is ${width(at).toFixed(0)} degrees wide there`);
        assert.ok(planet.off > body.radiusKm * 2.5, 'the eye does not graze it');
        assert.ok(body.pictureSize > 0, 'its picture keeps one texture as it grows');

        // Slowly, and steadily, while it is there.
        const before = show.travelled(at - linger / 2);
        const after = show.travelled(at + linger / 2);
        assert.ok(Math.abs((after - before) / linger - slow * planet.off) < 1, 'at a crawl past it');
        const drift = offAxis(show, show.toward(planet.place, at - linger / 2, toward)) + offAxis(show, show.toward(planet.place, at + linger / 2, toward));
        assert.ok(drift > 3 && drift < 20, `it drifts ${drift.toFixed(1)} degrees across the middle meanwhile`);

        // It did not spring up: before that it was in the picture already, smaller, and it grows as it comes.
        const early = Math.max(0, at - 0.8);
        assert.ok(offAxis(show, show.toward(planet.place, early, toward)) < 46, `planet ${index} is in the picture well before its moment`);
        assert.ok(width(early) < width(at) * 0.75, 'smaller then');
        for (let time = early; time < at; time += 0.05) assert.ok(width(time + 0.05) > width(time), 'growing all the way in');
        assert.equal(show.passed(index, at), false);
        if (index < PLANETS - 1) assert.equal(show.passed(index, passes[index + 1]), true, 'and behind the eye by the time the next one is in the middle');
    });
    // Never two planets in the middle together: each has its moment.
    passes.forEach((at, index) => {
        show.planets.forEach((other, otherIndex) => {
            if (otherIndex !== index) assert.ok(offAxis(show, show.toward(other.place, at, toward)) > 25, `planet ${otherIndex} is out of planet ${index}'s way`);
        });
    });
});

test('act three: by each planet hangs its station, and a ring fills round it as the eye comes up - taken as the planet reaches the middle', () => {
    const show = crossing();
    const position = new Vector3();
    const turned = new Quaternion();
    const toward = new Vector3();
    assert.ok(show.hulls >= 2 && show.hulls < PLANETS, 'a few hulls serve every planet: six stations at once would be a lot to draw');

    const seen = new Set();
    let widest = 0;
    for (let time = 0; time <= show.seconds; time += 1 / 60) {
        const standing = new Set();
        for (let hull = 0; hull < show.hulls; hull++) {
            const index = show.placeHull(hull, time, position, turned);
            assert.equal(index % show.hulls, hull);
            standing.add(index);
            seen.add(index);
            // It hangs by its planet: on the line of sight to a place just off the planet.
            const planet = show.planets[index];
            assert.ok(position.angleTo(show.toward(planet.station, time, toward)) < 1e-6);
            const fromPlanet = (position.angleTo(show.toward(planet.place, time, toward)) * 180) / Math.PI;
            const planetWidth = (2 * Math.asin(ROAD_SKY.backdrop[index].radiusKm / toward.length()) * 180) / Math.PI;
            assert.ok(fromPlanet > planetWidth * 0.4 && fromPlanet < planetWidth * 1.2, 'beside it, not across its face and not adrift of it');
            // And is a good part of the planet's width across - so it comes up out of the distance with its planet.
            const width = (2 * Math.atan(STATION_SIZE / 2 / position.length()) * 180) / Math.PI;
            assert.ok(Math.abs(width / planetWidth - INTRO.road.station.shown) < 0.08, `${(width / planetWidth).toFixed(2)} of the planet's width`);
            assert.ok(position.length() > STATION_SIZE * 1.5, 'never on top of the eye');
            if (!show.passed(index, time)) widest = Math.max(widest, width);
        }
        // Every planet that is in the picture, or about to be taken, has its station.
        show.planets.forEach((planet, index) => {
            const { progress } = show.taking(index, time);
            if (progress > 0 && !show.passed(index, time)) assert.ok(standing.has(index), `planet ${index}'s station stands while it is being taken (${time.toFixed(2)} s)`);
        });
    }
    assert.equal(seen.size, PLANETS, 'every planet\'s station is shown');
    assert.ok(widest > 5 && widest < 25, `a station is ${widest.toFixed(0)} degrees wide at its nearest`);
    // A hull that moves on down the road arrives there small: nothing springs up.
    for (let hull = 0; hull + show.hulls < PLANETS; hull++) {
        let time = 0;
        while (show.placeHull(hull, time, position, turned) === hull) time += 1 / 60;
        const width = (2 * Math.atan(STATION_SIZE / 2 / position.length()) * 180) / Math.PI;
        assert.ok(width < 2.5, `the station of planet ${hull + show.hulls} is ${width.toFixed(1)} degrees wide when it first stands`);
    }

    show.planets.forEach((planet, index) => {
        const at = INTRO.road.passes[index];
        assert.deepEqual(show.taking(index, at - INTRO.road.taking - 0.01), { progress: 0, taken: 0 }, 'nothing while it is still far ahead');
        const half = show.taking(index, at - INTRO.road.taking / 2);
        assert.ok(Math.abs(half.progress - 0.5) < 1e-9 && half.taken === 0, 'the ring fills as the eye comes up');
        assert.equal(show.taking(index, at).progress, 1, 'whole as the planet reaches the middle');
        assert.equal(show.taking(index, at + 0.3).taken, 1, 'and then the word: taken');
    });

    // The stargate hangs by the last planet's station, waking as the eye comes to it.
    const gate = new Vector3();
    show.placeGate(INTRO.road.passes.at(-1), gate, turned);
    show.placeStation(PLANETS - 1, INTRO.road.passes.at(-1), position);
    const apart = (gate.angleTo(position) * 180) / Math.PI;
    assert.ok(apart > 4 && apart < 35, `the gate is ${apart.toFixed(0)} degrees from the station`);
    assert.ok(forwardOf(turned).dot(show.look) < -0.99, 'its ring faces the eye');
    const field = { charge: 9, open: 9, shut: 9, pulse: 9, faction: DAWN };
    show.field(0, field);
    assert.deepEqual(field, { charge: BATTLE_ROYALE.gate.charge.asleep, open: 0, shut: 0, pulse: 0, faction: null });
    show.field(show.seconds, field);
    assert.ok(Math.abs(field.charge - BATTLE_ROYALE.gate.charge.lastStand) < 1e-9);
});

function lastStand(holder = UMBRA) {
    const start = SECTORS[GATE_SECTOR].playerStart;
    const gate = gatePose(start, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);
    const station = stationPose(start, BATTLE_ROYALE.station);
    const show = new LastStand({
        gate, station, timing: INTRO.stand, warp: INTRO.warp, holder, sides: PLAYER_FACTIONS, charge: BATTLE_ROYALE.gate.charge,
    });
    return { gate, station, show };
}

test('act four: seen from beyond the stargate, without turning - the station the side holds, its guard, and those who come to take it', () => {
    for (const holder of PLAYER_FACTIONS) {
        const { gate, station, show } = lastStand(holder);
        const eye = new Vector3();
        const facing = new Quaternion();
        const first = new Quaternion();
        show.placeViewer(0, eye, first);
        const start = eye.clone();
        assert.ok(eye.clone().sub(gate.position).dot(gate.lane) > SHIP_CLASSES.stargate.radius, 'the eye is beyond the gate');
        const look = forwardOf(first);
        assert.ok(look.dot(gate.lane) < -0.8, 'looking back through it');
        assert.ok(look.angleTo(gate.position.clone().sub(eye)) < 0.45, 'with the gate in the picture');
        assert.ok(look.angleTo(station.position.clone().sub(eye)) < 0.45, 'and the station it stands off');
        assert.ok(look.angleTo(show.hole) < 0.5, 'and the black hole in the sky behind them');
        show.placeViewer(show.seconds, eye, facing);
        assert.ok(facing.angleTo(first) < 1e-6);
        assert.ok(eye.distanceTo(start) / show.seconds <= 60, 'it only creeps');

        // The holder's ring is round the station: this is what "holding it" looks like.
        assert.ok(show.mark.position.distanceTo(station.position) < SHIP_CLASSES[BATTLE_ROYALE.station.classId].radius * 1.25, 'over the station');
        assert.ok(look.angleTo(show.mark.position.clone().sub(eye)) < 0.45, 'and in the picture');

        const guards = show.ships.filter((ship) => ship.guard);
        const raiders = show.ships.filter((ship) => !ship.guard);
        assert.equal(show.guards, guards.length);
        assert.deepEqual(show.ships.slice(0, guards.length), guards, 'the guard first in the list');
        assert.ok(guards.length >= 2 && guards.every((ship) => ship.faction === holder), 'the guard is the holder\'s');
        const others = PLAYER_FACTIONS.filter((faction) => faction !== holder);
        assert.deepEqual([...new Set(raiders.map((ship) => ship.faction))].sort(), [...others].sort(), 'both other sides come at it');
        // Something of the fight is big enough to be seen from where the eye is.
        assert.ok(show.ships.some((ship) => SHIP_CLASSES[ship.classId].radius >= 100), 'a big hull among them');

        // While the gate is fought over: the guard before it facing the station, the others coming up from the station.
        const position = new Vector3();
        const heading = new Quaternion();
        const right = new Vector3(1, 0, 0).applyQuaternion(gate.quaternion);
        show.ships.forEach((ship, index) => {
            const { fallen, gone, running } = show.placeShip(index, 0, position, heading);
            assert.deepEqual([fallen, gone], [false, false]);
            const back = gate.position.clone().sub(position).dot(gate.lane);
            if (ship.guard) {
                assert.equal(running, false);
                assert.ok(back > 0 && back < 2000, 'between the gate and the station');
                assert.ok(forwardOf(heading).dot(gate.lane) < -0.99, 'nose to whoever comes');
            } else {
                assert.ok(back > 3000, 'they start down by the station');
                assert.ok(forwardOf(heading).dot(gate.lane) > 0.5, 'and head for the gate');
                assert.ok(Math.abs(position.clone().sub(gate.position).dot(right)) > 300, 'each side up its own side of the road');
            }
        });
        const wings = others.map((faction) => Math.sign(raiders.find((ship) => ship.faction === faction).from.clone().sub(gate.position).dot(right)));
        assert.equal(wings[0], -wings[1]);
        assert.deepEqual(lastStand(holder).show.ships.map((ship) => (ship.post ?? ship.from).toArray()), show.ships.map((ship) => (ship.post ?? ship.from).toArray()), 'always the same picture');
    }
});

test('act four: every ship that comes at the gate is shot down, under fire from the guard, before the gate opens', () => {
    const { gate, show } = lastStand(DAWN);
    const [firstFalls, lastFalls] = INTRO.stand.raid.falls;
    const raiders = show.ships.filter((ship) => !ship.guard);
    const falls = raiders.map((ship) => ship.fallsAt).sort((a, b) => a - b);
    assert.ok(Math.abs(falls[0] - firstFalls * show.seconds) < 1e-9 && Math.abs(falls.at(-1) - lastFalls * show.seconds) < 1e-9);
    assert.equal(new Set(falls).size, falls.length, 'one after another');
    assert.ok(Math.abs(show.quietAt - falls.at(-1)) < 1e-9);
    assert.ok(show.quietAt <= INTRO.stand.opens[0] * show.seconds + 1e-9, 'the gate is held when the countdown is out');
    // Neither side is left for last: the first two to fall are of different sides.
    const order = [...raiders].sort((a, b) => a.fallsAt - b.fallsAt);
    assert.notEqual(order[0].faction, order[1].faction);

    const position = new Vector3();
    const heading = new Quaternion();
    raiders.forEach((ship) => {
        const index = show.ships.indexOf(ship);
        assert.equal(show.placeShip(index, ship.fallsAt - 0.01, position, heading).fallen, false);
        assert.equal(show.placeShip(index, ship.fallsAt, position, heading).fallen, true);
        assert.ok(gate.position.clone().sub(position).dot(gate.lane) > SHIP_CLASSES.stargate.radius, 'short of the gate');
    });

    // The fire: both ways while anybody is left to shoot at, everything the guard has on the next to fall; then quiet.
    const fired = { guard: 0, raiders: 0 };
    for (let time = 0; time <= show.seconds; time += 1 / 30) {
        const next = order.find((ship) => time < ship.fallsAt);
        show.shots(time, (from, to) => {
            assert.ok(time >= INTRO.stand.fire.from * show.seconds && time < show.quietAt, `a shot at ${time.toFixed(2)} s`);
            assert.notEqual(show.ships[from].faction, show.ships[to].faction, 'nobody fires on their own side');
            if (show.ships[from].guard) {
                assert.equal(show.ships[to], next, 'the guard fires at whichever is next to fall');
                fired.guard += 1;
            } else {
                assert.ok(time < show.ships[from].fallsAt, 'a ship that is shot down fires no more');
                assert.ok(show.ships[to].guard);
                fired.raiders += 1;
            }
        });
    }
    assert.ok(fired.guard > 20 && fired.raiders > 10, `${fired.guard} ${fired.raiders}`);
    for (const faction of PLAYER_FACTIONS) assert.match(SIDE_COLORS[faction], /^#[0-9a-f]{6}$/, 'each side fires in its own colour');
});

test('act four: the countdown is out - the gate opens in the holder\'s colour, its ships come through and past the eye, and the hole takes the sky', () => {
    for (const holder of PLAYER_FACTIONS) {
        const { gate, show } = lastStand(holder);
        const field = { charge: 9, open: 9, shut: 9, pulse: 9, faction: null };
        show.field(0, field);
        assert.deepEqual(field, { charge: BATTLE_ROYALE.gate.charge.asleep, open: 0, shut: 0, pulse: 0, faction: holder }, 'the holder\'s, and thin: the station is seen through it');
        show.field(INTRO.stand.opens[0] * show.seconds, field);
        assert.equal(field.open, 0, 'shut for as long as it is fought over');
        show.field(INTRO.stand.opens[1] * show.seconds + 0.01, field);
        assert.equal(field.open, 1);
        assert.equal(field.charge, 1);

        const eye = new Vector3();
        const facing = new Quaternion();
        const position = new Vector3();
        const heading = new Quaternion();
        const before = new Vector3();
        let pulses = 0;
        for (let index = 0; index < show.guards; index++) {
            const ship = show.ships[index];
            const radius = SHIP_CLASSES[ship.classId].radius;
            assert.ok(ship.leaves >= INTRO.stand.opens[1] * show.seconds - 1e-9, 'nobody runs at a gate that is shut');
            assert.ok(ship.throughAt > ship.leaves && ship.throughAt < ship.arrives, 'through the gate on the way');
            assert.ok(ship.arrives <= show.seconds, 'and past the eye before the act is out');
            // Through the opening, not the ring.
            show.placeShip(index, ship.throughAt, position, heading);
            const off = position.clone().sub(gate.position);
            assert.ok(Math.abs(off.dot(gate.lane)) < 5, `${ship.classId} is in the gate\'s plane at the moment it flashes`);
            assert.ok(off.length() + radius < SHIP_CLASSES.stargate.portal, `${ship.classId} goes through the opening (${off.length().toFixed(0)} m off its middle)`);
            assert.ok(forwardOf(heading).dot(gate.lane) > 0.9, 'nose first');
            show.field(ship.throughAt + 0.01, field);
            if (field.pulse > 0.9) pulses += 1;

            // It never stops or goes back, and passes clear of the eye.
            let nearest = Infinity;
            show.placeShip(index, ship.leaves, before, heading);
            for (let time = ship.leaves; time <= show.seconds; time += 1 / 120) {
                const { gone } = show.placeShip(index, time, position, heading);
                assert.ok(position.clone().sub(before).dot(gate.lane) >= -1e-6);
                before.copy(position);
                show.placeViewer(time, eye, facing);
                nearest = Math.min(nearest, position.distanceTo(eye));
                assert.equal(gone, time >= ship.arrives);
            }
            assert.ok(nearest >= radius + INTRO.stand.clear[0] * 0.8, `${ship.classId} stays clear of the eye (${nearest.toFixed(0)} m)`);
            assert.ok(nearest <= radius + INTRO.stand.clear[1] * 1.6, 'and close enough to be seen going by');
            assert.ok(position.clone().sub(eye).dot(forwardOf(facing)) < 0, 'and ends up behind it');
        }
        assert.equal(pulses, show.guards, 'the gate flashes for each of them');
        // The biggest hull is the last through: the small ones are not stuck behind it.
        const arrivals = show.ships.slice(0, show.guards).map((ship) => ship.arrives);
        assert.equal(Math.max(...arrivals), arrivals[0]);

        const [small, big] = INTRO.stand.holeSize;
        assert.equal(show.holeSize(0), small);
        assert.ok(show.holeSize(show.seconds * 0.5) < small + (big - small) * 0.2, 'the hole holds off while the gate is fought over');
        assert.ok(Math.abs(show.holeSize(show.seconds) - big) < 1e-9, 'and then it comes on');

        assert.equal(show.warp(show.seconds - INTRO.warp - 0.01), 0);
        assert.ok(show.warp(show.seconds - INTRO.warp / 2) > 0);
        assert.ok(Math.abs(show.warp(show.seconds) - 1) < 1e-9, 'it ends in the streaks of the jump into the system');
        assert.equal(show.fade(0), 1);
        assert.equal(show.fade(show.seconds), 0, 'the jump takes the picture, not the dark');
    }
});

// ---- Skipping it, together -------------------------------------------------------------------

const ask = (game, name, request = BR_REQUEST.SKIP_INTRO) => game.mode.onRequest(game.server.pilots.get(name), request, {});
const stateOf = (game, name) => game.mode.describeState(game.server.pilots.get(name));

test('the introduction goes on until every player has asked to skip it: then everybody enters at once', () => {
    const game = createTestServer(['ann', 'bo', 'cy'], { start: withIntro });
    game.run(2);
    assert.deepEqual(stateOf(game, 'ann').skip, { voted: 0, voters: 3, you: false });

    ask(game, 'ann');
    ask(game, 'ann');
    assert.deepEqual(stateOf(game, 'ann').skip, { voted: 1, voters: 3, you: true }, 'asking twice is asking once');
    assert.deepEqual(stateOf(game, 'bo').skip, { voted: 1, voters: 3, you: false });
    game.run(1);
    assert.ok(game.mode.introLeft > 0, 'one player cannot cut the story short for the others');
    assert.equal(game.server.pilots.get('ann').ship, null, 'nor go in ahead of them');

    ask(game, 'bo');
    assert.ok(game.mode.introLeft > 0);
    ask(game, 'cy');
    assert.equal(game.mode.introLeft, 0);
    assert.ok(Math.abs(game.mode.startedAt - 3) < 0.1, 'the clocks start now, not when the story would have ended');
    for (const contestant of game.mode.contestants.values()) {
        assert.ok(contestant.pilot.ship?.alive, `${contestant.pilot.id} is in the system`);
        assert.equal(contestant.pilot.ship.arriving, true, 'out of a jump, like any start');
        assert.ok(Math.abs(contestant.jumpReadyAt - (game.server.time + BATTLE_ROYALE.jump.cooldown)) < 0.1);
    }
    assert.equal(stateOf(game, 'ann').intro, null);
    assert.equal(stateOf(game, 'ann').skip, null);
});

test('the computer-flown players are not asked: one player among them skips for the match', () => {
    const game = createTestServer(['ann'], { start: { settings: { intro: 'play', bots: 'fill' } } });
    game.run(1);
    assert.ok(game.server.pilots.size > 1);
    assert.deepEqual(stateOf(game, 'ann').skip, { voted: 0, voters: 1, you: false });

    const bot = [...game.server.pilots.values()].find((pilot) => pilot.bot);
    game.mode.onRequest(bot, BR_REQUEST.SKIP_INTRO, {});
    assert.ok(game.mode.introLeft > 0, 'and a bot cannot ask');

    ask(game, 'ann');
    assert.equal(game.mode.introLeft, 0);
    assert.ok([...game.server.pilots.values()].every((pilot) => pilot.ship?.alive));
});

test('a player who leaves during the introduction is not waited for', () => {
    const game = createTestServer(['ann', 'bo', 'cy'], { start: withIntro });
    game.run(1);
    ask(game, 'ann');
    ask(game, 'bo');
    assert.ok(game.mode.introLeft > 0);

    game.server.removePlayer('cy');
    assert.equal(game.mode.introLeft, 0);
    assert.ok(game.server.pilots.get('ann').ship?.alive && game.server.pilots.get('bo').ship?.alive);
    assert.equal(game.server.pilots.get('cy').ship, null);
});

test('nobody has asked: a player leaving does not end the introduction, and it runs its seconds', () => {
    const game = createTestServer(['ann', 'bo'], { start: withIntro });
    game.run(1);
    game.server.removePlayer('bo');
    assert.ok(game.mode.introLeft > 0);
    game.run(INTRO.seconds - 1.5);
    assert.ok(game.mode.introLeft > 0);
    game.run(1);
    assert.equal(game.mode.introLeft, 0);
});

test('once the ships are in, asking to skip means nothing', () => {
    const game = createTestServer(['ann', 'bo'], { start: withIntro });
    game.run(INTRO.seconds + 0.5);
    const startedAt = game.mode.startedAt;
    ask(game, 'ann');
    ask(game, 'bo');
    assert.equal(game.mode.startedAt, startedAt);
    assert.equal(game.mode.introSkips.size, 0);
});

test('who has skipped is handed on with the match', () => {
    const game = createTestServer(['ann', 'bo', 'cy'], { start: withIntro });
    game.run(2);
    ask(game, 'bo');
    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    checkpoint.mode.introSkips.push('nobody', 7, null);

    const server = new MatchServer({ info: game.info, mode: gameModeOf(game.info).createRules(game.info), hostPlayerId: 'bo', checkpoint, term: 1, now: () => 0 });
    server.start();
    assert.deepEqual([...server.mode.introSkips], ['bo'], 'and only real players are counted');
    assert.ok(server.mode.introLeft > 0 && server.mode.introLeft <= INTRO.seconds - 2 + 0.1);
    server.mode.onRequest(server.pilots.get('ann'), BR_REQUEST.SKIP_INTRO, {});
    server.mode.onRequest(server.pilots.get('cy'), BR_REQUEST.SKIP_INTRO, {});
    assert.equal(server.mode.introLeft, 0);
    assert.ok([...server.pilots.values()].every((pilot) => pilot.ship?.alive));
});

test('what a device is told of the skipping is checked like the rest of the state', () => {
    const game = createTestServer(['ann', 'bo'], { start: withIntro });
    game.run(1);
    const raw = stateOf(game, 'ann');
    assert.deepEqual(sanitizeBattleRoyaleState(raw).skip, { voted: 0, voters: 2, you: false });
    assert.deepEqual(sanitizeBattleRoyaleState({ ...raw, skip: { voted: '2', voters: -4, you: 'yes' } }).skip, { voted: 0, voters: 0, you: true });
    assert.equal(sanitizeBattleRoyaleState({ ...raw, skip: 'all' }).skip, null);
    assert.equal(sanitizeBattleRoyaleState({ ...raw, intro: null }).skip, null, 'there is nothing to skip once the story is over');
});

// ---- On each device --------------------------------------------------------------------------

const stageOf = (device) => device.match.presenter?.intro ?? device.session.match.client?.presenter.intro ?? null;
const presenterOf = (device) => device.session.match.presenter ?? device.session.match.client.presenter;

test('each device stages the first act for itself: the dying sun, the ships that run and an eye that is no ship', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: withIntro });
    match.run(1.5);

    for (const device of match.devices) {
        const { world, ui } = device;
        assert.equal(world.sectorId, INTRO.fall.sectorId);
        assert.deepEqual(ui.matchIntro, { act: INTRO_ACT.FALL, line: 0, sides: false, skipped: false }, device.id);
        assert.equal(world.ships.length, INTRO.fall.cast.length + 1, 'the runners and the one that did not get away');
        assert.equal(world.ships.some((ship) => ship.pilotId != null), false, 'nobody\'s ship is among them');
        assert.ok(world.ships.every((ship) => ship.speed > 0), 'all under full burn');
        // The eye: a place to see from, with nothing of a ship or a cockpit about it.
        assert.equal(world.player.alive, false);
        assert.ok(world.player.position.distanceTo(new Vector3().fromArray(INTRO.fall.seat)) < INTRO.fall.drift * 2);
        assert.equal(world.controlsLocked, true);
        assert.ok(world.time > 1, 'time passes on the stage, for whatever glows there');
    }
    // Every device shows the same moment of it.
    const elapsed = match.devices.map((device) => presenterOf(device).intro.clock.elapsed);
    assert.ok(Math.max(...elapsed) - Math.min(...elapsed) < 0.05, `${elapsed}`);
    assert.ok(Math.abs(elapsed[0] - 1.5) < 0.35);

    const wrecks = match.devices.map((device) => {
        const seen = [];
        device.world.events.on('explosion', ({ ship, capital }) => { if (ship) seen.push({ ship, capital }); });
        return seen;
    });
    match.run(0.2);
    for (const [index, device] of match.devices.entries()) {
        assert.equal(device.world.ships.some((ship) => ship.classId === INTRO.fall.straggler.classId), false, 'the straggler is lost');
        // Its end is the ordinary one of a big ship shot down, kept short enough to be seen, the wreck still falling in.
        const [{ ship, capital }] = wrecks[index];
        assert.deepEqual([wrecks[index].length, ship.classId, capital], [1, INTRO.fall.straggler.classId, true]);
        assert.equal(ship.breakupSeconds, INTRO.fall.straggler.breakup);
        assert.ok(ship.velocity.length() > 0);
        assert.equal(device.ui.matchIntro.line, 0);
    }
    assert.equal(match.server.pilots.get('ann').guard.strikes, 0, 'none of this is the host\'s business');
});

test('the second act cuts to the stargate: the station, the sleeping gate and the fleets that guard it', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    match.run(INTRO.fall.seconds + 1.5);

    const fleetSize = Object.values(INTRO.gate.fleets).reduce((sum, fleet) => sum + fleet.ships.reduce((ships, [, count]) => ships + count, 0), 0);
    for (const device of match.devices) {
        const { world, ui } = device;
        assert.equal(world.sectorId, GATE_SECTOR);
        assert.equal(ui.matchIntro.act, INTRO_ACT.GATE);
        assert.equal(ui.matchIntro.sides, true);
        assert.ok(world.findByTag(STATION_TAG) && world.findByTag(GATE_TAG));
        assert.equal(world.ships.length, fleetSize + 2);
        assert.equal(world.ships.filter((ship) => ship.classId === INTRO.fall.straggler.classId).length, INTRO.gate.fleets[DAWN].ships.filter(([classId]) => classId === INTRO.fall.straggler.classId).reduce((sum, [, count]) => sum + count, 0), 'nothing of the first act is left');
        for (const faction of [DAWN, UMBRA, PIRATE]) assert.ok(world.ships.some((ship) => ship.faction === faction), `${faction} is there`);
        assert.equal(world.player.alive, false);
        assert.equal(world.gateField.open, 0);
        assert.ok(world.gateField.charge >= BATTLE_ROYALE.gate.charge.asleep);
        assert.ok(world.singularity.size > 0 && world.singularity.size < 0.1, 'the black hole is in the sky already, far off');
        assert.equal(world.warpFactor, 0);
    }
});

test('the third act is the road out: the whole system in one sky going by, stations by their planets, rings filling in the side\'s colour', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    const from = startOf(INTRO_ACT.ROAD);
    match.run(from + INTRO.road.passes[0] - INTRO.road.taking / 2);

    const sideOf = (device) => match.server.mode.contestants.get(device.id).faction;
    const before = new Map();
    for (const device of match.devices) {
        const { world, ui } = device;
        assert.equal(world.sectorId, INTRO.road.sectorId);
        assert.equal(ui.matchIntro.act, INTRO_ACT.ROAD);
        assert.equal(ui.matchIntro.line, INTRO.goalFrom, 'the words now say what to do');
        assert.equal(world.ships.filter((ship) => ship.tags.has(STATION_TAG)).length, INTRO.road.hulls);
        assert.ok(world.findByTag(GATE_TAG), 'the stargate is at the end of the road');
        assert.equal(world.ships.length, INTRO.road.hulls + 1, 'nothing of the second act is left');
        assert.equal(world.player.alive, false);
        assert.equal(world.player.position.length(), 0);
        assert.ok(world.skyTravel.length() > 1e6, 'the sky is going by');
        assert.ok(world.singularity.size > 0);
        // The first station is being taken: its ring is part filled, in the colour of this device's player's side, round its hull.
        assert.equal(world.captureMarks.length, 1);
        const [mark] = world.captureMarks;
        assert.ok(mark.progress > 0.2 && mark.progress < 0.8, `${mark.progress}`);
        assert.equal(mark.taken, 0);
        assert.equal(mark.color, SIDE_COLORS[sideOf(device)]);
        assert.equal(mark.radius, INTRO.mark.radius);
        assert.ok(mark.label && !mark.label.startsWith('mp.'));
        assert.ok(world.ships.some((ship) => ship.tags.has(STATION_TAG) && ship.position.distanceTo(mark.position) < 1e-6), 'the ring is round a station');
        assert.equal(world.beams.length, 0);
        before.set(device.id, world.skyTravel.length());
    }
    match.run(INTRO.road.taking / 2 + 0.35);
    for (const device of match.devices) {
        const { world } = device;
        assert.ok(world.skyTravel.length() > before.get(device.id));
        const first = world.captureMarks.find((mark) => mark.taken > 0);
        assert.ok(first && first.progress === 1 && first.taken === 1, 'taken: the ring is whole and the word is up');
    }
    match.run(INTRO.road.passes.at(-1) - INTRO.road.passes[0]);
    for (const device of match.devices) {
        assert.ok(device.world.captureMarks.length >= 1 && device.world.captureMarks.length <= INTRO.road.hulls);
        assert.ok(device.world.captureMarks.some((mark) => mark.taken > 0), 'the last station too');
        assert.equal(device.ui.matchIntro.line, INTRO.goalFrom + 1);
    }
});

test('the last act is the last stand: the player\'s side holds the gate\'s station, the others are shot down, and its ships go through', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    const from = startOf(INTRO_ACT.STAND);
    match.run(from + 0.6);

    const sideOf = (device) => match.server.mode.contestants.get(device.id).faction;
    for (const device of match.devices) {
        const { world, ui } = device;
        const own = sideOf(device);
        assert.equal(world.sectorId, GATE_SECTOR);
        assert.equal(ui.matchIntro.act, INTRO_ACT.STAND);
        assert.equal(world.skyTravel.length(), 0, 'the sky stands still again');
        assert.ok(world.findByTag(STATION_TAG) && world.findByTag(GATE_TAG));
        assert.equal(world.gateField.faction, own, 'the gate wears the colour of the player\'s own side');
        assert.equal(world.gateField.open, 0);
        const fleets = world.ships.filter((ship) => !ship.tags.has(STATION_TAG) && !ship.tags.has(GATE_TAG));
        assert.ok(fleets.some((ship) => ship.faction === own));
        for (const faction of PLAYER_FACTIONS) assert.ok(fleets.some((ship) => ship.faction === faction), `${faction} is there`);
        assert.equal(world.captureMarks.length, 1, 'its ring is round the station, whole');
        assert.deepEqual([world.captureMarks[0].progress, world.captureMarks[0].taken, world.captureMarks[0].color], [1, 1, SIDE_COLORS[own]]);
        assert.ok(world.captureMarks[0].position.distanceTo(world.findByTag(STATION_TAG).position) < SHIP_CLASSES[BATTLE_ROYALE.station.classId].radius * 1.25);
        assert.ok(world.beams.length > 0 && world.beams.every((beam) => beam.kind === 'beam'), 'and the firing has begun');
        assert.equal(world.warpFactor, 0);
    }
    match.run(INTRO.stand.raid.falls[1] * INTRO.stand.seconds - 0.6 + 0.2);
    for (const device of match.devices) {
        const own = sideOf(device);
        const fleets = device.world.ships.filter((ship) => !ship.tags.has(STATION_TAG) && !ship.tags.has(GATE_TAG));
        assert.ok(fleets.length > 0 && fleets.every((ship) => ship.faction === own), 'everybody who came at the gate has been shot down');
        assert.equal(device.world.beams.length, 0, 'and the firing has stopped');
        assert.equal(device.ui.matchIntro.line, INTRO.lines.length - 1);
    }

    // The last moments: the gate is open, the side's ships are away through it, the jump's streaks come up, and its sound once.
    const warps = [];
    match.clients[0].session.events.on('warp', ({ stage }) => warps.push(stage));
    match.run(INTRO.seconds - match.clock() - 0.3);
    for (const device of match.devices) {
        assert.equal(device.world.gateField.open, 1);
        assert.ok(device.world.warpFactor > 0.3, `${device.id}: ${device.world.warpFactor}`);
        assert.ok(device.world.singularity.size > INTRO.stand.holeSize[0] * 2, 'the hole is coming on');
        assert.ok(device.world.ships.filter((ship) => ship.faction === sideOf(device)).length < 3, 'most of the guard is through and gone');
    }
    assert.deepEqual(warps, ['spool']);
});

test('when the host lets the ships in, every device drops the story in the same moment and shows its own planet', () => {
    const match = createTestMatch(['host', 'ann', 'bo', 'cy'], { start: withIntro });
    const arrived = new Map();
    const warps = [];
    match.clients[0].session.events.on('warp', ({ stage }) => warps.push(stage));
    for (let time = 0; time < INTRO.seconds + 1; time += 1 / 60) {
        match.step();
        for (const device of match.devices) {
            if (!arrived.has(device.id) && device.world.player?.alive) arrived.set(device.id, match.clock());
        }
    }

    assert.equal(arrived.size, 4);
    const times = [...arrived.values()];
    assert.ok(Math.max(...times) - Math.min(...times) < 0.04, `everybody is in within a frame or two of each other: ${times}`);
    assert.ok(Math.abs(times[0] - INTRO.seconds) < 0.1, 'when the host\'s count ran out');
    for (const device of match.devices) {
        const pilot = match.server.pilots.get(device.id);
        assert.equal(device.world.player.pilotId, device.id);
        assert.equal(device.world.sectorId, pilot.zone.sectorId, 'at the planet their side starts on');
        assert.equal(device.ui.matchIntro, null);
        assert.equal(device.ui.match.intro, null);
        assert.equal(device.world.ships.filter((ship) => ship.classId === BATTLE_ROYALE.station.classId).length, 1, 'the place is the host\'s: nothing of the stage is left in it');
        assert.equal(device.world.singularity.size, 0);
        assert.equal(device.world.skyTravel.length(), 0, 'and the sky is this planet\'s, standing still');
        assert.equal(device.world.captureMarks.length, 0, 'with no ring round anything');
        assert.equal(presenterOf(device).intro, null);
    }
    assert.deepEqual(warps, ['spool', 'arrive'], 'out of the story\'s jump into the system');
    match.run(2);
    for (const device of match.devices) assert.equal(device.world.warpFactor, 0, 'and the streaks let go');
});

test('a device on a slow link shows the same story and enters with the rest', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro, latency: 0.15 });
    match.run(5);
    const [ann] = match.clients;
    const host = presenterOf(match.host).intro.clock.elapsed;
    assert.ok(Math.abs(presenterOf(ann).intro.clock.elapsed - host) < 0.5);

    // Its page is in the background for a while: its own clock stops, the host's does not.
    presenterOf(ann).intro.clock.elapsed = 1;
    match.run(0.6);
    assert.ok(Math.abs(presenterOf(ann).intro.clock.elapsed - presenterOf(match.host).intro.clock.elapsed) < 1.4, 'the host\'s next word puts it right');

    match.run(INTRO.seconds - 5.6 + 0.4);
    assert.ok(ann.world.player?.alive && match.host.world.player?.alive, 'in together, a link\'s delay apart');
});

test('a player skips: their device says so and goes on waiting; when all have, all are in at once, early', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: withIntro });
    const [ann, bo] = match.clients;
    match.run(0.3);
    presenterOf(ann).skipIntro();
    match.run(0.3);
    assert.equal(ann.ui.matchIntro.skipped, false, 'a press in the first moment is the one that started the match');
    assert.equal(match.server.mode.introSkips.size, 0);

    match.run(1.4);
    presenterOf(ann).skipIntro();
    presenterOf(ann).skipIntro();
    match.run(0.3);
    assert.equal(ann.ui.matchIntro.skipped, true);
    assert.deepEqual(ann.ui.match.skip, { voted: 1, voters: 3, you: true });
    assert.deepEqual(bo.ui.match.skip, { voted: 1, voters: 3, you: false }, 'the others see that somebody has');
    assert.equal(bo.ui.matchIntro.skipped, false);
    assert.equal(ann.world.player.alive, false, 'she is not in the system before the others');
    assert.equal(ann.world.sectorId, INTRO.fall.sectorId, 'the story goes on behind her list of the sides');

    presenterOf(bo).skipIntro();
    presenterOf(match.host).skipIntro();
    match.run(0.2);
    assert.ok(match.clock() < 3, 'well before the story would have ended');
    for (const device of match.devices) {
        assert.ok(device.world.player?.alive, `${device.id} is in`);
        assert.equal(device.ui.matchIntro, null);
        assert.equal(device.ui.match.intro, null);
    }
});

test('a wish to skip that a new host never heard of is told again', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    const [ann] = match.clients;
    match.run(1);
    presenterOf(ann).skipIntro();
    match.run(0.2);
    assert.ok(match.server.mode.introSkips.has('ann'));

    // As after a takeover from a checkpoint written before she asked.
    match.server.mode.introSkips.clear();
    match.run(2);
    assert.ok(match.server.mode.introSkips.has('ann'));
    assert.equal(match.server.pilots.get('ann').guard.strikes, 0);
});

test('leaving during the story leaves nothing of it behind', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    match.run(INTRO.fall.seconds + 2);
    const [ann] = match.clients;
    assert.ok(ann.world.singularity.size > 0);

    ann.session.enterTitle();

    assert.equal(ann.ui.matchIntro, null);
    assert.equal(ann.world.singularity.size, 0);
    assert.equal(ann.world.screenFade, 0);
    assert.equal(ann.world.warpFactor, 0);
    assert.equal(ann.session.phase, 'title');
});

test('a device that gives its picture back to the host is sent the place it is in again, whole', () => {
    // The mechanism under the story's end (ClientMatch.leaveStage), here in the middle of a match:
    // the host's welcome for this place came long ago, so the device has to ask for it again.
    const match = createTestMatch(['host', 'ann']);
    match.run(0.5);
    const [ann] = match.clients;
    const sectorId = ann.world.sectorId;
    const ships = ann.world.ships.length;

    ann.match.takeStage(INTRO.fall.sectorId);
    match.run(0.5);
    assert.equal(ann.world.ships.length, 0);
    assert.equal(ann.world.sectorId, INTRO.fall.sectorId);

    ann.match.leaveStage();
    ann.match.leaveStage();
    match.run(0.5);
    assert.equal(ann.world.sectorId, sectorId);
    assert.equal(ann.world.player?.pilotId, 'ann');
    assert.ok(ann.world.player.alive);
    assert.equal(ann.world.ships.length, ships);
    assert.equal(match.server.pilots.get('ann').guard.strikes, 0);
});

test('a match with no introduction shows none', () => {
    const match = createTestMatch(['host', 'ann']);
    match.run(0.5);
    for (const device of match.devices) {
        assert.equal(device.ui.matchIntro ?? null, null);
        assert.ok(device.world.player?.alive);
        assert.equal(presenterOf(device).intro, null);
    }
});

// ---- In the headset --------------------------------------------------------------------------

const WATCHING = { act: INTRO_ACT.GATE, line: 4, sides: true, skipped: false };
const introState = (matchIntro, skip = { voted: 0, voters: 2, you: false }) => ({
    match: {
        phase: MATCH_PHASE.PLAYING, intro: 3, skip, you: { faction: UMBRA },
        players: [{ id: 'a', name: 'Ann', faction: DAWN }, { id: 'b', name: 'Bo', faction: UMBRA }, { id: 'c', name: 'Cy', faction: UMBRA }],
    },
    matchIntro,
    matchOutro: null,
});

test('in the headset nothing is put over the story - until the pilot skips it', () => {
    const watching = introState(WATCHING);
    assert.equal(isStoryShown(watching), true);
    assert.equal(matchMenuPlace(watching, false), MENU_PLACE.NONE);
    assert.equal(isMenuShown(matchMenuPlace(watching, false)), false);

    const skipped = introState({ ...WATCHING, skipped: true });
    assert.equal(isStoryShown(skipped), false);
    assert.equal(matchMenuPlace(skipped, false), MENU_PLACE.FRONT, 'then the list of the sides hangs in front');

    const flying = { ...watching, match: { ...watching.match, intro: null }, matchIntro: null };
    assert.equal(isStoryShown(flying), false);
    assert.equal(matchMenuPlace(flying, false), MENU_PLACE.FRONT);
    assert.equal(isStoryShown({ match: null, matchIntro: null }), false);
});

const words = (key, params) => (params ? `${key}${JSON.stringify(params)}` : key);

test('the headset\'s caption: the line that is up, the pilot\'s own side first, and how to skip', () => {
    const goal = INTRO.goalFrom;
    const first = storyCaption({ act: INTRO_ACT.FALL, line: 0, sides: false, skipped: false }, introState(null).match, words, goal);
    assert.equal(first.title, 'mp.intro.title');
    assert.equal(first.line, 'mp.intro.line1');
    assert.deepEqual([first.last, first.yours, first.others], [false, null, null]);
    assert.ok(first.hint.startsWith('mp.intro.skipVR') && first.hint.includes('mp.intro.entering{"seconds":3}'));

    const story = storyCaption({ ...WATCHING, line: goal - 1 }, introState(null).match, words, goal);
    assert.deepEqual([story.line, story.last], [`mp.intro.line${goal}`, false]);
    const end = storyCaption(WATCHING, introState(null, { voted: 1, voters: 2, you: false }).match, words, goal);
    assert.equal(end.title, null);
    assert.equal(end.line, 'mp.intro.line5');
    assert.equal(end.last, true, 'a line that says what to do stands out');
    assert.ok(end.yours.includes('mp.faction.umbra') && end.yours.includes('"count":2'), end.yours);
    assert.ok(end.others.includes('mp.faction.dawn') && end.others.includes('mp.faction.pirate') && !end.others.includes('umbra'), end.others);
    assert.ok(end.hint.includes('mp.intro.votes{"voted":1,"voters":2'), 'and that somebody has skipped already');
});

test('the caption is drawn under the line of sight, clear of the middle of the view', () => {
    const calls = [];
    const state = { font: '', fillStyle: '', strokeStyle: '', textAlign: '', textBaseline: '', lineWidth: 1, lineJoin: '' };
    const ctx = new Proxy(state, {
        get(target, name) {
            if (name === 'measureText') return (text) => ({ width: [...String(text)].length * 9 });
            if (name in target) return target[name];
            return (...args) => calls.push({ name, args, font: target.font });
        },
        set(target, name, value) {
            target[name] = value;
            return true;
        },
    });
    const goal = INTRO.goalFrom;
    const long = { ...storyCaption(WATCHING, introState(null).match, (key) => translate('en', key).replace(/\{\w+\}/g, '4'), goal), title: 'Helion is dying' };
    drawStoryCaption(ctx, long, 640, 'sans-serif');

    const texts = calls.filter((call) => call.name === 'fillText');
    assert.ok(texts.length >= 5, 'title, the line (wrapped), the sides, the hint');
    for (const { args: [text, x, y] } of texts) {
        assert.equal(x, 320, 'centred');
        assert.ok(y > 300 && y < 460, `"${text}" at ${y}: well under the line of sight (240), inside the pane (480)`);
        assert.ok([...text].length * 9 <= 640, 'and never wider than the pane');
    }
    assert.equal(calls.filter((call) => call.name === 'fillRect' || call.name === 'rect').length, 0, 'words only: no panel behind them');
    assert.equal(calls.filter((call) => call.name === 'strokeText').length, texts.length, 'each with a dark edge, to read over a bright sky');
});
