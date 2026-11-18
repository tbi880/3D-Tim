import { MIC } from '../../state/MatchVoice.js';

/**
 * The device's microphone and loudspeaker for talking in a match (net/match/voice.js): the
 * one place that touches the browser's media. It does what state/MatchVoice.js decides.
 *
 * The sound travels on the links the devices already have (transport/PeerLink.js: each has
 * a line for it from the start, with nothing on it). Speaking puts the microphone's track on
 * the links to the devices that are to hear (`setTargets`) and takes it off again; a link
 * that is not a target carries nothing of this player, so a side's channel is not there to
 * be overheard. Listening is a player for each other device's line, silent until that
 * device's player is one this one is to hear (`setAudible`).
 *
 * The microphone is asked for the first time the player wants to speak (`prepare`: the
 * browser's own question) and given back when the match ends (`release`). Echo cancelling,
 * noise suppression and automatic gain are the browser's, and on. Nothing is recorded.
 */

/** What the microphone is asked to be. */
const MICROPHONE = Object.freeze({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });

/** Plays one other device's line: an <audio> element fed by that line's track. */
function createElementPlayer(track) {
    const element = new Audio();
    element.autoplay = true;
    element.muted = true;
    element.srcObject = new MediaStream([track]);
    return {
        track,
        setOn(on) {
            element.muted = !on;
            // (A browser may hold a silent element back until it is told to play.)
            if (on) element.play?.().catch(() => {});
        },
        close() {
            element.pause?.();
            element.srcObject = null;
        },
    };
}

export class VoiceRadio {
    /**
     * @param {object} params
     * @param {() => Iterable<[string, object]>} params.links the links to the other players' devices, by player id
     *        (LanMultiplayer's): each with `setMicrophone(track | null)` and `remoteVoice`
     * @param {object} [params.mediaDevices] the browser's `navigator.mediaDevices`, replaceable in tests
     * @param {(track: object) => { track: object, setOn(on: boolean): void, close(): void }} [params.createPlayer]
     */
    constructor({ links, mediaDevices = globalThis.navigator?.mediaDevices, createPlayer = createElementPlayer }) {
        this.links = links;
        this.mediaDevices = mediaDevices;
        this.createPlayer = createPlayer;
        this.stream = null;
        this.track = null;
        /** Ids of the players whose devices the microphone goes to, or null while this player is silent. */
        this.targets = null;
        /** Ids of the players this device plays. */
        this.audible = new Set();
        /** What each link was last given to send (a track or null). */
        this.sent = new WeakMap();
        /** playerId -> player of that device's line. */
        this.players = new Map();
        this.preparing = null;
    }

    /**
     * Makes the microphone ready: the browser asks the player the first time. Resolves to how
     * it stands (MIC.LIVE, MIC.DENIED or MIC.UNAVAILABLE); never rejects.
     */
    prepare() {
        if (this.track?.readyState === 'live') return Promise.resolve(MIC.LIVE);
        if (!this.mediaDevices?.getUserMedia) return Promise.resolve(MIC.UNAVAILABLE);
        this.preparing ??= this.mediaDevices.getUserMedia(MICROPHONE).then((stream) => {
            const [track] = stream.getAudioTracks();
            if (!track) return MIC.UNAVAILABLE;
            this.stream = stream;
            this.track = track;
            // Closed until the player speaks: nothing leaves the device meanwhile, on any link.
            track.enabled = false;
            return MIC.LIVE;
        }, (error) => (error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? MIC.DENIED : MIC.UNAVAILABLE))
            .finally(() => { this.preparing = null; });
        return this.preparing;
    }

    /** The players whose devices hear this one from now on; null or none: nobody, the microphone is closed. */
    setTargets(playerIds) {
        this.targets = playerIds && playerIds.length > 0 ? new Set(playerIds) : null;
        this.sync();
    }

    /** The players this device plays from now on; everybody else's line is silent. */
    setAudible(playerIds) {
        this.audible = new Set(playerIds);
        this.sync();
    }

    /** Brings every link in line with the two lists (called again from time to time: links come and go). */
    sync() {
        const { track } = this;
        if (track) track.enabled = this.targets !== null;
        const linked = new Set();
        for (const [playerId, link] of this.links()) {
            linked.add(playerId);
            const sending = track && this.targets?.has(playerId) ? track : null;
            if ((this.sent.get(link) ?? null) !== sending) {
                this.sent.set(link, sending);
                link.setMicrophone?.(sending);
            }
            const remote = link.remoteVoice ?? null;
            let player = this.players.get(playerId);
            if (player && player.track !== remote) {
                player.close();
                this.players.delete(playerId);
                player = null;
            }
            if (!player && remote) {
                player = this.createPlayer(remote);
                this.players.set(playerId, player);
            }
            player?.setOn(this.audible.has(playerId));
        }
        for (const [playerId, player] of this.players) {
            if (linked.has(playerId)) continue;
            player.close();
            this.players.delete(playerId);
        }
    }

    /** The match is over: the microphone goes back to the browser, and nobody is played. */
    release() {
        this.targets = null;
        this.audible = new Set();
        for (const [, link] of this.links()) {
            if (this.sent.get(link)) link.setMicrophone?.(null);
            this.sent.delete(link);
        }
        for (const player of this.players.values()) player.close();
        this.players.clear();
        for (const track of this.stream?.getTracks() ?? []) track.stop();
        this.stream = null;
        this.track = null;
    }
}
