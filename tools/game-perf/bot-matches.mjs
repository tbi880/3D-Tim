/**
 * Whole matches flown by the computer alone, with what each side did counted - for judging a
 * change to how the computer-flown players think (modes/battleRoyale/bots.js, strategy.js):
 *
 *   node tools/game-perf/bot-matches.mjs                          # 16 conquest matches, seeds 1..16
 *   node tools/game-perf/bot-matches.mjs battleRoyale 32 101      # 32 evacuations, seeds 101..132
 *   node tools/game-perf/bot-matches.mjs conquest 64 1 --old ../before --new dawn
 *
 * Every seat is a bot's (the one a person would have too), on a bare server stepped at 30 Hz
 * at the standard pace, with the system's events on. One match to a process, a few at a time
 * (a match's course leans on how many ships the process has built: match-bench.mjs).
 *
 * `--old <folder>` is the project as it was before the change (`git archive <commit> src tests
 * package.json | tar -x -C <folder>`, with `node_modules` and `public` linked in): the sides
 * not named by `--new` (dawn, umbra, pirate; or `none`) then think by that tree's numbers -
 * BATTLE_ROYALE.bots and .strategy, conquest's in conquest - while flying this tree's code.
 * That is only "the old players" as far as this tree's code does what the old one did when
 * given the old numbers: check it first with `--new none`, which must then play every match
 * exactly as the old tree itself does (run this file's copy in that tree and compare the
 * lines). One side new against the others old says whether the change makes a side better;
 * all new says what a match looks like now.
 *
 * TUNE='{"bots":{...},"strategy":{...}}' changes entries of the new sides' numbers for a trial
 * (merged in depth; null removes an entry).
 *
 * The table, a match's mean by side: wins (a count); captures, of which `unminded` (nothing
 * much hostile there when it was taken) and `fromOthers` (another side held it); `lost`
 * stations; `alarms` (another side clamped on to a station of the side's) and how many of
 * those it `kept`; `held` station-seconds; `ore` in conquest; pilots' `deaths` and `kills` of
 * other sides' pilots; `out`: matches in which the side was out of an evacuation, and when.
 * Sides are not built alike, and a side's wins move by several in 64 matches from chance
 * alone: compare the same seeds, and distrust small differences.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SIDES = ['dawn', 'umbra', 'pirate'];
const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), '../..');
const args = process.argv.slice(2);
const option = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? null : args.splice(at, 2)[1];
};
const oldRoot = option('--old');
const fresh = option('--new') ?? 'all';
const single = option('--seed');
const [modeId = 'conquest', countText = '16', firstText = '1'] = args;
const oldSides = !oldRoot || fresh === 'all' ? [] : SIDES.filter((side) => fresh === 'none' || !fresh.split(',').includes(side));

/** `into` with the entries of `from` over it, in depth; a null removes one. */
function merge(into, from) {
    const out = { ...into };
    for (const [key, value] of Object.entries(from)) {
        if (value === null) delete out[key];
        else out[key] = value && typeof value === 'object' && !Array.isArray(value) && into?.[key] && typeof into[key] === 'object' ? merge(into[key], value) : value;
    }
    return out;
}

/** The strength of a ship for this file's counts, written out so that every tree is counted alike. */
const CLASSES = { harrier: 0.75, dart: 0.15, penumbra: 0.1, warden: 0.3, corvette: 0.15, raider: 0.08, drone: 0.04, lancer: 0.1 };
const strengthOf = (ship) => (ship.isPlayer ? 1 : ship.parent ? 0 : CLASSES[ship.classId] ?? 0.15);

async function playOne(seed) {
    // (Checkpoints want a localStorage; nothing here reads them back.)
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    const from = (file) => import(pathToFileURL(path.join(root, file)).href);
    const { matchStart } = await from('tests/game/support/matchHarness.js');
    const { normalizeMatchInfo } = await from('src/game/net/match/matchInfo.js');
    const { gameModeOf } = await from('src/game/modes/index.js');
    const { MatchServer } = await from('src/game/net/server/MatchServer.js');

    let time = 0;
    const info = normalizeMatchInfo(matchStart(['ann'], { seed, mode: modeId, settings: { bots: 'fill', events: undefined, pace: 'standard' } }));
    const mode = gameModeOf(info).createRules(info);
    const server = new MatchServer({ info, mode, now: () => time });
    // The one seat a person would have is flown by the computer too.
    server.pilots.get('ann').bot = true;
    server.start();

    if (process.env.TUNE) {
        const tune = JSON.parse(process.env.TUNE);
        const strategy = merge(mode.strategyTuning, tune.strategy ?? {});
        for (const side of SIDES) if (!oldSides.includes(side)) mode.councilOf(side).override = strategy;
        for (const bot of mode.bots) if (!oldSides.includes(bot.contestant.faction)) bot.tuning = merge(bot.tuning, tune.bots ?? {});
    }
    if (oldSides.length > 0) {
        const before = (file) => import(pathToFileURL(path.resolve(oldRoot, file)).href);
        const { BATTLE_ROYALE } = await before('src/game/config/battleRoyale.js');
        const { CONQUEST } = await before('src/game/config/conquest.js');
        const strategy = modeId === 'conquest' ? CONQUEST.strategy : BATTLE_ROYALE.strategy;
        for (const side of oldSides) mode.councilOf(side).override = strategy;
        for (const bot of mode.bots) if (oldSides.includes(bot.contestant.faction)) bot.tuning = BATTLE_ROYALE.bots;
    }

    const stats = Object.fromEntries(SIDES.map((side) => [side, {
        captures: 0, unminded: 0, fromOthers: 0, lost: 0, alarms: 0, kept: 0, held: 0, deaths: 0, kills: 0, outAt: null,
    }]));
    const hostileAt = (place, faction) => place.zone.world.ships
        .filter((ship) => ship.alive && ship.faction !== 'neutral' && !ship.invulnerable && ship.faction !== faction)
        .reduce((sum, ship) => sum + strengthOf(ship), 0);
    const capture = mode.capture.bind(mode);
    mode.capture = (place, faction) => {
        stats[faction].captures += 1;
        if (hostileAt(place, faction) < 0.5) stats[faction].unminded += 1;
        if (place.owner) {
            stats[faction].fromOthers += 1;
            stats[place.owner].lost += 1;
        }
        return capture(place, faction);
    };
    const alarms = new Map();
    const requestDock = mode.requestDock.bind(mode);
    mode.requestDock = (contestant) => {
        const before = contestant.dock;
        requestDock(contestant);
        const place = !before && contestant.dock ? contestant.dock.place : null;
        if (place?.owner && !alarms.has(place)) {
            alarms.set(place, place.owner);
            stats[place.owner].alarms += 1;
        }
    };
    const destroyed = mode.onShipDestroyed.bind(mode);
    mode.onShipDestroyed = (zone, ship, killer, weapon) => {
        const victim = ship.isPlayer ? mode.contestants.get(ship.pilotId) : null;
        if (victim) {
            stats[victim.faction].deaths += 1;
            const scorer = killer?.isPlayer ? mode.contestants.get(killer.pilotId) : null;
            if (scorer && scorer.faction !== victim.faction) stats[scorer.faction].kills += 1;
        }
        return destroyed(zone, ship, killer, weapon);
    };

    const dt = 1 / 30;
    const started = performance.now();
    let steps = 0;
    while (!mode.result && time < 3600) {
        time += dt;
        server.update(dt);
        steps += 1;
        if (steps % 30 !== 0) continue;
        for (const place of mode.places.values()) if (place.owner) stats[place.owner].held += 1;
        for (const [place, owner] of alarms) {
            if (mode.occupantOf(place)) continue;
            if (place.owner === owner) stats[owner].kept += 1;
            alarms.delete(place);
        }
        for (const side of mode.outSides) stats[side].outAt ??= Math.round(time);
    }
    console.log(JSON.stringify({
        seed, winner: mode.result?.winner ?? null, seconds: Math.round(time), msPerStep: (performance.now() - started) / steps, ore: mode.ore?.() ?? null, stats,
    }));
}

async function playMany() {
    const first = Number(firstText);
    const seeds = Array.from({ length: Number(countText) }, (_, index) => first + index);
    const forward = [modeId, '1', '1', ...(oldRoot ? ['--old', oldRoot] : []), '--new', fresh];
    const runOne = (seed) => new Promise((resolve) => {
        execFile(process.execPath, [self, ...forward, '--seed', String(seed)], { maxBuffer: 1 << 24 }, (error, stdout, stderr) => {
            if (error) console.error(`seed ${seed}: ${stderr.split('\n').slice(0, 6).join('\n')}`);
            resolve(error ? null : JSON.parse(stdout.trim().split('\n').pop()));
        });
    });
    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(8, os.cpus().length - 2)) }, async () => {
        while (next < seeds.length) {
            const result = await runOne(seeds[next++]);
            if (result) results.push(result);
        }
    }));
    if (results.length === 0) return;

    const mean = (list) => (list.length > 0 ? list.reduce((sum, value) => sum + value, 0) / list.length : 0);
    const table = {};
    for (const side of SIDES) {
        const row = { wins: results.filter((result) => result.winner === side).length };
        for (const key of Object.keys(results[0].stats[side])) {
            if (key !== 'outAt') row[key] = Number(mean(results.map((result) => result.stats[side][key])).toFixed(2));
        }
        if (results[0].ore) row.ore = Number(mean(results.map((result) => result.ore[side])).toFixed(1));
        const outs = results.map((result) => result.stats[side].outAt).filter((value) => value !== null);
        row.out = outs.length;
        row.outAt = outs.length > 0 ? Math.round(mean(outs)) : null;
        table[side] = row;
    }
    const thinking = oldSides.length === 0 ? 'every side as this tree has it' : `as this tree has it: ${SIDES.filter((side) => !oldSides.includes(side)).join(', ') || 'nobody'}; as ${oldRoot} had it: ${oldSides.join(', ')}`;
    console.log(`${modeId}, seeds ${first}..${first + seeds.length - 1} (${results.length} matches) - ${thinking}`);
    console.log(`nobody won ${results.filter((result) => result.winner === null).length}; a match ${Math.round(mean(results.map((result) => result.seconds)))} s, ${mean(results.map((result) => result.msPerStep)).toFixed(3)} ms a step`);
    console.table(table);
}

if (single !== null) await playOne(Number(single));
else await playMany();
