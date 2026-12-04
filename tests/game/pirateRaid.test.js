import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION, PLAYER } from '../../src/game/config/gameConfig.js';
import { SHIP_CLASSES } from '../../src/game/config/shipClasses.js';
import { SPOIL, SPOILS, SPOIL_BIT, SPOIL_ORDER, WEAPONS, spoilsMask, spoilsOf } from '../../src/game/config/weapons.js';
import { GAME_EVENTS } from '../../src/game/core/EventBus.js';
import { World } from '../../src/game/core/World.js';
import { destroyShip } from '../../src/game/core/systems/damage.js';
import { startErosion } from '../../src/game/core/systems/erosion.js';
import { IDLE_CONTROLS } from '../../src/game/core/systems/playerFlight.js';
import { BR_EVENT, BR_REQUEST, RAID_VOTE_RESULT, SUMMON_REFUSAL } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { GEAR_STATE, describeLoadout, raidAlerts, sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../../src/game/modes/battleRoyale/collapse.js';
import { equipmentOffered } from '../../src/game/modes/battleRoyale/equipment.js';
import { RAID_STAGE, flagshipCourse, raidIdOf } from '../../src/game/modes/battleRoyale/raids.js';
import { squadIdOf } from '../../src/game/modes/battleRoyale/squads.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { t } from '../../src/game/i18n/index.js';
import { createTestMatch, createTestServer, plainHolds, shipOf } from './support/matchHarness.js';

/**
 * The pirates' reinforcements (BATTLE_ROYALE.raid; modes/battleRoyale/raids.js): calls handed
 * to the side by the clock and spent by a vote of its pilots, a squadron of fighters and a
 * battleship that flies to the station's dock, takes the station and plunders it; the spoils that brings (config/weapons.js SPOIL) and what each does; and what
 * the wreck of a battleship leaves for the others. Played on a bare server, as the rules' own
 * tests are.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const RAID = BATTLE_ROYALE.raid;
const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const [, , THIRD, FOURTH] = PLANETS;
const ALL = spoilsMask(SPOIL_ORDER);
const FRAME = 1 / 30;
/** Seconds a battleship's end takes, from its death to the great explosion: its own, longer than any other hull's. */
const WRECK_SECONDS = SHIP_CLASSES.marauder.breakupSeconds;

/**
 * A match with every pilot put on a chosen side at a chosen planet, engines stopped, and no
 * garrison anywhere (what the fleets do to a battleship is another test's):
 *   const game = arrange({ pip: [PIRATE, 'haven'], ann: [DAWN, 'haven'] });
 */
function arrange(seats, start = {}) {
    const names = Object.keys(seats);
    const game = createTestServer(names, { start });
    const { server, mode } = game;
    plainHolds(mode);
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) {
            if (ship.alive && !ship.isPlayer && !ship.invulnerable && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
        }
        place.hangars = [];
    }
    const told = new Map();
    for (const [name, [faction, planet]] of Object.entries(seats)) {
        const contestant = mode.contestants.get(name);
        const { pilot } = contestant;
        pilot.zone.world.removeShip(pilot.ship);
        contestant.faction = faction;
        contestant.summons = 0;
        const ship = mode.launch(contestant, mode.places.get(planet), { warpIn: false });
        ship.throttle = 0;
        // (Nobody is shot down by the way: a scene that is about a ship being lost destroys it itself.)
        ship.invulnerable = true;
        const heard = [];
        told.set(name, heard);
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { heard.push(entry); tell(...entry); };
    }
    mode.sidesAtStart = new Set(Object.values(seats).map(([faction]) => faction));
    game.who = (name) => mode.contestants.get(name);
    game.ship = (name) => server.pilots.get(name).ship;
    game.place = (planet) => mode.places.get(planet);
    game.world = (planet) => mode.places.get(planet).zone.world;
    game.npcs = (planet, classId) => game.world(planet).ships.filter((ship) => ship.alive && ship.classId === classId);
    game.ask = (name, request, data = {}) => mode.onRequest(server.pilots.get(name), request, data);
    game.state = (name) => mode.describeState(server.pilots.get(name));
    game.told = (name, event) => told.get(name).filter((entry) => entry[0] === WORLD_EVENT.MODE && entry[1] === event).map((entry) => entry[2]);
    /** Gives the pirates a call and has a pirate spend it - every other pirate agreeing; returns the raid it brought (or null). */
    game.call = (name) => {
        mode.raidCalls += 1;
        game.ask(name, BR_REQUEST.SUMMON);
        for (const other of mode.pirateCrew()) {
            if (other.pilot.id !== name) game.ask(other.pilot.id, BR_REQUEST.SUMMON_VOTE, { agree: true });
        }
        return mode.raidAt(mode.placeOf(game.who(name)));
    };
    /** Runs until `done()` or `seconds` have passed; returns the seconds it took. */
    game.until = (done, seconds) => {
        let elapsed = 0;
        while (!done() && elapsed < seconds) {
            game.run(FRAME, FRAME);
            elapsed += FRAME;
        }
        return elapsed;
    };
    return game;
}

// ---- The calls ---------------------------------------------------------------------------------

test('the clock gives the pirates a call at minutes 3, 7 and 12 - one for the side, shared - and a call not used is kept', () => {
    // (Conquest: no planet falls in while the minutes pass.)
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, THIRD] }, { mode: 'conquest' });
    const { mode } = game;
    assert.deepEqual(RAID.marks, [180, 420, 720]);
    const at = (seconds) => {
        mode.startedAt = game.server.time - seconds;
        game.run(FRAME, FRAME);
        return [mode.raidCalls, ...['pip', 'pat', 'ann'].map((name) => game.state(name).you.summons)];
    };
    assert.deepEqual(at(179), [0, 0, 0, 0]);
    assert.deepEqual(at(181), [1, 1, 1, 0], 'minute 3: one call, and both pirates see it');
    assert.deepEqual(game.told('pip', BR_EVENT.SUMMONS), [{ added: 1, summons: 1, fighters: RAID.fighters.count }]);
    assert.deepEqual(game.told('pat', BR_EVENT.SUMMONS), [{ added: 1, summons: 1, fighters: RAID.fighters.count }]);
    assert.deepEqual(game.told('ann', BR_EVENT.SUMMONS), []);
    assert.deepEqual(at(400), [1, 1, 1, 0], 'nothing between the marks');
    assert.deepEqual(at(421), [2, 2, 2, 0], 'minute 7: kept and added to');
    assert.deepEqual(at(721), [3, 3, 3, 0], 'minute 12');
    assert.deepEqual(at(800), [3, 3, 3, 0], 'and that is all of them');
});

test('a room\'s pace scales the marks, and a call spent by one pirate is spent for all of them', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, THIRD], ann: [DAWN, THIRD] }, { mode: 'conquest', settings: { pace: 'quick' } });
    const { mode } = game;
    destroyShip(game.world(THIRD), game.ship('pat'), null);
    mode.startedAt = game.server.time - RAID.marks[0] * BATTLE_ROYALE.paces.quick.timeScale - 1;
    game.run(FRAME, FRAME);
    assert.equal(mode.raidCalls, 1);
    assert.equal(game.state('pat').you.summons, 1, 'a pilot who is down sees it too');
    game.ask('pip', BR_REQUEST.SUMMON);
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: true });
    assert.equal(mode.raids.length, 1);
    assert.deepEqual([mode.raidCalls, game.state('pip').you.summons, game.state('pat').you.summons], [0, 0, 0]);
});

// ---- The vote ----------------------------------------------------------------------------------

test('a pirate\'s call is put to the vote: nothing comes until every pirate pilot has agreed', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, THIRD] });
    const { mode } = game;
    mode.raidCalls = 1;

    game.ask('pip', BR_REQUEST.SUMMON);

    assert.equal(mode.raids.length, 0, 'nothing yet');
    assert.equal(mode.raidCalls, 1);
    const word = { name: 'pip', planet: THIRD, seconds: RAID.vote.seconds };
    assert.deepEqual(game.told('pip', BR_EVENT.RAID_VOTE), [{ ...word, you: true }]);
    assert.deepEqual(game.told('pat', BR_EVENT.RAID_VOTE), [{ ...word, you: false }]);
    assert.deepEqual(game.told('ann', BR_EVENT.RAID_VOTE), [], 'no business of another side');
    assert.deepEqual(game.state('pip').you.raidVote, { by: 'pip', planet: THIRD, left: RAID.vote.seconds, agreed: 1, voters: 2, you: true });
    assert.deepEqual(game.state('pat').you.raidVote, { by: 'pip', planet: THIRD, left: RAID.vote.seconds, agreed: 1, voters: 2, you: false });
    assert.equal(game.state('ann').you.raidVote, null);
    assert.deepEqual(sanitizeBattleRoyaleState(game.state('pat')).you.raidVote, game.state('pat').you.raidVote);

    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: true });

    // Where it was asked for: at the planet of the pilot who put it.
    const raid = mode.raidAt(game.place(THIRD));
    assert.ok(raid, 'the battleship comes');
    assert.equal(raid.caller, 'pip');
    assert.equal(mode.raidCalls, 0);
    assert.deepEqual(game.told('pat', BR_EVENT.RAID_VOTE_ENDED), [{ result: RAID_VOTE_RESULT.PASSED, name: null }]);
    assert.equal(game.state('pip').you.raidVote, null);
});

test('one no ends a vote, and so does the clock: the call is kept, and nobody can put another for a moment', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, THIRD] });
    const { mode } = game;
    mode.raidCalls = 1;

    game.ask('pip', BR_REQUEST.SUMMON);
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: false });
    assert.deepEqual(game.told('pip', BR_EVENT.RAID_VOTE_ENDED), [{ result: RAID_VOTE_RESULT.REFUSED, name: 'pat' }]);
    assert.deepEqual([mode.raids.length, mode.raidCalls, mode.raidVote], [0, 1, null]);
    // Not again at once - by anybody.
    game.ask('pat', BR_REQUEST.SUMMON);
    assert.deepEqual(game.told('pat', BR_EVENT.SUMMON_REFUSED), [{ reason: SUMMON_REFUSAL.VOTED }]);
    game.run(RAID.vote.cooldown + 0.5, FRAME);

    // Asking while a vote is on is saying yes to it; the pilot who put it cannot vote it down.
    game.ask('pat', BR_REQUEST.SUMMON);
    assert.equal(mode.raidVote.by, 'pat');
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: false });
    assert.ok(mode.raidVote, 'still on');
    // Nobody answers: it runs out.
    game.run(RAID.vote.seconds - 1, FRAME);
    assert.ok(mode.raidVote);
    assert.equal(game.state('pip').you.raidVote.left, 1);
    game.run(1.5, FRAME);
    assert.deepEqual(game.told('pip', BR_EVENT.RAID_VOTE_ENDED).at(-1), { result: RAID_VOTE_RESULT.TIMEOUT, name: null });
    assert.deepEqual([mode.raids.length, mode.raidCalls], [0, 1]);

    // Third time: the other pirate asks back with the call's own key, which is a yes.
    game.run(RAID.vote.cooldown + 0.5, FRAME);
    game.ask('pip', BR_REQUEST.SUMMON);
    game.ask('pat', BR_REQUEST.SUMMON);
    assert.equal(mode.raids.length, 1);
    assert.equal(mode.raidAt(game.place(THIRD)).caller, 'pip');
});

test('who votes: every pirate still in the match - a pilot who is down too, the computer\'s at once, nobody who has left', () => {
    // A pirate who is down has a vote.
    let game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, THIRD], ann: [DAWN, FOURTH] });
    destroyShip(game.world(THIRD), game.ship('pat'), null);
    game.mode.raidCalls = 1;
    game.ask('pip', BR_REQUEST.SUMMON);
    assert.equal(game.mode.raids.length, 0, 'waited for');
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: true });
    assert.equal(game.mode.raids.length, 1);

    // A computer-flown pirate agrees at once; a pirate with nobody to ask calls there and then.
    game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, FOURTH] });
    game.who('pat').pilot.bot = true;
    game.mode.raidCalls = 1;
    game.ask('pip', BR_REQUEST.SUMMON);
    assert.equal(game.mode.raids.length, 1);
    assert.deepEqual(game.told('pip', BR_EVENT.RAID_VOTE), [], 'no vote was needed');

    // A pirate who leaves the match is no longer waited for.
    game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, FOURTH] });
    game.mode.raidCalls = 1;
    game.ask('pip', BR_REQUEST.SUMMON);
    assert.equal(game.mode.raids.length, 0);
    game.who('pat').pilot.gone = true;
    game.run(FRAME, FRAME);
    assert.equal(game.mode.raids.length, 1);

    // The pilot who asked is shot down before the others have agreed: the vote is void, the call kept.
    game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, FOURTH] });
    game.mode.raidCalls = 1;
    game.ask('pip', BR_REQUEST.SUMMON);
    destroyShip(game.world(THIRD), game.ship('pip'), null);
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: true });
    assert.deepEqual(game.told('pat', BR_EVENT.RAID_VOTE_ENDED), [{ result: RAID_VOTE_RESULT.VOID, name: null }]);
    assert.deepEqual([game.mode.raids.length, game.mode.raidCalls], [0, 1]);
});

test('a pirate\'s call brings nine fighters in front of them and a battleship on the lane to the dock', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, THIRD], bo: [UMBRA, FOURTH], cy: [UMBRA, THIRD] });
    const place = game.place(THIRD);
    place.owner = UMBRA;

    const raid = game.call('pip');

    assert.ok(raid, 'a raid is on');
    assert.equal(game.mode.raidCalls, 0);
    const fighters = game.npcs(THIRD, RAID.fighters.classId);
    assert.equal(fighters.length, 9);
    assert.ok(fighters.every((ship) => ship.faction === PIRATE && ship.arriving && squadIdOf(ship) !== null), 'a squad of the pirates\', dropping out of warp');
    assert.ok(fighters.every((ship) => ship.position.distanceTo(game.ship('pip').position) < 1300), 'near the caller');
    const [flagship] = game.npcs(THIRD, RAID.flagship.classId);
    assert.equal(game.npcs(THIRD, RAID.flagship.classId).length, 1);
    assert.equal(raid.ship, flagship);
    assert.equal(flagship.faction, PIRATE);
    assert.equal(raidIdOf(flagship), raid.id);
    assert.equal(raid.stage, RAID_STAGE.RUN);
    // On the lane: straight behind the dock's mouth, nose to it.
    const course = flagshipCourse(place.station, RAID.flagship);
    assert.ok(flagship.position.distanceTo(course.from) < 1e-6);
    const toMouth = place.station.mouth.clone().sub(flagship.position);
    assert.ok(toMouth.clone().normalize().dot(course.lane) > 0.9999, 'the mouth is dead ahead');
    assert.ok(new Vector3(0, 0, -1).applyQuaternion(flagship.quaternion).dot(course.lane) > 0.9999, 'and its nose is to it');
    // Everybody there is told, and so is the side that holds the station, wherever its pilots are.
    // About a minute: the run down the lane, and the moment it takes to drop out of warp.
    const seconds = Math.round(raid.eta);
    assert.ok(seconds >= RAID.flagship.run && seconds <= RAID.flagship.run + 3, `${seconds} s`);
    const word = { planet: THIRD, faction: PIRATE, owner: UMBRA, name: 'pip', seconds };
    assert.deepEqual(game.told('pip', BR_EVENT.RAID), [{ ...word, you: true }]);
    assert.deepEqual(game.told('ann', BR_EVENT.RAID), [{ ...word, you: false }], 'there');
    assert.deepEqual(game.told('cy', BR_EVENT.RAID), [{ ...word, you: false }], 'there, and theirs');
    assert.deepEqual(game.told('bo', BR_EVENT.RAID), [{ ...word, you: false }], 'elsewhere: it is their station');
    // The map of whoever has eyes on the planet shows it.
    assert.deepEqual(game.state('ann').planets.find((planet) => planet.id === THIRD).raid, { faction: PIRATE, stage: RAID_STAGE.RUN, in: Math.ceil(raid.eta), dock: null });
});

test('the other sides\' reinforcements are what they were: three of their fleet\'s fighters', () => {
    const game = arrange({ ann: [DAWN, THIRD], pip: [PIRATE, FOURTH] });
    game.who('ann').summons = 1;
    game.ask('ann', BR_REQUEST.SUMMON);
    assert.equal(game.npcs(THIRD, 'dart').length, BATTLE_ROYALE.summon.count);
    assert.equal(game.mode.raids.length, 0);
});

test('a call is refused - and kept - with none to spend, where there is no station to go for, where the planet is falling in, at a station the pirates hold, and where a battleship is already', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, THIRD] });
    const { mode } = game;
    const place = game.place(THIRD);

    game.ask('pip', BR_REQUEST.SUMMON);
    mode.raidCalls = 2;
    place.status = PLANET_STATUS.COLLAPSING;
    game.ask('pip', BR_REQUEST.SUMMON);
    place.status = PLANET_STATUS.SWALLOWED;
    game.ask('pip', BR_REQUEST.SUMMON);
    place.status = PLANET_STATUS.SAFE;
    place.owner = PIRATE;
    game.ask('pip', BR_REQUEST.SUMMON);
    assert.deepEqual(game.told('pip', BR_EVENT.SUMMON_REFUSED).map(({ reason }) => reason),
        [SUMMON_REFUSAL.NONE, SUMMON_REFUSAL.FALLING, SUMMON_REFUSAL.NO_STATION, SUMMON_REFUSAL.OWN]);
    assert.deepEqual([mode.raidCalls, mode.raids.length, mode.raidVote], [2, 0, null], 'none of them was even put to the vote');

    place.owner = UMBRA;
    game.ask('pip', BR_REQUEST.SUMMON);
    game.ask('pat', BR_REQUEST.SUMMON_VOTE, { agree: true });
    assert.equal(mode.raidCalls, 1);
    game.ask('pat', BR_REQUEST.SUMMON);
    assert.deepEqual(game.told('pat', BR_EVENT.SUMMON_REFUSED), [{ reason: SUMMON_REFUSAL.BUSY }], 'one battleship at a planet at a time');
    assert.equal(mode.raidCalls, 1);
    assert.equal(game.npcs(THIRD, RAID.flagship.classId).length, 1);
});

// ---- The battleship ----------------------------------------------------------------------------

test('the battleship reaches the dock in about a minute, clamps on, and five seconds later the station is the pirates\' - and plundered', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, FOURTH] });
    const place = game.place(THIRD);
    place.owner = DAWN;
    const pip = game.who('pip');
    const pat = game.who('pat');
    const before = { points: pip.points, gear: pip.inventory.describe(), score: pip.score, picks: pip.inventory.picks };

    const raid = game.call('pip');
    const run = game.until(() => raid.stage !== RAID_STAGE.RUN, 90);

    assert.ok(Math.abs(run - RAID.flagship.run) < 6, `at the dock after ${run.toFixed(1)} s`);
    assert.equal(raid.stage, RAID_STAGE.DOCKING);
    // Its bow stands short of the dock's mouth: the dock itself stays free.
    const halfLength = Math.max(...SHIP_CLASSES.marauder.hitBoxes.map(([, , cz, , , hz]) => Math.abs(cz) + hz));
    assert.equal(halfLength, 600, 'a 1200 m hull');
    const gap = place.station.mouth.distanceTo(raid.ship.position) - halfLength;
    assert.ok(Math.abs(gap - RAID.flagship.standoff) < 12, `bow ${gap.toFixed(0)} m short of the mouth`);
    assert.ok(raid.ship.speed < 2, 'stopped');
    assert.deepEqual(game.told('ann', BR_EVENT.RAID_DOCKING), [{ planet: THIRD, faction: PIRATE, owner: DAWN, seconds: RAID.flagship.dock }]);
    assert.equal(game.state('pip').planets.find((planet) => planet.id === THIRD).raid.dock, RAID.flagship.dock);
    assert.equal(pip.spoils, 0, 'nothing yet');

    const docked = game.until(() => raid.stage === RAID_STAGE.DONE, 10);

    assert.ok(Math.abs(docked - RAID.flagship.dock) < 0.2, `taken after ${docked.toFixed(2)} s`);
    // The station is the pirates' now, as if one of their pilots had taken it - the side that held it hears so.
    assert.equal(place.owner, PIRATE);
    assert.deepEqual(game.told('ann', BR_EVENT.STATION_LOST), [{ planet: THIRD, faction: PIRATE }]);
    // Every pirate, wherever they are: the points, a piece more of everything, all three spoils.
    for (const pirate of [pip, pat]) {
        assert.equal(pirate.points, before.points + RAID.plunder.points);
        for (const item of equipmentOffered(game.mode.modeId)) assert.equal(pirate.inventory.counts[item], before.gear[item] + RAID.plunder.pieces, item);
        assert.equal(pirate.spoils, ALL);
        assert.equal(pirate.pilot.ship.spoils, ALL, 'fitted to the ship they fly');
    }
    assert.equal(RAID.plunder.points, 9);
    assert.equal(pip.score, before.score + RAID.plunder.score, 'the caller scores');
    assert.equal(pat.score, 0);
    assert.deepEqual(game.told('pat', BR_EVENT.PLUNDER), [{ planet: THIRD, points: 9, pieces: 1, spoils: [...SPOIL_ORDER], called: false }]);
    assert.equal(game.told('pip', BR_EVENT.PLUNDER)[0].called, true);
    assert.deepEqual(game.told('ann', BR_EVENT.RAIDED), [{ planet: THIRD, faction: PIRATE, owner: DAWN }], 'the station\'s side hears of it');
    assert.equal(game.who('ann').spoils, 0);
    assert.deepEqual(game.state('pip').you.spoils, [...SPOIL_ORDER]);
    // (The battleship's taking pays what a plunder pays, and no more: nobody is paid for the station twice.)
    assert.equal(pip.inventory.picks, before.picks);
    assert.deepEqual(game.told('pip', BR_EVENT.REWARD), []);
    // It has done what it came for: it stays at this planet for good, and takes nothing again - even a station taken back.
    place.owner = DAWN;
    game.run(8, FRAME);
    assert.equal(pip.points, before.points + RAID.plunder.points);
    assert.equal(place.owner, DAWN);
    assert.ok(raid.ship.alive);
    assert.equal(raid.stage, RAID_STAGE.DONE);
    assert.ok(raid.ship.position.distanceTo(raid.ship.ai.course.to) < 10, 'where it stopped');
    // And shot down now, its wreck gives up nothing.
    destroyShip(game.world(THIRD), raid.ship, game.ship('ann') ?? null);
    assert.equal(game.mode.loot.length, 0);
});

test('a station the battleship has plundered pays nothing to whoever takes it afterwards', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, THIRD], bo: [UMBRA, FOURTH] });
    const { mode } = game;
    const place = game.place(THIRD);
    const other = game.place(FOURTH);
    const raid = game.call('pip');
    raid.ship.position.copy(raid.ship.ai.course.to);
    game.until(() => raid.stage === RAID_STAGE.DONE, 12);
    assert.equal(place.owner, PIRATE);
    assert.equal(place.plundered, true);
    assert.equal(game.state('ann').planets.find((planet) => planet.id === THIRD).plundered, true);
    assert.equal(sanitizeBattleRoyaleState(game.state('ann')).planets.find((planet) => planet.id === THIRD).plundered, true);

    // Another side takes it from the pirates: the station is theirs - and that is all.
    const ann = game.who('ann');
    const before = { points: ann.points, summons: ann.summons, picks: ann.inventory.picks, score: ann.score };
    mode.capture(place, DAWN);
    assert.equal(place.owner, DAWN);
    assert.deepEqual({ points: ann.points, summons: ann.summons, picks: ann.inventory.picks, score: ann.score }, before);
    assert.deepEqual(game.told('ann', BR_EVENT.REWARD), [{ points: 0, summons: 0, share: 1, plundered: true }]);
    assert.deepEqual(game.told('ann', BR_EVENT.PICKS), []);
    // Nor does it pay the pirates if they take it back; and it is so for good - through a change of host too.
    const pip = game.who('pip');
    const points = pip.points;
    mode.capture(place, PIRATE);
    assert.equal(pip.points, points);
    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    const next = new MatchServer({ info: game.info, mode: gameModeOf(game.info).createRules(game.info), hostPlayerId: 'ann', checkpoint, term: 1, now: () => 0 });
    next.start();
    assert.equal(next.mode.places.get(THIRD).plundered, true);
    assert.equal(next.mode.places.get(FOURTH).plundered, false);

    // A station nobody has plundered pays as ever.
    mode.capture(other, UMBRA);
    assert.equal(game.who('bo').points, BATTLE_ROYALE.capture.points);
    assert.deepEqual(game.told('bo', BR_EVENT.REWARD), [{ points: BATTLE_ROYALE.capture.points, summons: BATTLE_ROYALE.capture.summons, share: 1 }]);
});

test('a pirate pilot who is down comes back at the station the battleship takes', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, THIRD], ann: [DAWN, FOURTH] });
    const raid = game.call('pip');
    destroyShip(game.world(THIRD), game.ship('pat'), null);
    assert.equal(game.who('pat').alive, false);
    raid.ship.position.copy(raid.ship.ai.course.to);
    game.until(() => raid.stage === RAID_STAGE.DONE, 12);
    assert.equal(game.who('pat').alive, true);
    assert.equal(game.mode.placeOf(game.who('pat')), game.place(THIRD));
    assert.equal(game.ship('pat').spoils, ALL, 'in a ship fitted with the spoils');
});

test('a station the pirates take themselves while the battleship is on its way it only guards - until somebody takes it from them', () => {
    const game = arrange({ pip: [PIRATE, FOURTH], ann: [DAWN, THIRD] });
    const place = game.place(FOURTH);
    const raid = game.call('pip');
    place.owner = PIRATE;
    game.until(() => raid.stage !== RAID_STAGE.RUN, 90);
    assert.equal(raid.stage, RAID_STAGE.GUARD);
    game.run(10, FRAME);
    assert.equal(game.who('pip').spoils, 0, 'nothing to plunder');

    place.owner = DAWN;
    game.until(() => raid.stage === RAID_STAGE.DONE, 10);
    assert.equal(game.who('pip').spoils, ALL);
    assert.equal(place.owner, PIRATE);
});

test('a battleship nobody is watching comes down the lane all the same', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, FOURTH] });
    const raid = game.call('pip');
    game.run(2, FRAME);
    // The caller leaves: nobody is at the planet, and it stands still.
    const pip = game.who('pip');
    pip.pilot.zone.world.removeShip(pip.pilot.ship);
    game.mode.launch(pip, game.place(FOURTH), { warpIn: false });
    assert.equal(game.place(THIRD).zone.active, false);

    const took = game.until(() => raid.stage === RAID_STAGE.DONE, 120);

    assert.ok(took > 55 && took < 75, `plundered after ${took.toFixed(1)} s`);
    assert.equal(pip.spoils, ALL);
});

// ---- Its guns ----------------------------------------------------------------------------------

/** A world with the battleship at rest in the middle of it, nose to -z, and a way to count what its turrets fire. */
function gunnery() {
    const world = new World({ seed: 9 });
    world.difficulty = BATTLE_ROYALE.difficulty;
    const flagship = world.spawnShip('marauder', { faction: PIRATE, position: [0, 0, 0], facing: [0, 0, -1] });
    flagship.ai.mode = 'course';
    flagship.ai.course = { to: flagship.position.clone(), facing: null };
    const count = { fired: 0, hits: 0 };
    world.events.on(GAME_EVENTS.WEAPON_FIRED, ({ weapon }) => { if (weapon.id === 'marauderGatling') count.fired += 1; });
    world.events.on(GAME_EVENTS.HIT, ({ weapon }) => { if (weapon === WEAPONS.marauderGatling) count.hits += 1; });
    const turrets = flagship.weapons.filter((weapon) => weapon.id === 'marauderGatling');
    const run = (seconds, each = () => {}) => {
        for (let elapsed = 0; elapsed < seconds; elapsed += 1 / 60) {
            each(elapsed);
            world.update(1 / 60, null);
        }
    };
    /** A pilot's ship that stays wherever `at(seconds)` puts it, and cannot be lost. */
    const mark = (at) => {
        const ship = world.spawnShip('kestrel', { faction: DAWN, position: at(0), facing: [0, 0, 1], pilotId: 'ann', local: false });
        ship.maxHull = 1e6;
        ship.hull = 1e6;
        return (seconds) => { ship.position.fromArray(at(seconds)); ship.velocity.set(0, 0, 0); };
    };
    return { world, flagship, turrets, count, run, mark };
}

test('the battleship has nine gun turrets round its hull, each firing only into its own side of the sky', () => {
    const { flagship, turrets, run, mark } = gunnery();
    assert.equal(turrets.length, 9);
    assert.equal(SHIP_CLASSES.marauder.gunMounts.marauderGatling.length, 9);
    // Something straight over the middle of the hull: the turrets on its back fire, those under it and the one on the far flank do not.
    const hold = mark(() => [-300, 800, 0]);
    run(3, hold);
    const firing = turrets.map((turret) => turret.firing);
    const [forePort, foreStarboard, bowBelly, spine, flankPort, flankStarboard, aftPort, aftStarboard, sternBelly] = firing;
    assert.deepEqual([bowBelly, sternBelly, flankStarboard], [false, false, false], 'they cannot see it');
    assert.deepEqual([forePort, spine, aftPort], [true, true, true], 'these can');
    assert.ok(firing.filter(Boolean).length >= 4 && firing.filter(Boolean).length <= 7, `${firing.filter(Boolean).length} of nine bear`);
    assert.equal(typeof foreStarboard, 'boolean');
    assert.equal(typeof aftStarboard, 'boolean');
    assert.equal(typeof flankPort, 'boolean');
    assert.ok(flagship.alive);
});

test('they hose a small craft with a stream that mostly misses - still, a ship that sits in it is cut up, and one that keeps moving hardly touched', () => {
    const still = gunnery();
    const sit = still.mark(() => [600, 0, 0]);
    still.run(10, sit);
    const rate = still.count.fired / 10;
    const share = still.count.hits / still.count.fired;
    assert.ok(rate > 20, `${rate.toFixed(1)} bolts a second: a wall of fire`);
    assert.ok(share > 0.12 && share < 0.6, `${(share * 100).toFixed(0)}% of them hit a ship 400 m off the beam that holds still`);
    assert.ok(WEAPONS.marauderGatling.damage <= 4, 'each of them does little');

    const weaving = gunnery();
    const weave = weaving.mark((t) => [900, 220 * Math.sin(t * 1.3), 320 * Math.sin(t * 0.9)]);
    weaving.run(10, weave);
    assert.ok(weaving.count.fired / 10 > 20, 'they fire on it all the same');
    assert.ok(weaving.count.hits / weaving.count.fired < share / 3, `${weaving.count.hits} of ${weaving.count.fired} hit a ship that weaves`);
});

test('the turrets leave great hulls to the beam and the torpedoes, and reach no further than 1500 m', () => {
    const far = gunnery();
    far.run(4, far.mark(() => [1700 + 158, 0, 0]));
    assert.equal(far.count.fired, 0, 'out of their reach');
    assert.equal(WEAPONS.marauderGatling.range, 1500);
    assert.ok(WEAPONS.marauderGatling.range < WEAPONS.playerBeam.range && WEAPONS.marauderGatling.range < 420 * 4.3, 'a pilot\'s beams and torpedoes reach further');

    const { world, flagship, count, run } = gunnery();
    const frigate = world.spawnShip('harrier', { faction: DAWN, position: [900, 0, 0], facing: [0, 0, -1] });
    frigate.ai.mode = 'hold';
    run(6);
    assert.equal(count.fired, 0, 'not a shot at a frigate');
    assert.ok(frigate.shield < frigate.maxShield, 'which the beam and the torpedo tube see to');
    assert.ok(flagship.alive);
});

// ---- Its wreck -----------------------------------------------------------------------------------

test('a battleship shot down by another side leaves one of the spoils in its wreck, for the first pilot to reach it', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    const world = game.world(THIRD);
    const raid = game.call('pip');
    game.run(3, FRAME);
    const where = raid.ship.position.clone();
    const ann = game.who('ann');
    const score = ann.score;

    destroyShip(world, raid.ship, game.ship('ann'));

    assert.deepEqual(game.told('bo', BR_EVENT.RAID_LOST), [{ planet: THIRD, faction: PIRATE, owner: null, by: DAWN, name: 'ann', loot: true }]);
    assert.equal(game.mode.raids.length, 0);
    assert.equal(ann.score, score + BATTLE_ROYALE.score.ships.marauder);
    assert.equal(game.mode.loot.length, 1);
    const [loot] = game.mode.loot;
    assert.ok(SPOIL_ORDER.includes(loot.item));
    // Not before the hull's end has played out: the great explosion comes first.
    game.ship('ann').position.copy(where);
    game.run(WRECK_SECONDS - 1, FRAME);
    assert.equal(ann.spoils, 0);
    assert.equal(game.state('ann').planets.find((planet) => planet.id === THIRD).loot, null);
    game.ship('ann').position.copy(where).add(new Vector3(0, 0, 3000));
    game.run(1.5, FRAME);
    assert.deepEqual(game.told('ann', BR_EVENT.LOOT), [{ planet: THIRD, item: loot.item, seconds: RAID.loot.seconds }]);
    const shown = game.state('bo').planets.find((planet) => planet.id === THIRD).loot;
    assert.equal(shown.item, loot.item);
    assert.ok(new Vector3().fromArray(shown.at).distanceTo(where) < 2);

    // The first pilot within reach has it.
    game.ship('bo').position.copy(where).add(new Vector3(RAID.loot.range - 20, 0, 0));
    game.run(0.2, FRAME);

    const bo = game.who('bo');
    assert.equal(bo.spoils, SPOIL_BIT[loot.item]);
    assert.equal(game.ship('bo').spoils, SPOIL_BIT[loot.item], 'fitted there and then');
    assert.equal(bo.score, RAID.loot.score);
    assert.equal(game.mode.loot.length, 0);
    assert.deepEqual(game.told('bo', BR_EVENT.LOOT_TAKEN), [{ planet: THIRD, item: loot.item, faction: UMBRA, name: 'bo', you: true }]);
    assert.deepEqual(game.told('ann', BR_EVENT.LOOT_TAKEN), [{ planet: THIRD, item: loot.item, faction: UMBRA, name: 'bo', you: false }]);
    assert.deepEqual(game.state('bo').you.spoils, [loot.item]);
});

test('a garrison\'s kill leaves loot too, and a pirate may take it back; a pirate\'s own guns and the black hole leave none; loot nobody takes is gone in time', () => {
    const game = arrange({ pip: [PIRATE, THIRD], pat: [PIRATE, FOURTH], ann: [DAWN, THIRD] });
    const world = game.world(THIRD);
    let raid = game.call('pip');
    const dart = world.spawnShip('dart', { faction: DAWN, position: [0, 9000, 0] });
    destroyShip(world, raid.ship, dart);
    assert.equal(game.mode.loot.length, 1, 'shot down by the fleet');
    game.run(WRECK_SECONDS + RAID.loot.seconds - 1, FRAME);
    assert.equal(game.mode.loot.length, 1);
    game.run(2, FRAME);
    assert.equal(game.mode.loot.length, 0, 'gone');
    assert.deepEqual(game.told('ann', BR_EVENT.LOOT_GONE), [{ planet: THIRD }]);

    // What another side shot down a pirate may take back: it is anybody's who gets to it.
    raid = game.call('pip');
    const wreck = raid.ship.position.clone();
    destroyShip(world, raid.ship, dart);
    game.ship('pip').position.copy(wreck);
    game.run(WRECK_SECONDS + 0.5, FRAME);
    assert.equal(game.mode.loot.length, 0);
    assert.equal(spoilsOf(game.who('pip').spoils).length, 1, 'fitted to the pirate\'s ship');
    assert.equal(game.told('pip', BR_EVENT.LOOT_TAKEN).at(-1).you, true);
    game.ship('pip').position.set(0, 20000, 0);

    raid = game.call('pip');
    destroyShip(world, raid.ship, game.ship('pip'));
    assert.equal(game.mode.loot.length, 0, 'a pirate shooting their own gets nothing out of it');
    assert.equal(game.told('ann', BR_EVENT.RAID_LOST).at(-1).loot, false);

    raid = game.call('pip');
    destroyShip(world, raid.ship, null);
    assert.equal(game.mode.loot.length, 0, 'nor does a battleship nobody shot down leave any');
});

// ---- The spoils --------------------------------------------------------------------------------

test('spoils go with the ship they are fitted to - through a jump they stay', () => {
    const game = arrange({ ann: [DAWN, THIRD], bo: [UMBRA, THIRD] });
    const ann = game.who('ann');
    game.mode.grantSpoils(ann, SPOIL_BIT[SPOIL.OVERBURNER] | SPOIL_BIT[SPOIL.HYPER_BEAM]);
    assert.deepEqual(spoilsOf(game.ship('ann').spoils), [SPOIL.HYPER_BEAM, SPOIL.OVERBURNER]);

    ann.jumpReadyAt = 0;
    game.ask('ann', BR_REQUEST.JUMP, { to: FOURTH });
    game.run(BATTLE_ROYALE.jump.spool + 0.5, FRAME);
    assert.equal(game.mode.placeOf(ann), game.place(FOURTH));
    assert.deepEqual(spoilsOf(game.ship('ann').spoils), [SPOIL.HYPER_BEAM, SPOIL.OVERBURNER], 'the ship that arrives has them');

    destroyShip(game.world(FOURTH), game.ship('ann'), null);
    assert.equal(ann.spoils, 0);
    assert.deepEqual(game.told('ann', BR_EVENT.SPOILS_LOST), [{ spoils: [SPOIL.HYPER_BEAM, SPOIL.OVERBURNER] }]);
    assert.deepEqual(game.state('ann').you.spoils, []);
});

/** A world with a pilot's Kestrel and an Umbra cruiser dead ahead of it, `distance` metres off. */
function duel(distance, spoils = 0) {
    const world = new World({ seed: 5 });
    world.difficulty = BATTLE_ROYALE.difficulty;
    const ship = world.spawnShip('kestrel', { position: [0, 0, 0], facing: [0, 0, -1], pilotId: 'ann', spoils });
    const target = world.spawnShip('warden', { faction: UMBRA, position: [0, 0, -distance], facing: [1, 0, 0] });
    target.ai.mode = 'hold';
    world.setPlayerTarget(target, ship);
    return { world, ship, target };
}
const press = (controls) => ({ ...IDLE_CONTROLS, ...controls });

test('the hyper beam does half as much again', () => {
    const lost = (spoils) => {
        const { world, ship, target } = duel(900, spoils);
        const full = target.shield;
        for (let step = 0; step < 30; step++) world.update(FRAME, press({ firePrimary: true }));
        assert.ok(ship.beamFiring);
        return full - target.shield;
    };
    const plain = lost(0);
    assert.ok(plain > 5);
    assert.ok(Math.abs(lost(SPOIL_BIT[SPOIL.HYPER_BEAM]) / plain - SPOILS.beamDamage) < 1e-6);
    assert.equal(SPOILS.beamDamage, 1.5);
    assert.ok(Math.abs(lost(SPOIL_BIT[SPOIL.OVERBURNER]) / plain - 1) < 1e-6, 'another of the spoils does nothing for the beams');
});

test('the erosion torpedo carries twice the warhead and goes on eating the hull it hit for three seconds', () => {
    assert.equal(WEAPONS.erosionTorpedo.damage, 2 * WEAPONS.playerTorpedo.damage);
    assert.deepEqual(SPOILS.erosion, { seconds: 3, perSecond: { attack: 0.03, balanced: 0.02, defense: 0.01 }, other: 0.02, great: 0.004 });
    const fire = (spoils) => {
        const { world, ship, target } = duel(500, spoils);
        target.shield = 0;
        target.shieldCooldown = 1000;
        const fired = [];
        world.events.on(GAME_EVENTS.WEAPON_FIRED, ({ kind, weapon }) => { if (kind === 'torpedo') fired.push(weapon.id); });
        // (A new ship's tubes are not ready in its first moment.)
        for (let step = 0; step < 45; step++) world.update(FRAME, press({}));
        world.update(FRAME, press({ fireSecondary: true }));
        const hull = target.hull;
        let hit = null;
        for (let step = 0; step < 300 && hit === null; step++) {
            world.update(FRAME, press({}));
            if (target.hull < hull) hit = hull - target.hull;
        }
        return { world, ship, target, fired, hit };
    };
    const plain = fire(0);
    const eroding = fire(SPOIL_BIT[SPOIL.EROSION_TORPEDO]);
    assert.deepEqual(plain.fired, ['playerTorpedo']);
    assert.deepEqual(eroding.fired, ['erosionTorpedo'], 'out of the same tube');
    assert.equal(plain.ship.weapons.find((weapon) => weapon.id === 'playerTorpedo').ammo, eroding.ship.weapons.find((weapon) => weapon.id === 'playerTorpedo').ammo);
    assert.equal(plain.target.erosion, null);
    // The blow itself: twice the ordinary warhead's.
    const { target, world } = eroding;
    const all = target.maxHull + target.maxShield;
    assert.ok(Math.abs(eroding.hit - 2 * plain.hit) < 1e-6, `${eroding.hit} against ${plain.hit}`);
    // Then three seconds of a share of all the ship is, each second: a great hull's (a cruiser) is small.
    const after = target.hull;
    for (let step = 0; step < 4 / FRAME; step++) world.update(FRAME, press({}));
    assert.ok(Math.abs(after - target.hull - all * SPOILS.erosion.great * SPOILS.erosion.seconds) < 1e-6, `${after - target.hull} of ${all}`);
    assert.equal(target.erosion, null, 'and it is over');
    // A fighter the computer flies loses 2% a second.
    const dart = world.spawnShip('dart', { faction: UMBRA, position: [0, 4000, 0] });
    dart.ai.mode = 'hold';
    dart.erosion = { left: SPOILS.erosion.seconds, source: eroding.ship, weapon: WEAPONS.erosionTorpedo };
    dart.shieldCooldown = 1000;
    for (let step = 0; step < 1 / FRAME; step++) world.update(FRAME, press({}));
    const lost = dart.maxShield - dart.shield + dart.maxHull - dart.hull;
    assert.ok(Math.abs(lost - (dart.maxShield + dart.maxHull) * SPOILS.erosion.other) < 1e-6, `${lost}`);
});

test('how fast a pilot\'s ship is eaten goes by the power they have set: 3% on attack, 2% balanced, 1% on defence', () => {
    for (const [mode, share] of Object.entries(SPOILS.erosion.perSecond)) {
        const world = new World({ seed: 5 });
        world.difficulty = BATTLE_ROYALE.difficulty;
        const source = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann', faction: DAWN, local: false });
        const victim = world.spawnShip('kestrel', { position: [0, 500, 0], pilotId: 'bo', faction: UMBRA, local: false });
        victim.powerMode = mode;
        victim.shieldCooldown = 1000;
        const all = victim.maxHull + victim.maxShield;
        victim.erosion = { left: SPOILS.erosion.seconds, source, weapon: WEAPONS.erosionTorpedo };
        for (let step = 0; step < 1 / FRAME; step++) world.update(FRAME, IDLE_CONTROLS);
        const lost = victim.maxShield - victim.shield + victim.maxHull - victim.hull;
        assert.ok(Math.abs(lost - all * share) < 1e-6, `${mode}: ${lost} of ${all}`);
        assert.equal(victim.lastAttacker, source, 'it is the launcher\'s damage');
    }
});

test('erosion stacks: every further warhead that lands adds its share and starts the three seconds again for all of them', () => {
    const world = new World({ seed: 5 });
    world.difficulty = BATTLE_ROYALE.difficulty;
    const source = world.spawnShip('kestrel', { position: [0, 0, 0], pilotId: 'ann', faction: DAWN, local: false });
    const victim = world.spawnShip('kestrel', { position: [0, 500, 0], pilotId: 'bo', faction: UMBRA, local: false });
    victim.maxHull = 1e6;
    victim.hull = 1e6;
    victim.maxShield = 0;
    victim.shield = 0;
    const share = SPOILS.erosion.perSecond.balanced;
    const lostIn = (seconds) => {
        const before = victim.hull;
        for (let step = 0; step < Math.round(seconds / FRAME); step++) world.update(FRAME, IDLE_CONTROLS);
        return (before - victim.hull) / victim.maxHull;
    };
    startErosion(victim, source, WEAPONS.erosionTorpedo);
    assert.ok(Math.abs(lostIn(1) - share) < 1e-9, 'one warhead: 2% a second');
    // A second lands two seconds in: twice the rate from then on, and three seconds more - not one.
    lostIn(1);
    startErosion(victim, source, WEAPONS.erosionTorpedo);
    assert.deepEqual([victim.erosion.stacks, victim.erosion.left], [2, SPOILS.erosion.seconds]);
    assert.ok(Math.abs(lostIn(1) - 2 * share) < 1e-9, 'two: 4% a second');
    startErosion(victim, source, WEAPONS.erosionTorpedo);
    assert.ok(Math.abs(lostIn(SPOILS.erosion.seconds) - 3 * share * SPOILS.erosion.seconds) < 1e-9, 'three: 6% a second, for the whole three seconds after the last');
    // They run out together; the next one starts from one again.
    assert.equal(victim.erosion, null);
    assert.equal(lostIn(1), 0);
    startErosion(victim, source, WEAPONS.erosionTorpedo);
    assert.equal(victim.erosion.stacks, 1);
});

test('the overburner makes the afterburner a quarter faster, and nothing else', () => {
    const top = (spoils, boost) => {
        const world = new World({ seed: 5 });
        const ship = world.spawnShip('kestrel', { position: [0, 0, 0], facing: [0, 0, -1], spoils });
        for (let step = 0; step < 6 / FRAME; step++) world.update(FRAME, press({ boost, throttleTarget: 1 }));
        return ship.speed;
    };
    const cruise = SHIP_CLASSES.kestrel.maxSpeed;
    assert.ok(Math.abs(top(0, true) - cruise * PLAYER.boostMultiplier) < 1e-6);
    assert.ok(Math.abs(top(SPOIL_BIT[SPOIL.OVERBURNER], true) - cruise * PLAYER.boostMultiplier * 1.25) < 1e-6);
    assert.ok(Math.abs(top(SPOIL_BIT[SPOIL.OVERBURNER], false) - cruise) < 1e-6, 'cruising is as it was');
    assert.equal(SPOILS.boostSpeed, 1.25);
});

// ---- Across devices, and from one host to the next ---------------------------------------------

test('the device that flies a ship is told of its spoils, and what the host says of raids and loot comes through clean', () => {
    const match = createTestMatch(['host', 'ann'], { start: { settings: { intro: 'skip', bots: 'none', events: 'none' } } });
    const { mode } = match.server;
    match.run(1);
    const ann = mode.contestants.get('ann');
    mode.grantSpoils(ann, ALL);
    match.run(0.5);
    const client = match.clients[0];
    assert.equal(shipOf(client.world, 'ann').spoils, ALL, 'the ship it flies ahead of the host');
    assert.deepEqual(client.match.state.you.spoils, [...SPOIL_ORDER]);
    // A ship built from a description (a device that comes to the place later) has them from the start.
    const described = match.server.pilots.get('ann').zone.describe().ships.find((ship) => ship.pilotId === 'ann');
    assert.equal(described.spoils, ALL);

    const raw = mode.describeState(match.server.pilots.get('ann'));
    raw.planets[0] = { ...raw.planets[0], known: true, raid: { faction: PIRATE, stage: RAID_STAGE.DOCKING, in: 0, dock: 4, junk: 1 }, loot: { item: SPOIL.OVERBURNER, at: [1, 2, 3], left: 50 } };
    raw.planets[1] = { ...raw.planets[1], known: true, raid: { faction: 'nobody', stage: 'run' }, loot: { item: 'gold', at: [1, 2, 3], left: 5 } };
    raw.you.spoils = ['overburner', 'nonsense', 'hyperBeam'];
    const clean = sanitizeBattleRoyaleState(raw);
    assert.deepEqual(clean.planets[0].raid, { faction: PIRATE, stage: RAID_STAGE.DOCKING, in: 0, dock: 4 });
    assert.deepEqual(clean.planets[0].loot, { item: SPOIL.OVERBURNER, at: [1, 2, 3], left: 50 });
    assert.equal(clean.planets[1].raid, null);
    assert.equal(clean.planets[1].loot, null);
    assert.deepEqual(clean.you.spoils, [SPOIL.HYPER_BEAM, SPOIL.OVERBURNER]);
});

test('a raid, its loot, the spoils and the calls go on where they were when the host changes', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, THIRD], bo: [UMBRA, FOURTH] }, { mode: 'conquest' });
    const { mode } = game;
    game.place(THIRD).owner = DAWN;
    mode.startedAt = game.server.time - 200;
    game.run(FRAME, FRAME);
    assert.equal(mode.raidCalls, 1);
    game.ask('pip', BR_REQUEST.SUMMON);
    mode.grantSpoils(game.who('ann'), SPOIL_BIT[SPOIL.EROSION_TORPEDO]);
    // (And what an earlier battleship's wreck left at another planet.)
    mode.loot.push({ id: 7, place: game.place(FOURTH), at: new Vector3(10, 20, 30), item: SPOIL.HYPER_BEAM, appearsAt: game.server.time - 1, leavesAt: game.server.time + 40, shown: true });
    game.run(20, FRAME);
    const raid = mode.raidAt(game.place(THIRD));
    const eta = raid.eta;

    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    const next = new MatchServer({ info: game.info, mode: gameModeOf(game.info).createRules(game.info), hostPlayerId: 'ann', checkpoint, term: 1, now: () => 0 });
    next.start();
    const resumed = next.mode;

    assert.equal(resumed.raids.length, 1);
    const [again] = resumed.raids;
    assert.deepEqual([again.id, again.faction, again.caller, again.stage], [raid.id, PIRATE, 'pip', RAID_STAGE.RUN]);
    assert.ok(Math.abs(again.eta - eta) < 1.5, `${again.eta} s to go, was ${eta}`);
    assert.equal(again.ship.ai.mode, 'course');
    assert.equal(resumed.contestants.get('ann').spoils, SPOIL_BIT[SPOIL.EROSION_TORPEDO]);
    assert.equal(next.pilots.get('ann').ship.spoils, SPOIL_BIT[SPOIL.EROSION_TORPEDO]);
    assert.equal(resumed.raidCalls, 0);
    assert.equal(resumed.raidMarks, 1, 'the call that was given is not given again');
    assert.equal(resumed.squads.length, 1, 'the squadron is a squad still');
    assert.equal(resumed.loot.length, 1);
    assert.deepEqual([resumed.loot[0].item, resumed.loot[0].place.planet.id, resumed.loot[0].at.toArray()], [SPOIL.HYPER_BEAM, FOURTH, [10, 20, 30]]);
    // And it ends as it would have.
    for (let elapsed = 0; elapsed < 60 && again.stage !== RAID_STAGE.DONE; elapsed += FRAME) next.update(FRAME);
    assert.equal(again.stage, RAID_STAGE.DONE);
    assert.equal(resumed.contestants.get('pip').spoils, ALL);
});

// ---- What a HUD says of it ---------------------------------------------------------------------

test('a HUD lists the spoils with what a pilot carries, and warns of a battleship: here, and at a station of the side\'s own', () => {
    const game = arrange({ pip: [PIRATE, THIRD], ann: [DAWN, THIRD], cy: [DAWN, FOURTH], bo: [UMBRA, FOURTH] });
    game.place(THIRD).owner = DAWN;
    game.call('pip');
    game.mode.grantSpoils(game.who('ann'), SPOIL_BIT[SPOIL.OVERBURNER]);
    const view = (name) => sanitizeBattleRoyaleState(game.state(name));

    const loadout = describeLoadout(view('ann').you);
    assert.deepEqual(loadout.at(-1), { item: SPOIL.OVERBURNER, count: 1, state: GEAR_STATE.FITTED, seconds: null });

    const words = (name, planet) => raidAlerts(t, view(name), planet).map(({ text, urgent }) => [text, urgent]);
    const seconds = Math.ceil(game.mode.raidAt(game.place(THIRD)).eta);
    assert.deepEqual(words('ann', THIRD), [[t('mp.raid.alert.coming.theirs.here', { seconds }), true]], 'there, and it is their station');
    assert.deepEqual(words('cy', FOURTH), [[t('mp.raid.alert.coming.theirs.there', { planet: t(`mp.planet.${THIRD}`), seconds }), true]], 'elsewhere: their station');
    assert.deepEqual(words('pip', THIRD), [[t('mp.raid.alert.coming.yours.here', { seconds }), false]], 'the pirates\' own');
    assert.deepEqual(words('bo', FOURTH), [], 'no business of a side that neither holds the station nor is there');
});

// ---- The computer-flown players ----------------------------------------------------------------

test('a computer-flown pirate spends its call where there is a station to plunder, and the others go for the battleship', () => {
    let raided = 0;
    let plundered = 0;
    let shotDown = 0;
    for (const seed of [3, 8]) {
        const { mode, run } = createTestServer(['ann'], { start: { seed, mode: 'conquest', settings: { bots: 'fill', pace: 'quick' } } });
        const seen = new Set();
        for (const place of mode.places.values()) {
            place.zone.world.events.on(GAME_EVENTS.SHIP_DESTROYED, ({ ship, killer }) => { if (raidIdOf(ship) !== null && killer && killer.faction !== PIRATE) shotDown += 1; });
        }
        const points = () => [...mode.contestants.values()].filter((contestant) => contestant.faction === PIRATE).reduce((sum, contestant) => sum + (contestant.spoils ? 1 : 0), 0);
        for (let frame = 0; frame < (5 * 60) / FRAME && !mode.result; frame++) {
            run(FRAME, FRAME);
            for (const raid of mode.raids) seen.add(raid.id);
            if (points() > 0) plundered += 1;
        }
        raided += seen.size;
    }
    assert.ok(raided >= 2, `battleships were called (${raided})`);
    assert.ok(plundered > 0 || shotDown > 0, `and came to something: stations plundered for ${plundered} frames, ${shotDown} shot down`);
});
