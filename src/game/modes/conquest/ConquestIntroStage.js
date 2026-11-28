import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE, PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { CONQUEST } from '../../config/conquest.js';
import { FACTION } from '../../config/gameConfig.js';
import { SECTORS } from '../../config/sectors.js';
import { GAME_EVENTS } from '../../core/EventBus.js';
import { destroyShip } from '../../core/systems/damage.js';
import { t } from '../../i18n/index.js';
import { IntroStage } from '../battleRoyale/introStage.js';
import { STATION_TAG, stationPose } from '../battleRoyale/station.js';
import { Arrival, CONQUEST_ACT, Standoff } from './conquestShow.js';

const scratchPosition = new Vector3();
const scratchQuaternion = new Quaternion();

/**
 * Puts a ship that drops out of warp on a stage where it belongs this frame. Nothing is
 * simulated on a stage, so its arrival is counted down here: for `seconds` it is a streak
 * coming in (scene/ShipsLayer.jsx draws it from `warpTimer`), and the moment it stops there is
 * the flash of it, as when any ship arrives.
 * @param {import('../../core/World.js').World} world
 * @param {import('../../core/Ship.js').Ship | null} ship the ship, once it is on the stage
 * @param {() => import('../../core/Ship.js').Ship} spawn puts it there
 * @param {{ due: boolean, left: number }} moment whether its arrival has begun, and the seconds until it stops
 * @param {number} seconds how long an arrival's streak lasts
 * @param {Vector3} position where it stops
 * @param {Quaternion} quaternion how it is turned
 * @returns {import('../../core/Ship.js').Ship | null}
 */
export function bringIn(world, ship, spawn, { due, left }, seconds, position, quaternion) {
    if (!due) return ship;
    let arrived = ship;
    if (!arrived) {
        arrived = spawn();
        arrived.speed = 0;
        if (left > 0) {
            arrived.warpDuration = seconds;
            arrived.warpTimer = left;
            world.events.emit(GAME_EVENTS.WARP_IN_STARTED, { ship: arrived, duration: seconds });
        }
    }
    arrived.position.copy(position);
    arrived.quaternion.copy(quaternion);
    if (arrived.alive && arrived.warpTimer > 0) {
        arrived.warpTimer = left;
        if (left <= 0) world.events.emit(GAME_EVENTS.WARP_FLASH, { position: arrived.position.clone(), size: arrived.boundingRadius, quaternion: arrived.quaternion.clone(), ship: arrived });
    }
    return arrived;
}

/**
 * The story before a conquest match on one device's stage (the choreography is
 * conquestShow.js): the evacuation's stage (modes/battleRoyale/introStage.js - the host's
 * clock, the wish to skip, the eye, the road across the system) with conquest's own first
 * and last acts, and its own word under a station's ring: it is being mined.
 */
export class ConquestIntroStage extends IntroStage {
    /**
     * @param {object} options
     * @param {import('../../net/match/ClientMatch.js').ClientMatch} options.client
     * @param {import('../../state/GameSession.js').GameSession} options.session
     */
    constructor({ client, session }) {
        super({ client, session, timing: CONQUEST.intro });
        this.stages[CONQUEST_ACT.ARRIVAL] = this.stageArrival;
        this.stages[CONQUEST_ACT.RIVALS] = this.stageRivals;
        this.plays[CONQUEST_ACT.ARRIVAL] = this.playArrival;
        this.plays[CONQUEST_ACT.RIVALS] = this.playRivals;
    }

    /** A ring at a station in the colour of the player's own side, with the word for a station that is at work for it. */
    markAt(position, radius) {
        return { position, radius, progress: 0, taken: 0, color: SIDE_COLORS[this.ownSide()], label: t('mp.conquest.intro.mining') };
    }

    /** Act one's stage: the system's sky, and nothing in it yet - the side's ships are put there as they arrive. */
    stageArrival() {
        const { client, timing } = this;
        client.takeStage(timing.arrival.sectorId);
        const show = new Arrival({ timing: timing.arrival, side: this.ownSide() });
        return { show, eye: this.spawnEye(), ships: show.ships.map(() => null) };
    }

    playArrival(elapsed) {
        const { world } = this.session;
        const { show, eye, ships } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        show.ships.forEach(({ classId, faction }, index) => {
            const moment = show.placeShip(index, elapsed, scratchPosition, scratchQuaternion);
            ships[index] = bringIn(world, ships[index], () => world.spawnShip(classId, { faction, local: false }), moment, show.timing.warp, scratchPosition, scratchQuaternion);
        });
        world.screenFade = show.fade(elapsed);
    }

    /** Act three's stage: a station the side holds and is mining, its ships on guard there - the others' are put there as they arrive. */
    stageRivals() {
        const { client, session, timing } = this;
        const { world } = session;
        const { sectorId } = STAR_SYSTEM.planets.find((planet) => planet.id === timing.rivals.planet);
        client.takeStage(sectorId);

        const stationAt = stationPose(SECTORS[sectorId].playerStart, BATTLE_ROYALE.station);
        world.spawnShip(BATTLE_ROYALE.station.classId, {
            faction: FACTION.NEUTRAL, position: stationAt.position, quaternion: stationAt.quaternion.toArray(),
            tags: [STATION_TAG], invulnerable: true, targetable: false,
        });
        const show = new Standoff({ station: stationAt, timing: timing.rivals, warp: timing.warp, holder: this.ownSide(), sides: PLAYER_FACTIONS });
        const ships = show.ships.map(({ classId, faction, own }) => (own ? world.spawnShip(classId, { faction, local: false }) : null));
        // The station is the side's: its ring is whole round it for the whole act.
        world.captureMarks.push(Object.assign(this.markAt(show.mark.position, show.mark.radius), { progress: 1, taken: 1 }));
        return { show, eye: this.spawnEye(), ships };
    }

    playRivals(elapsed) {
        const { session } = this;
        const { world } = session;
        const { show, eye, ships } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        show.ships.forEach(({ classId, faction }, index) => {
            const moment = show.placeShip(index, elapsed, scratchPosition, scratchQuaternion);
            const ship = ships[index] = bringIn(world, ships[index], () => world.spawnShip(classId, { faction, local: false }), moment, show.timing.others.warp, scratchPosition, scratchQuaternion);
            if (!ship?.alive) return;
            // Holding station: engines idling.
            ship.speed = 0;
            if (moment.fallen) destroyShip(world, ship, null, { shown: true });
        });
        // (Nothing is simulated on a stage: the beams of a frame are whatever is put here.)
        world.beams.length = 0;
        show.shots(elapsed, (from, to) => {
            const [firing, hit] = [ships[from], ships[to]];
            if (firing?.alive && hit?.alive && !firing.arriving && !hit.arriving) world.addBeam(firing.position, hit.position, SIDE_COLORS[firing.faction], this.timing.rivals.fire.width, 'beam', firing, hit);
        });
        world.warpFactor = show.warp(elapsed);
        world.screenFade = show.fade(elapsed);
        if (world.warpFactor > 0 && !this.spooling) {
            this.spooling = true;
            session.onWarp('spool');
        }
    }
}
