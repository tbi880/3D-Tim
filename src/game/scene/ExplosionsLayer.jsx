import { Suspense, useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { ABILITIES, ABILITY_PHASE, PASSIVES } from '../config/abilities.js';
import { EFFECTS, FACTION } from '../config/gameConfig.js';
import { TIDE_STRESS } from '../config/tidalStress.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { areHostile } from '../core/systems/damage.js';
import { burnsInPull, burningPlaces } from '../core/systems/tidalStress.js';
import { HULL_END, breakupPose, breakupSeconds, breaksApartAt, wreckPlans } from './effects/breakup.js';
import { DebrisSystem } from './effects/DebrisSystem.js';
import { FireballSystem } from './effects/FireballSystem.js';
import { Flare } from './effects/Flare.js';
import { FlameWave, wavePlane } from './effects/FlameWave.js';
import { shownImpact } from './effects/impactPoint.js';
import { ParticleSystem, randomDirection } from './effects/ParticleSystem.js';
import { StreakSystem } from './effects/StreakSystem.js';
import { HULL_WRECKAGE, ROCK_WRECKAGE, SCRAP_WRECKAGE, SHIP_WRECKAGE } from './effects/wreckageShapes.js';
import { ModelErrorBoundary, useHullTextures } from './models/ShipModel.jsx';
import { WRECK_FIRES } from './models/wreckMaterials.js';
import { viewPose } from './viewPose.js';

/**
 * Explosions, impact sparks and warp flashes, all fed by simulation events.
 *
 * An explosion is built from pooled ingredients:
 *   fireballs - boiling fire that cools into smoke (FireballSystem)
 *   flares    - the first instant: a point too bright to look at, rays, a streak across the picture (Flare)
 *   streaks   - burning fragments flung out, each with the streak of light it leaves (StreakSystem)
 *   sparks    - small bright points flung outwards (ParticleSystem)
 *   debris    - tumbling chunks of hull or rock (DebrisSystem)
 *   flashes   - a soft burst of light facing the camera, gone in a fraction of a second
 *   rings     - a thin ring racing outwards (warp arrivals, a cloak, a dash: things that are not fire)
 *   waves     - the wave of fire that runs out from a great explosion (effects/FlameWave.js)
 *   lights    - real point lights that briefly illuminate nearby hulls and rocks
 *
 * A fighter dies in one blast. A capital ship or station takes many seconds over it
 * (`breakUp` below): it burns adrift, then breaks up piece by piece, then ends in a great
 * explosion that throws its pieces out. The hull and its pieces are ShipsLayer's to draw.
 */

const MAX_SPARKS = 2400;
const MAX_PUFFS = 320;
const MAX_CHUNKS = 420;
const MAX_FLASHES = 12;
const MAX_RINGS = 10;
const MAX_WAVES = 4;
const MAX_FLARES = 6;
const MAX_STREAKS = 900;
/** An explosion smaller than this (metres) has no flare: a hit, a fighter's cannon shell. */
const FLARE_FROM = 14;
/** The white-blue of an explosion's first instant. */
const FLARE_COLOR = new THREE.Color(0.82, 0.9, 1);
const MAX_LIGHTS = 2;
const SPARK_COOLDOWN = 0.03;
const FLASH_INDICES = Array.from({ length: MAX_FLASHES }, (_, index) => index);
const RING_INDICES = Array.from({ length: MAX_RINGS }, (_, index) => index);
const LIGHT_INDICES = Array.from({ length: MAX_LIGHTS }, (_, index) => index);

/**
 * Limits for the biggest explosions. A station is kilometres across; a fireball scaled
 * straight from that would swallow the camera in white, so past these sizes a ship dies in
 * more blasts rather than bigger ones.
 */
const MAX_FIREBALL = 420;
const MAX_FLASH = 520;
/**
 * The one exception: the explosion a great hull ends in. That must be seen to take the whole
 * hull - a mothership gone behind a fireball a tenth its size looks as if it had only vanished -
 * so its fire may be as large as this share of the distance to the eye (it never fills the
 * picture, however near), up to this many metres.
 */
const GREAT_FIREBALL_SHARE = 0.3;
const GREAT_FIREBALL = 1900;
/** A dying hull's fires get this many new flames between them every 0.09 s, however many places on it burn. */
const FLAMES_A_TICK = 9;
/** A fire on a dying hull lights its skin out to this many times the flame's own size. */
const FIRE_REACH = 5.5;
/** Seconds after the great explosion for which a wreck's flying pieces still trail fire. */
const WRECK_TRAILS = 6.5;
/** Largest flash (metres) a ship leaves when it drops out of warp; the ring still scales with the hull. */
const MAX_WARP_FLASH = 220;

const FIRE = new THREE.Color('#ffb04a');
const SPARK_COLORS = [new THREE.Color('#fff3c4'), new THREE.Color('#ffc46b'), new THREE.Color('#ff7a2e')];
const HULL_SPARK = new THREE.Color('#ffb061');
const WARP_COLOR = new THREE.Color('#a8d8ff');
const ROCK_SPARKS = [new THREE.Color('#b08a5a'), new THREE.Color('#ffd9a0')];
const ROCK_COLORS = ['#6e645b', '#5a524b', '#7d7268'];
/**
 * A rock of a meteor shower breaking up (GAME_EVENTS.METEOR_IMPACT): nothing of it is drawn
 * further from the eye than `range` metres, and only its flash, a puff and a few sparks beyond
 * `near` - a shower breaks several rocks a second on a station, and the pools are everybody's.
 * `carry` is how much of the rock's own speed its dust keeps.
 */
const METEOR_BURST = Object.freeze({ range: 9000, near: 3500, carry: 0.05 });
/** The paints of each fleet (hull, secondary panels), so wreckage matches the ship it came from. */
const WRECKAGE_COLORS = Object.freeze({
    [FACTION.DAWN]: ['#a3acb8', '#a3acb8', '#5d6c7e'],
    [FACTION.UMBRA]: ['#4a4654', '#4a4654', '#5a2535'],
    [FACTION.NEUTRAL]: ['#6b6c72', '#55565c'],
});
const wreckageColors = (ship) => WRECKAGE_COLORS[ship.faction] ?? WRECKAGE_COLORS[FACTION.NEUTRAL];
const WHITE = new THREE.Color(1, 1, 1);
/** A breach warhead's blast (the colour of the torpedo, config/weapons.js) and a cloak switching on or off. */
const BREACH_COLOR = new THREE.Color('#ffa24a');
const CLOAK_COLOR = new THREE.Color('#8ff2ff');
/** A reactor going up (the Bulwark's passive): the blue-white of its first flash, and the size (metres) of the fireball that follows. */
const REACTOR_COLOR = new THREE.Color('#cfe6ff');
const REACTOR_FIREBALL = 90;

const FLASH_VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec2 vCorner;
    void main() {
        vCorner = position.xy * 2.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

/** A soft burst: blinding in the middle, fading smoothly to nothing at the edge. */
const FLASH_FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float strength;
    varying vec2 vCorner;
    void main() {
        #include <logdepthbuf_fragment>
        float r = length( vCorner );
        float glow = pow( max( 0.0, 1.0 - r ), 2.6 );
        gl_FragColor = vec4( tint * glow * strength, 1.0 );
    }
`;

/** One pooled flash: its own material, so each can have its own colour and strength. */
class FlashBurst {
    constructor() {
        this.material = new THREE.ShaderMaterial({
            vertexShader: FLASH_VERTEX_SHADER,
            fragmentShader: FLASH_FRAGMENT_SHADER,
            uniforms: { tint: { value: new THREE.Color() }, strength: { value: 0 } },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.AdditiveBlending,
        });
    }

    setTint(color) {
        this.material.uniforms.tint.value.copy(color);
    }

    setStrength(strength) {
        this.material.uniforms.strength.value = strength;
    }

    dispose() {
        this.material.dispose();
    }
}

const scratchVector = new THREE.Vector3();
const scratchVelocity = new THREE.Vector3();
const scratchColor = new THREE.Color();
const scratchHullPosition = new THREE.Vector3();
const scratchHullQuaternion = new THREE.Quaternion();
const scratchPlane = new THREE.Quaternion();
const ZERO = new THREE.Vector3();

/** A random point inside a ship's hull (its hit boxes), in the ship's own axes. */
function randomHullPoint(ship, out) {
    if (!ship.boxes) return randomDirection(out).multiplyScalar(ship.radius * 0.6 * Math.random());
    const box = ship.boxes[Math.floor(Math.random() * ship.boxes.length)];
    return out.set((Math.random() * 2 - 1) * box.half.x, (Math.random() * 2 - 1) * box.half.y, (Math.random() * 2 - 1) * box.half.z)
        .multiplyScalar(0.85).add(box.centre);
}

/**
 * How thick a hull is where it is thinnest (metres). Its fires and lesser explosions are no
 * bigger than suits that: a long thin ship, or a station that is all arms and rings, is not
 * to be lost behind them.
 */
function hullThickness(ship) {
    const least = (half) => 2 * Math.min(half.x, half.y, half.z);
    if (ship.boxes?.length > 6) {
        const all = ship.boxes.map((box) => least(box.half)).sort((first, second) => first - second);
        return all[Math.floor(all.length / 2)];
    }
    return ship.halfExtents ? least(ship.halfExtents) : ship.boundingRadius;
}

function Effects({ session, textures }) {
    const sparks = useMemo(() => new ParticleSystem(MAX_SPARKS), []);
    const fire = useMemo(() => new FireballSystem(MAX_PUFFS), []);
    const debris = useMemo(() => new DebrisSystem(MAX_CHUNKS, textures), [textures]);
    const bursts = useMemo(() => FLASH_INDICES.map(() => new FlashBurst()), []);

    const flashRefs = useRef([]);
    const flashes = useRef(FLASH_INDICES.map(() => ({ life: 0, maxLife: 1, size: 1 })));
    const flashCursor = useRef(0);
    const ringRefs = useRef([]);
    const rings = useRef(RING_INDICES.map(() => ({ life: 0, maxLife: 1, size: 1, faceCamera: true })));
    const ringCursor = useRef(0);
    /** The waves of fire, used in turn. */
    const waves = useMemo(() => Array.from({ length: MAX_WAVES }, () => new FlameWave()), []);
    const waveCursor = useRef(0);
    const flares = useMemo(() => Array.from({ length: MAX_FLARES }, () => new Flare()), []);
    const flareCursor = useRef(0);
    const streaks = useMemo(() => new StreakSystem(MAX_STREAKS), []);
    const lightRefs = useRef([]);
    const lights = useRef(LIGHT_INDICES.map(() => ({ life: 0, maxLife: 1, peak: 0 })));
    const lightCursor = useRef(0);
    /** Capital ships in the middle of breaking up, and the function (made in the effect below) that advances one. */
    const breakups = useRef([]);
    const advanceBreakUpRef = useRef(null);
    /** The hulls burning in a black hole's pull: the places on each that burn, whose turn it is, and seconds to the next flame. */
    const hullFires = useRef({ places: new WeakMap(), turn: 0, wait: 0 });
    const burnHullsRef = useRef(null);
    /** Things that happen a moment later: { delay, run() }. */
    const pending = useRef([]);
    const lastSparkAt = useRef(0);

    useEffect(() => {
        const world = session.world;

        const startFlash = (position, size, life, color) => {
            const index = flashCursor.current;
            flashCursor.current = (index + 1) % MAX_FLASHES;
            const mesh = flashRefs.current[index];
            if (!mesh) return;
            Object.assign(flashes.current[index], { life, maxLife: life, size });
            mesh.position.copy(position);
            bursts[index].setTint(color);
        };

        /** A thin ring that races outwards. With a quaternion it lies across that ship's path; otherwise it faces the camera. */
        const startRing = (position, size, life, color, quaternion = null) => {
            const index = ringCursor.current;
            ringCursor.current = (index + 1) % MAX_RINGS;
            const mesh = ringRefs.current[index];
            if (!mesh) return;
            Object.assign(rings.current[index], { life, maxLife: life, size, faceCamera: !quaternion });
            mesh.position.copy(position);
            if (quaternion) mesh.quaternion.copy(quaternion);
            mesh.material.color.copy(color).multiplyScalar(1.6);
        };

        /**
         * The wave of fire that runs out from a great explosion to `reach` metres, in the plane of
         * the wreck's decks (`hull`: how it is turned) or, with no wreck, one tipped to the eye.
         */
        const startWave = (position, reach, seconds, hull = null, drift = null) => {
            const wave = waves[waveCursor.current];
            waveCursor.current = (waveCursor.current + 1) % MAX_WAVES;
            const toEye = scratchVector.copy(viewPose.position).sub(position);
            if (toEye.lengthSq() < 1e-6) toEye.set(0, 0, 1);
            wave.start(position, wavePlane(hull, toEye.normalize(), scratchPlane), reach, seconds, drift);
        };

        /** The first instant of an explosion, to the eye: `width` is how long its streak is across the picture (metres). */
        const startFlare = (position, width, seconds, power = 1, tint = FLARE_COLOR) => {
            flares[flareCursor.current].start(position, width, seconds, tint, power);
            flareCursor.current = (flareCursor.current + 1) % MAX_FLARES;
        };

        /** Lights everything within a few blast radii for a moment. */
        const startLight = (position, size, color) => {
            const index = lightCursor.current;
            lightCursor.current = (index + 1) % MAX_LIGHTS;
            const light = lightRefs.current[index];
            if (!light) return;
            const reach = size * 7;
            light.position.copy(position);
            light.color.copy(color);
            light.distance = reach;
            // With inverse-square falloff the intensity must grow with the square of the reach.
            Object.assign(lights.current[index], { life: 0.9, maxLife: 0.9, peak: 5 * (size * 1.6) ** 2 });
        };

        /**
         * One blast of radius `size` metres: flash, fire, sparks, and wreckage if `chunks` is given.
         * `tint` colours the fire (torpedoes burn in their faction's colour). `largest`: the
         * biggest its fire may be, where that is not the usual `MAX_FIREBALL`.
         */
        const blast = (position, size, { tint = WHITE, chunks = null, lit = true, drift = ZERO, largest = MAX_FIREBALL } = {}) => {
            const radius = Math.min(size, largest);
            // A short, tight glow (the bloom does the rest), and for anything of size the flare of the first instant.
            startFlash(position, Math.min(size * 2.4, MAX_FLASH * (largest / MAX_FIREBALL)), 0.16 + Math.min(0.2, size / 900), scratchColor.copy(FIRE).lerp(tint, 0.5));
            if (size >= FLARE_FROM) startFlare(position, Math.min(size * 11, 2600), 0.3 + Math.min(0.45, size / 500), Math.min(1.5, 0.55 + size / 220));
            if (lit && size > 6) startLight(position, radius, FIRE);

            // The first instant: a white-hot ball that is gone almost at once - the fire comes out of it.
            fire.spawn(position, drift, { radius: radius * 0.5, growth: 1.9, life: 0.32 + Math.min(0.25, size / 900), heat: 1.5, tint });
            // Then the fireball: a heart and a shell of billows round it, each rolling its own way.
            const puffs = Math.round(Math.min(13, 6 + size / 14));
            const seconds = Math.min(4.6, 1.6 + size / 70);
            fire.spawn(position, drift, { radius: radius * 0.62, growth: 2, life: seconds * 0.5, heat: 1.12, tint });
            for (let i = 0; i < puffs; i++) {
                randomDirection(scratchVector);
                // Thrown out unevenly - a few far, most not - so that the fire is a ragged shape, not a ball.
                const thrown = Math.random() ** 1.6;
                scratchVelocity.copy(scratchVector).multiplyScalar(radius * (0.25 + 1.15 * thrown)).add(drift);
                scratchVector.multiplyScalar(radius * 0.45 * Math.random()).add(position);
                fire.spawn(scratchVector, scratchVelocity, {
                    radius: radius * (0.24 + Math.random() * 0.4) * (1.15 - 0.4 * thrown), growth: 2.6, life: seconds * (0.55 + Math.random() * 0.8),
                    heat: 0.8 + Math.random() * 0.35, tint,
                });
            }
            // Burning fragments, streaking out far past the fire; and the fine glitter between them.
            streaks.emit(position, {
                count: Math.round(Math.min(110, 8 + size * 0.75)),
                speed: Math.min(size * 5.5, 1500),
                life: Math.min(3.2, 0.8 + size / 85),
                width: THREE.MathUtils.clamp(size * 0.014, 0.25, 4.5),
                trail: 0.085,
                spread: radius * 0.2,
                drift,
            });
            sparks.emit(position, {
                count: Math.round(Math.min(140, 18 + size * 1.1)),
                speed: Math.min(size * 3.2, 900),
                life: Math.min(2.2, 0.7 + size / 120),
                size: THREE.MathUtils.clamp(size * 0.07, 0.7, 20),
                colors: SPARK_COLORS,
            });
            if (chunks) debris.emit(position, { ...chunks, drift });
        };

        /**
         * The end of a capital ship or station, in three parts (effects/breakup.js `HULL_END`;
         * ShipsLayer draws the hull and its pieces by the same rules).
         *
         *  1. Adrift and burning: fires take hold in more and more places and stay with the hull
         *     as it turns over; small explosions here and there. Nothing comes off but sparks and scraps.
         *  2. Breaking up: each great piece comes away with a heavy explosion on the line where it
         *     breaks (sparks jet from that line while it gives), fire in the torn ends, and
         *     middling explosions between.
         *  3. The great explosion, at the heart of the wreck: flare, fireball, the wave of fire,
         *     and the hull's pieces thrown out of it trailing flame.
         */
        const breakUp = (ship, size) => {
            const huge = size > EFFECTS.hugeExplosionSize;
            const seconds = breakupSeconds(ship);
            const breaksAt = breaksApartAt(ship);
            // (A staged ending may give a hull two seconds for all of it: fewer of everything then.)
            const fullness = Math.min(1, seconds / 8);
            const thick = hullThickness(ship);
            const fireCount = Math.max(3, Math.round((huge ? 13 : 9) * fullness));
            const fires = Array.from({ length: fireCount }, (_, index) => ({
                local: randomHullPoint(ship, new THREE.Vector3()), size: Math.min(size * 0.034, thick * 0.12) * (1 + Math.random()),
                // Two from the first moment (what killed it), the rest taking hold one after another until the hull breaks.
                startsAt: index < 2 ? index * 0.35 : (index / fireCount) ** 1.2 * breaksAt * 0.95,
            }));
            const blasts = [];
            // Small ones while it is whole...
            const small = Math.max(2, Math.round((huge ? 9 : 6) * fullness));
            for (let i = 0; i < small; i++) {
                blasts.push({
                    at: 0.35 + ((i + Math.random() * 0.7) / small) * Math.max(0.2, breaksAt - 0.7),
                    local: randomHullPoint(ship, new THREE.Vector3()), size: Math.min(size * 0.035, thick * 0.14) * (1 + Math.random() * 1.15), scraps: 3,
                });
            }
            // ...and heavier ones between its breaks.
            const middling = Math.max(2, Math.round((huge ? 10 : 6) * fullness));
            for (let i = 0; i < middling; i++) {
                blasts.push({
                    at: breaksAt + ((i + Math.random()) / middling) * (seconds * 0.98 - breaksAt),
                    local: randomHullPoint(ship, new THREE.Vector3()), size: Math.min(size * 0.08, thick * 0.32) * (1 + Math.random() * 0.9), scraps: 5,
                });
            }
            blasts.sort((first, second) => first.at - second.at);
            breakups.current.push({ ship, size, huge, seconds, breaksAt, thick, elapsed: 0, fires, blasts, nextFlame: 0, flameTurn: 0, brightest: [], trailing: null, nextTrail: 0, opened: 0, fellBack: false, ended: false, colors: wreckageColors(ship) });
        };

        /** A fire that stays where it is on the hull: one more flame of it. */
        const flameAt = (position, size, drift) => {
            randomDirection(scratchVelocity).multiplyScalar(size * 0.5).add(drift);
            fire.spawn(position, scratchVelocity, { radius: size, growth: 2.6, life: 1.5 + Math.random() * 0.8, heat: 0.78 + Math.random() * 0.14 });
            if (Math.random() < 0.3) sparks.emit(position, { count: 8, speed: size * 5, life: 0.9, size: THREE.MathUtils.clamp(size * 0.12, 0.8, 9), colors: SPARK_COLORS });
        };

        /** Runs one dying hull for a frame; returns false once the last of its fire is out. */
        const advanceBreakUp = (state, dt) => {
            const { ship, size, huge, colors, seconds } = state;
            state.elapsed += dt;
            const { elapsed } = state;
            breakupPose(ship, elapsed, scratchHullPosition, scratchHullQuaternion);
            const toWorld = (local, out) => out.copy(local).applyQuaternion(scratchHullQuaternion).add(scratchHullPosition);
            const drift = ship.velocity;
            // How the hull will break, once ShipsLayer knows (never, for a model that did not load).
            const plan = wreckPlans.get(ship) ?? null;

            if (elapsed < seconds) {
                // A great piece comes away: a heavy explosion on the break (heard and felt), lesser ones along it, torn plating, and fire in the open ends.
                const breakOpen = (place, along) => {
                    const at = toWorld(place, new THREE.Vector3());
                    world.events.emit(GAME_EVENTS.EXPLOSION, { position: at.clone(), size: size * 0.22, capital: false, drawn: true });
                    blast(at, size * (0.19 + Math.random() * 0.06), {
                        drift,
                        chunks: { count: huge ? 9 : 6, size: Math.min(34, size * 0.03), speed: size * 0.13, life: 13, shapes: HULL_WRECKAGE, colors, heat: 0.8, spread: size * 0.08 },
                    });
                    along.forEach((each, index) => {
                        const local = each.clone();
                        const delay = 0.13 + index * 0.15 + Math.random() * 0.06;
                        pending.current.push({
                            delay,
                            run: () => {
                                breakupPose(ship, state.elapsed, scratchHullPosition, scratchHullQuaternion);
                                plan?.carry(local);
                                blast(local.applyQuaternion(scratchHullQuaternion).add(scratchHullPosition), size * (0.08 + Math.random() * 0.05), { drift, lit: false });
                            },
                        });
                        if (index < 2) state.fires.push({ local: each.clone(), size: Math.min(size * 0.04, state.thick * 0.15) * (1 + Math.random() * 0.6), startsAt: 0 });
                    });
                };
                if (plan) {
                    while (state.opened < plan.breaks.length && plan.breaks[state.opened].at <= elapsed) {
                        const next = plan.breaks[state.opened++];
                        breakOpen(next.place, next.along);
                    }
                } else if (!state.fellBack && elapsed >= state.breaksAt) {
                    state.fellBack = true;
                    breakOpen(randomHullPoint(ship, scratchVector).clone(), [randomHullPoint(ship, new THREE.Vector3()), randomHullPoint(ship, new THREE.Vector3())]);
                    breakupPose(ship, elapsed, scratchHullPosition, scratchHullQuaternion);
                }

                state.nextFlame -= dt;
                if (state.nextFlame <= 0) {
                    state.nextFlame = 0.09;
                    // Fires: a steady stream of flame from each burning place, which goes where its piece of the hull goes.
                    // (However many places burn, no more flames a second than the pool of fire can spare: they take turns.)
                    const burning = state.fires.filter((flame) => elapsed >= flame.startsAt);
                    state.brightest = [...burning].sort((first, second) => second.size - first.size).slice(0, WRECK_FIRES);
                    for (let n = Math.min(burning.length, FLAMES_A_TICK); n > 0; n--) {
                        const flame = burning[state.flameTurn++ % burning.length];
                        scratchVector.copy(flame.local);
                        if (plan && !plan.carry(scratchVector)) continue;
                        // (They take hold: small at first.)
                        const grown = Math.min(1, 0.45 + (elapsed - flame.startsAt) / 3);
                        flameAt(scratchVector.applyQuaternion(scratchHullQuaternion).add(scratchHullPosition), flame.size * grown, drift);
                    }
                    // A break about to give: sparks jet from the line of it.
                    if (plan) {
                        for (let n = state.opened; n < plan.breaks.length; n++) {
                            const next = plan.breaks[n];
                            if (next.at - elapsed > HULL_END.crack) break;
                            const place = next.along[Math.floor(Math.random() * next.along.length)];
                            sparks.emit(toWorld(place, scratchVector), { count: 7, speed: size * 0.22, life: 0.8, size: THREE.MathUtils.clamp(size * 0.006, 0.8, 7), colors: SPARK_COLORS });
                        }
                    }
                }
                // The hull's skin is lit by its greatest fires (models/wreckMaterials.js): told where they are now, and how far each one's light reaches.
                if (plan) {
                    const lights = plan.fireLights;
                    for (let n = 0; n < WRECK_FIRES; n++) {
                        const flame = state.brightest[n];
                        lights[n * 4 + 3] = 0;
                        if (!flame) continue;
                        scratchVector.copy(flame.local);
                        if (!plan.carry(scratchVector)) continue;
                        scratchVector.applyQuaternion(scratchHullQuaternion).add(scratchHullPosition).toArray(lights, n * 4);
                        const grown = Math.min(1, 0.45 + (elapsed - flame.startsAt) / 3);
                        // (Firelight is never steady.)
                        lights[n * 4 + 3] = flame.size * grown * FIRE_REACH * (0.86 + 0.14 * Math.sin(elapsed * (9 + n * 1.7) + n * 2.1));
                    }
                }
                // Explosions here and there on the hull: small while it is whole, heavier once it is breaking.
                while (state.blasts.length > 0 && state.blasts[0].at <= elapsed) {
                    const next = state.blasts.shift();
                    scratchVector.copy(next.local);
                    plan?.carry(scratchVector);
                    blast(scratchVector.applyQuaternion(scratchHullQuaternion).add(scratchHullPosition).clone(), next.size, {
                        drift, lit: state.blasts.length % 3 === 0,
                        chunks: { count: next.scraps, size: Math.min(12, size * 0.012), speed: size * 0.16, life: 9, shapes: SCRAP_WRECKAGE, colors, heat: 1, spread: next.size * 0.3 },
                    });
                }
                return true;
            }

            if (state.ended) {
                // What is left: the pieces, flying, with fire still streaming from them for a few seconds.
                const after = elapsed - seconds;
                if (!plan) return false;
                const trailOf = (cell) => Math.min(MAX_FIREBALL * 0.3, size * (0.04 + 0.07 * Math.sqrt(cell.weight)), state.thick * (0.22 + 0.5 * Math.sqrt(cell.weight)));
                // Each of the greatest pieces is lit by the fire it trails, less and less.
                const lights = plan.fireLights;
                state.trailing ??= plan.flying.filter((cell) => !cell.burnt).sort((first, second) => second.weight - first.weight).slice(0, WRECK_FIRES);
                for (let n = 0; n < WRECK_FIRES; n++) {
                    const cell = state.trailing[n];
                    lights[n * 4 + 3] = 0;
                    if (!cell || cell.gone > 0.3 || after > WRECK_TRAILS) continue;
                    toWorld(cell.position, scratchVector).toArray(lights, n * 4);
                    lights[n * 4 + 3] = trailOf(cell) * FIRE_REACH * (1 - after / WRECK_TRAILS) * (0.86 + 0.14 * Math.sin(elapsed * (9 + n * 1.7) + n * 2.1));
                }
                if (after > WRECK_TRAILS) return false;
                state.nextTrail -= dt;
                if (state.nextTrail <= 0) {
                    state.nextTrail = 0.14;
                    const left = 1 - after / WRECK_TRAILS;
                    state.turn = (state.turn ?? 0) + 1;
                    plan.flying.forEach((cell, index) => {
                        // (Half of them each time: no more fire than the pool can spare.)
                        if ((index + state.turn) % 2 !== 0 || cell.burnt || cell.gone > 0.3) return;
                        toWorld(cell.position, scratchVector);
                        randomDirection(scratchVelocity).multiplyScalar(size * 0.012).add(drift);
                        const radius = trailOf(cell) * (0.4 + 0.6 * left);
                        fire.spawn(scratchVector, scratchVelocity, { radius, growth: 2.4, life: 1.1 + Math.random() * 0.8, heat: 0.6 + 0.4 * left });
                        if (Math.random() < 0.25 * left) sparks.emit(scratchVector, { count: 6, speed: radius * 3, life: 0.9, size: THREE.MathUtils.clamp(radius * 0.1, 0.8, 8), colors: SPARK_COLORS });
                    });
                }
                return true;
            }
            state.ended = true;

            // The end: the reactor goes, at the heart of the wreck. A flare that whites out the middle of the
            // picture, the great blast, and - a beat apart, along what is left of the hull - the blasts it sets off.
            const centre = plan ? toWorld(plan.heart, new THREE.Vector3()) : scratchHullPosition.clone();
            const hull = scratchHullQuaternion.clone();
            /** Places all along the hull, for what a very large one leaves hanging. */
            const wide = huge ? Array.from({ length: 6 }, () => toWorld(randomHullPoint(ship, scratchVector), new THREE.Vector3())) : [];
            const carried = drift.clone();
            // (Heard and felt as the greatest thing in the fight: `drawn` - the fire of it is made here.)
            world.events.emit(GAME_EVENTS.EXPLOSION, { position: centre.clone(), size, capital: true, drawn: true });
            startFlare(centre, Math.min(size * 16, 5200), huge ? 1.1 : 0.8, 1.8);
            // The fire of it takes the whole hull, as far as the eye's distance lets it (`GREAT_FIREBALL_SHARE`).
            const largest = Math.max(MAX_FIREBALL, Math.min(GREAT_FIREBALL, centre.distanceTo(viewPose.position) * GREAT_FIREBALL_SHARE));
            blast(centre, size * 0.75, { drift: carried, largest });
            // (A hull kilometres long does not go in one place: it goes all along its length, one blast after another for a
            // second and more - the first of them great ones, where its pieces are.)
            const chain = huge ? 12 : 4;
            for (let i = 0; i < chain; i++) {
                const at = toWorld(randomHullPoint(ship, scratchVector), new THREE.Vector3());
                const delay = 0.07 + i * 0.1 + Math.random() * 0.05;
                const great = huge && i < 5;
                pending.current.push({
                    delay,
                    run: () => blast(at.addScaledVector(carried, delay), size * (great ? 0.34 + Math.random() * 0.14 : 0.2 + Math.random() * 0.16), { drift: carried, lit: false, largest: great ? largest * 0.7 : MAX_FIREBALL }),
                });
            }
            // The shock wave leaves as the flare peaks, in the plane of the decks.
            pending.current.push({ delay: 0.05, run: () => startWave(centre, size * 4.2, huge ? 4.6 : 3, hull, carried) });
            // A second, wider spray of burning fragments: slower, longer-lived - what goes on falling away.
            streaks.emit(centre, { count: huge ? 150 : 110, speed: Math.min(size * 3.2, 1300), life: huge ? 4.2 : 3.4, width: THREE.MathUtils.clamp(size * 0.012, 0.5, 5), trail: 0.11, heat: 0.85, spread: size * 0.15, drift: carried });
            // And what hangs there afterwards: a slow cloud of soot with fire still in it.
            pending.current.push({
                delay: 0.45,
                run: () => {
                    for (let i = 0; i < (huge ? 12 : 6); i++) {
                        randomDirection(scratchVector);
                        scratchVelocity.copy(scratchVector).multiplyScalar(Math.min(size, MAX_FIREBALL) * (0.08 + Math.random() * 0.12)).add(carried);
                        scratchVector.multiplyScalar(Math.min(size, MAX_FIREBALL) * (0.15 + 0.4 * Math.random())).add(centre).addScaledVector(carried, 0.45);
                        // (All along a hull that size, not only at its middle.)
                        if (huge) scratchVector.add(wide[i % wide.length]).sub(centre);
                        fire.spawn(scratchVector, scratchVelocity, { radius: Math.min(size, MAX_FIREBALL) * (0.3 + Math.random() * 0.25), growth: 1.9, life: 6 + Math.random() * 4, heat: 0.62 });
                    }
                },
            });
            // The hull's own pieces are the wreckage (ShipsLayer). With them go only what such an end tears loose besides:
            // frames, machinery and lengths of hull from where it broke, and a cloud of small fragments blown far out.
            if (!plan) {
                // (No pieces - a model that never loaded: plating from all along the ship stands in for them.)
                for (let i = 0; i < (huge ? 12 : 7); i++) {
                    debris.emit(toWorld(randomHullPoint(ship, scratchVector), scratchVector), { count: huge ? 7 : 6, size: Math.min(170, size * 0.085), speed: size * 0.05, life: 22, shapes: HULL_WRECKAGE, colors, heat: 0.6, spread: size * 0.06, drift });
                }
            }
            debris.emit(centre, { count: huge ? 26 : 16, size: Math.min(46, size * 0.036), speed: size * 0.2, life: 18, shapes: SCRAP_WRECKAGE, colors, heat: 0.8, spread: size * 0.3, drift });
            debris.emit(centre, { count: 60, size: Math.min(16, size * 0.014), speed: size * 0.45, life: 12, shapes: SHIP_WRECKAGE, colors, heat: 1, spread: size * 0.25, drift });
            return true;
        };

        advanceBreakUpRef.current = advanceBreakUp;

        /**
         * A black hole is pulling at the place (World `tide`): the great hulls there burn
         * (core/systems/tidalStress.js `burnsInPull`) - more places on each the harder the pull
         * shows, and the flames stay with the hull as it turns over. One flame at a time, to
         * each hull in turn, so that a place full of them costs no more than one.
         */
        const burnHulls = (dt) => {
            const state = hullFires.current;
            const { strain } = world.tide;
            if (!(strain > 0)) return;
            state.wait -= dt;
            if (state.wait > 0) return;
            const { flames, flameSize: [least, most], largestFlame } = TIDE_STRESS.fires;
            state.wait = Math.max(state.wait + 1 / flames, 0);
            const hulls = world.ships.filter(burnsInPull);
            if (hulls.length === 0) return;
            const ship = hulls[state.turn++ % hulls.length];
            let places = state.places.get(ship);
            if (!places) state.places.set(ship, (places = []));
            const burning = burningPlaces(strain);
            while (places.length < burning) {
                places.push({ local: randomHullPoint(ship, new THREE.Vector3()), size: Math.min(largestFlame, ship.boundingRadius * (least + (most - least) * Math.random())) });
            }
            const flame = places[Math.floor(Math.random() * burning)];
            scratchVector.copy(flame.local).applyQuaternion(ship.quaternion).add(ship.position);
            randomDirection(scratchVelocity).multiplyScalar(flame.size * 0.5).add(ship.velocity);
            fire.spawn(scratchVector, scratchVelocity, { radius: flame.size, growth: 2.6, life: 1.5 + Math.random() * 0.8, heat: 0.95 });
            if (Math.random() < 0.3) {
                sparks.emit(scratchVector, { count: 8, speed: flame.size * 5, life: 0.9, size: THREE.MathUtils.clamp(flame.size * 0.12, 0.8, 9), colors: SPARK_COLORS });
            }
        };
        burnHullsRef.current = burnHulls;

        const unsubscribe = [
            world.events.on(GAME_EVENTS.EXPLOSION, ({ position, size, capital, color, ship, drawn }) => {
                // (One the breaking up of a great hull makes for itself, to be heard and felt: its fire is already there.)
                if (drawn) return;
                if (capital && ship) {
                    breakUp(ship, size);
                    return;
                }
                const tint = color ? new THREE.Color(color).lerp(WHITE, 0.35) : WHITE;
                const chunks = ship
                    ? { count: Math.round(Math.min(30, 12 + size * 0.3)), size: size * 0.11, speed: size * 1.1, life: 11, heat: 1, spread: size * 0.2,
                        shapes: SHIP_WRECKAGE, colors: wreckageColors(ship) }
                    : null;
                const drift = ship ? ship.velocity.clone().multiplyScalar(0.5) : ZERO;
                blast(position, size, { tint, chunks, drift });
                if (ship) {
                    // A second, smaller detonation a beat later (fuel, magazines) makes a kill feel like one.
                    const offset = randomDirection(new THREE.Vector3()).multiplyScalar(size * 0.5).add(position);
                    pending.current.push({ delay: 0.16 + Math.random() * 0.12, run: () => blast(offset, size * 0.65, { drift, lit: false }) });
                }
            }),
            // Sparks where a shot bites into bare hull. (One stopped by a shield melts into it
            // and breaks up instead: ProjectilesLayer.)
            world.events.on(GAME_EVENTS.HIT, ({ target, position, shield }) => {
                if (shield || world.time - lastSparkAt.current < SPARK_COOLDOWN) return;
                lastSparkAt.current = world.time;
                // From the cockpit the pilot's own hull sparks out on its skin, not round the seat.
                sparks.emit(shownImpact(session, target, position, false, scratchVector), { count: 6, speed: 34, life: 0.45, size: 1.6, colors: [HULL_SPARK] });
            }),
            world.events.on(GAME_EVENTS.WARP_FLASH, ({ position, size, quaternion }) => {
                // Capped, or a dreadnought dropping out of warp would white out the whole view.
                startFlash(position, Math.min(size * 1.8, MAX_WARP_FLASH * 2), 0.45, WARP_COLOR);
                startRing(position, size * 2.6, 0.9, WARP_COLOR, quaternion);
                sparks.emit(position, { count: 36, speed: size * 1.6, life: 0.7, size: Math.min(30, size * 0.08), colors: [WARP_COLOR] });
            }),
            // Abilities (config/abilities.js). A breach warhead: a hard flash, and a wave of fire that runs out
            // to exactly where its blast reaches. A dying Bulwark's reactor: a blue-white flash and ring, a
            // fireball the size of a frigate's and a wave of fire out to where it reaches. A cloak going
            // on or off and a dash starting: a small flash and ring at the ship. All from the pools
            // above, so they cost nothing new.
            world.events.on(GAME_EVENTS.ABILITY, ({ ship, ability, phase, position, radius }) => {
                if (phase === ABILITY_PHASE.BLAST && PASSIVES[ability]?.kind === 'deathBlast') {
                    startFlash(position, MAX_FLASH, 0.7, REACTOR_COLOR);
                    startLight(position, REACTOR_FIREBALL, REACTOR_COLOR);
                    startRing(position, radius, 1.3, REACTOR_COLOR);
                    // The fire comes a beat after the flash, with the second, slower ring.
                    pending.current.push({
                        delay: 0.12,
                        run: () => {
                            blast(position, REACTOR_FIREBALL, { lit: false });
                            startWave(position, radius, 2.4);
                        },
                    });
                    return;
                }
                if (phase === ABILITY_PHASE.BLAST) {
                    startFlash(position, MAX_FLASH, 0.5, BREACH_COLOR);
                    startLight(position, 60, BREACH_COLOR);
                    startWave(position, radius, 1.5);
                    sparks.emit(position, { count: 40, speed: 420, life: 0.8, size: 9, colors: [BREACH_COLOR] });
                    return;
                }
                const kind = ABILITIES[ability]?.kind;
                if (!ship?.alive || (kind !== 'cloak' && kind !== 'overdrive')) return;
                // A hostile cloak going on is not announced with a flash where the ship is hiding.
                if (kind === 'cloak' && ship !== world.player && world.player && areHostile(world.player, ship) && phase === ABILITY_PHASE.START) return;
                const size = ship.boundingRadius;
                if (kind === 'cloak') {
                    startFlash(ship.position, size * 5, 0.35, CLOAK_COLOR);
                    startRing(ship.position, size * 4, 0.6, CLOAK_COLOR);
                } else if (phase === ABILITY_PHASE.START) {
                    startFlash(ship.position, size * 4, 0.3, WARP_COLOR);
                    startRing(ship.position, size * 5, 0.5, WARP_COLOR, ship.quaternion);
                }
            }),
            // After a jump nothing from the old sector should hang in the new sky.
            world.events.on(GAME_EVENTS.SECTOR_CHANGED, () => {
                for (const flash of flashes.current) flash.life = 0;
                for (const ring of rings.current) ring.life = 0;
                for (const wave of waves) wave.stop();
                for (const light of lights.current) light.life = 0;
                pending.current = [];
                breakups.current = [];
                sparks.clear();
                streaks.clear();
                for (const flare of flares) flare.stop();
                fire.clear();
                debris.clear();
            }),
            // A rock of a meteor shower breaks up on a hull, a shield or another rock: a flash, a burst of
            // dust that goes on a little the way the rock was going, grit, and - near by - a few fragments.
            // (What the shield does with it is ProjectilesLayer's; the shell lighting up, ShipsLayer's.)
            world.events.on(GAME_EVENTS.METEOR_IMPACT, ({ position, radius, velocity, target, shield }) => {
                const distance = position.distanceTo(viewPose.position);
                if (distance > METEOR_BURST.range) return;
                const near = distance < METEOR_BURST.near;
                const at = shownImpact(session, target, position, shield, scratchVector).clone();
                const drift = scratchVelocity.copy(velocity).multiplyScalar(METEOR_BURST.carry).clone();
                startFlash(at, radius * 5, 0.3, ROCK_SPARKS[1]);
                fire.spawn(at, drift, { radius: radius * 0.8, growth: 2.1, life: 0.6, heat: 0.8 });
                fire.spawn(at, drift, { radius: radius * 0.9, growth: 2.6, life: 1.8 + Math.random(), heat: 0.14 });
                sparks.emit(at, { count: near ? Math.round(Math.min(50, 14 + radius)) : 8, speed: 40 + radius * 3.5, life: 1.1, size: Math.max(0.9, radius * 0.07), colors: ROCK_SPARKS });
                if (!near) return;
                debris.emit(at, {
                    count: Math.round(Math.min(7, 3 + radius * 0.1)), size: radius * 0.18, speed: 20 + radius * 1.1, life: 3.5, shapes: ROCK_WRECKAGE, colors: ROCK_COLORS,
                    spread: radius * 0.5, drift,
                });
            }),
            world.events.on(GAME_EVENTS.OBSTACLE_DESTROYED, ({ position, radius }) => {
                // Rock does not burn, but it goes with a bang: a hard flash, a brief hot core,
                // a rolling cloud of dust, grit and a spray of tumbling fragments.
                startFlash(position, radius * 4.5, 0.32, ROCK_SPARKS[1]);
                startLight(position, radius * 0.8, ROCK_SPARKS[1]);
                fire.spawn(position, ZERO, { radius: radius * 0.7, growth: 1.9, life: 0.7, heat: 0.85 });
                for (let i = 0; i < 9; i++) {
                    randomDirection(scratchVector);
                    scratchVelocity.copy(scratchVector).multiplyScalar(radius * (0.5 + Math.random() * 0.7));
                    fire.spawn(scratchVector.multiplyScalar(radius * 0.5).add(position), scratchVelocity, {
                        radius: radius * (0.5 + Math.random() * 0.4), growth: 2.8, life: 2.6 + Math.random() * 1.4, heat: 0.14,
                    });
                }
                sparks.emit(position, { count: Math.round(Math.min(120, 30 + radius * 2)), speed: radius * 3.2, life: 1.4, size: Math.max(0.9, radius * 0.08), colors: ROCK_SPARKS });
                debris.emit(position, {
                    count: Math.round(Math.min(34, 12 + radius * 0.5)), size: radius * 0.2, speed: radius * 0.9, life: 11, shapes: ROCK_WRECKAGE, colors: ROCK_COLORS,
                    spread: radius * 0.6,
                });
            }),
        ];
        return () => unsubscribe.forEach((off) => off());
    }, [session, sparks, fire, debris, bursts, waves, flares, streaks]);

    useEffect(() => () => {
        sparks.dispose();
        streaks.dispose();
        flares.forEach((flare) => flare.dispose());
        fire.dispose();
        debris.dispose();
        bursts.forEach((burst) => burst.dispose());
        waves.forEach((wave) => wave.dispose());
    }, [sparks, fire, debris, bursts, waves, flares, streaks]);

    useFrame(() => {
        const dt = session.effectsDelta;
        // The eye's pose, not state.camera: in VR that camera's pose is relative to the seat.
        const camera = viewPose;
        sparks.setPixelScale(viewPose.pixelHeight, viewPose.fov);
        streaks.setPixelScale(viewPose.pixelHeight, viewPose.fov);
        if (dt <= 0) return;

        if (pending.current.length > 0) {
            const due = [];
            pending.current = pending.current.filter((item) => {
                item.delay -= dt;
                if (item.delay <= 0) due.push(item);
                return item.delay > 0;
            });
            for (const item of due) item.run();
        }

        if (breakups.current.length > 0) breakups.current = breakups.current.filter((state) => advanceBreakUpRef.current(state, dt));
        burnHullsRef.current?.(dt);

        sparks.update(dt);
        streaks.update(dt);
        for (const flare of flares) flare.update(dt, camera.quaternion);
        fire.update(dt, viewPose.position);
        debris.update(dt);

        for (let i = 0; i < MAX_FLASHES; i++) {
            const flash = flashes.current[i];
            const mesh = flashRefs.current[i];
            if (!mesh) continue;
            flash.life -= dt;
            mesh.visible = flash.life > 0;
            if (!mesh.visible) continue;
            const progress = 1 - flash.life / flash.maxLife;
            mesh.scale.setScalar(flash.size * (0.5 + 0.5 * Math.sqrt(progress)));
            mesh.quaternion.copy(camera.quaternion);
            bursts[i].setStrength(7 * (1 - progress) ** 2);
        }

        for (let i = 0; i < MAX_RINGS; i++) {
            const ring = rings.current[i];
            const mesh = ringRefs.current[i];
            if (!mesh) continue;
            ring.life -= dt;
            mesh.visible = ring.life > 0;
            if (!mesh.visible) continue;
            const progress = 1 - ring.life / ring.maxLife;
            mesh.scale.setScalar(ring.size * (0.1 + 0.9 * (1 - (1 - progress) ** 3)));
            mesh.material.opacity = 0.55 * (1 - progress) ** 1.5;
            if (ring.faceCamera) mesh.quaternion.copy(camera.quaternion);
        }

        for (const wave of waves) wave.update(dt);

        for (let i = 0; i < MAX_LIGHTS; i++) {
            const state = lights.current[i];
            const light = lightRefs.current[i];
            if (!light) continue;
            state.life = Math.max(0, state.life - dt);
            light.intensity = state.peak * (state.life / state.maxLife) ** 2;
        }
    });

    return (
        <>
            <points geometry={sparks.geometry} material={sparks.material} frustumCulled={false} />
            <primitive object={streaks.mesh} />
            {flares.map((flare) => <primitive key={flare.mesh.uuid} object={flare.mesh} />)}
            <mesh geometry={fire.geometry} material={fire.material} frustumCulled={false} renderOrder={2} />
            {debris.meshes.map((mesh) => <primitive key={mesh.uuid} object={mesh} />)}
            {FLASH_INDICES.map((index) => (
                <mesh key={index} ref={(mesh) => { flashRefs.current[index] = mesh; }} material={bursts[index].material} visible={false} renderOrder={3}>
                    <planeGeometry args={[1, 1]} />
                </mesh>
            ))}
            {RING_INDICES.map((index) => (
                <mesh key={index} ref={(mesh) => { ringRefs.current[index] = mesh; }} visible={false}>
                    <ringGeometry args={[0.972, 1, 128]} />
                    <meshBasicMaterial transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
                </mesh>
            ))}
            {waves.map((wave) => <primitive key={wave.mesh.uuid} object={wave.mesh} />)}
            {/* Always mounted (at zero intensity when idle) so the number of lights never changes mid-battle. */}
            {LIGHT_INDICES.map((index) => (
                <pointLight key={index} ref={(light) => { lightRefs.current[index] = light; }} intensity={0} decay={2} distance={1} />
            ))}
        </>
    );
}

function TexturedEffects({ session }) {
    return <Effects session={session} textures={useHullTextures()} />;
}

/** All explosion effects; without the plating textures the wreckage is simply plain metal. */
export default function ExplosionsLayer({ session }) {
    return (
        <ModelErrorBoundary fallback={<Effects session={session} textures={null} />}>
            <Suspense fallback={null}>
                <TexturedEffects session={session} />
            </Suspense>
        </ModelErrorBoundary>
    );
}
