import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { viewPose } from './viewPose.js';

/**
 * A battle royale's supply pod (World `supplyPod`; modes/battleRoyale/events.js): before it
 * drops, a ring that closes in on the spot again and again and a faint column of light over
 * it, so a pilot can be waiting there; once it has dropped, the pod itself - a crate that
 * turns slowly, its bands lit - in a halo, with the column bright over it, to be found from
 * across the place. Nothing here can be hit or flown into: the pod is taken by flying up to
 * it (the rules: BattleRoyaleMode `updateDrop`).
 *
 * A pod is `{ position, landed, size, beam, tint }`: where, whether it has dropped, how big the
 * crate is and how tall the light (metres), and - optionally - a light of another colour than
 * a supply pod's ('#rrggbb': what the wreck of a pirate battleship leaves is drawn as a pod in
 * the pirates' colour, modes/battleRoyale/raids.js). Four draw calls, and none while there is no pod.
 */

/** The pod's light: the colour its line has on a HUD (hud.css `.eod-alert--supply`). */
const LIGHT = '#d6ff7d';
/** The halo's quad against the crate's size, and the mark's ring before the pod is there. */
const HALO_SCALE = 5;
/** The column's radius against the crate's size. */
const BEAM_WIDTH = 0.22;
/** Seconds the mark's ring takes to close in once. */
const MARK_PERIOD = 1.6;
/** Turns of the crate per second (radians), about two of its axes. */
const SPIN = [0.35, 0.21];

const haloVertex = /* glsl */ `
    varying vec2 vPoint;
    void main() {
        vPoint = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
`;

/** Landed: a soft glow that breathes. Not yet: a ring closing in on the middle, and a small steady cross there. */
const haloFragment = /* glsl */ `
    uniform vec3 tint;
    uniform float landed;
    uniform float beat;
    varying vec2 vPoint;
    void main() {
        float r = length( vPoint );
        float glow = ( 0.55 + 0.2 * sin( beat * 6.2831853 ) ) * pow( max( 0.0, 1.0 - r ), 2.2 );
        float ringAt = 1.0 - 0.8 * beat;
        float ring = exp( -pow( ( r - ringAt ) / 0.03, 2.0 ) ) * ( 1.0 - beat * 0.5 );
        float cross = ( exp( -pow( vPoint.x / 0.012, 2.0 ) ) + exp( -pow( vPoint.y / 0.012, 2.0 ) ) ) * step( r, 0.16 );
        float light = mix( ring + cross * 0.8 + 0.12 * pow( max( 0.0, 1.0 - r ), 3.0 ), glow, landed );
        gl_FragColor = vec4( tint * light, 1.0 );
    }
`;

const beamVertex = /* glsl */ `
    varying float vHeight;
    varying vec3 vNormal;
    varying vec3 vToEye;
    void main() {
        vHeight = uv.y;
        vec4 seen = modelViewMatrix * vec4( position, 1.0 );
        vNormal = normalMatrix * normal;
        vToEye = -seen.xyz;
        gl_Position = projectionMatrix * seen;
    }
`;

/** The column: a shaft of light with no hard edge - bright down its middle, gone at its sides - brightest at the pod, thinning out upwards, with light running up it. */
const beamFragment = /* glsl */ `
    uniform vec3 tint;
    uniform float strength;
    uniform float time;
    varying float vHeight;
    varying vec3 vNormal;
    varying vec3 vToEye;
    void main() {
        float facing = abs( dot( normalize( vNormal ), normalize( vToEye ) ) );
        float fade = pow( 1.0 - vHeight, 1.6 );
        float run = 0.8 + 0.2 * sin( ( vHeight * 9.0 - time * 1.7 ) * 6.2831853 );
        gl_FragColor = vec4( tint * strength * fade * run * facing * facing, 1.0 );
    }
`;

function createPod() {
    const group = new THREE.Group();
    const tint = new THREE.Color(LIGHT);

    // The crate: one box of dark plate, three lit bands round it. (Sizes are of a crate one metre long; the group is scaled.)
    const crate = new THREE.Group();
    const hull = new THREE.Mesh(
        new THREE.BoxGeometry(0.58, 0.58, 1),
        new THREE.MeshStandardMaterial({ color: '#39424f', metalness: 0.55, roughness: 0.5, emissive: '#1c2408', emissiveIntensity: 1 }),
    );
    const bandGeometry = new THREE.BoxGeometry(0.62, 0.62, 0.05);
    const bandMaterial = new THREE.MeshBasicMaterial({ color: tint, toneMapped: false });
    crate.add(hull);
    for (const along of [-0.36, 0, 0.36]) {
        const band = new THREE.Mesh(bandGeometry, bandMaterial);
        band.position.z = along;
        crate.add(band);
    }

    const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.ShaderMaterial({
            uniforms: { tint: { value: tint }, landed: { value: 0 }, beat: { value: 0 } },
            vertexShader: haloVertex,
            fragmentShader: haloFragment,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            toneMapped: false,
        }),
    );

    // The column stands on the pod: a cylinder one metre tall with its foot at the origin.
    const beamGeometry = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    beamGeometry.translate(0, 0.5, 0);
    const beam = new THREE.Mesh(
        beamGeometry,
        new THREE.ShaderMaterial({
            uniforms: { tint: { value: tint }, strength: { value: 0 }, time: { value: 0 } },
            vertexShader: beamVertex,
            fragmentShader: beamFragment,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            toneMapped: false,
        }),
    );
    for (const mesh of [halo, beam]) mesh.frustumCulled = false;
    group.add(crate, halo, beam);
    group.visible = false;
    const dispose = () => {
        hull.geometry.dispose();
        hull.material.dispose();
        bandGeometry.dispose();
        bandMaterial.dispose();
        halo.geometry.dispose();
        halo.material.dispose();
        beamGeometry.dispose();
        beam.material.dispose();
    };
    return { group, crate, halo, beam, tint, dispose };
}

/** @param {{ session: import('../state/GameSession.js').GameSession }} props */
export default function SupplyPodLayer({ session }) {
    const pod = useMemo(createPod, []);
    useEffect(() => () => pod.dispose(), [pod]);

    useFrame(() => {
        const shown = session.world.supplyPod;
        pod.group.visible = Boolean(shown);
        if (!shown) return;
        const { crate, halo, beam } = pod;
        const time = session.world.time;
        pod.group.position.copy(shown.position);
        // (One colour object lights the bands, the halo and the column.)
        pod.tint.set(shown.tint ?? LIGHT);

        crate.visible = shown.landed;
        crate.scale.setScalar(shown.size);
        crate.rotation.set(time * SPIN[1], time * SPIN[0], 0);

        // The halo faces the eye (the group is not turned, so the eye's turn is the quad's).
        halo.quaternion.copy(viewPose.quaternion);
        halo.scale.setScalar(shown.size * HALO_SCALE);
        halo.material.uniforms.landed.value = shown.landed ? 1 : 0;
        halo.material.uniforms.beat.value = (time / MARK_PERIOD) % 1;

        beam.scale.set(shown.size * BEAM_WIDTH, shown.beam, shown.size * BEAM_WIDTH);
        beam.material.uniforms.strength.value = shown.landed ? 0.8 : 0.3;
        beam.material.uniforms.time.value = time;
    });

    return <primitive object={pod.group} />;
}
