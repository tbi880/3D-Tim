import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { SECTORS } from '../config/sectors.js';
import { useGameStore } from '../state/gameStore.js';
import { NOISE_GLSL, noiseTexture } from './effects/noiseTexture.js';
import { drawnRadiusKm, nearestBody, plumeCourse } from './effects/tidalPlume.js';
import { horizonOf } from './Singularity.jsx';
import { viewPose } from './viewPose.js';

/**
 * What the black hole draws off the planet the player is at (World `tide`, multiplayer): the
 * planet's air and cloud, and the dust of its ground, in one stream across the sky from the
 * planet to the hole - and, once the planet's crust has come apart (`tide.broken`), lumps of
 * its rock with them. The stream's head sets out as the planet starts to fall in and speeds up
 * (`tide.stream`); what is in it runs faster the nearer the hole it is, and glows as it gets
 * there; once the planet has been swallowed the last of the stream follows it in (`tide.drained`).
 *
 * Like the hole it is a picture in the sky, not a thing in the world: a ribbon along the
 * stream's course (effects/tidalPlume.js), kept at one distance from the eye, behind every
 * ship and station. One draw call, a few hundred triangles, four or five reads of the shared noise
 * texture for each pixel of it - and nothing at all while no planet is falling in.
 */

/** Metres from the eye it is drawn at: just in front of the hole (Singularity.jsx), which it runs into. */
const DISTANCE = 90_000;
/** How the ribbon is cut up: stretches along the course, and strips across it. */
const STEPS = 64;
const STRIPS = 4;
/** The colour of a stream from a body that has none of its own (config/sectors.js `atmosphere`). */
const PLAIN = '#cfd8ff';
/** The stream is whole this many of the planet's radii (as seen) from the planet's middle; nearer, it is only coming up off its face. */
const LIFTS_OVER = 1.25;
/** How long the point is that the stream's end is drawn to once nothing feeds it, as a share of the stream's whole course. */
const TAIL_POINT = 0.5;
/** How thick the stream is as the planet starts to fall in, against when it is swallowed. */
const THIN_AT_FIRST = 0.3;

const vertexShader = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec2 flow;
    varying vec2 vFlow;
    void main() {
        vFlow = flow;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

const fragmentShader = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_fragment>
    uniform float time;
    uniform float sweep;
    uniform float lift;
    uniform float head;
    uniform float tail;
    uniform float taper;
    uniform float cut;
    uniform float density;
    uniform float rubble;
    uniform vec3 tint;
    varying vec2 vFlow;
    ${NOISE_GLSL}

    void main() {
        #include <logdepthbuf_fragment>
        float along = vFlow.x;
        float across = vFlow.y;
        // What flows speeds up as it nears the hole: equal steps of 'run' are longer and longer
        // there, and are passed in the same time. (By the planet a step of 'run' is 0.7 radians of sky.)
        float run = sweep * log2( 1.0 + 3.0 * along ) / 3.0 - time * 0.07;
        // Big slow shapes: one bends the rest, the other thins and thickens the stream by stretches.
        vec2 slow = texture2D( noiseMap, vec2( run * 1.1, across * 1.1 ) / 256.0 ).rg;
        float sway = slow.r - 0.5;
        // Billows; fine lines drawn out along the flow; and grains, for the lumps of what was solid ground.
        float wisps = noise( vec2( run * 3.5, across * 2.5 + sway * 2.0 ) );
        float lines = noise( vec2( run * 1.6 + 9.0, across * 11.0 + sway * 3.0 ) );
        float grain = noise( vec2( run * 44.0, across * 30.0 + 31.0 ) );
        float middle = max( 0.0, 1.0 - across * across );
        float body = middle * sqrt( middle ) * smoothstep( 0.0, 0.45, middle + ( wisps - 0.5 ) * 0.5 );
        // By the planet it is still cloud, in billows; further on it has been combed out into lines.
        float combed = smoothstep( 0.0, lift * 3.0, along );
        float cloud = body * ( 0.04 + mix( 1.2, 0.45, combed ) * wisps * wisps + mix( 0.3, 1.0, combed ) * lines * lines ) * ( 0.35 + 1.3 * slow.g );
        float clots = body * smoothstep( 0.88, 0.99, grain ) * ( 0.2 + wisps ) * smoothstep( lift * 0.6, lift * 2.2, along );
        // Once the planet's crust has come apart its pieces go the same way: lumps of rock, still glowing dully.
        float rock = rubble > 0.0 ? noise( vec2( run * 24.0 + 5.0, across * 13.0 - 13.0 ) ) : 0.0;
        float lumps = middle * smoothstep( 0.8, 0.83, rock ) * rubble;
        // From where it lifts off the planet, as far as its head has got, without what has already gone in (its
        // end is a point: the middle of the stream is the last to go), up to the hole's edge.
        // (It comes up off the half of the planet that faces the hole: over that face it is thin, and whole just beyond the planet's edge.)
        float edge = lift * 0.64 * sqrt( middle );
        float present = smoothstep( edge * 0.3, edge + lift * 0.3, along ) * ( 1.0 - smoothstep( head - 0.14, head, along ) )
            * smoothstep( tail - 0.1, tail + 0.05, along - taper * abs( across ) ) * ( 1.0 - smoothstep( cut - 0.06, cut, along ) );
        float hot = smoothstep( 0.5, 1.0, along / max( cut, 0.2 ) );
        float amount = cloud * present * density;
        vec3 light = mix( tint, vec3( 1.0, 0.68, 0.38 ), hot ) * amount * ( 0.75 + 0.7 * hot )
            + mix( tint, vec3( 1.0, 0.9, 0.7 ), 0.6 ) * clots * present * density * 0.8;
        light = mix( light, vec3( 0.34, 0.12, 0.04 ) * ( 0.5 + wisps ), lumps * present );
        // Mostly light, and a little in the way of what is behind it - the rock wholly so.
        gl_FragColor = vec4( light, max( min( 0.6, amount * 0.5 ), lumps * present * 0.9 ) );
    }
`;

const scratchPlanet = new THREE.Vector3();
const scratchHole = new THREE.Vector3();
const scratchPoint = new THREE.Vector3();

/** The ribbon along a course: each vertex a direction in the sky (a point on the unit sphere), and where it is in the flow ([along, across]). */
function ribbonOf(course) {
    const { stations, normal } = course;
    const rows = STRIPS + 1;
    const positions = new Float32Array(stations.length * rows * 3);
    const flow = new Float32Array(stations.length * rows * 2);
    const indices = [];
    stations.forEach((station, column) => {
        for (let row = 0; row < rows; row++) {
            const across = (row / STRIPS) * 2 - 1;
            const vertex = column * rows + row;
            scratchPoint.copy(station.direction).addScaledVector(normal, Math.tan(station.half) * across).normalize().toArray(positions, vertex * 3);
            flow[vertex * 2] = station.along;
            flow[vertex * 2 + 1] = across;
            if (column === 0 || row === 0) continue;
            indices.push(vertex - rows - 1, vertex - 1, vertex - rows, vertex - rows, vertex - 1, vertex);
        }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('flow', new THREE.BufferAttribute(flow, 2));
    geometry.setIndex(indices);
    return geometry;
}

const EMPTY = new THREE.BufferGeometry();

/** The stream of a sector's sky: its ribbon and what the shader must know of it. Null for a sky a stream cannot be drawn across. */
function streamOf(sector) {
    const body = nearestBody(sector?.backdrop);
    if (!body) return null;
    const radiusKm = drawnRadiusKm.get(body) ?? body.radiusKm;
    const course = plumeCourse({
        toPlanet: scratchPlanet.fromArray(body.direction).normalize(),
        toHole: scratchHole.fromArray(sector.light.sunDirection).normalize(),
        radiusKm,
        distanceKm: body.distanceKm,
    }, STEPS);
    if (!course) return null;
    // The stream comes up over the planet's face and is whole a little way beyond its edge.
    const lift = (LIFTS_OVER * Math.asin(Math.min(1, radiusKm / body.distanceKm))) / course.sweep;
    return { geometry: ribbonOf(course), sweep: course.sweep, lift, tint: body.atmosphere ?? PLAIN };
}

/** @param {{ session: import('../state/GameSession.js').GameSession }} props */
export default function TidalPlume({ session }) {
    const sectorId = useGameStore((state) => state.sectorId);
    const meshRef = useRef(null);
    const material = useMemo(() => new THREE.ShaderMaterial({
        uniforms: {
            time: { value: 0 }, sweep: { value: 1 }, lift: { value: 0.1 }, head: { value: 0 }, tail: { value: 0 }, taper: { value: 0 }, cut: { value: 1 }, density: { value: 0 }, rubble: { value: 0 },
            tint: { value: new THREE.Color(PLAIN) }, noiseMap: { value: noiseTexture() },
        },
        vertexShader,
        fragmentShader,
        transparent: true,
        // Seen from either side of the ribbon; its colour is added, and what is behind is kept as far as alpha lets it through.
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        depthWrite: false,
        toneMapped: false,
    }), []);
    useEffect(() => () => material.dispose(), [material]);

    const local = useRef({ stream: null, sectorId: null });
    useEffect(() => () => local.current.stream?.geometry.dispose(), []);

    useFrame(({ clock }) => {
        const mesh = meshRef.current;
        const { tide, singularity } = session.world;
        if (!(tide.falling > 0) || tide.drained >= 1) {
            mesh.visible = false;
            return;
        }
        // The course is the place's own - where its planet and its sun (now the hole) stand in its sky - and is laid when a fall there is first seen.
        const state = local.current;
        if (state.sectorId !== sectorId) {
            state.stream?.geometry.dispose();
            state.stream = streamOf(SECTORS[sectorId]);
            state.sectorId = sectorId;
            mesh.geometry = state.stream?.geometry ?? EMPTY;
        }
        const { stream } = state;
        mesh.visible = Boolean(stream);
        if (!stream) return;
        mesh.position.copy(viewPose.position);
        const { uniforms } = material;
        uniforms.time.value = clock.elapsedTime;
        uniforms.sweep.value = stream.sweep;
        uniforms.lift.value = stream.lift;
        uniforms.head.value = tide.stream * 1.12;
        // Nothing is missing of it while the planet is there; as the planet goes the stream's end is drawn to a point, and then leaves, slowly at first.
        uniforms.taper.value = TAIL_POINT * tide.ripped * tide.ripped * (3 - 2 * tide.ripped);
        uniforms.tail.value = -0.25 + 0.3 * tide.ripped + (1.25 + TAIL_POINT) * tide.drained ** 1.8;
        // The stream ends where the dark of the hole begins, however big the hole has grown.
        uniforms.cut.value = 1 - horizonOf(singularity.size) / stream.sweep;
        uniforms.density.value = THIN_AT_FIRST + (1 - THIN_AT_FIRST) * tide.falling;
        uniforms.rubble.value = tide.broken;
        uniforms.tint.value.set(stream.tint);
    });

    // After the hole (it runs into it, over its light), before everything else that is see-through.
    return (
        <mesh ref={meshRef} geometry={EMPTY} material={material} scale={DISTANCE} visible={false} frustumCulled={false} renderOrder={-0.9} />
    );
}
