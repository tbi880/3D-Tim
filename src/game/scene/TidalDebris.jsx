import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GAME_EVENTS } from '../core/EventBus.js';
import { cameraModeOf } from '../xr/vrState.js';
import layout from './cockpitLayout.json';
import { canopyPoint } from './effects/canopyCracks.js';
import { ParticleSystem } from './effects/ParticleSystem.js';
import { COCKPIT_EYE, viewPose } from './viewPose.js';

/**
 * What a black hole tears loose, where the pilot is (multiplayer: the planet they are at is
 * falling in - World `tide`): rock and wreckage streaming past the ship towards the hole, and
 * now and then a piece of it striking the pilot's own hull (state/TidalDamage.js throws those
 * and says when they land; nothing of it is simulated, and nobody else sees it).
 *
 *  - The stream: a few dozen tumbling pieces round the ship, all going the hole's way, more
 *    of them the harder the pull. One draw call.
 *  - A strike: one piece comes straight for the ship - in the first-person view at the very
 *    spot of the canopy it will crack - strikes in a burst of sparks, and glances off. These
 *    ride with the ship (they are drawn in its own axes), so they meet it however it flies.
 *    One draw call for the pieces, one for the sparks; nothing while none is flying.
 */

const STREAM_PIECES = 36;
/** The stream is this much of the pull away from showing at all, and at its thickest (World `tide.strain`). */
const STREAM_FROM = 0.12;
const STREAM_FULL = 0.6;
/** Pieces of the stream are kept within this far of the ship along the hole's line (metres), and between these distances off it. */
const STREAM_REACH = 700;
const STREAM_OFF = [28, 260];
/** Metres a second they fall at, and their size (metres across, mostly small). */
const STREAM_SPEED = [140, 380];
const STREAM_SIZE = [0.5, 3.4];

const STRIKE_PIECES = 6;
/** Metres a second a piece that strikes the ship closes on it, and the seconds its glancing off is shown. */
const STRIKE_SPEED = 230;
const GLANCE_SECONDS = 1.1;
/** How large the piece is (metres across): one that opens a stage of cracks, one that chips the canopy, one that strikes the hull elsewhere. */
const BLOW_SIZE = 1.1;
const CHIP_SIZE = 0.42;
const HULL_SIZE = 1.0;
const MAX_SPARKS = 400;
const SPARK_COLORS = [new THREE.Color('#ffffff'), new THREE.Color('#ffe2a0'), new THREE.Color('#ffae4a'), new THREE.Color('#ff7a2e')].map((color) => color.multiplyScalar(1.7));
const FLASH_COLORS = [new THREE.Color('#fff4dc').multiplyScalar(2.4)];

const CABIN_SCALE = layout.cabinScale;
const scratchMatrix = new THREE.Matrix4();
const scratchPosition = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchScale = new THREE.Vector3();
const scratchHole = new THREE.Vector3();
const scratchAcross = new THREE.Vector3();
const scratchSpin = new THREE.Quaternion();
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

/** A lump of rock: a twenty-sided ball knocked out of shape, flat faced. */
function createRockGeometry() {
    const geometry = new THREE.IcosahedronGeometry(0.5, 0);
    const position = geometry.getAttribute('position');
    // The same corner must move the same way on every face that shares it.
    const pushed = new Map();
    for (let i = 0; i < position.count; i++) {
        const key = `${position.getX(i).toFixed(3)},${position.getY(i).toFixed(3)},${position.getZ(i).toFixed(3)}`;
        if (!pushed.has(key)) pushed.set(key, 0.62 + ((pushed.size * 0.37) % 1) * 0.6);
        const push = pushed.get(key);
        position.setXYZ(i, position.getX(i) * push, position.getY(i) * push, position.getZ(i) * push);
    }
    geometry.computeVertexNormals();
    return geometry;
}

const createRockMaterial = () => new THREE.MeshStandardMaterial({ color: '#5b5046', roughness: 0.92, metalness: 0.15, flatShading: true, emissive: '#170d07' });

const between = ([least, most]) => least + (most - least) * Math.random();

/** Puts a piece of the stream somewhere upstream of the ship (or anywhere along the stream, the first time). */
function restart(piece, ship, hole, anywhere) {
    // Any direction square to the hole's line.
    scratchAcross.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).addScaledVector(hole, -scratchAcross.dot(hole));
    if (scratchAcross.lengthSq() < 1e-4) scratchAcross.set(hole.y, hole.z, hole.x).addScaledVector(hole, -scratchAcross.dot(hole));
    scratchAcross.normalize().multiplyScalar(between(STREAM_OFF));
    const along = anywhere ? (Math.random() * 2 - 1) * STREAM_REACH : -STREAM_REACH * (0.75 + 0.25 * Math.random());
    piece.position.copy(ship.position).add(scratchAcross).addScaledVector(hole, along);
    piece.speed = between(STREAM_SPEED);
    const size = STREAM_SIZE[0] + (STREAM_SIZE[1] - STREAM_SIZE[0]) * Math.random() ** 2.4;
    piece.scale.set(size, size * (0.55 + 0.45 * Math.random()), size * (0.5 + 0.5 * Math.random()));
    piece.axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    piece.rate = (Math.random() - 0.5) * 3.2;
    piece.shown = true;
}

export default function TidalDebris({ session }) {
    const streamRef = useRef(null);
    const frameRef = useRef(null);
    const strikesRef = useRef(null);
    const geometry = useMemo(createRockGeometry, []);
    const material = useMemo(createRockMaterial, []);
    const sparks = useMemo(() => new ParticleSystem(MAX_SPARKS, { drag: 1.6 }), []);
    const state = useRef(null);
    state.current ??= {
        stream: Array.from({ length: STREAM_PIECES }, () => ({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(), axis: new THREE.Vector3(1, 0, 0), rate: 0, speed: 0, shown: false })),
        flowing: false,
        /** Pieces on their way to the ship or glancing off it, in the ship's own axes. */
        strikes: [],
    };
    useEffect(() => () => {
        geometry.dispose();
        material.dispose();
        sparks.dispose();
    }, [geometry, material, sparks]);

    useEffect(() => {
        const { world } = session;
        const local = state.current;
        const offs = [
            world.events.on(GAME_EVENTS.TIDE_INCOMING, ({ strike }) => {
                const ship = world.player;
                if (!ship || local.strikes.length >= STRIKE_PIECES) return;
                const seated = cameraModeOf(session) !== 'chase';
                const target = new THREE.Vector3();
                const from = new THREE.Vector3();
                let size = strike.stage > 0 ? BLOW_SIZE : strike.glass ? CHIP_SIZE : HULL_SIZE;
                if (strike.glass && seated) {
                    // The very spot of the canopy it will crack, and it comes more or less down the pilot's line of sight to it.
                    canopyPoint(strike.spot[0], strike.spot[1], target).multiplyScalar(CABIN_SCALE);
                    from.copy(target).normalize();
                    from.x += (Math.random() - 0.5) * 0.5;
                    from.y += (Math.random() - 0.5) * 0.5;
                    from.normalize();
                    target.addScaledVector(from, size * 0.5).add(COCKPIT_EYE);
                } else {
                    // Somewhere on the hull (the canopy, for one that will chip it), from up the stream.
                    const reach = ship.radius ?? 9;
                    if (strike.glass) target.copy(COCKPIT_EYE).add(scratchPosition.set(Math.random() - 0.5, 0.6 + Math.random() * 0.4, Math.random() - 0.5));
                    else target.set((Math.random() - 0.5) * reach * 0.8, reach * (0.08 + Math.random() * 0.18), (Math.random() - 0.5) * reach * 1.3);
                    from.copy(world.singularity.direction).negate().applyQuaternion(scratchQuaternion.copy(ship.quaternion).invert());
                    from.x += (Math.random() - 0.5) * 0.9;
                    from.y += Math.random() * 0.7;
                    from.z += (Math.random() - 0.5) * 0.9;
                    from.normalize();
                    // Seen from behind the ship the pieces are small in the picture: a little larger than life.
                    if (!seated) size *= 1.5;
                }
                local.strikes.push({
                    strike, target, from, size, seated, landed: false, left: GLANCE_SECONDS,
                    position: new THREE.Vector3(), velocity: new THREE.Vector3(),
                    axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(), turn: 0, rate: 4 + Math.random() * 8,
                    shape: new THREE.Vector3(1, 0.6 + 0.4 * Math.random(), 0.55 + 0.45 * Math.random()),
                });
            }),
            world.events.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => {
                const piece = local.strikes.find((entry) => entry.strike === strike);
                if (!piece) return;
                piece.landed = true;
                piece.position.copy(piece.target);
                // It glances off: back the way it came, but slower and to one side.
                piece.velocity.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.8).add(piece.from).normalize()
                    .multiplyScalar(STRIKE_SPEED * (piece.seated ? 0.07 : 0.16));
                piece.rate *= 2;
                // Sparks only where the pilot can see them struck: at the canopy, or anywhere on the hull seen from outside.
                if (piece.seated && !strike.glass) return;
                const near = piece.seated ? 1 : 5;
                sparks.emit(piece.target, { count: 2, speed: 0.1, life: 0.1, size: 0.5 * near * (0.6 + strike.strength), colors: FLASH_COLORS });
                sparks.emit(piece.target, {
                    count: Math.round(26 + 70 * strike.strength), speed: 7 * near, life: 0.55, size: 0.028 * near,
                    colors: SPARK_COLORS, direction: piece.from, spread: 0.9,
                });
            }),
            world.events.on(GAME_EVENTS.SECTOR_CHANGED, () => {
                sparks.clear();
                local.strikes.length = 0;
                local.flowing = false;
            }),
        ];
        return () => offs.forEach((off) => off());
    }, [session, sparks]);

    useFrame(() => {
        const { world, effectsDelta: dt } = session;
        const local = state.current;
        const stream = streamRef.current;
        const frame = frameRef.current;
        const strikes = strikesRef.current;
        const ship = world.player;
        if (!stream || !frame || !strikes) return;

        // ---- The stream --------------------------------------------------------------------
        const flow = ship ? THREE.MathUtils.clamp((world.tide.strain - STREAM_FROM) / (STREAM_FULL - STREAM_FROM), 0, 1) : 0;
        if (flow <= 0) {
            if (local.flowing) {
                local.flowing = false;
                for (const piece of local.stream) piece.shown = false;
            }
            stream.visible = false;
        } else {
            const hole = scratchHole.copy(world.singularity.direction).normalize();
            const wanted = Math.round(STREAM_PIECES * flow);
            for (let i = 0; i < STREAM_PIECES; i++) {
                const piece = local.stream[i];
                if (!piece.shown) {
                    // A piece joins the stream far up it; all of them at once only when the stream is first seen thick already.
                    if (i < wanted) restart(piece, ship, hole, !local.flowing && flow > 0.5);
                } else {
                    piece.position.addScaledVector(hole, piece.speed * dt);
                    piece.quaternion.premultiply(scratchSpin.setFromAxisAngle(piece.axis, piece.rate * dt));
                    scratchPosition.copy(piece.position).sub(ship.position);
                    const along = scratchPosition.dot(hole);
                    if (along > STREAM_REACH || scratchPosition.lengthSq() > (STREAM_REACH * 1.5) ** 2) {
                        if (i < wanted) restart(piece, ship, hole, false);
                        else piece.shown = false;
                    }
                }
                stream.setMatrixAt(i, piece.shown ? scratchMatrix.compose(piece.position, piece.quaternion, piece.scale) : HIDDEN);
            }
            local.flowing = true;
            stream.instanceMatrix.needsUpdate = true;
            stream.visible = true;
        }

        // ---- The pieces that strike the ship, and their sparks -------------------------------
        const busy = local.strikes.length > 0;
        if (ship) {
            frame.position.copy(ship.position);
            frame.quaternion.copy(ship.quaternion);
        }
        strikes.visible = busy && Boolean(ship?.alive);
        if (busy) {
            for (let i = local.strikes.length - 1; i >= 0; i--) {
                const piece = local.strikes[i];
                if (piece.landed) {
                    piece.left -= dt;
                    piece.position.addScaledVector(piece.velocity, dt);
                    if (piece.left <= 0) {
                        local.strikes.splice(i, 1);
                        continue;
                    }
                } else {
                    // The damage keeps its time: it is where that leaves it on its line to the ship.
                    piece.position.copy(piece.target).addScaledVector(piece.from, STRIKE_SPEED * Math.max(0, piece.strike.lands));
                }
                piece.turn += piece.rate * dt;
            }
            for (let i = 0; i < STRIKE_PIECES; i++) {
                const piece = local.strikes[i];
                if (!piece) {
                    strikes.setMatrixAt(i, HIDDEN);
                    continue;
                }
                // Glancing off, it is lost to sight by shrinking away rather than by popping out.
                const size = piece.size * (piece.landed ? Math.min(1, piece.left / (GLANCE_SECONDS * 0.4)) : 1);
                scratchScale.copy(piece.shape).multiplyScalar(size);
                strikes.setMatrixAt(i, scratchMatrix.compose(piece.position, scratchQuaternion.setFromAxisAngle(piece.axis, piece.turn), scratchScale));
            }
            strikes.instanceMatrix.needsUpdate = true;
        }
        sparks.setPixelScale(viewPose.pixelHeight, viewPose.fov);
        if (dt > 0) sparks.update(dt);
    });

    return (
        <>
            <instancedMesh ref={streamRef} args={[geometry, material, STREAM_PIECES]} frustumCulled={false} visible={false} />
            <group ref={frameRef}>
                <instancedMesh ref={strikesRef} args={[geometry, material, STRIKE_PIECES]} frustumCulled={false} visible={false} />
                <points geometry={sparks.geometry} material={sparks.material} frustumCulled={false} renderOrder={4} />
            </group>
        </>
    );
}
