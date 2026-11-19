import * as THREE from 'three';
import { createRng } from '../../core/math.js';
import { noiseTexture } from './noiseTexture.js';

/**
 * A planet coming apart in a black hole's pull (multiplayer: World `tide`), made by hand from
 * the planet's own model - no file holds this animation.
 *
 * The globe's own surface is cut into pieces of crust, each with walls down towards the
 * planet's middle, over a core of molten rock that was never in the model. Nothing shows of
 * it while the planet is whole. Then (`PlanetBreakup.update`):
 *   `cracked` 0..1  the pieces draw a little apart and tilt: the core glows through the gaps
 *                   as lines of fire across the planet's face;
 *   `broken`  0..1  the pieces let go, those on the side the hole is on first: they lift off,
 *                   tumble, and fall towards the hole, and the bared core goes after them.
 * The planet's cloud thins as its crust goes: the air leaves first (scene/TidalPlume.jsx).
 *
 * All of it moves in the vertex shader of the planet's own material, from two numbers; the
 * planet is still one draw call (and the core one more), drawn only into the planet's
 * picture (effects/Impostor.js), never into the game's own frame.
 */

/** How many pieces the crust comes apart in. */
const PIECES = 64;
/** How far down towards the planet's middle a piece's walls go, and how big the core under them is (shares of the planet's radius). */
const CRUST_FLOOR = 0.7;
const CORE = 0.84;
/** Shares of the planet's radius: how far the pieces stand off when the cracks are fully open, how far they lift off as they let go, how far they fall towards the hole. */
const CRACK_GAP = 0.035;
const LIFT = 0.3;
const FALL = 0.5;
/** The latest a piece lets go, as a share of `broken`: the ones facing the hole go at once, the far side's last. */
const LAST_TO_GO = 0.55;
/** Radians a piece has tumbled by the time it is gone, at most. */
const TUMBLE = 1.3;
/** The colour of a piece's walls (rock, black from the heat), and of the light of the molten rock on them and in the core. */
const WALL_ROCK = new THREE.Color(0.05, 0.02, 0.015);
const MOLTEN = new THREE.Color(1.5, 0.4, 0.07);
/** How deep a wall's top edge counts as being (its foot is 1): the glow on a wall grows with depth. */
const WALL_TOP = 0.3;

const VERTEX_PARS = /* glsl */ `
    attribute vec3 pieceCentre;
    attribute vec3 pieceSeed;
    attribute float wall;
    uniform float breakCracked;
    uniform float breakBroken;
    uniform float breakRadius;
    uniform vec3 breakMiddle;
    uniform vec3 breakToHole;
    varying float vWall;
    varying float vLoose;
    mat3 breakTurn( vec3 axis, float angle ) {
        float s = sin( angle );
        float c = cos( angle );
        float t = 1.0 - c;
        return mat3(
            t * axis.x * axis.x + c, t * axis.x * axis.y + s * axis.z, t * axis.x * axis.z - s * axis.y,
            t * axis.x * axis.y - s * axis.z, t * axis.y * axis.y + c, t * axis.y * axis.z + s * axis.x,
            t * axis.x * axis.z + s * axis.y, t * axis.y * axis.z - s * axis.x, t * axis.z * axis.z + c );
    }
`;

/** Where each piece is and how it is turned (before three.js works out the normal, which is turned with it). */
const VERTEX_MOTION = /* glsl */ `
    vec3 pieceOut = normalize( pieceCentre - breakMiddle );
    // The side the hole is on lets go first; no two pieces at quite the same moment.
    float pieceWaits = ( 0.5 - 0.5 * dot( pieceOut, breakToHole ) ) * ${(LAST_TO_GO - 0.15).toFixed(2)} + pieceSeed.x * 0.15;
    float pieceLoose = clamp( ( breakBroken - pieceWaits ) / ( 1.0 - pieceWaits ), 0.0, 1.0 );
    float pieceFallen = pieceLoose * pieceLoose;
    mat3 pieceTurn = breakTurn( normalize( pieceSeed * 2.0 - 1.0 ), ( pieceSeed.y - 0.5 ) * ( 0.12 * breakCracked + ${(2 * TUMBLE).toFixed(2)} * pieceLoose ) );
    vec3 pieceMoved = ( pieceOut * ( ${CRACK_GAP} * breakCracked + ${LIFT} * pieceLoose ) + breakToHole * ${FALL} * pieceFallen ) * breakRadius;
    float pieceSize = 1.0 - 0.3 * pieceFallen;
    vWall = wall;
    vLoose = pieceLoose;
`;

const FRAGMENT_PARS = /* glsl */ `
    uniform float breakCracked;
    uniform vec3 breakRock;
    uniform vec3 breakMolten;
    varying float vWall;
    varying float vLoose;
`;

/**
 * Cuts a globe's surface into pieces of crust.
 * @param {THREE.BufferGeometry} source the globe as its model has it (left as it is)
 * @param {number} [pieces] how many
 * @param {number} [seed] for where the cuts fall: the same globe is cut the same way every time
 * @returns {{ geometry: THREE.BufferGeometry, middle: THREE.Vector3, radius: number, pieces: number }}
 *   the same surface, vertex for vertex where it was, as pieces that share no vertex - each
 *   with walls down to `CRUST_FLOOR` of the radius - and the attributes the breaking needs:
 *   `pieceCentre` (the point a piece turns about), `pieceSeed` (three random numbers a
 *   piece), `wall` (0 on the surface; on the walls how deep, `WALL_TOP` at the top edge to 1 at the foot). `pieces`: how many it really came to.
 */
export function shatterGlobe(source, pieces = PIECES, seed = 20261120) {
    const rng = createRng(seed);
    const position = source.getAttribute('position');
    if (!source.boundingBox) source.computeBoundingBox();
    const middle = source.boundingBox.getCenter(new THREE.Vector3());
    const size = source.boundingBox.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z) / 2;

    // Each triangle goes to the piece whose middle it is nearest (as directions from the planet's middle).
    const seeds = [];
    for (let piece = 0; piece < pieces; piece++) seeds.push(new THREE.Vector3(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1).normalize());
    const index = source.getIndex();
    const corners = index ? index.count : position.count;
    const cornerAt = (corner) => (index ? index.getX(corner) : corner);
    const point = (vertex, out) => out.fromBufferAttribute(position, vertex);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const towards = new THREE.Vector3();
    const groups = seeds.map(() => []);
    for (let corner = 0; corner + 2 < corners; corner += 3) {
        const triangle = [cornerAt(corner), cornerAt(corner + 1), cornerAt(corner + 2)];
        towards.copy(point(triangle[0], a)).add(point(triangle[1], b)).add(point(triangle[2], c)).divideScalar(3).sub(middle).normalize();
        let nearest = 0;
        let best = -Infinity;
        seeds.forEach((direction, piece) => {
            const close = direction.dot(towards);
            if (close > best) {
                best = close;
                nearest = piece;
            }
        });
        groups[nearest].push(triangle);
    }

    // The new vertices: for each, the vertex of the source it is a copy of, and what the breaking must know of it.
    const from = [];
    const moved = [];
    const centres = [];
    const random = [];
    const walls = [];
    const normals = [];
    const order = [];
    // Vertices at one place count as one (a globe's seam doubles them), to find a piece's own edge.
    const placeOf = (vertex) => {
        point(vertex, a);
        return `${Math.round((a.x - middle.x) / radius * 4096)},${Math.round((a.y - middle.y) / radius * 4096)},${Math.round((a.z - middle.z) / radius * 4096)}`;
    };
    let made = 0;
    for (const triangles of groups) {
        if (triangles.length === 0) continue;
        made += 1;
        const centre = new THREE.Vector3();
        for (const triangle of triangles) for (const vertex of triangle) centre.add(point(vertex, a));
        centre.divideScalar(triangles.length * 3);
        const numbers = [rng(), rng(), rng()];
        const add = (vertex, place = null, normal = null, depth = 0) => {
            from.push(vertex);
            moved.push(place);
            normals.push(normal);
            centres.push(centre);
            random.push(numbers);
            walls.push(depth);
            return from.length - 1;
        };
        const copies = new Map();
        const copyOf = (vertex) => {
            if (!copies.has(vertex)) copies.set(vertex, add(vertex));
            return copies.get(vertex);
        };
        const edges = new Map();
        for (const triangle of triangles) {
            order.push(copyOf(triangle[0]), copyOf(triangle[1]), copyOf(triangle[2]));
            for (let side = 0; side < 3; side++) {
                const start = triangle[side];
                const end = triangle[(side + 1) % 3];
                const key = [placeOf(start), placeOf(end)];
                // An edge two of the piece's triangles share is inside it; one that only one has is the piece's own edge.
                const twin = `${key[1]}|${key[0]}`;
                if (edges.has(twin)) edges.delete(twin);
                else edges.set(`${key[0]}|${key[1]}`, [start, end]);
            }
        }
        // A wall under each stretch of the piece's edge, down towards the planet's middle.
        for (const [start, end] of edges.values()) {
            point(start, a);
            point(end, b);
            const down = (top) => top.clone().sub(middle).multiplyScalar(CRUST_FLOOR).add(middle);
            const outwards = new THREE.Vector3().subVectors(b, a).cross(c.copy(a).add(b).multiplyScalar(0.5).sub(middle)).normalize();
            const top = [add(start, a.clone(), outwards, WALL_TOP), add(end, b.clone(), outwards, WALL_TOP)];
            const bottom = [add(start, down(a), outwards, 1), add(end, down(b), outwards, 1)];
            order.push(top[0], bottom[0], top[1], top[1], bottom[0], bottom[1]);
        }
    }

    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(source.attributes)) {
        const { itemSize } = attribute;
        // (Read and written as the values they stand for, whatever numbers the model stores them as.)
        const whole = /^skinIndex/.test(name);
        const copy = new THREE.BufferAttribute(new (whole ? Uint16Array : Float32Array)(from.length * itemSize), itemSize);
        for (let vertex = 0; vertex < from.length; vertex++) {
            for (let part = 0; part < itemSize; part++) copy.setComponent(vertex, part, attribute.getComponent(from[vertex], part));
            if (name === 'position' && moved[vertex]) copy.setXYZ(vertex, moved[vertex].x, moved[vertex].y, moved[vertex].z);
            if (name === 'normal' && normals[vertex]) copy.setXYZ(vertex, normals[vertex].x, normals[vertex].y, normals[vertex].z);
        }
        geometry.setAttribute(name, copy);
    }
    const flat = (vectors) => new Float32Array(vectors.flatMap((vector) => (vector.isVector3 ? [vector.x, vector.y, vector.z] : vector)));
    geometry.setAttribute('pieceCentre', new THREE.BufferAttribute(flat(centres), 3));
    geometry.setAttribute('pieceSeed', new THREE.BufferAttribute(flat(random), 3));
    geometry.setAttribute('wall', new THREE.BufferAttribute(new Float32Array(walls), 1));
    geometry.setIndex(order);
    geometry.boundingBox = source.boundingBox.clone();
    geometry.boundingSphere = source.boundingSphere?.clone() ?? null;
    return { geometry, middle, radius, pieces: made };
}

/**
 * The planet's own material, able to break: a copy that moves each piece of a shattered globe
 * (`shatterGlobe`) by the `uniforms` it is given, shows both faces of a piece, and makes the
 * walls black rock lit by the molten rock under them.
 */
function breakingMaterial(material, uniforms) {
    const copy = material.clone();
    copy.side = THREE.DoubleSide;
    copy.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
            .replace('#include <beginnormal_vertex>', `${VERTEX_MOTION}\n#include <beginnormal_vertex>\nobjectNormal = pieceTurn * objectNormal;`)
            .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = pieceTurn * ( ( transformed - pieceCentre ) * pieceSize ) + pieceCentre + pieceMoved;');
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
            // A piece's walls and its underside are bare rock, black from the heat...
            .replace('#include <map_fragment>', '#include <map_fragment>\nfloat breakBare = max( step( 0.01, vWall ), gl_FrontFacing ? 0.0 : 1.0 );\ndiffuseColor.rgb = mix( diffuseColor.rgb, breakRock, breakBare );')
            // ...and glow: the walls more the deeper down, the underside dully all over.
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += breakMolten * ( vWall * vWall * vWall * vWall * ( 0.3 + 0.7 * breakCracked ) + ( gl_FrontFacing ? 0.0 : 0.1 ) * ( 1.0 - step( 0.01, vWall ) ) );');
    };
    // (Its own program: three.js would otherwise share the unbroken material's.)
    copy.customProgramCacheKey = () => 'planet-breakup';
    return copy;
}

const CORE_VERTEX = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec3 vPlace;
    varying vec3 vNormalSeen;
    void main() {
        vPlace = position;
        vNormalSeen = normalize( normalMatrix * normal );
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
        #include <logdepthbuf_vertex>
    }
`;

/** Molten rock: bright where it wells up, crusted dark between, brightest at the edge where one looks along it. */
const CORE_FRAGMENT = /* glsl */ `
    #include <common>
    #include <logdepthbuf_pars_fragment>
    uniform sampler2D noiseMap;
    uniform vec3 molten;
    uniform float glow;
    uniform float time;
    varying vec3 vPlace;
    varying vec3 vNormalSeen;
    void main() {
        #include <logdepthbuf_fragment>
        vec3 p = normalize( vPlace );
        float wells = texture2D( noiseMap, p.xy * 0.035 + p.z * 0.021 + time * 0.0006 ).r;
        float veins = texture2D( noiseMap, p.zx * 0.09 - p.y * 0.05 - time * 0.0011 ).g;
        float heat = smoothstep( 0.3, 0.9, wells * 0.65 + veins * 0.5 );
        float edge = 1.0 - abs( vNormalSeen.z );
        gl_FragColor = vec4( molten * glow * ( 0.16 + 1.3 * heat + 0.35 * edge * edge ), 1.0 );
    }
`;

const scratchInverse = new THREE.Matrix4();
const scratchSize = new THREE.Vector3();
const scratchToHole = new THREE.Vector3();

/** The mesh under `root` that is the globe itself: the widest of the solid ones (cloud and air are see-through). Null if there is none. */
function globeOf(root) {
    let globe = null;
    let widest = 0;
    root.traverse((node) => {
        if (!node.isMesh || node.material?.transparent || !node.geometry?.getAttribute('position')) return;
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        node.geometry.boundingBox.getSize(scratchSize);
        const width = Math.max(scratchSize.x, scratchSize.y, scratchSize.z) * node.matrixWorld.getMaxScaleOnAxis();
        if (width > widest) {
            widest = width;
            globe = node;
        }
    });
    return globe;
}

/**
 * One planet's breaking. Made when the planet first starts to fall in; `begin` puts the
 * broken globe in the model's place, `update` moves it, `end` puts the model back as it was.
 */
export class PlanetBreakup {
    /**
     * @param {THREE.Object3D} root the planet's model, as it stands in the sky
     * @param {number} layer the layer its meshes are drawn on (its picture's own: effects/Impostor.js)
     */
    constructor(root, layer) {
        root.updateWorldMatrix(true, true);
        this.globe = globeOf(root);
        this.active = false;
        if (!this.globe) return;
        const { geometry, middle, radius } = shatterGlobe(this.globe.geometry);
        this.whole = { geometry: this.globe.geometry, material: this.globe.material };
        this.uniforms = {
            breakCracked: { value: 0 }, breakBroken: { value: 0 }, breakRadius: { value: radius }, breakMiddle: { value: middle },
            breakToHole: { value: new THREE.Vector3(0, 0, 1) }, breakRock: { value: WALL_ROCK }, breakMolten: { value: MOLTEN },
        };
        this.broken = { geometry, material: breakingMaterial(this.globe.material, this.uniforms) };
        this.core = new THREE.Mesh(
            new THREE.SphereGeometry(radius * CORE, 40, 20),
            new THREE.ShaderMaterial({
                vertexShader: CORE_VERTEX,
                fragmentShader: CORE_FRAGMENT,
                uniforms: { noiseMap: { value: noiseTexture() }, molten: { value: MOLTEN }, glow: { value: 1 }, time: { value: 0 } },
            }),
        );
        this.core.position.copy(middle);
        this.core.layers.set(layer);
        this.core.visible = false;
        this.radius = radius;
        this.middle = middle;
        // The planet's cloud and air: thinned as the crust goes, in copies of their materials (the model's own are shared).
        this.veils = [];
        root.traverse((node) => {
            if (node.isMesh && node !== this.globe && node.material?.transparent) this.veils.push({ mesh: node, whole: node.material, thinned: node.material.clone() });
        });
    }

    /** The broken globe takes the model's place (it looks no different until `update` says so). */
    begin() {
        if (!this.globe || this.active) return;
        this.active = true;
        this.globe.geometry = this.broken.geometry;
        this.globe.material = this.broken.material;
        this.globe.add(this.core);
        for (const veil of this.veils) veil.mesh.material = veil.thinned;
    }

    /**
     * @param {number} cracked 0..1 how far the cracks have opened
     * @param {number} broken 0..1 how far the crust has come apart
     * @param {THREE.Vector3} toHole unit direction of the hole (world)
     * @param {number} time seconds, for the molten rock's slow churning
     */
    update(cracked, broken, toHole, time) {
        if (!this.active) return;
        const { uniforms, globe, core } = this;
        uniforms.breakCracked.value = cracked;
        uniforms.breakBroken.value = broken;
        // The hole's direction as the globe's own vertices have it.
        scratchInverse.copy(globe.matrixWorld).invert();
        uniforms.breakToHole.value.copy(scratchToHole.copy(toHole).transformDirection(scratchInverse));
        // The core shows only through what has opened; bared, it is drawn off after the crust and dims.
        core.visible = cracked > 0 || broken > 0;
        const fallen = broken * broken;
        core.position.copy(this.middle).addScaledVector(uniforms.breakToHole.value, this.radius * FALL * 0.8 * fallen);
        core.scale.setScalar(1 - 0.55 * fallen);
        core.material.uniforms.glow.value = (0.45 + 0.55 * cracked) * (1 - 0.6 * fallen);
        core.material.uniforms.time.value = time;
        for (const veil of this.veils) veil.thinned.opacity = veil.whole.opacity * (1 - 0.5 * cracked) * (1 - broken);
    }

    /** The model is put back as it was. */
    end() {
        if (!this.active) return;
        this.active = false;
        this.globe.geometry = this.whole.geometry;
        this.globe.material = this.whole.material;
        this.globe.remove(this.core);
        for (const veil of this.veils) veil.mesh.material = veil.whole;
    }

    dispose() {
        this.end();
        if (!this.globe) return;
        this.broken.geometry.dispose();
        this.broken.material.dispose();
        this.core.geometry.dispose();
        this.core.material.dispose();
        for (const veil of this.veils) veil.thinned.dispose();
    }
}
