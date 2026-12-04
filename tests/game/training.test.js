import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BATTLE_ROYALE, MAX_PLAYERS, PLAYER_FACTIONS, SIDE_SEATS } from '../../src/game/config/battleRoyale.js';
import { CONQUEST } from '../../src/game/config/conquest.js';
import { FACTION } from '../../src/game/config/gameConfig.js';
import { GAME_MODE } from '../../src/game/config/gameModes.js';
import { CARD_TOPIC, TRAINING_CARDS, TUTORIAL_ACTION, TUTORIAL_PLATFORM, doneActions, tutorialCard } from '../../src/game/config/tutorial.js';
import { applyDamage } from '../../src/game/core/systems/damage.js';
import en from '../../src/game/i18n/en.js';
import { translate } from '../../src/game/i18n/index.js';
import zh from '../../src/game/i18n/zh.js';
import { grantSide } from '../../src/game/modes/battleRoyale/allegiance.js';
import { BR_EVENT } from '../../src/game/modes/battleRoyale/battleRoyaleProtocol.js';
import { MATCH_ACTION, MATCH_PANEL } from '../../src/game/modes/battleRoyale/BattleRoyalePresenter.js';
import { EQUIPMENT, EQUIPMENT_ORDER } from '../../src/game/modes/battleRoyale/equipment.js';
import { TRAINING_LESSONS } from '../../src/game/modes/battleRoyale/TrainingCoach.js';
import { LanMultiplayer, TRAINEE_ID, initialLanState } from '../../src/game/net/lobby/LanMultiplayer.js';
import { SoloSeat, createSteppedClock } from '../../src/game/net/match/SoloSeat.js';
import { Zone } from '../../src/game/net/server/Zone.js';
import { PHASE } from '../../src/game/state/GameSession.js';
import { TUTORIAL_STATE } from '../../src/game/state/Tutorial.js';
import { cardHeader, cardKeys, cardText, tutorialParams } from '../../src/game/ui/tutorialText.js';
import { trainingMenu, trainingQuestion } from '../../src/game/xr/VRTrainingMenu.js';
import { createTestMatch, createTestServer, createTestSession, idle } from './support/matchHarness.js';

/**
 * The training match: a pilot's first multiplayer match, played alone (config/battleRoyale.js
 * `training`). What makes it one - no lobby, the side asked for, gentler opponents, a game
 * that can stand still - and how it is taught (modes/battleRoyale/TrainingCoach.js), played
 * headlessly by a pupil who is put where each lesson wants them.
 */

const { DAWN, UMBRA, PIRATE } = FACTION;
const STEP = 1 / 30;
const COACH = BATTLE_ROYALE.training.coach;
const t = (key, params) => translate('en', key, params);

/**
 * A training match on `side`, started the way the menus start one, with the story before it
 * skipped (`mode`: which of the two modes, the evacuation if not said): the session, what it
 * shows (`ui`), the host's end (`server`, `mode`, `me` - the
 * trainee's seat in the rules, `place` - where they start) and the pupil's hands.
 */
function train(side = DAWN, { seed = 5, playerShip = 'kestrel', skipIntro = true, mode: matchMode = undefined } = {}) {
    const { session, ui } = createTestSession({ playerShip });
    let state = initialLanState();
    const lobbyCalls = [];
    const lan = new LanMultiplayer({
        session,
        store: { set: (partial) => { state = { ...state, ...partial }; }, get: () => state },
        // (A training match asks the lobby server for nothing: anything it did ask would be noted here.)
        createLobby: () => new Proxy({}, { get: (_, method) => (...args) => { lobbyCalls.push([method, ...args]); return Promise.resolve(null); } }),
        createLink: () => { throw new Error('a training match opens no link'); },
        device: { name: 'Test', kind: 'Desktop' },
        nameStore: { load: () => 'Tim', save() {} },
    });
    assert.equal(lan.startTraining(side, matchMode ? { seed, mode: matchMode } : { seed }), true);
    const seat = session.match;
    const { server } = seat;
    const controls = idle();
    const run = (seconds, held = {}) => {
        for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += STEP) session.update(STEP, { ...controls, ...held });
    };
    if (skipIntro) {
        run(1);
        seat.presenter.skipIntro();
        run(1);
    }
    const mode = server.mode;
    const me = mode.contestants.get(TRAINEE_ID);
    const game = {
        session, ui, lan, seat, server, mode, me, run, lobbyCalls,
        get place() { return mode.placeOf(me); },
        get ship() { return server.pilots.get(TRAINEE_ID).ship; },
        /** The card that is up, by id, or null. */
        get card() { return ui.tutorial?.state === TUTORIAL_STATE.ASK ? ui.tutorial.id : null; },
        /** Plays until a card is up (or `limit` seconds have gone) and returns its id; `each` runs before every frame. */
        untilCard(limit = 30, each = null) {
            for (let elapsed = 0; elapsed < limit && !game.card; elapsed += STEP) {
                each?.();
                run(STEP);
            }
            return game.card;
        },
        /** Reads the card that is up (an info card), or does what it asks. */
        answer(action = TUTORIAL_ACTION.NEXT) {
            run(0.6);
            session.handleAction(action);
            run(STEP * 2);
        },
        /** Holds the trainee's ship in the mouth of the station's dock where they are. */
        parkAtDock() {
            const ship = game.ship;
            if (!ship?.alive || me.dock) return;
            ship.position.copy(game.place.station.mouth);
            ship.velocity.set(0, 0, 0);
        },
        /** Nobody else at the trainee's planet: every other ship there is taken away (stations and the like stay). */
        emptyPlace() {
            const { world } = game.place.zone;
            for (const ship of [...world.ships]) if (ship !== game.ship && !ship.invulnerable && ship.faction !== FACTION.NEUTRAL) world.removeShip(ship);
        },
    };
    return game;
}

// ---- What makes a training match ----------------------------------------------------------------

test('a pilot who asks for a side changes places with a computer-flown pilot of it, and every side keeps its numbers', () => {
    const pilots = [{ id: 'ann' }, { id: 'bot:1', bot: true }, { id: 'bot:2', bot: true }, { id: 'bo' }];
    const deal = () => new Map([['ann', DAWN], ['bot:1', UMBRA], ['bot:2', PIRATE], ['bo', PIRATE]]);
    assert.deepEqual([...grantSide(deal(), pilots, 'ann', UMBRA)], [['ann', UMBRA], ['bot:1', DAWN], ['bot:2', PIRATE], ['bo', PIRATE]]);
    // A computer-flown pilot gives way before a person does.
    assert.deepEqual([...grantSide(deal(), pilots, 'ann', PIRATE)], [['ann', PIRATE], ['bot:1', UMBRA], ['bot:2', DAWN], ['bo', PIRATE]]);
    // Already there: nothing changes. Nobody on that side: they simply go over. Not in the match: nothing.
    assert.deepEqual([...grantSide(deal(), pilots, 'ann', DAWN)], [...deal()]);
    assert.equal(grantSide(new Map([['ann', DAWN], ['bo', DAWN]]), pilots, 'ann', UMBRA).get('ann'), UMBRA);
    assert.deepEqual([...grantSide(deal(), pilots, 'nobody', UMBRA)], [...deal()]);
});

test('the trainee flies for the side they asked for, in a match that is otherwise dealt as any other', () => {
    for (const side of PLAYER_FACTIONS) {
        for (const seed of [1, 2, 3, 4, 5, 6]) {
            const { mode } = createTestServer(['ann'], { start: { seed, settings: { bots: 'fill', training: side } } });
            assert.equal(mode.contestants.get('ann').faction, side, `${side}, seed ${seed}`);
            const seats = Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, 0]));
            for (const contestant of mode.contestants.values()) seats[contestant.faction] += 1;
            assert.deepEqual(seats, SIDE_SEATS, `${side}, seed ${seed}: a full match, four, four and two`);
        }
    }
    // A side that is not one is no training match at all.
    assert.equal(createTestServer(['ann'], { start: { settings: { training: 'nobody' } } }).mode.training, null);
});

test('its fleets and its computer-flown pilots are gentler; an ordinary match is as it was', () => {
    const ordinary = createTestServer(['ann'], { start: { settings: { bots: 'fill' } } }).mode;
    assert.equal(ordinary.difficulty, BATTLE_ROYALE.difficulty);
    assert.equal(ordinary.botTuning, BATTLE_ROYALE.bots);
    // (A pirate's bot flies by the pirates' own entries on top: pirates.test.js.)
    for (const bot of ordinary.bots) assert.equal(bot.tuning, ordinary.botTuningOf(bot.contestant.faction));
    assert.equal(ordinary.botTuningOf(DAWN), BATTLE_ROYALE.bots);

    const { mode, server } = createTestServer(['ann'], { start: { settings: { bots: 'fill', training: DAWN } } });
    const base = BATTLE_ROYALE.difficulty;
    const { fleet, damageTaken, bots } = BATTLE_ROYALE.training;
    for (const key of Object.keys(fleet)) {
        assert.ok(fleet[key] < 1, `${key}: a share`);
        assert.equal(mode.difficulty[key], base[key] * fleet[key], key);
    }
    assert.deepEqual(mode.difficulty.pilots, { ann: { damageTaken } });
    // (What players' guns do to each other, and the fleets' own classes, are the match's.)
    assert.equal(mode.difficulty.playerDamage, base.playerDamage);
    assert.equal(mode.difficulty.classes, base.classes);
    for (const zone of server.zones.values()) assert.equal(zone.world.difficulty, mode.difficulty);

    assert.equal(mode.bots.length, MAX_PLAYERS - 1);
    for (const bot of mode.bots) {
        assert.equal(bot.tuning.thinkInterval, bots.thinkInterval);
        assert.ok(bot.tuning.thinkInterval > BATTLE_ROYALE.bots.thinkInterval, 'slower to decide');
        assert.ok(bot.tuning.burst[0] / (bot.tuning.burst[0] + bot.tuning.burst[1]) < BATTLE_ROYALE.bots.burst[0] / (BATTLE_ROYALE.bots.burst[0] + BATTLE_ROYALE.bots.burst[1]), 'shorter on the trigger');
        assert.ok(bot.tuning.torpedoPause[0] > BATTLE_ROYALE.bots.torpedoPause[1], 'fewer torpedoes');
        // What the training does not change is the match's.
        assert.equal(bot.tuning.fleeAhead, BATTLE_ROYALE.bots.fleeAhead);
    }
});

test('whatever hits the trainee does them a share of the harm it does any other pilot', () => {
    const { mode } = createTestServer(['ann'], { start: { settings: { bots: 'fill', training: UMBRA } } });
    const zone = new Zone('cinder', 'cinder', { seed: 3, difficulty: mode.difficulty });
    const { world } = zone;
    const spawn = (pilotId, x) => world.spawnShip('kestrel', { faction: UMBRA, position: [x, 0, 0], facing: [0, 0, -1], local: false, pilotId });
    const [trainee, other] = [spawn('ann', 0), spawn('bot:1', 500)];
    const foes = { fleet: world.spawnShip('dart', { faction: DAWN, position: [0, 0, 900] }), pilot: world.spawnShip('swift', { faction: DAWN, position: [0, 0, 1200], local: false, pilotId: 'bot:2' }) };
    for (const [what, source] of Object.entries(foes)) {
        const [before, otherBefore] = [trainee.shield, other.shield];
        applyDamage(world, trainee, 40, { source });
        applyDamage(world, other, 40, { source });
        const [taken, otherTaken] = [before - trainee.shield, otherBefore - other.shield];
        assert.ok(otherTaken > 0, what);
        assert.ok(Math.abs(taken / otherTaken - BATTLE_ROYALE.training.damageTaken) < 1e-9, `${what}: ${taken} of ${otherTaken}`);
    }
});

// ---- A match that can stand still --------------------------------------------------------------

test('a stepped clock moves only when told to', () => {
    const clock = createSteppedClock();
    assert.equal(clock.now(), 0);
    clock.advance(0.5);
    clock.advance(0.25);
    assert.equal(clock.now(), 0.75);
});

test('it starts at once with no lobby, no room and no link - and ends the same way', () => {
    const game = train(DAWN, { skipIntro: false });
    const { session, lan, seat, server, ui } = game;
    assert.ok(seat instanceof SoloSeat);
    assert.equal(session.phase, PHASE.PLAYING);
    assert.equal(seat.solo, true);
    assert.equal(seat.isHost, false, 'nobody else depends on this page: no heartbeat keeps it running unseen');
    assert.equal(seat.training, DAWN);
    assert.equal(session.canFreeze, true);
    assert.equal(server.pilots.size, MAX_PLAYERS, 'the computer flies every other seat');
    assert.equal(server.pilots.get(TRAINEE_ID).name, 'Tim');
    game.run(1);
    assert.deepEqual(ui.matchTraining, { side: DAWN, coaching: true });
    assert.equal(seat.state.you.faction, DAWN);
    assert.ok(seat.state.intro > 0, 'the story before the match is told as before any match');
    // Alone, the pilot's own wish to skip it is everybody's.
    seat.presenter.skipIntro();
    game.run(1);
    assert.equal(seat.state.intro, null);

    // Not while in a match already.
    assert.equal(lan.startTraining(UMBRA), false);
    lan.leaveRoom();
    assert.equal(session.phase, PHASE.TITLE);
    assert.equal(session.match, null);
    assert.equal(ui.matchTraining, null);
    assert.equal(lan.training, null);
    assert.deepEqual(game.lobbyCalls, [], 'the lobby server was never asked for anything');
});

test('another one can be asked for from the result: the same side, a new match', () => {
    const { session, lan, seat } = train(PIRATE);
    assert.equal(lan.restartTraining(), true);
    assert.notEqual(session.match, seat);
    assert.equal(session.match.training, PIRATE);
    assert.equal(session.phase, PHASE.PLAYING);
    lan.leaveRoom();
    assert.equal(lan.restartTraining(), false, 'nothing to start again once it is left');
});

test('no training match while in a room', () => {
    const { session } = createTestSession();
    let state = { ...initialLanState(), room: { code: 'ABCDE' } };
    const lan = new LanMultiplayer({
        session, store: { set: (partial) => { state = { ...state, ...partial }; }, get: () => state },
        createLobby: () => ({}), createLink: () => ({}), device: { name: 'Test', kind: 'Desktop' }, nameStore: { load: () => '', save() {} },
    });
    assert.equal(lan.startTraining(DAWN), false);
    assert.equal(session.match, null);
});

test('the menu stops a training match, and it goes on from where it was; a match with others in it never stops', () => {
    const game = train(DAWN);
    const { session, server, seat } = game;
    game.untilCard();
    game.answer();
    game.run(1);
    const [time, clock, at] = [server.time, seat.clock.now(), game.ship.position.clone()];
    session.pause();
    game.run(5);
    assert.equal(server.time, time, 'the host stands still');
    assert.equal(seat.clock.now(), clock, 'and so does the clock both ends keep');
    assert.ok(game.ship.position.equals(at));
    assert.equal(session.effectsDelta, 0);
    session.resume();
    game.run(1);
    assert.ok(Math.abs(server.time - time - 1) < 0.05, 'a second later, a second has passed');
    assert.equal(seat.state.phase, 'playing', 'and the device never took its host for lost');

    const match = createTestMatch(['host', 'ann']);
    match.run(1);
    const before = match.server.time;
    assert.equal(match.host.session.canFreeze, false);
    match.host.session.pause();
    match.run(1);
    assert.ok(match.server.time > before, 'with other people in it the match goes on behind the menu');
    assert.equal(match.host.session.tutorial.showTip('mpBrief'), false, 'and no card can stop it');
});

// ---- How it is taught ----------------------------------------------------------------------------

test('every lesson is a card with its words, for every side and every set of controls', () => {
    assert.deepEqual([...TRAINING_LESSONS].sort(), Object.keys(TRAINING_CARDS).sort());
    for (const [id, def] of Object.entries(TRAINING_CARDS)) {
        assert.equal(tutorialCard(id), def);
        assert.ok(Object.values(CARD_TOPIC).includes(def.topic), `${id}: an operation or a strategy`);
        assert.ok(['info', 'action'].includes(def.kind));
        // A strategy card is read; an operation card that waits, waits for something the pilot can do.
        if (def.topic === CARD_TOPIC.STRATEGY) assert.equal(def.kind, 'info', id);
        if (def.kind === 'action') {
            for (const platform of Object.values(TUTORIAL_PLATFORM)) assert.ok(doneActions(def, platform).length > 0 || def.signal, `${id} on ${platform}`);
        }
    }
    // In a headset the refit window and the call for reinforcements are rows of the menu A opens.
    assert.deepEqual(doneActions(TRAINING_CARDS.mpReward, TUTORIAL_PLATFORM.VR), [MATCH_ACTION.MAP]);
    assert.deepEqual(doneActions(TRAINING_CARDS.mpReward, TUTORIAL_PLATFORM.DESKTOP), [MATCH_ACTION.REFIT]);
    assert.deepEqual(doneActions(TRAINING_CARDS.mpSummon, TUTORIAL_PLATFORM.TOUCH), [MATCH_ACTION.SUMMON]);

    const variants = {
        mpBrief: [...PLAYER_FACTIONS, 'conquestDawn', 'conquestUmbra', 'conquestPirate'], mpReward: [null, 'pirate'], mpFlee: [null, 'charging'], mpDanger: [null, 'plain'],
        mpRespawn: [null, 'none', 'conquest', 'reentry'], mpContest: [null, 'pirate'], mpFinal: [null, 'pirate'],
        // A training match in conquest words these for itself, and has two cards of its own.
        mpJump: [null, 'conquest'], cqClosing: ['ahead', 'behind'], cqProtection: ['yours', 'other', 'pirate'],
    };
    for (const dictionary of [en, zh]) {
        const has = (key) => Boolean(dictionary[key]);
        for (const id of Object.keys(TRAINING_CARDS)) {
            for (const variant of variants[id] ?? [null]) {
                const words = variant ? `tutorial.${id}.${variant}` : `tutorial.${id}`;
                assert.ok(has(`${words}.title`) || has(`tutorial.${id}.title`), `${words}.title`);
                assert.ok(has(`${words}.text`), `${words}.text`);
            }
            // A card that names a key names the one for each set of controls.
            if (has(`tutorial.${id}.keys`)) for (const platform of ['touch', 'vr']) assert.ok(has(`tutorial.${id}.keys.${platform}`), `tutorial.${id}.keys.${platform}`);
        }
        for (const topic of Object.values(CARD_TOPIC)) assert.ok(has(`tutorial.header.${topic}`));
        for (const side of PLAYER_FACTIONS) {
            for (const key of [`mp.training.side.${side}`, `mp.training.side.tag.${side}`, `mp.training.gear.${side}`]) assert.ok(has(key), key);
        }
        for (const step of ['dock', 'clear', 'refit', 'pick', 'charging', 'jump', 'jumpAny']) assert.ok(has(`mp.training.step.${step}`), step);
    }
});

test('a card is worded for its variant and the controls in use, and filled in with texts of its own', () => {
    const card = (extra) => ({ id: 'mpDanger', tip: true, topic: CARD_TOPIC.OPERATION, variant: null, params: null, platform: TUTORIAL_PLATFORM.DESKTOP, ...extra });
    const params = { name: { key: 'ability.breachTorpedo.name' }, shield: { key: 'tutorial.mpDanger.shieldNone', params: { seconds: 10 } } };
    const desk = card({ params });
    const text = cardText(t, desk, 'text', tutorialParams(t, desk));
    assert.ok(text.includes('Shift') && text.includes(en['ability.breachTorpedo.name']) && text.includes('10 more seconds'), text);
    assert.equal(/\{\w+\}/.test(text), false, 'nothing left unfilled');
    assert.deepEqual(cardKeys(t, desk), ['Shift', '3', 'Q']);
    // A ship with no ability to press is not told to press it; a phone is told of its own buttons, the power button among them.
    assert.deepEqual(cardKeys(t, card({ variant: 'plain' })), ['Shift', '3']);
    const phone = card({ params, platform: TUTORIAL_PLATFORM.TOUCH });
    assert.ok(cardText(t, phone, 'text', tutorialParams(t, phone)).includes('tap POWER until it reads defence'));
    assert.deepEqual(cardKeys(t, phone), ['Hold BURN', 'POWER button', 'Ability button']);
    assert.deepEqual(cardKeys(t, card({ variant: 'plain', platform: TUTORIAL_PLATFORM.TOUCH })), ['Hold BURN', 'POWER button']);
    assert.deepEqual(cardKeys(t, card({ platform: TUTORIAL_PLATFORM.VR })), ['Left grip', 'X', 'Y']);
    // A variant without a line of its own has the card's.
    assert.equal(cardText(t, card({ variant: 'plain' }), 'title'), en['tutorial.mpDanger.title']);
    assert.equal(cardText(t, { id: 'mpBrief', variant: UMBRA, platform: TUTORIAL_PLATFORM.VR }, 'title'), en['tutorial.mpBrief.umbra.title']);
    // The heading says which kind of card it is.
    assert.equal(cardHeader(t, desk), en['tutorial.header.operation']);
    assert.equal(cardHeader(t, card({ topic: CARD_TOPIC.STRATEGY })), en['tutorial.header.strategy']);
    assert.equal(cardHeader(t, { tip: true, topic: null }), en['tutorial.tipHeader']);
    assert.equal(cardHeader(t, { tip: false }), en['tutorial.header']);
});

test('first the side and how it wins; then each control when it is first of use: the dock, the reward, the jump', () => {
    const game = train(DAWN);
    const { session, ui, server, seat } = game;
    game.emptyPlace();

    // The briefing, for the side the pilot chose - and the game waits on it.
    assert.equal(game.untilCard(5), 'mpBrief');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic, ui.tutorial.variant, ui.tutorial.tip], ['info', CARD_TOPIC.STRATEGY, DAWN, true]);
    assert.equal(ui.tutorial.params.pilots, SIDE_SEATS[DAWN]);
    const time = server.time;
    game.run(3, { firePrimary: true });
    assert.equal(server.time, time, 'the match waits while the card is read');
    assert.equal(session.tutorial.frozen, true);
    session.handleAction(MATCH_ACTION.MAP);
    assert.equal(ui.matchPanel ?? null, null, 'and nothing else is opened meanwhile');
    game.answer();
    assert.equal(game.card, null);
    game.run(0.5);
    assert.ok(server.time > time);

    // Between cards the objective line says what to do next.
    assert.equal(ui.objective.key, 'mp.training.step.dock');

    // In the dock's mouth: the card asks for the dock key, and the key docks.
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic], ['action', CARD_TOPIC.OPERATION]);
    assert.deepEqual(ui.tutorial.params, { seconds: BATTLE_ROYALE.station.seconds });
    game.run(1);
    session.handleAction('ability');
    game.run(0.5);
    assert.equal(game.card, 'mpDock', 'anything else is not what it waits for');
    assert.equal(game.ship.ability.cooldown, 0, 'and does not happen');
    game.answer(MATCH_ACTION.DOCK);
    game.run(0.5);
    assert.equal(game.card, null);
    assert.ok(game.me.dock, 'the ship is docked');
    assert.equal(ui.objective.key, 'mp.objective.docking', 'the match\'s own line where it already says it');

    // The station taken: what it paid, and the refit window.
    assert.equal(game.untilCard(BATTLE_ROYALE.station.seconds + 5), 'mpReward');
    assert.equal(game.place.owner, DAWN);
    assert.equal(ui.tutorial.variant, null);
    assert.equal(ui.tutorial.params.points, BATTLE_ROYALE.capture.points);
    game.answer(MATCH_ACTION.REFIT);
    assert.equal(ui.refit?.points, BATTLE_ROYALE.capture.points, 'the window the card asked for is open');
    session.applyRefit({ firepower: BATTLE_ROYALE.capture.points });
    game.run(1);
    assert.equal(seat.state.you.points, 0);

    // Let go of by the station it took, the ship turns itself nose out of the dock: the line says so until it has (noseOut.test.js).
    assert.equal(ui.objective.key, 'mp.objective.noseOut');
    game.run(6);

    // With the drive charged and the station theirs: the star map, and the way out.
    assert.equal(ui.objective.key, 'mp.training.step.pick', 'a piece of equipment still to choose');
    assert.equal(game.untilCard(BATTLE_ROYALE.jump.cooldown + 5, game.emptyPlace), 'mpJump');
    assert.ok(server.time >= BATTLE_ROYALE.jump.cooldown);
    game.answer(MATCH_ACTION.MAP);
    assert.equal(ui.matchPanel, MATCH_PANEL.MAP);

    // Each lesson once, and none while a window is open.
    game.run(COACH.gap + 5);
    assert.equal(game.card, null);
});

test('cards do not come hard on each other\'s heels', () => {
    const game = train(DAWN);
    game.emptyPlace();
    assert.equal(game.untilCard(5), 'mpBrief');
    game.answer();
    const closedAt = game.server.time;
    // In the dock at once: its card still waits a moment after the last one.
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    assert.ok(game.server.time - closedAt >= COACH.promptGap - 0.1, `${game.server.time - closedAt}`);
    assert.ok(COACH.gap > COACH.urgentGap && COACH.urgentGap > COACH.promptGap);
});

test('a pirate is told what a pirate needs to know', () => {
    const game = train(PIRATE);
    const { pirates } = BATTLE_ROYALE;
    // The trainee who asked for the pirates was dealt their kit, as a pilot dealt into them online is.
    assert.deepEqual([game.me.kitted, game.me.inventory.picks], [true, 0]);
    assert.deepEqual(game.me.inventory.describe(), Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, pirates.kit])));
    assert.equal(game.untilCard(5), 'mpBrief');
    assert.equal(game.ui.tutorial.variant, PIRATE);
    assert.equal(game.ui.tutorial.params.piratePoints, BATTLE_ROYALE.capture.piratePoints);
    // What the pirates have for being few, in their own numbers - and said in the card.
    const { cooldown, seconds, heldSeconds } = game.ui.tutorial.params;
    assert.deepEqual([cooldown, seconds, heldSeconds], [pirates.jumpCooldown, pirates.station.seconds, pirates.station.heldSeconds]);
    for (const locale of ['en', 'zh']) {
        const say = (key, params) => translate(locale, key, params);
        const text = cardText(say, game.ui.tutorial, 'text', tutorialParams(say, game.ui.tutorial));
        for (const number of [45, 5, 10]) assert.ok(text.includes(String(number)), `${locale}: ${number} in "${text}"`);
    }
    assert.equal(game.seat.presenter.coach.nextStep().key.startsWith('mp.training.step.pick'), false, 'nothing to choose in the stores');
    game.answer();
    game.emptyPlace();
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    assert.deepEqual(game.ui.tutorial.params, { seconds: pirates.station.seconds }, 'a pirate\'s five seconds');
    game.answer(MATCH_ACTION.DOCK);
    assert.equal(game.untilCard(pirates.station.seconds + 5, game.emptyPlace), 'mpReward');
    assert.equal(game.ui.tutorial.variant, PIRATE, 'no reinforcements to speak of');
    assert.equal(game.ui.tutorial.params.points, BATTLE_ROYALE.capture.piratePoints);
    assert.ok(game.server.time < BATTLE_ROYALE.station.seconds + 5, 'taken in less than anybody else\'s ten');
    assert.equal(game.me.inventory.picks, BATTLE_ROYALE.capture.picks, 'and the station brings a choice, as anybody\'s does');
});

test('a trainee who tries the pirates in conquest has the pieces that mode offers, and the jump card quotes a pirate\'s charge', () => {
    const game = trainConquest(PIRATE);
    assert.deepEqual(game.me.inventory.describe(), { ...Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, 1])), [EQUIPMENT.GRAVITY_SHIELD]: 0 });
    assert.equal(game.untilCard(5), 'mpBrief');
    assert.equal(game.ui.tutorial.params.cooldown, BATTLE_ROYALE.pirates.jumpCooldown);
    assert.equal(game.seat.state.you.jump.cooldown <= BATTLE_ROYALE.pirates.jumpCooldown, true);
    assert.equal(game.seat.state.you.kitted, true);
});

test('in a headset the reward\'s card is done once the menu is open, and A reads a card', () => {
    const game = train(UMBRA);
    const { session, ui } = game;
    session.tutorial.setVR(true);
    game.emptyPlace();
    assert.equal(game.untilCard(5), 'mpBrief');
    assert.equal(ui.tutorial.platform, TUTORIAL_PLATFORM.VR);
    game.run(0.6);
    assert.equal(session.tutorial.awaitsNext, true, 'A is "next" (xr/VRCameraRig.jsx)');
    game.answer();
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    assert.equal(session.tutorial.awaitsNext, false, 'a card that waits for a control is not read away with A');
    game.answer(MATCH_ACTION.DOCK);
    assert.equal(game.untilCard(BATTLE_ROYALE.station.seconds + 5, game.emptyPlace), 'mpReward');
    game.answer(MATCH_ACTION.MAP);
    assert.equal(game.card, null);
    assert.equal(ui.matchPanel, MATCH_PANEL.MAP);
});

test('a card that waits for a control can be put away undone, and the cards can be switched off', () => {
    const game = train(DAWN);
    const { session, ui, seat } = game;
    game.emptyPlace();
    assert.equal(game.untilCard(5), 'mpBrief');
    game.answer();
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    game.answer(TUTORIAL_ACTION.SKIP);
    assert.equal(game.card, null);
    assert.equal(game.me.dock, null, 'nothing was done for them');

    seat.presenter.setCoaching(false);
    assert.deepEqual(ui.matchTraining, { side: DAWN, coaching: false });
    session.handleAction(MATCH_ACTION.DOCK);
    assert.equal(game.untilCard(BATTLE_ROYALE.station.seconds + COACH.gap, game.emptyPlace), null, 'no card for the reward');
    assert.equal(seat.state.you.points, BATTLE_ROYALE.capture.points);
    assert.equal(ui.objective.key, 'mp.training.step.refit', 'the line under the objective still says what to do');
    seat.presenter.setCoaching(true);
    assert.equal(game.untilCard(5, game.emptyPlace), 'mpReward');
});

test('with the shield gone and the hull going the pilot is told how to get away - and any of the ways answers', () => {
    for (const [answer, held] of [['ability', {}], ['power:defense', {}], [null, { boost: true }]]) {
        const game = train(DAWN);
        const { session, ui } = game;
        game.emptyPlace();
        game.untilCard(5);
        game.answer();
        game.run(COACH.urgentGap);
        const wound = () => {
            game.emptyPlace();
            game.ship.shield = 0;
            game.ship.hull = game.ship.maxHull * 0.5;
            game.ship.lastDamagedAt = game.place.zone.world.time;
        };
        assert.equal(game.untilCard(10, wound), 'mpDanger');
        assert.equal(ui.tutorial.variant, null);
        assert.deepEqual(ui.tutorial.params.name, { key: 'ability.breachTorpedo.name' });
        assert.equal(ui.tutorial.params.shield.key, 'tutorial.mpDanger.shieldNone', 'no emergency shield aboard');
        game.run(0.6);
        if (answer) session.handleAction(answer);
        game.run(0.3, held);
        assert.equal(game.card, null, answer ?? 'the afterburner');
    }
    // A ship with no ability to press is not told of one; a pilot who carries the piece is told what it will do.
    const game = train(UMBRA, { playerShip: 'bulwark' });
    game.me.inventory.counts[EQUIPMENT.EMERGENCY_SHIELD] = 1;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    game.run(COACH.urgentGap);
    assert.equal(game.untilCard(10, () => {
        game.emptyPlace();
        game.ship.shield = 0;
        game.ship.hull = game.ship.maxHull * 0.5;
    }), 'mpDanger');
    assert.equal(game.ui.tutorial.variant, 'plain');
    assert.equal(game.ui.tutorial.params.shield.key, 'tutorial.mpDanger.shieldAboard');
});

test('shot down: how to come back - or, with no station to come back to, what to wait for', () => {
    const game = train(DAWN);
    const { ui } = game;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    const world = game.place.zone.world;
    game.mode.onShipDestroyed(game.place.zone, game.ship, null);
    world.removeShip(game.ship);
    assert.equal(game.untilCard(COACH.promptGap + COACH.settle + 3), 'mpRespawn');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic], ['info', CARD_TOPIC.OPERATION]);
    // (Nobody has taken a station yet.)
    assert.equal(ui.tutorial.variant, 'none');
    assert.equal(ui.tutorial.params.next, BATTLE_ROYALE.respawn.wait + BATTLE_ROYALE.respawn.waitStep);
});

test('a planet about to fall in: time to go, whatever the drive says', () => {
    const game = train(DAWN);
    const { ui, mode } = game;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    // The collapse is brought forward to a few seconds from now, at the trainee's planet.
    const { orbit } = game.place;
    const entry = mode.clock.schedule[orbit];
    assert.ok(entry, 'the trainee starts on a planet that will fall in');
    const shift = entry.startsAt - (mode.clock.time + COACH.fleeAhead - 5);
    for (const each of mode.clock.schedule) {
        if (!each) continue;
        each.startsAt -= shift;
        each.goneAt -= shift;
    }
    assert.equal(game.untilCard(COACH.urgentGap + 10, game.emptyPlace), 'mpFlee');
    assert.equal(ui.tutorial.variant, 'charging', 'the drive is still charging: say so');
    assert.ok(ui.tutorial.params.seconds > 0);
    game.answer(MATCH_ACTION.MAP);
    assert.equal(ui.matchPanel, MATCH_PANEL.MAP);
});

test('word that a station of the side\'s is being taken becomes a card, while it is news', () => {
    const game = train(UMBRA);
    const { seat, ui } = game;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    const elsewhere = seat.state.planets.find((planet) => planet.id !== seat.state.you.planet).id;
    seat.presenter.onEvent(BR_EVENT.STATION_ALARM, { planet: elsewhere, faction: DAWN });
    assert.equal(game.untilCard(COACH.urgentGap + 3, game.emptyPlace), 'mpDefend');
    assert.equal(ui.tutorial.topic, CARD_TOPIC.STRATEGY);
    assert.deepEqual(ui.tutorial.params, { planet: { key: `mp.planet.${elsewhere}` } });
    game.answer();
    // Old news is no card.
    const coach = seat.presenter.coach;
    coach.given.delete('mpDefend');
    coach.noteEvent(BR_EVENT.STATION_ALARM, { planet: elsewhere });
    game.run(COACH.alarmSeconds + 1);
    assert.equal(coach.alarm, null);
});

// ---- A training match in conquest (modes/conquest/) ---------------------------------------------

/** A conquest training match on `side`, with its clock jumped to `left` seconds before the end by `skipToLeft`. */
function trainConquest(side = DAWN, options = {}) {
    const game = train(side, { ...options, mode: GAME_MODE.CONQUEST });
    game.skipToLeft = (left) => { game.server.time = game.mode.startedAt + game.mode.clock.endsAt - left; };
    return game;
}

test('a conquest training match is a conquest match, taught as one: the brief, the dock, the count, the jump next door', () => {
    const game = trainConquest(DAWN);
    const { session, ui, seat, mode, lan } = game;
    assert.equal(mode.modeId, GAME_MODE.CONQUEST);
    assert.equal(seat.presenter.conquest, true);
    assert.deepEqual(lan.training, { side: DAWN, name: 'Tim', mode: GAME_MODE.CONQUEST });
    assert.equal(mode.training, DAWN, 'gentler opponents, as in any training match');
    game.emptyPlace();

    // The briefing: the side, and how this mode is won.
    assert.equal(game.untilCard(5), 'mpBrief');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic, ui.tutorial.variant], ['info', CARD_TOPIC.STRATEGY, 'conquestDawn']);
    assert.equal(ui.tutorial.params.minutes, CONQUEST.seconds / 60);
    assert.equal(ui.tutorial.params.pilots, SIDE_SEATS[DAWN]);
    game.answer();
    assert.equal(ui.objective.key, 'mp.training.step.dock');

    // Taking a station and what it pays are the evacuation's lessons, as they are.
    assert.equal(game.untilCard(10, game.parkAtDock), 'mpDock');
    game.answer(MATCH_ACTION.DOCK);
    assert.equal(game.untilCard(BATTLE_ROYALE.station.seconds + 5), 'mpReward');
    assert.equal(game.place.owner, DAWN);
    game.answer(MATCH_ACTION.REFIT);
    session.applyRefit({ firepower: BATTLE_ROYALE.capture.points });
    game.run(1);

    // A planet is held: what the count at the top of the screen says.
    assert.equal(game.untilCard(COACH.gap + 5, game.emptyPlace), 'cqScore');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic, ui.tutorial.variant], ['info', CARD_TOPIC.STRATEGY, null]);
    assert.equal(ui.tutorial.params.minutes, Math.round(seat.state.conquest.left / 60));
    assert.equal(seat.state.conquest.tally[DAWN], 1);
    game.answer();

    // Then on to any planet next door.
    assert.equal(game.untilCard(BATTLE_ROYALE.jump.cooldown + COACH.gap + 5, game.emptyPlace), 'mpJump');
    assert.equal(ui.tutorial.variant, 'conquest');
    game.answer(MATCH_ACTION.MAP);
    assert.equal(ui.matchPanel, MATCH_PANEL.MAP);
    session.handleAction(MATCH_ACTION.MAP);
    game.run(0.5);
    assert.equal(ui.objective.key, 'mp.training.step.pick', 'a piece of equipment still to choose');
    for (const item of mode.equipmentOffered) {
        if (seat.state.you.picks === 0) break;
        seat.presenter.pickEquipment(item);
        game.run(0.5);
    }
    assert.equal(seat.state.you.picks, 0);
    assert.equal(ui.objective.key, 'mp.training.step.jumpAny', 'and then: on to any planet next door');
    // (The shield against a black hole's pull is not on offer where there is no black hole to fall into.)
    assert.equal(mode.equipmentOffered.includes(EQUIPMENT.GRAVITY_SHIELD), false);

    // Nothing here falls in, and there is no last stand: those cards never come.
    assert.equal(game.untilCard(COACH.gap * 2, game.emptyPlace), null);
    for (const id of ['mpFlee', 'mpFinal']) assert.equal(seat.presenter.coach.lessons.some((lesson) => lesson.id === id), false, id);
});

test('every side has a conquest briefing of its own', () => {
    for (const [side, variant] of [[DAWN, 'conquestDawn'], [UMBRA, 'conquestUmbra'], [PIRATE, 'conquestPirate']]) {
        const game = trainConquest(side);
        assert.equal(game.untilCard(5), 'mpBrief', side);
        assert.equal(game.ui.tutorial.variant, variant);
        const text = cardText(t, game.ui.tutorial, 'text', tutorialParams(t, game.ui.tutorial));
        assert.ok(text.includes(String(CONQUEST.seconds / 60)), `${side}: how long the match lasts is said: ${text}`);
        assert.equal(/\{\w+\}/.test(text), false, `${side}: nothing left unfilled: ${text}`);
    }
});

test('the last minutes of a conquest match: hold what is held, or take one more', () => {
    // Behind (nobody holds anything: no side leads).
    const behind = trainConquest(DAWN);
    behind.emptyPlace();
    behind.untilCard(5);
    behind.answer();
    behind.skipToLeft(CONQUEST.closing - 5);
    assert.equal(behind.untilCard(COACH.urgentGap + 5, behind.emptyPlace), 'cqClosing');
    assert.equal(behind.ui.tutorial.variant, 'behind');
    assert.equal(behind.ui.tutorial.params.minutes, Math.round((CONQUEST.closing - 5) / 60));

    // Ahead: the pilot's side holds the only station taken.
    const ahead = trainConquest(DAWN);
    ahead.emptyPlace();
    ahead.untilCard(5);
    ahead.answer();
    ahead.place.station.owner = DAWN;
    ahead.place.owner = DAWN;
    ahead.seat.presenter.setCoaching(false);
    ahead.run(1);
    ahead.skipToLeft(CONQUEST.closing - 5);
    ahead.seat.presenter.setCoaching(true);
    ahead.seat.presenter.coach.given.add('mpReward').add('cqScore').add('mpJump');
    assert.equal(ahead.untilCard(COACH.urgentGap + 5, ahead.emptyPlace), 'cqClosing');
    assert.equal(ahead.ui.tutorial.variant, 'ahead');
});

test('shot down in conquest: nobody is out - with no station held, the pilot is told where they will jump back in', () => {
    const game = trainConquest(UMBRA);
    const { ui } = game;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    const start = game.seat.state.you.planet;
    const world = game.place.zone.world;
    game.mode.onShipDestroyed(game.place.zone, game.ship, null);
    world.removeShip(game.ship);
    assert.equal(game.untilCard(COACH.promptGap + COACH.settle + 3), 'mpRespawn');
    assert.equal(ui.tutorial.variant, 'reentry');
    // (Nobody holds a station: back in by a jump, at the planet the side entered the system at - where this pilot still is.)
    assert.deepEqual(ui.tutorial.params.planet, { key: `mp.planet.${start}` });
    assert.equal(ui.tutorial.params.next, CONQUEST.respawn.wait + CONQUEST.respawn.waitStep);
    assert.ok(ui.tutorial.params.wait > 0 && ui.tutorial.params.wait <= CONQUEST.respawn.wait);
    const text = cardText(t, ui.tutorial, 'text', tutorialParams(t, ui.tutorial));
    assert.ok(text.includes(en[`mp.planet.${start}`]), text);
    assert.equal(game.seat.state.you.out, false);
});

// ---- The way in, in a headset (the flat page's is ui/multiplayer/TrainingSetup.jsx) -------------

test('the headset\'s menus ask the same things: first time, which side, ship and equipment - and start', () => {
    const exit = { label: 'exit' };
    const log = [];
    let loadout = { equipment: null };
    const view = {
        side: null, loadout, pilotName: '', mode: GAME_MODE.EVACUATION,
        setSide: (side) => { view.side = side; },
        setMode: (mode) => { view.mode = mode; },
        openTraining: () => log.push('open'), closeTraining: () => log.push('close'), openShipPage: () => log.push('ship'),
        answerNo: () => log.push('no'), back: () => log.push('back'),
        launch: (classId, start) => { log.push(['launch', classId]); start(); },
    };
    const question = trainingQuestion(t, view, exit);
    assert.equal(question.key, 'training:ask');
    question.items[0].select();
    question.items[1].select();
    assert.deepEqual(log.splice(0), ['open', 'no']);

    const settings = { playerShip: 'kestrel' };
    const game = {
        session: { settings, updateSettings: (partial) => Object.assign(settings, partial) },
        lan: { setLoadout: (changes) => { loadout = { ...loadout, ...changes }; view.loadout = loadout; }, startTraining: (side, options) => log.push(['start', side, options]) },
        sound: { unlock: () => log.push('unlock') },
    };
    const build = () => trainingMenu(game, { settings }, t, view, exit);
    const sides = build();
    assert.equal(sides.key, 'training:side');
    assert.deepEqual(sides.items.slice(0, 3).map((item) => item.label), PLAYER_FACTIONS.map((side) => en[`mp.faction.${side}`]));
    sides.items[2].select();
    assert.equal(view.side, PIRATE);

    let setup = build();
    assert.equal(setup.key, 'training:setup');
    assert.ok(setup.lines.some((line) => line.includes(en['mp.training.gear.pirate'])), 'which pieces suit the side');
    const row = (label) => build().items.find((item) => item.label === en[label]);
    // A pirate has nothing to choose from the stores: the row says they start with a piece of everything, and steps through nothing.
    assert.ok(setup.lines[0].includes('a pirate starts with every piece'), setup.lines[0]);
    const kit = row('mp.equipment.title');
    assert.deepEqual([kit.value, kit.sub], [t('mp.equipment.allIssued', { count: BATTLE_ROYALE.pirates.kit }), en['mp.lan.loadoutKitNote']]);
    assert.deepEqual([kit.left, kit.right, kit.select, kit.disabled], [undefined, undefined, undefined, undefined], 'read like any row, and nothing to press');
    row('mp.lan.ship').right();
    assert.notEqual(settings.playerShip, 'kestrel');
    row('mp.training.setup.side').right();
    assert.equal(view.side, DAWN);

    // For the other sides the equipment row steps through "none yet" and every piece, and says which ones suit the side.
    const seen = [];
    for (let step = 0; step <= EQUIPMENT_ORDER.length; step++) {
        seen.push([loadout.equipment, row('mp.equipment.title').value.includes('recommended')]);
        row('mp.equipment.title').right();
    }
    assert.deepEqual(seen.map(([item]) => item), [null, ...EQUIPMENT_ORDER]);
    assert.deepEqual(seen.filter(([, recommended]) => recommended).map(([item]) => item), EQUIPMENT_ORDER.filter((item) => BATTLE_ROYALE.training.gear[DAWN].includes(item)));
    assert.equal(loadout.equipment, null, 'all the way round');

    setup = build();
    setup.items[0].select();
    assert.deepEqual(log, ['unlock', ['launch', settings.playerShip], ['start', DAWN, { name: en['mp.lan.namePlaceholder'], mode: GAME_MODE.EVACUATION }]]);
    assert.equal(settings.multiplayerSeen, true, 'nobody who has flown one is asked whether it is their first time');
});

test('every side has pieces of equipment to recommend, and they are pieces', () => {
    for (const side of PLAYER_FACTIONS) {
        const gear = BATTLE_ROYALE.training.gear[side];
        assert.ok(gear.length > 0, side);
        for (const item of gear) assert.ok(EQUIPMENT_ORDER.includes(item), `${side}: ${item}`);
    }
});

// ---- The lessons that come later in a match ------------------------------------------------------

/** The card that is up, in every language and for every set of controls: all its words, with nothing left unfilled. */
function assertWorded(ui) {
    for (const locale of ['en', 'zh']) {
        const say = (key, params) => translate(locale, key, params);
        for (const platform of Object.values(TUTORIAL_PLATFORM)) {
            const card = { ...ui.tutorial, platform };
            const params = tutorialParams(say, card);
            for (const field of ['title', 'text']) {
                const words = cardText(say, card, field, params);
                assert.ok(words, `${card.id} ${card.variant ?? ''} ${field} (${locale}, ${platform})`);
                assert.equal(/\{\w+\}/.test(words), false, `${card.id} (${locale}, ${platform}): ${words}`);
            }
        }
    }
}

test('a defended planet: how to take it - and a pirate is told not to try it head on', () => {
    const game = train(PIRATE);
    const { ui } = game;
    const keepWhole = () => { game.ship.hull = game.ship.maxHull; game.ship.shield = game.ship.maxShield; };
    assert.equal(game.untilCard(5, keepWhole), 'mpBrief');
    assertWorded(ui);
    game.answer();
    // (A pirate starts where a garrison stands: every ship of it is hostile.)
    assert.ok(game.seat.state.planets.find((planet) => planet.id === game.seat.state.you.planet).forces[PIRATE] <= SIDE_SEATS[PIRATE]);
    assert.equal(game.untilCard(COACH.gap + 5, keepWhole), 'mpContest');
    assert.ok(game.server.time >= COACH.gap, 'not hard on the heels of the briefing');
    assert.deepEqual([ui.tutorial.kind, ui.tutorial.topic, ui.tutorial.variant], ['info', CARD_TOPIC.STRATEGY, PIRATE]);
    assertWorded(ui);
});

test('outnumbered and under fire with a call to spend: the card asks for it, and the call goes out', () => {
    const game = train(DAWN);
    const { ui, session, seat } = game;
    game.emptyPlace();
    game.untilCard(5);
    game.answer();
    game.me.summons = 1;
    const { world } = game.place.zone;
    // Three of the Umbra's fighters and nobody else of the Federation's: outnumbered. The shield is held half down, the hull whole.
    for (let index = 0; index < 3; index++) world.spawnShip('raider', { faction: UMBRA, position: [9000 + index * 300, 0, 9000], facing: [0, 0, 1], weaponsOnline: false });
    const pressed = () => {
        for (const ship of [...world.ships]) if (ship !== game.ship && ship.faction === DAWN && !ship.invulnerable) world.removeShip(ship);
        game.ship.shield = game.ship.maxShield * 0.4;
        game.ship.hull = game.ship.maxHull;
    };
    assert.equal(game.untilCard(COACH.urgentGap + 5, pressed), 'mpSummon');
    assert.deepEqual(ui.tutorial.params, { count: BATTLE_ROYALE.summon.count });
    assertWorded(ui);
    game.answer(MATCH_ACTION.SUMMON);
    game.run(0.5);
    assert.equal(game.card, null);
    assert.equal(seat.state.you.summons, 0, 'the reinforcements were called');
    assert.ok(world.ships.some((ship) => ship.alive && ship.faction === DAWN && !ship.isPlayer && !ship.invulnerable), 'and came');
    assert.equal(session.tutorial.frozen, false);
});

test('the last stand: how the match is won from here, for the side the pilot flies for', () => {
    for (const [side, variant] of [[UMBRA, null], [PIRATE, 'pirate']]) {
        const game = train(side);
        const { ui, seat } = game;
        const calm = () => {
            game.emptyPlace();
            // (As the host will say once only the stargate's planet is left.)
            if (seat.client.state) seat.client.state.finalStand = 240;
        };
        game.emptyPlace();
        game.untilCard(5);
        game.answer();
        assert.equal(game.untilCard(COACH.urgentGap + 5, calm), 'mpFinal', side);
        assert.equal(ui.tutorial.variant, variant);
        // (The seconds are the pilot's own side's at a station somebody holds: a pirate's ship needs fewer.)
        const { heldSeconds } = side === PIRATE ? BATTLE_ROYALE.pirates.station : BATTLE_ROYALE.station;
        assert.deepEqual(ui.tutorial.params, { gate: { key: 'mp.planet.threshold' }, minutes: 4, seconds: heldSeconds });
        assertWorded(ui);
    }
});

test('a conquest training match shows what the protection of the side behind is - level, it is the trainee\'s side that gets it', () => {
    const { protection } = CONQUEST;
    /** Plays a conquest training match on `side` up to its first protection, and returns it with the card that came up. */
    const toProtection = (side, before = null) => {
        const game = trainConquest(side);
        game.emptyPlace();
        assert.equal(game.untilCard(5), 'mpBrief');
        game.answer();
        before?.(game);
        // (Only this lesson is weighed here: the others have tests of their own.)
        for (const lesson of game.seat.presenter.coach.lessons) if (lesson.id !== 'cqProtection') game.seat.presenter.coach.given.add(lesson.id);
        game.server.time = game.mode.startedAt + game.mode.protection.pending[0] - 0.05;
        return game;
    };

    // Nobody holds anything: in any other match nobody would be protected; here the trainee's side is, to show it.
    const mine = toProtection(DAWN);
    assert.equal(mine.untilCard(COACH.urgentGap + 5, mine.emptyPlace), 'cqProtection');
    assert.equal(mine.mode.protection.faction, DAWN);
    assert.deepEqual([mine.ui.tutorial.kind, mine.ui.tutorial.topic, mine.ui.tutorial.variant], ['info', CARD_TOPIC.STRATEGY, 'yours']);
    assert.equal(mine.ui.tutorial.params.times, protection.reward);
    assert.ok(mine.ui.tutorial.params.seconds > 0 && mine.ui.tutorial.params.seconds <= protection.seconds);
    const shown = mine.seat.state.conquest.protection.left;
    // The card stops the game, and the protection's clock with it.
    mine.run(5);
    assert.equal(mine.seat.state.conquest.protection.left, shown);
    const cards = [mine.ui.tutorial];
    mine.answer();
    // What the trainee takes now pays double.
    assert.equal(mine.mode.captureShare(DAWN), protection.reward);

    // The trainee's side has mined more: the other side is protected, and the card says what that means for the trainee.
    const theirs = toProtection(DAWN, (game) => { game.place.owner = DAWN; game.mode.held[DAWN] = 5 * CONQUEST.ore.seconds; });
    assert.equal(theirs.untilCard(COACH.urgentGap + 5, theirs.emptyPlace), 'cqProtection');
    assert.equal(theirs.mode.protection.faction, UMBRA);
    assert.equal(theirs.ui.tutorial.variant, 'other');

    // A trainee who flies with the pirates is never protected, and is told so.
    const pirate = toProtection(PIRATE);
    assert.equal(pirate.untilCard(COACH.urgentGap + 5, pirate.emptyPlace), 'cqProtection');
    assert.notEqual(pirate.mode.protection.faction, PIRATE);
    assert.equal(pirate.ui.tutorial.variant, 'pirate');

    for (const shownCard of [...cards, theirs.ui.tutorial, pirate.ui.tutorial]) {
        for (const platform of Object.values(TUTORIAL_PLATFORM)) {
            const card = { ...shownCard, platform };
            const text = cardText(t, card, 'text', tutorialParams(t, card));
            assert.ok(text && !/\{\w+\}/.test(text), `${shownCard.variant} on ${platform}: nothing left unfilled: ${text}`);
        }
    }
});
