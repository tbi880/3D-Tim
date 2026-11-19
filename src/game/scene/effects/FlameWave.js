import * as THREE from 'three';

/**
 * The wave of fire that runs out from a great explosion (a capital ship's end, a reactor, a
 * breach warhead): not a drawn circle but a ring of flame - its front edge uneven like a
 * wave's, hottest there, with fire trailing behind it in tongues, lighter and darker from
 * place to place, boiling as it goes - that widens and thins as it spreads, and burns out.
 *
 * It lies in one plane (the dying ship's own, or one tilted to the eye), so it is seen as a
 * wave spreading through space and not as a mark on the screen. One flat ring of triangles
 * and one small shader; ExplosionsLayer keeps a few and uses them in turn.
 */

/** The ring of triangles reaches from this share of the wave's reach to all of it: the fire never trails further in. */
const INNER = 0.4;
/** How bright the fire is drawn (the bloom takes it from there). */
const GLOW = 1.7;
/** The wave is turned at least this far towards whoever looks at it (sine of the angle): edge-on it would be a line. */
const LEAST_TILT = 0.34;
/** With no ship's plane to lie in, a wave is tipped this far from facing the eye (radians): an oval, not a circle. */
const FREE_TILT = 1.05;

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec2 vPlace;
    void main() {
        vPlace = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform float progress;
    uniform float strength;
    uniform float seed;
    uniform float clock;
    varying vec2 vPlace;

    float hash( vec2 p ) {
        return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
    }
    float noise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
    }
    float fbm( vec2 p ) {
        float sum = 0.0;
        float share = 0.5;
        for ( int i = 0; i < 3; i++ ) {
            sum += share * noise( p );
            p = p * 2.03 + 17.3;
            share *= 0.5;
        }
        return sum / 0.875;
    }

    void main() {
        #include <logdepthbuf_fragment>
        float r = length( vPlace );
        vec2 out_ = vPlace / max( r, 0.0001 );

        // The front of the wave: not a circle - it runs ahead here and lags there, in big swells and small.
        float swell = fbm( out_ * 2.6 + seed ) - 0.5;
        float ripple = fbm( out_ * 8.0 + seed * 1.7 + clock * 0.2 ) - 0.5;
        float crest = 0.9 + 0.16 * swell + 0.05 * ripple;
        float behind = crest - r;

        // Fire trails behind the front, further as the wave spreads (and thins).
        float depth = mix( 0.1, 0.36, progress );
        float through = behind / depth;
        if ( through < -0.08 || through > 1.0 ) discard;

        // Lighter and darker from place to place: big shapes that travel with the wave, small ones that boil.
        float shapes = fbm( vPlace * 6.5 + seed * 3.1 );
        float boil = fbm( vPlace * 15.0 - out_ * clock * 0.55 + seed * 5.3 );
        float fire = shapes * 0.65 + boil * 0.55;

        // Dense at the front, eaten away behind it into tongues.
        float front = smoothstep( -0.08, 0.02, through );
        float tongues = smoothstep( 0.0, 0.35, fire * 1.5 - through ) * smoothstep( 1.0, 0.7, through );
        // (Deep shadows between bright billows: the fire is squared and then some.)
        float body = front * tongues * ( 1.0 - through * 0.5 ) * ( 0.1 + 2.7 * pow( fire, 2.4 ) );
        // The front itself is the hottest of it.
        float edge = front * smoothstep( 0.16, 0.0, through ) * ( 0.5 + 0.7 * boil );

        float heat = ( body + edge ) * strength;
        vec3 ember = vec3( 0.55, 0.04, 0.01 );
        vec3 flame = vec3( 1.0, 0.3, 0.045 );
        vec3 white = vec3( 1.0, 0.84, 0.55 );
        vec3 colour = mix( ember, flame, smoothstep( 0.1, 0.62, heat ) );
        colour = mix( colour, white, smoothstep( 0.8, 1.4, heat ) );
        // Redder the further behind the front: what trails is cooling.
        colour = mix( colour, ember * 1.5, 0.55 * smoothstep( 0.2, 0.95, through ) );
        gl_FragColor = vec4( colour * heat * ${GLOW.toFixed(2)}, 1.0 );
    }
`;

let sharedGeometry = null;
function waveGeometry() {
    sharedGeometry ??= new THREE.RingGeometry(INNER, 1, 96, 1);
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
            uniforms: { progress: { value: 0 }, strength: { value: 0 }, seed: { value: 0 }, clock: { value: 0 } },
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
