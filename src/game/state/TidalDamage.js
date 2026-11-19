import { TIDE_STRESS } from '../config/tidalStress.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { tidalHold, tidalStage } from '../core/systems/tidalStress.js';
import { CHIP_SPOTS, CRACK_IMPACTS, crackGrowthAt } from '../scene/effects/canopyCracks.js';

/**
 * What a black hole's pull does to the ship flown on this device, as its pilot sees and hears
 * it (config/tidalStress.js has the stages; the flying itself is core/systems/tidalStress.js).
 *
 * Nothing here is simulated or sent: it is read off the pilot's own ship every frame - how
 * hard it is pulled (`tidePull`), how much hull it has left - and everything that shows it
 * reads this: the canopy's cracks (scene/CanopyCracks.jsx), the debris that strikes the hull
 * (scene/TidalDebris.jsx), the instruments (ui/GameHud.jsx, xr/VRHud.jsx), the cabin lights,
 * the sounds (audio/SoundEngine.js), the shaking camera and the controllers in the hands.
 *
 *  - Each stage of the damage begins with a blow: a piece of debris strikes the canopy, and
 *    the cracks of that stage run out from where it struck.
 *  - Lesser debris strikes all the while, the oftener the harder the pull: on the canopy it
 *    leaves a chip, elsewhere only a knock.
 *  - Cracked glass stays cracked: out of the pull (jumped away, or behind a gravity shield)
 *    the helm is the pilot's again at once and the instruments clear, but the cracks are there
 *    until the hull is mended past their mark or the pilot has a new ship.
 */

/** Seconds between a piece of debris being seen coming and its striking. */
const FLIGHT = 0.6;
/** Seconds the cracks of one stage take to run out. */
const CRACKS_RUN = 1.5;
/** Seconds between two lesser strikes at the least pull that throws any, and at the hardest; each gap is this much shorter or longer by chance. */
const STRIKE_GAP = [9, 1.5];
const STRIKE_GAP_SPREAD = 0.45;
/** No debris flies at a pull weaker than this (the planet is only beginning to come apart). */
const DEBRIS_FROM = 0.18;
/** How many of the lesser strikes land on the canopy, while it has room for another chip. */
const GLASS_SHARE = 0.4;
/** How fast `dread` follows (1/s). */
const DREAD_FOLLOW = 2;

export class TidalDamage {
    /**
     * @param {import('../core/EventBus.js').EventBus} events the world's events: strikes are announced there
     * @param {() => number} [random] 0..1, for the tests
     */
    constructor(events, random = Math.random) {
        this.events = events;
        this.random = random;
        /** The ship this is about (the pilot's own, as it was last frame). */
        this.ship = null;
        this.serial = 0;
        this.reset();
    }

    reset() {
        /** 0..1 how hard the pull is on the ship now (0: none, or held off). */
        this.pull = 0;
        /** 0..3 the stage of the damage while the pull lasts, by the hull gauge (0 out of the pull). */
        this.stage = 0;
        /** 0..3 the stage whose cracks are in the canopy (they stay when the pull is gone). */
        this.cracks = 0;
        /** 0..1 how far the cracks have run (scene/effects/canopyCracks.js `birth`). */
        this.growth = 0;
        /** How many chips lesser debris has left in the canopy. */
        this.chips = 0;
        /** 0..1 how near the end the ship is: nothing above half its hull, 1 with none left. Eased. */
        this.dread = 0;
        /** Debris on its way: [{ id, lands, strength, glass, stage, spot, chip }]. */
        this.incoming = [];
        /** Seconds until the next lesser strike is thrown; null out of the pull. */
        this.wait = null;
    }

    /** True while the instruments are failing altogether (the last stage, in the pull). */
    get failed() {
        return this.stage >= TIDE_STRESS.stages.length;
    }

    /**
     * @param {import('../core/World.js').World} world
     * @param {number} dt seconds (0 while the game stands still)
     */
    update(world, dt) {
        const ship = world.player;
        if (ship !== this.ship) {
            // Another ship (a new one, another place): its canopy is whole.
            this.ship = ship ?? null;
            this.reset();
        }
        if (!ship?.alive) {
            if (this.pull > 0 || this.incoming.length > 0) {
                this.pull = 0;
                this.stage = 0;
                this.incoming.length = 0;
                this.wait = null;
            }
            this.dread = Math.max(0, this.dread - DREAD_FOLLOW * dt);
            return;
        }
        const hull = ship.hullFraction;
        this.pull = ship.arriving ? 0 : Math.max(0, ship.tidePull);
        const marks = tidalStage(hull);
        this.stage = this.pull > 0 ? marks : 0;

        // The cracks: one stage more with each blow while the pull lasts; mended glass when the hull is.
        if (this.pull <= 0 && this.cracks > marks) this.cracks = marks;
        const blowComing = this.incoming.some((strike) => strike.stage > 0);
        if (this.stage > this.cracks && !blowComing) this.throw({ strength: 1, glass: true, stage: this.cracks + 1, spot: CRACK_IMPACTS[this.cracks], chip: -1 });
        const full = crackGrowthAt(this.cracks);
        this.growth = this.growth > full ? full : Math.min(full, this.growth + dt / (CRACKS_RUN * CRACK_IMPACTS.length));

        // Lesser debris, the oftener the harder the pull.
        if (this.pull >= DEBRIS_FROM) {
            const hard = Math.min(1, (this.pull - DEBRIS_FROM) / (1 - DEBRIS_FROM));
            if (this.wait === null) this.wait = this.gap(hard) * this.random();
            this.wait -= dt;
            if (this.wait <= 0) {
                this.wait = this.gap(hard);
                const glass = this.chips < CHIP_SPOTS.length && this.random() < GLASS_SHARE;
                this.throw({ strength: (0.25 + 0.45 * this.random()) * (0.6 + 0.4 * hard), glass, stage: 0, spot: glass ? CHIP_SPOTS[this.chips] : null, chip: glass ? this.chips : -1 });
            }
        } else {
            this.wait = null;
        }

        for (let i = this.incoming.length - 1; i >= 0; i--) {
            const strike = this.incoming[i];
            strike.lands -= dt;
            if (strike.lands > 0) continue;
            this.incoming.splice(i, 1);
            this.land(strike);
        }

        const dread = this.pull > 0 ? tidalHold(this.pull) * Math.min(1, Math.max(0, (TIDE_STRESS.stages[1] - hull) / TIDE_STRESS.stages[1])) : 0;
        this.dread += (dread - this.dread) * (1 - Math.exp(-DREAD_FOLLOW * dt));
    }

    gap(hard) {
        const gap = STRIKE_GAP[0] + (STRIKE_GAP[1] - STRIKE_GAP[0]) * hard;
        return gap * (1 - STRIKE_GAP_SPREAD + 2 * STRIKE_GAP_SPREAD * this.random());
    }

    /**
     * A piece of debris is on its way.
     * `strike`: { id, lands (seconds until it strikes), strength 0..1, glass (it will strike the
     * canopy), stage (1..3 when it is the blow that opens that stage's cracks, else 0), spot
     * ([az, el] degrees on the canopy, when `glass`), chip (the number of the chip it leaves, else -1) }.
     */
    throw(strike) {
        strike.id = ++this.serial;
        strike.lands = FLIGHT;
        this.incoming.push(strike);
        this.events.emit(GAME_EVENTS.TIDE_INCOMING, { strike });
    }

    land(strike) {
        if (strike.stage > 0) this.cracks = Math.max(this.cracks, strike.stage);
        else if (strike.chip >= 0) this.chips = Math.max(this.chips, strike.chip + 1);
        this.events.emit(GAME_EVENTS.TIDE_STRIKE, { strike });
    }
}
