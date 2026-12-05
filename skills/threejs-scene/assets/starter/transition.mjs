// Pure helpers shared by env.js and main.js. Nothing here touches three.js, so a plain Node
// script can test the two rules that keep preset blends, quality tiers and the frame loop in
// step: a shadow frustum that is a pure function of the current view, and bloom that is a
// function of the live night value rather than of a tier or of when a transition started.

export const BLOOM_DAY = { strength: 0.12, threshold: 0.9 };
export const BLOOM_NIGHT = { strength: 0.6, threshold: 0.75 };

/** Bloom strength and threshold for a night value in [0, 1]. Every preset blend sets
 *  U.uNight, so calling this once per frame keeps bloom on the same curve as the sky. */
export function bloomFor(night) {
  const n = Number.isFinite(night) ? Math.min(1, Math.max(0, night)) : 0;
  return {
    strength: BLOOM_DAY.strength + (BLOOM_NIGHT.strength - BLOOM_DAY.strength) * n,
    threshold: BLOOM_DAY.threshold + (BLOOM_NIGHT.threshold - BLOOM_DAY.threshold) * n,
  };
}

// Shadow fitting. A damped orbit changes the camera distance a hair every frame; retuning the
// frustum continuously means the texel size changes every frame and the shadow edges visibly
// swim. Instead every fit is one rung of a geometric ladder (each rung 6% wider than the last),
// so a settled or gently moving camera keeps one frustum and a push-in retunes it every few
// hundredths of a step, not every frame. The rungs are anchored at the scene scale, which makes
// the fit a pure function of the view and the scene size - no history - so the same camera
// position always yields the same frustum (a recorded tour and a manual switch end alike).
export const SHADOW_STEP_RATIO = 1.06;
export const SNAP_RESOLUTION = 2048;   // the coarsest map: snapping to its texels also lands on
                                       // whole texels of a finer map, so a tier change does not
                                       // shift the shadow centre

/** Round a frustum half-size up the geometric ladder anchored at `floor` (never crop the view).
 *  `ratio` > 1 is the rung spacing; the default 6% is about one pixel of change at the edge of
 *  a 1080p frame, below what reads as a jump. `floor` only places the ladder (rungs at
 *  floor * ratio**k for integer k); desired values below it are rounded up to the rung above. */
export function quantizeHalf(desired, { ratio = SHADOW_STEP_RATIO, floor = 1 } = {}) {
  if (!(ratio > 1)) throw new RangeError('ratio must be greater than 1');
  if (!(floor > 0)) throw new RangeError('floor must be positive');
  if (!(desired > 0)) throw new RangeError('desired must be positive');
  const k = Math.ceil(Math.log(desired / floor) / Math.log(ratio) - 1e-12);
  return floor * ratio ** k;
}

/** Snap a world coordinate to a whole texel, so the frustum centre never lands between
 *  texels (which is what makes shadow edges crawl as the camera moves). */
export function snapToTexel(value, texel) {
  if (!(texel > 0)) return value;
  return Math.round(value / texel) * texel;
}

/**
 * Fit the sun's orthographic frustum to the view.
 *   distance  camera to controls target, metres
 *   scale     rough scene size, metres
 *   mapSize   shadow map resolution (changes with the quality tier)
 * Returns { half, texel, snapGrid, desired }. `half` depends only on the view and the scene
 * scale, never on the map size or on earlier frames; `snapGrid` comes from the coarsest
 * supported map, so changing the tier re-allocates the map without moving the frustum.
 */
export function shadowFit({ distance, scale, mapSize, ratio = SHADOW_STEP_RATIO, min = scale * 0.25, max = scale * 4, snapResolution = SNAP_RESOLUTION }) {
  if (!(scale > 0)) throw new RangeError('scale must be positive');
  const desired = Math.min(max, Math.max(min, distance * 0.85));
  const half = quantizeHalf(desired, { ratio, floor: scale });
  const map = Math.max(1, mapSize);
  return {
    half,
    texel: (2 * half) / map,
    snapGrid: (2 * half) / Math.min(map, snapResolution),
    desired,
  };
}
