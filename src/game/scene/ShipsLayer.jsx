import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FACTION } from '../config/gameConfig.js';
import { TIDE_STRESS } from '../config/tidalStress.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { forwardOf } from '../core/math.js';
import { areHostile } from '../core/systems/damage.js';
import { BREAK_APART, breakupPose, breakupSeconds, breaksApartAt, pieceCount, wreckTurn } from './effects/breakup.js';
import { ExhaustPlume } from './effects/ExhaustPlume.js';
import { seenFromInside } from './effects/impactPoint.js';
import { leapDistance } from './effects/EquipmentEffects.js';
import { INSIDE_SCALE, ShieldShell, shieldExtent, shieldShells } from './effects/ShieldShell.js';
import { EQUIPMENT_LOOK } from '../config/shipEffects.js';
import { WARP_IN_DISTANCE, WARP_STRETCH, warpDisplacement } from './effects/warpPath.js';
import { useGameStore } from '../state/gameStore.js';
import GatePortal from './models/GatePortal.jsx';
import BrokenHull from './models/BrokenHull.jsx';
import ShipModel, { ModelErrorBoundary, getModelInfo } from './models/ShipModel.jsx';
import { cameraModeOf } from '../xr/vrState.js';

const HALF_PI = Math.PI / 2;

const FACTION_COLORS = Object.freeze({
    [FACTION.DAWN]: { shield: '#59c8ff', engine: '#7fdcff' },
    [FACTION.UMBRA]: { shield: '#d04dff', engine: '#ff5c8f' },
    [FACTION.NEUTRAL]: { shield: '#ffffff', engine: '#ffd36b' },
    [FACTION.PIRATE]: { shield: '#ffb347', engine: '#ffc56b' },
});

const scratchForward = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchInverse = new THREE.Quaternion();

/**
 * A black hole bearing down on the place (World `tide`, multiplayer): every hull there is
 * drawn out along the line to the hole - this much longer at full strain, and this much of
 * its width gone. A small hull shudders too: thrown this share of its size out of place, and
 * never less than this many metres, several times a second. A great one (`TIDE_STRESS.adrift.hull`
 * metres and more: a frigate, a mothership, a station) never does - nothing that size shakes
 * so; the pull turns it over instead, and that is the ship's own turning, not drawn here
 * (core/systems/tidalStress.js `updateAdrift`). Not a hull whose pilot's gravity shield is on
 * (`tideProof`). A station is only drawn out once the planet is being torn away (`tide.ripped`):
 * while it can still be docked at, its dock must be where it is drawn. Only a picture: nothing
 * is hit or docked by it.
 */
const TIDE_STRETCH = 0.6;
const TIDE_THINNING = 0.2;
const TIDE_SHUDDER = 0.012;
const TIDE_SHUDDER_LEAST = 0.5;
const TIDE_SHUDDER_BEAT = 43;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const scratchOffset = new THREE.Vector3();

/**
 * Draws a hull as the black hole's pull has it: `group` (at the ship's place, turned as the
 * ship) is turned to point at the hole and stretched that way, and `hull` inside it turned
 * back so the ship still faces as it does. A part bolted to another ship (a turret) is moved
 * with that ship's stretched skin, so it stays on it.
 * @param {number} time the world's clock: what the shudder is timed by (a paused world's hulls hold still)
 * @param {THREE.Quaternion} [facing] how the hull is turned, when that is not the ship's own heading (a wreck that has started to tumble)
 */
function applyTide(group, hull, ship, world, time, facing = ship.quaternion) {
    const { tide } = world;
    const root = ship.parent ?? ship;
    const strain = root.tideProof ? 0 : tide.strain;
    const stretch = strain <= 0 ? 0 : TIDE_STRETCH * (root.cls.kind === 'station' ? tide.ripped : strain ** 1.5);
    if (stretch > 0) {
        const toHole = world.singularity.direction;
        const along = 1 + stretch;
        const across = 1 - (TIDE_THINNING / TIDE_STRETCH) * stretch;
        group.quaternion.setFromUnitVectors(Z_AXIS, toHole);
        hull.quaternion.copy(group.quaternion).invert().multiply(facing);
        group.scale.set(across, across, along);
        hull.userData.drawnOut = true;
        if (ship.parent) {
            const offset = scratchOffset.copy(ship.position).sub(root.position);
            const out = offset.dot(toHole);
            group.position.copy(root.position).addScaledVector(offset, across).addScaledVector(toHole, out * (along - across));
        }
    } else if (hull.userData.drawnOut) {
        hull.quaternion.identity();
        hull.userData.drawnOut = false;
    }
    if (strain <= 0 || root.boundingRadius >= TIDE_STRESS.adrift.hull) return;
    // The whole ship shakes as one: its parts by what the hull they ride on shakes by.
    const shudder = Math.max(TIDE_SHUDDER_LEAST, root.boundingRadius * TIDE_SHUDDER) * strain;
    const beat = time * TIDE_SHUDDER_BEAT + root.id * 1.7;
    group.position.x += Math.sin(beat) * shudder;
    group.position.y += Math.sin(beat * 1.31 + 2) * shudder;
    group.position.z += Math.sin(beat * 0.83 + 4) * shudder;
}

/** The pilot's own cloaked hull is drawn while sin(9 t) is above this: a fifth of a second in every 0.7. */
const CLOAK_SHIMMER = 0.55;

// A unit cone with its base at the origin and its tip at +Z: scaled into an exhaust plume.
let plumeGeometry = null;
function getPlumeGeometry() {
    plumeGeometry ??= new THREE.ConeGeometry(1, 1, 10, 1, true).rotateX(HALF_PI).translate(0, 0, 0.5);
    return plumeGeometry;
}

/**
 * The shield around a ship: nothing to see until it is hit, then a patch of honeycomb
 * flares where the hit landed (effects/ShieldShell.js). ShipsLayer feeds it the hits.
 * The pilot's own is seen from inside it in the cockpit views: its inner face, drawn larger.
 */
function Shield({ ship, session }) {
    const world = session.world;
    const meshRef = useRef(null);
    const scale = useMemo(() => shieldExtent(ship), [ship]);
    const shell = useMemo(() => new ShieldShell(FACTION_COLORS[ship.faction].shield, scale), [ship, scale]);

    useEffect(() => {
        shieldShells.set(ship, shell);
        return () => {
            shieldShells.delete(ship);
            shell.dispose();
        };
    }, [ship, shell]);

    useFrame(() => {
        const mesh = meshRef.current;
        if (!mesh) return;
        mesh.visible = shell.update(world.time);
        if (!mesh.visible) return;
        const inside = seenFromInside(session, ship);
        mesh.material = inside ? shell.insideMaterial : shell.material;
        mesh.scale.fromArray(scale).multiplyScalar(inside ? INSIDE_SCALE : 1);
    });

    return (
        <mesh ref={meshRef} scale={scale} material={shell.material} visible={false}>
            <sphereGeometry args={[1, 40, 28]} />
        </mesh>
    );
}

/** Shader-drawn exhaust for every engine of a ship, as one mesh (effects/ExhaustPlume.js). */
function Exhaust({ engines, faction, ship, session }) {
    const plume = useMemo(() => new ExhaustPlume(engines, FACTION_COLORS[faction].engine), [engines, faction]);
    useEffect(() => () => plume.dispose(), [plume]);

    useFrame(() => {
        const thrust = ship.cls.maxSpeed > 0 ? Math.min(1, ship.velocity.length() / ship.cls.maxSpeed) : 0.2;
        plume.update(ship.powerless ? 0 : 0.12 + thrust * 0.88, session.world.time, session.effectsDelta);
    });

    return <primitive object={plume.mesh} />;
}

/**
 * Glowing cones whose length follows the thrust (0..~1.6), for a player ship model that
 * lists `engines` instead of carrying its own animated flames.
 */
function EnginePlumes({ engines, faction, getThrust }) {
    const groupRef = useRef(null);
    const geometry = getPlumeGeometry();

    useFrame(({ clock }) => {
        const group = groupRef.current;
        if (!group) return;
        const thrust = getThrust();
        // (Nothing left to burn, or a wreck: no flame at all.)
        group.visible = thrust > 0;
        const flicker = 1 + 0.08 * Math.sin(clock.elapsedTime * 40);
        for (let i = 0; i < group.children.length; i++) {
            const radius = engines[i][3];
            group.children[i].scale.set(radius * 0.85, radius * 0.85, radius * (1.2 + thrust * 6) * flicker);
        }
    });

    return (
        <group ref={groupRef}>
            {engines.map(([x, y, z], index) => (
                <mesh key={index} position={[x, y, z]} geometry={geometry}>
                    <meshBasicMaterial
                        color={FACTION_COLORS[faction].engine}
                        transparent
                        opacity={0.55}
                        blending={THREE.AdditiveBlending}
                        depthWrite={false}
                        side={THREE.DoubleSide}
                        toneMapped={false}
                    />
                </mesh>
            ))}
        </group>
    );
}

/**
 * Moves a ship's view for warp arrival / departure: the hull is stretched into a streak
 * that decelerates into (or accelerates away from) its real position.
 */
function applyWarpTransform(group, streak, ship) {
    // Arriving: comes in from far behind along its own heading. Leaving: leaps forward.
    const displacement = warpDisplacement(ship);
    group.position.copy(ship.position);
    if (displacement === 0) {
        group.scale.setScalar(1);
        streak.visible = false;
        return;
    }
    const amount = Math.abs(displacement);
    forwardOf(ship.quaternion, scratchForward);
    group.position.addScaledVector(scratchForward, displacement * WARP_IN_DISTANCE);
    group.scale.set(1, 1, 1 + amount * WARP_STRETCH);
    streak.visible = true;
    streak.material.opacity = Math.min(1, amount * 3);
}

/**
 * Thrust of a player-flown ship, for the flames its model carries: 0.15 idle .. 1 at top
 * speed .. 1.6 on the afterburner (coasting down from a burn stays capped there).
 */
function pilotThrust(ship) {
    if (!ship?.alive || ship.powerless) return 0;
    return ship.boosting ? 1.6 : Math.min(1.6, 0.15 + (ship.speed / ship.cls.maxSpeed) * 0.85);
}

/** One ship: follows its simulation entity, with engine exhaust, shield and warp streak. */
function ShipView({ ship, session }) {
    const world = session.world;
    const groupRef = useRef(null);
    const hullRef = useRef(null);
    const streakRef = useRef(null);
    const info = getModelInfo(ship.cls.model);
    // Another player's ship (multiplayer): its model has its own flames, driven like the local ship's.
    const getThrust = ship.isPlayer ? () => pilotThrust(ship) : null;

    useFrame(() => {
        const group = groupRef.current;
        if (!group) return;
        // A cloaked ship is seen by its own side only.
        group.visible = !(ship.cloaked && world.player && areHostile(world.player, ship));
        if (!group.visible) return;
        group.quaternion.copy(ship.quaternion);
        applyWarpTransform(group, streakRef.current, ship);
        if (warpDisplacement(ship) === 0) applyTide(group, hullRef.current, ship, world, world.time);
    });

    const streakWidth = ship.boundingRadius * 0.12;

    return (
        <group ref={groupRef}>
          {/* The hull as the ship turns it; the group round it is what a black hole's pull turns and stretches (applyTide). */}
          <group ref={hullRef}>
            <ShipModel modelId={ship.cls.model} faction={ship.faction} getThrust={getThrust} />
            {info?.engines?.length > 0 && <Exhaust engines={info.engines} faction={ship.faction} ship={ship} session={session} />}
            {ship.maxShield > 0 && <Shield ship={ship} session={session} />}
            {/* A stargate: the field across its opening. */}
            {ship.cls.portal && <GatePortal radius={ship.cls.portal} session={session} />}
            {/* Bright core of the warp streak; the stretched hull supplies the rest. */}
            <mesh ref={streakRef} scale={[streakWidth, streakWidth, ship.boundingRadius * 1.2]} visible={false}>
                <sphereGeometry args={[1, 8, 6]} />
                <meshBasicMaterial color="#dff3ff" transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
            </mesh>
          </group>
        </group>
    );
}

/** The player's own ship: its hull is drawn only in the third-person (chase) view, its shield in every view. */
function PlayerShipView({ session }) {
    const groupRef = useRef(null);
    const turnRef = useRef(null);
    const hullRef = useRef(null);
    // Replaced on every new game or reload, which is also when a different ship may have been chosen.
    const player = useGameStore((state) => state.playerShip);
    const info = getModelInfo(player?.cls.model ?? 'kestrel');
    // Always the Federation's in single player; in multiplayer the side the player was dealt.
    const faction = player?.faction ?? FACTION.DAWN;

    useFrame(() => {
        const group = groupRef.current;
        if (!group || !player) return;
        group.visible = player.alive;
        // Cloaked, the hull only shimmers into view now and then: enough to keep flying it by.
        if (hullRef.current) hullRef.current.visible = cameraModeOf(session) === 'chase' && (!player.cloaked || Math.sin(session.world.time * 9) > CLOAK_SHIMMER);
        group.position.copy(player.position);
        group.quaternion.copy(player.quaternion);
        group.scale.setScalar(1);
        applyTide(group, turnRef.current, player, session.world, session.world.time);
    });

    const getThrust = () => pilotThrust(player);

    return (
        <group ref={groupRef} visible={false}>
          <group ref={turnRef}>
            <group ref={hullRef} visible={false}>
                <ShipModel modelId={player?.cls.model ?? 'kestrel'} faction={faction} getThrust={getThrust} />
                {info?.engines?.length > 0 && <EnginePlumes engines={info.engines} faction={faction} getThrust={getThrust} />}
            </group>
            {player && <Shield key={player.id} ship={player} session={session} />}
          </group>
        </group>
    );
}

/**
 * The hull of a capital ship that has just been destroyed. The simulation has already
 * removed it; the picture lingers - powerless, drifting, turning over - while ExplosionsLayer
 * sets it on fire. Part of the way to the main explosion it comes apart: its pieces go on
 * turning the same way, each at its own rate, and draw away from one another; in the main
 * explosion they are thrown out and burnt up, rather than gone in an instant
 * (effects/breakup.js, models/BrokenHull.jsx). Where a black hole is bearing down on the
 * place it is still drawn out towards it, as it was alive (`applyTide`): being destroyed does
 * not put a hull back in shape.
 */
function DyingHull({ ship, session, onGone }) {
    const groupRef = useRef(null);
    const hullRef = useRef(null);
    const wholeRef = useRef(null);
    const elapsed = useRef(0);
    /** What BrokenHull is told of the wreck each frame. */
    const wreck = useRef({ apart: -1, after: 0, axis: new THREE.Vector3(0, 1, 0), ready: false });
    const seconds = breakupSeconds(ship);
    const breaksAt = breaksApartAt(ship);

    useFrame(() => {
        const group = groupRef.current;
        const dt = session.effectsDelta;
        if (!group || dt <= 0) return;
        elapsed.current += dt;
        const state = wreck.current;
        // In pieces it outlasts the explosion by a little: they are burnt up inside it.
        if (elapsed.current >= seconds + (state.ready ? BREAK_APART.linger : 0)) {
            group.visible = false;
            onGone(ship);
            return;
        }
        breakupPose(ship, elapsed.current, group.position, scratchQuaternion);
        group.quaternion.copy(scratchQuaternion);
        group.scale.setScalar(1);
        applyTide(group, hullRef.current, ship, session.world, session.world.time, scratchQuaternion);

        const inPieces = state.ready && elapsed.current >= breaksAt;
        if (wholeRef.current) wholeRef.current.visible = !inPieces;
        state.apart = inPieces ? elapsed.current - breaksAt : -1;
        state.after = Math.max(0, elapsed.current - seconds);
        // The pieces turn about the axis the hull was turning about: here, in the axes they are drawn in.
        wreckTurn(ship, state.axis);
        state.axis.applyQuaternion(scratchInverse.copy(group.quaternion).multiply(hullRef.current.quaternion).invert());
    });

    return (
        <group ref={groupRef} position={ship.position} quaternion={ship.quaternion}>
          <group ref={hullRef}>
            <group ref={wholeRef}>
              <ShipModel modelId={ship.cls.model} faction={ship.faction} />
            </group>
            {/* (A model that never loaded has no pieces: its stand-in goes whole.) */}
            <ModelErrorBoundary fallback={null}>
              <Suspense fallback={null}>
                <BrokenHull ship={ship} wreck={wreck} count={pieceCount(ship)} />
              </Suspense>
            </ModelErrorBoundary>
          </group>
        </group>
    );
}

/** At most this many hulls are drawn leaping away at once (a squad jumping together); the rest go in their flash alone. */
const MAX_LEAVING = 8;

/**
 * The hull of a ship that has just jumped away (GAME_EVENTS.WARP_OUT). The simulation has
 * already removed it; for half a second the picture goes where it went: drawn out along its
 * nose into a streak of light that races off, the way a ship dropping out of warp arrives
 * (`applyWarpTransform`), played backwards. The wake it leaves and the flare where it was are
 * EquipmentEffects'.
 */
function LeavingHull({ ship, session, onGone }) {
    const groupRef = useRef(null);
    const streakRef = useRef(null);
    const elapsed = useRef(0);
    const streakWidth = ship.boundingRadius * 0.12;

    useFrame(() => {
        const group = groupRef.current;
        const dt = session.effectsDelta;
        if (!group || dt <= 0) return;
        elapsed.current += dt;
        if (elapsed.current >= EQUIPMENT_LOOK.jump.leap) {
            group.visible = false;
            onGone(ship);
            return;
        }
        const distance = leapDistance(elapsed.current);
        forwardOf(ship.quaternion, scratchForward);
        group.position.copy(ship.position).addScaledVector(scratchForward, distance);
        group.scale.set(1, 1, 1 + (distance / WARP_IN_DISTANCE) * WARP_STRETCH);
        streakRef.current.material.opacity = Math.min(1, 0.25 + (distance / WARP_IN_DISTANCE) * 3);
    });

    return (
        <group ref={groupRef} position={ship.position} quaternion={ship.quaternion}>
            <ShipModel modelId={ship.cls.model} faction={ship.faction} />
            <mesh ref={streakRef} scale={[streakWidth, streakWidth, ship.boundingRadius * 1.2]}>
                <sphereGeometry args={[1, 8, 6]} />
                <meshBasicMaterial color="#dff3ff" transparent opacity={0.25} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
            </mesh>
        </group>
    );
}

/** Renders every ship in the world; the player's own only when seen from outside. */
export default function ShipsLayer({ session }) {
    const roster = useGameStore((state) => state.roster);
    const [dying, setDying] = useState([]);
    const [leaving, setLeaving] = useState([]);

    useEffect(() => {
        const { events } = session.world;
        const unsubscribe = [
            events.on(GAME_EVENTS.SHIP_DESTROYED, ({ ship }) => {
                const kind = ship.cls.kind;
                if (!ship.cls.model || (kind !== 'capital' && kind !== 'station')) return;
                setDying((list) => [...list, ship]);
            }),
            // Shields light up where they are struck.
            events.on(GAME_EVENTS.HIT, ({ target, position, shield }) => {
                if (shield && target) shieldShells.get(target)?.addHit(target, position, session.world.time);
            }),
            // A ship that jumps away is seen to go - but not the one this device looks out of (its
            // pilot is in the warp tunnel by then), nor a hidden one its pilot is not to see.
            events.on(GAME_EVENTS.WARP_OUT, ({ ship }) => {
                const viewer = session.world.player;
                if (!ship.cls.model || ship === viewer || (ship.cloaked && viewer && areHostile(viewer, ship))) return;
                setLeaving((list) => (list.length >= MAX_LEAVING ? list : [...list, ship]));
            }),
            events.on(GAME_EVENTS.SECTOR_CHANGED, () => {
                setDying([]);
                setLeaving([]);
            }),
        ];
        return () => unsubscribe.forEach((off) => off());
    }, [session]);

    const removeDying = (ship) => setDying((list) => list.filter((entry) => entry !== ship));
    const removeLeaving = (ship) => setLeaving((list) => list.filter((entry) => entry !== ship));

    return (
        <>
            <PlayerShipView session={session} />
            {roster
                .filter((ship) => ship.cls.model)
                .map((ship) => <ShipView key={ship.id} ship={ship} session={session} />)}
            {dying.map((ship) => <DyingHull key={ship.id} ship={ship} session={session} onGone={removeDying} />)}
            {leaving.map((ship) => <LeavingHull key={ship.id} ship={ship} session={session} onGone={removeLeaving} />)}
        </>
    );
}
