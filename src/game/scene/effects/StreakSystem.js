import * as THREE from 'three';

/**
 * Burning fragments flung out of an explosion: each a bright point with the streak of light it
 * leaves behind it - long while it is fast, shortening as it slows - white-hot at first,
 * cooling through yellow and orange to a dull red, and out.
 *
 * Every fragment is an instance of one strip, drawn in a single call. The strip is laid from
 * where the fragment is back along the way it came, turned edge-on to the eye, and never
 * thinner than a pixel and a bit (so that far ones are fine lines of light, not flicker).
 */

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec3 streakHead;
    attribute vec3 streakVelocity;
    attribute vec4 streakState;   // width (m), life left (1..0), seconds of trail, heat
    uniform float pixelScale;
    varying vec2 vAcross;
    varying float vLife;
    varying float vHeat;
    void main() {
        float along = position.x + 0.5;
        vAcross = vec2( along, position.y * 2.0 );
        vLife = streakState.y;
        vHeat = streakState.w;
        vec4 head = modelViewMatrix * vec4( streakHead, 1.0 );
        vec4 tail = modelViewMatrix * vec4( streakHead - streakVelocity * streakState.z, 1.0 );
        vec2 way = head.xy - tail.xy;
        float reach = length( way );
        way = reach > 0.0001 ? way / reach : vec2( 1.0, 0.0 );
        vec4 place = mix( head, tail, along );
        // Never thinner than a pixel and a bit, however far away; a little wider at the head.
        float width = max( streakState.x, 1.7 * -place.z / pixelScale ) * ( 1.0 - 0.6 * along );
        place.xy += vec2( -way.y, way.x ) * position.y * width;
        gl_Position = projectionMatrix * place;
        #include <logdepthbuf_vertex>
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    varying vec2 vAcross;
    varying float vLife;
    varying float vHeat;
    void main() {
        #include <logdepthbuf_fragment>
        float across = 1.0 - abs( vAcross.y );
        float along = 1.0 - vAcross.x;
        float glow = across * across * along * along * ( 0.25 + 0.75 * along );
        // As hot as it has life left: white, yellow, orange, red.
        float heat = vLife * vHeat;
        vec3 colour = mix( vec3( 0.75, 0.06, 0.01 ), vec3( 1.0, 0.42, 0.08 ), smoothstep( 0.05, 0.4, heat ) );
        colour = mix( colour, vec3( 1.0, 0.86, 0.6 ), smoothstep( 0.45, 0.9, heat ) );
        // (One that has gone out is not drawn at all.)
        gl_FragColor = vec4( colour * glow * ( 0.5 + 5.5 * heat ) * min( 1.0, vLife * 14.0 ), 1.0 );
    }
`;

const scratch = new THREE.Vector3();

export class StreakSystem {
    /**
     * @param {number} capacity most fragments in the air at once; a new one takes the oldest one's place
     * @param {object} [options]
     * @param {number} [options.drag] how quickly they slow down (1/s)
     */
    constructor(capacity, { drag = 0.9 } = {}) {
        this.capacity = capacity;
        this.drag = drag;
        this.cursor = 0;
        this.alive = 0;
        this.life = new Float32Array(capacity);
        this.maxLife = new Float32Array(capacity);

        const strip = new THREE.PlaneGeometry(1, 1);
        this.geometry = new THREE.InstancedBufferGeometry();
        this.geometry.index = strip.index;
        this.geometry.setAttribute('position', strip.attributes.position);
        this.attributes = {
            streakHead: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
            streakVelocity: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
            streakState: new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4),
        };
        for (const [name, attribute] of Object.entries(this.attributes)) {
            attribute.setUsage(THREE.DynamicDrawUsage);
            this.geometry.setAttribute(name, attribute);
        }
        this.geometry.instanceCount = capacity;
        this.material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
            uniforms: { pixelScale: { value: 600 } },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
        });
        this.mesh = new THREE.Mesh(this.geometry, this.material);
        this.mesh.frustumCulled = false;
        this.mesh.visible = false;
    }

    /** Sets the factor that converts a width in metres into pixels for the current view. */
    setPixelScale(viewportHeight, fovDegrees) {
        this.material.uniforms.pixelScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fovDegrees) / 2));
    }

    /**
     * Flings `count` fragments out of `origin`, in every direction.
     * @param {{ count: number, speed: number, life: number, width: number, trail?: number, heat?: number,
     *           drift?: THREE.Vector3, spread?: number, direction?: (out: THREE.Vector3) => THREE.Vector3 }} burst
     *   speed - how fast the fastest leave (m/s; the rest from a third of that); life - seconds the
     *   longest-lived burn; width - of the streak (m); trail - seconds of its way a streak shows;
     *   heat - below 1 for duller ones; drift - velocity shared by all (what blew up was moving);
     *   spread - how far from `origin` they start (m); direction - where each goes (unit vector), if not anywhere
     */
    emit(origin, { count, speed, life, width, trail = 0.09, heat = 1, drift = null, spread = 0, direction = null }) {
        const heads = this.attributes.streakHead.array;
        const velocities = this.attributes.streakVelocity.array;
        const states = this.attributes.streakState.array;
        for (let n = 0; n < count; n++) {
            const i = this.cursor;
            this.cursor = (this.cursor + 1) % this.capacity;
            if (direction) direction(scratch);
            else {
                const z = Math.random() * 2 - 1;
                const angle = Math.random() * Math.PI * 2;
                const flat = Math.sqrt(1 - z * z);
                scratch.set(flat * Math.cos(angle), flat * Math.sin(angle), z);
            }
            heads[i * 3] = origin.x + scratch.x * spread * Math.random();
            heads[i * 3 + 1] = origin.y + scratch.y * spread * Math.random();
            heads[i * 3 + 2] = origin.z + scratch.z * spread * Math.random();
            // A few fast ones and many slower: the fast ones are what the eye follows.
            const pace = speed * (0.33 + 0.67 * Math.random() ** 1.8);
            velocities[i * 3] = scratch.x * pace + (drift ? drift.x : 0);
            velocities[i * 3 + 1] = scratch.y * pace + (drift ? drift.y : 0);
            velocities[i * 3 + 2] = scratch.z * pace + (drift ? drift.z : 0);
            states[i * 4] = width * (0.6 + 0.8 * Math.random());
            states[i * 4 + 1] = 1;
            states[i * 4 + 2] = trail * (0.6 + 0.8 * Math.random());
            states[i * 4 + 3] = heat * (0.7 + 0.3 * Math.random());
            this.maxLife[i] = life * (0.35 + 0.65 * Math.random());
            this.life[i] = this.maxLife[i];
        }
        this.mesh.visible = true;
    }

    /** Puts every fragment out at once (the scene jumped somewhere else). */
    clear() {
        this.life.fill(0);
        const states = this.attributes.streakState.array;
        for (let i = 0; i < this.capacity; i++) states[i * 4 + 1] = 0;
        this.attributes.streakState.needsUpdate = true;
        this.alive = 0;
        this.mesh.visible = false;
    }

    update(dt) {
        if (!this.mesh.visible) return;
        const heads = this.attributes.streakHead.array;
        const velocities = this.attributes.streakVelocity.array;
        const states = this.attributes.streakState.array;
        const { life, maxLife } = this;
        const slowed = Math.exp(-this.drag * dt);
        let alive = 0;
        for (let i = 0; i < this.capacity; i++) {
            if (life[i] <= 0) continue;
            life[i] -= dt;
            if (life[i] <= 0) {
                states[i * 4 + 1] = 0;
                continue;
            }
            alive += 1;
            const at = i * 3;
            heads[at] += velocities[at] * dt;
            heads[at + 1] += velocities[at + 1] * dt;
            heads[at + 2] += velocities[at + 2] * dt;
            velocities[at] *= slowed;
            velocities[at + 1] *= slowed;
            velocities[at + 2] *= slowed;
            states[i * 4 + 1] = (life[i] / maxLife[i]) ** 1.3;
        }
        this.alive = alive;
        for (const attribute of Object.values(this.attributes)) attribute.needsUpdate = true;
        // Nothing to draw once the last has gone out.
        if (alive === 0) this.mesh.visible = false;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
