import * as THREE from 'three';

/**
 * What a dying hull is drawn with (scene/models/BrokenHull.jsx).
 *
 * `wreckVersionOf(material)` is a copy of one of a ship's own materials that can do three
 * more things, each by a number the wreck's owner sets every frame (`material.userData.wreck`):
 *
 *   gone    - 0..1: the piece fades from sight. Not by turning to glass (a wreck's pieces
 *             overlap, and glass would sort wrongly) and not by shrinking: more and more of
 *             its points are simply not drawn, in a pattern finer than the eye follows.
 *   scorch  - 0..1: its paint burns - black spreads over it in patches, and where the black
 *             is spreading the metal smoulders (`ember`).
 *   lights  - 1..0: its windows and running lights fail.
 *   ember   - 0..1: how much fire there is about it - the smouldering above, and the light
 *             of its fires on its own skin.
 *
 * With all three at rest (0, 0, 1) the copy draws exactly what the material it was made
 * from draws: a hull can be handed over from one to the other in the middle of the picture.
 *
 * `createBreakMaterial()` is what the faces of a hull's breaks are drawn with
 * (effects/hullFracture.js): the inside of the ship laid open. Decks and bulkheads, seen as
 * lines wherever the break lies across them; the compartments between them dark, a few with
 * emergency lighting still on and some on fire; the plating round the edge. A fresh break is
 * white-hot at its edge and glows all over (`heat`), and cools to bare dark metal.
 */

/** How strongly a dying hull is lit by its own fires all over (never much: enough that a hull with no sun on it is still a shape)... */
const FIRELIGHT = 0.07;
/** ...and how strongly by one fire, right at it. */
const FIRE_NEAR = 1.25;
/** How many fires light a wreck at once. */
export const WRECK_FIRES = 8;

const PARS = /* glsl */ `
    #define FIRELIGHT ${FIRELIGHT.toFixed(3)}
    #define FIRE_NEAR ${FIRE_NEAR.toFixed(3)}
    #define WRECK_FIRES ${WRECK_FIRES}
    uniform vec4 wreck;        // gone, scorch (or, on a break's face, heat), lights (or, on a break's face, how much of the fire inside is left), ember (or, on a break's face, the clock)
    uniform vec2 wreckGrain;   // how many patches of burning to a unit of the model, and the wreck's own number
    uniform vec4 wreckFires[ WRECK_FIRES ];   // the fires on the wreck: where each is (the world's axes), and how far its light reaches (metres; 0: none)
    varying vec3 vWreckAt;
    varying vec3 vWreckWorld;
    float wreckHash( vec3 p ) {
        p = fract( p * 0.3183099 + vec3( 0.71, 0.113, 0.419 ) );
        p *= 17.0;
        return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
    }
    float wreckNoise( vec3 x ) {
        vec3 i = floor( x );
        vec3 f = fract( x );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix(
            mix( mix( wreckHash( i ), wreckHash( i + vec3( 1.0, 0.0, 0.0 ) ), f.x ), mix( wreckHash( i + vec3( 0.0, 1.0, 0.0 ) ), wreckHash( i + vec3( 1.0, 1.0, 0.0 ) ), f.x ), f.y ),
            mix( mix( wreckHash( i + vec3( 0.0, 0.0, 1.0 ) ), wreckHash( i + vec3( 1.0, 0.0, 1.0 ) ), f.x ), mix( wreckHash( i + vec3( 0.0, 1.0, 1.0 ) ), wreckHash( i + vec3( 1.0, 1.0, 1.0 ) ), f.x ), f.y ),
            f.z );
    }
`;

/** Not drawing a share of a piece's points: which ones is fixed on the screen, in a pattern with no lines or blotches in it. */
const FADE = /* glsl */ `
    if ( wreck.x > 0.0 ) {
        float wreckDot = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
        if ( wreckDot < wreck.x ) discard;
    }
`;

function addPosition(shader) {
    shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWreckAt;\nvarying vec3 vWreckWorld;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWreckAt = position;\nvWreckWorld = ( modelMatrix * vec4( position, 1.0 ) ).xyz;');
}

/**
 * @param {THREE.Material} material one of a ship's materials (as ShipModel draws it)
 * @param {number} grain patches of burning to a unit of the mesh it is used on
 * @param {number} seed the wreck's own number, so that no two burn alike
 * @param {Float32Array} [fires] the fires that light it: `WRECK_FIRES` of them, four numbers each - x, y, z (the world's axes) and how far
 *   its light reaches (metres; 0 for none). Whoever keeps the fires writes them here every frame (ExplosionsLayer).
 * @returns {THREE.Material | null} the copy, or null for a material this cannot be done to (it is then used as it is)
 */
export function wreckVersionOf(material, grain, seed, fires = new Float32Array(WRECK_FIRES * 4)) {
    if (!material.isMeshStandardMaterial) return null;
    const copy = material.clone();
    const state = { value: new THREE.Vector4(0, 0, 1, 0) };
    const grains = { value: new THREE.Vector2(grain, seed) };
    const fireLights = { value: fires };
    copy.userData = { wreck: state.value };
    const before = material.onBeforeCompile;
    copy.onBeforeCompile = (shader, renderer) => {
        before.call(copy, shader, renderer);
        shader.uniforms.wreck = state;
        shader.uniforms.wreckGrain = grains;
        shader.uniforms.wreckFires = fireLights;
        addPosition(shader);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${PARS}`)
            .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FADE}`)
            .replace('#include <map_fragment>', `
                #include <map_fragment>
                float wreckBurn = 0.0;
                float wreckEdge = 0.0;
                if ( wreck.y > 0.0 ) {
                    vec3 wreckP = vWreckAt * wreckGrain.x + wreckGrain.y;
                    float wreckFine = wreckNoise( wreckP * 11.0 + 3.3 );
                    float wreckField = 0.56 * wreckNoise( wreckP ) + 0.3 * wreckNoise( wreckP * 3.7 + 9.1 ) + 0.14 * wreckFine;
                    // The black comes in where the field is highest and spreads down from there.
                    float wreckLine = 1.08 - wreck.y * 1.05;
                    wreckBurn = smoothstep( wreckLine - 0.05, wreckLine + 0.04, wreckField );
                    // Where it is spreading the paint smoulders: a thin broken line of sparks, never a sheet of light.
                    float wreckSpeck = wreckNoise( wreckP * 31.0 + 5.7 );
                    wreckEdge = smoothstep( wreckLine - 0.022, wreckLine - 0.004, wreckField ) * ( 1.0 - smoothstep( wreckLine + 0.002, wreckLine + 0.02, wreckField ) ) * smoothstep( 0.66, 0.9, wreckSpeck );
                    diffuseColor.rgb *= mix( 1.0, 0.24, wreckBurn * 0.93 );
                }
            `)
            .replace('#include <emissivemap_fragment>', `
                #include <emissivemap_fragment>
                totalEmissiveRadiance *= wreck.z;
            `)
            // (After everything that scales the hull's own lights: this is fire, not a window.)
            .replace('#include <lights_physical_fragment>', `
                #include <lights_physical_fragment>
                totalEmissiveRadiance += vec3( 1.0, 0.17, 0.02 ) * wreckEdge * wreck.w * 0.55;
            `)
            // The light of its own fires on it: more as more of it burns, in great soft patches. It is by this that
            // a hull with its lights out is still seen to be a ship, far from any sun.
            .replace('#include <lights_fragment_end>', `
                #include <lights_fragment_end>
                if ( wreck.w > 0.0 ) {
                    float wreckLit = wreck.w * ( 0.22 + 1.56 * wreck.y );
                    float wreckNear = 0.3 + 0.7 * smoothstep( 0.3, 0.72, wreckNoise( vWreckAt * wreckGrain.x * 0.55 + wreckGrain.y + 13.0 ) );
                    float wreckGlow = wreckLit * wreckNear * FIRELIGHT;
                    // Each fire lights the skin round it, strongly close to, and not at all beyond its reach.
                    // (Plating turned away from a fire gets less of it - but some, for the fire is a cloud and not a point.)
                    vec3 wreckFacing = inverseTransformDirection( geometryNormal, viewMatrix );
                    for ( int i = 0; i < WRECK_FIRES; i ++ ) {
                        vec4 wreckFire = wreckFires[ i ];
                        if ( wreckFire.w > 0.0 ) {
                            vec3 wreckTo = wreckFire.xyz - vWreckWorld;
                            float wreckFar = dot( wreckTo, wreckTo );
                            float wreckFall = max( 0.0, 1.0 - wreckFar / ( wreckFire.w * wreckFire.w ) );
                            float wreckTurned = 0.4 + 0.6 * clamp( dot( wreckFacing, wreckTo ) * inversesqrt( wreckFar + 1e-4 ) + 0.35, 0.0, 1.0 );
                            wreckGlow += wreckFall * wreckFall * wreckFall * wreckTurned * FIRE_NEAR;
                        }
                    }
                    // (The darkest plating still gives back a little of it.)
                    reflectedLight.indirectDiffuse += mix( diffuseColor.rgb, vec3( 0.3 ), 0.3 ) * vec3( 1.0, 0.4, 0.12 ) * wreckGlow;
                }
            `);
    };
    const key = material.customProgramCacheKey();
    copy.customProgramCacheKey = () => `${key}|wreck`;
    return copy;
}

/** Sets a wreck material's numbers (see the top of this file). */
export function setWreck(material, gone, scorch, lights, ember) {
    material.userData.wreck.set(gone, scorch, lights, ember);
}

const BREAK_PARS = /* glsl */ `
    uniform float breakDeck;    // a deck's height, in the model's units
    varying float vBreakDepth;
    varying vec3 vBreakPlane;
    /** 1 on the lines where t is a whole number (w: half their width; px: how much t changes in a pixel), fading to their share of the whole when they are too fine to draw. */
    float breakLine( float t, float w, float px ) {
        float d = 0.5 - abs( fract( t ) - 0.5 );
        float line = 1.0 - smoothstep( w, w + px, d );
        return mix( line, 2.0 * w, clamp( px * 2.5 - 0.6, 0.0, 1.0 ) );
    }
    vec3 breakGlow( float heat ) {
        vec3 colour = vec3( 0.5, 0.05, 0.0 ) * smoothstep( 0.0, 0.25, heat );
        colour = mix( colour, vec3( 1.0, 0.22, 0.02 ), smoothstep( 0.18, 0.5, heat ) );
        colour = mix( colour, vec3( 1.0, 0.6, 0.16 ), smoothstep( 0.45, 0.78, heat ) );
        return mix( colour, vec3( 1.0, 0.92, 0.7 ), smoothstep( 0.78, 1.0, heat ) );
    }
`;

/**
 * The material of one cell's break faces (each mesh has its own: the numbers are the
 * material's - `userData.wreck`: gone, heat, fire, clock). All of them are one program.
 * @param {number} deck a deck's height, in the model's units
 * @param {number} seed the wreck's own number
 */
export function createBreakMaterial(deck = 1, seed = 0) {
    const target = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.25 });
    {
        const state = { value: new THREE.Vector4(0, 0, 1, 0) };
        const grains = { value: new THREE.Vector2(1, seed) };
        const decks = { value: deck };
        target.userData = { wreck: state.value };
        target.onBeforeCompile = (shader) => {
            shader.uniforms.wreck = state;
            shader.uniforms.wreckGrain = grains;
            shader.uniforms.breakDeck = decks;
            addPosition(shader);
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nattribute float breakDepth;\nattribute vec3 breakPlane;\nvarying float vBreakDepth;\nvarying vec3 vBreakPlane;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBreakDepth = breakDepth;\nvBreakPlane = breakPlane;');
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>\n${PARS}\n${BREAK_PARS}`)
                .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FADE}`)
                .replace('#include <map_fragment>', `
                    #include <map_fragment>
                    float breakHeat = clamp( wreck.y, 0.0, 1.0 );
                    vec3 breakQ = vWreckAt / breakDeck;
                    // What stands across the break is seen as a line on it: a deck on any break that is not itself level, a bulkhead on any that does not lie along it.
                    vec3 breakFlat = normalize( vBreakPlane + vec3( 0.0, 1e-5, 0.0 ) );
                    vec3 breakAcross = smoothstep( vec3( 0.1 ), vec3( 0.45 ), 1.0 - abs( breakFlat ) );
                    // No two decks are laid out alike: each has its bulkheads where it has them, and some of its spaces are long.
                    float breakLevel = floor( breakQ.y );
                    float breakShift = wreckHash( vec3( breakLevel * 0.37, wreckGrain.y, 1.7 ) );
                    vec2 breakBay = vec2( breakQ.x, breakQ.z ) / ( 2.4 + 3.4 * breakShift ) + breakShift * 9.0;
                    vec3 breakPx = fwidth( breakQ ) * 1.2;
                    // (Here and there a deck has given way, or was never there: a hold, a hangar.)
                    float breakWhole = smoothstep( 0.3, 0.42, wreckNoise( vec3( breakQ.x * 0.33, breakLevel * 1.7, breakQ.z * 0.33 ) + wreckGrain.y ) );
                    float breakFloor = breakLine( breakQ.y, 0.055, breakPx.y ) * breakAcross.y * breakWhole;
                    float breakWallX = breakLine( breakBay.x, 0.016, breakPx.x / 2.4 ) * breakAcross.x * 0.42 * breakWhole;
                    float breakWallZ = breakLine( breakBay.y, 0.016, breakPx.z / 2.4 ) * breakAcross.z * 0.42 * breakWhole;
                    // (Nothing in a wreck is whole: lengths of every deck and bulkhead are gone, or hang where they cannot be seen.)
                    float breakTorn = smoothstep( 0.22, 0.5, wreckNoise( breakQ * vec3( 1.3, 2.9, 1.3 ) + wreckGrain.y * 5.3 ) );
                    float breakFrame = max( breakFloor, max( breakWallX, breakWallZ ) ) * breakTorn;
                    // The compartment this point is in, and what is going on in it.
                    vec3 breakRoom = vec3( floor( breakBay.x ), breakLevel, floor( breakBay.y ) );
                    float breakKind = wreckHash( breakRoom * 0.731 + wreckGrain.y );
                    float breakUp = fract( breakQ.y );
                    // The plating: a band round the edge, as thick as plating is.
                    float breakSkin = 1.0 - smoothstep( 0.012, 0.026, vBreakDepth );
                    // Torn metal is not clean: mottled, darker in the hollows.
                    float breakMottle = 0.5 + 0.9 * wreckNoise( breakQ * 1.9 + wreckGrain.y );
                    // (Deeper in, less light finds it.)
                    vec3 breakSteel = vec3( 0.014, 0.014, 0.016 ) * breakMottle * mix( 1.0, 0.5, smoothstep( 0.0, 0.5, vBreakDepth ) );
                    vec3 breakDark = vec3( 0.005, 0.005, 0.006 ) * ( 0.4 + 0.9 * ( 1.0 - breakUp ) );
                    diffuseColor.rgb = mix( mix( breakDark, breakSteel, breakFrame ), vec3( 0.034, 0.034, 0.037 ) * breakMottle, breakSkin );
                `)
                .replace('#include <roughnessmap_fragment>', `
                    #include <roughnessmap_fragment>
                    roughnessFactor = mix( 0.97, 0.8, max( breakFrame, breakSkin ) );
                `)
                .replace('#include <lights_physical_fragment>', `
                    #include <lights_physical_fragment>
                    {
                        float breakOpen = ( 1.0 - breakFrame ) * ( 1.0 - breakSkin );
                        float breakFlicker = 0.62 + 0.38 * sin( wreck.w * ( 5.0 + 9.0 * breakKind ) + breakKind * 40.0 ) * sin( wreck.w * 2.3 + breakKind * 17.0 );
                        // Fire in a few compartments: it outlasts the heat of the break itself. Brightest low down, where it burns, and never a flat sheet.
                        float breakLow = ( 1.0 - breakUp ) * ( 1.0 - breakUp );
                        float breakFlame = wreckNoise( vec3( breakQ.x * 2.3, breakQ.y * 1.4 - wreck.w * 1.7, breakQ.z * 2.3 ) + breakKind * 31.0 );
                        // (Where the fire is: in patches some compartments across, soft at their edges - not compartment by compartment like a chequerboard.)
                        float breakSeat = smoothstep( 0.6, 0.8, wreckNoise( breakQ * 0.3 + wreckGrain.y * 2.3 ) ) * ( 0.45 + 0.55 * step( 0.35, breakKind ) );
                        float breakFire = breakSeat * breakOpen * wreck.z * breakFlicker * ( 0.1 + 0.9 * breakLow ) * ( 0.3 + 1.0 * breakFlame );
                        totalEmissiveRadiance += vec3( 1.0, 0.3, 0.045 ) * breakFire * 0.7;
                        // Emergency lighting in a few more, until the great explosion: dull red.
                        float breakLamp = step( 0.76, breakKind ) * step( breakKind, 0.9 ) * breakOpen * step( 0.999, wreck.z );
                        totalEmissiveRadiance += vec3( 0.8, 0.07, 0.03 ) * breakLamp * 0.1 * ( 0.3 + 0.7 * breakUp );
                        // The heat of the break: the plating round the edge white-hot, the frames glowing, all of it cooling - and unevenly.
                        float breakHot = breakHeat * ( 0.4 + 0.85 * wreckNoise( breakQ * 0.7 + wreckGrain.y * 1.7 ) );
                        totalEmissiveRadiance += breakGlow( breakHot ) * breakSkin * 1.6 * breakHot * breakHot;
                        totalEmissiveRadiance += breakGlow( breakHot * 0.5 ) * breakFrame * ( 1.0 - breakSkin ) * 0.3 * breakHot * breakHot * breakHot;
                        totalEmissiveRadiance += breakGlow( breakHot * 0.4 ) * breakOpen * 0.03 * breakHot;
                        // What goes on glowing when the white heat is gone: the torn frames and plating smoulder dull red, in patches, as long as there is fire inside.
                        float breakSmoulder = wreck.z * smoothstep( 0.3, 0.68, wreckNoise( breakQ * 0.45 + wreckGrain.y * 3.1 ) ) * ( 0.75 + 0.25 * breakFlicker );
                        totalEmissiveRadiance += vec3( 0.62, 0.075, 0.008 ) * ( breakFrame * 0.2 + breakSkin * 0.42 ) * breakSmoulder;
                    }
                `);
        };
        target.customProgramCacheKey = () => 'eod-break';
    }
    return target;
}
