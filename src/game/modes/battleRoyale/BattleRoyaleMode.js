import { Vector3 } from 'three';
import { BATTLE_ROYALE, NPC_FACTIONS, PEOPLE_AS_PIRATES, PLAYER_FACTIONS, SIDE_SEATS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { EFFECTS, FACTION } from '../../config/gameConfig.js';
import { RATING_ORDER } from '../../config/playerShips.js';
import { SECTORS } from '../../config/sectors.js';
import { SHIP_EFFECT } from '../../config/shipEffects.js';
import { SPOIL_BIT, SPOIL_ORDER, cleanSpoilsMask, spoilsMask, spoilsOf } from '../../config/weapons.js';
import { createRng } from '../../core/math.js';
import { mergeUpgrades } from '../../core/refit.js';
import { GAME_EVENTS } from '../../core/EventBus.js';
import { destroyShip, drainShip, repairShip } from '../../core/systems/damage.js';
import { MAX_METEORS } from '../../core/systems/meteors.js';
import { endStealth, startStealth } from '../../core/systems/stealth.js';
import { FEED_TYPE, KILL_CAUSE, describeKill } from '../../net/match/feed.js';
import { cleanUpgrades } from '../../net/match/matchInfo.js';
import { MATCH_PHASE } from '../../net/match/matchState.js';
import { WORLD_EVENT } from '../../net/protocol.js';
import { LOYALTY, LoyaltyRecord, dealSides, dockTimesOf, grantSide, isPirate, jumpCooldownOf } from './allegiance.js';
import { chooseArrival, scatterAround, threatAt } from './arrival.js';
import { BR_EVENT, BR_REQUEST, DOCK_END, DOCK_REFUSAL, DROP_END, JUMP_REFUSAL, RAID_VOTE_RESULT, RESPAWN_REFUSAL, SUMMON_REFUSAL } from './battleRoyaleProtocol.js';
import { cleanMatchRecord } from './battleRoyaleState.js';
import { BotPilot, seatBots } from './bots.js';
import { Hangar, berthCarrier, restoreHangars } from './carriers.js';
import { CollapseClock, PLANET_STATUS } from './collapse.js';
import { EQUIPMENT, Inventory, equipmentOffered } from './equipment.js';
import { EventDirector, dropPoint, fairestOrbits } from './events.js';
import { dragOf, fallMoment, holeDirection } from './planetFall.js';
import { callReinforcements, planGarrisons, stationGarrison } from './garrisons.js';
import { Raid, flagshipCourse, raidGroup, raidIdOf, raidTag, restoreRaids, setCourse } from './raids.js';
import { StarMap } from './starMap.js';
import { Squad, restoreSquads, squadIdOf, squadTag } from './squads.js';
import { GATE_TAG, buildGate, buildStation, findStation, ghostStation, stationPose } from './station.js';
import { WarCouncil } from './strategy.js';

const scratchOffset = new Vector3();
const scratchFall = {};
/** What the match's seed is turned by for the run of chances arrivals are drawn from (`arrivalRng`). */
const ARRIVAL_SEED = 0x51ed270b;
/** Metres nearer to a spot ships have just arrived at that a hostile hull may have come before the next ship stops following them there. */
const MUSTER_SLACK = 100;
/** Seconds before a pilot's ship is lost in which having hit it counts as having helped shoot it down (an assist). */
const ASSIST_SECONDS = 10;
const sumLevels = (upgrades) => Object.values(upgrades).reduce((sum, levels) => sum + levels, 0);
/** `[those that pass, the rest]`. */
const partition = (list, test) => [list.filter(test), list.filter((item) => !test(item))];

/** What the rules know about one player. */
class Contestant {
    constructor(pilot, faction) {
        this.pilot = pilot;
        this.faction = faction;
        this.alive = true;
        this.score = 0;
        this.kills = 0;
        this.deaths = 0;
        /** Of `kills`, the ships a pilot flew (a person's or a computer-flown player's); and the pilots they helped shoot down. */
        this.pilotKills = 0;
        this.assists = 0;
        /** The other pilots who have hit this one's ship, and when they last did (player id -> match time): who gets an assist when it is lost. */
        this.hitBy = new Map();
        /** True for a pilot who left the match while their side was still in it (see `onPlayerLeft`). */
        this.leftEarly = false;
        /** Refit points not yet spent. */
        this.points = 0;
        /** Calls for reinforcements not yet used. */
        this.summons = 0;
        /** Match time at which the jump drive is charged. */
        this.jumpReadyAt = 0;
        /** The jump being spooled up: { to, left, overdrive (it burns the chip) }, or null. */
        this.jump = null;
        /** The planet they enter the system at, once the introduction is over. */
        this.start = null;
        this.loyalty = new LoyaltyRecord(BATTLE_ROYALE.betrayal);
        /** The station they are clamped on to: { place, left, seconds }, or null. */
        this.dock = null;
        /** The equipment they carry and may still choose. */
        this.inventory = new Inventory({ picks: BATTLE_ROYALE.equipment.startingPicks, stack: BATTLE_ROYALE.equipment.stack });
        /** True for a pilot who was dealt into the pirates, and so given their kit (`issueKit`): the whole of the stores, and no choice before the match. */
        this.kitted = false;
        /**
         * The spoils they have (config/weapons.js SPOIL_BIT, as bits): out of a plundered station, or
         * out of a battleship's wreck. Fitted to the ship they fly - or, had while they are down, to
         * the next one - and gone with it.
         */
        this.spoils = 0;
        /** Match times until which their gravity shield and their emergency shield are on (0: off). */
        this.gravityShieldUntil = 0;
        this.emergencyShieldUntil = 0;
        /** When their ship was last hurt, as of the last look (see updateEmergencyShield). */
        this.seenDamageAt = -Infinity;
        /** While their memory metal is mending the hull: seconds until its next flicker is shown. Null while it is not. */
        this.mendFlickerIn = null;
        /** The power mode their ship was in at the last look (see updateNanoCoating). */
        this.seenPowerMode = null;
        /** Times they have come back at a station after being shot down: each one makes the next wait longer. */
        this.respawns = 0;
        /** While they are down: the match time from which they may come back (null while they fly). */
        this.respawnAt = null;
        /** Once they may come back and their side has a station: the match time they are sent to the first one offered. */
        this.chooseUntil = null;
        /** While they are down: the pilot whose flight they are watching (player id), or null. */
        this.watching = null;
    }
}

/** What the points for a plundered station and for a battleship's loot are shown as on the pilot's HUD (`ship.plunder`, `ship.loot` in the i18n files). */
const PLUNDER_SCORE_CLASS = 'plunder';
const LOOT_SCORE_CLASS = 'loot';
/** Every one of the spoils, as bits (config/weapons.js). */
const ALL_SPOILS = spoilsMask(SPOIL_ORDER);
/** What the points for a supply pod are shown as on the pilot's HUD (`ship.supplyPod` in the i18n files). */
const DROP_SCORE_CLASS = 'supplyPod';
/** A place's meteor shower may be this far off the timetable's time (seconds) before it is set by it: a place nobody was at stood still meanwhile. */
const METEOR_CLOCK_SLACK = 0.05;

/** True for ships nothing in the match touches - the stations, the stargate: the black hole drains and sweeps everything else. */
const isScenery = (ship) => ship.invulnerable || ship.faction === FACTION.NEUTRAL;

/** What the rules know about one planet. */
class Place {
    constructor(planet, orbit, zone, station) {
        this.planet = planet;
        this.orbit = orbit;
        this.zone = zone;
        /** The planet's station (station.js): who docks at it long enough holds the planet. */
        this.station = station;
        /** The side that holds the station, or null. Holding it is no shelter from the collapse. */
        this.owner = null;
        /** True once a pirate battleship has plundered the station (raids.js): its stores are empty, and taking it pays nobody anything any more. */
        this.plundered = false;
        /** The sides whose beacons watch the planet: what one pilot's beacon sees, their whole side sees. */
        this.scouts = new Set();
        this.status = PLANET_STATUS.SAFE;
        /** The hangars of the motherships holding station here (carriers.js). */
        this.hangars = [];
        /** Where the black hole stands in this planet's sky (unit vector), and where the station stood before it was dragged that way. */
        this.hole = holeDirection(planet.sectorId);
        this.stationHome = stationPose(SECTORS[planet.sectorId].playerStart, BATTLE_ROYALE.station).position;
        /** True once the station has broken up (some seconds after the planet was swallowed: planetFall.js). */
        this.stationFell = !station.ship.alive;
        /** By side: where its ships last dropped out of warp here, when, and how far the nearest hostile hull was ({ point, at, reach }): those that follow at once come out with them (arrivalPoint). */
        this.musters = new Map();
    }
}

/**
 * The rules of the battle royale (the "rules" half of a game mode, see modes/index.js).
 *
 * A star system whose sun is collapsing: planets are swallowed one by one from the inside,
 * and three sides - the Federation, the Umbra and the pirates - fight their way outwards to
 * the stargate on the last one. Players are dealt into the sides at random (people seldom
 * into the pirates: PEOPLE_AS_PIRATES); every planet has
 * a station, guarded by the Federation's or the Umbra's computer-flown garrison or fought
 * over by both. A side takes a planet by docking a ship at its station - and loses it the
 * same way; a station's dock holds one ship at a time. A pilot who is shot down comes back, after a wait that grows each time, at a
 * station their side holds - and may watch a comrade fly meanwhile; taking a planet brings
 * every one of the side's fallen back. A side whose pilots are all down at once is out.
 * The collapse spares nobody: holding a planet's station does not keep its pull off, and once
 * the planet is swallowed its station falls in with it and every ship there dies.
 * Ten players at most: four Federation, four Umbra, two pirates (SIDE_SEATS).
 *
 * Tuning is in config/battleRoyale.js. The pieces: StarMap (who can jump where), CollapseClock
 * (what falls in when), allegiance (sides and treason), station (the docks, and where the
 * stargate stands), arrival (where a ship that jumps in drops out of warp), garrisons (the
 * computer-flown ships), carriers (the Umbra's motherships
 * and their hangars), equipment (what pilots carry), events (the flares and supply pods that
 * come to the whole system: when; what they do is here, under "The system's events"),
 * bots (the computer-flown players), strategy (where each side's bots and reinforcements go)
 * and squads (reinforcements on the move). The ending is the presenter's (gateCeremony.js, then systemFall.js): the rules only say who won.
 * So is the story before the match (introShow.js, introStage.js): the rules only count its seconds - or end it when every player has asked.
 */
export class BattleRoyaleMode {
    /**
     * @param {object} info the match as normalizeMatchInfo returns it. `settings.pace` picks its
     *        length; `settings.intro = 'skip'` starts without the introduction (tests, mostly).
     *        (Players skip it together, by asking: `skipIntro`.) `settings.events = 'none'` plays
     *        it without flares and supply pods. `settings.training` (a side: PLAYER_FACTIONS)
     *        makes it a training match (BATTLE_ROYALE.training): its one person is on that side,
     *        and the fleets and the computer-flown players are gentler.
     */
    constructor(info) {
        this.info = info;
        /** A training match: the side its trainee asked for (PLAYER_FACTIONS). Null in every other match. */
        this.training = PLAYER_FACTIONS.includes(info.settings.training) ? info.settings.training : null;
        /** The damage profile of every place (config/gameConfig.js DIFFICULTY `versus`): the match's own until `setup` knows of a trainee. */
        this.difficulty = BATTLE_ROYALE.difficulty;
        /** How the computer-flown players fly (`botBase`): gentler in a training match. */
        this.botTuning = this.training ? Object.freeze({ ...this.botBase, ...BATTLE_ROYALE.training.bots }) : this.botBase;
        /** The same for a pirate's bot (`botTuningOf`), once one has been asked for. */
        this.pirateBotTuning = null;
        this.pace = BATTLE_ROYALE.paces[info.settings.pace] ?? BATTLE_ROYALE.paces[BATTLE_ROYALE.defaultPace];
        /** Seconds of introduction left; nobody is in the system until it reaches zero. */
        this.introLeft = info.settings.intro === 'skip' ? 0 : this.introSeconds;
        /** Ids of the players who have asked to skip the introduction: it ends once every player has (`checkIntroSkips`). */
        this.introSkips = new Set();
        /** Server time at which the ships entered the system: the collapse counts from there. */
        this.startedAt = 0;
        this.rng = createRng(info.seed);
        /** Where ships drop out of warp is drawn from a run of its own: how many spots had to be tried changes nothing else in the match. */
        this.arrivalRng = createRng((info.seed ^ ARRIVAL_SEED) >>> 0);
        this.map = new StarMap(STAR_SYSTEM);
        /** @type {Map<string, Contestant>} by player id */
        this.contestants = new Map();
        /** @type {Map<string, Place>} by planet id */
        this.places = new Map();
        this.clock = null;
        this.server = null;
        /** `{ winner: faction | null }` once the match is decided. */
        this.result = null;
        this.sidesAtStart = new Set();
        /** Sides that are out of the match: every pilot of theirs was down at once. Nobody of theirs comes back. */
        this.outSides = new Set();
        /** The computer-flown players' hands and heads (bots.js), one per bot. */
        this.bots = [];
        /** Reinforcements called by pilots (squads.js), as long as any of their ships is left. */
        this.squads = [];
        this.squadSerial = 0;
        /** The pirates' raids (raids.js): each the battleship a pirate pilot called, as long as it lasts. */
        this.raids = [];
        this.raidSerial = 0;
        /** How many of the moments at which the pirates are given a call have passed (BATTLE_ROYALE.raid.marks). */
        this.raidMarks = 0;
        /** The pirates' calls for reinforcements not yet used: the side's, shared by its pilots. */
        this.raidCalls = 0;
        /** While the pirates vote on a call: { by (player id), place, endsAt (match time), agreed: Set of player ids }. Null while they do not. */
        this.raidVote = null;
        /** Match time from which a pirate may put a call to the vote again (after a vote that was lost). */
        this.raidVoteReadyAt = 0;
        /** What battleships' wrecks have left to be taken: [{ id, place, at, item, appearsAt, leavesAt, shown }] (match times). */
        this.loot = [];
        this.lootSerial = 0;
        /** The last number given to a mothership (carriers.js carrierTag). */
        this.carrierSerial = 0;
        /** @type {Map<string, WarCouncil>} by side: where its bots and reinforcements go (strategy.js) */
        this.councils = new Map();
        /** When the system's events come - a solar flare, a supply pod, a meteor shower (events.js) - with random numbers of their own. */
        this.events = new EventDirector({
            timing: this.eventTiming, timeScale: this.pace.timeScale, seed: (info.seed ^ 0x5eed1e57) >>> 0, enabled: info.settings.events !== 'none',
        });
        /** The rocks of a meteor shower that had broken up when this device took the match over, until the shower is in its sky again (`updateMeteors`). */
        this.meteorsGone = null;
    }

    /** The id this mode's match states carry (modes/index.js GAME_MODES). */
    get modeId() {
        return 'battleRoyale';
    }

    /** How long the story before the match is (each device stages it meanwhile: introStage.js). */
    get introSeconds() {
        return BATTLE_ROYALE.intro.seconds;
    }

    /** What happens to the whole system during a match, and when (events.js EventDirector `timing`). */
    get eventTiming() {
        return BATTLE_ROYALE.events;
    }

    /** The pieces of equipment a pilot can choose in this mode (equipment.js). */
    get equipmentOffered() {
        return equipmentOffered(this.modeId);
    }

    /** How this mode's computer-flown players fly (bots.js): BATTLE_ROYALE.bots. */
    get botBase() {
        return BATTLE_ROYALE.bots;
    }

    /**
     * How a computer-flown player of `faction` flies: as every bot of the match does - but a
     * pirate's by the pirates' own entries on top (BATTLE_ROYALE.pirates `bots`; not in a
     * training match, where everybody is gentler).
     */
    botTuningOf(faction) {
        if (!isPirate(faction) || this.training) return this.botTuning;
        this.pirateBotTuning ??= Object.freeze({ ...this.botTuning, ...BATTLE_ROYALE.pirates.bots });
        return this.pirateBotTuning;
    }

    /** How the side's computer-flown units are sent about (strategy.js): BATTLE_ROYALE.strategy. */
    get strategyTuning() {
        return BATTLE_ROYALE.strategy;
    }

    /**
     * The match's clock, new: what falls in when (collapse.js). Whatever a mode built on these
     * rules gives instead must answer the same questions (modes/conquest/ConquestClock.js).
     */
    createClock(rng) {
        return new CollapseClock({ planets: this.map.count, rng, timing: BATTLE_ROYALE.collapse, timeScale: this.pace.timeScale });
    }

    /** The clock a checkpoint holds (its `capture()`), going on from there; null if that is none of this mode's. */
    resumeClock(data) {
        return CollapseClock.resume(data, this.map.count, BATTLE_ROYALE.collapse);
    }

    /** The charge of a jump drive after an ordinary jump: the fleets' (their squads are no pirates), and every side's but the pirates'. */
    get jumpCooldown() {
        return this.jumpCooldownOf(null);
    }

    /** The same for a ship of `faction`: a pirate's drive charges sooner (BATTLE_ROYALE.pirates). */
    jumpCooldownOf(faction) {
        return jumpCooldownOf(faction) * this.pace.timeScale;
    }

    /** The charge of a ship that has just come back from being shot down: shorter than after a jump. */
    get respawnJumpCooldown() {
        return BATTLE_ROYALE.respawn.jumpCooldown * this.pace.timeScale;
    }

    // ---- Setting up --------------------------------------------------------------------------

    /** Stands the stargate up at the last planet: scenery to fly round, or through, until the end. */
    raiseGate(zone) {
        buildGate(zone.world, zone.sectorId, BATTLE_ROYALE.station, BATTLE_ROYALE.gate, (rock) => zone.clearRock(rock));
    }

    /**
     * A training match's damage profile: both fleets as gentle as BATTLE_ROYALE.training says,
     * and the trainees - every person in it - with a share of their own of whatever hits them.
     */
    trainingDifficulty(server) {
        const { fleet, damageTaken } = BATTLE_ROYALE.training;
        const base = BATTLE_ROYALE.difficulty;
        const trainees = [...server.pilots.values()].filter((pilot) => !pilot.bot);
        return Object.freeze({
            ...base,
            id: 'training',
            damageTaken: base.damageTaken * fleet.damageTaken,
            enemyToughness: base.enemyToughness * fleet.enemyToughness,
            enemyFireRate: base.enemyFireRate * fleet.enemyFireRate,
            enemyBeamDamage: base.enemyBeamDamage * fleet.enemyBeamDamage,
            pilots: Object.freeze(Object.fromEntries(trainees.map((pilot) => [pilot.id, Object.freeze({ damageTaken })]))),
        });
    }

    setup(server) {
        this.server = server;
        const { map, rng } = this;
        if (this.training) this.difficulty = this.trainingDifficulty(server);
        this.clock = this.createClock(rng);

        const garrisons = planGarrisons(map.planets, NPC_FACTIONS, rng);
        map.planets.forEach((planet, orbit) => {
            const zone = server.addZone(planet.id, planet.sectorId, {
                seed: Math.floor(rng() * 0xffffffff), difficulty: this.difficulty, friendlyFire: BATTLE_ROYALE.friendlyFire,
            });
            const station = buildStation(zone, BATTLE_ROYALE.station);
            if (planet.gate) this.raiseGate(zone);
            const place = new Place(planet, orbit, zone, station);
            this.places.set(planet.id, place);
            const sidesHere = garrisons.get(planet.id);
            for (const faction of sidesHere) {
                const ships = planet.gate ? BATTLE_ROYALE.garrisons.gate[faction] : BATTLE_ROYALE.garrisons[faction];
                // A mothership holds station outside the ring; the rest of the garrison waits inside it.
                const [carriers, escorts] = partition(ships, ([classId]) => classId === BATTLE_ROYALE.carrier.classId);
                stationGarrison(zone, station, faction, escorts, BATTLE_ROYALE.garrisons, sidesHere.length === 1);
                if (carriers.some(([, count]) => count > 0)) this.berthCarrier(place, faction);
            }
        });

        // A match short of players is made up with computer-flown ones. They are dealt in with
        // everybody else - and are the pirates, four matches in five (PEOPLE_AS_PIRATES).
        seatBots(server, this.info.settings, rng);
        const pilots = [...server.pilots.values()];
        const sides = dealSides(pilots, SIDE_SEATS, rng, PEOPLE_AS_PIRATES);
        // A training match: its people fly for the side they asked to try.
        if (this.training) for (const pilot of pilots.filter((each) => !each.bot)) grantSide(sides, pilots, pilot.id, this.training);
        const startOf = new Map();
        for (const pilot of server.pilots.values()) {
            const faction = sides.get(pilot.id);
            const contestant = new Contestant(pilot, faction);
            this.contestants.set(pilot.id, contestant);
            this.issueKit(contestant);
            if (pilot.bot) this.bots.push(new BotPilot(this, contestant, rng, this.botTuningOf(contestant.faction)));
            this.sidesAtStart.add(faction);
            // A side starts together, the pirates like the rest.
            if (!startOf.has(faction)) startOf.set(faction, this.pickStart(faction, garrisons, new Set(startOf.values())));
            contestant.start = startOf.get(faction);
        }
        if (this.introLeft <= 0) this.enterSystem({ warpIn: false });
    }

    /**
     * A pilot dealt into the pirates starts with the whole of the stores aboard -
     * `BATTLE_ROYALE.pirates.kit` of every piece this mode offers - and without the choice
     * everybody else has before the match: what they chose in the lobby is never asked for
     * (BattleRoyalePresenter), and would buy nothing if it were. Pieces chosen later, for
     * stations taken, are theirs as anybody's.
     */
    issueKit(contestant) {
        if (!isPirate(contestant.faction)) return;
        for (const item of this.equipmentOffered) {
            for (let piece = 0; piece < BATTLE_ROYALE.pirates.kit; piece++) contestant.inventory.give(item);
        }
        contestant.inventory.picks = 0;
        contestant.kitted = true;
    }

    /** Tells a pilot who was dealt into the pirates what that brings them, in the numbers of this match. */
    tellKit(contestant) {
        const { seconds, heldSeconds } = dockTimesOf(contestant.faction);
        this.tellMode(contestant.pilot, BR_EVENT.KIT, {
            pieces: BATTLE_ROYALE.pirates.kit, cooldown: Math.round(this.jumpCooldownOf(contestant.faction)), seconds, heldSeconds,
        });
    }

    /** Brings a side's mothership to a planet's station, with a full hangar. */
    berthCarrier(place, faction) {
        this.carrierSerial += 1;
        const layout = BATTLE_ROYALE.carrier;
        const ship = berthCarrier(place.zone, place.station, faction, layout, this.carrierSerial);
        place.hangars.push(new Hangar({ id: this.carrierSerial, ship, dock: place.station.mouth, layout }));
    }

    /** The introduction is over: every pilot's ship arrives at its side's planet, and the clocks start. */
    enterSystem({ warpIn = true } = {}) {
        this.introLeft = 0;
        this.startedAt = this.server.time;
        for (const contestant of this.contestants.values()) {
            if (contestant.pilot.gone) continue;
            contestant.jumpReadyAt = this.server.time + this.jumpCooldownOf(contestant.faction);
            this.launch(contestant, contestant.start, { warpIn });
            if (contestant.kitted) this.tellKit(contestant);
        }
        this.server.publishState();
    }

    /**
     * Where a side starts: an inner planet, held by its own garrison if it has one, and not
     * one another side already starts on if that can be helped.
     */
    pickStart(faction, garrisons, taken) {
        const inner = this.map.planets.slice(0, Math.max(1, this.map.count - 2));
        const friendly = inner.filter((planet) => garrisons.get(planet.id).includes(faction));
        const pool = friendly.length > 0 ? friendly : inner;
        const free = pool.filter((planet) => !taken.has(this.places.get(planet.id)));
        const choices = free.length > 0 ? free : pool;
        return this.places.get(choices[Math.floor(this.rng() * choices.length)].id);
    }

    // ---- Handing the match on (MatchServer.capture / its `checkpoint`) ------------------------
    // (Not to be confused with `capture(place, faction)` below: that is a side taking a planet.)

    /**
     * Everything the rules know, as plain data. Times are written as "seconds from now", so
     * they mean the same on a device whose match clock is a little off.
     */
    saveState() {
        const { time } = this.server;
        return {
            introLeft: Math.max(0, this.introLeft),
            introSkips: [...this.introSkips],
            startedAt: this.startedAt,
            result: this.result,
            sidesAtStart: [...this.sidesAtStart],
            outSides: [...this.outSides],
            clock: this.clock.capture(),
            places: [...this.places.values()].map((place) => ({
                id: place.planet.id,
                owner: place.owner,
                plundered: place.plundered,
                scouts: [...place.scouts],
                hangars: place.hangars.filter((hangar) => hangar.alive).map((hangar) => hangar.save()),
            })),
            contestants: [...this.contestants.values()].map((contestant) => ({
                id: contestant.pilot.id,
                faction: contestant.faction,
                alive: contestant.alive,
                score: contestant.score,
                kills: contestant.kills,
                deaths: contestant.deaths,
                pilotKills: contestant.pilotKills,
                assists: contestant.assists,
                leftEarly: contestant.leftEarly,
                points: contestant.points,
                summons: contestant.summons,
                jumpReadyIn: contestant.jumpReadyAt - time,
                jump: contestant.jump,
                start: contestant.start?.planet.id ?? null,
                loyalty: [contestant.loyalty.damage, contestant.loyalty.status],
                dock: contestant.dock && { place: contestant.dock.place.planet.id, left: contestant.dock.left, seconds: contestant.dock.seconds },
                picks: contestant.inventory.picks,
                equipment: contestant.inventory.describe(),
                spent: contestant.inventory.describeSpent(),
                kitted: contestant.kitted,
                spoils: contestant.spoils,
                gravityShieldLeft: contestant.gravityShieldUntil - time,
                emergencyShieldLeft: contestant.emergencyShieldUntil - time,
                unhurtFor: this.unhurtFor(contestant),
                respawns: contestant.respawns,
                respawnIn: contestant.respawnAt === null ? null : contestant.respawnAt - time,
                chooseIn: contestant.chooseUntil === null ? null : contestant.chooseUntil - time,
            })),
            squads: this.squads.filter((squad) => squad.alive).map((squad) => squad.save(time)),
            raids: this.raids.filter((raid) => raid.alive).map((raid) => raid.save()),
            raidMarks: this.raidMarks,
            raidCalls: this.raidCalls,
            raidSerial: this.raidSerial,
            loot: this.loot.map((loot) => ({
                id: loot.id, place: loot.place.planet.id, at: loot.at.toArray(), item: loot.item, appearsIn: loot.appearsAt - time, leavesIn: loot.leavesAt - time, shown: loot.shown,
            })),
            events: this.events.save(),
            // (The shower itself is made again from the timetable's seed; which of its rocks are gone is only known where they broke.)
            meteorsGone: this.places.get(this.events.meteors?.planet)?.zone.world.meteors?.describe().gone ?? [],
        };
    }

    /**
     * Goes on from another device's checkpoint instead of setting a match up: the places are
     * rebuilt with the ships they had, and everything the rules knew is put back. What the
     * checkpoint says is checked as it is read; what it leaves out gets a safe value.
     * @param {object} checkpoint MatchServer.capture()'s, with this mode's own part under `mode`
     */
    restoreState(server, checkpoint) {
        this.server = server;
        if (this.training) this.difficulty = this.trainingDifficulty(server);
        const data = checkpoint.mode ?? {};
        const { map, rng } = this;
        const { time } = server;
        const seconds = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
        const side = (value) => (PLAYER_FACTIONS.includes(value) ? value : null);
        const planetId = (value) => (map.has(value) ? value : null);

        this.introLeft = Math.max(0, seconds(data.introLeft));
        this.introSkips = new Set((Array.isArray(data.introSkips) ? data.introSkips : []).filter((id) => server.pilots.has(id)));
        this.startedAt = seconds(data.startedAt);
        this.result = data.result && typeof data.result === 'object' ? { winner: side(data.result.winner), record: cleanMatchRecord(data.result.record) } : null;
        this.sidesAtStart = new Set((Array.isArray(data.sidesAtStart) ? data.sidesAtStart : []).map(side).filter(Boolean));
        this.outSides = new Set((Array.isArray(data.outSides) ? data.outSides : []).map(side).filter(Boolean));
        this.clock = this.resumeClock(data.clock) ?? this.createClock(rng);
        this.clock.advanceTo(Math.max(0, time - this.startedAt));
        // (A flare that was on is on again from this device's first frame: `updateEvents` puts it on every place.)
        this.events.restore(data.events, this.clock.time, (id) => map.has(id));
        this.meteorsGone = Array.isArray(data.meteorsGone) ? data.meteorsGone.filter(Number.isInteger).slice(0, MAX_METEORS) : null;

        const savedPlaces = new Map((Array.isArray(data.places) ? data.places : []).map((place) => [place?.id, place]));
        map.planets.forEach((planet, orbit) => {
            const zone = server.restoreZone(planet.id, planet.sectorId, {
                seed: Math.floor(rng() * 0xffffffff), difficulty: this.difficulty, friendlyFire: BATTLE_ROYALE.friendlyFire,
            }, checkpoint.zones?.[planet.id]);
            // A checkpoint without the station (it never should be) gets a new one: the planet cannot be taken without it.
            // But a swallowed planet's station broke up, and stays gone.
            const brokeUp = (this.clock.secondsSinceSwallowed(orbit) ?? -1) >= BATTLE_ROYALE.collapse.show.stationBreaks;
            const station = findStation(zone, BATTLE_ROYALE.station)
                ?? (brokeUp ? ghostStation(planet.sectorId, BATTLE_ROYALE.station) : buildStation(zone, BATTLE_ROYALE.station));
            // (Nor should it be without the gate: a checkpoint from before there was one.)
            if (planet.gate && !zone.world.findByTag(GATE_TAG)) this.raiseGate(zone);
            const place = new Place(planet, orbit, zone, station);
            const saved = savedPlaces.get(planet.id) ?? {};
            place.status = this.clock.statusOf(orbit);
            // (A checkpoint from just before the planet was swallowed: its station has fallen in since.)
            place.owner = place.status === PLANET_STATUS.SWALLOWED ? null : side(saved.owner);
            place.plundered = saved.plundered === true;
            place.scouts = new Set((Array.isArray(saved.scouts) ? saved.scouts : []).map(side).filter(Boolean));
            // The motherships are found again by the tags on their hulls.
            place.hangars = restoreHangars(zone.world, station, saved.hangars, BATTLE_ROYALE.carrier);
            this.carrierSerial = place.hangars.reduce((most, hangar) => Math.max(most, hangar.id), this.carrierSerial);
            this.places.set(planet.id, place);
        });

        const savedContestants = new Map((Array.isArray(data.contestants) ? data.contestants : []).map((entry) => [entry?.id, entry]));
        const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
        for (const pilot of server.pilots.values()) {
            const saved = savedContestants.get(pilot.id) ?? {};
            const contestant = new Contestant(pilot, side(saved.faction) ?? PLAYER_FACTIONS[0]);
            contestant.alive = Boolean(saved.alive) && Boolean(pilot.ship?.alive);
            contestant.score = count(saved.score);
            contestant.kills = count(saved.kills);
            contestant.deaths = count(saved.deaths);
            contestant.pilotKills = count(saved.pilotKills);
            contestant.assists = count(saved.assists);
            contestant.leftEarly = Boolean(saved.leftEarly);
            contestant.points = count(saved.points);
            contestant.summons = count(saved.summons);
            contestant.jumpReadyAt = time + seconds(saved.jumpReadyIn);
            contestant.start = this.places.get(planetId(saved.start)) ?? null;
            if (Array.isArray(saved.loyalty)) {
                contestant.loyalty.damage = Math.max(0, seconds(saved.loyalty[0]));
                if (Object.values(LOYALTY).includes(saved.loyalty[1])) contestant.loyalty.status = saved.loyalty[1];
            }
            contestant.inventory.picks = count(saved.picks);
            for (const item of Object.keys(contestant.inventory.counts)) contestant.inventory.counts[item] = Math.min(contestant.inventory.stack, count(saved.equipment?.[item]));
            for (const item of Object.keys(contestant.inventory.spent)) contestant.inventory.spent[item] = count(saved.spent?.[item]);
            contestant.kitted = saved.kitted === true;
            contestant.spoils = cleanSpoilsMask(saved.spoils);
            contestant.gravityShieldUntil = time + seconds(saved.gravityShieldLeft, -1);
            contestant.emergencyShieldUntil = time + seconds(saved.emergencyShieldLeft, -1);
            contestant.respawns = count(saved.respawns);
            // Down, and not yet back: the wait goes on where it was (a checkpoint without one starts it again).
            if (!contestant.alive && !pilot.gone && this.introLeft <= 0 && !this.outSides.has(contestant.faction)) {
                contestant.respawnAt = time + seconds(saved.respawnIn, this.respawnWait(contestant.respawns));
                contestant.chooseUntil = Number.isFinite(saved.chooseIn) ? time + saved.chooseIn : null;
            }
            if (contestant.alive) {
                // (A checkpoint does not say when a ship was last hurt: without this, memory metal would start mending at once.)
                if (Number.isFinite(saved.unhurtFor)) pilot.ship.lastDamagedAt = pilot.zone.world.time - Math.max(0, saved.unhurtFor);
                contestant.seenDamageAt = pilot.ship.lastDamagedAt;
                contestant.seenPowerMode = pilot.ship.powerMode;
                if (saved.jump && planetId(saved.jump.to)) contestant.jump = { to: saved.jump.to, left: Math.max(0, seconds(saved.jump.left)), overdrive: Boolean(saved.jump.overdrive) };
                const dockedAt = this.places.get(planetId(saved.dock?.place));
                // (A dock holds one ship: a checkpoint that says otherwise gives it to the first.)
                if (dockedAt && dockedAt.zone === pilot.zone && !this.occupantOf(dockedAt)) {
                    contestant.dock = { place: dockedAt, left: Math.max(0, seconds(saved.dock.left)), seconds: Math.max(1, seconds(saved.dock.seconds, 1)) };
                    pilot.helmHeld = true;
                }
                this.armEmergencyShield(contestant);
                // (The ship is the checkpoint's: what was fitted to it is said of its pilot.)
                pilot.ship.spoils = contestant.spoils;
            }
            this.contestants.set(pilot.id, contestant);
            if (pilot.bot) this.bots.push(new BotPilot(this, contestant, rng, this.botTuningOf(contestant.faction)));
        }
        // The reinforcements are found again by the tags on their ships; the councils plan afresh.
        this.squads = restoreSquads(this, data.squads);
        this.squadSerial = this.squads.reduce((most, squad) => Math.max(most, squad.id), 0);
        // So are the pirates' battleships, by theirs; and what their wrecks left lies where it lay.
        this.raids = restoreRaids(this, data.raids, BATTLE_ROYALE.raid.flagship);
        this.raidSerial = Math.max(this.raids.reduce((most, raid) => Math.max(most, raid.id), 0), count(data.raidSerial));
        // (A checkpoint from before there were raids: the calls that are past are not handed out late.)
        this.raidMarks = Number.isInteger(data.raidMarks) && data.raidMarks >= 0 ? data.raidMarks : this.raidMarksPassed();
        // (A vote that was on when the match changed hands is not carried over: whoever put it puts it again.)
        this.raidCalls = count(data.raidCalls);
        this.loot = (Array.isArray(data.loot) ? data.loot : []).slice(0, 16).flatMap((entry) => {
            const place = this.places.get(planetId(entry?.place));
            const point = Array.isArray(entry?.at) && entry.at.length === 3 && entry.at.every(Number.isFinite);
            if (!place || !point || !SPOIL_ORDER.includes(entry.item) || !Number.isFinite(entry.leavesIn) || entry.leavesIn <= 0) return [];
            this.lootSerial += 1;
            return [{
                id: this.lootSerial, place, at: new Vector3().fromArray(entry.at), item: entry.item,
                appearsAt: time + seconds(entry.appearsIn), leavesAt: time + entry.leavesIn, shown: entry.shown === true,
            }];
        });
        server.publishState();
    }

    /**
     * Puts a contestant in a (new) ship at a planet. Arriving (by jump, or at the start) it drops
     * out of warp somewhere round the station - where, nobody knows until it does (arrivalPoint) -
     * engines idle: a pilot who is still reading the map does not drift into the garrison. Coming back after
     * being shot down (`fromStation`) it comes out of the station's departure hangar under full
     * throttle (stationExit).
     */
    launch(contestant, place, { warpIn = true, hullFraction = 1, fromStation = false } = {}) {
        const { position, facing } = fromStation ? this.stationExit(place) : this.arrivalPoint(place, contestant.faction);
        contestant.alive = true;
        contestant.respawnAt = null;
        contestant.chooseUntil = null;
        contestant.watching = null;
        const ship = this.server.spawnPilotShip(contestant.pilot, place.zone, {
            // (Whatever spoils the pilot has are fitted to the ship they fly.)
            faction: contestant.faction, position, facing, warpIn: warpIn && !fromStation, hullFraction, spoils: contestant.spoils,
        });
        ship.throttle = fromStation ? 1 : 0;
        contestant.seenDamageAt = ship.lastDamagedAt;
        contestant.seenPowerMode = ship.powerMode;
        contestant.mendFlickerIn = null;
        this.armEmergencyShield(contestant);
        return ship;
    }

    /**
     * Where a ship of `faction` arriving at a planet drops out of warp, nose to the station's dock:
     * a spot nobody could have known beforehand, in the field round the station (arrival.js).
     * This device decides it; every other is told by the ship itself. Ships of one side that
     * arrive within moments of each other come out together: the first picks the spot, the
     * rest are put round it - unless a ship that would fire on them has got nearer to it since.
     * @returns {{ position: Vector3, facing: Vector3 }}
     */
    arrivalPoint(place, faction) {
        const { arrival, scatter } = BATTLE_ROYALE.jump;
        const { world } = place.zone;
        const { time } = this.server;
        const reach = (point) => Math.min(arrival.standoff, threatAt(world, point, faction, arrival.standoff));
        let muster = place.musters.get(faction);
        if (!muster || time - muster.at > arrival.together || reach(muster.point) < muster.reach - MUSTER_SLACK) {
            const point = chooseArrival(world, place.station, faction, arrival, this.arrivalRng);
            muster = { point, at: time, reach: reach(point) };
            place.musters.set(faction, muster);
        }
        const position = scatterAround(world, place.station, muster.point, scatter, arrival, this.arrivalRng);
        const facing = place.station.mouth.clone().sub(position).normalize();
        return { position, facing };
    }

    /**
     * Where a ship leaving a planet's station starts: in front of the door of its departure
     * hangar, nose out along the departure lane - where the Kestrel is let go of when it leaves
     * Lantern in the story (BATTLE_ROYALE.respawn `exit`).
     */
    stationExit(place) {
        const { exit, spread } = BATTLE_ROYALE.respawn;
        const across = (reach) => (this.rng() * 2 - 1) * reach;
        const local = [exit[0] + across(spread[0]), exit[1] + across(spread[1]), exit[2]];
        const { station } = place;
        return {
            position: station.toWorld(local, new Vector3()),
            facing: new Vector3(0, 0, -1).applyQuaternion(station.ship.quaternion),
        };
    }

    placeOf(contestant) {
        return contestant.pilot.zone ? this.places.get(contestant.pilot.zone.id) : null;
    }

    tellMode(pilot, name, data = null) {
        pilot.tell(WORLD_EVENT.MODE, name, data);
    }

    // ---- Every frame -------------------------------------------------------------------------

    update(dt) {
        if (this.result) return;
        if (this.introLeft > 0) {
            this.introLeft -= dt;
            if (this.introLeft <= 0) this.enterSystem();
            return;
        }
        const { time } = this.server;
        this.clock.advanceTo(time - this.startedAt);

        for (const place of this.places.values()) {
            this.updateCollapse(place, dt);
            this.updateHangars(place, dt);
        }
        this.updateEvents();
        this.updateRaids(dt);
        for (const contestant of this.contestants.values()) {
            contestant.loyalty.update(dt);
            this.updateJump(contestant, dt);
            this.updateDock(contestant, dt);
            this.updateEmergencyShield(contestant);
            this.updateMemoryMetal(contestant, dt);
            this.updateNanoCoating(contestant);
            this.updateRespawn(contestant);
            this.updateWatching(contestant);
        }
        for (const faction of PLAYER_FACTIONS) this.councilOf(faction).update(dt);
        for (const squad of this.squads) squad.update(this, dt);
        this.squads = this.squads.filter((squad) => squad.alive);
        for (const bot of this.bots) bot.update(dt);
        this.checkEliminations();
        this.checkVictory();
    }

    /** Motherships launch their fighters, where anybody is there to see it (an empty planet is frozen). */
    updateHangars(place, dt) {
        if (place.hangars.length === 0) return;
        place.hangars = place.hangars.filter((hangar) => hangar.alive);
        if (!place.zone.active) return;
        for (const hangar of place.hangars) hangar.update(place.zone.world, dt);
    }

    // ---- The collapse ------------------------------------------------------------------------

    updateCollapse(place, dt) {
        const status = this.clock.statusOf(place.orbit);
        if (status !== place.status) {
            place.status = status;
            for (const pilot of this.server.pilots.values()) this.tellMode(pilot, BR_EVENT.COLLAPSE, { planet: place.planet.id, status });
            if (status === PLANET_STATUS.SWALLOWED) this.fallIn(place);
            this.server.publishState();
        }
        if (status === PLANET_STATUS.SAFE) return;
        if (status === PLANET_STATUS.SWALLOWED) this.dragStation(place);
        if (!place.zone.active) return;

        // The black hole's pull is the same for everybody, whoever holds the station: a share of the whole ship every second.
        const share = status === PLANET_STATUS.COLLAPSING ? BATTLE_ROYALE.collapse.collapsingDrain : 1 / BATTLE_ROYALE.collapse.swallowedSeconds;
        const { world } = place.zone;
        // How hard it pulls: as every device shows it (planetFall.js), so a pilot's own device flies their ship as this one does.
        const { strain } = fallMoment(this.clock.time, this.clock.timetableOf(place.orbit), BATTLE_ROYALE.collapse.show, scratchFall);
        if (status === PLANET_STATUS.SWALLOWED) this.dragFleets(place, dt);
        for (const ship of world.ships) {
            ship.tidePull = 0;
            if (!ship.alive || ship.arriving || isScenery(ship) || this.gravityShieldHolds(ship)) continue;
            // A pilot's ship is not dragged: its helm fails and it tumbles, the more the less hull it has left. A great
            // hull the computer flies has no helm left at all: it turns over, out of control (core/systems/tidalStress.js).
            ship.tidePull = strain;
            drainShip(world, ship, share * (ship.maxHull + ship.maxShield) * dt);
        }
        // The station holds still while ships can dock at it - until its planet is swallowed. Then the pull has it too.
        if (status === PLANET_STATUS.SWALLOWED && !place.stationFell) place.station.ship.tidePull = strain;
    }

    /**
     * A swallowed planet's station is dragged towards the black hole, faster and faster, and
     * after a while breaks up (BATTLE_ROYALE.collapse.show). Where it is depends on the clock
     * alone, so it is the same whether or not anybody was there to see it go.
     */
    dragStation(place) {
        if (place.stationFell) return;
        const { drag, stationBreaks } = BATTLE_ROYALE.collapse.show;
        const hull = place.station.ship;
        const gone = this.clock.secondsSinceSwallowed(place.orbit);
        if (gone < stationBreaks) {
            hull.position.copy(place.stationHome).addScaledVector(place.hole, 0.5 * drag.station * gone * gone);
            return;
        }
        place.stationFell = true;
        const { world } = place.zone;
        // Its wreck keeps falling the way it was going.
        hull.velocity.copy(place.hole).multiplyScalar(drag.station * stationBreaks);
        if (place.zone.active) destroyShip(world, hull, null, { shown: true });
        else world.removeShip(hull);
    }

    /**
     * Every computer-flown ship at a swallowed planet is dragged towards the black hole,
     * whatever its engines do, until the pull has drained it (it never takes long). Pilots'
     * ships are not moved: they fly as they did - what the hole does to them is the drain, and the picture.
     */
    dragFleets(place, dt) {
        const { drag, fills } = BATTLE_ROYALE.collapse.show;
        const gone = Math.min(fills, this.clock.secondsSinceSwallowed(place.orbit));
        for (const ship of place.zone.world.ships) {
            if (!ship.alive || ship.arriving || ship.isPlayer || ship.parent || isScenery(ship)) continue;
            ship.position.addScaledVector(place.hole, dragOf(ship, drag) * gone * dt);
        }
    }

    /** The pilots at a planet whose gravity shields are on, as player ids: on their ships none of the black hole's pull shows. */
    shieldedAt(place) {
        if (!place || place.status === PLANET_STATUS.SAFE) return [];
        const { time } = this.server;
        return [...this.contestants.values()]
            .filter((contestant) => contestant.alive && time < contestant.gravityShieldUntil && this.placeOf(contestant) === place)
            .map((contestant) => contestant.pilot.id);
    }

    /**
     * A planet has been swallowed: its station goes with it. Nobody holds it any more, whoever is
     * docked there is let go, and nobody comes back or is brought back there again.
     */
    fallIn(place) {
        for (const contestant of this.contestants.values()) {
            if (contestant.dock?.place === place) this.undock(contestant, DOCK_END.SWALLOWED);
        }
        place.owner = null;
        // Nobody is there to watch a deserted planet's ships die: they are simply gone.
        if (!place.zone.active) this.sweep(place);
    }

    /**
     * True while a pilot's gravity shield keeps the pull off their ship. One they carry comes on
     * here, the moment the pull would first have hurt.
     */
    gravityShieldHolds(ship) {
        const contestant = ship.isPlayer ? this.contestants.get(ship.pilotId) : null;
        if (!contestant || contestant.pilot.ship !== ship) return false;
        const { time } = this.server;
        if (time < contestant.gravityShieldUntil) return true;
        if (!contestant.inventory.use(EQUIPMENT.GRAVITY_SHIELD)) return false;
        contestant.gravityShieldUntil = time + BATTLE_ROYALE.equipment.gravityShieldSeconds;
        this.tellMode(contestant.pilot, BR_EVENT.EQUIPMENT_USED, { item: EQUIPMENT.GRAVITY_SHIELD });
        this.server.publishState();
        return true;
    }

    sweep(place) {
        const { world } = place.zone;
        for (const ship of [...world.ships]) {
            if (ship.alive && !isScenery(ship)) world.removeShip(ship);
        }
    }

    /**
     * True when a ship that came out at `place` now could not get away before the planet is
     * swallowed: a new ship's drive must charge (the short charge of a ship that has come back),
     * then spool, before it can jump. Nobody comes back at such a station, nor is brought back
     * there by taking it.
     */
    strands(place) {
        const left = this.clock.secondsToSwallowed(place.orbit);
        return left !== null && left <= this.respawnJumpCooldown + BATTLE_ROYALE.jump.spool;
    }

    // ---- The system's events: solar flares, supply pods and meteor showers (events.js) ----------

    /** Tells every pilot still in the match, wherever they are. */
    tellAll(name, data) {
        for (const contestant of this.contestants.values()) {
            if (!contestant.pilot.gone) this.tellMode(contestant.pilot, name, data);
        }
    }

    /**
     * Moves the events' timetable on, tells everybody of each turn of it, and does what the
     * event that is on does: a flare is on every place at once (World `flare`: slow shields,
     * short sight - for every ship there, whoever flies it), a pod is taken by the first pilot to
     * reach it, a meteor shower is in the sky of its planet (World `meteors`: what its rocks break
     * on is the world's to work out, core/systems/meteors.js).
     */
    updateEvents() {
        const { events } = this;
        const time = this.clock.time;
        const news = events.update(time, (rng) => this.chooseDropSite(rng), (rng) => this.chooseMeteorSite(rng));
        for (const { name, data } of news) this.tellAll(name, data);
        const { shieldRegen, sensorRange } = BATTLE_ROYALE.events.flare;
        for (const place of this.places.values()) {
            const { flare } = place.zone.world;
            flare.shieldRegen = events.flareOn ? shieldRegen : 1;
            flare.sensorRange = events.flareOn ? sensorRange : Infinity;
        }
        const turned = this.updateDrop(time);
        const cutShort = this.updateMeteors(time);
        if (news.length > 0 || turned || cutShort) this.server.publishState();
    }

    /**
     * The stretch of sky a meteor shower would cross right now: `{ planet, at }` - the middle of
     * it, by the planet's station - or null when no planet will stand long enough for one. Of the
     * planets that are safe, and stay so until the last rock is through: one where a person is
     * flying, if there is one - else one where a computer-flown player is, else any - by chance.
     * The stream crosses the station's approach (`at` of the timing, the station's own axes, give
     * or take `scatter`): the lane to the dock, where whoever wants the station has to be.
     */
    chooseMeteorSite(rng) {
        const layout = this.eventTiming.meteors;
        const open = [...this.places.values()].filter((place) => {
            if (place.status !== PLANET_STATUS.SAFE || !place.station.ship.alive) return false;
            const wait = this.clock.secondsToChange(place.orbit);
            return wait === null || wait > layout.warning + layout.seconds + layout.safeFor;
        });
        if (open.length === 0) return null;
        const flying = [...this.contestants.values()].filter((contestant) => contestant.alive && !contestant.pilot.gone);
        const flownBy = (pilots) => open.filter((place) => pilots.some((contestant) => this.placeOf(contestant) === place));
        const people = flownBy(flying.filter((contestant) => !contestant.pilot.bot));
        const anybody = flownBy(flying);
        const choice = people.length > 0 ? people : anybody.length > 0 ? anybody : open;
        const place = choice[Math.floor(rng() * choice.length)];
        const local = layout.at.map((value, axis) => value + (rng() * 2 - 1) * layout.scatter[axis]);
        // (Whole metres: every device builds the shower from these very numbers.)
        return { planet: place.planet.id, at: place.station.toWorld(local, new Vector3()).toArray().map(Math.round) };
    }

    /**
     * Keeps every place's sky as the timetable has it: the shower is over its planet from the
     * alarm until its last rock is through (World `beginMeteors` - every device there is told,
     * and builds the same rocks), and nowhere else. A place nobody is at stands still while the
     * timetable runs on, so its shower is set to the timetable's time when somebody comes. A
     * planet that starts to fall in has worse coming than rocks: the shower ends there and then.
     * @returns {boolean} whether the shower was cut short
     */
    updateMeteors(time) {
        const { events } = this;
        let cutShort = false;
        if (events.meteors && this.places.get(events.meteors.planet).status !== PLANET_STATUS.SAFE) {
            const over = events.endMeteors(time);
            this.tellAll(over.name, over.data);
            cutShort = true;
        }
        const { meteors } = events;
        for (const place of this.places.values()) {
            const { world } = place.zone;
            if (!meteors || meteors.planet !== place.planet.id) {
                world.showMeteors(null);
                continue;
            }
            const age = time - meteors.alarmAt;
            if (!world.meteors) {
                world.beginMeteors(meteors.seed, meteors.at, age, this.meteorsGone ?? []);
                this.meteorsGone = null;
            } else if (place.zone.active && Math.abs(world.time - age - world.meteors.startTime) > METEOR_CLOCK_SLACK) {
                world.meteors.startTime = world.time - age;
                world.showMeteors(world.meteors);
            }
        }
        return cutShort;
    }

    /**
     * Where a supply pod would drop right now: `{ planet, at }`, or null when no planet will
     * stand long enough for one. Of the planets that are safe - and stay so a while after the
     * pod lands - the one that is as far, in jumps, for one side's pilots in the air as for
     * another's (events.js fairestOrbits; chance among equals), at a spot high over the far
     * end of its station's approach lane (dropPoint).
     */
    chooseDropSite(rng) {
        const layout = BATTLE_ROYALE.events.drop;
        const open = [...this.places.values()].filter((place) => {
            if (place.status !== PLANET_STATUS.SAFE) return false;
            const wait = this.clock.secondsToChange(place.orbit);
            return wait === null || wait > layout.warning + layout.safeFor;
        });
        if (open.length === 0) return null;
        const sides = PLAYER_FACTIONS.map((faction) => [...this.contestants.values()]
            .filter((contestant) => contestant.faction === faction && contestant.alive && !contestant.pilot.gone && this.placeOf(contestant))
            .map((contestant) => this.placeOf(contestant).orbit));
        const fair = fairestOrbits(open.map((place) => place.orbit), sides);
        const orbit = fair[Math.floor(rng() * fair.length)];
        const place = open.find((candidate) => candidate.orbit === orbit);
        return { planet: place.planet.id, at: dropPoint(place.station, layout, rng, place.zone.world.obstacles).toArray() };
    }

    /**
     * The supply pod at a planet, if one is there - or will be within `ahead` seconds:
     * `{ planet, item, at, landsAt, landed }` (events.js), else null.
     */
    dropAt(place, ahead = 0) {
        const { drop } = this.events;
        return drop && place && drop.planet === place.planet.id && drop.landsAt - this.clock.time <= ahead ? drop : null;
    }

    /**
     * A pod that has dropped: gone with its planet if that is swallowed, else taken by the
     * pilot nearest to it of those within reach.
     * @returns {boolean} whether anything came of it
     */
    updateDrop(time) {
        const drop = this.events.landedDrop;
        if (!drop) return false;
        const place = this.places.get(drop.planet);
        if (place.status === PLANET_STATUS.SWALLOWED) {
            const lost = this.events.endDrop(time, DROP_END.SWALLOWED);
            this.tellAll(lost.name, lost.data);
            return true;
        }
        const { range } = BATTLE_ROYALE.events.drop;
        const point = scratchOffset.fromArray(drop.at);
        let taker = null;
        let nearest = range;
        for (const contestant of this.contestants.values()) {
            const ship = contestant.pilot.ship;
            if (!contestant.alive || contestant.pilot.gone || !ship?.alive || ship.arriving || contestant.pilot.zone !== place.zone) continue;
            const distance = ship.distanceToPoint(point, range);
            if (distance <= nearest) {
                nearest = distance;
                taker = contestant;
            }
        }
        if (!taker) return false;
        this.takeDrop(taker, drop, time);
        return true;
    }

    /**
     * A pilot has the pod: the piece in it goes straight into what they carry - or, if they can
     * carry no more of that piece, they choose one instead - with points for getting there
     * first. Everybody hears who got it.
     */
    takeDrop(taker, drop, time) {
        this.events.endDrop(time, null);
        const picked = !taker.inventory.give(drop.item);
        if (picked) taker.inventory.grant(1);
        this.armEmergencyShield(taker);
        const { score } = BATTLE_ROYALE.events.drop;
        taker.score += score;
        taker.pilot.tell(WORLD_EVENT.SCORE, score, DROP_SCORE_CLASS, taker.score);
        for (const contestant of this.contestants.values()) {
            if (contestant.pilot.gone) continue;
            this.tellMode(contestant.pilot, BR_EVENT.DROP_TAKEN, {
                planet: drop.planet, item: drop.item, faction: taker.faction, name: taker.pilot.name, you: contestant === taker, picked,
            });
        }
    }

    // ---- Jumping between planets -------------------------------------------------------------

    /** Why a contestant cannot jump to `to` right now (JUMP_REFUSAL), or null if they can. */
    jumpRefusal(contestant, to) {
        const here = this.placeOf(contestant);
        if (!contestant.alive || !contestant.pilot.ship?.alive || !here) return JUMP_REFUSAL.NO_SHIP;
        if (contestant.jump) return JUMP_REFUSAL.SPOOLING;
        const orbits = this.map.distance(here.planet.id, to);
        if (orbits < 1 || orbits > this.jumpReach(contestant)) return JUMP_REFUSAL.NOT_ADJACENT;
        // The charge holds the drive, not an overdrive chip: with one aboard the pilot may go at once.
        if (this.server.time < contestant.jumpReadyAt && !contestant.inventory.has(EQUIPMENT.OVERDRIVE)) return JUMP_REFUSAL.CHARGING;
        if (this.isTrapped(contestant, here)) return JUMP_REFUSAL.TRAPPED;
        return null;
    }

    /**
     * True when a jump to `to` would be an overdrive jump, burning the chip: one across more than
     * the next orbit, or any jump while the drive is still charging.
     */
    isOverdriveJump(contestant, to) {
        return this.map.distance(this.placeOf(contestant).planet.id, to) > 1 || this.server.time < contestant.jumpReadyAt;
    }

    /**
     * True when the black hole holds a contestant's drive at `here`: a swallowed planet lets
     * nothing go, whoever held its station - unless the pilot's gravity shield is on, holding
     * the pull off while it lasts.
     */
    isTrapped(contestant, here) {
        return Boolean(here) && here.status === PLANET_STATUS.SWALLOWED && this.server.time >= contestant.gravityShieldUntil;
    }

    /**
     * Orbits a contestant's next jump can cross: one, or more with an overdrive chip aboard (which
     * also lets them jump while the drive is still charging).
     */
    jumpReach(contestant) {
        return contestant.inventory.has(EQUIPMENT.OVERDRIVE) ? BATTLE_ROYALE.equipment.overdriveReach : 1;
    }

    requestJump(contestant, to) {
        const refusal = typeof to === 'string' ? this.jumpRefusal(contestant, to) : JUMP_REFUSAL.NOT_ADJACENT;
        if (refusal) {
            this.tellMode(contestant.pilot, BR_EVENT.JUMP_REFUSED, { reason: refusal });
            return;
        }
        // Leaving is letting go of the station.
        this.undock(contestant, DOCK_END.RELEASED);
        // Only a jump further than the next orbit, or one before the drive has charged, burns the overdrive chip.
        const overdrive = this.isOverdriveJump(contestant, to);
        contestant.jump = { to, left: BATTLE_ROYALE.jump.spool, overdrive };
        this.showJump(contestant);
        this.tellMode(contestant.pilot, BR_EVENT.JUMP_SPOOL, { to, seconds: BATTLE_ROYALE.jump.spool });
        this.server.publishState();
    }

    /**
     * What everybody at the place sees of a jump being spooled up: the ship's drive gathering
     * light (`Ship.jumping`, told with its position), hotter when it is an overdrive chip's.
     */
    showJump(contestant) {
        const { jump, pilot } = contestant;
        const ship = pilot.ship;
        if (!jump || !ship?.alive || ship.jumping) return;
        ship.jumping = true;
        ship.jumpBoosted = jump.overdrive;
        if (jump.overdrive) pilot.zone.world.events.emit(GAME_EVENTS.SHIP_EFFECT, { ship, effect: SHIP_EFFECT.JUMP_BOOST });
    }

    updateJump(contestant, dt) {
        const { jump, pilot } = contestant;
        if (!jump) return;
        // Shot down while spooling up: the jump dies with the ship.
        if (!pilot.ship?.alive) {
            contestant.jump = null;
            return;
        }
        // (A match taken over from another device: the jump was under way, and is shown again.)
        this.showJump(contestant);
        jump.left -= dt;
        if (jump.left > 0) return;

        const ship = pilot.ship;
        const carried = {
            hullFraction: ship.hullFraction,
            shieldFraction: ship.shieldFraction,
            energy: ship.energy,
            boost: ship.boost,
            powerMode: ship.powerMode,
            throttle: ship.throttle,
            weapons: ship.weapons.map((weapon) => ({ ammo: weapon.ammo, reloadTimer: weapon.reloadTimer })),
            // A jump does not recharge the ship's ability, and ends one that was running.
            abilityCooldown: ship.ability ? (ship.ability.active > 0 ? ship.ability.def.cooldown : ship.ability.cooldown) : 0,
            shieldDown: ship.shieldDown,
            // Nor does it mend a hull or uncover a hidden ship: how long since it was hurt, and how long it stays hidden, go with it.
            unhurtFor: this.unhurtFor(contestant),
            stealth: ship.stealth,
        };
        // Seen by everybody there: the hull leaps away along its nose.
        pilot.zone.world.removeShip(ship, { flash: true, leap: true });
        contestant.jump = null;
        // An overdrive jump is the chip's, not the drive's: the drive's charge is left as it was,
        // ready or still charging. An ordinary jump spends it, and the minute starts again.
        if (jump.overdrive && contestant.inventory.use(EQUIPMENT.OVERDRIVE)) {
            this.tellMode(pilot, BR_EVENT.EQUIPMENT_USED, { item: EQUIPMENT.OVERDRIVE });
        } else {
            contestant.jumpReadyAt = this.server.time + this.jumpCooldownOf(contestant.faction);
        }

        const arrived = this.launch(contestant, this.places.get(jump.to), { hullFraction: carried.hullFraction });
        arrived.shield = arrived.maxShield * carried.shieldFraction;
        arrived.energy = carried.energy;
        arrived.boost = carried.boost;
        arrived.powerMode = carried.powerMode;
        arrived.throttle = carried.throttle;
        arrived.weapons.forEach((weapon, index) => Object.assign(weapon, carried.weapons[index]));
        if (arrived.ability) arrived.ability.cooldown = carried.abilityCooldown;
        arrived.shieldDown = carried.shieldDown;
        arrived.lastDamagedAt = pilot.zone.world.time - carried.unhurtFor;
        contestant.seenDamageAt = arrived.lastDamagedAt;
        contestant.seenPowerMode = arrived.powerMode;
        // (Still hidden, it arrives hidden: nobody is told of a coating coming on that was on already.)
        arrived.stealth = carried.stealth;
        arrived.cloaked = arrived.stealth > 0;
        this.tellMode(pilot, BR_EVENT.JUMPED, { to: jump.to });
        this.server.publishState();
    }

    // ---- Taking planets ----------------------------------------------------------------------

    /** Living contestants of a side that are at a planet. */
    membersAt(place, faction) {
        return [...this.contestants.values()].filter((contestant) => contestant.alive && !contestant.pilot.gone
            && contestant.faction === faction && contestant.pilot.zone === place.zone && contestant.pilot.ship?.alive);
    }

    /** Why a contestant cannot clamp on to the station where they are (DOCK_REFUSAL), or null if they can. */
    dockRefusal(contestant) {
        const here = this.placeOf(contestant);
        const ship = contestant.pilot.ship;
        if (!contestant.alive || !ship?.alive || ship.arriving || !here) return DOCK_REFUSAL.NO_SHIP;
        if (contestant.jump) return DOCK_REFUSAL.JUMPING;
        // The station has gone down with its planet.
        if (here.status === PLANET_STATUS.SWALLOWED) return DOCK_REFUSAL.SWALLOWED;
        if (here.owner === contestant.faction) return DOCK_REFUSAL.HELD;
        if (!here.station.inRange(ship.position)) return DOCK_REFUSAL.TOO_FAR;
        // One ship at a time: whoever clamped on first has the dock until they let go, are shot down, or leave.
        if (this.occupantOf(here)) return DOCK_REFUSAL.OCCUPIED;
        return null;
    }

    /**
     * The contestant whose ship is clamped on to a planet's station, or null while its dock is
     * free. There is never more than one: the host takes requests one after another, so of two
     * pilots who ask in the same moment the first is docked and the second is refused.
     */
    occupantOf(place) {
        for (const contestant of this.contestants.values()) {
            if (contestant.dock?.place === place) return contestant;
        }
        return null;
    }

    /**
     * Seconds a ship of `faction` must stay docked to take a planet's station: longer if another
     * side holds it - and for a pirate's ship shorter either way (BATTLE_ROYALE.pirates).
     */
    dockSeconds(place, faction) {
        const times = dockTimesOf(faction);
        return place.owner ? times.heldSeconds : times.seconds;
    }

    /**
     * Clamps a contestant's ship on to the station. From here until the locks give - or the
     * pilot lets go - the ship neither flies nor fires; it can still be shot.
     */
    requestDock(contestant) {
        if (contestant.dock) return;
        const refusal = this.dockRefusal(contestant);
        if (refusal) {
            this.tellMode(contestant.pilot, BR_EVENT.DOCK_REFUSED, { reason: refusal });
            return;
        }
        const place = this.placeOf(contestant);
        const seconds = this.dockSeconds(place, contestant.faction);
        contestant.dock = { place, left: seconds, seconds };
        contestant.pilot.helmHeld = true;
        // The locks closing on a hull show it, whatever coating it wears.
        endStealth(contestant.pilot.zone.world, contestant.pilot.ship);
        this.tellMode(contestant.pilot, BR_EVENT.DOCKED, { seconds });
        // The side that holds the station hears its alarm wherever its pilots are.
        if (place.owner) this.tellSide(place.owner, BR_EVENT.STATION_ALARM, { planet: place.planet.id, faction: contestant.faction });
        this.server.publishState();
    }

    /** Lets a contestant's ship go from the station. `reason` (DOCK_END) is told to the pilot; null says nothing. */
    undock(contestant, reason = null) {
        if (!contestant.dock) return;
        contestant.dock = null;
        contestant.pilot.helmHeld = false;
        if (reason) this.tellMode(contestant.pilot, BR_EVENT.UNDOCKED, { reason });
        this.server.publishState();
    }

    updateDock(contestant, dt) {
        const { dock, pilot } = contestant;
        if (!dock) return;
        // Shot down at the dock: the locks have nothing left to hold.
        if (!pilot.ship?.alive) {
            this.undock(contestant);
            return;
        }
        dock.place.station.hold(pilot.ship, BATTLE_ROYALE.station.pull, dt);
        dock.left -= dt;
        if (dock.left <= 0) this.capture(dock.place, contestant.faction);
    }

    /** Tells every pilot of a side, wherever they are. */
    tellSide(faction, name, data) {
        for (const contestant of this.contestants.values()) {
            if (contestant.faction === faction && !contestant.pilot.gone) this.tellMode(contestant.pilot, name, data);
        }
    }

    /**
     * A side's ship has stayed docked long enough: the station, and the planet with it, is that
     * side's. Its pilots there are paid (`pay`), and every pilot of the side who is down comes back here.
     */
    capture(place, faction, { pay = true } = {}) {
        const former = place.owner;
        place.owner = faction;
        // The station has changed hands: the clamps let go, and the dock is free for the next ship.
        const occupant = this.occupantOf(place);
        if (occupant) this.undock(occupant);
        place.zone.share(WORLD_EVENT.MODE, BR_EVENT.CAPTURED, { planet: place.planet.id, faction });
        if (former) this.tellSide(former, BR_EVENT.STATION_LOST, { planet: place.planet.id, faction });

        // (`pay` false: a station a pirate battleship took - what that brings is paid to the whole side, by `plunder`.)
        // A station that has been plundered has nothing left to pay with: whoever takes it after that is told so.
        const there = pay ? this.membersAt(place, faction) : [];
        const members = place.plundered ? [] : there;
        if (place.plundered) for (const member of there) this.tellMode(member.pilot, BR_EVENT.REWARD, { points: 0, summons: 0, share: 1, plundered: true });
        const share = this.captureShare(faction);
        for (const member of members) {
            member.score += BATTLE_ROYALE.capture.score * share;
            member.inventory.grant(BATTLE_ROYALE.capture.picks * share);
            this.tellMode(member.pilot, BR_EVENT.PICKS, { picks: member.inventory.picks });
        }
        this.reward(members, share);
        // Only those who were there are paid; the fallen are brought back after it (unless the side is out:
        // a pilot who turned pirate after the pirates were wiped out flies for nobody who can come back) -
        // but not to a planet that will be gone before a new ship could jump away: they wait for a better one.
        const revives = !this.outSides.has(faction) && !this.strands(place);
        for (const contestant of this.contestants.values()) {
            if (!revives || contestant.alive || contestant.pilot.gone || contestant.faction !== faction) continue;
            this.bringBack(contestant, place);
            this.tellMode(contestant.pilot, BR_EVENT.REVIVED, { planet: place.planet.id });
        }
        this.server.publishState();
    }

    /**
     * How many times the usual pay taking a station is worth to a side's pilots right now: once,
     * here. (Conquest pays a side that is behind double for a while: modes/conquest/protection.js.)
     */
    captureShare() {
        return 1;
    }

    /**
     * Refit points and calls for reinforcements for the pilots who took a planet (pirates: more
     * points, no calls - theirs come by the clock: `updateRaidMarks`) - `share` times the usual (`captureShare`).
     */
    reward(members, share = 1) {
        for (const member of members) {
            const pirate = isPirate(member.faction);
            const points = (pirate ? BATTLE_ROYALE.capture.piratePoints : BATTLE_ROYALE.capture.points) * share;
            const summons = (pirate ? 0 : BATTLE_ROYALE.capture.summons) * share;
            member.points += points;
            member.summons += summons;
            this.tellMode(member.pilot, BR_EVENT.REWARD, { points, summons, share });
        }
    }

    // ---- Coming back -------------------------------------------------------------------------

    /** Seconds a pilot who has come back at a station `respawns` times so far must wait after being shot down. */
    respawnWait(respawns) {
        const { wait, waitStep } = BATTLE_ROYALE.respawn;
        return wait + waitStep * respawns;
    }

    /**
     * The planets whose stations a pilot's side holds and nobody is taking from it, and that will
     * stand long enough for a new ship to jump away again - where they may come back - the one
     * they would be sent to first: a planet that is not falling in, then the one with the most of
     * their side flying there, then the outermost (nearest the gate).
     */
    respawnStations(contestant) {
        const stations = [...this.places.values()].filter((place) => place.owner === contestant.faction && !this.beingTaken(place) && !this.strands(place));
        const settled = (place) => (place.status === PLANET_STATUS.SAFE ? 1 : 0);
        const company = new Map(stations.map((place) => [place, this.membersAt(place, contestant.faction).length]));
        return stations.sort((a, b) => settled(b) - settled(a) || company.get(b) - company.get(a) || b.orbit - a.orbit);
    }

    /**
     * True while another side's ship is docked at a held station, taking it. (A side never docks
     * at its own station, so any ship docked at a held one is taking it.)
     */
    beingTaken(place) {
        return Boolean(place.owner) && this.occupantOf(place) !== null;
    }

    /**
     * The planets whose stations a side holds but another side is docked at, taking them: nobody
     * comes back there meanwhile. (Not those about to be swallowed: see `fallingStations`.)
     */
    contestedStations(faction) {
        return [...this.places.values()].filter((place) => place.owner === faction && !this.strands(place) && this.beingTaken(place));
    }

    /** The planets whose stations a side holds but that will be swallowed before a new ship could jump away: nobody comes back there. */
    fallingStations(faction) {
        return [...this.places.values()].filter((place) => place.owner === faction && this.strands(place));
    }

    /**
     * True while a side holds at least one station its pilots could come back to - now, or once
     * nobody is taking it from them. One about to be swallowed is no such station.
     */
    holdsStation(faction) {
        for (const place of this.places.values()) {
            if (place.owner === faction && !this.strands(place)) return true;
        }
        return false;
    }

    /** Why a pilot cannot come back at `place` right now (RESPAWN_REFUSAL), or null if they can. */
    respawnRefusal(contestant, place) {
        if (this.outSides.has(contestant.faction) && !contestant.alive) return RESPAWN_REFUSAL.OUT;
        if (contestant.alive || contestant.pilot.gone || contestant.respawnAt === null) return RESPAWN_REFUSAL.FLYING;
        if (this.server.time < contestant.respawnAt) return RESPAWN_REFUSAL.WAITING;
        if (!place || place.owner !== contestant.faction) return RESPAWN_REFUSAL.NOT_HELD;
        if (this.strands(place)) return RESPAWN_REFUSAL.FALLING;
        if (this.beingTaken(place)) return RESPAWN_REFUSAL.CONTESTED;
        return null;
    }

    /** A player asks to come back at the station of `to` (a planet id from their device: checked). */
    requestRespawn(contestant, to) {
        const place = typeof to === 'string' ? this.places.get(to) : null;
        const refusal = this.respawnRefusal(contestant, place ?? null);
        if (refusal) {
            this.tellMode(contestant.pilot, BR_EVENT.RESPAWN_REFUSED, { reason: refusal });
            return;
        }
        this.respawn(contestant, place);
    }

    /** Launches a pilot whose wait is over from their side's station at `place`; the next wait will be longer. */
    respawn(contestant, place) {
        contestant.respawns += 1;
        this.bringBack(contestant, place);
        this.tellMode(contestant.pilot, BR_EVENT.RESPAWNED, { planet: place.planet.id });
        this.server.publishState();
    }

    /**
     * A new ship for a pilot who is down, out of the departure hangar of the station at `place`,
     * throttle open, the helm theirs. The jump drive starts uncharged, but needs only the short
     * charge of a ship that has come back (BATTLE_ROYALE.respawn.jumpCooldown), not a full minute.
     */
    bringBack(contestant, place) {
        this.launch(contestant, place, { fromStation: true });
        contestant.jumpReadyAt = this.server.time + this.respawnJumpCooldown;
    }

    /**
     * A pilot who is down: once their wait is over and there is a station to come back to, the
     * clock to choose one starts; when it runs out they are sent to the first one offered at that
     * moment. Without one - their side holds none, every one is being taken or about to be swallowed - there is nowhere
     * to go and nothing to count down; the clock starts again when there is.
     */
    updateRespawn(contestant) {
        if (contestant.alive || contestant.pilot.gone || contestant.respawnAt === null) return;
        const { time } = this.server;
        if (time < contestant.respawnAt) return;
        const [first] = this.holdsStation(contestant.faction) ? this.respawnStations(contestant) : [];
        if (!first) {
            if (contestant.chooseUntil !== null) {
                contestant.chooseUntil = null;
                this.server.publishState();
            }
            return;
        }
        if (contestant.chooseUntil === null) {
            contestant.chooseUntil = time + BATTLE_ROYALE.respawn.choose;
            this.server.publishState();
        } else if (time >= contestant.chooseUntil) {
            this.respawn(contestant, first);
        }
    }

    // ---- Watching a comrade fly -------------------------------------------------------------

    /**
     * True when `viewer` (down) may watch `target` fly: a comrade with a ship in the air - or,
     * once the viewer's side is out and there is nobody of theirs left to tell, anybody's.
     */
    mayWatch(viewer, target) {
        return Boolean(target) && target !== viewer && target.alive && !target.pilot.gone && Boolean(target.pilot.ship?.alive) && Boolean(target.pilot.zone)
            && (target.faction === viewer.faction || this.outSides.has(viewer.faction));
    }

    /** The pilots a viewer may watch, in a steady order: their own side's first (as the team is listed), then by name. */
    watchable(viewer) {
        return [...this.contestants.values()].filter((target) => this.mayWatch(viewer, target))
            .sort((a, b) => (a.faction === viewer.faction ? 0 : 1) - (b.faction === viewer.faction ? 0 : 1) || a.pilot.name.localeCompare(b.pilot.name));
    }

    /**
     * A player who is down asks to watch a pilot fly (`id`, from their device: checked), or to
     * stop (null). Watching moves the place they are told about to the watched pilot's - their
     * device is sent that place whole, and then its snapshots like anybody's there - so it is
     * the same live picture, a moment behind, as everybody there has.
     */
    requestWatch(contestant, id) {
        if (contestant.alive || contestant.pilot.gone || contestant.pilot.bot) return;
        if (id === null) {
            if (contestant.watching === null) return;
            contestant.watching = null;
            this.server.publishState();
            return;
        }
        const target = typeof id === 'string' ? this.contestants.get(id) : null;
        if (!this.mayWatch(contestant, target)) return;
        contestant.watching = target.pilot.id;
        this.server.moveToZone(contestant.pilot, target.pilot.zone);
        this.server.publishState();
    }

    /**
     * Keeps a watcher with the pilot they watch: on to the next planet when that pilot jumps,
     * and on to another one they may watch when that pilot is shot down (or to nobody, staying
     * where they are, if there is none).
     */
    updateWatching(contestant) {
        if (contestant.watching === null) return;
        const target = this.contestants.get(contestant.watching);
        if (contestant.alive || contestant.pilot.gone) {
            contestant.watching = null;
            return;
        }
        if (!this.mayWatch(contestant, target)) {
            const [next] = this.watchable(contestant);
            contestant.watching = next ? next.pilot.id : null;
            if (next) this.server.moveToZone(contestant.pilot, next.pilot.zone);
            this.server.publishState();
            return;
        }
        if (target.pilot.zone !== contestant.pilot.zone) this.server.moveToZone(contestant.pilot, target.pilot.zone);
    }

    /** The pilot a player who is down is watching fly (MatchServer sends their device that ship's instruments), or null. */
    watchedPilot(pilot) {
        const viewer = this.contestants.get(pilot.id);
        const target = viewer && !viewer.alive && viewer.watching !== null ? this.contestants.get(viewer.watching) : null;
        return target && this.mayWatch(viewer, target) ? target.pilot : null;
    }

    /**
     * The side a player is on now (a turncoat's is the pirates'), or null: who hears what they say
     * on their side's channel (net/match/chat.js). A pilot who is down, or whose side is out of the
     * match, is still of it: they go on talking with their comrades.
     */
    sideOf(pilot) {
        return this.contestants.get(pilot.id)?.faction ?? null;
    }

    /**
     * Only a pilot in a ship speaks aloud to the others (net/match/voice.js): one who is shot down is
     * cut off, and is heard again once they are back in one. (They still read and write, and still listen.)
     */
    mayTalk(pilot) {
        return Boolean(this.contestants.get(pilot.id)?.alive) && Boolean(pilot.ship?.alive);
    }

    /**
     * Nothing a pilot sends gets out of a planet the black hole has swallowed - no signal, no
     * light, written or spoken - for as long as they fly there, gravity shield or none: the
     * shield keeps the pull off a hull, not off what leaves it. What the others send still
     * falls in to them. (A pilot who is down is in a clone bay somewhere else: they are heard.)
     */
    cutOff(pilot) {
        const contestant = this.contestants.get(pilot.id);
        if (!contestant?.alive || !pilot.ship?.alive) return false;
        return this.placeOf(contestant)?.status === PLANET_STATUS.SWALLOWED;
    }

    // ---- What players ask for ----------------------------------------------------------------

    /** `data` comes straight from a player's device: every field is checked before it is used. */
    onRequest(pilot, name, data) {
        const contestant = this.contestants.get(pilot.id);
        if (!contestant || this.result) return;
        // Equipment can be chosen at any time - before the ships are even in the system.
        if (name === BR_REQUEST.PICK) {
            this.pickEquipment(contestant, data.item);
            return;
        }
        if (this.introLeft > 0) {
            // Nothing else can be asked for while the story is told - but not to be told it.
            if (name === BR_REQUEST.SKIP_INTRO) this.skipIntro(pilot);
            return;
        }
        switch (name) {
            case BR_REQUEST.JUMP: this.requestJump(contestant, data.to); break;
            case BR_REQUEST.REFIT: this.spendPoints(contestant, data.added); break;
            case BR_REQUEST.SUMMON: this.summon(contestant); break;
            case BR_REQUEST.SUMMON_VOTE: this.voteOnRaid(contestant, data.agree === true); break;
            case BR_REQUEST.RESPAWN: this.requestRespawn(contestant, data.at); break;
            case BR_REQUEST.WATCH: this.requestWatch(contestant, data.id); break;
            case BR_REQUEST.DOCK: this.requestDock(contestant); break;
            case BR_REQUEST.UNDOCK: this.undock(contestant, DOCK_END.RELEASED); break;
            case BR_REQUEST.BEACON: this.launchBeacon(contestant, data.to); break;
            default:
        }
    }

    // ---- Equipment ---------------------------------------------------------------------------

    /** Spends one of a contestant's choices on a piece of equipment. */
    pickEquipment(contestant, item) {
        if (!this.equipmentOffered.includes(item) || !contestant.inventory.pick(item)) return;
        this.armEmergencyShield(contestant);
        this.server.publishState();
    }

    /**
     * Sends a beacon to a planet next to the one the contestant is at. From then on their side
     * - the pirates are one too - is shown what stands there and who holds it.
     */
    launchBeacon(contestant, to) {
        const here = this.placeOf(contestant);
        if (!contestant.alive || !contestant.pilot.ship?.alive || !here) return;
        if (typeof to !== 'string' || !this.map.areNeighbours(here.planet.id, to)) return;
        const target = this.places.get(to);
        // Nothing is spent on a planet that is watched already.
        if (target.scouts.has(contestant.faction) || !contestant.inventory.use(EQUIPMENT.BEACON)) return;
        target.scouts.add(contestant.faction);
        // Everybody at the place sees the probe leave the ship.
        contestant.pilot.zone.world.events.emit(GAME_EVENTS.SHIP_EFFECT, { ship: contestant.pilot.ship, effect: SHIP_EFFECT.BEACON });
        this.tellMode(contestant.pilot, BR_EVENT.BEACON_SET, { planet: to });
        this.server.publishState();
    }

    /**
     * The emergency shield is a floor under the hull: while a pilot carries one, or one is
     * on, no hit takes their ship below a sliver.
     */
    armEmergencyShield(contestant) {
        const ship = contestant.pilot.ship;
        if (!ship?.alive) return;
        const armed = this.server.time < contestant.emergencyShieldUntil || contestant.inventory.has(EQUIPMENT.EMERGENCY_SHIELD);
        ship.minHull = armed ? ship.maxHull * BATTLE_ROYALE.equipment.emergencyHull : 0;
    }

    /**
     * A hit that has just put the hull on that floor would have killed: the shield a pilot
     * carries comes on. While it is on the hull holds, and nothing mends.
     */
    updateEmergencyShield(contestant) {
        const { pilot } = contestant;
        const ship = pilot.ship;
        if (!ship?.alive) return;
        const { time } = this.server;
        const hurt = ship.lastDamagedAt !== contestant.seenDamageAt;
        contestant.seenDamageAt = ship.lastDamagedAt;
        if (time >= contestant.emergencyShieldUntil && ship.minHull > 0 && ship.hull <= ship.minHull && hurt
            && contestant.inventory.use(EQUIPMENT.EMERGENCY_SHIELD)) {
            contestant.emergencyShieldUntil = time + BATTLE_ROYALE.equipment.emergencyShieldSeconds;
            this.tellMode(pilot, BR_EVENT.EQUIPMENT_USED, { item: EQUIPMENT.EMERGENCY_SHIELD });
            this.server.publishState();
        }
        if (time < contestant.emergencyShieldUntil) ship.shieldCooldown = Math.max(ship.shieldCooldown, 1);
        // What everybody at the place is told and sees: this hull is being held.
        ship.lastStand = time < contestant.emergencyShieldUntil;
        this.armEmergencyShield(contestant);
    }

    /** Seconds since a contestant's ship was last hurt, by anything (Infinity: never, or they have no ship). */
    unhurtFor(contestant) {
        const { pilot } = contestant;
        return pilot.ship?.alive ? pilot.zone.world.time - pilot.ship.lastDamagedAt : Infinity;
    }

    /**
     * Seconds until a contestant's memory metal starts on their hull: 0 while it is mending,
     * null when there is nothing for it to do - they carry none, they have no ship, or its hull
     * is whole. It waits for the ship to have gone unhurt long enough, and for an emergency
     * shield to be off (while one is on nothing mends).
     */
    memoryMetalWait(contestant) {
        const ship = contestant.pilot.ship;
        if (!ship?.alive || ship.hull >= ship.maxHull || !contestant.inventory.has(EQUIPMENT.MEMORY_METAL)) return null;
        const calm = BATTLE_ROYALE.equipment.memoryMetalDelay - this.unhurtFor(contestant);
        return Math.max(0, calm, contestant.emergencyShieldUntil - this.server.time);
    }

    /**
     * Memory metal: the hull of a ship that has been left alone for a while goes back to its
     * shape, a little every second, for as long as nothing hurts it again. Everybody there
     * sees it at work (GAME_EVENTS.MENDING: a flicker round the hull as it starts, and every
     * little while after).
     */
    updateMemoryMetal(contestant, dt) {
        const { pilot } = contestant;
        if (this.memoryMetalWait(contestant) !== 0) {
            contestant.mendFlickerIn = null;
            return;
        }
        const ship = pilot.ship;
        repairShip(ship, 0, ship.maxHull * BATTLE_ROYALE.equipment.memoryMetalRepair * dt);
        const first = contestant.mendFlickerIn === null;
        contestant.mendFlickerIn = first ? 0 : contestant.mendFlickerIn - dt;
        if (contestant.mendFlickerIn > 0) return;
        contestant.mendFlickerIn = BATTLE_ROYALE.equipment.memoryMetalFlicker;
        pilot.zone.world.events.emit(GAME_EVENTS.MENDING, { ship, first });
        // (The pilot's HUD says "mending" from this moment, not from the next regular update.)
        if (first) this.server.publishState();
    }

    /**
     * The nano coating: the moment a pilot who carries one puts their power to defence, it
     * comes on and the ship is hidden (core/systems/stealth.js) - until its time is up, or the
     * ship fires, runs into something or clamps on to a station. Being in defence already is
     * not switching to it, nor is arriving from a jump in it; and none is spent on a ship that
     * is hidden already, or held in a dock.
     */
    updateNanoCoating(contestant) {
        const { pilot } = contestant;
        const ship = pilot.ship;
        if (!ship?.alive) return;
        const switched = ship.powerMode === BATTLE_ROYALE.equipment.nanoCoatingMode && contestant.seenPowerMode !== ship.powerMode;
        contestant.seenPowerMode = ship.powerMode;
        if (!switched || ship.arriving || ship.stealth > 0 || contestant.dock || !contestant.inventory.use(EQUIPMENT.NANO_COATING)) return;
        startStealth(pilot.zone.world, ship, BATTLE_ROYALE.equipment.nanoCoatingSeconds);
        this.tellMode(pilot, BR_EVENT.EQUIPMENT_USED, { item: EQUIPMENT.NANO_COATING });
        this.server.publishState();
    }

    /** Spends refit points on the ship's ratings: never more than the pilot has, never past a rating's cap. */
    spendPoints(contestant, added) {
        const { pilot } = contestant;
        if (!contestant.alive || contestant.points <= 0) return;
        const wanted = cleanUpgrades(added);
        const allowed = {};
        let budget = contestant.points;
        for (const rating of RATING_ORDER) {
            const take = Math.min(wanted[rating] ?? 0, budget);
            if (take > 0) allowed[rating] = take;
            budget -= take;
        }
        const merged = mergeUpgrades(pilot.classId, pilot.upgrades, allowed);
        const spent = sumLevels(merged) - sumLevels(pilot.upgrades);
        if (spent <= 0) return;
        contestant.points -= spent;
        this.server.refitPilot(pilot, merged);
        this.server.publishState();
    }

    /**
     * A pilot calls for reinforcements: a flight of their side's fighters, in front of them - or,
     * for a pirate, a raiding party, which is the whole side's to call (`proposeRaid`).
     */
    summon(contestant) {
        const { pilot } = contestant;
        if (isPirate(contestant.faction)) {
            this.proposeRaid(contestant);
            return;
        }
        const classId = BATTLE_ROYALE.summon.ships[contestant.faction];
        if (contestant.summons <= 0 || !pilot.ship?.alive || !classId) return;
        contestant.summons -= 1;
        this.musterSquad(contestant, classId, BATTLE_ROYALE.summon, BATTLE_ROYALE.strategy.summonCommit);
        this.server.publishState();
    }

    /**
     * Brings a squad of `classId` out of warp in front of a pilot's ship, where its pilot sees them
     * come (`layout`: how many and where, garrisons.js reinforcementSpots). They stay with the
     * fight they were called into for `commit` seconds; after that they go where the side needs them.
     */
    musterSquad(contestant, classId, layout, commit) {
        const { pilot } = contestant;
        this.squadSerial += 1;
        const id = this.squadSerial;
        const ships = callReinforcements(pilot.zone, pilot.ship, classId, layout, [squadTag(id)]);
        const { time } = this.server;
        const squad = new Squad({
            id, faction: contestant.faction, ships, place: this.placeOf(contestant),
            readyAt: time + this.jumpCooldown, committedUntil: time + commit,
        });
        this.squads.push(squad);
        return squad;
    }

    // ---- The pirates' raids (raids.js) and their spoils ----------------------------------------

    /** How many of the moments at which the pirates are given a call have passed by now (a room's pace scales them). */
    raidMarksPassed() {
        const elapsed = this.clock.time;
        return BATTLE_ROYALE.raid.marks.filter((mark) => elapsed >= mark * this.pace.timeScale).length;
    }

    /** The pilots who fly as pirates and are still in the match - in the air or waiting to come back: who shares the side's calls, and votes on them. */
    pirateCrew() {
        return [...this.contestants.values()].filter((contestant) => isPirate(contestant.faction) && !contestant.pilot.gone);
    }

    /**
     * The clock hands the pirates their calls for reinforcements: one for the side at each of the
     * moments (BATTLE_ROYALE.raid.marks), shared by its pilots - unless the side is out, or has
     * nobody left in the match. A call not used is kept.
     */
    updateRaidMarks() {
        const passed = this.raidMarksPassed();
        if (passed <= this.raidMarks) return;
        const added = passed - this.raidMarks;
        this.raidMarks = passed;
        const crew = this.pirateCrew();
        if (crew.length === 0 || this.outSides.has(FACTION.PIRATE)) return;
        this.raidCalls += added;
        for (const contestant of crew) {
            this.tellMode(contestant.pilot, BR_EVENT.SUMMONS, { added, summons: this.raidCalls, fighters: BATTLE_ROYALE.raid.fighters.count });
        }
        this.server.publishState();
    }

    /**
     * A pirate asks for the side's reinforcements where they are. The call is everybody's, so it is
     * put to the vote: every pirate pilot in the match must agree (BATTLE_ROYALE.raid.vote) - the
     * one who asks has, and the computer-flown ones do at once. While a vote is on, asking is
     * saying yes to it. With nobody else to ask, the call is made there and then.
     */
    proposeRaid(contestant) {
        const { pilot } = contestant;
        if (this.raidVote) {
            this.voteOnRaid(contestant, true);
            return;
        }
        if (!contestant.alive || !pilot.ship?.alive || pilot.ship.arriving) return;
        const { time } = this.server;
        const refusal = this.raidCalls <= 0 ? SUMMON_REFUSAL.NONE : time < this.raidVoteReadyAt ? SUMMON_REFUSAL.VOTED : this.raidRefusal(contestant);
        if (refusal) {
            this.tellMode(pilot, BR_EVENT.SUMMON_REFUSED, { reason: refusal });
            return;
        }
        const place = this.placeOf(contestant);
        this.raidVote = { by: pilot.id, place, endsAt: time + BATTLE_ROYALE.raid.vote.seconds, agreed: new Set([pilot.id]) };
        if (this.settleRaidVote()) return;
        for (const other of this.pirateCrew()) {
            this.tellMode(other.pilot, BR_EVENT.RAID_VOTE, { name: pilot.name, planet: place.planet.id, seconds: BATTLE_ROYALE.raid.vote.seconds, you: other === contestant });
        }
        this.server.publishState();
    }

    /** A pirate answers the vote that is on: yes, or no - and one no is the end of it. */
    voteOnRaid(contestant, agree) {
        const vote = this.raidVote;
        if (!vote || !isPirate(contestant.faction) || contestant.pilot.gone) return;
        if (!agree) {
            // (Whoever put it cannot take it back by voting against it: they let it run out.)
            if (contestant.pilot.id !== vote.by) this.endRaidVote(RAID_VOTE_RESULT.REFUSED, contestant.pilot.name);
            return;
        }
        if (vote.agreed.has(contestant.pilot.id)) return;
        vote.agreed.add(contestant.pilot.id);
        if (!this.settleRaidVote()) this.server.publishState();
    }

    /**
     * Makes the call if everybody has agreed by now (the computer-flown pirates always have):
     * where it was asked for, by the pilot who asked - who must still be flying there, and the
     * place still be one a battleship can come to. True when the vote is over, either way.
     */
    settleRaidVote() {
        const vote = this.raidVote;
        if (!vote) return true;
        const crew = this.pirateCrew();
        if (!crew.every((contestant) => contestant.pilot.bot || vote.agreed.has(contestant.pilot.id))) return false;
        const caller = this.contestants.get(vote.by);
        const there = Boolean(caller) && isPirate(caller.faction) && caller.alive && Boolean(caller.pilot.ship?.alive) && !caller.pilot.ship.arriving
            && this.placeOf(caller) === vote.place && this.raidCalls > 0 && this.raidRefusal(caller) === null;
        if (!there) {
            this.endRaidVote(RAID_VOTE_RESULT.VOID);
            return true;
        }
        this.endRaidVote(RAID_VOTE_RESULT.PASSED);
        this.callRaid(caller);
        return true;
    }

    /** The vote is over: every pirate is told how it went. One that was lost keeps the next from being put for a while. */
    endRaidVote(result, name = null) {
        if (!this.raidVote) return;
        this.raidVote = null;
        if (result !== RAID_VOTE_RESULT.PASSED) this.raidVoteReadyAt = this.server.time + BATTLE_ROYALE.raid.vote.cooldown;
        for (const contestant of this.pirateCrew()) this.tellMode(contestant.pilot, BR_EVENT.RAID_VOTE_ENDED, { result, name });
        this.server.publishState();
    }

    /** A vote that is on: over when its time is up, or when whoever put it is no longer a pirate in the match; made good the moment the last no-sayer is gone. */
    updateRaidVote() {
        const vote = this.raidVote;
        if (!vote) return;
        const caller = this.contestants.get(vote.by);
        if (!caller || caller.pilot.gone || !isPirate(caller.faction)) this.endRaidVote(RAID_VOTE_RESULT.VOID);
        else if (this.server.time >= vote.endsAt) this.endRaidVote(RAID_VOTE_RESULT.TIMEOUT);
        else this.settleRaidVote();
    }

    /** The vote as a pirate's HUD shows it: who put it and where, the seconds left, how many have agreed of how many, and whether this pilot has. Null while there is none, or for anybody else. */
    describeRaidVote(you) {
        const vote = this.raidVote;
        if (!vote || !isPirate(you.faction)) return null;
        const crew = this.pirateCrew();
        return {
            by: this.contestants.get(vote.by)?.pilot.name ?? '',
            planet: vote.place.planet.id,
            left: Math.max(0, Math.ceil(vote.endsAt - this.server.time)),
            agreed: crew.filter((contestant) => contestant.pilot.bot || vote.agreed.has(contestant.pilot.id)).length,
            voters: crew.length,
            you: vote.agreed.has(you.pilot.id),
        };
    }

    /** The raid whose battleship is at a planet (there is one at a time), or null. */
    raidAt(place) {
        return this.raids.find((raid) => raid.place === place && raid.alive) ?? null;
    }

    /** The raid a ship is the battleship of, or null. */
    raidOf(ship) {
        const id = raidIdOf(ship);
        return id === null ? null : this.raids.find((raid) => raid.id === id) ?? null;
    }

    /** Why a pirate's call would not be answered where they are (SUMMON_REFUSAL), or null if it would. */
    raidRefusal(contestant) {
        const here = this.placeOf(contestant);
        if (!here || here.status === PLANET_STATUS.SWALLOWED || !here.station.ship.alive) return SUMMON_REFUSAL.NO_STATION;
        const wait = this.clock.secondsToChange(here.orbit);
        if (here.status !== PLANET_STATUS.SAFE || (wait !== null && wait < BATTLE_ROYALE.raid.safeFor)) return SUMMON_REFUSAL.FALLING;
        // The pirates hold this station: there is nothing here for a battleship to take.
        if (here.owner === contestant.faction) return SUMMON_REFUSAL.OWN;
        if (this.raidAt(here)) return SUMMON_REFUSAL.BUSY;
        return null;
    }

    /**
     * The pirates' call is made (they have voted for it: `proposeRaid`), where one of them is: a
     * squadron of fighters in front of that pilot, as any side's reinforcements come, and a
     * battleship on the lane to the station's dock (raids.js). Everybody at the planet is told,
     * and so is the side that holds the station, wherever its pilots are.
     */
    callRaid(contestant) {
        const { pilot } = contestant;
        if (this.raidCalls <= 0 || !contestant.alive || !pilot.ship?.alive || pilot.ship.arriving) return;
        const refusal = this.raidRefusal(contestant);
        if (refusal) {
            this.tellMode(pilot, BR_EVENT.SUMMON_REFUSED, { reason: refusal });
            return;
        }
        const { fighters, flagship } = BATTLE_ROYALE.raid;
        const place = this.placeOf(contestant);
        const { faction } = contestant;
        this.raidCalls -= 1;
        // The squadron stays with the battleship's run at the least.
        this.musterSquad(contestant, fighters.classId, { ...fighters.layout, count: fighters.count }, Math.max(BATTLE_ROYALE.strategy.summonCommit, flagship.run + flagship.dock));

        const course = flagshipCourse(place.station, flagship);
        const { world } = place.zone;
        // Nothing is left lying in its way: it steers round nothing.
        const room = course.halfWidth + flagship.clearance;
        for (const rock of world.obstacles) {
            if (!rock.alive) continue;
            const along = Math.min(course.length, Math.max(0, scratchOffset.copy(rock.position).sub(course.from).dot(course.lane)));
            if (scratchOffset.copy(course.from).addScaledVector(course.lane, along).distanceTo(rock.position) < rock.radius + room) place.zone.clearRock(rock);
        }
        this.raidSerial += 1;
        const ship = world.spawnShip(flagship.classId, {
            faction, position: course.from, facing: course.lane, group: raidGroup(faction), tags: [raidTag(this.raidSerial)], warpIn: true,
        });
        setCourse(ship, course);
        const raid = new Raid({ id: this.raidSerial, faction, caller: pilot.id, place, ship });
        this.raids.push(raid);
        this.tellOfRaid(raid, BR_EVENT.RAID, { name: pilot.name, seconds: Math.round(raid.eta) }, pilot);
        this.server.publishState();
    }

    /**
     * Tells of a turn in a raid: everybody at its planet, the side that holds the station there
     * and the raid's own side, wherever their pilots are - each once. `data` goes with where, whose and whose station.
     * `caller`: the pilot who is told it is theirs (`you`).
     */
    tellOfRaid(raid, name, data = {}, caller = null) {
        const { place, faction } = raid;
        const owner = place.owner && place.owner !== faction ? place.owner : null;
        for (const contestant of this.contestants.values()) {
            const { pilot } = contestant;
            if (pilot.gone || (pilot.zone !== place.zone && contestant.faction !== owner && contestant.faction !== faction)) continue;
            this.tellMode(pilot, name, { planet: place.planet.id, faction, owner, ...data, ...(caller ? { you: pilot === caller } : {}) });
        }
    }

    /** Moves every raid on, and does what comes of it; hands out the calls that are due; minds what the wrecks left. */
    updateRaids(dt) {
        this.updateRaidMarks();
        this.updateRaidVote();
        const layout = BATTLE_ROYALE.raid.flagship;
        let turned = false;
        for (const raid of this.raids) {
            const news = raid.update(dt, layout);
            if (!news) continue;
            turned = true;
            if (news === 'docking') this.tellOfRaid(raid, BR_EVENT.RAID_DOCKING, { seconds: layout.dock });
            else if (news === 'plunder') this.plunder(raid);
        }
        this.raids = this.raids.filter((raid) => raid.alive);
        if (this.updateLoot() || turned) this.server.publishState();
    }

    /**
     * A battleship has stayed clamped on long enough: the station is the pirates', as if one of
     * their pilots had taken it (`capture` - their fallen come back there), and plundered. Every
     * pilot who flies as a pirate, wherever they are, has a share - refit points, a piece more of
     * everything the stores offer (as far as they can carry it) and the spoils, all of them - and
     * whoever called the battleship the points for it. That is all the taking pays: nobody is
     * paid for the station a second time - not then, and not later: a plundered station pays
     * nothing to whoever takes it afterwards (`Place.plundered`).
     */
    plunder(raid) {
        const { points, pieces, score } = BATTLE_ROYALE.raid.plunder;
        const caller = raid.caller === null ? null : this.contestants.get(raid.caller);
        for (const contestant of this.contestants.values()) {
            if (contestant.faction !== raid.faction || contestant.pilot.gone) continue;
            contestant.points += points;
            for (const item of this.equipmentOffered) {
                for (let piece = 0; piece < pieces; piece++) contestant.inventory.give(item);
            }
            this.armEmergencyShield(contestant);
            this.grantSpoils(contestant, ALL_SPOILS);
            const called = contestant === caller;
            if (called) {
                contestant.score += score;
                contestant.pilot.tell(WORLD_EVENT.SCORE, score, PLUNDER_SCORE_CLASS, contestant.score);
            }
            this.tellMode(contestant.pilot, BR_EVENT.PLUNDER, { planet: raid.place.planet.id, points, pieces, spoils: [...SPOIL_ORDER], called });
        }
        // (Told before the station changes hands: `owner` is the side it is taken from.)
        this.tellOfRaid(raid, BR_EVENT.RAIDED);
        this.capture(raid.place, raid.faction, { pay: false });
        // Its stores are gone for good: whoever takes this station from here on is paid nothing for it.
        raid.place.plundered = true;
    }

    /** Gives a pilot spoils (bits: config/weapons.js SPOIL_BIT): fitted to the ship they fly, or to their next one. */
    grantSpoils(contestant, bits) {
        contestant.spoils |= bits;
        this.server.fitSpoils(contestant.pilot, contestant.spoils);
    }

    /**
     * A raid's battleship is destroyed. Shot down before it has taken its station, by anybody
     * but a pirate - a pilot, or a garrison's guns - it leaves one of the spoils in its wreck,
     * there once the hull's end has played out. (One that has taken its station, and stayed to
     * guard it, leaves nothing; nor does the black hole, nor a pirate who shoots their own.)
     */
    loseRaid(raid, killer) {
        const { place, ship } = raid;
        this.raids = this.raids.filter((other) => other !== raid);
        const scorer = killer?.isPlayer ? this.contestants.get(killer.pilotId) : null;
        const loot = raid.threatening && Boolean(killer) && !isPirate(killer.faction) && place.status !== PLANET_STATUS.SWALLOWED;
        if (loot) {
            const { time } = this.server;
            // (As long as its end takes on every screen: scene/effects/breakup.js `breakupSeconds`.)
            const huge = ship.boundingRadius * 1.3 > EFFECTS.hugeExplosionSize;
            const appearsAt = time + (ship.cls.breakupSeconds ?? (huge ? EFFECTS.hugeBreakupSeconds : EFFECTS.breakupSeconds));
            this.lootSerial += 1;
            this.loot.push({
                id: this.lootSerial, place, at: ship.position.clone(), item: SPOIL_ORDER[Math.floor(this.rng() * SPOIL_ORDER.length)],
                appearsAt, leavesAt: appearsAt + BATTLE_ROYALE.raid.loot.seconds, shown: false,
            });
        }
        this.tellOfRaid(raid, BR_EVENT.RAID_LOST, { by: killer?.faction ?? null, name: scorer?.pilot.name ?? null, loot });
    }

    /** Tells every pilot who is at a planet (flying there, or watching it). */
    tellPlace(place, name, data) {
        for (const contestant of this.contestants.values()) {
            if (!contestant.pilot.gone && contestant.pilot.zone === place.zone) this.tellMode(contestant.pilot, name, data);
        }
    }

    /** What a battleship's wreck has left at a planet, once it is there to be taken: the entry of `loot`, or null. */
    lootAt(place) {
        const { time } = this.server;
        return this.loot.find((loot) => loot.place === place && time >= loot.appearsAt) ?? null;
    }

    /**
     * What the wrecks left: each is there once its hull's end has played out, gone with its planet
     * or when its time is up - and taken by the first pilot within reach, of whatever side (the
     * pirates may have their own back).
     * @returns {boolean} whether anything came of it
     */
    updateLoot() {
        if (this.loot.length === 0) return false;
        const { time } = this.server;
        const { range, seconds } = BATTLE_ROYALE.raid.loot;
        let turned = false;
        for (const loot of [...this.loot]) {
            const { place } = loot;
            const drop = () => this.loot.splice(this.loot.indexOf(loot), 1);
            if (place.status === PLANET_STATUS.SWALLOWED || time >= loot.leavesAt) {
                drop();
                if (loot.shown) this.tellPlace(place, BR_EVENT.LOOT_GONE, { planet: place.planet.id });
                turned = true;
                continue;
            }
            if (time < loot.appearsAt) continue;
            if (!loot.shown) {
                loot.shown = true;
                this.tellPlace(place, BR_EVENT.LOOT, { planet: place.planet.id, item: loot.item, seconds });
                turned = true;
            }
            let taker = null;
            let nearest = range;
            for (const contestant of this.contestants.values()) {
                const ship = contestant.pilot.ship;
                if (!contestant.alive || contestant.pilot.gone || !ship?.alive || ship.arriving || contestant.pilot.zone !== place.zone) continue;
                const distance = ship.distanceToPoint(loot.at, range);
                if (distance <= nearest) {
                    nearest = distance;
                    taker = contestant;
                }
            }
            if (!taker) continue;
            drop();
            this.takeLoot(taker, loot);
            turned = true;
        }
        return turned;
    }

    /** A pilot has what a wreck left: it is fitted to their ship there and then, with points for it. Everybody at the planet hears who got it. */
    takeLoot(taker, loot) {
        this.grantSpoils(taker, SPOIL_BIT[loot.item]);
        const { score } = BATTLE_ROYALE.raid.loot;
        taker.score += score;
        taker.pilot.tell(WORLD_EVENT.SCORE, score, LOOT_SCORE_CLASS, taker.score);
        for (const contestant of this.contestants.values()) {
            if (contestant.pilot.gone || (contestant !== taker && contestant.pilot.zone !== loot.place.zone)) continue;
            this.tellMode(contestant.pilot, BR_EVENT.LOOT_TAKEN, {
                planet: loot.place.planet.id, item: loot.item, faction: taker.faction, name: taker.pilot.name, you: contestant === taker,
            });
        }
    }

    // ---- Where the computer-flown units go (strategy.js) -------------------------------------

    /** A side's war council (made the first time it is asked for: each side plans on its own beat). */
    councilOf(faction) {
        let council = this.councils.get(faction);
        if (!council) {
            const beat = BATTLE_ROYALE.strategy.planInterval;
            council = new WarCouncil(this, faction, ((this.councils.size + 1) * beat) / (PLAYER_FACTIONS.length + 1));
            this.councils.set(faction, council);
        }
        return council;
    }

    /** A side's units that take orders: its bots in the air, and its reinforcements. */
    unitsOf(faction) {
        const units = this.bots.filter((bot) => bot.contestant.faction === faction && bot.flying);
        for (const squad of this.squads) {
            if (squad.faction === faction && squad.alive) units.push(squad);
        }
        return units;
    }

    /**
     * How a side stands, for its war council to weigh against the others' (strategy.js
     * `takeStock`): its pilots still in the match - flying or waiting to come back - and
     * `stance.station` for every station it holds. `stations` is the council's count: its own
     * side's, or as many of another side's as it knows of.
     */
    standing(faction, stations, tuning = this.strategyTuning) {
        let pilots = 0;
        for (const contestant of this.contestants.values()) {
            if (contestant.faction === faction && !contestant.pilot.gone) pilots += 1;
        }
        return pilots + (tuning.stance?.station ?? 0) * stations;
    }

    /** True where every side is told who holds which station (it is the score: conquest). Here a side only knows of those it has eyes on. */
    get ownersKnown() {
        return false;
    }

    /**
     * True when a side has eyes on a planet: a pilot of theirs there, the station theirs, or
     * a beacon of theirs. (What a side's players are shown of a planet follows the same rule: describePlace.)
     */
    sideSees(place, faction) {
        return place.owner === faction || place.scouts.has(faction) || this.membersAt(place, faction).length > 0;
    }

    // ---- What happens to ships ---------------------------------------------------------------

    onDamage(zone, target, source, amount) {
        // Who has hit a pilot's ship, and when: whoever did shortly before it is lost helped shoot it down.
        if (target.isPlayer && source.isPlayer && source.pilotId !== target.pilotId) this.contestants.get(target.pilotId)?.hitBy.set(source.pilotId, this.server.time);
        // Only a player turning their guns on their own side's computer-flown ships is counted.
        if (!source.isPlayer || target.isPlayer || target.faction !== source.faction || isPirate(source.faction)) return;
        const contestant = this.contestants.get(source.pilotId);
        if (!contestant || contestant.pilot.ship !== source) return;
        const crossed = contestant.loyalty.addDamage(amount);
        if (crossed === LOYALTY.WARNED) {
            this.tellMode(contestant.pilot, BR_EVENT.WARNING, { faction: source.faction });
            this.server.publishState();
        } else if (crossed === LOYALTY.TRAITOR) {
            this.brandPirate(contestant, zone);
        }
    }

    /** A traitor flies with the pirates from here on: both fleets' guns, their old side's included, are free to fire. */
    brandPirate(contestant, zone) {
        const former = contestant.faction;
        contestant.faction = FACTION.PIRATE;
        contestant.summons = 0;
        if (contestant.pilot.ship?.alive) this.server.setShipFaction(zone, contestant.pilot.ship, FACTION.PIRATE);
        this.tellMode(contestant.pilot, BR_EVENT.BRANDED, { former });
        this.server.publishState();
    }

    onShipDestroyed(zone, ship, killer, weapon = null) {
        const scorer = killer?.isPlayer ? this.contestants.get(killer.pilotId) : null;
        const victim = ship.isPlayer ? this.contestants.get(ship.pilotId) : null;
        const place = this.places.get(zone.id);
        this.reportKill(place, ship, killer, weapon);
        // A pilot or a reinforcement lost is a sign of trouble there, for the side's war council.
        if (place && (victim || squadIdOf(ship) !== null)) this.councilOf(victim?.faction ?? ship.faction).noteLoss(place, ship);
        const raid = victim ? null : this.raidOf(ship);
        if (raid) this.loseRaid(raid, killer);
        if (victim) {
            victim.alive = false;
            victim.deaths += 1;
            this.creditAssists(victim, scorer);
            // (A pilot of a side that is already out - one who turned pirate after the pirates were - does not come back.)
            victim.respawnAt = this.outSides.has(victim.faction) ? null : this.server.time + this.respawnWait(victim.respawns);
            victim.chooseUntil = null;
            victim.jump = null;
            victim.gravityShieldUntil = 0;
            victim.emergencyShieldUntil = 0;
            // Memory metal is part of the hull it mended: one piece is gone with every ship lost.
            if (victim.inventory.use(EQUIPMENT.MEMORY_METAL)) this.tellMode(victim.pilot, BR_EVENT.EQUIPMENT_LOST, { item: EQUIPMENT.MEMORY_METAL });
            // So are the spoils fitted to it: all of them.
            if (victim.spoils) {
                this.tellMode(victim.pilot, BR_EVENT.SPOILS_LOST, { spoils: spoilsOf(victim.spoils) });
                victim.spoils = 0;
            }
            this.undock(victim);
            // A person stays to watch their wreck; a bot has nothing to watch with, and the
            // place need not be kept running for it.
            if (victim.pilot.bot) this.server.leaveZone(victim.pilot);
        }
        if (scorer && scorer !== victim) {
            const points = victim ? BATTLE_ROYALE.score.playerKill : BATTLE_ROYALE.score.ships[ship.classId] ?? 0;
            scorer.kills += 1;
            if (victim) scorer.pilotKills += 1;
            scorer.score += points;
            if (points > 0) scorer.pilot.tell(WORLD_EVENT.SCORE, points, ship.classId, scorer.score);
        }
        this.server.publishState();
    }

    /**
     * Every device's message feed hears of a ship shot down, whoever shot it and wherever in
     * the system (net/match/feed.js) - but not where: that is still for a side's own eyes to
     * find out. A pilot nobody shot down was taken by the black hole if the planet was falling
     * in, broken by a rock of a meteor shower if one hit them that moment, and flew into something otherwise.
     */
    reportKill(place, ship, killer, weapon) {
        const byRock = place && ship.meteorStruckAt === place.zone.world.time;
        const cause = byRock ? KILL_CAUSE.METEOR : place && place.status !== PLANET_STATUS.SAFE ? KILL_CAUSE.COLLAPSE : KILL_CAUSE.CRASH;
        const kill = describeKill(ship, killer, { weapon, cause });
        if (kill) this.server.announce(FEED_TYPE.KILL, kill);
    }

    /**
     * An assist for every pilot who hit `victim`'s ship in its last seconds and is neither the one who
     * shot it down nor, by now, of the victim's own side. The ship is gone: so is the list of who hit it.
     */
    creditAssists(victim, scorer) {
        const since = this.server.time - ASSIST_SECONDS;
        for (const [id, at] of victim.hitBy) {
            const helper = this.contestants.get(id);
            if (helper && helper !== scorer && at >= since && helper.faction !== victim.faction) helper.assists += 1;
        }
        victim.hitBy.clear();
    }

    onPlayerLeft(pilot) {
        const contestant = this.contestants.get(pilot.id);
        if (!contestant) return;
        // Walking out on a side that is still in the match is another thing than leaving once it is out (the match's record says which).
        contestant.leftEarly = !this.result && !this.outSides.has(contestant.faction);
        contestant.alive = false;
        contestant.respawnAt = null;
        contestant.chooseUntil = null;
        contestant.watching = null;
        contestant.jump = null;
        this.undock(contestant);
        // Whoever was still watching the story is no longer waited for.
        this.checkIntroSkips();
    }

    // ---- The introduction --------------------------------------------------------------------

    /** The players the introduction is told to: every one with a device behind them who is still in the match. */
    introAudience() {
        return [...this.server.pilots.values()].filter((pilot) => !pilot.bot && !pilot.gone);
    }

    /** A player would rather not watch the introduction. It goes on for the others - until nobody is left watching. */
    skipIntro(pilot) {
        if (this.introLeft <= 0 || pilot.bot || pilot.gone || this.introSkips.has(pilot.id)) return;
        this.introSkips.add(pilot.id);
        this.checkIntroSkips();
        // (Entering the system has told everybody already.)
        if (this.introLeft > 0) this.server.publishState();
    }

    /**
     * Ends the introduction at once when every player has asked to skip it: everybody enters
     * the system at this same moment, as they would have when its seconds ran out.
     */
    checkIntroSkips() {
        if (this.introLeft <= 0 || this.introSkips.size === 0) return;
        if (this.introAudience().every((pilot) => this.introSkips.has(pilot.id))) this.enterSystem();
    }

    /** How the skipping of the introduction stands, for one player: how many have asked of how many, and whether they have. Null once it is over. */
    describeSkips(pilot) {
        if (this.introLeft <= 0) return null;
        const audience = this.introAudience();
        return { voted: audience.filter((other) => this.introSkips.has(other.id)).length, voters: audience.length, you: this.introSkips.has(pilot.id) };
    }

    // ---- Winning -----------------------------------------------------------------------------

    /** Sides that still have a pilot flying. */
    standingSides() {
        const sides = new Set();
        for (const contestant of this.contestants.values()) {
            if (contestant.alive && !contestant.pilot.gone) sides.add(contestant.faction);
        }
        return sides;
    }

    /**
     * A side whose pilots - those still in the match, bots included - are all down at the same
     * moment is out: none of them comes back, by choice or by a capture, and every station it
     * holds is nobody's again at once. Waiting, choosing or with nowhere to
     * go makes no difference; nor does a station of its being taken or not.
     */
    checkEliminations() {
        if (this.introLeft > 0) return;
        for (const faction of this.sidesAtStart) {
            if (this.outSides.has(faction)) continue;
            const flying = [...this.contestants.values()].some((contestant) => contestant.faction === faction && contestant.alive && !contestant.pilot.gone);
            if (!flying) this.eliminate(faction);
        }
    }

    eliminate(faction) {
        this.outSides.add(faction);
        for (const contestant of this.contestants.values()) {
            if (contestant.faction !== faction || contestant.alive) continue;
            contestant.respawnAt = null;
            contestant.chooseUntil = null;
        }
        for (const place of this.places.values()) {
            if (place.owner === faction) place.owner = null;
        }
        for (const contestant of this.contestants.values()) {
            if (!contestant.pilot.gone) this.tellMode(contestant.pilot, BR_EVENT.SIDE_OUT, { faction });
        }
        this.server.publishState();
    }

    checkVictory() {
        if (this.result) return;
        const standing = this.standingSides();
        if (standing.size === 0) this.finish(null);
        else if (standing.size === 1 && this.sidesAtStart.size > 1) this.finish([...standing][0]);
        else if (this.clock.finalStandLeft === 0) this.finish(this.holderOfGate() ?? this.strongestAtGate());
    }

    /** The side that holds the stargate's station, if it still has a pilot flying (one waiting to come back holds nothing). */
    holderOfGate() {
        const { owner } = this.places.get(this.map.gate.id);
        return owner && this.standingSides().has(owner) ? owner : null;
    }

    /** When the last stand runs out and nobody holds the stargate: the side with the most ships at it, then the best score. */
    strongestAtGate() {
        const gate = this.places.get(this.map.gate.id);
        let best = null;
        for (const faction of PLAYER_FACTIONS) {
            const members = this.membersAt(gate, faction);
            if (members.length === 0) continue;
            const entry = { faction, ships: members.length, score: members.reduce((sum, member) => sum + member.score, 0) };
            if (!best || entry.ships > best.ships || (entry.ships === best.ships && entry.score > best.score)) best = entry;
        }
        return best?.faction ?? null;
    }

    finish(winner) {
        if (this.result) return;
        // The record is taken now and never again: what happens while the ending plays is not part of the match.
        this.result = { winner, record: this.matchRecord() };
        this.server.publishState();
    }

    /**
     * The match as it goes on record, taken the moment it is decided: every pilot's part in it,
     * those who left included. Every device is told the same (`describeState`), and each reports
     * it to the lobby server, which settles the match on what most of them say
     * (net/lobby/LanMultiplayer.js `reportResult`).
     */
    matchRecord() {
        return [...this.contestants.values()].map((contestant) => ({
            id: contestant.pilot.id,
            name: contestant.pilot.name,
            classId: contestant.pilot.classId,
            bot: contestant.pilot.bot,
            faction: contestant.faction,
            kills: contestant.kills,
            pilotKills: contestant.pilotKills,
            deaths: contestant.deaths,
            assists: contestant.assists,
            score: contestant.score,
            left: contestant.pilot.gone,
            early: contestant.pilot.gone && contestant.leftEarly,
        }));
    }

    // ---- What each player is told ------------------------------------------------------------

    describeState(pilot) {
        const you = this.contestants.get(pilot.id);
        const { time } = this.server;
        const here = you ? this.placeOf(you) : null;
        return {
            mode: this.modeId,
            matchId: this.info.matchId,
            phase: this.result ? MATCH_PHASE.OVER : MATCH_PHASE.PLAYING,
            winner: this.result?.winner ?? null,
            record: this.result?.record ?? null,
            time: Math.round(time),
            // The collapse clock, to a hundredth: what every device times the planets' falls by (planetFall.js).
            clock: this.introLeft > 0 ? null : Math.round(this.clock.time * 100) / 100,
            intro: this.introLeft > 0 ? Math.ceil(this.introLeft) : null,
            skip: this.describeSkips(pilot),
            finalStand: this.clock.finalStandLeft === null ? null : Math.ceil(this.clock.finalStandLeft),
            out: [...this.outSides],
            events: this.events.describe(this.clock.time),
            you: you && {
                faction: you.faction,
                planet: here?.planet.id ?? null,
                alive: you.alive,
                points: you.points,
                // (The pirates' calls are their side's, shared: every pirate is shown the same count.)
                summons: isPirate(you.faction) ? this.raidCalls : you.summons,
                raidVote: this.describeRaidVote(you),
                upgrades: pilot.upgrades,
                loyalty: you.loyalty.status,
                jump: this.describeJump(you, here),
                dock: this.describeDock(you, here),
                picks: you.inventory.picks,
                equipment: you.inventory.describe(),
                spent: you.inventory.describeSpent(),
                kitted: you.kitted,
                spoils: spoilsOf(you.spoils),
                effects: this.describeEffects(you),
                shielded: this.shieldedAt(here),
                respawn: this.describeRespawn(you),
                out: this.outSides.has(you.faction),
                watching: you.watching,
                watched: this.describeWatched(you),
                team: this.describeTeam(you),
            },
            planets: [...this.places.values()].map((place) => this.describePlace(place, you)),
            players: [...this.contestants.values()].filter((contestant) => !contestant.pilot.gone).map((contestant) => ({
                id: contestant.pilot.id,
                name: contestant.pilot.name,
                classId: contestant.pilot.classId,
                bot: contestant.pilot.bot,
                faction: contestant.faction,
                alive: contestant.alive,
                score: contestant.score,
                kills: contestant.kills,
                deaths: contestant.deaths,
            })),
        };
    }

    /**
     * Coming back, as a pilot who is down sees it: how long they still wait, the stations they
     * may choose from (the first is where they are sent if they do not choose), those of their
     * side's that are being taken (not to be chosen meanwhile) or about to be swallowed (not to
     * be chosen at all), and how long they have to choose. Null while they fly.
     */
    describeRespawn(you) {
        if (you.alive || you.respawnAt === null) return null;
        const { time } = this.server;
        return {
            wait: Math.max(0, Math.ceil(you.respawnAt - time)),
            stations: this.respawnStations(you).map((place) => place.planet.id),
            contested: this.contestedStations(you.faction).map((place) => place.planet.id),
            falling: this.fallingStations(you.faction).map((place) => place.planet.id),
            choose: you.chooseUntil === null ? null : Math.max(0, Math.ceil(you.chooseUntil - time)),
            next: this.respawnWait(you.respawns + 1),
        };
    }

    /**
     * The pilot a player who is down is watching, as the HUD shows them in place of the player's
     * own ship (the ship's own instruments come with the snapshots: MatchServer.watchedShipOf):
     * where they fly, their jump drive, a docking in progress, the refits on their ship and the
     * equipment they carry (and have used up). Null while the player flies or watches nobody.
     */
    describeWatched(you) {
        const target = !you.alive && you.watching !== null ? this.contestants.get(you.watching) : null;
        if (!target || !this.mayWatch(you, target)) return null;
        const here = this.placeOf(target);
        return {
            id: target.pilot.id,
            planet: here?.planet.id ?? null,
            upgrades: target.pilot.upgrades,
            jump: this.describeJump(target, here),
            dock: target.dock ? { left: Math.max(0, target.dock.left), seconds: target.dock.seconds } : null,
            equipment: target.inventory.describe(),
            spent: target.inventory.describeSpent(),
            spoils: spoilsOf(target.spoils),
            effects: this.describeEffects(target),
        };
    }

    /** A contestant's jump drive, as their HUD shows it: seconds until it is charged, the jump in progress, whether they are stuck, how far it reaches. */
    describeJump(contestant, here) {
        return {
            cooldown: Math.max(0, Math.ceil(contestant.jumpReadyAt - this.server.time)),
            to: contestant.jump?.to ?? null,
            spool: contestant.jump ? Math.max(0, contestant.jump.left) : null,
            trapped: this.isTrapped(contestant, here),
            reach: this.jumpReach(contestant),
        };
    }

    /**
     * Seconds each piece of a contestant's equipment that switches itself on is still on (0: off).
     * Memory metal is two entries: `memoryMetal` counts down to the moment it starts on a hurt
     * hull, `memoryMetalMending` is 1 while it is at work.
     */
    describeEffects(contestant) {
        const { time } = this.server;
        const mendIn = this.memoryMetalWait(contestant);
        return {
            gravityShield: Math.max(0, Math.ceil(contestant.gravityShieldUntil - time)),
            emergencyShield: Math.max(0, Math.ceil(contestant.emergencyShieldUntil - time)),
            nanoCoating: contestant.pilot.ship?.alive ? Math.ceil(contestant.pilot.ship.stealth) : 0,
            memoryMetal: mendIn === null ? 0 : Math.ceil(mendIn),
            memoryMetalMending: mendIn === 0 ? 1 : 0,
        };
    }

    /**
     * The player's comrades as their HUD lists them, wherever they are: their ship, where they
     * are, how it stands with their hull and shield (percent) or a docking - or, while they are
     * down, the seconds until they may come back (0: they may; null: they cannot).
     */
    describeTeam(you) {
        const { time } = this.server;
        return [...this.contestants.values()].filter((other) => other !== you && other.faction === you.faction && !other.pilot.gone).map((other) => {
            const ship = other.alive ? other.pilot.ship : null;
            return {
                id: other.pilot.id,
                name: other.pilot.name,
                classId: other.pilot.classId,
                bot: other.pilot.bot,
                planet: other.alive ? this.placeOf(other)?.planet.id ?? null : null,
                alive: other.alive,
                hull: ship ? Math.round(ship.hullFraction * 100) : 0,
                shield: ship ? Math.round(ship.shieldFraction * 100) : 0,
                docking: Boolean(other.dock),
                wait: other.alive || other.respawnAt === null ? null : Math.max(0, Math.ceil(other.respawnAt - time)),
            };
        });
    }

    /** The station where a contestant is, as their HUD shows it: can they clamp on, and how far along they are. */
    describeDock(you, here) {
        if (!here || !you.alive) return null;
        const refusal = you.dock ? null : this.dockRefusal(you);
        return {
            ready: !you.dock && refusal === null,
            left: you.dock ? Math.max(0, you.dock.left) : null,
            seconds: you.dock ? you.dock.seconds : this.dockSeconds(here, you.faction),
            // In the mouth of the dock, and only kept out by the ship that is clamped on already.
            busy: refusal === DOCK_REFUSAL.OCCUPIED ? this.describeOccupant(here) : null,
        };
    }

    /** Whose ship is clamped on to a planet's station: { faction, name }, or null while its dock is free. */
    describeOccupant(place) {
        const occupant = this.occupantOf(place);
        return occupant ? { faction: occupant.faction, name: occupant.pilot.name } : null;
    }

    /**
     * A planet as the map shows it. How the collapse stands is known to all. What is there - ships,
     * the station's holder, a docking in progress - is known only to a side that has eyes on
     * it: a pilot there, the station if the side holds it, or a beacon.
     */
    describePlace(place, you) {
        const wait = this.clock.secondsToChange(place.orbit);
        const timetable = this.clock.timetableOf(place.orbit);
        // The pirates are a side like the others in this: they only differ in being free to shoot each other.
        const comrades = you ? this.membersAt(place, you.faction).filter((member) => member !== you).map((member) => member.pilot.name) : [];
        const beacon = Boolean(you) && place.scouts.has(you.faction);
        const known = Boolean(you) && (this.placeOf(you) === place || comrades.length > 0 || place.owner === you.faction || beacon);
        const description = {
            id: place.planet.id,
            status: place.status,
            changesIn: wait === null ? null : Math.ceil(wait),
            fallsAt: timetable?.fallsAt ?? null,
            goneAt: timetable?.goneAt ?? null,
            known,
            beacon,
            owner: null,
            forces: null,
            docking: null,
            takenIn: null,
            plundered: false,
            raid: null,
            loot: null,
            comrades,
        };
        if (!known) return description;

        const forces = Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, 0]));
        for (const ship of place.zone.world.ships) {
            if (ship.alive && ship.faction in forces) forces[ship.faction] += 1;
        }
        const occupant = this.occupantOf(place);
        // A ship docked at a held station is taking it: how long until it has (the holders' alarm counts it down).
        const takenIn = occupant && place.owner ? Math.ceil(Math.max(0, occupant.dock.left)) : null;
        // A pirate battleship on its way to the dock, or at it; and what the wreck of one has left to be taken.
        const raid = this.raidAt(place);
        const loot = this.lootAt(place);
        return {
            ...description, owner: place.owner, forces, docking: occupant?.faction ?? null, takenIn,
            plundered: place.plundered,
            raid: raid ? raid.describe() : null,
            loot: loot ? { item: loot.item, at: loot.at.toArray().map(Math.round), left: Math.max(0, Math.ceil(loot.leavesAt - this.server.time)) } : null,
        };
    }
}
