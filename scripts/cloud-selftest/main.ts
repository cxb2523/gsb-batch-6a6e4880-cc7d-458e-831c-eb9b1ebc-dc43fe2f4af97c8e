// In-page cloud refresh self-test. Served only by the Vite dev server through
// the cloudSelfTestPlugin in vite.config.ts; never part of the production build.
// Runs the same interactions a human would (drag, wheel, four presets, rapid
// cycling, lightning, resize, 4K capture) and reports redraw counters from the
// renderer's debug hook into a fixed DOM node that headless Chrome can read.
import { CAMERA_PRESETS, WeatherRenderer, type CameraState } from '/src/engine/renderer.ts';
import { createDemoCoast, createDemoTextures, createDemoWeather } from '/src/engine/demo.ts';
import { WeatherEngine } from '/src/engine/weatherEngine.ts';

const results: { name: string; ok: boolean; detail?: string }[] = [];
const record = (name: string, ok: boolean, detail = '') => results.push({ name, ok, detail });
const frames = (n: number) => new Promise<void>((resolve) => {
  let i = 0;
  const f = () => (++i >= n ? resolve() : requestAnimationFrame(f));
  requestAnimationFrame(f);
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stats = () => (globalThis as unknown as { weatherClouds: { getStats: () => Record<string, unknown> } }).weatherClouds.getStats() as {
  probeDraws: number; viewDraws: number; lastProbeReasons: string[]; lastViewReasons: string[]; viewSize: number[];
};

async function main() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 800;
  document.body.appendChild(canvas);

  const coast = createDemoCoast();
  const visuals = await createDemoTextures();
  const dataset = createDemoWeather();
  const renderer = new WeatherRenderer(canvas, coast.heights, coast.materials, coast.meta, dataset.stsConfig, visuals);
  const engine = new WeatherEngine(dataset);
  const cam: CameraState = { pos: [...CAMERA_PRESETS[0].pos], yaw: CAMERA_PRESETS[0].yaw, pitch: CAMERA_PRESETS[0].pitch, fovDeg: 58 };
  let state = engine.step(0.016, cam.pos, cam.yaw);

  const render = (dt = 0.016) => {
    state = engine.step(dt, cam.pos, cam.yaw);
    renderer.render(dt, cam, state);
  };
  for (let i = 0; i < 10; i++) render();
  const s0 = stats();
  record('initial frame draws probe and view', s0.probeDraws > 0 && s0.viewDraws > 0, JSON.stringify(s0));

  // 1. Orientation change (drag).
  {
    const before = stats();
    cam.yaw += 0.35;
    cam.pitch += 0.12;
    render();
    const after = stats();
    record('drag redraws cloud view', after.viewDraws > before.viewDraws);
    record('orientation reason recorded', after.lastViewReasons.includes('orientation'), JSON.stringify(after.lastViewReasons));
    record('drag leaves probe on throttle', after.probeDraws === before.probeDraws);
  }

  // 2. FOV change (wheel).
  {
    const before = stats();
    cam.fovDeg = 72;
    render();
    const after = stats();
    record('fov change redraws cloud view', after.viewDraws > before.viewDraws);
    record('fov-aspect reason recorded', after.lastViewReasons.includes('fov-aspect'), JSON.stringify(after.lastViewReasons));
  }

  // 3. Each of the four camera presets forces both textures immediately.
  for (const preset of CAMERA_PRESETS) {
    const pre = stats();
    cam.pos = [...preset.pos];
    cam.yaw = preset.yaw;
    cam.pitch = preset.pitch;
    renderer.invalidateClouds();
    render();
    const post = stats();
    record(`preset ${preset.id} redraws probe`, post.probeDraws > pre.probeDraws, `+${post.probeDraws - pre.probeDraws}`);
    record(`preset ${preset.id} redraws view`, post.viewDraws > pre.viewDraws, `+${post.viewDraws - pre.viewDraws}`);
    record(`preset ${preset.id} forced reason`, post.lastProbeReasons.includes('forced'), JSON.stringify(post.lastProbeReasons));
  }

  // 4. Rapid preset cycling beats the throttle every time.
  {
    const pre = stats();
    for (let k = 0; k < 6; k++) {
      const preset = CAMERA_PRESETS[k % CAMERA_PRESETS.length];
      cam.pos = [...preset.pos];
      cam.yaw = preset.yaw + 0.05 * k;
      cam.pitch = preset.pitch;
      renderer.invalidateClouds();
      render(0.001);
    }
    const post = stats();
    record('rapid cycling redraws view every switch', post.viewDraws - pre.viewDraws >= 6, `+${post.viewDraws - pre.viewDraws}`);
    record('rapid cycling redraws probe every switch', post.probeDraws - pre.probeDraws >= 6, `+${post.probeDraws - pre.probeDraws}`);
  }

  // 5. Lightning forces an immediate cloud redraw while the flash is active.
  {
    const pre = stats();
    engine.triggerLightningNow(cam.pos, cam.yaw);
    const flashState = engine.step(0.016, cam.pos, cam.yaw);
    renderer.render(0.016, cam, flashState);
    const post = stats();
    record('lightning flash is active', flashState.lightning.flashIntensity > 0.02, String(flashState.lightning.flashIntensity));
    record('lightning redraws probe and view', post.probeDraws > pre.probeDraws && post.viewDraws > pre.viewDraws);
    record('lightning reason recorded', post.lastViewReasons.includes('lightning'), JSON.stringify(post.lastViewReasons));
  }

  // 6. Canvas resize reallocates and redraws the cloud view at the new size.
  {
    const pre = stats();
    canvas.width = 960;
    canvas.height = 700;
    render();
    const post = stats();
    record('resize redraws cloud view', post.viewDraws > pre.viewDraws);
    record('resize reason recorded', post.lastViewReasons.includes('resize'), JSON.stringify(post.lastViewReasons));
    record('view size tracks canvas', post.viewSize[0] > 0 && post.viewSize[1] > 0, JSON.stringify(post.viewSize));
  }

  // 7. 4K capture uses the current camera and restores the original size.
  {
    const sizeBefore: [number, number] = [canvas.width, canvas.height];
    const pre = stats();
    const blob = await renderer.capture4K(cam, state);
    const sizeAfter: [number, number] = [canvas.width, canvas.height];
    const post = stats();
    record('4K returns a PNG blob', blob instanceof Blob && blob.size > 1000, `${blob.size} bytes`);
    record('4K restores original canvas size', sizeAfter[0] === sizeBefore[0] && sizeAfter[1] === sizeBefore[1],
      JSON.stringify({ sizeBefore, sizeAfter }));
    record('4K restore frame redraws clouds', post.viewDraws > pre.viewDraws, `+${post.viewDraws - pre.viewDraws}`);
    const ongoing = stats();
    for (let i = 0; i < 20; i++) render();
    const later = stats();
    record('rendering continues after 4K', later.viewDraws >= ongoing.viewDraws && later.probeDraws >= ongoing.probeDraws);
  }

  // 8. Throttle-only behaviour: a quiet camera stays quiet, then refreshes on cadence.
  // Let the lightning strike from step 5 end first: an active flash is supposed
  // to force redraws, so it must not be in flight during the quiet check.
  for (let i = 0; i < 20 && state.lightning.active; i++) render(0.1);
  {
    const pre = stats();
    render(0.001);
    const quiet = stats();
    record('quiet frame skips cloud redraw', quiet.viewDraws === pre.viewDraws && quiet.probeDraws === pre.probeDraws,
      JSON.stringify({ flash: state.lightning.flashIntensity, reasons: quiet.lastViewReasons }));
    const before = stats();
    for (let i = 0; i < 80; i++) render(0.05); // > probe (1/24s) and view (1/40s) intervals
    const after = stats();
    record('throttle eventually refreshes both', after.probeDraws > before.probeDraws && after.viewDraws > before.viewDraws);
    record('throttle reason recorded', after.lastViewReasons.includes('throttle'), JSON.stringify(after.lastViewReasons));
  }

  // Give any async toBlob work time to settle.
  await sleep(100);
  const passed = results.filter((r) => r.ok).length;
  const root = document.getElementById('selftest')!;
  root.dataset.done = '1';
  root.dataset.passed = String(passed);
  root.dataset.total = String(results.length);
  root.textContent = JSON.stringify({ passed, total: results.length, results }, null, 2);
  document.title = `SELFTEST ${passed}/${results.length}`;
}

main().catch((err) => {
  const root = document.getElementById('selftest')!;
  root.dataset.done = '1';
  root.dataset.fatal = '1';
  root.textContent = String(err && err.stack ? err.stack : err);
  document.title = 'SELFTEST FATAL';
});
