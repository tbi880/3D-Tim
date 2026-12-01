import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { GAME_EVENTS } from '../core/EventBus.js';
import { SESSION_EVENTS } from '../state/GameSession.js';
import { cameraModeOf, vr } from '../xr/vrState.js';
import { vrRig } from '../xr/VRCameraRig.jsx';
import { orbitQuaternion, vrOrbit } from '../xr/vrOrbit.js';
import { LensCracks } from './CanopyCracks.jsx';
import Cockpit from './Cockpit.jsx';
import { playerFeedback, underHeavyBeam } from './effects/playerFeedback.js';
import { keepViewOutOfHulls } from './hullClearance.js';
import { COCKPIT_EYE, viewPose } from './viewPose.js';
import WarpTunnel from './WarpTunnel.jsx';

const BASE_FOV = 68;
const BOOST_FOV = 9;
const WARP_FOV = 42;
/** Runs after the simulation (-2) and before the views (0). */
const CAMERA_PRIORITY = -1;
const TRAUMA_DECAY = 1.5;
const MAX_SHAKE_OFFSET = 1.1;
const MAX_SHAKE_ROLL = 0.035;
/**
 * A sustained beam from a medium or large ship keeps the ship trembling for as long as it is
 * on: this much shake while the shield takes it, more once it is burning the hull. Eased in
 * and out at RUMBLE_FOLLOW (1/s) so it swells rather than switches.
 */
const BEAM_RUMBLE_SHAKE = 0.07;
const BEAM_RUMBLE_BARE_HULL = 1.6;
const RUMBLE_FOLLOW = 7;
/**
 * A black hole bearing down on the place (World `tide`): this much shake at full strain, for as
 * long as it lasts - unless the pilot's gravity shield keeps the pull off (`tideProof`).
 */
const TIDE_SHAKE = 0.11;
/** VR: how far (m) the cabin shudders round the pilot at full shake. The view itself never moves. */
const VR_CABIN_SHAKE = 0.045;

/** Chase camera position relative to the ship: above and behind. */
const CHASE_OFFSET = new THREE.Vector3(0, 8.5, 40);
/** The chase camera looks at a point this far ahead of the ship, so the ship sits low in frame. */
const CHASE_LOOK_AHEAD = 140;
/** How quickly the chase camera swings round to follow a turn (1/s). Lower = more swing. */
const CHASE_ROTATION_FOLLOW = 4.5;
/** A jump this large in one frame (warp, reload) snaps the chase camera instead of easing it. */
const TELEPORT_DISTANCE = 600;
/**
 * The replay of a lost flight (`world.spectatingFoe`): the camera comes round, this quickly (1/s),
 * to look past the ship at the one that destroys it, from this much further back than the chase view.
 */
const FOE_ROTATION_FOLLOW = 2.2;
const FOE_PULL_BACK = 1.45;
/** How far (metres) the chase camera stays off the face of a great hull that comes between it and the ship (hullClearance.js). */
const CHASE_CLEARANCE = 4;

const scratchOffset = new THREE.Vector3();
const scratchTarget = new THREE.Vector3();
const scratchUp = new THREE.Vector3();
const scratchMatrix = new THREE.Matrix4();
const scratchScale = new THREE.Vector3();
const scratchRig = new THREE.Quaternion();
const scratchFacing = new THREE.Quaternion();

/**
 * The player's camera, with two views switched by `settings.cameraMode`:
 *  - 'cockpit': first person from the pilot's seat, cockpit interior visible;
 *  - 'chase':   third person behind the ship, which swings in frame as it turns.
 * Hits and explosions add "trauma", which decays into camera shake in both views.
 *
 * In VR this camera is the pilot's seat rather than the lens: the headset's own camera hangs
 * under it (xr/VRCameraRig.jsx), so the head moves freely inside the cockpit. For comfort
 * the seat is fixed to the ship there - no shake, no field-of-view changes and, in the chase
 * view, no swing - since anything that moves the picture without the head moving makes people
 * sick in a headset. What shakes there instead is the cabin round the pilot, by millimetres,
 * while the stars stay still. `children` hang off the camera too (that VR rig).
 *
 * A player whose ship is lost in a match may watch a comrade fly (`world.spectating`): the
 * camera then follows that ship, always in the chase view (there is no cockpit of theirs to
 * sit in), and nothing of theirs shakes it - in a headset, rigidly behind it like the chase seat.
 * The same view shows the replay of the player's own last flight (ClientMatch `beginReplay`);
 * there, on a flat screen, the camera does not sit behind the ship but comes round to look
 * past it at the ship that destroys it (`world.spectatingFoe`), so both are in the picture.
 * Once the ship is gone the camera stays where it was, on the blast.
 */
export default function PlayerCamera({ session, children }) {
    const cameraRef = useRef(null);
    const cockpitRef = useRef(null);
    const trauma = useRef(0);
    const chase = useRef({ orientation: new THREE.Quaternion(), lastPosition: new THREE.Vector3(), ready: false });

    useEffect(() => {
        const world = session.world;
        const addTrauma = (amount) => { trauma.current = Math.min(1, trauma.current + amount); };
        const unsubscribe = [
            world.events.on(GAME_EVENTS.HIT, ({ target, amount, shield }) => {
                if (target && target === world.player) addTrauma((shield ? 0.1 : 0.22) + amount / 120);
            }),
            world.events.on(GAME_EVENTS.PLAYER_COLLISION, ({ ship }) => { if (ship === world.player) addTrauma(0.7); }),
            // Debris striking the hull in a black hole's pull (state/TidalDamage.js): hardest for the blow that cracks the canopy.
            world.events.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => addTrauma(strike.stage > 0 ? 0.75 : 0.25 + 0.4 * strike.strength)),
            world.events.on(GAME_EVENTS.EXPLOSION, ({ position, size }) => {
                const distance = world.player ? world.player.position.distanceTo(position) : Infinity;
                addTrauma(Math.max(0, 1 - distance / (size * 10)) * 0.6);
            }),
            world.events.on(GAME_EVENTS.LANCE_FIRING, () => addTrauma(0.35)),
            // A big ship dropping out of warp close by shoves space aside.
            world.events.on(GAME_EVENTS.WARP_FLASH, ({ ship, position, size }) => {
                if (!ship || !world.player || ship.cls.kind === 'fighter') return;
                const distance = world.player.position.distanceTo(position);
                addTrauma(Math.max(0, 1 - distance / (size * 10 + 1200)) * Math.min(0.75, size / 900));
            }),
            // The Dawn's great gun; a planet going into the black hole with the player there.
            session.events.on(SESSION_EVENTS.CUE, ({ id }) => { if (id === 'dawnCannon' || id === 'swallowed') addTrauma(1); }),
            session.events.on(SESSION_EVENTS.WARP, ({ stage }) => { if (stage === 'arrive') addTrauma(0.8); }),
        ];
        return () => unsubscribe.forEach((off) => off());
    }, [session]);

    useFrame(({ size, gl }) => {
        const camera = cameraRef.current;
        const { world, effectsDelta: dt } = session;
        const watching = world.spectating?.alive ? world.spectating : null;
        const player = watching ?? world.player;
        if (!camera || !player) return;
        const isCockpit = !watching && cameraModeOf(session) !== 'chase';
        const rig = chase.current;

        // Hits fade; a heavy beam held on the ship keeps it trembling until it lets go.
        trauma.current = watching ? 0 : Math.max(0, trauma.current - TRAUMA_DECAY * dt);
        const bearing = !watching && player.alive && underHeavyBeam(world, player) ? 1 : 0;
        playerFeedback.beamRumble += (bearing - playerFeedback.beamRumble) * (1 - Math.exp(-RUMBLE_FOLLOW * dt));
        const rumble = playerFeedback.beamRumble * BEAM_RUMBLE_SHAKE * (player.shield > 0 ? 1 : BEAM_RUMBLE_BARE_HULL);
        // The black hole's pull has the whole ship groaning (not one a gravity shield holds, nor a watcher's view).
        const tide = !watching && player.alive && !player.tideProof ? world.tide.strain * TIDE_SHAKE : 0;
        // Spooling up the warp drive rattles the ship too.
        const shake = dt > 0 ? Math.max(trauma.current * trauma.current, world.warpFactor * 0.06, rumble, tide) : 0;
        const cabin = cockpitRef.current;

        if (vr.active) {
            placeVRSeat(camera, world, player, isCockpit);
            rig.ready = false;
            rig.lastPosition.copy(player.position);
            playerFeedback.cabinShake.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(shake * VR_CABIN_SHAKE);
            if (cabin) {
                cabin.visible = isCockpit && player.alive && !watching;
                cabin.position.copy(playerFeedback.cabinShake);
            }
            syncVRViewPose(camera, gl.xr.getCamera());
            return;
        }
        playerFeedback.cabinShake.set(0, 0, 0);
        if (cabin) cabin.position.set(0, 0, 0);

        if (isCockpit) {
            camera.quaternion.copy(player.quaternion);
            camera.position.copy(COCKPIT_EYE).applyQuaternion(player.quaternion).add(player.position);
            rig.ready = false;
        } else {
            // The rig's orientation trails the ship's, so the ship visibly banks and swings.
            const teleported = rig.lastPosition.distanceTo(player.position) > TELEPORT_DISTANCE;
            const foe = watching && world.spectatingFoe?.alive ? world.spectatingFoe : null;
            const facing = foe ? facingFoe(player, foe, rig.ready && !teleported ? rig.orientation : player.quaternion) : player.quaternion;
            if (!rig.ready || teleported) rig.orientation.copy(facing);
            else rig.orientation.slerp(facing, 1 - Math.exp(-(foe ? FOE_ROTATION_FOLLOW : CHASE_ROTATION_FOLLOW) * dt));
            rig.ready = true;
            const pullBack = (1 + Math.min(1.2, player.speed / player.cls.maxSpeed) * 0.22) * (foe ? FOE_PULL_BACK : 1);
            // Big hulls (the Bulwark) get a camera a little further back, clear of their exhaust.
            const hullScale = Math.max(1, player.cls.radius / 15);
            scratchOffset.copy(CHASE_OFFSET).multiplyScalar(pullBack * hullScale).applyQuaternion(rig.orientation);
            camera.position.copy(player.position).add(scratchOffset);
            keepViewOutOfHulls(world, player, camera.position, CHASE_CLEARANCE);
            scratchTarget.set(0, 0, -CHASE_LOOK_AHEAD).applyQuaternion(rig.orientation).add(player.position);
            scratchUp.set(0, 1, 0).applyQuaternion(rig.orientation);
            camera.quaternion.setFromRotationMatrix(scratchMatrix.lookAt(camera.position, scratchTarget, scratchUp));
        }
        rig.lastPosition.copy(player.position);
        if (cabin) cabin.visible = isCockpit && player.alive && !watching;

        if (shake > 0.0005) {
            camera.translateX((Math.random() - 0.5) * shake * MAX_SHAKE_OFFSET);
            camera.translateY((Math.random() - 0.5) * shake * MAX_SHAKE_OFFSET);
            camera.rotateZ((Math.random() - 0.5) * shake * MAX_SHAKE_ROLL);
        }

        const targetFov = BASE_FOV + (player.boosting ? BOOST_FOV : 0) + world.warpFactor * WARP_FOV;
        if (Math.abs(targetFov - camera.fov) > 0.01) {
            camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-6 * dt));
            camera.updateProjectionMatrix();
        }
        viewPose.position.copy(camera.position);
        viewPose.quaternion.copy(camera.quaternion);
        viewPose.fov = camera.fov;
        viewPose.pixelHeight = size.height;
    }, CAMERA_PRIORITY);

    return (
        <PerspectiveCamera ref={cameraRef} makeDefault fov={BASE_FOV} near={0.1} far={3_000_000}>
            {children}
            <group ref={cockpitRef}>
                <Cockpit baseFov={BASE_FOV} session={session} />
            </group>
            {/* The chase view on a flat screen has no canopy: there the cracks are on the lens. */}
            <LensCracks session={session} />
            <WarpTunnel session={session} />
        </PerspectiveCamera>
    );
}

/**
 * Where the chase rig should face to look from `ship` towards `foe`: the foe dead ahead, and
 * "up" kept as near as can be to what it is now (`current`, the rig's orientation), so the
 * picture comes round without rolling. Returns a scratch quaternion.
 */
function facingFoe(ship, foe, current) {
    scratchTarget.subVectors(foe.position, ship.position);
    if (scratchTarget.lengthSq() < 1) return current;
    scratchUp.set(0, 1, 0).applyQuaternion(current);
    // (Straight above or below: any "up" across the line of sight will do.)
    if (Math.abs(scratchUp.dot(scratchTarget.normalize())) > 0.98) scratchUp.set(1, 0, 0).applyQuaternion(current);
    return scratchFacing.setFromRotationMatrix(scratchMatrix.lookAt(ship.position, foe.position, scratchUp));
}

/**
 * VR: puts the seat (this camera) at the pilot's eye, or rigidly behind and above the ship
 * for the chase view - swung round the ship as far as the pilot has turned it with the right
 * grip and stick (xr/vrOrbit.js). Its field of view is left at the base value: the cockpit
 * model is laid out for it, and the headset draws with its own lenses' projection anyway.
 */
function placeVRSeat(camera, world, player, isCockpit) {
    if (isCockpit) {
        camera.quaternion.copy(player.quaternion);
        camera.position.copy(COCKPIT_EYE).applyQuaternion(player.quaternion).add(player.position);
    } else {
        const hullScale = Math.max(1, player.cls.radius / 15);
        // The whole rig turns about the ship's centre, so the ship stays in frame from any side.
        const rig = orbitQuaternion(player.quaternion, vrOrbit, scratchRig);
        scratchOffset.copy(CHASE_OFFSET).multiplyScalar(hullScale).applyQuaternion(rig);
        camera.position.copy(player.position).add(scratchOffset);
        keepViewOutOfHulls(world, player, camera.position, CHASE_CLEARANCE);
        scratchTarget.set(0, 0, -CHASE_LOOK_AHEAD).applyQuaternion(rig).add(player.position);
        scratchUp.set(0, 1, 0).applyQuaternion(rig);
        camera.quaternion.setFromRotationMatrix(scratchMatrix.lookAt(camera.position, scratchTarget, scratchUp));
    }
    if (camera.fov !== BASE_FOV) {
        camera.fov = BASE_FOV;
        camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
}

/**
 * VR: the eye in world space = seat x re-centring offset x the head's pose this frame (the
 * headset camera's matrix is relative to its parent, the rig's origin).
 */
function syncVRViewPose(seat, xrCamera) {
    const origin = vrRig.origin;
    scratchMatrix.copy(seat.matrixWorld);
    if (origin) scratchMatrix.multiply(origin.matrix);
    scratchMatrix.multiply(xrCamera.matrix);
    scratchMatrix.decompose(viewPose.position, viewPose.quaternion, scratchScale);
    const eye = xrCamera.cameras?.[0];
    if (eye) {
        // Vertical field of view and pixel height of one eye's view, for point-sprite sizes.
        const focal = eye.projectionMatrix.elements[5];
        if (focal > 0) viewPose.fov = THREE.MathUtils.radToDeg(2 * Math.atan(1 / focal));
        if (eye.viewport?.w > 0) viewPose.pixelHeight = eye.viewport.w;
    }
}
