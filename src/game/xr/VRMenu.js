import { BATTLE_ROYALE } from '../config/battleRoyale.js';
import { DIFFICULTY_ORDER } from '../config/gameConfig.js';
import { GAME_MODE, knownGameMode } from '../config/gameModes.js';
import { PLAYER_SHIPS, RATING_MAX, RATING_ORDER } from '../config/playerShips.js';
import { UPGRADE_PER_LEVEL } from '../config/refit.js';
import { mergeUpgrades, upgradedRatings } from '../core/refit.js';
import { LOCALES, LOCALE_LABELS } from '../i18n/index.js';
import { playerModelFile, requestShipModel } from '../scene/models/ShipModel.jsx';
import { PHASE } from '../state/GameSession.js';
import { loadSave } from '../state/saveGame.js';
import { roundRect, wrapText } from './canvasPanel.js';
import { LOBBY_SCOPE, ROOM_STATE } from '../net/lobby/LanMultiplayer.js';
import { useLanStore } from '../net/lobby/lanStore.js';
import { chooseGuest, isSignedIn, loadLeaderboard, loadMatches, refreshCareer, useAccountStore } from '../net/account/accountStore.js';
import { CAREER_PAGES, accountQuestion, accountRow, careerMenu } from './VRAccountMenu.js';
import { buildMatchMenu, isMatchMenuOpen } from './VRMatchMenu.js';
import { MENU_PLACE } from './menuPlacement.js';
import { drawShipSheet, shipSheetKey } from './VRShipSheet.js';
import { conquestQuestion, modeRow, trainingMenu, trainingQuestion, trainingRow } from './VRTrainingMenu.js';
import { vrBenchmark } from './vrBenchmark.js';
import { vrPerformance } from './vrPerformance.js';
import { VR_DIAGNOSTICS, exitVR, vr } from './vrState.js';

/**
 * The menus inside the headset: title, pause, game over, ending and the refit window, as one
 * list of rows on a panel in front of the pilot. The flat page's menus (ui/Menus.jsx) cannot
 * be seen in VR; these offer the same choices, driven by the controller sticks and buttons.
 *
 * A row is { label, sub?, value?, select?, left?, right?, disabled? }: `select` runs on
 * trigger / A, `left` / `right` change the row's value. A menu's `place` says whether its
 * panel is shown (xr/menuPlacement.js): in front, unless it says otherwise.
 */

const cycle = (list, current, step) => list[(list.indexOf(current) + step + list.length) % list.length];

/** The ship a saved game continues with (as World.restore picks it). */
function savedShipClass(fallback) {
    const classId = loadSave()?.world?.player?.classId;
    return playerModelFile(classId) ? classId : fallback;
}

export class VRMenu {
    /** @param {{ session: import('../state/GameSession.js').GameSession, sound: { unlock(): void }, lan: object }} game */
    constructor(game) {
        this.game = game;
        this.index = 0;
        /** Title screen: the player is on the multiplayer screen, choosing LAN or global (or in the lobby picked there). */
        this.multiplayerOpen = false;
        /** Title screen: the player has opened a multiplayer lobby (xr/VRMatchMenu.js). */
        this.lobbyOpen = false;
        /** Title screen: a training match is being set up (xr/VRTrainingMenu.js): { side } - the side chosen so far, or null. Null while none is. */
        this.training = null;
        /** Title screen: the pilot's record is open (xr/VRAccountMenu.js): { page } - the page shown (CAREER_PAGES). Null while it is not. */
        this.career = null;
        /** True once the signed-in pilot's career has been asked for on opening the multiplayer screen (once a visit to it). */
        this.careerAsked = false;
        /** Title screen: the game being started while its ship model loads ({ classId, start }). */
        this.launch = null;
        /** Title screen: the ship page is open ({ before }: the ship the player had on opening it, which Back gives them again). */
        this.shipPage = null;
        /** In a match, on the menu of things to say: the list of players to mute is open (xr/VRMatchMenu.js). */
        this.commsPlayers = false;
        this.confirmingNewGame = false;
        /** Refit window: levels added so far ({ rating: levels }). */
        this.refitAdded = {};
        this.lastKey = null;
        /** The row (by its `id`) the next screen opens on, in place of its first. */
        this.focusId = null;
        /** Where the menu last drawn hangs (MENU_PLACE). */
        this.place = MENU_PLACE.FRONT;
        this.dirty = true;
    }

    /** True when a menu should be on screen (VR shows no flat menus). */
    isOpen(state) {
        const phase = this.game.session.phase;
        return phase !== PHASE.PLAYING || Boolean(state.refit) || isMatchMenuOpen(state);
    }

    /** Called every frame while open: starts a launched game once its ship is in. */
    tick(state) {
        if (!this.launch) return;
        if (this.game.session.phase !== PHASE.TITLE) {
            this.launch = null;
            return;
        }
        const status = state.shipLoad?.classId === this.launch.classId ? state.shipLoad.status : 'loading';
        if (status === 'ready') {
            const { start } = this.launch;
            this.launch = null;
            start();
        }
    }

    /** The menu for the current state: { key, title, lines, items }. */
    build(state, t) {
        const { session } = this.game;
        const settings = state.settings;
        const exitItem = { label: t('ui.vr.exit'), select: () => exitVR() };

        if (state.refit && session.phase === PHASE.PLAYING) return this.buildRefit(state, t);
        if (!state.refit) this.refitAdded = {};

        // The ship page, opened from the title menu or from a lobby, until it is closed or the game moves on.
        if (this.shipPage && (session.phase !== PHASE.TITLE || this.launch || shipLocked())) this.shipPage = null;
        if (this.shipPage) return this.buildShipPage(state, t);

        // (The list of players to mute is a page of the menu of things to say: shut with it, however it was shut.)
        if (!state.chat?.open) this.commsPlayers = false;
        // Multiplayer has menus of its own: the lobby, and in a match the map, where to come back and the result.
        const matchMenu = buildMatchMenu(this.game, state, t, {
            lobbyOpen: this.lobbyOpen,
            setLobbyOpen: (open) => { this.lobbyOpen = open; },
            openShipPage: () => this.openShipPage(),
            commsPlayers: this.commsPlayers,
            setCommsPlayers: (open) => { this.commsPlayers = open; },
        });
        if (matchMenu) return matchMenu;

        switch (session.phase) {
            case PHASE.TITLE: {
                if (this.launch) {
                    const { classId } = this.launch;
                    const failed = state.shipLoad?.classId === classId && state.shipLoad.status === 'failed';
                    const ship = t(`ship.${classId}`);
                    return {
                        key: `launch:${failed}`,
                        title: t('ui.title'),
                        lines: [failed ? t('ui.hangar.loadFailed', { ship }) : t('ui.hangar.loading', { ship })],
                        items: [
                            ...(failed ? [{ label: t('ui.hangar.retry'), select: () => requestShipModel(classId) }] : []),
                            { label: t('ui.back'), select: () => { this.launch = null; } },
                        ],
                    };
                }
                if (this.multiplayerOpen) return this.buildMultiplayer(state, t, exitItem);
                const begin = (classId, start) => {
                    this.game.sound.unlock();
                    requestShipModel(classId);
                    this.launch = { classId, start };
                    this.confirmingNewGame = false;
                };
                const items = [];
                if (state.hasSave) {
                    items.push({
                        label: t('ui.continue'),
                        sub: t('ui.continueFrom', { checkpoint: t(`checkpoint.${state.saveCheckpointId}`) }),
                        select: () => begin(savedShipClass(settings.playerShip), () => session.continueGame()),
                    });
                }
                items.push({
                    label: t('ui.newGame'),
                    sub: this.confirmingNewGame ? t('ui.confirmNewGame') : null,
                    select: () => {
                        if (state.hasSave && !this.confirmingNewGame) {
                            this.confirmingNewGame = true;
                            return;
                        }
                        begin(settings.playerShip, () => session.newGame());
                    },
                });
                const ships = PLAYER_SHIPS.map((ship) => ship.classId);
                const shipRow = (step) => () => session.updateSettings({ playerShip: cycle(ships, settings.playerShip, step) });
                // Left and right change ship; the trigger opens the ship page, with everything about it.
                items.push({
                    id: 'ship', label: t('ui.vr.ship'), sub: `${t(`playerShip.${settings.playerShip}.role`)} · ${t('ui.vr.shipDetails')}`, value: t(`ship.${settings.playerShip}`),
                    left: shipRow(-1), right: shipRow(1), select: () => this.openShipPage(),
                });
                const difficultyRow = (step) => () => session.updateSettings({ difficulty: cycle(DIFFICULTY_ORDER, settings.difficulty, step) });
                items.push({ label: t('ui.difficulty'), value: t(`ui.difficulty.${settings.difficulty}`), left: difficultyRow(-1), right: difficultyRow(1), select: difficultyRow(1) });
                // Multiplayer: one row here, LAN or global on the screen behind it (buildMultiplayer).
                items.push({ id: 'multiplayer', label: t('mp.open'), sub: t('mp.openHint'), select: () => { this.multiplayerOpen = true; } });
                items.push(...this.commonSettings(settings, t));
                items.push(exitItem);
                return { key: 'title', title: t('ui.title'), lines: [t('ui.tagline')], items };
            }
            case PHASE.PAUSED: {
                const items = [{ label: t('ui.resume'), select: () => session.resume() }];
                if (state.hasSave) items.push({ label: t('ui.restartCheckpoint'), select: () => session.continueGame() });
                const toggleView = () => { vr.view = vr.view === 'chase' ? 'cockpit' : 'chase'; };
                items.push({ label: t('ui.view'), value: t(`ui.view.${vr.view}`), left: toggleView, right: toggleView, select: toggleView });
                // With `?vrtest`: dynamic resolution (unproven: the one headset it was tried in, a
                // Pico, ignores the viewport scaling it relies on) and the tests that measure in
                // this headset what the picture costs (xr/vrBenchmark.js).
                if (VR_DIAGNOSTICS) {
                    const toggleDynamic = () => { vr.dynamicResolution = !vr.dynamicResolution; };
                    items.push({ label: t('ui.vr.dynamicResolution'), value: t(vr.dynamicResolution ? 'ui.on' : 'ui.off'), left: toggleDynamic, right: toggleDynamic, select: toggleDynamic });
                    items.push({ label: t('ui.vr.benchmark'), select: () => { vrBenchmark.requested = 'scene'; session.resume(); } });
                    items.push({ label: t('ui.vr.uploadTest'), select: () => { vrBenchmark.requested = 'uploads'; session.resume(); } });
                }
                items.push(...this.commonSettings(settings, t));
                items.push({ label: t('ui.quitToTitle'), select: () => session.enterTitle() });
                items.push(exitItem);
                const lines = [];
                if (VR_DIAGNOSTICS) {
                    // How the headset was coping just before the pause: the only place to see it from inside.
                    const flight = vrPerformance.flight;
                    if (flight) lines.push(t('ui.vr.performance', { ...flight, scale: Math.round(flight.scale * 100), triangles: Math.round(flight.triangles / 1000) }));
                    if (state.vrBenchmark) lines.push(t('ui.vr.benchmarkDone'));
                }
                return { key: 'paused', title: t('ui.paused'), lines, columns: t('ui.vr.controls').split(' · '), items };
            }
            case PHASE.GAME_OVER: {
                const reason = state.gameOverReason ?? 'player';
                return {
                    key: `gameover:${reason}`,
                    title: t(`ui.gameOver.${reason}.title`),
                    lines: [t(`ui.gameOver.${reason}.text`)],
                    items: [
                        { label: t('ui.retry'), select: () => session.retry() },
                        { label: t('ui.quitToTitle'), select: () => session.enterTitle() },
                        exitItem,
                    ],
                    tone: 'failure',
                };
            }
            case PHASE.ENDING: {
                const score = state.finalScore;
                const lines = [t('ui.ending.text')];
                if (score) {
                    lines.push(`${t('ui.score.total')}  ${Math.round(score.total).toLocaleString()}  ·  ${score.rank}`);
                    lines.push(score.isRecord ? t('ui.score.newRecord') : t('ui.score.best', { score: Math.round(score.previousBest ?? 0).toLocaleString() }));
                }
                lines.push(t('ui.ending.thanks'));
                return {
                    key: 'ending',
                    title: t('ui.ending.title'),
                    lines,
                    items: [{ label: t('ui.ending.again'), select: () => session.enterTitle() }, exitItem],
                };
            }
            default:
                return { key: 'none', title: '', lines: [], items: [exitItem] };
        }
    }

    /**
     * The multiplayer screen of the title menu: with pilots anywhere, or with whoever is on this
     * Wi-Fi (xr/VRMatchMenu.js draws the lobby; its Back comes back here) - or alone, in a training
     * match (xr/VRTrainingMenu.js), which a pilot who has never been here is asked about first.
     * Its first row is what to play: the evacuation or conquest (a pilot who chooses conquest for
     * the first time is asked about a training match in it).
     */
    buildMultiplayer(state, t, exitItem) {
        const openLobby = (scope) => () => {
            this.lobbyOpen = true;
            this.game.lan.open(scope);
        };
        const { loadout, pilotName } = useLanStore.getState();
        const mode = knownGameMode(state.settings.multiplayerMode);
        const training = {
            loadout,
            pilotName,
            side: this.training?.side ?? null,
            setSide: (side) => { this.training = { side }; },
            openTraining: () => { this.training = { side: null }; },
            closeTraining: () => this.closeTraining(),
            openShipPage: () => this.openShipPage(),
            answerNo: () => this.game.session.updateSettings({ multiplayerSeen: true }),
            // The mode to play (config/gameModes.js): what a quick match, a room opened and a training match are.
            mode,
            setMode: (chosen) => this.game.lan.setGameMode(chosen),
            // Conquest chosen for the first time: the same question, about that mode.
            answerNoConquest: () => this.game.session.updateSettings({ conquestSeen: true }),
            back: () => this.closeMultiplayer(),
            // (Once the match is over the title menu is back on the multiplayer screen, not in the middle of setting one up.)
            launch: (classId, start) => {
                requestShipModel(classId);
                this.launch = { classId, start };
                this.training = null;
            },
        };
        // Who is flying: an account, whose matches are kept, or a guest. One who is not signed in is asked first (once a visit).
        const { guest, career, matches, leaderboard, error } = useAccountStore.getState();
        const signedIn = isSignedIn();
        const account = {
            signedIn, career, matches, leaderboard, error,
            page: this.career?.page ?? CAREER_PAGES[0],
            setPage: (page) => { this.career = { page }; },
            playAsGuest: () => chooseGuest(),
            back: () => this.closeMultiplayer(),
            openCareer: () => {
                this.career = { page: signedIn ? CAREER_PAGES[0] : 'leaderboard' };
                // The whole record is read on opening it: its pages are turned without waiting.
                if (signedIn) {
                    refreshCareer();
                    loadMatches();
                }
                loadLeaderboard();
            },
            closeCareer: () => this.closeCareer(),
        };
        if (!signedIn && !guest) return accountQuestion(t, account, exitItem);
        if (signedIn && !career && !this.careerAsked) {
            this.careerAsked = true;
            refreshCareer();
        }
        if (this.career) return careerMenu(t, account, exitItem);
        if (this.training) return trainingMenu(this.game, state, t, training, exitItem);
        if (!state.settings.multiplayerSeen) return trainingQuestion(t, training, exitItem);
        if (mode === GAME_MODE.CONQUEST && !state.settings.conquestSeen) return conquestQuestion(t, training, exitItem);
        return {
            key: 'multiplayer',
            title: t('mp.open'),
            lines: [t('mp.choose')],
            items: [
                modeRow(t, training),
                { label: t('mp.global.open'), sub: t('mp.global.openHint'), select: openLobby(LOBBY_SCOPE.GLOBAL) },
                { label: t('mp.lan.open'), sub: t('mp.lan.openHint'), select: openLobby(LOBBY_SCOPE.LAN) },
                trainingRow(t, training),
                accountRow(t, account),
                { label: t('ui.back'), select: () => this.closeMultiplayer() },
                exitItem,
            ],
        };
    }

    /** Back to the title menu, on the row that opened the multiplayer screen. */
    closeMultiplayer() {
        this.multiplayerOpen = false;
        this.training = null;
        this.career = null;
        this.careerAsked = false;
        this.focusId = 'multiplayer';
    }

    /** Out of the pilot's record: back to the multiplayer screen, on the row that leads to it. */
    closeCareer() {
        this.career = null;
        this.focusId = 'career';
    }

    /** Out of setting up a training match: back to the multiplayer screen, on the row that leads to one. */
    closeTraining() {
        this.training = null;
        this.focusId = 'training';
    }

    /**
     * The ship page (ui/Hangar.jsx in the headset): the chosen ship as a sheet (xr/VRShipSheet.js)
     * over a row that changes it. A lobby room is told of every ship tried (pushProfile; it
     * does nothing outside a room), so a match that starts meanwhile has the one on the sheet.
     */
    buildShipPage(state, t) {
        const { session, lan } = this.game;
        const classId = state.settings.playerShip;
        const ships = PLAYER_SHIPS.map((ship) => ship.classId);
        const change = (step) => () => {
            session.updateSettings({ playerShip: cycle(ships, classId, step) });
            lan?.pushProfile();
        };
        // A public room counts down to its start whatever page its players are on.
        const { startsAt, room } = useLanStore.getState();
        const lines = startsAt == null ? [] : [t('mp.global.startsIn', { seconds: Math.max(0, Math.ceil((startsAt - Date.now()) / 1000)) })];
        // Opened from a lobby: what the guns on the sheet do to another player's ship in a match.
        const versusDamage = BATTLE_ROYALE.difficulty.playerDamage ?? 1;
        if ((this.lobbyOpen || room) && versusDamage < 1) lines.push(t('mp.ship.versusShort', { percent: Math.round(versusDamage * 100) }));
        return {
            key: 'ship',
            title: t('ui.hangar.title'),
            lines,
            diagram: (ctx, x, y, width) => drawShipSheet(ctx, x, y, width, classId, t),
            diagramKey: shipSheetKey(classId),
            footer: t('ui.vr.shipHint'),
            items: [
                { label: t('ui.vr.ship'), value: t(`ship.${classId}`), left: change(-1), right: change(1), select: change(1) },
                { label: t('ui.hangar.confirm'), select: () => this.closeShipPage(true) },
                { label: t('ui.back'), select: () => this.closeShipPage(false) },
            ],
        };
    }

    openShipPage() {
        this.shipPage = { before: this.game.session.settings.playerShip };
    }

    /** Back to the menu the page was opened from, on its ship row; without `keep`, in the ship the player came with. */
    closeShipPage(keep) {
        const { session, lan } = this.game;
        if (!keep && this.shipPage && session.settings.playerShip !== this.shipPage.before) {
            session.updateSettings({ playerShip: this.shipPage.before });
            lan?.pushProfile();
        }
        this.shipPage = null;
        this.focusId = 'ship';
    }

    commonSettings(settings, t) {
        const { session } = this.game;
        const language = (step) => () => session.updateSettings({ locale: cycle(LOCALES, settings.locale, step) });
        const sound = () => session.updateSettings({ muted: !settings.muted });
        const invert = () => session.updateSettings({ invertY: !settings.invertY });
        // The prologue's first-flight tutorial: off here is also how a pilot in a headset skips it.
        const tutorial = () => session.updateSettings({ tutorial: !settings.tutorial });
        return [
            { label: t('ui.tutorial'), value: t(settings.tutorial ? 'ui.on' : 'ui.off'), left: tutorial, right: tutorial, select: tutorial },
            { label: t('ui.language'), value: LOCALE_LABELS[settings.locale], left: language(-1), right: language(1), select: language(1) },
            { label: t('ui.sound'), value: t(settings.muted ? 'ui.off' : 'ui.on'), left: sound, right: sound, select: sound },
            { label: t('ui.invertY'), value: t(settings.invertY ? 'ui.on' : 'ui.off'), left: invert, right: invert, select: invert },
        ];
    }

    buildRefit(state, t) {
        const { session } = this.game;
        const { points, classId, upgrades, inFlight = false } = state.refit;
        const added = this.refitAdded;
        const owned = upgradedRatings(classId, upgrades) ?? {};
        const spent = Object.values(added).reduce((sum, levels) => sum + levels, 0);
        const left = points - spent;
        const withAdded = upgradedRatings(classId, mergeUpgrades(classId, upgrades, added)) ?? {};
        const canAdd = (rating) => left > 0 && withAdded[rating] < RATING_MAX;
        const done = left === 0 || !RATING_ORDER.some(canAdd);
        const change = (rating, step) => () => {
            if (step > 0 && !canAdd(rating)) return;
            added[rating] = Math.max(0, (added[rating] ?? 0) + step);
        };
        // As on the flat page: what a level buys, the rating as pips, and what this refit adds.
        const items = RATING_ORDER.map((rating) => {
            const now = withAdded[rating];
            const extra = now - (owned[rating] ?? 0);
            const level = now >= RATING_MAX ? t('ui.refit.max') : String(now);
            const pips = '●'.repeat(now) + '○'.repeat(RATING_MAX - now);
            return {
                label: t(`ui.rating.${rating}`),
                sub: t(`ui.refit.effect.${rating}`, { percent: Math.round(UPGRADE_PER_LEVEL[rating] * 100) }),
                value: `${pips}  ${level}${extra > 0 ? `  (+${extra})` : ''}`,
                left: change(rating, -1),
                right: change(rating, 1),
                select: change(rating, 1),
            };
        });
        // In a match the window can be confirmed with points to spare, or closed again.
        items.push({
            label: t('ui.refit.confirm'),
            sub: t(inFlight ? 'mp.refit.note' : 'ui.refit.repairNote'),
            disabled: inFlight ? spent === 0 : !done,
            select: () => {
                session.applyRefit({ ...added });
                this.refitAdded = {};
            },
        });
        if (inFlight) {
            items.push({
                label: t('mp.refit.close'),
                select: () => {
                    session.applyRefit({});
                    this.refitAdded = {};
                },
            });
        }
        return {
            key: 'refit',
            title: t('ui.refit.title'),
            lines: [t(inFlight ? 'mp.refit.text' : 'ui.refit.text', { ship: t(`ship.${classId}`) }), `${t('ui.refit.points', { points: left })} · ${t('ui.vr.refitHint')}`],
            items,
        };
    }

    /** Runs a controller action against the current menu. */
    handle(action, state, t) {
        const menu = this.build(state, t);
        const { items } = menu;
        if (items.length === 0) return;
        this.index = Math.min(this.index, items.length - 1);
        const step = (direction) => {
            for (let tries = 0; tries < items.length; tries++) {
                this.index = (this.index + direction + items.length) % items.length;
                if (!items[this.index].disabled) return;
            }
        };
        const item = items[this.index];
        switch (action) {
            case 'up': step(-1); break;
            case 'down': step(1); break;
            case 'left': item.left?.(); break;
            case 'right': item.right?.(); break;
            case 'select': if (!item.disabled) item.select?.(); break;
            case 'back':
            case 'pause':
                if (this.game.session.phase === PHASE.PAUSED) this.game.session.resume();
                else if (this.launch) this.launch = null;
                else if (menu.key === 'ship') this.closeShipPage(false);
                else if (menu.key === 'multiplayer' || menu.key === 'training:ask' || menu.key === 'account:ask') this.closeMultiplayer();
                else if (menu.key.startsWith('career:')) this.closeCareer();
                // Setting up a training match: back from the ship and equipment to the choice of a side, and from that to the multiplayer screen.
                else if (menu.key === 'training:setup') this.training = { side: null };
                else if (menu.key === 'training:side') this.closeTraining();
                // In a match, on the menu of things to say: back from the players to the phrases, and from those to the flight.
                else if (state.chat?.open && this.commsPlayers) this.commsPlayers = false;
                else if (state.chat?.open) this.game.session.chat.close();
                // In a match: closes the star map (back to where to come back, for a pilot who is down);
                // on that menu, while watching somebody fly, puts the menu away to see them.
                else if (state.matchPanel) this.game.session.match?.presenter?.setPanel(null);
                else if (state.match?.you?.watching && !state.match.you.alive) this.game.session.match?.presenter?.setWatchView(true);
                break;
            default: break;
        }
        this.dirty = true;
    }

    /** Draws the menu if anything changed since the last call, and notes where it hangs. Returns true when it drew. */
    draw(panel, state, t) {
        const menu = this.build(state, t);
        this.place = menu.place ?? MENU_PLACE.FRONT;
        if (menu.key !== this.lastKey) {
            // A different screen starts at its first row, or on the row it was left by (focusId).
            this.lastKey = menu.key;
            this.index = Math.max(0, menu.items.findIndex((item) => item.id && item.id === this.focusId));
            this.focusId = null;
            this.confirmingNewGame = menu.key === 'title' ? this.confirmingNewGame : false;
        }
        this.index = Math.min(this.index, Math.max(0, menu.items.length - 1));
        const signature = JSON.stringify([menu.title, menu.lines, menu.columns, menu.diagramKey, menu.items.map((item) => [item.label, item.sub, item.value, item.disabled]), this.index]);
        if (!this.dirty && signature === this.lastSignature) return false;
        this.dirty = false;
        this.lastSignature = signature;
        drawMenu(panel, menu, this.index, t);
        return true;
    }
}

/** A room that is playing a match takes no change of ship. */
function shipLocked() {
    const { room } = useLanStore.getState();
    return Boolean(room) && room.state !== ROOM_STATE.LOBBY;
}

const ACCENT = '#59d0ff';
/** A menu's frame and title colours by its tone. */
const TONE_COLORS = Object.freeze({
    failure: { frame: 'rgba(255, 90, 110, 0.75)', title: '#ff8a9a' },
    victory: { frame: 'rgba(255, 200, 110, 0.9)', title: '#ffe2a0' },
    plain: { frame: 'rgba(89, 208, 255, 0.6)', title: '#e8f6ff' },
});
const toneColors = (tone) => TONE_COLORS[tone] ?? TONE_COLORS.plain;

function drawMenu(panel, menu, selected, t) {
    const { ctx, canvas } = panel;
    const { width, height } = canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const colors = toneColors(menu.tone);
    roundRect(ctx, 8, 8, width - 16, height - 16, 28);
    ctx.fillStyle = 'rgba(4, 14, 26, 0.88)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = colors.frame;
    ctx.stroke();

    const left = 64;
    const contentWidth = width - left * 2;
    let y = 92;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = colors.title;
    ctx.font = '700 46px Orbitron, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(menu.title, left, y);
    y += 26;

    ctx.font = '400 25px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(200, 225, 245, 0.85)';
    const lineHeight = 35;
    for (const text of menu.lines) {
        for (const line of wrapText(ctx, text, contentWidth)) {
            y += lineHeight;
            ctx.fillText(line, left, y);
        }
        y += 8;
    }
    if (menu.columns?.length) {
        // Two columns of short lines (the controller layout on the pause menu).
        ctx.font = '400 21px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillStyle = 'rgba(200, 225, 245, 0.85)';
        const half = Math.ceil(menu.columns.length / 2);
        menu.columns.forEach((text, index) => {
            const column = index < half ? 0 : 1;
            const row = column === 0 ? index : index - half;
            ctx.fillText(wrapText(ctx, text, contentWidth / 2 - 16)[0], left + column * (contentWidth / 2 + 16), y + 30 + row * 28);
        });
        y += 30 + half * 28;
    }
    // A picture of the menu's own (the star map), between the text and the rows; it is told
    // which row is selected, to mark on it what that row is about.
    if (menu.diagram) y += 14 + menu.diagram(ctx, left, y + 14, contentWidth, menu.items[selected] ?? null);
    y += 18;

    // Rows; on long menus they shrink so everything fits above the footer.
    const footer = height - 54;
    const rowHeight = Math.max(30, Math.min(78, (footer - y) / Math.max(1, menu.items.length)));
    menu.items.forEach((item, index) => {
        const top = y + index * rowHeight;
        const isSelected = index === selected;
        if (isSelected) {
            roundRect(ctx, left - 20, top + 4, contentWidth + 40, rowHeight - 8, 14);
            ctx.fillStyle = 'rgba(89, 208, 255, 0.18)';
            ctx.fill();
            ctx.strokeStyle = ACCENT;
            ctx.lineWidth = 2;
            ctx.stroke();
        }
        const hasSub = Boolean(item.sub);
        const labelY = top + rowHeight / 2 + (hasSub ? -2 : rowHeight > 47 ? 11 : 8);
        ctx.globalAlpha = item.disabled ? 0.4 : 1;
        ctx.textAlign = 'left';
        ctx.fillStyle = isSelected ? '#ffffff' : 'rgba(225, 240, 255, 0.9)';
        ctx.font = `600 ${rowHeight > 64 ? 31 : rowHeight > 47 ? 27 : 23}px "PingFang SC", "Microsoft YaHei", Orbitron, sans-serif`;
        ctx.fillText(item.label, left, labelY);
        if (hasSub) {
            ctx.font = '400 19px "PingFang SC", "Microsoft YaHei", sans-serif';
            ctx.fillStyle = 'rgba(170, 205, 230, 0.8)';
            const sub = wrapText(ctx, item.sub, contentWidth * 0.62)[0];
            ctx.fillText(sub, left, labelY + 25);
        }
        if (item.value != null) {
            ctx.textAlign = 'right';
            ctx.font = `600 ${rowHeight > 60 ? 29 : rowHeight > 47 ? 25 : 22}px "PingFang SC", "Microsoft YaHei", Orbitron, sans-serif`;
            ctx.fillStyle = isSelected ? ACCENT : 'rgba(150, 215, 255, 0.85)';
            const valueY = top + rowHeight / 2 + (rowHeight > 47 ? 11 : 8);
            ctx.fillText(isSelected && item.left ? `◀  ${item.value}  ▶` : item.value, left + contentWidth, valueY);
        }
        ctx.globalAlpha = 1;
    });

    ctx.textAlign = 'center';
    ctx.font = '400 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(160, 200, 230, 0.7)';
    // A panel with nothing to choose (the story before a match) has no use for the hint.
    ctx.fillText(menu.footer ?? t('ui.vr.menuHint'), width / 2, height - 30);
    panel.commit();
}
