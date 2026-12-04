# Echoes of Dawn

A story-driven space combat game set after the site's *Project Dawn* scene, flown from the
cockpit or from a chase camera. Route: `/echoes_of_dawn` (page component:
`src/urls/EchoesOfDawn.jsx`).

You fly the escort ship **Kestrel**, the one ship that picked up the distress signal sent
from Captain Tim's flagship. The story runs as one continuous campaign with fifteen save points:

| Chapter | Sector | What happens |
| --- | --- | --- |
| Prologue · The Signal | The Collapse (black hole) | Helm and weapons check, scavenger drones, Tim's log buoy and the flight log in its black box: the fall of Helion, flown from a lost pilot's seat |
| 1 · Interdiction | The Veil belt (asteroids) | Pulled out of warp; destroy the Umbra warden; first live contact with Tim |
| 2 · The Graveyard | The Graveyard (wrecked picket line) | Scan transponders, survive an ambush, keep the frigate Harrier alive while her reactor restarts |
| 3 · The Forge | The Forge (Umbra shipyard) | Cut the captured Osprey out of the slipway, blow the reactors, get clear |
| 4 · Hold the Line | Cinder (lava planet) | Defend the Dawnbreaker while the Dawn core recharges |
| 5 · Eclipse | Cinder | Tim's fleet arrives; break the dreadnought's shield and paint it for the Dawn cannon |
| 6 · Lantern | Lantern Station (the Barrens) | Go ahead of the fleet, dock along the station's guide lights and refit; undock with Lantern's five Darts to stall the Umbra vanguard and a Penumbra carrier (no shield generators out here) until Tim's fleet warps in, then finish the carrier together |
| 7 · The Muster | The Muster (the Barrens) | Fleet melee: three Penumbra carriers with cruiser and corvette waves against the Dawnbreaker, six frigates and three darts (lost ones are replaced when a Muster checkpoint is reloaded) |
| Epilogue · Home | Earth | The fleet jumps home |

Ships come in tiers, and distances are metres: fighters are 13–30 m, the corvette 130 m,
frigates 280 m, the warden 520 m, the Dawnbreaker 1.4 km, the Forge 3 km, the Eclipse and
its older Penumbra-class sisters 3.4 km, and Lantern Station's ring 4.7 km. Fights with the
big ones happen along their hulls, not at a point.

There is also a multiplayer mode - one "Multiplayer" entry on the title menu, then LAN
(devices on one Wi-Fi) or global (players anywhere, by quick match or room code) - played in
one of two ways (`config/gameModes.js`; the player's choice is the `multiplayerMode` setting,
made on the multiplayer menu, in a lobby or on the training page - `ui/multiplayer/ModeChoice.jsx`,
in a headset a row of the same menus). **The evacuation** (its id in the code and on the wire is
still `battleRoyale`): a battle royale across a collapsing star system, where sides take
planets by docking at their stations - described in `net/README.md` (the machinery) and
`modes/battleRoyale/` (the rules, starting at `BattleRoyaleMode.js`; tuning in
`config/battleRoyale.js`). **Conquest** (`modes/conquest/`, tuning in `config/conquest.js`):
the same system, sides and stations, but the sun holds - no planet falls in, nobody is ever
out. A station that is held mines ore for its side (`CONQUEST.ore`: 1 unit every 10 seconds
for every station), and after fifteen minutes the side that has mined the most has won (level:
the side that holds more stations at that moment; still level: a draw). `ConquestMode` is the
evacuation's rules on a clock that never swallows anything (`ConquestClock`), with its own
comeback (a short wait, and a jump back in at the planet the side started at when it holds no
station), strategy weights and events; every device presents it with the evacuation's
presenter told which mode it is (`presenter.conquest`), which shows the ore each side has
mined (`ConquestScore` in `ui/multiplayer/MatchHud.jsx`) in place of the collapse. It has a
story of its own before the match (`modes/conquest/conquestShow.js`, staged by
`ConquestIntroStage.js`: the fleet arrives with its reserves gone, the stations to mine, the
rivals who want them too) and after it (`conquestEnding.js`, staged by `ConquestEndingStage.js`:
the fleets that ran dry lie dead in space; the winners' line falls in, takes aim, and finishes
them volley by volley, the flagships last, under every gun at once). Twice a match
(`CONQUEST.protection`: once between minutes 5 and 7, once between 12 and 14) the side that is
behind is protected for a minute - of the Federation and the Umbra the one holding fewer
planets, nobody when they are level, never the pirates - and taking a station pays its pilots
double (`modes/conquest/protection.js`: the host's timetable; `conquest.protection` of the
match state; a line in every HUD's alerts and a mark in the count). Tests:
`tests/game/conquest.test.js`. Their keys: G star map,
E dock / let go, I equipment, U refit, B reinforcements, K the death replay. In a headset the star map is a picture
on the menu panel (`xr/vrStarMap.js`), and a pilot who is shot down chooses where to come back
on the same picture: the stations they may (or for now may not) come back to are marked on it,
and the planet of the row the stick is on - a station, or a comrade to watch - is framed.

A pilot who is shot down can watch the last ten seconds of the flight again (the death
replay: a button under the choice of stations, key K, a row of the headset's menu). Their own
device kept them - what the host said, as it came (`net/match/FlightTape.js`) - and plays them
back through the code that showed them the first time (`ClientMatch.beginReplay`; `net/README.md`,
"The death replay"), seen from outside the ship with the one that destroys it in the picture
(`scene/PlayerCamera.jsx`, `world.spectatingFoe`) and named on the target panel. The match does
not stop for it: the wait to come back and the clock to choose a station run on, and the bar
that says a replay is on (`ui/multiplayer/MatchHud.jsx` `ReplayBar`) says how they stand.

Every kill in a match is news on every device (the message feed, `net/README.md`): "who, with
what, whom" in the sides' colours, a few lines at a time for a few seconds each - under the
target at the top right of the page, a narrow column in the upper right of the headset's
head-up pane - with the player's own kills and their own end standing out. A computer-flown
ship is named by its class and side. Short of room, a line with a pilot in it stays up before
one about garrisons shooting each other (`state/MessageFeed.js` `shownLines`).

Players talk to each other in writing on the same feed (`net/README.md`, "What players say to
each other"): to their own side or to everybody in the system, typed (Enter on a keyboard, the
chat button on a phone) or picked from eight ready phrases (all there is in the headset: the
star map's comms row). The host decides who hears a line; a player can mute another on their
own device. And aloud, by holding a key - Z for the side, X for everybody, a button on a phone,
the left stick's click in the headset: the sound goes straight from device to device, the host
only says who may be heard, and a pilot who is down is not.

A ship that jumps to a planet - or enters the system - drops out of warp where nobody could
have known beforehand (`modes/battleRoyale/arrival.js`, `BATTLE_ROYALE.jump.arrival`), so
nobody can lie in wait for it: the host picks a spot in a wide field round the station as the
ship arrives - out of the reach of every ship that would fire on it, clear of hulls and rocks,
with a straight run to the dock, the ship's nose to it - and every device is shown the ship
there, as it is shown any ship. Ships of one side that arrive within seconds of each other (a
side entering the system, a squad of reinforcements, comrades who jump together) come out
together. A pilot who comes back after being shot down still leaves by the door of their
station's departure hangar.

A docked ship is held nose to the station's door, so one the station lets go of - the station
taken, or the pilot letting go - faces the tower. The pilot's own device then turns it about,
nose out along the lane it came in by (`core/systems/autoHelm.js`, called from the presenter's
`helm`, tuned by `BATTLE_ROYALE.station.noseOut`). It does so by holding the ship's stick, so
the ship turns exactly as fast as that ship turns and the host hears nothing but a stick; the
throttle and the guns stay the pilot's, and so is the helm the moment they steer - an arrow or
roll key, the touch stick, a controller's stick, or the mouse being moved (`controls.steer` in
`input/InputController.js`; a mouse merely resting off centre does not count). Until they do,
the nose is kept on the lane. A ship that leaves by a jump is not turned.

A planet's fall into the black hole is a show too, and every device plays the same moment of
it (`modes/battleRoyale/planetFall.js`): the match state carries the host's collapse clock and
each planet's two times on it, a device keeps that clock running between states (`FallClock`),
and everything seen is a function of it (`fallMoment`) - so whoever comes to the planet late,
or opens the map late, sees what is left of the fall. On the star map (page and headset:
`ui/systemChart.js` `paintPlanetFall`) the planet shakes, is drawn out towards the sun and
streams away while a red ring closes on it; a flash as it goes; then its husk. At the planet
itself (`world.singularity`, `world.tide`): the hole grows where the sun was; the planet in the
sky is drawn out by the tide into an egg with its point to the hole (`scene/effects/Impostor.js`
`tear`) and breaks up as it goes (`scene/effects/planetBreakup.js`, made by hand from the
planet's own model - no file holds it): cracks open across it and glow, then its crust comes
apart in pieces over a molten core, the side the hole is on first, and the pieces are drawn
away down the stream; its air, cloud and dust - and then its rock - leave it in one stream
across the sky to the hole
(`scene/TidalPlume.jsx`, its course from where the planet and the hole really stand:
`scene/effects/tidalPlume.js`), and the dust round the ship runs the same way
(`scene/SpaceDust.jsx`); hulls shudder and stretch
towards the hole (`scene/ShipsLayer.jsx` `applyTide`; not a pilot's whose gravity shield is on),
fires break out on the station and the big ships, and the cockpit shakes (in a headset only the
cabin does). All of that is picture only while the planet is falling in. Once it is swallowed
the host really drags the station and the computer-flown ships towards the hole, and the
station breaks up (`BattleRoyaleMode.dragStation` / `dragFleets`); pilots' ships are never moved.

The pirates are few, with no fleet and nobody to call, and have three things for it
(`BATTLE_ROYALE.pirates`, in both modes). A pilot **dealt** into them starts with one of every
piece the stores offer in that mode (`BattleRoyaleMode.issueKit`; the contestant's `kitted`,
`you.kitted` in the match state) and without the choice everybody else makes before the match:
what they chose in the lobby is never asked for (`BattleRoyalePresenter.sanitizeState`) - the
lobby, the training page, the stores and the headset's menus say so, and the host tells them as
the ships enter the system (`BR_EVENT.KIT`). And whoever flies as a pirate - a traitor too,
from the moment they are branded - has a jump drive that charges in 45 seconds, not 60, and
takes a station nobody holds in 5 seconds and one another side holds in 10, not 10 and 15
(`jumpCooldownOf` / `dockTimesOf` in `modes/battleRoyale/allegiance.js`; the host's
`jumpCooldownOf(faction)` and `dockSeconds(place, faction)`). The other sides' times are
unchanged, the computer-flown pirates have all of it too, and a training match's cards quote
the pilot's own side's numbers. Tests: `tests/game/pirates.test.js`.

Once in a match something happens to the whole system (`modes/battleRoyale/events.js`,
`BATTLE_ROYALE.events`): the host draws one event - a flare, a pod or a meteor shower, by chance - for a moment
of chance between the third and the ninth minute on the collapse clock (`count`, `at`; a
match that is over sooner has none), and every device is told what is coming (the match
state's `events`) and of each turn of it. A **solar flare**:
eight seconds' warning, then for fifteen every shield in the system recharges at a quarter of
its rate and nothing sees further than 1500 m - no lock beyond it, the fleets' gunners and the
computer-flown players pick nothing beyond it, a HUD shows no hostile contact beyond it (`World`
`flare`; `isInSensorRange` in `core/systems/targeting.js`). On a screen the edges of the picture
glow and the radar snows over; in a headset only the line over the reticle and the radar say it.
A **supply pod**: announced 25 seconds ahead - which planet, and what is in it - it drops out of
warp at the planet whose distance in jumps differs least between the sides still flying, high
over the far end of the station's approach lane, and waits 75 seconds; the first pilot within
150 m of it has the piece of equipment in it and 300 points (`BattleRoyaleMode.updateDrop`).
It is marked on every HUD at that planet (the waypoint goes to it before the dock), drawn by
`scene/SupplyPodLayer.jsx` from `world.supplyPod`, and shown on the star map. Computer-flown
players go for it too (`bots.js`).
A **meteor shower** (`core/systems/meteors.js`, `METEORS` in `config/gameConfig.js`): 900 rocks
of 4 to 44 m radius cross the sky by one planet's station - a planet where a person is flying,
if there is one - all the same way, each on a straight line at 380 to 520 m/s, in a loose
stream 2200 m in radius (a little thicker down its middle) that crosses the lane to the
station's dock and has the whole of the station's ring under it. The alarm
names the planet twenty seconds before the first rocks are there, and they are in the sky from
that moment, seven kilometres up the stream: seen coming, and marked (the HUD's waypoint stands
where they come from). 44 seconds later the last is through. A rock breaks on whatever it
meets: a fighter - a pilot's or a computer's - takes it on its shield and then its hull (22
points and 3.4 for every metre of the rock's radius, 160 at most; a pilot shot down by one is
"broken by a meteor" in the feed, nobody's kill), a great hull - a ship of the line, a
mothership, a station - on its shield only, which lights where the rock struck; the station
breaks every rock that reaches it, so there is shelter behind it. Nothing of a rock is sent
but that it broke: every device builds the same rocks from the shower's seed
(`MeteorShower`; a welcome's `meteors`, `WORLD_EVENT.METEORS` and `METEOR`), the host alone
works out what they hit (`updateMeteors` - what never moves is worked out once, ahead), and
`scene/MeteorShowerLayer.jsx` draws them in two draw calls. Shots pass through them, and the
computer-flown players do not yet get out of their way.
A room whose settings say `events: 'none'` has none of the three (the tests' matches do, unless
a test asks for them). Conquest has two events in a match, of the three (`CONQUEST.events`).

The stargate everybody is fighting towards is a real thing at the last planet: a ring
2.4 km across (`build_stargate` in `tools/game-models/build_models.py`, ship class
`stargate`) hanging over that planet's station, with a field across its opening drawn by a
shader (`scene/models/GatePortal.jsx`, driven by `world.gateField`): a faint film while
the match is fought, charging through the last stand in the colour of whoever holds the
station. When the match is decided every device cuts to it for the ending, in two acts
(`BATTLE_ROYALE.outro`). At the gate (`modes/battleRoyale/gateCeremony.js`) the winners fly
through and everybody else watches it close. Then the black hole takes the system
(`modes/battleRoyale/systemFall.js`, drawn by `scene/Singularity.jsx` from
`world.singularity`): the fleets of every side that lost - players' ships and computer-flown
ones - are dragged in and lost one after another, the station breaks up, and the dark fills the
sky. A ship the hole takes there ends as any ship shot down does (`scene/effects/breakup.js`):
a big one's hull burns and starts to tumble, still falling in, and goes in its blast - only
sooner than in a battle (`ship.breakupSeconds`), so that it is seen before the dark; a small
one is one blast. No hull is pulled out of shape for it: Tim tried that and did not want it
(the story before the match loses its straggler the same way).
The winners see it from
outside, everybody else from their cockpit until their own ship goes. Only then the result. In a
headset nothing is put over the show - no panel, no head-up text (`xr/menuPlacement.js`) - and
the result comes up in front once it is over.

Every planet's station is guarded by computer-flown ships (`BATTLE_ROYALE.garrisons`): the
Federation's frigates and darts wait inside the ring, and so do the Umbra's corvettes and
fighters - but an Umbra garrison also brings a mothership, a Penumbra (`BATTLE_ROYALE.carrier`,
`modes/battleRoyale/carriers.js`), far too big for the ring. It holds station outside it with
its two gun batteries, out of reach of the dock, and launches drones (or torpedo bombers, when
a Federation frigate is about) while an enemy is near it or the dock, until its hangar is empty.

## Architecture

The game is split into layers that only depend downwards. The simulation knows nothing
about React or WebGL, which is what makes the headless test (below) possible.

```
config/   Tuning tables: ships, weapons, sectors, characters, difficulty. No logic.
core/     The simulation. World + Ship/Projectile data, and systems/ that move them
          (player flight, AI pilots, weapons, damage, projectiles, collisions, targeting).
story/    The campaign script (campaign.js, one module per chapter in chapters/) written
          with beat factories (beats.js) and played by StoryDirector / BeatRunner.
state/    GameSession (owns world + story + comms, implements the "stage" the story talks
          to, publishes HUD snapshots), checkpoint saves, and the zustand store for the UI.
input/    Keyboard / mouse / touch -> held controls + one-shot actions.
audio/    Web Audio synthesised sound effects + the site's music tracks.
scene/    React Three Fiber components. Pure observers: each frame they copy world state
          into three.js objects. Model loading lives in scene/models/.
ui/       DOM HUD, comms panel, menus, touch controls, and the 2D marker / radar drawing.
i18n/     English and Chinese text. All player-facing strings are keys in en.js / zh.js.
net/      Multiplayer machinery: the match server, the client every device runs, packets,
          WebRTC links and the LAN lobby (net/README.md). Reuses core/ as it is.
modes/    Multiplayer game modes: rules for the server, a presenter for each device.
xr/       The same game in a VR headset.
```

Data flow per frame: `scene/GameLoop` → `GameSession.update(dt, controls)` →
`World.update` (simulation) → `StoryDirector.update` (story) → throttled `ui.set(...)`
into the zustand store → React HUD. 3D layers read `session.world` directly in `useFrame`
and react to `world.events` (explosions, hits...).

### Models and assets

* Planets, the black hole and Captain Tim's ship reuse the site's existing GLB files
  (`ship-upgrade-transformed.glb` is the Dawnbreaker).
* Every other ship, the station and the cockpit cabin are GLB files in `public/assets/game/`,
  and they all share six tiling textures in `public/assets/game/textures/` (plating
  albedo / normal / occlusion-roughness-metalness / window lights, rock albedo / normal).
  About 1.8 MB in total. **For production the whole `game/` folder must be uploaded to the
  asset bucket**, next to the site's other models. A ship whose files are missing is drawn
  as a plain block, and asteroids fall back to plain rock, so the game still runs.
* The game GLBs are generated, not hand-made (`tools/game-models`, needs `pip install bpy
  numpy pillow`, or run with `blender -b -P`):
  * `npm run game:models` runs `build_models.py`, which describes each ship as hull
    sections plus parts; `shipforge.py` turns that into a mesh - smooth hulls with
    face-weighted normals, chamfered edges, scattered machinery, box-projected UVs,
    ambient occlusion and faction colours baked into vertex colours - and deletes every
    face that can never be seen (the buried halves of intersecting parts, typically a
    quarter of the mesh). It also writes `scene/models/modelManifest.json` (size, engine
    positions, mount points, triangle count). Between the two, every model is "dressed"
    (`ShipBuilder.dress`, per model in the `DRESS` table): a great hull is cut into armour
    plates that lie at three heights, with real seams between them; lit windows run in decks
    along its sides; it carries navigation lights (red to port, green to starboard); and the
    wear a hull shows as a whole - every plate its own shade, dirt in drifts, soot round the
    engines - goes into the vertex colours. Dressing never changes what a model measures
    (plating only goes inwards from the skin the builder drew, and size, centre, engines and
    mounts are taken as the builder left them), so hit boxes, the solid hulls ships fly
    round and mounts need no retuning after it; and it draws nothing from the builder's
    random numbers, so a builder left alone makes the same ship however the dressing changes.
  * `npm run game:textures` runs `make_textures.py`, which draws the shared textures: armour
    plates made of smaller panels, a little pillowed between their seams; equipment set
    into some (vents, hatches, pipe trenches, ports); and wear from one set of masks, so the
    maps agree - dirt in the seams and trailing from them, paint chipped to bright metal
    along plate edges, scratches, roughness that drifts in clouds. The shade map is dark
    (worn plating has dirt in it and room above for bare metal), so whatever draws it
    multiplies by `HULL_SHADE_GAIN` (`scene/models/shipMaterials.js`), which keeps a hull on
    the whole as light as its faction's paint says; the script prints the two means that
    file's constants must match.
  * `npm run game:optimize` (run by `game:models` too) writes a `*-transformed.glb` next to
    every generated file - the same gltf-transform steps as `npx gltfjsx --transform`, plus
    Draco - and the manifest points at those. Material names, UVs and vertex colours are
    kept, because the game's own materials need them (`tools/game-models/optimize.mjs`;
    run `npm install` in `tools/game-models` once).
* The player ships (`public/assets/game/player/`) are models from the web. Their engine
  flames were added in Blender (four looping clips, one per thrust level, played by
  `GltfModel` from the ship's thrust), every triangle that cannot be seen from outside the
  ship was removed, the flames became one skinned mesh (one draw call) and the files were
  optimised as above: `tools/game-models/player-ships/README.md`.
* A generated model is **one mesh with two materials**, named `hull` and `glow`. The game
  replaces both with its own (`scene/models/shipMaterials.js`), so every ship of every
  faction draws with the same two shader programs and the same textures: two draw calls
  per ship. Vertex colour RGB is the paint, alpha marks where lit windows show.
* Models are shown with `scene/models/GltfModel.jsx`, not the site's `AnyModel`: `AnyModel`
  marks every material transparent, which makes overlapping hulls flicker in a battle.
* **Lantern Station** (`public/assets/game/station/`) is a model from the web with its
  asteroids and circling ships deleted, its hidden insides culled and undock / dock guide
  lights added in Blender: `tools/game-models/station/README.md`. The lights are one mesh
  whose blinking is computed in a shader from its vertex colours
  (`scene/models/guideLightMaterial.js`): pulses run outwards along the departure lane and
  inwards along the arrival lane.
* **The cockpit** is one cabin for every first-person view, on a screen and in a headset
  (`scene/Cockpit.jsx`, `scene/CockpitCabin.jsx`): modelled and baked in Blender, three draw
  calls and no light, its ambient light following the ship (`scene/cabinLighting.js`):
  `tools/game-models/vr-cockpit/README.md`. Phones fly in the chase view only, so outside VR
  they never fetch it.
* Music reuses `music/bgm2|5|6.mp3`; sound effects are synthesised.

### Rendering notes

* The canvas uses a **logarithmic depth buffer** (`glOptions` on `CanvasProvider`): the
  scene spans a 3 m cockpit and a planet 400 km away, which an ordinary depth buffer cannot
  resolve without z-fighting. Custom shaders must include three.js's `logdepthbuf` chunks
  (see `effects/ParticleSystem.js`).
* Ships are tested for hits against one or more boxes (`halfExtents` / `hitBoxes` in
  `config/shipClasses.js`), not a sphere, so you can fly between a dreadnought's hulls.
* What no ship can fly through is the great hulls **as their models show them**: convex pieces
  traced from each model (`config/hullShapes.js`, generated by `tools/game-models/hulls`; read
  by `core/HullShape.js`, asked through `Ship.solidDistance` / `solidSweep`). Every ship that
  flies - a pilot's, a fighter, a frigate under way - is held out of them after each step
  (`core/systems/collisions.js`: a pilot's ship bounces off and is scraped, a computer-flown
  one slides along), the client that flies its own ship ahead of the host does the same
  (`net/match/ShipPredictor.js`), pilots look ahead and steer over, under or round a hull in
  their way (`aiPilot.js` `avoidHulls`), and the chase camera never looks out from inside
  one (`scene/hullClearance.js`). The hit boxes are still what shots hit.
* **Lighting**: one sun per sector, very little flat ambient light, and an environment map
  rendered from the sector's own sky (nebula colours plus the sun) for reflections and
  fill - see `SectorEnvironment` in `SectorBackdrop.jsx`. A studio HDRI would make the
  fleet look like a product photo.
* **Planets** have true sizes and distances (`radiusKm`, `distanceKm` in
  `config/sectors.js`). Each frame they are drawn on the line from the camera to their real
  position, 400 km out and shrunk by the same ratio, which looks identical to the real
  thing but keeps the numbers inside what a GPU can represent. What is drawn there is not
  the model but a picture of it on one flat sheet (`effects/Impostor.js`): the model is
  drawn into a texture from the viewer's eye, a few times a second if it animates
  (`pictureRate`) and otherwise only when the ship has travelled far enough to see it from
  a new angle. From one spot a far-away thing looks the same whichever way you turn, so the
  picture is exact, and a body costs one draw call and two triangles a frame instead of its
  whole model (the black hole and the spiral star were 838 k triangles and 26 draw calls,
  twice over in a headset). The black hole, redrawn 30 times a second, also has a lighter
  copy of the site's model (`tools/game-models/backdrop/simplify.mjs`). In a headset the
  pictures are taken between frames rather than during one, as a precaution: a headset's
  multisampled buffer does not take kindly to render-target switches in mid-frame.
* **The nebula** is layered noise, baked once into a cube map (`nebulaCloudsFor` in
  `SectorBackdrop.jsx`): evaluated per pixel it was the most expensive shader in the game.
* **In a headset** the HUD's canvases were the expensive thing: in a Pico the game ran at
  16 to 20 frames a second, and at 32 to 35 with the HUD's textures not uploaded. The cause
  was the textures' format. A browser copies a canvas into a plain RGBA texture on the GPU,
  quickly, and into an sRGB texture (what three.js makes of a canvas holding sRGB colours)
  the slow way; the same picture uploaded every frame into a plain texture left the Pico at
  its full 90. So the panels are plain textures whose colours the shader decodes
  (`xr/canvasPanel.js`), uploaded from their frame callbacks. `xr/vrUploadTest.js` holds
  the measurements of the other ways tried (CPU canvases, raw pixels, several small
  canvases, parts of a large one).
* **Resolution in a headset** is whatever its browser recommends (1504 x 1504 an eye in a
  Pico). A smaller buffer (`framebufferScaleFactor`) ran with both eyes black there, and
  WebXR viewport scaling is ignored there (`xr/DynamicResolution.js`, a `?vrtest` switch).
  `tools/game-perf` counts draw calls and triangles per object without a headset.
* **When VR goes wrong** there is no console to read in a headset. An error in a frame would
  stop three.js asking for the next one, leaving the headset black, so the frame callback is
  guarded (`xr/frameGuard.js`): the frame is lost, the session goes on. Each session's report
  (frames drawn, eye size, the first error) appears under the page's "Enter VR" button when
  it ends (`xr/vrPerformance.js`, `vrReport` in the game store). The desktop emulator is laxer
  than a real browser: it does not object to one session's spaces being used in another.
* **What a frame costs in a headset** can only be measured in the headset: three guesses
  made from desktop measurements were wrong before the Pico's own numbers found the cause.
  Opening the page with `?vrtest` in its address (`/echoes_of_dawn?vrtest`) shows the tools:
  the VR pause menu gains the last flight's frame rate, resolution, draw calls and triangles
  and two tests (`xr/vrBenchmark.js`: the frame rate with each part of the picture taken
  away; `xr/vrUploadTest.js`: ways of getting a drawn picture into a texture), and the page
  lists the last session's figures and the tests' results under its "Enter VR" button.
  Without `?vrtest` a player sees only a session that failed, in red, with "reload and try
  again".
* **Explosions** (`ExplosionsLayer.jsx`, `scene/effects/`) are built from pooled, instanced
  parts: fire-and-smoke puffs (`FireballSystem`), sparks (`ParticleSystem`), wreckage
  (`DebrisSystem`, shapes in `wreckageShapes.js`: torn plating, hull sections, frame and
  machinery, textured and painted like the ship they came from; small pieces fly far,
  large ones barely drift), flashes, shock rings and two point lights that are always
  mounted. A destroyed capital ship or station does not vanish, and its model is never
  swapped for something else. Its end has three parts (`effects/breakup.js` holds every
  rule and number, `HULL_END`): for the first half and more of `EFFECTS.breakupSeconds`
  (`hugeBreakupSeconds` for the largest) the powerless hull stays whole - on fire, turning
  over out of control, its lights failing, small explosions on it; then heavier explosions
  break it, a great piece at a time; then the great explosion at its heart, with its wave,
  throws every piece out to tumble away, full size, smouldering, until it fades. The pieces
  are solid (`effects/hullFracture.js`: the model cut into cells, each closed by a break
  face that shows decks, bulkheads and fire - `models/wreckMaterials.js`), set together
  they are the model exactly, and they are made ahead of time, a little each frame
  (`models/BrokenHull.jsx`, `WreckReadier`). `ShipsLayer` draws the hull, `ExplosionsLayer`
  its fires and explosions; they agree through `wreckPlans`.
* **Shields** (`effects/ShieldShell.js`) are invisible until hit, then glow around the
  point of impact only; the pilot's own is also seen from inside it, from the cockpit.
  **Exhaust** for every ship but the player's is a shader-drawn plume, one mesh per ship
  (`effects/ExhaustPlume.js`); a model with an empty `engines` list (the Dawnbreaker) has none.
* **Beams and bolts** (`effects/EnergyRibbons.js`) are drawn as light, not as solids: quads
  that face the eye, shaded with a white-hot core, a soft halo and energy running along them,
  one draw call for all beams and their flares and one for all bolts. A shot stopped by a
  shield melts into it and breaks into shards (`effects/ShieldImpacts.js`); one that reaches
  bare hull sparks.
* **Being hit** (`effects/playerFeedback.js`): a sustained beam from anything larger than a
  fighter keeps the camera trembling; with the shield down, hits shower sparks inside the
  cockpit (`CockpitSparks.jsx`) and scramble the instruments for a moment. In VR the view
  never shakes: the cabin shudders round the pilot instead, its lights stutter and the
  instrument display tears (`scene/cabinLighting.js`, `xr/VRHud.jsx`).
* Ships arriving by warp are invulnerable and untargetable until they land
  (`ship.arriving`); `ShipsLayer` draws the streak, `ExplosionsLayer` the flash and ring.

## Common changes

**Tune the game** – edit `config/gameConfig.js`, `config/shipClasses.js`, `config/weapons.js`. Allied ships only chip at Umbra ships (`ALLIES.damageVsShips`, 30%) but hit station parts the story needs destroyed at full strength, so the kills are the player's.

**Add a ship** – add an entry to `SHIP_CLASSES` and its name to both i18n files, then give
it a model: either write a builder in `tools/game-models/build_models.py`, register it in
`MODELS` and run `npm run game:models`, or use an existing file (next point).

**Add or rebalance a player ship** – the hangar lists `PLAYER_SHIPS` (`config/playerShips.js`);
each is an ordinary class in `config/shipClasses.js` with two extra fields: `handling`
(multipliers for turn rate, acceleration, afterburner duration and afterburner speed) and
`weaponDamage`. Names and descriptions are `ship.<id>` and `playerShip.<id>.*` in the i18n
files. The hangar is one page (`ui/Hangar.jsx`) for the title screen and for the multiplayer
lobby, which opens it before or inside a room (`ui/multiplayer/LanLobby.jsx`); in a headset it is
a ship sheet on the menu panel (`xr/VRShipSheet.js`, `VRMenu.buildShipPage`). Besides the rating
bars it shows the ship in numbers, worked out from the class by `shipSpecs` (`config/playerShips.js`),
so they follow a rebalanced class by themselves (its rating bars are still set by hand). `weaponRange` stretches beam reach and torpedo flight time. Each has its own model in `MODEL_OVERRIDES` (`scene/models/ShipModel.jsx`); those
marked `exhaust` carry their own animated flames, a model that lists `engines` instead gets
the simple `EnginePlumes` from `ShipsLayer.jsx`. Only the ship picked in the hangar is
downloaded.

**Swap in a downloaded model** (Sketchfab etc.) – put the GLB in `public/assets/game/` and
add an entry to `MODEL_OVERRIDES` in `scene/models/ShipModel.jsx` with its `file`, the
`scale` that turns its units into metres, the `rotation` that points its nose to −Z, and
its `engines`. Nothing else changes; the hit boxes stay in `shipClasses.js`. A great hull
(kind capital, station or object) also gets its shape traced: add it to `HULLS` in
`tools/game-models/hulls/build_hulls.mjs` with the same placement and run it.

**Add a sector** – add an entry to `config/sectors.js`. Planets are placed by direction,
real radius and real distance; the comment at the top of the file gives the formula for how
big that looks.

**Gun batteries** – a module class whose weapon has a `lockTime` (see `eclipseCannon`) must
track its target that long before firing and loses the lock outside its `range`. While one
is on the player the HUD shows a warning (`world.playerCannonLock`). The Eclipse's are
mounted in `spawnEclipse` (`story/chapters/eclipse.js`) and die to a single torpedo.

**Scoring** – `config/scoring.js`. `KILL_POINTS` is what each Umbra class is worth when the
player destroys it (allies' kills score nothing); every scoring kill shows a "+points" line
under the reticle for three seconds (`ScoreFeed` in `ui/GameHud.jsx`). At the end
`computeFinalScore` adds a mission bonus and a bonus per second under par, takes 1,000 per
ship lost and multiplies by difficulty; the ending screen shows the breakdown, a rank (S–C)
and the best score per difficulty (kept in localStorage). The simulation prints the final
score of its run, which is how the rank thresholds were set.

**Refits** – `refit(points)` (story/beats.js) opens the "Ship maintenance and refit" window
(`ui/RefitPanel.jsx`) and waits for the player: each point raises one of the ship's hangar
ratings by a level, up to 10. What a level is worth is `UPGRADE_PER_LEVEL` in
`config/refit.js`; `core/refit.js` builds the upgraded class the player's ship flies with
(`world.playerUpgrades`, saved with checkpoints). Lantern Station hands out three points while
the ship is docked; hull and shields are refilled as it undocks.

**Big battles** – `BATTLE` in `config/gameConfig.js` caps the ships in a sector and the Umbra
fighters in the air; the Barrens chapters only send reinforcements (carrier launches, cruiser
waves) while both are under their limits (`underBattleBudget` in `story/chapters/common.js`), and
each carrier battle has a fixed number of hangar flights (`ctx.vars.carrierFlights`).

**Docking** – `glide({ to, facing, seconds, release })` in `story/beats.js` takes the helm and
flies the player's ship along a straight line (Lantern's dock and undock sequences).

**Tune difficulty** – `DIFFICULTY` in `config/gameConfig.js`. Each level scales damage taken
by the player and by allies, Umbra toughness, fire rate and beam damage, allied damage and
the player's shield recharge. `npm run game:simulate -- --difficulty=admiral` flies the
campaign at a given level; add `--ship=swift` (or `shrike`, `bulwark`, `peregrine`) to fly another ship.
A multiplayer match has its own, `BATTLE_ROYALE.difficulty` in `config/battleRoyale.js` (a
`versus` difficulty): the computer-flown ships of both sides fight at one story level
(`NPC_LEVEL`, Admiral) - as tough, as quick to fire and as painful to a player's ship as Umbra
are there, whichever side they fly for. Between one player and another the beams and torpedoes
do a quarter of their damage (`playerDamage`), so that duels last and the abilities - true
damage, never scaled - matter. The two fleets are built differently, so a few classes carry a
share of their own (`classes`: the Federation's frigate does far less to a player's ship than
its beams would, the Umbra's cruiser soaks up more), and both fleets go for players first
(`pilotsFirst`); `tests/game/fleetBalance.test.js` fights the garrisons out headless and fails
if either side comes out much the stronger.

**Change the story** – edit the chapter's module in `story/chapters/` (`story/campaign.js` puts
the chapters in order; what several chapters share is in `chapters/common.js` and
`chapters/fleet.js`). Each reads top to bottom:

```js
say('tim', 'hold.tim.fighters', { wait: false }),          // comms line (text in i18n)
spawn('drone', { count: 4, group: 'wave', at: around(TAG.DAWNBREAKER, 2000) }),
waitForGroup('wave'),
checkpoint('my-checkpoint'),                               // save point
```

**Abilities** – every player ship but the Bulwark has one active ability, on a button of its
own (Q, the fifth touch button, Y on a VR controller): the Kestrel's breach torpedo, the
Swift's overdrive dash, the Shrike's focus lance, the Peregrine's repair wave (shield and hull
back for every ship of its side within 3 km, its own guns silent while it lasts). A cloak is
there too (`cloak`), but no ship is built with it now. A class names its
ability with `ability: '<id>'`; every number is in `config/abilities.js` (the three cooldown
lengths, durations, what the effect keeps out) and, for the two that fire something, in
`config/weapons.js` (`breachTorpedo`, `focusLance`). The rules are `core/systems/abilities.js`;
what an effect does is read where it matters through `ship.effect(kind)` (flight, weapons,
damage, targeting). Names and descriptions are `ability.<id>.name`, `.short` (the touch
button) and `.text` (the hangar card, the tutorial). In a match the host runs them like any
pilot action; a ship's cloak and a shield held down by a breach blast travel as ship flags,
the pilot's own cooldown in their part of the snapshot, starts / ends / blasts / the repair
wave's pulses as a world event (`GAME_EVENTS.ABILITY`) for effects and sound. Bots press the
button too (`BATTLE_ROYALE.bots.ability`). To add one: a new `kind` in `config/abilities.js`,
its rule where the effect bites, its texts, and its look in `scene/ExplosionsLayer.jsx` (the
repair wave has a layer of its own, `scene/RepairWavesLayer.jsx`) and sound in
`audio/SoundEngine.js`.

What an ability is doing is always on show, with no window to open: at the top of the desktop's
ship status panel (lower left; in a window under 760 px tall, on the guns' panel lower right), on
the touch button, and in a box under the gauges of the headset's instrument panel
(`xr/vrLoadout.js`). In a match the same places list what the pilot carries from the
quartermaster's stores (`describeLoadout` in `modes/battleRoyale/battleRoyaleState.js`): a chip
a piece - lit with its seconds while it is on, counting down while memory metal waits to mend,
struck out once it is used up (the host counts what is gone: `Inventory.spent`, `you.spent`).
A phone keeps its row in the match strip.

The Bulwark has a passive one instead (`passive: 'reactorBlast'`, `PASSIVES` in the same
file): when it is destroyed, every ship within 1 km loses a share of its full shield and hull
as true damage - computer-flown fighters all of it, pilots' ships 70%, capital ships, turrets
and modules half - friend and foe alike (`hitsAllies`). It is worked out in `destroyShip`
(`core/systems/damage.js`) wherever the ship is simulated, so in a match by the host; other
devices are told (`destroyShip(..., { shown: true })`) and get the blast as the same world
event. What it kills on the other side is its pilot's kill; what it catches on its own side
was hit by nobody, so it cannot make a traitor of a dead pilot. The HUD and the hangar card
name it; there is no button.

Rules for checkpoints: enemies are never saved, so place checkpoints at lulls; ships that
must survive a reload need `persistent: true` and a tag; anything non-serialisable
(background sequences, progress bars, objective counters) is declared again right after
the checkpoint. Add a `checkpoint.<id>` label to both i18n files.

**Add a language** – copy `i18n/en.js`, register it in `i18n/index.js`.

**First-flight tutorial** – the prologue stops at `tutorial('steer', 'throttle', ...)` beats
(`story/beats.js`). Each step is a card that freezes the world and the story until the pilot
really uses the control it names (or presses Next on an explanation); the input that answers
it goes on to the ship. Steps are data in `config/tutorial.js` (which platforms have them,
what completes them, which HUD element is lit up), their words are `tutorial.<step>.title`,
`.text` and `.keys` in the i18n files with `.touch` and `.vr` twins, and the state machine is
`state/Tutorial.js` (drawn by `ui/TutorialOverlay.jsx`, and by `xr/VRHud.jsx` in a headset).
It is the `tutorial` setting: on for a new pilot, switched off by the last step or by Skip,
and back on from the settings menu. To teach a new control, add a step to `TUTORIAL_STEPS`
and `TUTORIAL_ORDER`, its texts, and its id to a `tutorial(...)` beat in `story/chapters/prologue.js`.

**Flight tips** – single cards of the same kind that are not part of the first flight
(`TUTORIAL_TIPS` in `config/tutorial.js`): each comes up once, the first time the pilot is seen
to need it, whatever the `tutorial` setting says, and is remembered in the `tipsSeen` setting
(switching the tutorial back on forgets them). `state/FlightTips.js` watches the story being
flown and decides when; `Tutorial.showTip` puts the card up. The one there is, `pursuit`, is for
a pilot who keeps turning after an enemy and cannot get it into the beams' ring
(`state/PursuitWatch.js` has the test, `PURSUIT_TIP` its numbers). Never in a match, and not
while the first-flight tutorial is still being taught. `flightTips.test.js` flies it headlessly.
A tip's `figure` is the picture under its words: shapes as plain data in `ui/tipFigures.js`,
drawn as an SVG on the page (`ui/TipFigure.jsx`) and on the headset's canvas (`xr/vrTipFigure.js`).

**The training match** – a pilot's first multiplayer match, played alone. The multiplayer menu
asks a pilot who has never been there whether this is their first time (the `multiplayerSeen`
setting; `ui/multiplayer/TrainingSetup.jsx`, in a headset `xr/VRTrainingMenu.js`), then which
side to try, the ship and a piece of equipment - and starts at once: `LanMultiplayer.startTraining`
builds an ordinary match server and client on this device (`net/match/SoloSeat.js`), with no
lobby, no room and no link. It is a battle royale like any other but for `settings.training`
(the side asked for): `BattleRoyaleMode` puts the pilot on that side (`allegiance.js grantSide`),
makes both fleets and the computer-flown pilots gentler and gives the trainee a share of their
own of whatever hits them (`BATTLE_ROYALE.training`; the difficulty's `pilots`). Being alone it
can stand still - `GameSession.canFreeze` - under the menu and under a card: its seat runs the
server and the client on a clock that only moves when the seat is updated.
A training match is played in the mode the pilot chose (`startTraining(side, { mode })`); the
first time a pilot chooses conquest they are asked whether to learn it first (`conquestSeen`).
It is taught by `modes/battleRoyale/TrainingCoach.js` (`LESSONS` for the evacuation,
`CONQUEST_LESSONS` for conquest), which the presenter has in such a match:
it watches the match state and has `Tutorial.showTip` put up the cards of `TRAINING_CARDS`
(`config/tutorial.js`), each once and never close on another (`training.coach`). A card's
`topic` is `operation` (a control, taught when it is first of use; an action card waits until
it is used, `doneOn` naming what counts in a headset) or `strategy` (how to win, in the words
for the pilot's side: a card's `variant` picks `tutorial.<id>.<variant>.text`). Between cards
the coach's `nextStep` is the HUD's objective line. The stores mark the pieces that suit the
side (`training.gear`). To add a lesson: a card in `TRAINING_CARDS`, an entry in the coach's
`LESSONS` (when, how long after the last card, what to fill it in with) and its texts for the
three sets of controls. `training.test.js` plays the lessons headlessly.

**The black box's flight log** – at the buoy the prologue plays `flightLog()`
(`story/flightLog.js`, tuned in `config/flightLog.js`): the last flight of a Federation pilot,
with the player at that pilot's helm from the first second to the last. It is a battle royale
pilot's end at a planet the black hole takes (`modes/battleRoyale/planetFall.js` is its
choreography, on a clock of the log's own): under a gravity shield the planet, its station and
the ships left there go in; the shield gives out; the pull takes the helm, cracks the canopy,
fails the instruments (`config/tidalStress.js`) and at last the hull. The beat borrows the one
World: the present is put away (`World.serialize`), the place of the log is built in the
sector `helionFall`, and afterwards the present is rebuilt as it was left, with the campaign's
dice untouched. While it plays the session is in `playback` (`GameSession.beginPlayback`):
the loss of the ship is not the player's (no game over, no kills, no time on the score clock),
the view is the cockpit's on a desktop and in a headset, and the HUD says it is a recording.

## Testing

```
npm run game:simulate
```

flies the whole campaign in Node with an autopilot, then reloads every checkpoint and
flies on to the next one. It fails if the story dead-locks, a checkpoint will not load, or
the autopilot dies implausibly often. Run it after touching `story/` or `config/`.

In development (`stageOfENV = "dev"`) the running game is exposed as `window.__eod`
(`{ session, input, sound }`) for poking at from the browser console.

`npm run game:simulate -- --ship=swift --abilities` flies another ship and lets the autopilot
press its ability button.

`npm run game:test` runs the unit tests (`tests/game/`): mostly multiplayer, played
headlessly the same way (`tutorial.test.js` flies the first-flight tutorial like that).

## Controls

| Action | Keys |
| --- | --- |
| Steer | Mouse (virtual stick) / arrow keys |
| Throttle | W / S |
| Roll | A / D |
| Afterburner | Shift |
| Beam arrays (hold) | Left mouse / F |
| Torpedo | Right mouse / Space |
| Ship ability | Q |
| Next target / nearest to crosshair | T / R |
| Cockpit / chase view | V / C |
| Power: balanced / attack / defense | 1 / 2 / 3 |
| Skip comms line | Enter |
| Pause | Esc / P |
| Mute | M |
| Multiplayer: star map / refit / call reinforcements | G / U / B |

**Phones and tablets** (`ui/TouchControls.jsx`, shown when the primary pointer is a
finger): a stick under the left thumb steers and the right thumb has four buttons in a
diamond, like a gamepad's face buttons: FIRE below, TORP to the left, BURN to the right, LOCK
above; a ship with an ability has a fifth, smaller button off the diamond's lower left corner,
which shows the ability's short name, what it is doing, and a dial of its charge. POWER is a
small button in the diamond's upper right corner, between LOCK and BURN: a tap steps the power
mode on (balanced, attack, defense - the `power:cycle` action, as X does in a headset), the
button reads the mode in use and takes its colour, and the change is said in words for a
moment with the warnings at the top centre (`PowerNote`), where no thumb covers it. Stick and buttons keep clear of the screen edges, so a thumb at full reach stays on the
glass. The throttle is one finger slid up or down anywhere else on the screen
(`input/throttleSwipe.js`, read by `InputController` on the view under the controls): the
swipe is relative, starting from the throttle the ship has, half a screen height from idle to
full, and lifting the finger leaves it there; a tap or a sideways drag sets nothing. It cannot
collide with steering, which on a touch screen is the stick alone - nothing else reads a finger
on the view - and the stick, the buttons and the comms line take their own touches first, so
any of them can be held while another finger swipes. The throttle shows as a bar and a
percentage in the status panel top left (it lights up during a swipe, showing what the finger
asks for); there is no throttle control to hit on the screen. A tap on LOCK takes the hostile nearest the
crosshair (R on a keyboard); kept down, it steps through the others (T). Holding FIRE plays the beams on whatever is
inside the aiming ring. Pause is alone in the top left corner; a comms line is
shown whole or skipped by a tap on it, and the view stays in chase. The HUD needs the long side of the screen, so portrait shows a
"turn your phone" notice. Hints that name keys have a `.touch` twin in the i18n files.

While the game is open the page under it holds still (`input/pageLock.js`): no double-tap or
pinch zoom, no scrolling of the page, no rubber band or pull-to-refresh. Touches on the flight
controls and the 3D view are cancelled outright (they are read through pointer events); a list
that scrolls - `.eod-screen`, `.eod-lan`, `.eod-map-orbits` - still scrolls inside itself. A new
scrolling list needs `touch-action: pan-x pan-y` like those (hud.css) and nothing else.
