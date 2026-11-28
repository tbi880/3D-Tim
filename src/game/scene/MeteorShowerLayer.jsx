import { Suspense, useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { METEORS } from '../config/gameConfig.js';
import { MAX_METEORS } from '../core/systems/meteors.js';
import { createAsteroidGeometry } from './models/asteroidGeometry.js';
import { ModelErrorBoundary, useRockTextures } from './models/ShipModel.jsx';
import { viewPose } from './viewPose.js';

/**
 * A meteor shower (World `meteors`; core/systems/meteors.js): every rock in flight, and behind
 * each the streak of dust and light it drags - which is what lets a pilot see a rock from
 * kilometres off, tell where it is going, and be somewhere else when it gets there.
 *
 * Two draw calls however many rocks there are: the rocks are instances of one roughly cut
 * boulder (far fewer faces than the sector's own rocks: there are hundreds, and each is gone
 * in seconds), the streaks and the light at each rock's head instances of one pair of quads,
 * turned to the eye in the vertex shader. Nothing is drawn, and nothing is worked out, while
 * there is no shower. Where a rock breaks up is ExplosionsLayer's and ProjectilesLayer's to show.
 */

/** As many rocks as a shower may have in flight at once. (All of them, nearly: they come for as long as one takes to cross.) */
const MAX_SHOWN = Math.min(MAX_METEORS, METEORS.count);
/** How long a streak is, as the seconds its rock takes to fly it, and how wide at the rock, against the rock (it narrows to its end). */
const STREAK_SECONDS = 1;
const STREAK_WIDTH = 0.8;
/** The light at a rock's head, against the rock: what is seen of one coming straight at the eye. */
const HEAD_SIZE = 1.7;
/** Strength of the rock normal map (scene/AsteroidField.jsx has the same rock). */
const ROCK_RELIEF = new THREE.Vector2(1.6, 1.6);
/** Seconds a rock takes to come up out of nothing where it starts, and to fade where it ends - kilometres off, both. */
const FADE_SECONDS = 1.6;
/** Radians a second a rock tumbles at, at the least and at the most. */
const TUMBLE = [0.25, 1.3];

const streakVertex = /* glsl */ `
    attribute vec3 head;
    attribute vec3 tail;
    attribute vec2 look;       // x: the rock's radius, y: how much of it shows (0..1)
    uniform vec3 eye;
    uniform vec3 eyeRight;
    uniform vec3 eyeUp;
    uniform float streakWidth;
    uniform float headSize;
    uniform float least;       // the least a streak or a light is across, as a share of its distance: a far rock is still a dot
    varying vec2 vPoint;
    varying float vPart;
    varying float vShow;
    void main() {
        // position.x: along (0 at the rock, 1 at the streak's end), position.y: across (-1..1), position.z: 0 the streak, 1 the light.
        vPoint = position.xy;
        vPart = position.z;
        vShow = look.y;
        float far = distance( head, eye );
        vec3 at;
        if ( position.z > 0.5 ) {
            float size = max( look.x * headSize, far * least * 1.6 );
            at = head + ( eyeRight * ( position.x * 2.0 - 1.0 ) + eyeUp * position.y ) * size;
        } else {
            vec3 along = head + tail * position.x;
            vec3 side = cross( tail, eye - along );
            float sideLength = length( side );
            side = sideLength > 1e-4 ? side / sideLength : eyeRight;
            // (Narrower towards its end: a streak, not a band.)
            at = along + side * position.y * max( look.x * streakWidth, far * least ) * ( 1.0 - 0.65 * position.x );
        }
        gl_Position = projectionMatrix * viewMatrix * vec4( at, 1.0 );
    }
`;

/** The streak: hot at the rock, dust at its end, bright down its middle. The light: a soft round glow. */
const streakFragment = /* glsl */ `
    uniform vec3 hot;
    uniform vec3 dust;
    varying vec2 vPoint;
    varying float vPart;
    varying float vShow;
    void main() {
        vec3 color;
        if ( vPart > 0.5 ) {
            float r = length( vec2( vPoint.x * 2.0 - 1.0, vPoint.y ) );
            float glow = max( 0.0, 1.0 - r );
            color = hot * glow * glow * 0.45;
        } else {
            float across = exp( -vPoint.y * vPoint.y * 5.0 );
            float along = 1.0 - vPoint.x;
            color = mix( dust, hot, along * along ) * across * along * sqrt( along ) * 0.6;
        }
        gl_FragColor = vec4( color * vShow, 1.0 );
    }
`;

/** @param {{ albedo, normal } | null} textures the rock's textures (null: plain rock) */
function createShowerMeshes(textures) {
    const rockGeometry = createAsteroidGeometry(10, 7);
    // Rock, lit by the place's sun like its own rocks - with a little heat of its own, from whatever tore it loose,
    // so that its dark side is not a hole in the sky.
    const rockMaterial = new THREE.MeshStandardMaterial({
        color: '#8d8177', map: textures?.albedo ?? null, normalMap: textures?.normal ?? null, normalScale: ROCK_RELIEF,
        roughness: 0.94, metalness: 0.04, emissive: '#ff5a1e', emissiveIntensity: 0.035,
    });
    const rocks = new THREE.InstancedMesh(rockGeometry, rockMaterial, MAX_SHOWN);
    rocks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    rocks.frustumCulled = false;
    rocks.count = 0;

    // Two quads for every rock: its streak (z = 0) and the light at its head (z = 1).
    const streakGeometry = new THREE.InstancedBufferGeometry();
    streakGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
        0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0,
        0, -1, 1, 1, -1, 1, 1, 1, 1, 0, 1, 1,
    ], 3));
    streakGeometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    const attribute = (size) => {
        const instanced = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SHOWN * size), size);
        instanced.setUsage(THREE.DynamicDrawUsage);
        return instanced;
    };
    const head = attribute(3);
    const tail = attribute(3);
    const look = attribute(2);
    streakGeometry.setAttribute('head', head);
    streakGeometry.setAttribute('tail', tail);
    streakGeometry.setAttribute('look', look);
    streakGeometry.instanceCount = 0;
    const streakMaterial = new THREE.ShaderMaterial({
        uniforms: {
            eye: { value: new THREE.Vector3() },
            eyeRight: { value: new THREE.Vector3(1, 0, 0) },
            eyeUp: { value: new THREE.Vector3(0, 1, 0) },
            streakWidth: { value: STREAK_WIDTH },
            headSize: { value: HEAD_SIZE },
            least: { value: 0.0016 },
            hot: { value: new THREE.Color(1.5, 0.82, 0.4) },
            dust: { value: new THREE.Color(0.85, 0.3, 0.14) },
        },
        vertexShader: streakVertex,
        fragmentShader: streakFragment,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
    });
    const streaks = new THREE.Mesh(streakGeometry, streakMaterial);
    streaks.frustumCulled = false;

    const group = new THREE.Group();
    group.add(rocks, streaks);
    group.visible = false;
    const dispose = () => {
        rockGeometry.dispose();
        rockMaterial.dispose();
        streakGeometry.dispose();
        streakMaterial.dispose();
    };
    return { group, rocks, streaks, head, tail, look, dispose };
}

const dummy = new THREE.Object3D();
const scratchPosition = new THREE.Vector3();
const scratchVelocity = new THREE.Vector3();

/** The shower; `textures` are the rock's (null: plain rock). */
function Shower({ session, textures }) {
    const meshes = useMemo(() => createShowerMeshes(textures), [textures]);
    useEffect(() => () => meshes.dispose(), [meshes]);

    useFrame(() => {
        const shower = session.world.meteors;
        const { group, rocks, streaks, head, tail, look } = meshes;
        if (!shower || shower.first >= shower.next) {
            group.visible = false;
            return;
        }
        const { age, spawn, until, gone, radius, tumble } = shower;
        let shown = 0;
        for (let index = shower.first; index < shower.next && shown < MAX_SHOWN; index++) {
            if (gone[index] || until[index] <= age) continue;
            const size = radius[index];
            const flown = age - spawn[index];
            // Up out of nothing where it starts, and away to nothing where it ends.
            const show = Math.min(1, flown / FADE_SECONDS, (until[index] - age) / FADE_SECONDS);
            const position = shower.positionOf(index, scratchPosition);
            const velocity = shower.velocityOf(index, scratchVelocity);

            const seed = tumble[index];
            const spin = age * (TUMBLE[0] + (TUMBLE[1] - TUMBLE[0]) * seed);
            dummy.position.copy(position);
            dummy.rotation.set(seed * 6.28 + spin, seed * 31.4 + spin * 0.7, seed * 12.6);
            // (Uneven, so the one boulder reads as many: scene/AsteroidField.jsx does the same.)
            dummy.scale.set(size * (0.85 + seed * 0.3), size * (0.8 + ((seed * 7) % 1) * 0.3), size).multiplyScalar(show);
            dummy.updateMatrix();
            rocks.setMatrixAt(shown, dummy.matrix);

            head.setXYZ(shown, position.x, position.y, position.z);
            // (No longer than the way it has come.)
            const streak = -Math.min(STREAK_SECONDS, flown);
            tail.setXYZ(shown, velocity.x * streak, velocity.y * streak, velocity.z * streak);
            look.setXY(shown, size, show);
            shown += 1;
        }
        group.visible = shown > 0;
        rocks.count = shown;
        rocks.instanceMatrix.needsUpdate = true;
        streaks.geometry.instanceCount = shown;
        head.needsUpdate = true;
        tail.needsUpdate = true;
        look.needsUpdate = true;
        const { uniforms } = streaks.material;
        uniforms.eye.value.copy(viewPose.position);
        uniforms.eyeRight.value.set(1, 0, 0).applyQuaternion(viewPose.quaternion);
        uniforms.eyeUp.value.set(0, 1, 0).applyQuaternion(viewPose.quaternion);
    });

    return <primitive object={meshes.group} />;
}

function TexturedShower({ session }) {
    return <Shower session={session} textures={useRockTextures()} />;
}

/**
 * The meteor shower; if the rock textures cannot be loaded the rocks are simply drawn plain.
 * @param {{ session: import('../state/GameSession.js').GameSession }} props
 */
export default function MeteorShowerLayer({ session }) {
    return (
        <ModelErrorBoundary fallback={<Shower session={session} textures={null} />}>
            <Suspense fallback={null}>
                <TexturedShower session={session} />
            </Suspense>
        </ModelErrorBoundary>
    );
}
