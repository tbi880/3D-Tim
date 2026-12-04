import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TIDE_ALERTS } from '../config/tidalStress.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { hasTranslation } from '../i18n/index.js';
import { isTouchDevice, watchTouchDevice } from '../input/device.js';
import { PHASE, SESSION_EVENTS } from '../state/GameSession.js';
import { useGameStore, useT } from '../state/gameStore.js';
import { abilityStateText } from './abilityText.js';
import CommsPanel from './CommsPanel.jsx';
import MessageFeed from './MessageFeed.jsx';
import ChatPanel from './multiplayer/ChatPanel.jsx';
import { VoiceStrip } from './multiplayer/VoicePanel.jsx';
import { ConquestScore, DockPrompt, GearStrip, MatchAlerts, MatchButtons, MatchStatus, RaidVotePrompt, RespawnPrompt, SpoilsNote, TeamPanel, WatchTag } from './multiplayer/MatchHud.jsx';

/**
 * The in-flight HUD. Each panel subscribes to one slice of the game store (refreshed about
 * ten times a second by GameSession.publishHud). Fast-moving elements - reticle, target
 * brackets, radar - are drawn on canvases by scene/HudCanvasBridge.jsx instead.
 *
 * Panels are not placed one by one. Each goes into one of a few docks - a column top left,
 * one top centre, one top right, a stack at the bottom centre - and a dock stacks what is in
 * it, so panels that come up together (the objective and the match status, a hint and the
 * choice of where to come back, a dock prompt and the comms line, the target and a match's
 * news under it) push each other along instead of covering each
 * other. The docks are sized in hud.css to keep clear of one another, of the corners (the
 * gauges on a desktop; the stick and the buttons on a touch screen) and of the reticle.
 */

/**
 * Whether to lay the HUD out for fingers. Followed live, not decided once: a browser's phone
 * emulation switched off, or a trackpad keyboard put on a tablet, changes it mid-flight - and
 * the panels must then change with the stylesheet (which follows the same media query),
 * or phone panels end up placed by desktop rules, all piled in a corner.
 */
function useTouchLayout() {
    return useSyncExternalStore(watchTouchDevice, isTouchDevice, () => false);
}

/** A desktop window this short (a laptop's 720 px and less; hud.css uses the same line) has no room for a tall status panel. */
const SHORT_WINDOW = '(max-height: 760px)';
const shortWindow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(SHORT_WINDOW).matches;
function watchShortWindow(onChange) {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
    const query = window.matchMedia(SHORT_WINDOW);
    if (query.addEventListener) {
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }
    // Safari before 14.
    query.addListener(onChange);
    return () => query.removeListener(onChange);
}

/** Whether the window is too short for the ship's ability to stand on the status panel (it then goes to the guns' panel). */
function useShortWindow() {
    return useSyncExternalStore(watchShortWindow, shortWindow, () => false);
}

const percent = (fraction) => `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;

/*
 * In a match, a pilot who is down and watching a comrade fly sees that ship's instruments in
 * the ship panels (`hud.watching` is the comrade's player id; GameSession.publishHud): their
 * shields and hull, power mode, fuel, afterburner, torpedoes, speed and throttle, ability and
 * target. The panels then name whose they are (WatchTag) and show no keys: these do not fly it.
 */

/** What a failed readout shows instead of its figure. */
const RUBBISH = ['ERR', '--', '###', '0x3F', 'NaN', '?%', '1E9', '////'];
/** A failed readout changes this often (ms), and this seldom shows the true figure for a moment. */
const RUBBISH_MS = 140;
const TRUTH_SHOWS = 0.22;

/**
 * A figure on the ship's own instruments. With the instruments failed - the last stage of what
 * a black hole's pull does to the ship (`hud.fault`, state/TidalDamage.js) - it reads rubbish,
 * the true figure showing through now and then.
 */
function useReadout(text) {
    const failed = useGameStore((state) => (state.hud?.fault ?? 0) >= 3);
    const [rubbish, setRubbish] = useState(null);
    useEffect(() => {
        if (!failed) {
            setRubbish(null);
            return undefined;
        }
        const scramble = () => setRubbish(Math.random() < TRUTH_SHOWS ? null : RUBBISH[Math.floor(Math.random() * RUBBISH.length)]);
        scramble();
        const timer = setInterval(scramble, RUBBISH_MS);
        return () => clearInterval(timer);
    }, [failed]);
    return failed && rubbish !== null ? rubbish : text;
}

function Meter({ label, value, tone, warning = false, live = false }) {
    const figure = useReadout(percent(value));
    return (
        <div className={`eod-meter eod-meter--${tone} ${warning ? 'eod-meter--warning' : ''} ${live ? 'eod-meter--live' : ''}`}>
            <span className="eod-meter-label">{label}</span>
            <div className="eod-meter-track"><div className="eod-meter-fill" style={{ width: percent(value) }} /></div>
            <span className="eod-meter-value">{figure}</span>
        </div>
    );
}

function shipTitle(t, ship) {
    return ship.callsign ?? t(ship.nameKey);
}

/** One pip per torpedo tube, lit while the tube is loaded. */
function TorpedoTubes({ loaded, capacity }) {
    return (
        <div className="eod-torpedo-tubes">
            {Array.from({ length: capacity }, (_, index) => (
                <span key={index} className={`eod-torpedo ${index < loaded ? 'eod-torpedo--loaded' : ''}`} />
            ))}
        </div>
    );
}

/** How a hostile ship's hull bar is coloured: purple while nothing can hurt it yet. */
const hostileHullTone = (ship) => (ship.invulnerable ? 'locked' : 'hostile');

/**
 * The ship's active ability (config/abilities.js), the first thing on the status panel so that
 * it can be read at a glance: its key (`keyed`: not on a ship being watched) and name, in large
 * what it is doing - ready, the seconds its effect still runs, the seconds until it is back - and
 * a bar that empties while it runs and refills as it recharges.
 */
function AbilityRow({ ability, keyed = true }) {
    const t = useT();
    const caption = ability.state === 'cooldown' ? t('hud.ability.cooling') : ability.state === 'active' ? t('hud.ability.running') : null;
    return (
        <div className={`eod-ability eod-ability--${ability.state}`}>
            <div className="eod-ability-head">
                <span className="eod-ability-name">{keyed && <kbd>Q</kbd>}<span>{t(`ability.${ability.id}.name`)}</span></span>
                <span className="eod-ability-state">{caption && <small>{caption}</small>}<strong>{abilityStateText(t, ability)}</strong></span>
            </div>
            <div className="eod-meter-track"><div className="eod-meter-fill" style={{ width: percent(ability.charge) }} /></div>
        </div>
    );
}

/** The ship's passive ability: only its name - there is nothing to press and nothing to wait for. */
function PassiveRow({ id }) {
    const t = useT();
    return (
        <div className="eod-ability eod-ability--passive">
            <span className="eod-ability-name"><span>{t(`ability.${id}.name`)}</span></span>
            <span className="eod-ability-state"><small>{t('hud.ability.passive')}</small></span>
        </div>
    );
}

/** A ship's ability as a panel shows it: the active one, or the passive one's name. */
function AbilityRows({ hud }) {
    return (
        <>
            {hud.ability && <AbilityRow ability={hud.ability} keyed={!hud.watching} />}
            {hud.passive && <PassiveRow id={hud.passive} />}
        </>
    );
}

/**
 * The ship's own state in the lower left corner, all of it always on show: its ability
 * (`ability`: unless the window is too short, when the guns' panel has it), shields, hull and
 * power - and, in a match, what the pilot carries (GearStrip).
 */
function StatusPanel({ ability }) {
    const hud = useGameStore((state) => state.hud);
    const t = useT();
    if (!hud) return null;
    return (
        <div className={`eod-panel eod-status ${hud.watching ? 'eod-status--watched' : ''}`}>
            {hud.watching && <WatchTag pilotId={hud.watching} />}
            {ability && <AbilityRows hud={hud} />}
            <Meter label={t('hud.shields')} value={hud.shield} tone="shield" warning={hud.shield <= 0.01} />
            <Meter label={t('hud.hull')} value={hud.hull} tone="hull" warning={hud.hull < 0.3} />
            <div className="eod-power">
                <span className="eod-meter-label">{t('hud.power')}</span>
                {['balanced', 'attack', 'defense'].map((mode, index) => (
                    <span key={mode} className={`eod-power-mode ${hud.powerMode === mode ? 'eod-power-mode--active' : ''}`}>
                        {!hud.watching && <kbd>{index + 1}</kbd>}{t(`hud.power.${mode}`)}
                    </span>
                ))}
            </div>
            <GearStrip />
        </div>
    );
}

/**
 * Phones: one small panel in place of the two corner gauges (the thumbs own the lower corners;
 * the power mode is on the button that changes it, ui/TouchControls.jsx). The throttle row is the only place the
 * throttle shows: while a finger is sliding to set it (input/throttleSwipe.js) the row lights
 * up and shows what the finger asks for, otherwise what the ship has.
 */
function CompactShipPanel() {
    const hud = useGameStore((state) => state.hud);
    const swipe = useGameStore((state) => state.throttleSwipe);
    const t = useT();
    if (!hud) return null;
    // A finger on the glass sets the player's own throttle, not that of a ship being watched.
    const throttleSwipe = hud.watching ? null : swipe;
    return (
        <div className={`eod-panel eod-ship-compact ${hud.watching ? 'eod-ship-compact--watched' : ''}`}>
            {hud.watching && <WatchTag pilotId={hud.watching} />}
            <Meter label={t('hud.shields')} value={hud.shield} tone="shield" warning={hud.shield <= 0.01} />
            <Meter label={t('hud.hull')} value={hud.hull} tone="hull" warning={hud.hull < 0.3} />
            <Meter label={t('hud.energy')} value={hud.energy} tone="energy" warning={hud.beamDepleted} />
            <Meter label={t('hud.throttle')} value={throttleSwipe ?? hud.throttle} tone="throttle" live={throttleSwipe !== null} />
            <TorpedoTubes loaded={hud.torpedoes} capacity={hud.torpedoCapacity} />
        </div>
    );
}

/** The guns and engines in the lower right corner - and (`ability`) the ship's ability on top, in a window too short for it to stand on the status panel. */
function WeaponsPanel({ ability }) {
    const hud = useGameStore((state) => state.hud);
    const t = useT();
    const speed = useReadout(String(hud?.speed ?? 0));
    if (!hud) return null;
    return (
        <div className="eod-panel eod-weapons">
            {ability && <AbilityRows hud={hud} />}
            <Meter label={t('hud.energy')} value={hud.energy} tone="energy" warning={hud.beamDepleted} />
            <Meter label={t('hud.boost')} value={hud.boost} tone="boost" />
            <div className="eod-torpedoes">
                <span className="eod-meter-label">{t('hud.torpedoes')}</span>
                <TorpedoTubes loaded={hud.torpedoes} capacity={hud.torpedoCapacity} />
            </div>
            <div className="eod-speed">
                <span className="eod-meter-label">{t('hud.speed')}</span>
                <span className="eod-speed-value">{speed}</span>
                <span className="eod-speed-unit">m/s</span>
                <span className="eod-meter-label">{t('hud.throttle')} {percent(hud.throttle)}</span>
            </div>
        </div>
    );
}

/** (In a match's replay of the player's last flight the target shown is the ship that destroys theirs, and the panel says so.) */
function TargetPanel() {
    const target = useGameStore((state) => state.target);
    const foe = useGameStore((state) => Boolean(state.matchReplay?.playing && state.matchReplay.foe));
    const t = useT();
    return (
        <div className={`eod-panel eod-target eod-target--${target?.faction ?? 'none'} ${foe && target ? 'eod-target--foe' : ''} ${target?.guarded ? 'eod-target--guarded' : ''}`}>
            <span className="eod-meter-label">{t(foe && target ? 'mp.replay.foe' : 'hud.target')}</span>
            {target ? (
                <>
                    <span className="eod-target-name">{shipTitle(t, target)}</span>
                    {target.hasShield && <Meter label={t('hud.shields')} value={target.shield} tone="shield" />}
                    <Meter label={t('hud.hull')} value={target.hull} tone={target.guarded ? 'guarded' : hostileHullTone(target)} />
                    {/* An emergency shield holds it: shooting will not kill it until that is over. */}
                    {target.guarded && <span className="eod-target-guard">{t('hud.targetGuarded')}</span>}
                    <span className="eod-target-distance">{target.distance} m</span>
                </>
            ) : <span className="eod-target-name eod-target-name--none">{t('hud.noTarget')}</span>}
        </div>
    );
}

/** The label is inside the text so that on a phone it can run on the text's first line (hud.css). */
function ObjectivePanel() {
    const objective = useGameStore((state) => state.objective);
    const progress = useGameStore((state) => state.progress);
    const t = useT();
    if (!objective && !progress) return null;
    return (
        <div className="eod-panel eod-objective">
            {objective && (
                <p className="eod-objective-text">
                    <span className="eod-meter-label eod-objective-label">{t('hud.objective')}</span>
                    {t(objective.key, objective.params ?? undefined)}
                </p>
            )}
            {progress && <Meter label={t(progress.labelKey)} value={progress.value} tone="energy" />}
        </div>
    );
}

/** One named ship's bars at the top centre: `role` 'boss' (an enemy to bring down) or 'escort' (a ship to keep alive). */
function FleetBar({ ship, role }) {
    const t = useT();
    const boss = role === 'boss';
    return (
        <div className={`eod-fleet-bar eod-fleet-bar--${role}`}>
            <span className="eod-fleet-name">{shipTitle(t, ship)}</span>
            {ship.hasShield && <Meter label={t('hud.shields')} value={ship.shield} tone="shield" />}
            <Meter label={t('hud.hull')} value={ship.hull} tone={boss ? hostileHullTone(ship) : 'hull'} warning={!boss && ship.hull < 0.3} />
        </div>
    );
}

/** Bars for the ship being protected and the current boss (top centre). */
function FleetBars() {
    const escort = useGameStore((state) => state.escort);
    const boss = useGameStore((state) => state.boss);
    if (!escort && !boss) return null;
    return (
        <div className="eod-fleet-bars">
            {boss && <FleetBar ship={boss} role="boss" />}
            {escort && <FleetBar ship={escort} role="escort" />}
        </div>
    );
}

/** Warnings about the pilot's own ship: lines for the alert stack. */
function ShipAlerts() {
    const hud = useGameStore((state) => state.hud);
    const escort = useGameStore((state) => state.escort);
    const t = useT();
    if (!hud?.alive) return null;
    const alerts = [];
    if (hud.outOfBounds) alerts.push('hud.outOfBounds');
    if (hud.cannonLock === 2) alerts.push('hud.cannonLocked');
    else if (hud.cannonLock === 1) alerts.push('hud.cannonTracking');
    if (escort && escort.hull < 0.3) alerts.push('hud.escortCritical');
    // A black hole's pull is taking the ship apart (state/TidalDamage.js): the worst of it that has happened so far.
    if (hud.fault >= 1) alerts.push(TIDE_ALERTS[Math.min(hud.fault, TIDE_ALERTS.length) - 1]);
    if (hud.hull < 0.3) alerts.push('hud.hullCritical');
    else if (hud.shield <= 0.01 && hud.shieldDown <= 0) alerts.push('hud.shieldsDown');
    if (alerts.length === 0 && hud.shieldDown <= 0 && !hud.cloaked && !hud.disarmed) return null;
    return (
        <>
            {/* A breach blast has the shield down: how long until it can come back. */}
            {hud.shieldDown > 0 && <span className="eod-alert">{t('hud.shieldsBreached', { seconds: hud.shieldDown })}</span>}
            {alerts.map((key) => <span key={key} className="eod-alert">{t(key)}</span>)}
            {hud.cloaked && <span className="eod-alert eod-alert--cloak">{t('hud.cloaked')}</span>}
            {/* Not a warning either: the repair wave has the guns' power. */}
            {hud.disarmed && <span className="eod-alert eod-alert--repair">{t('hud.disarmed')}</span>}
        </>
    );
}

/** How long the words about a change of power mode stay up (ms). */
const POWER_NOTE_MS = 2600;

/**
 * Phones: the power mode the pilot has just switched to and what it does, said for a moment
 * with the warnings - the button that switches it (ui/TouchControls.jsx) is under their thumb
 * when it changes. It follows the ship, not the tap: in a match the host makes the change.
 * Nothing is said of a mode the ship merely turns up in (a new ship after being shot down, a
 * comrade's ship being watched).
 */
function PowerNote() {
    const mode = useGameStore((state) => (state.hud?.alive && !state.hud.watching ? state.hud.powerMode : null));
    const t = useT();
    const before = useRef(mode);
    const [shown, setShown] = useState(null);
    useEffect(() => {
        const switched = Boolean(mode) && Boolean(before.current) && mode !== before.current;
        before.current = mode;
        setShown(switched ? mode : null);
        if (!switched) return undefined;
        const timer = setTimeout(() => setShown(null), POWER_NOTE_MS);
        return () => clearTimeout(timer);
    }, [mode]);
    if (!shown) return null;
    return (
        <span key={shown} className={`eod-alert eod-alert--power eod-alert--power-${shown}`}>
            <strong>{t('hud.power')} · {t(`hud.power.${shown}`)}</strong>{t(`hud.power.${shown}.effect`)}
        </span>
    );
}

/**
 * Every warning in one stack - the ship's own and the match's (MatchHud.jsx) - at the foot of
 * the top-centre dock: a third of the way down the screen, or lower if what is above it needs
 * the room (hud.css). (`power`: a phone, where a change of power mode is said here too.)
 */
function AlertStack({ power = false }) {
    return (
        <div className="eod-alerts">
            {power && <PowerNote />}
            <ShipAlerts />
            <MatchAlerts />
            <SpoilsNote />
        </div>
    );
}

function TitleCard() {
    const titleCard = useGameStore((state) => state.titleCard);
    const t = useT();
    if (!titleCard) return null;
    return (
        <div className="eod-title-card" key={titleCard.chapterId}>
            <h2>{t(`chapter.${titleCard.chapterId}.title`)}</h2>
            <p>{t(`chapter.${titleCard.chapterId}.subtitle`)}</p>
        </div>
    );
}

/**
 * The story is playing back a recording that the player flies (GameSession `playback`: the black
 * box's flight log, story/flightLog.js): a tag at the top of the screen says so for as long as it lasts.
 */
function PlaybackTag() {
    const playback = useGameStore((state) => state.playback);
    const t = useT();
    if (!playback) return null;
    return (
        <div className="eod-playback">
            <strong>{t('hud.playback')}</strong>
            <span>{t('hud.playback.note')}</span>
        </div>
    );
}

/**
 * ...and the picture is framed as a recording's: brackets in its corners and the lines of a screen across it (hud.css).
 * So is a match's replay of the player's last flight (the store's `matchReplay`; what says so there is ui/multiplayer/MatchHud.jsx).
 */
function PlaybackFrame() {
    const playback = useGameStore((state) => Boolean(state.playback) || Boolean(state.matchReplay?.playing));
    return playback ? <div className="eod-playback-frame" /> : null;
}

function HintBar({ touch }) {
    const hint = useGameStore((state) => state.hint);
    const t = useT();
    if (!hint) return null;
    // Hints that name keys have a `.touch` twin describing the on-screen controls instead.
    const touchHint = `${hint}.touch`;
    return <div className="eod-hint">{t(touch && hasTranslation(touchHint) ? touchHint : hint)}</div>;
}

function Toast() {
    const toast = useGameStore((state) => state.toast);
    const t = useT();
    if (!toast) return null;
    return (
        <div className="eod-toast">
            <strong>{t(toast.key, toast.params ?? undefined)}</strong>
            {toast.checkpointId && <span>{t(`checkpoint.${toast.checkpointId}`)}</span>}
        </div>
    );
}

/**
 * The latest hit on the player's ship, for a moment after it lands: { kind: 'shield' | 'hull' | 'knock', id },
 * else null. (`knock`: nothing fired on it - debris struck it.)
 */
function useDamageFlash(session) {
    const [flash, setFlash] = useState(null);

    useEffect(() => {
        let timer = null;
        const show = (kind) => {
            setFlash({ kind, id: Date.now() });
            clearTimeout(timer);
            timer = setTimeout(() => setFlash(null), 320);
        };
        const offs = [
            session.world.events.on(GAME_EVENTS.HIT, ({ target, shield, amount }) => {
                if (!target || target !== session.world.player || amount <= 0) return;
                show(shield ? 'shield' : 'hull');
            }),
            // Debris striking the hull in a black hole's pull (state/TidalDamage.js): a knock, and on a phone that can, a buzz in the hand.
            session.world.events.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => {
                show('knock');
                if (isTouchDevice()) buzz(strike.stage > 0 ? [60, 40, 120] : Math.round(25 + 50 * strike.strength));
            }),
        ];
        return () => {
            offs.forEach((off) => off());
            clearTimeout(timer);
        };
    }, [session]);
    return flash;
}

/** Shakes the phone, where the browser lets a page do that (Android; an iPhone has no such thing). */
function buzz(pattern) {
    try {
        globalThis.navigator?.vibrate?.(pattern);
    } catch {
        // A browser that refuses is a browser without it.
    }
}

/** Screen-edge flash when the player's ship is hit: blue for shields, red for hull. */
function DamageFlash({ flash }) {
    if (!flash) return null;
    return <div key={flash.id} className={`eod-damage-flash eod-damage-flash--${flash.kind}`} />;
}

/** An amber glow round the edge of the screen for as long as the pilot's emergency shield holds their hull (a match's equipment). */
function GuardFrame() {
    const held = useGameStore((state) => Boolean(state.hud?.alive && state.hud.lastStand));
    return held ? <div className="eod-guard-frame" /> : null;
}

/** How long a "+points" line stays up before it has faded away (keep in step with hud.css). */
const SCORE_POPUP_MS = 3800;
const MAX_SCORE_POPUPS = 5;

/**
 * "+150 Raider" for each kill the player scores, stacked under the reticle with the running
 * total. Each line holds for three seconds, then fades out (the `eod-score-pop` animation).
 */
function ScoreFeed({ session }) {
    const [popups, setPopups] = useState([]);
    const [total, setTotal] = useState(null);
    const t = useT();

    useEffect(() => {
        let nextId = 0;
        const timers = new Set();
        const off = session.events.on(SESSION_EVENTS.SCORE, ({ points, classId, total: newTotal }) => {
            const id = nextId++;
            setPopups((list) => [...list, { id, points, classId }].slice(-MAX_SCORE_POPUPS));
            setTotal({ value: newTotal, id });
            const timer = setTimeout(() => {
                timers.delete(timer);
                setPopups((list) => list.filter((popup) => popup.id !== id));
                setTotal((current) => (current?.id === id ? null : current));
            }, SCORE_POPUP_MS);
            timers.add(timer);
        });
        return () => {
            off();
            for (const timer of timers) clearTimeout(timer);
        };
    }, [session]);

    if (popups.length === 0) return null;
    return (
        <div className="eod-score-feed">
            {total && <span key={total.id} className="eod-score-total">{t('hud.score')} {total.value.toLocaleString()}</span>}
            {popups.map(({ id, points, classId }) => (
                <div key={id} className="eod-score-pop">
                    <strong>+{points}</strong>
                    <span>{t(`ship.${classId}`)}</span>
                </div>
            ))}
        </div>
    );
}

/** White-out at the moment of a warp jump. */
function WarpFlash({ session }) {
    const [flashId, setFlashId] = useState(null);

    useEffect(() => {
        let timer = null;
        const off = session.events.on(SESSION_EVENTS.WARP, ({ stage }) => {
            if (stage !== 'arrive') return;
            setFlashId(Date.now());
            clearTimeout(timer);
            timer = setTimeout(() => setFlashId(null), 1400);
        });
        return () => {
            off();
            clearTimeout(timer);
        };
    }, [session]);

    if (flashId === null) return null;
    return <div key={flashId} className="eod-warp-flash" />;
}

/** How white the screen goes at most when the planet the player is at is swallowed (`world.tide.flash` at 1). */
const TIDE_FLASH = 0.8;

/**
 * Black-out for docking cut-scenes: follows `world.screenFade` (set by the story's fade beat)
 * every animation frame, so it is smooth however often the rest of the HUD refreshes. The
 * same veil goes white for the flash of a planet being swallowed by the black hole
 * (`world.tide.flash`, multiplayer).
 */
function ScreenFade({ session }) {
    const ref = useRef(null);

    useEffect(() => {
        let frame = 0;
        const update = () => {
            if (ref.current) {
                const fade = session.world.screenFade ?? 0;
                const flash = session.world.tide.flash * TIDE_FLASH;
                ref.current.style.background = flash > fade ? '#fff3dc' : '';
                ref.current.style.opacity = String(Math.max(fade, flash));
            }
            frame = requestAnimationFrame(update);
        };
        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    }, [session]);

    return <div ref={ref} className="eod-screen-fade" style={{ opacity: 0 }} />;
}

/**
 * A ship a black hole is taking apart, near its end (state/TidalDamage.js `dread`): the edges
 * of the picture close in, dark and red. Followed every animation frame, like the fade.
 * (A flat screen only: in a headset VRHud's veil does it.)
 */
function TideVeil({ session }) {
    const ref = useRef(null);

    useEffect(() => {
        let frame = 0;
        let shown = -1;
        const update = () => {
            const dread = Math.round(session.tidal.dread * 100) / 100;
            if (ref.current && dread !== shown) {
                shown = dread;
                ref.current.style.opacity = String(dread);
            }
            frame = requestAnimationFrame(update);
        };
        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    }, [session]);

    return <div ref={ref} className="eod-tide-veil" style={{ opacity: 0 }} />;
}

/**
 * Phones and tablets: a pared-down HUD. The lower corners belong to the thumbs (stick, buttons:
 * ui/TouchControls.jsx), so what is there to be read hugs the top edge, small, and what is
 * there to be pressed - the match's comeback, dock and buttons - sits between the thumbs with the
 * comms line, leaving the middle of the screen to the fight.
 */
function TouchHud({ session, radarCanvasRef }) {
    // In a match, with the player's ship lost: its gauges have nothing to say, and the comrades take their place -
    // under the gauges of the comrade they watch fly, if they do.
    const down = useGameStore((state) => Boolean(state.match?.you) && !state.match.you.alive);
    const watching = useGameStore((state) => Boolean(state.hud?.watching));
    return (
        <>
            {/* Right of the pause button: the ship, the objective under it - ending above the stick. */}
            <div className="eod-dock eod-dock--left">
                {(!down || watching) && <CompactShipPanel />}
                <ObjectivePanel />
                {/* The comrades only while the player's own ship is lost: in flight there is no room. */}
                <TeamPanel session={session} onlyWhenDown />
            </div>
            <div className="eod-dock eod-dock--centre">
                <PlaybackTag />
                <ConquestScore />
                <FleetBars />
                <MatchStatus session={session} buttons={false} />
                <HintBar touch />
                <AlertStack power />
            </div>
            {/* The radar beside the target, not under it: under it, it would come down to the buttons on a short screen. */}
            <div className="eod-dock eod-dock--right">
                <div className="eod-dock-row">
                    <canvas ref={radarCanvasRef} className="eod-radar" />
                    <TargetPanel />
                </div>
                <Toast />
                {/* A match's news - who shot whom down - under them, a few short lines that end above the buttons. */}
                {/* Who is speaking aloud, while anybody is. */}
                <VoiceStrip compact />
                <MessageFeed session={session} compact />
            </div>
            <TitleCard />
            <ScoreFeed session={session} />
            <div className="eod-centre-stack">
                <RespawnPrompt session={session} />
                <RaidVotePrompt session={session} />
                <DockPrompt session={session} />
                <CommsPanel session={session} />
                <MatchButtons session={session} />
            </div>
            {/* Talking to the other players: a bar along the top edge, clear of the on-screen keyboard. */}
            <ChatPanel session={session} compact />
        </>
    );
}

/** Mouse and keyboard: the full HUD, with a gauge panel in each lower corner: the ship's state (and ability, and equipment) left, its guns and engines right. */
function DesktopHud({ session, radarCanvasRef }) {
    const short = useShortWindow();
    return (
        <>
            <div className="eod-dock eod-dock--left">
                <ObjectivePanel />
                {/* (What the pilot carries is with the ship's gauges, in the lower left corner: StatusPanel.) */}
                <MatchStatus session={session} gear={false} />
                <TeamPanel session={session} />
            </div>
            <div className="eod-dock eod-dock--centre">
                <PlaybackTag />
                <ConquestScore />
                <FleetBars />
                <HintBar touch={false} />
                <RespawnPrompt session={session} />
                <AlertStack />
            </div>
            <div className="eod-dock eod-dock--right">
                <TargetPanel />
                <Toast />
                <VoiceStrip />
                <MessageFeed session={session} />
                {/* What the players say shows on the feed; this is where the player answers (Enter). */}
                <ChatPanel session={session} />
            </div>
            <StatusPanel ability={!short} />
            <WeaponsPanel ability={short} />
            <TitleCard />
            <ScoreFeed session={session} />
            <div className="eod-centre-stack">
                <RaidVotePrompt session={session} />
                <DockPrompt session={session} />
                <CommsPanel session={session} />
                <canvas ref={radarCanvasRef} className="eod-radar" />
            </div>
        </>
    );
}

export default function GameHud({ session, markerCanvasRef, radarCanvasRef }) {
    const phase = useGameStore((state) => state.phase);
    // A match's introduction and ending have the screen to themselves.
    const ceremony = useGameStore((state) => Boolean(state.matchOutro) || state.match?.intro != null);
    const inFlight = (phase === PHASE.PLAYING || phase === PHASE.PAUSED) && !ceremony;
    const flash = useDamageFlash(session);
    const touch = useTouchLayout();
    // How far a black hole's pull has the instruments failing (0..3): they flicker, then smear, then fail (hud.css).
    const fault = useGameStore((state) => state.hud?.fault ?? 0);

    return (
        // A hit on the bare hull (shield down) knocks every panel: they jump and smear (hud.css). Debris striking
        // the hull knocks the ship's own instruments only - what a pilot needs to get away stays readable.
        <div
            className={`eod-hud ${touch ? 'eod-hud--touch' : 'eod-hud--desktop'}`}
            data-phase={phase}
            data-scrambled={flash?.kind === 'hull' ? '' : undefined}
            data-knocked={flash?.kind === 'knock' ? '' : undefined}
            data-fault={inFlight && fault > 0 ? fault : undefined}
        >
            <canvas ref={markerCanvasRef} className="eod-marker-canvas" />
            <DamageFlash flash={flash} />
            <GuardFrame />
            <WarpFlash session={session} />
            <ScreenFade session={session} />
            <TideVeil session={session} />
            {inFlight && <PlaybackFrame />}
            {inFlight && touch && <TouchHud session={session} radarCanvasRef={radarCanvasRef} />}
            {inFlight && !touch && <DesktopHud session={session} radarCanvasRef={radarCanvasRef} />}
        </div>
    );
}
