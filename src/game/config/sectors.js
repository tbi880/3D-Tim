/**
 * Sectors are the places the story visits. Each one describes its backdrop (which of the
 * site's existing GLB models hang in the sky), its lighting mood and optional asteroids.
 *
 * Backdrop objects are real places: a planet has its true radius and sits tens of thousands
 * of kilometres from the battlefield, so flying around the sector barely shifts it against
 * the stars (see SectorBackdrop for how something that far away is drawn).
 *   direction   - where in the sky it is, seen from the sector's origin (need not be normalised)
 *   radiusKm    - the body's radius
 *   distanceKm  - from the sector's origin to the body's centre
 *                 (apparent diameter = 2 * asin(radiusKm / distanceKm); Earth from 12,000 km is 64 deg)
 *   modelSize   - the model's own diameter in its file, used to normalise the scale
 *   brightness  - optional, dims a model whose colours wash out at this size (1 = as authored)
 *   animationSpeed - playback rate of the model's own animation; a planet's clouds should
 *                 take minutes to move visibly, so these are small
 *   pictureRate - a body is not drawn as a model but as a picture of it that is retaken now
 *                 and then (SectorBackdrop, effects/Impostor.js). An animated body's picture
 *                 is retaken this many times a second (default 8): enough that each step is
 *                 under a pixel. A body without `animation` is a still, retaken only as the
 *                 ship's travel changes the view of it, so its model can be as heavy as it
 *                 likes: the spiral star (606 k triangles) is one for that reason.
 *   pictureSize - pixels along that picture's side, whatever the body's size in the sky
 *                 (otherwise it follows that size): for a body the eye flies right past
 *   atmosphere  - the colour of what a black hole draws off the body - its air, its cloud, its
 *                 dust - while the place is falling into one (multiplayer: scene/TidalPlume.jsx)
 *
 * light.ambient is deliberately small: most fill light is the sky itself, reflected off the
 * hulls (SectorBackdrop renders the nebula colours and the sun into an environment map).
 *
 * asteroids.clearings lists `[x, y, z, radius]` spheres that are kept free of rocks, so
 * nothing the story places (the player, a buoy, a cruiser) starts inside one.
 */
/** A body's place in a sector's sky, from where it is in kilometres from the sector's origin. */
const placedKm = ([x, y, z]) => ({ direction: [x, y, z], distanceKm: Math.hypot(x, y, z) });

export const SECTORS = Object.freeze({
    collapse: {
        id: 'collapse',
        nameKey: 'sector.collapse',
        playerStart: { position: [0, 0, 900], facing: [0, 0, -1] },
        sky: { nebulaA: '#1b2a6b', nebulaB: '#7a2bd6', intensity: 0.55 },
        light: { sunDirection: [-0.4, 0.5, -0.8], sunColor: '#cfd9ff', sunIntensity: 3.0, ambient: 0.2 },
        backdrop: [
            {
                model: 'game/backdrop/blackhole-transformed.glb', modelSize: 6.1, direction: [-0.25, 0.14, -1], radiusKm: 40_000, distanceKm: 137_000,
                rotation: [0.35, 0, 0.2], animation: 'Take 001', animationSpeed: 0.12, pictureRate: 30,
            },
            {
                model: 'strangest_star-transformed.glb', modelSize: 43, direction: [-0.25, 0.14, -1], radiusKm: 600_000, distanceKm: 1_165_000,
                rotation: [0.35, 0, 0.2],
            },
        ],
        asteroids: {
            count: 90, centre: [0, -40, -1700], spread: [1900, 520, 1900], minRadius: 8, maxRadius: 48, seed: 7,
            clearings: [[0, -30, -1600, 280], [0, 0, 0, 300]],
        },
    },
    // ---- The same place, before: the day the black hole took its last planet. Seen only in
    // the flight log the prologue's buoy plays back (config/flightLog.js, story/flightLog.js).
    // The sun stands where the black hole stands in the sky of `collapse` (the hole of the log
    // grows where the sun was: modes/battleRoyale/planetFall.js `holeDirection`), and the
    // planet - the nearest body: the one that breaks up and is drawn away - is beside it: a
    // living world, seen from its night side with its cities lit.
    helionFall: {
        id: 'helionFall',
        nameKey: 'sector.helionFall',
        playerStart: { position: [0, 0, 0], facing: [0, 0, -1] },
        sky: { nebulaA: '#1b2a6b', nebulaB: '#7a2bd6', intensity: 0.5 },
        light: { sunDirection: [-0.25, 0.14, -1], sunColor: '#ffd9c2', sunIntensity: 3.0, ambient: 0.22 },
        backdrop: [
            {
                model: 'planets/earth-transformed.glb', modelSize: 12.9, direction: [0.72, -0.16, -1], radiusKm: 6_000, distanceKm: 16_000, atmosphere: '#bfe2ff',
                rotation: [0.1, 1.3, 0.25],
            },
        ],
        asteroids: null,
    },
    veil: {
        id: 'veil',
        nameKey: 'sector.veil',
        playerStart: { position: [0, 0, 1400], facing: [0, 0, -1] },
        sky: { nebulaA: '#3a1466', nebulaB: '#d4418e', intensity: 0.8 },
        light: { sunDirection: [0.7, 0.35, 0.4], sunColor: '#f3d6ff', sunIntensity: 3.3, ambient: 0.2 },
        backdrop: [
            {
                model: 'planets/purplePlanet-transformed.glb', modelSize: 2.07, direction: [0.55, -0.2, -1], radiusKm: 9_000, distanceKm: 22_000, brightness: 0.5, atmosphere: '#c9a2ff',
                rotation: [0.2, 0.5, 0], animation: 'Take 01', animationSpeed: 0.015,
            },
            {
                model: 'planets/jupiter-transformed.glb', modelSize: 3.85, direction: [-1, 0.45, 0.6], radiusKm: 70_000, distanceKm: 670_000, brightness: 0.6, atmosphere: '#ecd0a6',
                rotation: [0.1, 0, 0.3],
            },
        ],
        asteroids: {
            count: 170, centre: [0, 0, -1500], spread: [3000, 650, 2600], minRadius: 10, maxRadius: 80, seed: 21,
            clearings: [[300, 100, -2000, 520], [0, 0, 1100, 300]],
        },
    },
    graveyard: {
        id: 'graveyard',
        nameKey: 'sector.graveyard',
        playerStart: { position: [0, 80, 2600], facing: [0, 0, -1] },
        sky: { nebulaA: '#0d3a4a', nebulaB: '#3fb6a8', intensity: 0.5 },
        light: { sunDirection: [0.3, 0.6, 0.7], sunColor: '#e6f4ff', sunIntensity: 3.2, ambient: 0.19 },
        backdrop: [
            {
                model: 'planets/jupiter-transformed.glb', modelSize: 3.85, direction: [-0.8, -0.5, -1], radiusKm: 70_000, distanceKm: 140_000, brightness: 0.42, atmosphere: '#ecd0a6',
                rotation: [0.25, 0.4, 0.15],
            },
        ],
        asteroids: {
            count: 150, centre: [0, 0, -400], spread: [3600, 500, 3600], minRadius: 8, maxRadius: 60, seed: 33,
            clearings: [[0, 80, 2600, 320], [-1500, 60, 600, 380], [1700, -80, -900, 380], [-300, 120, -2600, 520]],
        },
    },
    forge: {
        id: 'forge',
        nameKey: 'sector.forge',
        playerStart: { position: [900, 500, 5200], facing: [-0.12, -0.02, -1] },
        sky: { nebulaA: '#4a0d1c', nebulaB: '#ff5a3c', intensity: 0.6 },
        light: { sunDirection: [-0.5, 0.4, 0.6], sunColor: '#ffe0cc', sunIntensity: 3.2, ambient: 0.19 },
        backdrop: [
            {
                model: 'planets/mars-transformed.glb', modelSize: 5.5, direction: [0.8, -0.2, -1], radiusKm: 3_390, distanceKm: 8_000, atmosphere: '#e0a47c',
                rotation: [0, 0.6, 0.2], brightness: 0.8,
            },
        ],
        asteroids: null,
    },
    cinder: {
        id: 'cinder',
        nameKey: 'sector.cinder',
        playerStart: { position: [700, 300, 4200], facing: [-0.1, -0.05, -1] },
        sky: { nebulaA: '#5a1408', nebulaB: '#ff7b2e', intensity: 0.65 },
        light: { sunDirection: [-0.6, 0.25, 0.5], sunColor: '#ffd2a8', sunIntensity: 2.8, ambient: 0.2 },
        backdrop: [
            {
                model: 'planets/lavaPlanet-transformed.glb', modelSize: 3.0, direction: [0.3, -0.75, -1], radiusKm: 7_000, distanceKm: 11_500, brightness: 0.55, atmosphere: '#ffa55e',
                rotation: [0.3, 0.8, 0], animation: 'clouds|cloudsAction.001', animationSpeed: 0.02,
            },
        ],
        asteroids: null,
    },
    // ---- The battle royale's whole star system in one sky, for the story told before a match
    // (config/battleRoyale.js `intro.road`): its six planets in a row along -z, innermost
    // first (the order of STAR_SYSTEM.planets), all to one side (+x) of the line an eye flies
    // out along, looking half ahead and half at them. Nothing is fought here. The planets are
    // not to the scale of the sectors each is fought over in: each is as big, as far off the
    // line (2.6 of its own radii), and as bright, as lets it be seen going by.
    helion: {
        id: 'helion',
        nameKey: 'sector.helion',
        playerStart: { position: [0, 0, 0], facing: [0, 0, -1] },
        sky: { nebulaA: '#16204a', nebulaB: '#6a3fb0', intensity: 0.45 },
        // The light comes from behind the eye: the planets and their stations show their lit faces.
        light: { sunDirection: [-0.6, 0.35, 0.7], sunColor: '#ffe6cf', sunIntensity: 5, ambient: 0.42 },
        backdrop: [
            { model: 'planets/lavaPlanet-transformed.glb', modelSize: 3.0, ...placedKm([18_200, -2_000, -60_000]), radiusKm: 7_000, brightness: 1.5, rotation: [0.3, 0.8, 0], pictureSize: 512 },
            { model: 'planets/mars-transformed.glb', modelSize: 5.5, ...placedKm([13_000, 1_500, -150_000]), radiusKm: 5_000, brightness: 2.2, rotation: [0, 0.6, 0.2], pictureSize: 512 },
            { model: 'planets/earth-transformed.glb', modelSize: 12.9, ...placedKm([16_600, -1_500, -240_000]), radiusKm: 6_400, brightness: 2.2, rotation: [0.4, 2.4, 0], pictureSize: 512 },
            { model: 'planets/purplePlanet-transformed.glb', modelSize: 2.07, ...placedKm([23_400, 2_000, -330_000]), radiusKm: 9_000, brightness: 0.6, rotation: [0.2, 0.5, 0], pictureSize: 512 },
            { model: 'planets/jupiter-transformed.glb', modelSize: 3.85, ...placedKm([41_600, -3_000, -470_000]), radiusKm: 16_000, brightness: 2.4, rotation: [0.25, 0.4, 0.15], pictureSize: 512 },
            { model: 'planets/jupiter-transformed.glb', modelSize: 3.85, ...placedKm([33_800, 2_000, -600_000]), radiusKm: 13_000, brightness: 2.0, rotation: [0.4, 1.2, 0.2], pictureSize: 512 },
        ],
        asteroids: null,
    },
    // ---- The Barrens: further out from the Sun than anywhere else in the story, poor in
    // everything but dust. Dim, cold suns and little sky light.
    lantern: {
        id: 'lantern',
        nameKey: 'sector.lantern',
        // At the far end of Lantern Station's arrival lane, nose towards the station.
        playerStart: { position: [0, -120, -5300], facing: [0, 0, 1] },
        sky: { nebulaA: '#101a2c', nebulaB: '#5b6b8a', intensity: 0.32 },
        light: { sunDirection: [0.55, 0.45, -0.7], sunColor: '#ffd9b0', sunIntensity: 2.6, ambient: 0.17 },
        backdrop: [
            {
                model: 'planets/jupiter-transformed.glb', modelSize: 3.85, direction: [-0.9, -0.35, -0.6], radiusKm: 52_000, distanceKm: 260_000, brightness: 0.35, atmosphere: '#ecd0a6',
                rotation: [0.4, 1.2, 0.2],
            },
            {
                model: 'planets/mars-transformed.glb', modelSize: 5.5, direction: [0.7, -0.5, 0.9], radiusKm: 2_100, distanceKm: 9_500, atmosphere: '#e0a47c',
                rotation: [0.2, 2.1, 0.1], brightness: 0.45,
            },
        ],
        asteroids: null,
    },
    muster: {
        id: 'muster',
        nameKey: 'sector.muster',
        playerStart: { position: [0, 250, 7600], facing: [0, -0.03, -1] },
        sky: { nebulaA: '#1e0d26', nebulaB: '#8a3a5c', intensity: 0.4 },
        light: { sunDirection: [-0.35, 0.3, -0.9], sunColor: '#ffc2a0', sunIntensity: 2.7, ambient: 0.17 },
        backdrop: [
            {
                model: 'strangest_star-transformed.glb', modelSize: 43, direction: [-0.35, 0.3, -0.9], radiusKm: 300_000, distanceKm: 2_400_000,
                rotation: [0.2, 0.4, 0],
            },
            {
                model: 'planets/purplePlanet-transformed.glb', modelSize: 2.07, direction: [0.8, -0.45, -0.5], radiusKm: 6_000, distanceKm: 26_000, brightness: 0.4, atmosphere: '#c9a2ff',
                rotation: [0.5, 0.2, 0.1], animation: 'Take 01', animationSpeed: 0.012,
            },
        ],
        asteroids: null,
    },
    home: {
        id: 'home',
        nameKey: 'sector.home',
        playerStart: { position: [700, 260, 2600], facing: [-0.15, -0.05, -1] },
        sky: { nebulaA: '#0b1e4a', nebulaB: '#2b6fd6', intensity: 0.35 },
        light: { sunDirection: [0.8, 0.4, 0.5], sunColor: '#ffffff', sunIntensity: 3.3, ambient: 0.24 },
        backdrop: [
            {
                model: 'planets/earth-transformed.glb', modelSize: 12.9, direction: [0.25, -0.55, -1], radiusKm: 6_371, distanceKm: 11_000, atmosphere: '#bfe2ff',
                rotation: [0.4, 2.4, 0], animation: 'Take 001', animationSpeed: 0.015,
            },
        ],
        asteroids: null,
    },
});
