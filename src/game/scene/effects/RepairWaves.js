import * as THREE from 'three';
import { ParticleSystem } from './ParticleSystem.js';

/**
 * The repair wave (the 'repair' ability, config/abilities.js): green shock waves going out
 * from the ship that sends them.
 *
 * A wave is a shell - a sphere that grows from the hull out to where the wave reaches, then
 * is gone. Seen from outside it is a bubble with a bright edge; the pilot who sent it is
 * inside it from the first instant, where a shell that only grows would not seem to move at
 * all. So its skin carries a honeycomb (the nanites' lattice) whose cells keep their size in
 * metres: as the shell grows they look smaller and smaller, drawing in towards the point
 * dead ahead of the ship - the wave is seen going away. A burst of motes flies out with it.
 *
 *   burst  - the first wave, the moment the button is pressed: bright, with many motes
 *   pulse  - the fainter ones that follow, one for every round of repairs
 *   mend   - a small quick shell round a ship the first wave has just mended
 *
 * A shell stays with its ship as it grows (the repairs are worked out from where the ship
 * is, not from where it was). Everything is pooled: a fixed set of meshes and materials made
 * once, nothing allocated or compiled when the button is pressed.
 */

export const MAX_SHELLS = 14;
const MAX_MOTES = 260;

/** The green of the wave, and the paler green of its motes. */
const WAVE_COLOR = new THREE.Color('#3dff8e');
const MOTE_COLORS = Object.freeze([new THREE.Color('#7dffb0'), new THREE.Color('#3dff8e'), new THREE.Color('#d6ffe6')]);

/**
 * How each kind of wave looks: `seconds` it takes to reach its full size, how bright it is
 * (`strength`, 1 = the first wave), and how many motes fly out with it at what share of the
 * wave's own speed.
 */
const LOOKS = Object.freeze({
    burst: { seconds: 1.3, strength: 1, motes: 70, moteSpeed: 0.9 },
    pulse: { seconds: 1.1, strength: 0.5, motes: 22, moteSpeed: 0.8 },
    mend: { seconds: 0.55, strength: 0.75, motes: 0, moteSpeed: 0 },
});
/** A mended ship's shell is this many times the size of its hull. */
const MEND_SCALE = 1.7;
/** How wide one cell of a wave's honeycomb is (metres), and how many there are across one radian of a mended ship's shell at its full size. */
const WAVE_CELL_METRES = 80;
const MEND_CELLS = 7;
/** Cells across one radian of a shell, whatever its size: fewer would be a few giant hexagons, more a shimmer too fine to see. */
const CELL_LIMITS = Object.freeze([2.5, 40]);

const VERTEX_SHADER = /* glsl */ `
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

/**
 * The shell's skin: a faint wash, the honeycomb's lines, and an edge that glows where the
 * skin is seen side-on (from outside: the rim of the bubble). pow() is only ever given a
 * clamped base, and an invalid colour never reaches the bloom pass (see ShieldShell.js).
 */
const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float strength;
    uniform float cells;
    varying vec3 vDirection;
    varying float vRim;

    // Distance to the nearest edge of a hexagonal grid (0 on an edge).
    float hexEdge( vec2 p ) {
        const vec2 s = vec2( 1.0, 1.7320508 );
        vec4 centres = floor( vec4( p, p - vec2( 0.5, 1.0 ) ) / s.xyxy ) + 0.5;
        vec4 offsets = vec4( p - centres.xy * s, p - ( centres.zw + 0.5 ) * s );
        vec2 cell = abs( dot( offsets.xy, offsets.xy ) < dot( offsets.zw, offsets.zw ) ? offsets.xy : offsets.zw );
        return 0.5 - max( dot( cell, s * 0.5 ), cell.x );
    }

    void main() {
        #include <logdepthbuf_fragment>
        if ( strength < 0.002 ) discard;
        vec3 direction = normalize( vDirection );
        // Measured from dead ahead of the ship (-z): that is where the cells draw in to as the shell grows.
        vec2 grid = vec2( atan( direction.x, -direction.z ), asin( clamp( direction.y, -1.0, 1.0 ) ) ) * cells;
        float lattice = 1.0 - smoothstep( 0.0, 0.06, hexEdge( grid ) );
        float rim = pow( clamp( vRim, 0.0, 1.0 ), 3.0 );
        // The inner face fills the whole view of whoever is inside the wave: it is drawn dimmer.
        float face = gl_FrontFacing ? 1.0 : 0.7;
        float glow = ( 0.05 + 0.2 * lattice ) * face + 1.5 * rim;
        gl_FragColor = vec4( tint * glow * strength, 1.0 );
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

/** How far a shell has grown, 0..1, at `progress` 0..1 of its time: fast off the hull, easing as it reaches its edge. */
export function waveGrowth(progress) {
    const t = Math.min(1, Math.max(0, progress));
    return 1 - (1 - t) ** 2.2;
}

/** How bright a shell is, 0..1, at `progress` 0..1 of its time: at once, then fading to nothing as it reaches its edge. */
export function waveFade(progress) {
    const t = Math.min(1, Math.max(0, progress));
    return Math.min(1, t * 12) * (1 - t) ** 1.15;
}

export class RepairWaves {
    constructor() {
        this.group = new THREE.Group();
        this.geometry = new THREE.SphereGeometry(1, 48, 24);
        this.shells = Array.from({ length: MAX_SHELLS }, () => {
            const material = new THREE.ShaderMaterial({
                vertexShader: VERTEX_SHADER,
                fragmentShader: FRAGMENT_SHADER,
                uniforms: { tint: { value: WAVE_COLOR }, strength: { value: 0 }, cells: { value: 1 } },
                transparent: true,
                depthWrite: false,
                toneMapped: false,
                blending: THREE.AdditiveBlending,
                // Both faces: the pilot who sent the wave sees it from inside.
                side: THREE.DoubleSide,
            });
            const mesh = new THREE.Mesh(this.geometry, material);
            mesh.visible = false;
            mesh.frustumCulled = false;
            mesh.renderOrder = 2;
            this.group.add(mesh);
            return { mesh, material, ship: null, life: 0, look: LOOKS.pulse, from: 0, to: 1, cellMetres: 1 };
        });
        this.cursor = 0;
        this.motes = new ParticleSystem(MAX_MOTES, { drag: 0.5 });
        this.points = new THREE.Points(this.motes.geometry, this.motes.material);
        this.points.frustumCulled = false;
        this.points.visible = false;
        this.group.add(this.points);
        /** Seconds until the last mote is gone (the points are not drawn at all after that). */
        this.motesLeft = 0;
    }

    /** Takes the next shell from the pool (the oldest, when all are in use) and sets it going. */
    start(ship, look, from, to, cellMetres) {
        const shell = this.shells[this.cursor];
        this.cursor = (this.cursor + 1) % MAX_SHELLS;
        Object.assign(shell, { ship, look, from, to, cellMetres, life: look.seconds });
        shell.mesh.position.copy(ship.position);
        shell.mesh.quaternion.copy(ship.quaternion);
        if (look.motes > 0) {
            const size = THREE.MathUtils.clamp(to * 0.003, 2, 6);
            this.motes.emit(ship.position, { count: look.motes, speed: (to / look.seconds) * look.moteSpeed, life: look.seconds * 1.1, size, colors: MOTE_COLORS });
            this.motesLeft = Math.max(this.motesLeft, look.seconds * 2);
        }
    }

    /**
     * A wave leaves `ship` and grows out to `radius` metres: the first one (`first`) or one of
     * the fainter ones that follow it.
     */
    wave(ship, radius, first) {
        this.start(ship, first ? LOOKS.burst : LOOKS.pulse, ship.boundingRadius, radius, WAVE_CELL_METRES);
    }

    /** `ship` has just been mended by a first wave: a small shell flickers round it. */
    mend(ship) {
        const size = ship.boundingRadius * MEND_SCALE;
        this.start(ship, LOOKS.mend, size * 0.6, size, size / MEND_CELLS);
    }

    /** Every wave gone at once (the scene jumped somewhere else). */
    clear() {
        for (const shell of this.shells) {
            shell.life = 0;
            shell.ship = null;
            shell.mesh.visible = false;
        }
        this.motes.clear();
        this.motesLeft = 0;
        this.points.visible = false;
    }

    /**
     * @param {number} dt seconds of effects time
     * @param {{ pixelHeight: number, fov: number }} view the eye this frame (scene/viewPose.js)
     */
    update(dt, view) {
        if (dt <= 0) return;
        for (const shell of this.shells) {
            if (shell.life <= 0) continue;
            shell.life -= dt;
            shell.mesh.visible = shell.life > 0;
            if (!shell.mesh.visible) {
                shell.ship = null;
                continue;
            }
            const progress = 1 - shell.life / shell.look.seconds;
            // With its ship while that is there; where it was once the ship is gone.
            if (shell.ship.alive) shell.mesh.position.copy(shell.ship.position);
            const size = shell.from + (shell.to - shell.from) * waveGrowth(progress);
            shell.mesh.scale.setScalar(size);
            shell.material.uniforms.cells.value = THREE.MathUtils.clamp(size / shell.cellMetres, ...CELL_LIMITS);
            shell.material.uniforms.strength.value = shell.look.strength * waveFade(progress);
        }
        if (this.motesLeft > 0) {
            this.motesLeft -= dt;
            this.motes.setPixelScale(view.pixelHeight, view.fov);
            this.motes.update(dt);
            this.points.visible = this.motesLeft > 0;
        }
    }

    dispose() {
        this.geometry.dispose();
        for (const shell of this.shells) shell.material.dispose();
        this.motes.dispose();
    }
}
