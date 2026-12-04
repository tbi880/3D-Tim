import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { CONQUEST } from '../config/conquest.js';
import { TUTORIAL_TIPS } from '../config/tutorial.js';
import { CHARACTERS } from '../config/characters.js';
import { TIDE_ALERTS } from '../config/tidalStress.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { translate } from '../i18n/index.js';
import { EVENT_TONE, SPOILS_TEXT_PARAMS, HEAD_UP_EFFECTS, clockText, conquestStandings, describeLoadout, eventAlerts, introWords, raidAlerts, stationAlarms, isConquest, jumpStatusText, oreRateText, planetStateText, reentryText, watchedPilot } from '../modes/battleRoyale/battleRoyaleState.js';
import { CABIN_SCALE } from '../scene/CockpitCabin.jsx';
import layout from '../scene/cockpitLayout.json';
import { isHullHitOnPlayer, playerFeedback } from '../scene/effects/playerFeedback.js';
import { PHASE, SESSION_EVENTS } from '../state/GameSession.js';
import { useGameStore } from '../state/gameStore.js';
import { TUTORIAL_STATE } from '../state/Tutorial.js';
import { drawMarkers, drawRadar } from '../ui/markerRenderer.js';
import { FIGURE_SIZE, TIP_FIGURES } from '../ui/tipFigures.js';
import { cardHeader, cardKeys, cardText, tutorialParams, tutorialText } from '../ui/tutorialText.js';
import { createCanvasPanel, drawMeter, roundRect, wrapText } from './canvasPanel.js';
import { isStoryShown } from './menuPlacement.js';
import { drawStoryCaption, storyCaption } from './vrCaption.js';
import { ABILITY_BLOCK_HEIGHT, drawAbilityBlock, drawGearRows } from './vrLoadout.js';
import { FEED_TOP, drawMessageFeed, drawVoiceStrip } from './vrMessageFeed.js';
import { drawTipFigure } from './vrTipFigure.js';

/**
 * The flight HUD inside the headset. Everything hangs off the pilot's seat (the player
 * camera), so it stays put in the cockpit while the head looks around.
 *
 *  - Head-up display: two transparent panes, one on the other, VIEW_DISTANCE metres ahead of
 *    the seat (far enough away that leaning a little in the seat barely shifts them):
 *      - markers: the flat game's marker layer (reticle, target brackets, off-screen arrows,
 *        waypoint), drawn through a virtual camera whose frustum is exactly the pane, so every
 *        marker sits on the line from the eye to its ship. Redrawn every frame: anything
 *        slower and the brackets trail behind their ships in a turn.
 *      - text: objective, alerts, title cards, the comms line, the points for each kill
 *        (beside the reticle), the tutorial's card and, in a match, the comrades (a column at
 *        the left edge) and the news of who shot whom down (a narrow one in the upper
 *        right, xr/vrMessageFeed.js). Text is what shows a soft
 *        texture first, so this pane has the headset's own angular resolution; it only changes
 *        slowly, so it is redrawn TEXT_RATE times a second, and uploaded to the GPU (1.8
 *        million pixels) only when the redrawn picture differs from the last one.
 *  - Instrument panel below the line of sight: shields, hull, beam energy, afterburner, under
 *    them the ship's ability (large: ready, or the seconds it runs or recharges) and, in a
 *    match, what the pilot carries (xr/vrLoadout.js) - then the radar, speed, torpedoes, power
 *    mode and the current target. Redrawn ten times a second.
 *    In a match, a pilot who is down and watches a comrade fly sees that ship's instruments
 *    here (named on the panel's top edge), and the head-up lines under the reticle are about
 *    that comrade: where they are, their jump drive or docking, what is on.
 *    A hit on the bare hull (shield down) scrambles its picture for a moment: it tears,
 *    ghosts and drops lines, redrawn every frame while that lasts.
 *  - A veil around the eye for the docking fade-to-black and the warp-arrival white-out.
 */

const VIEW_DISTANCE = 12;
const VIEW_FOV_Y = 62;
const VIEW_ASPECT = 4 / 3;
/** Both panes are drawn in "CSS pixels" of this size, scaled up to their textures. */
const VIEW_LOGICAL = [640, 480];
/** Markers: 13 pixels per degree, uploaded every frame. */
const MARKER_TEXTURE = [1024, 768];
/** Text: 20 pixels per degree, about what the headset's lenses resolve. */
const TEXT_TEXTURE = [1536, 1152];
/** Fast enough for the comms line's typewriter and the blinking alerts. */
const TEXT_RATE = 15;

const PANEL_TEXTURE = [1024, 384];
/**
 * Low on the dashboard (about 35 degrees below the line of sight), tilted up towards the eye.
 * Its size, place and tilt are in cockpitLayout.json, which the cabin model is built from too
 * (tools/game-models/vr-cockpit), so the picture always sits on the model's display glass.
 */
const PANEL_METERS = layout.display.meters;
const PANEL_POSITION = layout.display.position;
const PANEL_TILT = layout.display.tilt;
/** The comms box ends here (logical px), above the instrument panel's top edge. */
const PANE_TEXT_BOTTOM = 392;
const PANEL_INTERVAL = 0.1;
/** A hull hit scrambles the panel this much (0..1) plus a little per point of damage; it clears at GLITCH_DECAY (1/s). */
const GLITCH_PER_HIT = 0.55;
const GLITCH_PER_DAMAGE = 0.03;
const GLITCH_DECAY = 2.2;
/**
 * A black hole's pull taking the ship apart (`hud.fault`, 1..3; state/TidalDamage.js): the
 * panel never clears below this much scrambling at each stage, and at the first two it tears
 * harder for a moment this many times a second. Debris striking the hull scrambles it as a hit does.
 */
const FAULT_GLITCH = [0, 0.16, 0.6];
const FAULT_BURSTS = [0.3, 0.9, 0];
const FAULT_BURST = 0.5;
const STRIKE_GLITCH = 0.5;
/** While a fault lasts the panel is redrawn this often (s): fast enough to read as a failing display, without a redraw every frame. */
const FAULT_PANEL_INTERVAL = 0.05;
/** What a failed readout shows instead of its figure. */
const RUBBISH = ['ERR', '--', '###', '0x3F', 'NaN', '?%', '1E9', '////'];
const rubbish = () => RUBBISH[Math.floor(Math.random() * RUBBISH.length)];

/** Must match ui/CommsPanel.jsx. */
const TYPE_SPEED = 55;

/**
 * The points for each kill ("+150 Raider", under the running total), as the flat HUD's score
 * feed (ui/GameHud.jsx): each line pops in, holds, then rises away, SCORE_POPUP_SECONDS in
 * all. Here it stands to the right of the reticle at SCORE_FEED_OFFSET (px from the pane's
 * centre), where no other text of this pane ever is, and shows the last few kills only.
 */
const SCORE_POPUP_SECONDS = 3.8;
/** Warnings over the reticle at once: the nearest to it is the first. More would climb into the middle of the view. */
const MAX_WARNINGS = 3;
/** Conquest: where the clock and the count stand on the pane (its baseline), and how many warnings fit under them. */
const CONQUEST_SCORE_Y = 100;
const MAX_CONQUEST_WARNINGS = 2;
/** The colours of a match's event lines (battleRoyaleState.js eventAlerts), as ui/hud.css has them. */
const EVENT_COLORS = Object.freeze({ [EVENT_TONE.FLARE]: '#ffb347', [EVENT_TONE.SUPPLY]: '#d6ff7d', [EVENT_TONE.PROTECTION]: '#8ff0d0', [EVENT_TONE.METEORS]: '#ff8a5c', [EVENT_TONE.RAID]: '#ffae42' });
/**
 * Where the note about spoils just given stands on the pane (the UI's `spoilsNote`): in the
 * middle, under the toast's line - where a pilot reads without looking away, clear of the
 * comrades on the left and of the score's lines and the news on the right - its first line this
 * far under the toast's, its lines this far apart and no wider than this (logical px). (Seven
 * lines of it reach the pane's foot: three spoils at once, the middle one on two lines.)
 */
const SPOILS_NOTE = Object.freeze({ under: 19, pitch: 15, width: 470 });
const MAX_SCORE_POPUPS = 3;
const SCORE_FEED_OFFSET = 54;
const SCORE_ROW_HEIGHT = 22;

const FONT = '"PingFang SC", "Microsoft YaHei", Orbitron, sans-serif';
/** The first line of the story before a match that says what to do (from it on the lines are drawn as the ones that matter). */
const percentText = (value) => `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;

/** Shared with the controller input: whether the comms line is still being typed out. */
export const vrComms = { lineId: null, startedAt: 0, revealed: false, typing: false };

function paneSize() {
    const height = 2 * VIEW_DISTANCE * Math.tan(THREE.MathUtils.degToRad(VIEW_FOV_Y / 2));
    return [height * VIEW_ASPECT, height];
}

/** Clears a head-up pane and sets it up to be drawn in VIEW_LOGICAL pixels. */
function beginLogicalFrame({ ctx, canvas }) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = canvas.width / VIEW_LOGICAL[0];
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
}

function drawShadowedText(ctx, text, x, y, color) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
}

function shipTitle(t, ship) {
    return ship.callsign ?? t(ship.nameKey);
}

/**
 * How a line of the score feed looks `age` seconds after it appeared: [opacity, rise (px),
 * scale]. The flat HUD's `eod-score-pop` animation (ui/hud.css): pops in from just below,
 * settles, holds, then drifts up and fades. While it holds nothing changes, so the pane is
 * not uploaded again.
 */
function scorePop(age) {
    const progress = age / SCORE_POPUP_SECONDS;
    if (progress < 0.05) {
        const arriving = progress / 0.05;
        return [arriving, 8 * (1 - arriving), 0.9 + 0.18 * arriving];
    }
    if (progress < 0.1) return [1, 0, 1.08 - 0.08 * ((progress - 0.05) / 0.05)];
    if (progress < 0.79) return [1, 0, 1];
    const leaving = Math.min(1, (progress - 0.79) / 0.21);
    return [1 - leaving, -14 * leaving, 1];
}

/**
 * The score feed: the running total, and under it a line for each recent kill.
 * @param {{ popups: { points: number, classId: string, at: number }[], total: { value: number, at: number } | null }} feed
 * @param {number} lowest no line may reach below this (the comms box or the hint is there)
 */
function drawScoreFeed(ctx, feed, t, now, lowest) {
    if (feed.popups.length === 0 || !feed.total) return;
    const left = VIEW_LOGICAL[0] / 2 + SCORE_FEED_OFFSET;
    const middle = VIEW_LOGICAL[1] / 2;
    const rows = Math.max(1, Math.min(MAX_SCORE_POPUPS, Math.floor((lowest - middle) / SCORE_ROW_HEIGHT) + 1));
    const line = (age, y, draw) => {
        const [opacity, rise, scale] = scorePop(age);
        ctx.save();
        ctx.translate(left, y + rise);
        ctx.scale(scale, scale);
        ctx.globalAlpha = opacity;
        draw();
        ctx.restore();
    };
    ctx.textAlign = 'left';
    line(now - feed.total.at, middle - SCORE_ROW_HEIGHT, () => {
        ctx.font = `600 10px ${FONT}`;
        drawShadowedText(ctx, `${t('hud.score').toUpperCase()} ${feed.total.value.toLocaleString()}`, 0, 0, 'rgba(215, 238, 255, 0.8)');
    });
    feed.popups.slice(-rows).forEach((popup, index) => line(now - popup.at, middle + index * SCORE_ROW_HEIGHT, () => {
        const points = `+${popup.points}`;
        ctx.font = `800 20px ${FONT}`;
        drawShadowedText(ctx, points, 0, 0, '#ffb648');
        const pointsWidth = ctx.measureText(points).width;
        ctx.font = `600 11px ${FONT}`;
        drawShadowedText(ctx, t(`ship.${popup.classId}`).toUpperCase(), pointsWidth + 7, 0, 'rgba(235, 245, 255, 0.9)');
    }));
}

const TUTORIAL_CARD_WIDTH = 460;
const TUTORIAL_CARD_TOP = 84;
const TUTORIAL_AMBER = '#ffb648';
/** A training match's card that says how to win (config/tutorial.js CARD_TOPIC): its frame and heading, as on the page. */
const STRATEGY_CYAN = '#59d0ff';

/**
 * The first-flight tutorial's card (state/Tutorial.js), as ui/TutorialOverlay.jsx shows it on
 * the page: what the step is about, the control to use, named for the VR controllers, and how
 * to go on. The game stands still behind it. A step just done leaves a green tick for a moment.
 * No pointing in here: an info card goes on with A, and the tutorial is switched off in the
 * pause menu. A flight tip (`tutorial.tip`) is the same card by itself: no count, and no word
 * about switching the tutorial off. So is a card of a training match: its heading and colour
 * say whether it teaches a control or a way to win, and one that waits for a control says
 * where such cards are switched off (the match's menu).
 */
export function drawTutorialCard(ctx, tutorial, t) {
    const centre = VIEW_LOGICAL[0] / 2;
    const params = tutorialParams(t, tutorial);
    const title = cardText(t, tutorial, 'title', params) ?? '';
    ctx.textBaseline = 'alphabetic';
    if (tutorial.state !== TUTORIAL_STATE.ASK) {
        const label = `✓ ${title} · ${t('tutorial.done')}`;
        ctx.font = `700 14px ${FONT}`;
        const width = ctx.measureText(label).width + 28;
        roundRect(ctx, centre - width / 2, 132, width, 28, 4);
        ctx.fillStyle = 'rgba(125, 255, 168, 0.92)';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#04160b';
        ctx.fillText(label, centre, 151);
        return;
    }
    const { platform } = tutorial;
    const left = centre - TUTORIAL_CARD_WIDTH / 2;
    const inner = TUTORIAL_CARD_WIDTH - 36;
    ctx.font = `400 14px ${FONT}`;
    const lines = wrapText(ctx, cardText(t, tutorial, 'text', params) ?? '', inner);
    const keys = cardKeys(t, tutorial).join('  /  ');
    const { tip } = tutorial;
    // (A single card that waits for a control has two lines at its foot, like a step: what it waits for, and how to be rid of such cards.)
    const reads = tip && tutorial.kind === 'info';
    const accent = tutorial.topic === 'strategy' ? STRATEGY_CYAN : TUTORIAL_AMBER;
    // (A tip's picture, under its words: ui/tipFigures.js, as wide as the text.)
    const figure = tip ? TIP_FIGURES[TUTORIAL_TIPS[tutorial.id]?.figure] ?? null : null;
    const figureHeight = figure ? Math.round((inner * FIGURE_SIZE[1]) / FIGURE_SIZE[0]) : 0;
    const height = 64 + lines.length * 20 + (keys ? 30 : 0) + (tutorial.needsTarget ? 20 : 0) + (figure ? figureHeight + 12 : 0) + (reads ? 30 : 42);
    const top = TUTORIAL_CARD_TOP;

    roundRect(ctx, left, top, TUTORIAL_CARD_WIDTH, height, 8);
    ctx.fillStyle = 'rgba(5, 15, 27, 0.93)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    let y = top + 22;
    ctx.font = `600 10px ${FONT}`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'left';
    ctx.fillText(`❚❚ ${cardHeader(t, tutorial)}`, left + 18, y);
    ctx.textAlign = 'right';
    if (!tip) ctx.fillText(`${tutorial.index} / ${tutorial.total}`, left + TUTORIAL_CARD_WIDTH - 18, y);
    y += 28;
    ctx.textAlign = 'left';
    ctx.font = `700 19px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, left + 18, y);
    y += 6;
    ctx.font = `400 14px ${FONT}`;
    ctx.fillStyle = '#e6f3ff';
    for (const line of lines) {
        y += 20;
        ctx.fillText(line, left + 18, y);
    }
    if (keys) {
        y += 30;
        ctx.font = `700 16px ${FONT}`;
        ctx.fillStyle = TUTORIAL_AMBER;
        ctx.fillText(`▶  ${keys}`, left + 18, y);
    }
    if (tutorial.needsTarget) {
        y += 20;
        const locked = tutorial.hasTarget;
        ctx.font = `700 12px ${FONT}`;
        ctx.fillStyle = locked ? '#7dffa8' : TUTORIAL_AMBER;
        ctx.fillText(locked ? t('tutorial.targetLocked') : tutorialText(t, 'tutorial.needTarget', platform), left + 18, y);
    }
    if (figure) {
        drawTipFigure(ctx, figure, t, left + 18, y + 12, inner, FONT);
        ctx.textBaseline = 'alphabetic';
    }
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${FONT}`;
    ctx.fillStyle = 'rgba(215, 238, 255, 0.85)';
    if (reads) {
        ctx.fillText(tutorialText(t, 'tutorial.tipHint', platform), centre, top + height - 14);
        return;
    }
    ctx.fillText(tutorial.kind === 'info' ? tutorialText(t, 'tutorial.nextHint', platform) : t('tutorial.waiting'), centre, top + height - 28);
    ctx.font = `400 10px ${FONT}`;
    ctx.fillStyle = 'rgba(200, 225, 240, 0.55)';
    ctx.fillText(t(tip ? 'tutorial.cardHint.vr' : 'tutorial.skipHint.vr'), centre, top + height - 12);
}

/**
 * Text overlays on the head-up pane (logical pixels). `scoreFeed`: see drawScoreFeed.
 * `feedTime`: the clock the message feed's lines are timed by (`session.feed.time`).
 */
/** Conquest's score row: how far from the middle of the clock a side's count starts, and the gap between two counts (pane pixels). */
const SCORE_CLEAR = 46;
const SCORE_GAP = 16;

/** The sides' colours on the pane, as the page's HUD has them. */
const SIDE_TEXT_COLORS = Object.freeze({ dawn: '#59d0ff', umbra: '#c88bff', pirate: '#ffb648' });

/**
 * Conquest: the clock with the ore each side has mined round it (and what it is mining now: "+2"),
 * under the objective (where a story mission has its boss and escort bars; a match has none) - the page's ConquestScore.
 * The side that would win now is brighter, the pilot's own underlined, the protected one marked; from `CONQUEST.closing`
 * seconds left the clock is amber and blinks.
 */
function drawConquestScore(ctx, match, t, now, centre, y) {
    const { left, protection } = match.conquest;
    const closing = left <= CONQUEST.closing;
    ctx.textAlign = 'center';
    ctx.font = `700 20px ${FONT}`;
    ctx.globalAlpha = closing && Math.floor(now * 2) % 2 === 1 ? 0.6 : 1;
    drawShadowedText(ctx, clockText(left), centre, y, closing ? '#ffb648' : '#ffffff');
    ctx.globalAlpha = 1;
    const sides = conquestStandings(match);
    // One side left of the clock, the others right of it, as on the page: each as wide as what it says, so that a long count pushes on and covers nothing.
    let next = centre + SCORE_CLEAR;
    sides.forEach(({ faction, ore, rate, leading }, index) => {
        // (The side that is behind and protected has the mark of it after its count: what it takes now pays double.)
        const label = `${t(`mp.faction.${faction}`)} ${ore}${rate > 0 ? ` ${oreRateText(rate)}` : ''}${protection?.faction === faction ? ` ${t('mp.protection.mark')}` : ''}`;
        ctx.font = `${leading ? 700 : 600} 12px ${FONT}`;
        const width = ctx.measureText(label).width;
        const from = index === 0 ? centre - SCORE_CLEAR - width : next;
        if (index > 0) next = from + width + SCORE_GAP;
        ctx.textAlign = 'left';
        ctx.globalAlpha = leading ? 1 : 0.8;
        drawShadowedText(ctx, label, from, y - 3, SIDE_TEXT_COLORS[faction]);
        ctx.globalAlpha = 1;
        if (faction === match.you.faction) {
            ctx.fillStyle = SIDE_TEXT_COLORS[faction];
            ctx.fillRect(from, y + 2, width, 1.5);
        }
    });
    ctx.textAlign = 'center';
}

/** How the comeback of a pilot who is down stands, in a line (what the replay and the watch view say under their own). */
function comebackLine(t, you) {
    if (you.out) return t('mp.out.title');
    if (you.respawn?.reentry) return reentryText(t, you.respawn);
    if (you.respawn?.wait > 0) return t('mp.respawn.waiting', { seconds: you.respawn.wait });
    return you.respawn?.stations.length ? t('mp.respawn.choose', { seconds: you.respawn.choose ?? 0 }) : t('mp.respawn.noStation');
}

function drawPaneText(ctx, state, t, now, scoreFeed, feedTime) {
    const [width, height] = VIEW_LOGICAL;
    const centre = width / 2;
    ctx.textBaseline = 'alphabetic';

    // Top: chapter title card, else the objective.
    if (state.titleCard) {
        ctx.textAlign = 'center';
        ctx.font = `700 30px ${FONT}`;
        drawShadowedText(ctx, t(`chapter.${state.titleCard.chapterId}.title`), centre, 92, '#e8f6ff');
        ctx.font = `400 15px ${FONT}`;
        drawShadowedText(ctx, t(`chapter.${state.titleCard.chapterId}.subtitle`), centre, 118, 'rgba(200, 225, 245, 0.9)');
    } else if (state.objective || state.progress) {
        ctx.textAlign = 'center';
        if (state.objective) {
            ctx.font = `600 10px ${FONT}`;
            drawShadowedText(ctx, t('hud.objective').toUpperCase(), centre, 34, 'rgba(160, 215, 255, 0.75)');
            ctx.font = `500 14px ${FONT}`;
            wrapText(ctx, t(state.objective.key, state.objective.params ?? undefined), 360).slice(0, 2).forEach((line, index) => {
                drawShadowedText(ctx, line, centre, 52 + index * 18, '#ffd36b');
            });
        }
        if (state.progress) {
            const y = state.objective ? 86 : 40;
            ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
            ctx.fillRect(centre - 90, y, 180, 5);
            ctx.fillStyle = '#59d0ff';
            ctx.fillRect(centre - 90, y, 180 * Math.max(0, Math.min(1, state.progress.value)), 5);
        }
    }

    // A recording being played back with the player at its helm (GameSession `playback`): said above everything, all the while.
    if (state.playback) {
        ctx.textAlign = 'center';
        ctx.font = `700 10px ${FONT}`;
        drawShadowedText(ctx, `${Math.floor(now * 1.6) % 2 === 0 ? '●' : '○'} ${t('hud.playback')}`, centre, 16, '#ff8a8a');
    }

    // Boss and escort bars, under the objective.
    let barY = 112;
    for (const [ship, tone] of [[state.boss, '#ff4b6e'], [state.escort, '#9dffb0']]) {
        if (!ship) continue;
        ctx.textAlign = 'center';
        ctx.font = `600 11px ${FONT}`;
        drawShadowedText(ctx, shipTitle(t, ship), centre, barY, tone);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fillRect(centre - 110, barY + 5, 220, 4);
        if (ship.hasShield) {
            ctx.fillStyle = '#59d0ff';
            ctx.fillRect(centre - 110, barY + 5, 220 * ship.shield, 2);
        }
        ctx.fillStyle = ship.invulnerable ? '#c04dff' : tone;
        ctx.fillRect(centre - 110, barY + 7, 220 * ship.hull, 2);
        barY += 26;
    }
    if (state.match?.you && isConquest(state.match) && state.match.intro == null) drawConquestScore(ctx, state.match, t, now, centre, CONQUEST_SCORE_Y);

    // Alerts, just above the reticle.
    const hud = state.hud;
    if (hud?.alive) {
        const alerts = [];
        if (hud.outOfBounds) alerts.push('hud.outOfBounds');
        if (hud.cannonLock === 2) alerts.push('hud.cannonLocked');
        else if (hud.cannonLock === 1) alerts.push('hud.cannonTracking');
        if (state.escort && state.escort.hull < 0.3) alerts.push('hud.escortCritical');
        // A black hole's pull is taking the ship apart (state/TidalDamage.js): the worst of it so far.
        if (hud.fault >= 1) alerts.push(TIDE_ALERTS[Math.min(hud.fault, TIDE_ALERTS.length) - 1]);
        if (hud.hull < 0.3) alerts.push('hud.hullCritical');
        else if (hud.shield <= 0.01 && hud.shieldDown <= 0) alerts.push('hud.shieldsDown');
        const lines = alerts.map((key) => t(key));
        // A breach blast has the shield down: how long until it can come back.
        if (hud.shieldDown > 0) lines.unshift(t('hud.shieldsBreached', { seconds: hud.shieldDown }));
        const blink = Math.floor(now * 2.5) % 2 === 0 ? 1 : 0.55;
        ctx.textAlign = 'center';
        ctx.font = `700 12px ${FONT}`;
        ctx.globalAlpha = blink;
        lines.slice(0, 2).forEach((line, index) => drawShadowedText(ctx, line.toUpperCase(), centre, height / 2 - 70 - index * 17, '#ff6b6b'));
        ctx.globalAlpha = 1;
        // Not a warning: the cloak is on (steady, under the warnings' place) - unless it is a nano
        // coating's, which the line under the reticle says with its seconds (below).
        const coated = (watchedPilot(state.match) ?? state.match?.you)?.effects.nanoCoating > 0;
        if (hud.cloaked && !coated) drawShadowedText(ctx, t('hud.cloaked').toUpperCase(), centre, height / 2 - 53, '#59d0ff');
        // Nor is this: the repair wave has the guns' power (the same place: no ship has both).
        if (hud.disarmed) drawShadowedText(ctx, t('hud.disarmed').toUpperCase(), centre, height / 2 - 53, '#7dffa8');
    }

    // Multiplayer: side, planet and jump drive on one line under the alerts' place, and the collapse as an alert.
    // Shot down and watching a comrade fly: their planet, and their drive (or docking) - the line above it says whom.
    const you = state.match?.you;
    let toastY = height / 2 + 74;
    if (you) {
        const watched = watchedPilot(state.match);
        const pilot = watched ?? you;
        const here = state.match.planets.find((planet) => planet.id === pilot.planet);
        const drive = watched?.dock ? t('mp.watch.docking', { name: watched.name, seconds: Math.ceil(watched.dock.left) })
            : `${t('mp.hud.jump')}: ${jumpStatusText(t, pilot.jump, pilot.equipment)}`;
        const place = here ? `${t(`mp.planet.${here.id}`)} · ${planetStateText(t, state.match, here)}${here.changesIn !== null ? ` ${here.changesIn}s` : ''}` : '';
        ctx.textAlign = 'center';
        ctx.font = `600 11px ${FONT}`;
        const line = [watched ? null : t(`mp.faction.${you.faction}`), place, drive].filter(Boolean).join(' · ');
        drawShadowedText(ctx, line, centre, height / 2 + 56, watched?.dock ? '#59d0ff' : '#cfe8ff');
        // Something to do or spend: say so, and where (the flat HUD has buttons for it; here it is in the map menu).
        // The station's dock comes before everything else: it is why the pilot flew here.
        if (you.alive && you.dock?.left != null) {
            drawShadowedText(ctx, `${t('mp.dock.progress', { seconds: Math.ceil(you.dock.left) })} · ${t('mp.vr.undockHint')}`, centre, height / 2 + 40, '#ffb648');
        } else if (you.alive && you.dock?.ready) {
            drawShadowedText(ctx, `${t('mp.dock.prompt', { seconds: you.dock.seconds })} · ${t('mp.vr.dockHint')}`, centre, height / 2 + 40, '#ffb648');
        } else if (you.alive && you.dock?.busy) {
            // In the mouth of a dock another ship is clamped on to: one at a time.
            drawShadowedText(ctx, t('mp.vr.dockBusy', { name: you.dock.busy.name }), centre, height / 2 + 40, '#9fb4c8');
        } else if (you.raidVote) {
            // The pirates are voting on a call for reinforcements: what is asked, and where to answer (the map menu).
            const params = { name: you.raidVote.by, planet: t(`mp.planet.${you.raidVote.planet}`), agreed: you.raidVote.agreed, voters: you.raidVote.voters, seconds: you.raidVote.left };
            drawShadowedText(ctx, `${t(you.raidVote.you ? 'mp.raid.vote.waiting' : 'mp.raid.vote.question', params)}${you.raidVote.you ? '' : ` · ${t('mp.vr.mapHint')}`}`, centre, height / 2 + 40, '#ffae42');
        } else if (you.alive && (you.points > 0 || you.summons > 0 || you.picks > 0)) {
            const gear = you.picks > 0 ? ` · ${t('mp.vr.gear')} ${you.picks}` : '';
            drawShadowedText(ctx, `${t('mp.vr.spend', { points: you.points, summons: you.summons })}${gear} · ${t('mp.vr.mapHint')}`, centre, height / 2 + 40, '#ffb648');
        }
        // What is on and will run out: under the reticle - or, watching a comrade (whose name has that place), under the
        // line about them. (Everything else about the equipment is on the instrument panel, always: drawPanel.)
        const effects = HEAD_UP_EFFECTS.filter((item) => pilot.effects[item] > 0);
        if (effects.length > 0) {
            drawShadowedText(ctx, effects.map((item) => t(`mp.equipment.effect.${item}`, { seconds: pilot.effects[item] })).join(' · '), centre, height / 2 + (watched ? 71 : 26), '#7dffa8');
            if (watched) toastY += 16;
        }
        const warnings = [];
        const warn = (text, color = '#ffb648', blinks = false) => warnings.push({ text, color, blinks });
        // A station of the side's is being taken, wherever the pilot is: first, red and blinking like a lost shield.
        for (const { text } of stationAlarms(t, state.match)) warn(text, '#ff6b6b', true);
        // A pirate battleship coming for a station: the side's own, anywhere, like a station being taken; the one here in the pirates' colour.
        const raids = raidAlerts(t, state.match, you.alive || watched ? pilot.planet : null);
        for (const { text } of raids.filter((line) => line.urgent)) warn(text, '#ff6b6b', true);
        // (Holding the planet's station is no shelter: the collapse is everybody's.)
        if ((you.alive || watched) && here) {
            if (here.status === 'collapsing') warn(t('mp.alert.collapsing', { seconds: here.changesIn ?? 0 }));
            if (here.status === 'swallowed') warn(t('mp.alert.swallowed'));
        }
        if (you.loyalty === 'warned') warn(t('mp.alert.warned'));
        if (!you.alive && !you.respawn) warn(t('mp.hud.dead'));
        // What is happening to the whole system - a solar flare, a supply pod - last: one short line each, in the
        // colours they have on a screen. (No glare is laid over the view in a headset: the line and the radar say it.)
        for (const { text, tone } of raids.filter((line) => !line.urgent)) warn(text, EVENT_COLORS[tone]);
        for (const { text, tone } of eventAlerts(t, state.match, you.alive || watched ? pilot.planet : null)) warn(text, EVENT_COLORS[tone]);
        ctx.font = `700 12px ${FONT}`;
        // (A conquest match has its count over them: one line fewer fits. The line that goes is the last - that a side is
        // protected, which the count marks too.)
        const room = isConquest(state.match) ? MAX_CONQUEST_WARNINGS : MAX_WARNINGS;
        const blink = Math.floor(now * 2.5) % 2 === 0 ? 1 : 0.55;
        warnings.slice(0, room).forEach(({ text, color, blinks }, index) => {
            ctx.globalAlpha = blinks ? blink : 1;
            drawShadowedText(ctx, text, centre, height / 2 - 104 - index * 17, color);
        });
        ctx.globalAlpha = 1;

        // The comrades, always (top left, clear of the objective and the alerts).
        drawTeam(ctx, state.match, t);
        // The match's news - who shot whom down - on the other side, in the upper right.
        // Over it, while anybody speaks aloud: who (and the pilot themself, while they hold the key).
        const voiceHeight = drawVoiceStrip(ctx, state.voice, t, { players: state.match.players, side: you.faction, muted: state.chat.muted, font: FONT });
        drawMessageFeed(ctx, state.feed, t, feedTime, { font: FONT, top: FEED_TOP + voiceHeight });
        // The replay of the pilot's own last flight (the menu is away for it): that it is one and what is left of it,
        // how the comeback stands meanwhile, and A to end it.
        if (!you.alive && state.matchReplay?.playing) {
            const comeback = comebackLine(t, you);
            ctx.textAlign = 'center';
            ctx.font = `700 13px ${FONT}`;
            drawShadowedText(ctx, `● ${t('mp.replay.title')}  ${t('mp.replay.left', { seconds: state.matchReplay.left })}`, centre, height / 2 + 26, '#ff8a8a');
            ctx.font = `600 11px ${FONT}`;
            drawShadowedText(ctx, `${comeback} · ${t('mp.replay.vrHint')}`, centre, height / 2 + 41, '#ffb648');
        } else if (!you.alive && you.watching && state.matchWatchView) {
            const player = state.match.players.find((entry) => entry.id === you.watching);
            const name = player ? `${player.name} · ${t(`ship.${player.classId}`)}` : '';
            const comeback = comebackLine(t, you);
            ctx.textAlign = 'center';
            ctx.font = `700 13px ${FONT}`;
            drawShadowedText(ctx, `${t('mp.watch.label')}  ${name}`, centre, height / 2 + 26, '#59d0ff');
            ctx.font = `600 11px ${FONT}`;
            drawShadowedText(ctx, `${comeback} · ${t('mp.vr.watchMenuHint')}`, centre, height / 2 + 41, '#ffb648');
        }
    }

    if (state.toast) {
        ctx.textAlign = 'center';
        ctx.font = `600 13px ${FONT}`;
        const label = state.toast.checkpointId ? `${t(state.toast.key)} · ${t(`checkpoint.${state.toast.checkpointId}`)}` : t(state.toast.key, state.toast.params ?? undefined);
        drawShadowedText(ctx, label, centre, toastY, '#9dffb0');
    }

    // Spoils just given: which, and what each does - a few lines under the toast's for a few seconds, in nobody's way.
    if (state.spoilsNote) {
        const { under, pitch, width } = SPOILS_NOTE;
        ctx.textAlign = 'center';
        ctx.font = `700 12px ${FONT}`;
        let line = toastY + under;
        drawShadowedText(ctx, t(`mp.spoils.note.${state.spoilsNote.reason}`), centre, line, '#ffae42');
        ctx.font = `600 11px ${FONT}`;
        for (const item of state.spoilsNote.spoils) {
            for (const text of wrapText(ctx, `${t(`mp.equipment.${item}.name`)} · ${t(`mp.equipment.${item}.effect`, SPOILS_TEXT_PARAMS)}`, width).slice(0, 2)) {
                line += pitch;
                drawShadowedText(ctx, text, centre, line, '#ffe6bd');
            }
        }
    }

    // Bottom: the hint, then the comms line in a box.
    let bottom = PANE_TEXT_BOTTOM;
    const comms = state.comms;
    if (comms) {
        const character = CHARACTERS[comms.speakerId] ?? CHARACTERS.vega;
        const text = t(comms.textKey);
        if (vrComms.lineId !== comms.id) {
            vrComms.lineId = comms.id;
            vrComms.startedAt = now;
            vrComms.revealed = false;
        }
        const shown = vrComms.revealed ? text.length : Math.ceil((now - vrComms.startedAt) * TYPE_SPEED);
        vrComms.typing = shown < text.length;
        ctx.font = `400 15px ${FONT}`;
        const lines = wrapText(ctx, text, 470);
        const boxHeight = 44 + lines.length * 20;
        const boxTop = bottom - boxHeight;
        roundRect(ctx, centre - 255, boxTop, 510, boxHeight, 8);
        ctx.fillStyle = 'rgba(4, 14, 26, 0.72)';
        ctx.fill();
        ctx.strokeStyle = character.color;
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.textAlign = 'left';
        ctx.font = `700 12px ${FONT}`;
        ctx.fillStyle = character.color;
        const speaker = t(`speaker.${character.id}`);
        ctx.fillText(speaker, centre - 240, boxTop + 20);
        const speakerWidth = ctx.measureText(speaker).width;
        ctx.font = `400 10px ${FONT}`;
        ctx.fillStyle = 'rgba(190, 215, 235, 0.75)';
        ctx.fillText(t(`speaker.${character.id}.role`), centre - 240 + speakerWidth + 12, boxTop + 20);
        ctx.textAlign = 'right';
        ctx.fillText(t('hud.skip.vr'), centre + 240, boxTop + 20);
        ctx.textAlign = 'left';
        ctx.font = `400 15px ${FONT}`;
        ctx.fillStyle = '#e8f6ff';
        let remaining = shown;
        lines.forEach((line, index) => {
            if (remaining <= 0) return;
            ctx.fillText(line.slice(0, remaining), centre - 240, boxTop + 42 + index * 20);
            remaining -= line.length;
        });
        bottom = boxTop - 10;
    } else {
        vrComms.lineId = null;
        vrComms.typing = false;
    }
    if (state.hint) {
        const vrHint = `${state.hint}.vr`;
        const hintText = t(vrHint) !== vrHint ? t(vrHint) : t(state.hint);
        ctx.textAlign = 'center';
        ctx.font = `500 13px ${FONT}`;
        const lines = wrapText(ctx, hintText, 460).slice(0, 2);
        lines.reverse().forEach((line, index) => {
            drawShadowedText(ctx, line, centre, bottom - index * 18, 'rgba(255, 230, 160, 0.95)');
        });
        bottom -= lines.length * 18;
    }

    // Beside the reticle: the points for the latest kills, kept clear of whatever is below.
    drawScoreFeed(ctx, scoreFeed, t, now, bottom - 8);

    // Over everything else: the tutorial's card, while one is up.
    if (state.tutorial) drawTutorialCard(ctx, { ...state.tutorial, hasTarget: Boolean(state.target) }, t);
}

/** VR: the comrades in a column at the top left of the head-up pane - name, then where or how long until they are back. */
function drawTeam(ctx, match, t) {
    const { you } = match;
    const team = you.team.slice(0, 4);
    if (team.length === 0) return;
    const x = 26;
    let y = 150;
    ctx.textAlign = 'left';
    ctx.font = `600 10px ${FONT}`;
    drawShadowedText(ctx, t('mp.team.title').toUpperCase(), x, y, 'rgba(160, 215, 255, 0.75)');
    for (const mate of team) {
        y += 12;
        const status = mate.alive ? (mate.docking ? t('mp.team.docking') : mate.planet ? t(`mp.planet.${mate.planet}`) : '')
            : you.out || mate.wait === null ? t('mp.team.out')
                : mate.wait > 0 ? t('mp.team.waiting', { seconds: mate.wait }) : t('mp.team.ready');
        const name = mate.name.length > 12 ? `${mate.name.slice(0, 11)}…` : mate.name;
        ctx.font = `700 11px ${FONT}`;
        drawShadowedText(ctx, `${you.watching === mate.id ? '◉ ' : ''}${name}`, x, y + 11, mate.alive ? '#e8f6ff' : 'rgba(200, 215, 230, 0.55)');
        ctx.font = `500 10px ${FONT}`;
        drawShadowedText(ctx, status, x, y + 23, mate.alive ? 'rgba(190, 225, 255, 0.8)' : 'rgba(255, 180, 120, 0.75)');
        if (mate.alive) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
            ctx.fillRect(x, y + 27, 90, 4);
            ctx.fillStyle = '#59d0ff';
            ctx.fillRect(x, y + 27, 90 * mate.shield / 100, 2);
            ctx.fillStyle = '#ff9a5c';
            ctx.fillRect(x, y + 29, 90 * mate.hull / 100, 2);
        }
        y += 24;
    }
}

const RADAR_SIZE = 300;
let radarCanvasCache = null;
function radarCanvas() {
    if (!radarCanvasCache) {
        radarCanvasCache = document.createElement('canvas');
        radarCanvasCache.width = RADAR_SIZE;
        radarCanvasCache.height = RADAR_SIZE;
    }
    return radarCanvasCache;
}

/**
 * Scrambles what is on the panel, as a display does when its signal is knocked: bands of the
 * picture slide sideways, a faint copy of it ghosts beside itself, lines drop out and static
 * streaks across. `strength` 0..1.
 */
function scramblePanel({ ctx, canvas }, strength) {
    const { width, height } = canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let band = 0; band < 3 + strength * 6; band++) {
        const y = Math.random() * height;
        const tall = 6 + Math.random() * 46 * strength;
        ctx.drawImage(canvas, 0, y, width, tall, (Math.random() - 0.5) * 110 * strength, y, width, tall);
    }
    ctx.globalAlpha = 0.3 * strength;
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(canvas, (Math.random() - 0.5) * 36 * strength, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(2, 8, 16, 0.85)';
    for (let line = 0; line < strength * 5; line++) ctx.fillRect(0, Math.random() * height, width, 3 + Math.random() * 12);
    ctx.fillStyle = 'rgba(200, 235, 255, 0.4)';
    for (let streak = 0; streak < strength * 14; streak++) ctx.fillRect(Math.random() * width, Math.random() * height, 20 + Math.random() * 140, 2);
}

/** The room between the panel's left and right columns, for the name of the pilot being watched (px of the panel's texture). */
const WATCH_TAG_WIDTH = 350;

/** "Watching · Vega · Kestrel" centred at (x, y) on the instrument panel, cut to fit between its columns. */
function drawWatchTag(ctx, state, t, x, y) {
    const player = state.match?.players.find((entry) => entry.id === state.hud.watching);
    if (!player) return;
    ctx.textAlign = 'center';
    ctx.font = `700 21px ${FONT}`;
    ctx.fillStyle = '#59d0ff';
    ctx.fillText(wrapText(ctx, `${t('mp.watch.label')} · ${player.name} · ${t(`ship.${player.classId}`)}`, WATCH_TAG_WIDTH)[0], x, y);
    ctx.textAlign = 'left';
}

/**
 * The instrument panel's left column (px of its texture): the four gauges, the ability's box
 * under them, and at the foot two rows for what the pilot carries. The rows may run on to the
 * right past the column: the first as far as the radar's rim, the second - under the radar -
 * as far as the target's column.
 */
const GAUGES_LEFT = 36;
const GAUGES_WIDTH = 290;
const GAUGE_ROWS = [46, 98, 150, 202];
const ABILITY_TOP = 232;
const GEAR_ROWS_TOP = ABILITY_TOP + ABILITY_BLOCK_HEIGHT + 10;
const GEAR_ROW_WIDTHS = [382, 640];

/** (Exported so the panel can be looked at on a plain canvas, without a headset.) */
export function drawPanel(panel, session, state, t, glitch = 0) {
    const { ctx, canvas } = panel;
    const { width, height } = canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const hud = state.hud;
    if (!hud || session.phase !== PHASE.PLAYING) {
        panel.commit();
        return;
    }
    roundRect(ctx, 6, 6, width - 12, height - 12, 26);
    ctx.fillStyle = 'rgba(4, 14, 26, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(89, 208, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // The instruments have failed (the last stage of a black hole's damage): every gauge reads anything, in the red of a fault.
    const failed = hud.fault >= 3;
    const read = (value) => (failed ? Math.random() : value);
    const faultTone = (color) => (failed ? '#ff4b6e' : color);
    if (failed) {
        ctx.strokeStyle = 'rgba(255, 75, 110, 0.8)';
        ctx.stroke();
    }

    // Left: the ship's own gauges.
    ctx.font = `600 22px ${FONT}`;
    ctx.textBaseline = 'alphabetic';
    drawMeter(ctx, GAUGES_LEFT, GAUGE_ROWS[0], GAUGES_WIDTH, t('hud.shields'), read(hud.shield), faultTone('#59d0ff'), failed || hud.shield <= 0.01);
    drawMeter(ctx, GAUGES_LEFT, GAUGE_ROWS[1], GAUGES_WIDTH, t('hud.hull'), read(hud.hull), faultTone('#ff9a5c'), failed || hud.hull < 0.3);
    drawMeter(ctx, GAUGES_LEFT, GAUGE_ROWS[2], GAUGES_WIDTH, t('hud.energy'), read(hud.energy), faultTone('#ffd36b'), failed || hud.beamDepleted);
    drawMeter(ctx, GAUGES_LEFT, GAUGE_ROWS[3], GAUGES_WIDTH, t('hud.boost'), read(hud.boost), faultTone(hud.boosting ? '#ffffff' : '#b28cff'), failed);

    // Watching a comrade fly: whose instruments these are, along the top edge over the radar.
    if (hud.watching) drawWatchTag(ctx, state, t, width / 2, 33);
    // Failed: the fault, blinking, in the same place.
    else if (failed && Math.random() < 0.7) {
        ctx.textAlign = 'center';
        ctx.font = `700 21px ${FONT}`;
        ctx.fillStyle = '#ff4b6e';
        ctx.fillText(wrapText(ctx, t('hud.tideFailed'), WATCH_TAG_WIDTH + 120)[0], width / 2, 33);
        ctx.textAlign = 'left';
    }

    // Middle: radar (drawn on its own canvas first: drawRadar clears the square it draws in).
    const radar = radarCanvas();
    drawRadar(radar.getContext('2d'), session, RADAR_SIZE);
    ctx.drawImage(radar, (width - RADAR_SIZE) / 2, (height - RADAR_SIZE) / 2);

    // Under the gauges: the ship's ability (Y), large - and, in a match, what the pilot carries (or the one they watch).
    drawAbilityBlock(ctx, hud, t, { x: GAUGES_LEFT - 8, y: ABILITY_TOP, width: GAUGES_WIDTH + 16, font: FONT });
    const carrier = state.match?.you ? watchedPilot(state.match) ?? state.match.you : null;
    if (carrier) drawGearRows(ctx, describeLoadout(carrier), t, { x: GAUGES_LEFT - 8, y: GEAR_ROWS_TOP, widths: GEAR_ROW_WIDTHS, font: FONT });

    // Right: speed, torpedoes, power mode, target.
    const right = 700;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(190, 225, 255, 0.85)';
    ctx.font = `600 20px ${FONT}`;
    if (failed) ctx.fillStyle = '#ff4b6e';
    ctx.fillText(`${t('hud.speed')}  ${failed ? rubbish() : hud.speed} m/s`, right, 52);
    ctx.fillText(`${t('hud.throttle')}  ${failed ? rubbish() : percentText(hud.throttle)}`, right, 80);
    ctx.fillText(t('hud.torpedoes'), right, 116);
    for (let index = 0; index < hud.torpedoCapacity; index++) {
        ctx.fillStyle = index < hud.torpedoes ? '#b6ff3d' : 'rgba(182, 255, 61, 0.18)';
        ctx.fillRect(right + 120 + index * 26, 100, 18, 18);
    }
    ctx.fillStyle = 'rgba(190, 225, 255, 0.85)';
    ctx.fillText(`${t('hud.power')}  `, right, 150);
    ctx.fillStyle = '#ffd36b';
    ctx.fillText(t(`hud.power.${hud.powerMode}`), right + ctx.measureText(`${t('hud.power')}  `).width, 150);

    const target = state.target;
    ctx.fillStyle = 'rgba(160, 215, 255, 0.7)';
    ctx.font = `600 16px ${FONT}`;
    ctx.fillText(t('hud.target').toUpperCase(), right, 192);
    if (target) {
        const tone = target.faction === 'umbra' ? '#ff4b6e' : '#59d0ff';
        ctx.font = `700 24px ${FONT}`;
        ctx.fillStyle = tone;
        ctx.fillText(wrapText(ctx, shipTitle(t, target), 290)[0], right, 224);
        ctx.font = `600 18px ${FONT}`;
        ctx.fillStyle = 'rgba(220, 235, 250, 0.9)';
        ctx.fillText(`${target.distance} m`, right, 252);
        if (target.hasShield) drawMeter(ctx, right, 282, 280, t('hud.shields'), target.shield, '#59d0ff');
        ctx.font = `600 18px ${FONT}`;
        drawMeter(ctx, right, target.hasShield ? 330 : 282, 280, t('hud.hull'), target.hull, target.guarded ? '#ffb23a' : target.invulnerable ? '#c04dff' : '#ff4b6e');
        // An emergency shield holds it: shooting will not kill it until that is over.
        if (target.guarded) {
            ctx.font = `700 16px ${FONT}`;
            ctx.fillStyle = '#ffcf7a';
            ctx.fillText(wrapText(ctx, t('hud.targetGuarded'), 290)[0], right, target.hasShield ? 376 : 328);
        }
    } else {
        ctx.font = `600 22px ${FONT}`;
        ctx.fillStyle = 'rgba(200, 215, 230, 0.6)';
        ctx.fillText(t('hud.noTarget'), right, 224);
    }
    if (glitch > 0.02) scramblePanel(panel, glitch);
    panel.commit();
}

const VEIL_FLASH_SECONDS = 1.4;
/** How white the veil goes at most when a planet is swallowed (`world.tide.flash` at 1): less than on a flat screen, which does not fill the eyes. */
const TIDE_FLASH = 0.45;
/** How far the veil closes in, dark red, on a ship about to be lost to the black hole (`dread` at 1): it is all round the eyes, so only a little. */
const TIDE_DREAD = 0.3;

export default function VRHud({ game, seatRef }) {
    const { session, input } = game;
    const gl = useThree((three) => three.gl);
    const markerPane = useMemo(() => createCanvasPanel({ gl, width: MARKER_TEXTURE[0], height: MARKER_TEXTURE[1], meters: paneSize(), renderOrder: 1001 }), [gl]);
    const textPane = useMemo(() => createCanvasPanel({ gl, width: TEXT_TEXTURE[0], height: TEXT_TEXTURE[1], meters: paneSize(), renderOrder: 1001.5, uploadOnlyChanges: true }), [gl]);
    const panel = useMemo(() => createCanvasPanel({ gl, width: PANEL_TEXTURE[0], height: PANEL_TEXTURE[1], meters: PANEL_METERS, renderOrder: 1002 }), [gl]);
    const virtualCamera = useMemo(() => {
        const camera = new THREE.PerspectiveCamera(VIEW_FOV_Y, VIEW_ASPECT, 0.1, 3_000_000);
        camera.matrixAutoUpdate = false;
        return camera;
    }, []);
    const veil = useMemo(() => {
        const material = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(2, 16, 12), material);
        mesh.renderOrder = 1000;
        mesh.frustumCulled = false;
        mesh.visible = false;
        return mesh;
    }, []);
    const state = useRef({ panelTimer: 0, textTimer: 0, flash: 0, time: 0, glitch: 0, scoreFeed: { popups: [], total: null } });

    useEffect(() => () => {
        markerPane.dispose();
        textPane.dispose();
        panel.dispose();
        veil.geometry.dispose();
        veil.material.dispose();
    }, [markerPane, textPane, panel, veil]);

    useEffect(() => session.events.on(SESSION_EVENTS.WARP, ({ stage }) => {
        if (stage === 'arrive') state.current.flash = VEIL_FLASH_SECONDS;
    }), [session]);

    // Each kill's points join the score feed, timed on this HUD's own clock.
    useEffect(() => session.events.on(SESSION_EVENTS.SCORE, ({ points, classId, total }) => {
        const { scoreFeed, time } = state.current;
        scoreFeed.popups = [...scoreFeed.popups, { points, classId, at: time }].slice(-MAX_SCORE_POPUPS);
        scoreFeed.total = { value: total, at: time };
    }), [session]);

    useEffect(() => session.world.events.on(GAME_EVENTS.HIT, (hit) => {
        if (!isHullHitOnPlayer(session.world, hit)) return;
        state.current.glitch = Math.min(1, state.current.glitch + GLITCH_PER_HIT + hit.amount * GLITCH_PER_DAMAGE);
    }), [session]);

    // Debris striking the hull in a black hole's pull knocks the panel too.
    useEffect(() => session.world.events.on(GAME_EVENTS.TIDE_STRIKE, ({ strike }) => {
        state.current.glitch = Math.min(1, state.current.glitch + (strike.stage > 0 ? 1 : STRIKE_GLITCH * (0.5 + strike.strength)));
    }), [session]);

    useFrame((_, delta) => {
        const seat = seatRef.current;
        if (!seat) return;
        const local = state.current;
        local.time += delta;
        const store = useGameStore.getState();
        const t = (key, params) => translate(store.settings.locale, key, params);
        const flying = session.phase === PHASE.PLAYING && !store.refit;
        const { scoreFeed } = local;
        if (scoreFeed.popups.length > 0) scoreFeed.popups = scoreFeed.popups.filter((popup) => local.time - popup.at < SCORE_POPUP_SECONDS);

        // Head-up panes. Hidden when not flying, so nothing needs clearing then - nor while a
        // match's ending plays: it has the view to itself (as on the flat page, ui/GameHud.jsx).
        // So has the story before a match, but for its words: a caption under the line of sight,
        // on the text pane (xr/vrCaption.js), until the pilot skips it (then it is the menu's).
        const story = flying && isStoryShown(store);
        const headUp = flying && !store.matchOutro && store.match?.intro == null;
        markerPane.mesh.visible = headUp;
        textPane.mesh.visible = headUp || story;
        local.textTimer -= delta;
        if (story && local.textTimer <= 0) {
            local.textTimer = 1 / TEXT_RATE;
            beginLogicalFrame(textPane);
            drawStoryCaption(textPane.ctx, storyCaption(store.matchIntro, store.match, t, introWords(store.match).goalFrom), VIEW_LOGICAL[0], FONT);
            textPane.commit();
        }
        if (headUp) {
            virtualCamera.matrixWorld.copy(seat.matrixWorld);
            virtualCamera.matrixWorldInverse.copy(seat.matrixWorld).invert();
            beginLogicalFrame(markerPane);
            drawMarkers(markerPane.ctx, session, virtualCamera, VIEW_LOGICAL[0], VIEW_LOGICAL[1], input.controls);
            markerPane.commit();
            if (local.textTimer <= 0) {
                local.textTimer = 1 / TEXT_RATE;
                beginLogicalFrame(textPane);
                drawPaneText(textPane.ctx, store, t, local.time, scoreFeed, session.feed.time);
                textPane.commit();
            }
        } else if (!story) {
            // Redraw the text as soon as flying resumes.
            local.textTimer = 0;
        }

        // Instrument panel: it rides with the cabin, and is redrawn every frame while scrambled.
        local.panelTimer -= delta;
        // A black hole's pull has the instruments failing: the scrambling never clears, and tears harder now and then.
        const fault = store.hud?.alive ? Math.min(3, store.hud.fault ?? 0) : 0;
        const least = fault > 0 ? FAULT_GLITCH[fault - 1] : 0;
        if (fault > 0 && Math.random() < FAULT_BURSTS[fault - 1] * delta) local.glitch = Math.min(1, local.glitch + FAULT_BURST);
        local.glitch = Math.max(least, local.glitch - GLITCH_DECAY * delta);
        // (Every frame while a hit's scramble fades; at a steady fault, only often enough to look alive.)
        if (local.panelTimer <= 0 || local.glitch > least + 0.02) {
            local.panelTimer = least > 0 ? FAULT_PANEL_INTERVAL : PANEL_INTERVAL;
            drawPanel(panel, session, store, t, local.glitch);
        }
        panel.mesh.visible = flying && Boolean(store.hud?.alive);
        panel.mesh.position.fromArray(PANEL_POSITION).multiplyScalar(CABIN_SCALE).add(playerFeedback.cabinShake);

        // Veil: black for the docking fade, white for a moment after a warp arrival.
        local.flash = Math.max(0, local.flash - delta);
        const fade = session.world.screenFade ?? 0;
        // (And, more gently, for the flash of the planet the player is at being swallowed by the black hole.)
        const white = Math.max((local.flash / VEIL_FLASH_SECONDS) ** 2, session.world.tide.flash * TIDE_FLASH);
        // (And dark red, a little, as a ship the black hole is taking apart nears its end: state/TidalDamage.js `dread`.)
        const dread = session.tidal.dread * TIDE_DREAD;
        if (white > fade && white >= dread) {
            veil.material.color.setRGB(1, 1, 1);
            veil.material.opacity = white;
        } else if (dread > fade) {
            veil.material.color.setRGB(0.3, 0.01, 0);
            veil.material.opacity = dread;
        } else {
            veil.material.color.setRGB(0, 0, 0);
            veil.material.opacity = fade;
        }
        veil.visible = veil.material.opacity > 0.003;
    });

    return (
        <>
            <primitive object={veil} />
            <primitive object={markerPane.mesh} position={[0, 0, -VIEW_DISTANCE]} />
            <primitive object={textPane.mesh} position={[0, 0, -VIEW_DISTANCE]} />
            <primitive object={panel.mesh} position={PANEL_POSITION.map((v) => v * CABIN_SCALE)} rotation={[PANEL_TILT, 0, 0]} scale={CABIN_SCALE} />
        </>
    );
}
