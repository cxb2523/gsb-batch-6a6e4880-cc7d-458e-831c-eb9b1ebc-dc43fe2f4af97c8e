// Headless verification of the cloud refresh decision table. Run with:
//   node scripts/test-cloud-refresh.mjs
// The decision module is framework-free TypeScript; Node strips the types.
import { decideCloudRefresh, snapshotCloudCamera, BIG_MOVE_METERS } from '../src/engine/cloudRefresh.ts';

let failures = 0;
const check = (name, condition, detail = '') => {
  if (condition) {
    console.log(`  ok - ${name}`);
  } else {
    failures++;
    console.error(`FAIL - ${name}${detail ? ` (${detail})` : ''}`);
  }
};

const baseCam = {
  camPos: [0, 10, 0],
  forward: [0, 0, -1],
  right: [1, 0, 0],
  tanX: 0.6,
  tanY: 0.5,
};
const snap = (overrides = {}) => snapshotCloudCamera({ ...baseCam, ...overrides });

const input = (overrides = {}) => ({
  elapsed: 10,
  dt: 1 / 60,
  still: false,
  lightning: false,
  resize: false,
  force: false,
  prev: snap(),
  nextProbeAt: 11, // throttle not due yet
  nextViewAt: 11,
  ...baseCam,
  ...overrides,
});

console.log('cloud refresh decisions:');

// 1. Quiet camera inside the throttle window: nothing redraws.
{
  const d = decideCloudRefresh(input());
  check('quiet frame keeps both textures', !d.refreshProbe && !d.refreshView, JSON.stringify(d));
}

// 2. Throttle window opens: both pass on their own cadence.
{
  const d = decideCloudRefresh(input({ nextProbeAt: 9, nextViewAt: 9.5 }));
  check('throttle refreshes probe and view', d.refreshProbe && d.refreshView);
  check('throttle is not treated as a camera jump', !d.cameraJump);
}

// 3. Lightning forces both immediately even when throttled.
{
  const d = decideCloudRefresh(input({ lightning: true }));
  check('lightning refreshes probe and view', d.refreshProbe && d.refreshView);
  check('lightning reason recorded', d.viewReasons.includes('lightning'));
}

// 4. Still (4K screenshot) always redraws both.
{
  const d = decideCloudRefresh(input({ still: true }));
  check('still capture redraws both', d.refreshProbe && d.refreshView);
}

// 5. Large position jump (camera preset) bypasses the throttle for both.
{
  const d = decideCloudRefresh(input({ camPos: [BIG_MOVE_METERS + 5, 10, 0] }));
  check('big move refreshes probe immediately', d.refreshProbe);
  check('big move refreshes view immediately', d.refreshView);
  check('big move flagged as camera jump', d.cameraJump);
  check('camera-jump reason recorded', d.probeReasons.includes('camera-jump'));
}

// 6. Ordinary WASD movement (small delta) stays throttled.
{
  const d = decideCloudRefresh(input({ camPos: [2, 10, 0] }));
  check('small move does not force refresh', !d.refreshProbe && !d.refreshView);
}

// 7. Orientation change redraws the view but not the omnidirectional probe.
{
  const d = decideCloudRefresh(input({ forward: [0.05, 0, -0.99875] }));
  check('orientation change refreshes view', d.refreshView && d.viewReasons.includes('orientation'));
  check('orientation change leaves probe throttled', !d.refreshProbe);
}

// 8. FOV change (vertical tangent) redraws the view only.
{
  const d = decideCloudRefresh(input({ tanY: 0.55 }));
  check('fov change refreshes view', d.refreshView && d.viewReasons.includes('fov-aspect'));
  check('fov change leaves probe throttled', !d.refreshProbe);
}

// 9. Aspect/canvas change through the horizontal tangent redraws the view.
{
  const d = decideCloudRefresh(input({ tanX: 0.75 }));
  check('aspect change refreshes view', d.refreshView && d.viewReasons.includes('fov-aspect'));
}

// 10. Explicit invalidation (preset switch / 4K restore) forces both.
{
  const d = decideCloudRefresh(input({ force: true }));
  check('forced invalidation refreshes both', d.refreshProbe && d.refreshView);
  check('forced invalidation is a camera jump', d.cameraJump);
}

// 11. First frame with no previous snapshot renders both.
{
  const d = decideCloudRefresh(input({ prev: null }));
  check('initial frame renders both', d.refreshProbe && d.refreshView);
}

// 12. Rapid preset cycling: every teleport gets an immediate redraw regardless
//     of where the throttle clocks currently sit.
{
  const far = (x) => input({ force: true, camPos: [x, 5, 100], nextProbeAt: 99, nextViewAt: 99 });
  const a = decideCloudRefresh(far(200));
  const b = decideCloudRefresh(far(-300));
  const c = decideCloudRefresh(far(500));
  check('each rapid preset switch redraws', [a, b, c].every((d) => d.refreshProbe && d.refreshView));
}

if (failures) {
  console.error(`\n${failures} cloud refresh check(s) failed`);
  process.exit(1);
}
console.log('\nAll cloud refresh checks passed.');
