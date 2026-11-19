import { Quaternion, Vector3 } from 'three';
import { TIDE_STRESS } from '../../config/tidalStress.js';
import { approach, clamp } from '../math.js';

/**
 * A ship in a black hole's pull (config/tidalStress.js): how much of its helm is left, and how
 * it tumbles.
 *
 * Everything here is worked out from what the host and the pilot's own device both know at
 * every step - how hard the pull is on the ship (`ship.tidePull`, set by the game mode on the
 * host and by its presenter on the device), how much hull it has left, and who flies it - and
 * from nothing else: no clock of its own, no chance. So the device that flies its ship ahead
 * of the host (net/match/ShipPredictor.js) flies it the way the host does.
 */

/** A straight line through `points` ([x, y], x falling), read at `x`. */
function along(points, x) {
    if (x >= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
        const [x1, y1] = points[i];
        if (x >= x1) {
            const [x0, y0] = points[i - 1];
            return y0 + (y1 - y0) * ((x0 - x) / (x0 - x1));
        }
    }
    return points[points.length - 1][1];
}

/**
 * How bad the damage is, by the hull gauge alone: 0 none, then 1, 2, 3 as the hull falls
 * under each mark of `TIDE_STRESS.stages`.
 * @param {number} hullFraction 0..1
 */
export function tidalStage(hullFraction) {
    const { stages } = TIDE_STRESS;
    let stage = 0;
    while (stage < stages.length && hullFraction < stages[stage]) stage += 1;
    return stage;
}

/** 0..1: how far the pull has taken hold of a ship it pulls this hard (`ship.tidePull`). Eased, so nothing starts with a jerk. */
export function tidalHold(pull) {
    const t = clamp(pull / TIDE_STRESS.takesHold, 0, 1);
    return t * t * (3 - 2 * t);
}

/** A number that is a pilot's own (from their id), 0..1: which way their ship tumbles. */
function pilotNumber(pilotId) {
    if (pilotId == null) return 0;
    const text = String(pilotId);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0) / 4294967296;
}

const NONE = Object.freeze({ helm: 1, quickness: 1, pitch: 0, yaw: 0, roll: 0 });

/**
 * What the pull does to a ship's flying this step.
 * @param {import('../Ship.js').Ship} ship
 * @param {object} out written into and returned (when there is a pull)
 * @returns {{
 *   helm: number,       0..1 the share of its turn rates the helm still has
 *   quickness: number,  0..1 how quickly it still answers (a share of the ship's own)
 *   pitch: number, yaw: number, roll: number   radians a second the hull turns by itself, about its own axes
 * }} `out`, or an object that says "nothing" when no pull is on the ship
 */
export function tidalHandling(ship, out) {
    const pull = ship.tidePull;
    if (!(pull > 0)) return NONE;
    const hull = clamp(ship.hullFraction, 0, 1);
    const hold = tidalHold(pull);
    const lost = hold * along(TIDE_STRESS.helmLost, hull);
    out.helm = (1 - TIDE_STRESS.heavy * Math.min(1, pull)) * (1 - lost);
    out.quickness = 1 - (1 - TIDE_STRESS.slowest) * lost;

    const rate = hold * along(TIDE_STRESS.tumble, hull);
    if (rate <= 0) {
        out.pitch = 0;
        out.yaw = 0;
        out.roll = 0;
        return out;
    }
    // The axis wanders as the hull goes: the hull gauge is the one clock both devices read alike.
    const own = pilotNumber(ship.pilotId);
    const turn = own * Math.PI * 2 + (1 - hull) * TIDE_STRESS.wander;
    const way = own < 0.5 ? 1 : -1;
    const pitch = Math.sin(turn) * TIDE_STRESS.nose;
    const yaw = Math.cos(turn * 0.7 + 1) * TIDE_STRESS.nose * 0.7;
    const roll = way * TIDE_STRESS.roll;
    const scale = rate / Math.hypot(pitch, yaw, roll);
    out.pitch = pitch * scale;
    out.yaw = yaw * scale;
    out.roll = roll * scale;
    return out;
}

// ---- A great hull with nobody at its helm ----------------------------------------------------

const scratchAxis = new Vector3();
const scratchTurn = new Quaternion();

/**
 * True for a hull the pull has taken out of anybody's hands: a computer-flown one, big enough
 * (`TIDE_STRESS.adrift.hull`), that is pulled at all. A part bolted to another hull goes with that hull.
 * @param {import('../Ship.js').Ship} ship
 */
export function isAdrift(ship) {
    return ship.tidePull > 0 && !ship.isPlayer && !ship.parent && ship.boundingRadius >= TIDE_STRESS.adrift.hull;
}

/**
 * True for a hull that burns while a black hole pulls at the place it is at (World `tide`):
 * the same great hulls, the station among them, whoever flies them - but not one behind a
 * gravity shield, nor a stargate. What every device can tell for itself.
 * @param {import('../Ship.js').Ship} ship
 */
export function burnsInPull(ship) {
    return ship.alive && !ship.arriving && !ship.parent && !ship.tideProof && !ship.cls.portal && ship.boundingRadius >= TIDE_STRESS.adrift.hull;
}

/** How many places on such a hull are burning when the pull shows this hard on the place (World `tide.strain`, 0..1). */
export function burningPlaces(strain) {
    const { burning } = TIDE_STRESS.fires;
    return strain > 0 ? Math.min(burning, 1 + Math.floor(strain * burning)) : 0;
}

/** Radians a second a hull of this size (its bounding radius, metres) is turning at the hardest pull. */
export function adriftRate(radius) {
    const { rate, size, slowing } = TIDE_STRESS.adrift;
    return rate * (size / Math.max(1, radius)) ** slowing;
}

/**
 * One step of a hull adrift in the pull (`isAdrift`): it turns over, out of control - faster
 * the harder it is pulled, about an axis of its own that wanders - and drifts on with its
 * engines dead. It steers nowhere and its own guns are silent (what is bolted to it still fires).
 * Nothing here is chance: which way it goes is the hull's own (from its id).
 * @param {import('../Ship.js').Ship} ship
 * @param {number} dt seconds
 */
export function updateAdrift(ship, dt) {
    const { adrift } = TIDE_STRESS;
    const most = adriftRate(ship.boundingRadius);
    const rate = approach(ship.spin.length(), most * Math.min(1, ship.tidePull), (most / adrift.builds) * dt);
    const turn = ship.id * 2.4 + ship.tumbled * adrift.wander;
    scratchAxis.set(Math.sin(turn), Math.cos(turn * 0.7 + 1) * adrift.yaw, (ship.id % 2 ? 1 : -1) * adrift.roll).normalize();
    ship.quaternion.multiply(scratchTurn.setFromAxisAngle(scratchAxis, rate * dt)).normalize();
    ship.tumbled += rate * dt;
    ship.spin.copy(scratchAxis).applyQuaternion(ship.quaternion).multiplyScalar(rate);

    ship.speed = ship.velocity.length() * Math.max(0, 1 - adrift.slows * dt);
    if (ship.speed > 1e-3) ship.velocity.setLength(ship.speed);
    else ship.velocity.set(0, 0, 0);
    ship.ai.wantsFire = false;
}
