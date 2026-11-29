import { Quaternion, Vector3 } from 'three';
import { PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM, BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { CONQUEST } from '../../config/conquest.js';
import { FACTION } from '../../config/gameConfig.js';
import { SECTORS } from '../../config/sectors.js';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { GAME_EVENTS } from '../../core/EventBus.js';
import { createRng } from '../../core/math.js';
import { destroyShip } from '../../core/systems/damage.js';
import { t } from '../../i18n/index.js';
import { STATION_TAG, stationPose } from '../battleRoyale/station.js';
import { CONQUEST_ENDING_ACT, GUN, MOMENT, Reckoning } from './conquestEnding.js';
import { bringIn } from './ConquestIntroStage.js';
import { listed } from './conquestShow.js';

/** What a pilot whose own ship is not one a player flies is shown in. */
const FALLBACK_SHIP = 'kestrel';
const playerClass = (classId) => (SHIP_CLASSES[classId]?.behavior === 'player' ? classId : FALLBACK_SHIP);

/** A moment this long past is not sounded any more (the picture was held up, or the film was wound on). */
const MOMENT_HEARD_WITHIN = 0.5;
const scratchPosition = new Vector3();
const scratchQuaternion = new Quaternion();
const scratchStrike = new Vector3();

/**
 * The ending of a conquest match on one device's stage (the choreography is
 * conquestEnding.js): the station, the winner's ring over it, the firing line - the rest of
 * it dropping out of warp before whoever won - and the fleets adrift, the players' own ships
 * among them, under their names; then the light of the guns, the sound of them and the shake.
 * Nothing is simulated on a stage: `play` puts every ship where it belongs each frame.
 */
export class ConquestEndingStage {
    /**
     * @param {object} options
     * @param {import('../../net/match/ClientMatch.js').ClientMatch} options.client
     * @param {import('../../state/GameSession.js').GameSession} options.session
     * @param {object} options.state the match as it ended: `winner` is a side
     * @param {boolean} options.won whether this device's player is of that side
     */
    constructor({ client, session, state, won }) {
        const timing = CONQUEST.outro;
        const { world } = session;
        this.session = session;
        this.timing = timing;
        this.winner = state.winner;
        this.won = won;

        const { sectorId } = STAR_SYSTEM.planets.find((planet) => planet.id === timing.planet);
        client.takeStage(sectorId);
        const stationAt = stationPose(SECTORS[sectorId].playerStart, BATTLE_ROYALE.station);
        world.spawnShip(BATTLE_ROYALE.station.classId, {
            faction: FACTION.NEUTRAL, position: stationAt.position, quaternion: stationAt.quaternion.toArray(),
            tags: [STATION_TAG], invulnerable: true, targetable: false,
        });

        const me = state.players.find((player) => player.id === client.localPlayerId);
        const mine = me?.faction ?? state.you?.faction ?? null;
        // A side's ships: its flagship, its players' (but this device's own: that is the eye), and the flagship's escorts.
        const castOf = (faction) => {
            const pilots = state.players
                .filter((player) => player.faction === faction && player !== me)
                .slice(0, timing.pilots)
                .map((player) => ({ classId: playerClass(player.classId), options: { faction, pilotId: player.id, callsign: player.name, local: false } }));
            const [flagship, ...escorts] = listed(timing.fleets[faction] ?? []).map((classId) => ({ classId, options: { faction, local: false } }));
            const cast = [flagship, ...pilots, ...escorts].filter(Boolean);
            return { faction, cast, classes: cast.map(({ classId }) => classId), pilots: pilots.length };
        };
        const others = PLAYER_FACTIONS.filter((faction) => faction !== state.winner);
        // (The viewer's own side first: it is the nearest.)
        const near = (won ? [state.winner] : [...others].sort((a, b) => Number(b === mine) - Number(a === mine))).map(castOf);
        const far = (won ? others : [state.winner]).map(castOf);
        this.show = new Reckoning({ station: stationAt, timing, won, near, far });
        this.seconds = this.show.seconds;

        /** Who plays each ship of the choreography (`Reckoning.ships`): this device's own first. */
        this.cast = [
            { classId: playerClass(me?.classId), options: { faction: mine ?? FACTION.NEUTRAL, pilotId: client.localPlayerId } },
            ...[...near, ...far].flatMap(({ cast }) => cast),
        ];
        /** The ships on the stage, in the same order; null: one of the firing line that is still to drop out of warp. */
        this.ships = this.cast.map((role, index) => (this.show.ships[index].landsAt === null ? this.enter(index) : null));
        /** How many of `Reckoning.moments` have been sounded, and how many times each flagship has been struck by the line's fire. */
        this.sounded = 0;
        this.struck = 0;
        this.rng = createRng(977);
        // The system is the winner's: the ring is whole, and there is nothing left under it to mine.
        world.captureMarks.push({
            position: this.show.mark.position, radius: this.show.mark.radius, progress: 1, taken: 1,
            color: SIDE_COLORS[state.winner], label: t('mp.conquest.outro.mined'),
        });
        this.play(0);
    }

    /** Puts the ship of a place in the choreography on the stage. */
    enter(index) {
        const { classId, options } = this.cast[index];
        const ship = this.session.world.spawnShip(classId, options);
        ship.speed = 0;
        // Whoever is not in the firing line has nothing left to burn.
        ship.powerless = !this.show.ships[index].winner;
        return ship;
    }

    /** What the page and the headset say during an act (the store's `matchOutro`). */
    words(act) {
        const kind = this.won ? 'won' : 'lost';
        return {
            winner: this.winner, won: this.won, act, look: act,
            // (The first act's words are the ending's own; the others' are under their act's name.)
            words: act === CONQUEST_ENDING_ACT.SPOILS ? `mp.conquest.outro.${kind}` : `mp.conquest.outro.${act}.${kind}`,
            seconds: this.timing[act].seconds,
        };
    }

    /**
     * Puts everything where it belongs `elapsed` seconds in, destroys what is due, and sounds
     * what has just begun.
     * @returns {string} the act that is on (CONQUEST_ENDING_ACT)
     */
    play(elapsed) {
        const { show, ships, timing, session } = this;
        const { world } = session;
        const { purge } = timing;
        ships.forEach((onStage, index) => {
            // (A wreck stays where it broke up; the eye goes on, though its ship is gone.)
            if (onStage && !onStage.alive && index > 0) return;
            const moment = show.placeShip(index, elapsed, scratchPosition, scratchQuaternion);
            const ship = ships[index] = bringIn(world, onStage, () => this.enter(index), moment, timing.spoils.warp, scratchPosition, scratchQuaternion);
            if (!ship?.alive) return;
            ship.speed = 0;
            if (moment.shot) {
                // A big one breaks up quickly enough for its end to be seen - a flagship a little longer: it is the end of the purge.
                ship.breakupSeconds = show.great.includes(index) ? purge.finale.breakup : purge.breakup;
                destroyShip(world, ship, null, { shown: true });
            }
        });
        // (Nothing is simulated on a stage: the beams of a frame are whatever is put here.)
        world.beams.length = 0;
        const color = SIDE_COLORS[this.winner];
        show.shots(elapsed, (gun, mark, what, share) => {
            const [firing, hit] = [ships[gun], ships[mark]];
            if (!firing || !hit || firing.warpTimer > 0) return;
            if (what === GUN.AIM) {
                if (hit.alive) world.addBeam(firing.position, hit.position, color, purge.aimWidth * (0.35 + 0.65 * share), 'lanceCharge', firing);
            } else if (what === GUN.FIRE) {
                world.addBeam(firing.position, hit.position, color, purge.width, 'cannon', firing, hit.alive ? hit : null);
            } else {
                // The whole line on one hull: heavier than a volley's by the size of what it burns, and swelling as it goes on.
                const { width, hull } = purge.finale;
                const heavier = (width - purge.width) * Math.min(1, hit.boundingRadius / hull);
                world.addBeam(firing.position, hit.position, color, purge.width + heavier * (0.5 + 0.5 * share), 'cannon', firing, hit.alive ? hit : null);
            }
        });
        this.strike(elapsed);
        this.sound(elapsed);
        world.screenFade = show.fade(elapsed);
        return show.act(elapsed);
    }

    /** A flagship under the whole line's fire is torn open before it goes: blasts along its hull, one after another. */
    strike(elapsed) {
        const { show, ships, timing: { purge: { finale } }, session: { world } } = this;
        const since = elapsed - show.finaleAt;
        if (since < 0 || since > finale.fall + finale.breakup) return;
        const due = Math.floor(since / finale.strikes.every);
        for (; this.struck < due; this.struck++) {
            for (const index of show.great) {
                const ship = ships[index];
                if (!ship) continue;
                const reach = ship.boundingRadius * finale.strikes.reach;
                scratchStrike.set(this.rng() - 0.5, this.rng() - 0.5, this.rng() - 0.5).multiplyScalar(2 * reach).add(ship.position);
                world.events.emit(GAME_EVENTS.EXPLOSION, { position: scratchStrike.clone(), size: ship.boundingRadius * finale.strikes.size, capital: false, color: finale.strikes.color });
            }
        }
    }

    /** The sound of it, and the shake (audio/SoundEngine.js and scene/PlayerCamera.jsx listen): guns charging, each volley, and the whole line's fire - the heaviest gun there is. */
    sound(elapsed) {
        const { show: { moments }, session } = this;
        for (; this.sounded < moments.length && elapsed >= moments[this.sounded].at; this.sounded++) {
            const { at, what, seconds } = moments[this.sounded];
            if (elapsed - at > MOMENT_HEARD_WITHIN) continue;
            const ship = this.ships[this.show.guns[0]] ?? this.ships[0];
            if (what === MOMENT.CHARGE) session.world.events.emit(GAME_EVENTS.LANCE_CHARGING, { ship, weapon: { def: { chargeTime: seconds } } });
            else if (what === MOMENT.VOLLEY) session.world.events.emit(GAME_EVENTS.LANCE_FIRING, { ship, weapon: { def: { fireTime: seconds } } });
            else session.playCue('dawnCannon');
        }
    }
}
