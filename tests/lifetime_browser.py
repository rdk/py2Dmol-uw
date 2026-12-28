"""What a viewer takes from the page, and gives back: headless WebGL2 checks.

A mount takes things that outlive it: an observer on the host element, listeners
on the window, the document and the host, observers on the body and a
BroadcastChannel. Each callback holds the renderer, so whatever dispose() does
not give back keeps a disposed viewer alive, with its frames and its canvas, and
calls into it. Measured on 8a76624: twenty structure changes on one element left
twenty disposed renderers alive, the heap at 44 MB against 9 MB, and one resize
then ran 21 renders on them (finding R3). With controls on, every mount left a
window listener, five document listeners, five capture listeners on the host, a
body observer, a resize observer and a channel behind, and all twelve disposed
renderers of twelve mounts stayed alive (R4).

And two requests on one element: on 8a76624 whichever parse finished last was
mounted, disposing the newer viewer to make room, so an older showAsync that
resolved after a newer call put the old structure back, and UniWeave's mount
effect then cleared the stage (R2). The newest request wins now, and the call it
supersedes rejects with an AbortError.

The page loads py2Dmol/resources/bundles/py2Dmol.embed.min.js. On a branch the
committed one may be older than the sources (decision Q2), so tools/check.sh
runs this in a staged copy whose bundles are built from the sources; for a run
on its own, `tools/staged.sh python3 tests/lifetime_browser.py` does the same.
The structures are generated in the page, so nothing here needs a fixture file
or a sibling checkout.

Run:
    python3 tests/lifetime_browser.py [--dump]
"""
import functools
import http.server
import json
import os
import shutil
import socket
import socketserver
import sys
import tempfile
import threading
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import cdp  # noqa: E402

BUNDLE = "/py2Dmol/resources/bundles/py2Dmol.embed.min.js"
BUNDLES = {
    "embed": "/py2Dmol/resources/bundles/py2Dmol.embed.min.js",
    "notebook": "/py2Dmol/resources/bundles/py2Dmol.notebook.min.js",
    "full": "/py2Dmol/resources/bundles/py2Dmol.full.min.js",
}
PAGE_PATH = "/__lifetime__.html"

# Chrome reports this as an error event, and by the specification it is a
# notice: a size change made inside an observer callback is delivered on the
# next frame. The controls shell raises it on 8a76624 already; it says nothing
# about lifetime.
BENIGN = ("ResizeObserver loop completed with undelivered notifications",)

# Runs BEFORE the bundle, when the page asks for it: counts every long-lived
# subscription the viewer takes and whether it is given back. It changes no
# behaviour; the retention check still loads a page without it, so nothing the
# instrument keeps can pass for something the viewer keeps.
INSTRUMENT = r"""
(function () {
    const T = window.__track = { listeners: new Map(), once: [], mo: [], ro: [], io: [], bc: [], probeSeen: 0 };
    const isMql = (t) => typeof MediaQueryList === 'function' && t instanceof MediaQueryList;
    const tracked = (t) => t === window || t === document
        || isMql(t)
        || (t instanceof Element && t.hasAttribute('data-track'));
    const nameOf = (t) => (t === window ? 'window' : t === document ? 'document'
        : isMql(t) ? 'mql' : '#' + t.id);
    const proto = EventTarget.prototype;
    const add = proto.addEventListener;
    const rem = proto.removeEventListener;
    const capOf = (o) => !!(o === true || (o && typeof o === 'object' && o.capture));
    proto.addEventListener = function (type, fn, o) {
        if (tracked(this) && fn) {
            const key = nameOf(this) + ':' + type + (capOf(o) ? ':capture' : '');
            // A once listener that never fires stays registered, so it is
            // counted apart: it can leak, and it cannot be told from here
            // when it has fired.
            if (o && typeof o === 'object' && o.once) T.once.push(key);
            else {
                if (!T.listeners.has(key)) T.listeners.set(key, new Set());
                T.listeners.get(key).add(fn);
            }
        }
        return add.call(this, type, fn, o);
    };
    proto.removeEventListener = function (type, fn, o) {
        if (tracked(this) && fn) {
            const key = nameOf(this) + ':' + type + (capOf(o) ? ':capture' : '');
            if (T.listeners.has(key)) T.listeners.get(key).delete(fn);
        }
        return rem.call(this, type, fn, o);
    };
    // A callback counts when its records name the probe node a test adds
    // (__probe), so a viewer's own DOM work cannot pass for a leak.
    const sawProbe = (records) => Array.isArray(records) && records.some((r) =>
        [...(r.addedNodes || []), ...(r.removedNodes || [])].some((n) => n.__probe));
    const wrapObserver = (name, list, countProbe) => {
        const Orig = window[name];
        if (!Orig) return;
        window[name] = class extends Orig {
            constructor(cb, opts) {
                const rec = { targets: new Set() };
                super(function (...a) { if (countProbe && sawProbe(a[0])) T.probeSeen++; return cb.apply(this, a); }, opts);
                this.__rec = rec; list.push(rec);
            }
            observe(t, o) { this.__rec.targets.add(t); return super.observe(t, o); }
            unobserve(t) { this.__rec.targets.delete(t); return super.unobserve(t); }
            disconnect() { this.__rec.targets.clear(); return super.disconnect(); }
        };
    };
    wrapObserver('MutationObserver', T.mo, true);
    wrapObserver('ResizeObserver', T.ro, false);
    wrapObserver('IntersectionObserver', T.io, false);
    const BC = window.BroadcastChannel;
    if (BC) {
        window.BroadcastChannel = class extends BC {
            constructor(n) { super(n); this.__rec = { open: true }; T.bc.push(this.__rec); }
            close() { this.__rec.open = false; return super.close(); }
        };
    }
    // Every count, flat, so two snapshots compare key by key.
    window.__snapshot = () => {
        const out = {};
        for (const [k, s] of T.listeners) if (s.size) out[k] = s.size;
        const live = (list, pred) => list.filter((r) => r.targets.size > 0
            && (!pred || [...r.targets].some(pred))).length;
        out['observers:mutation'] = live(T.mo);
        out['observers:mutation on body'] = live(T.mo, (t) => t === document.body);
        out['observers:resize'] = live(T.ro);
        out['observers:intersection'] = live(T.io);
        out['channels:open'] = T.bc.filter((r) => r.open).length;
        out['listeners:once'] = T.once.length;
        return out;
    };
})();
"""

PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><title>py2Dmol lifetime</title>
<style>
body { margin: 0; }
.host { width: 360px; height: 280px; position: relative; display: inline-block; vertical-align: top; }
</style>
</head><body>
<div id="hostA" class="host" data-track></div><div id="hostB" class="host" data-track></div>
<script>
window.__testErrors = [];
window.addEventListener('error', (e) => window.__testErrors.push('pageerror: ' + (e.message || e.error)));
window.addEventListener('unhandledrejection', (e) => window.__testErrors.push('unhandledrejection: '
    + (e.reason && e.reason.name ? e.reason.name + ': ' : '') + (e.reason && e.reason.message ? e.reason.message : String(e.reason))));
const __origError = console.error;
console.error = function () {
    window.__testErrors.push('console.error: ' + Array.from(arguments).join(' '));
    return __origError.apply(this, arguments);
};
// A chain of n residues as mmCIF: lysines on an ideal helix, folded into
// 30-residue rods so a long chain stays compact. Main-chain and side-chain
// atoms both, so the text and the parse scale like a real model's.
window.__makeCIF = (n, tag) => {
    const L = ['data_' + tag, 'loop_', '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol',
        '_atom_site.label_atom_id', '_atom_site.label_comp_id', '_atom_site.label_asym_id',
        '_atom_site.label_seq_id', '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z',
        '_atom_site.B_iso_or_equiv'];
    let id = 1;
    const f = (v) => v.toFixed(3);
    for (let i = 0; i < n; i++) {
        const rod = Math.floor(i / 30), k = i % 30;
        const ang = i * 1.745;
        const ax = rod * 12.0, az = (rod % 2 ? 29 - k : k) * 1.5;
        const ux = Math.cos(ang), uy = Math.sin(ang);
        const x = ax + 2.3 * ux, y = 2.3 * uy, z = az;
        const seq = i + 1;
        const atom = (name, el, dx, dy, dz) => L.push(['ATOM', id++, el, name, 'LYS', 'A', seq,
            f(x + dx), f(y + dy), f(z + dz), '90.0'].join(' '));
        atom('N', 'N', -0.9, -0.5, -0.6);
        atom('CA', 'C', 0, 0, 0);
        atom('C', 'C', 0.8, 0.6, 0.6);
        atom('O', 'O', 1.3, 1.1, 1.2);
        ['CB', 'CG', 'CD', 'CE'].forEach((name, j) => atom(name, 'C', ux * 1.5 * (j + 1), uy * 1.5 * (j + 1), 0.3));
        atom('NZ', 'N', ux * 7.5, uy * 7.5, 0.3);
    }
    return L.join('\\n') + '\\n';
};
</script>
<script>__INSTRUMENT__</script>
<script src="__BUNDLE__"></script>
</body></html>
"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if path == PAGE_PATH:
            qs = urllib.parse.parse_qs(query)
            bundle_name = qs.get("bundle", ["embed"])[0]
            bundle_path = BUNDLES.get(bundle_name, BUNDLE)
            body = (PAGE.replace("__BUNDLE__", bundle_path)
                    .replace("__INSTRUMENT__", INSTRUMENT if "instrument=1" in query else "")
                    .encode("utf-8"))
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server():
    handler = functools.partial(Handler, directory=ROOT)
    httpd = ThreadedHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


# Shared by every step: the waits, the state a section keeps between its steps
# (window.__L), and UniWeave's own teardown, ported from destroyPy2DmolViewer
# (uniweave-web b713d758, frontend/src/lib/py2dmolLoader.ts, L1327).
HELPERS = r"""
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
const L = window.__L || (window.__L = {});
const alive = (refs) => refs.filter((r) => r.deref()).length;
const heapMB = () => +(performance.memory.usedJSHeapSize / 1048576).toFixed(1);
const errors = () => window.__testErrors.filter((e) => !__BENIGN__.some((b) => e.includes(b)));
const hostA = document.getElementById('hostA');
const hostB = document.getElementById('hostB');
const until = async (cond, ms = 10000) => {
    const t0 = performance.now();
    while (!cond()) {
        if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + cond);
        await sleep(10);
    }
};
const UW = { controls: false, play: false, box: false, rotate: false };
const destroyLikeUniWeave = (v, el) => {
    if (v) {
        try { v.autoRotate = false; if (v.stopPlay) v.stopPlay(); v.dispose(); } catch (_) {}
        const G = window.py2dmolCartoonGPU;
        if (G) { if (G.leaveDirectGroup) G.leaveDirectGroup(v); if (G.releaseOwner) G.releaseOwner(v); }
        if (v.viewerId) { delete window.py2dmol_viewers[v.viewerId]; delete window.py2dmol_configs[v.viewerId]; }
    }
    if (el) el.innerHTML = '';
};
"""

# Twenty structure changes on one element in UniWeave's configuration, then a
# resize, while a second viewer spins on the same page. Four steps, with a
# collection between each (see run_page).
from lib.lifetime_cases import (
    RETENTION, LISTENERS, MOUNTS, NOTEBOOK_25, ALL_PANELS,
    OBJECT_LIFECYCLE, MULTI_VIEWER_HIGHLIGHT,
    PREWARM_AND_BUCKET, DIRECT_GROUP_HOT_PATH, UPDATE_FRAME_IN_PLACE,
    check_retention, check_listeners, check_mounts, check_notebook_25,
    check_all_panels, check_object_lifecycle, check_multi_viewer_highlight,
    check_prewarm_and_bucket, check_direct_group_hot_path, check_update_frame_in_place,
)

def collect_garbage(ws):
    """A full collection, asked for over CDP. NOT gc() from the page: called
    from the page's own JavaScript, a collection runs with that JavaScript on
    the stack, which Blink scans conservatively. Measured that way, one run in
    five kept two or three disposed renderers alive through five seconds of
    repeated calls, and the inspector's collection, run from an empty stack,
    freed them at once."""
    ws.call("HeapProfiler.collectGarbage")
    ws.call("HeapProfiler.collectGarbage")


def run_page(ws, port, steps, instrument=False, bundle="embed", ready_expr=None, what=""):
    """A fresh page, then each step evaluated in it, with a collection between
    one step and the next; the results are merged. A fresh page is a fresh
    worker pool and fresh module state, so sections cannot leak into each
    other."""
    params = [f"bundle={bundle}"]
    if instrument:
        params.append("instrument=1")
    q = "?" + "&".join(params)
    ws.call("Page.navigate", url=f"http://127.0.0.1:{port}{PAGE_PATH}{q}")
    wait_expr = ready_expr or "document.readyState === 'complete' && !!window.py2Dmol && !!window.py2dmolWorkers"
    cdp.wait_for(ws, wait_expr, timeout=45, what=f"{what} page ready")
    out = {}
    for i, body in enumerate(steps):
        if i:
            collect_garbage(ws)
        expr = ("(async () => {\n" + HELPERS.replace("__BENIGN__", json.dumps(list(BENIGN)))
                + body + "\n})()")
        out.update(cdp.evaluate(ws, expr))
    return out



def main():
    httpd, http_port = start_server()
    cdp_port = free_port()
    profile = tempfile.mkdtemp(prefix="py2dmol_lifetime_")
    proc = None
    ws = None
    results = {}
    try:
        proc, ws = cdp.launch(
            cdp_port,
            profile,
            extra_args=[
                "--no-sandbox",
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                # heap sizes that move with the heap
                "--enable-precise-memory-info",
            ],
        )
        ws.s.settimeout(240)
        ws.call("Page.enable")
        ws.call("Runtime.enable")
        ws.call("HeapProfiler.enable")
        ws.call("Emulation.setDeviceMetricsOverride", width=1000, height=700, deviceScaleFactor=1, mobile=False)
        results["retention"] = run_page(ws, http_port, RETENTION, what="retention")
        results["listeners"] = run_page(ws, http_port, LISTENERS, instrument=True, what="listeners")
        results["mounts"] = run_page(ws, http_port, MOUNTS, what="mounts")
        results["notebook25"] = run_page(
            ws, http_port, NOTEBOOK_25, instrument=True, bundle="notebook",
            ready_expr="document.readyState === 'complete' && typeof window.initializePy2DmolViewer === 'function'",
            what="notebook25",
        )
        results["allPanels"] = run_page(
            ws, http_port, ALL_PANELS, instrument=True, bundle="full",
            ready_expr="document.readyState === 'complete' && !!window.py2Dmol && typeof window.initializePy2DmolViewer === 'function'",
            what="allPanels",
        )
        results["objectLifecycle"] = run_page(
            ws, http_port, OBJECT_LIFECYCLE, what="objectLifecycle",
        )
        results["multiViewerHighlight"] = run_page(
            ws, http_port, MULTI_VIEWER_HIGHLIGHT, what="multiViewerHighlight",
        )
        results["prewarmAndBucket"] = run_page(
            ws, http_port, PREWARM_AND_BUCKET, what="prewarmAndBucket",
        )
        results["directGroupHotPath"] = run_page(
            ws, http_port, DIRECT_GROUP_HOT_PATH, what="directGroupHotPath",
        )
        results["updateFrameInPlace"] = run_page(
            ws, http_port, UPDATE_FRAME_IN_PLACE, what="updateFrameInPlace",
        )
    finally:
        if ws and ws.s:
            try:
                ws.s.close()
            except Exception:
                pass
        if proc:
            try:
                proc.kill()
                proc.wait(timeout=5)
            except Exception:
                pass
        shutil.rmtree(profile, ignore_errors=True)
        httpd.shutdown()
        httpd.server_close()

    if "--dump" in sys.argv:
        print(json.dumps(results, indent=1, sort_keys=True))
    failed = []
    for name, check, what in (
        ("retention", check_retention,
         "dispose(): 20 structure changes keep at most one renderer, the heap flat, no render after a resize, a second viewer drawing (R3)"),
        ("listeners", check_listeners,
         "dispose(): every listener, observer and channel a mount takes is given back, with controls and without (R4)"),
        ("mounts", check_mounts,
         "the latest request on an element wins, AbortSignal cancels workers, and stale dispose preserves replacement (R2/A2)"),
        ("notebook25", check_notebook_25,
         "25 notebook viewers share one page MutationObserver and auto-dispose on DOM removal (PF17/A2)"),
        ("allPanels", check_all_panels,
         "full mount with all panels returns listeners, observers, styles, and scheduler to baseline on dispose (A2)"),
        ("objectLifecycle", check_object_lifecycle,
         "public object APIs, zero-copy reads, and removeObject/clearAllObjects WebGL2 surface/opacity cleanup"),
        ("multiViewerHighlight", check_multi_viewer_highlight,
         "8 highlighted cartoon/tube multi-viewers share GL context with zero steady-state visStateUploads and clean slot teardown"),
        ("prewarmAndBucket", check_prewarm_and_bucket,
         "prewarmGL initializes WebGL2 idempotently without DOM/appResizes churn and bucketDim steps cleanly"),
        ("directGroupHotPath", check_direct_group_hot_path,
         "DirectGroup skips steady-state style/clearRect churn and reports groupFrames/groupPanes telemetry"),
        ("updateFrameInPlace", check_update_frame_in_place,
         "updateFrameInPlace mutates coords via WebGL2 station fast path with zero rebuilds and camera locked"),
    ):
        try:
            check(results[name])
            print("PASS", what)
        except AssertionError as e:
            failed.append(name)
            print("FAIL", what)
            print("     ", e)
    if failed:
        print("lifetime_browser: FAILED", ", ".join(failed))
        sys.exit(1)
    print("lifetime_browser: ok")


if __name__ == "__main__":
    main()
