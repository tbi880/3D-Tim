import * as THREE from 'three';

/**
 * What a great explosion does to the eye - or to a lens - in its first instant: a point too
 * bright to look at, a soft bloom round it, thin rays, and a long streak of light drawn
 * straight across the picture (as a film camera's lens draws one from any light that strong).
 * Gone in a fraction of a second; the fire comes out of it.
 *
 * One square that faces the eye, as wide as the streak is long; the shader paints the rest.
 */

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec2 vCorner;
    void main() {
        vCorner = position.xy * 2.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    uniform vec3 tint;
    uniform float strength;
    uniform float streak;
    uniform float seed;
    varying vec2 vCorner;
    void main() {
        #include <logdepthbuf_fragment>
        // The square is as wide as the streak; the light itself is a fifth of that across.
        vec2 p = vCorner * 5.0;
        float r = length( p );
        float core = exp( -r * r * 22.0 ) * 9.0 + exp( -r * r * 3.2 ) * 1.6;
        float bloom = pow( max( 0.0, 1.0 - r ), 5.0 ) * 0.16;
        // Rays: six, unevenly strong, turned differently for every explosion.
        float angle = atan( p.y, p.x ) + seed;
        float rays = pow( abs( cos( angle * 3.0 ) ), 90.0 ) * ( 0.6 + 0.4 * cos( angle * 2.0 + seed * 3.0 ) );
        rays *= pow( max( 0.0, 1.0 - r * 0.55 ), 3.0 ) * 0.9;
        // The streak: across the whole square, a hair thick, brightest at the light.
        float along = max( 0.0, 1.0 - abs( vCorner.x ) );
        float line = exp( -abs( p.y ) * 34.0 ) * 2.6 + exp( -abs( p.y ) * 7.0 ) * 0.35;
        float streaked = line * along * along * ( 0.35 + 0.65 * along ) * streak;
        vec3 colour = tint * ( core + bloom + rays ) + vec3( 0.42, 0.62, 1.0 ) * streaked;
        gl_FragColor = vec4( colour * strength, 1.0 );
    }
`;

let sharedGeometry = null;

/**
 * How a flare stands `progress` (0..1) of the way through its life: up in an instant, then
 * down fast - and the streak outlasts the point a little.
 * @param {{ strength: number, streak: number }} [out]
 */
export function flareMoment(progress, out = {}) {
    const p = Math.min(1, Math.max(0, progress));
    const rise = Math.min(1, p / 0.06);
    out.strength = rise * (1 - p) ** 3.6;
    out.streak = rise * (1 - p) ** 1.6;
    return out;
}

/** One flare: a mesh to put in the scene, lit where an explosion is and faded every frame. */
export class Flare {
    constructor() {
        sharedGeometry ??= new THREE.PlaneGeometry(1, 1);
        this.material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_SHADER,
            fragmentShader: FRAGMENT_SHADER,
            uniforms: { tint: { value: new THREE.Color() }, strength: { value: 0 }, streak: { value: 0 }, seed: { value: 0 } },
            transparent: true,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.AdditiveBlending,
        });
        this.mesh = new THREE.Mesh(sharedGeometry, this.material);
        this.mesh.visible = false;
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 4;
        this.life = 0;
        this.seconds = 1;
        this.power = 1;
        this.moment = { strength: 0, streak: 0 };
    }

    /**
     * @param {THREE.Vector3} position
     * @param {number} width how long the streak is, end to end (metres); the light itself is a fifth of that across
     * @param {number} seconds
     * @param {THREE.Color} tint
     * @param {number} [power] how bright, beside an ordinary one
     */
    start(position, width, seconds, tint, power = 1) {
        this.life = seconds;
        this.seconds = seconds;
        this.power = power;
        this.mesh.position.copy(position);
        this.mesh.scale.setScalar(width);
        this.material.uniforms.tint.value.copy(tint);
        this.material.uniforms.seed.value = Math.random() * 6.283;
        this.mesh.visible = true;
    }

    /** @param {THREE.Quaternion} facing how the eye is turned: the flare faces it, its streak level with the picture */
    update(dt, facing) {
        if (this.life <= 0) return;
        this.life -= dt;
        if (this.life <= 0) {
            this.stop();
            return;
        }
        const { strength, streak } = flareMoment(1 - this.life / this.seconds, this.moment);
        this.material.uniforms.strength.value = strength * this.power;
        this.material.uniforms.streak.value = streak;
        this.mesh.quaternion.copy(facing);
    }

    stop() {
        this.life = 0;
        this.mesh.visible = false;
    }

    dispose() {
        this.material.dispose();
    }
}
