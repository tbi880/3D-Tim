import { ABILITIES, ABILITY_DENIED_CUE, ABILITY_PHASE, PASSIVES } from '../config/abilities.js';
import { MUSIC_TRACKS } from '../config/gameConfig.js';
import { SHIP_EFFECT } from '../config/shipEffects.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { areHostile } from '../core/systems/damage.js';
import { SESSION_EVENTS } from '../state/GameSession.js';
import { StrainNoises, hullStress } from './hullStrain.js';
import { HULL_SAMPLE_RATE, HullSoundWorks } from './metalStress.js';
import { WarpArrivalAudio } from './WarpArrivalAudio.js';

/**
 * All game audio. Sound effects are synthesised with the Web Audio API (no asset files to
 * ship or host); music reuses the site's existing soundtrack from the asset bucket.
 *
 * Browsers only allow audio after a user gesture, so nothing plays until `unlock()` is
 * called from a click / key handler.
 */

const MASTER_VOLUME = 0.5;
const MUSIC_VOLUME = 0.32;
const MUSIC_FADE_SECONDS = 1.5;
/** Sounds further than this from the player are not played at all. */
const HEARING_RANGE = 2600;
/**
 * A hull in a black hole's pull (hullStrain.js): the sound of metal being bent, heard from
 * inside it. Tim's choice for it is a recording of metal under stress (`HULL_RECORDING`, in the
 * asset bucket): each groan of the hull is that recording, a little lower or higher, bending as
 * it goes, now and then joined part of the way in - and they overlap, so the strain never stops.
 * Where the recording cannot be had (not in the bucket, no network) the hull's sounds are made
 * instead (metalStress.js, once, `HULL_WORK_MS` milliseconds of it a frame): a steady strain
 * and groans over it. How loud the made strain is at its worst, and a groan at its least and worst.
 */
const HULL_RECORDING = 'game/sound/metal-stress.mp3';
/** However loud the recording is, it is played as loud as a made groan is (this root-mean-square level, before `GROAN_GAIN`). */
const RECORDING_LEVEL = 0.2;
/** The recording is played anywhere between these speeds, bending by up to `RECORDING_BEND` of that; this often it is joined part of the way in - between these seconds - coming up over `RECORDING_FADE`. */
const RECORDING_RATE = Object.freeze([0.9, 1.1]);
const RECORDING_BEND = 0.04;
const RECORDING_JOINED = 0.3;
const RECORDING_JOIN = Object.freeze([0.5, 2.2]);
const RECORDING_FADE = 0.25;
const HULL_WORK_MS = 2;
const STRAIN_GAIN = 1;
const TEXTURE_GAIN = 0.15;
const GROAN_GAIN = Object.freeze([0.14, 0.3]);
/** The steady strain is played this much slower or faster (so lower or higher) from the least pull to the worst; a groan anywhere between its two, and bending by up to `GROAN_BEND` of that as it goes. */
const TEXTURE_RATE = Object.freeze([0.94, 1.07]);
const GROAN_RATE = Object.freeze([0.86, 1.12]);
const GROAN_BEND = 0.07;
/** Seconds the hollow of the hull goes on sounding after a noise in it, and how much of that is mixed in. */
const HULL_TAIL_SECONDS = 2.2;
const HULL_TAIL = 0.4;
/**
 * A black hole's pull doing its damage (state/TidalDamage.js). With the instruments failed and
 * the canopy cracked through, the cabin is losing its air: everything outside is heard as
 * through a wall (below `MUFFLED` Hz, against `CLEAR` in a whole cabin), and over it the air
 * hissing out (`LEAK_GAIN`, around `LEAK_PITCH` Hz) and the master alarm - which starts a stage
 * earlier, slower (`ALARM_GAP` seconds between two soundings, from the stage the ship begins to
 * tumble, and at the last). The alarm and the leak are in the cabin with the pilot: not muffled.
 */
const CLEAR = 20000;
const MUFFLED = 1100;
const MUFFLE_SECONDS = 0.5;
const LEAK_GAIN = 0.07;
const LEAK_PITCH = 5200;
const ALARM_FROM_STAGE = 2;
const ALARM_GAP = Object.freeze([1.3, 0.62]);
const ALARM_GAIN = 0.075;
/** A blow that cracks the canopy: this many ticks of the cracks running after it, over this many seconds. */
const CRACK_TICKS = 7;
const CRACK_SECONDS = 1.3;
/** The notes of the repair wave (Hz): a major chord, low to high. */
const REPAIR_CHORD = Object.freeze([392, 494, 587]);

export class SoundEngine {
    /** @param {{ assetBaseUrl: string }} params base URL of the site's asset bucket */
    constructor({ assetBaseUrl }) {
        this.assetBaseUrl = assetBaseUrl;
        this.context = null;
        this.master = null;
        this.muffle = null;
        this.cabin = null;
        this.noiseBuffer = null;
        this.muted = false;
        this.session = null;
        this.unsubscribe = [];
        this.beamVoice = null;
        this.engineVoice = null;
        /** The strain of the pilot's hull while a black hole pulls at it, when its groans come (hullStrain.js), and the making of those sounds (metalStress.js; null once made). */
        this.strainVoice = null;
        /** The cabin while a black hole's pull has broken it (`createTideVoice`), and the seconds until the alarm sounds again. */
        this.tideVoice = null;
        this.alarmWait = 0;
        this.strainNoises = new StrainNoises();
        this.hullWorks = null;
        /** The audio clock at the last `update`, to know how long ago that was. */
        this.updatedAt = null;
        this.music = null;
        this.musicTrackId = null;
        this.fadeTimers = new Set();
        /** Ships dropping out of warp nearby, heard in 3D (WarpArrivalAudio.js). */
        this.arrivals = new WarpArrivalAudio(this);
        /** The pilot's ship and whether its ability was still recharging last frame (updateAbilityReady). */
        this.abilityWatch = { ship: null, waiting: false };
        /** The ships whose emergency shield / spooling jump drive has been heard to come on (updateEquipment). */
        this.equipmentWatch = { guarded: new Set(), jumping: new Set() };
        this.guardPingAt = -Infinity;
    }

    // ---- Setup --------------------------------------------------------------------------

    /** Creates the audio graph. Must be called from a user gesture. Safe to call repeatedly. */
    unlock() {
        if (this.context) {
            if (this.context.state === 'suspended') this.context.resume();
            return;
        }
        const AudioContextClass = window.AudioContext ?? window.webkitAudioContext;
        if (!AudioContextClass) return;
        this.context = new AudioContextClass();
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : MASTER_VOLUME;
        // Everything is heard through `muffle` (wide open, but for a cabin losing its air) - all but what is in the cabin itself (`cabin`).
        this.muffle = this.context.createBiquadFilter();
        this.muffle.type = 'lowpass';
        this.muffle.frequency.value = CLEAR;
        this.muffle.Q.value = 0.3;
        this.master.connect(this.muffle).connect(this.context.destination);
        this.cabin = this.context.createGain();
        this.cabin.gain.value = this.muted ? 0 : MASTER_VOLUME;
        this.cabin.connect(this.context.destination);
        this.noiseBuffer = this.createNoiseBuffer();
        this.beamVoice = this.createBeamVoice();
        this.engineVoice = this.createEngineVoice();
        this.strainVoice = this.createStrainVoice();
        this.tideVoice = this.createTideVoice();
        this.loadHullRecording();
        if (this.musicTrackId) this.startMusic(this.musicTrackId);
    }

    /** @param {import('../state/GameSession.js').GameSession} session */
    attach(session) {
        this.session = session;
        const world = session.world.events;
        const stage = session.events;
        this.unsubscribe = [
            world.on(GAME_EVENTS.WEAPON_FIRED, (event) => this.onWeaponFired(event)),
            world.on(GAME_EVENTS.EXPLOSION, (event) => this.onExplosion(event)),
            world.on(GAME_EVENTS.HIT, (event) => this.onHit(event)),
            world.on(GAME_EVENTS.METEOR_IMPACT, (event) => this.onMeteorImpact(event)),
            world.on(GAME_EVENTS.PLAYER_COLLISION, ({ ship }) => this.isOwnShip(ship) && this.thud(0.5)),
            world.on(GAME_EVENTS.TARGET_CHANGED, ({ target }) => target && this.tone({ from: 1250, to: 1250, duration: 0.05, gain: 0.12, type: 'square' })),
            world.on(GAME_EVENTS.WEAPON_EMPTY, ({ ship }) => this.isOwnShip(ship) && this.tone({ from: 160, to: 120, duration: 0.12, gain: 0.15, type: 'square' })),
            world.on(GAME_EVENTS.LANCE_CHARGING, ({ weapon }) => this.tone({ from: 60, to: 520, duration: weapon.def.chargeTime, gain: 0.16, type: 'sawtooth' })),
            world.on(GAME_EVENTS.LANCE_FIRING, ({ weapon }) => this.noise({ duration: weapon.def.fireTime, frequency: 240, gain: 0.5 })),
            world.on(GAME_EVENTS.ABILITY, (event) => this.onAbility(event)),
            world.on(GAME_EVENTS.MENDING, (event) => this.onMending(event)),
            world.on(GAME_EVENTS.WARP_OUT, (event) => this.onWarpOut(event)),
            world.on(GAME_EVENTS.SHIP_EFFECT, (event) => this.onShipEffect(event)),
            world.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => this.onTideStrike(strike)),
            world.on(GAME_EVENTS.WARP_IN_STARTED, ({ ship }) => this.arrivals.onStart(ship)),
            world.on(GAME_EVENTS.WARP_FLASH, ({ position, ship }) => {
                if (ship) this.arrivals.onLanding(ship);
                else this.noise({ duration: 0.7, frequency: 900, gain: 0.25 * this.attenuation(position) });
            }),
            stage.on(SESSION_EVENTS.CUE, ({ id }) => this.playCue(id)),
            stage.on(SESSION_EVENTS.MUSIC, ({ id }) => this.setMusic(id)),
            stage.on(SESSION_EVENTS.WARP, ({ stage: warpStage }) => this.onWarp(warpStage)),
            stage.on(SESSION_EVENTS.COMMS, ({ line }) => line && this.commsChirp()),
            stage.on(SESSION_EVENTS.CHECKPOINT, () => this.chime()),
            stage.on(SESSION_EVENTS.SETTINGS, ({ settings }) => this.setMuted(settings.muted)),
        ];
        this.setMuted(session.settings.muted);
    }

    dispose() {
        for (const unsubscribe of this.unsubscribe) unsubscribe();
        this.unsubscribe = [];
        for (const timer of this.fadeTimers) clearInterval(timer);
        this.fadeTimers.clear();
        this.arrivals.dispose();
        if (this.music) {
            this.music.pause();
            this.music.src = '';
            this.music = null;
        }
        this.context?.close();
        this.context = null;
    }

    setMuted(muted) {
        this.muted = muted;
        if (this.master) this.master.gain.value = muted ? 0 : MASTER_VOLUME;
        if (this.cabin) this.cabin.gain.value = muted ? 0 : MASTER_VOLUME;
        if (this.music) this.music.volume = muted ? 0 : MUSIC_VOLUME;
    }

    // ---- Building blocks ----------------------------------------------------------------

    createNoiseBuffer() {
        const buffer = this.context.createBuffer(1, this.context.sampleRate * 2, this.context.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        return buffer;
    }

    /** A pitched blip that glides from `from` Hz to `to` Hz. */
    tone({ from, to, duration, gain, type = 'sine', delay = 0, out = this.master }) {
        if (!this.context || gain <= 0.001) return;
        const start = this.context.currentTime + delay;
        const oscillator = this.context.createOscillator();
        const envelope = this.context.createGain();
        oscillator.type = type;
        oscillator.frequency.setValueAtTime(from, start);
        oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, to), start + duration);
        envelope.gain.setValueAtTime(0.0001, start);
        envelope.gain.exponentialRampToValueAtTime(gain, start + Math.min(0.02, duration / 4));
        envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        oscillator.connect(envelope).connect(out);
        oscillator.start(start);
        oscillator.stop(start + duration + 0.05);
    }

    /** A burst of low-pass filtered noise (explosions, impacts, whooshes). */
    noise({ duration, frequency, gain, delay = 0, pass = 'lowpass' }) {
        if (!this.context || gain <= 0.001) return;
        const start = this.context.currentTime + delay;
        const source = this.context.createBufferSource();
        const filter = this.context.createBiquadFilter();
        const envelope = this.context.createGain();
        source.buffer = this.noiseBuffer;
        source.loop = true;
        filter.type = pass;
        filter.frequency.setValueAtTime(frequency, start);
        // (A dull noise falls as it dies; a bright one - glass - stays bright.)
        if (pass === 'lowpass') filter.frequency.exponentialRampToValueAtTime(Math.max(40, frequency * 0.2), start + duration);
        envelope.gain.setValueAtTime(gain, start);
        envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        source.connect(filter).connect(envelope).connect(this.master);
        source.start(start);
        source.stop(start + duration + 0.05);
    }

    thud(gain) {
        this.tone({ from: 130, to: 45, duration: 0.25, gain, type: 'sine' });
        this.noise({ duration: 0.2, frequency: 500, gain: gain * 0.6 });
    }

    /** 0..1 loudness for something happening at `position`, by distance from the player. */
    attenuation(position) {
        const player = this.session?.world.player;
        if (!player || !position) return 1;
        const distance = player.position.distanceTo(position);
        return Math.max(0, 1 - distance / HEARING_RANGE) ** 2;
    }

    createBeamVoice() {
        const oscillator = this.context.createOscillator();
        const wobble = this.context.createOscillator();
        const wobbleDepth = this.context.createGain();
        const gain = this.context.createGain();
        oscillator.type = 'sawtooth';
        oscillator.frequency.value = 310;
        wobble.frequency.value = 23;
        wobbleDepth.gain.value = 28;
        gain.gain.value = 0;
        wobble.connect(wobbleDepth).connect(oscillator.frequency);
        oscillator.connect(gain).connect(this.master);
        oscillator.start();
        wobble.start();
        return gain;
    }

    createEngineVoice() {
        const source = this.context.createBufferSource();
        const filter = this.context.createBiquadFilter();
        const gain = this.context.createGain();
        source.buffer = this.noiseBuffer;
        source.loop = true;
        filter.type = 'lowpass';
        filter.frequency.value = 120;
        gain.gain.value = 0;
        source.connect(filter).connect(gain).connect(this.master);
        source.start();
        return { gain, filter };
    }

    /**
     * The hollow of a hull, as a room's echo: noise dying away over `seconds`, with the
     * brightness taken off it (a ship's inside is no cathedral).
     */
    createTailBuffer(seconds) {
        const { sampleRate } = this.context;
        const length = Math.floor(sampleRate * seconds);
        const buffer = this.context.createBuffer(1, length, sampleRate);
        const data = buffer.getChannelData(0);
        let dull = 0;
        for (let i = 0; i < length; i++) {
            dull += 0.12 * (Math.random() * 2 - 1 - dull);
            // 60 dB down by the end.
            data[i] = dull * 10 ** (-3 * i / length);
        }
        return buffer;
    }

    /**
     * How the strain of the hull is heard (`bus`): darkened, and with the hollow of the hull
     * sounding after it - from inside the ship. And the steady strain's own loudness (`gain`);
     * what plays through it (`loop`) and the groans come once they are made (`installHullSounds`).
     */
    createStrainVoice() {
        const { context } = this;
        const bus = context.createGain();
        bus.gain.value = STRAIN_GAIN;
        const dark = context.createBiquadFilter();
        const tail = context.createConvolver();
        const tailGain = context.createGain();
        dark.type = 'lowpass';
        dark.frequency.value = 3200;
        dark.Q.value = 0.5;
        tail.buffer = this.createTailBuffer(HULL_TAIL_SECONDS);
        tailGain.gain.value = HULL_TAIL;
        bus.connect(dark);
        dark.connect(this.master);
        dark.connect(tail);
        tail.connect(tailGain).connect(this.master);
        const gain = context.createGain();
        gain.gain.value = 0;
        gain.connect(bus);
        // The recording is heard as it is: it brings its own hull with it.
        const direct = context.createGain();
        direct.gain.value = 0;
        direct.connect(this.master);
        return { gain, bus, direct, loop: null, groans: [], lastGroan: -1, recording: null, recordingGain: 1 };
    }

    /** The air hissing out of a broken cabin: silent until there is a leak (`updateTide`). */
    createTideVoice() {
        const { context } = this;
        const source = context.createBufferSource();
        const filter = context.createBiquadFilter();
        const leak = context.createGain();
        source.buffer = this.noiseBuffer;
        source.loop = true;
        filter.type = 'bandpass';
        filter.frequency.value = LEAK_PITCH;
        filter.Q.value = 0.9;
        leak.gain.value = 0;
        source.connect(filter).connect(leak).connect(this.cabin);
        source.start();
        return { leak };
    }

    /**
     * Fetches the recording of metal under stress and makes it the hull's groan. If it cannot be
     * had, the hull's sounds are made here instead (`hullWorks`).
     * @param {(url: string) => Promise<Response>} [fetchFile]
     */
    async loadHullRecording(fetchFile = (url) => fetch(url)) {
        const { context } = this;
        try {
            const response = await fetchFile(this.assetBaseUrl + HULL_RECORDING);
            if (!response.ok) throw new Error(`recording: ${response.status}`);
            const data = await response.arrayBuffer();
            const buffer = await new Promise((resolve, reject) => { context.decodeAudioData(data, resolve, reject); });
            // (The game may have been left while it was on its way.)
            if (this.context === context) this.installHullRecording(buffer);
        } catch {
            if (this.context === context) this.hullWorks = new HullSoundWorks();
        }
    }

    /** The recording has come: it is what a groan of the hull is from now on, played at one loudness however loud it was made. */
    installHullRecording(buffer) {
        const samples = buffer.getChannelData(0);
        let power = 0;
        for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
        const level = Math.sqrt(power / Math.max(1, samples.length));
        this.strainVoice.recording = buffer;
        this.strainVoice.recordingGain = level > 1e-4 ? RECORDING_LEVEL / level : 1;
    }

    /** The hull's sounds are made (metalStress.js): the steady strain starts going round, silently until there is a pull; the groans are kept for when they are due. */
    installHullSounds(works) {
        const { context, strainVoice } = this;
        const toBuffer = (samples) => {
            const buffer = context.createBuffer(1, samples.length, HULL_SAMPLE_RATE);
            buffer.getChannelData(0).set(samples);
            return buffer;
        };
        const loop = context.createBufferSource();
        loop.buffer = toBuffer(works.texture);
        loop.loop = true;
        loop.playbackRate.value = TEXTURE_RATE[0];
        loop.connect(strainVoice.gain);
        loop.start();
        strainVoice.loop = loop;
        strainVoice.groans = works.groans.map(toBuffer);
    }

    /**
     * The hull groans: one heave of it - it swells, labours and rings out - lower or higher
     * than the last one, and bending a little as it goes.
     * @param {number} strength 0..1
     */
    groan(strength) {
        const voice = this.strainVoice;
        if (!this.context || !voice || strength <= 0.01) return;
        if (voice.recording) {
            this.playHullRecording(strength);
            return;
        }
        if (voice.groans.length === 0) return;
        const { context } = this;
        const start = context.currentTime;
        // Never the same one twice running.
        let index = Math.floor(Math.random() * voice.groans.length);
        if (index === voice.lastGroan) index = (index + 1) % voice.groans.length;
        voice.lastGroan = index;
        const buffer = voice.groans[index];
        const rate = GROAN_RATE[0] + (GROAN_RATE[1] - GROAN_RATE[0]) * Math.random();
        const source = context.createBufferSource();
        const level = context.createGain();
        source.buffer = buffer;
        source.playbackRate.setValueAtTime(rate, start);
        source.playbackRate.linearRampToValueAtTime(rate * (1 + GROAN_BEND * (Math.random() * 2 - 1)), start + buffer.duration / rate);
        level.gain.value = GROAN_GAIN[0] + (GROAN_GAIN[1] - GROAN_GAIN[0]) * strength;
        source.connect(level).connect(voice.bus);
        source.start(start);
    }

    /** One groan of the hull from the recording: all of it, or joined part of the way in; lower or higher than the last, and bending. */
    playHullRecording(strength) {
        const { context, strainVoice: voice } = this;
        const start = context.currentTime;
        const buffer = voice.recording;
        const rate = RECORDING_RATE[0] + (RECORDING_RATE[1] - RECORDING_RATE[0]) * Math.random();
        const joined = Math.random() < RECORDING_JOINED;
        const from = joined ? Math.min(buffer.duration * 0.5, RECORDING_JOIN[0] + (RECORDING_JOIN[1] - RECORDING_JOIN[0]) * Math.random()) : 0;
        const source = context.createBufferSource();
        const level = context.createGain();
        const loud = voice.recordingGain * (GROAN_GAIN[0] + (GROAN_GAIN[1] - GROAN_GAIN[0]) * strength);
        source.buffer = buffer;
        source.playbackRate.setValueAtTime(rate, start);
        source.playbackRate.linearRampToValueAtTime(rate * (1 + RECORDING_BEND * (Math.random() * 2 - 1)), start + (buffer.duration - from) / rate);
        if (joined) {
            level.gain.setValueAtTime(0.0001, start);
            level.gain.exponentialRampToValueAtTime(loud, start + RECORDING_FADE);
        } else {
            level.gain.setValueAtTime(loud, start);
        }
        source.connect(level).connect(voice.direct);
        source.start(start, from);
    }

    // ---- Event handlers -----------------------------------------------------------------

    /** True for the ship flown on this device (in multiplayer other players' ships are `isPlayer` too). */
    isOwnShip(ship) {
        return Boolean(ship) && ship === this.session?.world.player;
    }

    onWeaponFired({ ship, kind, weapon }) {
        // A rapid-fire turret (config/weapons.js `rapid`) is heard as a rattle, not shot by shot: however many
        // of them are firing, one short knock at a time, a dozen a second at the most.
        if (weapon?.def?.rapid) {
            const now = this.context?.currentTime ?? 0;
            if (now < (this.rattleAt ?? 0)) return;
            this.rattleAt = now + 0.075;
            this.tone({ from: 620, to: 330, duration: 0.05, gain: 0.06 * this.attenuation(ship.position), type: 'square' });
            return;
        }
        if (kind === 'torpedo') {
            const loudness = this.isOwnShip(ship) ? 1 : this.attenuation(ship.position);
            this.tone({ from: 240, to: 70, duration: 0.5, gain: 0.3 * loudness });
            this.noise({ duration: 0.45, frequency: 1400, gain: 0.2 * loudness });
            return;
        }
        this.tone({ from: 1000, to: 280, duration: 0.11, gain: 0.07 * this.attenuation(ship.position), type: 'square' });
    }

    onExplosion({ position, size, capital, ship }) {
        // A great hull's death blow is not yet its end: that comes later, at the heart of the wreck (no `ship` with it), and is the loudest thing there is.
        const dying = Boolean(capital && ship);
        const loudness = this.attenuation(position) * (dying ? 0.8 : capital ? 1.7 : 1);
        const scale = Math.min(1, size / 80) * (dying ? 0.55 : 1);
        this.noise({ duration: 0.5 + scale * 2, frequency: 900 - scale * 500, gain: (0.35 + scale * 0.5) * loudness });
        this.tone({ from: 110, to: 30, duration: 0.5 + scale, gain: 0.3 * loudness });
        // The end of a great hull rolls on: a long low rumble under the crack of it.
        if (capital && !ship) this.noise({ duration: 4.5, frequency: 150, gain: 0.5 * loudness });
    }

    /**
     * A rock of a meteor shower breaks up on something: a crack and a low knock, bigger for a
     * bigger rock, by how far off it is - and hard, on the pilot's own ship. A shower breaks many
     * rocks a second on a station: those far apart in time are heard, the rest are one roar.
     */
    onMeteorImpact({ position, radius, target }) {
        const own = this.isOwnShip(target);
        const now = this.context?.currentTime ?? 0;
        if (!own && now - (this.lastMeteorAt ?? -1) < 0.09) return;
        this.lastMeteorAt = now;
        const loudness = own ? 1.4 : this.attenuation(position);
        const scale = Math.min(1, radius / 40);
        this.noise({ duration: 0.25 + scale * 0.7, frequency: 1500 - scale * 950, gain: (0.18 + scale * 0.4) * loudness });
        this.tone({ from: 150 - scale * 60, to: 36, duration: 0.2 + scale * 0.45, gain: 0.24 * loudness });
    }

    onHit({ target, shield, amount }) {
        // A hull an emergency shield holds rings when it is struck: its pilot hears it, and so does whoever shot.
        if (target?.lastStand && amount > 0) this.guardPing(this.isOwnShip(target) ? 1 : this.attenuation(target.position) * 0.8);
        if (!this.isOwnShip(target) || amount <= 0) return;
        if (shield) this.tone({ from: 1500, to: 500, duration: 0.14, gain: 0.14, type: 'triangle' });
        else this.thud(0.35);
    }

    /**
     * Debris torn off a falling planet strikes the pilot's own hull (state/TidalDamage.js `throw`):
     * a knock as hard as it struck; on the canopy the tick of glass with it; and the blow that
     * opens a stage of the cracks is the glass going - a crack, and the cracks running after it.
     */
    onTideStrike(strike) {
        if (strike.stage > 0) {
            this.thud(0.55);
            this.noise({ duration: 0.09, frequency: 3800, gain: 0.5, pass: 'highpass' });
            this.tone({ from: 2600, to: 900, duration: 0.07, gain: 0.16, type: 'triangle' });
            for (let i = 0; i < CRACK_TICKS; i++) {
                const delay = 0.08 + CRACK_SECONDS * ((i + Math.random()) / CRACK_TICKS) ** 1.5;
                this.noise({ duration: 0.025, frequency: 4500 + 3000 * Math.random(), gain: 0.22 * (1 - 0.6 * i / CRACK_TICKS), pass: 'highpass', delay });
            }
            return;
        }
        this.thud(0.18 + 0.4 * strike.strength);
        if (strike.glass) this.noise({ duration: 0.04, frequency: 5200, gain: 0.12 + 0.2 * strike.strength, pass: 'highpass' });
    }

    /** An ability (config/abilities.js) started, ended, or its warhead went off. Other ships' are heard by distance. */
    onAbility({ ship, ability, phase, position, radius }) {
        if (phase === ABILITY_PHASE.BLAST) {
            // The blast reaches further than most sounds carry: whoever is inside it hears it.
            const player = this.session?.world.player;
            const inside = player && position && player.position.distanceTo(position) <= radius;
            const loudness = Math.max(this.attenuation(position), inside ? 0.45 : 0);
            if (loudness <= 0) return;
            if (PASSIVES[ability]?.kind === 'deathBlast') {
                // A reactor going up: lower and longer than any warhead, with the crack of the flash first.
                this.noise({ duration: 0.25, frequency: 3000, gain: 0.3 * loudness });
                this.noise({ duration: 2.8, frequency: 240, gain: 0.85 * loudness });
                this.tone({ from: 70, to: 18, duration: 2.6, gain: 0.55 * loudness });
                this.tone({ from: 150, to: 40, duration: 1.2, gain: 0.25 * loudness, type: 'sawtooth', delay: 0.12 });
                return;
            }
            this.noise({ duration: 1.5, frequency: 420, gain: 0.7 * loudness });
            this.tone({ from: 95, to: 24, duration: 1.3, gain: 0.45 * loudness });
            this.tone({ from: 2400, to: 300, duration: 0.5, gain: 0.12 * loudness, type: 'sawtooth' });
            return;
        }
        const kind = ABILITIES[ability]?.kind;
        const own = this.isOwnShip(ship);
        if (kind === 'repair') {
            this.onRepairWave(ship, ABILITIES[ability], phase, own);
            return;
        }
        const loudness = own ? 1 : ship ? this.attenuation(ship.position) * 0.6 : 0;
        if (loudness <= 0) return;
        const starting = phase === ABILITY_PHASE.START;
        switch (kind) {
            case 'cloak':
                // Heard by its own pilot only: a cloak that announced itself would not be one.
                if (!own) return;
                if (starting) {
                    this.tone({ from: 1500, to: 260, duration: 0.55, gain: 0.14, type: 'triangle' });
                    this.noise({ duration: 0.5, frequency: 3200, gain: 0.12 });
                } else {
                    this.tone({ from: 260, to: 1200, duration: 0.3, gain: 0.12, type: 'triangle' });
                }
                break;
            case 'overdrive':
                if (!starting) return;
                this.tone({ from: 110, to: 980, duration: 0.4, gain: 0.22 * loudness, type: 'sawtooth' });
                this.noise({ duration: 0.7, frequency: 1500, gain: 0.35 * loudness });
                break;
            case 'lance':
                if (starting) {
                    this.tone({ from: 180, to: 1700, duration: 0.5, gain: 0.16 * loudness, type: 'sawtooth' });
                    this.tone({ from: 1700, to: 1700, duration: 0.25, gain: 0.08 * loudness, type: 'sine', delay: 0.5 });
                } else {
                    this.tone({ from: 900, to: 140, duration: 0.45, gain: 0.14 * loudness, type: 'sawtooth' });
                }
                break;
            case 'torpedo':
                // On top of the torpedo's own launch: the heavier tube.
                if (starting) this.tone({ from: 150, to: 48, duration: 0.6, gain: 0.3 * loudness });
                break;
            default: break;
        }
    }

    /**
     * The repair wave (the 'repair' ability). The first wave: a soft surge with a bright rising
     * chord over it. Each wave after it: one quiet swell of the same chord. Its end: the chord
     * let go. Heard by distance - and by every ship of the pilot's side the wave reaches,
     * however far off: that is the sound of its own hull being mended.
     */
    onRepairWave(ship, def, phase, own) {
        if (!ship) return;
        const player = this.session?.world.player;
        const mended = !own && player?.alive && player.faction === ship.faction && player.position.distanceTo(ship.position) <= def.radius;
        const loudness = own ? 1 : Math.max(this.attenuation(ship.position) * 0.6, mended ? 0.5 : 0);
        if (loudness <= 0) return;
        if (phase === ABILITY_PHASE.START) {
            this.noise({ duration: 1.2, frequency: 1100, gain: 0.3 * loudness });
            this.tone({ from: 90, to: 46, duration: 1.1, gain: 0.3 * loudness });
            REPAIR_CHORD.forEach((note, index) => {
                this.tone({ from: note * 0.5, to: note, duration: 0.9, gain: 0.11 * loudness, type: 'triangle', delay: index * 0.07 });
            });
            this.tone({ from: REPAIR_CHORD[2] * 2, to: REPAIR_CHORD[2] * 2, duration: 1.4, gain: 0.05 * loudness, delay: 0.3 });
        } else if (phase === ABILITY_PHASE.PULSE) {
            this.noise({ duration: 0.6, frequency: 700, gain: 0.1 * loudness });
            this.tone({ from: REPAIR_CHORD[0], to: REPAIR_CHORD[1], duration: 0.5, gain: 0.07 * loudness, type: 'triangle' });
            this.tone({ from: REPAIR_CHORD[2], to: REPAIR_CHORD[2], duration: 0.45, gain: 0.04 * loudness, delay: 0.08 });
        } else if (phase === ABILITY_PHASE.END && own) {
            // The guns have their power back.
            this.tone({ from: REPAIR_CHORD[2], to: REPAIR_CHORD[0] * 0.5, duration: 0.4, gain: 0.1, type: 'triangle' });
        }
    }

    /**
     * Memory metal mending a hull (GAME_EVENTS.MENDING), heard by that ship's own pilot only: as it
     * starts, plates creaking back into shape under two soft rising notes; while it goes on, one
     * faint note every little while.
     */
    onMending({ ship, first }) {
        if (!this.isOwnShip(ship)) return;
        if (first) {
            this.noise({ duration: 0.5, frequency: 520, gain: 0.08 });
            this.tone({ from: 392, to: 392, duration: 0.22, gain: 0.09, type: 'triangle' });
            this.tone({ from: 587, to: 587, duration: 0.5, gain: 0.09, type: 'triangle', delay: 0.18 });
        } else {
            this.tone({ from: 587, to: 587, duration: 0.3, gain: 0.035, type: 'triangle' });
        }
    }

    /** A shot stopped by an emergency shield: a short hard ring, no more than a few a second. */
    guardPing(loudness) {
        const now = this.context?.currentTime ?? 0;
        if (loudness <= 0 || now - this.guardPingAt < 0.11) return;
        this.guardPingAt = now;
        this.tone({ from: 2100, to: 1650, duration: 0.09, gain: 0.07 * loudness, type: 'triangle' });
        this.tone({ from: 3150, to: 3150, duration: 0.05, gain: 0.03 * loudness });
    }

    /**
     * Equipment that is on or off as a state of the ship, not a moment (config/shipEffects.js):
     * an emergency shield slamming on - a low blow under a bright rising ring - and letting go,
     * and another ship's jump drive spooling up, a whine that climbs for as long as the spool
     * lasts (the pilot's own is `onWarp`). Heard by distance; the pilot's own in full.
     */
    updateEquipment(world, active) {
        const watch = this.equipmentWatch;
        if (!active) {
            watch.guarded.clear();
            watch.jumping.clear();
            return;
        }
        for (const ship of world.ships) {
            if (!ship.isPlayer) continue;
            const own = this.isOwnShip(ship);
            if (ship.lastStand && !watch.guarded.has(ship)) {
                watch.guarded.add(ship);
                const loudness = own ? 1 : this.attenuation(ship.position) * 0.8;
                if (loudness > 0 && !this.hiddenFromPlayer(ship)) {
                    this.tone({ from: 58, to: 170, duration: 0.32, gain: 0.34 * loudness });
                    this.tone({ from: 440, to: 880, duration: 0.45, gain: 0.11 * loudness, type: 'triangle' });
                    this.tone({ from: 660, to: 1320, duration: 0.6, gain: 0.07 * loudness, type: 'triangle', delay: 0.06 });
                    this.noise({ duration: 0.55, frequency: 2600, gain: 0.18 * loudness });
                }
            }
            if (ship.jumping && !watch.jumping.has(ship)) {
                watch.jumping.add(ship);
                const loudness = own ? 0 : this.attenuation(ship.position) * 0.7;
                if (loudness > 0 && !this.hiddenFromPlayer(ship)) {
                    this.tone({ from: ship.jumpBoosted ? 120 : 80, to: ship.jumpBoosted ? 1500 : 1100, duration: 2.6, gain: 0.11 * loudness, type: 'sawtooth' });
                    this.noise({ duration: 2.6, frequency: 700, gain: 0.07 * loudness });
                }
            }
        }
        for (const ship of watch.guarded) {
            if (ship.alive && ship.lastStand) continue;
            watch.guarded.delete(ship);
            // Its time is up (a ship that is gone makes noise enough of its own).
            const loudness = !ship.alive ? 0 : this.isOwnShip(ship) ? 1 : this.attenuation(ship.position) * 0.8;
            if (loudness <= 0) continue;
            this.tone({ from: 880, to: 196, duration: 0.42, gain: 0.12 * loudness, type: 'triangle' });
            this.noise({ duration: 0.3, frequency: 4200, gain: 0.1 * loudness, pass: 'highpass' });
        }
        for (const ship of watch.jumping) if (!ship.alive || !ship.jumping) watch.jumping.delete(ship);
    }

    /** A ship this device's pilot is not to see or hear: a hostile one under a coating. */
    hiddenFromPlayer(ship) {
        const player = this.session?.world.player;
        return Boolean(ship.cloaked && player && ship !== player && areHostile(player, ship));
    }

    /** Another ship has leapt into warp (the flash's own hiss is WARP_FLASH's): a crack, and a tone that falls away after it. */
    onWarpOut({ ship, position, boosted }) {
        if (this.isOwnShip(ship)) return;
        const loudness = this.attenuation(position) * 0.8;
        if (loudness <= 0) return;
        this.tone({ from: boosted ? 2000 : 1500, to: 160, duration: 0.55, gain: 0.16 * loudness, type: 'sawtooth' });
        this.tone({ from: 120, to: 40, duration: 0.5, gain: 0.3 * loudness });
        if (boosted) this.noise({ duration: 0.35, frequency: 5000, gain: 0.2 * loudness, pass: 'highpass' });
    }

    /** Equipment's moments (GAME_EVENTS.SHIP_EFFECT). A beacon probe leaving: a puff, and a ping that climbs away. */
    onShipEffect({ ship, effect }) {
        if (effect !== SHIP_EFFECT.BEACON || !ship) return;
        const loudness = this.isOwnShip(ship) ? 1 : this.attenuation(ship.position) * 0.7;
        if (loudness <= 0) return;
        this.noise({ duration: 0.18, frequency: 1400, gain: 0.2 * loudness });
        this.tone({ from: 700, to: 1700, duration: 0.3, gain: 0.1 * loudness, type: 'triangle', delay: 0.05 });
        this.tone({ from: 1700, to: 1700, duration: 0.5, gain: 0.04 * loudness, delay: 0.35 });
    }

    onWarp(stage) {
        if (stage === 'spool') this.tone({ from: 70, to: 1400, duration: 2.4, gain: 0.25, type: 'sawtooth' });
        else this.noise({ duration: 1.6, frequency: 1800, gain: 0.5 });
    }

    commsChirp() {
        this.tone({ from: 880, to: 880, duration: 0.06, gain: 0.08 });
        this.tone({ from: 1320, to: 1320, duration: 0.08, gain: 0.08, delay: 0.08 });
    }

    chime() {
        this.tone({ from: 660, to: 660, duration: 0.25, gain: 0.12 });
        this.tone({ from: 990, to: 990, duration: 0.4, gain: 0.12, delay: 0.16 });
    }

    playCue(id) {
        switch (id) {
            case 'alarm':
                for (let i = 0; i < 3; i++) {
                    this.tone({ from: 620, to: 620, duration: 0.22, gain: 0.16, type: 'square', delay: i * 0.5 });
                    this.tone({ from: 470, to: 470, duration: 0.22, gain: 0.16, type: 'square', delay: i * 0.5 + 0.24 });
                }
                break;
            case 'power':
                this.tone({ from: 500, to: 900, duration: 0.12, gain: 0.1, type: 'triangle' });
                break;
            // A tutorial step done: two soft rising notes.
            case ABILITY_DENIED_CUE:
                // The ability button, pressed while it is still recharging.
                this.tone({ from: 210, to: 170, duration: 0.09, gain: 0.13, type: 'square' });
                this.tone({ from: 170, to: 140, duration: 0.11, gain: 0.13, type: 'square', delay: 0.11 });
                break;
            // The black box's flight log (story/flightLog.js): a tape catching, static, and the picture is another's.
            case 'logOpen':
                this.noise({ duration: 1.3, frequency: 3200, gain: 0.26 });
                this.tone({ from: 1500, to: 240, duration: 0.5, gain: 0.1, type: 'square', delay: 0.1 });
                this.tone({ from: 180, to: 180, duration: 0.7, gain: 0.08, type: 'sine', delay: 0.6 });
                break;
            // ...and its end: the signal tearing off, then a carrier tone left on nothing.
            case 'logLost':
                this.noise({ duration: 0.4, frequency: 5200, gain: 0.4 });
                this.noise({ duration: 2.6, frequency: 900, gain: 0.2, delay: 0.3 });
                this.tone({ from: 1000, to: 1000, duration: 2.4, gain: 0.05, type: 'sine', delay: 2.6 });
                break;
            case 'tutorialStep':
                this.tone({ from: 740, to: 740, duration: 0.09, gain: 0.09, type: 'triangle' });
                this.tone({ from: 1110, to: 1110, duration: 0.14, gain: 0.09, type: 'triangle', delay: 0.09 });
                break;
            // Multiplayer: the story before a match, and its two endings.
            case 'matchIntro':
                // A low swell under the opening lines.
                this.tone({ from: 55, to: 82, duration: 6, gain: 0.22, type: 'sawtooth' });
                this.noise({ duration: 5, frequency: 300, gain: 0.18 });
                break;
            case 'victory': {
                // A rising fanfare, then the drive winding up for the jump through the gate.
                const fanfare = [392, 523, 659, 784, 1047];
                fanfare.forEach((pitch, index) => {
                    this.tone({ from: pitch, to: pitch, duration: index === fanfare.length - 1 ? 1.4 : 0.32, gain: 0.2, type: 'triangle', delay: index * 0.24 });
                    this.tone({ from: pitch / 2, to: pitch / 2, duration: 0.4, gain: 0.12, type: 'sine', delay: index * 0.24 });
                });
                this.tone({ from: 70, to: 1600, duration: 3.2, gain: 0.2, type: 'sawtooth', delay: 1.6 });
                break;
            }
            case 'swallowed':
                // The planet goes into the black hole: a crack, then everything falling after it.
                this.noise({ duration: 0.5, frequency: 2400, gain: 0.5 });
                this.tone({ from: 300, to: 28, duration: 3.2, gain: 0.34, type: 'sawtooth', delay: 0.05 });
                this.noise({ duration: 3.6, frequency: 140, gain: 0.5, delay: 0.2 });
                break;
            case 'flare':
                // A solar flare breaks over the ship: a hiss across every band, and the instruments sagging under it.
                this.noise({ duration: 1.6, frequency: 5200, gain: 0.3 });
                this.noise({ duration: 2.4, frequency: 700, gain: 0.22, delay: 0.1 });
                this.tone({ from: 880, to: 140, duration: 1.3, gain: 0.14, type: 'sawtooth', delay: 0.05 });
                break;
            case 'meteors':
                // The first rocks of a meteor shower go by: a low roll of thunder, and grit across the hull.
                this.noise({ duration: 2.6, frequency: 110, gain: 0.5 });
                this.tone({ from: 70, to: 38, duration: 2.2, gain: 0.3, type: 'sawtooth', delay: 0.05 });
                this.noise({ duration: 0.9, frequency: 3200, gain: 0.12, pass: 'highpass', delay: 0.3 });
                break;
            case 'supply':
                // Word of a supply pod: three bright rising notes.
                [660, 880, 1320].forEach((pitch, index) => this.tone({ from: pitch, to: pitch, duration: 0.16, gain: 0.1, type: 'triangle', delay: index * 0.13 }));
                break;
            case 'defeat':
                // The star going out: a long fall and a rumble.
                this.tone({ from: 220, to: 36, duration: 4.5, gain: 0.3, type: 'sawtooth' });
                this.noise({ duration: 4.8, frequency: 180, gain: 0.45, delay: 0.3 });
                break;
            case 'dawnCannon':
                this.tone({ from: 90, to: 1800, duration: 0.9, gain: 0.3, type: 'sawtooth' });
                this.noise({ duration: 3.4, frequency: 2600, gain: 0.7, delay: 0.3 });
                this.tone({ from: 160, to: 40, duration: 3, gain: 0.4, delay: 0.3 });
                break;
            default: break;
        }
    }

    // ---- Per-frame ----------------------------------------------------------------------

    /** Keeps the continuous voices (beam hum, engine rumble, a hull's strain in a black hole's pull) in step with the player's ship. */
    update(world, active) {
        if (!this.context) return;
        const now = this.context.currentTime;
        const dt = this.updatedAt === null ? 0 : Math.min(0.25, Math.max(0, now - this.updatedAt));
        this.updatedAt = now;
        this.updateStrain(active ? hullStress(world) : 0, dt, now);
        this.updateTide(active ? this.session?.tidal : null, dt, now);
        const player = world.player;
        const flying = active && player?.alive;
        const speedFraction = flying ? Math.min(1.5, player.speed / player.cls.maxSpeed) : 0;
        this.beamVoice.gain.setTargetAtTime(flying && player.beamFiring ? 0.07 : 0, now, 0.03);
        this.engineVoice.gain.gain.setTargetAtTime(flying ? 0.1 + speedFraction * 0.22 : 0, now, 0.2);
        this.engineVoice.filter.frequency.setTargetAtTime(90 + speedFraction * 260, now, 0.2);
        this.arrivals.update(world);
        this.updateAbilityReady(flying ? player : null);
        this.updateEquipment(world, active);
    }

    /**
     * The pilot's hull in a black hole's pull (`stress` 0..1, hullStrain.js): the steady strain
     * swells and climbs with it, and the groans come when their time does. (Until the recording
     * has come, or the sounds are made, there is nothing to hear: long before a planet first falls in.)
     */
    updateStrain(stress, dt, now) {
        if (this.hullWorks?.work(HULL_WORK_MS)) {
            this.installHullSounds(this.hullWorks);
            this.hullWorks = null;
        }
        const { gain, bus, direct, loop, recording } = this.strainVoice;
        // Away from the pull, a groan that had begun is not left to finish: only the hollow of the hull sounds on a moment.
        bus.gain.setTargetAtTime(stress > 0 ? STRAIN_GAIN : 0, now, stress > 0 ? 0.05 : 0.3);
        direct.gain.setTargetAtTime(stress > 0 ? STRAIN_GAIN : 0, now, stress > 0 ? 0.05 : 0.3);
        // (With the recording there is no made strain under it: the recording is the whole of the sound.)
        gain.gain.setTargetAtTime(stress > 0 && !recording ? TEXTURE_GAIN * (0.4 + 0.6 * stress) : 0, now, stress > 0 ? 0.6 : 0.25);
        loop?.playbackRate.setTargetAtTime(TEXTURE_RATE[0] + (TEXTURE_RATE[1] - TEXTURE_RATE[0]) * stress, now, 1.5);
        for (const noise of this.strainNoises.update(dt, stress)) this.groan(noise.strength);
    }

    /**
     * What a black hole's pull has done to the cabin (state/TidalDamage.js; null while the game
     * is not being played): the master alarm from the stage the ship begins to tumble, and with
     * the instruments failed the air hissing out and everything else heard as through a wall.
     * @param {import('../state/TidalDamage.js').TidalDamage | null | undefined} tidal
     */
    updateTide(tidal, dt, now) {
        if (!this.tideVoice) return;
        const stage = tidal?.stage ?? 0;
        const failed = Boolean(tidal?.failed);
        this.muffle.frequency.setTargetAtTime(failed ? MUFFLED : CLEAR, now, MUFFLE_SECONDS / 3);
        this.tideVoice.leak.gain.setTargetAtTime(failed ? LEAK_GAIN : 0, now, failed ? 0.4 : 0.15);
        if (stage < ALARM_FROM_STAGE) {
            this.alarmWait = 0;
            return;
        }
        this.alarmWait -= dt;
        if (this.alarmWait > 0) return;
        this.alarmWait = ALARM_GAP[failed ? 1 : 0];
        // Two notes, high then low; at the last, faster and harsher.
        const type = failed ? 'sawtooth' : 'square';
        this.tone({ from: 880, to: 880, duration: 0.16, gain: ALARM_GAIN, type, out: this.cabin });
        this.tone({ from: 587, to: 587, duration: 0.2, gain: ALARM_GAIN, type, out: this.cabin, delay: 0.18 });
    }

    /** Two rising notes the moment the pilot's own ability has recharged. */
    updateAbilityReady(player) {
        const ability = player?.ability ?? null;
        const waiting = Boolean(ability) && (ability.cooldown > 0 || ability.active > 0);
        const watched = this.abilityWatch;
        if (watched.ship === player && watched.waiting && ability && !waiting) {
            this.tone({ from: 880, to: 880, duration: 0.09, gain: 0.1, type: 'triangle' });
            this.tone({ from: 1320, to: 1320, duration: 0.16, gain: 0.1, type: 'triangle', delay: 0.09 });
        }
        watched.ship = player;
        watched.waiting = waiting;
    }

    // ---- Music --------------------------------------------------------------------------

    setMusic(trackId) {
        if (trackId === this.musicTrackId) return;
        this.musicTrackId = trackId;
        if (this.context) this.startMusic(trackId);
    }

    startMusic(trackId) {
        const previous = this.music;
        if (previous) this.fade(previous, 0, () => { previous.pause(); previous.src = ''; });
        this.music = null;
        const file = MUSIC_TRACKS[trackId];
        if (!file) return;
        const audio = new Audio(this.assetBaseUrl + file);
        audio.loop = true;
        audio.volume = 0;
        audio.play().catch(() => { /* Autoplay refused or file missing: the game works without music. */ });
        this.music = audio;
        this.fade(audio, this.muted ? 0 : MUSIC_VOLUME);
    }

    fade(audio, targetVolume, onDone) {
        const steps = 15;
        const delta = (targetVolume - audio.volume) / steps;
        let remaining = steps;
        const timer = setInterval(() => {
            remaining -= 1;
            audio.volume = Math.min(1, Math.max(0, remaining <= 0 ? targetVolume : audio.volume + delta));
            if (remaining > 0) return;
            clearInterval(timer);
            this.fadeTimers.delete(timer);
            onDone?.();
        }, (MUSIC_FADE_SECONDS * 1000) / steps);
        this.fadeTimers.add(timer);
    }
}
