import { useMemo } from 'react';
import { create } from 'zustand';
import { translate } from '../i18n/index.js';
import { loadSettings } from './saveGame.js';

/**
 * UI-facing state of the game. The simulation never reads this store: GameSession pushes
 * throttled snapshots into it (`ui.set`) and React components subscribe to the slices they
 * render. See GameSession.publishHud for the shape of `hud`, `target`, `escort` and `boss`.
 */
export const useGameStore = create(() => ({
    phase: 'title',
    settings: loadSettings(),

    // In-flight HUD
    hud: null,
    /** The throttle (0..1) a finger sliding on a touch screen is asking for right now, or null (ui/TouchControls.jsx). */
    throttleSwipe: null,
    target: null,
    escort: null,
    boss: null,
    progress: null,
    objective: null,
    hint: null,
    comms: null,
    titleCard: null,
    toast: null,
    /** The open refit window ({ points, classId, upgrades }, GameSession.openRefit) or null. */
    refit: null,
    /** The tutorial card on screen ({ id, kind, state, tip, index, total, platform, needsTarget }, state/Tutorial.js) or null. */
    tutorial: null,
    /** The recording the story is playing back with the player at its helm (its id: GameSession `playback`), or null. */
    playback: null,

    /** The multiplayer match on the HUD and the results screen (net/match/matchState.js), or null in single player. */
    match: null,
    /**
     * The lines at the side of the screen during a match, oldest first (state/MessageFeed.js): each
     * `{ id, type, weight, at, until, ... }` - a kill is `{ killer, victim, weapon, cause, you }` (net/match/feed.js).
     */
    feed: [],
    /**
     * The player's end of the talk in a match (state/MatchChat.js): whether the window to type in is open, the
     * channel they speak on, the last lines said, the players they have muted, and why the last thing was not said.
     */
    chat: { open: false, channel: 'team', history: [], muted: [], notice: null },
    /**
     * The same aloud (state/MatchVoice.js): the player's switches, how the microphone stands, the channel whose
     * key they hold and the one the host has them speaking on, who is speaking to them, and why they are not heard.
     */
    voice: { enabled: true, hearAll: true, mic: 'unavailable', pressing: null, onAir: null, talkers: [], notice: null },
    /** The match's own window that is open over the flight view ('map'), or null. */
    matchPanel: null,
    /**
     * A training match - a first match, played alone (config/battleRoyale.js `training`): `{ side, coaching }`, the
     * side the pilot asked to try and whether its teaching cards still come up. Null in any other match.
     */
    matchTraining: null,
    /** VR: a pilot who is down has put their menu away to watch somebody fly (modes/battleRoyale/BattleRoyalePresenter.js setWatchView). */
    matchWatchView: false,
    /**
     * The replay of the last seconds of the player's flight, for one who has been shot down (BattleRoyalePresenter
     * `publishReplay`): null while there is none; `{ playing: false, seconds }` while it can be asked for; while it
     * is on screen `{ playing: true, run, seconds, left, foe }`.
     */
    matchReplay: null,
    /**
     * The story a match is telling before anybody is in the system ({ act, line, sides, skipped }: the act
     * on its stage, the line of the story that is up, whether the sides are shown yet, and whether this
     * player has asked to skip it - modes/battleRoyale/introStage.js), or null.
     */
    matchIntro: null,
    /** The ending a match is playing before its result screen ({ winner, won }), or null. */
    matchOutro: null,
    /** Spoils the pilot has just been given, while the note about them is up: { spoils: [SPOIL], reason } (BattleRoyalePresenter `noteSpoils`). */
    spoilsNote: null,

    // Menus
    gameOverReason: null,
    stats: null,
    /** The ending screen's score breakdown (config/scoring.js computeFinalScore + record info). */
    finalScore: null,
    hasSave: false,
    saveCheckpointId: null,
    /** How the last VR session went, or why it did not start (xr/vrPerformance.js), or null. */
    vrReport: null,
    /** The last in-headset test (xr/vrBenchmark.js): { test, results: [{ name, fps, js, eye }] }, or null. */
    vrBenchmark: null,

    // Scene bookkeeping
    /** True once the 3D assets are loaded and the loading screen has gone. */
    assetsReady: false,
    /** Ships to draw (everything alive except the player); replaced whenever ships come or go. */
    roster: [],
    /** The ship the player is flying (a new object after every new game or reload). */
    playerShip: null,
    /** The player ship model being fetched for the next flight ({ classId, file, status, attempt }, ShipModel.jsx requestShipModel). */
    shipLoad: null,
    sectorId: null,
}));

/** The `ui` sink handed to GameSession. */
export const gameStoreSink = { set: (partial) => useGameStore.setState(partial) };

/**
 * Translation hook. The returned function changes identity when the language changes, so
 * components (and the React compiler's memoisation) re-render with the new text.
 */
export function useT() {
    const locale = useGameStore((state) => state.settings.locale);
    return useMemo(() => (key, params) => translate(locale, key, params), [locale]);
}
