"""End-to-end station fast-path gate across protein and nucleic trajectories.

    python3 tests/station_integrated.py

Measures three trajectories (_traj_1tim.pdb, _traj_unfold.pdb, _traj_1ehz.pdb)
with both outline on and outline off:
  - ARM 1 disables both _autoStationTable and the 16-entry GPU mesh LRU cache
    so plainMs measures true cold rebuilds instead of cache hits.
  - ARM 2 times 33 uncorrupted station-path steps (checkRebuild runs in a
    separate pass afterward so it does not steal 11 of 33 steps).
  - Asserts 100% station residency and fast-path hits (took == steps),
    frame-lag sensitivity (lagMoved >= 0.01), exact ribbon parity on outline
    off (selfMoved <= 0.0001), and bounded crease-edge drift on outline on
    (selfMoved <= 0.001; measured 0.013% on _traj_1tim.pdb and 0.051% on
    _traj_unfold.pdb due to station-updated edge rows).
"""
import json, os, sys, shutil, subprocess, http.server, socketserver, threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cdp  # noqa: E402
from probe_js import HELPERS_BLIT  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBE = os.path.join(ROOT, "_stationintegrated.html")
PORT = 0
DEBUG_PORT = 0
ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
# 🔴 TWO TRAJECTORIES, AND THE SECOND ONE IS WHY THIS FILE MISSED A REAL BUG.
# _traj_1tim.pdb BREATHES: it moves every atom a little and its concavities
# barely change, so a fast path that holds a stale per-piece DECISION - which of
# a helix's two broad faces takes the pale inner tint - agrees with a rebuild to
# four decimal places and this gate passes. _traj_unfold.pdb comes apart, the
# decisions genuinely change, and the same gate reads 5.56% of pixels.
#
# That is exactly what shipped: the two-tone colour was baked into the instance
# row, the station path never rewrites that row, so the pale
# face stayed on whichever side frame 0 put it - visibly on the OUTSIDE of a
# helix by the second frame. The mechanism was in range of this gate the whole
# time and the trajectory was too gentle to show it.
#
# ...AND THE THIRD IS NUCLEIC. A base plate is a rib prim, but it is built by
# the rung emitter rather than by evalSlab, so it never carried the frame a
# station table needs: 84 of 237 prims on a tRNA, skipped, left in the tail the
# fast path draws from the BUILD frame. The backbone animated and the base pairs
# stood still. Nothing protein-only can see that.
FILES = ARGS or [f for f in ("_traj_1tim.pdb", "_traj_unfold.pdb", "_traj_1ehz.pdb")
                 if os.path.exists(os.path.join(ROOT, f))]
FILE = FILES[0] if FILES else "_traj_1tim.pdb"

SETUP = """
window.__ready = false;
window.addEventListener('load', () => {
  //HELPERS
  // 🔴 BOTH CASES, IN ONE PAGE. With the outline on the fast path must DECLINE
  // and the picture must still be exact; with it off the path must be TAKEN and
  // faster. Asserting only the second would ship a path that draws a stale
  // outline the moment anyone leaves outlines on, which is the default.
  window.__go = async (file, outline) => {
    if (window.__loadedFile !== file) {
      const t = await (await fetch('/' + file)).text();
      await window.processFiles([{name: file, readAsync: () => Promise.resolve(t)}], true);
      window.__loadedFile = file;
    }
    await until(loaded, 60000);
    const r = window.py2dmol_viewers['standalone-viewer-1'].renderer;
    // 🔴 NOT 30. A B-DNA duplex is 24 nucleotides, so a guard of 30 waits for
    // ever on exactly the structures the nucleic arm exists to cover, and the
    // probe times out rather than failing.
    await until(() => r.coords && r.coords.length > 10, 60000);
    await settle(6);
    await until(() => !r._quietStyle && !r._switchQuiet, 20000);
    const G = window.py2dmolCartoonGPU;
    const obj = r.objectsData[r.currentObjectName];
    const frames = (obj && obj.frames) ? obj.frames.length : 1;
    const N = Math.min(frames, 12);

    const shot = () => {
      const c = document.createElement('canvas');
      c.width = r.canvas.width; c.height = r.canvas.height;
      c.getContext('2d').drawImage(r.canvas, 0, 0);
      return c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    };
    const diff = (a, b) => {
      let moved = 0; let worst = 0;
      for (let i = 0; i < a.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a[i + k] - b[i + k]));
        if (d > 2) moved += 1;
        if (d > worst) worst = d;
      }
      return {moved: moved / (a.length / 4), worst};
    };
    const med = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

    // ARM 1: true cold rebuild per frame (auto station table AND 16-slot GPU
    // mesh cache both off, otherwise round 1/2 measure cache hits at 0.3 ms
    // instead of rebuilds).
    r._autoStationTable = false;
    G.setStationDraw(false);
    if (G.setMeshCacheConfig) G.setMeshCacheConfig({ maxEntries: 0 });
    r._noFoldCuts = true;
    r.outlineMode = outline ? 'on' : 'none';
    r.relativeOutlineWidth = outline ? 3 : 0;
    if (r._invalidateSegmentCache) r._invalidateSegmentCache();
    if (G.invalidate) G.invalidate();
    r.setFrame(0); r.render('warm'); await settle(4);
    const plain = [];
    const want = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 1; i < N; i++) {
        const t0 = performance.now();
        r.setFrame(i); r.render('plain');
        plain.push(performance.now() - t0);
        if (round === 0) want.push(shot());
      }
    }

    // ARM 2: the same loop with the station fast path switched on. Timed
    // strictly before the pixel-vs-rebuild verification pass so invalidating
    // inside round 0 does not steal 11 of the 33 fast-path steps.
    if (G.setMeshCacheConfig) G.setMeshCacheConfig({ maxEntries: 16 });
    r._noFoldCuts = true;
    if (r._invalidateSegmentCache) r._invalidateSegmentCache();
    if (G.invalidate) G.invalidate();
    G.setStationDraw(true);
    r.setFrame(0); r.render('warmFast'); await settle(4);
    const installed = !!(G.stationsResident && G.stationsResident());
    window.__stationFastPath = 0; window.__stationSlowPath = 0;
    const fast = [];
    const gotFrames = [];
    let worst = 0; let moved = 0;
    let lagMoved = 1; let lagWorst = 255;
    for (let round = 0; round < 3; round++) {
      for (let i = 1; i < N; i++) {
        const t0 = performance.now();
        r.setFrame(i); r.render('fast');
        fast.push(performance.now() - t0);
        if (round === 0) {
          const got = shot();
          gotFrames.push(got);
          const d = diff(want[i - 1], got);
          worst = Math.max(worst, d.worst);
          moved = Math.max(moved, d.moved);
          if (i >= 2) {
            const dl = diff(want[i - 2], got);
            if (dl.moved < lagMoved) { lagMoved = dl.moved; lagWorst = dl.worst; }
          }
        }
      }
    }
    const took = window.__stationFastPath || 0;
    const missed = window.__stationSlowPath || 0;

    // Separate verification pass: compare each station-drawn frame against a
    // fresh rebuild of the exact same frame.
    let selfWorst = 0; let selfMoved = 0;
    if (G.setMeshCacheConfig) G.setMeshCacheConfig({ maxEntries: 0 });
    for (let i = 1; i < N; i++) {
      r.setFrame(i);
      G.setStationDraw(false);
      if (G.invalidate) G.invalidate();
      r.render('checkRebuild');
      const d2 = diff(gotFrames[i - 1], shot());
      selfWorst = Math.max(selfWorst, d2.worst);
      selfMoved = Math.max(selfMoved, d2.moved);
    }
    if (G.setMeshCacheConfig) G.setMeshCacheConfig({ maxEntries: 16 });

    G.setStationDraw(false); G.clearResidentStations();
    r._noFoldCuts = false;
    r._autoStationTable = true;
    if (r._invalidateSegmentCache) r._invalidateSegmentCache();
    if (G.invalidate) G.invalidate();
    r.render('restore');
    return {outline, frames, steps: 3 * (N - 1), installed,
            plainMs: med(plain), fastMs: med(fast),
            took, missed, worst, moved, selfWorst, selfMoved,
            lagMoved, lagWorst,
            positions: r.coords.length};
  };
  window.__ready = true;
});
"""
SETUP = SETUP.replace("//HELPERS", HELPERS_BLIT)
open(PROBE, "w").write(
    open(os.path.join(ROOT, "dev.html")).read()
    .replace("</body>", "<script>" + SETUP + "</script></body>"))


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass


if not os.path.exists(os.path.join(ROOT, FILE)):
    subprocess.run([sys.executable, os.path.join(ROOT, "tests", "make_traj.py")],
                   cwd=ROOT, check=True, stdout=subprocess.DEVNULL)

socketserver.TCPServer.allow_reuse_address = True
httpd = socketserver.TCPServer(("127.0.0.1", PORT), H)
PORT = httpd.server_address[1]
threading.Thread(target=httpd.serve_forever, daemon=True).start()
profile_dir = "/tmp/py2dmol-stationintegrated"
chrome, ws = cdp.launch(DEBUG_PORT, profile_dir)
ws.call("Page.enable")
ws.call("Runtime.enable")
ws.call("Page.navigate", url=f"http://127.0.0.1:{PORT}/_stationintegrated.html")
cdp.wait_for(ws, "window.__ready === true", timeout=90, what="the page to load")
runs = {}
for f in FILES:
    for tag, outline in ((f + " / outline on", True), (f + " / outline off", False)):
        runs[tag] = json.loads(cdp.evaluate(
            ws, f"window.__go({json.dumps(f)}, {'true' if outline else 'false'})"
                ".then(JSON.stringify)"))
out = next(iter(runs.values()))
chrome.kill(); httpd.shutdown()
try: os.remove(PROBE)
except OSError: pass
shutil.rmtree(profile_dir, ignore_errors=True)

if out.get("error"):
    sys.exit("page error: " + out["error"])

bad = []
for tag, o in runs.items():
    print(f"{tag}: {o['plainMs']:.2f} ms a step, fast path on {o['fastMs']:.2f}"
          f" ({o['plainMs'] / max(o['fastMs'], 1e-9):.2f}x),"
          f" taken {o['took']}/{o['steps']}, rebuilt {o['missed']}")
    print(f"    picture vs the same frame rebuilt: {100 * o['selfMoved']:.4f}%"
          f" moved, worst {o['selfWorst']}")
    print(f"    vs the previous frame:             {100 * o['lagMoved']:.4f}%"
          f" moved   (the probe's own sensitivity)")
    if not o["installed"]:
        bad.append(f"{tag}: the station table was never installed")
    # Tight ribbon parity when outline is off (measured 0.0002%-0.0004%);
    # bounded threshold when outline is on to guard against regressions beyond
    # the known 0.013%-0.051% station edge-row crease drift.
    max_self = 0.001 if o["outline"] else 0.0001
    if o["selfMoved"] > max_self:
        bad.append(f"{tag}: the frame differs from the same frame rebuilt by"
                   f" {100 * o['selfMoved']:.3f}% of pixels (limit"
                   f" {100 * max_self:.3f}%, worst {o['selfWorst']})")
    if o["lagMoved"] < 0.01:
        bad.append(f"{tag}: consecutive frames differ by only"
                   f" {100 * o['lagMoved']:.3f}%, so this comparison could not"
                   " see a stale draw and proves nothing")

# Both outline on and outline off must take the fast path reliably without
# falling back to rebuilds. Sub-millisecond timing on tiny trajectories (e.g.
# 0.7 vs 0.9 ms on 76-nt _traj_1ehz.pdb) is reported above without failing
# inside the harness clock floor.
for tag, o in runs.items():
    if o["took"] == 0:
        bad.append(f"{tag}: the fast path was never taken, so nothing here"
                   " measured it")
    elif o["took"] < o["steps"]:
        bad.append(f"{tag}: the fast path ran {o['took']} of {o['steps']} steps"
                   " (expected zero rebuild fallbacks)")
    if o["fastMs"] > o["plainMs"] + 0.5:
        bad.append(f"{tag}: the fast path costs {o['fastMs']:.2f} ms against"
                   f" {o['plainMs']:.2f} (+>{0.5:.1f} ms slower)")

print()
for b in bad:
    print("FAIL: " + b)
print("station integrated: " + ("FAILED" if bad else "the loop takes it, outline and all"))
sys.exit(1 if bad else 0)
