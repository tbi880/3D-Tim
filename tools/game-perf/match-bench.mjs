/**
 * A whole match in Node, timed and fingerprinted:
 *
 *   node tools/game-perf/match-bench.mjs              # 420 simulated seconds, seeds 11 12 13
 *   node tools/game-perf/match-bench.mjs 120 7        # 120 seconds, seed 7
 *   node --cpu-prof tools/game-perf/match-bench.mjs   # the same, with a profile to open in DevTools
 *
 * A host, two guests and computer-flown players in every other seat, on in-memory links
 * (tests/game/support/matchHarness.js), stepped at 60 Hz.
 *
 * Two numbers a line. The time says what the simulation costs. The digest is a hash of every
 * simulated ship's position, attitude, speed, hull and shield, bit for bit, every simulated
 * second: a change that is meant to leave the game as it was - a tidy-up, an optimisation -
 * must leave it as it was. A change to the rules moves it, and so does anything that draws one
 * more random number or rounds one sum another way.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestMatch } from '../../tests/game/support/matchHarness.js';

// (Checkpoints want a localStorage; nothing here reads them back.)
const storage = new Map();
globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
};

const seconds = Number(process.argv[2] ?? 420);
const seeds = process.argv.length > 3 ? process.argv.slice(3).map(Number) : [11, 12, 13];
const STEPS_PER_SECOND = 60;

function run(seed) {
    const match = createTestMatch(['host', 'ann', 'bo'], { start: { seed, settings: { bots: 'fill', events: undefined, pace: 'quick' } } });
    const hash = createHash('sha1');
    const numbers = new Float64Array(8);
    const bytes = new Uint8Array(numbers.buffer);
    const started = performance.now();
    for (let second = 0; second < seconds; second++) {
        match.run(1, 1 / STEPS_PER_SECOND);
        for (const zone of match.server.zones.values()) {
            for (const ship of zone.world.ships) {
                numbers[0] = ship.position.x;
                numbers[1] = ship.position.y;
                numbers[2] = ship.position.z;
                numbers[3] = ship.hull;
                numbers[4] = ship.shield;
                numbers[5] = ship.quaternion.x;
                numbers[6] = ship.quaternion.w;
                numbers[7] = ship.speed;
                hash.update(ship.classId);
                hash.update(bytes);
            }
            hash.update(`#${zone.world.projectiles.length}`);
        }
        // What each device shows of it: the guests' worlds follow the host's.
        for (const device of match.devices) hash.update(`@${device.world.ships.length}:${device.world.player?.position.x.toFixed(2) ?? '-'}`);
    }
    const elapsed = performance.now() - started;
    const steps = seconds * STEPS_PER_SECOND;
    return { seed, ms: Math.round(elapsed), msPerStep: (elapsed / steps).toFixed(4), digest: hash.digest('hex').slice(0, 16) };
}

if (seeds.length === 1) {
    const { seed, ms, msPerStep, digest } = run(seeds[0]);
    console.log(`seed ${String(seed).padEnd(4)} ${String(ms).padStart(6)} ms  ${msPerStep} ms/step  digest ${digest}`);
} else {
    // One match to a process: ships are numbered as they are built, the numbers count on from
    // one match to the next, and a pilot's choice of target leans on them - so a second match
    // in the same process is not the match it would have been in a process of its own.
    const self = fileURLToPath(import.meta.url);
    for (const seed of seeds) execFileSync(process.execPath, [...process.execArgv, self, String(seconds), String(seed)], { stdio: 'inherit' });
}
