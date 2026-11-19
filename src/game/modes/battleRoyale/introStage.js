import { BATTLE_ROYALE, PLAYER_FACTIONS, SIDE_COLORS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { FACTION } from '../../config/gameConfig.js';
import { SECTORS } from '../../config/sectors.js';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { destroyShip } from '../../core/systems/damage.js';
import { t } from '../../i18n/index.js';
import { BR_REQUEST } from './battleRoyaleProtocol.js';
import { Crossing, Exodus, GateVigil, INTRO_ACT, IntroClock, LastStand, introMoment } from './introShow.js';
import { GATE_TAG, STATION_TAG, buildGate, gatePose, stationPose } from './station.js';

/** The planet the stargate stands at. */
const GATE_PLANET = STAR_SYSTEM.planets.find((planet) => planet.gate);
/** What the eye is hung on when the host never named the player's ship. */
const FALLBACK_SHIP = 'kestrel';
/** Seconds between two requests to skip, while the host has not counted this player's (a host that took the match over may not know of it). */
const ASK_AGAIN_SECONDS = 1.5;
/** A key, click or button this soon after the story starts on this device is the one that started the match, not a wish to skip it (seconds). */
const SKIP_GUARD_SECONDS = 0.7;
/** The side whose part the last acts show the player in when the host never said which is theirs. */
const FALLBACK_SIDE = PLAYER_FACTIONS[0];


/**
 * The story before a battle royale on one device's stage (the choreography is introShow.js).
 *
 * From the host's first word that the story is on until its word that it is over, this
 * device's picture is the story's: the dying sun, the stargate, the road out past every
 * planet's station, and the last stand at the gate. Nothing here decides
 * anything - the host counts the seconds and lets every ship into the system at once - so a
 * device that is slow to set its stage, or shows none of it, enters with everybody else.
 *
 * A player who asks to skip it goes on looking at it under the list of the sides (the page's
 * and the headset's menus show that); the host ends the story early once everybody has asked.
 */
export class IntroStage {
    /**
     * @param {object} options
     * @param {import('../../net/match/ClientMatch.js').ClientMatch} options.client
     * @param {import('../../state/GameSession.js').GameSession} options.session
     * @param {object} [options.timing] BATTLE_ROYALE.intro
     */
    constructor({ client, session, timing = BATTLE_ROYALE.intro }) {
        this.client = client;
        this.session = session;
        this.timing = timing;
        this.clock = new IntroClock(timing.seconds);
        /** Seconds this device has been showing the story (the clock is the host's, and may start well in). */
        this.age = 0;
        /** The act whose stage is set (INTRO_ACT), or null before the first frame; and what stands on it. */
        this.act = null;
        this.stage = null;
        /** True once the player has asked to skip the story; and when the host was last asked (the clock's seconds). */
        this.skipped = false;
        this.askedAt = -Infinity;
        /** True once the jump's streaks have started (their sound is played once). */
        this.spooling = false;
        /** How each act's stage is set, and how it is played (seconds into the act). */
        this.stages = { [INTRO_ACT.FALL]: this.stageFall, [INTRO_ACT.GATE]: this.stageGate, [INTRO_ACT.ROAD]: this.stageRoad, [INTRO_ACT.STAND]: this.stageStand };
        this.plays = { [INTRO_ACT.FALL]: this.playFall, [INTRO_ACT.GATE]: this.playGate, [INTRO_ACT.ROAD]: this.playRoad, [INTRO_ACT.STAND]: this.playStand };
        /** What the page and the headset were last told (`matchIntro` of the game store), as text, to tell them only of changes. */
        this.published = null;
        this.publish();
    }

    /** The host's word (a match state with the story still on): sets the clock, and makes sure a wish to skip was heard. */
    hear(state) {
        this.clock.hear(state.intro);
        if (this.skipped && state.skip && !state.skip.you && this.clock.elapsed - this.askedAt >= ASK_AGAIN_SECONDS) this.ask();
    }

    /** The player would rather not watch: the host is told (it ends the story when everybody has said so). */
    skip() {
        if (this.skipped || this.age < SKIP_GUARD_SECONDS) return;
        this.skipped = true;
        this.ask();
        this.publish();
    }

    ask() {
        this.askedAt = this.clock.elapsed;
        this.client.request(BR_REQUEST.SKIP_INTRO);
    }

    update(dt) {
        this.age += dt;
        this.clock.advance(dt);
        const moment = introMoment(this.clock.elapsed, this.timing);
        if (moment.act !== this.act) this.setStage(moment.act);
        this.plays[this.act].call(this, moment.at);
        this.publish(moment);
    }

    /** Tells the page and the headset where the story stands, when that has changed. */
    publish(moment = introMoment(this.clock.elapsed, this.timing)) {
        const told = { act: moment.act, line: moment.line, sides: moment.sides, skipped: this.skipped };
        const text = JSON.stringify(told);
        if (text === this.published) return;
        this.published = text;
        this.session.ui.set({ matchIntro: told });
    }

    // ---- The stage ---------------------------------------------------------------------------

    setStage(act) {
        this.act = act;
        this.stage = this.stages[act].call(this);
    }

    /** The side the player flies for: the last acts show its part in the match. */
    ownSide() {
        const { client } = this;
        const faction = client.state?.players.find((player) => player.id === client.localPlayerId)?.faction;
        return PLAYER_FACTIONS.includes(faction) ? faction : FALLBACK_SIDE;
    }

    /**
     * The eye: the player's own ship, which is not there - nothing of it is drawn and no cockpit
     * is round it - so that the picture has a place to be seen from (scene/PlayerCamera.jsx).
     */
    spawnEye() {
        const { client, session } = this;
        const { world } = session;
        const me = client.state?.players.find((player) => player.id === client.localPlayerId);
        const classId = SHIP_CLASSES[me?.classId]?.behavior === 'player' ? me.classId : FALLBACK_SHIP;
        const eye = world.spawnShip(classId, { faction: me?.faction ?? FACTION.NEUTRAL, pilotId: client.localPlayerId });
        eye.alive = false;
        eye.speed = 0;
        session.publishRoster();
        return eye;
    }

    /** Act one's stage: the dying sun's sky, the ships that run from it and the one that did not get away. */
    stageFall() {
        const { client, session, timing } = this;
        const { world } = session;
        client.takeStage(timing.fall.sectorId);
        const show = new Exodus(timing.fall);
        // Whoever runs is under full burn.
        const burning = (ship) => {
            ship.speed = ship.cls.maxSpeed;
            ship.boosting = ship.isPlayer;
            return ship;
        };
        const runners = timing.fall.cast.map(([classId, faction]) => burning(world.spawnShip(classId, { faction, local: false })));
        const { classId, faction } = timing.fall.straggler;
        const straggler = burning(world.spawnShip(classId, { faction, local: false }));
        return { show, eye: this.spawnEye(), runners, straggler };
    }

    playFall(elapsed) {
        const { world } = this.session;
        const { show, eye, runners, straggler } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        runners.forEach((ship, index) => {
            // Past the eye and away: gone.
            if (ship.alive && show.placeShip(index, elapsed, ship.position, ship.quaternion)) world.removeShip(ship);
        });
        if (straggler.alive) {
            if (show.placeStraggler(elapsed, straggler.position, straggler.quaternion)) {
                // The wreck keeps falling the way it was going, and breaks up while the act is still on to show it.
                straggler.velocity.copy(show.hole).multiplyScalar(show.fallSpeed(elapsed));
                straggler.breakupSeconds = this.timing.fall.straggler.breakup;
                destroyShip(world, straggler, null, { shown: true });
            }
        }
        world.screenFade = show.fade(elapsed);
    }

    /** Act two's stage: the stargate, the station it stands off, and the fleets that wait at it. */
    stageGate() {
        const { client, session, timing } = this;
        const { world } = session;
        const { sectorId } = GATE_PLANET;
        const start = SECTORS[sectorId].playerStart;
        client.takeStage(sectorId);

        const stationAt = stationPose(start, BATTLE_ROYALE.station);
        world.spawnShip(BATTLE_ROYALE.station.classId, {
            faction: FACTION.NEUTRAL, position: stationAt.position, quaternion: stationAt.quaternion.toArray(),
            tags: [STATION_TAG], invulnerable: true, targetable: false,
        });
        buildGate(world, sectorId, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);
        const show = new GateVigil({ gate: gatePose(start, BATTLE_ROYALE.station, BATTLE_ROYALE.gate), timing: timing.gate, charge: BATTLE_ROYALE.gate.charge });
        const ships = show.ships.map(({ classId, faction }) => {
            const ship = world.spawnShip(classId, { faction, local: false });
            // Holding station: engines idling.
            ship.speed = 0;
            return ship;
        });
        world.singularity.direction.copy(show.hole);
        world.singularity.size = timing.gate.holeSize;
        return { show, eye: this.spawnEye(), ships };
    }

    playGate(elapsed) {
        const { session } = this;
        const { world } = session;
        const { show, eye, ships } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        ships.forEach((ship, index) => show.placeShip(index, elapsed, ship.position, ship.quaternion));
        show.field(elapsed, world.gateField);
        world.screenFade = show.fade(elapsed);
    }

    /**
     * Act three's stage: the whole system in one sky, a few stations to hang by the planets as
     * they go by (the same hulls again and again: introShow.js `Crossing`) and the stargate by
     * the last of them.
     */
    stageRoad() {
        const { client, session, timing } = this;
        const { world } = session;
        const { sectorId } = timing.road;
        client.takeStage(sectorId);
        const show = new Crossing({
            timing: timing.road,
            planets: SECTORS[sectorId].backdrop.slice(0, STAR_SYSTEM.planets.length),
            stationSize: SHIP_CLASSES[BATTLE_ROYALE.station.classId].radius * 2,
            gateSize: SHIP_CLASSES[BATTLE_ROYALE.gate.classId].radius * 2,
            charge: BATTLE_ROYALE.gate.charge,
        });
        const scenery = (classId, tag) => world.spawnShip(classId, { faction: FACTION.NEUTRAL, tags: [tag], invulnerable: true, targetable: false });
        const hulls = Array.from({ length: show.hulls }, () => scenery(BATTLE_ROYALE.station.classId, STATION_TAG));
        const gate = scenery(BATTLE_ROYALE.gate.classId, GATE_TAG);
        // One mark for each hull: the ring round the station that hull is at the moment.
        const marks = hulls.map((hull) => this.markAt(hull.position, timing.mark.radius));
        return { show, eye: this.spawnEye(), hulls, gate, marks };
    }

    playRoad(elapsed) {
        const { world } = this.session;
        const { show, eye, hulls, gate, marks } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        show.skyTravel(elapsed, world.skyTravel);
        world.captureMarks.length = 0;
        hulls.forEach((hull, slot) => {
            const index = show.placeHull(slot, elapsed, hull.position, hull.quaternion);
            const { progress, taken } = show.taking(index, elapsed);
            // (The mark's place is the hull's own: it follows it.)
            if (progress > 0) world.captureMarks.push(Object.assign(marks[slot], { progress, taken }));
        });
        show.placeGate(elapsed, gate.position, gate.quaternion);
        show.field(elapsed, world.gateField);
        show.holeDirection(elapsed, world.singularity.direction);
        world.singularity.size = show.holeSize(elapsed);
        world.screenFade = show.fade(elapsed);
    }

    /** A ring at a station (`position`, `radius` metres), in the colour of the player's own side, with the word for a station that is taken. */
    markAt(position, radius) {
        return { position, radius, progress: 0, taken: 0, color: SIDE_COLORS[this.ownSide()], label: t('mp.intro.taken') };
    }

    /** Act four's stage: the stargate and its station again, the player's side on guard at the gate and the others coming at it. */
    stageStand() {
        const { client, session, timing } = this;
        const { world } = session;
        const { sectorId } = GATE_PLANET;
        const start = SECTORS[sectorId].playerStart;
        client.takeStage(sectorId);

        const stationAt = stationPose(start, BATTLE_ROYALE.station);
        world.spawnShip(BATTLE_ROYALE.station.classId, {
            faction: FACTION.NEUTRAL, position: stationAt.position, quaternion: stationAt.quaternion.toArray(),
            tags: [STATION_TAG], invulnerable: true, targetable: false,
        });
        buildGate(world, sectorId, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);
        const show = new LastStand({
            gate: gatePose(start, BATTLE_ROYALE.station, BATTLE_ROYALE.gate),
            station: stationAt,
            timing: timing.stand,
            warp: timing.warp,
            holder: this.ownSide(),
            sides: PLAYER_FACTIONS,
            charge: BATTLE_ROYALE.gate.charge,
        });
        const ships = show.ships.map(({ classId, faction }) => world.spawnShip(classId, { faction, local: false }));
        world.singularity.direction.copy(show.hole);
        // The station is the side's: its ring is whole round it for the whole act.
        world.captureMarks.push(Object.assign(this.markAt(show.mark.position, show.mark.radius), { progress: 1, taken: 1 }));
        return { show, eye: this.spawnEye(), ships };
    }

    playStand(elapsed) {
        const { session } = this;
        const { world } = session;
        const { show, eye, ships } = this.stage;
        show.placeViewer(elapsed, eye.position, eye.quaternion);
        ships.forEach((ship, index) => {
            if (!ship.alive) return;
            const { fallen, gone, running } = show.placeShip(index, elapsed, ship.position, ship.quaternion);
            ship.speed = running ? ship.cls.maxSpeed : 0;
            ship.boosting = running && ship.isPlayer;
            if (fallen) destroyShip(world, ship, null, { shown: true });
            // Past the eye and away.
            else if (gone) world.removeShip(ship);
        });
        // (Nothing is simulated on a stage: the beams of a frame are whatever is put here.)
        world.beams.length = 0;
        show.shots(elapsed, (from, to) => {
            if (ships[from].alive && ships[to].alive) world.addBeam(ships[from].position, ships[to].position, SIDE_COLORS[ships[from].faction], this.timing.stand.fire.width, 'beam', ships[from], ships[to]);
        });
        show.field(elapsed, world.gateField);
        world.singularity.size = show.holeSize(elapsed);
        world.warpFactor = show.warp(elapsed);
        world.screenFade = show.fade(elapsed);
        if (world.warpFactor > 0 && !this.spooling) {
            this.spooling = true;
            session.onWarp('spool');
        }
    }

    /**
     * The story is over (or the match is): the picture is the host's again. Whatever it was
     * showing is dropped; the place the player's ship arrives at comes whole from the host.
     */
    end() {
        this.act = null;
        this.stage = null;
        this.client.leaveStage();
        this.session.ui.set({ matchIntro: null });
    }
}
