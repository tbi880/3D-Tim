import { PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM, BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { CONQUEST } from '../../config/conquest.js';
import { FACTION } from '../../config/gameConfig.js';
import { SECTORS } from '../../config/sectors.js';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { destroyShip } from '../../core/systems/damage.js';
import { t } from '../../i18n/index.js';
import { STATION_TAG, stationPose } from '../battleRoyale/station.js';
import { CONQUEST_ENDING_ACT, GUN, Reckoning } from './conquestEnding.js';
import { listed } from './conquestShow.js';

/** What a pilot whose own ship is not one a player flies is shown in. */
const FALLBACK_SHIP = 'kestrel';
const playerClass = (classId) => (SHIP_CLASSES[classId]?.behavior === 'player' ? classId : FALLBACK_SHIP);

/**
 * The ending of a conquest match on one device's stage (the choreography is
 * conquestEnding.js): the station, the winner's ring over it, the firing line and the fleets
 * adrift - the players' own ships among them, under their names - and the light of the guns.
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
            return { faction, cast: [flagship, ...pilots, ...escorts].filter(Boolean) };
        };
        const others = PLAYER_FACTIONS.filter((faction) => faction !== state.winner);
        // (The viewer's own side first: it is the nearest.)
        const near = (won ? [state.winner] : [...others].sort((a, b) => Number(b === mine) - Number(a === mine))).map(castOf);
        const far = (won ? others : [state.winner]).map(castOf);
        const classesOf = ({ faction, cast }) => ({ faction, classes: cast.map(({ classId }) => classId) });
        this.show = new Reckoning({ station: stationAt, timing, won, near: near.map(classesOf), far: far.map(classesOf) });
        this.seconds = this.show.seconds;

        const own = world.spawnShip(playerClass(me?.classId), { faction: mine ?? FACTION.NEUTRAL, pilotId: client.localPlayerId });
        /** The ships on the stage, in the choreography's order (`Reckoning.ships`): this device's own first. */
        this.ships = [own, ...[...near, ...far].flatMap(({ cast }) => cast.map(({ classId, options }) => world.spawnShip(classId, options)))];
        this.ships.forEach((ship, index) => {
            ship.speed = 0;
            // Whoever is not in the firing line has nothing left to burn.
            ship.powerless = !this.show.ships[index].winner;
        });
        // The system is the winner's: the ring is whole, and there is nothing left under it to mine.
        world.captureMarks.push({
            position: this.show.mark.position, radius: this.show.mark.radius, progress: 1, taken: 1,
            color: SIDE_COLORS[state.winner], label: t('mp.conquest.outro.mined'),
        });
        this.play(0);
    }

    /** What the page and the headset say during an act (the store's `matchOutro`). */
    words(act) {
        const kind = this.won ? 'won' : 'lost';
        const purge = act === CONQUEST_ENDING_ACT.PURGE;
        return {
            winner: this.winner, won: this.won, act, look: act,
            words: purge ? `mp.conquest.outro.purge.${kind}` : `mp.conquest.outro.${kind}`,
            seconds: this.timing[act].seconds,
        };
    }

    /**
     * Puts everything where it belongs `elapsed` seconds in, and destroys what is due.
     * @returns {string} the act that is on (CONQUEST_ENDING_ACT)
     */
    play(elapsed) {
        const { show, ships, timing, session: { world } } = this;
        ships.forEach((ship, index) => {
            // (A wreck stays where it broke up; the eye goes on, though its ship is gone.)
            if (!ship.alive && index > 0) return;
            const shot = show.placeShip(index, elapsed, ship.position, ship.quaternion);
            if (!ship.alive) return;
            ship.speed = 0;
            if (shot) {
                // A big one breaks up quickly enough for its end to be seen.
                ship.breakupSeconds = timing.purge.breakup;
                destroyShip(world, ship, null, { shown: true });
            }
        });
        // (Nothing is simulated on a stage: the beams of a frame are whatever is put here.)
        world.beams.length = 0;
        const color = SIDE_COLORS[this.winner];
        show.shots(elapsed, (gun, mark, what, share) => {
            const [firing, hit] = [ships[gun], ships[mark]];
            if (what === GUN.AIM) {
                if (hit.alive) world.addBeam(firing.position, hit.position, color, timing.purge.aimWidth * (0.35 + 0.65 * share), 'lanceCharge', firing);
            } else {
                world.addBeam(firing.position, hit.position, color, timing.purge.width, 'cannon', firing, hit.alive ? hit : null);
            }
        });
        world.screenFade = show.fade(elapsed);
        return show.act(elapsed);
    }
}
