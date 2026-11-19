import { useEffect, useMemo, useRef } from 'react';
import { useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { bucketURL } from '../../../Settings';
import { pieceMotion } from '../effects/breakup.js';
import { splitHull } from '../effects/hullPieces.js';
import { getModelInfo, useShipMaterials } from './ShipModel.jsx';

/** A model's pieces, made once for each way of breaking it: by its loaded scene, then by "count|salt". */
const broken = new WeakMap();

function piecesOf(scene, count, salt) {
    if (!broken.has(scene)) broken.set(scene, new Map());
    const ways = broken.get(scene);
    const key = `${count}|${salt}`;
    if (!ways.has(key)) ways.set(key, splitHull(scene, count, salt));
    return ways.get(key);
}

const scratchMotion = {};
const scratchEuler = new THREE.Euler();

/**
 * A dying hull after it has come apart (effects/breakup.js): the ship's own model, shared out
 * among a few pieces (effects/hullPieces.js), each turning about the wreck's axis at a rate of
 * its own and drawing away from the middle. Drawn in place of the whole model, inside the
 * same group, so whatever moves and turns the wreck moves and turns all of it.
 *
 * `wreck` is what the wreck's owner says of it each frame (a ref's value):
 *   apart - seconds since the hull came apart; negative while it is still whole (nothing is drawn)
 *   after - seconds since the great explosion (0 before it)
 *   axis  - the axis the pieces turn about, in the axes of the group this is drawn in
 *   ready - set true here once the pieces are there to be drawn
 */
export default function BrokenHull({ ship, wreck, count }) {
    const info = getModelInfo(ship.cls.model);
    const gltf = useGLTF(bucketURL + info.file, true, true);
    const materials = useShipMaterials();
    const rootRef = useRef(null);
    const groupRefs = useRef([]);

    const pieces = useMemo(() => {
        // Where the model sits in the ship's own axes (as ShipModel places it).
        const placed = new THREE.Matrix4().compose(
            new THREE.Vector3().fromArray(info.position ?? [0, 0, 0]),
            new THREE.Quaternion().setFromEuler(scratchEuler.fromArray(info.rotation ?? [0, 0, 0])),
            new THREE.Vector3().setScalar(info.scale ?? 1),
        );
        return piecesOf(gltf.scene, count, ship.cls.radius).map(({ object, centre }) => {
            const copy = object.clone();
            copy.traverse((node) => {
                if (!node.isMesh) return;
                node.material = Array.isArray(node.material) ? node.material.map((material) => materials.resolve(material)) : materials.resolve(node.material);
            });
            const middle = centre.clone().applyMatrix4(placed);
            const away = middle.lengthSq() > 1e-6 ? middle.clone().normalize() : new THREE.Vector3(0, 1, 0);
            return { object: copy, middle, away };
        });
    }, [gltf.scene, materials, info, count, ship]);

    useEffect(() => {
        wreck.current.ready = pieces.length > 1;
        return () => {
            wreck.current.ready = false;
        };
    }, [pieces, wreck]);

    useFrame(() => {
        const root = rootRef.current;
        const { apart, after, axis } = wreck.current;
        if (!root) return;
        root.visible = apart >= 0 && pieces.length > 1;
        if (!root.visible) return;
        pieces.forEach((piece, index) => {
            const group = groupRefs.current[index];
            if (!group) return;
            const motion = pieceMotion(ship, index, pieces.length, apart, after, scratchMotion);
            group.position.copy(piece.middle).addScaledVector(piece.away, motion.drift);
            group.quaternion.setFromAxisAngle(axis, motion.turn);
            group.scale.setScalar(Math.max(1e-4, motion.scale));
            group.visible = motion.scale > 1e-3;
        });
    });

    return (
        <group ref={rootRef} visible={false}>
            {pieces.map((piece, index) => (
                <group key={index} ref={(group) => { groupRefs.current[index] = group; }}>
                    <group position={[-piece.middle.x, -piece.middle.y, -piece.middle.z]}>
                        <group position={info.position ?? [0, 0, 0]} rotation={info.rotation ?? [0, 0, 0]} scale={info.scale ?? 1}>
                            <primitive object={piece.object} />
                        </group>
                    </group>
                </group>
            ))}
        </group>
    );
}
