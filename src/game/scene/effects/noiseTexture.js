import * as THREE from 'three';

/**
 * One small square of random numbers that repeats, shared by the effect shaders that need
 * noise (fire, smoke, shock waves). Reading it once gives smooth noise - the graphics card
 * blends between neighbouring numbers - where working noise out in the shader takes four
 * hashes; so a shader can afford more layers of it, and curl, for less than it paid before.
 *
 * In a shader (`NOISE_GLSL`): `noise(p)` is smooth noise 0..1 that changes once per unit of
 * `p`; `fbm(p)` four layers of it (billows with creases), `fbm3(p)` three (cheaper, for pushing
 * other noise about). The material needs the uniform `noiseMap`.
 */

const SIZE = 256;
let shared = null;

export function noiseTexture() {
    if (shared) return shared;
    const data = new Uint8Array(SIZE * SIZE * 4);
    // Always the same numbers: an explosion looks the same on every device and every run of the tests.
    let state = 0x2f6e2b1;
    for (let i = 0; i < data.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        data[i] = state >>> 24;
    }
    shared = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
    shared.wrapS = THREE.RepeatWrapping;
    shared.wrapT = THREE.RepeatWrapping;
    shared.magFilter = THREE.LinearFilter;
    shared.minFilter = THREE.LinearFilter;
    shared.generateMipmaps = false;
    shared.needsUpdate = true;
    return shared;
}

export const NOISE_GLSL = /* glsl */ `
    uniform sampler2D noiseMap;
    float noise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return texture2D( noiseMap, ( i + f + 0.5 ) / ${SIZE}.0 ).r;
    }
    const mat2 NOISE_TURN = mat2( 1.616, 1.212, -1.212, 1.616 );
    float fbm( vec2 p ) {
        float sum = 0.5 * noise( p );
        p = NOISE_TURN * p + 11.3;
        sum += 0.25 * noise( p );
        p = NOISE_TURN * p + 5.7;
        sum += 0.125 * noise( p );
        p = NOISE_TURN * p + 3.1;
        sum += 0.0625 * noise( p );
        return sum / 0.9375;
    }
    float fbm3( vec2 p ) {
        float sum = 0.5 * noise( p );
        p = NOISE_TURN * p + 7.9;
        sum += 0.25 * noise( p );
        p = NOISE_TURN * p + 2.3;
        sum += 0.125 * noise( p );
        return sum / 0.875;
    }
`;
