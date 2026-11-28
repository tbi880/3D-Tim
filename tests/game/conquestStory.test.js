import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE, PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { CONQUEST } from '../../src/game/config/conquest.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { SECTORS } from '../../src/game/config/sectors.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { areHostile } from '../../src/game/core/systems/damage.js';
import { translate } from '../../src/game/i18n/index.js';
import { introWords } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { INTRO_ACT, introMoment } from '../../src/game/modes/battleRoyale/introShow.js';
import { STATION_TAG, stationPose } from '../../src/game/modes/battleRoyale/station.js';
import { CONQUEST_ENDING_ACT, GUN, Reckoning } from '../../src/game/modes/conquest/conquestEnding.js';
import { CONQUEST_MODE } from '../../src/game/modes/conquest/ConquestMode.js';
import { Arrival, CONQUEST_ACT, Standoff } from '../../src/game/modes/conquest/conquestShow.js';
import { MATCH_PHASE } from '../../src/game/net/match/matchState.js';
import { WARP_IN_DISTANCE } from '../../src/game/scene/effects/warpPath.js';
import { createTestMatch } from './support/matchHarness.js';

/**
 * Conquest's story: what every device stages before the match (the fleet's arrival, the
 * system and its stations at work, the others who want the same ore: conquestShow.js,
 * ConquestIntroStage.js) and after it (the reckoning: conquestEnding.js,
 * ConquestEndingStage.js). The rules themselves are in conquest.test.js.
 */

const INTRO = CONQUEST.intro;
const OUTRO = CONQUEST.outro;
const { DAWN, UMBRA, PIRATE } = FACTION;
const forwardOf = (quaternion) => new Vector3(0, 0, -1).applyQuaternion(quaternion);
const listed = (ships) => ships.flatMap(([classId, count]) => Array(count).fill(classId));
const stationOf = (planetId) => stationPose(SECTORS[STAR_SYSTEM.planets.find((planet) => planet.id === planetId).sectorId].playerStart, BATTLE_ROYALE.station);
/** The second each act of the introduction starts at. */
const startOf = (act) => INTRO.acts.slice(0, INTRO.acts.indexOf(act)).reduce((sum, earlier) => sum + INTRO[earlier].seconds, 0);
/** How near the straight line through `from` along `along` (a unit vector) comes to `point`, at most `reach` metres down it either way. */
const missBy = (from, along, point, reach) => {
    const to = point.clone().sub(from);
    const down = Math.max(-reach, Math.min(reach, to.dot(along)));
    return to.addScaledVector(along, -down).length();
};

// ---- Before the match: the choreography --------------------------------------------------------

test('the story before a conquest match is three acts that fill it: the arrival, the system, the others', () => {
    assert.deepEqual(INTRO.acts, [CONQUEST_ACT.ARRIVAL, CONQUEST_ACT.ROAD, CONQUEST_ACT.RIVALS]);
    assert.equal(CONQUEST_ACT.ROAD, INTRO_ACT.ROAD, 'the flight across the system is the evacuation\'s');
    assert.ok(Math.abs(INTRO.acts.reduce((sum, act) => sum + INTRO[act].seconds, 0) - INTRO.seconds) < 1e-9);
    assert.equal(introMoment(0, INTRO).act, CONQUEST_ACT.ARRIVAL);
    assert.equal(introMoment(startOf(CONQUEST_ACT.ROAD) + 0.1, INTRO).act, CONQUEST_ACT.ROAD);
    assert.equal(introMoment(startOf(CONQUEST_ACT.RIVALS) + 0.1, INTRO).act, CONQUEST_ACT.RIVALS);
    assert.equal(introMoment(INTRO.seconds, INTRO).act, CONQUEST_ACT.RIVALS);
    assert.equal(introMoment(0, BATTLE_ROYALE.intro).act, INTRO_ACT.FALL, 'the evacuation still tells its own');

    // A line of words for every stretch of it, each long enough to be read; the rule comes last, in the goal's colour.
    assert.ok(INTRO.lines.every((from, index) => index === 0 || from - INTRO.lines[index - 1] >= 2));
    assert.ok(INTRO.seconds - INTRO.lines.at(-1) >= 2);
    assert.equal(INTRO.goalFrom, INTRO.lines.length - 1);
    INTRO.lines.forEach((from, index) => assert.equal(introMoment(from + 0.05, INTRO).line, index));
    const words = introWords({ mode: CONQUEST_MODE });
    for (const locale of ['zh', 'en']) {
        const lines = INTRO.lines.map((from, index) => translate(locale, `${words.line}${index + 1}`, { seconds: CONQUEST.ore.seconds, amount: CONQUEST.ore.amount }));
        assert.equal(new Set(lines).size, INTRO.lines.length, `${locale}: ${lines}`);
        assert.ok(lines.every((line) => line && !line.startsWith('mp.')), `${locale}: ${lines}`);
        assert.ok(!translate(locale, 'mp.conquest.intro.mining').startsWith('mp.'));
    }
    // The others are named once they are in the picture.
    assert.equal(introMoment(startOf(CONQUEST_ACT.RIVALS) - 0.1, INTRO).sides, false);
    assert.equal(introMoment(startOf(CONQUEST_ACT.RIVALS) + 0.1, INTRO).sides, true);
});

test('act one: the side\'s fleet drops out of warp ahead of an eye that never turns, one ship after another', () => {
    const timing = INTRO.arrival;
    for (const side of PLAYER_FACTIONS) {
        const show = new Arrival({ timing, side });
        assert.deepEqual(show.ships.map((ship) => ship.classId), listed(timing.fleets[side]), side);
        assert.ok(show.ships.every((ship) => ship.faction === side));

        const [eye, later, turn, laterTurn] = [new Vector3(), new Vector3(), new Quaternion(), new Quaternion()];
        show.placeViewer(0, eye, turn);
        show.placeViewer(timing.seconds, later, laterTurn);
        assert.ok(turn.angleTo(laterTurn) < 1e-6, 'the eye never turns');
        assert.ok(Math.abs(later.clone().sub(eye).dot(show.look) - timing.drift * timing.seconds) < 1e-6, 'it drifts the way it looks');

        const lands = show.ships.map((ship) => ship.landsAt);
        assert.ok(lands.every((at, index) => index === 0 || at > lands[index - 1]), `${side}: ${lands}`);
        assert.ok(lands[0] - timing.warp >= timing.cut * 0.5 && lands.at(-1) < timing.seconds - 1, 'all there with time to look at them');
        const [position, quaternion] = [new Vector3(), new Quaternion()];
        show.ships.forEach((ship, index) => {
            assert.equal(show.placeShip(index, ship.landsAt - timing.warp - 0.01, position, quaternion).due, false, 'not there before its streak begins');
            const coming = show.placeShip(index, ship.landsAt - timing.warp / 2, position, quaternion);
            assert.deepEqual([coming.due, Math.abs(coming.left - timing.warp / 2) < 1e-9], [true, true]);
            const there = show.placeShip(index, timing.seconds, position, quaternion);
            assert.deepEqual([there.due, there.left], [true, 0]);
            // In front of the eye, inside the picture, noses the way the eye looks: they came in past it.
            show.placeViewer(timing.seconds, eye, turn);
            const to = position.clone().sub(eye);
            const ahead = to.dot(show.look);
            assert.ok(ahead > SHIP_CLASSES[ship.classId].radius * 1.5, `${side} ${ship.classId}: ${ahead}`);
            assert.ok(to.clone().addScaledVector(show.look, -ahead).length() < ahead * 0.8, `${side} ${ship.classId} is in the picture`);
            assert.ok(forwardOf(quaternion).dot(show.look) > 0.999);
        });
        assert.equal(show.fade(0), 1);
        assert.equal(show.fade(timing.seconds / 2), 0);
        assert.equal(show.fade(timing.seconds), 1, 'dark before the next act');
    }
});

test('act three: at a station the side holds and mines, the others drop out of warp beyond its ships', () => {
    const timing = INTRO.rivals;
    const station = stationOf(timing.planet);
    for (const holder of PLAYER_FACTIONS) {
        const show = new Standoff({ station, timing, warp: INTRO.warp, holder, sides: PLAYER_FACTIONS });
        const guard = show.ships.slice(0, show.guards);
        const rivals = show.ships.slice(show.guards);
        assert.deepEqual(guard.map((ship) => ship.classId), listed(timing.own.ships[holder]));
        assert.ok(guard.every((ship) => ship.own && ship.faction === holder));
        assert.deepEqual([...new Set(rivals.map((ship) => ship.faction))].sort(), PLAYER_FACTIONS.filter((side) => side !== holder).sort());
        assert.ok(show.mark.position.distanceTo(station.position) < SHIP_CLASSES[BATTLE_ROYALE.station.classId].radius * 1.5, 'the ring is the station\'s');

        const [eye, turn, laterTurn, position, quaternion] = [new Vector3(), new Quaternion(), new Quaternion(), new Vector3(), new Quaternion()];
        show.placeViewer(0, eye, turn);
        show.placeViewer(timing.seconds, new Vector3(), laterTurn);
        assert.ok(turn.angleTo(laterTurn) < 1e-6, 'the eye never turns');

        const ahead = (ship) => ship.position.clone().sub(eye).dot(show.look);
        const farthestGuard = Math.max(...guard.map(ahead));
        guard.forEach((ship, index) => {
            assert.deepEqual(show.placeShip(index, 0, position, quaternion), { due: true, left: 0, fallen: false }, 'the guard is there from the start');
            assert.ok(ahead(ship) > 0);
        });
        rivals.forEach((ship, at) => {
            const index = show.guards + at;
            assert.ok(ship.landsAt - timing.others.warp > timing.cut * 0.5 && ship.landsAt <= show.fireAt, `${holder}: ${ship.classId} lands at ${ship.landsAt}`);
            assert.equal(show.placeShip(index, ship.landsAt - timing.others.warp - 0.01, position, quaternion).due, false);
            assert.equal(show.placeShip(index, ship.landsAt, position, quaternion).left, 0);
            assert.ok(ahead(ship) > farthestGuard - timing.others.spread[2] - 1, 'beyond the side\'s ships');
            // A ship dropping out of warp is a streak kilometres long along its nose: it is not to go through the eye.
            const miss = missBy(ship.position, forwardOf(ship.quaternion), eye, WARP_IN_DISTANCE);
            assert.ok(miss > 250, `${holder}: the streak of ${ship.faction}'s ${ship.classId} passes ${Math.round(miss)} m from the eye`);
        });
        // Both of the others are there before either fleet is whole.
        const firstOf = (side) => Math.min(...rivals.filter((ship) => ship.faction === side).map((ship) => ship.landsAt));
        const lastOf = (side) => Math.max(...rivals.filter((ship) => ship.faction === side).map((ship) => ship.landsAt));
        const [one, other] = PLAYER_FACTIONS.filter((side) => side !== holder);
        assert.ok(firstOf(one) < lastOf(other) && firstOf(other) < lastOf(one));
    }
});

test('act three: once they are all there the shooting starts, a ship is lost on either side, and it ends in the jump', () => {
    const timing = INTRO.rivals;
    const show = new Standoff({ station: stationOf(timing.planet), timing, warp: INTRO.warp, holder: UMBRA, sides: PLAYER_FACTIONS });
    const shotsAt = (elapsed) => {
        const shots = [];
        show.shots(elapsed, (from, to) => shots.push([from, to]));
        return shots;
    };
    assert.deepEqual(shotsAt(show.fireAt - 0.05), [], 'nobody fires before the last of them is there');
    let fired = 0;
    for (let elapsed = show.fireAt; elapsed < timing.seconds; elapsed += 1 / 30) {
        for (const [from, to] of shotsAt(elapsed)) {
            fired += 1;
            const [firing, hit] = [show.ships[from], show.ships[to]];
            assert.notEqual(firing.own, hit.own, 'the guard at the others, the others at the guard');
            assert.ok(firing.fallsAt === null || elapsed < firing.fallsAt, 'a ship that is lost fires no more');
            assert.ok(hit.fallsAt === null || elapsed < hit.fallsAt, 'and is shot at no more');
        }
    }
    assert.ok(fired > 30, `${fired} beams`);

    const lost = show.ships.filter((ship) => ship.fallsAt !== null);
    assert.deepEqual(lost.map((ship) => ship.own).sort(), [false, true], 'one of the others, and one of the side\'s own');
    assert.ok(lost.every((ship) => SHIP_CLASSES[ship.classId].radius < 100), 'small ones: the flagships stay');
    for (const ship of lost) {
        const index = show.ships.indexOf(ship);
        assert.ok(ship.fallsAt > show.fireAt && ship.fallsAt < timing.seconds - 0.8, 'under fire, and seen before the jump takes the picture');
        assert.equal(show.placeShip(index, ship.fallsAt - 0.01, new Vector3(), new Quaternion()).fallen, false);
        assert.equal(show.placeShip(index, ship.fallsAt, new Vector3(), new Quaternion()).fallen, true);
    }
    assert.equal(show.fade(0), 1);
    assert.equal(show.fade(timing.seconds), 0, 'the jump takes the picture, not the dark');
    assert.equal(show.warp(timing.seconds - INTRO.warp - 0.01), 0);
    assert.ok(Math.abs(show.warp(timing.seconds) - 1) < 1e-9);
});

// ---- Before the match: on each device -----------------------------------------------------------

const presenterOf = (device) => device.session.match.presenter ?? device.session.match.client.presenter;
const withIntro = { mode: CONQUEST_MODE, settings: { intro: 'play' } };
const sideOf = (device) => device.ui.match.you.faction;

test('each device stages the arrival of its own side\'s fleet: nothing there, then ship after ship out of warp', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: withIntro });
    const arrivals = match.devices.map((device) => {
        const seen = { started: 0, flashed: 0 };
        device.world.events.on('warpInStarted', () => { seen.started += 1; });
        device.world.events.on('warpFlash', () => { seen.flashed += 1; });
        return seen;
    });
    match.run(0.3);
    for (const device of match.devices) {
        assert.equal(device.world.sectorId, INTRO.arrival.sectorId);
        assert.deepEqual(device.ui.matchIntro, { act: CONQUEST_ACT.ARRIVAL, line: 0, sides: false, skipped: false }, device.id);
        assert.equal(device.world.ships.length, 0, 'nobody is there yet: the picture comes up on an empty sky');
        assert.equal(device.world.player.alive, false, 'the eye is no ship');
        assert.equal(device.world.controlsLocked, true);
    }
    match.run(INTRO.arrival.seconds - 1);
    for (const [index, device] of match.devices.entries()) {
        const fleet = listed(INTRO.arrival.fleets[sideOf(device)]);
        assert.deepEqual(device.world.ships.map((ship) => ship.classId), fleet, device.id);
        assert.ok(device.world.ships.every((ship) => ship.faction === sideOf(device) && !ship.arriving && ship.speed === 0 && ship.pilotId == null));
        assert.deepEqual(arrivals[index], { started: fleet.length, flashed: fleet.length }, 'each came in as a streak and stopped in a flash');
    }
    assert.equal(match.server.pilots.get('ann').guard.strikes, 0, 'none of this is the host\'s business');
});

test('the second act is the flight across the system: under each station\'s ring it says the station is being mined', () => {
    const match = createTestMatch(['host', 'ann'], { start: withIntro });
    match.run(startOf(CONQUEST_ACT.ROAD) + INTRO.road.seconds * 0.7);
    for (const device of match.devices) {
        assert.equal(device.ui.matchIntro.act, CONQUEST_ACT.ROAD);
        assert.equal(device.world.sectorId, INTRO.road.sectorId);
        assert.ok(device.world.captureMarks.length > 0);
        assert.ok(device.world.captureMarks.every((mark) => mark.color === SIDE_COLORS[sideOf(device)] && mark.label === translate('en', 'mp.conquest.intro.mining')), JSON.stringify(device.world.captureMarks.map((mark) => mark.label)));
        assert.equal(device.world.singularity.size, 0, 'no black hole in this sky');
    }
});

test('the last act: a station of the side\'s own, the others out of warp at it, fire, and the jump into the match', () => {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: withIntro });
    const timing = INTRO.rivals;
    const from = startOf(CONQUEST_ACT.RIVALS);
    match.run(from + 0.2);
    const sector = STAR_SYSTEM.planets.find((planet) => planet.id === timing.planet).sectorId;
    for (const device of match.devices) {
        const { world } = device;
        assert.equal(device.ui.matchIntro.act, CONQUEST_ACT.RIVALS);
        assert.equal(world.sectorId, sector);
        assert.ok(world.findByTag(STATION_TAG));
        const guard = world.ships.filter((ship) => !ship.hasTag(STATION_TAG));
        assert.deepEqual(guard.map((ship) => ship.classId), listed(timing.own.ships[sideOf(device)]), 'only the side\'s own ships yet');
        assert.deepEqual(world.captureMarks.map((mark) => [mark.progress, mark.taken, mark.color]), [[1, 1, SIDE_COLORS[sideOf(device)]]], 'the station is the side\'s');
        assert.equal(world.beams.length, 0);
    }
    const wrecks = match.devices.map((device) => {
        const seen = [];
        device.world.events.on('explosion', ({ ship }) => { if (ship) seen.push(ship); });
        return seen;
    });
    // (Until the firing has gone on a while.)
    match.run(timing.seconds * (timing.fire.from + 0.1));
    for (const device of match.devices) {
        const { world } = device;
        const sides = new Set(world.ships.filter((ship) => !ship.hasTag(STATION_TAG)).map((ship) => ship.faction));
        assert.deepEqual([...sides].sort(), [...PLAYER_FACTIONS].sort(), 'every side is there now');
        assert.ok(world.beams.length > 0, 'and they are shooting');
        assert.ok(world.beams.every((beam) => areHostile(beam.from, beam.to)));
    }
    match.run(from + timing.seconds - 0.2 - presenterOf(match.host).intro.clock.elapsed);
    for (const [index, device] of match.devices.entries()) {
        assert.deepEqual(wrecks[index].map((ship) => ship.faction === sideOf(device)).sort(), [false, true], 'a ship lost on either side');
        assert.ok(device.world.warpFactor > 0.5, 'the jump\'s streaks');
    }
    match.run(1.5);
    for (const device of match.devices) {
        assert.equal(device.ui.match.intro, null);
        assert.equal(device.ui.matchIntro ?? null, null);
        assert.equal(device.world.captureMarks.length, 0, 'nothing of the story is left');
        assert.ok(device.world.player?.alive, 'everybody is in their own ship, in the system');
    }
});

// ---- After the match: the choreography --------------------------------------------------------

const fleetOf = (faction) => ({ faction, classes: listed(OUTRO.fleets[faction]) });
/** The reckoning as a device of `viewer`'s side shows it once `winner` has won. */
const reckoning = (winner, viewer) => {
    const won = viewer === winner;
    const others = PLAYER_FACTIONS.filter((side) => side !== winner);
    const near = won ? [winner] : [viewer, ...others.filter((side) => side !== viewer)];
    return new Reckoning({ station: stationOf(OUTRO.planet), timing: OUTRO, won, near: near.map(fleetOf), far: (won ? others : [winner]).map(fleetOf) });
};

test('the reckoning: the winner\'s fleet in a firing line, everybody else\'s adrift before it - whichever side the viewer is of', () => {
    for (const winner of PLAYER_FACTIONS) {
        for (const viewer of PLAYER_FACTIONS) {
            const show = reckoning(winner, viewer);
            const label = `${winner} won, seen by ${viewer}`;
            assert.equal(show.seconds, OUTRO.spoils.seconds + OUTRO.purge.seconds);
            assert.equal(show.act(0), CONQUEST_ENDING_ACT.SPOILS);
            assert.equal(show.act(OUTRO.spoils.seconds + 0.01), CONQUEST_ENDING_ACT.PURGE);
            const [own, ...rest] = show.ships;
            assert.deepEqual([own.viewer, own.winner], [true, viewer === winner], label);
            assert.equal(rest.length, PLAYER_FACTIONS.reduce((sum, side) => sum + listed(OUTRO.fleets[side]).length, 0), label);
            assert.ok(rest.every((ship) => ship.winner === (ship.faction === winner)), label);

            const place = (index, elapsed) => {
                const [position, quaternion] = [new Vector3(), new Quaternion()];
                return { shot: show.placeShip(index, elapsed, position, quaternion), position, quaternion };
            };
            // The eye is the viewer's own ship: it drifts the way it looks and never turns.
            const [start, end] = [place(0, 0), place(0, show.seconds)];
            assert.ok(start.quaternion.angleTo(end.quaternion) < 1e-6, label);
            assert.ok(end.position.clone().sub(start.position).normalize().dot(show.look) > 0.999, label);
            show.ships.forEach((ship, index) => {
                if (ship.viewer) return;
                const [early, late] = [place(index, 0), place(index, OUTRO.spoils.seconds)];
                assert.ok(early.position.distanceTo(late.position) < 1e-9, 'nobody goes anywhere');
                const to = early.position.clone().sub(start.position);
                assert.ok(to.dot(show.look) > SHIP_CLASSES[ship.classId].radius, `${label}: ${ship.faction}'s ${ship.classId} is in front of the eye`);
                if (ship.winner) {
                    assert.ok(early.quaternion.angleTo(late.quaternion) < 1e-6, 'the firing line holds still');
                } else {
                    const turned = early.quaternion.angleTo(late.quaternion);
                    assert.ok(turned > OUTRO.tumble[0] * OUTRO.spoils.seconds * 0.9 && turned < OUTRO.tumble[1] * OUTRO.spoils.seconds * 1.1, `${label}: a dead ship turns over slowly (${turned})`);
                }
            });
            // The guns point at the drifting fleets.
            const marks = show.ships.filter((ship) => !ship.winner && !ship.viewer);
            const middle = marks.reduce((sum, ship) => sum.add(ship.position), new Vector3()).divideScalar(marks.length);
            for (const ship of show.ships.filter((each) => each.winner && !each.viewer)) {
                assert.ok(forwardOf(ship.quaternion).dot(middle.clone().sub(ship.position).normalize()) > 0.7, `${label}: ${ship.classId} faces them`);
            }
            assert.equal(show.fade(0), 1);
            assert.equal(show.fade(OUTRO.spoils.seconds), 0);
            assert.equal(show.fade(show.seconds), 1);
        }
    }
});

test('the reckoning: every gun takes aim, they fire together, and nothing of the others is left - a viewer who lost goes last', () => {
    for (const viewer of [DAWN, PIRATE]) {
        const show = reckoning(DAWN, viewer);
        const won = viewer === DAWN;
        const shotsAt = (elapsed) => {
            const shots = [];
            show.shots(elapsed, (gun, mark, what, share) => shots.push({ gun, mark, what, share }));
            return shots;
        };
        assert.deepEqual(shotsAt(OUTRO.spoils.seconds - 0.01), [], 'the first act is only the picture');
        assert.deepEqual(show.volleys, OUTRO.purge.volleys.map((share) => OUTRO.spoils.seconds + OUTRO.purge.seconds * share));

        const marks = show.ships.map((ship, index) => ({ ship, index })).filter(({ ship }) => !ship.winner);
        assert.equal(marks.length, show.ships.filter((ship) => ship.faction !== DAWN || (ship.viewer && !won)).length);
        // Before the first volley: a line of light from a gun to each mark of that volley, growing.
        const aiming = shotsAt(show.volleys[0] - 0.2);
        assert.ok(aiming.length > 0 && aiming.every(({ what, share }) => what === GUN.AIM && share > 0 && share < 1));
        assert.deepEqual(aiming.map(({ mark }) => mark).sort(), marks.filter(({ ship }) => ship.volley === 0).map(({ index }) => index).sort());
        for (const [turn, firedAt] of show.volleys.entries()) {
            const volley = shotsAt(firedAt + OUTRO.purge.burst / 2).filter(({ what }) => what === GUN.FIRE);
            assert.deepEqual(volley.map(({ mark }) => mark).sort(), marks.filter(({ ship }) => ship.volley === turn).map(({ index }) => index).sort(), `volley ${turn}: one beam for each of its marks`);
            assert.ok(volley.length >= marks.length / show.volleys.length - 1, 'the marks are shared out between the volleys');
            for (const { gun, mark } of volley) {
                assert.deepEqual([show.ships[gun].winner, show.ships[gun].viewer, show.ships[mark].winner], [true, false, false], 'a gun of the firing line - never the viewer\'s own - at one of the others');
                const lostAt = show.ships[mark].fallsAt;
                assert.ok(lostAt > firedAt && lostAt < firedAt + 1.5, `hit, then lost (${lostAt - firedAt} s)`);
            }
            assert.deepEqual(shotsAt(firedAt + OUTRO.purge.burst + 0.01).filter(({ what }) => what === GUN.FIRE), []);
        }
        // The farthest go first.
        const eye = show.ships[0].position;
        const byVolley = (turn) => marks.filter(({ ship }) => ship.volley === turn && !ship.viewer).map(({ ship }) => ship.position.distanceTo(eye));
        assert.ok(Math.min(...byVolley(0)) >= Math.max(...byVolley(show.volleys.length - 1)) - 1e-6);
        for (const { ship, index } of marks) {
            assert.equal(show.placeShip(index, ship.fallsAt - 0.01, new Vector3(), new Quaternion()), false);
            assert.equal(show.placeShip(index, ship.fallsAt, new Vector3(), new Quaternion()), true);
        }
        show.ships.forEach((ship, index) => {
            if (ship.winner) assert.equal(show.placeShip(index, show.seconds, new Vector3(), new Quaternion()), false, 'nothing happens to the firing line');
        });
        if (won) {
            assert.equal(show.ownFallsAt, null);
            assert.ok(show.seconds - Math.max(...marks.map(({ ship }) => ship.fallsAt)) > 1.5, 'the winners look at what is left for a while');
        } else {
            assert.equal(show.ownFallsAt, show.ships[0].fallsAt);
            assert.ok(marks.every(({ ship }) => ship.viewer || ship.fallsAt < show.ownFallsAt), 'the viewer sees everybody else go first');
            assert.equal(show.fade(show.ownFallsAt), 0);
            assert.equal(show.fade(show.ownFallsAt + OUTRO.dark), 1, 'and the dark comes with their own ship');
            assert.ok(show.ownFallsAt + OUTRO.dark < show.seconds);
        }
    }
});

test('the ending\'s words are there in every language, for whoever won and whoever did not', () => {
    for (const locale of ['zh', 'en']) {
        const said = ['won', 'lost'].flatMap((kind) => [`mp.conquest.outro.${kind}`, `mp.conquest.outro.purge.${kind}`])
            .flatMap((words) => [translate(locale, `${words}.title`), translate(locale, `${words}.text`, { faction: 'X' })]);
        assert.ok(said.every((line) => line && !line.startsWith('mp.') && !line.includes('{')), `${locale}: ${said}`);
        assert.ok(!translate(locale, 'mp.conquest.outro.mined').startsWith('mp.'));
    }
});

// ---- After the match: on each device ----------------------------------------------------------

/** A three-player conquest match that time has just run out on, with the side of `winnerId` ahead. */
function decided(winnerId = 'host') {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: { mode: CONQUEST_MODE } });
    match.run(0.5);
    const { mode } = match.server;
    const winner = mode.contestants.get(winnerId).faction;
    mode.finish(winner);
    const of = (won) => match.devices.filter((device) => (mode.contestants.get(device.id).faction === winner) === won);
    return { match, mode, winner, winners: of(true), losers: of(false) };
}

test('a conquest match that somebody won plays the reckoning before the result: the spoils, then the purge', () => {
    const { match, winner } = decided();
    match.run(1);
    const sector = STAR_SYSTEM.planets.find((planet) => planet.id === OUTRO.planet).sectorId;
    for (const device of match.devices) {
        const won = sideOf(device) === winner;
        assert.equal(device.ui.match.phase, MATCH_PHASE.OVER);
        assert.equal(device.session.phase, 'playing', 'the result screen is not up yet');
        assert.deepEqual(device.ui.matchOutro, {
            winner, won, act: CONQUEST_ENDING_ACT.SPOILS, look: CONQUEST_ENDING_ACT.SPOILS,
            words: `mp.conquest.outro.${won ? 'won' : 'lost'}`, seconds: OUTRO.spoils.seconds,
        });
        const { world } = device;
        assert.equal(world.sectorId, sector);
        assert.equal(world.controlsLocked, true, 'nobody flies during it');
        assert.ok(world.findByTag(STATION_TAG));
        assert.deepEqual(world.captureMarks.map((mark) => [mark.progress, mark.color, mark.label]), [[1, SIDE_COLORS[winner], translate('en', 'mp.conquest.outro.mined')]], 'the winner\'s ring, whole');
        assert.equal(world.beams.length, 0);
        // Everybody is there: each side's fleet and its players' ships, under their names - the device's own is the eye.
        const cast = world.ships.filter((ship) => !ship.hasTag(STATION_TAG));
        assert.equal(cast.length, PLAYER_FACTIONS.reduce((sum, side) => sum + listed(OUTRO.fleets[side]).length, 0) + match.devices.length);
        assert.equal(world.player.pilotId, device.id);
        assert.deepEqual(cast.filter((ship) => ship.pilotId != null && ship !== world.player).map((ship) => ship.pilotId).sort(), match.devices.map((other) => other.id).filter((id) => id !== device.id).sort());
        // Whoever did not win has nothing left to burn.
        assert.ok(cast.every((ship) => ship.powerless === (ship.faction !== winner) && ship.speed === 0), device.id);
        assert.equal(world.player.powerless, !won);
    }

    match.run(OUTRO.spoils.seconds + OUTRO.purge.seconds * OUTRO.purge.volleys[0] - 1.2);
    for (const device of match.devices) {
        assert.equal(device.ui.matchOutro.act, CONQUEST_ENDING_ACT.PURGE);
        assert.equal(device.ui.matchOutro.words, `mp.conquest.outro.purge.${sideOf(device) === winner ? 'won' : 'lost'}`);
        assert.equal(device.ui.matchOutro.seconds, OUTRO.purge.seconds);
        assert.ok(device.world.beams.length > 0 && device.world.beams.every((beam) => beam.kind === 'lanceCharge' && beam.color === SIDE_COLORS[winner] && beam.from.faction === winner), 'the firing line takes aim');
        assert.ok(device.world.ships.every((ship) => ship.alive));
    }
    match.run(0.3 + OUTRO.purge.burst / 2);
    for (const device of match.devices) {
        const firing = device.world.beams.filter((beam) => beam.kind === 'cannon');
        assert.ok(firing.length > 0 && firing.every((beam) => beam.from.faction === winner && beam.from !== device.world.player), 'the volley');
    }
});

test('when the reckoning is over nothing of the losing sides is left; then the result comes up', () => {
    const { match, winner, winners, losers } = decided('ann');
    const wrecks = new Map(match.devices.map((device) => {
        const seen = [];
        device.world.events.on('explosion', ({ ship }) => { if (ship) seen.push(ship); });
        return [device, seen];
    }));
    match.run(OUTRO.spoils.seconds + OUTRO.purge.seconds - 0.3);
    for (const device of match.devices) {
        const { world } = device;
        assert.equal(device.session.phase, 'playing');
        const left = world.ships.filter((ship) => ship.alive && !ship.hasTag(STATION_TAG));
        assert.ok(left.length > 0 && left.every((ship) => ship.faction === winner), `${device.id}: ${left.map((ship) => ship.faction)}`);
        assert.ok(wrecks.get(device).every((ship) => ship.faction !== winner && ship.breakupSeconds === OUTRO.purge.breakup));
        assert.equal(world.beams.length, 0);
        assert.ok(world.screenFade > 0.5, 'going dark');
    }
    for (const device of winners) assert.equal(device.world.player.alive, true, 'whoever won is still in the firing line');
    for (const device of losers) {
        assert.equal(device.world.player.alive, false, 'whoever lost went with their fleet');
        assert.equal(wrecks.get(device).at(-1), device.world.player, 'last of all');
        assert.equal(device.world.screenFade, 1, 'and the dark with it');
    }
    match.run(0.6);
    for (const device of match.devices) {
        assert.equal(device.session.phase, 'matchover');
        assert.equal(device.ui.matchOutro, null);
    }
});
