'use strict';

// Regression coverage for the container-resize alignment contract implemented in app.js:
// when bin dimensions change, every placed item is clamped to the NEW boundaries first,
// and the resulting layout is what validation / red alerts / slider ranges are derived from.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Item, Packer } = require('../packer.js');
const Units = require('../units.js');

function makeItem(dims = [6, 8, 10], rotation = 0) {
    const item = new Item('resize-' + Math.random().toString(36).slice(2, 8), 'Box', ...dims);
    item.setRotation(rotation);
    return item;
}

test('clampItemToBin pulls an item beyond the new far edge back to the boundary', () => {
    const item = makeItem([6, 8, 10]);
    item.x = 14; item.y = 0; item.z = 0; // was valid in a 20-wide bin
    Packer.clampItemToBin(item, 10, 15, 20);
    assert.deepEqual([item.x, item.y, item.z], [4, 0, 0]); // 10 - rw6
});

test('clampItemToBin leaves positions already inside the new bounds untouched', () => {
    const item = makeItem([7.5, 17, 23.5]);
    item.x = 0; item.y = 0; item.z = 0;
    Packer.clampItemToBin(item, 40, 25, 30);
    assert.deepEqual([item.x, item.y, item.z], [0, 0, 0]);

    item.x = 10; item.y = 3; item.z = 2;
    Packer.clampItemToBin(item, 40, 25, 30);
    assert.deepEqual([item.x, item.y, item.z], [10, 3, 2]);
});

test('clampItemToBin collapses axes whose rotated extent exceeds the new bin size and validation flags OOB', () => {
    const item = makeItem([6, 8, 10]); // rh = 8 at rotation 0
    item.y = 12; // was stacked high in a 20-tall bin
    Packer.clampItemToBin(item, 20, 6, 20); // height shrinks below the item
    assert.equal(item.y, 0, 'oversized axis collapses to origin');
    const result = Packer.validatePackingResult([item], 20, 6, 20);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.type === 'OUT_OF_BOUNDS' && e.item === item));
});

test('clamping two items into a shrunk bin can create overlaps that validation reports', () => {
    const a = makeItem([6, 8, 10]);
    const b = makeItem([6, 8, 10]);
    a.x = 0; b.x = 6; // adjacent in a 20-wide bin
    Packer.clampItemToBin(a, 7, 15, 20);
    Packer.clampItemToBin(b, 7, 15, 20);
    assert.equal(a.x, 0);
    assert.equal(b.x, 1, 'second item clamped to 7 - 6');
    const result = Packer.validatePackingResult([a, b], 7, 15, 20);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(e => e.type === 'OVERLAP'));
    // The alert's invalid-id set must include both clamped items (red highlight count).
    const ids = new Set();
    for (const error of result.errors) {
        if (error.item) ids.add(error.item.id);
        if (error.itemA) ids.add(error.itemA.id);
        if (error.itemB) ids.add(error.itemB.id);
    }
    assert.equal(ids.size, 2);
});

test('clamp respects non-zero rotations and their swapped extents', () => {
    const item = makeItem([10, 20, 30], 1); // rot1 -> [W, D, H] = [10, 30, 20]
    assert.deepEqual([item.rw, item.rh, item.rd], [10, 30, 20]);
    item.x = 50; item.y = 50; item.z = 50;
    Packer.clampItemToBin(item, 12, 25, 22);
    assert.deepEqual([item.x, item.y, item.z], [2, 0, 2],
        'x: 12-10=2, y: 25-30 negative -> 0, z: 22-20=2');
});

test('coordinate slider max is the new-bin minus rotated extent converted in the active unit', () => {
    // Mirrors updateManualSliderBounds() in app.js.
    const item = makeItem([6, 8, 10]);
    const sliderMax = (binDimCm, extentCm, unit) =>
        Units.formatCleanNumber(Math.max(0, Units.toDisplayLength(binDimCm - extentCm, unit)), 4);
    assert.equal(sliderMax(20, item.rw, 'cm'), '14');
    assert.equal(sliderMax(20, item.rw, 'mm'), '140');
    assert.equal(sliderMax(20, item.rw, 'm'), '0.14');
    assert.equal(sliderMax(20, item.rw, 'in'), Units.formatCleanNumber(14 / 2.54, 4));
    assert.equal(sliderMax(20, item.rw, 'ft'), Units.formatCleanNumber(14 / 30.48, 4));
    // Shrunk below the extent -> max collapses to 0 instead of a stale positive range.
    assert.equal(sliderMax(6, item.rh, 'cm'), '0');
    assert.equal(sliderMax(6, item.rh, 'mm'), '0');
});

test('free-precision slider step keeps fractional converted coordinates representable', () => {
    // The app now sets step="any"; a coarse unit step must not be reused for coordinate sliders.
    for (const unit of ['cm', 'mm', 'm', 'in', 'ft']) {
        const spec = Units.getLengthSpec(unit);
        assert.equal(typeof spec.sliderStep, 'number'); // coarse step remains a unit spec for gizmo snapping helpers
    }
    // A fractional cm coordinate converted to mm is an exact tenths value and must survive
    // formatting at 4 decimals (the value assigned to the step=any range).
    const yCm = 11.5;
    const yMm = Units.toDisplayLength(yCm, 'mm');
    assert.equal(Units.formatCleanNumber(yMm, 4), '115');
    // Inch conversion of 10 cm used to be snapped to the 0.5 in grid (3.937 -> 4);
    // with free precision the assigned value is the full converted number.
    assert.equal(Units.formatCleanNumber(Units.toDisplayLength(10, 'in'), 4), '3.937');
});
