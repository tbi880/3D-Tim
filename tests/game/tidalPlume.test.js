import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { STAR_SYSTEM } from '../../src/game/config/battleRoyale.js';
import { SECTORS } from '../../src/game/config/sectors.js';
import { holeDirection } from '../../src/game/modes/battleRoyale/planetFall.js';
import { nearestBody, plumeCourse } from '../../src/game/scene/effects/tidalPlume.js';

/**
 * The course of what a black hole draws off a planet, across the sky of the place the planet
 * is seen from (scene/effects/tidalPlume.js): from the planet to the hole along the great
 * circle between them, as wide as the planet where it leaves it and a thread where it arrives.
 */

const degrees = (radians) => (radians * 180) / Math.PI;

/** The course at one of the battle royale's planets, as the scene lays it. */
function courseAt(planet) {
    const sector = SECTORS[planet.sectorId];
    const body = nearestBody(sector.backdrop);
    const toPlanet = new Vector3().fromArray(body.direction).normalize();
    const toHole = holeDirection(planet.sectorId);
    return { body, toPlanet, toHole, course: plumeCourse({ toPlanet, toHole, radiusKm: body.radiusKm, distanceKm: body.distanceKm }) };
}

test('the body a hole is seen tearing at is the one that fills most of the sky', () => {
    const veil = nearestBody(SECTORS.veil.backdrop);
    assert.equal(veil.model, 'planets/purplePlanet-transformed.glb', 'not the giant far behind it');
    assert.equal(nearestBody([]), null);
    assert.equal(nearestBody(undefined), null);
});

test('every planet that can fall in has a stream, and a colour for it', () => {
    for (const planet of STAR_SYSTEM.planets) {
        const { body, course } = courseAt(planet);
        assert.ok(course, `${planet.id}: the hole is not hidden behind the planet`);
        assert.match(body.atmosphere, /^#[0-9a-f]{6}$/, `${planet.id}: what is drawn off it has a colour`);
    }
});

test('the stream runs from the planet to the hole along the great circle between them', () => {
    for (const planet of STAR_SYSTEM.planets) {
        const { toPlanet, toHole, course } = courseAt(planet);
        const { stations, normal, sweep } = course;
        assert.ok(Math.abs(sweep - toPlanet.angleTo(toHole)) < 1e-9);
        assert.ok(stations[0].direction.angleTo(toPlanet) < 1e-6, `${planet.id}: it starts at the planet's middle`);
        assert.equal(stations[0].along, 0);
        const last = stations.at(-1);
        assert.ok(degrees(last.direction.angleTo(toHole)) < 3, `${planet.id}: it ends at the hole`);
        assert.ok(last.along > 0.95 && last.along < 1);
        let before = stations[0];
        for (const station of stations) {
            assert.ok(Math.abs(station.direction.length() - 1) < 1e-9);
            assert.ok(Math.abs(station.direction.dot(normal)) < 1e-9, `${planet.id}: every station lies in the one plane`);
            assert.ok(station.along >= before.along, 'and they follow one another towards the hole');
            assert.ok(station.half > 0 && station.half < Math.PI / 2);
            before = station;
        }
        assert.ok(Math.abs(normal.length() - 1) < 1e-9);
    }
});

test('it leaves the whole face of the planet, and comes to the hole as a thread', () => {
    for (const planet of STAR_SYSTEM.planets) {
        const { body, course } = courseAt(planet);
        const { stations } = course;
        const planetHalf = Math.asin(body.radiusKm / body.distanceKm);
        // (Across the planet's middle the stream is as wide as the planet's disc is, seen flat on.)
        assert.ok(Math.abs(Math.tan(stations[0].half) - body.radiusKm / body.distanceKm) < 1e-9, `${planet.id}: as wide as the planet where it leaves`);
        assert.ok(stations[0].half <= planetHalf + 1e-9);
        assert.ok(degrees(stations.at(-1).half) < 1, `${planet.id}: a thread at the hole (${degrees(stations.at(-1).half).toFixed(2)} degrees)`);
        const widest = Math.max(...stations.map((station) => station.half));
        assert.ok(degrees(widest) < 45, `${planet.id}: it never takes half the sky (${degrees(widest).toFixed(1)} degrees)`);
    }
});

test('a hole that stands behind the planet, or straight opposite it, is handled', () => {
    const toPlanet = new Vector3(0, 0, -1);
    assert.equal(plumeCourse({ toPlanet, toHole: new Vector3(0.05, 0, -1).normalize(), radiusKm: 6000, distanceKm: 12000 }), null, 'behind it: nothing to draw across the sky');
    const opposite = plumeCourse({ toPlanet, toHole: new Vector3(0, 0, 1), radiusKm: 6000, distanceKm: 12000 });
    assert.ok(opposite, 'opposite it: some way round is chosen');
    for (const station of opposite.stations) {
        assert.ok(Number.isFinite(station.half) && Number.isFinite(station.direction.x + station.direction.y + station.direction.z));
    }
});
