import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { viewPose } from './viewPose.js';

/**
 * A station being taken, and a station held, as a show puts it (World `captureMarks`; the
 * story before a battle royale uses it, modes/battleRoyale/introStage.js): a ring round the
 * station that fills clockwise from the top, in the colour of the side that is taking it, and
 * once it is whole the word for it under the ring. It is drawn over whatever it surrounds,
 * always facing the eye.
 *
 * A mark is `{ position, radius, progress, taken, color, label }`: where the station is and
 * the ring's radius (metres), how far round the ring has filled (0..1), how far the word has
 * come up (0..1), the side's colour and the word. One ring and one word each: two draw calls.
 */

/** Most marks drawn at once. */
const MAX_MARKS = 4;
/** The word's picture: pixels, and its size against the ring's radius ([width, height], and how far under the middle it sits). */
const LABEL_PIXELS = [512, 128];
const LABEL_SIZE = [1.9, 0.475];
const LABEL_BELOW = 1.42;
const LABEL_FONT = '700 76px "PingFang SC", "Microsoft YaHei", Orbitron, sans-serif';

const vertexShader = /* glsl */ `
    varying vec2 vPoint;
    void main() {
        vPoint = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
`;

/** The ring: a faint track all the way round, the filled part bright, a spark where the filling has got to, and a soft glow inside once it is whole. */
const fragmentShader = /* glsl */ `
    uniform vec3 tint;
    uniform float progress;
    uniform float taken;
    varying vec2 vPoint;
    void main() {
        float r = length( vPoint );
        // 0 at the top, growing clockwise to 1.
        float turn = fract( atan( vPoint.x, vPoint.y ) / 6.2831853 + 1.0 );
        float track = exp( -pow( ( r - 0.9 ) / 0.012, 2.0 ) );
        float band = exp( -pow( ( r - 0.9 ) / 0.035, 2.0 ) );
        float filled = step( turn, progress );
        float head = exp( -pow( ( turn - progress ) * 40.0, 2.0 ) ) * step( progress, 0.999 ) * step( 0.001, progress );
        float glow = taken * ( 0.1 * smoothstep( 0.9, 0.2, r ) + 0.35 * exp( -pow( ( r - 0.9 ) / 0.09, 2.0 ) ) );
        float light = track * 0.28 + band * filled * ( 1.5 + taken ) + band * head * 2.5 + glow;
        vec3 color = mix( tint, vec3( 1.0 ), 0.35 * band * filled ) * light;
        gl_FragColor = vec4( color, 1.0 );
    }
`;

/** The word, drawn once for each word and colour: light letters with a dark edge, to read over a planet as over the dark. */
function drawLabel(canvas, text, color) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 12;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    // Never wider than the picture.
    const width = Math.min(canvas.width - 24, ctx.measureText(text).width);
    ctx.strokeText(text, canvas.width / 2, canvas.height / 2, width);
    ctx.fillStyle = color;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2, width);
}

function createMark() {
    const ring = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.ShaderMaterial({
            uniforms: { tint: { value: new THREE.Color() }, progress: { value: 0 }, taken: { value: 0 } },
            vertexShader,
            fragmentShader,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        }),
    );
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = LABEL_PIXELS;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    for (const mesh of [ring, label]) {
        mesh.frustumCulled = false;
        mesh.renderOrder = 900;
        mesh.visible = false;
    }
    return { ring, label, canvas, texture, drawn: '' };
}

/** @param {{ session: import('../state/GameSession.js').GameSession }} props */
export default function CaptureMarksLayer({ session }) {
    const { group, marks } = useMemo(() => {
        const made = Array.from({ length: MAX_MARKS }, createMark);
        const holder = new THREE.Group();
        for (const mark of made) holder.add(mark.ring, mark.label);
        return { group: holder, marks: made };
    }, []);
    useEffect(() => () => {
        for (const mark of marks) {
            mark.ring.geometry.dispose();
            mark.ring.material.dispose();
            mark.label.geometry.dispose();
            mark.label.material.dispose();
            mark.texture.dispose();
        }
    }, [marks]);

    useFrame(() => {
        const wanted = session.world.captureMarks;
        marks.forEach((mark, index) => {
            const shown = index < wanted.length ? wanted[index] : null;
            mark.ring.visible = Boolean(shown);
            mark.label.visible = Boolean(shown) && shown.taken > 0 && Boolean(shown.label);
            if (!shown) return;
            const { ring, label } = mark;
            ring.position.copy(shown.position);
            ring.quaternion.copy(viewPose.quaternion);
            ring.scale.setScalar(shown.radius / 0.9);
            ring.material.uniforms.tint.value.set(shown.color);
            ring.material.uniforms.progress.value = shown.progress;
            ring.material.uniforms.taken.value = shown.taken;
            if (!label.visible) return;
            const key = `${shown.label}|${shown.color}`;
            if (key !== mark.drawn) {
                mark.drawn = key;
                drawLabel(mark.canvas, shown.label, shown.color);
                mark.texture.needsUpdate = true;
            }
            // Under the ring, as the eye has "under".
            label.quaternion.copy(viewPose.quaternion);
            label.position.set(0, -LABEL_BELOW * shown.radius, 0).applyQuaternion(viewPose.quaternion).add(shown.position);
            label.scale.set(LABEL_SIZE[0] * shown.radius, LABEL_SIZE[1] * shown.radius, 1);
            label.material.opacity = shown.taken;
        });
    });

    return <primitive object={group} />;
}
