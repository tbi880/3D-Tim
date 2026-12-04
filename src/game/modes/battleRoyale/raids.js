import { Vector3 } from 'three';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { courseDone, courseSeconds } from '../../core/systems/aiPilot.js';
import { PLANET_STATUS } from './collapse.js';
import { garrisonGroup } from './garrisons.js';

/**
 * A pirate's raid on a station (BATTLE_ROYALE.raid): the battleship that answers a pirate
 * pilot's call for reinforcements. (The fighters that come with it are a squad like any other
 * side's reinforcements: squads.js.)
 *
 * The battleship drops out of warp on the lane to the station's dock and flies straight down
 * it - nobody steers it (core/systems/aiPilot.js: `ai.mode` 'course'); its turrets fight for
 * themselves - to stop with its bow just short of the dock's mouth. There it clamps on, and
 * a few seconds later the station is the pirates', and plundered (the rules: BattleRoyaleMode
 * `plunder`). No battleship is called to a station the pirates hold; one whose station they
 * take themselves while it is on its way only guards it - until another side takes it. One
 * battleship takes one station once; after that it stays where it is, a fort by the dock, for
 * as long as it lasts - and its wreck is worth nothing to anybody any more.
 *
 * Its ship carries the raid's tag (`raid:<id>`), so a checkpoint's ship finds its raid again.
 */

const RAID_TAG_PREFIX = 'raid:';
export const raidTag = (id) => `${RAID_TAG_PREFIX}${id}`;

/** The raid number in a ship's tags, or null. */
export function raidIdOf(ship) {
    for (const tag of ship.tags) {
        if (!tag.startsWith(RAID_TAG_PREFIX)) continue;
        const id = Number(tag.slice(RAID_TAG_PREFIX.length));
        if (Number.isInteger(id) && id > 0) return id;
    }
    return null;
}

export const RAID_STAGE = Object.freeze({
    /** On its way down the lane. */
    RUN: 'run',
    /** At the dock of a station its own side has taken meanwhile: nothing to take (yet). */
    GUARD: 'guard',
    /** Clamped on: the station is plundered when the seconds are up. */
    DOCKING: 'docking',
    /** It has taken the station and plundered it (or the station is gone): it only fights now. */
    DONE: 'done',
});
const STAGES = Object.freeze(Object.values(RAID_STAGE));

const scratchLane = new Vector3();

/**
 * The battleship's course at a station: where it drops out of warp (`from`), where it stops
 * (`to`: its middle, so that its bow stands `layout.standoff` metres short of the dock's
 * mouth), and the way it faces all along (`lane`: into the dock). The run is as long as the
 * ship needs `layout.run` seconds for, getting under way and braking included.
 * @param {import('./station.js').Station} station
 * @param {object} layout BATTLE_ROYALE.raid.flagship
 */
export function flagshipCourse(station, layout) {
    const cls = SHIP_CLASSES[layout.classId];
    const halfLength = Math.max(...cls.hitBoxes.map(([, , cz, , , hz]) => Math.abs(cz) + hz));
    // The dock's mouth is in the station's +z; its lane runs along +z into it.
    const lane = scratchLane.set(0, 0, 1).applyQuaternion(station.ship.quaternion).normalize().clone();
    const to = station.mouth.clone().addScaledVector(lane, -(layout.standoff + halfLength));
    const { maxSpeed, acceleration } = cls;
    const length = Math.max(0, maxSpeed * layout.run - (maxSpeed * maxSpeed) / acceleration);
    return { from: to.clone().addScaledVector(lane, -length), to, lane, length, halfWidth: Math.max(...cls.hitBoxes.map(([cx, , , hx]) => Math.abs(cx) + hx)) };
}

/** Puts a ship (new, or found again in a checkpoint) on the course to its station's dock. */
export function setCourse(ship, course) {
    ship.ai.mode = 'course';
    ship.ai.course = { to: course.to.clone(), facing: course.lane.clone() };
}

export class Raid {
    /**
     * @param {object} params
     * @param {number} params.id
     * @param {string} params.faction the side it raids for (the pirates)
     * @param {string | null} params.caller the id of the player who called it
     * @param {object} params.place where (BattleRoyaleMode's Place)
     * @param {object} params.ship the battleship
     * @param {string} [params.stage] RAID_STAGE
     * @param {number | null} [params.dockLeft] seconds of docking left (while DOCKING)
     */
    constructor({ id, faction, caller, place, ship, stage = RAID_STAGE.RUN, dockLeft = null }) {
        this.id = id;
        this.faction = faction;
        this.caller = caller;
        this.place = place;
        this.ship = ship;
        this.stage = stage;
        this.dockLeft = dockLeft;
    }

    get alive() {
        return this.ship.alive;
    }

    /** Seconds until the battleship is at the dock (0 once it is). */
    get eta() {
        return this.stage === RAID_STAGE.RUN ? courseSeconds(this.ship) : 0;
    }

    /** True while it still means to take the station: on its way, or clamped on. (Shot down now, its wreck gives up one of the spoils.) */
    get threatening() {
        return this.stage === RAID_STAGE.RUN || this.stage === RAID_STAGE.DOCKING;
    }

    /** True while there is a station here for it to take, or to come to. */
    stationStands() {
        return this.place.status !== PLANET_STATUS.SWALLOWED && this.place.station.ship.alive;
    }

    /**
     * Once per server frame. `layout` is BATTLE_ROYALE.raid.flagship.
     * @returns {string | null} what has just happened, for the rules to tell and act on: 'docking'
     *   (it has clamped on), 'released' (it let go: the station is its own side's now), 'plunder'
     *   (the seconds are up) - or null
     */
    update(dt, layout) {
        const { ship, place } = this;
        if (!ship.alive || this.stage === RAID_STAGE.DONE) return null;
        if (!this.stationStands()) {
            this.stage = RAID_STAGE.DONE;
            this.dockLeft = null;
            return null;
        }
        if (this.stage === RAID_STAGE.RUN) {
            // A place nobody is at stands still: its battleship comes down the lane all the same.
            if (!place.zone.active) this.glide(dt);
            if (!courseDone(ship)) return null;
            // At the dock: on guard for a moment - and, at a station that is not its own side's, clamped on in the same breath.
            this.stage = RAID_STAGE.GUARD;
        }
        const own = place.owner === this.faction;
        if (this.stage === RAID_STAGE.GUARD) {
            if (own) return null;
            this.stage = RAID_STAGE.DOCKING;
            this.dockLeft = layout.dock;
            return 'docking';
        }
        // Clamped on - and the station has become its own side's meanwhile: there is nothing to plunder.
        if (own) {
            this.stage = RAID_STAGE.GUARD;
            this.dockLeft = null;
            return 'released';
        }
        this.dockLeft -= dt;
        if (this.dockLeft > 0) return null;
        this.stage = RAID_STAGE.DONE;
        this.dockLeft = null;
        return 'plunder';
    }

    /** Moves the battleship along its course by itself, at its speed (a place that is not being simulated). */
    glide(dt) {
        const { ship } = this;
        // (Its drop out of warp is not played to nobody either.)
        ship.warpTimer = 0;
        const { to } = ship.ai.course;
        const left = ship.position.distanceTo(to);
        const step = ship.cls.maxSpeed * dt;
        if (left <= step) {
            ship.position.copy(to);
            ship.speed = 0;
            ship.velocity.set(0, 0, 0);
        } else {
            ship.position.lerp(to, step / left);
        }
    }

    /** As a player's map and HUD are told of it (battleRoyaleState.js `raid` of a planet). */
    describe() {
        return {
            faction: this.faction,
            stage: this.stage,
            in: Math.ceil(this.eta),
            dock: this.stage === RAID_STAGE.DOCKING ? Math.max(0, Math.ceil(this.dockLeft)) : null,
        };
    }

    save() {
        return { id: this.id, faction: this.faction, caller: this.caller, stage: this.stage, dockLeft: this.dockLeft };
    }
}

/**
 * The raids of a match rebuilt from a checkpoint: every battleship that carries a raid's tag,
 * wherever it is, with what the checkpoint says of its raid (one it says nothing of is taken to
 * be on its way still) - back on its course.
 * @param {object} mode BattleRoyaleMode with its places rebuilt
 * @param {object[]} saved Raid.save()'s, as the checkpoint has them (unchecked)
 * @param {object} layout BATTLE_ROYALE.raid.flagship
 * @returns {Raid[]}
 */
export function restoreRaids(mode, saved, layout) {
    const savedById = new Map((Array.isArray(saved) ? saved : []).filter((entry) => Number.isInteger(entry?.id)).map((entry) => [entry.id, entry]));
    const raids = [];
    for (const place of mode.places.values()) {
        for (const ship of place.zone.world.ships) {
            const id = ship.alive && ship.classId === layout.classId ? raidIdOf(ship) : null;
            if (id === null || raids.some((raid) => raid.id === id)) continue;
            const data = savedById.get(id) ?? {};
            const stage = STAGES.includes(data.stage) ? data.stage : RAID_STAGE.RUN;
            const docking = stage === RAID_STAGE.DOCKING;
            if (place.station.ship.alive) setCourse(ship, flagshipCourse(place.station, layout));
            raids.push(new Raid({
                id, faction: ship.faction, caller: typeof data.caller === 'string' ? data.caller : null, place, ship,
                stage: place.station.ship.alive ? stage : RAID_STAGE.DONE,
                dockLeft: docking ? Math.min(layout.dock, Math.max(0, Number.isFinite(data.dockLeft) ? data.dockLeft : layout.dock)) : null,
            }));
        }
    }
    return raids.sort((a, b) => a.id - b.id);
}

/** Where the group of a raid's battleship is listed (the same as its side's other computer-flown ships). */
export const raidGroup = garrisonGroup;
