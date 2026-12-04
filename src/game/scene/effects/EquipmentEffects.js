import * as THREE from 'three';
import { EQUIPMENT_LOOK } from '../../config/shipEffects.js';
import { forwardOf, upOf } from '../../core/math.js';
import { ParticleSystem } from './ParticleSystem.js';
import { INSIDE_SCALE, shieldExtent } from './ShieldShell.js';
import { WARP_IN_DISTANCE } from './warpPath.js';

/**
 * What a pilot's equipment looks like at work - round their own ship and round everybody
 * else's, on every device (the numbers and colours: config/shipEffects.js).
 *
 *   guard    the emergency shield: a shell of amber plates round the hull for as long as it
 *            holds. It comes on with a burst, every hit on the ship lights the plates round
 *            it and sends a ripple over them, it stutters through its last seconds and goes
 *            out in a scatter of sparks. Whoever is shooting at the ship sees why it will
 *            not die; its pilot sees the same shell from inside.
 *   jump     a jump drive spooling up: streaks of light drawn in to the hull, a shell round
 *            it that brightens, a glint that swells off its nose - blue-white, or the orange
 *            of an overdrive chip burning. Then the leap: a wake along the way it went, and
 *            a flare where it was (the hull itself, drawn out into the streak, is ShipsLayer's).
 *   gravity  a gravity shield: a violet shell whose bands turn about the line to the black hole.
 *   sweep    a band of light running the length of the hull: pale and grained for memory
 *            metal mending it, a wash of scales for a nano coating going on or coming off.
 *   beacon   a probe leaving the ship: a green glint that speeds away on a thread of light.
 *
 * Everything is pooled: a fixed set of meshes and materials made once, nothing allocated or
 * compiled when a shield comes on in the middle of a fight. When more ships have a thing on
 * than there are meshes for it, the ones furthest down the list go without. Every shader
 * clamps the bases of its pow() and screens out NaN (see ShieldShell.js for why).
 */

export const MAX_GUARDS = 6;
export const MAX_JUMPS = 6;
export const MAX_GRAVITY = 4;
export const MAX_SWEEPS = 8;
const MAX_BURSTS = 4;
const MAX_GLINTS = 10;
const MAX_WAKES = 6;
const MAX_SPARKS = 220;
const GUARD_HITS = 4;
const GUARD_HIT_SECONDS = 0.9;
const GUARD_HIT_GAP = 0.14;
const STREAKS = 96;

const LOOK = EQUIPMENT_LOOK;

// ---- Shaders -----------------------------------------------------------------------------

/** A shell round a hull: where on it (a unit direction), how side-on it is seen, how far along the hull (-1 bow .. 1 stern). */
const SHELL_VERTEX = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec3 vDirection;
    varying float vRim;
    void main() {
        vDirection = normalize( position );
        vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
        vRim = 1.0 - abs( dot( normalize( normalMatrix * normal ), normalize( vec3( 0.0, 0.0, 1e-5 ) - mvPosition.xyz ) ) );
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
    }
`;

/** A hexagonal grid: x = distance to the nearest edge (0 on one), yz = which cell. */
const HEX_GLSL = /* glsl */ `
    vec3 hexCell( vec2 p ) {
        const vec2 s = vec2( 1.0, 1.7320508 );
        vec4 centres = floor( vec4( p, p - vec2( 0.5, 1.0 ) ) / s.xyxy ) + 0.5;
        vec4 offsets = vec4( p - centres.xy * s, p - ( centres.zw + 0.5 ) * s );
        bool first = dot( offsets.xy, offsets.xy ) < dot( offsets.zw, offsets.zw );
        vec2 cell = abs( first ? offsets.xy : offsets.zw );
        vec2 id = first ? centres.xy : centres.zw + 0.5;
        return vec3( 0.5 - max( dot( cell, s * 0.5 ), cell.x ), id );
    }
    float hash21( vec2 p ) {
        p = fract( p * vec2( 123.34, 456.21 ) );
        p += dot( p, p + 45.32 );
        return fract( p.x * p.y );
    }
`;

/**
 * The emergency shield's plates. Unlike the ordinary shield (dark until struck) this one is
 * there to be seen for as long as it holds: the honeycomb's lines, plates that glow and dim
 * each in its own time, a band of light that wanders over them, a bright edge - and, where
 * the ship is hit, a hot patch and a ripple. `warn` 0..1: it stutters (its last seconds).
 * `back`: how bright the far side of the shell is drawn (seen through the near side, or -
 * from inside it - the only side there is). `line`: how thick the honeycomb's lines are;
 * `fill`: how much of the rest is drawn at all - from inside, where the shell is all round the
 * pilot's eye, it is thin lines and little else, so that they can still see to fly and fight.
 */
const GUARD_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform vec3 hot;
    uniform float time;
    uniform float power;
    uniform float warn;
    uniform float back;
    uniform float cells;
    uniform float line;
    uniform float fill;
    uniform vec4 hits[ ${GUARD_HITS} ];
    varying vec3 vDirection;
    varying float vRim;
    ${HEX_GLSL}
    void main() {
        #include <logdepthbuf_fragment>
        if ( power < 0.003 ) discard;
        vec3 direction = normalize( vDirection );
        vec2 grid = vec2( atan( direction.z, direction.x ), asin( clamp( direction.y, -1.0, 1.0 ) ) ) * cells;
        vec3 cell = hexCell( grid );
        float lattice = 1.0 - smoothstep( 0.0, line, cell.x );
        float chance = hash21( cell.yz );
        float beat = 0.5 + 0.5 * sin( time * ( 1.5 + 3.5 * chance ) + chance * 40.0 );
        float plate = beat * beat * beat * ( 1.0 - lattice );
        float wander = direction.y - 0.8 * sin( time * 1.1 );
        float band = exp( -wander * wander * 9.0 );
        float rim = pow( clamp( vRim, 0.0, 1.0 ), 2.2 );
        float glow = 0.5 * lattice + 0.45 * band * lattice + fill * ( 0.05 + 0.16 * plate + 1.25 * rim + 0.11 * band );
        float struck = 0.0;
        for ( int i = 0; i < ${GUARD_HITS}; i++ ) {
            float age = ( time - hits[ i ].w ) / ${GUARD_HIT_SECONDS.toFixed(2)};
            if ( age < 0.0 || age > 1.0 ) continue;
            float angle = acos( clamp( dot( direction, hits[ i ].xyz ), -1.0, 1.0 ) );
            float fade = ( 1.0 - age ) * ( 1.0 - age );
            float fromRing = ( angle - age * 1.5 ) / 0.07;
            struck += ( exp( -angle * angle / 0.16 ) * ( fill * ( 0.6 + plate ) + 1.6 * lattice ) + exp( -fromRing * fromRing ) * ( 0.5 * fill + lattice ) ) * fade;
        }
        // Its last seconds: on and off, five times a second, never quite out.
        float stutter = mix( 1.0, 0.3 + 0.7 * step( 0.5, fract( time * 5.0 ) ), warn );
        float face = gl_FrontFacing ? 1.0 : back;
        vec3 colour = mix( tint, hot, clamp( struck * 0.6 + rim * 0.35, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * ( glow * stutter * 0.3 + min( struck, 1.6 ) * 0.42 ) * power * face, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/**
 * A jump drive spooling up, on a shell round the hull drawn long along its nose: threads of
 * light that run from the stern forward, faster as the drive fills, a bright edge, and the
 * bow glowing hotter than the rest. `charge` 0..1.
 */
const JUMP_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float time;
    uniform float charge;
    uniform float back;
    uniform float seed;
    varying vec3 vDirection;
    varying float vRim;
    void main() {
        #include <logdepthbuf_fragment>
        if ( charge < 0.003 ) discard;
        vec3 direction = normalize( vDirection );
        float around = atan( direction.y, direction.x );
        float along = direction.z;
        float thread = 0.5 + 0.5 * sin( around * 11.0 + seed + sin( along * 3.0 + seed ) * 1.3 );
        thread = thread * thread * thread * thread;
        float run = 0.5 + 0.5 * sin( along * 9.0 + time * ( 6.0 + 26.0 * charge ) + around * 2.0 );
        float bow = 1.0 - smoothstep( -1.0, 0.35, along );
        float rim = pow( clamp( vRim, 0.0, 1.0 ), 2.4 );
        float glow = rim * ( 0.5 + 0.9 * charge ) + thread * run * ( 0.25 + 0.6 * charge ) + bow * bow * charge * 0.55;
        float face = gl_FrontFacing ? 1.0 : back;
        vec3 colour = mix( tint, vec3( 1.0 ), clamp( charge * ( 0.1 + 0.6 * bow ) + rim * 0.1, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * glow * ( 0.25 + 0.75 * charge ) * charge * face * 0.5, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/** A gravity shield: bands that wind round the line to the black hole (`axis`, in the shell's own axes) and run towards it. */
const GRAVITY_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform vec3 axis;
    uniform float time;
    uniform float power;
    uniform float back;
    varying vec3 vDirection;
    varying float vRim;
    void main() {
        #include <logdepthbuf_fragment>
        if ( power < 0.003 ) discard;
        vec3 direction = normalize( vDirection );
        vec3 a = normalize( axis + vec3( 1e-4, 0.0, 0.0 ) );
        vec3 u = normalize( cross( a, abs( a.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) );
        vec3 v = cross( a, u );
        float towards = dot( direction, a );
        float around = atan( dot( direction, v ), dot( direction, u ) );
        float swirl = 0.5 + 0.5 * sin( around * 4.0 + towards * 7.0 - time * 1.7 );
        swirl = swirl * swirl * swirl;
        float fine = 0.5 + 0.5 * sin( around * 13.0 - towards * 19.0 + time * 2.9 );
        float rim = pow( clamp( vRim, 0.0, 1.0 ), 2.0 );
        float facing = smoothstep( 0.2, 1.0, towards );
        float glow = 0.02 + swirl * ( 0.34 + 0.16 * fine ) + rim * 0.7 + facing * facing * 0.3;
        float face = gl_FrontFacing ? 1.0 : back;
        vec3 colour = mix( tint, vec3( 0.86, 0.8, 1.0 ), clamp( rim * 0.35 + facing * 0.25, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * glow * power * face, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/**
 * A band of light running the length of the hull (`sweep`: -1 bow .. 1 stern, where the band
 * is), with what it has passed over still glowing behind it for a moment (`trail`: 1 = behind
 * it is sternwards, -1 bowwards). `scales` 0: the grain of metal going back to its shape;
 * 1: the scales of a coating.
 */
const SWEEP_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float time;
    uniform float strength;
    uniform float sweep;
    uniform float trail;
    uniform float scales;
    varying vec3 vDirection;
    varying float vRim;
    ${HEX_GLSL}
    void main() {
        #include <logdepthbuf_fragment>
        if ( strength < 0.003 ) discard;
        vec3 direction = normalize( vDirection );
        float offset = direction.z - sweep;
        float band = exp( -offset * offset * 90.0 );
        float behind = clamp( offset * trail, 0.0, 1.0 );
        float wash = step( 0.0, offset * trail ) * exp( -behind * 3.5 ) * 0.16;
        float around = atan( direction.y, direction.x );
        float grain = 0.55 + 0.45 * sin( around * 18.0 + sin( direction.z * 9.0 ) * 2.0 );
        vec3 cell = hexCell( vec2( around, direction.z * 1.6 ) * 7.0 );
        float plates = ( 1.0 - smoothstep( 0.0, 0.1, cell.x ) ) * 1.4 + hash21( cell.yz + floor( time * 9.0 ) ) * 0.5;
        float pattern = mix( grain, plates, scales );
        float rim = pow( clamp( vRim, 0.0, 1.0 ), 2.0 );
        float glow = band * ( 0.35 + 0.8 * pattern + rim ) + wash * ( 0.2 + pattern ) + rim * wash * 0.6;
        vec3 colour = mix( tint, vec3( 1.0 ), clamp( band * 0.6, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * glow * strength * ( gl_FrontFacing ? 1.0 : 0.45 ), 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/**
 * The streaks a jump drive draws in: each a short line on its own ray towards the hull,
 * flying in from `reach` and starting again, faster as the drive fills. Worked out in the
 * shader from where each streak starts (`ray`: direction and a phase) - nothing is moved by hand.
 */
const STREAK_VERTEX = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec4 ray;
    attribute float tip;
    uniform float time;
    uniform float charge;
    uniform float reach;
    varying float vGlow;
    void main() {
        float cycle = fract( ray.w + time * ( 0.45 + 1.0 * charge ) * ( 0.7 + 0.6 * fract( ray.w * 7.31 ) ) );
        float away = 1.0 - cycle;
        float head = away * away;
        float tail = head + ( 0.05 + 0.2 * charge ) * ( 0.25 + away );
        float r = reach * ( 0.12 + 0.88 * mix( head, tail, tip ) );
        vGlow = smoothstep( 0.0, 0.2, cycle ) * ( 1.0 - tip * 0.85 ) * ( 0.35 + 0.65 * cycle );
        vec4 mvPosition = modelViewMatrix * vec4( ray.xyz * r, 1.0 );
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
    }
`;

const STREAK_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float charge;
    varying float vGlow;
    void main() {
        #include <logdepthbuf_fragment>
        vec3 colour = mix( tint, vec3( 1.0 ), 0.15 );
        gl_FragColor = vec4( colour * vGlow * ( 0.25 + 0.8 * charge ) * min( 1.0, charge * 4.0 ), 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

const BILLBOARD_VERTEX = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec2 vP;
    void main() {
        vP = position.xy * 2.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

/** A glint: a round hot core, a long streak across it, a fainter spike up and down. `aspect` = the quad's width / height. */
const GLINT_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float strength;
    uniform float aspect;
    varying vec2 vP;
    void main() {
        #include <logdepthbuf_fragment>
        float ax = abs( vP.x );
        float ay = abs( vP.y );
        float r = length( vec2( vP.x * aspect, vP.y ) );
        float core = clamp( 1.0 - r, 0.0, 1.0 );
        core = core * core * core;
        float across = clamp( 1.0 - ax, 0.0, 1.0 );
        float streak = exp( -ay * ay * 70.0 ) * across * across;
        float spikeX = ax * aspect;
        float up = clamp( 1.0 - ay, 0.0, 1.0 );
        float spike = exp( -spikeX * spikeX * 120.0 ) * up * up * up * 0.35;
        float glow = core * 1.6 + streak + spike;
        vec3 colour = mix( tint, vec3( 1.0 ), clamp( core * 1.3 + streak * 0.25, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * glow * strength, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/** A wake: a unit tube along +Z (0 = where the ship left from, 1 = how far it has got), a glowing volume, hottest at its head. */
const WAKE_VERTEX = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying float vAlong;
    varying float vFacing;
    void main() {
        float along = position.z;
        vec3 local = vec3( position.xy * ( 0.25 + 0.75 * along ), along );
        vec4 mvPosition = modelViewMatrix * vec4( local, 1.0 );
        vec3 outward = normalize( normalMatrix * vec3( position.xy, 0.0 ) );
        vFacing = abs( dot( outward, normalize( vec3( 0.0, 0.0, 1e-5 ) - mvPosition.xyz ) ) );
        vAlong = along;
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
    }
`;

const WAKE_FRAGMENT = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float strength;
    uniform float time;
    uniform float seed;
    varying float vAlong;
    varying float vFacing;
    void main() {
        #include <logdepthbuf_fragment>
        float a = clamp( vAlong, 0.0, 1.0 );
        float f = clamp( vFacing, 0.0, 1.0 );
        float body = f * f * sqrt( f );
        float hot = pow( f, 12.0 );
        float fade = ( 0.15 + 0.85 * a * a ) * smoothstep( 0.0, 0.02, a ) * ( 1.0 - smoothstep( 0.985, 1.0, a ) );
        float knots = 0.72 + 0.28 * sin( a * 70.0 - time * 48.0 + seed ) * sin( a * 19.0 + time * 13.0 + seed * 3.0 );
        vec3 colour = mix( tint, vec3( 1.0 ), clamp( hot * 1.5 + a * 0.25, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * ( body * 0.9 + hot * 2.0 ) * fade * knots * strength, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

// ---- Helpers -----------------------------------------------------------------------------

const clamp01 = (value) => Math.min(1, Math.max(0, value));
const smooth = (t) => {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
};
/** Moves `value` towards `target` by at most `step`. */
const approach = (value, target, step) => (value < target ? Math.min(target, value + step) : Math.max(target, value - step));

const ADDITIVE = Object.freeze({ transparent: true, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });

const scratchLocal = new THREE.Vector3();
const scratchForward = new THREE.Vector3();
const scratchUp = new THREE.Vector3();
const scratchInverse = new THREE.Quaternion();
const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

/** How a jump drive fills, 0..1, `seconds` after it started to spool: slowly at first, then all at once. */
export function jumpCharge(seconds) {
    const t = clamp01(seconds / LOOK.jump.seconds);
    return t * t * (3 - 2 * t);
}

/** How bright the emergency shield's last seconds make it stutter, 0..1, when it has been on `seconds` of the `lasts` it holds for. */
export function guardWarning(seconds, lasts) {
    return lasts > 0 && seconds < lasts ? clamp01((seconds - (lasts - LOOK.guard.warning)) / 0.4) : 0;
}

/** How far along its nose a ship that has leapt is, 0..1 of the way a warp streak runs, `seconds` after it went. */
export function leapProgress(seconds) {
    return clamp01(seconds / LOOK.jump.leap) ** 3;
}

function shellMesh(geometry, fragmentShader, uniforms) {
    const material = new THREE.ShaderMaterial({ ...ADDITIVE, vertexShader: SHELL_VERTEX, fragmentShader, uniforms, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    return mesh;
}

/** Puts a shell on its ship, as large as `extent` (the hull's half-size along x, y, z) times `scale`. */
/**
 * Half-size of a shell that lies close round a ship's hull (the bands that run along it): its
 * boxes where it has them, and for small craft, which have only a radius, longer than wide
 * and wider than high as their hulls are.
 */
function hullExtent(ship) {
    if (ship.halfExtents) return ship.halfExtents.toArray();
    return [ship.radius * 0.9, ship.radius * 0.55, ship.radius * 1.9];
}

function wrap(mesh, ship, extent, scale) {
    mesh.position.copy(ship.position);
    mesh.quaternion.copy(ship.quaternion);
    mesh.scale.copy(extent).multiplyScalar(scale);
}

export class EquipmentEffects {
    /**
     * @param {object} [options]
     * @param {number} [options.guardSeconds] how long an emergency shield holds (its last seconds stutter); 0: unknown, no stutter
     */
    constructor({ guardSeconds = 0 } = {}) {
        this.guardSeconds = guardSeconds;
        this.group = new THREE.Group();
        this.time = 0;
        this.sphere = new THREE.SphereGeometry(1, 48, 32);
        const guardTint = new THREE.Color(LOOK.guard.color);
        const guardHot = new THREE.Color(LOOK.guard.hot);

        /** Shells that stay with a ship for as long as something is on: one list per kind. */
        this.guards = Array.from({ length: MAX_GUARDS }, () => {
            const uniforms = {
                tint: { value: guardTint }, hot: { value: guardHot }, time: { value: 0 }, power: { value: 0 }, warn: { value: 0 }, back: { value: 0.35 },
                cells: { value: 9 }, line: { value: 0.085 }, fill: { value: 1 }, hits: { value: Array.from({ length: GUARD_HITS }, () => new THREE.Vector4(0, 1, 0, -1000)) },
            };
            return { mesh: this.add(shellMesh(this.sphere, GUARD_FRAGMENT, uniforms)), uniforms, ship: null, on: false, power: 0, age: 0, cursor: 0, struckAt: -Infinity, extent: new THREE.Vector3(1, 1, 1) };
        });
        this.bursts = Array.from({ length: MAX_BURSTS }, () => {
            const uniforms = {
                tint: { value: guardTint }, hot: { value: guardHot }, time: { value: 0 }, power: { value: 0 }, warn: { value: 0 }, back: { value: 0.6 },
                cells: { value: 9 }, line: { value: 0.085 }, fill: { value: 1 }, hits: { value: Array.from({ length: GUARD_HITS }, () => new THREE.Vector4(0, 1, 0, -1000)) },
            };
            return { mesh: this.add(shellMesh(this.sphere, GUARD_FRAGMENT, uniforms)), uniforms, ship: null, life: 0, extent: new THREE.Vector3(1, 1, 1) };
        });
        this.streakGeometry = buildStreaks();
        this.jumps = Array.from({ length: MAX_JUMPS }, (_, index) => {
            const tint = new THREE.Color(LOOK.jump.color);
            const uniforms = { tint: { value: tint }, time: { value: 0 }, charge: { value: 0 }, back: { value: 0.4 }, seed: { value: index * 1.7 } };
            const streakUniforms = { tint: { value: tint }, time: { value: 0 }, charge: { value: 0 }, reach: { value: 1 } };
            const streaks = new THREE.LineSegments(this.streakGeometry, new THREE.ShaderMaterial({ ...ADDITIVE, vertexShader: STREAK_VERTEX, fragmentShader: STREAK_FRAGMENT, uniforms: streakUniforms }));
            streaks.visible = false;
            streaks.frustumCulled = false;
            streaks.renderOrder = 3;
            return {
                mesh: this.add(shellMesh(this.sphere, JUMP_FRAGMENT, uniforms)), streaks: this.add(streaks), uniforms, streakUniforms, tint,
                ship: null, on: false, age: 0, charge: 0, glint: null, extent: new THREE.Vector3(1, 1, 1),
            };
        });
        this.gravity = Array.from({ length: MAX_GRAVITY }, () => {
            const uniforms = { tint: { value: new THREE.Color(LOOK.gravity.color) }, axis: { value: new THREE.Vector3(0, 0, -1) }, time: { value: 0 }, power: { value: 0 }, back: { value: 0.4 } };
            return { mesh: this.add(shellMesh(this.sphere, GRAVITY_FRAGMENT, uniforms)), uniforms, ship: null, on: false, power: 0, extent: new THREE.Vector3(1, 1, 1) };
        });

        /** Shells that run once and are gone. */
        this.sweeps = Array.from({ length: MAX_SWEEPS }, () => {
            const uniforms = { tint: { value: new THREE.Color() }, time: { value: 0 }, strength: { value: 0 }, sweep: { value: 0 }, trail: { value: 1 }, scales: { value: 0 } };
            return { mesh: this.add(shellMesh(this.sphere, SWEEP_FRAGMENT, uniforms)), uniforms, ship: null, life: 0, seconds: 1, from: 1, to: -1, extent: new THREE.Vector3(1, 1, 1) };
        });
        this.sweepCursor = 0;
        this.burstCursor = 0;

        this.quad = new THREE.PlaneGeometry(1, 1);
        this.glints = Array.from({ length: MAX_GLINTS }, () => {
            const uniforms = { tint: { value: new THREE.Color() }, strength: { value: 0 }, aspect: { value: 4 } };
            const mesh = new THREE.Mesh(this.quad, new THREE.ShaderMaterial({ ...ADDITIVE, vertexShader: BILLBOARD_VERTEX, fragmentShader: GLINT_FRAGMENT, uniforms, depthTest: true }));
            mesh.visible = false;
            mesh.frustumCulled = false;
            mesh.renderOrder = 4;
            return { mesh: this.add(mesh), uniforms, held: false, life: 0, seconds: 1, height: 1, peak: 1, grow: 0 };
        });
        this.tube = new THREE.CylinderGeometry(1, 1, 1, 14, 12, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
        this.wakes = Array.from({ length: MAX_WAKES }, (_, index) => {
            const uniforms = { tint: { value: new THREE.Color() }, strength: { value: 0 }, time: { value: 0 }, seed: { value: index * 2.3 } };
            const mesh = new THREE.Mesh(this.tube, new THREE.ShaderMaterial({ ...ADDITIVE, vertexShader: WAKE_VERTEX, fragmentShader: WAKE_FRAGMENT, uniforms, side: THREE.DoubleSide }));
            mesh.visible = false;
            mesh.frustumCulled = false;
            mesh.renderOrder = 3;
            return { mesh: this.add(mesh), uniforms, life: 0, seconds: 1, grows: 1, length: 1, width: 1, peak: 1 };
        });
        this.wakeCursor = 0;
        /** Beacon probes in flight. */
        this.probes = [];

        this.sparks = new ParticleSystem(MAX_SPARKS, { drag: 1.4 });
        this.points = new THREE.Points(this.sparks.geometry, this.sparks.material);
        this.points.frustumCulled = false;
        this.points.visible = false;
        this.group.add(this.points);
        this.sparksLeft = 0;
        this.guardSparks = Object.freeze([guardTint, guardHot]);
    }

    add(object) {
        this.group.add(object);
        return object;
    }

    // ---- Things that happen once -------------------------------------------------------------

    /** A hit on `ship` at a world position: if an emergency shield holds it, the plates there light up. */
    hit(ship, worldPosition) {
        const guard = this.guards.find((each) => each.ship === ship && each.on);
        if (!guard) return false;
        // (A beam strikes many times a second: the plates are lit a few times a second, not every time.)
        if (this.time - guard.struckAt < GUARD_HIT_GAP) return true;
        guard.struckAt = this.time;
        scratchLocal.copy(worldPosition).sub(ship.position).applyQuaternion(scratchInverse.copy(ship.quaternion).invert()).divide(guard.extent);
        if (scratchLocal.lengthSq() < 1e-8) scratchLocal.set(0, 0, -1);
        scratchLocal.normalize();
        guard.uniforms.hits.value[guard.cursor].set(scratchLocal.x, scratchLocal.y, scratchLocal.z, this.time);
        guard.cursor = (guard.cursor + 1) % GUARD_HITS;
        return true;
    }

    /** A band of light runs along the hull of `ship`: `kind` 'mend' (stern to bow), 'coat' (bow to stern) or 'uncoat' (stern to bow). */
    sweep(ship, kind) {
        const coating = kind !== 'mend';
        const look = coating ? LOOK.coating : LOOK.mend;
        const slot = this.sweeps[this.sweepCursor];
        this.sweepCursor = (this.sweepCursor + 1) % MAX_SWEEPS;
        const forwards = kind === 'coat';
        Object.assign(slot, { ship, life: look.seconds, seconds: look.seconds, from: forwards ? -1.15 : 1.15, to: forwards ? 1.15 : -1.15 });
        slot.extent.fromArray(hullExtent(ship));
        slot.uniforms.tint.value.set(look.color);
        slot.uniforms.scales.value = coating ? 1 : 0;
        slot.uniforms.trail.value = forwards ? -1 : 1;
    }

    /** A beacon probe leaves `ship`. */
    beacon(ship) {
        if (this.probes.length >= 3) return;
        const glint = this.takeGlint();
        if (!glint) return;
        const { color, seconds, distance } = LOOK.beacon;
        glint.uniforms.tint.value.set(color);
        const direction = forwardOf(ship.quaternion, new THREE.Vector3()).multiplyScalar(0.55).add(upOf(ship.quaternion, scratchUp).multiplyScalar(0.83)).normalize();
        const origin = ship.position.clone().addScaledVector(direction, ship.boundingRadius * 0.6);
        const size = Math.max(6, ship.boundingRadius * 0.5);
        const wake = this.startWake(origin, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction), {
            color, length: distance, width: size * 0.16, seconds: seconds + 0.5, grows: seconds, peak: 0.8,
        });
        this.probes.push({ glint, wake, origin, direction, age: 0, seconds, distance, size });
        this.emitSparks(origin, { count: 14, speed: size * 2.5, life: 0.5, size: size * 0.12, colors: [glint.uniforms.tint.value] });
    }

    /**
     * A ship has leapt into warp: a wake along the way it went and a flare where it was.
     * @param {{ position: THREE.Vector3, quaternion: THREE.Quaternion, size: number, boosted: boolean }} leap
     */
    leap({ position, quaternion, size, boosted }) {
        const color = boosted ? LOOK.jump.boosted : LOOK.jump.color;
        const facing = new THREE.Quaternion().copy(quaternion).multiply(HALF_TURN);
        this.startWake(position, facing, { color, length: LOOK.jump.wake, width: Math.max(4, size * 0.3), seconds: LOOK.jump.wakeSeconds, grows: LOOK.jump.leap, peak: 1.2 });
        const height = Math.min(900, Math.max(40, size * 6));
        this.flare(position, color, { height, seconds: 0.55, peak: boosted ? 2.2 : 1.6, aspect: 5 });
        if (boosted) this.flare(position, LOOK.jump.color, { height: height * 0.5, seconds: 0.9, peak: 1.2, aspect: 9 });
        this.emitSparks(position, {
            count: boosted ? 44 : 26, speed: Math.max(60, size * 5), life: 0.7, size: Math.max(1.5, size * 0.07), colors: [new THREE.Color(color)],
            direction: forwardOf(quaternion, new THREE.Vector3()), spread: 0.5,
        });
    }

    /** A glint that flares up at a point and dies away. */
    flare(position, color, { height, seconds, peak, aspect = 4 }) {
        const glint = this.takeGlint();
        if (!glint) return;
        glint.held = false;
        Object.assign(glint, { life: seconds, seconds, height, peak, grow: 0.6 });
        glint.uniforms.tint.value.set(color);
        glint.uniforms.aspect.value = aspect;
        glint.mesh.position.copy(position);
    }

    takeGlint() {
        const glint = this.glints.find((each) => !each.held && each.life <= 0);
        if (glint) glint.held = true;
        return glint ?? null;
    }

    startWake(position, facing, { color, length, width, seconds, grows, peak }) {
        const wake = this.wakes[this.wakeCursor];
        this.wakeCursor = (this.wakeCursor + 1) % MAX_WAKES;
        Object.assign(wake, { life: seconds, seconds, grows, length, width, peak });
        wake.uniforms.tint.value.set(color);
        wake.mesh.position.copy(position);
        wake.mesh.quaternion.copy(facing);
        return wake;
    }

    emitSparks(position, burst) {
        this.sparks.emit(position, burst);
        this.sparksLeft = Math.max(this.sparksLeft, burst.life * 1.3);
    }

    /** Everything gone at once (the scene jumped somewhere else). */
    clear() {
        for (const list of [this.guards, this.jumps, this.gravity]) {
            for (const slot of list) {
                Object.assign(slot, { ship: null, on: false, power: 0, charge: 0 });
                slot.mesh.visible = false;
                if (slot.streaks) slot.streaks.visible = false;
                if (slot.glint) {
                    slot.glint.held = false;
                    slot.glint = null;
                }
            }
        }
        for (const slot of [...this.sweeps, ...this.bursts, ...this.wakes]) {
            slot.life = 0;
            slot.ship = null;
            slot.mesh.visible = false;
        }
        for (const glint of this.glints) {
            glint.held = false;
            glint.life = 0;
            glint.mesh.visible = false;
        }
        this.probes = [];
        this.sparks.clear();
        this.sparksLeft = 0;
        this.points.visible = false;
    }

    // ---- Every frame ---------------------------------------------------------------------------

    /**
     * @param {number} dt seconds of effects time
     * @param {import('../../core/World.js').World} world
     * @param {{ position: THREE.Vector3, quaternion: THREE.Quaternion, pixelHeight: number, fov: number }} view the eye this frame (scene/viewPose.js)
     * @param {object} [looks]
     * @param {(ship: object) => boolean} [looks.hidden] a ship this device's pilot is not to see (a hostile one under a coating): nothing is drawn round it
     * @param {(ship: object) => boolean} [looks.inside] the ship this device looks out of: its shells are drawn larger and dimmer, from within
     */
    update(dt, world, view, { hidden = () => false, inside = () => false } = {}) {
        if (dt <= 0) return;
        this.time += dt;
        const { time } = this;

        // Who has what on, this frame.
        for (const ship of world.ships) {
            if (!ship.isPlayer || !ship.alive || ship.arriving || hidden(ship)) continue;
            if (ship.lastStand) this.hold(this.guards, ship);
            if (ship.jumping) this.hold(this.jumps, ship);
            if (ship.tideShell) this.hold(this.gravity, ship);
        }

        for (const guard of this.guards) {
            if (!guard.ship) continue;
            const { ship } = guard;
            const wanted = ship.alive && ship.lastStand && !hidden(ship);
            if (guard.on && !wanted) this.dropGuard(guard);
            guard.on = wanted;
            guard.age += dt;
            guard.power = approach(guard.power, wanted ? 1 : 0, dt / (wanted ? 0.18 : LOOK.guard.fade));
            if (!this.keep(guard, guard.power)) continue;
            const within = inside(ship);
            if (ship.alive) wrap(guard.mesh, ship, guard.extent, LOOK.guard.standoff * (within ? INSIDE_SCALE : 1));
            const u = guard.uniforms;
            u.time.value = time;
            // It comes on brighter than it stays.
            u.power.value = guard.power * (1 + 1.6 * Math.exp(-guard.age * 5)) * (within ? 0.2 : 1);
            u.back.value = within ? 1 : 0.35;
            u.cells.value = within ? 26 : 9;
            u.line.value = within ? 0.045 : 0.085;
            u.fill.value = within ? 0.06 : 1;
            u.warn.value = wanted ? guardWarning(guard.age, this.guardSeconds) : 0;
        }

        for (const burst of this.bursts) {
            if (burst.life <= 0) continue;
            burst.life -= dt;
            burst.mesh.visible = burst.life > 0 && Boolean(burst.ship);
            if (!burst.mesh.visible) {
                burst.ship = null;
                continue;
            }
            const progress = 1 - burst.life / LOOK.guard.burstSeconds;
            if (burst.ship.alive) burst.mesh.position.copy(burst.ship.position);
            burst.mesh.quaternion.copy(burst.ship.quaternion);
            burst.mesh.scale.copy(burst.extent).multiplyScalar(LOOK.guard.standoff * (1 + (LOOK.guard.burst - 1) * (1 - (1 - progress) ** 2.4)));
            burst.uniforms.time.value = time;
            burst.uniforms.power.value = 2.2 * (1 - progress) ** 1.6;
        }

        for (const jump of this.jumps) {
            if (!jump.ship) continue;
            const { ship } = jump;
            const wanted = ship.alive && ship.jumping && !hidden(ship);
            jump.on = wanted;
            jump.age = wanted ? jump.age + dt : jump.age;
            // (Gone in the leap, or shot down while it spooled: the light does not linger.)
            jump.charge = wanted ? jumpCharge(jump.age) : approach(jump.charge, 0, dt / 0.15);
            const shown = this.keep(jump, jump.charge);
            jump.streaks.visible = shown;
            if (!shown) {
                if (jump.glint) {
                    jump.glint.held = false;
                    jump.glint.mesh.visible = false;
                    jump.glint = null;
                }
                continue;
            }
            const within = inside(ship);
            jump.tint.set(ship.jumpBoosted ? LOOK.jump.boosted : LOOK.jump.color);
            if (ship.alive) {
                wrap(jump.mesh, ship, jump.extent, within ? INSIDE_SCALE : 1);
                jump.mesh.scale.z *= 1.25;
                jump.streaks.position.copy(ship.position);
                jump.streaks.quaternion.copy(ship.quaternion);
            }
            const u = jump.uniforms;
            u.time.value = time;
            // (The pilot's own ship, seen from the chase camera close behind it: fainter, so that the hull is still seen through it.)
            u.charge.value = jump.charge * (within ? 0.3 : ship === world.player ? 0.6 : 1);
            u.back.value = within ? 1 : 0.4;
            jump.streakUniforms.time.value = time;
            jump.streakUniforms.charge.value = jump.charge;
            jump.streakUniforms.reach.value = ship.boundingRadius * LOOK.jump.reach;
            // The glint off the nose - not from the seat behind it, where it would be all there was to see.
            jump.glint ??= within ? null : this.takeGlint();
            if (jump.glint) {
                const glint = jump.glint;
                glint.mesh.visible = !within;
                glint.uniforms.tint.value.copy(jump.tint);
                glint.uniforms.aspect.value = 4.5;
                glint.uniforms.strength.value = jump.charge * jump.charge * 1.5 * (0.9 + 0.1 * Math.sin(time * 37));
                glint.mesh.position.copy(ship.position).addScaledVector(forwardOf(ship.quaternion, scratchForward), jump.extent.z * 1.1);
                glint.mesh.quaternion.copy(view.quaternion);
                const height = ship.boundingRadius * (0.5 + 2.2 * jump.charge);
                glint.mesh.scale.set(height * 4.5, height, 1);
            }
        }

        for (const shell of this.gravity) {
            if (!shell.ship) continue;
            const { ship } = shell;
            const wanted = ship.alive && ship.tideShell && !hidden(ship);
            shell.on = wanted;
            shell.power = approach(shell.power, wanted ? 1 : 0, dt / LOOK.gravity.fade);
            if (!this.keep(shell, shell.power)) continue;
            const within = inside(ship);
            if (ship.alive) wrap(shell.mesh, ship, shell.extent, LOOK.gravity.standoff * (within ? INSIDE_SCALE : 1));
            const u = shell.uniforms;
            u.time.value = time;
            u.power.value = shell.power * (within ? 0.2 : 0.5);
            u.back.value = within ? 1 : 0.4;
            // The line to the hole, in the shell's own (stretched) axes; with no hole in the sky, the ship's own nose.
            const towards = world.singularity?.size > 0 ? scratchLocal.copy(world.singularity.direction) : forwardOf(ship.quaternion, scratchLocal);
            u.axis.value.copy(towards).applyQuaternion(scratchInverse.copy(shell.mesh.quaternion).invert()).normalize();
        }

        for (const slot of this.sweeps) {
            if (slot.life <= 0) continue;
            slot.life -= dt;
            const within = slot.ship ? inside(slot.ship) : false;
            slot.mesh.visible = slot.life > 0 && Boolean(slot.ship?.alive) && !within && !hidden(slot.ship);
            if (!slot.mesh.visible) {
                if (slot.life <= 0) slot.ship = null;
                continue;
            }
            const progress = 1 - slot.life / slot.seconds;
            wrap(slot.mesh, slot.ship, slot.extent, 1);
            slot.uniforms.time.value = time;
            slot.uniforms.sweep.value = slot.from + (slot.to - slot.from) * smooth(progress);
            slot.uniforms.strength.value = Math.min(1, progress * 8) * Math.min(1, (1 - progress) * 4) * 0.62;
        }

        for (const glint of this.glints) {
            if (glint.life <= 0) continue;
            glint.life -= dt;
            glint.mesh.visible = glint.life > 0;
            if (!glint.mesh.visible) {
                glint.held = false;
                continue;
            }
            const progress = 1 - glint.life / glint.seconds;
            const height = glint.height * (1 + glint.grow * progress);
            glint.mesh.quaternion.copy(view.quaternion);
            glint.mesh.scale.set(height * glint.uniforms.aspect.value, height, 1);
            glint.uniforms.strength.value = glint.peak * Math.min(1, progress * 10) * (1 - progress) ** 1.8;
        }

        for (const wake of this.wakes) {
            if (wake.life <= 0) continue;
            wake.life -= dt;
            wake.mesh.visible = wake.life > 0;
            if (!wake.mesh.visible) continue;
            const age = wake.seconds - wake.life;
            const reached = clamp01(age / wake.grows) ** 3;
            wake.mesh.scale.set(wake.width, wake.width, Math.max(1, wake.length * reached));
            wake.uniforms.time.value = time;
            wake.uniforms.strength.value = wake.peak * Math.min(1, age * 12) * (wake.life / wake.seconds) ** 1.5;
        }

        if (this.probes.length > 0) this.flyProbes(dt, view);

        if (this.sparksLeft > 0) {
            this.sparksLeft -= dt;
            this.sparks.setPixelScale(view.pixelHeight, view.fov);
            this.sparks.update(dt);
            this.points.visible = this.sparksLeft > 0;
        }
    }

    /** Gives `ship` a shell of a kind, if it has none and one is free. */
    hold(list, ship) {
        if (list.some((slot) => slot.ship === ship)) return;
        const slot = list.find((each) => !each.ship);
        if (!slot) return;
        Object.assign(slot, { ship, on: true, power: 0, age: 0, charge: 0 });
        slot.extent.fromArray(shieldExtent(ship));
        if (list === this.guards) {
            for (const each of slot.uniforms.hits.value) each.w = -1000;
            // It comes on with a burst that runs out from the hull.
            const burst = this.bursts[this.burstCursor];
            this.burstCursor = (this.burstCursor + 1) % MAX_BURSTS;
            Object.assign(burst, { ship, life: LOOK.guard.burstSeconds });
            burst.extent.copy(slot.extent);
            this.emitSparks(ship.position, { count: 26, speed: ship.boundingRadius * 4, life: 0.6, size: Math.max(1.2, ship.boundingRadius * 0.09), colors: this.guardSparks });
        }
    }

    /** Draws a shell while `level` is above nothing, and frees it for the next ship once it has faded out. */
    keep(slot, level) {
        const shown = level > 0.004;
        slot.mesh.visible = shown;
        if (!shown && !slot.on) slot.ship = null;
        return shown;
    }

    /** An emergency shield has gone out (its time is up, or the ship is gone): its plates scatter. */
    dropGuard(guard) {
        const { ship } = guard;
        this.emitSparks(guard.mesh.position, { count: 46, speed: ship.boundingRadius * 3.2, life: 0.9, size: Math.max(1.4, ship.boundingRadius * 0.1), colors: this.guardSparks });
    }

    flyProbes(dt, view) {
        for (const probe of this.probes) {
            probe.age += dt;
            const progress = clamp01(probe.age / probe.seconds);
            const { glint } = probe;
            const gone = progress >= 1;
            glint.mesh.visible = !gone;
            if (gone) {
                // Gone in a glint, like anything that jumps.
                glint.held = false;
                this.flare(glint.mesh.position, LOOK.beacon.color, { height: probe.size * 5, seconds: 0.4, peak: 1.6, aspect: 5 });
                continue;
            }
            glint.mesh.position.copy(probe.origin).addScaledVector(probe.direction, probe.distance * progress ** 3);
            glint.mesh.quaternion.copy(view.quaternion);
            const height = probe.size * (1.6 + 0.5 * Math.sin(this.time * 31));
            glint.mesh.scale.set(height * 3, height, 1);
            glint.uniforms.aspect.value = 3;
            glint.uniforms.strength.value = 1.3;
        }
        this.probes = this.probes.filter((probe) => probe.age < probe.seconds);
    }

    dispose() {
        this.sphere.dispose();
        this.quad.dispose();
        this.tube.dispose();
        this.streakGeometry.dispose();
        this.group.traverse((object) => object.material?.dispose());
        this.sparks.dispose();
    }
}

/** The streaks' rays: `STREAKS` lines of two ends each, every one with a direction and a phase of its own (the same every time). */
function buildStreaks() {
    const geometry = new THREE.BufferGeometry();
    const rays = new Float32Array(STREAKS * 2 * 4);
    const tips = new Float32Array(STREAKS * 2);
    let seed = 20261204;
    const random = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    for (let i = 0; i < STREAKS; i++) {
        const z = random() * 2 - 1;
        const angle = random() * Math.PI * 2;
        const r = Math.sqrt(1 - z * z);
        const phase = random();
        for (let end = 0; end < 2; end++) {
            rays.set([r * Math.cos(angle), r * Math.sin(angle), z, phase], (i * 2 + end) * 4);
            tips[i * 2 + end] = end;
        }
    }
    geometry.setAttribute('ray', new THREE.BufferAttribute(rays, 4));
    geometry.setAttribute('tip', new THREE.BufferAttribute(tips, 1));
    // (three wants a `position` to know how many vertices there are; the shader places them by `ray`.)
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(STREAKS * 2 * 3), 3));
    return geometry;
}

/** How far out of place a hull that has leapt is drawn, in metres along its nose, `seconds` after it went (ShipsLayer). */
export function leapDistance(seconds) {
    return leapProgress(seconds) * WARP_IN_DISTANCE;
}
