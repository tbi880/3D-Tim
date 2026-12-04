# Measuring the game in emulated VR

What the game draws in a headset, counted on this Mac: draw calls and triangles per object,
and frame time at a headset's resolution. No headset needed, and none of it tells you the
frame rate a headset will reach, or even what is slow there (in a Pico it was the HUD's sRGB
canvas textures, which cost nothing on this Mac). For that, open the game in the headset with
`?vrtest` in the address: the VR pause menu then shows the last flight's frame rate and has
two tests that measure, in the headset, what each part of the picture costs
(`src/game/xr/vrBenchmark.js`).

With the dev server running (`npm run dev`), from this folder:

```
./vr.sh                     # own Chrome window -> new game -> emulated stereo VR, 1920x1920 per eye, 4x MSAA
node cdp.mjs drawcalls.js   # per object: draw calls and triangles a frame (both eyes), most calls first
node cdp.mjs frametime.js   # milliseconds a frame, three runs (the window runs without vsync)
node cdp.mjs -e "return __eod.session.phase" --shot /tmp/view.jpg    # any expression in the page; --shot saves a screenshot
```

How it works: `launch.sh` starts Chrome with a throwaway profile and the DevTools protocol on
port 9333; `cdp.mjs` evaluates a script in the game's tab over that protocol (Node's own
WebSocket, nothing to install). `setup.js` installs Meta's WebXR emulator (`iwer`, already a
dependency of `@react-three/xr`) and exposes the renderer as `window.__r3`; `entervr.js`
starts the VR session. The page's `window.__eod` (the running game, dev builds only) does the
rest: `__eod.session.world.spawnShip('raider', { position, facing })` for a fight, and so on.

Reading the numbers:

- `drawcalls.js` wraps `renderer.renderBufferDirect`, so its counts are exact, and they are
  the same on any GPU. Rows with a fraction of a call a frame are the distant bodies'
  pictures being retaken (`scene/effects/Impostor.js`).
- Frame time on an Apple GPU says how costs compare, not what a headset will do: a
  headset's GPU is several times slower and spends its time differently. Runs differ by a
  millisecond or two, so compare within one page load (hide an object, measure, show it
  again) and distrust small differences.
- A window that is not in front pauses the game (`blur`); `vr.sh` resumes it, and so should
  anything that waits a while before measuring.

## The simulation alone

```
node tools/game-perf/match-bench.mjs        # from the project's folder: three whole matches, timed and fingerprinted
```

No browser: a host, two guests and computer-flown players, stepped at 60 Hz in Node
(`match-bench.mjs` says how). Each line ends in a digest of everything simulated, bit for
bit - run it before and after a change that is meant to leave the game as it was, and the
digests must be the same. With `node --cpu-prof` in front it leaves a profile that Chrome's
DevTools opens (Performance, Load profile).

## Whole matches of computer-flown players

```
node tools/game-perf/bot-matches.mjs conquest 64        # from the project's folder: 64 matches, a table of what each side did
```

For judging a change to how the computer-flown players think: every seat a bot's, on a bare
server, with wins, stations taken and lost, alarms answered, deaths and kills counted by side.
With `--old <folder>` (the project as it was before the change) and `--new dawn`, one side
thinks the new way and the others the old - which is what says whether a change makes a side
better, since the sides are not built alike. `bot-matches.mjs` says how, and what to distrust.

