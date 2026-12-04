import { Quaternion, Vector3 } from 'three';
import { BATTLE_ROYALE, NPC_FACTIONS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { FACTION, WORLD } from '../../config/gameConfig.js';
import { SECTORS } from '../../config/sectors.js';
import { SHIP_CLASSES } from '../../config/shipClasses.js';
import { SPOIL_ORDER } from '../../config/weapons.js';
import { GAME_EVENTS } from '../../core/EventBus.js';
import { AutoHelm } from '../../core/systems/autoHelm.js';
import { destroyShip } from '../../core/systems/damage.js';
import { t } from '../../i18n/index.js';
import { MATCH_PHASE } from '../../net/match/matchState.js';
import { isPirate } from './allegiance.js';
import { MATCH_MODES, clockText, sanitizeBattleRoyaleState, watchedPilot } from './battleRoyaleState.js';
import { BR_EVENT, BR_REQUEST } from './battleRoyaleProtocol.js';
import { PLANET_STATUS } from './collapse.js';
import { isEquipment } from './equipment.js';
import { ConquestEndingStage } from '../conquest/ConquestEndingStage.js';
import { ConquestIntroStage } from '../conquest/ConquestIntroStage.js';
import { GateCeremony } from './gateCeremony.js';
import { IntroStage } from './introStage.js';
import { FALL_PHASE, FallClock, blastHulls, dragOf, holeDirection } from './planetFall.js';
import { STATION_TAG, buildGate, gatePose, stationPose } from './station.js';
import { SystemFall } from './systemFall.js';
import { TrainingCoach } from './TrainingCoach.js';

/** The mode's own keys and buttons (bound in input/InputController.js, shown by ui/multiplayer). */
export const MATCH_ACTION = Object.freeze({
    MAP: 'match:map', REFIT: 'match:refit', SUMMON: 'match:summon', DOCK: 'match:dock', EQUIPMENT: 'match:equipment',
    /** A pirate says no to the vote on a call for reinforcements (saying yes is SUMMON). */
    SUMMON_NO: 'match:summonNo',
    /** Shot down: shows the end of the flight again, or stops showing it. */
    REPLAY: 'match:replay',
});
export const MATCH_PANEL = Object.freeze({ MAP: 'map', EQUIPMENT: 'equipment' });

/** The two acts of the ending, in order: through the gate, then the system's fall. */
export const OUTRO_ACT = Object.freeze({ GATE: 'gate', FALL: 'fall' });

/**
 * Sounds of the match's ceremonies (audio/SoundEngine.js playCue). `SWALLOWED`: the planet the player is at goes into
 * the black hole. `FLARE`: a solar flare breaks over the system. `SUPPLY`: word of a supply pod - coming, there, or the player's.
 * `METEORS`: the first rocks of a meteor shower go by, where the player is.
 */
export const CUE = Object.freeze({ INTRO: 'matchIntro', VICTORY: 'victory', DEFEAT: 'defeat', SWALLOWED: 'swallowed', FLARE: 'flare', SUPPLY: 'supply', METEORS: 'meteors' });

/**
 * Seconds the note about spoils a pilot has just been given stays up (`spoilsNote` of the UI's
 * state: `{ spoils, reason }` - which of them, and SPOILS_REASON; ui/multiplayer/MatchHud.jsx
 * SpoilsNote, xr/VRHud.jsx): what each one is and does, said beside the view, in nobody's way.
 */
export const SPOILS_NOTE_SECONDS = 10;
export const SPOILS_REASON = Object.freeze({ PLUNDER: 'plunder', LOOT: 'loot' });

/** The sector each planet is fought over in, by planet id; and the planet fought over in each sector. */
const SECTOR_OF = Object.freeze(Object.fromEntries(STAR_SYSTEM.planets.map((planet) => [planet.id, planet.sectorId])));
const PLANET_IN = Object.freeze(Object.fromEntries(STAR_SYSTEM.planets.map((planet) => [planet.sectorId, planet.id])));
/** Nothing of a black hole to be seen (World `tide`). */
const NO_TIDE = Object.freeze({ strain: 0, falling: 0, cracked: 0, broken: 0, ripped: 0, stream: 0, drained: 0, flash: 0 });

/** Names as the player reads them (the ids come from the host: an unknown one is shown as it came). */
export const planetName = (planetId) => t(`mp.planet.${String(planetId)}`);
export const factionName = (faction) => t(`mp.faction.${String(faction)}`);
const equipmentName = (item) => t(`mp.equipment.${String(item)}.name`);

/** The planet the stargate stands at. */
const GATE_PLANET = STAR_SYSTEM.planets.find((planet) => planet.gate);
/** Most ships shown going through the gate at the end, besides the player's own. */
const MAX_FLYERS = 7;
/** What a pilot whose ship the host never named is shown flying at the end. */
const FALLBACK_SHIP = 'kestrel';
const playerClass = (classId) => (SHIP_CLASSES[classId]?.behavior === 'player' ? classId : FALLBACK_SHIP);

/** Seconds the warp streaks take to fade once the ship has arrived. */
const WARP_EXIT_SECONDS = 1.4;

/** The mouth of a station's dock, in the station's own axes: where the dock's waypoint is pinned. */
const DOCK_MOUTH = BATTLE_ROYALE.station.mouth;
/** What marks a waypoint as the supply pod's (the dock's is known by its anchor). */
const POD_WAYPOINT = 'supplyPod';
/** And as what a pirate battleship's wreck has left to be taken. */
const LOOT_WAYPOINT = 'loot';
/** The light of that (scene/SupplyPodLayer.jsx `tint`): the pirates' own colour. */
const LOOT_TINT = '#ffae42';
/** The kind of the HUD's waypoint while it marks where a meteor shower's rocks come from. */
const METEOR_WAYPOINT = 'meteors';
/** How strongly a solar flare shows (World `flare.glare`) while only its alarm is up, and how fast the glare comes and goes (1/s). */
const FLARE_WARNING_GLARE = 0.3;
const GLARE_RATE = 2.5;
const NO_TURN = Object.freeze(new Quaternion());

/**
 * The battle royale on a player's device (the "presenter" half of a game mode, see
 * modes/index.js): turns what the rules announce into what the pilot sees and hears.
 * The map, the scoreboard and the panels read the match state from the game store; this
 * handles the moments - a jump, a planet falling in, a warning.
 */
export class BattleRoyalePresenter {
    /**
     * @param {object} [options]
     * @param {string | null} [options.startingEquipment] the piece the player chose in the lobby (EQUIPMENT), if any
     * @param {string} [options.mode] which of the modes built on these rules is being presented (MATCH_MODES): the
     *        evacuation by default; conquest has a story of its own before the match, none after it, and other words for what to do
     */
    constructor({ startingEquipment = null, mode = MATCH_MODES.EVACUATION } = {}) {
        /** True when the match presented is a conquest match (modes/conquest/). */
        this.conquest = mode === MATCH_MODES.CONQUEST;
        this.client = null;
        this.session = null;
        /** The lobby's choice of equipment, until the host has been asked for it. */
        this.startingEquipment = isEquipment(startingEquipment) ? startingEquipment : null;
        /** The jump in progress on screen: { phase: 'spool' | 'exit', elapsed, seconds }, or null. */
        /** Seconds the note about spoils just given stays up still (`noteSpoils`). */
        this.spoilsNoteLeft = 0;
        this.warp = null;
        /** The mode's window that is open (MATCH_PANEL), or null; and whether the refit window is. */
        this.openPanel = null;
        this.refitOpen = false;
        /** Whether the introduction is on screen (null before the first state has said). */
        this.introShowing = null;
        /** The introduction as this device stages it (introStage.js), while it is on; else null. */
        this.intro = null;
        /** The ending being played: { act, elapsed, seconds, won, state, showResults, stage }, or null. */
        this.outro = null;
        /** True from the moment the match is decided: the picture is the ending's from then on. */
        this.decided = false;
        /** VR: the menu of a pilot who is down is put away while they watch somebody fly. */
        this.watchView = false;
        /** The host's collapse clock as this device follows it: what the planets' falls are timed by, on the map and in the sky. */
        this.fallClock = new FallClock();
        /** The fall of the planet the player is at, as of this frame (planetFall.js fallMoment). */
        this.fall = { phase: FALL_PHASE.SAFE };
        /** The planet that fall was seen at last frame (a planet id), or null. */
        this.fallPlace = null;
        /** Ends the presenter's listening to the world (set by `begin`). */
        this.stopListening = null;
        /** How many replays of a lost flight have been started on this device: tells one showing from the next. */
        this.replayRuns = 0;
        /** When the player's ship was last lost, on the clock the planets' falls are kept by (`fallClock.now`); null before. */
        this.lostAt = null;
        /** In a training match (config/battleRoyale.js `training`): the teacher that puts its cards up and says what to do next. Else null. */
        this.coach = null;
        /** Turns the player's ship about, nose out of the dock, once a station lets go of it - until the pilot steers (`helm`). */
        this.noseOut = new AutoHelm(BATTLE_ROYALE.station.noseOut);
        /** The player's ship while a station has it clamped on (as of the last frame it was flown), else null. */
        this.clampedShip = null;
    }

    sanitizeState(raw) {
        const state = sanitizeBattleRoyaleState(raw);
        if (!state) return null;
        this.fallClock.hear(state);
        this.followIntro(state);
        // A pilot dealt into the pirates has a piece of everything, and no choice to make before the
        // match: what they chose in the lobby is dropped - not kept for the first station they take.
        if (state.you?.kitted) this.startingEquipment = null;
        // The host is listening now: ask for what was chosen in the lobby, once.
        if (this.startingEquipment && state.you?.picks > 0) {
            this.pickEquipment(this.startingEquipment);
            this.startingEquipment = null;
        }
        return state;
    }

    begin(client, session) {
        this.client = client;
        this.session = session;
        // Until the introduction is over the player is nowhere: the view is the dying sun, from outside.
        session.world.setSector(BATTLE_ROYALE.intro.fall.sectorId);
        // The fall of a planet is timed by the host's clock, kept between its words by the clock this device's match runs on.
        if (typeof client.now === 'function') this.fallClock.now = client.now;
        this.stopListening = session.world.events.on(GAME_EVENTS.SHIP_DESTROYED, ({ ship }) => this.onShipDestroyed(ship));
        // A training match is taught as it is played.
        const side = client.info?.settings?.training ?? null;
        this.coach = side ? new TrainingCoach({ presenter: this, client, session }) : null;
        this.publishTraining();
    }

    // ---- A training match ----------------------------------------------------------------------

    /**
     * What the menus know of a training match (the store's `matchTraining`): `{ side, coaching }` -
     * the side the pilot asked to try, and whether its cards still come up - or null in any other match.
     */
    publishTraining() {
        const { coach, client, session } = this;
        session?.ui.set({ matchTraining: coach ? { side: client.info.settings.training, coaching: coach.enabled } : null });
    }

    /** Switches a training match's cards off, or back on (the match's menu). Nothing in any other match. */
    setCoaching(on) {
        if (!this.coach) return;
        this.coach.setEnabled(on);
        this.publishTraining();
    }

    // ---- The introduction and the ending -------------------------------------------------------

    /**
     * The introduction, as the host's word has it: while it is on, this device's picture is the
     * story's (introStage.js sets the stage, frame by frame, to the host's count of the seconds);
     * the moment the host says it is over the picture is given back, for the place the player's
     * ship arrives at. Music and a cue as it starts, and again as the ships enter the system.
     */
    followIntro(state) {
        const showing = state.intro !== null && state.phase === MATCH_PHASE.PLAYING;
        if (showing !== this.introShowing) {
            this.introShowing = showing;
            this.session.playMusic(showing ? 'calm' : 'battle');
            if (showing) {
                this.session.playCue(CUE.INTRO);
                this.intro = this.conquest
                    ? new ConquestIntroStage({ client: this.client, session: this.session })
                    : new IntroStage({ client: this.client, session: this.session, timing: BATTLE_ROYALE.intro });
            } else {
                this.endIntro();
            }
        }
        if (showing) this.intro.hear(state);
    }

    /**
     * The introduction is over: its stage is struck. Every ship enters the system out of a jump,
     * so whatever the story was showing, the picture goes out in the jump's streaks - they let go
     * as the place the player arrives at comes up (`onZoneEntered`).
     */
    endIntro() {
        if (!this.intro) return;
        this.intro.end();
        this.intro = null;
        const seconds = BATTLE_ROYALE.intro.warp;
        this.warp = { phase: 'spool', elapsed: seconds, seconds };
    }

    /** The player would rather not watch the introduction (a key, a click, a press of A): it ends for everybody once every player has said so. */
    skipIntro() {
        this.intro?.skip();
    }

    /**
     * The match is decided. Plays the ending - at the stargate the winners go through and
     * everybody else watches it close; then the black hole takes the system and everything
     * left in it - and only then lets the result screen up.
     */
    onMatchOver(state, showResults) {
        if (this.outro) return true;
        const { session } = this;
        const won = Boolean(state.winner) && state.you?.faction === state.winner;
        this.setPanel(null);
        this.refitOpen = false;
        this.decided = true;
        // Conquest ends on the clock, where everybody is. Level: there is no show to cut to - the fanfare, and
        // the result at once. With a winner the reckoning comes first (modes/conquest/ConquestEndingStage.js).
        if (this.conquest && !state.winner) {
            this.stopReplay();
            session.setWaypoint(null);
            session.ui.set({ refit: null });
            session.playCue(CUE.DEFEAT);
            return false;
        }
        session.world.spectating = null;
        // Whatever the black hole was doing where the player was: the ending has its own. Nor is there a flare or a pod in it.
        Object.assign(session.world.tide, NO_TIDE);
        Object.assign(session.world.flare, { shieldRegen: 1, sensorRange: Infinity, glare: 0 });
        session.world.supplyPod = null;
        this.noteSpoils(null);
        session.setWaypoint(null);
        session.showOnHud({ matchReplay: null });
        this.warp = null;
        if (this.conquest) {
            this.stopReplay();
            const show = new ConquestEndingStage({ client: this.client, session, state, won });
            const act = show.play(0);
            this.outro = { act, elapsed: 0, seconds: show.seconds, won, state, showResults, show };
            session.ui.set({ refit: null, matchOutro: show.words(act) });
        } else {
            session.ui.set({ refit: null, matchOutro: { winner: state.winner, won, act: OUTRO_ACT.GATE } });
            this.outro = {
                act: OUTRO_ACT.GATE, elapsed: 0, seconds: BATTLE_ROYALE.outro.seconds, won, state, showResults,
                stage: this.stageEnding(state, won),
            };
        }
        session.playCue(won ? CUE.VICTORY : CUE.DEFEAT);
        if (won) session.playMusic('finale');
        return true;
    }

    /**
     * Sets the ending's stage: wherever the player was (or was not: they may be dead), this
     * device now shows the stargate, the station it stands off, the player's own ship and
     * the rest of the winning side's. The ceremony says where each of them goes.
     * @returns {{ ceremony: GateCeremony, own: object, flyers: object[], gate: object, station: object, fall: object }}
     */
    stageEnding(state, won) {
        const { client, session } = this;
        const { world } = session;
        const { sectorId } = GATE_PLANET;
        const start = SECTORS[sectorId].playerStart;
        client.takeStage(sectorId);

        const stationAt = stationPose(start, BATTLE_ROYALE.station);
        const station = world.spawnShip(BATTLE_ROYALE.station.classId, {
            faction: FACTION.NEUTRAL, position: stationAt.position, quaternion: stationAt.quaternion.toArray(),
            tags: [STATION_TAG], invulnerable: true, targetable: false,
        });
        buildGate(world, sectorId, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);
        world.gateField.faction = state.winner;
        const gate = gatePose(start, BATTLE_ROYALE.station, BATTLE_ROYALE.gate);

        const me = state.players.find((player) => player.id === client.localPlayerId);
        const others = state.winner
            ? state.players.filter((player) => player.faction === state.winner && player !== me).slice(0, MAX_FLYERS)
            : [];
        const ceremony = new GateCeremony({ gate, timing: BATTLE_ROYALE.outro, won, opens: Boolean(state.winner), others: others.length });
        // Whoever goes through is under full burn; a watcher's engines idle.
        const fly = (ship, burning) => {
            ship.speed = burning ? ship.cls.maxSpeed : 0;
            ship.boosting = burning;
            return ship;
        };
        const own = fly(world.spawnShip(playerClass(me?.classId), {
            faction: me?.faction ?? state.you?.faction ?? FACTION.NEUTRAL, pilotId: client.localPlayerId,
        }), won);
        const flyers = others.map((player) => fly(world.spawnShip(playerClass(player.classId), {
            faction: player.faction, pilotId: player.id, callsign: player.name, local: false,
        }), true));
        const stage = { ceremony, own, flyers, gate, station, fall: this.stageFleets(state, gate, station) };
        this.playEnding(stage, 0);
        return stage;
    }

    /**
     * The ships of every side that did not get through - the other players' and the
     * computer-flown fleets' - crowding at the gate, engines burning. They are on the stage
     * from the start (the winners fly past them); the second act is what happens to them.
     * @returns {{ show: SystemFall, ships: object[] }}
     */
    stageFleets(state, gate, station) {
        const { client, session } = this;
        const { world } = session;
        const timing = BATTLE_ROYALE.outro.fall;
        const lost = (faction) => faction !== state.winner;
        const cast = state.players
            .filter((player) => lost(player.faction) && player.id !== client.localPlayerId)
            .slice(0, timing.pilots)
            .map((player) => ({ classId: playerClass(player.classId), options: { faction: player.faction, pilotId: player.id, callsign: player.name, local: false } }));
        for (const faction of NPC_FACTIONS.filter(lost)) {
            // A mothership is too big to crowd at the gate with the rest: it is left out of the picture.
            const fleet = BATTLE_ROYALE.garrisons.gate[faction]
                .filter(([classId]) => classId !== BATTLE_ROYALE.carrier.classId)
                .flatMap(([classId, count]) => Array(count).fill(classId));
            for (const classId of fleet.slice(0, timing.fleet)) cast.push({ classId, options: { faction } });
        }
        // Small craft near the eye, big hulls behind them: where there is room, and where the ruin starts.
        cast.sort((a, b) => SHIP_CLASSES[a.classId].radius - SHIP_CLASSES[b.classId].radius);

        const show = new SystemFall({ gate, station: station.position, timing, ships: cast.length });
        const ships = cast.map(({ classId, options }, index) => {
            const ship = world.spawnShip(classId, options);
            show.placeShip(index, 0, ship.position, ship.quaternion);
            // Engines at full burn, for all the good it does them.
            ship.speed = ship.cls.maxSpeed;
            ship.boosting = ship.isPlayer;
            return ship;
        });
        return { show, ships };
    }

    /**
     * The ending's second act begins: the gate is dead and the black hole is in the sky.
     * Whoever won is out of it by now and only looks on (their ship is gone from the stage;
     * the eye stays); everybody else is in their cockpit, among the fleets it has come for.
     */
    stageFall() {
        const { outro, session } = this;
        const { world } = session;
        const { state, stage, won } = outro;
        for (const ship of stage.flyers) world.removeShip(ship);
        world.warpFactor = 0;
        Object.assign(world.gateField, { charge: 0, open: 0, shut: 1, pulse: 0 });

        const { own } = stage;
        if (won) {
            own.alive = false;
            session.publishRoster();
        } else {
            own.speed = own.cls.maxSpeed;
            own.boosting = true;
        }
        world.singularity.direction.copy(stage.fall.show.pull);
        Object.assign(outro, { act: OUTRO_ACT.FALL, elapsed: 0, seconds: BATTLE_ROYALE.outro.fall.seconds });
        session.ui.set({ matchOutro: { winner: state.winner, won, act: OUTRO_ACT.FALL } });
        this.playFall(0);
    }

    /** Puts everything in the second act where it belongs `elapsed` seconds in, and destroys what is due. */
    playFall(elapsed) {
        const { outro, session } = this;
        const { world } = session;
        const { own, station, fall: { show, ships } } = outro.stage;
        // A wreck keeps falling the way it was going.
        const wreck = (ship) => {
            ship.velocity.copy(show.pull).multiplyScalar(show.speed(elapsed));
            destroyShip(world, ship, null, { shown: true });
        };
        ships.forEach((ship, index) => {
            if (!ship.alive || !show.placeShip(index, elapsed, ship.position, ship.quaternion)) return;
            // A big one breaks up quickly enough for its end to be seen before the dark.
            ship.breakupSeconds = BATTLE_ROYALE.outro.fall.breakup;
            wreck(ship);
        });
        if (station.alive && elapsed >= show.stationAt) wreck(station);
        show.placeViewer(elapsed, own.position, own.quaternion);
        if (!outro.won && own.alive && elapsed >= show.ownAt) wreck(own);
        world.singularity.size = show.size(elapsed);
        world.screenFade = show.fade(elapsed);
    }

    /** Puts everything on the ending's stage where it belongs `elapsed` seconds in. */
    playEnding({ ceremony, own, flyers }, elapsed) {
        const { world } = this.session;
        ceremony.placeViewer(elapsed, own.position, own.quaternion);
        flyers.forEach((ship, index) => {
            // Through the gate: gone.
            if (ship.alive && ceremony.placeFlyer(index, elapsed, ship.position, ship.quaternion)) world.removeShip(ship);
        });
        ceremony.field(elapsed, world.gateField);
        world.warpFactor = ceremony.warp(elapsed);
        world.screenFade = ceremony.fade(elapsed);
    }

    updateOutro(dt) {
        const { outro, session } = this;
        // A frame that took long (the stage being set) must not swallow a piece of the show.
        outro.elapsed += Math.min(dt, WORLD.maxStep);
        const elapsed = Math.min(outro.elapsed, outro.seconds);
        if (outro.show) {
            // Conquest's: one stage, and the words change with its acts.
            const act = outro.show.play(elapsed);
            if (act !== outro.act) {
                outro.act = act;
                session.ui.set({ matchOutro: outro.show.words(act) });
            }
            if (outro.elapsed < outro.seconds) return;
            this.outro = null;
            session.ui.set({ matchOutro: null });
            outro.showResults();
            return;
        }
        if (outro.act === OUTRO_ACT.GATE) {
            this.playEnding(outro.stage, elapsed);
            if (outro.elapsed < outro.seconds) return;
            // Through the gate: the flash of arrival. What they left behind comes next.
            if (outro.won) session.onWarp('arrive');
            this.stageFall();
            return;
        }
        this.playFall(elapsed);
        if (outro.elapsed < outro.seconds) return;
        this.outro = null;
        session.ui.set({ matchOutro: null });
        outro.showResults();
    }

    onEvent(name, data) {
        const { session } = this;
        const here = this.client.state?.you?.planet;
        this.coach?.noteEvent(name, data);
        switch (name) {
            case BR_EVENT.JUMP_SPOOL:
                this.warp = { phase: 'spool', elapsed: 0, seconds: Number.isFinite(data?.seconds) ? Math.max(0.1, data.seconds) : 1 };
                session.onWarp('spool');
                break;
            case BR_EVENT.JUMP_REFUSED:
                session.showToast(`mp.jump.refused.${String(data?.reason)}`);
                break;
            case BR_EVENT.COLLAPSE:
                if (data?.status === PLANET_STATUS.SAFE) break;
                session.showToast(`mp.collapse.${String(data?.status)}`, { planet: planetName(data?.planet) });
                // The alarm is for whoever is on that planet; the rest only read about it.
                if (data?.planet === here) session.playCue('alarm');
                break;
            case BR_EVENT.CAPTURED:
                session.showToast('mp.captured', { planet: planetName(data?.planet), faction: factionName(data?.faction) });
                session.playCue('power');
                break;
            case BR_EVENT.REWARD:
                // (Paid more than the usual: the pilot's side is protected, and is told that this is why.)
                // (...or nothing at all: the station had been plundered.)
                session.showToast(data?.plundered ? 'mp.reward.plundered' : data?.share > 1 ? 'mp.reward.protected' : 'mp.reward', { points: Number(data?.points) || 0, summons: Number(data?.summons) || 0 });
                break;
            case BR_EVENT.REVIVED:
                session.showToast('mp.revived', { planet: planetName(data?.planet) });
                session.playCue('power');
                break;
            case BR_EVENT.RESPAWNED:
                session.showToast('mp.respawned', { planet: planetName(data?.planet) });
                break;
            case BR_EVENT.RESPAWN_REFUSED:
                session.showToast(`mp.respawn.refused.${String(data?.reason)}`);
                break;
            case BR_EVENT.SIDE_OUT:
                if (data?.faction === this.client.state?.you?.faction) {
                    session.showToast('mp.sideOut.yours');
                    session.playCue('alarm');
                } else {
                    session.showToast('mp.sideOut', { faction: factionName(data?.faction) });
                }
                break;
            case BR_EVENT.WARNING:
                session.showToast('mp.loyalty.warning');
                session.playCue('alarm');
                break;
            case BR_EVENT.BRANDED:
                session.showToast('mp.loyalty.branded');
                session.playCue('alarm');
                break;
            case BR_EVENT.DOCKED:
                session.showToast('mp.dock.docked', { seconds: Number(data?.seconds) || 0 });
                session.playCue('power');
                break;
            case BR_EVENT.UNDOCKED:
                session.showToast(`mp.dock.ended.${String(data?.reason)}`);
                break;
            case BR_EVENT.DOCK_REFUSED:
                session.showToast(`mp.dock.refused.${String(data?.reason)}`);
                break;
            case BR_EVENT.STATION_ALARM:
                // (No toast: the warning stays up in the alert stack while the station is being taken - stationAlarms.)
                session.playCue('alarm');
                break;
            case BR_EVENT.STATION_LOST:
                session.showToast('mp.station.lost', { planet: planetName(data?.planet), faction: factionName(data?.faction) });
                session.playCue('alarm');
                break;
            case BR_EVENT.PICKS:
                session.showToast('mp.equipment.earned');
                break;
            case BR_EVENT.KIT:
                session.showToast('mp.pirates.kit', { cooldown: Number(data?.cooldown) || 0, seconds: Number(data?.seconds) || 0, heldSeconds: Number(data?.heldSeconds) || 0 });
                break;
            // The pirates' raids, and their spoils.
            case BR_EVENT.SUMMONS:
                session.showToast('mp.raid.summons', { summons: Number(data?.summons) || 0, fighters: Number(data?.fighters) || 0 });
                session.playCue('power');
                break;
            case BR_EVENT.SUMMON_REFUSED:
                session.showToast(`mp.raid.refused.${String(data?.reason)}`);
                break;
            case BR_EVENT.RAID_VOTE:
                session.showToast(data?.you ? 'mp.raid.vote.put' : 'mp.raid.vote.asked', { name: String(data?.name ?? '').slice(0, 40), planet: planetName(data?.planet), seconds: Number(data?.seconds) || 0 });
                if (!data?.you) session.playCue('power');
                break;
            case BR_EVENT.RAID_VOTE_ENDED:
                // (A vote that passed is followed at once by the battleship: that says it.)
                if (data?.result !== 'passed') session.showToast(`mp.raid.vote.${String(data?.result)}`, { name: String(data?.name ?? '').slice(0, 40) });
                break;
            case BR_EVENT.RAID: {
                const params = { planet: planetName(data?.planet), name: String(data?.name ?? '').slice(0, 40), seconds: Number(data?.seconds) || 0 };
                const pirate = isPirate(this.client.state?.you?.faction);
                session.showToast(data?.you ? 'mp.raid.called.you' : pirate ? 'mp.raid.called.yours' : data?.planet === here ? 'mp.raid.called.here' : 'mp.raid.called.there', params);
                session.playCue(pirate ? 'power' : 'alarm');
                break;
            }
            case BR_EVENT.RAID_DOCKING:
                if (!isPirate(this.client.state?.you?.faction)) session.playCue('alarm');
                session.showToast(isPirate(this.client.state?.you?.faction) ? 'mp.raid.docking.yours' : 'mp.raid.docking.theirs', { planet: planetName(data?.planet), seconds: Number(data?.seconds) || 0 });
                break;
            case BR_EVENT.RAIDED:
                // (A pirate has heard what it brought them: `plunder`.)
                if (!isPirate(this.client.state?.you?.faction)) session.showToast('mp.raid.raided', { planet: planetName(data?.planet) });
                break;
            case BR_EVENT.PLUNDER:
                session.showToast('mp.raid.plunder', { planet: planetName(data?.planet), points: Number(data?.points) || 0, pieces: Number(data?.pieces) || 0 });
                session.playCue(CUE.SUPPLY);
                this.noteSpoils(data?.spoils, SPOILS_REASON.PLUNDER);
                break;
            case BR_EVENT.RAID_LOST: {
                const pirate = isPirate(this.client.state?.you?.faction);
                const params = { planet: planetName(data?.planet), name: String(data?.name ?? '').slice(0, 40), faction: factionName(data?.by) };
                if (pirate) session.showToast('mp.raid.lost.yours', params);
                else session.showToast(data?.loot ? (data?.name ? 'mp.raid.lost.byPilot' : 'mp.raid.lost.loot') : 'mp.raid.lost.theirs', params);
                break;
            }
            case BR_EVENT.LOOT:
                if (!isPirate(this.client.state?.you?.faction)) {
                    session.showToast('mp.loot.dropped', { item: equipmentName(data?.item), seconds: Number(data?.seconds) || 0 });
                    session.playCue(CUE.SUPPLY);
                }
                break;
            case BR_EVENT.LOOT_TAKEN:
                if (data?.you) {
                    session.showToast('mp.loot.takenYou', { item: equipmentName(data.item) });
                    session.playCue(CUE.SUPPLY);
                    this.noteSpoils([data.item], SPOILS_REASON.LOOT);
                } else {
                    session.showToast('mp.loot.taken', { name: String(data?.name ?? '').slice(0, 40), faction: factionName(data?.faction), item: equipmentName(data?.item) });
                }
                break;
            case BR_EVENT.LOOT_GONE:
                if (!isPirate(this.client.state?.you?.faction)) session.showToast('mp.loot.gone');
                break;
            case BR_EVENT.SPOILS_LOST:
                session.showToast('mp.spoils.lost');
                this.noteSpoils(null);
                break;
            case BR_EVENT.EQUIPMENT_USED:
                session.showToast(`mp.equipment.${String(data?.item)}.used`);
                session.playCue('power');
                break;
            case BR_EVENT.EQUIPMENT_LOST:
                session.showToast(`mp.equipment.${String(data?.item)}.lost`);
                break;
            case BR_EVENT.BEACON_SET:
                session.showToast('mp.equipment.beaconSet', { planet: planetName(data?.planet) });
                break;
            case BR_EVENT.FLARE_WARNING:
                session.showToast('mp.flare.warning', { seconds: Number(data?.seconds) || 0 });
                session.playCue('alarm');
                break;
            case BR_EVENT.FLARE_START:
                session.showToast('mp.flare.start', { seconds: Number(data?.seconds) || 0 });
                session.playCue(CUE.FLARE);
                break;
            case BR_EVENT.FLARE_END:
                session.showToast('mp.flare.end');
                session.playCue('power');
                break;
            case BR_EVENT.DROP_WARNING:
                session.showToast('mp.drop.warning', { planet: planetName(data?.planet), item: equipmentName(data?.item), seconds: Number(data?.seconds) || 0 });
                session.playCue(CUE.SUPPLY);
                break;
            case BR_EVENT.DROP_LANDED:
                session.showToast(data?.planet === here ? 'mp.drop.landedHere' : 'mp.drop.landed', { planet: planetName(data?.planet), item: equipmentName(data?.item) });
                // Whoever is there sees it drop out of warp; the rest only read about it.
                if (data?.planet === here) this.landPod();
                break;
            case BR_EVENT.DROP_TAKEN:
                if (data?.you) {
                    session.showToast(data.picked ? 'mp.drop.takenPick' : 'mp.drop.takenYou', { item: equipmentName(data.item) });
                    session.playCue(CUE.SUPPLY);
                } else {
                    session.showToast('mp.drop.taken', { name: String(data?.name ?? '').slice(0, 40), faction: factionName(data?.faction), planet: planetName(data?.planet) });
                }
                break;
            case BR_EVENT.DROP_LOST:
                session.showToast(`mp.drop.lost.${String(data?.reason)}`, { planet: planetName(data?.planet) });
                break;
            // A meteor shower: an alarm for those at its planet, word of it for everybody else.
            case BR_EVENT.METEOR_WARNING:
                session.showToast(data?.planet === here ? 'mp.meteors.warning.here' : 'mp.meteors.warning.there', { planet: planetName(data?.planet), seconds: Number(data?.seconds) || 0 });
                if (data?.planet === here) session.playCue('alarm');
                break;
            case BR_EVENT.METEOR_START:
                session.showToast(data?.planet === here ? 'mp.meteors.start.here' : 'mp.meteors.start.there', { planet: planetName(data?.planet), seconds: Number(data?.seconds) || 0 });
                if (data?.planet === here) session.playCue(CUE.METEORS);
                break;
            case BR_EVENT.METEOR_END:
                session.showToast(data?.planet === here ? 'mp.meteors.end.here' : 'mp.meteors.end.there', { planet: planetName(data?.planet) });
                if (data?.planet === here) session.playCue('power');
                break;
            case BR_EVENT.PLANET_TAKEN:
                session.showToast('mp.conquest.taken', { planet: planetName(data?.planet), faction: factionName(data?.faction) });
                break;
            case BR_EVENT.TIME_LEFT:
                session.showToast('mp.conquest.timeLeft', { time: clockText(Number(data?.seconds) || 0) });
                session.playCue('alarm');
                break;
            case BR_EVENT.REENTERED:
                session.showToast('mp.conquest.reentered', { planet: planetName(data?.planet) });
                break;
            case BR_EVENT.PROTECTION_START: {
                // For the side it helps, something to use; for everybody else, something to watch out for.
                const yours = data?.faction === this.client.state?.you?.faction;
                session.showToast(yours ? 'mp.protection.start.yours' : 'mp.protection.start.other', { faction: factionName(data?.faction), seconds: Number(data?.seconds) || 0 });
                session.playCue(yours ? 'power' : 'alarm');
                break;
            }
            case BR_EVENT.PROTECTION_END:
                session.showToast(data?.faction === this.client.state?.you?.faction ? 'mp.protection.end.yours' : 'mp.protection.end.other', { faction: factionName(data?.faction) });
                break;
            default:
        }
    }

    // ---- The pilot's own keys and windows -----------------------------------------------------

    /**
     * Keys and buttons that belong to this mode (input/InputController.js MATCH_KEYS). With the
     * player's ship lost, the next-target key (T, Tab) steps through the pilots they may watch.
     */
    handleAction(action) {
        const state = this.client.state;
        // Nothing to open while the story is being told.
        if (this.outro || state?.intro != null) return Object.values(MATCH_ACTION).includes(action);
        if (action === 'cycleTarget' && state?.you && !state.you.alive) {
            this.watchNext(1);
            return true;
        }
        if (action === MATCH_ACTION.REPLAY) {
            if (!this.stopReplay()) this.startReplay();
            return true;
        }
        switch (action) {
            case MATCH_ACTION.MAP:
                // A replay on screen: the key (in the headset, A) ends it, and what was there before is back.
                if (this.stopReplay()) return true;
                // In the headset, watching with the menu put away: the same button (A) brings the menu back.
                if (this.watchView) this.setWatchView(false);
                else this.setPanel(this.panel === MATCH_PANEL.MAP ? null : MATCH_PANEL.MAP);
                return true;
            case MATCH_ACTION.REFIT:
                if (state?.you?.alive && state.you.points > 0) this.openRefit();
                return true;
            case MATCH_ACTION.SUMMON:
                // While the pirates vote on a call, the same key says yes to it - from a pilot who is down, too.
                if (state?.you?.raidVote) {
                    if (!state.you.raidVote.you) this.client.request(BR_REQUEST.SUMMON_VOTE, { agree: true });
                } else if (state?.you?.alive && state.you.summons > 0) this.client.request(BR_REQUEST.SUMMON);
                return true;
            case MATCH_ACTION.SUMMON_NO:
                if (state?.you?.raidVote && !state.you.raidVote.you) this.client.request(BR_REQUEST.SUMMON_VOTE, { agree: false });
                return true;
            case MATCH_ACTION.DOCK:
                // One key clamps on and lets go; if the ship cannot dock here the host says why.
                // Shot down, the same key comes back at the first station offered, once the wait is over.
                if (state?.you?.alive) this.client.request(this.docked ? BR_REQUEST.UNDOCK : BR_REQUEST.DOCK);
                else if (state?.you?.respawn) this.respawnAtFirst();
                return true;
            case MATCH_ACTION.EQUIPMENT:
                this.setPanel(this.panel === MATCH_PANEL.EQUIPMENT ? null : MATCH_PANEL.EQUIPMENT);
                return true;
            default:
                return false;
        }
    }

    get panel() {
        return this.openPanel;
    }

    /** Opens one of the mode's windows (MATCH_PANEL), or closes whichever is open (null). */
    setPanel(panel) {
        this.openPanel = panel;
        this.session.ui.set({ matchPanel: panel });
    }

    /** The refit window of the campaign, here for spending the points a captured planet pays. */
    openRefit() {
        const { you } = this.client.state;
        const ship = this.session.world.player;
        if (!ship) return;
        this.refitOpen = true;
        this.session.ui.set({ refit: { points: you.points, classId: ship.classId, upgrades: you.upgrades, inFlight: true } });
    }

    applyRefit(added) {
        this.refitOpen = false;
        if (added && Object.values(added).some((levels) => levels > 0)) this.client.request(BR_REQUEST.REFIT, { added });
    }

    /** True while the player's ship is clamped on to a station. */
    get docked() {
        return this.client?.state?.you?.dock?.left != null;
    }

    /** False while a story has the screen to itself - before the match, and its ending: nothing is typed over it. */
    canChat() {
        return !this.outro && this.client.state?.intro == null;
    }

    /**
     * True while the player flies at a planet the black hole has swallowed: nothing they send
     * gets out of it (BattleRoyaleMode `cutOff` - the host drops it; this is so their own
     * device can tell them at once).
     */
    cutOff() {
        const state = this.client?.state;
        const you = state?.you;
        if (!you?.alive || !you.planet || !this.session.world.player?.alive) return false;
        return state.planets.find((planet) => planet.id === you.planet)?.status === PLANET_STATUS.SWALLOWED;
    }

    /**
     * With a window of the mode's open the pilot is not flying: the ship holds its course. Nor
     * are they while the ship is docked: the station has it.
     */
    holdsAttention() {
        return this.openPanel !== null || this.refitOpen || this.outro !== null || this.docked;
    }

    /**
     * The controls the player's ship is flown with this frame: the pilot's own, but for a moment
     * after a station lets go of it. A docked ship is held nose to the door, so whether the
     * station was taken or the pilot let go, it comes free facing the tower: it is turned about by
     * itself, nose out along the lane it came in by - the way ships leave the station - so that
     * the pilot does not have to every time. The turn is flown by the ship's own stick
     * (core/systems/autoHelm.js): as fast as that ship turns, no faster, and the host is told
     * nothing but a stick. Throttle and guns stay the pilot's, and so is the helm the moment they
     * steer; until they do the nose is kept on the lane (a mouse resting off centre would swing
     * it away again). It goes on under the map. Not for a ship that is leaving by a jump, nor
     * where the station has gone down with its planet.
     * @param {import('../../core/Ship.js').Ship} own the player's ship
     * @param {object} controls what the pilot holds (nothing while a window has their eyes)
     * @param {number} dt
     */
    helm(own, controls, dt) {
        const helm = this.noseOut;
        const { docked } = this;
        const letGo = !docked && this.clampedShip === own;
        this.clampedShip = docked ? own : null;
        const state = this.client?.state;
        const you = state?.you;
        if (docked || !you?.alive || you.jump?.to) {
            helm.release();
            return controls;
        }
        if (letGo) {
            const here = state.planets.find((planet) => planet.id === you.planet);
            const sector = SECTORS[SECTOR_OF[you.planet]];
            if (sector && here && here.status !== PLANET_STATUS.SWALLOWED) {
                // The station's own attitude: its nose is the way out of its dock, as a ship coming back leaves it (BattleRoyaleMode `stationExit`).
                helm.engage(own, stationPose(sector.playerStart, BATTLE_ROYALE.station).quaternion);
            }
        }
        return helm.steer(own, controls, dt);
    }

    /** Spends one of the player's choices of equipment (EQUIPMENT). */
    pickEquipment(item) {
        this.client.request(BR_REQUEST.PICK, { item });
    }

    /** Sends a beacon to a planet next to the player's. */
    launchBeacon(planetId) {
        this.client.request(BR_REQUEST.BEACON, { to: planetId });
    }

    jumpTo(planetId) {
        this.client.request(BR_REQUEST.JUMP, { to: planetId });
        this.setPanel(null);
    }

    /** Shot down: asks to come back at the station of `planetId` (one the player's side holds; the host checks). */
    respawnAt(planetId) {
        // (Whoever asks to fly again has seen enough of how they stopped.)
        this.stopReplay();
        this.client.request(BR_REQUEST.RESPAWN, { at: planetId });
    }

    // ---- The replay of the player's last flight ------------------------------------------------

    /**
     * Shot down: shows the last seconds of the flight again, from outside the ship, as this
     * device recorded them (ClientMatch `beginReplay`). Only the picture changes: the wait to
     * come back runs on, the choice of a station stays open, and the host is told nothing.
     * Returns false if there is nothing to show.
     */
    startReplay() {
        const you = this.client?.state?.you;
        if (!you || you.alive || this.outro || this.intro) return false;
        return this.client.beginReplay();
    }

    /** Ends the replay, if one is on screen (and says whether one was): the picture is the match's again. */
    stopReplay() {
        if (!this.client?.replay) return false;
        this.client.endReplay();
        return true;
    }

    /** A replay has begun on this device (`playing`), or ended (ClientMatch). */
    onReplay(playing) {
        if (!playing) return;
        this.replayRuns += 1;
        // A window of the mode's would be in front of it; in the headset, so would the menu of a pilot who is down.
        this.setPanel(null);
    }

    /**
     * What the HUD shows of the replay (the store's `matchReplay`): null while there is none to
     * be had; `{ playing: false, seconds }` while one can be asked for (how many seconds of flight
     * it shows before the ship is lost); and while one is on screen `{ playing: true, run, seconds,
     * left, foe }` - which showing this is, how long all of it is and how much is left (seconds),
     * and whether the ship that destroys the player's is being pointed out (as its target: the HUD names it).
     */
    publishReplay() {
        const { client, session } = this;
        const { replay } = client;
        let shown = null;
        if (replay) {
            const { clip } = replay;
            shown = {
                playing: true,
                run: this.replayRuns,
                seconds: Math.round((clip.until - clip.from) * 10) / 10,
                left: Math.max(0, Math.ceil(clip.until - replay.time)),
                foe: Boolean(session.world.spectatingFoe),
            };
        } else if (client.canReplay && client.state?.you && !client.state.you.alive) {
            const { lostAt, keyframes, seconds } = client.tape;
            // (A replay starts at a keyframe, a moment before the seconds the tape keeps: those are what is promised.)
            shown = { playing: false, seconds: Math.min(seconds, Math.max(1, Math.round(lostAt - keyframes[0].at))) };
        }
        session.showOnHud({ matchReplay: shown });
    }

    /** Comes back at the first station offered - where the host would send the player anyway - if the wait is over. */
    respawnAtFirst() {
        const respawn = this.client.state?.you?.respawn;
        if (respawn && respawn.wait === 0 && respawn.stations.length > 0) this.respawnAt(respawn.stations[0]);
    }

    // ---- Watching a comrade fly, while the player's own ship is lost --------------------------

    /** Asks to watch a pilot fly (player id), or to stop (null). The host decides who may be watched. */
    watch(playerId) {
        // (Asked for while the replay of their own flight is on: that ends, for the comrade's.)
        if (playerId) this.stopReplay();
        this.client.request(BR_REQUEST.WATCH, { id: playerId });
    }

    /**
     * The pilots this player may watch now, as player ids: their comrades in the air - or, once
     * their side is out, everybody still flying, comrades of theirs first. Empty while they fly.
     */
    watchCandidates() {
        const state = this.client?.state;
        const you = state?.you;
        if (!you || you.alive) return [];
        const comrades = you.team.filter((mate) => mate.alive).map((mate) => mate.id);
        if (!you.out) return comrades;
        const others = state.players.filter((player) => player.alive && player.id !== this.client.localPlayerId && !comrades.includes(player.id))
            .sort((a, b) => a.name.localeCompare(b.name)).map((player) => player.id);
        return [...comrades, ...others];
    }

    /** Watches the next pilot (`step` 1) or the one before (-1) of those that may be watched, from the one watched now. */
    watchNext(step = 1) {
        const list = this.watchCandidates();
        if (list.length === 0) return;
        const at = list.indexOf(this.client.state.you.watching);
        const next = at < 0 ? (step > 0 ? list[0] : list[list.length - 1]) : list[(at + step + list.length) % list.length];
        if (next !== this.client.state.you.watching) this.watch(next);
    }

    /**
     * VR: puts the menu of a pilot who is down away (`on`) so they see whom they watch, or
     * brings it back (xr/VRMatchMenu.js; a press of A does that).
     */
    setWatchView(on) {
        if (this.watchView === on) return;
        this.watchView = on;
        this.session.ui.set({ matchWatchView: on });
    }

    /** Points the view at the ship of the pilot being watched, if it is in the picture (world.spectating; scene/PlayerCamera.jsx). */
    followWatched() {
        const { world } = this.session;
        const you = this.client?.state?.you;
        const id = you && !you.alive ? you.watching : null;
        if (!id) {
            world.spectating = null;
            // Back in a ship, or watching nobody: nothing to keep the menu away for.
            this.setWatchView(false);
            return;
        }
        if (world.spectating?.alive && world.spectating.pilotId === id) return;
        world.spectating = world.ships.find((ship) => ship.isPlayer && ship.alive && ship.pilotId === id) ?? null;
    }

    /** The player is somewhere new (a jump, a comeback, or the start): the streaks let go. */
    onZoneEntered() {
        if (this.warp?.phase !== 'spool') return;
        this.warp = { phase: 'exit', elapsed: 0, seconds: WARP_EXIT_SECONDS };
        this.session.onWarp('arrive');
    }

    // ---- The system's events: a solar flare, a supply pod, a meteor shower (events.js) ---------

    /**
     * What the host says is happening to the whole system, as it shows where the player is.
     * A flare: its glare on the HUD - faint from the alarm, full while it is on - and, while it
     * is on, the short sight every device's markers and radar keep to (World `flare`; the host
     * has its own, for the locks). A supply pod at this planet: its mark, then the pod itself
     * (World `supplyPod`, scene/SupplyPodLayer.jsx), and the waypoint to it, which comes before
     * the dock's for as long as the pod is there. A meteor shower here: the waypoint marks where
     * its rocks come from, so a pilot knows which way to look (the rocks themselves are the
     * world's: World `meteors`, scene/MeteorShowerLayer.jsx).
     */
    followEvents(dt) {
        const { session } = this;
        const { world } = session;
        const state = this.client?.state;
        const { flare = null, drop = null } = state?.events ?? {};
        const on = Boolean(flare) && flare.in === 0;
        world.flare.sensorRange = on ? BATTLE_ROYALE.events.flare.sensorRange : Infinity;
        const glare = on ? 1 : flare ? FLARE_WARNING_GLARE : 0;
        world.flare.glare += (glare - world.flare.glare) * Math.min(1, GLARE_RATE * dt);
        if (world.flare.glare < 0.002 && glare === 0) world.flare.glare = 0;
        this.markMeteors();

        // (Shot down and watching a comrade: the pod at the planet they fly at - it is their sky on the screen.
        // None in the replay of a flight: what is there now was not there then.)
        const at = (watchedPilot(state) ?? state?.you)?.planet;
        const here = drop && drop.planet === at && !this.client.replay ? drop : null;
        if (!here) {
            if (session.waypoint?.kind === POD_WAYPOINT) session.setWaypoint(null);
            // No pod: what the wreck of a pirate battleship has left here is drawn as one, in the pirates' colour.
            this.followLoot(at);
            return;
        }
        if (session.waypoint?.kind === LOOT_WAYPOINT) session.setWaypoint(null);
        const { size, beam } = BATTLE_ROYALE.events.drop;
        const pod = world.supplyPod?.tint ? null : world.supplyPod;
        const fresh = pod ?? { position: new Vector3(), landed: false, size, beam, tint: null };
        this.showPod(fresh, here);
    }

    /** Puts a supply pod where the host says it is, with the HUD's marker on it (`followEvents`). */
    showPod(pod, here) {
        const { session } = this;
        const { world } = session;
        pod.position.fromArray(here.at);
        pod.landed = here.in === 0;
        world.supplyPod = pod;
        const labelKey = pod.landed ? 'mp.waypoint.pod' : 'mp.waypoint.podComing';
        if (session.waypoint?.kind !== POD_WAYPOINT || session.waypoint.labelKey !== labelKey || !session.waypoint.position.equals(pod.position)) {
            session.setWaypoint({ placement: [...here.at], labelKey, kind: POD_WAYPOINT });
        }
    }

    /**
     * What the wreck of a pirate battleship has left at the planet the player flies at (`at`), if
     * anything: drawn as a pod in the pirates' colour (World `supplyPod` with a `tint`) - and,
     * for a pilot who may take it (anybody but a pirate), with the HUD's marker on it. Not in
     * the replay of a flight.
     */
    followLoot(at) {
        const { session } = this;
        const { world } = session;
        const state = this.client?.state;
        const loot = this.client.replay ? null : state?.planets?.find((planet) => planet.id === at)?.loot ?? null;
        const mayTake = Boolean(loot) && Boolean(state?.you?.alive) && !isPirate(state.you.faction);
        if (!loot) world.supplyPod = null;
        else {
            const { size, beam } = BATTLE_ROYALE.raid.loot;
            const pod = world.supplyPod?.tint ? world.supplyPod : { position: new Vector3(), landed: true, size, beam, tint: LOOT_TINT };
            pod.position.fromArray(loot.at);
            world.supplyPod = pod;
        }
        const marked = session.waypoint?.kind === LOOT_WAYPOINT;
        if (!mayTake) {
            if (marked) session.setWaypoint(null);
        } else if (!marked || !session.waypoint.position.equals(world.supplyPod.position)) {
            session.setWaypoint({ placement: [...loot.at], labelKey: 'mp.waypoint.loot', kind: LOOT_WAYPOINT });
        }
    }

    /**
     * Says what spoils the pilot has just been given, and what each does, for a while
     * (`spoilsNote` of the UI's state; SPOILS_NOTE_SECONDS) - or, with none, takes the note down.
     */
    noteSpoils(spoils, reason = null) {
        const list = Array.isArray(spoils) ? SPOIL_ORDER.filter((spoil) => spoils.includes(spoil)) : [];
        this.spoilsNoteLeft = list.length > 0 ? SPOILS_NOTE_SECONDS : 0;
        this.session?.ui.set({ spoilsNote: list.length > 0 ? { spoils: list, reason } : null });
    }

    /**
     * While a meteor shower is in this place's sky the HUD's waypoint stands up its stream
     * (BATTLE_ROYALE.events.meteors `radiant` metres from the middle of the stretch it crosses):
     * the rocks come from there, straight at the pilot's part of the sky. Before the dock's, like
     * a pod's - and not in the replay of a flight, where the marker belongs to the flight.
     */
    markMeteors() {
        const { session } = this;
        const shower = this.client.replay ? null : session.world.meteors;
        const marked = session.waypoint?.kind === METEOR_WAYPOINT ? session.waypoint.shower : null;
        if (shower === marked) return;
        if (!shower) session.setWaypoint(null);
        else {
            const placement = shower.radiant(BATTLE_ROYALE.events.meteors.radiant, new Vector3()).toArray();
            session.setWaypoint({ placement, labelKey: 'mp.waypoint.meteors', kind: METEOR_WAYPOINT, shower });
        }
    }

    /** The pod drops out of warp where the player is: a flash at its mark, and the sound of an arrival. */
    landPod() {
        const drop = this.client.state?.events?.drop;
        if (!drop) return;
        this.session.world.events.emit(GAME_EVENTS.WARP_FLASH, { position: new Vector3().fromArray(drop.at), size: BATTLE_ROYALE.events.drop.size, quaternion: NO_TURN.clone() });
    }

    /**
     * Keeps the marker on the dock of the station here for as long as it is worth flying
     * to: until the player's own side holds it, or the planet is swallowed and nobody can dock
     * there any more. (A supply pod here has the marker first: `followEvents`.)
     *
     * The marker is given as a point of the station itself (the mouth, in the station's own
     * axes), not as a place worked out once: the next planet's station is turned another way -
     * the one at the stargate faces the opposite way from the rest - and a marker made at one
     * station is still there after a jump to another that is not the player's side's either.
     */
    markDock() {
        const { session } = this;
        const state = this.client?.state;
        const here = state?.planets?.find((planet) => planet.id === state.you?.planet);
        const worthIt = state?.you?.alive && here && here.owner !== state.you.faction && here.status !== PLANET_STATUS.SWALLOWED && !this.docked;
        const station = worthIt ? session.world.findByTag(STATION_TAG) : null;
        if (!station) {
            if (session.waypoint?.placement.anchor === STATION_TAG) session.setWaypoint(null);
        } else if (!session.waypoint) {
            session.setWaypoint({ placement: { anchor: STATION_TAG, local: DOCK_MOUTH }, labelKey: 'mp.waypoint.dock' });
        }
    }

    /**
     * How the stargate shows while the match is still being fought: asleep until the last
     * stand, then charging as the countdown runs out, in the colour of whoever holds its station
     * (as far as this player knows).
     */
    followGate() {
        const state = this.client?.state;
        const field = this.session.world.gateField;
        const { charge } = BATTLE_ROYALE.gate;
        const left = state?.finalStand;
        field.open = 0;
        field.shut = 0;
        field.pulse = 0;
        field.faction = state?.planets?.find((planet) => planet.id === GATE_PLANET.id)?.owner ?? null;
        field.charge = left == null ? charge.asleep
            : charge.lastStand + (charge.ready - charge.lastStand) * (1 - Math.min(1, left / BATTLE_ROYALE.collapse.finalStand));
    }

    update(dt) {
        if (this.outro) {
            this.updateOutro(dt);
            return;
        }
        // The story before the match has the picture to itself, as the ending has.
        if (this.intro) {
            this.intro.update(dt);
            return;
        }
        // Once the match is decided the picture is the ending's stage, and stays as it left it.
        if (this.session && !this.decided) {
            this.coach?.update(dt);
            if (this.spoilsNoteLeft > 0) {
                this.spoilsNoteLeft -= dt;
                if (this.spoilsNoteLeft <= 0) this.noteSpoils(null);
            }
            this.followEvents(dt);
            this.markDock();
            this.followGate();
            // (In the replay of the player's flight the view is the tape's: ClientMatch `watchReplay`.)
            if (!this.client.replay) this.followWatched();
            this.followFall(dt);
            this.showGravityShields();
            this.pullOwnShip();
            this.publishReplay();
        }
        const { warp } = this;
        const world = this.session?.world;
        if (!warp || !world) return;
        warp.elapsed += dt;
        const progress = Math.min(1, warp.elapsed / warp.seconds);
        world.warpFactor = warp.phase === 'spool' ? progress : 1 - progress;
        // A spool whose jump never came (the ship was shot down first) fades by itself.
        if (warp.phase === 'spool' && warp.elapsed > warp.seconds + 1) this.warp = { phase: 'exit', elapsed: 0, seconds: WARP_EXIT_SECONDS };
        else if (warp.phase === 'exit' && progress >= 1) this.warp = null;
    }

    // ---- The planet the player is at, falling into the black hole ------------------------------

    /**
     * What the black hole is doing to the place the player is at (or watches a comrade at), as
     * the host's clock has it this frame (planetFall.js): the hole in the sky where the sun was,
     * the planet drawn out towards it and torn away, small hulls shaken - but not a pilot's whose
     * gravity shield is on - and explosions on the great ones. Whoever comes to the place late finds
     * the fall as far along as it is. The moment the planet is swallowed: a flash, and a sound.
     *
     * In the replay of the player's last flight it is the place that flight ended at, and the
     * fall as far along as it was then: the moment on the tape, as long ago as that was.
     */
    followFall(dt) {
        const { session } = this;
        const { world } = session;
        const you = this.client?.state?.you;
        const replay = this.client?.replay ?? null;
        const at = replay ? PLANET_IN[replay.clip.start.sectorId] : you?.planet;
        const here = at ? this.client.state?.planets.find((planet) => planet.id === at) ?? null : null;
        const ago = replay && this.lostAt !== null ? Math.max(0, this.fallClock.now() - this.lostAt + replay.clip.lostAt - replay.time) : 0;
        const was = this.fall.phase;
        const fall = here ? this.fallClock.momentOf(here, BATTLE_ROYALE.collapse.show, this.fall, ago) : Object.assign(this.fall, NO_TIDE, { phase: FALL_PHASE.SAFE, size: 0, gone: 0 });
        world.singularity.size = fall.size;
        const { strain, falling, cracked, broken, ripped, stream, drained, flash } = fall;
        Object.assign(world.tide, { strain, falling, cracked, broken, ripped, stream, drained, flash });
        if (fall.phase === FALL_PHASE.SAFE) {
            this.fallPlace = null;
            return;
        }
        holeDirection(SECTOR_OF[here.id], world.singularity.direction);
        // Seen happening, not found already done: the planet goes with a crash.
        if (fall.phase === FALL_PHASE.GONE && was === FALL_PHASE.FALLING && this.fallPlace === here.id) session.playCue(CUE.SWALLOWED);
        this.fallPlace = here.id;

        const shielded = you?.shielded ?? [];
        for (const ship of world.ships) ship.tideProof = ship.isPlayer && shielded.includes(ship.pilotId);
        blastHulls(world, strain, dt);
    }

    /**
     * The gravity shields that are on where the player is (their own too) are seen round their
     * ships (`Ship.tideShell`; scene/EquipmentEffectsLayer.jsx) for as long as they are on. (The
     * host names them only where the black hole pulls: a shield comes on at its first pull.)
     */
    showGravityShields() {
        const shielded = this.client?.state?.you?.shielded ?? [];
        for (const ship of this.session.world.ships) ship.tideShell = ship.isPlayer && shielded.includes(ship.pilotId);
    }

    /**
     * The pilot's own ship is flown on this device ahead of the host (net/match/ShipPredictor.js):
     * by the same pull the host flies it by (BattleRoyaleMode.updateCollapse), so its helm fails
     * and it tumbles here as it does there (core/systems/tidalStress.js). None behind a gravity shield.
     */
    pullOwnShip() {
        const own = this.session.world.player;
        if (!own) return;
        const shielded = this.client?.state?.you?.shielded;
        const pulled = this.fall.phase !== FALL_PHASE.SAFE && own.alive && !own.arriving && !shielded?.includes(own.pilotId);
        own.tidePull = pulled ? this.fall.strain : 0;
    }

    /**
     * A ship has been destroyed. At a swallowed planet the wreck of anything the hole was
     * dragging (the station, the computer-flown ships: BattleRoyaleMode.dragFleets) keeps
     * falling the way it was going.
     */
    onShipDestroyed(ship) {
        // The player's own: when that was, for the replay of it (`followFall`).
        if (ship === this.session.world.player) this.lostAt = this.fallClock.now();
        if (this.fall.phase !== FALL_PHASE.GONE || this.outro || this.intro || ship.isPlayer || ship.parent) return;
        const { drag, fills } = BATTLE_ROYALE.collapse.show;
        ship.velocity.addScaledVector(this.session.world.singularity.direction, dragOf(ship, drag) * Math.min(fills, this.fall.gone));
    }

    /** The objective line: where the player stands with the collapse. */
    missionHud() {
        const state = this.client?.state;
        const here = state?.planets?.find((planet) => planet.id === state.you?.planet);
        let objective = null;
        if (state?.you?.alive && here) {
            const mine = here.owner === state.you.faction;
            if (this.docked) objective = { key: 'mp.objective.docking', params: { seconds: Math.ceil(state.you.dock.left) } };
            else if (state.finalStand !== null && here.status === PLANET_STATUS.SAFE) objective = { key: 'mp.objective.gate', params: { seconds: state.finalStand } };
            else if (here.status === PLANET_STATUS.COLLAPSING) objective = { key: 'mp.objective.flee', params: { seconds: here.changesIn ?? 0 } };
            else if (here.status === PLANET_STATUS.SWALLOWED) objective = { key: 'mp.objective.doomed', params: null };
            // The dock holds one ship: a comrade's in it is to be covered, another side's to be shot off it.
            else if (!mine && here.docking) objective = { key: here.docking === state.you.faction ? 'mp.objective.cover' : 'mp.objective.dislodge', params: null };
            // Conquest: no way out to make for - what is held is to be kept, and the next one taken.
            else if (this.conquest && mine) objective = { key: 'mp.conquest.objective.held', params: null };
            else objective = { key: mine ? 'mp.objective.outward' : 'mp.objective.station', params: null };
        }
        // The ship is turning itself about out of a dock: said until it has, or the pilot takes the helm (`helm`).
        if (objective && this.noseOut.turning) return { escort: null, boss: null, progress: null, objective: { key: 'mp.objective.noseOut', params: null } };
        // A training match says what to do next, where the match's own line does not already.
        return { escort: null, boss: null, progress: null, objective: (objective && this.coach?.nextStep()) || objective };
    }

    dispose() {
        if (this.session) {
            this.session.world.warpFactor = 0;
            this.session.world.screenFade = 0;
            Object.assign(this.session.world.gateField, { charge: 0, open: 0, shut: 0, pulse: 0, faction: null });
            this.session.world.singularity.size = 0;
            Object.assign(this.session.world.tide, NO_TIDE);
            Object.assign(this.session.world.flare, { shieldRegen: 1, sensorRange: Infinity, glare: 0 });
            this.session.world.supplyPod = null;
            this.session.world.spectating = null;
            this.session.setWaypoint(null);
            this.session.ui.set({ spoilsNote: null });
        }
        this.warp = null;
        this.outro = null;
        this.stopListening?.();
        this.stopListening = null;
        this.fall = { phase: FALL_PHASE.SAFE };
        if (this.intro) {
            this.intro = null;
            this.session?.ui.set({ matchIntro: null });
        }
        this.decided = false;
        this.openPanel = null;
        this.refitOpen = false;
        if (this.watchView) this.setWatchView(false);
        this.lostAt = null;
        this.coach = null;
        this.noseOut.release();
        this.clampedShip = null;
        this.session?.ui.set({ matchTraining: null });
        this.session?.showOnHud({ matchReplay: null });
    }
}
