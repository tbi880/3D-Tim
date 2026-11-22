import { areHostile } from '../core/systems/damage.js';
import { PursuitWatch } from './PursuitWatch.js';

/** The chapter the first-flight tutorial is taught in (story/chapters/prologue.js). */
const TUTORIAL_CHAPTER = 'prologue';

/**
 * The flight tips (config/tutorial.js TUTORIAL_TIPS): watches the pilot fly the story and, the
 * first time they are seen to need one, has the tutorial put its card up (state/Tutorial.js
 * `showTip`). A tip shown is remembered in the `tipsSeen` setting and not shown again.
 *
 * Only in the story: a match cannot be stopped for a card. And a tip waits for the first-flight
 * tutorial: while that is still being taught (it is on, and the story is in its chapter) a pilot
 * who cannot get an enemy in front of the guns is still learning to steer.
 */
export class FlightTips {
    /** @param {import('./GameSession.js').GameSession} session */
    constructor(session) {
        this.session = session;
        this.pursuit = new PursuitWatch();
    }

    hasSeen(tipId) {
        return (this.session.settings.tipsSeen ?? []).includes(tipId);
    }

    /** True while no tip may come up: the helm is not the pilot's, or the tutorial has the floor. */
    get held() {
        const { session } = this;
        if (session.playback || session.world.controlsLocked || session.tutorial.busy) return true;
        return session.tutorial.enabled && session.director.scene.chapterId === TUTORIAL_CHAPTER;
    }

    /** Forgets what was being watched (a new game, a reload). */
    reset() {
        this.pursuit.reset();
    }

    /**
     * Once a frame while the story is being flown, after the world has moved.
     * @param {number} dt seconds since the last frame
     * @param {object} controls the held controls (input/InputController.js getControls)
     */
    update(dt, controls) {
        if (this.hasSeen('pursuit')) return;
        if (this.held) {
            this.pursuit.reset();
            return;
        }
        if (this.pursuit.update(this.session.world, controls, dt)) this.show('pursuit');
    }

    /** A hit landed somewhere in the world (GAME_EVENTS.HIT): the pilot's own, on an enemy, ends a chase. */
    noteHit({ target, source }) {
        if (!source || source !== this.session.world.player || target.isProjectile) return;
        if (areHostile(source, target)) this.pursuit.reset();
    }

    show(tipId) {
        const { session } = this;
        if (!session.tutorial.showTip(tipId)) return;
        this.reset();
        // Remembered from the moment it is on screen: closing the page on it does not bring it back.
        session.updateSettings({ tipsSeen: [...(session.settings.tipsSeen ?? []), tipId] });
    }
}
