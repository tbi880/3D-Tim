import { Vector3 } from 'three';

const scratchFace = new Vector3();

/**
 * Keeps a view out of the great hulls (Ship `solid`): where one comes between `ship` and
 * `position` - where a camera looking at the ship would be - `position` is brought in along
 * that line to `clearance` metres short of the hull's face. Never through a hull: a chase
 * camera that swings behind a station's ring looks at the ship from in front of the ring,
 * not from inside it.
 * @param {import('../core/World.js').World} world
 * @param {import('../core/Ship.js').Ship} ship
 * @param {Vector3} position changed in place
 * @param {number} clearance metres
 */
export function keepViewOutOfHulls(world, ship, position, clearance) {
    const reachOut = ship.position.distanceTo(position);
    for (const other of world.ships) {
        if (!other.solid || !other.alive || other === ship) continue;
        const reach = other.solidRadius + clearance + reachOut;
        if (other.position.distanceToSquared(ship.position) > reach * reach) continue;
        const along = other.solidSweep(ship.position, position, clearance, scratchFace);
        if (along < 1) position.lerpVectors(ship.position, position, along);
    }
    return position;
}
