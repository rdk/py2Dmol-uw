#!/usr/bin/env python3
"""Objective headless WebGL2 benchmark for examples/p2rank-visualization-examples.html.

Measures cold boot, startup/steady idle overhead, interactive drag smoothness,
synchronized 3-up camera lag, animated fly-to synchronization, feature and
recipe switching, pocket toggling, planar clip scrubbing, theme switching, and
full-page scroll responsiveness across branches/worktrees using real Chrome CDP
input events and interleaved AB/BA cold-process trials.

Zero third-party Python dependencies (pure stdlib + headless Chrome CDP).

Run:
    python3 tests/p2rank_showcase_bench.py --gpu auto --repeats 1
    python3 tests/p2rank_showcase_bench.py --targets old=/path/a new=/path/b --gpu auto --repeats 5
"""
import argparse
import base64
import functools
import glob
import hashlib
import http.server
import json
import math
import os
import re
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

DEFAULT_VIEWPORT = (1440, 900)
ALL_SCENARIOS = (
    "cold_boot",
    "startup_idle",
    "sec1_drag_spin",
    "sec5_sync3_drag",
    "sec5_sync3_flyto",
    "sec5_feature_switch",
    "sec1_recipe_switch",
    "sec3_feature_switch",
    "sec9_pocket_toggle",
    "sec10_clip_scrub",
    "theme_toggle",
    "scroll_sweep",
    "steady_idle",
)

KEY_METRICS = (
    ("cold_boot", "readyMs", "ms", "low"),
    ("cold_boot", "settledMs", "ms", "low"),
    ("cold_boot", "glDraws", "count", "low"),
    ("cold_boot", "scratchBlits", "count", "low"),
    ("cold_boot", "jsHeapMB", "MB", "low"),
    ("startup_idle", "rafCallbacks", "count", "low"),
    ("startup_idle", "glDraws", "count", "low"),
    ("startup_idle", "scratchBlits", "count", "low"),
    ("sec1_drag_spin", "fps", "fps", "high"),
    ("sec1_drag_spin", "frameP95Ms", "ms", "low"),
    ("sec1_drag_spin", "workMedMs", "ms", "low"),
    ("sec1_drag_spin", "scratchBlits", "count", "low"),
    ("sec5_sync3_drag", "fps", "fps", "high"),
    ("sec5_sync3_drag", "frameP95Ms", "ms", "low"),
    ("sec5_sync3_drag", "workMedMs", "ms", "low"),
    ("sec5_sync3_drag", "totalLaggedFrames", "frames", "low"),
    ("sec5_sync3_drag", "maxLagDeg", "deg", "low"),
    ("sec5_sync3_drag", "postSettleLagDeg", "deg", "low"),
    ("sec5_sync3_drag", "glDrawsPerFrame", "count", "low"),
    ("sec5_sync3_drag", "scratchBlits", "count", "low"),
    ("sec5_sync3_flyto", "fps", "fps", "high"),
    ("sec5_sync3_flyto", "flyLagFrames", "frames", "low"),
    ("sec5_sync3_flyto", "flyMaxLagDeg", "deg", "low"),
    ("sec5_sync3_flyto", "postFlyLagDeg", "deg", "low"),
    ("sec5_sync3_flyto", "driverAnimatedFrames", "frames", "high"),
    ("sec5_sync3_flyto", "peerAnimatedFrames", "frames", "high"),
    ("sec5_feature_switch", "totalActiveMs", "ms", "low"),
    ("sec5_feature_switch", "medSwitchMs", "ms", "low"),
    ("sec1_recipe_switch", "totalActiveMs", "ms", "low"),
    ("sec1_recipe_switch", "medRecipeMs", "ms", "low"),
    ("sec3_feature_switch", "totalActiveMs", "ms", "low"),
    ("sec3_feature_switch", "medSwitchMs", "ms", "low"),
    ("sec9_pocket_toggle", "totalActiveMs", "ms", "low"),
    ("sec9_pocket_toggle", "medToggleMs", "ms", "low"),
    ("sec10_clip_scrub", "fps", "fps", "high"),
    ("sec10_clip_scrub", "frameP95Ms", "ms", "low"),
    ("sec10_clip_scrub", "workMedMs", "ms", "low"),
    ("theme_toggle", "toDarkActiveMs", "ms", "low"),
    ("theme_toggle", "toLightActiveMs", "ms", "low"),
    ("theme_toggle", "avgActiveMs", "ms", "low"),
    ("theme_toggle", "maxStallMs", "ms", "low"),
    ("scroll_sweep", "fps", "fps", "high"),
    ("scroll_sweep", "frameP95Ms", "ms", "low"),
    ("scroll_sweep", "workMedMs", "ms", "low"),
    ("steady_idle", "rafCallbacks", "count", "low"),
    ("steady_idle", "glDraws", "count", "low"),
    ("steady_idle", "scratchBlits", "count", "low"),
    ("steady_idle", "groupPresents", "count", "low"),
)

PRELOAD_PROBE_JS = r"""
(() => {
  if (window.__p2Bench) return;
  const origRaf = window.requestAnimationFrame.bind(window);
  const origCaf = window.cancelAnimationFrame.bind(window);
  const errors = [];
  window.addEventListener('error', (e) => {
    errors.push(String(e && (e.message || e.error) || 'error'));
  });
  window.addEventListener('unhandledrejection', (e) => {
    errors.push(String(e && e.reason || 'unhandledrejection'));
  });

  const glStats = {
    draws: 0,
    instancedDraws: 0,
    tris: 0,
    blits: 0,
    linkPrograms: 0,
    uploads: 0,
    readPixels: 0,
  };
  let rafScheduled = 0;
  let rafCallbacks = 0;
  let lastActivityMs = performance.now();
  let trackActivity = true;
  let trackRaf = true;
  let trackGl = true;
  let workBuckets = Object.create(null);
  let activeProbe = null;
  let glWrapped = false;

  const markActivity = () => {
    const t = performance.now();
    if (t > lastActivityMs) lastActivityMs = t;
  };

  function triCount(mode, count, instances) {
    const c = count | 0;
    const n = instances > 0 ? (instances | 0) : 0;
    if (c <= 0 || n <= 0) return 0;
    if (mode === 4) return Math.floor(c / 3) * n;
    if (mode === 5 || mode === 6) return Math.max(0, c - 2) * n;
    return 0;
  }

  function wrapWebGL2() {
    if (glWrapped || typeof WebGL2RenderingContext === 'undefined') return;
    glWrapped = true;
    const proto = WebGL2RenderingContext.prototype;
    const origDrawArrays = proto.drawArrays;
    const origDrawArraysInstanced = proto.drawArraysInstanced;
    const origDrawElements = proto.drawElements;
    const origDrawElementsInstanced = proto.drawElementsInstanced;
    const origBlit = proto.blitFramebuffer;
    const origLink = proto.linkProgram;
    const origBuf = proto.bufferData;
    const origTex = proto.texImage2D;
    const origRead = proto.readPixels;

    proto.drawArrays = function (mode, first, count) {
      if (trackGl) {
        glStats.draws++;
        glStats.tris += triCount(mode, count, 1);
        markActivity();
      }
      return origDrawArrays.apply(this, arguments);
    };
    proto.drawArraysInstanced = function (mode, first, count, instanceCount) {
      if (trackGl) {
        glStats.draws++;
        glStats.instancedDraws++;
        glStats.tris += triCount(mode, count, instanceCount);
        markActivity();
      }
      return origDrawArraysInstanced.apply(this, arguments);
    };
    proto.drawElements = function (mode, count, type, offset) {
      if (trackGl) {
        glStats.draws++;
        glStats.tris += triCount(mode, count, 1);
        markActivity();
      }
      return origDrawElements.apply(this, arguments);
    };
    proto.drawElementsInstanced = function (mode, count, type, offset, instanceCount) {
      if (trackGl) {
        glStats.draws++;
        glStats.instancedDraws++;
        glStats.tris += triCount(mode, count, instanceCount);
        markActivity();
      }
      return origDrawElementsInstanced.apply(this, arguments);
    };
    if (origBlit) {
      proto.blitFramebuffer = function () {
        if (trackGl) {
          glStats.blits++;
          markActivity();
        }
        return origBlit.apply(this, arguments);
      };
    }
    if (origLink) {
      proto.linkProgram = function () {
        if (trackGl) {
          glStats.linkPrograms++;
          markActivity();
        }
        return origLink.apply(this, arguments);
      };
    }
    if (origBuf) {
      proto.bufferData = function () {
        if (trackGl) {
          glStats.uploads++;
          markActivity();
        }
        return origBuf.apply(this, arguments);
      };
    }
    if (origTex) {
      proto.texImage2D = function () {
        if (trackGl) {
          glStats.uploads++;
          markActivity();
        }
        return origTex.apply(this, arguments);
      };
    }
    if (origRead) {
      proto.readPixels = function () {
        if (trackGl) {
          glStats.readPixels++;
        }
        return origRead.apply(this, arguments);
      };
    }
  }
  wrapWebGL2();

  window.requestAnimationFrame = function (cb) {
    if (typeof cb !== 'function') return origRaf(cb);
    if (trackRaf) rafScheduled++;
    return origRaf((ts) => {
      if (trackRaf) {
        rafCallbacks++;
        if (trackActivity) markActivity();
      }
      const t0 = performance.now();
      try {
        cb(ts);
      } finally {
        const dt = performance.now() - t0;
        if (activeProbe && activeProbe.active) {
          const key = Math.round(ts);
          const existing = activeProbe.frameByKey[key];
          if (existing) existing.workMs += dt;
          else workBuckets[key] = (workBuckets[key] || 0) + dt;
        }
      }
    });
  };

  function safeOcc() {
    try {
      const g = window.py2dmolCartoonGPU;
      return (g && typeof g.occStats === 'function') ? g.occStats() : null;
    } catch (_) {
      return null;
    }
  }

  function safeWorkers() {
    try {
      const w = window.py2dmolWorkers;
      return (w && typeof w.getStats === 'function') ? w.getStats() : null;
    } catch (_) {
      return null;
    }
  }

  function safeLayers() {
    try {
      const l = window.py2dmolLayers;
      return (l && typeof l.stats === 'function') ? l.stats() : null;
    } catch (_) {
      return null;
    }
  }

  function snapshotCounters() {
    return {
      nowMs: performance.now(),
      gl: {
        draws: glStats.draws,
        instancedDraws: glStats.instancedDraws,
        tris: glStats.tris,
        blits: glStats.blits,
        linkPrograms: glStats.linkPrograms,
        uploads: glStats.uploads,
        readPixels: glStats.readPixels,
      },
      raf: { scheduled: rafScheduled, callbacks: rafCallbacks },
      occ: safeOcc(),
      workers: safeWorkers(),
      layers: safeLayers(),
    };
  }

  const probeMc = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;

  function startFrameProbe(mode) {
    if (activeProbe && activeProbe.active) {
      activeProbe.active = false;
      if (activeProbe.rafId) origCaf(activeProbe.rafId);
    }
    workBuckets = Object.create(null);
    const probe = {
      active: true,
      rafId: 0,
      prevTs: null,
      frames: [],
      frameByKey: Object.create(null),
      mode: mode || 'none',
    };
    activeProbe = probe;
    const sampleCam = () => {
      if (probe.mode === 'compare') {
        const vs = window.__p2rankShowcase && window.__p2rankShowcase.viewers;
        if (!vs) return null;
        const cA = vs.cmpA && typeof vs.cmpA.getCamera === 'function' ? vs.cmpA.getCamera() : null;
        const cB = vs.cmpB && typeof vs.cmpB.getCamera === 'function' ? vs.cmpB.getCamera() : null;
        const cC = vs.cmpC && typeof vs.cmpC.getCamera === 'function' ? vs.cmpC.getCamera() : null;
        return {
          A: cA ? cA.rotation : null,
          B: cB ? cB.rotation : null,
          C: cC ? cC.rotation : null,
        };
      }
      if (probe.mode === 'pockets') {
        const vs = window.__p2rankShowcase && window.__p2rankShowcase.viewers;
        const vp = vs && vs.pockets;
        const c = vp && typeof vp.getCamera === 'function' ? vp.getCamera() : null;
        return c ? { R: c.rotation } : null;
      }
      return null;
    };
    if (probeMc) {
      probeMc.port1.onmessage = (ev) => {
        if (!probe.active) return;
        const f = probe.frames[ev.data];
        if (f) f.cam = sampleCam();
      };
    }
    const tick = (ts) => {
      if (!probe.active) return;
      const key = Math.round(ts);
      const dtMs = probe.prevTs === null ? null : (ts - probe.prevTs);
      probe.prevTs = ts;
      const entry = {
        ts,
        dtMs,
        workMs: workBuckets[key] || 0,
        cam: sampleCam(),
      };
      delete workBuckets[key];
      probe.frameByKey[key] = entry;
      const idx = probe.frames.push(entry) - 1;
      if (probeMc) probeMc.port2.postMessage(idx);
      probe.rafId = origRaf(tick);
    };
    probe.rafId = origRaf(tick);
  }

  function stopFrameProbe() {
    if (!activeProbe) return { frames: [] };
    const p = activeProbe;
    p.active = false;
    if (p.rafId) origCaf(p.rafId);
    p.rafId = 0;
    if (probeMc) probeMc.port1.onmessage = null;
    p.frameByKey = Object.create(null);
    activeProbe = null;
    workBuckets = Object.create(null);
    return { frames: p.frames };
  }

  function hasSurfaceInFlight() {
    const sc = window.__p2rankShowcase;
    const vs = (sc && Array.isArray(sc.allViewers)) ? sc.allViewers : [];
    for (let i = 0; i < vs.length; i++) {
      const m = vs[i] && vs[i]._surfaceInFlightGens;
      if (m && typeof m.values === 'function') {
        for (const g of m.values()) {
          if (g) return true;
        }
      }
    }
    return false;
  }

  function waitRafs(n) {
    return new Promise((resolve) => {
      let left = n | 0;
      const step = () => {
        if (left-- <= 0) { resolve(); return; }
        origRaf(step);
      };
      origRaf(step);
    });
  }

  function beginActivity() {
    lastActivityMs = performance.now();
    return lastActivityMs;
  }

  function waitSettled(t0, timeoutMs = 15000) {
    const startWall = performance.now();
    const refT0 = (typeof t0 === 'number' && Number.isFinite(t0)) ? t0 : startWall;
    return new Promise((resolve) => {
      let quiet = 0;
      let prevDraws = glStats.draws;
      let prevBlits = glStats.blits;
      let prevW = safeWorkers();
      let prevDispatched = prevW ? (prevW.dispatched || 0) : 0;
      let prevCompleted = prevW ? (prevW.completed || 0) : 0;
      let prevRafTs = null;
      let maxFrameGapMs = 0;
      let frames = 0;

      const check = (ts) => {
        frames++;
        if (prevRafTs !== null) {
          const dt = ts - prevRafTs;
          if (dt > maxFrameGapMs) maxFrameGapMs = dt;
        }
        prevRafTs = ts;
        const curDraws = glStats.draws;
        const curBlits = glStats.blits;
        const w = safeWorkers();
        const wDisp = w ? (w.dispatched || 0) : 0;
        const wDone = w ? (w.completed || 0) : 0;
        const wBusy = w ? ((w.activeWorkers || 0) > 0) : false;
        const surfBusy = hasSurfaceInFlight();
        const dirty = (curDraws !== prevDraws) || (curBlits !== prevBlits) || (wDisp !== prevDispatched) || (wDone !== prevCompleted) || wBusy || surfBusy;
        if (dirty) {
          prevDraws = curDraws;
          prevBlits = curBlits;
          prevDispatched = wDisp;
          prevCompleted = wDone;
          quiet = 0;
        } else if (frames >= 3) {
          quiet++;
        }
        const now = performance.now();
        if (quiet >= 3 || (now - startWall) >= timeoutMs) {
          resolve({
            settledMs: now - refT0,
            activeMs: Math.max(0, lastActivityMs - refT0),
            maxFrameGapMs,
            timedOut: quiet < 3,
          });
          return;
        }
        origRaf(check);
      };
      origRaf(check);
    });
  }

  function rotDiffDeg(R1, R2) {
    if (!R1 || !R2) return NaN;
    let tr = 0;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) tr += R1[i][j] * R2[i][j];
    }
    const c = Math.max(-1, Math.min(1, (tr - 1) * 0.5));
    return Math.acos(c) * 180 / Math.PI;
  }

  function sampleCompare() {
    const vs = window.__p2rankShowcase && window.__p2rankShowcase.viewers;
    if (!vs) return null;
    return {
      A: vs.cmpA && vs.cmpA.getCamera ? vs.cmpA.getCamera()?.rotation : null,
      B: vs.cmpB && vs.cmpB.getCamera ? vs.cmpB.getCamera()?.rotation : null,
      C: vs.cmpC && vs.cmpC.getCamera ? vs.cmpC.getCamera()?.rotation : null,
    };
  }

  function calmViewers(keys) {
    const vs = window.__p2rankShowcase && window.__p2rankShowcase.viewers;
    if (!vs) return;
    for (let i = 0; i < keys.length; i++) {
      const v = vs[keys[i]];
      if (!v) continue;
      v.spinVelocityX = 0;
      v.spinVelocityY = 0;
      v._focusAnim = null;
      if (v._orientAnim) v._orientAnim.active = false;
      v.isOrientAnimating = false;
    }
  }

  window.__p2Bench = {
    errors,
    glStats,
    beginActivity,
    snapshotCounters,
    startFrameProbe,
    stopFrameProbe,
    waitRafs,
    waitSettled,
    rotDiffDeg,
    sampleCompare,
    calmViewers,
    origRaf,
    setTrackers: (raf, gl, act) => {
      trackRaf = !!raf;
      trackGl = !!gl;
      trackActivity = !!act;
    },
    getErrors: () => errors.slice(),
    setInputRangeValue: (id, val) => {
      const el = document.getElementById(id);
      if (!el) throw new Error('missing range #' + id);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, String(val));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };
})();
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128


def start_http_server(directory):
    handler = functools.partial(QuietHandler, directory=directory)
    httpd = ThreadedHTTPServer(("127.0.0.1", 0), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, httpd.server_address[1]


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class WS:
    """Minimal RFC 6455 WebSocket client for headless Chromium DevTools Protocol."""

    def __init__(self, url, timeout=90):
        _, rest = url.split("://", 1)
        hostport, path = rest.split("/", 1)
        host, port = hostport.split(":")
        self.sock = socket.create_connection((host, int(port)))
        self.sock.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET /{path} HTTP/1.1\r\n"
            f"Host: {hostport}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise IOError("WebSocket handshake closed")
            buf += chunk
        self.buf = buf.split(b"\r\n\r\n", 1)[1]
        self.msg_id = 0

    def _recv_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise IOError("WebSocket closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _send_frame(self, opcode, data):
        n = len(data)
        header = bytearray([0x80 | opcode])
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack(">H", n)
        else:
            header.append(0x80 | 127)
            header += struct.pack(">Q", n)
        mask = os.urandom(4)
        header += mask
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        self.sock.sendall(bytes(header) + masked)

    def _recv_msg(self):
        payload = bytearray()
        while True:
            b0, b1 = self._recv_exact(2)
            fin = (b0 & 0x80) != 0
            op = b0 & 0x0F
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._recv_exact(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._recv_exact(8))[0]
            frame = self._recv_exact(n)
            if op == 0x9:
                self._send_frame(0xA, frame)
                continue
            if op == 0x8:
                raise IOError("WebSocket closed by target")
            payload.extend(frame)
            if fin:
                break
        return json.loads(payload.decode("utf-8")) if payload else {}

    def call(self, method, **params):
        self.msg_id += 1
        mid = self.msg_id
        self._send_frame(0x1, json.dumps({"id": mid, "method": method, "params": params}).encode("utf-8"))
        while True:
            msg = self._recv_msg()
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method}: {msg['error']}")
                return msg.get("result", {})

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def chrome_binary():
    env_bin = os.environ.get("PY2DMOL_CHROME")
    if env_bin and os.path.exists(env_bin):
        return env_bin
    mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    if os.path.exists(mac):
        return mac
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    for pat in (
        os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome"),
        os.path.expanduser("~/.cache/ms-playwright/chromium_headless_shell-*/chrome-linux*/headless_shell"),
        os.path.expanduser("~/.cache/ms-playwright/chromium_headless_shell-*/chrome-linux*/chrome-headless-shell"),
        os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
        os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium"),
        os.path.expanduser("~/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-mac*/chrome-headless-shell"),
    ):
        for hit in sorted(glob.glob(pat), reverse=True):
            if os.path.isfile(hit) and os.access(hit, os.X_OK):
                return hit
    raise RuntimeError("No Chrome/Chromium binary found (set PY2DMOL_CHROME)")


def safe_profile_dir(profile):
    abs_p = os.path.abspath(profile)
    if len(os.path.join(abs_p, "SingletonSocket")) <= 95:
        return abs_p
    digest = hashlib.sha256(abs_p.encode("utf-8")).hexdigest()[:16]
    return os.path.join("/tmp", "py2dmol-bench-" + digest)


def resolve_gpu_backend(gpu_arg):
    if gpu_arg == "auto":
        return "metal" if sys.platform == "darwin" else "egl"
    return gpu_arg


def gpu_chrome_flags(backend, disable_shader_cache=False):
    flags_map = {
        "metal": ["--use-gl=angle", "--use-angle=metal", "--enable-webgl", "--ignore-gpu-blocklist"],
        "egl": ["--no-sandbox", "--use-gl=angle", "--use-angle=gl-egl", "--enable-webgl", "--ignore-gpu-blocklist"],
        "vulkan": [
            "--no-sandbox", "--use-gl=angle", "--use-angle=vulkan",
            "--enable-features=Vulkan", "--enable-webgl", "--ignore-gpu-blocklist",
        ],
        "swiftshader": ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
    }
    if backend not in flags_map:
        raise ValueError(f"Unsupported GPU backend: {backend}")
    args = list(flags_map[backend])
    if disable_shader_cache:
        args.append("--disable-gpu-shader-disk-cache")
    return args


def launch_cdp(port, profile, gpu_flags, disable_shader_cache=False):
    resolved = safe_profile_dir(profile)
    subprocess.run(["pkill", "-9", "-f", "user-data-dir=" + resolved], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.rmtree(resolved, ignore_errors=True)
    cmd = [
        chrome_binary(),
        "--headless=new",
        "--user-data-dir=" + resolved,
        "--no-first-run",
        "--hide-scrollbars",
        f"--remote-debugging-port={port}",
        "--password-store=basic",
        "--disable-background-networking",
        "--disable-component-update",
    ]
    if sys.platform.startswith("linux") and "--no-sandbox" not in gpu_flags:
        cmd.append("--no-sandbox")
    cmd.extend(gpu_flags)
    cmd.append("about:blank")
    env = dict(os.environ)
    if disable_shader_cache:
        env["__GL_SHADER_DISK_CACHE"] = "0"
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    deadline = time.time() + 30.0
    while time.time() < deadline:
        try:
            targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2))
            for tgt in targets:
                if tgt.get("type") == "page":
                    return proc, resolved, WS(tgt["webSocketDebuggerUrl"])
        except Exception:
            time.sleep(0.25)
    proc.kill()
    raise RuntimeError("Timed out waiting for Chrome CDP target")


def cdp_eval(ws, expr, await_promise=True):
    res = ws.call("Runtime.evaluate", expression=expr, awaitPromise=await_promise, returnByValue=True)
    if "exceptionDetails" in res:
        det = res["exceptionDetails"]
        msg = det.get("exception", {}).get("description") or det.get("text") or str(det)
        raise RuntimeError(msg)
    return res.get("result", {}).get("value")


def cdp_wait_for(ws, expr, timeout=60.0, what=""):
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            if cdp_eval(ws, expr, False):
                return
        except Exception as exc:
            last_err = exc
        time.sleep(0.2)
    extra = f" ({last_err})" if last_err else ""
    raise RuntimeError(f"Timed out waiting for {what or expr}{extra}")


def cdp_drag_125hz(ws, cx, cy, steps, dx, dy, step_sec=0.008):
    x = float(cx)
    y = float(cy)
    ws.call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", buttons=1, clickCount=1)
    for _ in range(steps):
        x += dx
        y += dy
        ws.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y, button="left", buttons=1)
        time.sleep(step_sec)
    ws.call("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", buttons=0, clickCount=1)


def percentile(values, q):
    if not values:
        return None
    s = sorted(values)
    if len(s) == 1:
        return float(s[0])
    pos = (len(s) - 1) * q
    lo = int(math.floor(pos))
    hi = min(len(s) - 1, lo + 1)
    frac = pos - lo
    return float(s[lo] * (1.0 - frac) + s[hi] * frac)


def median(values):
    return percentile(values, 0.5)


def mean(values):
    return (sum(values) / len(values)) if values else None


def rot_deg(r1, r2):
    if not r1 or not r2:
        return None
    tr = sum(r1[i][j] * r2[i][j] for i in range(3) for j in range(3))
    c = max(-1.0, min(1.0, (tr - 1.0) * 0.5))
    return math.degrees(math.acos(c))


def counter_delta(s0, s1):
    gl0, gl1 = s0["gl"], s1["gl"]
    occ0 = s0.get("occ") or {}
    occ1 = s1.get("occ") or {}
    w0 = s0.get("workers") or {}
    w1 = s1.get("workers") or {}

    def diff_map(a, b, keys):
        return {k: int(b.get(k, 0)) - int(a.get(k, 0)) for k in keys}

    return {
        "wallMs": round(s1["nowMs"] - s0["nowMs"], 3),
        "gl": diff_map(gl0, gl1, ("draws", "instancedDraws", "tris", "blits", "linkPrograms", "uploads", "readPixels")),
        "raf": {
            "scheduled": int(s1["raf"]["scheduled"]) - int(s0["raf"]["scheduled"]),
            "callbacks": int(s1["raf"]["callbacks"]) - int(s0["raf"]["callbacks"]),
        },
        "occ": diff_map(
            occ0, occ1,
            (
                "occAllocs", "appResizes", "aoPasses", "aoSkipsMotion", "visStateUploads",
                "projectCalls", "projectMarkCalls", "groupPresents", "viewportOverlayPresents",
                "voSkippedOffscreen", "scratchBlits", "singlePresents", "plainBlits",
            ),
        ),
        "workers": diff_map(w0, w1, ("dispatched", "completed", "fallbackCount", "transferredBytes")),
    }


def frame_stats(frames, delta):
    dts = [float(f["dtMs"]) for f in frames if f.get("dtMs") is not None and f["dtMs"] > 0]
    works = [float(f["workMs"]) for f in frames if f.get("workMs") is not None]
    n_frames = max(1, len(frames))
    med_dt = median(dts)
    fps = (1000.0 / med_dt) if med_dt and med_dt > 0 else 0.0
    jank = sum(1 for dt in dts if dt > 25.0)
    return {
        "frameCount": len(frames),
        "fps": round(fps, 2),
        "frameMedMs": round(med_dt, 3) if med_dt is not None else None,
        "frameP95Ms": round(percentile(dts, 0.95), 3) if dts else None,
        "frameMaxMs": round(max(dts), 3) if dts else None,
        "workMedMs": round(median(works), 3) if works else None,
        "workP95Ms": round(percentile(works, 0.95), 3) if works else None,
        "jankGt25ms": int(jank),
        "glDraws": delta["gl"]["draws"],
        "glDrawsPerFrame": round(delta["gl"]["draws"] / n_frames, 3),
        "glBlitsPerFrame": round(delta["gl"]["blits"] / n_frames, 3),
        "aoPasses": delta["occ"]["aoPasses"],
        "aoSkipsMotion": delta["occ"]["aoSkipsMotion"],
        "scratchBlits": delta["occ"]["scratchBlits"],
        "groupPresents": delta["occ"]["groupPresents"],
    }


def collect_target_metadata(label, repo_dir):
    repo_dir = os.path.abspath(repo_dir)
    bundle_path = os.path.join(repo_dir, "py2Dmol", "resources", "bundles", "py2Dmol.embed.min.js")
    showcase_path = os.path.join(repo_dir, "examples", "p2rank-visualization-examples.html")
    init_path = os.path.join(repo_dir, "py2Dmol", "__init__.py")

    def sha_and_len(path):
        data = open(path, "rb").read()
        return hashlib.sha256(data).hexdigest(), len(data)

    if not os.path.isfile(showcase_path):
        raise FileNotFoundError(f"Missing showcase file: {showcase_path}")
    if not os.path.isfile(bundle_path):
        raise FileNotFoundError(f"Missing embed bundle: {bundle_path}")

    b_sha, b_len = sha_and_len(bundle_path)
    s_sha, s_len = sha_and_len(showcase_path)
    py_ver = "?"
    if os.path.isfile(init_path):
        m = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', open(init_path, encoding="utf-8").read())
        if m:
            py_ver = m.group(1)

    git_sha = "?"
    git_ref = "?"
    try:
        git_sha = subprocess.check_output(["git", "-C", repo_dir, "rev-parse", "--short=8", "HEAD"], text=True).strip()
        git_ref = subprocess.check_output(["git", "-C", repo_dir, "rev-parse", "--abbrev-ref", "HEAD"], text=True).strip()
    except Exception:
        pass

    return {
        "label": label,
        "repo": repo_dir,
        "gitRef": git_ref,
        "gitSha": git_sha,
        "py2dmolVersion": py_ver,
        "bundleSha256": b_sha,
        "bundleBytes": b_len,
        "showcaseSha256": s_sha,
        "showcaseBytes": s_len,
    }


def _scroll_canvas_center(ws, wrapper_id):
    return cdp_eval(
        ws,
        f"""(() => {{
          const wrap = document.getElementById({json.dumps(wrapper_id)});
          if (!wrap) return null;
          wrap.scrollIntoView({{ block: 'center', behavior: 'instant' }});
          const cv = wrap.querySelector('canvas');
          if (!cv) return null;
          return true;
        }})()""",
    )


def _get_canvas_center(ws, wrapper_id):
    return cdp_eval(
        ws,
        f"""(() => {{
          const wrap = document.getElementById({json.dumps(wrapper_id)});
          const cv = wrap ? wrap.querySelector('canvas') : null;
          if (!cv) return null;
          const r = cv.getBoundingClientRect();
          const cx = r.left + r.width * 0.5;
          const cy = r.top + r.height * 0.5;
          const hit = document.elementFromPoint(cx, cy);
          return {{
            x: cx,
            y: cy,
            w: r.width,
            h: r.height,
            hitCanvas: hit === cv,
            hitTag: hit ? hit.tagName : null,
            scrollY: window.scrollY,
          }};
        }})()""",
    )


def _require_canvas_center(ws, wrapper_id):
    center = _get_canvas_center(ws, wrapper_id)
    if not center:
        raise RuntimeError(f"Missing #{wrapper_id} canvas")
    if not center.get("hitCanvas"):
        raise RuntimeError(
            f"#{wrapper_id} center ({center['x']:.1f}, {center['y']:.1f}) not hit-testable: "
            f"hitTag={center.get('hitTag')} scrollY={center.get('scrollY')}"
        )
    return center


def run_cold_boot(ws, url):
    ws.call("Page.enable")
    ws.call("Performance.enable")
    ws.call("Page.addScriptToEvaluateOnNewDocument", source=PRELOAD_PROBE_JS)

    t0 = time.perf_counter()
    ws.call("Page.navigate", url=url)
    cdp_wait_for(ws, "window.__p2rankShowcaseReady === true", timeout=90.0, what="__p2rankShowcaseReady")
    ready_ms = (time.perf_counter() - t0) * 1000.0

    settle = cdp_eval(
        ws,
        f"""(async () => {{
          const st = await window.__p2Bench.waitSettled(0, 15000);
          const snap = window.__p2Bench.snapshotCounters();
          const nav = performance.getEntriesByType('navigation')[0];
          const cv = document.createElement('canvas');
          const gl = cv.getContext('webgl2');
          const ext = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
          const unmasked = (gl && ext) ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : (gl ? gl.getParameter(gl.RENDERER) : 'none');
          return {{
            settle: st,
            snap,
            nav: nav ? {{ domContentLoadedMs: nav.domContentLoadedEventEnd, loadEventMs: nav.loadEventEnd }} : null,
            unmasked,
            dpr: window.devicePixelRatio || 1,
            errors: window.__p2Bench.getErrors(),
          }};
        }})()""",
    )
    total_ms = (time.perf_counter() - t0) * 1000.0
    if settle.get("errors"):
        raise RuntimeError(f"Page errors on boot: {settle['errors']}")

    perf_metrics = ws.call("Performance.getMetrics").get("metrics", [])
    heap_bytes = 0.0
    for m in perf_metrics:
        if m.get("name") == "JSHeapUsedSize":
            heap_bytes = float(m.get("value") or 0.0)
            break

    snap = settle["snap"]
    occ = snap.get("occ") or {}
    w = snap.get("workers") or {}
    nav = settle.get("nav") or {}
    gl = snap["gl"]

    env_info = {
        "unmaskedRenderer": settle.get("unmasked"),
        "dpr": settle.get("dpr"),
    }
    res = {
        "readyMs": round(ready_ms, 2),
        "settledMs": round(total_ms, 2),
        "postReadyActiveMs": round(float(settle["settle"].get("activeMs") or 0.0), 2),
        "domContentLoadedMs": round(float(nav.get("domContentLoadedMs") or 0.0), 2),
        "loadEventMs": round(float(nav.get("loadEventMs") or 0.0), 2),
        "glDraws": int(gl["draws"]),
        "glInstancedDraws": int(gl["instancedDraws"]),
        "glBlits": int(gl["blits"]),
        "glLinkPrograms": int(gl["linkPrograms"]),
        "occAllocs": int(occ.get("occAllocs") or 0),
        "appResizes": int(occ.get("appResizes") or 0),
        "aoPasses": int(occ.get("aoPasses") or 0),
        "scratchBlits": int(occ.get("scratchBlits") or 0),
        "workersDispatched": int(w.get("dispatched") or 0),
        "jsHeapMB": round(heap_bytes / (1024.0 * 1024.0), 2),
    }
    return res, env_info


def run_idle_window(ws, duration_sec):
    s0 = cdp_eval(
        ws,
        """(() => {
          window.__p2Bench.setTrackers(true, true, true);
          return window.__p2Bench.snapshotCounters();
        })()""",
    )
    time.sleep(duration_sec)
    s1 = cdp_eval(ws, "window.__p2Bench.snapshotCounters()")
    d = counter_delta(s0, s1)
    return {
        "windowMs": round(d["wallMs"], 1),
        "rafCallbacks": d["raf"]["callbacks"],
        "glDraws": d["gl"]["draws"],
        "glBlits": d["gl"]["blits"],
        "scratchBlits": d["occ"]["scratchBlits"],
        "groupPresents": d["occ"]["groupPresents"],
        "viewportOverlayPresents": d["occ"]["viewportOverlayPresents"],
        "aoPasses": d["occ"]["aoPasses"],
    }


def run_sec1_drag_spin(ws):
    _scroll_canvas_center(ws, "v-pockets")
    cdp_eval(ws, "window.__p2Bench.waitRafs(3)")
    center = _require_canvas_center(ws, "v-pockets")

    prep = cdp_eval(
        ws,
        """(() => {
          const vp = window.__p2rankShowcase.viewers.pockets;
          window.__p2Bench.calmViewers(['pockets']);
          const r0 = vp.getCamera() ? vp.getCamera().rotation : null;
          const s0 = window.__p2Bench.snapshotCounters();
          window.__p2Bench.startFrameProbe('pockets');
          return { r0, s0 };
        })()""",
    )
    cdp_drag_125hz(ws, center["x"], center["y"], steps=24, dx=6.0, dy=2.0, step_sec=0.008)
    time.sleep(0.55)
    after = cdp_eval(
        ws,
        """(() => {
          const probe = window.__p2Bench.stopFrameProbe();
          const s1 = window.__p2Bench.snapshotCounters();
          const vp = window.__p2rankShowcase.viewers.pockets;
          const r1 = vp.getCamera() ? vp.getCamera().rotation : null;
          window.__p2Bench.calmViewers(['pockets']);
          return { probe, s1, r1 };
        })()""",
    )
    delta = counter_delta(prep["s0"], after["s1"])
    out = frame_stats(after["probe"]["frames"], delta)
    rdeg = rot_deg(prep["r0"], after["r1"])
    out["rotDeltaDeg"] = round(rdeg, 2) if rdeg is not None else 0.0
    out["errors"] = len(cdp_eval(ws, "window.__p2Bench.getErrors()"))
    return out


def _evaluate_compare_frames(frames, driver_key):
    peers = [k for k in ("A", "B", "C") if k != driver_key]
    lag_series = []
    lagged_frames = 0
    for f in frames:
        cam = f.get("cam") or {}
        rd = cam.get(driver_key)
        if not rd:
            continue
        frame_max = 0.0
        valid = False
        for pk in peers:
            rp = cam.get(pk)
            if rp:
                err = rot_deg(rd, rp)
                if err is not None:
                    valid = True
                    if err > frame_max:
                        frame_max = err
        if valid:
            lag_series.append(frame_max)
            if frame_max > 0.05:
                lagged_frames += 1
    return {
        "laggedFrames": lagged_frames,
        "maxLagDeg": round(max(lag_series), 4) if lag_series else 0.0,
        "meanLagDeg": round(mean(lag_series), 4) if lag_series else 0.0,
    }


def run_sec5_sync3_drag(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    cdp_eval(ws, "window.__p2Bench.waitRafs(4)")
    pane_specs = (("A", "v-cmp-a", "cmpA"), ("B", "v-cmp-b", "cmpB"), ("C", "v-cmp-c", "cmpC"))
    per_pane = {}

    for key, div_id, vkey in pane_specs:
        cdp_eval(
            ws,
            """(async () => {
              window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
              await new Promise((r) => setTimeout(r, 250));
              await window.__p2Bench.waitRafs(3);
            })()""",
        )
        center = _require_canvas_center(ws, div_id)
        prep = cdp_eval(
            ws,
            f"""(() => {{
              const v = window.__p2rankShowcase.viewers[{json.dumps(vkey)}];
              const r0 = v.getCamera() ? v.getCamera().rotation : null;
              const s0 = window.__p2Bench.snapshotCounters();
              window.__p2Bench.startFrameProbe('compare');
              return {{ r0, s0 }};
            }})()""",
        )
        cdp_drag_125hz(ws, center["x"], center["y"], steps=28, dx=6.0, dy=1.5, step_sec=0.008)
        time.sleep(0.50)
        after = cdp_eval(
            ws,
            f"""(() => {{
              const probe = window.__p2Bench.stopFrameProbe();
              const s1 = window.__p2Bench.snapshotCounters();
              const c = window.__p2Bench.sampleCompare();
              window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
              return {{ probe, s1, c }};
            }})()""",
        )
        delta = counter_delta(prep["s0"], after["s1"])
        st = frame_stats(after["probe"]["frames"], delta)
        lag = _evaluate_compare_frames(after["probe"]["frames"], key)
        c_end = after["c"] or {}
        peers = [p for p in ("A", "B", "C") if p != key]
        end_lag = max(
            [rot_deg(c_end.get(key), c_end.get(p)) or 0.0 for p in peers],
            default=0.0,
        )
        drot = rot_deg(prep["r0"], c_end.get(key)) or 0.0
        st.update(lag)
        st["postSettleLagDeg"] = round(end_lag, 4)
        st["driverRotDeltaDeg"] = round(drot, 2)
        per_pane[key] = st

    all_fps = [per_pane[k]["fps"] for k in ("A", "B", "C")]
    all_med = [per_pane[k]["frameMedMs"] for k in ("A", "B", "C") if per_pane[k]["frameMedMs"] is not None]
    all_p95 = [per_pane[k]["frameP95Ms"] for k in ("A", "B", "C") if per_pane[k]["frameP95Ms"] is not None]
    all_max = [per_pane[k]["frameMaxMs"] for k in ("A", "B", "C") if per_pane[k]["frameMaxMs"] is not None]
    all_wmed = [per_pane[k]["workMedMs"] for k in ("A", "B", "C") if per_pane[k]["workMedMs"] is not None]
    all_wp95 = [per_pane[k]["workP95Ms"] for k in ("A", "B", "C") if per_pane[k]["workP95Ms"] is not None]

    return {
        "fps": round(median(all_fps), 2) if all_fps else 0.0,
        "frameMedMs": round(median(all_med), 3) if all_med else None,
        "frameP95Ms": round(max(all_p95), 3) if all_p95 else None,
        "frameMaxMs": round(max(all_max), 3) if all_max else None,
        "workMedMs": round(median(all_wmed), 3) if all_wmed else None,
        "workP95Ms": round(max(all_wp95), 3) if all_wp95 else None,
        "jankGt25ms": sum(per_pane[k]["jankGt25ms"] for k in ("A", "B", "C")),
        "totalLaggedFrames": sum(per_pane[k]["laggedFrames"] for k in ("A", "B", "C")),
        "maxLagDeg": max(per_pane[k]["maxLagDeg"] for k in ("A", "B", "C")),
        "meanLagDeg": round(mean([per_pane[k]["meanLagDeg"] for k in ("A", "B", "C")]), 4),
        "postSettleLagDeg": max(per_pane[k]["postSettleLagDeg"] for k in ("A", "B", "C")),
        "glDrawsPerFrame": round(mean([per_pane[k]["glDrawsPerFrame"] for k in ("A", "B", "C")]), 3),
        "glBlitsPerFrame": round(mean([per_pane[k]["glBlitsPerFrame"] for k in ("A", "B", "C")]), 3),
        "groupPresents": sum(per_pane[k]["groupPresents"] for k in ("A", "B", "C")),
        "scratchBlits": sum(per_pane[k]["scratchBlits"] for k in ("A", "B", "C")),
        "aoPasses": sum(per_pane[k]["aoPasses"] for k in ("A", "B", "C")),
        "aoSkipsMotion": sum(per_pane[k]["aoSkipsMotion"] for k in ("A", "B", "C")),
        "minDriverRotDeltaDeg": min(per_pane[k]["driverRotDeltaDeg"] for k in ("A", "B", "C")),
        "perPane": per_pane,
    }


def run_sec5_sync3_flyto(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    cdp_eval(ws, "window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']); window.__p2Bench.waitRafs(3)")
    flights = []

    for fly_val in ("1", "3"):
        prep = cdp_eval(
            ws,
            f"""(() => {{
              window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
              const s0 = window.__p2Bench.snapshotCounters();
              const btn = document.querySelector('[data-cmp-fly={json.dumps(fly_val)}]');
              if (!btn) throw new Error('missing fly button');
              window.__p2Bench.startFrameProbe('compare');
              btn.click();
              return {{ s0 }};
            }})()""",
        )
        time.sleep(0.75)
        after = cdp_eval(
            ws,
            """(() => {
              const probe = window.__p2Bench.stopFrameProbe();
              const s1 = window.__p2Bench.snapshotCounters();
              return { probe, s1 };
            })()""",
        )
        frames = after["probe"]["frames"]
        delta = counter_delta(prep["s0"], after["s1"])
        lag = _evaluate_compare_frames(frames, "A")
        driver_anim = 0
        peer_anim = 0
        prev_cam = None
        for f in frames:
            cam = f.get("cam") or {}
            if prev_cam is not None:
                da = rot_deg(cam.get("A"), prev_cam.get("A")) or 0.0
                db = rot_deg(cam.get("B"), prev_cam.get("B")) or 0.0
                dc = rot_deg(cam.get("C"), prev_cam.get("C")) or 0.0
                if da > 0.05:
                    driver_anim += 1
                if max(db, dc) > 0.05:
                    peer_anim += 1
            prev_cam = cam
        end_cam = (frames[-1].get("cam") or {}) if frames else {}
        post_lag = max(
            rot_deg(end_cam.get("A"), end_cam.get("B")) or 0.0,
            rot_deg(end_cam.get("A"), end_cam.get("C")) or 0.0,
        )
        st = frame_stats(frames, delta)
        st.update({
            "flyLagFrames": lag["laggedFrames"],
            "flyMaxLagDeg": lag["maxLagDeg"],
            "postFlyLagDeg": round(post_lag, 4),
            "driverAnimatedFrames": driver_anim,
            "peerAnimatedFrames": peer_anim,
        })
        flights.append(st)

    return {
        "fps": round(median([f["fps"] for f in flights]), 2),
        "frameMedMs": round(median([f["frameMedMs"] for f in flights if f["frameMedMs"] is not None]), 3),
        "frameP95Ms": round(max(f["frameP95Ms"] for f in flights if f["frameP95Ms"] is not None), 3),
        "workMedMs": round(median([f["workMedMs"] for f in flights if f["workMedMs"] is not None]), 3),
        "flyLagFrames": sum(f["flyLagFrames"] for f in flights),
        "flyMaxLagDeg": max(f["flyMaxLagDeg"] for f in flights),
        "postFlyLagDeg": max(f["postFlyLagDeg"] for f in flights),
        "driverAnimatedFrames": sum(f["driverAnimatedFrames"] for f in flights),
        "peerAnimatedFrames": sum(f["peerAnimatedFrames"] for f in flights),
        "groupPresents": sum(f["groupPresents"] for f in flights),
        "scratchBlits": sum(f["scratchBlits"] for f in flights),
    }


def run_sec5_feature_switch(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    out = cdp_eval(
        ws,
        """(async () => {
          const pickOpts = (sel, preferred) => {
            const avail = Array.from(sel.options).map((o) => o.value);
            const chosen = [];
            for (const p of preferred) {
              if (avail.includes(p) && !chosen.includes(p)) chosen.push(p);
            }
            for (const a of avail) {
              if (chosen.length >= 3) break;
              if (!chosen.includes(a)) chosen.push(a);
            }
            return chosen.slice(0, 3);
          };
          const selB = document.getElementById('cmpSelectB');
          const selC = document.getElementById('cmpSelectC');
          const steps = [];
          for (const val of pickOpts(selB, ['atom_table.apRawValids', 'bfactor.bfactor', 'chem.hydrophatyIndex'])) {
            steps.push({ sel: selB, val });
          }
          for (const val of pickOpts(selC, ['chem.aromatic', 'electrostatics.electrostatic', 'protrusion.protrusion'])) {
            steps.push({ sel: selC, val });
          }
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const st of steps) {
            const t0 = window.__p2Bench.beginActivity();
            st.sel.value = st.val;
            st.sel.dispatchEvent(new Event('change', { bubbles: true }));
            const res = await window.__p2Bench.waitSettled(t0, 12000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    times = out["times"]
    return {
        "switchCount": len(times),
        "totalActiveMs": round(sum(times), 2),
        "medSwitchMs": round(median(times), 2) if times else 0.0,
        "glDraws": delta["gl"]["draws"],
        "scratchBlits": delta["occ"]["scratchBlits"],
    }


def run_sec1_recipe_switch(ws):
    _scroll_canvas_center(ws, "v-pockets")
    out = cdp_eval(
        ws,
        """(async () => {
          const names = ['fresnel-glow', 'projected', 'cutaway', 'res-prob', 'silhouette', 'classic'];
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const r of names) {
            const btn = document.querySelector('#pockRecipes button[data-recipe="' + r + '"]');
            if (!btn) continue;
            const t0 = window.__p2Bench.beginActivity();
            btn.click();
            const res = await window.__p2Bench.waitSettled(t0, 12000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    times = out["times"]
    return {
        "recipeCount": len(times),
        "totalActiveMs": round(sum(times), 2),
        "medRecipeMs": round(median(times), 2) if times else 0.0,
        "maxRecipeMs": round(max(times), 2) if times else 0.0,
        "glDraws": delta["gl"]["draws"],
    }


def run_sec3_feature_switch(ws):
    _scroll_canvas_center(ws, "v-features")
    out = cdp_eval(
        ws,
        """(async () => {
          const sel = document.getElementById('featSelect');
          const opts = Array.from(sel.options).map((o) => o.value).filter((v) => v && v !== sel.value);
          const pick = [];
          const n = opts.length;
          for (let i = 0; i < 4 && n > 0; i++) {
            const idx = Math.floor((i * n) / Math.max(4, 1));
            const val = opts[Math.min(n - 1, idx)];
            if (!pick.includes(val)) pick.push(val);
          }
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const val of pick) {
            const t0 = window.__p2Bench.beginActivity();
            sel.value = val;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const res = await window.__p2Bench.waitSettled(t0, 12000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    times = out["times"]
    return {
        "switchCount": len(times),
        "totalActiveMs": round(sum(times), 2),
        "medSwitchMs": round(median(times), 2) if times else 0.0,
        "glDraws": delta["gl"]["draws"],
    }


def run_sec9_pocket_toggle(ws):
    _scroll_canvas_center(ws, "v-blobs")
    out = cdp_eval(
        ws,
        """(async () => {
          const btns = Array.from(document.querySelectorAll('#sec-blobs button[data-pocket-id], button[data-pocket-id]')).slice(0, 2);
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const btn of btns) {
            for (let k = 0; k < 2; k++) {
              const t0 = window.__p2Bench.beginActivity();
              btn.click();
              const res = await window.__p2Bench.waitSettled(t0, 12000);
              times.push(res.activeMs);
            }
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    times = out["times"]
    return {
        "toggleCount": len(times),
        "medToggleMs": round(median(times), 2) if times else 0.0,
        "totalActiveMs": round(sum(times), 2),
        "workersDispatched": delta["workers"]["dispatched"],
    }


def run_sec10_clip_scrub(ws):
    _scroll_canvas_center(ws, "v-adv")
    out = cdp_eval(
        ws,
        """(async () => {
          await window.__p2Bench.waitRafs(3);
          const s0 = window.__p2Bench.snapshotCounters();
          window.__p2Bench.startFrameProbe('none');
          await new Promise((resolve) => {
            let step = 0;
            const total = 16;
            const run = () => {
              if (step < total) {
                const val = (-7.5 + step * 1.0).toFixed(1);
                window.__p2Bench.setInputRangeValue('advClipOffset', val);
                step++;
                window.__p2Bench.origRaf(run);
              } else {
                resolve();
              }
            };
            window.__p2Bench.origRaf(run);
          });
          await window.__p2Bench.waitRafs(4);
          const probe = window.__p2Bench.stopFrameProbe();
          window.__p2Bench.setInputRangeValue('advClipOffset', '0.0');
          await window.__p2Bench.waitRafs(2);
          const s1 = window.__p2Bench.snapshotCounters();
          return { probe, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    return frame_stats(out["probe"]["frames"], delta)


def run_theme_toggle(ws):
    out = cdp_eval(
        ws,
        """(async () => {
          const btn = document.getElementById('btnThemeToggle');
          if (!btn) throw new Error('missing #btnThemeToggle');
          const s0 = window.__p2Bench.snapshotCounters();
          const t0 = window.__p2Bench.beginActivity();
          btn.click();
          const rDark = await window.__p2Bench.waitSettled(t0, 20000);
          await new Promise((r) => setTimeout(r, 100));
          const t1 = window.__p2Bench.beginActivity();
          btn.click();
          const rLight = await window.__p2Bench.waitSettled(t1, 20000);
          const s1 = window.__p2Bench.snapshotCounters();
          return { rDark, rLight, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    d_ms = float(out["rDark"]["activeMs"])
    l_ms = float(out["rLight"]["activeMs"])
    max_stall = max(float(out["rDark"].get("maxFrameGapMs") or 0.0), float(out["rLight"].get("maxFrameGapMs") or 0.0))
    return {
        "toDarkActiveMs": round(d_ms, 2),
        "toLightActiveMs": round(l_ms, 2),
        "avgActiveMs": round((d_ms + l_ms) * 0.5, 2),
        "maxStallMs": round(max_stall, 2),
        "glDraws": delta["gl"]["draws"],
        "scratchBlits": delta["occ"]["scratchBlits"],
    }


def run_scroll_sweep(ws):
    out = cdp_eval(
        ws,
        """(async () => {
          window.scrollTo({ top: 0, behavior: 'instant' });
          await window.__p2Bench.waitRafs(3);
          const s0 = window.__p2Bench.snapshotCounters();
          window.__p2Bench.startFrameProbe('none');
          await new Promise((resolve) => {
            let pos = 0;
            let steps = 0;
            const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
            const step = () => {
              if (pos >= maxScroll || steps >= 150) {
                resolve();
                return;
              }
              pos = Math.min(maxScroll, pos + 320);
              steps++;
              window.scrollTo({ top: pos, behavior: 'instant' });
              window.__p2Bench.origRaf(step);
            };
            window.__p2Bench.origRaf(step);
          });
          document.getElementById('v-cmp-a').scrollIntoView({ block: 'center', behavior: 'instant' });
          await window.__p2Bench.waitRafs(4);
          const probe = window.__p2Bench.stopFrameProbe();
          const s1 = window.__p2Bench.snapshotCounters();
          return { probe, s0, s1 };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    return frame_stats(out["probe"]["frames"], delta)


def run_steady_idle(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    time.sleep(0.30)
    return run_idle_window(ws, 1.00)


def run_trial(meta, scenarios, backend, dpr, viewport, disable_shader_cache):
    repo = meta["repo"]
    httpd, http_port = start_http_server(repo)
    cdp_port = free_port()
    profile = tempfile.mkdtemp(prefix="py2dmol_p2rank_bench_")
    proc = None
    ws = None
    resolved_profile = None
    try:
        gpu_flags = gpu_chrome_flags(backend, disable_shader_cache=disable_shader_cache)
        proc, resolved_profile, ws = launch_cdp(cdp_port, profile, gpu_flags, disable_shader_cache=disable_shader_cache)
        ws.call(
            "Emulation.setDeviceMetricsOverride",
            width=viewport[0],
            height=viewport[1],
            deviceScaleFactor=dpr,
            mobile=False,
        )
        url = f"http://127.0.0.1:{http_port}/examples/p2rank-visualization-examples.html"
        results = {}
        env_info = {}

        results["cold_boot"], env_info = run_cold_boot(ws, url)
        env_info["backend"] = backend
        env_info["viewport"] = f"{viewport[0]}x{viewport[1]}"

        dispatch = {
            "startup_idle": lambda: run_idle_window(ws, 0.50),
            "sec1_drag_spin": lambda: run_sec1_drag_spin(ws),
            "sec5_sync3_drag": lambda: run_sec5_sync3_drag(ws),
            "sec5_sync3_flyto": lambda: run_sec5_sync3_flyto(ws),
            "sec5_feature_switch": lambda: run_sec5_feature_switch(ws),
            "sec1_recipe_switch": lambda: run_sec1_recipe_switch(ws),
            "sec3_feature_switch": lambda: run_sec3_feature_switch(ws),
            "sec9_pocket_toggle": lambda: run_sec9_pocket_toggle(ws),
            "sec10_clip_scrub": lambda: run_sec10_clip_scrub(ws),
            "theme_toggle": lambda: run_theme_toggle(ws),
            "scroll_sweep": lambda: run_scroll_sweep(ws),
            "steady_idle": lambda: run_steady_idle(ws),
        }
        for name in scenarios:
            if name == "cold_boot":
                continue
            results[name] = dispatch[name]()

        errs = cdp_eval(ws, "window.__p2Bench.getErrors()")
        if errs:
            raise RuntimeError(f"Uncaught page errors during scenarios: {errs}")
        return {"env": env_info, "scenarios": results}
    finally:
        if ws is not None:
            ws.close()
        if proc is not None:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if resolved_profile:
            shutil.rmtree(resolved_profile, ignore_errors=True)
        shutil.rmtree(profile, ignore_errors=True)
        httpd.shutdown()


def aggregate_trials(trials):
    agg = {}
    if not trials:
        return agg
    sc_names = list(trials[0]["scenarios"].keys())
    for sc in sc_names:
        agg[sc] = {}
        keys = [k for k, v in trials[0]["scenarios"][sc].items() if isinstance(v, (int, float)) and not isinstance(v, bool)]
        for k in keys:
            vals = [float(t["scenarios"][sc][k]) for t in trials]
            agg[sc][k] = {
                "med": median(vals),
                "p25": percentile(vals, 0.25),
                "p75": percentile(vals, 0.75),
                "min": min(vals),
                "max": max(vals),
                "values": vals,
            }
    return agg


def fmt_val(v, unit):
    if v is None:
        return "-"
    if unit == "count" or unit == "frames":
        return f"{v:.0f}" if abs(v - round(v)) < 1e-6 else f"{v:.1f}"
    if unit == "deg":
        return f"{v:.3f}" if abs(v) < 10 else f"{v:.2f}"
    if unit in ("fps", "MB", "ms"):
        return f"{v:.1f}" if abs(v) >= 100 else f"{v:.2f}"
    return f"{v:.2f}"


def fmt_stat(stat, unit):
    if not stat:
        return "-"
    med = fmt_val(stat["med"], unit)
    if len(stat.get("values") or []) <= 1:
        return med
    p25 = fmt_val(stat["p25"], unit)
    p75 = fmt_val(stat["p75"], unit)
    return f"{med} [{p25}..{p75}]"


def fmt_delta(base_val, new_val, unit, direction):
    if base_val is None or new_val is None:
        return "-"
    diff = new_val - base_val
    if unit == "deg":
        sign = "+" if diff > 0 else ""
        return f"{sign}{diff:.3f}deg"
    if abs(base_val) < 1e-9:
        if abs(diff) < 1e-9:
            return "0"
        return f"+{fmt_val(diff, unit)}"
    pct = (diff / base_val) * 100.0
    better = (diff < -1e-9) if direction == "low" else (diff > 1e-9)
    tag = "faster/better" if better else ("regression" if abs(diff) > 1e-9 else "same")
    sign = "+" if pct > 0 else ""
    return f"{sign}{pct:.1f}% ({tag})"


def build_markdown_report(summary):
    targets = summary["targets"]
    lines = ["# P2Rank Showcase Benchmark Report", ""]
    for t in targets:
        m = t["meta"]
        e = t["env"]
        lines.append(
            f"- **{m['label']}**: git `{m['gitSha']}` (`{m['gitRef']}`), "
            f"py2Dmol `{m['py2dmolVersion']}`, bundle `{m['bundleBytes']}`B (`{m['bundleSha256'][:12]}`), "
            f"showcase `{m['showcaseBytes']}`B (`{m['showcaseSha256'][:12]}`), "
            f"GPU `{e.get('unmaskedRenderer')}` (backend={e.get('backend')}, dpr={e.get('dpr')}, {e.get('viewport')})"
        )
    lines.append("")
    if len(targets) == 1:
        t = targets[0]
        lines.extend(["| Scenario | Metric | Median [p25..p75] |", "| --- | --- | --- |"])
        for sc, metric, unit, _ in KEY_METRICS:
            st = (t["summary"].get(sc) or {}).get(metric)
            if st is None:
                continue
            lines.append(f"| `{sc}` | `{metric}` ({unit}) | {fmt_stat(st, unit)} |")
    elif len(targets) == 2:
        t0, t1 = targets[0], targets[1]
        l0, l1 = t0["meta"]["label"], t1["meta"]["label"]
        lines.extend([
            f"| Scenario | Metric | {l0} | {l1} | Delta |",
            "| --- | --- | --- | --- | --- |",
        ])
        for sc, metric, unit, direction in KEY_METRICS:
            s0 = (t0["summary"].get(sc) or {}).get(metric)
            s1 = (t1["summary"].get(sc) or {}).get(metric)
            if s0 is None and s1 is None:
                continue
            d_str = fmt_delta(s0["med"] if s0 else None, s1["med"] if s1 else None, unit, direction)
            lines.append(f"| `{sc}` | `{metric}` ({unit}) | {fmt_stat(s0, unit)} | {fmt_stat(s1, unit)} | {d_str} |")
    return "\n".join(lines) + "\n"


def parse_args(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument(
        "--targets", nargs="+", default=None,
        help="Target specs as LABEL=PATH (for example: old=/path/a current=/path/b)",
    )
    ap.add_argument("--compare", default=None, help="Shorthand for baseline=OTHER_PATH current=THIS_REPO")
    ap.add_argument("--gpu", choices=("auto", "egl", "metal", "vulkan", "swiftshader"), default="auto")
    ap.add_argument("--dpr", type=float, default=None, help="Override devicePixelRatio (default: 1 swiftshader, 2 HW)")
    ap.add_argument("--viewport", default="1440x900", help="Viewport WxH in CSS px (default: 1440x900)")
    ap.add_argument("--repeats", type=int, default=3, help="Interleaved cold-process repeats per target (default: 3)")
    ap.add_argument("--cooldown-sec", type=float, default=0.5, help="Sleep between cold trials (default: 0.5)")
    ap.add_argument("--disable-shader-cache", action="store_true", help="Disable Chromium/GL shader disk cache")
    ap.add_argument("--only", default=None, help="Comma-separated scenario names to run (cold_boot always runs first)")
    ap.add_argument("--json", default=None, help="Write full JSON output to this path")
    ap.add_argument("--md", default=None, help="Write Markdown table output to this path")
    ap.add_argument("--no-verify", action="store_true", help="Do not fail if rotDeltaDeg <= 5 on drags")
    return ap.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    here = os.path.dirname(os.path.abspath(__file__))
    default_repo = os.path.dirname(here)

    if args.targets:
        raw_targets = []
        for spec in args.targets:
            if "=" not in spec:
                raise SystemExit(f"Invalid --targets entry {spec!r}; expected LABEL=PATH")
            lbl, path = spec.split("=", 1)
            raw_targets.append((lbl, path))
    elif args.compare:
        raw_targets = [("baseline", args.compare), ("current", default_repo)]
    else:
        raw_targets = [("worktree", default_repo)]

    metas = [collect_target_metadata(lbl, path) for lbl, path in raw_targets]
    vw, vh = (int(x) for x in args.viewport.lower().split("x", 1))
    backend = resolve_gpu_backend(args.gpu)
    dpr = args.dpr if args.dpr is not None else (1.0 if backend == "swiftshader" else 2.0)

    if args.only:
        req = [s.strip() for s in args.only.split(",") if s.strip()]
        unknown = [s for s in req if s not in ALL_SCENARIOS]
        if unknown:
            raise SystemExit(f"Unknown scenarios in --only: {unknown}")
        scenarios = ["cold_boot"] + [s for s in req if s != "cold_boot"]
    else:
        scenarios = list(ALL_SCENARIOS)

    trials_by_label = {m["label"]: [] for m in metas}
    for r in range(args.repeats):
        order = list(metas) if (r % 2 == 0) else list(reversed(metas))
        for meta in order:
            lbl = meta["label"]
            sys.stderr.write(f"[p2rank-bench] repeat {r + 1}/{args.repeats} target={lbl} ({meta['gitSha']}, backend={backend}, dpr={dpr})...\n")
            sys.stderr.flush()
            tr = run_trial(meta, scenarios, backend, dpr, (vw, vh), args.disable_shader_cache)
            if not args.no_verify:
                s1 = tr["scenarios"].get("sec1_drag_spin")
                if s1 and s1.get("rotDeltaDeg", 0.0) <= 5.0:
                    raise RuntimeError(f"{lbl}: sec1_drag_spin rotDeltaDeg={s1.get('rotDeltaDeg')} <= 5")
                s5 = tr["scenarios"].get("sec5_sync3_drag")
                if s5 and s5.get("minDriverRotDeltaDeg", 0.0) <= 5.0:
                    raise RuntimeError(f"{lbl}: sec5_sync3_drag minDriverRotDeltaDeg={s5.get('minDriverRotDeltaDeg')} <= 5")
            trials_by_label[lbl].append(tr)
            if args.cooldown_sec > 0:
                time.sleep(args.cooldown_sec)

    summary = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "backend": backend,
        "dpr": dpr,
        "viewport": f"{vw}x{vh}",
        "repeats": args.repeats,
        "scenarios": scenarios,
        "targets": [
            {
                "meta": m,
                "env": trials_by_label[m["label"]][0]["env"],
                "summary": aggregate_trials(trials_by_label[m["label"]]),
                "trials": trials_by_label[m["label"]],
            }
            for m in metas
        ],
    }

    md = build_markdown_report(summary)
    print(md)

    if args.json:
        os.makedirs(os.path.dirname(os.path.abspath(args.json)), exist_ok=True)
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)
        sys.stderr.write(f"[p2rank-bench] Wrote JSON -> {args.json}\n")
    if args.md:
        os.makedirs(os.path.dirname(os.path.abspath(args.md)), exist_ok=True)
        with open(args.md, "w", encoding="utf-8") as f:
            f.write(md)
        sys.stderr.write(f"[p2rank-bench] Wrote Markdown -> {args.md}\n")


if __name__ == "__main__":
    main()
