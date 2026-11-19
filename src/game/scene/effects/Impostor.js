import * as THREE from 'three';

/**
 * A picture of something far away, shown on one flat sheet in its place.
 *
 * A planet or a black hole hundreds of thousands of kilometres off looks the same from
 * anywhere in the battle and changes slowly, yet as a model it costs its triangles, its draw
 * calls and its materials' shading on every pixel it covers, every frame, twice in a headset.
 * An impostor draws the model into a texture a few times a second and shows that texture on
 * a single sheet (one draw call, two triangles, one texture read per pixel).
 *
 * The picture is exact, not an approximation: it is taken from the viewer's eye, and the
 * sheet stands square to the line of sight at the model's own distance, filling the very
 * frustum the picture was taken with. Turning the head or the ship does not change what a
 * far-away thing looks like from one spot, so the picture only goes stale as the model
 * animates or the eye travels, which is what the refreshes are for.
 *
 * How the model is kept out of the normal picture: its meshes sit on a layer of their own
 * (`layer`) that only this impostor's camera sees. They stay in the main scene, so they are
 * lit by its lights (which must be on every layer) and its environment map.
 *
 * In a headset the picture is not taken while a frame is being drawn, but in a task of its
 * own between two frames. A headset's GPU draws the eyes' multisampled, foveated buffer in
 * one go, and three.js itself notes that such a buffer "doesn't work properly" with flushes
 * in mid-frame, which turning to another render target is. This is a precaution: it has not
 * been seen to fail in a headset, and the desktop emulator, whose "headset buffer" is the
 * page's canvas, could not show it if it did.
 */

/** Texture pixels per degree of sky: a little more than a headset's lenses resolve. */
const PIXELS_PER_DEGREE = 22;
const MIN_SIZE = 256;
const MAX_SIZE = 2048;
/** Textures up to this size are multisampled; above it the memory is not worth it. */
const MULTISAMPLED_UP_TO = 1280;
/** The picture is this much wider than the model, for parts that swing out as it animates. */
const MARGIN = 1.08;
/** Something filling more of the sky than this (half-angle) no longer fits a flat sheet. */
const MAX_HALF_ANGLE = THREE.MathUtils.degToRad(62);

const sheetGeometry = new THREE.PlaneGeometry(1, 1);
const scratchColor = new THREE.Color();
const scratchToward = new THREE.Vector3();
const scratchTurn = new THREE.Quaternion();

/**
 * A body being pulled into a black hole (`tear`). The tide draws it out along the line to the
 * hole - an egg, the end towards the hole longer than the other and coming to a point - while
 * the air and cloud over it lift off towards the hole (the stream itself is
 * scene/TidalPlume.jsx: here only the glow of what is leaving the body's edge). Once the hole
 * has it, what is left of it - the picture may by then be of a planet in pieces:
 * effects/planetBreakup.js - is drawn out into a thread and goes down that stream.
 *
 * `TORN_STRETCH`: how much longer than itself the end towards the hole is when the body has
 * fallen all the way (the far end: `TORN_FAR` of that). `TORN_THREAD`: how many times its own
 * length it is drawn out as it goes. `TORN_SWELL`: a hole dead ahead or astern of the body
 * pulls no way a flat picture could show, so the body swells instead, towards the eye.
 * `TORN_ROOM`: how many times the picture's size the sheet is while this goes on.
 *
 * The shader must know where the body's edge is in its picture (`tornBody`, from the picture's
 * middle, the picture being 1 across): the owner says how much of the pictured sphere the body
 * itself fills (`bodyShare`, see `globeShare`).
 */
const TORN_STRETCH = 0.5;
const TORN_FAR = 0.3;
const TORN_THREAD = 9;
const TORN_SWELL = 0.3;
const TORN_ROOM = 2.2;
/** The share of its going during which the body is not yet drawn into a thread. */
const TORN_HELD = 0.3;
/** What leaves a body that has no colour of its own for it (config/sectors.js `atmosphere`). */
const TORN_TINT = '#cfd8ff';

/**
 * The sheet's texture lookup (three.js's `map_fragment`), bent: the picture is read where each
 * point of the body was before it was drawn out, so the body's own surface stretches with it.
 * With every `torn*` at rest this is the plain lookup.
 */
const TORN_MAP = /* glsl */ `
    #ifdef USE_MAP
        // In the picture's own measure: the picture is -0.5..0.5, the sheet tornRoom times that.
        vec2 tornPoint = ( vMapUv - 0.5 ) * tornRoom;
        float tornOut = dot( tornPoint, tornToward ) - tornSlide;
        vec2 tornAcross = tornPoint - dot( tornPoint, tornToward ) * tornToward;
        // Drawn out along the line to the hole, the near end more than the far one...
        float tornSide = smoothstep( -tornBody, tornBody, tornOut / ( 1.0 + 0.6 * tornAmount ) );
        float tornFrom = tornOut / ( 1.0 + mix( tornFar, tornAmount, tornSide ) );
        // ...and thinner for it, most of all at the end that leads: an egg, then a tear, then a thread.
        float tornLead = max( tornFrom, 0.0 ) / tornBody;
        float tornThin = sqrt( 1.0 + 0.5 * tornAmount ) * ( 1.0 + 1.6 * tornAmount * tornLead * tornLead / ( tornLead + 0.6 ) ) * tornPinch;
        vec2 tornSource = ( tornToward * tornFrom + tornAcross * tornThin ) / tornSwell + 0.5;
        float tornInside = step( 0.0, tornSource.x ) * step( tornSource.x, 1.0 ) * step( 0.0, tornSource.y ) * step( tornSource.y, 1.0 );
        vec4 sampledDiffuseColor = texture2D( map, clamp( tornSource, 0.0, 1.0 ) ) * tornInside;
        // The side the hole is on is lit by what is being torn off it; the rest goes dull.
        sampledDiffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.72, 0.5, 0.44 ), tornDark ) * ( 1.0 + 0.7 * tornLift * tornSide );
        // Its air, lifting off: a glow along its edge, deepest on the side the hole is on. Light only (no alpha).
        float tornRadius = length( tornSource - 0.5 ) / tornBody;
        float tornDepth = tornRadius < 0.97 ? 0.06 : 0.03 + 0.07 * tornLift * tornSide;
        float tornHaze = exp( -pow( ( tornRadius - 0.97 ) / tornDepth, 2.0 ) ) * ( 0.25 + 0.75 * tornSide ) * tornLift;
        sampledDiffuseColor.rgb += tornTint * tornHaze * 0.22;
        // It fades as it goes, and before the sheet's own edge.
        sampledDiffuseColor *= tornLeft * smoothstep( 0.5 * tornRoom, 0.36 * tornRoom, length( tornPoint ) );
        diffuseColor *= sampledDiffuseColor;
    #endif
`;
const TORN_UNIFORMS = /* glsl */ `
    uniform vec2 tornToward;
    uniform float tornAmount;
    uniform float tornFar;
    uniform float tornPinch;
    uniform float tornSwell;
    uniform float tornSlide;
    uniform float tornDark;
    uniform float tornLift;
    uniform float tornLeft;
    uniform float tornRoom;
    uniform float tornBody;
    uniform vec3 tornTint;
`;

export class Impostor {
    /** While true no impostor takes a new picture (for measuring what the pictures cost: xr/vrBenchmark.js). */
    static frozen = false;

    /**
     * @param {number} layer the three.js layer the model's meshes are on (see `hideFromMainCameras`)
     * @param {number | null} [pictureSize] pixels along the picture's side, whatever the model's
     *        size in the sky: for one that grows from a dot to half the sky in a second (a planet
     *        a show flies past), which would otherwise be given a new texture every few frames
     */
    constructor(layer, pictureSize = null) {
        this.layer = layer;
        this.pictureSize = pictureSize;
        this.camera = new THREE.PerspectiveCamera(30, 1, 1, 10);
        this.camera.layers.set(layer);
        this.target = null;
        // The picture is drawn over a transparent background, which leaves its colours already
        // multiplied by their alpha: blend it as such.
        this.material = new THREE.MeshBasicMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.OneFactor,
            blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        });
        /** How the body is being torn by a black hole (see `tear`); at rest, the picture is shown as it is. */
        this.torn = {
            tornToward: { value: new THREE.Vector2(1, 0) }, tornAmount: { value: 0 }, tornFar: { value: 0 }, tornPinch: { value: 1 }, tornSwell: { value: 1 }, tornSlide: { value: 0 },
            tornDark: { value: 0 }, tornLift: { value: 0 }, tornLeft: { value: 1 }, tornRoom: { value: 1 }, tornBody: { value: 0.5 / MARGIN }, tornTint: { value: new THREE.Color(TORN_TINT) },
        };
        /** Nothing is drawn of a body that has been torn away altogether. */
        this.gone = false;
        /** How much of the pictured sphere's radius the body itself fills (the owner sets it: `globeShare`). */
        this.bodyShare = 1;
        this.bodyEdge = 0.5 / MARGIN;
        this.material.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, this.torn);
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>\n${TORN_UNIFORMS}`)
                .replace('#include <map_fragment>', TORN_MAP);
        };
        /** The sheet. Add it to the scene; give it the model's parent so both share a frame. */
        this.mesh = new THREE.Mesh(sheetGeometry, this.material);
        this.mesh.visible = false;
        /** Set whenever the sheet was drawn: lets the owner skip refreshes while it is out of view. */
        this.seen = false;
        /** The timer of a picture waiting to be taken between two headset frames, or null. */
        this.pending = null;
        this.mesh.onBeforeRender = () => { this.seen = true; };
    }

    /** Puts every mesh under `root` on this impostor's layer, where the main cameras do not look. */
    hideFromMainCameras(root) {
        root.traverse((node) => node.layers.set(this.layer));
    }

    /**
     * Aims the camera and the sheet at a sphere holding the model.
     * @param {THREE.Vector3} eye the viewer's eye (world)
     * @param {THREE.Vector3} centre the sphere's centre (world)
     * @param {number} radius the sphere's radius
     * @param {THREE.Object3D} parent the sheet's parent, whose world matrix is up to date
     */
    aim(eye, centre, radius, parent) {
        const { camera, mesh } = this;
        const distance = eye.distanceTo(centre);
        const reach = radius * MARGIN;
        const halfAngle = Math.min(MAX_HALF_ANGLE, Math.asin(Math.min(1, reach / distance)));
        camera.position.copy(eye);
        camera.lookAt(centre);
        camera.fov = THREE.MathUtils.radToDeg(2 * halfAngle);
        camera.near = Math.max(distance * 0.01, distance - reach);
        camera.far = distance + reach;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();

        mesh.position.copy(centre);
        parent.worldToLocal(mesh.position);
        mesh.quaternion.copy(camera.quaternion);
        // (Bigger than the picture while the body is being torn: see `tear`. Nothing of it once it is gone.)
        mesh.scale.setScalar(this.gone ? 0 : 2 * distance * Math.tan(halfAngle) * this.torn.tornRoom.value);
        this.halfAngle = halfAngle;
        // Where the body's own edge is in the picture, from the picture's middle (the picture is 1 across; it is flat, so angles go by their tangents).
        this.bodyEdge = (0.5 * Math.tan(Math.asin(Math.min(0.999, (radius * this.bodyShare) / distance)))) / Math.tan(halfAngle);
    }

    /**
     * A black hole is pulling the body in. Call after `aim`, every frame it is so (and once with
     * `falling` 0 when it is over).
     * @param {THREE.Vector3} toHole unit direction of the hole in the sky (world)
     * @param {number} falling 0..1 how far the body has been drawn out towards it
     * @param {number} gone 0..1 how far it has been torn away altogether (1: nothing is drawn)
     * @param {string | null} [tint] the colour of what the hole draws off it (its air, its cloud)
     */
    tear(toHole, falling, gone, tint = null) {
        const { torn, mesh } = this;
        const atRest = falling <= 0 && gone <= 0;
        if (atRest && torn.tornRoom.value === 1) return;
        // The hole's direction as the sheet sees it: across its face.
        const across = scratchToward.copy(toHole).applyQuaternion(scratchTurn.copy(mesh.quaternion).invert());
        const length = Math.hypot(across.x, across.y);
        if (length > 0.02) torn.tornToward.value.set(across.x / length, across.y / length);
        const sideways = Math.min(1, length * 2.5);
        // Falling in, it is drawn out slowly at first; once the hole has it, faster and faster, into a thread that slides away.
        // (Not at once: for the first of that time it is seen coming apart where it is - effects/planetBreakup.js.)
        const late = Math.max(0, (gone - TORN_HELD) / (1 - TORN_HELD));
        const going = late * late;
        const egg = TORN_STRETCH * falling ** 1.6;
        torn.tornAmount.value = (egg + TORN_THREAD * going) * sideways;
        // (The end away from the hole is drawn out too, but is not what goes first: it follows.)
        torn.tornFar.value = TORN_FAR * egg * (1 - gone) * sideways;
        torn.tornPinch.value = 1 + 5 * going * sideways;
        torn.tornSwell.value = 1 + TORN_SWELL * (falling + 4 * going) * (1 - sideways);
        torn.tornSlide.value = 0.5 * TORN_ROOM * going * sideways;
        torn.tornDark.value = 0.4 * falling;
        torn.tornLift.value = falling * Math.max(0, 1 - gone / TORN_HELD);
        torn.tornLeft.value = (1 - late) ** 1.5;
        torn.tornTint.value.set(tint ?? TORN_TINT);
        torn.tornBody.value = this.bodyEdge;
        this.gone = gone >= 1;
        const room = atRest ? 1 : TORN_ROOM;
        if (room !== torn.tornRoom.value) {
            mesh.scale.multiplyScalar(room / torn.tornRoom.value);
            torn.tornRoom.value = room;
        }
    }

    /**
     * Takes the picture: draws the model's layer of `scene` into the texture. Call after `aim`.
     * In a headset session it is taken a moment later, between this frame and the next.
     */
    refresh(gl, scene) {
        if (Impostor.frozen && this.ready) return;
        if (!gl.xr.isPresenting) {
            this.#draw(gl, scene);
            return;
        }
        if (this.pending) return;
        const pending = setTimeout(() => {
            if (this.pending !== pending) return;
            this.pending = null;
            this.#draw(gl, scene);
        }, 0);
        this.pending = pending;
    }

    #draw(gl, scene) {
        const size = this.pictureSize ?? THREE.MathUtils.clamp(Math.round(THREE.MathUtils.radToDeg(2 * this.halfAngle) * PIXELS_PER_DEGREE), MIN_SIZE, MAX_SIZE);
        const target = this.#targetOfSize(gl, size);

        // Drawn with this impostor's own camera, and without disturbing what the renderer was
        // set up to draw next, or its count of what the last frame drew.
        const presenting = gl.xr.isPresenting;
        const xrEnabled = gl.xr.enabled;
        const previousTarget = gl.getRenderTarget();
        const previousAlpha = gl.getClearAlpha();
        const { calls, triangles, points, lines } = gl.info.render;
        gl.getClearColor(scratchColor);
        gl.xr.enabled = false;
        gl.setRenderTarget(target);
        gl.setClearColor(0x000000, 0);
        gl.clear();
        gl.render(scene, this.camera);
        // Between a headset's frames its buffer must be left alone, even to bind it: three.js
        // sets it up again at the start of the next frame.
        if (!presenting) gl.setRenderTarget(previousTarget);
        gl.setClearColor(scratchColor, previousAlpha);
        gl.xr.enabled = xrEnabled;
        Object.assign(gl.info.render, { calls, triangles, points, lines });

        this.mesh.visible = true;
        this.seen = false;
    }

    /** Whether a picture has been taken yet. */
    get ready() {
        return this.mesh.visible;
    }

    /** Frees the texture (the next refresh makes a new one). */
    release() {
        this.pending = null;
        this.target?.dispose();
        this.target = null;
        this.material.map = null;
        this.mesh.visible = false;
    }

    dispose() {
        this.release();
        this.material.dispose();
    }

    #targetOfSize(gl, size) {
        // Sizes within a quarter of each other share a texture: the model's angular size creeps
        // as the ship moves, and reallocating for every pixel of it would stutter.
        if (this.target && Math.abs(this.target.width - size) <= this.target.width * 0.25) return this.target;
        this.target?.dispose();
        // Colours brighter than 1 (an accretion disc, a star) must survive for the bloom and
        // tone mapping that follow, where the GPU can render to such a texture.
        const floatTargets = gl.extensions.has('EXT_color_buffer_float') || gl.extensions.has('EXT_color_buffer_half_float');
        this.target = new THREE.WebGLRenderTarget(size, size, {
            type: floatTargets ? THREE.HalfFloatType : THREE.UnsignedByteType,
            samples: size <= MULTISAMPLED_UP_TO ? 4 : 0,
            generateMipmaps: false,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
        });
        this.material.map = this.target.texture;
        this.material.needsUpdate = true;
        return this.target;
    }
}

const scratchSphere = new THREE.Sphere();
const scratchInverse = new THREE.Matrix4();

/**
 * A sphere round everything under `root`, in `root`'s own frame (before its position and
 * scale): the centre of the meshes' bounding boxes, out to the farthest mesh's bounding sphere.
 */
export function localBoundingSphere(root, out = new THREE.Sphere()) {
    root.updateWorldMatrix(true, true);
    scratchInverse.copy(root.matrixWorld).invert();
    const box = new THREE.Box3();
    const spheres = [];
    root.traverse((node) => {
        if (!node.isMesh) return;
        if (!node.geometry.boundingSphere) node.geometry.computeBoundingSphere();
        const sphere = node.geometry.boundingSphere.clone().applyMatrix4(node.matrixWorld).applyMatrix4(scratchInverse);
        spheres.push(sphere);
        box.union(sphere.getBoundingBox(new THREE.Box3()));
    });
    box.getCenter(out.center);
    out.radius = 0;
    for (const sphere of spheres) out.radius = Math.max(out.radius, sphere.center.distanceTo(out.center) + sphere.radius);
    return out;
}

const scratchSize = new THREE.Vector3();

/**
 * How much of `sphere` (localBoundingSphere of `root`) the body under `root` really fills, 0..1,
 * taking the body for a globe: the widest of its meshes' boxes. (A mesh's bounding sphere, as
 * a model file gives it, reaches the corners of that box - well outside a globe.)
 */
export function globeShare(root, sphere) {
    root.updateWorldMatrix(true, true);
    const rootScale = root.matrixWorld.getMaxScaleOnAxis();
    let radius = 0;
    root.traverse((node) => {
        if (!node.isMesh) return;
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        // The box as the mesh has it, whichever way the mesh is turned: only its size matters.
        node.geometry.boundingBox.getSize(scratchSize);
        radius = Math.max(radius, (Math.max(scratchSize.x, scratchSize.y, scratchSize.z) / 2) * (node.matrixWorld.getMaxScaleOnAxis() / rootScale));
    });
    return radius > 0 && sphere.radius > 0 ? Math.min(1, radius / sphere.radius) : 1;
}

/** `sphere` (in `object`'s frame) in world space. Assumes `object` is scaled evenly. */
export function sphereToWorld(sphere, object, out = scratchSphere) {
    out.center.copy(sphere.center).applyMatrix4(object.matrixWorld);
    out.radius = sphere.radius * object.matrixWorld.getMaxScaleOnAxis();
    return out;
}
