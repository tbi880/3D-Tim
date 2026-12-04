import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { dockTimesOf, jumpCooldownOf } from '../../src/game/modes/battleRoyale/allegiance.js';
import { BR_EVENT, BR_REQUEST } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { BattleRoyalePresenter } from '../../src/game/modes/battleRoyale/BattleRoyalePresenter.js';
import { sanitizeBattleRoyaleState } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { EQUIPMENT, EQUIPMENT_ORDER, equipmentOffered } from '../../src/game/modes/battleRoyale/equipment.js';
import { CONQUEST_MODE } from '../../src/game/modes/conquest/ConquestMode.js';
import { gameModeOf } from '../../src/game/modes/index.js';
import { NET } from '../../src/game/net/netConfig.js';
import { WORLD_EVENT } from '../../src/game/net/protocol.js';
import { MatchServer } from '../../src/game/net/server/MatchServer.js';
import { createTestServer } from './support/matchHarness.js';

/**
 * What the pirates have for being few (BATTLE_ROYALE.pirates): a pilot dealt into them starts
 * with one of every piece the stores offer and no choice before the match; and whoever flies
 * as a pirate has a jump drive that charges sooner and takes stations faster. The other sides
 * fly by the numbers they always did. Played on a bare server, as the rules' own tests are.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const PIRATES = BATTLE_ROYALE.pirates;
const { station: STATION, jump: JUMP, equipment: GEAR } = BATTLE_ROYALE;
const PLANETS = STAR_SYSTEM.planets.map((planet) => planet.id);
const one = (items) => Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, items.includes(item) ? PIRATES.kit : 0]));
const none = one([]);

/**
 * A match of two people in which the deal made Ann a pirate (one match in five is the pirates'
 * for people: the first seed that does it) and Bo something else, with nothing in it but their
 * ships and the stations. (`names`: more people than the two.)
 */
function annThePirate({ mode = undefined, settings = {}, names = ['ann', 'bo'] } = {}) {
    for (let seed = 1; seed <= 400; seed++) {
        const game = createTestServer(names, { start: { seed, ...(mode ? { mode } : {}), settings } });
        if (game.mode.contestants.get('ann').faction !== PIRATE) continue;
        return equip(game);
    }
    throw new Error('no seed deals Ann into the pirates');
}

/** The hands a scene needs on a bare server: who, what they are told, where they are put. */
function equip(game) {
    const { server, mode } = game;
    const told = new Map();
    for (const pilot of server.pilots.values()) {
        const heard = [];
        told.set(pilot.id, heard);
        const tell = pilot.tell.bind(pilot);
        pilot.tell = (...entry) => { heard.push(entry); tell(...entry); };
    }
    for (const place of mode.places.values()) {
        for (const ship of [...place.zone.world.ships]) {
            if (ship.alive && !ship.isPlayer && !ship.invulnerable && ship.faction !== FACTION.NEUTRAL) place.zone.world.removeShip(ship);
        }
        place.hangars = [];
    }
    game.who = (name) => mode.contestants.get(name);
    game.ship = (name) => server.pilots.get(name).ship;
    game.place = (planet) => mode.places.get(planet);
    game.ask = (name, request, data = {}) => mode.onRequest(server.pilots.get(name), request, data);
    game.state = (name) => mode.describeState(server.pilots.get(name));
    game.told = (name, event) => told.get(name).filter((entry) => entry[0] === WORLD_EVENT.MODE && entry[1] === event).map((entry) => entry[2]);
    /** Puts a pilot's ship at a planet, stopped in the mouth of its station's dock. */
    game.moveTo = (name, planet) => {
        const contestant = game.who(name);
        if (contestant.pilot.ship?.alive) contestant.pilot.zone.world.removeShip(contestant.pilot.ship);
        const ship = mode.launch(contestant, mode.places.get(planet), { warpIn: false });
        ship.position.copy(mode.places.get(planet).station.mouth);
        ship.velocity.set(0, 0, 0);
        ship.throttle = 0;
    };
    return game;
}

// ---- The kit ---------------------------------------------------------------------------------

test('a pilot dealt into the pirates starts with one of every piece and nothing to choose; everybody else with one piece to choose', () => {
    const game = annThePirate();
    const ann = game.who('ann');
    const bo = game.who('bo');
    assert.equal(PIRATES.kit, 1);
    assert.notEqual(bo.faction, PIRATE);

    assert.deepEqual(ann.inventory.describe(), one(EQUIPMENT_ORDER), 'the whole of the stores');
    assert.deepEqual([ann.inventory.picks, ann.kitted], [0, true]);
    assert.deepEqual([bo.inventory.describe(), bo.inventory.picks, bo.kitted], [none, GEAR.startingPicks, false], 'the others as ever');

    const { you } = game.state('ann');
    assert.deepEqual([you.kitted, you.picks, you.equipment], [true, 0, one(EQUIPMENT_ORDER)]);
    assert.equal(sanitizeBattleRoyaleState(game.state('ann')).you.kitted, true, 'their device is told');
    assert.equal(sanitizeBattleRoyaleState(game.state('bo')).you.kitted, false);
    assert.equal(sanitizeBattleRoyaleState({ ...game.state('bo'), you: { ...game.state('bo').you, kitted: 'yes' } }).you.kitted, false, 'and takes only the host\'s plain word for it');
});

test('what a pirate chose before the match buys nothing - on the host, whatever their device asks', () => {
    const game = annThePirate();
    for (const item of EQUIPMENT_ORDER) game.ask('ann', BR_REQUEST.PICK, { item });
    assert.deepEqual(game.who('ann').inventory.describe(), one(EQUIPMENT_ORDER), 'no second piece of anything');
    assert.equal(game.who('ann').inventory.picks, 0);

    game.ask('bo', BR_REQUEST.PICK, { item: EQUIPMENT.BEACON });
    assert.deepEqual(game.who('bo').inventory.describe(), one([EQUIPMENT.BEACON]), 'the others\' choice is theirs as ever');
});

test('a pirate\'s device never asks for what was chosen in the lobby - not even once there is a choice to spend', () => {
    const game = annThePirate();
    const asked = [];
    const sitDown = (name, startingEquipment) => {
        const presenter = new BattleRoyalePresenter({ startingEquipment });
        presenter.client = { request: (request, data) => asked.push([name, request, data]) };
        presenter.session = { playMusic() {}, playCue() {} };
        return presenter;
    };
    const anns = sitDown('ann', EQUIPMENT.BEACON);
    const bos = sitDown('bo', EQUIPMENT.OVERDRIVE);

    anns.sanitizeState(game.state('ann'));
    bos.sanitizeState(game.state('bo'));
    assert.deepEqual(asked, [['bo', BR_REQUEST.PICK, { item: EQUIPMENT.OVERDRIVE }]], 'only the pilot who is no pirate');
    assert.equal(anns.startingEquipment, null, 'the choice is dropped');

    // A station taken: the choice that brings is the pirate's own to make, in the stores.
    game.who('ann').inventory.grant(1);
    anns.sanitizeState(game.state('ann'));
    assert.equal(asked.length, 1, 'not spent for them on what they chose in the lobby');
    game.ask('ann', BR_REQUEST.PICK, { item: EQUIPMENT.OVERDRIVE });
    assert.equal(game.who('ann').inventory.counts[EQUIPMENT.OVERDRIVE], PIRATES.kit + 1, 'a piece chosen for a station taken is theirs as anybody\'s');
});

test('in conquest the kit is what that mode\'s stores offer: no shield against a black hole that is not there', () => {
    const game = annThePirate({ mode: CONQUEST_MODE });
    const offered = equipmentOffered(CONQUEST_MODE);
    assert.ok(!offered.includes(EQUIPMENT.GRAVITY_SHIELD));
    assert.deepEqual(game.who('ann').inventory.describe(), one(offered));
    assert.deepEqual([game.who('ann').inventory.picks, game.state('ann').you.kitted], [0, true]);
});

test('the computer-flown pirates are dealt the same kit, in both modes', () => {
    for (const mode of [undefined, CONQUEST_MODE]) {
        // (Four matches in five the pirates are the computer's: the first seed of those.)
        let game = null;
        for (let seed = 1; !game?.mode.contestants.get('ann') || game.mode.contestants.get('ann').faction === PIRATE; seed++) {
            game = createTestServer(['ann'], { start: { seed, ...(mode ? { mode } : {}), settings: { bots: 'fill' } } });
        }
        const contestants = [...game.mode.contestants.values()];
        const pirates = contestants.filter((contestant) => contestant.faction === PIRATE);
        assert.equal(pirates.length, 2);
        for (const contestant of contestants) {
            const kit = contestant.faction === PIRATE ? one(game.mode.equipmentOffered) : none;
            assert.deepEqual([contestant.inventory.describe(), contestant.kitted], [kit, contestant.faction === PIRATE], contestant.pilot.name);
            assert.equal(contestant.inventory.picks, contestant.faction === PIRATE ? 0 : GEAR.startingPicks, contestant.pilot.name);
        }
    }
});

test('a pirate is told what they have as the ships enter the system, in the numbers of that match', () => {
    for (const [pace, cooldown, mode] of [['standard', 45], ['quick', 14], ['standard', 45, CONQUEST_MODE]]) {
        const game = annThePirate({ mode, settings: { intro: 'play', pace } });
        assert.deepEqual(game.told('ann', BR_EVENT.KIT), [], 'not while the story is told');
        game.run(game.mode.introSeconds + 0.5);
        assert.deepEqual(game.told('ann', BR_EVENT.KIT), [{ pieces: 1, cooldown, seconds: 5, heldSeconds: 10 }], `${pace} ${mode ?? ''}`);
        assert.deepEqual(game.told('bo', BR_EVENT.KIT), []);
    }
});

// ---- The jump drive --------------------------------------------------------------------------

test('a pirate\'s jump drive charges in 45 seconds, entering the system and after every ordinary jump; the others\' in 60', () => {
    assert.deepEqual([PIRATES.jumpCooldown, JUMP.cooldown], [45, 60]);
    assert.deepEqual([PIRATE, DAWN, UMBRA, null].map(jumpCooldownOf), [45, 60, 60, 60]);

    const game = annThePirate();
    assert.deepEqual([game.state('ann').you.jump.cooldown, game.state('bo').you.jump.cooldown], [45, 60], 'from the moment they enter the system');
    assert.equal(game.mode.jumpCooldown, 60, 'reinforcements are the fleets\': theirs is the minute');

    for (const [name, cooldown] of [['bo', 60], ['ann', 45]]) {
        const contestant = game.who(name);
        // (An ordinary jump: the drive charged, one orbit - the chip a pirate carries is not touched.)
        game.moveTo(name, PLANETS[1]);
        contestant.jumpReadyAt = 0;
        game.ask(name, BR_REQUEST.JUMP, { to: PLANETS[2] });
        game.run(JUMP.spool + 0.1);
        assert.equal(contestant.pilot.zone.id, PLANETS[2], name);
        assert.equal(game.state(name).you.jump.cooldown, cooldown, name);
    }
    assert.equal(game.who('ann').inventory.counts[EQUIPMENT.OVERDRIVE], PIRATES.kit, 'the chip is still aboard');

    game.run(43.5);
    assert.equal(game.mode.isOverdriveJump(game.who('ann'), PLANETS[3]), true, 'a second short of charged, a pirate goes only on the chip');
    game.run(1.5);
    assert.equal(game.mode.isOverdriveJump(game.who('ann'), PLANETS[3]), false, 'charged: an ordinary jump again');
});

test('a room\'s pace scales a pirate\'s charge as it does everybody\'s', () => {
    const game = annThePirate({ settings: { pace: 'quick' } });
    const scale = BATTLE_ROYALE.paces.quick.timeScale;
    assert.ok(Math.abs(game.mode.jumpCooldownOf(PIRATE) - 45 * scale) < 1e-9);
    assert.ok(Math.abs(game.who('ann').jumpReadyAt - game.server.time - 45 * scale) < 0.01);
    assert.ok(Math.abs(game.who('bo').jumpReadyAt - game.server.time - 60 * scale) < 0.01);
});

// ---- Taking stations -------------------------------------------------------------------------

test('a pirate\'s ship takes a station nobody holds in 5 seconds and one another side holds in 10; the others take as long as ever', () => {
    assert.deepEqual([PIRATES.station.seconds, PIRATES.station.heldSeconds, STATION.seconds, STATION.heldSeconds], [5, 10, 10, 15]);
    assert.deepEqual([dockTimesOf(PIRATE), dockTimesOf(DAWN), dockTimesOf(UMBRA)], [PIRATES.station, STATION, STATION]);

    const game = annThePirate();
    const [planet, other] = [PLANETS[2], PLANETS[3]];
    const place = game.place(planet);
    const bo = game.who('bo');

    // Nobody's: five seconds for the pirate.
    game.moveTo('ann', planet);
    assert.equal(game.state('ann').you.dock.seconds, 5, 'the HUD says so before she clamps on');
    game.ask('ann', BR_REQUEST.DOCK);
    assert.deepEqual(game.told('ann', BR_EVENT.DOCKED), [{ seconds: 5 }]);
    game.run(4.8);
    assert.equal(place.owner, null);
    game.run(0.4);
    assert.equal(place.owner, PIRATE);

    // The pirates': fifteen for the pilot of a fleet's side, as ever.
    game.moveTo('ann', other);
    game.moveTo('bo', planet);
    assert.equal(game.state('bo').you.dock.seconds, 15);
    game.ask('bo', BR_REQUEST.DOCK);
    game.run(14.8);
    assert.equal(place.owner, PIRATE);
    game.run(0.4);
    assert.equal(place.owner, bo.faction);

    // Somebody else's: ten for the pirate.
    game.moveTo('bo', other);
    game.moveTo('ann', planet);
    assert.equal(game.state('ann').you.dock.seconds, 10);
    game.ask('ann', BR_REQUEST.DOCK);
    assert.equal(game.who('ann').dock.seconds, 10);
    game.run(9.8);
    assert.equal(place.owner, bo.faction);
    game.run(0.4);
    assert.equal(place.owner, PIRATE);

    // And nobody's, for the pilot of a fleet's side: ten, as ever.
    assert.equal(game.state('bo').you.dock.seconds, 10);
    game.ask('bo', BR_REQUEST.DOCK);
    game.run(9.8);
    assert.equal(game.place(other).owner, null);
    game.run(0.4);
    assert.equal(game.place(other).owner, bo.faction);
});

test('conquest plays the same: 5 and 10 seconds for a pirate', () => {
    const game = annThePirate({ mode: CONQUEST_MODE });
    const planet = PLANETS[2];
    game.moveTo('ann', planet);
    assert.equal(game.state('ann').you.dock.seconds, 5);
    game.place(planet).owner = game.who('bo').faction;
    assert.equal(game.state('ann').you.dock.seconds, 10);
    game.ask('ann', BR_REQUEST.DOCK);
    game.run(10.2);
    assert.equal(game.place(planet).owner, PIRATE);
    assert.equal(game.state('ann').you.jump.cooldown <= 45, true);
});

// ---- Turning pirate, and handing the match on ------------------------------------------------

test('a pilot who turns pirate during a match flies by the pirates\' numbers from then on, but was dealt no kit', () => {
    // (A third pilot, so that a side is left to fight when Bo goes over: a match of pirates alone is won.)
    const game = annThePirate({ names: ['ann', 'bo', 'cy'] });
    const bo = game.who('bo');
    assert.notEqual(bo.faction, PIRATE);
    const had = bo.inventory.describe();
    game.moveTo('bo', PLANETS[2]);
    assert.equal(game.state('bo').you.dock.seconds, STATION.seconds);

    game.mode.brandPirate(bo, bo.pilot.zone);
    assert.equal(bo.faction, PIRATE);
    assert.deepEqual([bo.kitted, bo.inventory.describe(), bo.inventory.picks], [false, had, GEAR.startingPicks], 'what they carried, and the choice they had');
    assert.equal(game.state('bo').you.kitted, false);
    assert.deepEqual(game.told('bo', BR_EVENT.KIT), []);
    assert.equal(game.state('bo').you.dock.seconds, PIRATES.station.seconds, 'a pirate\'s docking');

    bo.jumpReadyAt = 0;
    game.ask('bo', BR_REQUEST.JUMP, { to: PLANETS[3] });
    game.run(JUMP.spool + 0.2);
    assert.equal(game.state('bo').you.jump.cooldown, PIRATES.jumpCooldown, 'and a pirate\'s drive');
});

test('handed on to another device, a pirate keeps the kit, what is left of it, and the pirates\' numbers', () => {
    const game = annThePirate();
    const ann = game.who('ann');
    ann.inventory.use(EQUIPMENT.BEACON);
    game.moveTo('ann', PLANETS[2]);
    game.run(1);

    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    assert.equal(checkpoint.v, NET.protocolVersion);
    let time = game.server.time;
    const mode = gameModeOf(game.info).createRules(game.info);
    const server = new MatchServer({ info: game.info, mode, hostPlayerId: 'bo', term: 1, now: () => time, checkpoint });
    server.start();
    const next = equip({ server, mode, run: (seconds) => { for (let elapsed = 0; elapsed < seconds; elapsed += 1 / 30) { time += 1 / 30; server.update(1 / 30); } } });

    const kit = { ...one(EQUIPMENT_ORDER), [EQUIPMENT.BEACON]: 0 };
    assert.deepEqual([next.who('ann').kitted, next.who('ann').inventory.describe(), next.who('ann').inventory.picks], [true, kit, 0]);
    assert.deepEqual([next.who('bo').kitted, next.who('bo').inventory.picks], [false, GEAR.startingPicks]);
    assert.equal(next.state('ann').you.kitted, true);
    assert.equal(next.state('ann').you.dock.seconds, PIRATES.station.seconds);

    next.who('ann').jumpReadyAt = 0;
    next.ask('ann', BR_REQUEST.JUMP, { to: PLANETS[3] });
    next.run(JUMP.spool + 0.2);
    assert.equal(next.state('ann').you.jump.cooldown, PIRATES.jumpCooldown);
    assert.equal(mode.contestants.get('ann').pilot.zone.id, PLANETS[3]);
});

test('a checkpoint from before there were kits deals none: nobody is given equipment half way through a match', () => {
    const game = annThePirate();
    const checkpoint = JSON.parse(JSON.stringify(game.server.capture()));
    for (const saved of checkpoint.mode.contestants) {
        delete saved.kitted;
        saved.equipment = none;
    }
    const mode = gameModeOf(game.info).createRules(game.info);
    const server = new MatchServer({ info: game.info, mode, hostPlayerId: 'bo', term: 1, now: () => 0, checkpoint });
    server.start();
    const ann = mode.contestants.get('ann');
    assert.deepEqual([ann.faction, ann.kitted, ann.inventory.describe()], [PIRATE, false, none]);
});

test('a computer-flown pirate takes a station under a whole garrison\'s guns on its emergency shield; the other sides clear the dock first, and so does everybody in a training match', () => {
    const { mode } = createTestServer(['ann'], { start: { settings: { bots: 'fill' } } });
    const bots = (faction) => mode.bots.filter((bot) => bot.contestant.faction === faction);
    assert.ok(bots(PIRATE).length > 0);
    for (const bot of bots(PIRATE)) {
        assert.equal(bot.tuning.brazenDock.garrison, Infinity);
        assert.equal(bot.tuning.engageRange, BATTLE_ROYALE.bots.engageRange, 'in everything else a pirate flies as the rest do');
        assert.ok(bot.contestant.inventory.has(EQUIPMENT.EMERGENCY_SHIELD), 'and the kit has the shield for it');
    }
    for (const bot of [...bots(DAWN), ...bots(UMBRA)]) assert.equal(bot.tuning, BATTLE_ROYALE.bots);
    assert.ok(BATTLE_ROYALE.bots.brazenDock.garrison < 1, 'less than one garrison ship of the line');
    // The whole docking fits under the shield: a pirate comes off the dock alive.
    assert.ok(Math.max(PIRATES.station.seconds, PIRATES.station.heldSeconds) <= GEAR.emergencyShieldSeconds);

    const training = createTestServer(['ann'], { start: { settings: { bots: 'fill', training: DAWN } } }).mode;
    for (const bot of training.bots) assert.ok(!bot.tuning.brazenDock, 'nobody shows a trainee that');
});

test('in conquest no bot waits for better odds before a fight: a ship lost there is back in seconds', () => {
    const evacuation = createTestServer(['ann'], { start: { settings: { bots: 'fill' } } }).mode;
    const conquest = createTestServer(['ann'], { start: { mode: CONQUEST_MODE, settings: { bots: 'fill' } } }).mode;
    assert.ok(evacuation.botTuningOf(DAWN).engageOdds > 0);
    for (const bot of conquest.bots) {
        assert.equal(bot.tuning.engageOdds, 0);
        assert.ok(bot.tuning.brazenDock, 'but it takes a station on its emergency shield as anywhere');
    }
    assert.equal(conquest.botTuningOf(PIRATE).brazenDock.garrison, Infinity);
});
