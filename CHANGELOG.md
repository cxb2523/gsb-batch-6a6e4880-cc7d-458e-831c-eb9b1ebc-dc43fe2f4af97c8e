# Changelog

## 1.1.0 (unreleased)

- `threejs-scene`: the starter's environment presets, quality tiers and frame loop now agree during a blend. Shadow fitting is a pure function of the view, quantized up a geometric ladder (each rung 6% wider than the last), so a damped orbit no longer retunes the frustum every frame and a recorded tour ends on the same shadow as a manual switch; quality tiers change the shadow map through `env.setShadowMapSize()` without resetting a running blend, and the snap grid comes from the coarsest map so the tier change does not shift the shadow centre; bloom strength and threshold are computed from the live night value (`bloomFor` in the new `transition.mjs`) every frame and land exactly on the target when the blend ends. Added `acceptance/unit.mjs` (pure shadow and bloom checks) and `acceptance/browser.py` (Chromium, covering a normal switch, a quality change mid-blend, and the recorded tour against a manual switch).

- New skill `render-reel`: short "3D motion in process" product reels. One model cut through a coral light box, a mono studio with a blurred mirror floor, finish swaps with a scan line beside sliding glass slabs, and a wireframe that draws on, dissolves into a point cloud, re-forms and materialises back into a solid while a stepped light box builds. `reel.js` kit (orbit camera keys with speed ramps and cuts, studio environments, mirror floors, light box, wireframe, point cloud, finish sweep, materialise, slab stack, bloom and grade), a 4.64 s motor reel demo, and `study_reference.py`, which reads any reference video into contact sheets, cuts and a motion, brightness and colour chart with each shot's pace.

## 1.0.0 (2026-10-31)

First release: eight skills for 3D and animated websites.

- `threejs-scene`: code-built three.js scenes with a 60 fps starter (sky and sun presets, fitted shadows, GTAO, bloom, instancing kit, profile sweeps, quality tiers, recording hooks).
- `scroll-film`: scroll-scrubbed films from frame sequences or scrub-ready video, with holds, smoothing and reduced motion; prep and seam tools.
- `motion-assets`: planning and generating AI assets; loop checker and outpaint paste-back.
- `alpha-cutout`: per-frame chroma keying with edge unmixing; stacked-alpha MP4 player for Safari.
- `cursor-rig`: cursor-following head rigs from head-turn clips; builder and player.
- `exploded-view`: staged explode, x-ray, section, labels and picking; motor demo.
- `site-check`: Chromium and WebKit checks at three sizes with a contact sheet.
- `frame-capture`: virtual-clock recorder, comparison builder, Range-capable server.
- Install for Claude Code, Codex, Cursor, Gemini CLI and OpenCode with one command.
