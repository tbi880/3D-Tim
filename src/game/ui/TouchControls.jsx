import { useEffect, useRef, useState } from 'react';
import { POWER_MODE_ORDER } from '../config/gameConfig.js';
import { PHASE } from '../state/GameSession.js';
import { useGameStore, useT } from '../state/gameStore.js';
import { abilityStateText } from './abilityText.js';

const STICK_TRAVEL = 56;
/** LOCK kept down this long (ms) starts stepping through the hostiles, one more every LOCK_REPEAT_MS. */
const LOCK_HOLD_MS = 450;
const LOCK_REPEAT_MS = 650;

/**
 * On-screen controls for phones and tablets (shown only where the pointer is a finger):
 *
 *   left thumb  - steering stick
 *   any finger  - slid up or down anywhere on the open view: the throttle (read by
 *                 input/InputController.js on the view under these controls; shown as a bar and
 *                 a percentage in the status panel top left, GameHud.jsx)
 *   right thumb - four buttons in a diamond, like a gamepad's: FIRE (hold) below, TORPEDO to
 *                 the left, BURN (hold) to the right, LOCK above (tap: the hostile nearest the
 *                 crosshair, like R on a keyboard; held: steps through the others, like T);
 *                 the ship's ability (config/abilities.js), if it has one, is a fifth button
 *                 off the diamond's lower left corner, where it is reached but never brushed;
 *                 POWER, a small one in the diamond's upper right corner, steps the power mode
 *                 on (balanced, attack, defense: 1 / 2 / 3 on a keyboard) and shows the one in use
 *   top left    - pause
 *
 * Phones keep only what a thumb pilot needs: the view is locked to chase, and a comms line is
 * revealed or skipped by tapping it (CommsPanel.jsx).
 *
 * The `data-tutorial` names are how the first-flight tutorial finds a button to light up
 * (config/tutorial.js).
 */
/**
 * The ability button: its short name, and under it what it is doing (seconds left, or nothing
 * when it is ready). The ring around it empties while the effect runs and refills as it recharges.
 */
function AbilityButton({ session }) {
    const t = useT();
    // Not the ability of a ship the player is only watching: this button does not fire it.
    const ability = useGameStore((state) => (state.hud?.watching ? null : state.hud?.ability));
    if (!ability) return null;
    return (
        <button
            type="button"
            className={`eod-touch-button eod-touch-button--ability eod-touch-button--ability-${ability.state}`}
            style={{ '--eod-ability-charge': ability.charge }}
            data-tutorial="ability"
            onPointerDown={() => session.handleAction('ability')}
        >
            {t(`ability.${ability.id}.short`)}
            {ability.state !== 'ready' && <small>{abilityStateText(t, ability)}</small>}
        </button>
    );
}

/**
 * The power button: it shows the mode the ship is in - by name, by colour and by which of its
 * three pips is lit - and a tap steps to the next one. In a match it is the host that changes
 * the mode, so the button shows what the ship has, not what was last asked for; the change is
 * also said in words at the top centre (GameHud.jsx PowerNote), where no thumb is over it.
 */
function PowerButton({ session }) {
    const t = useT();
    // Not the power of a ship the player is only watching: this button does not divert it.
    const mode = useGameStore((state) => (state.hud && !state.hud.watching ? state.hud.powerMode : null));
    if (!mode) return null;
    return (
        <button
            type="button"
            className={`eod-touch-button eod-touch-button--power eod-touch-button--power-${mode}`}
            data-tutorial="power"
            aria-label={`${t('hud.power')}: ${t(`hud.power.${mode}`)}`}
            onPointerDown={() => session.handleAction('power:cycle')}
        >
            <small>{t('hud.power')}</small>
            {/* Keyed by the mode: the name comes in anew, with a flash, each time it changes. */}
            <strong key={mode}>{t(`hud.power.${mode}.short`)}</strong>
            <span className="eod-touch-power-pips">
                {POWER_MODE_ORDER.map((each) => <i key={each} className={each === mode ? 'eod-touch-power-pip--lit' : undefined} />)}
            </span>
        </button>
    );
}

export default function TouchControls({ input, session }) {
    const t = useT();
    const phase = useGameStore((state) => state.phase);
    // A match's introduction and ending have the screen to themselves (as in ui/GameHud.jsx): there is nothing to fly.
    const ceremony = useGameStore((state) => Boolean(state.matchOutro) || state.match?.intro != null);
    const [knob, setKnob] = useState({ x: 0, y: 0 });
    const origin = useRef(null);
    const lockTimer = useRef(null);

    const stopLockCycle = () => {
        clearTimeout(lockTimer.current);
        lockTimer.current = null;
    };
    // The buttons go away with the flight (pause, a cutscene): a finger still down must not keep cycling.
    useEffect(() => stopLockCycle, [phase]);
    // What a sliding finger asks for goes to the store: the throttle bar in the status panel shows
    // it at once, ahead of the ship easing towards it.
    useEffect(() => {
        const stop = input.onThrottleSwipe((value) => useGameStore.setState({ throttleSwipe: value }));
        return () => {
            stop();
            useGameStore.setState({ throttleSwipe: null });
        };
    }, [input]);

    if (phase !== PHASE.PLAYING || ceremony) return null;

    const moveStick = (event) => {
        if (!origin.current) return;
        let dx = event.clientX - origin.current.x;
        let dy = event.clientY - origin.current.y;
        const length = Math.hypot(dx, dy);
        if (length > STICK_TRAVEL) {
            dx *= STICK_TRAVEL / length;
            dy *= STICK_TRAVEL / length;
        }
        setKnob({ x: dx, y: dy });
        input.setTouchStick(dx / STICK_TRAVEL, -dy / STICK_TRAVEL);
    };
    const startStick = (event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        origin.current = { x: event.clientX, y: event.clientY };
    };
    const endStick = () => {
        origin.current = null;
        setKnob({ x: 0, y: 0 });
        input.setTouchStick(0, 0);
    };

    /** Pointer handlers for a button that maps to a held control. */
    const hold = (name) => ({
        onPointerDown: (event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            input.setHeld(name, true);
        },
        onPointerUp: () => input.setHeld(name, false),
        onPointerCancel: () => input.setHeld(name, false),
    });
    const tap = (action) => ({ onPointerDown: () => session.handleAction(action) });
    /** LOCK: a tap takes the hostile nearest the crosshair; kept down, it goes on to the next ones. */
    const lock = {
        onPointerDown: (event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            stopLockCycle();
            session.handleAction('targetCrosshair');
            const cycle = () => {
                session.handleAction('cycleTarget');
                lockTimer.current = setTimeout(cycle, LOCK_REPEAT_MS);
            };
            lockTimer.current = setTimeout(cycle, LOCK_HOLD_MS);
        },
        onPointerUp: stopLockCycle,
        onPointerCancel: stopLockCycle,
    };

    return (
        <div className="eod-touch">
            <div className="eod-touch-stick" onPointerDown={startStick} onPointerMove={moveStick} onPointerUp={endStick} onPointerCancel={endStick}>
                <div className="eod-touch-knob" style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }} />
            </div>
            <div className="eod-touch-buttons">
                {/* A diamond, like a gamepad's face buttons (hud.css places them by these names). */}
                <button type="button" className="eod-touch-button eod-touch-button--top" data-tutorial="lock" {...lock}>{t('hud.lock')}</button>
                <button type="button" className="eod-touch-button eod-touch-button--left eod-touch-button--torpedo" data-tutorial="torpedo" {...hold('fireSecondary')}>{t('hud.torp')}</button>
                <button type="button" className="eod-touch-button eod-touch-button--right" data-tutorial="boost" {...hold('boost')}>{t('hud.boost')}</button>
                <button type="button" className="eod-touch-button eod-touch-button--bottom eod-touch-button--fire" data-tutorial="fire" {...hold('firePrimary')}>{t('hud.fire')}</button>
                <AbilityButton session={session} />
                <PowerButton session={session} />
            </div>
            <button type="button" className="eod-touch-pause" aria-label={t('controls.pause')} {...tap('pause')}>II</button>
        </div>
    );
}
