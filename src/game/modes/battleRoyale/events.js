import { Vector3 } from 'three';
import { createRng } from '../../core/math.js';
import { BR_EVENT, DROP_END } from './battleRoyaleProtocol.js';
import { isEquipment } from './equipment.js';

/**
 * Things that happen to the whole star system while a battle royale is fought
 * (BATTLE_ROYALE.events): a solar flare, a supply pod, a meteor shower. This is their timetable, and only that -
 * which event comes when, and how far along it is. What an event does to ships and pilots is
 * the rules' (BattleRoyaleMode `updateEvents`), and how it looks and sounds the presenter's.
 *
 * The timetable is kept on the collapse clock (seconds since the ships entered the system),
 * on the host's device alone; every device is told what is coming and what is on with the
 * match state (`events`, battleRoyaleState.js), and of each turn of it as a mode event
 * (BR_EVENT.FLARE_*, DROP_*, METEOR_*). They are rare: a match has `timing.count` of them, which is one -
 * drawn by chance, a flare, a pod or a shower, at a moment of chance in the middle of the match. (Were
 * there more, it would be one at a time: the next is not even drawn until the one before is
 * over, so a pilot is never asked to read two warnings at once.)
 *
 * It has random numbers of its own (from the match's seed), so a match plays out the same
 * with events as without, up to the moment the first one bites.
 */

export const MATCH_EVENT = Object.freeze({
    /** For a while every shield recharges slowly and nothing sees far. */
    FLARE: 'flare',
    /** A pod with a piece of equipment in it, for whoever gets to it first. */
    DROP: 'drop',
    /** A stream of rocks crosses the sky by one planet's station, and breaks on whatever is in its way. */
    METEORS: 'meteors',
});

const KINDS = Object.freeze(Object.values(MATCH_EVENT));
const between = (rng, [least, most]) => least + (most - least) * rng();
const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

/**
 * Of the planets a pod could drop at, the fairest: those whose distance in jumps differs least
 * between the sides - nearer ones first among equals. A pod is to be raced for, not handed over.
 * @param {number[]} orbits the planets it could drop at, as orbits
 * @param {number[][]} sides for each side with a pilot in the air, the orbits those pilots are at
 * @returns {number[]} the orbits that are equally fair (all of `orbits` when no side is flying)
 */
export function fairestOrbits(orbits, sides) {
    const flying = sides.filter((at) => at.length > 0);
    if (flying.length === 0) return [...orbits];
    let best = [];
    let bestScore = Infinity;
    for (const orbit of orbits) {
        const jumps = flying.map((at) => Math.min(...at.map((from) => Math.abs(from - orbit))));
        // The gap between the nearest side and the farthest counts before everything; then how far it is for all of them together.
        const score = (Math.max(...jumps) - Math.min(...jumps)) * 1000 + jumps.reduce((sum, hops) => sum + hops, 0);
        if (score < bestScore) {
            bestScore = score;
            best = [orbit];
        } else if (score === bestScore) {
            best.push(orbit);
        }
    }
    return best;
}

/** How many spots are tried for one clear of the rocks. */
const SPOT_TRIES = 12;
const scratchSpot = new Vector3();

/**
 * Where at a planet a pod drops out of warp: about `layout.at` in the station's own axes, give
 * or take `layout.scatter`, at the first spot tried that no rock is within `layout.clearance`
 * metres of (the clearest of them, if none is).
 * @param {{ toWorld: (local: number[], out: Vector3) => Vector3 }} station the planet's station (station.js)
 * @param {object} layout BATTLE_ROYALE.events.drop
 * @param {() => number} rng 0..1
 * @param {{ alive: boolean, position: Vector3, radius: number }[]} [rocks] the place's rocks
 * @returns {Vector3}
 */
export function dropPoint(station, layout, rng, rocks = []) {
    const best = new Vector3();
    let bestRoom = -Infinity;
    for (let attempt = 0; attempt < SPOT_TRIES; attempt++) {
        const local = layout.at.map((value, axis) => value + (rng() * 2 - 1) * layout.scatter[axis]);
        station.toWorld(local, scratchSpot);
        let room = Infinity;
        for (const rock of rocks) {
            if (rock.alive) room = Math.min(room, rock.position.distanceTo(scratchSpot) - rock.radius);
        }
        if (room > bestRoom) {
            bestRoom = room;
            best.copy(scratchSpot);
        }
        if (room >= layout.clearance) break;
    }
    return best;
}

/**
 * The timetable of a match's events. `update` moves it on and says what has just turned;
 * `flare`, `drop` and `meteors` are the event that is coming or on (one of them at most), else null:
 *   flare    { startsAt, endsAt, started }
 *   drop     { planet, item, at: [x, y, z], landsAt, leavesAt, landed }
 *   meteors  { planet, seed, at: [x, y, z], alarmAt, startsAt, endsAt, started } - `at` is the middle of
 *            the stretch of sky the stream crosses, `seed` what its rocks are made from
 *            (core/systems/meteors.js), `alarmAt` when its alarm went: the rocks are in the sky from then
 * Times are seconds on the collapse clock.
 */
export class EventDirector {
    /**
     * @param {object} params
     * @param {object} params.timing BATTLE_ROYALE.events
     * @param {number} [params.timeScale] multiplies the waits between events (a match's pace)
     * @param {number} [params.seed] for its own random numbers
     * @param {boolean} [params.enabled] false: nothing ever happens
     */
    constructor({ timing, timeScale = 1, seed = 1, enabled = true }) {
        this.timing = timing;
        this.timeScale = timeScale;
        this.enabled = enabled;
        this.rng = createRng(seed);
        /** How many events the match still has to come (the one that is coming or on is not one of them). */
        this.left = enabled ? Math.max(0, Math.floor(timing.count)) : 0;
        /** When the next event's warning sounds (never, once the match has had its events). */
        this.nextAt = this.left > 0 ? between(this.rng, timing.at) * timeScale : Infinity;
        /** The kinds still to come before both have had their turn again. */
        this.bag = [];
        this.flare = null;
        this.drop = null;
        this.meteors = null;
    }

    /** True while a flare is sweeping the system. */
    get flareOn() {
        return Boolean(this.flare?.started);
    }

    /** The pod that has dropped and waits to be taken, or null. */
    get landedDrop() {
        return this.drop?.landed ? this.drop : null;
    }

    /** The next kind of event: every kind comes once, in an order of chance, before any comes again. */
    draw() {
        if (this.bag.length === 0) {
            const bag = [...KINDS];
            for (let last = bag.length - 1; last > 0; last--) {
                const other = Math.floor(this.rng() * (last + 1));
                [bag[last], bag[other]] = [bag[other], bag[last]];
            }
            this.bag = bag;
        }
        return this.bag.shift();
    }

    /** An event is over: the wait for the next one starts, if the match is to have another. */
    rest(time) {
        this.nextAt = this.left > 0 ? time + between(this.rng, this.timing.interval) * this.timeScale : Infinity;
    }

    /**
     * Moves the timetable on to `time`.
     * @param {number} time seconds on the collapse clock
     * @param {(rng: () => number) => { planet: string, at: number[] } | null} chooseDropSite where a pod
     *        would drop right now, or null when there is nowhere for one (a flare comes instead)
     * @param {(rng: () => number) => { planet: string, at: number[] } | null} [chooseMeteorSite] the
     *        stretch of sky a meteor shower would cross right now (its planet, and the middle of it), or
     *        null when there is nowhere for one (a flare comes instead)
     * @returns {{ name: string, data: object }[]} what has just turned, in order: BR_EVENT names with their data
     */
    update(time, chooseDropSite, chooseMeteorSite = () => null) {
        const news = [];
        if (!this.enabled) return news;
        const { flare, drop, meteors, timing } = this;
        if (flare) {
            if (!flare.started && time >= flare.startsAt) {
                flare.started = true;
                news.push({ name: BR_EVENT.FLARE_START, data: { seconds: timing.flare.seconds } });
            }
            if (time >= flare.endsAt) {
                this.flare = null;
                this.rest(time);
                news.push({ name: BR_EVENT.FLARE_END, data: {} });
            }
        } else if (drop) {
            if (!drop.landed && time >= drop.landsAt) {
                drop.landed = true;
                news.push({ name: BR_EVENT.DROP_LANDED, data: { planet: drop.planet, item: drop.item, seconds: timing.drop.seconds } });
            }
            if (time >= drop.leavesAt) news.push(this.endDrop(time, DROP_END.EXPIRED));
        } else if (meteors) {
            if (!meteors.started && time >= meteors.startsAt) {
                meteors.started = true;
                news.push({ name: BR_EVENT.METEOR_START, data: { planet: meteors.planet, seconds: Math.round(meteors.endsAt - meteors.startsAt) } });
            }
            if (time >= meteors.endsAt) news.push(this.endMeteors(time));
        } else if (this.left > 0 && time >= this.nextAt) {
            this.left -= 1;
            // (Until this one is over there is no next: `rest` sets it then.)
            this.nextAt = Infinity;
            const kind = this.draw();
            const site = kind === MATCH_EVENT.DROP ? chooseDropSite(this.rng) : null;
            const stretch = kind === MATCH_EVENT.METEORS ? chooseMeteorSite(this.rng) : null;
            if (stretch) {
                const startsAt = time + timing.meteors.warning;
                this.meteors = {
                    planet: stretch.planet, seed: Math.floor(this.rng() * 0xffffffff), at: [...stretch.at],
                    alarmAt: time, startsAt, endsAt: startsAt + timing.meteors.seconds, started: false,
                };
                news.push({ name: BR_EVENT.METEOR_WARNING, data: { planet: stretch.planet, seconds: timing.meteors.warning } });
            } else if (site) {
                const item = timing.drop.cargo[Math.floor(this.rng() * timing.drop.cargo.length)];
                const landsAt = time + timing.drop.warning;
                this.drop = { planet: site.planet, item, at: [...site.at], landsAt, leavesAt: landsAt + timing.drop.seconds, landed: false };
                news.push({ name: BR_EVENT.DROP_WARNING, data: { planet: site.planet, item, seconds: timing.drop.warning } });
            } else {
                const startsAt = time + timing.flare.warning;
                this.flare = { startsAt, endsAt: startsAt + timing.flare.seconds, started: false };
                news.push({ name: BR_EVENT.FLARE_WARNING, data: { seconds: timing.flare.warning } });
            }
        }
        return news;
    }

    /**
     * The pod is gone - taken (the rules say by whom), swallowed with its planet, or its time is up.
     * @param {string} reason DROP_END
     * @returns {{ name: string, data: object } | null} the news of it (BR_EVENT.DROP_LOST), or null if there was no pod
     */
    endDrop(time, reason) {
        const { drop } = this;
        if (!drop) return null;
        this.drop = null;
        this.rest(time);
        return { name: BR_EVENT.DROP_LOST, data: { planet: drop.planet, reason } };
    }

    /**
     * The shower is over: its last rock has flown out, or its planet is no place for one any more.
     * @returns {{ name: string, data: object } | null} the news of it (BR_EVENT.METEOR_END), or null if there was no shower
     */
    endMeteors(time) {
        const { meteors } = this;
        if (!meteors) return null;
        this.meteors = null;
        this.rest(time);
        return { name: BR_EVENT.METEOR_END, data: { planet: meteors.planet } };
    }

    /** How the events stand for the match state: whole seconds, as a HUD counts them down (battleRoyaleState.js `events`). */
    describe(time) {
        const { flare, drop, meteors } = this;
        const left = (until) => Math.max(0, Math.ceil(until - time));
        return {
            flare: flare ? { in: left(flare.startsAt), left: left(flare.endsAt) - left(flare.startsAt) } : null,
            drop: drop ? { planet: drop.planet, item: drop.item, at: drop.at.map(Math.round), in: left(drop.landsAt), left: left(drop.leavesAt) - left(drop.landsAt) } : null,
            meteors: meteors ? { planet: meteors.planet, in: left(meteors.startsAt), left: left(meteors.endsAt) - left(meteors.startsAt) } : null,
        };
    }

    /** The timetable as plain data, for another device to go on from (`restore`). */
    save() {
        const { flare, drop, meteors } = this;
        return {
            left: this.left,
            // (Never is not a number another device could read: `left` says it.)
            nextAt: Number.isFinite(this.nextAt) ? this.nextAt : null,
            bag: [...this.bag],
            flare: flare && [flare.startsAt, flare.endsAt],
            drop: drop && { planet: drop.planet, item: drop.item, at: [...drop.at], landsAt: drop.landsAt, leavesAt: drop.leavesAt },
            meteors: meteors && { planet: meteors.planet, seed: meteors.seed, at: [...meteors.at], alarmAt: meteors.alarmAt, startsAt: meteors.startsAt, endsAt: meteors.endsAt },
        };
    }

    /**
     * Goes on from another device's timetable. What it says is checked as it is read; whatever
     * is missing or makes no sense is simply not there (an event is lost, never invented).
     * @param {object} data from `save`
     * @param {number} time seconds on the collapse clock, now
     * @param {(planetId: unknown) => boolean} isPlanet true for the id of a planet of this system
     */
    restore(data, time, isPlanet) {
        // (A timetable that does not say how many are left has had them all.)
        this.left = this.enabled && Number.isInteger(data?.left) ? Math.min(Math.max(0, data.left), Math.max(0, Math.floor(this.timing.count))) : 0;
        this.nextAt = this.left > 0 ? finite(data?.nextAt, time + between(this.rng, this.timing.interval) * this.timeScale) : Infinity;
        this.bag = Array.isArray(data?.bag) ? data.bag.filter((kind) => KINDS.includes(kind)).slice(0, KINDS.length) : [];
        this.flare = null;
        this.drop = null;
        this.meteors = null;
        const flare = data?.flare;
        if (Array.isArray(flare) && Number.isFinite(flare[0]) && Number.isFinite(flare[1]) && flare[1] > time) {
            // (One that is on already is on here too, without another word: every device has heard of it.)
            this.flare = { startsAt: flare[0], endsAt: flare[1], started: time >= flare[0] };
        }
        const drop = data?.drop;
        const point = Array.isArray(drop?.at) && drop.at.length === 3 && drop.at.every(Number.isFinite);
        if (!this.flare && drop && isPlanet(drop.planet) && isEquipment(drop.item) && point
            && Number.isFinite(drop.landsAt) && Number.isFinite(drop.leavesAt) && drop.leavesAt > time) {
            this.drop = { planet: drop.planet, item: drop.item, at: [...drop.at], landsAt: drop.landsAt, leavesAt: drop.leavesAt, landed: time >= drop.landsAt };
        }
        const meteors = data?.meteors;
        const middle = Array.isArray(meteors?.at) && meteors.at.length === 3 && meteors.at.every(Number.isFinite);
        if (!this.flare && !this.drop && meteors && isPlanet(meteors.planet) && middle && Number.isInteger(meteors.seed) && meteors.seed >= 0
            && [meteors.alarmAt, meteors.startsAt, meteors.endsAt].every(Number.isFinite) && meteors.endsAt > time) {
            this.meteors = {
                planet: meteors.planet, seed: meteors.seed, at: [...meteors.at],
                alarmAt: meteors.alarmAt, startsAt: meteors.startsAt, endsAt: meteors.endsAt, started: time >= meteors.startsAt,
            };
        }
    }
}
