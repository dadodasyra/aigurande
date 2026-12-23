import assert from 'node:assert/strict';
import { test } from 'node:test';
import { area, bounds, contains, labelAngle, labelPoint, pathLength, samples } from '../public/geo.js';
import fixtures from './helpers/fixtures.js';

const { at } = fixtures, shape = corners => corners.map(([x, y]) => at(x, y));
const near = (value, expected, share = 0.005) => assert.ok(Math.abs(value - expected) <= Math.abs(expected) * share, `${value}, expected ${expected}`);
const square = shape([[0, 0], [100, 0], [100, 100], [0, 100]]), L = shape([[0, 0], [100, 0], [100, 10], [10, 10], [10, 100], [0, 100]]); // an L: its centre of gravity is outside

test('length of a path', () => {
    near(pathLength(shape([[0, 0], [300, 400]])), 500);
    near(pathLength(shape([[0, 0], [100, 0], [100, 50]])), 150);
    near(pathLength([[48.8566, 2.3522], [43.2965, 5.3698]]), 661000); // Paris to Marseille
    assert.equal(pathLength([[48, 7]]), 0);
    assert.equal(pathLength([]), 0);
});
test('area of a zone, in both directions and with or without the closing point', () => {
    near(area(square), 10000);
    near(area([...square].reverse()), 10000);
    near(area([...square, square[0]]), 10000);
    near(area(L), 1900);
    assert.equal(area(square.slice(0, 2)), 0);
});
test('bounds are south, west, north, east', () => assert.deepEqual(bounds([[48, 7], [47, 9], [49, 8]]), [47, 7, 49, 9]));
test('inside or outside', () => {
    assert.equal(contains(square, ...at(50, 50)), true);
    for (const [x, y] of [[-1, 50], [101, 50], [50, -1], [50, 101]]) assert.equal(contains(square, ...at(x, y)), false, `${x}, ${y}`);
    assert.equal(contains(L, ...at(5, 90)), true);
    assert.equal(contains(L, ...at(50, 50)), false);
});
test('samples are spread inside the shape, whatever its proportions', () => {
    near(samples(square).length, 400, 0.1);
    near(samples(L).length, 400 * 0.19, 0.4);
    assert.ok(samples(L).every(p => contains(L, ...p)));
    for (const thin of [shape([[0, 0], [1000, 0], [1000, 1], [0, 1]]), shape([[0, 0], [1, 0], [1, 1000], [0, 1000]])]) {
        const { length } = samples(thin);
        assert.ok(length >= 100 && length <= 2000, `${length} samples in a thin strip`);
    }
    assert.deepEqual(samples([[48, 7], [48, 7], [48, 7]]), []); // no surface at all, and no endless loop
});
test('the name of a zone is written inside it', () => {
    const [lat, lng] = labelPoint(square), middle = at(50, 50);
    near(lat, middle[0], 1e-7); near(lng, middle[1], 1e-7);
    assert.ok(contains(L, ...labelPoint(L)));
    assert.deepEqual(labelPoint([[48, 7], [48, 7], [48, 7]]), [48, 7]);
});
test('it follows the longest side and stays readable', () => {
    assert.equal(labelAngle(shape([[0, 0], [100, 0], [100, 20], [0, 20]])), 0);
    assert.equal(labelAngle(shape([[0, 0], [100, 100], [90, 110], [-10, 10]])), -45); // goes up: anticlockwise on screen
    assert.equal(labelAngle(shape([[0, 0], [100, -100], [110, -90], [10, 10]])), 45);
    for (let turn = 0; turn < 360; turn += 15) {
        const [x, y] = [100 * Math.cos(turn * Math.PI / 180), 100 * Math.sin(turn * Math.PI / 180)], angle = labelAngle(shape([[0, 0], [x, y], [x + 1, y + 1]]));
        assert.ok(angle > -91 && angle <= 90, `${angle}° for a side at ${turn}°`);
    }
});
