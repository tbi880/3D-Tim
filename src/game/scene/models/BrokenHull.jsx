import { useEffect, useMemo, useRef, useState } from 'react';
import { useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { bucketURL } from '../../../Settings';
import {
    HULL_END, blastLead, breakHeat, breakTime, breakupSeconds, cellCount, cellFade, cellFlight, lightsLeft, lingerSeconds, pieceCount, pieceMotion, scorch, wreckPlans,
} from '../effects/breakup.js';
import { fractureOf } from '../effects/hullFracture.js';
import { getModelInfo, useShipMaterials } from './ShipModel.jsx';
import { WRECK_FIRES, createBreakMaterial, setWreck, wreckVersionOf } from './wreckMaterials.js';

/** A deck of a wreck's laid-open insides is this share of the hull's size high (never to scale: a mothership would be a blur of lines). */
const DECK = 0.02;
/** Patches of burnt paint across a hull's size. */
const SCORCH_PATCHES = 4.5;
/** A hull whose pieces are not ready when it dies has this many milliseconds a frame spent on them until they are. */
const HURRY = 7;
/** A break shows this long before the great explosion opens the last of them. */
const OPENING = 0.06;
/** How hot the great explosion leaves every break (1: as hot as one just opened). */
const AFTERGLOW = 0.62;

/** The job of breaking up a ship's model (the same for every ship of its class, on every device). */
export function fractureFor(ship, scene) {
    return fractureOf(scene, cellCount(ship), pieceCount(ship), Math.round(ship.cls.radius));
}

/**
 * The wreck's version of each of the ships' materials that has been drawn once, and the one
 * material of a break's face: kept for good (a handful, for the whole game), so that the
 * programs they were drawn with are still there when a hull dies.
 */
const warmed = new WeakMap();
let warmBreak = null;
let warmShape = null;
/** A triangle too small to see, with everything on it that a hull's skin and a break's face are drawn from. */
function warmGeometry() {
    if (!warmShape) {
        warmShape = new THREE.BufferGeometry();
        const corners = new Float32Array([0, 0, 0, 1e-4, 0, 0, 0, 1e-4, 0]);
        warmShape.setAttribute('position', new THREE.BufferAttribute(corners, 3));
        warmShape.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
        warmShape.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
        warmShape.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9).fill(1), 3));
        warmShape.setAttribute('breakDepth', new THREE.BufferAttribute(new Float32Array(3), 1));
        warmShape.setAttribute('breakPlane', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    }
    return warmShape;
}
/** How many frames a material is drawn for to have its program made. */
const WARM_FRAMES = 3;

/**
 * Mounted with a living great hull, so that its end starts without a hitch: has its pieces
 * made ahead of time (a little each frame: ShipsLayer), and has what a wreck is drawn with
 * drawn once - on a speck inside the hull - so that the programs for it are made while
 * nothing is happening, not in the frame the hull dies.
 */
export function WreckReadier({ ship }) {
    const info = getModelInfo(ship.cls.model);
    const gltf = useGLTF(bucketURL + info.file, true, true);
    const materials = useShipMaterials();
    const [warming, setWarming] = useState(null);
    const frames = useRef(0);
    useEffect(() => {
        fractureFor(ship, gltf.scene);
        const fresh = [];
        gltf.scene.traverse((node) => {
            if (!node.isMesh) return;
            for (const material of [].concat(node.material)) {
                const drawn = materials.resolve(material, Boolean(info.solid));
                if (warmed.has(drawn)) continue;
                const version = wreckVersionOf(drawn, 1, 0);
                warmed.set(drawn, version);
                if (version) fresh.push(version);
            }
        });
        if (!warmBreak) {
            warmBreak = createBreakMaterial(1, 0);
            fresh.push(warmBreak);
        }
        frames.current = 0;
        setWarming(fresh.length > 0 ? fresh : null);
    }, [ship, gltf.scene, materials, info]);
    useFrame(() => {
        if (warming && ++frames.current > WARM_FRAMES) setWarming(null);
    });
    if (!warming) return null;
    return warming.map((material, index) => <mesh key={index} geometry={warmGeometry()} material={material} frustumCulled={false} />);
}

const scratchMotion = {};
const scratchFlight = {};
const scratchEuler = new THREE.Euler();
const scratchTurn = new THREE.Quaternion();
const scratchTumble = new THREE.Quaternion();
const scratchArm = new THREE.Vector3();
const scratchSwing = new THREE.Vector3();
const scratchPoint = new THREE.Vector3();

/**
 * A dying hull as its pieces (effects/breakup.js has the rules, effects/hullFracture.js makes
 * the pieces): drawn in place of the ship's model from the moment the pieces are there -
 * which, set together, are the model exactly, so nothing shows when one takes over from the
 * other. They then burn and go dark as one, come apart into the great pieces one at a time,
 * and in the great explosion fly apart cell by cell.
 *
 * `wreck` is what the wreck's owner says of it each frame (a ref's value):
 *   elapsed - seconds since the hull's death
 *   axis    - the line the pieces turn about, in the axes this is drawn in
 *   spin    - how the wreck as a whole is turning (that line times radians a second), in the same axes
 *   ready   - set true here once the pieces are there
 *   drawn   - set true here once they are being drawn (the whole model is then not)
 */
export default function BrokenHull({ ship, wreck }) {
    const info = getModelInfo(ship.cls.model);
    const gltf = useGLTF(bucketURL + info.file, true, true);
    const materials = useShipMaterials();
    const rootRef = useRef(null);
    const pivots = useRef([]);
    const job = useMemo(() => fractureFor(ship, gltf.scene), [ship, gltf.scene]);
    const [fracture, setFracture] = useState(() => (job.done ? job.result : null));

    const built = useMemo(() => {
        if (!fracture || fracture.cells.length < 2) return null;
        // Where the model sits in the ship's own axes (as ShipModel places it).
        const placed = new THREE.Matrix4().compose(
            new THREE.Vector3().fromArray(info.position ?? [0, 0, 0]),
            new THREE.Quaternion().setFromEuler(scratchEuler.fromArray(info.rotation ?? [0, 0, 0])),
            new THREE.Vector3().setScalar(info.scale ?? 1),
        );
        const seed = ((ship.id * 0.6180339887) % 1) * 40;
        const heart = fracture.centre.clone().applyMatrix4(placed);
        const groups = fracture.groups.map((group) => {
            const middle = group.centre.clone().applyMatrix4(placed);
            const away = middle.clone().sub(heart);
            return { middle, away: away.lengthSq() > 1e-6 ? away.normalize() : away.set(0, 1, 0) };
        });
        const pieces = groups.length;
        const seconds = breakupSeconds(ship);
        const made = [];
        /** The fires that light this wreck's skin (wreckMaterials.js `wreckVersionOf`): ExplosionsLayer's to write. */
        const fireLights = new Float32Array(WRECK_FIRES * 4);
        const cells = fracture.cells.map((cell, index) => {
            const object = cell.object.clone();
            const skins = [];
            const glows = [];
            const lamps = [];
            const versions = new Map();
            const versionOf = (material, node) => {
                const drawn = materials.resolve(material, Boolean(info.solid));
                if (!versions.has(drawn)) {
                    let version = wreckVersionOf(drawn, (SCORCH_PATCHES / fracture.radius) * node.matrix.getMaxScaleOnAxis(), seed, fireLights);
                    if (version) {
                        skins.push(version);
                    } else if (drawn.uniforms?.brightness) {
                        // Engines and light strips: they go out with the hull's lights.
                        version = drawn.clone();
                        glows.push({ material: version, full: drawn.uniforms.brightness.value });
                    }
                    if (version) made.push(version);
                    versions.set(drawn, version ?? drawn);
                }
                return versions.get(drawn);
            };
            object.traverse((node) => {
                if (!node.isMesh) return;
                node.material = Array.isArray(node.material) ? node.material.map((material) => versionOf(material, node)) : versionOf(node.material, node);
                const all = Array.isArray(node.material) ? node.material : [node.material];
                // (Beacons and whatever else has a material of its own kind: there while the lights are.)
                if (all.every((material) => !material.userData.wreck)) lamps.push(node);
            });
            const faceOf = (geometry) => {
                if (!geometry) return null;
                const material = createBreakMaterial(fracture.radius * DECK, seed);
                made.push(material);
                const mesh = new THREE.Mesh(geometry, material);
                mesh.visible = false;
                return mesh;
            };
            const group = cell.group;
            // When each of its breaks opens: its own piece's coming away, each neighbouring piece's, and the great explosion.
            const opens = [...new Set([group, ...cell.touches])].map((each) => breakTime(ship, each, pieces));
            opens.push(seconds);
            return {
                object, skins, glows, lamps, group, weight: cell.weight, opens, firstOpens: Math.min(...opens),
                outer: faceOf(cell.faces), inner: faceOf(cell.innerFaces),
                middle: cell.centre.clone().applyMatrix4(placed), burnt: false, gone: 0,
                flown: false, start: new THREE.Vector3(), velocity: new THREE.Vector3(), axis: new THREE.Vector3(1, 0, 0), tumble: 0,
            };
        });
        // The great explosion burns up what is nearest it.
        const nearest = cells.map((cell, index) => index).sort((a, b) => cells[a].middle.distanceToSquared(heart) - cells[b].middle.distanceToSquared(heart));
        const consumed = Math.min(cells.length - 2, cells.length >= HULL_END.hugeCells ? HULL_END.hugeConsumed : HULL_END.consumed);
        for (let n = 0; n < consumed; n++) cells[nearest[n]].burnt = true;

        // Where each great piece breaks from the rest: the middle of the faces its cells share with other pieces, and a few places along them.
        const breaks = [];
        for (let g = 1; g < pieces; g++) {
            const places = [];
            const middle = new THREE.Vector3();
            for (const index of fracture.groups[g].cells) {
                const faces = fracture.cells[index].faces;
                if (!faces) continue;
                const corners = faces.index;
                const stride = Math.max(1, Math.floor(corners.count / 24));
                for (let n = 0; n < corners.count; n += stride) {
                    const place = new THREE.Vector3().fromBufferAttribute(faces.attributes.position, corners.getX(n)).applyMatrix4(placed);
                    places.push(place);
                    middle.add(place);
                }
            }
            if (places.length === 0) places.push(groups[g].middle.clone().lerp(heart, 0.5));
            else middle.divideScalar(places.length);
            if (places.length === 1) middle.copy(places[0]);
            const along = [0.21, 0.55, 0.83].map((share) => places[Math.floor(share * places.length)]);
            breaks.push({ at: breakTime(ship, g, pieces), place: middle, along });
        }
        breaks.sort((a, b) => a.at - b.at);
        return { cells, groups, heart, breaks, made, seconds, pieces, fireLights };
    }, [fracture, materials, info, ship]);

    useEffect(() => {
        const state = wreck.current;
        if (!built) return undefined;
        state.ready = true;
        const { cells, heart, breaks, fireLights } = built;
        // What the fire needs to know of it (ExplosionsLayer): where and when it breaks, and where a place on the hull has got to.
        wreckPlans.set(ship, {
            breaks,
            heart,
            fireLights,
            /** Moves `point` (the ship's own axes) with the piece it is on; false if that piece is no longer there. */
            carry(point) {
                let best = 0;
                let least = Infinity;
                for (let n = 0; n < cells.length; n++) {
                    const distance = cells[n].middle.distanceToSquared(point);
                    if (distance < least) {
                        least = distance;
                        best = n;
                    }
                }
                const pivot = pivots.current[best];
                if (!pivot) return true;
                point.sub(cells[best].middle).applyQuaternion(pivot.quaternion).add(pivot.position);
                return cells[best].gone < 0.5;
            },
            /** Each cell as it flies: where it is (the ship's axes it died in), its share of the hull, how far gone from sight. */
            flying: cells.map((cell, index) => ({
                get position() { return pivots.current[index]?.position ?? cell.middle; },
                get gone() { return cell.gone; },
                weight: cell.weight,
                burnt: cell.burnt,
            })),
        });
        return () => {
            state.ready = false;
            state.drawn = false;
            wreckPlans.delete(ship);
            for (const material of built.made) material.dispose();
        };
    }, [built, wreck, ship]);

    useFrame(() => {
        if (!fracture) {
            // Not broken up in time (a model that had only just come in): done now, a few milliseconds a frame.
            if (job.step(HURRY)) setFracture(job.result);
            return;
        }
        const root = rootRef.current;
        if (!root || !built) return;
        const { elapsed, axis, spin } = wreck.current;
        const { cells, groups, heart, seconds, pieces } = built;
        const after = Math.max(0, elapsed - seconds);
        const lights = lightsLeft(ship, elapsed);
        const burn = scorch(ship, elapsed);
        // (Firelight is never steady.)
        const ember = (after > 0 ? Math.max(0, 1 - after / lingerSeconds(ship)) ** 1.4 : Math.min(1, elapsed / 1.2)) * (0.86 + 0.14 * Math.sin(elapsed * 9.1 + ship.id) * Math.sin(elapsed * 5.3));
        // (The fires inside the wreck burn on after the great explosion for as long as its pieces are there to be seen, dying down.)
        const fires = after > 0 ? Math.max(0, 1 - after / lingerSeconds(ship)) ** 1.2 : 1;
        const frameTurn = spin.length();

        cells.forEach((cell, index) => {
            const pivot = pivots.current[index];
            if (!pivot) return;
            const group = groups[cell.group];
            const breaksAt = breakTime(ship, cell.group, pieces);
            const gone = cellFade(ship, index, cell.burnt, after);
            cell.gone = gone;
            pivot.visible = gone < 0.995;
            if (!pivot.visible) return;

            // Its great piece: turning about the wreck's line, at its own rate, and drawing away.
            const motion = pieceMotion(ship, cell.group, pieces, elapsed - breaksAt, scratchMotion);
            scratchTurn.setFromAxisAngle(axis, motion.turn);
            if (after <= 0) {
                pivot.position.copy(cell.middle).sub(group.middle).applyQuaternion(scratchTurn).add(group.middle).addScaledVector(group.away, motion.drift);
                pivot.quaternion.copy(scratchTurn);
            } else {
                if (!cell.flown) {
                    // The great explosion: from where it then was, with all the going it then had, and thrown out besides.
                    cell.flown = true;
                    const then = pieceMotion(ship, cell.group, pieces, seconds - breaksAt, scratchMotion);
                    const turnThen = scratchTumble.setFromAxisAngle(axis, then.turn);
                    scratchArm.copy(cell.middle).sub(group.middle).applyQuaternion(turnThen);
                    cell.start.copy(scratchArm).add(group.middle).addScaledVector(group.away, then.drift);
                    const each = pieceMotion(ship, cell.group, pieces, 1, scratchMotion);
                    cell.velocity.copy(group.away).multiplyScalar(each.drift);
                    // (What turning gives a thing at arm's length: its piece's turning about the piece's middle, the wreck's about the wreck's.)
                    cell.velocity.add(scratchSwing.copy(axis).multiplyScalar(each.turn).cross(scratchArm));
                    cell.velocity.add(scratchSwing.copy(spin).cross(cell.start));
                    const flight = cellFlight(ship, index, cells.length, cell.weight, 1, scratchFlight, cell.axis);
                    scratchPoint.copy(cell.start).sub(heart);
                    if (scratchPoint.lengthSq() < 1e-6) scratchPoint.copy(cell.axis);
                    cell.velocity.addScaledVector(scratchPoint.normalize(), flight.thrown);
                    // (The way the blast flings it, and how fast it then flies on that way: `blastLead`.)
                    cell.blast = (cell.blast ?? new THREE.Vector3()).copy(scratchPoint).multiplyScalar(flight.thrown);
                    cell.tumble = flight.tumble;
                }
                // Flung apart in the blast's first moments, then flying on steadily.
                pivot.position.copy(cell.start).addScaledVector(cell.velocity, after).addScaledVector(cell.blast, blastLead(after));
                // Still turning as its piece was and as the wreck was, and now tumbling too.
                pivot.quaternion.setFromAxisAngle(cell.axis, cell.tumble * after).multiply(scratchTurn);
                if (frameTurn > 1e-6) pivot.quaternion.premultiply(scratchTumble.setFromAxisAngle(scratchSwing.copy(spin).divideScalar(frameTurn), frameTurn * after));
            }

            // How it looks: burnt, dark, and at the end fading from sight.
            for (const skin of cell.skins) setWreck(skin, gone, cell.burnt && after > 0 ? 1 : burn, lights, ember);
            for (const glow of cell.glows) glow.material.uniforms.brightness.value = glow.full * Math.max(0.015, lights);
            for (const lamp of cell.lamps) lamp.visible = lights > 0.5;
            // (The last of `opens` is the great explosion: it heats every break again, though not as the break's own opening did.)
            let heat = after > 0 ? AFTERGLOW * breakHeat(after) : 0;
            for (let n = cell.opens.length - 2; n >= 0; n--) heat = Math.max(heat, breakHeat(elapsed - cell.opens[n]));
            if (cell.outer) {
                cell.outer.visible = elapsed >= cell.firstOpens - HULL_END.crack;
                setWreck(cell.outer.material, gone, heat, fires, elapsed);
            }
            if (cell.inner) {
                cell.inner.visible = elapsed >= seconds - OPENING;
                setWreck(cell.inner.material, gone, heat, fires, elapsed);
            }
        });
        root.visible = true;
        wreck.current.drawn = true;
    });

    if (!built) return null;
    return (
        <group ref={rootRef} visible={false}>
            {built.cells.map((cell, index) => (
                <group key={index} ref={(group) => { pivots.current[index] = group; }} position={cell.middle}>
                    <group position={[-cell.middle.x, -cell.middle.y, -cell.middle.z]}>
                        <group position={info.position ?? [0, 0, 0]} rotation={info.rotation ?? [0, 0, 0]} scale={info.scale ?? 1}>
                            <primitive object={cell.object} />
                            {cell.outer && <primitive object={cell.outer} />}
                            {cell.inner && <primitive object={cell.inner} />}
                        </group>
                    </group>
                </group>
            ))}
        </group>
    );
}
