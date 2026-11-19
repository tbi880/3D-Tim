import * as THREE from 'three';
import { NOISE_GLSL, noiseTexture } from './noiseTexture.js';

/**
 * The shock wave that runs out from a great explosion (a capital ship's end, a reactor, a
 * breach warhead): not a drawn circle but burning gas driven outwards in one plane.
 *
 * Three things are in it, as in the shock waves of the films and games this is measured
 * against. Its front: a hair-thin line of light, white-hot, beaded and uneven like a wave's
 * crest. Right behind the front a sheet of plasma, streaked along the way it is flung. And
 * trailing that, flames: thin curling filaments, not blobs - orange near the front, a dull red
 * where they cool, with dark between them. It widens and thins as it spreads, and burns out.
 *
 * It lies in one plane (the dying ship's own, or one tilted to the eye), so it is seen as a
 * wave spreading through space and not as a mark on the screen; and it is drawn as three
 * sheets a few degrees apart, each with its own fire, so that from the side it has thickness
 * and its fires slide over one another as the eye moves. One mesh, one draw call, one small
 * shader; ExplosionsLayer keeps a few and uses them in turn.
 */

/** The ring of triangles reaches from this share of the wave's reach to all of it: the fire never trails further in. */
const INNER = 0.4;
/** How bright the fire is drawn (the bloom takes it from there). */
const GLOW = 1.5;
/** The sheets it is drawn as: each tipped this far (radians) about its own line through the middle, and this much smaller or bigger. */
const SHEETS = Object.freeze([[0, 0, 1], [0.055, 0.7, 0.975], [-0.05, 2.6, 1.03]]);
/** The wave is turned at least this far towards whoever looks at it (sine of the angle): edge-on it would be a line. */
const LEAST_TILT = 0.34;
/** With no ship's plane to lie in, a wave is tipped this far from facing the eye (radians): an oval, not a circle. */
const FREE_TILT = 1.05;

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec3 sheet;   // where on the flat ring this corner is (x, y), and which sheet it belongs to
    varying vec2 vPlace;
    varying float vSheet;
    void main() {
        vPlace = sheet.xy;
        vSheet = sheet.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    ${NOISE_GLSL}
    uniform float progress;
    uniform float strength;
    uniform float seed;
    uniform float clock;
    varying vec2 vPlace;
    varying float vSheet;

    void main() {
        #include <logdepthbuf_fragment>
        float r = length( vPlace );
        vec2 way = vPlace / max( r, 0.0001 );
        float own = seed + vSheet * 7.3;

        // The front of the wave: not a circle - it runs ahead here and lags there, in big swells and small.
        float swell = fbm3( way * 2.4 + own ) - 0.5;
        float ripple = noise( way * 9.0 + own * 1.7 + clock * 0.25 ) - 0.5;
        float crest = 0.9 + 0.13 * swell + 0.035 * ripple;
        float behind = crest - r;

        // How far behind the front anything burns: further as the wave spreads (and thins).
        float depth = mix( 0.09, 0.34, progress );
        float through = behind / depth;
        if ( through < -0.25 || through > 1.0 ) discard;

        // 1. The front: a hair of white light, beaded along its length.
        float hair = mix( 0.004, 0.011, progress );
        float beads = 0.3 + 1.4 * fbm3( way * 17.0 + own * 2.1 - clock * 0.6 );
        // Not all the way round alike: bright along some stretches of it, nearly dark along others. And only
        // the middle sheet carries the line at its full strength; and it cools as the wave spreads.
        float stretches = 0.12 + 1.15 * smoothstep( 0.28, 0.7, fbm3( way * 3.1 + own * 4.0 ) );
        float line = stretches * beads * ( vSheet < 0.5 ? 1.0 : 0.3 ) * mix( 1.0, 0.4, progress );
        float front = exp( -behind * behind / ( hair * hair ) ) * line;
        // ...with a soft glow ahead of it and behind.
        front += exp( -abs( behind ) / ( hair * 5.0 ) ) * 0.2 * line;

        // 2. The sheet behind it: plasma streaked along the way it is flung (fine across, long along).
        float streaks = noise( way * 31.0 + own * 3.0 ) * noise( way * 73.0 - own );
        streaks = streaks * streaks * 6.0;
        // (Long streaks here, short there, and thin patches between: nothing combed.)
        float reachOf = 0.45 + 1.0 * noise( way * 7.0 + own * 5.0 );
        float thick = 0.25 + 1.3 * fbm3( way * 4.6 - own * 2.0 );
        float sheetFire = smoothstep( -0.02, 0.03, through ) * pow( max( 0.0, 1.0 - through / reachOf ), 2.4 ) * ( 0.08 + streaks ) * thick;

        // 3. Flames trailing: curling filaments, carried with the wave and rolling as they go.
        vec2 q = vPlace * 6.5 + own * 3.1;
        q += ( vec2( fbm3( q * 0.55 + clock * 0.22 ), fbm3( q * 0.55 + 4.0 - clock * 0.18 ) ) - 0.5 ) * 2.1;
        float filaments = 1.0 - abs( 2.0 * fbm3( q ) - 1.0 );
        filaments = pow( filaments, 4.0 );
        float patches = smoothstep( 0.3, 0.7, fbm3( vPlace * 3.3 - own ) );
        float flames = filaments * ( 0.25 + 1.2 * patches ) * smoothstep( 0.0, 0.12, through ) * pow( max( 0.0, 1.0 - through ), 1.25 );

        // What colour: by how hot. The front is white with a breath of blue, the sheet yellow to orange,
        // the flames orange near the front and a dull red where they trail.
        float heat = front * 1.25 + sheetFire * 0.75 + flames * ( 0.85 - 0.5 * through );
        vec3 colour = vec3( 0.52, 0.03, 0.005 ) * smoothstep( 0.0, 0.12, heat );
        colour = mix( colour, vec3( 1.0, 0.24, 0.03 ), smoothstep( 0.08, 0.36, heat ) );
        colour = mix( colour, vec3( 1.0, 0.6, 0.16 ), smoothstep( 0.34, 0.72, heat ) );
        colour = mix( colour, vec3( 1.0, 0.92, 0.72 ), smoothstep( 0.7, 1.05, heat ) );
        colour = mix( colour, vec3( 0.84, 0.92, 1.0 ), smoothstep( 1.1, 1.6, heat ) );

        float light = front * 2.2 + sheetFire * 1.25 + flames * 1.2;
        gl_FragColor = vec4( colour * light * strength * ${GLOW.toFixed(2)}, 1.0 );
    }
`;

let sharedGeometry = null;
/** The three sheets as one piece: every corner knows where on the flat ring it is and whose sheet it is on. */
function waveGeometry() {
    if (sharedGeometry) return sharedGeometry;
    const ring = new THREE.RingGeometry(INNER, 1, 96, 2);
    const flat = ring.attributes.position;
    const corners = flat.count;
    const position = new Float32Array(corners * 3 * SHEETS.length);
    const sheet = new Float32Array(corners * 3 * SHEETS.length);
    const index = [];
    const corner = new THREE.Vector3();
    const axis = new THREE.Vector3();
    SHEETS.forEach(([tip, about, scale], layer) => {
        axis.set(Math.cos(about), Math.sin(about), 0);
        for (let i = 0; i < corners; i++) {
            corner.fromBufferAttribute(flat, i);
            sheet.set([corner.x, corner.y, layer], (layer * corners + i) * 3);
            corner.multiplyScalar(scale).applyAxisAngle(axis, tip);
            corner.toArray(position, (layer * corners + i) * 3);
        }
        for (let i = 0; i < ring.index.count; i++) index.push(ring.index.getX(i) + layer * corners);
    });
    ring.dispose();
    sharedGeometry = new THREE.BufferGeometry();
    sharedGeometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    sharedGeometry.setAttribute('sheet', new THREE.BufferAttribute(sheet, 3));
    sharedGeometry.setIndex(index);
    return sharedGeometry;
}

/**
 * How a wave stands `progress` (0..1) of the way through its life: how far it has spread (a
 * share of its reach: fast at first, slowing) and how strongly it burns (up at once, then out).
 * @param {{ reach: number, strength: number }} [out]
 */
export function flameWaveMoment(progress, out = {}) {
    const p = Math.min(1, Math.max(0, progress));
    out.reach = 0.08 + 0.92 * (1 - (1 - p) ** 2.6);
    out.strength = Math.min(1, p / 0.05) * (1 - p) ** 1.25;
    return out;
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const DECK = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
const scratchNormal = new THREE.Vector3();
const scratchAxis = new THREE.Vector3();
const scratchTurn = new THREE.Quaternion();

/**
 * The plane a wave lies in, as the turn that puts the ring (drawn in its own x-y) there.
 * A ship's wave spreads in the plane of its decks (`hull`: how the wreck is turned); one with
 * no ship lies tipped away from the eye. Either way it is never edge-on to `toEye` (unit
 * vector from the wave to whoever looks at it): it is turned towards them as far as it must be.
 * @param {THREE.Quaternion | null} hull
 * @param {THREE.Vector3} toEye
 * @param {THREE.Quaternion} out
 * @param {() => number} [random]
 */
export function wavePlane(hull, toEye, out, random = Math.random) {
    if (hull) {
        out.copy(hull).multiply(DECK);
    } else {
        // Tipped from facing the eye, about a line that lies across the line of sight - any such line.
        scratchAxis.set(random() - 0.5, random() - 0.5, random() - 0.5).cross(toEye);
        if (scratchAxis.lengthSq() < 1e-6) scratchAxis.set(1, 0, 0).cross(toEye);
        if (scratchAxis.lengthSq() < 1e-6) scratchAxis.set(0, 1, 0).cross(toEye);
        out.setFromUnitVectors(Z_AXIS, toEye).premultiply(scratchTurn.setFromAxisAngle(scratchAxis.normalize(), FREE_TILT));
    }
    // How far it is turned to the eye; if hardly, turn it the rest of the way to the least it may be.
    const normal = scratchNormal.copy(Z_AXIS).applyQuaternion(out);
    let facing = normal.dot(toEye);
    if (facing < 0) {
        normal.negate();
        facing = -facing;
    }
    if (facing >= LEAST_TILT) return out;
    scratchAxis.copy(normal).cross(toEye);
    if (scratchAxis.lengthSq() < 1e-8) return out;
    const missing = Math.asin(LEAST_TILT) - Math.asin(Math.min(1, facing));
    return out.premultiply(scratchTurn.setFromAxisAngle(scratchAxis.normalize(), missing));
}

/** One wave of fire: a mesh to put in the scene, started where an explosion is and moved on every frame. */
export class FlameWave {
    constructor() {
        this.material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
            uniforms: { progress: { value: 0 }, strength: { value: 0 }, seed: { value: 0 }, clock: { value: 0 }, noiseMap: { value: noiseTexture() } },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
        });
        this.mesh = new THREE.Mesh(waveGeometry(), this.material);
        this.mesh.visible = false;
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 2;
        this.life = 0;
        this.seconds = 1;
        this.reach = 1;
        this.drift = new THREE.Vector3();
        this.moment = { reach: 0, strength: 0 };
    }

    /** True while it is burning. */
    get burning() {
        return this.life > 0;
    }

    /**
     * @param {THREE.Vector3} position where the explosion is
     * @param {THREE.Quaternion} plane the plane it spreads in (`wavePlane`)
     * @param {number} reach how far out it gets (metres)
     * @param {number} seconds how long it burns
     * @param {THREE.Vector3} [drift] the motion of what blew up: the wave keeps it
     */
    start(position, plane, reach, seconds, drift = null) {
        this.life = seconds;
        this.seconds = seconds;
        this.reach = reach;
        this.mesh.position.copy(position);
        this.mesh.quaternion.copy(plane);
        if (drift) this.drift.copy(drift);
        else this.drift.set(0, 0, 0);
        const { uniforms } = this.material;
        uniforms.seed.value = Math.random() * 100;
        uniforms.clock.value = 0;
        this.show();
    }

    update(dt) {
        if (this.life <= 0) return;
        this.life -= dt;
        if (this.life <= 0) {
            this.stop();
            return;
        }
        this.mesh.position.addScaledVector(this.drift, dt);
        this.material.uniforms.clock.value += dt;
        this.show();
    }

    show() {
        const progress = 1 - this.life / this.seconds;
        const { reach, strength } = flameWaveMoment(progress, this.moment);
        const { uniforms } = this.material;
        uniforms.progress.value = progress;
        uniforms.strength.value = strength;
        this.mesh.scale.setScalar(this.reach * reach);
        this.mesh.visible = true;
    }

    stop() {
        this.life = 0;
        this.mesh.visible = false;
    }

    dispose() {
        this.material.dispose();
    }
}
