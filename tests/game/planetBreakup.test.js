import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { shatterGlobe } from '../../src/game/scene/effects/planetBreakup.js';

/**
 * A planet's globe cut into pieces of crust (scene/effects/planetBreakup.js `shatterGlobe`):
 * what the breaking-up of a planet in a black hole's pull is made from.
 */

const RADIUS = 3;
const MIDDLE = new THREE.Vector3(0.5, -1, 2);
/** A globe as a model has one: a sphere, not at the origin, with a seam of doubled vertices. */
const globe = () => new THREE.SphereGeometry(RADIUS, 32, 16).translate(MIDDLE.x, MIDDLE.y, MIDDLE.z);

/** The triangles of a geometry as arrays of vertex numbers. */
function trianglesOf(geometry) {
    const index = geometry.getIndex();
    const triangles = [];
    for (let corner = 0; corner < index.count; corner += 3) triangles.push([index.getX(corner), index.getX(corner + 1), index.getX(corner + 2)]);
    return triangles;
}

test('the cut globe is the same surface, where it was: nothing shows until it is made to break', () => {
    const source = globe();
    const { geometry, middle, radius, pieces } = shatterGlobe(source, 24);
    assert.ok(middle.distanceTo(MIDDLE) < 1e-6 && Math.abs(radius - RADIUS) < 1e-6);
    assert.ok(pieces > 12 && pieces <= 24);

    const position = geometry.getAttribute('position');
    const wall = geometry.getAttribute('wall');
    const point = new THREE.Vector3();
    const surface = trianglesOf(geometry).filter((triangle) => triangle.every((vertex) => wall.getX(vertex) === 0));
    assert.equal(surface.length, source.getIndex().count / 3, 'every triangle of the globe is there, once');
    for (let vertex = 0; vertex < position.count; vertex++) {
        const fromMiddle = point.fromBufferAttribute(position, vertex).distanceTo(MIDDLE);
        if (wall.getX(vertex) === 0) assert.ok(Math.abs(fromMiddle - RADIUS) < 1e-4, 'a surface vertex is on the globe');
        else assert.ok(fromMiddle <= RADIUS + 1e-4 && fromMiddle > RADIUS * 0.5, 'a wall goes down from the surface, not through the middle');
    }
    for (const name of ['normal', 'uv']) assert.equal(geometry.getAttribute(name).count, position.count, `${name} for every vertex`);
});

test('the pieces share no vertex, and each knows the point it turns about', () => {
    const { geometry, pieces } = shatterGlobe(globe(), 24);
    const centre = geometry.getAttribute('pieceCentre');
    const seed = geometry.getAttribute('pieceSeed');
    const keyOf = (vertex) => `${centre.getX(vertex)},${centre.getY(vertex)},${centre.getZ(vertex)}`;
    const seen = new Map();
    for (const triangle of trianglesOf(geometry)) {
        const key = keyOf(triangle[0]);
        assert.ok(triangle.every((vertex) => keyOf(vertex) === key), 'a triangle is all one piece');
        seen.set(key, [seed.getX(triangle[0]), seed.getY(triangle[0]), seed.getZ(triangle[0])]);
        assert.ok(triangle.every((vertex) => seed.getX(vertex) === seen.get(key)[0]), 'with one set of numbers of its own');
    }
    assert.equal(seen.size, pieces);
    const point = new THREE.Vector3();
    for (let vertex = 0; vertex < centre.count; vertex++) {
        const fromMiddle = point.fromBufferAttribute(centre, vertex).distanceTo(MIDDLE);
        assert.ok(fromMiddle > RADIUS * 0.5 && fromMiddle <= RADIUS, 'the point is in the piece, under its surface');
    }
});

test('every piece has walls all the way round, so no piece is paper', () => {
    const { geometry } = shatterGlobe(globe(), 24);
    const wall = geometry.getAttribute('wall');
    const centre = geometry.getAttribute('pieceCentre');
    const walled = new Set();
    const every = new Set();
    for (const triangle of trianglesOf(geometry)) {
        const key = `${centre.getX(triangle[0])},${centre.getY(triangle[0])}`;
        every.add(key);
        if (triangle.some((vertex) => wall.getX(vertex) > 0)) walled.add(key);
    }
    assert.equal(walled.size, every.size);
    const depths = new Set(Array.from(wall.array, (depth) => Math.round(depth * 100) / 100));
    assert.deepEqual([...depths].sort(), [0, 0.3, 1], 'surface, the top of a wall, its foot');
});

test('the same globe is cut the same way every time, and a globe without an index is cut too', () => {
    const first = shatterGlobe(globe(), 24).geometry;
    const second = shatterGlobe(globe(), 24).geometry;
    assert.deepEqual(Array.from(first.getIndex().array), Array.from(second.getIndex().array));
    assert.deepEqual(Array.from(first.getAttribute('pieceSeed').array), Array.from(second.getAttribute('pieceSeed').array));

    const soup = globe().toNonIndexed();
    const cut = shatterGlobe(soup, 24);
    const wall = cut.geometry.getAttribute('wall');
    assert.equal(trianglesOf(cut.geometry).filter((triangle) => triangle.every((vertex) => wall.getX(vertex) === 0)).length, soup.getAttribute('position').count / 3);
});

test('numbers a model stores as whole ones (a skinned globe\'s bones) are kept as they are', () => {
    const source = globe();
    const count = source.getAttribute('position').count;
    source.setAttribute('skinIndex', new THREE.BufferAttribute(Uint16Array.from({ length: count * 4 }, (_, at) => at % 3), 4));
    source.setAttribute('skinWeight', new THREE.BufferAttribute(Float32Array.from({ length: count * 4 }, (_, at) => (at % 4 === 0 ? 1 : 0)), 4));
    const { geometry } = shatterGlobe(source, 12);
    const bones = geometry.getAttribute('skinIndex');
    assert.ok(bones.array instanceof Uint16Array);
    assert.ok(Array.from(bones.array).every((bone) => bone === 0 || bone === 1 || bone === 2));
    assert.equal(geometry.getAttribute('skinWeight').count, geometry.getAttribute('position').count);
});
