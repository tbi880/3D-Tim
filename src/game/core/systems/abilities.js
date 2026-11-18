import { ABILITY_DENIED_CUE, ABILITY_PHASE } from '../../config/abilities.js';
import { GAME_EVENTS } from '../EventBus.js';
import { repairShip } from './damage.js';
import { detonateBreach } from './projectiles.js';
import { endStealth } from './stealth.js';
import { launchAbilityTorpedo } from './weapons.js';

/**
 * Active abilities (config/abilities.js): the rules behind a player ship's ability button.
 *
 * A ship's `ability` holds where its ability stands: `cooldown` seconds until it can be used
 * again, `active` seconds its effect still lasts. What an effect does while it lasts is read
 * where it matters, through `ship.effect(kind)`: the dash in systems/playerFlight.js, the lance
 * and the cloak's end in systems/weapons.js, what cannot be hurt in systems/damage.js, what
 * cannot be locked in systems/targeting.js. The repair wave is worked out here, as it goes out.
 *
 * Like everything else in core/ this runs wherever the ship is simulated: on this device in
 * single player, on the host in a match (other devices are told the result: the own ship's
 * state in every snapshot, GAME_EVENTS.ABILITY as a world event).
 */

function announce(world, ship, phase) {
    world.events.emit(GAME_EVENTS.ABILITY, { ship, ability: ship.ability.def.id, phase });
}

/** The kinds of ship a repair wave mends (a class's `kind`): ships, not stations or scenery. */
const FLEET_KINDS = Object.freeze(['fighter', 'capital']);

/** Whether `other` is one of `ship`'s own fleet: a ship of its side, or something mounted on one. */
function inFleetOf(ship, other) {
    return other.faction === ship.faction && FLEET_KINDS.includes((other.parent ?? other).cls.kind);
}

/**
 * The ships a wave of `ship`'s 'repair' ability (`def`) reaches where they all are now: its
 * own fleet within the wave's radius, hull to ship, and `ship` itself.
 */
export function shipsInRepairReach(world, ship, def) {
    return world.ships.filter((other) => other.alive && !other.arriving && inFleetOf(ship, other)
        && (other === ship || other.distanceToPoint(ship.position, def.radius) <= def.radius));
}

/**
 * One wave of the 'repair' ability goes out from `ship`: every ship it reaches gets back
 * `shares.shield` of its full shield and `shares.hull` of its full hull.
 */
function repairWave(world, ship, def, shares) {
    for (const other of shipsInRepairReach(world, ship, def)) {
        repairShip(other, other.maxShield * (shares.shield ?? 0), other.maxHull * (shares.hull ?? 0));
    }
}

/**
 * The fainter waves of a running 'repair' effect, one every `pulse.interval` seconds: those
 * that came due while the effect's time left went from `before` to `after`.
 */
function repairPulses(world, ship, def, before, after) {
    const { interval } = def.pulse;
    const due = Math.floor((def.duration - after) / interval) - Math.floor((def.duration - before) / interval);
    for (let i = 0; i < due; i++) {
        repairWave(world, ship, def, def.pulse);
        announce(world, ship, ABILITY_PHASE.PULSE);
    }
}

/**
 * The pilot pressed the ability button.
 * @returns {string | null} a cue to play for that pilot, or null
 */
export function triggerAbility(world, ship) {
    const ability = ship?.ability;
    if (!ability || !ship.alive || ship.arriving) return null;
    const { def } = ability;
    // A warhead on its way: the same button sets it off where it is.
    if (ability.projectile?.alive) {
        detonateBreach(world, ability.projectile);
        ability.projectile = null;
        ability.armed = false;
        return null;
    }
    if (ability.active > 0) return null;
    if (ability.cooldown > 0) return ABILITY_DENIED_CUE;

    if (def.kind === 'torpedo') {
        // A warhead leaving its tube gives a hidden ship away like any shot of its own.
        endStealth(world, ship);
        ability.projectile = launchAbilityTorpedo(world, ship, def.weapon);
        ability.armed = true;
        ability.cooldown = def.cooldown;
    } else {
        ability.active = def.duration;
        if (def.kind === 'cloak') ship.cloaked = true;
        if (def.kind === 'repair') repairWave(world, ship, def, def.burst);
    }
    announce(world, ship, ABILITY_PHASE.START);
    return null;
}

/** The effect is over: the cooldown starts, and everybody is told. */
function finish(world, ship) {
    const ability = ship.ability;
    ability.active = 0;
    ability.cooldown = ability.def.cooldown;
    // (A stealth coating - systems/stealth.js - hides the ship on its own account.)
    ship.cloaked = ship.stealth > 0;
    announce(world, ship, ABILITY_PHASE.END);
}

/** Ends a running effect before its time (something broke it). */
export function endAbility(world, ship) {
    if (ship.ability?.active > 0) finish(world, ship);
}

/** Once per simulation step for every ship with an ability. */
export function updateAbility(world, ship, dt) {
    const ability = ship.ability;
    if (!ability) return;
    if (ability.projectile && !ability.projectile.alive) ability.projectile = null;
    ability.armed = Boolean(ability.projectile);
    if (ability.active > 0) {
        const before = ability.active;
        ability.active -= dt;
        if (ability.def.kind === 'repair') repairPulses(world, ship, ability.def, before, Math.max(0, ability.active));
        if (ability.active <= 0) finish(world, ship);
    } else if (ability.cooldown > 0) {
        ability.cooldown = Math.max(0, ability.cooldown - dt);
    }
}
