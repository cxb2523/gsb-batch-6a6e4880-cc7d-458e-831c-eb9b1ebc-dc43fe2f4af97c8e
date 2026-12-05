#!/usr/bin/env node
// Pure-logic acceptance tests for the shadow fit and bloom curves shared by env.js and main.js.
// No browser, no network, no dependencies:  node skills/threejs-scene/acceptance/unit.mjs
//
// The behaviours the starter has to hold:
//   1. a damped orbit (sub-step camera wobble) does not change the frustum every frame, which
//      is what makes shadow edges swim;
//   2. the fit is a pure function of the view, so a vantage always gets the same frustum (a
//      recorded tour and a manual switch end with the same shadows);
//   3. changing the quality tier (shadow map size) moves neither the frustum nor its centre,
//      so a running preset blend is untouched and the shadow does not jump;
//   4. bloom is a pure function of the live night value, exact at both ends of a blend.
import assert from 'node:assert/strict';
import {
  bloomFor, BLOOM_DAY, BLOOM_NIGHT, quantizeHalf, snapToTexel, shadowFit, SHADOW_STEP_RATIO,
} from '../assets/starter/transition.mjs';

let checks = 0;
const test = (name, fn) => {
  try { fn(); checks++; console.log(`ok  ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n  ${e.message}`); process.exitCode = 1; }
};
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const SCALE = 120;
const RATIO = SHADOW_STEP_RATIO;

// ------------------------------------------------------------------ bloom curve
test('bloom at a night of 0 is the day value, at 1 the night value', () => {
  const day = bloomFor(0), night = bloomFor(1);
  assert.ok(close(day.strength, BLOOM_DAY.strength) && close(day.threshold, BLOOM_DAY.threshold));
  assert.ok(close(night.strength, BLOOM_NIGHT.strength) && close(night.threshold, BLOOM_NIGHT.threshold));
  assert.equal(BLOOM_NIGHT.strength, 0.6, 'night bloom strength is the documented 0.6');
  assert.equal(BLOOM_NIGHT.threshold, 0.75, 'night bloom threshold is the documented 0.75');
});

test('bloom is monotone and continuous through a blend, with no tier dependence', () => {
  let prev = bloomFor(0).strength;
  for (let i = 0; i <= 1000; i++) {
    const n = i / 1000;
    const b = bloomFor(n);
    assert.ok(b.strength >= prev - 1e-12, `strength dipped at night ${n}`);
    assert.ok(b.threshold <= BLOOM_DAY.threshold + 1e-12, `threshold rose above the day value at ${n}`);
    prev = b.strength;
  }
  assert.deepEqual(bloomFor(0.5), bloomFor(0.5));
});

test('bloom clamps out-of-range and NaN night values instead of jumping', () => {
  assert.deepEqual(bloomFor(-3), bloomFor(0));
  assert.deepEqual(bloomFor(2.5), bloomFor(1));
  assert.deepEqual(bloomFor(NaN), bloomFor(0));
});

// ------------------------------------------------------------------ ladder frustum
test('a fit is on the geometric ladder and covers the desired size', () => {
  const first = shadowFit({ distance: 21.5, scale: SCALE, mapSize: 4096 });
  const k = Math.round(Math.log(first.half / SCALE) / Math.log(RATIO));
  assert.ok(close(first.half, SCALE * RATIO ** k, 1e-9), 'is an rung of the ladder anchored at scale');
  assert.ok(first.half >= first.desired - 1e-9, 'never crops the view');
  assert.ok(first.half >= SCALE * 0.25 * 0.999, 'respects the minimum');
});

test('a damped orbit does not retune the frustum every frame', () => {
  const { half } = shadowFit({ distance: 21.5, scale: SCALE, mapSize: 4096 });
  const seen = [];
  for (let i = 0; i < 600; i++) {
    const distance = 21.5 + 0.35 * Math.sin(i * 0.11);   // sub-metre damping wobble, ~2%
    const fit = shadowFit({ distance, scale: SCALE, mapSize: 4096 });
    if (fit.half !== half) seen.push({ i, from: half, to: fit.half, desired: fit.desired });
  }
  assert.equal(seen.length, 0, `frustum changed ${seen.length} times during a settled orbit: ${JSON.stringify(seen.slice(0, 4))}`);
});

test('a push-in retunes the frustum in small ladder steps, never frame after frame', () => {
  const changes = [];
  let last = null;
  for (let i = 0; i <= 300; i++) {
    const distance = 140 - (140 - 21.5) * (i / 300);   // push in over 5 seconds at 60 fps
    const fit = shadowFit({ distance, scale: SCALE, mapSize: 4096 });
    assert.ok(fit.half >= fit.desired - 1e-9, 'covers the view at every step');
    if (fit.half !== last) {
      if (last !== null) {
        const k = Math.round(Math.log(fit.half / last) / Math.log(RATIO));
        assert.ok(close(fit.half / last, RATIO ** k, 1e-9), 'one or more whole rungs');
        assert.ok(changes[changes.length - 1].i !== i - 1, 'never two changes in consecutive frames');
      }
      changes.push({ i, from: last, to: fit.half });
      last = fit.half;
    }
  }
  assert.ok(changes.length > 10, 'a 6x push-in does retune the frustum');
  assert.ok(changes.length <= 300 / 3, `expected a change every few frames at most, got ${changes.length}`);
});

test('the fit depends on the view only, so the same vantage always gives the same half', () => {
  for (const distance of [21.85, 34, 60, 10]) {
    assert.equal(shadowFit({ distance, scale: SCALE, mapSize: 4096 }).half, shadowFit({ distance, scale: SCALE, mapSize: 2048 }).half);
    assert.equal(shadowFit({ distance, scale: SCALE, mapSize: 4096 }).half, shadowFit({ distance, scale: SCALE, mapSize: 4096 }).half);
  }
});

// ------------------------------------------------------------------ tier changes
test('changing the shadow map size does not move the frustum or its centre', () => {
  const distance = 34;   // an aerial vantage
  const a = shadowFit({ distance, scale: SCALE, mapSize: 4096 });
  const b = shadowFit({ distance, scale: SCALE, mapSize: 2048 });
  const c = shadowFit({ distance, scale: SCALE, mapSize: 4096 });
  for (const [name, s] of [['2048', b], ['4096 again', c]]) {
    assert.equal(s.half, a.half, `frustum width changed at ${name}`);
    assert.equal(s.snapGrid, a.snapGrid, `snap grid changed at ${name}`);
    assert.equal(snapToTexel(12.34, s.snapGrid), snapToTexel(12.34, a.snapGrid), `shadow centre X moved at ${name}`);
    assert.equal(snapToTexel(-7.89, s.snapGrid), snapToTexel(-7.89, a.snapGrid), `shadow centre Z moved at ${name}`);
  }
  assert.ok(close(b.texel, (2 * a.half) / 2048));
  assert.ok(close(a.texel, (2 * a.half) / 4096));
});

test('the snap grid is the coarsest map texel, so it lands on whole texels of both tiers', () => {
  for (const distance of [21.5, 34, 60, 100]) {
    const fit = shadowFit({ distance, scale: SCALE, mapSize: 2048 });
    for (const mapSize of [2048, 4096]) {
      const texel = (2 * fit.half) / mapSize;
      const centre = snapToTexel(11.111, fit.snapGrid);
      assert.ok(close(centre / texel, Math.round(centre / texel), 1e-6),
        `centre ${centre} is not a whole ${mapSize} texel at distance ${distance}`);
    }
  }
});

test('a tier switch during a flying camera keeps the frustum attached to the view', () => {
  // the order main.js makes: env.update, then setQuality mid-blend; only the map changes
  const frames = [];
  for (let i = 0; i < 240; i++) {
    const distance = 21.5 + 8 * Math.sin(i * 0.02);
    const mapSize = i < 90 ? 4096 : i < 180 ? 2048 : 4096;
    frames.push({ i, mapSize, ...shadowFit({ distance, scale: SCALE, mapSize }) });
  }
  for (const i of [90, 180]) {
    const a = frames[i - 1], b = frames[i];
    if (a.half === b.half) {
      assert.equal(a.snapGrid, b.snapGrid, `snap grid changed at tier switch ${i}`);
      assert.equal(snapToTexel(7.7, a.snapGrid), snapToTexel(7.7, b.snapGrid), `centre moved at tier switch ${i}`);
    }
  }
});

test('quantizeHalf rejects a degenerate ladder', () => {
  assert.throws(() => quantizeHalf(10, { ratio: 1, floor: 1 }), /ratio/);
  assert.throws(() => quantizeHalf(10, { ratio: 1.1, floor: 0 }), /floor/);
});

console.log(`\n${checks} checks passed`);
