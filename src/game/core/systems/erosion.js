import { applyTrueDamage, shrugsOff } from './damage.js';

/**
 * Erosion: what an erosion warhead (config/weapons.js `erosionTorpedo`, its `erosion`) leaves on
 * the hull it hit. For a few seconds the ship goes on losing a share of all it is - shield and
 * hull together, the shield first - every second: more the more of its power its pilot has put
 * to the guns (`perSecond`, by power mode, read every step: turning the power to defence while
 * it lasts is worth doing), a middling share for a small craft the computer flies, which has no
 * such switch (`other`), and a far smaller one for a great hull (`great`). Nothing softens it but that; what cannot be hurt at all is not eaten
 * (a station, a ship whose ability keeps fire off it, a hull held by an emergency shield at its
 * floor). A second warhead does not add to the first: it starts the seconds again.
 *
 * It is the launching pilot's damage: what dies of it is theirs.
 */

/** Starts (or starts again) the eating of `ship`'s hull by a warhead of `weapon`, launched by `source`. */
export function startErosion(ship, source, weapon) {
    if (!ship.alive || ship.isProjectile || ship.invulnerable || shrugsOff(ship, source)) return;
    ship.erosion = { left: weapon.erosion.seconds, source, weapon };
}

/** The share of all it is that an eaten ship loses each second right now. */
export function erosionRate(ship, erosion) {
    if (ship.isPlayer) return erosion.perSecond[ship.powerMode] ?? erosion.other;
    return ship.cls.kind === 'fighter' ? erosion.other : erosion.great;
}

/** One step of it, for a ship that is being eaten (`ship.erosion`). */
export function updateErosion(world, ship, dt) {
    const state = ship.erosion;
    if (!state) return;
    if (!ship.alive) {
        ship.erosion = null;
        return;
    }
    const step = Math.min(dt, state.left);
    state.left -= step;
    const amount = (ship.maxShield + ship.maxHull) * erosionRate(ship, state.weapon.erosion) * step;
    if (state.left <= 0) ship.erosion = null;
    // (Its launcher may be gone by now: the damage is then nobody's.)
    applyTrueDamage(world, ship, amount, amount, { source: state.source?.alive ? state.source : null, weapon: state.weapon });
}
