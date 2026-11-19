import { ABILITIES, ABILITY_DENIED_CUE, ABILITY_PHASE, PASSIVES } from '../config/abilities.js';
import { MUSIC_TRACKS } from '../config/gameConfig.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { SESSION_EVENTS } from '../state/GameSession.js';
import { STRAIN_NOISE, StrainNoises, hullStress } from './hullStrain.js';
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
 * A hull in a black hole's pull (hullStrain.js). The sound was shaped on measurements of a
 * recording of metal under stress: nearly all of it lies under 250 Hz - a rumble at the bottom
 * of hearing with slow, dark moans over it whose colour keeps shifting - nothing is struck, and
 * the only bright thing in it is now and then a plate singing one long note. So:
 *
 * How loud the rumble under it all is at its worst, and the pitch its two deepest notes climb from and to (Hz).
 */
const RUMBLE_GAIN = 0.9;
const RUMBLE_PITCH = Object.freeze([22, 29]);
/** Where a moan's colour lies (Hz): each one sounds through three of these, a little off and sliding. */
const MOAN_FORMANTS = Object.freeze([80, 92, 114, 126, 154, 178, 208, 226]);
/** ...and through one place higher up, more faintly: what gives a moan its edge. */
const MOAN_EDGES = Object.freeze([264, 293, 334, 369, 404, 520]);
/** How loud all of the strain is. */
const STRAIN_GAIN = 0.26;
/** A singing plate: its notes as multiples of the one that is heard, and how strong each is. The two low ones beat against each other. */
const PLATE_PARTIALS = Object.freeze([[1, 1], [0.338, 0.62], [0.376, 0.5], [0.668, 0.34], [2.005, 0.26]]);
/** Seconds the hollow of the hull goes on sounding after a noise in it, and how much of that is mixed in. */
const HULL_TAIL_SECONDS = 2.2;
const HULL_TAIL = 0.55;
/** The notes of the repair wave (Hz): a major chord, low to high. */
const REPAIR_CHORD = Object.freeze([392, 494, 587]);

export class SoundEngine {
    /** @param {{ assetBaseUrl: string }} params base URL of the site's asset bucket */
    constructor({ assetBaseUrl }) {
        this.assetBaseUrl = assetBaseUrl;
        this.context = null;
        this.master = null;
        this.noiseBuffer = null;
        this.muted = false;
        this.session = null;
        this.unsubscribe = [];
        this.beamVoice = null;
        this.engineVoice = null;
        /** The rumble of the pilot's hull while a black hole pulls at it, and when its moans and its plates' singing come (hullStrain.js). */
        this.strainVoice = null;
        this.strainNoises = new StrainNoises();
        /** The audio clock at the last `update`, to know how long ago that was. */
        this.updatedAt = null;
        this.music = null;
        this.musicTrackId = null;
        this.fadeTimers = new Set();
        /** Ships dropping out of warp nearby, heard in 3D (WarpArrivalAudio.js). */
        this.arrivals = new WarpArrivalAudio(this);
        /** The pilot's ship and whether its ability was still recharging last frame (updateAbilityReady). */
        this.abilityWatch = { ship: null, waiting: false };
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
        this.master.connect(this.context.destination);
        this.noiseBuffer = this.createNoiseBuffer();
        this.beamVoice = this.createBeamVoice();
        this.engineVoice = this.createEngineVoice();
        this.strainVoice = this.createStrainVoice();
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
            world.on(GAME_EVENTS.PLAYER_COLLISION, ({ ship }) => this.isOwnShip(ship) && this.thud(0.5)),
            world.on(GAME_EVENTS.TARGET_CHANGED, ({ target }) => target && this.tone({ from: 1250, to: 1250, duration: 0.05, gain: 0.12, type: 'square' })),
            world.on(GAME_EVENTS.WEAPON_EMPTY, ({ ship }) => this.isOwnShip(ship) && this.tone({ from: 160, to: 120, duration: 0.12, gain: 0.15, type: 'square' })),
            world.on(GAME_EVENTS.LANCE_CHARGING, ({ weapon }) => this.tone({ from: 60, to: 520, duration: weapon.def.chargeTime, gain: 0.16, type: 'sawtooth' })),
            world.on(GAME_EVENTS.LANCE_FIRING, ({ weapon }) => this.noise({ duration: weapon.def.fireTime, frequency: 240, gain: 0.5 })),
            world.on(GAME_EVENTS.ABILITY, (event) => this.onAbility(event)),
            world.on(GAME_EVENTS.MENDING, (event) => this.onMending(event)),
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
    tone({ from, to, duration, gain, type = 'sine', delay = 0 }) {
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
        oscillator.connect(envelope).connect(this.master);
        oscillator.start(start);
        oscillator.stop(start + duration + 0.05);
    }

    /** A burst of low-pass filtered noise (explosions, impacts, whooshes). */
    noise({ duration, frequency, gain, delay = 0 }) {
        if (!this.context || gain <= 0.001) return;
        const start = this.context.currentTime + delay;
        const source = this.context.createBufferSource();
        const filter = this.context.createBiquadFilter();
        const envelope = this.context.createGain();
        source.buffer = this.noiseBuffer;
        source.loop = true;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(frequency, start);
        filter.frequency.exponentialRampToValueAtTime(Math.max(40, frequency * 0.2), start + duration);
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
     * What is always there while a black hole pulls at the pilot's hull: a rumble at the
     * bottom of hearing - deep noise and two notes that slowly beat - that swells and sinks
     * by itself. And the way everything else of the strain is heard (`bus`): darkened, and
     * with the hollow of the hull sounding after it. Silent until `update` finds the pilot's
     * ship in a black hole's tide.
     */
    createStrainVoice() {
        const { context } = this;
        // Everything the hull says goes through here.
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

        // The rumble: noise with all but its depths taken off, and two very low notes.
        const noise = context.createBufferSource();
        const deep = context.createBiquadFilter();
        const deeper = context.createBiquadFilter();
        const low = context.createOscillator();
        const high = context.createOscillator();
        const notes = context.createGain();
        const swell = context.createGain();
        const slow = context.createOscillator();
        const slowDepth = context.createGain();
        const quick = context.createOscillator();
        const quickDepth = context.createGain();
        const gain = context.createGain();
        noise.buffer = this.noiseBuffer;
        noise.loop = true;
        deep.type = 'lowpass';
        deep.frequency.value = 70;
        deeper.type = 'lowpass';
        deeper.frequency.value = 42;
        low.frequency.value = RUMBLE_PITCH[0];
        high.frequency.value = RUMBLE_PITCH[0] * 1.47;
        notes.gain.value = 0.16;
        // It swells and sinks, never twice the same: two slow waves that do not keep step.
        slow.frequency.value = 0.43;
        slowDepth.gain.value = 0.28;
        quick.frequency.value = 2.3;
        quickDepth.gain.value = 0.16;
        slow.connect(slowDepth).connect(swell.gain);
        quick.connect(quickDepth).connect(swell.gain);
        gain.gain.value = 0;
        noise.connect(deep).connect(deeper).connect(swell);
        low.connect(notes);
        high.connect(notes);
        notes.connect(swell);
        swell.connect(gain).connect(bus);
        noise.start();
        low.start();
        high.start();
        slow.start();
        quick.start();
        return { gain, low, high, bus };
    }

    /**
     * The hull moans: a long, low note that slides a little, heard through three places in
     * the frame that are themselves giving (so its colour shifts as it goes), swelling slowly
     * and dying slowly, with a tremor in it.
     * @param {number} strength 0..1
     */
    moan(strength) {
        if (!this.context || !this.strainVoice || strength <= 0.01) return;
        const { context } = this;
        const start = context.currentTime;
        const duration = 1.6 + Math.random() * 2.4;
        const pitch = 21 + Math.random() * 19;
        const slide = Math.random() < 0.5 ? 1.08 + Math.random() * 0.18 : 0.8 + Math.random() * 0.12;
        const reed = context.createOscillator();
        const body = context.createGain();
        const tremor = context.createOscillator();
        const tremorDepth = context.createGain();
        const envelope = context.createGain();
        reed.type = 'sawtooth';
        reed.frequency.setValueAtTime(pitch, start);
        reed.frequency.exponentialRampToValueAtTime(pitch * slide, start + duration);
        tremor.frequency.value = 6 + Math.random() * 5;
        tremorDepth.gain.value = 0.2;
        tremor.connect(tremorDepth).connect(body.gain);
        reed.connect(body);

        // Three places in the frame, each sliding its own way.
        const places = [...MOAN_FORMANTS].sort(() => Math.random() - 0.5).slice(0, 3);
        places.forEach((place, index) => {
            const formant = context.createBiquadFilter();
            const share = context.createGain();
            const from = place * (0.95 + Math.random() * 0.1);
            formant.type = 'bandpass';
            formant.Q.value = 9;
            formant.frequency.setValueAtTime(from, start);
            formant.frequency.exponentialRampToValueAtTime(from * (0.87 + Math.random() * 0.28), start + duration);
            share.gain.value = 1 - index * 0.22;
            body.connect(formant).connect(share).connect(envelope);
        });
        // One place higher up, fainter.
        const edge = context.createBiquadFilter();
        const edgeShare = context.createGain();
        const edgeFrom = MOAN_EDGES[Math.floor(Math.random() * MOAN_EDGES.length)] * (0.95 + Math.random() * 0.1);
        edge.type = 'bandpass';
        edge.Q.value = 7;
        edge.frequency.setValueAtTime(edgeFrom, start);
        edge.frequency.exponentialRampToValueAtTime(edgeFrom * (0.87 + Math.random() * 0.28), start + duration);
        edgeShare.gain.value = 0.55;
        body.connect(edge).connect(edgeShare).connect(envelope);
        // And a little of the note as it is, with the worst of its rasp off it.
        const chest = context.createBiquadFilter();
        const chestShare = context.createGain();
        chest.type = 'lowpass';
        chest.frequency.value = 650;
        chestShare.gain.value = 0.16;
        body.connect(chest).connect(chestShare).connect(envelope);

        // (Little of the note gets through the frame: this is far more than is heard.)
        const peak = 0.5 + 1.4 * strength;
        const swollen = start + duration * (0.18 + Math.random() * 0.2);
        envelope.gain.setValueAtTime(0.0001, start);
        envelope.gain.exponentialRampToValueAtTime(peak, swollen);
        envelope.gain.exponentialRampToValueAtTime(peak * 0.6, start + duration * 0.7);
        envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        envelope.connect(this.strainVoice.bus);
        reed.start(start);
        tremor.start(start);
        reed.stop(start + duration + 0.05);
        tremor.stop(start + duration + 0.05);
    }

    /**
     * A plate somewhere in the hull sings: not struck - it swells, one long note with others
     * under it that are not in tune with it (which is what makes it metal), sinking a little
     * as it dies away.
     * @param {number} strength 0..1
     */
    sing(strength) {
        if (!this.context || !this.strainVoice || strength <= 0.01) return;
        const { context } = this;
        const start = context.currentTime;
        const duration = 1 + Math.random() * 1.1;
        const pitch = 620 + Math.random() * 320;
        const swollen = start + 0.12 + Math.random() * 0.2;
        const peak = 0.2 + 0.45 * strength;
        const envelope = context.createGain();
        envelope.gain.setValueAtTime(0.0001, start);
        envelope.gain.exponentialRampToValueAtTime(peak, swollen);
        envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        envelope.connect(this.strainVoice.bus);
        for (const [multiple, share] of PLATE_PARTIALS) {
            const partial = context.createOscillator();
            const level = context.createGain();
            partial.frequency.setValueAtTime(pitch * multiple, start);
            partial.frequency.exponentialRampToValueAtTime(pitch * multiple * 0.982, start + duration);
            level.gain.value = share;
            partial.connect(level).connect(envelope);
            partial.start(start);
            partial.stop(start + duration + 0.05);
        }
    }

    // ---- Event handlers -----------------------------------------------------------------

    /** True for the ship flown on this device (in multiplayer other players' ships are `isPlayer` too). */
    isOwnShip(ship) {
        return Boolean(ship) && ship === this.session?.world.player;
    }

    onWeaponFired({ ship, kind }) {
        if (kind === 'torpedo') {
            const loudness = this.isOwnShip(ship) ? 1 : this.attenuation(ship.position);
            this.tone({ from: 240, to: 70, duration: 0.5, gain: 0.3 * loudness });
            this.noise({ duration: 0.45, frequency: 1400, gain: 0.2 * loudness });
            return;
        }
        this.tone({ from: 1000, to: 280, duration: 0.11, gain: 0.07 * this.attenuation(ship.position), type: 'square' });
    }

    onExplosion({ position, size, capital }) {
        const loudness = this.attenuation(position) * (capital ? 1.6 : 1);
        const scale = Math.min(1, size / 80);
        this.noise({ duration: 0.5 + scale * 2, frequency: 900 - scale * 500, gain: (0.35 + scale * 0.5) * loudness });
        this.tone({ from: 110, to: 30, duration: 0.5 + scale, gain: 0.3 * loudness });
    }

    onHit({ target, shield, amount }) {
        if (!this.isOwnShip(target) || amount <= 0) return;
        if (shield) this.tone({ from: 1500, to: 500, duration: 0.14, gain: 0.14, type: 'triangle' });
        else this.thud(0.35);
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

    /** Keeps the continuous voices (beam hum, engine rumble, a hull's rumble in a black hole's pull) in step with the player's ship. */
    update(world, active) {
        if (!this.context) return;
        const now = this.context.currentTime;
        const dt = this.updatedAt === null ? 0 : Math.min(0.25, Math.max(0, now - this.updatedAt));
        this.updatedAt = now;
        this.updateStrain(active ? hullStress(world) : 0, dt, now);
        const player = world.player;
        const flying = active && player?.alive;
        const speedFraction = flying ? Math.min(1.5, player.speed / player.cls.maxSpeed) : 0;
        this.beamVoice.gain.setTargetAtTime(flying && player.beamFiring ? 0.07 : 0, now, 0.03);
        this.engineVoice.gain.gain.setTargetAtTime(flying ? 0.1 + speedFraction * 0.22 : 0, now, 0.2);
        this.engineVoice.filter.frequency.setTargetAtTime(90 + speedFraction * 260, now, 0.2);
        this.arrivals.update(world);
        this.updateAbilityReady(flying ? player : null);
    }

    /**
     * The pilot's hull in a black hole's pull (`stress` 0..1, hullStrain.js): the rumble swells
     * and climbs with it, and the moans and the singing of its plates come when their time does.
     */
    updateStrain(stress, dt, now) {
        const { gain, low, high, bus } = this.strainVoice;
        const pitch = RUMBLE_PITCH[0] + (RUMBLE_PITCH[1] - RUMBLE_PITCH[0]) * stress;
        // Away from the pull, a moan that had begun is not left to finish: only the hollow of the hull sounds on a moment.
        bus.gain.setTargetAtTime(stress > 0 ? STRAIN_GAIN : 0, now, stress > 0 ? 0.05 : 0.3);
        gain.gain.setTargetAtTime(stress > 0 ? RUMBLE_GAIN * (0.45 + 0.55 * stress) : 0, now, stress > 0 ? 0.6 : 0.25);
        low.frequency.setTargetAtTime(pitch, now, 0.8);
        high.frequency.setTargetAtTime(pitch * 1.47, now, 0.8);
        for (const noise of this.strainNoises.update(dt, stress)) {
            if (noise.kind === STRAIN_NOISE.MOAN) this.moan(noise.strength);
            else this.sing(noise.strength);
        }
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
