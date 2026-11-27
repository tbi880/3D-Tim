import { useEffect, useState } from 'react';
import { DIFFICULTY_ORDER } from '../config/gameConfig.js';
import { GAME_MODE, gameModeText } from '../config/gameModes.js';
import { GRAPHICS_ORDER } from '../config/graphics.js';
import { FINAL_SCORE } from '../config/scoring.js';
import { LOCALES, LOCALE_LABELS } from '../i18n/index.js';
import { isTouchDevice } from '../input/device.js';
import { PHASE } from '../state/GameSession.js';
import { STEERING, STEERING_MODES, loadSave } from '../state/saveGame.js';
import { playerModelFile, requestShipModel } from '../scene/models/ShipModel.jsx';
import { useGameStore, useT } from '../state/gameStore.js';
import {
    enterFullscreen, exitFullscreen, FULLSCREEN_CHANGE_EVENTS, getFullscreenElement, isFullscreenSupported, setAutoFullscreenOff,
} from '../../utils/fullscreen.js';
import { VR_DIAGNOSTICS, enterVR, useVRActive, useVRSupported } from '../xr/vrState.js';
import { MATCH_PANEL } from '../modes/battleRoyale/BattleRoyalePresenter.js';
import { LOBBY_SCOPE } from '../net/lobby/LanMultiplayer.js';
import { useLanStore } from '../net/lobby/lanStore.js';
import { useAccountStore, useSignedIn } from '../net/account/accountStore.js';
import AccountGate, { AccountBar, AccountForm } from './multiplayer/AccountGate.jsx';
import CareerPage from './multiplayer/CareerPage.jsx';
import EquipmentPanel from './multiplayer/EquipmentPanel.jsx';
import LanLobby from './multiplayer/LanLobby.jsx';
import MatchCinematic from './multiplayer/MatchCinematic.jsx';
import MatchResults from './multiplayer/MatchResults.jsx';
import ModeChoice, { useChosenMode } from './multiplayer/ModeChoice.jsx';
import RejoinScreen from './multiplayer/RejoinScreen.jsx';
import StarMapPanel from './multiplayer/StarMapPanel.jsx';
import TrainingSetup, { TrainingQuestion } from './multiplayer/TrainingSetup.jsx';
import Hangar from './Hangar.jsx';
import { hangarImage } from './hangarImages.js';
import RefitPanel from './RefitPanel.jsx';
import ScreenErrorBoundary from './ScreenErrorBoundary.jsx';

/** Title screen, pause menu, game-over and ending screens, and the refit window. (The hangar is ui/Hangar.jsx.) */

/** Phones fly in chase view only and have no keyboard, so their menus drop those rows. */
const IS_TOUCH = isTouchDevice();

/**
 * Safari on iPhone has no fullscreen for web pages; the only way to lose the browser bars is
 * to open the game from the home screen (see the web-app tags in urls/EchoesOfDawn.jsx).
 */
const NEEDS_HOME_SCREEN = IS_TOUCH && typeof window !== 'undefined' && !isFullscreenSupported()
    && !(window.navigator.standalone || window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches);

const CONTROL_ROWS = ['steer', 'throttle', 'roll', 'boost', 'beam', 'torpedo', 'ability', 'target', 'power', 'view', 'skip', 'pause'];

function formatDuration(seconds) {
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

function ControlsList() {
    const t = useT();
    return (
        <dl className="eod-controls">
            {CONTROL_ROWS.map((row) => (
                <div key={row} className="eod-controls-row">
                    <dt>{t(`controls.${row}.keys`)}</dt>
                    <dd>{t(`controls.${row}`)}</dd>
                </div>
            ))}
        </dl>
    );
}

/**
 * "Enter VR", shown only when the browser can open a headset session. While VR runs, the
 * game's menus are inside the headset (xr/VRMenu.js) and this button is greyed out.
 * The button opts out of click-to-fullscreen: entering fullscreen would use up the click that
 * the browser needs to allow the VR session.
 */
function VRButton({ onStart }) {
    const supported = useVRSupported();
    const active = useVRActive();
    const t = useT();
    if (!supported) return null;
    const start = () => {
        onStart?.();
        enterVR();
    };
    return (
        <>
            <button type="button" className="eod-button" data-skip-fullscreen="" disabled={active} onClick={start}>
                {t('ui.vr.enter')}
                <small>{t('ui.vr.enterHint')}</small>
            </button>
            {!active && <VRReport />}
            {!active && VR_DIAGNOSTICS && <VRBenchmarkResults />}
        </>
    );
}

/**
 * How the last VR session went, under the button that started it: a headset has no console,
 * so a session that showed nothing has to say here what happened. A player only sees one
 * that failed (in red), with what to do about it: reload the page and try again. A session
 * that went well is reported only with `?vrtest`.
 */
function VRReport() {
    const report = useGameStore((state) => state.vrReport);
    const t = useT();
    if (!report) return null;
    const summary = report.notStarted
        ? t('ui.vr.report.notStarted')
        : t('ui.vr.report.summary', { ...report, scale: Math.round(report.lowestScale * 100) });
    // A frame or two lost as a session starts is nothing; a session that drew nothing, or kept failing, is.
    const failed = report.notStarted || report.frames === 0 || report.errors > report.frames / 10;
    if (!failed && !VR_DIAGNOSTICS) return null;
    return (
        <p className={`eod-vr-report${failed ? ' eod-vr-report-failed' : ''}`}>
            {summary}
            {/* How the session was got (xr/vrSession.js): for looking into a headset that refuses some requests. */}
            {!report.notStarted && report.request && <><br />{t('ui.vr.report.session', { request: report.request, space: report.referenceSpace })}</>}
            {!report.notStarted && report.refusals && <><br />{t('ui.vr.report.refused')} {report.refusals}</>}
            {report.errors > 0 && <><br />{report.notStarted ? '' : `${t('ui.vr.report.errors', { count: report.errors })} `}{report.firstError}</>}
            {failed && <><br />{t(report.clickAgain ? 'ui.vr.report.clickAgain' : 'ui.vr.report.retry')}</>}
        </p>
    );
}

/** The last in-headset test (xr/vrBenchmark.js, shown with `?vrtest`): what each variant cost there. */
function VRBenchmarkResults() {
    const benchmark = useGameStore((state) => state.vrBenchmark);
    if (!benchmark) return null;
    return (
        <table className="eod-vr-benchmark">
            <thead><tr><th>VR test: {benchmark.test}</th><th>fps</th><th>script ms</th></tr></thead>
            <tbody>
                {benchmark.results.map(({ name, fps, js }) => <tr key={name}><td>{name}</td><td>{fps}</td><td>{js}</td></tr>)}
            </tbody>
        </table>
    );
}

/** Whether the page is fullscreen right now (also after Esc or the browser's own controls). */
function useIsFullscreen() {
    const [fullscreen, setFullscreen] = useState(() => Boolean(getFullscreenElement()));
    useEffect(() => {
        const update = () => setFullscreen(Boolean(getFullscreenElement()));
        for (const type of FULLSCREEN_CHANGE_EVENTS) document.addEventListener(type, update);
        return () => { for (const type of FULLSCREEN_CHANGE_EVENTS) document.removeEventListener(type, update); };
    }, []);
    return fullscreen;
}

/**
 * Desktop fullscreen switch. Switching it off also stops clicks from going fullscreen again
 * (useClickToFullscreen) until it is switched back on. It opts out of click-to-fullscreen
 * itself, so the click is not undone by the page.
 */
function FullscreenSetting() {
    const fullscreen = useIsFullscreen();
    const t = useT();
    const toggle = () => {
        setAutoFullscreenOff(fullscreen);
        if (fullscreen) exitFullscreen();
        else enterFullscreen();
    };
    return (
        <button type="button" className="eod-setting" data-skip-fullscreen="" onClick={toggle}>
            <span>{t('ui.fullscreen')}</span><strong>{fullscreen ? t('ui.on') : t('ui.off')}</strong>
        </button>
    );
}

/** Language, difficulty, sound, pitch-inversion and tutorial switches (shared by title and pause menus). */
function SettingsRows({ session }) {
    const settings = useGameStore((state) => state.settings);
    const t = useT();
    const next = (list, current) => list[(list.indexOf(current) + 1) % list.length];
    const steering = STEERING_MODES.includes(settings.steering) ? settings.steering : STEERING.MOUSE;
    return (
        <div className="eod-settings">
            <button type="button" className="eod-setting" onClick={() => session.updateSettings({ locale: next(LOCALES, settings.locale) })}>
                <span>{t('ui.language')}</span><strong>{LOCALE_LABELS[settings.locale]}</strong>
            </button>
            <button
                type="button"
                className="eod-setting"
                title={t(`ui.difficultyHint.${settings.difficulty}`)}
                onClick={() => session.updateSettings({ difficulty: next(DIFFICULTY_ORDER, settings.difficulty) })}
            >
                <span>{t('ui.difficulty')}</span><strong>{t(`ui.difficulty.${settings.difficulty}`)}</strong>
            </button>
            <button type="button" className="eod-setting" onClick={() => session.updateSettings({ muted: !settings.muted })}>
                <span>{t('ui.sound')}</span><strong>{settings.muted ? t('ui.off') : t('ui.on')}</strong>
            </button>
            <button type="button" className="eod-setting" onClick={() => session.updateSettings({ invertY: !settings.invertY })}>
                <span>{t('ui.invertY')}</span><strong>{settings.invertY ? t('ui.on') : t('ui.off')}</strong>
            </button>
            {/* What steers on a computer. An arrow key pressed in flight sets it to the keys by itself; this row gives the mouse back. */}
            {!IS_TOUCH && (
                <button
                    type="button"
                    className="eod-setting"
                    title={t(`ui.steeringHint.${steering}`)}
                    onClick={() => session.updateSettings({ steering: next(STEERING_MODES, steering) })}
                >
                    <span>{t('ui.steering')}</span><strong>{t(`ui.steering.${steering}`)}</strong>
                </button>
            )}
            {!IS_TOUCH && (
                <button type="button" className="eod-setting" onClick={() => session.handleAction('toggleView')}>
                    <span>{t('ui.view')}</span><strong>{t(`ui.view.${settings.cameraMode}`)}</strong>
                </button>
            )}
            <button
                type="button"
                className="eod-setting"
                title={t(`ui.graphicsHint.${settings.graphics}`)}
                onClick={() => session.updateSettings({ graphics: next(GRAPHICS_ORDER, settings.graphics) })}
            >
                <span>{t('ui.graphics')}</span><strong>{t(`ui.graphics.${settings.graphics}`)}</strong>
            </button>
            {/* The prologue's first-flight tutorial: it switches itself off once done, and back on here. */}
            <button type="button" className="eod-setting" onClick={() => session.updateSettings({ tutorial: !settings.tutorial })}>
                <span>{t('ui.tutorial')}</span><strong>{settings.tutorial ? t('ui.on') : t('ui.off')}</strong>
            </button>
            {!IS_TOUCH && isFullscreenSupported() && <FullscreenSetting />}
            <p className="eod-setting-hint">{t(`ui.difficultyHint.${settings.difficulty}`)}</p>
        </div>
    );
}

/**
 * Between "Launch" and the first frame of flight: makes sure the chosen ship's model is in
 * (see requestShipModel; normally instant, the loading screen already fetched it), then
 * starts. The game never begins with a ship that is not there.
 */
function ShipLoading({ classId, onReady, onBack }) {
    const shipLoad = useGameStore((state) => state.shipLoad);
    const t = useT();
    const status = shipLoad?.classId === classId ? shipLoad.status : 'loading';
    useEffect(() => {
        if (status === 'ready') onReady();
    }, [status, onReady]);
    const src = hangarImage(classId, 'side');
    return (
        <div className="eod-ship-loading">
            {src && <img className="eod-ship-loading-image" src={src} alt="" draggable={false} />}
            {status === 'failed' ? (
                <>
                    <p className="eod-screen-text">{t('ui.hangar.loadFailed', { ship: t(`ship.${classId}`) })}</p>
                    <div className="eod-hangar-actions">
                        <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
                        <button type="button" className="eod-button eod-button--primary" onClick={() => requestShipModel(classId)}>{t('ui.hangar.retry')}</button>
                    </div>
                </>
            ) : (
                <>
                    <p className="eod-ship-loading-text">{t('ui.hangar.loading', { ship: t(`ship.${classId}`) })}</p>
                    <div className="eod-ship-loading-bar"><span /></div>
                </>
            )}
        </div>
    );
}

/** The ship a saved game continues with (as World.restore picks it). */
function savedShipClass(fallback) {
    const classId = loadSave()?.world?.player?.classId;
    return playerModelFile(classId) ? classId : fallback;
}

function TitleScreen({ session, lan, onStart }) {
    const hasSave = useGameStore((state) => state.hasSave);
    const saveCheckpointId = useGameStore((state) => state.saveCheckpointId);
    const inRoom = useLanStore((state) => Boolean(state.room));
    const lobbyScope = useLanStore((state) => state.scope);
    const pilotName = useLanStore((state) => state.pilotName);
    const multiplayerSeen = useGameStore((state) => state.settings.multiplayerSeen);
    const conquestSeen = useGameStore((state) => state.settings.conquestSeen);
    /** The mode a quick match, a new room and a training match will be (the multiplayer menu's choice, kept between visits). */
    const gameMode = useChosenMode();
    const signedIn = useSignedIn();
    const playsAsGuest = useAccountStore((state) => state.guest);
    const t = useT();
    const [chosenView, setView] = useState('main');
    /** While the sign-in form is open: the view its Back returns to (the question on the way in, or the multiplayer menu). */
    const [signInFrom, setSignInFrom] = useState('multiplayer');
    /** A training match being set up: the side chosen for it so far, or null while that is being chosen. */
    const [trainingSide, setTrainingSide] = useState(null);
    // Back from a match the player is still in its room: that is where the title screen opens,
    // in the lobby they went in by (one Wi-Fi, or anywhere).
    const view = inRoom ? (lobbyScope === LOBBY_SCOPE.GLOBAL ? 'global' : 'lan') : chosenView;
    const [confirmingNewGame, setConfirmingNewGame] = useState(false);
    /** While the ship model loads: { classId, start, backTo } for the game about to begin. */
    const [launching, setLaunching] = useState(null);

    const startNewGame = () => {
        if (hasSave && !confirmingNewGame) {
            setConfirmingNewGame(true);
            return;
        }
        setView('hangar');
    };
    // Audio is unlocked here, in the tap itself (iOS allows it only inside a user gesture);
    // the game starts once the ship's model is in (ShipLoading).
    const beginLoading = (classId, start, backTo) => {
        onStart();
        requestShipModel(classId);
        setLaunching({ classId, start, backTo });
        setView('loading');
    };
    const launch = () => beginLoading(session.settings.playerShip, () => session.newGame(), 'hangar');
    const continueGame = () => beginLoading(savedShipClass(session.settings.playerShip), () => session.continueGame(), 'main');
    // A pilot who has never been in multiplayer is first asked whether to start with a training match.
    const enterMultiplayer = () => setView(multiplayerSeen ? 'multiplayer' : 'firstTime');
    // Before that, one who is not signed in is asked who they fly as: an account, whose matches are kept, or a guest (once a visit).
    const openMultiplayer = () => (signedIn || playsAsGuest ? enterMultiplayer() : setView('account'));
    const openSignIn = (from) => {
        setSignInFrom(from);
        setView('signIn');
    };
    const openTraining = () => {
        setTrainingSide(null);
        setView('training');
    };
    // The mode to play. A pilot who chooses conquest for the first time is asked, as on their way
    // into multiplayer, whether to start with a training match in it.
    const chooseMode = (mode) => {
        lan.setGameMode(mode);
        if (mode === GAME_MODE.CONQUEST && !conquestSeen) setView('firstTime');
    };
    // Nobody is waited for: the match starts as soon as the ship's model is in. (Whoever has flown
    // a training match is not asked again whether it is their first time - in conquest, either, if that is what it was.)
    const startTraining = () => beginLoading(session.settings.playerShip, () => {
        session.updateSettings({ multiplayerSeen: true, ...(lan.gameMode === GAME_MODE.CONQUEST ? { conquestSeen: true } : {}) });
        lan.startTraining(trainingSide, { name: pilotName || t('mp.lan.namePlaceholder') });
    }, 'training');
    // The question on the way in: about multiplayer for a pilot new to it, else about conquest.
    const askingConquest = multiplayerSeen && gameMode === GAME_MODE.CONQUEST;
    // Out of a lobby that failed to draw: leaving the room as well, since a room holds this screen on the lobby.
    const leaveBrokenLobby = () => {
        lan.close();
        setView('multiplayer');
    };

    return (
        <div className={`eod-screen eod-screen--title ${view === 'hangar' || view === 'loading' || view === 'lan' || view === 'global' || view === 'training' || view === 'signIn' || view === 'career' ? 'eod-screen--hangar' : ''} ${view === 'multiplayer' || view === 'firstTime' || view === 'account' ? 'eod-screen--modes' : ''}`}>
            <div className="eod-title-block">
                <p className="eod-title-kicker">{t('ui.subtitle')}</p>
                <h1 className="eod-title">{t('ui.title')}</h1>
                <p className="eod-title-tagline">{t('ui.tagline')}</p>
                <p className="eod-touch-hint">{t('ui.touchHint')}</p>
                {NEEDS_HOME_SCREEN && <p className="eod-touch-hint eod-home-screen-hint">{t('ui.homeScreenHint')}</p>}
            </div>
            {view === 'hangar' && <Hangar session={session} onConfirm={launch} onBack={() => setView('main')} />}
            {/*
              * Back from a lobby is the screen it was picked on: LAN or global. A lobby that fails to
              * draw says so and offers the same way back, instead of taking the whole page down.
              */}
            {(view === 'lan' || view === 'global') && (
                <ScreenErrorBoundary key={view} onBack={leaveBrokenLobby}>
                    <LanLobby
                        lan={lan}
                        session={session}
                        scope={view === 'global' ? LOBBY_SCOPE.GLOBAL : LOBBY_SCOPE.LAN}
                        onStart={onStart}
                        onBack={() => setView('multiplayer')}
                    />
                </ScreenErrorBoundary>
            )}
            {view === 'loading' && launching && (
                <ShipLoading classId={launching.classId} onReady={launching.start} onBack={() => setView(launching.backTo)} />
            )}
            {view === 'main' && (
                <div className="eod-menu">
                    {hasSave && (
                        <button type="button" className="eod-button eod-button--primary" onClick={continueGame}>
                            {t('ui.continue')}
                            <small>{t('ui.continueFrom', { checkpoint: t(`checkpoint.${saveCheckpointId}`) })}</small>
                        </button>
                    )}
                    <button type="button" className={`eod-button ${hasSave ? '' : 'eod-button--primary'}`} onClick={startNewGame}>
                        {t('ui.newGame')}
                        {confirmingNewGame && <small>{t('ui.confirmNewGame')}</small>}
                    </button>
                    {/* One way in to multiplayer; LAN or global is chosen on the next screen. */}
                    <button type="button" className="eod-button" onClick={openMultiplayer}>
                        {t('mp.open')}
                        <small>{t('mp.openHint')}</small>
                    </button>
                    <VRButton onStart={onStart} />
                    {!IS_TOUCH && <button type="button" className="eod-button" onClick={() => setView('controls')}>{t('ui.controls')}</button>}
                    <SettingsRows session={session} />
                </div>
            )}
            {view === 'account' && <AccountGate onSignIn={() => openSignIn('account')} onGuest={enterMultiplayer} onBack={() => setView('main')} />}
            {view === 'signIn' && (
                <AccountForm onDone={signInFrom === 'account' ? enterMultiplayer : () => setView('multiplayer')} onBack={() => setView(signInFrom)} />
            )}
            {view === 'career' && <CareerPage onBack={() => setView('multiplayer')} onSignIn={() => openSignIn('multiplayer')} />}
            {view === 'firstTime' && (
                <TrainingQuestion
                    conquest={askingConquest}
                    onYes={openTraining}
                    onNo={() => {
                        session.updateSettings(askingConquest ? { conquestSeen: true } : { multiplayerSeen: true });
                        setView('multiplayer');
                    }}
                    // (Back from the question about conquest: to the menu it was chosen on, with the mode as it was before.)
                    onBack={() => {
                        if (askingConquest) lan.setGameMode(GAME_MODE.EVACUATION);
                        setView(askingConquest ? 'multiplayer' : 'main');
                    }}
                />
            )}
            {view === 'training' && (
                <TrainingSetup lan={lan} session={session} side={trainingSide} onSide={setTrainingSide} onStart={startTraining} onBack={() => setView('multiplayer')} />
            )}
            {view === 'multiplayer' && (
                <div className="eod-menu eod-menu--modes">
                    <h2 className="eod-hangar-title">{t('mp.open')}</h2>
                    <AccountBar onCareer={() => setView('career')} onSignIn={() => openSignIn('multiplayer')} />
                    {/* What to play, before where: a quick match, a room opened and a training match are of this mode. */}
                    <ModeChoice value={gameMode} onChoose={chooseMode} />
                    <button type="button" className="eod-button" onClick={() => setView('global')}>
                        {t('mp.global.open')}
                        <small>{t('mp.global.openHint')}</small>
                    </button>
                    <button type="button" className="eod-button" onClick={() => setView('lan')}>
                        {t('mp.lan.open')}
                        <small>{t('mp.lan.openHint')}</small>
                    </button>
                    {/* A first match alone, taught as it goes: always here, for whoever wants it (again). */}
                    <button type="button" className="eod-button eod-training-open" onClick={openTraining}>
                        {t('mp.training.open')}
                        <small>{t('mp.training.openHint')} · {t(gameModeText(gameMode).name)}</small>
                    </button>
                    <button type="button" className="eod-button" onClick={() => setView('main')}>{t('ui.back')}</button>
                </div>
            )}
            {view === 'controls' && (
                <div className="eod-menu">
                    <ControlsList />
                    <button type="button" className="eod-button" onClick={() => setView('main')}>{t('ui.back')}</button>
                </div>
            )}
        </div>
    );
}

/**
 * The menu during a multiplayer match. Nothing pauses: the match goes on behind it - but for a
 * training match, which is played alone and stands still meanwhile; its menu also switches
 * its teaching cards off and on.
 */
function MatchMenu({ session, lan, onStart }) {
    const training = useGameStore((state) => state.matchTraining);
    const t = useT();
    return (
        <div className="eod-screen eod-screen--overlay">
            <h2 className="eod-screen-heading">{t('mp.pause.title')}</h2>
            <p className="eod-screen-text">{t(training ? 'mp.training.pauseNote' : 'mp.pause.note')}</p>
            <div className="eod-menu">
                <button type="button" className="eod-button eod-button--primary" onClick={() => session.resume()}>{t('ui.resume')}</button>
                <button type="button" className="eod-button" onClick={() => lan.leaveRoom()}>{t('mp.pause.leave')}</button>
                <VRButton onStart={onStart} />
                {training && (
                    <div className="eod-settings">
                        <button type="button" className="eod-setting" onClick={() => session.match?.presenter?.setCoaching(!training.coaching)}>
                            <span>{t('mp.training.coaching')}</span><strong>{training.coaching ? t('ui.on') : t('ui.off')}</strong>
                        </button>
                    </div>
                )}
                <SettingsRows session={session} />
                {!IS_TOUCH && <ControlsList />}
            </div>
        </div>
    );
}

/** What a match puts over the flight view: its introduction and ending, the refit window, the star map and the equipment. */
function MatchPanels({ session }) {
    const panel = useGameStore((state) => state.matchPanel);
    return (
        <>
            <MatchCinematic session={session} />
            <RefitPanel session={session} />
            {panel === MATCH_PANEL.MAP && <StarMapPanel session={session} />}
            {panel === MATCH_PANEL.EQUIPMENT && <EquipmentPanel session={session} />}
        </>
    );
}

function PauseMenu({ session, onStart }) {
    const hasSave = useGameStore((state) => state.hasSave);
    const t = useT();
    return (
        <div className="eod-screen eod-screen--overlay">
            <h2 className="eod-screen-heading">{t('ui.paused')}</h2>
            <div className="eod-menu">
                <button type="button" className="eod-button eod-button--primary" onClick={() => session.resume()}>{t('ui.resume')}</button>
                {hasSave && <button type="button" className="eod-button" onClick={() => session.continueGame()}>{t('ui.restartCheckpoint')}</button>}
                <button type="button" className="eod-button" onClick={() => session.enterTitle()}>{t('ui.quitToTitle')}</button>
                <VRButton onStart={onStart} />
                <SettingsRows session={session} />
                {!IS_TOUCH && <ControlsList />}
            </div>
        </div>
    );
}

function GameOverScreen({ session }) {
    const reason = useGameStore((state) => state.gameOverReason) ?? 'player';
    const t = useT();
    return (
        <div className="eod-screen eod-screen--overlay eod-screen--failure">
            <h2 className="eod-screen-heading">{t(`ui.gameOver.${reason}.title`)}</h2>
            <p className="eod-screen-text">{t(`ui.gameOver.${reason}.text`)}</p>
            <div className="eod-menu">
                <button type="button" className="eod-button eod-button--primary" onClick={() => session.retry()}>{t('ui.retry')}</button>
                <button type="button" className="eod-button" onClick={() => session.enterTitle()}>{t('ui.quitToTitle')}</button>
            </div>
        </div>
    );
}

const formatPoints = (points) => Math.round(points).toLocaleString();

/** The ending scoreboard: what each part of the final score came from, then the total. */
function Scoreboard({ stats, score }) {
    const t = useT();
    const rows = [
        { label: t('ui.score.combat'), detail: t('ui.score.kills', { count: stats.kills }), value: `+${formatPoints(score.combat)}` },
        { label: t('ui.score.mission'), detail: '', value: `+${formatPoints(score.missionBonus)}` },
        {
            label: t('ui.score.time'),
            detail: t('ui.score.par', { time: formatDuration(stats.time), par: formatDuration(FINAL_SCORE.parSeconds) }),
            value: `+${formatPoints(score.timeBonus)}`,
        },
        { label: t('ui.score.losses'), detail: t('ui.score.lossCount', { count: stats.losses }), value: score.lossPenalty > 0 ? `−${formatPoints(score.lossPenalty)}` : '0', negative: score.lossPenalty > 0 },
        { label: t('ui.score.difficulty'), detail: t(`ui.difficulty.${score.difficultyId}`), value: `×${score.multiplier.toFixed(1)}` },
    ];
    return (
        <div className="eod-scoreboard">
            <div className="eod-scoreboard-rows">
                {rows.map(({ label, detail, value, negative }) => (
                    <div key={label} className="eod-scoreboard-row">
                        <span className="eod-scoreboard-label">{label}</span>
                        <span className="eod-scoreboard-detail">{detail}</span>
                        <span className={`eod-scoreboard-value ${negative ? 'eod-scoreboard-value--negative' : ''}`}>{value}</span>
                    </div>
                ))}
            </div>
            <div className="eod-scoreboard-total">
                <span className={`eod-rank eod-rank--${score.rank}`}>{score.rank}</span>
                <div>
                    <span className="eod-scoreboard-label">{t('ui.score.total')}</span>
                    <strong>{formatPoints(score.total)}</strong>
                    <small>
                        {score.isRecord
                            ? t('ui.score.newRecord')
                            : t('ui.score.best', { score: formatPoints(score.previousBest ?? 0) })}
                    </small>
                </div>
            </div>
        </div>
    );
}

function EndingScreen({ session }) {
    const stats = useGameStore((state) => state.stats);
    const finalScore = useGameStore((state) => state.finalScore);
    const t = useT();
    return (
        <div className="eod-screen eod-screen--ending">
            <h2 className="eod-screen-heading">{t('ui.ending.title')}</h2>
            <p className="eod-screen-text">{t('ui.ending.text')}</p>
            {stats && finalScore && <Scoreboard stats={stats} score={finalScore} />}
            <div className="eod-menu">
                <a className="eod-button eod-button--primary" href="/ship_casino">{t('ui.ending.casino')}</a>
                <a className="eod-button" href="/">{t('ui.ending.site')}</a>
                <button type="button" className="eod-button" onClick={() => session.enterTitle()}>{t('ui.ending.again')}</button>
            </div>
            <p className="eod-screen-footnote">{t('ui.ending.thanks')}</p>
        </div>
    );
}

/**
 * @param {object} props
 * @param {import('../state/GameSession.js').GameSession} props.session
 * @param {import('../net/lobby/LanMultiplayer.js').LanMultiplayer} props.lan
 * @param {() => void} props.onStart called from the click that starts play (unlocks audio)
 */
export default function Menus({ session, lan, onStart }) {
    const phase = useGameStore((state) => state.phase);
    const inMatch = useGameStore((state) => Boolean(state.match));
    const assetsReady = useGameStore((state) => state.assetsReady);
    const rejoining = useLanStore((state) => Boolean(state.rejoining));
    if (!assetsReady) return null;
    // A page on its way back into the match it was in shows nothing else until it is there (or has found there is no way).
    if (rejoining) return <RejoinScreen lan={lan} />;
    switch (phase) {
        case PHASE.TITLE: return <TitleScreen session={session} lan={lan} onStart={onStart} />;
        case PHASE.PAUSED: return inMatch ? <MatchMenu session={session} lan={lan} onStart={onStart} /> : <PauseMenu session={session} onStart={onStart} />;
        case PHASE.GAME_OVER: return <GameOverScreen session={session} />;
        case PHASE.ENDING: return <EndingScreen session={session} />;
        case PHASE.MATCH_OVER: return <MatchResults lan={lan} />;
        // In flight the only menus are the windows that open over the view: the refit window,
        // and in a match the star map.
        case PHASE.PLAYING: return inMatch ? <MatchPanels session={session} /> : <RefitPanel session={session} />;
        default: return null;
    }
}
