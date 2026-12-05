#!/usr/bin/env python3
"""Browser acceptance for the threejs-scene starter: preset blends, quality tiers and the
recorded tour behave the same way and end in the same frame.

    python3 skills/threejs-scene/acceptance/browser.py

Needs Python 3.9+, `pip install playwright`, `python3 -m playwright install chromium`. Serves
skills/threejs-scene/assets/starter over a local HTTP server (ES modules need http://), drives
the page on a paused virtual clock so every frame is exact and fast, and checks:

  1. normal switch   golden -> night: night rises smoothly, bloom rides the same curve,
                     the shadow frustum keeps one size, and the final frame is exactly the
                     target (night 1, bloom strength 0.6, threshold 0.75).
  2. mid-blend tier  change the quality tier while a blend is running: the shadow map is
                     reallocated at the new size, the blend keeps going (not reset), the frustum
                     does not jump, and the blend still lands on its target.
  3. record tour     ?record=1, driven through window.__recordFrame on the page clock, ends on
                     exactly the same scene as a manual night switch (night, bloom, shadow
                     frustum, camera, exposure and the pressed button).

Exit code 0 when all three pass. Prints what it measured so a failure is readable.
"""
import argparse
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "assets" / "starter"


def playwright_browser(p):
    """A Playwright Chromium, letting Playwright pick its own build when it knows where it is
    (the normal case), and falling back to the cache when a hand-installed Python disagrees
    about the build number. Set CHROME_PATH to override."""
    override = os.environ.get("CHROME_PATH")
    if override:
        return p.chromium.launch(executable_path=override)
    try:
        return p.chromium.launch()
    except Exception as first:
        for exe in find_chromium():
            try:
                return p.chromium.launch(executable_path=exe)
            except Exception:
                continue
        raise first


def find_chromium():
    """Chromium builds in the Playwright cache, newest first."""
    roots = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "ms-playwright",
        # LOCALAPPDATA is redirected in some sandboxes; the real cache may sit here instead
        Path(os.environ.get("USERPROFILE", "")) / "AppData" / "Local" / "ms-playwright",
        Path(os.environ.get("HOME", "")) / "Library" / "Caches" / "ms-playwright",
        Path(os.environ.get("HOME", "")) / ".cache" / "ms-playwright",
        Path("/usr/local/share") / "ms-playwright",
    ]
    for base in roots:
        if not base.is_dir():
            continue
        for d in sorted(base.iterdir(), key=lambda p: p.name, reverse=True):
            if not d.name.startswith("chromium-"):
                continue
            for exe in (
                d / "chrome-win64" / "chrome.exe",
                d / "chrome-linux" / "chrome",
                d / "chrome-mac" / "Chromium.app" / "Contents" / "MacOS" / "Chromium",
            ):
                if exe.is_file():
                    yield str(exe)


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


def serve(port):
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    srv = Server(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


SIG = """() => {
  const a = window.__app, s = a.env.sun.shadow, tg = a.env.sun.target.position;
  const r = (v) => Math.round(v * 1e6) / 1e6;
  return {
    preset: a.env.current, night: r(a.U.uNight.value), blending: a.env.blending,
    bloom: r(a.bloom.strength), threshold: r(a.bloom.threshold),
    mapW: s.map ? s.map.width : null, mapSize: s.mapSize.x,
    half: r(s.camera.right), center: [r(tg.x), r(tg.z)],
    cam: a.camera.position.toArray().map(r), target: a.controls.target.toArray().map(r),
    exposure: r(a.renderer.toneMappingExposure),
    pressed: [...document.querySelectorAll('[data-light]')]
      .map((b) => b.dataset.light + ':' + b.getAttribute('aria-pressed')).join(','),
  };
}"""

class Driver:
    def __init__(self, page):
        self.page = page

    def frame(self, ms=17):
        self.page.clock.run_for(ms)

    def frames(self, seconds, ms=17):
        n = int(round(seconds * 1000 / ms))
        for _ in range(n):
            self.frame(ms)

    def settle(self, ms=17):
        """Run frames until the frame loop has actually started. A paused clock makes every
        frame exactly `ms`, so a blend progress and the tour both replay identically."""
        self.page.wait_for_function("window.__ready === true", timeout=120000)
        self.page.clock.pause_at(self.page.evaluate("performance.now()"))
        self.frame(ms)

    def sig(self):
        return self.page.evaluate(SIG)


MANUAL_SCHEDULE = [
    (0.5, "window.__app.flyTo('front', 3.6)"),
    (5.0, "window.__app.flyTo('low', 3.6)"),
    (10.0, "window.__app.flyTo('aerial', 3.6)"),
    (15.0, "window.__app.setLight('night', 3)"),   # exactly what the tour's step calls
    (16.0, "window.__app.flyTo('corner', 3.6)"),
]


def run_manual(pg, d):
    """The same flights and the same night switch as the tour, at the same virtual times, but
    issued from outside the page instead of through window.__recordFrame."""
    t = 0.0
    for at, call in MANUAL_SCHEDULE:
        while t < at - 1e-9:
            d.frame(17)
            t += 0.017
        pg.evaluate(call)
    d.frames(5.0)     # the tour runs to 20.5 s; let the last flight finish and the blend land
    return d.sig()


def run_tour(pg):
    """Drive the recorded tour exactly as frame-capture does: __recordFrame(t) before each frame."""
    pg.evaluate("window.__recordFrame(0)")
    t = 0.0
    while t < 20.5:
        p_frame = 0.017
        t += p_frame
        pg.evaluate(f"window.__recordFrame({t})")
        pg.clock.run_for(17)
    return pg.evaluate(SIG)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8130)
    args = ap.parse_args()

    try:
        import playwright  # noqa: F401
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit('needs playwright: pip install playwright && python3 -m playwright install chromium')
    if not ROOT.is_dir():
        sys.exit(f"starter not found at {ROOT}")

    srv = serve(args.port)
    failures = []
    results = {}

    def check(name, cond, detail):
        ok = bool(cond)
        results[name] = {"ok": ok, "detail": detail}
        print(("ok   " if ok else "FAIL ") + name)
        if detail:
            print("       " + detail)
        if not ok:
            failures.append(name)

    try:
        with sync_playwright() as p:
            def open_page(query):
                b = playwright_browser(p)
                pg = b.new_page(viewport={"width": 1280, "height": 720})
                errors = []
                pg.on("pageerror", lambda e: errors.append(str(e)))
                pg.clock.install(time=0)
                pg.goto(f"http://127.0.0.1:{args.port}/{query}", wait_until="load")
                pg.wait_for_function("window.__ready === true", timeout=120000)
                pg.clock.pause_at(pg.evaluate("performance.now()"))
                return b, pg, errors

            print(f"serving {ROOT}\n")

            # ---- 1. normal switch
            b1, p1, e1 = open_page("?light=golden")
            d1 = Driver(p1)
            d1.frames(0.5)
            base = d1.sig()
            p1.evaluate("window.__app.setLight('night', 3)")
            rows = []
            for _ in range(240):    # 4 s sampled every 1/60 s
                d1.frame(17)
                rows.append(d1.sig())
            mid = rows[len(rows) // 2]
            last = rows[-1]
            night_curve = [r["night"] for r in rows]
            steps = max(abs(b - a) for a, b in zip(night_curve, night_curve[1:]))
            halves = sorted({r["half"] for r in rows})
            check("switch: night rises smoothly and lands exactly on the target",
                  last["night"] == 1 and steps < 0.03,
                  f"night {base['night']} -> {last['night']}, largest single-frame step {steps:.4f}")
            check("switch: bloom follows the same curve and ends on its target",
                  mid["bloom"] > base["bloom"] and last["bloom"] == 0.6 and last["threshold"] == 0.75,
                  f"bloom {base['bloom']} -> {mid['bloom']:.3f} -> {last['bloom']}, threshold {last['threshold']}")
            check("switch: the shadow frustum keeps one size through the whole blend",
                  len(halves) == 1 and halvs_ok(halves[0]),
                  f"half sizes seen: {halves}")
            check("switch: the blend ends (nothing keeps animating)",
                  last["blending"] is False and last["preset"] == "night",
                  f"preset {last['preset']}, blending {last['blending']}")
            check("switch: no page errors", not e1, "; ".join(e1[:3]))
            b1.close()

            # ---- 2. quality change mid-blend
            b2, p2, e2 = open_page("?light=golden")
            d2 = Driver(p2)
            d2.frames(0.5)
            p2.evaluate("window.__app.setLight('morning', 4)")
            d2.frames(1.5)     # a third of the way into the blend
            before = d2.sig()
            p2.evaluate("window.__app.setQuality('fast')")
            d2.frames(0.05)
            after = d2.sig()
            d2.frames(4.0)     # well past the blend
            end = d2.sig()
            check("tier: the shadow map is reallocated at the new size",
                  before["mapW"] == before["mapSize"] == 4096 and after["mapW"] == 2048,
                  f"map {before['mapW']} -> {after['mapW']}, mapSize {after['mapSize']}")
            check("tier: the running blend is not reset by the tier change",
                  before["blending"] is True and after["blending"] is True and after["night"] >= before["night"] - 0.05,
                  f"blending {before['blending']} -> {after['blending']}, night {before['night']:.3f} -> {after['night']:.3f}")
            check("tier: the shadow frustum and its centre did not jump with the map size",
                  before["half"] == after["half"] == end["half"] and before["center"] == after["center"],
                  f"half {before['half']} -> {after['half']}, center {before['center']} -> {after['center']}")
            check("tier: the blend still ends exactly on its target",
                  end["blending"] is False and end["night"] == 0 and end["bloom"] == 0.12 and end["threshold"] == 0.9,
                  f"night {end['night']}, bloom {end['bloom']}, threshold {end['threshold']}")
            check("tier: no page errors", not e2, "; ".join(e2[:3]))
            b2.close()

            # ---- 3. record tour equals a manual switch
            b3, p3, e3 = open_page("?record=1&light=golden")
            tour = run_tour(p3)
            b3.close()

            # the same flights, at the same virtual times, issued from outside the page
            b4, p4, e4 = open_page("?light=golden")
            d4 = Driver(p4)
            manual = run_manual(p4, d4)
            b4.close()

            keys = ["preset", "night", "bloom", "threshold", "half", "center", "cam", "target", "exposure", "pressed"]
            diff = {k: (tour[k], manual[k]) for k in keys if tour[k] != manual[k]}
            check("tour: recorded final frame matches a manual night switch",
                  not diff and tour["night"] == 1 and tour["preset"] == "night",
                  json.dumps(diff) if diff else f"night {tour['night']}, bloom {tour['bloom']}, half {tour['half']}, camera {tour['cam']}")
            check("tour: no page errors", not e3 and not e4, "; ".join((e3 + e4)[:3]))

    finally:
        srv.shutdown()

    print("\n" + ("all checks passed" if not failures else f"{len(failures)} check(s) failed: " + ", ".join(failures)))
    return 0 if not failures else 1


def halvs_ok(h):
    # every half is a rung of the geometric ladder rooted at scene scale (120 m), 6% apart
    import math
    k = round(math.log(h / 120.0) / math.log(1.06))
    return abs(h / (120.0 * 1.06 ** k) - 1) < 1e-6


if __name__ == "__main__":
    sys.exit(main())
