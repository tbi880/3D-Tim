import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE } from '../config/battleRoyale.js';
import { FLIGHT_LOG, PLAYBACK } from '../config/flightLog.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { createRng, lookRotation } from '../core/math.js';
import { destroyShip, drainShip } from '../core/systems/damage.js';
import { tidalStage } from '../core/systems/tidalStress.js';
import { FALL_PHASE, dragOf, fallMoment, holeDirection } from '../modes/battleRoyale/planetFall.js';

/**
 * The black box's flight log (config/flightLog.js): the prologue's buoy plays back the last
 * flight of a Federation pilot, and the player flies it - that pilot's ship, from that
 * pilot's seat, with every control answering - to its end. Then the story is the player's again.
 *
 * It is one beat of the campaign (`flightLog()`, used by story/chapters/prologue.js) that
 * borrows the world for a while:
 *
 *  1. the picture goes dark; the present - the player's ship, the buoy, the sector - is put
 *     away (a checkpoint's own snapshot of the world, `World.serialize`);
 *  2. the place of the log is built in the same world: the planet in the sky, its station,
 *     the pilot's squadron, the ships that will not get away, and the pilot's ship as
 *     `world.player` - so the camera, the HUD, the controls and the sound are simply the game's;
 *  3. the log plays (`play`): a planet's fall into the black hole exactly as a battle royale
 *     match shows it (modes/battleRoyale/planetFall.js `fallMoment`, on the log's own clock),
 *     seen from under a gravity shield; the shield gives out, and the pull does to the ship
 *     what it does to any pilot's in a match (core/systems/tidalStress.js, state/TidalDamage.js)
 *     until the hull is gone. The pilot speaks the log as it happens, and the broadcast last;
 *  4. the wreck, the dark, and the present is put back as it was left.
 *
 * Losing the ship is how the log ends, so the session is told a recording is playing
 * (`stage.beginPlayback`): it is not the player's loss, nothing in it scores, and it is seen
 * from the pilot's seat. A ship lost any other way in the log - flown into the station, say -
 * ends it the same.
 */

const STEP = Object.freeze({
    /** The picture is going dark on the present. */
    CUT: 'cut',
    /** The log is playing: the player has the pilot's ship. */
    PLAY: 'play',
    /** The pilot's ship is lost: the wreck, then the dark. */
    LOST: 'lost',
    /** The present is back, and the picture is coming up on it. */
    BACK: 'back',
});

/** Fires on the hulls the hole is pulling apart, as a match shows them (BattleRoyalePresenter `lightFire`): only a picture. */
const FIRES_PER_SECOND = 2.2;
const FIRE_HULL = 60;
const FIRE_SIZE = Object.freeze([0.03, 0.08]);

/** Nobody in the log fights: guns cold, holding where they are, looking for nobody. */
const BYSTANDER = Object.freeze({ weaponsOnline: false, aiMode: 'hold', engageRange: 0 });

const smooth = (value) => {
    const t = Math.min(1, Math.max(0, value));
    return t * t * (3 - 2 * t);
};

const scratchOffset = new Vector3();

class FlightLogPlayback {
    /** @param {{ world: import('../core/World.js').World, stage: object, director: import('./StoryDirector.js').StoryDirector }} ctx */
    constructor(ctx) {
        this.ctx = ctx;
        this.timing = FLIGHT_LOG.timing;
        this.step = STEP.CUT;
        /** Seconds into the step. */
        this.elapsed = 0;
        this.fadeFrom = ctx.world.screenFade;
        ctx.world.controlsLocked = true;
        ctx.stage.playCue?.(FLIGHT_LOG.cues.opens);
    }

    /** @returns {boolean} true once the present is back and the picture is up on it */
    update(dt) {
        this.elapsed += dt;
        const { world } = this.ctx;
        const { timing } = this;
        switch (this.step) {
            case STEP.CUT:
                world.screenFade = this.fadeFrom + (1 - this.fadeFrom) * smooth(this.elapsed / timing.cut);
                if (this.elapsed >= timing.cut) this.open();
                return false;
            case STEP.PLAY:
                world.screenFade = 1 - smooth(this.elapsed / timing.opens);
                this.play(dt);
                return false;
            case STEP.LOST:
                // Everything else that was going in goes on going in, round the wreck.
                this.clock += dt;
                this.fall(dt);
                world.screenFade = smooth((this.elapsed - timing.wreck) / timing.dark);
                if (this.elapsed >= timing.wreck + timing.dark) this.close();
                return false;
            default: {
                world.screenFade = 1 - smooth((this.elapsed - timing.silence) / timing.back);
                if (this.elapsed < timing.silence + timing.back) return false;
                world.screenFade = 0;
                world.controlsLocked = false;
                return true;
            }
        }
    }

    // ---- Into the log ------------------------------------------------------------------------

    /** The picture is dark: the present is put away and the place of the log built in its stead. */
    open() {
        const { world, stage, director } = this.ctx;
        const own = world.player;
        this.present = {
            world: world.serialize(),
            rng: world.rng,
            position: own.position.clone(),
            quaternion: own.quaternion.clone(),
            hull: own.hull,
            powerMode: own.powerMode,
            musicId: director.scene.musicId,
        };
        // The log's own dice, so that the campaign's are found afterwards exactly as they were left.
        world.rng = createRng(FLIGHT_LOG.seed);
        world.clear();
        world.setSector(FLIGHT_LOG.sectorId);

        /** Unit direction to the hole: everything falls this way. */
        this.hole = holeDirection(FLIGHT_LOG.sectorId, new Vector3());
        this.show = BATTLE_ROYALE.collapse.show;
        /** The planet's two times on the log's clock (planetFall.js `fallMoment`): it began to fall in before the log opens. */
        this.timetable = { fallsAt: this.timing.swallowedAt - this.timing.collapsing, goneAt: this.timing.swallowedAt };
        this.moment = { phase: FALL_PHASE.SAFE };
        /** Seconds on the log's clock. */
        this.clock = 0;

        const { ship, station, squadron, stranded } = FLIGHT_LOG;
        this.pilot = world.spawnShip(ship.classId, { position: ship.position, facing: ship.facing, upgrades: {} });
        this.pilot.throttle = ship.throttle;
        this.pilot.speed = this.pilot.cls.maxSpeed * ship.throttle;
        this.pilot.tideProof = true;

        this.station = world.spawnShip(station.classId, {
            position: station.position,
            quaternion: lookRotation(scratchOffset.fromArray(station.dockFaces).negate().normalize(), new Quaternion()).toArray(),
            invulnerable: true, targetable: false,
        });
        this.stationHome = this.station.position.clone();
        this.stationFell = false;
        // The squadron, noses away from the hole, engines idling: each is gone when its drive has spooled.
        const away = this.hole.clone().negate().toArray();
        this.squadron = squadron.map(({ classId, position, jumps }) => {
            const wingman = world.spawnShip(classId, { position, facing: away, ...BYSTANDER });
            wingman.speed = 0;
            return { ship: wingman, jumps };
        });
        for (const { classId, position, facing, hull, breakup } of stranded) {
            const hulk = world.spawnShip(classId, { position, facing, hullFraction: hull, ...BYSTANDER });
            hulk.speed = 0;
            if (breakup) hulk.breakupSeconds = breakup;
        }
        // A wreck keeps falling the way the hole was dragging it (as in a match: BattleRoyalePresenter `onShipDestroyed`).
        this.stopListening = world.events.on(GAME_EVENTS.SHIP_DESTROYED, ({ ship: lost }) => this.onShipDestroyed(lost));

        /** What the pilot has said so far (keys), and the last line of the broadcast once it has begun. */
        this.said = new Set();
        this.lastWords = null;
        this.stationBrokeAt = null;
        this.shieldGone = false;

        stage.beginPlayback?.(PLAYBACK.FLIGHT_LOG);
        stage.playMusic?.(null);
        stage.showTitleCard?.(FLIGHT_LOG.cards.opens);
        this.showObjective(FLIGHT_LOG.objective.shielded, () => ({ seconds: Math.max(0, Math.ceil(this.timing.shieldFails - this.clock)) }));
        this.follow();
        world.screenFade = 1;
        this.step = STEP.PLAY;
        this.elapsed = 0;
    }

    showObjective(key, params = null) {
        const { stage, director } = this.ctx;
        director.scene.objectiveKey = key;
        director.objectiveParams = params;
        stage.setObjective?.(key);
    }

    say(key) {
        if (this.said.has(key)) return null;
        this.said.add(key);
        return this.ctx.stage.say?.('lark', key) ?? null;
    }

    // ---- The log -----------------------------------------------------------------------------

    play(dt) {
        const { world, stage } = this.ctx;
        const { pilot, timing } = this;
        const { lines } = FLIGHT_LOG;
        const was = this.moment.phase;
        this.clock += dt;
        const now = this.clock;
        this.fall(dt);
        if (!pilot.alive) {
            this.lose();
            return;
        }
        if (this.moment.phase === FALL_PHASE.GONE && was === FALL_PHASE.FALLING) stage.playCue?.(FLIGHT_LOG.cues.swallowed);

        // The squadron jumps away, one drive after another.
        for (const wingman of this.squadron) {
            if (wingman.ship.alive && now >= wingman.jumps) world.removeShip(wingman.ship, { flash: true });
        }

        // The gravity shield, and what the pull does once it is gone.
        if (!this.shieldGone && now >= timing.shieldFails) {
            this.shieldGone = true;
            pilot.tideProof = false;
            stage.playCue?.(FLIGHT_LOG.cues.shieldGone);
            this.showObjective(FLIGHT_LOG.objective.falling);
            this.say(lines.shieldGone.key);
        }
        if (this.shieldGone) this.pull(dt, now - timing.shieldFails);

        // What the pilot says of it.
        if (now >= lines.opening.at) this.say(lines.opening.key);
        if (now >= lines.shield.at && !this.shieldGone) this.say(lines.shield.key);
        if (this.moment.phase === FALL_PHASE.GONE && this.moment.gone >= lines.swallowed.after && !this.shieldGone) this.say(lines.swallowed.key);
        if (this.stationBrokeAt !== null && now >= this.stationBrokeAt + lines.station.after && !this.shieldGone) this.say(lines.station.key);
    }

    /**
     * The pull on the pilot's own ship, `since` seconds after the shield gave out: its helm
     * fails and it tumbles by the flight model's own rules (`tidePull`), its shield and then
     * its hull are taken at a steady rate, and it is dragged towards the hole whatever its
     * engines do. The broadcast goes out a part at each stage of the damage, and the hull
     * holds by a thread until the last of it is said.
     */
    pull(dt, since) {
        const { world } = this.ctx;
        const { pilot, timing } = this;
        const { broadcast } = FLIGHT_LOG.lines;
        pilot.tidePull = this.moment.strain;
        const stage = tidalStage(pilot.hullFraction);
        for (let part = 0; part < Math.min(stage, broadcast.length); part++) {
            const line = this.say(broadcast[part]);
            if (line && part === broadcast.length - 1) this.lastWords = line;
        }
        const spoken = this.lastWords?.finished === true || (this.said.has(broadcast[broadcast.length - 1]) && !this.lastWords);
        const holding = !spoken && since < timing.shieldDrain + timing.hullDrain + timing.holdSeconds;
        pilot.minHull = holding ? pilot.maxHull * timing.holdHull : 0;
        const rate = pilot.shield > 0 ? pilot.maxShield / timing.shieldDrain : pilot.maxHull / timing.hullDrain;
        drainShip(world, pilot, rate * dt);
        pilot.position.addScaledVector(this.hole, FLIGHT_LOG.drag * since * dt);
    }

    /**
     * The planet's fall at this moment of the log's clock, put on the world as a match's
     * presenter puts it (BattleRoyalePresenter `followFall`): the hole in the sky, the planet
     * drawn out and torn away, hulls shaken - and, once the planet is swallowed, what a match's
     * rules do to everything left there (BattleRoyaleMode `updateCollapse`): the station dragged
     * in until it breaks up, every other ship dragged and drained until it is lost.
     */
    fall(dt) {
        const { world } = this.ctx;
        const { show, hole, pilot } = this;
        const moment = this.follow();
        if (moment.phase === FALL_PHASE.SAFE) return;
        const swallowed = moment.phase === FALL_PHASE.GONE;
        const { collapse } = BATTLE_ROYALE;

        if (swallowed && !this.stationFell) {
            if (moment.gone < show.stationBreaks) {
                this.station.position.copy(this.stationHome).addScaledVector(hole, 0.5 * show.drag.station * moment.gone * moment.gone);
            } else {
                this.stationFell = true;
                this.stationBrokeAt = this.clock;
                // Its wreck keeps falling the way it was going.
                this.station.velocity.copy(hole).multiplyScalar(show.drag.station * show.stationBreaks);
                destroyShip(world, this.station, null, { shown: true });
            }
        }

        const share = swallowed ? 1 / collapse.swallowedSeconds : collapse.collapsingDrain;
        const dragged = Math.min(show.fills, moment.gone);
        let burning = null;
        let hulls = 0;
        for (const ship of world.ships) {
            if (!ship.alive || ship.arriving || ship.parent) continue;
            // One big hull, picked evenly among those there, has a fire break out on it.
            if (ship.boundingRadius >= FIRE_HULL && Math.random() * ++hulls < 1) burning = ship;
            if (ship === pilot || ship === this.station) continue;
            if (swallowed) ship.position.addScaledVector(hole, dragOf(ship, show.drag) * dragged * dt);
            drainShip(world, ship, share * (ship.maxHull + ship.maxShield) * dt);
        }
        if (burning && dt > 0 && Math.random() < FIRES_PER_SECOND * moment.strain * dt) this.lightFire(burning);
    }

    /** Puts the fall as it stands at the log's clock on the world's sky, and returns it. */
    follow() {
        const { world } = this.ctx;
        const moment = fallMoment(this.clock, this.timetable, this.show, this.moment);
        world.singularity.direction.copy(this.hole);
        world.singularity.size = moment.size;
        const { strain, falling, cracked, broken, ripped, stream, drained, flash } = moment;
        Object.assign(world.tide, { strain, falling, cracked, broken, ripped, stream, drained, flash });
        return moment;
    }

    lightFire(ship) {
        const reach = ship.halfExtents ?? scratchOffset.setScalar(ship.radius);
        const position = new Vector3((Math.random() * 2 - 1) * reach.x, (Math.random() * 2 - 1) * reach.y, (Math.random() * 2 - 1) * reach.z)
            .multiplyScalar(0.7).applyQuaternion(ship.quaternion).add(ship.position);
        const [least, most] = FIRE_SIZE;
        this.ctx.world.events.emit(GAME_EVENTS.EXPLOSION, {
            position, size: ship.boundingRadius * (least + (most - least) * Math.random()), capital: false, color: '#ffb070',
        });
    }

    onShipDestroyed(ship) {
        if (ship === this.pilot || ship === this.station || ship.parent || this.moment.phase !== FALL_PHASE.GONE) return;
        ship.velocity.addScaledVector(this.hole, dragOf(ship, this.show.drag) * Math.min(this.show.fills, this.moment.gone));
    }

    // ---- Out of the log ----------------------------------------------------------------------

    /** The pilot's ship is gone: nothing more is said, and the recording breaks off. */
    lose() {
        const { stage } = this.ctx;
        stage.comms?.clear();
        this.showObjective(null);
        stage.playCue?.(FLIGHT_LOG.cues.ends);
        this.step = STEP.LOST;
        this.elapsed = 0;
    }

    /** The picture is dark again: the place of the log is dropped and the present put back as it was left. */
    close() {
        const { world, stage } = this.ctx;
        const { present } = this;
        this.stopListening();
        // (Rebuilt with the log's dice still in hand: the campaign's own have not been touched since `open`.)
        world.restore(present.world);
        world.rng = present.rng;
        const own = world.player;
        own.position.copy(present.position);
        own.quaternion.copy(present.quaternion);
        own.hull = Math.min(own.maxHull, present.hull);
        own.powerMode = present.powerMode;
        world.controlsLocked = true;
        world.screenFade = 1;
        stage.endPlayback?.();
        stage.playMusic?.(present.musicId);
        stage.showTitleCard?.(FLIGHT_LOG.cards.ends);
        this.step = STEP.BACK;
        this.elapsed = 0;
    }
}

/**
 * Plays the black box's flight log with the player at the pilot's helm, and blocks the script
 * until the present is back (see the top of this file).
 */
export const flightLog = () => ({
    type: 'flightLog',
    begin(ctx, state) { state.playback = new FlightLogPlayback(ctx); },
    tick(ctx, dt, state) { return state.playback.update(dt); },
});
