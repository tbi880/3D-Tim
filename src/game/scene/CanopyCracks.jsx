import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { cameraModeOf, vr } from '../xr/vrState.js';
import { CANOPY, buildCracks } from './effects/canopyCracks.js';

/**
 * The cracked canopy of a ship a black hole is pulling apart (state/TidalDamage.js says how
 * far the cracks have got; scene/effects/canopyCracks.js is their pattern).
 *
 * Two pictures of the same cracks:
 *  - `CanopyCrackPane`, in the cabin (Cockpit.jsx hangs it there): the cracks on the canopy
 *    itself, a curved sheet between the dashboard's cowl and the roof at the glass's real
 *    distance - so in a headset they have depth, and the cabin's frame stands before them.
 *  - `LensCracks`, on a flat screen in the chase view (a phone has no other view): there is
 *    no canopy between that eye and the ship, so the same cracks are on the lens itself,
 *    across the whole picture.
 *
 * One draw call (a few thousand thin triangles, no texture), and none until something has
 * struck the glass.
 */

/** What a flat screen shows of the glass, for the lens: the middle of it (degrees right, up) and half its height. */
const LENS_CENTRE = [0, 8.5];
const LENS_HALF_HEIGHT = 25.5;
/** A dark edge runs along each crack - light bent away by the break - this many times the crack's own width, and a little more. */
const EDGE_WIDTH = 5;
const EDGE_EXTRA = 0.12;

const VERTEX_SHADER = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec2 offset;
    attribute vec2 corner;
    // When it appears (0..1), what it is (0 a crack, 1 its dark edge, 2 crushed glass), which chip it belongs to (-1: none), how bright.
    attribute vec4 info;
    uniform float growth;
    uniform float chips;
    uniform vec3 centre;
    uniform vec3 radii;
    uniform vec4 lens;
    varying vec2 vCorner;
    varying vec4 vInfo;
    varying float vNew;
    void main() {
        vCorner = corner;
        vInfo = info;
        bool chip = info.z > -0.5;
        float shown = chip ? step(info.z + 0.5, chips) : step(info.x, growth);
        // The tip of a crack as it runs is bright for a moment.
        vNew = chip ? 0.0 : exp(-max(0.0, growth - info.x) * 70.0);
        vec2 p = position.xy + offset;
        #ifdef LENS
            gl_Position = vec4((p - lens.xy) * lens.zw, 0.0, 1.0);
        #else
            vec2 a = radians(p);
            vec3 dir = vec3(sin(a.x) * cos(a.y), sin(a.y), -cos(a.x) * cos(a.y));
            // Where the line of sight that way meets the dome (the eye is inside it).
            vec3 o = -centre / radii;
            vec3 d = dir / radii;
            float od = dot(o, d);
            float dd = dot(d, d);
            vec3 onGlass = dir * ((-od + sqrt(max(0.0, od * od - dd * (dot(o, o) - 1.0)))) / dd);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(onGlass, 1.0);
            #include <logdepthbuf_vertex>
        #endif
        // What has not appeared yet is not drawn at all.
        if (shown < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    }`;

const FRAGMENT_SHADER = /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    varying vec2 vCorner;
    varying vec4 vInfo;
    varying float vNew;
    void main() {
        #ifndef LENS
            #include <logdepthbuf_fragment>
        #endif
        vec3 colour;
        float alpha;
        if (vInfo.y < 0.5) {
            // The crack: a bright thread, each piece catching the light its own way.
            float across = abs(vCorner.x);
            alpha = (1.0 - smoothstep(0.3, 1.0, across)) * (0.5 + 0.45 * vInfo.w);
            colour = mix(vec3(0.5, 0.63, 0.82), vec3(0.9, 0.96, 1.0), vInfo.w) * (0.5 + 0.5 * vInfo.w) + vNew * vec3(1.5, 1.7, 2.0);
        } else if (vInfo.y < 1.5) {
            float across = 1.0 - abs(vCorner.x);
            alpha = across * across * 0.34;
            colour = vec3(0.0, 0.008, 0.02);
        } else {
            float r = clamp(1.0 - length(vCorner), 0.0, 1.0);
            alpha = r * r * 0.4;
            colour = vec3(0.72, 0.82, 0.95) * 0.75;
        }
        gl_FragColor = vec4(colour, alpha);
        #include <colorspace_fragment>
    }`;

/** The cracks as one geometry: every crack's dark edge first, then the crushed glass, then the cracks themselves (drawn in that order). */
function createCrackGeometry() {
    const { lines, frost } = buildCracks();
    const quads = lines.length * 2 + frost.length;
    const position = new Float32Array(quads * 4 * 3);
    const offset = new Float32Array(quads * 4 * 2);
    const corner = new Float32Array(quads * 4 * 2);
    const info = new Float32Array(quads * 4 * 4);
    const index = new Uint32Array(quads * 6);
    let quad = 0;
    const vertex = (i, x, y, ox, oy, cx, cy, birth, kind, chip, shade) => {
        position.set([x, y, 0], i * 3);
        offset.set([ox, oy], i * 2);
        corner.set([cx, cy], i * 2);
        info.set([birth, kind, chip, shade], i * 4);
    };
    const close = () => {
        const v = quad * 4;
        index.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], quad * 6);
        quad += 1;
    };
    const addLine = (line, kind) => {
        const dx = line.bx - line.ax;
        const dy = line.by - line.ay;
        const length = Math.hypot(dx, dy) || 1;
        const [nx, ny] = [-dy / length, dx / length];
        const wide = (half) => (kind === 1 ? half * EDGE_WIDTH + EDGE_EXTRA : half);
        const v = quad * 4;
        // (A hair longer than the piece, so neighbours overlap at the bends.)
        const [ex, ey] = [(dx / length) * line.wa * 0.6, (dy / length) * line.wa * 0.6];
        vertex(v, line.ax - ex, line.ay - ey, nx * wide(line.wa), ny * wide(line.wa), 1, 0, line.birth, kind, line.chip, line.shade);
        vertex(v + 1, line.ax - ex, line.ay - ey, -nx * wide(line.wa), -ny * wide(line.wa), -1, 0, line.birth, kind, line.chip, line.shade);
        vertex(v + 2, line.bx + ex, line.by + ey, nx * wide(line.wb), ny * wide(line.wb), 1, 1, line.birth, kind, line.chip, line.shade);
        vertex(v + 3, line.bx + ex, line.by + ey, -nx * wide(line.wb), -ny * wide(line.wb), -1, 1, line.birth, kind, line.chip, line.shade);
        close();
    };
    for (const line of lines) addLine(line, 1);
    for (const spot of frost) {
        const v = quad * 4;
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([cx, cy], i) => {
            vertex(v + i, spot.x, spot.y, cx * spot.radius, cy * spot.radius, cx, cy, spot.birth, 2, spot.chip, 1);
        });
        close();
    }
    for (const line of lines) addLine(line, 0);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('offset', new THREE.BufferAttribute(offset, 2));
    geometry.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
    geometry.setAttribute('info', new THREE.BufferAttribute(info, 4));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return geometry;
}

/** One geometry for both pictures, made the first time either is needed and kept. */
let sharedGeometry = null;
const crackGeometry = () => (sharedGeometry ??= createCrackGeometry());

function createCrackMaterial(lens) {
    return new THREE.ShaderMaterial({
        defines: lens ? { LENS: '' } : {},
        uniforms: {
            growth: { value: 0 },
            chips: { value: 0 },
            centre: { value: new THREE.Vector3(...CANOPY.centre) },
            radii: { value: new THREE.Vector3(...CANOPY.radii) },
            lens: { value: new THREE.Vector4(LENS_CENTRE[0], LENS_CENTRE[1], 1, 1) },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        depthTest: !lens,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
}

/** Copies how far the cracks have got on to the material; false when there is nothing to draw. */
function follow(material, tidal) {
    material.uniforms.growth.value = tidal.growth;
    material.uniforms.chips.value = tidal.chips;
    return tidal.growth > 0 || tidal.chips > 0;
}

/** The cracks on the canopy, in the cabin's own space (metres of its model; the cabin's scale is its parent's). */
export function CanopyCrackPane({ session }) {
    const meshRef = useRef(null);
    const material = useMemo(() => createCrackMaterial(false), []);
    useEffect(() => () => material.dispose(), [material]);
    useFrame(() => {
        if (meshRef.current) meshRef.current.visible = follow(material, session.tidal);
    });
    return <mesh ref={meshRef} geometry={crackGeometry()} material={material} frustumCulled={false} renderOrder={3} visible={false} />;
}

/** The cracks on the lens: a flat screen's chase view of the pilot's own, living ship. A child of the camera. */
export function LensCracks({ session }) {
    const meshRef = useRef(null);
    const material = useMemo(() => createCrackMaterial(true), []);
    useEffect(() => () => material.dispose(), [material]);
    useFrame(({ size }) => {
        const mesh = meshRef.current;
        if (!mesh) return;
        const { world } = session;
        const own = world.player;
        const chase = !vr.active && cameraModeOf(session) === 'chase' && own?.alive && !world.spectating?.alive;
        mesh.visible = Boolean(chase) && follow(material, session.tidal);
        if (!mesh.visible) return;
        // As tall as the screen; as wide as that makes it.
        const aspect = size.width / Math.max(1, size.height);
        material.uniforms.lens.value.set(LENS_CENTRE[0], LENS_CENTRE[1], 1 / (LENS_HALF_HEIGHT * aspect), 1 / LENS_HALF_HEIGHT);
    });
    return <mesh ref={meshRef} geometry={crackGeometry()} material={material} frustumCulled={false} renderOrder={5} visible={false} />;
}
