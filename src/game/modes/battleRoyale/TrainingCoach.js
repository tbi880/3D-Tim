import { BATTLE_ROYALE, SIDE_SEATS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { areHostile } from '../../core/systems/damage.js';
import { hasTranslation } from '../../i18n/index.js';
import { MATCH_PHASE } from '../../net/match/matchState.js';
import { isPirate } from './allegiance.js';
import { BR_EVENT } from './battleRoyaleProtocol.js';
import { PLANET_STATUS } from './collapse.js';
import { EQUIPMENT } from './equipment.js';
import { STATION_TAG } from './station.js';

const TUNING = BATTLE_ROYALE.training.coach;
/** The planet the stargate stands at: there is nowhere further out to jump to from it. */
const GATE_PLANET = STAR_SYSTEM.planets.find((planet) => planet.gate).id;
/** The variant of a card for a pirate, where a pirate is told something else (no fleet, no reinforcements). */
const PIRATE = 'pirate';
/** The variant of the card about getting away for a ship with no ability to press. */
const NO_ABILITY = 'plain';
const { capture, equipment, jump, station, summon } = BATTLE_ROYALE;

/**
 * The lessons of a training match, the most pressing first. Each is a card (config/tutorial.js
 * TRAINING_CARDS, by `id`) and the moment for it:
 *   when(view)   whether that moment has come (`view` is TrainingCoach.look: the match as the
 *                pilot's device has it, and a few things worked out from it)
 *   gap          seconds of play that must have passed since the last card was put away
 *   card(view)   which of the card's texts to show and what to fill it in with:
 *                `{ variant, params }` (Tutorial.showTip), both optional
 * A lesson is given once in a match.
 */
const LESSONS = Object.freeze([
    {
        // First of all, once the ship has dropped out of warp: the side, and how it wins.
        id: 'mpBrief',
        gap: 0,
        when: (view) => view.flying && view.settled,
        card: (view) => ({ variant: view.side, params: { pilots: SIDE_SEATS[view.side], points: capture.points, piratePoints: capture.piratePoints } }),
    },
    {
        id: 'mpRespawn',
        gap: TUNING.promptGap,
        when: (view) => view.down && view.sinceDown >= TUNING.settle,
        card: ({ you }) => {
            const { stations, contested, falling, wait, next } = you.respawn;
            // (A side with no station to come back to waits for a comrade to take one.)
            return { variant: stations.length + contested.length + falling.length === 0 ? 'none' : null, params: { wait, next } };
        },
    },
    {
        id: 'mpFlee',
        gap: TUNING.urgentGap,
        when: (view) => view.flying && view.doomed,
        card: ({ you }) => ({ variant: you.jump.cooldown > 0 ? 'charging' : null, params: { seconds: you.jump.cooldown } }),
    },
    {
        id: 'mpDanger',
        gap: TUNING.urgentGap,
        // (Not what the black hole's pull takes: there is no getting away from that but by a jump.)
        when: (view) => view.flying && !view.docked && view.here.status === PLANET_STATUS.SAFE
            && view.ship.shieldFraction <= TUNING.dangerShield && view.ship.hullFraction < TUNING.dangerHull,
        card: ({ you, ship }) => ({
            // The ship's own ability is one more thing to press, if it has one.
            variant: ship.ability ? null : NO_ABILITY,
            params: {
                name: ship.ability ? { key: `ability.${ship.ability.def.id}.name` } : '',
                // And what happens by itself at the last moment - for a pilot who carries the piece.
                shield: {
                    key: you.equipment[EQUIPMENT.EMERGENCY_SHIELD] > 0 ? 'tutorial.mpDanger.shieldAboard' : 'tutorial.mpDanger.shieldNone',
                    params: { seconds: equipment.emergencyShieldSeconds },
                },
            },
        }),
    },
    {
        id: 'mpDock',
        gap: TUNING.promptGap,
        when: (view) => view.flying && Boolean(view.you.dock?.ready),
        card: ({ you }) => ({ params: { seconds: you.dock.seconds } }),
    },
    {
        id: 'mpReward',
        gap: TUNING.promptGap,
        when: (view) => view.flying && !view.docked && view.you.points > 0,
        card: (view) => ({ variant: view.pirate ? PIRATE : null, params: { points: view.you.points } }),
    },
    {
        id: 'mpSummon',
        gap: TUNING.urgentGap,
        when: (view) => view.flying && !view.docked && view.you.summons > 0
            && view.hostile >= TUNING.hostileFew && view.hostile > view.friendly && view.ship.shieldFraction < TUNING.pressedShield,
        card: () => ({ params: { count: summon.count } }),
    },
    {
        id: 'mpDefend',
        gap: TUNING.urgentGap,
        when: (view) => view.flying && view.alarm !== null,
        card: (view) => ({ params: { planet: { key: `mp.planet.${view.alarm}` } } }),
    },
    {
        id: 'mpContest',
        gap: TUNING.gap,
        when: (view) => view.flying && view.settled && !view.mine && view.hostile >= TUNING.hostileFew,
        card: (view) => ({ variant: view.pirate ? PIRATE : null }),
    },
    {
        id: 'mpJump',
        gap: TUNING.gap,
        when: (view) => view.flying && view.settled && !view.docked && view.mine && view.here.id !== GATE_PLANET
            && view.here.status === PLANET_STATUS.SAFE && view.you.jump.cooldown === 0 && !view.you.jump.trapped,
        card: () => ({ params: { cooldown: jump.cooldown } }),
    },
    {
        id: 'mpFinal',
        gap: TUNING.urgentGap,
        when: (view) => view.flying && view.state.finalStand !== null,
        card: (view) => ({
            variant: view.pirate ? PIRATE : null,
            params: { gate: { key: `mp.planet.${GATE_PLANET}` }, minutes: Math.max(1, Math.round(view.state.finalStand / 60)), seconds: station.heldSeconds },
        }),
    },
]);

/** The ids of the lessons, in the order they are weighed (for tests and tools). */
export const TRAINING_LESSONS = Object.freeze(LESSONS.map((lesson) => lesson.id));

/**
 * The teacher of a training match (config/battleRoyale.js `training`): the battle royale's
 * presenter has one in such a match, and none in any other.
 *
 * It watches the match as the pilot's own device sees it and, at the moments worth it, has the
 * tutorial put a card up (state/Tutorial.js `showTip`) - which stops the game until the pilot
 * has read it or done what it asks; a training match is played alone, so it can be stopped. The
 * cards are of two kinds, and say which: how to work something (the dock, the star map, the
 * refit window, getting away, coming back), shown the first time that thing is of use; and what
 * to do to win, in the words for the side the pilot chose. Every card comes once, and never
 * hard on the heels of another (`coach` in the config).
 *
 * Between the cards it says what to do next, in the objective line of the HUD (`nextStep`): a
 * pilot is never left wondering what the last card was leading to.
 *
 * It only looks, and speaks: nothing here changes the match.
 */
export class TrainingCoach {
    /**
     * @param {object} params
     * @param {import('./BattleRoyalePresenter.js').BattleRoyalePresenter} params.presenter
     * @param {object} params.client the match on this device (net/match/ClientMatch.js): its `state`
     * @param {import('../../state/GameSession.js').GameSession} params.session
     */
    constructor({ presenter, client, session }) {
        this.presenter = presenter;
        this.client = client;
        this.session = session;
        /** False once the pilot has had enough of being taught: no more cards (the next-step line stays). */
        this.enabled = true;
        /** The lessons given so far, by card id. */
        this.given = new Set();
        /** Seconds of play since the last card was put away. */
        this.quiet = Infinity;
        /** True from putting a card up until it is seen to be gone. */
        this.showing = false;
        /** The planet the pilot's ship is at, and for how many seconds of play it has been there. */
        this.place = null;
        this.sinceArrival = 0;
        /** Seconds of play since the pilot was shot down (0 while they fly). */
        this.sinceDown = 0;
        /** A station of the side's that another side is docked at, as last heard: { planet, left } - `left` seconds it is still worth a card - or null. */
        this.alarm = null;
    }

    /** Switches the cards off, or back on (the menu of a training match). */
    setEnabled(enabled) {
        this.enabled = Boolean(enabled);
    }

    /** Something the rules announced (BattleRoyalePresenter.onEvent). */
    noteEvent(name, data) {
        if (name === BR_EVENT.STATION_ALARM && typeof data?.planet === 'string') this.alarm = { planet: data.planet, left: TUNING.alarmSeconds };
    }

    /**
     * The match as the coach weighs it this frame, or null while there is nothing to teach
     * (no word from the host yet, the story before the match, its ending).
     */
    look() {
        const state = this.client.state;
        const you = state?.you;
        if (!you || state.phase !== MATCH_PHASE.PLAYING || state.intro !== null) return null;
        const here = state.planets.find((planet) => planet.id === you.planet) ?? null;
        const ship = this.session.world.player;
        const flying = you.alive && Boolean(here) && Boolean(ship?.alive) && !ship.arriving && you.jump.spool === null;
        const forces = here?.forces ?? null;
        const friendly = forces?.[you.faction] ?? 0;
        const all = forces ? Object.values(forces).reduce((sum, count) => sum + count, 0) : 0;
        const untilChange = here?.changesIn ?? null;
        return {
            state,
            you,
            here,
            ship,
            side: you.faction,
            pirate: isPirate(you.faction),
            /** In a ship, out of warp, not in a jump's last seconds. */
            flying,
            /** Shot down, with a comeback to wait for. */
            down: !you.alive && Boolean(you.respawn) && !you.out,
            docked: you.dock?.left != null,
            /** The station here is the pilot's side's. */
            mine: Boolean(here) && here.owner === you.faction,
            friendly,
            hostile: all - friendly,
            /** The planet here is falling in, or about to: there is nothing to stay for. */
            doomed: Boolean(here) && (here.status === PLANET_STATUS.COLLAPSING
                || (here.status === PLANET_STATUS.SAFE && untilChange !== null && untilChange <= TUNING.fleeAhead)),
            /** Long enough at this place to have looked round. */
            settled: this.sinceArrival >= TUNING.settle,
            sinceDown: this.sinceDown,
            /** The planet of a station of the side's that is being taken, heard of a moment ago; null if none (or it is this one: the pilot sees that). */
            alarm: this.alarm && this.alarm.planet !== you.planet ? this.alarm.planet : null,
        };
    }

    /** True while a card may come up: the pilot is at the helm (or down), and nothing else has the screen. */
    get mayInterrupt() {
        const { presenter, client, session } = this;
        if (!this.enabled || session.tutorial.busy || !session.canFreeze) return false;
        if (presenter.outro || presenter.intro || presenter.panel !== null || presenter.refitOpen) return false;
        // (Nor into the streaks of a jump, the replay of a lost flight, or something being typed.)
        return !client.replay && !session.chat.isOpen && !(session.world.warpFactor > 0.05);
    }

    /**
     * Once a frame of the match (BattleRoyalePresenter.update; not while the game stands still).
     * @param {number} dt seconds of play since the last frame
     */
    update(dt) {
        const { tutorial } = this.session;
        if (this.showing && !tutorial.busy) {
            this.showing = false;
            this.quiet = 0;
        }
        this.quiet += dt;
        if (this.alarm && (this.alarm.left -= dt) <= 0) this.alarm = null;

        const view = this.look();
        const at = view?.flying ? view.you.planet : null;
        this.sinceArrival = at !== null && at === this.place ? this.sinceArrival + dt : 0;
        this.place = at;
        this.sinceDown = view && !view.you.alive ? this.sinceDown + dt : 0;
        if (!view) return;
        view.settled = this.sinceArrival >= TUNING.settle;
        view.sinceDown = this.sinceDown;
        if (!this.mayInterrupt) return;

        const lesson = LESSONS.find((each) => !this.given.has(each.id) && this.quiet >= each.gap && each.when(view));
        if (!lesson || !tutorial.showTip(lesson.id, lesson.card?.(view) ?? {})) return;
        this.given.add(lesson.id);
        this.showing = true;
        // (An alarm that has had its card is not kept for another.)
        if (lesson.id === 'mpDefend') this.alarm = null;
    }

    /**
     * What to do next, for the objective line of the HUD: `{ key, params }`, or null where the
     * match's own line already says it (docking, a planet falling in, the last stand, a dock
     * that is taken). Worded for the controls in the pilot's hands, where they have a name.
     */
    nextStep() {
        const view = this.look();
        if (!view?.flying || view.docked || view.state.finalStand !== null || view.here.status !== PLANET_STATUS.SAFE) return null;
        const { you, here } = view;
        if (!view.mine) {
            if (here.docking) return null;
            return this.step(this.dockGuarded(view) ? 'clear' : 'dock');
        }
        if (you.points > 0) return this.step('refit', { points: you.points });
        if (you.picks > 0) return this.step('pick');
        if (here.id === GATE_PLANET) return null;
        return you.jump.cooldown > 0 ? this.step('charging', { seconds: you.jump.cooldown }) : this.step('jump');
    }

    /**
     * Whether something hostile is near enough to the dock here to shoot a ship off it
     * (`coach.dockWatch` metres from its mouth, which the HUD's waypoint marks while the station
     * is not the side's): then the next step is to deal with that first.
     */
    dockGuarded({ ship }) {
        const { waypoint, world } = this.session;
        if (waypoint?.placement?.anchor !== STATION_TAG) return false;
        return world.ships.some((other) => other.alive && other !== ship && !other.invulnerable && other.cls.kind !== 'module'
            && areHostile(ship, other) && other.distanceToPoint(waypoint.position) < TUNING.dockWatch);
    }

    /** One of the next-step lines (`mp.training.step.<name>`), in its twin for the controls in use if it has one. */
    step(name, params = null) {
        const key = `mp.training.step.${name}`;
        const twin = `${key}.${this.session.tutorial.platform}`;
        return { key: hasTranslation(twin) ? twin : key, params };
    }
}
