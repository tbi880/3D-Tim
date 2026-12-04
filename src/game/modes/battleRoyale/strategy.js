import { BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { FACTION } from '../../config/gameConfig.js';
import { PLANET_STATUS } from './collapse.js';

/**
 * Where a side's computer-flown units go (BATTLE_ROYALE.strategy): its bots and the
 * reinforcements its pilots have called. Each side has a war council on the host's device
 * that, every few seconds, looks at the star system as the side's pilots can see it, lists
 * what needs doing and gives every unit a planet to be at. A bot or a squad of reinforcements
 * that is somewhere else jumps towards it - by the same rules as any pilot - and when it is
 * there does what it does anyway: fights, docks, keeps watch.
 *
 * The jobs, most pressing first:
 *   dockAlarm  another side is docked at one of the side's stations, taking it
 *   defend     hostile ships at one of its stations
 *   avenge     one of its pilots was shot down at one of its stations a moment ago
 *   rescue     one of its pilots is outnumbered where the side holds nothing
 *   escort     one of its pilots is clamped on to a station, taking it, with an enemy about or its holders on their way
 *   revive     a station to take while the side holds none and has pilots down: taking it brings them back
 *   take       a station it does not hold (outer ones first, the stargate's most of all; more for every pilot down;
 *              less for every defender in the way, more for one another side holds - the leader most of all)
 *   guard      one ship on watch at each station it holds (two at the stargate's, near the end): the most
 *              valuable one before anything but the urgent, the next before most stations to take
 * A side does not go looking for a fight it cannot hope to win (`boldness`): a unit caught in
 * one gets out, and the side's last pilot in the air keeps out of trouble until the others are
 * back - with nobody flying the side would be out of the match.
 * Every job asks for as much strength as the enemy has there and a little more; once a job
 * has that, the next unit goes to the next job - so the side spreads out over what needs
 * doing instead of piling into one place. A job further away is worth less (each jump on
 * the way costs a minute of the drive), and one that cannot be reached before the collapse
 * gets there is not offered at all - a station of the side's own no more than any other:
 * holding it is no shelter from the collapse.
 *
 * How a side goes about it depends on how it stands (`stance`). A side that is behind does not
 * slug it out: it looks for fights only where it has a clear edge, takes the stations nobody is
 * minding - one ship each, a chip burned to jump past a planet if need be - and keeps only its
 * best station under watch. A side that is ahead presses: bigger groups, braver fights, the
 * enemy's last station before any other, two on watch where the enemy is next door.
 * However it stands, nobody is sent to a fight the side has not gathered enough for
 * (`commit`): the job is dropped and its units go to the next - or, with nothing to do where
 * they are and an enemy about, to the nearest quiet planet (`regroup`).
 *
 * Only what the side could know is used: what stands where it has eyes (a pilot there, a
 * station it holds, a beacon), the alarms its pilots hear, the losses they see on the team
 * list - and what it remembers of a planet from when it last had eyes there (`memory`).
 * The planning (`planSide`) is a pure function of that picture, so it can be tested on its own.
 */

const TUNING = BATTLE_ROYALE.strategy;
/** Seconds a count of the strengths at a planet stays good for (`WarCouncil.oddsAt`). */
const ODDS_FRESH = 0.3;

export const TASK = Object.freeze({
    DOCK_ALARM: 'dockAlarm',
    DEFEND: 'defend',
    AVENGE: 'avenge',
    RESCUE: 'rescue',
    ESCORT: 'escort',
    REVIVE: 'revive',
    TAKE: 'take',
    GUARD: 'guard',
    /** Not a job but an order for the side's last pilot in the air: keep out of trouble. */
    HIDE: 'hide',
    /** Nor is this one: a unit with nothing to do where an enemy is goes to the nearest quiet planet. */
    REGROUP: 'regroup',
});

/** How a side stands against the best of the others (BATTLE_ROYALE.strategy `stance`). */
export const STANCE = Object.freeze({ BEHIND: 'behind', EVEN: 'even', AHEAD: 'ahead' });

/**
 * Jobs a unit drops everything for: it jumps the moment its drive allows, mid-fight or not, and
 * may burn an overdrive chip to get there - further in one jump, or before the drive has charged.
 */
export const URGENT_TASKS = new Set([TASK.DOCK_ALARM, TASK.DEFEND, TASK.AVENGE, TASK.RESCUE, TASK.ESCORT, TASK.REVIVE]);
/** Jobs that are fights to choose or leave alone: nobody is sent to one the side has not gathered enough for (`commit`). */
const COMMIT_TASKS = new Set([TASK.DEFEND, TASK.RESCUE, TASK.TAKE]);
const NO_STANCE = Object.freeze({});
/** What a side's stance changes (BATTLE_ROYALE.strategy `stance`): nothing while it stands level, or where stances are not kept. */
const stanceOf = (situation, tuning) => tuning.stance?.[situation.stance] ?? NO_STANCE;

/**
 * How much a ship counts for in a fight (BATTLE_ROYALE.strategy `strength`). What is bolted on
 * another ship (a mothership's gun battery) counts as part of it.
 */
export function shipStrength(ship, tuning = TUNING) {
    if (ship.isPlayer) return tuning.strength.player;
    if (ship.parent) return 0;
    const measured = tuning.strength.classes?.[ship.classId];
    if (measured !== undefined) return measured;
    return ship.cls.kind === 'capital' ? tuning.strength.capital : tuning.strength.other;
}

/**
 * What a ship counts for as it is right now: a pilot's with a battered hull for less
 * (`strength.hull` is the share that goes with the hull; a shield comes back in seconds, a hull does not).
 */
export function fightingStrength(ship, tuning = TUNING) {
    const strength = shipStrength(ship, tuning);
    const share = tuning.strength.hull ?? 0;
    return ship.isPlayer && share > 0 ? strength * (1 - share * (1 - ship.hullFraction)) : strength;
}

/**
 * The next planet on the way from orbit `from` to orbit `to`: one orbit along, or two with
 * `reach` 2 when at least two are left.
 * @returns {number} the orbit
 */
export function stepToward(from, to, reach = 1) {
    if (from === to) return from;
    const direction = Math.sign(to - from);
    return from + direction * Math.min(Math.abs(to - from), reach);
}

/** Total strength of a side's units. */
const forceOf = (situation) => situation.units.reduce((sum, unit) => sum + unit.strength, 0);

/**
 * True when a side could hope to win a fight at a place: the enemy there (or what may be
 * there, where it has no eyes) is no more than `boldness` times what it could bring - every
 * unit it has, and its people and garrison there.
 */
function canWin(place, force, tuning, boldness = tuning.boldness) {
    return (place.enemy ?? tuning.unknownEnemy) <= boldness * (force + place.friends);
}

/**
 * The jobs a side has, from its picture of the system.
 * @param {object} situation see `planSide`
 * @returns {{ planet: string, orbit: number, task: string, priority: number, need: number, enemy: number, friends: number, chip: boolean }[]}
 *          at most one per planet; `enemy` and `friends` are the strengths there as the side knows them, `chip`
 *          is true for a station an overdrive chip may be burned to reach past a planet
 */
export function listTasks(situation, tuning = TUNING) {
    const { places, front, gateOrbit, fallen = 0, holdsStation = true } = situation;
    const { priority } = tuning;
    const stance = stanceOf(situation, tuning);
    const boldness = tuning.boldness * (stance.boldness ?? 1);
    const enemyCost = (tuning.enemyCost ?? 0) * (stance.enemyCost ?? 1);
    const force = forceOf(situation);
    const unitCount = situation.units.length;
    const reachable = (place) => place.orbit <= front + tuning.maxAhead;
    const enemyAt = (place) => place.enemy ?? tuning.unknownEnemy;
    // Strength wanted at a place beyond what is there already and cannot be moved.
    const wanted = (place, overmatch = tuning.overmatch) => Math.min(tuning.maxNeed, Math.max(0, enemyAt(place) * overmatch + tuning.margin - place.friends));
    // The stations worth a watch most - the stargate's, then the outer ones - come first; only a side with more than one unit spares one for the watch first.
    const watched = places.filter((place) => place.mine && !place.swallowed).sort((a, b) => b.orbit - a.orbit);
    const watchWorth = (place) => {
        const rank = unitCount > 1 ? watched.indexOf(place) : Infinity;
        const base = rank === 0 ? priority.guardFirst : rank === 1 && !stance.thinGuard ? priority.guardSecond : priority.guard;
        return base + priority.guardPerOrbit * place.orbit;
    };
    // Enemy pilots at the next planet are one jump from the dock.
    const threatened = (place) => [places[place.orbit - 1], places[place.orbit + 1]].some((next) => next && !next.swallowed && (next.enemyPilots ?? 0) > 0);
    // Taking a station brings the side's fallen back: worth more for each, and everything while they have nowhere else to come back to.
    const stranded = fallen > 0 && !holdsStation;
    const tasks = [];
    for (const place of places) {
        // Nothing is worth doing where the collapse is about to come (or has come), the side's own station included.
        if (place.swallowed || place.safeFor <= tuning.routeMargin) continue;
        const gate = place.orbit === gateOrbit && reachable(place);
        const add = (task, worth, need, chip = false) => tasks.push({
            planet: place.id, orbit: place.orbit, task, priority: worth, need, enemy: enemyAt(place), friends: place.friends, chip,
        });
        if (place.mine) {
            // A station being taken is worth a braver fight than any other.
            if (place.beingTaken) {
                // (The ship in the dock cannot fire back: what the side must be able to beat is whoever came with it.)
                const escort = tuning.dockerDiscount ? { ...place, enemy: Math.max(0, place.enemy - tuning.dockerDiscount) } : place;
                if (canWin(escort, force, tuning, boldness * tuning.dockAlarmBoldness)) add(TASK.DOCK_ALARM, priority.dockAlarm, Math.max(tuning.dockAlarmNeed, wanted(place)));
            } else if (place.enemy > 0) {
                if (canWin(place, force, tuning, boldness)) add(TASK.DEFEND, priority.defend, Math.max(1, wanted(place)));
            } else if (place.losses > 0) {
                add(TASK.AVENGE, priority.avenge, Math.max(1, Math.min(tuning.maxNeed, place.losses)));
            } else if (place.safeFor > tuning.doomSeconds) {
                // (Guarding is not held back by the collapse's front: what the side holds, it keeps watch over.
                // A watch it already has - one of its people, its own garrison - needs no unit.)
                const watch = gate ? tuning.gateGuards : stance.guards && threatened(place) ? stance.guards : 1;
                const need = watch - place.friends;
                if (need > (tuning.guardSlack ?? 0)) add(TASK.GUARD, watchWorth(place) + (gate ? priority.gate : 0), need);
            }
            continue;
        }
        if (!canWin(place, force, tuning, boldness)) continue;
        // Outnumbered and being shot at, not merely in sight of a garrison on guard.
        const outnumbered = place.pilots > 0 && place.underFire && place.enemy > place.friends + place.units;
        if (outnumbered) add(TASK.RESCUE, priority.rescue, Math.max(1, wanted(place)));
        else if (place.docking && priority.escort !== undefined && (place.enemy > 0 || place.holder)) {
            add(TASK.ESCORT, priority.escort, Math.max(1, wanted(place)));
        } else if (stranded && place.safeFor > tuning.doomSeconds) {
            add(TASK.REVIVE, priority.revive + priority.takePerOrbit * place.orbit + priority.reviveEach * fallen, Math.max(1, wanted(place)));
        } else if (reachable(place) && place.safeFor > tuning.doomSeconds) {
            let worth = priority.take + priority.takePerOrbit * place.orbit + priority.reviveEach * fallen + (gate ? priority.gate : 0);
            // The fewer defenders, the sooner: a side takes what is least minded first.
            worth -= place.enemy === null ? (enemyCost > 0 ? tuning.unknownCost ?? 0 : 0) : enemyCost * Math.min(place.enemy, tuning.costCap ?? Infinity);
            if (place.holder) {
                worth += priority.takeHeld ?? 0;
                if (place.holder === situation.leader) worth += priority.takeLeader ?? 0;
                if (situation.stance === STANCE.AHEAD && situation.holdings?.[place.holder] === 1) worth += priority.lastStation ?? 0;
            }
            if (place.people > 0) worth += priority.withPeople ?? 0;
            if (situation.protected) worth += priority.protected ?? 0;
            // Nobody minding it (as far as the side has seen): one unit, and a chip to get there past a planet if the side needs it that badly.
            const unminded = place.enemy !== null && place.enemy < (tuning.stealMax ?? 0);
            const need = unminded ? 1 : Math.max(1, wanted(place, tuning.overmatch * (stance.overmatch ?? 1)));
            add(TASK.TAKE, worth, need, unminded && Boolean(stance.chip));
        }
    }
    return tasks;
}

/**
 * How a unit would get to a planet: the jumps, and whether the way is open. Every planet it
 * stops at on the way must still be standing when it leaves again (whoever holds its station:
 * that is no shelter), and where it is going must still be worth being at when it arrives.
 * @param {{ orbit: number, task: string }} task where to, and what for (an urgent job may burn an overdrive chip)
 * @returns {{ hops: number, eta: number } | null} null when it cannot get there in time
 */
export function route(unit, task, situation, tuning = TUNING) {
    const { places, timing } = situation;
    const distance = Math.abs(task.orbit - unit.orbit);
    if (distance === 0) return { hops: 0, eta: 0 };
    // An overdrive chip (a unit with `reach` past one orbit carries one) is only burned for
    // something urgent, on the first jump: when that jump crosses more than one orbit, or the
    // drive is still charging - the chip does not wait for the charge, and leaves it as it was.
    // (And by a side that is behind, to jump past a planet to a station nobody is minding: `chip`.)
    const overdrive = unit.reach > 1 && (URGENT_TASKS.has(task.task) ? distance > 1 || unit.readyIn > 0 : Boolean(task.chip) && distance > 1);
    let orbit = unit.orbit;
    let hops = 0;
    let time = overdrive ? 0 : unit.readyIn;
    for (;;) {
        const onChip = overdrive && hops === 0;
        orbit = stepToward(orbit, task.orbit, onChip ? unit.reach : 1);
        hops += 1;
        time += timing.spool;
        const stop = places[orbit];
        if (orbit === task.orbit) {
            // Somewhere to take or guard is only worth it with time to do so; something urgent needs less -
            // but a station taken to bring the fallen back must stand long enough for them to get away again.
            const keep = URGENT_TASKS.has(task.task) && task.task !== TASK.REVIVE ? tuning.routeMargin : tuning.doomSeconds;
            return stop.safeFor > time + keep ? { hops, eta: time } : null;
        }
        // On the way: it waits out the drive's charge there (after the chip's jump, only what was
        // left of the charge it had), and must be gone before the collapse begins.
        const leaves = onChip ? Math.max(time, unit.readyIn) : time + timing.cooldown;
        if (stop.swallowed || stop.safeFor <= leaves + tuning.routeMargin) return null;
        time = leaves;
    }
}

/**
 * Where a side's last pilot in the air lies low while the others wait to come back: somewhere
 * it can see nothing hostile - where it is, if that will do - and can reach in time.
 * (And where a unit with nothing to do in front of an enemy goes to wait: `regroup`.)
 */
function hideout(unit, situation, tuning) {
    let best = null;
    for (const place of situation.places) {
        if (place.swallowed || place.enemy !== 0) continue;
        const way = route(unit, { orbit: place.orbit, task: TASK.HIDE }, situation, tuning);
        if (!way) continue;
        const worth = (place.mine ? 1 : 0) - way.hops * 2;
        if (!best || worth > best.worth) best = { place, worth };
    }
    return best?.place ?? null;
}

/**
 * What a unit adds to a job: its strength - but a watch is a watch, however small the ship
 * that keeps it (where ships are counted at their measured strength: `strength.classes`).
 */
const weightOf = (unit, task, tuning) => (task.task === TASK.GUARD && tuning.strength.classes ? Math.max(1, unit.strength) : unit.strength);

/**
 * Hands the jobs out: every unit that is bound somewhere stays bound, the side's last pilot in
 * the air lies low, and each of the rest gets the job worth most to it that is still short.
 * @returns {{ orders: Map, filled: Map, free: object[] }} `filled`: strength given to each job; `free`: the units that had a choice
 */
function assign(situation, tasks, tuning) {
    const byPlanet = new Map(tasks.map((task) => [task.planet, task]));
    const filled = new Map(tasks.map((task) => [task, 0]));
    const orders = new Map();
    const order = (unit, planet, task, urgent = URGENT_TASKS.has(task), chip = false) => orders.set(unit.key, chip ? { planet, task, urgent, chip } : { planet, task, urgent });
    const give = (unit, task) => {
        order(unit, task.planet, task.task, undefined, task.chip && unit.reach > 1);
        filled.set(task, filled.get(task) + weightOf(unit, task, tuning));
    };
    const free = [];
    for (const unit of situation.units) {
        if (unit.fixed === null || unit.fixed === undefined) {
            free.push(unit);
            continue;
        }
        const task = byPlanet.get(unit.fixed) ?? null;
        order(unit, unit.fixed, task?.task ?? null);
        if (task) filled.set(task, filled.get(task) + weightOf(unit, task, tuning));
    }
    const choosing = [...free];

    // The side's last pilot in the air keeps out of trouble until the others are back: with
    // nobody flying, the side would be out of the match. (With no station to come back to,
    // the others can only be brought back by taking one, and that is worth the risk.)
    const pilots = free.filter((unit) => !unit.squad);
    // (Not where nobody is ever out of the match: `lieLow` false, conquest.)
    if (tuning.lieLow !== false && situation.flying === 1 && situation.fallen > 0 && situation.holdsStation && pilots.length === 1) {
        const [last] = pilots;
        const hiding = hideout(last, situation, tuning);
        if (hiding) {
            order(last, hiding.id, TASK.HIDE, true);
            free.splice(free.indexOf(last), 1);
        }
    }

    const pairs = [];
    for (const unit of free) {
        for (const task of tasks) {
            const way = route(unit, task, situation, tuning);
            if (!way) continue;
            let worth = task.priority - tuning.hopCost * way.hops;
            if (unit.current === task.planet) worth += tuning.stickiness;
            // Reinforcements cannot dock: the watch is theirs before a pilot's, a station to take a pilot's before theirs.
            if (unit.squad && (task.task === TASK.TAKE || task.task === TASK.REVIVE)) worth -= tuning.squadTake;
            if (unit.squad && task.task === TASK.GUARD) worth += tuning.squadGuard;
            pairs.push({ unit, task, worth });
        }
    }
    // Best first; ties go the same way every time (the plan is the host's alone, but tests like it steady).
    pairs.sort((a, b) => b.worth - a.worth || a.task.orbit - b.task.orbit || (a.unit.key < b.unit.key ? -1 : 1));
    for (const { unit, task } of pairs) {
        if (orders.has(unit.key) || filled.get(task) >= task.need) continue;
        give(unit, task);
    }
    // Whoever is left over goes where it adds most, every job's need being met already.
    for (const unit of free) {
        if (orders.has(unit.key)) continue;
        let best = null;
        for (const pair of pairs) {
            if (pair.unit !== unit) continue;
            const worth = pair.worth - (filled.get(pair.task) >= pair.task.need ? tuning.overflow : 0);
            if (!best || worth > best.worth) best = { task: pair.task, worth };
        }
        if (best) give(unit, best.task);
    }
    return { orders, filled, free: choosing };
}

/**
 * Gives a side's units their planets.
 * @param {object} situation the side's picture of the system:
 *   places   one per orbit, innermost first: { id, orbit, mine, swallowed, safeFor (seconds until it starts
 *            to fall in: Infinity if never, 0 once it has), beingTaken, enemy (hostile strength, null where
 *            the side has no eyes and never had), friends (strength of the side there that takes no orders: people, the
 *            side's garrison), units (strength of the side's units there), pilots (the side's pilots there,
 *            bots included), underFire (one of them was hit just now), losses (strength the side has lost there lately);
 *            and, where the side keeps them: enemyPilots (of `enemy`, the pilots' share), holder (the other
 *            side that holds the station, as far as this one knows; null for nobody), docking (a pilot of the
 *            side is clamped on, taking it), people (the side's people there) }
 *   front    the innermost orbit still standing; gateOrbit the stargate's
 *   flying   the side's pilots in the air (people too); fallen those who are down and may come back;
 *            holdsStation whether it holds any station for them to come back to (not one about to be swallowed)
 *   stance   how it stands (STANCE; level when not given); leader the other side doing best; holdings stations
 *            each other side holds, as far as this one knows; protected true while taking a station pays it double
 *   timing   { cooldown, spool } of a jump drive
 *   units    { key, orbit, readyIn (seconds until its drive is charged), reach (orbits its next jump may
 *            cross: more than one with an overdrive chip aboard, which does not wait for the charge), strength, squad (true for reinforcements), current (the planet it was last given),
 *            fixed (a planet it is bound to whatever happens: where it is jumping, docked or called to) }
 * @returns {{ orders: Map<string, { planet: string, task: string | null, urgent: boolean, chip?: boolean }>, tasks: object[] }}
 *          a unit with no order stays where it is; an urgent order is one to go at once, mid-fight or not;
 *          `chip` allows an overdrive chip to be burned on the way to a job that is not urgent
 */
export function planSide(situation, tuning = TUNING) {
    let tasks = listTasks(situation, tuning);
    const commit = stanceOf(situation, tuning).commit ?? tuning.commit ?? 0;
    let plan = assign(situation, tasks, tuning);
    // Nobody is sent to a fight the side has not gathered enough for: the least pressing such
    // job is dropped and its units go to the next, until every fight left is one to go to.
    const short = (task) => COMMIT_TASKS.has(task.task) && task.enemy > 0 && plan.filled.get(task) > 0
        && plan.filled.get(task) + task.friends < commit * task.enemy;
    for (let round = 0; commit > 0 && round < 8; round++) {
        const dropped = tasks.filter(short).sort((a, b) => a.priority - b.priority)[0];
        if (!dropped) break;
        tasks = tasks.filter((task) => task !== dropped);
        plan = assign(situation, tasks, tuning);
    }
    const { orders, free } = plan;
    const byPlanet = new Map(tasks.map((task) => [task.planet, task]));

    // A unit caught where its side cannot hope to win - no job there for it - gets out at once.
    const force = forceOf(situation);
    const boldness = tuning.boldness * (stanceOf(situation, tuning).boldness ?? 1);
    for (const unit of free) {
        const here = situation.places[unit.orbit];
        if (byPlanet.has(here.id) || !(here.enemy > 0)) continue;
        const outmatched = !canWin(here, force, tuning, boldness) || (commit > 0 && here.units + here.friends < commit * here.enemy);
        if (!outmatched) continue;
        const given = orders.get(unit.key);
        if (given && given.planet !== here.id) given.urgent = true;
        else if (!given && tuning.commit !== undefined) {
            // Nothing for it anywhere: to the nearest quiet planet, to wait for the others.
            const quiet = hideout(unit, situation, tuning);
            if (quiet && quiet.id !== here.id) orders.set(unit.key, { planet: quiet.id, task: TASK.REGROUP, urgent: true });
        }
    }
    return { orders, tasks };
}

/**
 * One side's war council: it keeps the side's picture of the system up to date on its own
 * slow beat (`planInterval`, each side on a different one) and hands out the orders.
 */
export class WarCouncil {
    /**
     * @param {object} mode the battle royale's rules (BattleRoyaleMode)
     * @param {string} faction
     * @param {number} firstIn seconds until it first plans
     */
    constructor(mode, faction, firstIn = 0) {
        this.mode = mode;
        this.faction = faction;
        this.planIn = firstIn;
        /** @type {Map<string, { planet: string, task: string | null }>} by unit key (a bot's player id, a squad's key) */
        this.orders = new Map();
        /** The jobs of the last plan. */
        this.tasks = [];
        /** The side's pilots and reinforcements lost lately: { planet, at, strength }. */
        this.losses = [];
        /** What the side last saw at each planet it has had eyes on: planet id -> { at, garrison, pilots, holder }. */
        this.sightings = new Map();
        /** How the side stands (STANCE): kept from one plan to the next, so it does not change its mind on a hair. */
        this.stance = STANCE.EVEN;
        /** The strengths at each planet as of a moment ago (`oddsAt`): planet id -> { at, friends, enemy }. */
        this.odds = new Map();
        /** Tuning in place of the mode's (a measurement that flies one side the old way). */
        this.override = null;
    }

    /** The numbers this council plans by: the mode's (BATTLE_ROYALE.strategy, or conquest's). */
    get tuning() {
        return this.override ?? this.mode?.strategyTuning ?? TUNING;
    }

    update(dt) {
        this.planIn -= dt;
        if (this.planIn > 0) return;
        this.planIn = this.tuning.planInterval;
        this.plan();
    }

    /** Plans now. */
    plan() {
        const units = this.mode.unitsOf(this.faction);
        if (units.length === 0) {
            this.orders = new Map();
            this.tasks = [];
            return;
        }
        const plan = planSide(this.survey(units), this.tuning);
        this.orders = plan.orders;
        this.tasks = plan.tasks;
    }

    /** The planet a unit is to be at and why, or null (it stays where it is). */
    orderFor(key) {
        return this.orders.get(key) ?? null;
    }

    /** One of the side's ships was lost at `place`: there is trouble there. */
    noteLoss(place, ship) {
        const { time } = this.mode.server;
        this.losses = this.losses.filter((loss) => time - loss.at < this.tuning.lossMemory);
        this.losses.push({ planet: place.planet.id, at: time, strength: shipStrength(ship, this.tuning) });
    }

    /**
     * Of the stations a pilot of the side who is down may come back at, the one nearest the
     * most pressing job - so a bot shot down defending comes back next door - or, with
     * nothing pressing, the first one offered.
     */
    respawnPick(stations) {
        const urgent = this.tasks.filter((task) => URGENT_TASKS.has(task.task)).sort((a, b) => b.priority - a.priority)[0];
        if (!urgent || stations.length === 0) return stations[0] ?? null;
        let best = stations[0];
        for (const place of stations) {
            if (Math.abs(place.orbit - urgent.orbit) < Math.abs(best.orbit - urgent.orbit)) best = place;
        }
        return best;
    }

    /**
     * The strengths at a planet right now, as a pilot of the side who is there sees them:
     * `friends` everything of the side's (its pilots as they are - a battered hull counts for
     * less -, its garrison, its reinforcements), `enemy` everything hostile that is not hidden,
     * `garrison` the share of that which no pilot flies.
     * Counted afresh at most every `ODDS_FRESH` seconds: the side's bots there all ask.
     */
    oddsAt(place) {
        const { time } = this.mode.server;
        const id = place.planet.id;
        const last = this.odds.get(id);
        if (last && time - last.at < ODDS_FRESH && time >= last.at) return last;
        const { tuning, faction } = this;
        const odds = { at: time, friends: 0, enemy: 0, garrison: 0 };
        for (const ship of place.zone.world.ships) {
            if (!ship.alive || ship.faction === FACTION.NEUTRAL || ship.invulnerable) continue;
            if (ship.faction === faction) odds.friends += fightingStrength(ship, tuning);
            else if (!ship.cloaked) {
                const strength = fightingStrength(ship, tuning);
                odds.enemy += strength;
                if (!ship.isPlayer) odds.garrison += strength;
            }
        }
        this.odds.set(id, odds);
        return odds;
    }

    /**
     * How the side stands against the best of the others (`stance`): its standing over theirs,
     * with a little slack before it changes its mind again.
     * @param {Record<string, number>} standings by side, of the sides still in the match
     * @returns {{ stance: string, leader: string | null }} `leader`: the other side that stands best
     */
    takeStock(standings) {
        const tuning = this.tuning.stance;
        let leader = null;
        for (const side of Object.keys(standings)) {
            if (side !== this.faction && (leader === null || standings[side] > standings[leader])) leader = side;
        }
        if (!tuning || leader === null) {
            this.stance = STANCE.EVEN;
            return { stance: this.stance, leader };
        }
        const mine = standings[this.faction] ?? 0;
        const ratio = standings[leader] > 0 ? mine / standings[leader] : Infinity;
        const { behindBelow, aheadAbove, slack } = tuning;
        if (this.stance === STANCE.BEHIND ? ratio < behindBelow + slack : ratio < behindBelow) this.stance = STANCE.BEHIND;
        else if (this.stance === STANCE.AHEAD ? ratio > aheadAbove - slack : ratio > aheadAbove) this.stance = STANCE.AHEAD;
        else this.stance = STANCE.EVEN;
        return { stance: this.stance, leader };
    }

    /** The side's picture of the system (see planSide), from what its pilots can know. */
    survey(units = this.mode.unitsOf(this.faction)) {
        const { mode, faction, tuning } = this;
        const { time } = mode.server;
        const { memory = null } = tuning;
        this.losses = this.losses.filter((loss) => time - loss.at < tuning.lossMemory);
        const unitShips = new Set();
        for (const unit of units) for (const ship of unit.ships) unitShips.add(ship);

        let front = mode.map.count - 1;
        const holdings = {};
        const places = [...mode.places.values()].map((place) => {
            const status = place.status;
            if (status !== PLANET_STATUS.SWALLOWED) front = Math.min(front, place.orbit);
            const wait = mode.clock.secondsToChange(place.orbit);
            const seen = mode.sideSees(place, faction);
            let enemy = 0;
            let enemyPilots = 0;
            let friends = 0;
            let unitStrength = 0;
            for (const ship of place.zone.world.ships) {
                if (!ship.alive || ship.faction === FACTION.NEUTRAL || ship.invulnerable) continue;
                // (A side that remembers what it saw is one that only counts what can be seen: not a ship under a coating.)
                if (memory && ship.faction !== faction && ship.cloaked) continue;
                const strength = fightingStrength(ship, tuning);
                if (ship.faction !== faction) {
                    enemy += strength;
                    if (ship.isPlayer) enemyPilots += strength;
                } else if (unitShips.has(ship)) unitStrength += strength;
                else friends += strength;
            }
            const members = mode.membersAt(place, faction);
            const losses = this.losses.filter((loss) => loss.planet === place.planet.id).reduce((sum, loss) => sum + loss.strength, 0);
            const occupant = mode.occupantOf(place);
            // Who holds a station is known where the side has eyes - or to everybody, where that is the score (conquest).
            let holder = seen || mode.ownersKnown ? (place.owner && place.owner !== faction ? place.owner : null) : undefined;
            // Where the side has no eyes its pilots know neither who is there nor - beyond its own - who holds what:
            // only what they saw when they last looked. The garrison will be as it was; the pilots will have moved on.
            let known = seen ? enemy : null;
            let knownPilots = seen ? enemyPilots : 0;
            if (memory && seen) this.sightings.set(place.planet.id, { at: time, garrison: enemy - enemyPilots, pilots: enemyPilots, holder });
            else if (memory) {
                const last = this.sightings.get(place.planet.id);
                if (last) {
                    knownPilots = last.pilots * Math.max(0, 1 - (time - last.at) / memory.pilots);
                    known = last.garrison + knownPilots;
                    holder ??= last.holder;
                }
            }
            if (holder) holdings[holder] = (holdings[holder] ?? 0) + 1;
            return {
                id: place.planet.id,
                orbit: place.orbit,
                mine: place.owner === faction,
                swallowed: status === PLANET_STATUS.SWALLOWED,
                safeFor: status === PLANET_STATUS.SAFE ? wait ?? Infinity : 0,
                beingTaken: place.owner === faction && mode.beingTaken(place),
                enemy: known,
                enemyPilots: knownPilots,
                friends: seen ? friends : 0,
                units: unitStrength,
                pilots: members.length,
                people: members.filter((member) => !member.pilot.bot).length,
                underFire: members.some((member) => place.zone.world.time - member.pilot.ship.lastDamagedAt < tuning.underFireSeconds),
                losses,
                holder: holder ?? null,
                docking: Boolean(occupant) && occupant.faction === faction && place.owner !== faction,
            };
        });
        const fallen = [...mode.contestants.values()].filter((contestant) => contestant.faction === faction && !contestant.alive
            && !contestant.pilot.gone && contestant.respawnAt !== null).length;
        const mine = places.filter((place) => place.mine && !place.swallowed).length;
        const standings = {};
        for (const side of mode.sidesAtStart) {
            if (!mode.outSides.has(side)) standings[side] = mode.standing(side, side === faction ? mine : holdings[side] ?? 0, tuning);
        }
        const { stance, leader } = this.takeStock(standings);
        return {
            places,
            front,
            gateOrbit: mode.map.count - 1,
            flying: [...mode.contestants.values()].filter((contestant) => contestant.faction === faction && contestant.alive && !contestant.pilot.gone).length,
            fallen,
            holdsStation: mode.holdsStation(faction),
            stance,
            leader,
            holdings,
            protected: mode.captureShare(faction) > 1,
            timing: { cooldown: mode.jumpCooldownOf(faction), spool: BATTLE_ROYALE.jump.spool },
            units: units.map((unit) => this.describeUnit(unit, time)),
        };
    }

    /**
     * A unit as planSide wants it. One that is jumping is bound to where it was going - the
     * end of its way, not the stop it is jumping to - so the job it is on its way to stays its.
     */
    describeUnit(unit, time) {
        const described = unit.describe(time, this.tuning);
        const current = this.orders.get(unit.key)?.planet ?? null;
        if (unit.jump && current !== null) {
            const { orbitOf } = this.mode.map;
            const ahead = Math.sign(orbitOf.get(unit.jump.to) - described.orbit) === Math.sign(orbitOf.get(current) - described.orbit);
            if (ahead) described.fixed = current;
        }
        return { ...described, current };
    }
}
