import { BATTLE_ROYALE } from '../../config/battleRoyale.js';
import { GAME_MODE } from '../../config/gameModes.js';

/**
 * Equipment: the single-use pieces a pilot can carry in the battle royale. What each one
 * does is played by the rules (BattleRoyaleMode); this is the list, and the pilot's bag.
 */
export const EQUIPMENT = Object.freeze({
    /** Launched at a neighbouring planet: from then on the map shows what is there and who holds it. */
    BEACON: 'beacon',
    /** Comes on by itself the next time the black hole's gravity would hurt: for a while it cannot. */
    GRAVITY_SHIELD: 'gravityShield',
    /** Comes on by itself at a hit that would have killed: for a while the hull holds at a sliver, and nothing mends. */
    EMERGENCY_SHIELD: 'emergencyShield',
    /**
     * Burns out in one overdrive jump: across two orbits, or at once while the drive is still
     * charging (the charge does not hold it, and runs on as it was); an ordinary jump leaves it alone.
     */
    OVERDRIVE: 'overdrive',
    /**
     * Works from the moment it is taken until the pilot is next shot down, and is lost with
     * that ship: whenever the ship has gone a while without being hurt, its hull mends by itself.
     */
    MEMORY_METAL: 'memoryMetal',
    /**
     * Comes on by itself the next time the pilot switches their power to defence: for a while
     * the ship is hidden (core/systems/stealth.js) - unless it fires, runs into something or
     * clamps on to a station first.
     */
    NANO_COATING: 'nanoCoating',
});

/** The order equipment is always listed in. */
export const EQUIPMENT_ORDER = Object.freeze([
    EQUIPMENT.BEACON, EQUIPMENT.GRAVITY_SHIELD, EQUIPMENT.EMERGENCY_SHIELD, EQUIPMENT.OVERDRIVE, EQUIPMENT.MEMORY_METAL, EQUIPMENT.NANO_COATING,
]);

/** The numbers each piece's description quotes (`mp.equipment.<item>.text`). */
export const EQUIPMENT_TEXT_PARAMS = Object.freeze({
    [EQUIPMENT.GRAVITY_SHIELD]: { seconds: BATTLE_ROYALE.equipment.gravityShieldSeconds },
    [EQUIPMENT.EMERGENCY_SHIELD]: { seconds: BATTLE_ROYALE.equipment.emergencyShieldSeconds },
    [EQUIPMENT.MEMORY_METAL]: { seconds: BATTLE_ROYALE.equipment.memoryMetalDelay, percent: Math.round(BATTLE_ROYALE.equipment.memoryMetalRepair * 100) },
    [EQUIPMENT.NANO_COATING]: { seconds: BATTLE_ROYALE.equipment.nanoCoatingSeconds },
});

export const isEquipment = (value) => EQUIPMENT_ORDER.includes(value);

/** Conquest has no black hole, and so no use for the shield against one. */
const CONQUEST_EQUIPMENT = Object.freeze(EQUIPMENT_ORDER.filter((item) => item !== EQUIPMENT.GRAVITY_SHIELD));

/** The pieces the quartermaster offers in a match of mode `mode` (config/gameModes.js), in the order they are listed. */
export const equipmentOffered = (mode) => (mode === GAME_MODE.CONQUEST ? CONQUEST_EQUIPMENT : EQUIPMENT_ORDER);

/** What one pilot carries, and how many pieces they may still choose. */
export class Inventory {
    /**
     * @param {object} params
     * @param {number} params.picks pieces the pilot may choose from the start
     * @param {number} params.stack most of one piece they can carry
     */
    constructor({ picks, stack }) {
        this.picks = picks;
        this.stack = stack;
        this.counts = Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, 0]));
        /** How many of each piece the pilot has used up or lost so far (a HUD shows a piece that is gone as spent). */
        this.spent = Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, 0]));
    }

    has(item) {
        return this.counts[item] > 0;
    }

    /** Lets the pilot choose `count` more pieces. */
    grant(count) {
        this.picks += count;
    }

    /** Spends a choice on `item`. False - and nothing changes - if there is no choice to spend or no room for it. */
    pick(item) {
        if (!isEquipment(item) || this.picks <= 0 || this.counts[item] >= this.stack) return false;
        this.picks -= 1;
        this.counts[item] += 1;
        return true;
    }

    /** Puts one `item` straight in the bag (out of a supply pod: no choice is spent). False - and nothing changes - if there is no room for it. */
    give(item) {
        if (!isEquipment(item) || this.counts[item] >= this.stack) return false;
        this.counts[item] += 1;
        return true;
    }

    /** Uses one `item` up. False if the pilot has none. */
    use(item) {
        if (!this.has(item)) return false;
        this.counts[item] -= 1;
        this.spent[item] += 1;
        return true;
    }

    describe() {
        return { ...this.counts };
    }

    /** How many of each piece are gone: used up, or lost with a ship. */
    describeSpent() {
        return { ...this.spent };
    }
}
