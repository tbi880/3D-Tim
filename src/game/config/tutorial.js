/**
 * The first-flight tutorial: the steps the prologue walks a new pilot through
 * (`tutorial(...)` beats in story/chapters/prologue.js, played by state/Tutorial.js).
 *
 * Each step stops the game with a card on screen and waits for the pilot:
 *  - an `info` step explains part of the HUD and waits for "Next";
 *  - an `action` step names one control and waits until the pilot has really used it, on
 *    whatever they fly with (keyboard and mouse, touch screen, VR controllers). The input
 *    that ends the step is not swallowed: the game resumes with it applied.
 *
 * Fields of a step:
 *   kind       'info' | 'action'
 *   platforms  where the control exists (default: everywhere). A phone has no roll or view
 *              controls, so those steps are left out there.
 *   done       one-shot actions (see input/InputController.js) that complete the step
 *   allow      other one-shot actions let through while the step waits (the rest are ignored)
 *   signal     a held control (the tests are TUTORIAL_SIGNALS in state/Tutorial.js): the step
 *              completes when it is pressed after having been up (a fresh press, not a key
 *              already down)
 *   motion     the step completes once the steering stick has moved this far in all
 *   waitForHostile  the step holds off (game running) until there is a ship the pilot can lock
 *   needsTarget     the control only counts with a target locked, and the card says whether one is
 *   needsComms      the step is about the comms line on screen: with none there (the pilot has
 *                   already skipped it, so they know how) it is passed over
 *   needsAbility    the step is about the ship's ability (config/abilities.js): it is left out
 *                   for a ship that has none, and its text names the one this ship has
 *   practice   seconds of free flight after the step, before the next one stops the game again
 *   target     CSS selector of the HUD element to spotlight on the flat page, by platform
 *   place      where the card sits on the flat page: 'centre' (default) or 'top'
 *
 * Texts are `tutorial.<id>.title`, `.text` and `.keys` in the i18n files, each with optional
 * `.touch` and `.vr` twins.
 */

export const TUTORIAL_PLATFORM = Object.freeze({ DESKTOP: 'desktop', TOUCH: 'touch', VR: 'vr' });
const { DESKTOP, TOUCH, VR } = TUTORIAL_PLATFORM;
const STICKS = [DESKTOP, VR];

/** One-shot actions that are part of the tutorial itself. */
export const TUTORIAL_ACTION = Object.freeze({ NEXT: 'tutorial:next', SKIP: 'tutorial:skip' });

const LOCK_ACTIONS = ['cycleTarget', 'targetCrosshair'];

export const TUTORIAL_STEPS = Object.freeze({
    comms: {
        kind: 'action', done: ['skip'], needsComms: true, place: 'top',
        target: { [DESKTOP]: '.eod-comms', [TOUCH]: '.eod-comms' },
    },
    objective: {
        kind: 'info',
        target: { [DESKTOP]: '.eod-objective', [TOUCH]: '.eod-objective' },
    },
    steer: {
        kind: 'action', motion: 0.6, practice: 3,
        target: { [TOUCH]: '.eod-touch-stick' },
    },
    throttle: {
        kind: 'action', practice: 2.5,
        signal: 'throttle',
        target: { [DESKTOP]: '.eod-speed', [TOUCH]: '.eod-ship-compact' },
    },
    roll: {
        kind: 'action', platforms: STICKS, practice: 2.5,
        signal: 'roll',
    },
    boost: {
        kind: 'action', practice: 3,
        signal: 'boost',
        target: { [DESKTOP]: '.eod-meter--boost', [TOUCH]: '[data-tutorial="boost"]' },
    },
    view: {
        kind: 'action', platforms: STICKS, done: ['toggleView'], practice: 2,
    },
    radar: {
        kind: 'info',
        target: { [DESKTOP]: '.eod-radar', [TOUCH]: '.eod-radar' },
    },
    lock: {
        kind: 'action', done: LOCK_ACTIONS, waitForHostile: true, practice: 1,
        target: { [DESKTOP]: '.eod-target', [TOUCH]: '[data-tutorial="lock"]' },
    },
    beams: {
        kind: 'action', waitForHostile: true,
        signal: 'firePrimary',
        target: { [DESKTOP]: '.eod-meter--energy', [TOUCH]: '[data-tutorial="fire"]' },
    },
    status: {
        kind: 'info',
        target: { [DESKTOP]: '.eod-status', [TOUCH]: '.eod-ship-compact' },
    },
    power: {
        kind: 'action', done: ['power:attack', 'power:defense', 'power:cycle'], practice: 1,
        target: { [DESKTOP]: '.eod-power', [TOUCH]: '[data-tutorial="power"]' },
    },
    torpedo: {
        kind: 'action', allow: LOCK_ACTIONS, waitForHostile: true, needsTarget: true,
        signal: 'fireSecondary',
        target: { [DESKTOP]: '.eod-torpedoes', [TOUCH]: '[data-tutorial="torpedo"]' },
    },
    ability: {
        kind: 'action', needsAbility: true, done: ['ability'], allow: LOCK_ACTIONS, practice: 3,
        target: { [DESKTOP]: '.eod-ability', [TOUCH]: '[data-tutorial="ability"]' },
    },
    pause: {
        kind: 'info',
        target: { [TOUCH]: '.eod-touch-pause' },
    },
});

/** Every step in the order the prologue shows them; the card counts "3 / 15" along this list. */
export const TUTORIAL_ORDER = Object.freeze([
    'comms', 'objective', 'steer', 'throttle', 'roll', 'boost', 'view',
    'radar', 'lock', 'beams', 'status', 'power', 'torpedo', 'ability', 'pause',
]);

/** The step that ends the tutorial: once it is done the tutorial never shows again (until switched back on). */
export const TUTORIAL_LAST_STEP = TUTORIAL_ORDER.at(-1);

export const TUTORIAL_TIMING = Object.freeze({
    /** A card stays up at least this long, so a key already going down cannot dismiss it unread. */
    minShowSeconds: 0.45,
    /** Longest a step waits for its `ready` condition before it is dropped (it will be offered again next time). */
    readySeconds: 12,
    /** How long the "well done" tick stays up after a step with no practice time of its own. */
    doneSeconds: 0.9,
});

/**
 * Flight tips: cards of the same kind that are not part of the first flight. Each is shown once,
 * the first time the pilot is seen to need it (state/FlightTips.js decides when), stops the game
 * like an `info` step and waits for "Got it". Which have been shown is the `tipsSeen` setting;
 * switching the tutorial back on forgets them, so they can be shown again.
 *
 * Texts are `tutorial.<id>.title` and `.text`, with the same optional twins as a step's.
 * `figure` names the picture on the card (ui/tipFigures.js), drawn under its words.
 */
export const TUTORIAL_TIPS = Object.freeze({
    /** How to get a ship that out-turns you in front of the guns (state/PursuitWatch.js). */
    pursuit: { kind: 'info', figure: 'pursuit' },
});

/**
 * When the `pursuit` tip is due: the pilot has kept turning after an enemy for `seconds` and
 * still has nothing in the beams' ring (state/PursuitWatch.js has the whole test).
 */
export const PURSUIT_TIP = Object.freeze({
    /** Seconds of turning after an enemy with nothing to fire at. */
    seconds: 3,
    /** Stick deflection (0..1, both axes together) from which the pilot is turning in earnest. */
    stick: 0.5,
    /** The stick points at the enemy when the two directions are within this cosine of each other (0.5: 60 degrees). */
    towardCos: 0.5,
    /** How near the enemy has to be for this to be a fight: this many times the beams' range. */
    reach: 1.5,
});

/** What a single card is about, which its heading says: something to do with the controls, or a way to win. */
export const CARD_TOPIC = Object.freeze({ OPERATION: 'operation', STRATEGY: 'strategy' });

/**
 * The cards of a training match - a pilot's first multiplayer match, played alone
 * (config/battleRoyale.js `training`; modes/battleRoyale/TrainingCoach.js decides when each
 * comes up, and how seldom). Single cards like the flight tips, shown through the same
 * `Tutorial.showTip`, with a step's fields (`kind`, `done`, `signal`, `target`) and:
 *   topic    CARD_TOPIC. An `operation` card teaches a control at the moment it is first of
 *            use, and (kind 'action') waits until the pilot has used it; a `strategy` card says
 *            what to do to win, for the side the pilot flies for, and waits for "Got it".
 *   doneOn   by platform: the one-shot actions that complete the card there, in place of
 *            `done` (in a headset the refit window and the call for reinforcements are rows
 *            of the menu A opens, so there the card is done once that menu is open)
 * Texts are `tutorial.<id>.title`, `.text` and `.keys` with the usual `.touch` / `.vr` twins;
 * a card shown in a `variant` (the pilot's side, say) reads `tutorial.<id>.<variant>.text`
 * first (ui/tutorialText.js `cardText`). A training match in conquest shows the same cards
 * where the lesson is the same, some of them in variants of its own, and three that are only its
 * (modes/battleRoyale/TrainingCoach.js CONQUEST_LESSONS).
 */
export const TRAINING_CARDS = Object.freeze({
    /** Arrived: which side the pilot is on, what that side is good at, how it wins. */
    mpBrief: { kind: 'info', topic: CARD_TOPIC.STRATEGY },
    /** In the mouth of a station's dock: clamp on. */
    mpDock: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, done: ['match:dock'],
        target: { [DESKTOP]: '.eod-match-dock', [TOUCH]: '.eod-match-dock' },
    },
    /** A station taken: what it paid, and where the refit points are spent. */
    mpReward: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, done: ['match:refit'], doneOn: { [VR]: ['match:map'] },
        target: { [DESKTOP]: '.eod-match-buttons', [TOUCH]: '.eod-match-buttons' },
    },
    /** The drive is charged and the station here is the side's: the star map, and the way out. */
    mpJump: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, done: ['match:map'],
        target: { [DESKTOP]: '.eod-match-row--jump', [TOUCH]: '.eod-match-buttons' },
    },
    /** The planet is about to fall in, or falling: out, now. */
    mpFlee: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, done: ['match:map'],
        target: { [DESKTOP]: '.eod-match-row--planet', [TOUCH]: '.eod-match-buttons' },
    },
    /** The shield is gone and the hull is going: afterburner, defence power, the ability (and what the emergency shield does by itself). */
    mpDanger: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, signal: 'boost', done: ['ability', 'power:defense', 'power:cycle'],
        target: { [DESKTOP]: '.eod-status', [TOUCH]: '.eod-ship-compact' },
    },
    /** Outnumbered and under fire, with a call for reinforcements to spend. */
    mpSummon: {
        kind: 'action', topic: CARD_TOPIC.OPERATION, done: ['match:summon'], doneOn: { [VR]: ['match:map'] },
        target: { [DESKTOP]: '.eod-match-buttons', [TOUCH]: '.eod-match-buttons' },
    },
    /** Shot down: how a pilot comes back, and what keeps a side in the match. */
    mpRespawn: {
        kind: 'info', topic: CARD_TOPIC.OPERATION,
        target: { [DESKTOP]: '.eod-match-respawn', [TOUCH]: '.eod-match-respawn' },
    },
    /** A planet with another side's garrison at its station: how to take it, or whether to. */
    mpContest: { kind: 'info', topic: CARD_TOPIC.STRATEGY },
    /** Another side is docked at a station the pilot's side holds. */
    mpDefend: { kind: 'info', topic: CARD_TOPIC.STRATEGY },
    /** The last stand has begun: how the match is won from here. */
    mpFinal: { kind: 'info', topic: CARD_TOPIC.STRATEGY },
    /** Conquest (modes/conquest/): what the clock and the ore at the top of the screen say - what a held station yields, and that the most ore wins. */
    cqScore: {
        kind: 'info', topic: CARD_TOPIC.STRATEGY,
        target: { [DESKTOP]: '.eod-conquest-score', [TOUCH]: '.eod-conquest-score' },
    },
    /** Conquest: the last minutes - what to do with them, for a side that leads and for one that does not. */
    cqClosing: {
        kind: 'info', topic: CARD_TOPIC.STRATEGY,
        target: { [DESKTOP]: '.eod-conquest-score', [TOUCH]: '.eod-conquest-score' },
    },
    /** Conquest: the side that is behind is protected (modes/conquest/protection.js) - what that is, and what to do while it lasts, for the side it helps and for the others. */
    cqProtection: {
        kind: 'info', topic: CARD_TOPIC.STRATEGY,
        target: { [DESKTOP]: '.eod-conquest-score', [TOUCH]: '.eod-conquest-score' },
    },
});

/** A single card by its id: a flight tip, or a card of a training match. Null for anything else. */
export function tutorialCard(cardId) {
    return TUTORIAL_TIPS[cardId] ?? TRAINING_CARDS[cardId] ?? null;
}

/** The one-shot actions that complete an action step or card on the controls in use (`doneOn`, else `done`). */
export function doneActions(def, platform) {
    return def.doneOn?.[platform] ?? def.done ?? [];
}

/**
 * @param {string} stepId
 * @param {string} platform TUTORIAL_PLATFORM
 * @param {{ ability?: object | null } | null} [ship] the ship being flown (a step about its ability needs it to have one)
 */
export function tutorialStepApplies(stepId, platform, ship = null) {
    const step = TUTORIAL_STEPS[stepId];
    if (!step || (step.platforms && !step.platforms.includes(platform))) return false;
    return !step.needsAbility || Boolean(ship?.ability);
}

/** The steps a pilot is shown, in order: those of their platform and, for the ability, of their ship. */
export function tutorialStepsFor(platform, ship = null) {
    return TUTORIAL_ORDER.filter((stepId) => tutorialStepApplies(stepId, platform, ship));
}
