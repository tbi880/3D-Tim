import * as THREE from 'three';
import { NOISE_GLSL, noiseTexture } from './noiseTexture.js';

/**
 * Fire and smoke.
 *
 * An explosion is a cluster of "puffs". Each puff is a square that always faces the camera,
 * and the shader paints a boiling ball on it. What makes it read as fire and not as a glowing
 * blob:
 *  - it has a temperature, and the colour is that of something that hot: blue-white for an
 *    instant at the heart, then yellow, orange, a deep red, and out;
 *  - it curls: the noise it is made of is pushed about by more noise, further as it ages, so
 *    billows roll over instead of a pattern sliding by;
 *  - a big ball has finer detail than a small one - a three hundred metre fireball is not a
 *    thirty metre one enlarged;
 *  - as it cools it soots up: dark billows close over the fire and what is still burning shows
 *    through the creases between them;
 *  - the detail wraps round the ball and bunches at its edge, as on something round.
 *
 * All puffs are instances of one quad, drawn in a single call, farthest first (so that smoke in
 * front covers fire behind). Fire is added to the picture and smoke covers it; one blend mode
 * does both (see the material below).
 */

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec3 puffPosition;
    attribute vec4 puffState;   // radius, age (0..1), seed, heat
    attribute vec3 puffTint;
    varying vec2 vCorner;
    varying float vAge;
    varying float vSeed;
    varying float vHeat;
    varying float vRadius;
    varying vec3 vTint;
    void main() {
        vCorner = position.xy * 2.0;
        vAge = puffState.y;
        vSeed = puffState.z;
        vHeat = puffState.w;
        vRadius = puffState.x;
        vTint = puffTint;
        // Spin each puff a little as it ages so the noise does not look screen-aligned.
        float angle = puffState.z * 6.2831 + puffState.y * (puffState.z - 0.5) * 1.6;
        vec2 corner = mat2( cos( angle ), -sin( angle ), sin( angle ), cos( angle ) ) * position.xy;
        vec4 mvPosition = modelViewMatrix * vec4( puffPosition, 1.0 );
        mvPosition.xy += corner * 2.0 * puffState.x;
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    ${NOISE_GLSL}
    varying vec2 vCorner;
    varying float vAge;
    varying float vSeed;
    varying float vHeat;
    varying float vRadius;
    varying vec3 vTint;

    /** The colour of something this hot: 0 is out, 1 white-hot, above that the blue-white of the first instant. */
    vec3 glowOf( float heat ) {
        vec3 colour = vec3( 0.5, 0.025, 0.0 ) * smoothstep( 0.0, 0.22, heat );
        colour = mix( colour, vec3( 1.0, 0.2, 0.015 ), smoothstep( 0.14, 0.46, heat ) );
        colour = mix( colour, vec3( 1.0, 0.56, 0.12 ), smoothstep( 0.42, 0.74, heat ) );
        colour = mix( colour, vec3( 1.0, 0.9, 0.66 ), smoothstep( 0.72, 1.0, heat ) );
        return mix( colour, vec3( 0.82, 0.9, 1.0 ), smoothstep( 1.02, 1.3, heat ) );
    }

    void main() {
        #include <logdepthbuf_fragment>
        float r = length( vCorner );
        if ( r > 1.0 ) discard;
        // A ball seen from in front: its middle is nearest (and looked through deepest), its edge turned away.
        float depth = sqrt( max( 0.0, 1.0 - r * r ) );
        vec2 onBall = vCorner / ( 0.5 + 0.5 * depth );
        // Finer detail on a bigger ball.
        float grain = clamp( 0.85 + vRadius * 0.016, 1.3, 4.6 );
        vec2 p = onBall * grain + vSeed * 53.0;
        // It curls: every point is carried by the swirl round it, further as the ball ages.
        vec2 swirl = vec2( fbm3( p * 0.7 + vec2( 0.0, vAge * 1.4 ) ), fbm3( p * 0.7 + vec2( 5.2, 1.3 - vAge * 1.2 ) ) ) - 0.5;
        p += swirl * ( 0.8 + 1.9 * vAge );
        float billow = fbm( p );
        float crease = fbm( p * 2.6 + 9.0 + vAge * 0.5 );

        // A ball whose edge is eaten away by the billows.
        // (More and more of it as it ages: it does not stay a ball, it comes apart into rags.)
        float eaten = 1.1 + 1.3 * vAge;
        float body = 1.0 - smoothstep( 0.3, 1.0, r + ( billow - 0.5 ) * eaten + vAge * 0.12 );
        // How hot: hottest young, at the heart and in the creases; a short-lived puff of the first instant hotter still.
        // (It cools fast at first - white for an instant only - and then slowly: most of its life it is orange, and red in the creases.)
        float cooling = 1.5 * exp( -vAge * 3.4 ) - 0.06;
        float heat = body * vHeat * clamp( cooling + ( crease - 0.5 ) * ( 0.5 + 1.1 * cooling ) + ( billow - 0.5 ) * 0.55, 0.0, 1.5 ) * ( 0.5 + 0.5 * depth );

        // Soot: the billows darken as they cool and close over the fire; it shows on through the creases.
        float cooled = smoothstep( 0.05, 0.42, vAge );
        float soot = body * cooled * pow( max( 0.0, 1.0 - vAge ), 1.3 ) * smoothstep( 0.34, 0.68, billow + ( crease - 0.5 ) * 0.8 );
        vec3 fire = glowOf( heat ) * mix( vec3( 1.0 ), vTint, 0.85 );
        vec3 emission = fire * ( 0.18 + 4.3 * heat * heat ) * ( 1.0 - 0.8 * soot );

        // The smoke is lit by the fire inside it and a little from one side, so it has form.
        float side = 0.5 + 0.5 * dot( normalize( vec2( -0.55, 0.83 ) ), vCorner );
        vec3 smokeColour = vec3( 0.05, 0.043, 0.04 ) * ( 0.45 + 0.9 * side * billow ) + fire * heat * 0.22;
        float cover = soot * 0.8;
        float fade = 1.0 - smoothstep( 0.6, 1.0, vAge );
        // Premultiplied: the fire is added to what is behind it, the smoke hides it.
        gl_FragColor = vec4( ( emission + smokeColour * cover ) * fade, cover * fade );
        // Last line of defence: never hand an invalid colour to the bloom pass.
        if ( any( isnan( gl_FragColor ) ) ) gl_FragColor = vec4( 0.0 );
    }
`;

const WHITE = new THREE.Color(1, 1, 1);

export class FireballSystem {
    constructor(capacity) {
        this.capacity = capacity;
        this.count = 0;
        // Per-puff simulation state (struct of arrays; live puffs are kept packed at the front).
        this.position = new Float32Array(capacity * 3);
        this.velocity = new Float32Array(capacity * 3);
        this.tint = new Float32Array(capacity * 3);
        this.radius = new Float32Array(capacity);
        this.growth = new Float32Array(capacity);
        this.age = new Float32Array(capacity);
        this.life = new Float32Array(capacity);
        this.seed = new Float32Array(capacity);
        this.heat = new Float32Array(capacity);

        const quad = new THREE.PlaneGeometry(1, 1);
        this.geometry = new THREE.InstancedBufferGeometry();
        this.geometry.index = quad.index;
        this.geometry.setAttribute('position', quad.attributes.position);
        // What is drawn: the live puffs again, farthest from the eye first (`update`).
        this.attributes = {
            puffPosition: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
            puffState: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4),
            puffTint: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
        };
        this.state = new Float32Array(capacity * 4);
        this.order = new Uint16Array(capacity);
        this.distance = new Float32Array(capacity);
        for (const [name, attribute] of Object.entries(this.attributes)) {
            attribute.setUsage(THREE.DynamicDrawUsage);
            this.geometry.setAttribute(name, attribute);
        }
        this.geometry.instanceCount = 0;

        this.material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
            uniforms: { noiseMap: { value: noiseTexture() } },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.CustomBlending,
            blendEquation: THREE.AddEquation,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
        });
    }

    /**
     * Adds one puff. `radius` is its starting size and `growth` how many times bigger it is
     * when it dies; `heat` below 1 gives a duller, smokier puff.
     */
    spawn(position, velocity, { radius, growth = 2, life, heat = 1, tint = WHITE }) {
        // When full, the oldest puff (the faintest smoke) makes room.
        const i = this.count < this.capacity ? this.count++ : this.oldest();
        position.toArray(this.position, i * 3);
        velocity.toArray(this.velocity, i * 3);
        tint.toArray(this.tint, i * 3);
        this.radius[i] = radius;
        this.growth[i] = growth;
        this.age[i] = 0;
        this.life[i] = life;
        this.seed[i] = Math.random();
        this.heat[i] = heat;
    }

    oldest() {
        let index = 0;
        let best = -1;
        for (let i = 0; i < this.count; i++) {
            const progress = this.age[i] / this.life[i];
            if (progress > best) {
                best = progress;
                index = i;
            }
        }
        return index;
    }

    clear() {
        this.count = 0;
        this.geometry.instanceCount = 0;
    }

    /**
     * @param {number} dt
     * @param {THREE.Vector3} [eye] where the picture is seen from: the puffs are drawn farthest first
     */
    update(dt, eye = null) {
        const { position, velocity, tint, radius, growth, age, life, seed, heat, state } = this;
        const drag = Math.exp(-1.6 * dt);
        let i = 0;
        while (i < this.count) {
            age[i] += dt;
            if (age[i] >= life[i]) {
                // Dead: move the last live puff into this slot.
                const last = --this.count;
                for (let k = 0; k < 3; k++) {
                    position[i * 3 + k] = position[last * 3 + k];
                    velocity[i * 3 + k] = velocity[last * 3 + k];
                    tint[i * 3 + k] = tint[last * 3 + k];
                }
                radius[i] = radius[last]; growth[i] = growth[last]; age[i] = age[last];
                life[i] = life[last]; seed[i] = seed[last]; heat[i] = heat[last];
                continue;
            }
            for (let k = 0; k < 3; k++) {
                position[i * 3 + k] += velocity[i * 3 + k] * dt;
                velocity[i * 3 + k] *= drag;
            }
            const progress = age[i] / life[i];
            // Fast expansion that slows down, like a real blast.
            state[i * 4] = radius[i] * (1 + (growth[i] - 1) * (1 - (1 - progress) ** 2.5));
            state[i * 4 + 1] = progress;
            state[i * 4 + 2] = seed[i];
            state[i * 4 + 3] = heat[i];
            i++;
        }
        this.draw(eye);
    }

    /** Hands the live puffs to the graphics card, farthest from `eye` first. */
    draw(eye) {
        const { count, position, tint, state, order, distance } = this;
        for (let i = 0; i < count; i++) {
            order[i] = i;
            if (!eye) continue;
            const x = position[i * 3] - eye.x;
            const y = position[i * 3 + 1] - eye.y;
            const z = position[i * 3 + 2] - eye.z;
            distance[i] = x * x + y * y + z * z;
        }
        if (eye) order.subarray(0, count).sort((a, b) => distance[b] - distance[a]);
        const places = this.attributes.puffPosition.array;
        const states = this.attributes.puffState.array;
        const tints = this.attributes.puffTint.array;
        for (let slot = 0; slot < count; slot++) {
            const i = order[slot];
            for (let k = 0; k < 3; k++) {
                places[slot * 3 + k] = position[i * 3 + k];
                tints[slot * 3 + k] = tint[i * 3 + k];
            }
            for (let k = 0; k < 4; k++) states[slot * 4 + k] = state[i * 4 + k];
        }
        this.geometry.instanceCount = count;
        for (const attribute of Object.values(this.attributes)) attribute.needsUpdate = true;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
