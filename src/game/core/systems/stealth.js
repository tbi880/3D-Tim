import { ABILITY_PHASE } from '../../config/abilities.js';
import { GAME_EVENTS } from '../EventBus.js';

/**
 * A stealth coating: a cloak a ship is given from outside - a piece of equipment
 * (modes/battleRoyale/equipment.js) - and not its own ability. While `ship.stealth` seconds
 * are left the ship is `cloaked` like one under the cloak ability: nothing can lock it, shots
 * pass it by, and only its own side sees it. A blast that takes in everything around it, a
 * black hole's pull and whatever it flies into hurt it as ever.
 *
 * It ends when its time is up - or at once when the ship gives itself away: it fires, or it
 * runs into a hull or a rock (systems/weapons.js, systems/collisions.js).
 *
 * Everybody is told the way they are told of the cloak ability (the same flash where the ship
 * shows again, the same sound for its own pilot): GAME_EVENTS.ABILITY with that ability's id.
 */
const ANNOUNCED_AS = 'cloak';

function announce(world, ship, phase) {
    world.events.emit(GAME_EVENTS.ABILITY, { ship, ability: ANNOUNCED_AS, phase });
}

/** Hides `ship` for `seconds` from now. */
export function startStealth(world, ship, seconds) {
    if (!ship?.alive || !(seconds > 0)) return;
    const wasHidden = ship.stealth > 0;
    ship.stealth = Math.max(ship.stealth, seconds);
    ship.cloaked = true;
    if (!wasHidden) announce(world, ship, ABILITY_PHASE.START);
}

/** The ship shows again: its time is up, or it gave itself away. Nothing happens to one that is not hidden. */
export function endStealth(world, ship) {
    if (!(ship?.stealth > 0)) return;
    ship.stealth = 0;
    ship.cloaked = Boolean(ship.effect('cloak'));
    announce(world, ship, ABILITY_PHASE.END);
}

/** Once per simulation step for every player ship. */
export function updateStealth(world, ship, dt) {
    if (!(ship.stealth > 0)) return;
    if (ship.stealth - dt <= 0) endStealth(world, ship);
    else ship.stealth -= dt;
}
