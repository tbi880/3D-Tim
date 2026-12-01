# Hull shapes: what ships cannot fly through

The great hulls - the motherships (`eclipse`, which the Penumbra carriers share), the stations
(`lanternStation`, `forge`, `stargate`), the flagship (`dawnbreaker`) and the ships of the line
(`warden`, `harrier`, `corvette`), and the `wreck` - are solid in the game as their models show
them. `build_hulls.mjs` traces each model into convex pieces and writes them all to
`src/game/config/hullShapes.js`; `src/game/core/HullShape.js` reads them, and every ship that
flies is held out of them (`core/systems/collisions.js`), its pilot steers round them
(`core/systems/aiPilot.js` `avoidHulls`), and the chase camera stays out of them.

Run it from `tools/game-models` (`npm install` there once) after a model changes, or when a new
great hull is added (an entry in `HULLS`, with the placement `MODEL_OVERRIDES` gives the model):

```
node --max-old-space-size=14000 hulls/build_hulls.mjs                 # every hull, about a minute
node --max-old-space-size=14000 hulls/build_hulls.mjs eclipse forge   # some of them
```

It prints, for each hull, how many pieces it came to, how much of the model's surface lies
outside them (it must be none) and how far their faces stand off the model.

## Why not the hit boxes

A ship class's `hitBoxes` are what shots hit, tuned for play: they leave antennae, fins and
whole ends out on purpose, so a near miss does not count and the parts bolted on a hull stay
reachable. As a hull to fly into they were far off the models - 63% of the Eclipse's surface
lay outside its boxes, up to half a kilometre out (its blades' tips at the bow, its keel), 45%
of Lantern Station's (everything that hangs under the ring) - and ships flew through all of
that. Shots still go by the hit boxes; nothing about who hits what has changed.

## How it is traced

1. The model's triangles, placed as the game places it.
2. Voxels: every cube a triangle touches is solid, and so is everything the outside cannot
   reach (after shutting gaps narrower than about twice `closing` voxels: seams, open ends).
3. The solid is split until the convex hull of each part holds no air further than
   `tolerance` metres from the solid - into the pieces it is not joined by, else across its
   thinnest slice, else in half.
4. Each part becomes the convex hull of the model's own surface inside it (not of its voxels):
   a flat or gently curved hull is matched to within a metre or two. Its planes are then thinned
   to at most 40, pushing the kept ones out so the piece still holds the whole hull.
5. Each piece's planes are sorted into the outer ones (on the hull's skin) and the inner ones
   (against another piece): a ship caught inside a piece is pushed out through the skin.

The result is conservative: no part of a model is outside its pieces, and in a sharp inside
corner the pieces may bridge it by up to `tolerance` metres. Packed as base64 Int16s it is
about 350 KB for all nine hulls (most of it the station, the stargate and the Eclipse).
