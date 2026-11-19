// Builds the raycast acceleration tree (three-mesh-bvh) for a loaded model's geometry.
//
// Call this instead of `geometry.computeBoundsTree()`. That method only exists once
// CanvasProvider has added it to the BufferGeometry class the model was built from; when it is
// missing (for example two copies of three ended up in the page), calling it throws inside the
// <Canvas> and takes the whole page down with it. The tree only makes clicks and hovers faster,
// so a model whose tree cannot be built must still be drawn: this never throws.

import { computeBoundsTree } from 'three-mesh-bvh';

let warned = false;

export function ensureBoundsTree(geometry) {
    if (!geometry || geometry.boundsTree) return;
    try {
        computeBoundsTree.call(geometry);
    } catch (error) {
        if (!warned) {
            warned = true;
            console.warn('Bounds tree not built; raycasts on this model fall back to the slow path.', error);
        }
    }
}
