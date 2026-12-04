import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { WEAPONS } from '../../config/weapons.js';
import { PLAYER_SHIPS, RATING_ORDER } from '../../config/playerShips.js';
import { clamp, forwardOf, randomUnitVector } from '../../core/math.js';
import { avoidObstacles } from '../../core/systems/aiPilot.js';
import { areHostile } from '../../core/systems/damage.js';
import { applyPilotAction } from '../../core/systems/pilotActions.js';
import { isValidTarget } from '../../core/systems/targeting.js';
import { playerBeamRange, playerTorpedoRange } from '../../core/systems/weapons.js';
import { isPirate } from './allegiance.js';
import { PLANET_STATUS } from './collapse.js';
import { EQUIPMENT } from './equipment.js';
import { TASK, fightingStrength, stepToward } from './strategy.js';

/**
 * Computer-flown players for the battle royale (see BATTLE_ROYALE.bots).
 *
 * A bot is not a different kind of ship. The match server gives it a pilot's seat like a
 * person's (MatchServer.addBot) and the rules treat it as a contestant like any other; all
 * that is here is what a person's hands and head would do: every frame it sets the same
 * controls a device would send - stick, throttle, afterburner, triggers - and now and then
 * it asks the rules for the things a player asks for: a jump, a docking, a refit, a comeback -
 * and it presses its ship's ability button (config/abilities.js) when the moment suits it.
 * It can do nothing a player cannot, and its ship answers exactly as a player's would.
 *
 * Which planet it is at is its side's war council's to say (strategy.js): the bot jumps
 * towards the planet it is given - at once, on a chip if it has one, when the job is urgent (a
 * station of its side being taken, a comrade in trouble), otherwise as soon as its drive is
 * charged - and, whatever its orders, out of a planet that is about to fall in. Where it is, it
 * does what a pilot would.
 *
 * And what a pilot who flies with others would. It fires at the ship its comrades are firing
 * at, and at the one nearest its end (`focus`). It covers a comrade who is clamped on to a
 * station, going for whatever is nearest them. With an emergency shield aboard it takes a
 * station under the defenders' guns and does not let go (`brazenDock`). And where a ship lost
 * costs its side something - the evacuation, where every one makes the next wait longer - it
 * counts the odds before it starts a fight, and waits out of reach for its comrades when they
 * are against it (`engageOdds`).
 */

const TUNING = BATTLE_ROYALE.bots;
/**
 * Equipment a bot chooses from: the pieces that work by themselves, the overdrive chip it keeps
 * for an urgent jump, and the nano coating it hides under when it runs (useCoating).
 */
const BOT_EQUIPMENT = Object.freeze([
    EQUIPMENT.GRAVITY_SHIELD, EQUIPMENT.EMERGENCY_SHIELD, EQUIPMENT.OVERDRIVE, EQUIPMENT.MEMORY_METAL, EQUIPMENT.NANO_COATING,
]);
/** How hard the stick is pushed per unit of "off to the side" (1 = full deflection at 90 degrees). */
const STICK_GAIN = 2.6;
/** Metres from a point at which a bot flying to it eases off, and at which it has arrived. */
const SLOW_RADIUS = 500;
/** How far down the approach lane from the dock's mouth a bot lines up before flying in (metres). */
const DOCK_APPROACH = 550;
/** How far down that lane a bot keeps watch over a station its side holds (metres): in the way of anybody coming to dock. */
const WATCH_DISTANCE = 1100;

const scratchDesired = new Vector3();
const scratchLocal = new Vector3();
const scratchForward = new Vector3();
const scratchRandom = new Vector3();
const scratchInverse = new Quaternion();
const scratchPoint = new Vector3();

const between = (rng, [least, most]) => least + (most - least) * rng();
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

/**
 * Seats bots in a match that is short of players. Call before sides are dealt, so the bots
 * are dealt in with everybody else.
 * @param {import('../../net/server/MatchServer.js').MatchServer} server
 * @param {object} settings the match's settings (`bots: 'none'` keeps the seats empty)
 * @param {() => number} rng 0..1
 * @returns {object[]} the bots' pilots
 */
export function seatBots(server, settings, rng) {
    if ((settings.bots ?? TUNING.defaultSetting) === 'none') return [];
    const names = [...TUNING.names];
    const pilots = [];
    for (let seat = server.pilots.size; seat < TUNING.fillTo && names.length > 0; seat++) {
        const [name] = names.splice(Math.floor(rng() * names.length), 1);
        pilots.push(server.addBot({ id: `bot:${pilots.length + 1}`, name: `${TUNING.namePrefix}${name}`, classId: pick(rng, PLAYER_SHIPS).classId }));
    }
    return pilots;
}

/** One bot's hands and head. */
export class BotPilot {
    /**
     * @param {object} mode the battle royale's rules (BattleRoyaleMode): what a player can ask of them, the bot asks through the same methods
     * @param {object} contestant the bot's own seat in those rules
     * @param {() => number} rng 0..1
     * @param {object} [tuning] BATTLE_ROYALE.bots, or that with some entries changed (a training match's gentler bots)
     */
    constructor(mode, contestant, rng, tuning = TUNING) {
        this.mode = mode;
        this.contestant = contestant;
        this.rng = rng;
        this.tuning = tuning;
        // Not all at once: each bot thinks on its own beat.
        this.thinkIn = rng() * this.tuning.thinkInterval;
        /** What the bot is doing: { kind: 'attack', target } | { kind: 'evade', from } | { kind: 'standoff', from } | { kind: 'fetch', point } | { kind: 'dock' } | { kind: 'watch' } | { kind: 'hold' }. */
        this.goal = { kind: 'hold' };
        /** Breaking away from a target that got too close: seconds left, and which way. */
        this.breakLeft = 0;
        this.breakDirection = new Vector3();
        /** The beams' burst: seconds left of this part of it, and whether it is the firing part. */
        this.burstLeft = 0;
        this.bursting = true;
        this.torpedoIn = between(rng, this.tuning.torpedoPause);
        /** Seconds with nothing hostile in reach. */
        this.quietFor = 0;
        /** How far its breach warhead was from its target a frame ago (metres), to tell when it stops closing. */
        this.warheadGap = Infinity;
        /** The supply pod it last made up its mind about (when it lands, which tells one pod from the next), and whether it is going. */
        this.podCall = { landsAt: null, going: false };
    }

    get pilot() {
        return this.contestant.pilot;
    }

    // ---- As one of its side's units (strategy.js) ---------------------------------------------

    /** The war council's name for it. */
    get key() {
        return this.contestant.pilot.id;
    }

    /** True while it has a ship somewhere: only then does it take orders. */
    get flying() {
        const { contestant } = this;
        return contestant.alive && !contestant.pilot.gone && Boolean(contestant.pilot.ship?.alive) && Boolean(contestant.pilot.zone);
    }

    get ships() {
        return this.flying ? [this.pilot.ship] : [];
    }

    /** What its side's war council last told it: { planet, task, urgent }, or null. */
    get order() {
        return this.mode.councilOf(this.contestant.faction).orderFor(this.key);
    }

    /** The jump it is spooling up, if any: { to, left }. */
    get jump() {
        return this.contestant.jump;
    }

    /** As the war council sees it (strategy.js planSide `units`; `tuning` is the council's own). */
    describe(time, tuning = BATTLE_ROYALE.strategy) {
        const { mode, contestant } = this;
        const here = mode.placeOf(contestant);
        return {
            key: this.key,
            orbit: here.orbit,
            readyIn: Math.max(0, contestant.jumpReadyAt - time),
            reach: mode.jumpReach(contestant),
            strength: fightingStrength(this.pilot.ship, tuning),
            squad: false,
            // Jumping, or clamped on to a station it is taking: that is where it is, whatever comes up.
            fixed: contestant.jump ? contestant.jump.to : contestant.dock ? here.planet.id : null,
        };
    }

    /** Once per server frame. */
    update(dt) {
        const { pilot } = this;
        const ship = pilot.ship;
        this.attendToChoices();
        if (!this.contestant.alive || !ship?.alive || ship.arriving || !pilot.zone) {
            this.release();
            return;
        }
        this.thinkIn -= dt;
        if (this.thinkIn <= 0 || !isValidTarget(this.goal.target ?? this.goal.from ?? ship)) {
            this.thinkIn = this.tuning.thinkInterval;
            this.think(ship, pilot.zone.world);
        }
        this.fly(ship, pilot.zone.world, dt);
    }

    /** Lets go of everything (the ship is gone, or still dropping out of warp). */
    release() {
        const { controls } = this.pilot;
        controls.yaw = 0;
        controls.pitch = 0;
        controls.roll = 0;
        controls.boost = false;
        controls.firePrimary = false;
        controls.fireSecondary = false;
        controls.throttleTarget = 0;
    }

    // ---- What a player does in the windows: equipment, refits, coming back ---------------------

    attendToChoices() {
        const { mode, contestant, rng } = this;
        if (contestant.inventory.picks > 0) mode.pickEquipment(contestant, this.chooseEquipment());
        if (contestant.alive && contestant.points > 0) mode.spendPoints(contestant, { [pick(rng, RATING_ORDER)]: 1 });
        // Shot down: back the moment the wait is over - at the station nearest whatever its side most needs doing.
        if (!contestant.alive && contestant.respawnAt !== null && mode.server.time >= contestant.respawnAt && mode.holdsStation(contestant.faction)) {
            const station = mode.councilOf(contestant.faction).respawnPick(mode.respawnStations(contestant));
            if (station && mode.respawnRefusal(contestant, station) === null) mode.respawn(contestant, station);
        }
    }

    /**
     * The piece of equipment to take: most of the time the first of `gear` it does not carry
     * yet, otherwise any, by chance.
     * (Of the pieces this mode offers: the list is the whole of BOT_EQUIPMENT in the evacuation.)
     */
    chooseEquipment() {
        const { mode, contestant, rng, tuning } = this;
        const offered = BOT_EQUIPMENT.filter((item) => mode.equipmentOffered.includes(item));
        if (tuning.gear && rng() < tuning.gearChance) {
            const lacking = tuning.gear.find((item) => offered.includes(item) && !contestant.inventory.has(item));
            if (lacking) return lacking;
        }
        return pick(rng, offered);
    }

    // ---- Deciding ------------------------------------------------------------------------------

    think(ship, world) {
        const { mode, contestant, tuning } = this;
        const place = mode.placeOf(contestant);
        // A dock holds one ship: while a comrade is clamped on, taking the station, this bot covers them.
        const occupant = contestant.dock ? null : mode.occupantOf(place);
        const covering = Boolean(occupant) && occupant.faction === contestant.faction;
        const enemy = this.nearestHostile(ship, world, place, covering ? occupant.pilot.ship : null);
        this.quietFor = enemy ? 0 : this.quietFor + tuning.thinkInterval;
        const mine = place.owner === contestant.faction;
        // (A swallowed planet's station has gone down with it: there is nothing to dock at. Another
        // side's ship in the dock has to be shot off it first: `nearestHostile` puts it before all else.)
        // (Nor does a pirate take a station its side's battleship is on its way to: what the battleship brings by taking it is worth far more.)
        const dockable = !mine && !occupant && place.status !== PLANET_STATUS.SWALLOWED && !(tuning.callRaids && this.coversRaid(place));
        // The odds here, for a bot that counts them: everything of its side's at the planet against everything hostile.
        const countsOdds = Boolean(tuning.brazenDock) || tuning.engageOdds > 0;
        const odds = countsOdds ? mode.councilOf(contestant.faction).oddsAt(place) : null;
        const outmatched = odds !== null && tuning.engageOdds > 0 && odds.enemy > 0 && odds.friends < tuning.engageOdds * odds.enemy;

        const hop = this.nextJump(place);
        // An overdrive chip is only burned where the bot means to: further than the next orbit, or to go before its drive has charged.
        if (hop && mode.jumpRefusal(contestant, hop.to) === null && (hop.chip || !mode.isOverdriveJump(contestant, hop.to))) {
            mode.requestJump(contestant, hop.to);
            return;
        }
        // A pirate asks for its side's reinforcements where there is a station to take: one that is not its side's, on
        // a planet that will stand long enough. (The side's people have to agree: BattleRoyaleMode `proposeRaid`.)
        if (tuning.callRaids && mode.raidCalls > 0 && !mine && !mode.raidVote && isPirate(contestant.faction) && mode.server.time >= mode.raidVoteReadyAt && mode.raidRefusal(contestant) === null) mode.summon(contestant);
        // An emergency shield aboard (or holding the hull right now) keeps a clamped-on ship alive this long, whatever is thrown at it.
        const held = this.hullHeldFor();
        if (contestant.dock) {
            // Docked and being shot to pieces: let go and fight - unless the station is all but taken, or
            // will be before the emergency shield gives out. Otherwise sit it out.
            const nearlyDone = contestant.dock.left <= Math.max(tuning.finishDock ?? -Infinity, tuning.brazenDock ? held : -Infinity);
            if (enemy && ship.shieldFraction < tuning.undockShield && !nearlyDone) mode.undock(contestant);
            else return;
        }
        const dockIsClear = !enemy || enemy.position.distanceTo(place.station.mouth) > tuning.dockClearRange;
        // A supply pod here, or about to be: worth leaving the dock for - and, if it is near enough, a fight.
        const pod = mode.dropAt(place, tuning.podAhead);
        const podNear = pod && (!enemy || ship.position.distanceTo(scratchPoint.fromArray(pod.at)) < tuning.podReach);
        // What the wreck of a pirate battleship has left here is fetched the same way, by whoever may take it.
        const loot = tuning.raidFocus != null && !isPirate(contestant.faction) ? mode.lootAt(place) : null;
        const lootNear = loot && (!enemy || ship.position.distanceTo(loot.at) < tuning.podReach);
        // Shot nearly bare: run until the shield is back. (The side's last pilot in the air does
        // not stay to fight at all: it is all that keeps the side in.)
        const running = this.goal.kind === 'evade';
        const lyingLow = this.order?.task === TASK.HIDE;
        // (And a ship whose guns are silent - its repair wave is going out - has nothing to stay for.)
        if (enemy && (lyingLow || ship.disarmed || ship.shieldFraction < (running ? tuning.recoverShield : tuning.retreatShield))) {
            this.goal = { kind: 'evade', from: enemy };
            return;
        }
        if (podNear) {
            this.goal = { kind: 'fetch', point: pod.at };
            return;
        }
        if (lootNear) {
            this.goal = { kind: 'fetch', point: loot.at.toArray() };
            return;
        }
        // The odds against it, and nothing forcing its hand: it does not start the fight. It waits
        // out of reach until its comrades have come or its side sends it somewhere better - but a
        // ship of another side clamped on to the station is shot at whatever the odds (it cannot
        // fire back), and so is whoever has just hit this one, or come too near. A fight it is in
        // already it sees through: its comrades are in it too.
        const intruder = Boolean(enemy) && enemy === this.intruderAt(place);
        const pressed = Boolean(enemy) && (world.time - ship.lastDamagedAt < tuning.pressedSeconds
            || enemy.distanceToPoint(ship.position, tuning.standoffNear) < tuning.standoffNear);
        const waiting = outmatched && !intruder && !pressed && this.goal.kind !== 'attack';
        // Nothing hostile near the dock (anywhere at the planet, for a bot that is waiting: it will not walk into what it has not seen).
        const dockFree = dockIsClear && (!waiting || !this.dockWatched(ship, world, place));
        // With an emergency shield that will hold the hull until the station is taken, it clamps on
        // under fire: nothing the defenders have can shoot it off in time. (Its comrades cover it meanwhile.)
        // (Not into a garrison that is still standing: the station would be its side's, and no place for anybody to come back at.)
        const brazen = Boolean(tuning.brazenDock) && dockable && held >= mode.dockSeconds(place, contestant.faction) - tuning.brazenDock.slack
            && (ship.shieldFraction >= tuning.brazenDock.shield || place.station.inRange(ship.position))
            && (odds === null || odds.garrison <= tuning.brazenDock.garrison);
        if (dockable && (brazen || dockFree)) {
            this.goal = { kind: 'dock' };
        } else if (waiting) {
            const threat = enemy ?? this.nearestThreat(ship, world);
            this.goal = threat ? { kind: 'standoff', from: threat } : { kind: mine || covering ? 'watch' : 'hold' };
        } else if (enemy) {
            if (this.goal.target !== enemy) world.setPlayerTarget(enemy, ship);
            this.goal = { kind: 'attack', target: enemy };
            // (A pirate's call is a raid, and is spent by another rule: above.)
            if (contestant.summons > 0 && !isPirate(contestant.faction)) mode.summon(contestant);
        } else {
            // Its own side's station - or one a comrade is taking - and nothing in reach: keep watch on the way in to the dock.
            this.goal = { kind: mine || covering ? 'watch' : 'hold' };
        }
    }

    /**
     * Seconds this bot's hull is sure to hold if everything at the planet fires at it: what is
     * left of an emergency shield that is on, or the whole of one it still carries. 0 without.
     */
    hullHeldFor() {
        const { mode, contestant } = this;
        const left = contestant.emergencyShieldUntil - mode.server.time;
        if (left > 0) return left;
        return contestant.inventory.has(EQUIPMENT.EMERGENCY_SHIELD) ? BATTLE_ROYALE.equipment.emergencyShieldSeconds : 0;
    }

    /** True when anything hostile and hurtable at the planet is near enough the dock to catch a ship clamped on to it. */
    dockWatched(ship, world, place) {
        const { mouth } = place.station;
        const range = this.tuning.dockClearRange;
        for (const other of world.ships) {
            if (!isValidTarget(other) || other.invulnerable || other.cls.kind === 'module' || !areHostile(ship, other)) continue;
            if (other.distanceToPoint(mouth, range) <= range) return true;
        }
        return false;
    }

    /** The nearest hostile ship at the planet, however far: what a bot that is waiting keeps away from. */
    nearestThreat(ship, world) {
        let best = null;
        let bestDistance = Infinity;
        for (const other of world.ships) {
            if (!isValidTarget(other) || other.invulnerable || other.cls.kind === 'module' || !areHostile(ship, other)) continue;
            const distance = other.distanceToPoint(ship.position, bestDistance);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = other;
            }
        }
        return best;
    }

    /**
     * Where to jump now, if anywhere: `{ to, chip }` - a planet id, and whether an overdrive chip
     * may be burned to get there (whether the drive allows it is the rules' to say).
     * First, out of a planet that is falling in - or about to, or swallowed already, if its gravity
     * shield lets the drive work - whoever holds its station: always outwards, where the collapse
     * comes last; a chip, if it has one, gets it away when its drive would not be charged before
     * the planet starts to fall in. Then towards the planet its side's war council gives it: at
     * once for something urgent (as far as an overdrive chip reaches, and with one aboard before
     * its drive has charged), otherwise once nothing has been in reach for `leaveQuiet` seconds
     * (none: it goes when its drive is charged, fight or no fight - where it is wanted is the
     * council's to say) and on a chip only where its side says so: past a planet, to a station
     * nobody is minding.
     */
    nextJump(place) {
        const { mode, contestant } = this;
        if (contestant.jump) return null;
        if (place.orbit < mode.map.count - 1) {
            const wait = mode.clock.secondsToChange(place.orbit);
            const falling = place.status !== PLANET_STATUS.SAFE;
            if (falling || (wait !== null && wait < this.tuning.fleeAhead)) {
                const charging = contestant.jumpReadyAt - mode.server.time;
                return { to: mode.map.planets[place.orbit + 1].id, chip: charging > (falling ? 0 : wait) };
            }
        }
        if (contestant.dock) return null;
        // A pirate stays with its side's battleship while that is on its way to the dock here, or clamped on: it is slow, and needs covering.
        if (this.tuning.callRaids && this.coversRaid(place)) return null;
        const order = this.order;
        // (A supply pod here is not left behind for anything but an emergency: it is gone in a minute.)
        if (!order?.urgent && mode.dropAt(place, Infinity)) return null;
        const pod = this.podNextDoor(place, order);
        if (pod) return { to: pod, chip: false };
        if (!order || order.planet === place.planet.id) return null;
        if (!order.urgent && this.quietFor < this.tuning.leaveQuiet) return null;
        const target = mode.map.orbitOf.get(order.planet);
        // A chip is burned for something urgent - or, where its side says so, to jump past a planet to a station nobody is minding.
        const far = Boolean(order.chip) && Math.abs(target - place.orbit) > 1;
        return { to: mode.map.planets[stepToward(place.orbit, target, order.urgent || far ? mode.jumpReach(contestant) : 1)].id, chip: order.urgent || far };
    }

    /** True while a battleship of this bot's side is on its way to the dock here, or clamped on to the station (raids.js). */
    coversRaid(place) {
        const raid = this.mode.raidAt(place);
        return Boolean(raid) && raid.faction === this.contestant.faction && raid.threatening;
    }

    /**
     * The planet one orbit away that a supply pod is at - or on its way to - if this bot is to go
     * for it: only one with nothing to do where it is (its orders keep it here, at a station of
     * its own side, and nothing has been in reach for a while), and only some of those (chance,
     * once for each pod), so that a side does not empty a planet for one crate.
     */
    podNextDoor(place, order) {
        const { mode, contestant } = this;
        const { drop } = mode.events;
        if (!drop || Math.abs(mode.map.orbitOf.get(drop.planet) - place.orbit) !== 1) return null;
        if (this.podCall.landsAt !== drop.landsAt) {
            const idle = (!order || order.planet === place.planet.id) && place.owner === contestant.faction;
            this.podCall = { landsAt: drop.landsAt, going: idle && this.rng() < this.tuning.podJumpChance };
        }
        if (!this.podCall.going || this.quietFor < this.tuning.leaveQuiet) return null;
        return mode.places.get(drop.planet).status === PLANET_STATUS.SAFE ? drop.planet : null;
    }

    /**
     * The ship of another side's pilot docked at the station here: taking it from this bot's
     * side, or in the way of this bot taking it - nobody else docks while that ship is clamped on.
     */
    intruderAt(place) {
        const occupant = this.mode.occupantOf(place);
        return occupant && occupant.faction !== this.contestant.faction ? occupant.pilot.ship : null;
    }

    /**
     * The ship to fight: first of all another side's docked at the station here, taking it;
     * otherwise whatever is hostile, hurtable, and within reach - or whoever shot this ship last.
     * The nearest one, except that a fighter near enough comes before any big ship: a capital
     * ship's guns are no place to fly into while its escorts are still about.
     *
     * A bot that flies with others (`focus`) leans towards the ship its comrades are on - their
     * locks, a person's as much as a bot's - towards a pilot's ship that is nearly done for, and
     * towards the one it is on already. Covering a comrade who is clamped on to the station
     * (`cover`, their ship) it measures from them, not from itself: what is nearest the dock is
     * what will hurt them first - and whoever is shooting at them comes before anybody.
     */
    nearestHostile(ship, world, place, cover = null) {
        const intruder = this.intruderAt(place);
        if (intruder && isValidTarget(intruder) && areHostile(ship, intruder)) return intruder;
        const { focus = null, raidFocus = null } = this.tuning;
        let best = null;
        let bestScore = Infinity;
        // (In a solar flare a bot sees no further than anybody else: World `flare`.)
        const reach = Math.min(this.tuning.engageRange, world.flare.sensorRange);
        const from = focus && cover ? cover.position : ship.position;
        // What the side's other pilots here have locked.
        const marks = focus ? this.mode.membersAt(place, this.contestant.faction).filter((member) => member !== this.contestant).map((member) => member.pilot.ship.target) : null;
        for (const other of world.ships) {
            if (!isValidTarget(other) || other.invulnerable || other.cls.kind === 'module' || !areHostile(ship, other)) continue;
            // Whoever shot this ship last counts at any distance; anybody else only within reach.
            const attacker = ship.lastAttacker === other || (focus !== null && cover !== null && cover.lastAttacker === other);
            // A pirate battleship that has not plundered the station yet is everybody's business, from anywhere at the
            // planet - its escorts or no: every second it is left alone brings it nearer the dock.
            const raider = raidFocus !== null && other.cls.kind === 'capital' && this.threatens(this.mode.raidOf(other));
            const distance = other.distanceToPoint(from, attacker || raider ? Infinity : reach);
            if (distance > reach && !attacker && !raider) continue;
            const small = other.cls.kind === 'fighter' && distance < this.tuning.fighterFirstRange;
            let score = raider ? Math.min(distance, reach) - raidFocus : small ? distance : distance + this.tuning.engageRange;
            if (focus) {
                for (const mark of marks) if (mark === other) score -= focus.comrade;
                if (other.isPlayer) score -= focus.weak * (1 - (other.hullFraction + other.shieldFraction) / 2);
                if (other === this.goal.target) score -= focus.stick;
                if (cover && cover.lastAttacker === other) score -= this.tuning.engageRange;
            }
            if (score < bestScore) {
                bestScore = score;
                best = other;
            }
        }
        return best;
    }

    /** True for a raid (raids.js) whose battleship is still on its way to plunder a station, or at it. */
    threatens(raid) {
        return Boolean(raid) && raid.threatening;
    }

    // ---- Flying --------------------------------------------------------------------------------

    fly(ship, world, dt) {
        const { controls } = this.pilot;
        controls.firePrimary = false;
        controls.fireSecondary = false;
        controls.boost = false;
        controls.roll = 0;
        this.useAbility(ship, world);
        this.useCoating(ship, world);
        switch (this.goal.kind) {
            case 'attack': this.flyAttack(ship, world, controls, dt); break;
            case 'evade':
                // Straight away from the trouble, with everything the engines have.
                controls.boost = true;
                this.steer(ship, world, scratchDesired.copy(ship.position).sub(this.goal.from.position).normalize(), controls, 1, true);
                break;
            case 'standoff': this.flyStandoff(ship, world, controls); break;
            case 'fetch': this.flyToPoint(ship, world, controls, scratchPoint.fromArray(this.goal.point)); break;
            case 'dock': this.flyToDock(ship, world, controls); break;
            case 'watch': this.flyToWatch(ship, world, controls); break;
            default:
                controls.yaw = 0;
                controls.pitch = 0;
                controls.throttleTarget = 0;
        }
    }

    /**
     * Waiting for the odds to turn: out of reach of the nearest hostile hull (`standoffRange`),
     * engines idle - and away from it, under the afterburner if it is close, when it comes nearer.
     */
    flyStandoff(ship, world, controls) {
        const { from } = this.goal;
        const distance = from.distanceToPoint(ship.position, this.tuning.standoffRange);
        if (distance >= this.tuning.standoffRange) {
            controls.yaw = 0;
            controls.pitch = 0;
            controls.throttleTarget = 0;
            return;
        }
        controls.boost = distance < this.tuning.standoffNear && ship.boost > 0.3;
        this.steer(ship, world, scratchDesired.copy(ship.position).sub(from.position).normalize(), controls, 1, true);
    }

    /** An attack run: close in firing, break away when too close, come round again. */
    flyAttack(ship, world, controls, dt) {
        const { goal, rng } = this;
        const { target } = goal;
        const distance = target.distanceToPoint(ship.position);
        this.burstLeft -= dt;
        this.torpedoIn -= dt;
        if (this.burstLeft <= 0) {
            this.bursting = !this.bursting;
            this.burstLeft = this.tuning.burst[this.bursting ? 0 : 1] * (0.7 + rng() * 0.6);
        }

        if (this.breakLeft > 0) {
            this.breakLeft -= dt;
            // Running with the shield going: that is what the afterburner is for.
            controls.boost = ship.shieldFraction < 0.5;
            this.steer(ship, world, scratchDesired.copy(this.breakDirection), controls, 1, true);
            return;
        }
        // (Too close is too close to the hull as its model shows it, too: a great hull's reaches past its hit boxes.)
        if (Math.min(distance, target.solidDistance(ship.position, this.tuning.breakDistance)) < this.tuning.breakDistance) {
            this.breakLeft = between(rng, this.tuning.breakSeconds);
            forwardOf(ship.quaternion, scratchForward);
            randomUnitVector(rng, scratchRandom);
            this.breakDirection.copy(ship.position).sub(target.position).normalize().multiplyScalar(0.35)
                .addScaledVector(scratchRandom, 0.9).addScaledVector(scratchForward, 0.7).normalize();
            return;
        }

        scratchDesired.copy(target.position).sub(ship.position).normalize();
        forwardOf(ship.quaternion, scratchForward);
        const offAxis = scratchForward.angleTo(scratchDesired);
        const beam = ship.weapons.find((weapon) => weapon.def.type === 'beam');
        const torpedoes = ship.weapons.find((weapon) => weapon.def.type === 'torpedo');
        // The beams find their own mark inside their arc: the bot only has to point roughly and hold the trigger.
        // (The Shrike's lance is fired with the same trigger, in the same bursts; it does not run dry.)
        if (beam && this.bursting && (!beam.depleted || ship.effect('lance')) && distance < playerBeamRange(ship, beam.def) * 0.95 && offAxis < (beam.def.arcDeg * Math.PI) / 180 * 0.8) {
            controls.firePrimary = true;
        }
        if (torpedoes && torpedoes.ammo > 0 && this.torpedoIn <= 0 && ship.target === target
            && distance < playerTorpedoRange(ship, torpedoes.def) * 0.8 && offAxis < 0.3) {
            controls.fireSecondary = true;
            this.torpedoIn = between(rng, this.tuning.torpedoPause);
        }
        this.steer(ship, world, scratchDesired, controls, distance > 900 ? 1 : 0.65, true);
    }

    // ---- The nano coating ---------------------------------------------------------------------

    /**
     * A bot that carries a nano coating brings it on the way a person does - by putting its
     * power to defence - when it is running from a fight with its shield down to
     * `coatingShield`, and puts its power back once it has stopped running. (Running, it does
     * not fire: nothing it does gives it away before it turns to fight again.)
     */
    useCoating(ship, world) {
        if (this.pilot.helmHeld || world.controlsLocked) return;
        const running = this.goal.kind === 'evade';
        const { nanoCoatingMode } = BATTLE_ROYALE.equipment;
        if (!running) {
            if (ship.powerMode === nanoCoatingMode) applyPilotAction(world, ship, 'power:balanced');
        } else if (ship.powerMode !== nanoCoatingMode && ship.stealth <= 0 && ship.shieldFraction < this.tuning.coatingShield
            && this.contestant.inventory.has(EQUIPMENT.NANO_COATING)) {
            applyPilotAction(world, ship, `power:${nanoCoatingMode}`);
        }
    }

    // ---- The ability button -------------------------------------------------------------------

    /**
     * Presses the ship's ability button when a person would: the dash and the cloak to get out
     * of trouble, the repair wave when its own hull or a comrade's in reach has lost enough to be
     * worth it, the breach torpedo at a target whose shield is worth taking down (and again to
     * set it off beside a target it is about to miss), the lance with a target in front of it.
     */
    useAbility(ship, world) {
        const ability = ship.ability;
        // Docked, the ship is not the bot's to throw about (as for a person: MatchServer).
        if (!ability || this.pilot.helmHeld || world.controlsLocked) return;
        const press = () => applyPilotAction(world, ship, 'ability');
        const tuning = this.tuning.ability;
        const { goal } = this;
        const { kind } = ability.def;

        if (ability.projectile?.alive) {
            const warhead = ability.projectile;
            const mark = warhead.target;
            const gap = mark?.alive ? mark.distanceToPoint(warhead.position) : Infinity;
            if (gap < tuning.detonateWithin && gap >= this.warheadGap) press();
            this.warheadGap = gap;
            return;
        }
        this.warheadGap = Infinity;
        if (ability.cooldown > 0 || ability.active > 0) return;

        if (kind === 'overdrive' || kind === 'cloak') {
            const running = goal.kind === 'evade' || (goal.kind === 'attack' && this.breakLeft > 0);
            if (running && ship.shieldFraction < tuning.dashShield) press();
            return;
        }
        if (kind === 'repair') {
            const { radius } = ability.def;
            const worthIt = (other) => other.alive && other.hullFraction <= tuning.repairHull;
            const comradeInReach = (other) => other !== ship && other.isPlayer && other.faction === ship.faction
                && other.distanceToPoint(ship.position, radius) <= radius;
            if (worthIt(ship) || world.ships.some((other) => comradeInReach(other) && worthIt(other))) press();
            return;
        }
        const target = goal.kind === 'attack' ? goal.target : null;
        if (!target || ship.target !== target || this.breakLeft > 0) return;
        const distance = target.distanceToPoint(ship.position);
        forwardOf(ship.quaternion, scratchForward);
        const offAxis = scratchForward.angleTo(scratchPoint.copy(target.position).sub(ship.position));
        if (kind === 'torpedo') {
            const def = WEAPONS[ability.def.weapon];
            if (target.maxShield > 0 && target.shieldFraction >= tuning.torpedoShield && !target.invulnerable
                && distance < playerTorpedoRange(ship, def) * tuning.torpedoRange && offAxis < tuning.torpedoOffAxis) press();
        } else if (kind === 'lance') {
            if (distance < tuning.lanceRange && offAxis < tuning.lanceOffAxis) press();
        }
    }

    /** Straight to a point in the place and through it, as fast as the ship goes: a supply pod is taken by flying up to it. */
    flyToPoint(ship, world, controls, point) {
        const distance = ship.position.distanceTo(point);
        scratchDesired.copy(point).sub(ship.position).normalize();
        controls.boost = distance > 1200 && ship.boost > 0.3;
        this.steer(ship, world, scratchDesired, controls, 1, distance > SLOW_RADIUS);
    }

    /** To the station's dock: line up on the approach lane, fly into the mouth, clamp on. */
    flyToDock(ship, world, controls) {
        const { mode, contestant } = this;
        if (contestant.dock) {
            controls.yaw = 0;
            controls.pitch = 0;
            controls.throttleTarget = 0;
            return;
        }
        const { station } = mode.placeOf(contestant);
        if (station.inRange(ship.position)) {
            // (Somebody clamped on a moment before it got here: it waits, and thinks again.)
            if (mode.dockRefusal(contestant) === null) mode.requestDock(contestant);
            else controls.throttleTarget = 0;
            return;
        }
        // The lane runs from out in the ring to the door; a ship beside or behind the door first goes out to the lane.
        const lane = scratchForward.copy(station.mouth).sub(station.berth).normalize();
        const alongLane = scratchPoint.copy(station.mouth).sub(ship.position).dot(lane);
        const offLane = scratchPoint.copy(ship.position).sub(station.mouth).addScaledVector(lane, alongLane).length();
        const linedUp = alongLane > 0 && offLane < Math.max(120, alongLane * 0.5);
        const goTo = linedUp ? station.mouth : scratchPoint.copy(station.mouth).addScaledVector(lane, -DOCK_APPROACH);
        const distance = ship.position.distanceTo(goTo);
        scratchDesired.copy(goTo).sub(ship.position).normalize();
        controls.boost = distance > 2500 && ship.boost > 0.5;
        // On the last stretch the hull beside the door is not something to shy away from.
        this.steer(ship, world, scratchDesired, controls, distance > SLOW_RADIUS ? 1 : 0.4, !linedUp || distance > SLOW_RADIUS);
    }

    /** Out to a post down the approach lane of its side's station, and stops there: anybody coming to dock has to pass it. */
    flyToWatch(ship, world, controls) {
        const { station } = this.mode.placeOf(this.contestant);
        const lane = scratchForward.copy(station.mouth).sub(station.berth).normalize();
        const post = scratchPoint.copy(station.mouth).addScaledVector(lane, -WATCH_DISTANCE);
        const distance = ship.position.distanceTo(post);
        if (distance < SLOW_RADIUS) {
            controls.yaw = 0;
            controls.pitch = 0;
            controls.throttleTarget = 0;
            return;
        }
        scratchDesired.copy(post).sub(ship.position).normalize();
        controls.boost = distance > 2500 && ship.boost > 0.5;
        this.steer(ship, world, scratchDesired, controls, distance > SLOW_RADIUS * 3 ? 1 : 0.4, true);
    }

    /**
     * Turns the stick towards `desired` (a unit direction; changed here) and sets the throttle.
     * With `avoid` the direction is first bent away from hulls and rocks, as the computer-flown
     * fleets' pilots do.
     */
    steer(ship, world, desired, controls, throttle, avoid) {
        if (avoid) avoidObstacles(world, ship, desired);
        scratchLocal.copy(desired).normalize().applyQuaternion(scratchInverse.copy(ship.quaternion).invert());
        // The nose is the ship's -z: a mark behind it (local z > 0) needs a hard turn, not a nudge.
        const behind = scratchLocal.z > 0;
        controls.yaw = behind ? (scratchLocal.x >= 0 ? 1 : -1) : clamp(scratchLocal.x * STICK_GAIN, -1, 1);
        controls.pitch = clamp(scratchLocal.y * STICK_GAIN, -1, 1);
        // A ship turning hard around slows down: it turns in less room.
        controls.throttleTarget = behind ? Math.min(throttle, 0.5) : throttle;
    }
}
