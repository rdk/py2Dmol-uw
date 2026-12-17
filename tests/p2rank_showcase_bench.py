#!/usr/bin/env python3
"""Objective headless WebGL2 benchmark for examples/p2rank-visualization-examples.html.

Covers cold boot, GC-cleaned JS heap & VRAM accounting, visual non-blank and
pixel-parity checks, startup/steady idle overhead, uncapped 3-up GPU throughput
via EXT_disjoint_timer_query_webgl2, synchronized drag/flyTo/interrupt/wheel
camera tests (both pre-rAF microtask and post-rAF sampling), hover picking,
Surface Lab remesh, recipe/feature/pocket/mold/grid switches, synchronous
clip-scrub and full-page scroll work via LoAF + input timing, theme-toggle
perceived latency and Total Blocking Time, viewport resize churn, CPU
throttling, baseline regression gating, and paired Wilcoxon / Hodges-Lehmann
statistics across interleaved AB/BA cold-process trials.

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
import zlib

DEFAULT_VIEWPORT = (1440, 900)
NOISE_FLOOR_BY_UNIT = {
    "ms": 2.0,
    "fps": 0.5,
    "MB": 1.0,
    "deg": 0.1,
    "count": 5.0,
    "frames": 1.0,
    "pct": 0.5,
    "zoom": 0.05,
}
NOISE_FLOOR_BY_METRIC = {
    ("theme_toggle", "maxStallMs"): 20.0,
    ("theme_toggle", "tbtMs"): 18.0,
    ("theme_toggle", "loafMaxMs"): 20.0,
    ("theme_toggle", "toDarkVisibleMs"): 20.0,
    ("theme_toggle", "toLightVisibleMs"): 20.0,
    ("sec5_feature_switch", "totalActiveMs"): 18.0,
    ("sec5_feature_switch", "medSwitchMs"): 5.0,
    ("sec1_recipe_switch", "medRecipeMs"): 12.0,
    ("sec6_micro_and_sec7_grid", "gridSwitchMedMs"): 18.0,
    ("sec6_micro_and_sec7_grid", "gridTotalMs"): 85.0,
}
ALL_SCENARIOS = (
    "cold_boot",
    "startup_idle",
    "visual_check",
    "sec1_drag_spin",
    "sec2_sas_hover_sweep",
    "sec4_surflab_remesh",
    "sec5_uncapped_throughput",
    "sec5_sync3_drag",
    "sec5_sync3_flyto",
    "sec5_sync3_interrupt_and_zoom",
    "sec5_feature_switch",
    "sec1_recipe_switch",
    "sec3_feature_switch",
    "sec6_micro_and_sec7_grid",
    "sec9_pocket_toggle",
    "sec10_clip_scrub",
    "theme_toggle",
    "scroll_sweep",
    "viewport_resize_churn",
    "steady_idle",
)

KEY_METRICS = (
    ("cold_boot", "readyMs", "ms", "low"),
    ("cold_boot", "settledMs", "ms", "low"),
    ("cold_boot", "glDraws", "count", "low"),
    ("cold_boot", "scratchBlits", "count", "low"),
    ("cold_boot", "jsHeapMB", "MB", "low"),
    ("cold_boot", "fboMB", "MB", "low"),
    ("startup_idle", "rafCallbacks", "count", "low"),
    ("startup_idle", "glDraws", "count", "low"),
    ("startup_idle", "scratchBlits", "count", "low"),
    ("visual_check", "minNonBlankPct", "pct", "high"),
    ("sec1_drag_spin", "fps", "fps", "high"),
    ("sec1_drag_spin", "frameP95Ms", "ms", "low"),
    ("sec1_drag_spin", "workMedMs", "ms", "low"),
    ("sec1_drag_spin", "scratchBlits", "count", "low"),
    ("sec2_sas_hover_sweep", "fps", "fps", "high"),
    ("sec2_sas_hover_sweep", "frameP95Ms", "ms", "low"),
    ("sec2_sas_hover_sweep", "workMedMs", "ms", "low"),
    ("sec2_sas_hover_sweep", "glDrawsPerFrame", "count", "low"),
    ("sec4_surflab_remesh", "opacityFrameP95Ms", "ms", "low"),
    ("sec4_surflab_remesh", "opacityWorkMedMs", "ms", "low"),
    ("sec4_surflab_remesh", "modeSwitchTotalMs", "ms", "low"),
    ("sec5_uncapped_throughput", "submitMedMs", "ms", "low"),
    ("sec5_uncapped_throughput", "gpuMedMs", "ms", "low"),
    ("sec5_uncapped_throughput", "gpuP95Ms", "ms", "low"),
    ("sec5_uncapped_throughput", "uncappedFps", "fps", "high"),
    ("sec5_uncapped_throughput", "glDrawsPerFrame", "count", "low"),
    ("sec5_sync3_drag", "fps", "fps", "high"),
    ("sec5_sync3_drag", "frameP95Ms", "ms", "low"),
    ("sec5_sync3_drag", "workMedMs", "ms", "low"),
    ("sec5_sync3_drag", "totalLaggedFrames", "frames", "low"),
    ("sec5_sync3_drag", "maxLagDeg", "deg", "low"),
    ("sec5_sync3_drag", "maxImmediateLagDeg", "deg", "low"),
    ("sec5_sync3_drag", "postSettleLagDeg", "deg", "low"),
    ("sec5_sync3_drag", "glDrawsPerFrame", "count", "low"),
    ("sec5_sync3_drag", "scratchBlits", "count", "low"),
    ("sec5_sync3_flyto", "fps", "fps", "high"),
    ("sec5_sync3_flyto", "flyLagFrames", "frames", "low"),
    ("sec5_sync3_flyto", "flyMaxLagDeg", "deg", "low"),
    ("sec5_sync3_flyto", "postFlyLagDeg", "deg", "low"),
    ("sec5_sync3_flyto", "driverAnimatedFrames", "frames", "high"),
    ("sec5_sync3_flyto", "peerAnimatedFrames", "frames", "high"),
    ("sec5_sync3_interrupt_and_zoom", "interruptLagFrames", "frames", "low"),
    ("sec5_sync3_interrupt_and_zoom", "interruptMaxLagDeg", "deg", "low"),
    ("sec5_sync3_interrupt_and_zoom", "interruptPostLagDeg", "deg", "low"),
    ("sec5_sync3_interrupt_and_zoom", "wheelZoomDelta", "zoom", "high"),
    ("sec5_sync3_interrupt_and_zoom", "wheelZoomLagMax", "zoom", "low"),
    ("sec5_sync3_interrupt_and_zoom", "wheelFps", "fps", "high"),
    ("sec5_feature_switch", "totalActiveMs", "ms", "low"),
    ("sec5_feature_switch", "medSwitchMs", "ms", "low"),
    ("sec1_recipe_switch", "totalActiveMs", "ms", "low"),
    ("sec1_recipe_switch", "medRecipeMs", "ms", "low"),
    ("sec3_feature_switch", "totalActiveMs", "ms", "low"),
    ("sec3_feature_switch", "medSwitchMs", "ms", "low"),
    ("sec6_micro_and_sec7_grid", "microTotalMs", "ms", "low"),
    ("sec6_micro_and_sec7_grid", "microSwitchMedMs", "ms", "low"),
    ("sec6_micro_and_sec7_grid", "gridTotalMs", "ms", "low"),
    ("sec6_micro_and_sec7_grid", "gridSwitchMedMs", "ms", "low"),
    ("sec9_pocket_toggle", "totalActiveMs", "ms", "low"),
    ("sec9_pocket_toggle", "medToggleMs", "ms", "low"),
    ("sec10_clip_scrub", "fps", "fps", "high"),
    ("sec10_clip_scrub", "frameP95Ms", "ms", "low"),
    ("sec10_clip_scrub", "workMedMs", "ms", "low"),
    ("sec10_clip_scrub", "workP95Ms", "ms", "low"),
    ("theme_toggle", "toDarkVisibleMs", "ms", "low"),
    ("theme_toggle", "toLightVisibleMs", "ms", "low"),
    ("theme_toggle", "toDarkActiveMs", "ms", "low"),
    ("theme_toggle", "toLightActiveMs", "ms", "low"),
    ("theme_toggle", "avgActiveMs", "ms", "low"),
    ("theme_toggle", "maxStallMs", "ms", "low"),
    ("theme_toggle", "tbtMs", "ms", "low"),
    ("theme_toggle", "loafMaxMs", "ms", "low"),
    ("scroll_sweep", "fps", "fps", "high"),
    ("scroll_sweep", "frameP95Ms", "ms", "low"),
    ("scroll_sweep", "workMedMs", "ms", "low"),
    ("viewport_resize_churn", "totalResizeMs", "ms", "low"),
    ("viewport_resize_churn", "medResizeMs", "ms", "low"),
    ("viewport_resize_churn", "occAllocs", "count", "low"),
    ("steady_idle", "rafCallbacks", "count", "low"),
    ("steady_idle", "glDraws", "count", "low"),
    ("steady_idle", "scratchBlits", "count", "low"),
    ("steady_idle", "groupPresents", "count", "low"),
    ("steady_idle", "finalJsHeapMB", "MB", "low"),
    ("steady_idle", "heapGrowthMB", "MB", "low"),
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
  const glRecs = [];
  const glToRec = new WeakMap();
  let rafScheduled = 0;
  let rafCallbacks = 0;
  let lastActivityMs = performance.now();
  let trackActivity = true;
  let trackRaf = true;
  let trackGl = true;
  let workBuckets = Object.create(null);
  let activeProbe = null;
  let glWrapped = false;

  const loafState = { count: 0, maxMs: 0, tbtMs: 0, eventMaxMs: 0, eventCount: 0 };
  if (typeof PerformanceObserver !== 'undefined') {
    const sup = PerformanceObserver.supportedEntryTypes || [];
    if (sup.includes('long-animation-frame')) {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            const dur = Number(e.duration) || 0;
            loafState.count++;
            if (dur > loafState.maxMs) loafState.maxMs = dur;
            if (dur > 50) loafState.tbtMs += (dur - 50);
          }
        }).observe({ type: 'long-animation-frame', buffered: false });
      } catch (_) {}
    }
    if (sup.includes('event')) {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            const dur = Number(e.duration) || 0;
            loafState.eventCount++;
            if (dur > loafState.eventMaxMs) loafState.eventMaxMs = dur;
          }
        }).observe({ type: 'event', buffered: false, durationThreshold: 0 });
      } catch (_) {}
    }
  }

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type) {
    const ctx = origGetContext.apply(this, arguments);
    if (ctx && type === 'webgl2' && !glToRec.has(ctx)) {
      const rec = { gl: ctx, draws: 0 };
      glToRec.set(ctx, rec);
      glRecs.push(rec);
    }
    return ctx;
  };

  function getPrimaryGl() {
    let best = null;
    let bestDraws = -1;
    for (let i = 0; i < glRecs.length; i++) {
      const r = glRecs[i];
      if (!r || !r.gl) continue;
      if (typeof r.gl.isContextLost === 'function' && r.gl.isContextLost()) continue;
      if (r.draws > bestDraws) {
        bestDraws = r.draws;
        best = r.gl;
      }
    }
    return best;
  }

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

  function recordSyncWork(dt, tsHint) {
    const ms = Number(dt) || 0;
    if (ms <= 0 || !activeProbe || !activeProbe.active) return;
    if (typeof tsHint === 'number' && Number.isFinite(tsHint)) {
      const key = Math.round(tsHint);
      const existing = activeProbe.frameByKey[key];
      if (existing) existing.workMs += ms;
      else workBuckets[key] = (workBuckets[key] || 0) + ms;
      return;
    }
    activeProbe.pendingSyncWorkMs += ms;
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

    const noteDraw = (ctx, tris) => {
      if (!trackGl) return;
      glStats.draws++;
      glStats.tris += tris;
      const rec = glToRec.get(ctx);
      if (rec) rec.draws++;
      markActivity();
    };

    proto.drawArrays = function (mode, first, count) {
      noteDraw(this, triCount(mode, count, 1));
      return origDrawArrays.apply(this, arguments);
    };
    proto.drawArraysInstanced = function (mode, first, count, instanceCount) {
      if (trackGl) glStats.instancedDraws++;
      noteDraw(this, triCount(mode, count, instanceCount));
      return origDrawArraysInstanced.apply(this, arguments);
    };
    proto.drawElements = function (mode, count, type, offset) {
      noteDraw(this, triCount(mode, count, 1));
      return origDrawElements.apply(this, arguments);
    };
    proto.drawElementsInstanced = function (mode, count, type, offset, instanceCount) {
      if (trackGl) glStats.instancedDraws++;
      noteDraw(this, triCount(mode, count, instanceCount));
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
      pendingSyncWorkMs: 0,
      mode: mode || 'none',
    };
    activeProbe = probe;
    const sampleCam = () => {
      if (probe.mode === 'compare' || probe.mode === 'compare_zoom') {
        const vs = window.__p2rankShowcase && window.__p2rankShowcase.viewers;
        if (!vs) return null;
        const cA = vs.cmpA && typeof vs.cmpA.getCamera === 'function' ? vs.cmpA.getCamera() : null;
        const cB = vs.cmpB && typeof vs.cmpB.getCamera === 'function' ? vs.cmpB.getCamera() : null;
        const cC = vs.cmpC && typeof vs.cmpC.getCamera === 'function' ? vs.cmpC.getCamera() : null;
        const out = {
          A: cA ? cA.rotation : null,
          B: cB ? cB.rotation : null,
          C: cC ? cC.rotation : null,
        };
        if (probe.mode === 'compare_zoom') {
          out.zA = cA ? cA.zoom : null;
          out.zB = cB ? cB.zoom : null;
          out.zC = cC ? cC.zoom : null;
        }
        return out;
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
      const wMs = (workBuckets[key] || 0) + probe.pendingSyncWorkMs;
      probe.pendingSyncWorkMs = 0;
      const entry = {
        ts,
        dtMs,
        workMs: wMs,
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
      let tbtMs = 0;
      let frames = 0;

      const check = (ts) => {
        frames++;
        if (prevRafTs !== null) {
          const dt = ts - prevRafTs;
          if (dt > maxFrameGapMs) maxFrameGapMs = dt;
          if (dt > 50) tbtMs += (dt - 50);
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
            tbtMs,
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
    const cA = vs.cmpA && vs.cmpA.getCamera ? vs.cmpA.getCamera() : null;
    const cB = vs.cmpB && vs.cmpB.getCamera ? vs.cmpB.getCamera() : null;
    const cC = vs.cmpC && vs.cmpC.getCamera ? vs.cmpC.getCamera() : null;
    return {
      A: cA ? cA.rotation : null,
      B: cB ? cB.rotation : null,
      C: cC ? cC.rotation : null,
      zA: cA ? cA.zoom : null,
      zB: cB ? cB.zoom : null,
      zC: cC ? cC.zoom : null,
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

  let immMon = null;
  function startImmediateCompareMonitor(driverKey) {
    stopImmediateCompareMonitor();
    const peers = ['A', 'B', 'C'].filter((k) => k !== driverKey);
    const rec = { maxLagDeg: 0, samples: 0, handler: null };
    rec.handler = () => {
      queueMicrotask(() => {
        if (immMon !== rec) return;
        const c = sampleCompare();
        if (!c || !c[driverKey]) return;
        let mx = 0;
        for (const pk of peers) {
          if (c[pk]) {
            const d = rotDiffDeg(c[driverKey], c[pk]);
            if (Number.isFinite(d) && d > mx) mx = d;
          }
        }
        rec.samples++;
        if (mx > rec.maxLagDeg) rec.maxLagDeg = mx;
      });
    };
    window.addEventListener('mousemove', rec.handler, { passive: true });
    immMon = rec;
  }

  function stopImmediateCompareMonitor() {
    if (!immMon) return { maxLagDeg: 0, samples: 0 };
    const r = immMon;
    window.removeEventListener('mousemove', r.handler);
    immMon = null;
    return { maxLagDeg: r.maxLagDeg, samples: r.samples };
  }

  window.__p2Bench = {
    errors,
    glStats,
    getPrimaryGl,
    beginActivity,
    recordSyncWork,
    snapshotCounters,
    startFrameProbe,
    stopFrameProbe,
    startImmediateCompareMonitor,
    stopImmediateCompareMonitor,
    waitRafs,
    waitSettled,
    rotDiffDeg,
    sampleCompare,
    calmViewers,
    origRaf,
    resetLoaf: () => {
      loafState.count = 0;
      loafState.maxMs = 0;
      loafState.tbtMs = 0;
      loafState.eventMaxMs = 0;
      loafState.eventCount = 0;
    },
    readLoaf: () => Object.assign({}, loafState),
    setTrackers: (raf, gl, act) => {
      trackRaf = !!raf;
      trackGl = !!gl;
      trackActivity = !!act;
    },
    getErrors: () => errors.slice(),
    setInputRangeValue: (id, val, tsHint) => {
      const el = document.getElementById(id);
      if (!el) throw new Error('missing range #' + id);
      const t0 = performance.now();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, String(val));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      recordSyncWork(performance.now() - t0, tsHint);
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


def gpu_chrome_flags(backend, disable_shader_cache=False, uncapped_vsync=False):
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
    if uncapped_vsync:
        args.extend(["--disable-frame-rate-limit", "--disable-gpu-vsync"])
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


def cdp_sample_js_heap_mb(ws):
    try:
        ws.call("HeapProfiler.collectGarbage")
    except Exception:
        pass
    perf_metrics = ws.call("Performance.getMetrics").get("metrics", [])
    for m in perf_metrics:
        if m.get("name") == "JSHeapUsedSize":
            return round(float(m.get("value") or 0.0) / (1024.0 * 1024.0), 2)
    return 0.0


def decode_png_rgba(png_bytes):
    """Decode an 8-bit non-interlaced RGB (2) or RGBA (6) PNG using stdlib only."""
    if not png_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid PNG header")
    pos = 8
    w = h = color_type = 0
    idat = bytearray()
    while pos + 8 <= len(png_bytes):
        length = struct.unpack(">I", png_bytes[pos:pos + 4])[0]
        ctype = png_bytes[pos + 4:pos + 8]
        chunk = png_bytes[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            w, h, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
            if bit_depth != 8 or color_type not in (2, 6) or interlace != 0:
                raise ValueError(f"Unsupported PNG format bit={bit_depth} color={color_type} interlace={interlace}")
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break
    raw = zlib.decompress(bytes(idat))
    bpp = 3 if color_type == 2 else 4
    stride = w * bpp
    rgba = bytearray(w * h * 4)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        ft = raw[p]
        p += 1
        row = bytearray(raw[p:p + stride])
        p += stride
        if ft == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 255
        elif ft == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 255
        elif ft == 3:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((a + prev[i]) >> 1)) & 255
        elif ft == 4:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                row[i] = (row[i] + pr) & 255
        elif ft != 0:
            raise ValueError(f"Unsupported PNG filter {ft}")
        dst_off = y * w * 4
        if bpp == 4:
            rgba[dst_off:dst_off + w * 4] = row
        else:
            for x in range(w):
                s = x * 3
                d = dst_off + x * 4
                rgba[d] = row[s]
                rgba[d + 1] = row[s + 1]
                rgba[d + 2] = row[s + 2]
                rgba[d + 3] = 255
        prev = row
    return w, h, rgba


def non_blank_pct(rgba, w, h, step=4):
    if w <= 4 or h <= 4:
        return 0.0
    bg_off = (2 * w + 2) * 4
    bg_r, bg_g, bg_b = rgba[bg_off], rgba[bg_off + 1], rgba[bg_off + 2]
    diff = 0
    total = 0
    for y in range(0, h, step):
        row_off = y * w * 4
        for x in range(0, w, step):
            i = row_off + x * 4
            total += 1
            if max(abs(rgba[i] - bg_r), abs(rgba[i + 1] - bg_g), abs(rgba[i + 2] - bg_b)) > 12:
                diff += 1
    return round(100.0 * diff / max(1, total), 2)


def compare_png_rgba(cur_bytes, ref_bytes):
    w1, h1, a1 = decode_png_rgba(cur_bytes)
    w2, h2, a2 = decode_png_rgba(ref_bytes)
    if (w1, h1) != (w2, h2):
        return {"meanAbsDiff": 255.0, "maxDiff": 255, "pctDiffGt12": 100.0, "dimMismatch": f"{w1}x{h1}!={w2}x{h2}"}
    n = w1 * h1
    sum_abs = 0
    max_diff = 0
    gt12 = 0
    for i in range(0, len(a1), 4):
        dr = abs(a1[i] - a2[i])
        dg = abs(a1[i + 1] - a2[i + 1])
        db = abs(a1[i + 2] - a2[i + 2])
        sum_abs += dr + dg + db
        mx = max(dr, dg, db)
        if mx > max_diff:
            max_diff = mx
        if mx > 12:
            gt12 += 1
    return {
        "meanAbsDiff": round(sum_abs / max(1, n * 3), 3),
        "maxDiff": int(max_diff),
        "pctDiffGt12": round(100.0 * gt12 / max(1, n), 3),
    }


def _capture_canvas_png(ws, wrapper_id):
    _scroll_canvas_center(ws, wrapper_id)
    cdp_eval(ws, "window.__p2Bench.waitRafs(3)")
    doc_rect = cdp_eval(
        ws,
        f"""(() => {{
          const wrap = document.getElementById({json.dumps(wrapper_id)});
          const cv = wrap ? wrap.querySelector('canvas') : null;
          if (!cv) return null;
          const r = cv.getBoundingClientRect();
          return {{
            x: r.left + window.scrollX,
            y: r.top + window.scrollY,
            width: r.width,
            height: r.height,
            scale: 1,
          }};
        }})()""",
    )
    if not doc_rect:
        raise RuntimeError(f"Missing #{wrapper_id} canvas for screenshot")
    res = ws.call("Page.captureScreenshot", format="png", clip=doc_rect, fromSurface=True)
    return base64.b64decode(res["data"])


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


def exact_wilcoxon_signed_rank_p(diffs):
    """Exact two-sided Wilcoxon signed-rank p-value over non-zero diffs (n <= 16)."""
    nz = [d for d in diffs if abs(d) > 1e-12]
    n = len(nz)
    if n == 0:
        return 1.0
    if n > 16:
        return None
    items = sorted((abs(d), d > 0) for d in nz)
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i + 1
        while j < n and abs(items[j][0] - items[i][0]) <= 1e-12:
            j += 1
        avg_r = (i + 1 + j) * 0.5
        for k in range(i, j):
            ranks[k] = avg_r
        i = j
    w_pos = sum(ranks[k] for k in range(n) if items[k][1])
    w_tot = sum(ranks)
    w_obs = min(w_pos, w_tot - w_pos)
    extreme = 0
    total_masks = 1 << n
    for mask in range(total_masks):
        wp = sum(ranks[k] for k in range(n) if (mask >> k) & 1)
        if min(wp, w_tot - wp) <= w_obs + 1e-9:
            extreme += 1
    return round(min(1.0, extreme / total_masks), 4)


def hodges_lehmann_paired(diffs):
    n = len(diffs)
    if n == 0:
        return None
    walsh = [(diffs[i] + diffs[j]) * 0.5 for i in range(n) for j in range(i, n)]
    return median(walsh)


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
    try:
        ws.call("HeapProfiler.enable")
    except Exception:
        pass
    ws.call("Page.addScriptToEvaluateOnNewDocument", source=PRELOAD_PROBE_JS)

    t0 = time.perf_counter()
    ws.call("Page.navigate", url=url)
    cdp_wait_for(ws, "window.__p2rankShowcaseReady === true", timeout=90.0, what="__p2rankShowcaseReady")
    ready_ms = (time.perf_counter() - t0) * 1000.0

    settle = cdp_eval(
        ws,
        """(async () => {
          const st = await window.__p2Bench.waitSettled(0, 15000);
          const snap = window.__p2Bench.snapshotCounters();
          const nav = performance.getEntriesByType('navigation')[0];
          const gl = window.__p2Bench.getPrimaryGl();
          const ext = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
          const unmasked = (gl && ext) ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : (gl ? gl.getParameter(gl.RENDERER) : 'none');
          const hasTimer = !!(gl && gl.getExtension('EXT_disjoint_timer_query_webgl2'));
          return {
            settle: st,
            snap,
            nav: nav ? { domContentLoadedMs: nav.domContentLoadedEventEnd, loadEventMs: nav.loadEventEnd } : null,
            unmasked,
            hasTimer,
            dpr: window.devicePixelRatio || 1,
            errors: window.__p2Bench.getErrors(),
          };
        })()""",
    )
    total_ms = (time.perf_counter() - t0) * 1000.0
    if settle.get("errors"):
        raise RuntimeError(f"Page errors on boot: {settle['errors']}")

    js_heap_mb = cdp_sample_js_heap_mb(ws)
    snap = settle["snap"]
    occ = snap.get("occ") or {}
    w = snap.get("workers") or {}
    layers = snap.get("layers") or {}
    nav = settle.get("nav") or {}
    gl = snap["gl"]

    env_info = {
        "unmaskedRenderer": settle.get("unmasked"),
        "hasTimerQuery": bool(settle.get("hasTimer")),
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
        "jsHeapMB": js_heap_mb,
    }
    if "fboBytes" in layers:
        res["fboMB"] = round(float(layers["fboBytes"]) / (1024.0 * 1024.0), 2)
    if "peakFboBytes" in layers:
        res["peakFboMB"] = round(float(layers["peakFboBytes"]) / (1024.0 * 1024.0), 2)
    if "meshGlBytes" in layers:
        res["meshGlMB"] = round(float(layers["meshGlBytes"]) / (1024.0 * 1024.0), 2)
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


def run_visual_check(ws, save_dir=None, check_dir=None, max_mean_diff=2.5, max_pct_gt12=1.5):
    views = (
        ("pockets", "v-pockets"),
        ("features", "v-features"),
        ("cmpA", "v-cmp-a"),
        ("cmpB", "v-cmp-b"),
        ("cmpC", "v-cmp-c"),
    )
    pcts = {}
    parity = {}
    if save_dir:
        os.makedirs(save_dir, exist_ok=True)
    for name, wrap_id in views:
        png = _capture_canvas_png(ws, wrap_id)
        w, h, rgba = decode_png_rgba(png)
        pcts[name] = non_blank_pct(rgba, w, h)
        if save_dir:
            with open(os.path.join(save_dir, f"{name}.png"), "wb") as f:
                f.write(png)
        if check_dir:
            ref_path = os.path.join(check_dir, f"{name}.png")
            if not os.path.isfile(ref_path):
                raise FileNotFoundError(f"Missing reference PNG: {ref_path}")
            pr = compare_png_rgba(png, open(ref_path, "rb").read())
            parity[name] = pr
            if "dimMismatch" in pr or pr["meanAbsDiff"] > max_mean_diff or pr["pctDiffGt12"] > max_pct_gt12:
                raise RuntimeError(
                    f"Pixel parity failed on {name}: {pr} "
                    f"(tol meanAbsDiff<={max_mean_diff}, pctDiffGt12<={max_pct_gt12})"
                )
    return {
        "minNonBlankPct": min(pcts.values()),
        "nonBlankByView": pcts,
        "parity": parity,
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
    return out


def run_sec2_sas_hover_sweep(ws):
    _scroll_canvas_center(ws, "v-sas")
    cdp_eval(ws, "window.__p2Bench.waitRafs(3)")
    center = _require_canvas_center(ws, "v-sas")

    s0 = cdp_eval(
        ws,
        """(() => {
          const wrap = document.getElementById('v-sas');
          window.__p2HoverT0 = 0;
          window.__p2HoverStart = () => { window.__p2HoverT0 = performance.now(); };
          window.__p2HoverEnd = () => { window.__p2Bench.recordSyncWork(performance.now() - window.__p2HoverT0); };
          wrap.addEventListener('mousemove', window.__p2HoverStart, { capture: true, passive: true });
          wrap.addEventListener('mousemove', window.__p2HoverEnd, { capture: false, passive: true });
          const s = window.__p2Bench.snapshotCounters();
          window.__p2Bench.startFrameProbe('none');
          return s;
        })()""",
    )
    cx, cy = center["x"], center["y"]
    for i in range(24):
        ox = -120.0 + i * 10.0
        oy = -25.0 + (i % 5) * 12.0
        ws.call("Input.dispatchMouseEvent", type="mouseMoved", x=cx + ox, y=cy + oy, button="none", buttons=0)
        time.sleep(0.016)
    time.sleep(0.15)
    after = cdp_eval(
        ws,
        """(() => {
          const wrap = document.getElementById('v-sas');
          if (wrap) {
            wrap.removeEventListener('mousemove', window.__p2HoverStart, { capture: true });
            wrap.removeEventListener('mousemove', window.__p2HoverEnd, { capture: false });
          }
          const probe = window.__p2Bench.stopFrameProbe();
          const s1 = window.__p2Bench.snapshotCounters();
          return { probe, s1 };
        })()""",
    )
    delta = counter_delta(s0, after["s1"])
    return frame_stats(after["probe"]["frames"], delta)


def run_sec4_surflab_remesh(ws):
    _scroll_canvas_center(ws, "v-surf-lab")
    out_op = cdp_eval(
        ws,
        """(async () => {
          await window.__p2Bench.waitRafs(3);
          const s0 = window.__p2Bench.snapshotCounters();
          window.__p2Bench.startFrameProbe('none');
          await new Promise((resolve) => {
            const vals = ['0.92', '0.84', '0.76', '0.68', '0.60', '0.52', '0.44', '0.35'];
            let i = 0;
            const run = (ts) => {
              if (i < vals.length) {
                window.__p2Bench.setInputRangeValue('slabOpacity', vals[i++], ts);
                window.__p2Bench.origRaf(run);
              } else {
                resolve();
              }
            };
            window.__p2Bench.origRaf(run);
          });
          await window.__p2Bench.waitRafs(3);
          const probe = window.__p2Bench.stopFrameProbe();
          window.__p2Bench.setInputRangeValue('slabOpacity', '1.0');
          await window.__p2Bench.waitRafs(2);
          const s1 = window.__p2Bench.snapshotCounters();
          return { probe, s0, s1 };
        })()""",
    )
    op_stats = frame_stats(out_op["probe"]["frames"], counter_delta(out_op["s0"], out_op["s1"]))

    out_mode = cdp_eval(
        ws,
        """(async () => {
          const btnA = document.querySelector('#slabAtomModeSeg button[data-val="A"]');
          const btnB = document.querySelector('#slabAtomModeSeg button[data-val="B"]');
          if (!btnA || !btnB) throw new Error('missing #slabAtomModeSeg buttons');
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const btn of [btnA, btnB]) {
            const t0 = window.__p2Bench.beginActivity();
            btn.click();
            const res = await window.__p2Bench.waitSettled(t0, 15000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    delta_m = counter_delta(out_mode["s0"], out_mode["s1"])
    return {
        "opacityFps": op_stats["fps"],
        "opacityFrameP95Ms": op_stats["frameP95Ms"],
        "opacityWorkMedMs": op_stats["workMedMs"],
        "modeSwitchTotalMs": round(sum(out_mode["times"]), 2),
        "modeSwitchMedMs": round(median(out_mode["times"]), 2) if out_mode["times"] else 0.0,
        "modeSwitchWorkers": delta_m["workers"]["dispatched"],
        "modeSwitchDraws": delta_m["gl"]["draws"],
    }


def run_sec5_uncapped_throughput(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    cdp_eval(ws, "window.__p2Bench.waitRafs(3)")
    raw = cdp_eval(
        ws,
        """(async () => {
          const vs = window.__p2rankShowcase.viewers;
          const gl = window.__p2Bench.getPrimaryGl();
          const ext = gl ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
          window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
          const cam0 = vs.cmpA.getCamera();
          const warmup = 5;
          const totalFrames = 45;
          const submitMs = [];
          const wallMs = [];
          const queries = [];
          let draws = 0;
          let tris = 0;
          for (let i = 0; i < totalFrames; i++) {
            const th = (i + 1) * 0.04;
            const c = Math.cos(th), s = Math.sin(th);
            const cam = Object.assign({}, cam0, { rotation: [[c, 0, s], [0, 1, 0], [-s, 0, c]] });
            const q = ext ? gl.createQuery() : null;
            const s0 = (i === warmup) ? window.__p2Bench.snapshotCounters() : null;
            if (s0) { draws = s0.gl.draws; tris = s0.gl.tris; }
            const t0 = performance.now();
            if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
            vs.cmpA.setCamera(cam, { animate: false, silent: true, motion: true });
            vs.cmpB.setCamera(cam, { animate: false, silent: true, motion: true });
            vs.cmpC.setCamera(cam, { animate: false, silent: true, motion: true });
            vs.cmpA.render('uncapped');
            vs.cmpB.render('uncapped');
            vs.cmpC.render('uncapped');
            const dtSub = performance.now() - t0;
            if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
            if (gl) gl.finish();
            const dtTot = performance.now() - t0;
            if (i >= warmup) {
              submitMs.push(dtSub);
              wallMs.push(dtTot);
              if (q) queries.push(q);
            } else if (q) {
              gl.deleteQuery(q);
            }
            await new Promise((r) => setTimeout(r, 0));
          }
          const sEnd = window.__p2Bench.snapshotCounters();
          const gpuMs = [];
          if (ext && queries.length) {
            for (let attempt = 0; attempt < 40; attempt++) {
              const lastQ = queries[queries.length - 1];
              if (gl.getQueryParameter(lastQ, gl.QUERY_RESULT_AVAILABLE)) break;
              await new Promise((r) => setTimeout(r, 2));
            }
            const disjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT);
            for (const q of queries) {
              const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
              if (avail && !disjoint) {
                const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
                if (typeof ns === 'number' && ns >= 0) gpuMs.push(ns / 1e6);
              }
              gl.deleteQuery(q);
            }
          }
          vs.cmpA.setCamera(cam0, { animate: false, silent: true });
          vs.cmpB.setCamera(cam0, { animate: false, silent: true });
          vs.cmpC.setCamera(cam0, { animate: false, silent: true });
          vs.cmpA.render('restore');
          vs.cmpB.render('restore');
          vs.cmpC.render('restore');
          await window.__p2Bench.waitRafs(2);
          return {
            n: submitMs.length,
            submitMs,
            wallMs,
            gpuMs,
            draws: sEnd.gl.draws - draws,
            tris: sEnd.gl.tris - tris,
          };
        })()""",
    )
    n = max(1, int(raw["n"]))
    sub_med = median(raw["submitMs"]) or 0.0
    wall_med = median(raw["wallMs"]) or 0.0
    gpu_vals = raw["gpuMs"] or []
    gpu_med = median(gpu_vals) if gpu_vals else None
    gpu_p95 = percentile(gpu_vals, 0.95) if gpu_vals else None
    eff_ms = max(sub_med, wall_med, gpu_med or 0.0, 0.05)
    out = {
        "frameCount": n,
        "submitMedMs": round(sub_med, 3),
        "submitP95Ms": round(percentile(raw["submitMs"], 0.95) or 0.0, 3),
        "uncappedFps": round(1000.0 / eff_ms, 1),
        "glDrawsPerFrame": round(raw["draws"] / n, 2),
        "glTrisPerFrame": round(raw["tris"] / n, 0),
    }
    if gpu_med is not None:
        out["gpuMedMs"] = round(gpu_med, 3)
        out["gpuP95Ms"] = round(gpu_p95, 3)
        out["gpuFps"] = round(1000.0 / max(gpu_med, 0.01), 1)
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
              window.__p2Bench.startImmediateCompareMonitor({json.dumps(key)});
              return {{ r0, s0 }};
            }})()""",
        )
        cdp_drag_125hz(ws, center["x"], center["y"], steps=28, dx=6.0, dy=1.5, step_sec=0.008)
        time.sleep(0.50)
        after = cdp_eval(
            ws,
            """(() => {
              const imm = window.__p2Bench.stopImmediateCompareMonitor();
              const probe = window.__p2Bench.stopFrameProbe();
              const s1 = window.__p2Bench.snapshotCounters();
              const c = window.__p2Bench.sampleCompare();
              window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
              return { imm, probe, s1, c };
            })()""",
        )
        delta = counter_delta(prep["s0"], after["s1"])
        st = frame_stats(after["probe"]["frames"], delta)
        lag = _evaluate_compare_frames(after["probe"]["frames"], key)
        c_end = after["c"] or {}
        peers = [p for p in ("A", "B", "C") if p != key]
        end_lag = max([rot_deg(c_end.get(key), c_end.get(p)) or 0.0 for p in peers], default=0.0)
        drot = rot_deg(prep["r0"], c_end.get(key)) or 0.0
        st.update(lag)
        st["maxImmediateLagDeg"] = round(float(after["imm"]["maxLagDeg"]), 4)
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
        "maxImmediateLagDeg": max(per_pane[k]["maxImmediateLagDeg"] for k in ("A", "B", "C")),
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


def run_sec5_sync3_interrupt_and_zoom(ws):
    _scroll_canvas_center(ws, "v-cmp-a")
    cdp_eval(ws, "window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']); window.__p2Bench.waitRafs(3)")
    center_b = _require_canvas_center(ws, "v-cmp-b")

    cdp_eval(ws, "document.querySelector('[data-cmp-fly=\"1\"]').click();")
    time.sleep(0.09)
    prep_int = cdp_eval(
        ws,
        """(() => {
          const b = window.__p2rankShowcase.viewers.cmpB;
          const r0 = b.getCamera() ? b.getCamera().rotation : null;
          window.__p2Bench.startFrameProbe('compare');
          return { r0 };
        })()""",
    )
    cdp_drag_125hz(ws, center_b["x"], center_b["y"], steps=12, dx=6.0, dy=2.0, step_sec=0.008)
    time.sleep(0.30)
    after_int = cdp_eval(
        ws,
        """(() => {
          const probe = window.__p2Bench.stopFrameProbe();
          const c = window.__p2Bench.sampleCompare();
          window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
          return { probe, c };
        })()""",
    )
    lag_int = _evaluate_compare_frames(after_int["probe"]["frames"], "B")
    cend = after_int["c"] or {}
    int_post_lag = max(rot_deg(cend.get("B"), cend.get("A")) or 0.0, rot_deg(cend.get("B"), cend.get("C")) or 0.0)
    int_drot = rot_deg(prep_int["r0"], cend.get("B")) or 0.0

    # Wheel zoom over Pane B
    cdp_eval(ws, "await window.__p2Bench.waitRafs(3)" if False else "window.__p2Bench.waitRafs(3)")
    prep_z = cdp_eval(
        ws,
        """(() => {
          const s0 = window.__p2Bench.snapshotCounters();
          const c0 = window.__p2Bench.sampleCompare();
          window.__p2Bench.startFrameProbe('compare_zoom');
          return { s0, z0: c0 ? (c0.zB || 1.0) : 1.0 };
        })()""",
    )
    for _ in range(10):
        ws.call("Input.dispatchMouseEvent", type="mouseWheel", x=center_b["x"], y=center_b["y"], deltaX=0, deltaY=-120)
        time.sleep(0.016)
    time.sleep(0.25)
    after_z = cdp_eval(
        ws,
        """(() => {
          const probe = window.__p2Bench.stopFrameProbe();
          const s1 = window.__p2Bench.snapshotCounters();
          const c1 = window.__p2Bench.sampleCompare();
          return { probe, s1, c1 };
        })()""",
    )
    z_frames = after_z["probe"]["frames"]
    z_stats = frame_stats(z_frames, counter_delta(prep_z["s0"], after_z["s1"]))
    z_lag_max = 0.0
    for f in z_frames:
        cam = f.get("cam") or {}
        if cam.get("zB") is not None and cam.get("zA") is not None and cam.get("zC") is not None:
            z_lag_max = max(z_lag_max, abs(cam["zB"] - cam["zA"]), abs(cam["zB"] - cam["zC"]))
    z1 = (after_z["c1"] or {}).get("zB") or prep_z["z0"]

    # Reset Section 5 back to overview cleanly
    cdp_eval(
        ws,
        """(async () => {
          const ov = document.querySelector('[data-cmp-fly="overview"]');
          if (ov) ov.click();
          await new Promise((r) => setTimeout(r, 420));
          window.__p2Bench.calmViewers(['cmpA', 'cmpB', 'cmpC']);
          await window.__p2Bench.waitRafs(3);
        })()""",
    )
    return {
        "interruptLagFrames": lag_int["laggedFrames"],
        "interruptMaxLagDeg": lag_int["maxLagDeg"],
        "interruptPostLagDeg": round(int_post_lag, 4),
        "interruptRotDeltaDeg": round(int_drot, 2),
        "wheelZoomDelta": round(float(z1) - float(prep_z["z0"]), 3),
        "wheelZoomLagMax": round(z_lag_max, 4),
        "wheelFps": z_stats["fps"],
        "wheelWorkMedMs": z_stats["workMedMs"],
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


def run_sec6_micro_and_sec7_grid(ws):
    _scroll_canvas_center(ws, "v-micro")
    m_out = cdp_eval(
        ws,
        """(async () => {
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const val of ['2', '3', '1']) {
            const btn = document.querySelector('#microPocketSeg button[data-val="' + val + '"]');
            if (!btn) continue;
            const t0 = window.__p2Bench.beginActivity();
            btn.click();
            const res = await window.__p2Bench.waitSettled(t0, 15000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    _scroll_canvas_center(ws, "v-grid")
    g_out = cdp_eval(
        ws,
        """(async () => {
          const s0 = window.__p2Bench.snapshotCounters();
          const times = [];
          for (const rec of ['volsite-pharm', 'grid-mold', 'electro-pot']) {
            const btn = document.querySelector('#gridRecipes button[data-recipe="' + rec + '"]');
            if (!btn) continue;
            const t0 = window.__p2Bench.beginActivity();
            btn.click();
            const res = await window.__p2Bench.waitSettled(t0, 15000);
            times.push(res.activeMs);
          }
          const s1 = window.__p2Bench.snapshotCounters();
          return { times, s0, s1 };
        })()""",
    )
    m_times = m_out["times"]
    g_times = g_out["times"]
    return {
        "microSwitchMedMs": round(median(m_times), 2) if m_times else 0.0,
        "microTotalMs": round(sum(m_times), 2),
        "gridSwitchMedMs": round(median(g_times), 2) if g_times else 0.0,
        "gridTotalMs": round(sum(g_times), 2),
        "microDraws": counter_delta(m_out["s0"], m_out["s1"])["gl"]["draws"],
        "gridDraws": counter_delta(g_out["s0"], g_out["s1"])["gl"]["draws"],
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
            const run = (ts) => {
              if (step < total) {
                const val = (-7.5 + step * 1.0).toFixed(1);
                window.__p2Bench.setInputRangeValue('advClipOffset', val, ts);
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
    _scroll_canvas_center(ws, "v-pockets")
    cdp_eval(ws, "window.__p2Bench.waitRafs(2)")
    out = cdp_eval(
        ws,
        """(async () => {
          const btn = document.getElementById('btnThemeToggle');
          if (!btn) throw new Error('missing #btnThemeToggle');
          window.__p2Bench.resetLoaf();
          const s0 = window.__p2Bench.snapshotCounters();
          const t0 = window.__p2Bench.beginActivity();
          btn.click();
          const visP0 = window.__p2Bench.waitRafs(1).then(() => performance.now() - t0);
          const rDark = await window.__p2Bench.waitSettled(t0, 20000);
          const visDarkMs = await visP0;
          await new Promise((r) => setTimeout(r, 100));
          const t1 = window.__p2Bench.beginActivity();
          btn.click();
          const visP1 = window.__p2Bench.waitRafs(1).then(() => performance.now() - t1);
          const rLight = await window.__p2Bench.waitSettled(t1, 20000);
          const visLightMs = await visP1;
          const s1 = window.__p2Bench.snapshotCounters();
          const loaf = window.__p2Bench.readLoaf();
          return { rDark, rLight, visDarkMs, visLightMs, s0, s1, loaf };
        })()""",
    )
    delta = counter_delta(out["s0"], out["s1"])
    d_ms = float(out["rDark"]["activeMs"])
    l_ms = float(out["rLight"]["activeMs"])
    max_stall = max(float(out["rDark"].get("maxFrameGapMs") or 0.0), float(out["rLight"].get("maxFrameGapMs") or 0.0))
    tbt_ms = float(out["rDark"].get("tbtMs") or 0.0) + float(out["rLight"].get("tbtMs") or 0.0)
    loaf = out.get("loaf") or {}
    return {
        "toDarkVisibleMs": round(float(out["visDarkMs"]), 2),
        "toLightVisibleMs": round(float(out["visLightMs"]), 2),
        "toDarkActiveMs": round(d_ms, 2),
        "toLightActiveMs": round(l_ms, 2),
        "avgActiveMs": round((d_ms + l_ms) * 0.5, 2),
        "maxStallMs": round(max_stall, 2),
        "tbtMs": round(tbt_ms, 2),
        "loafMaxMs": round(float(loaf.get("maxMs") or 0.0), 2),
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
            const step = (ts) => {
              if (pos >= maxScroll || steps >= 150) {
                resolve();
                return;
              }
              pos = Math.min(maxScroll, pos + 320);
              steps++;
              const t0 = performance.now();
              window.scrollTo({ top: pos, behavior: 'instant' });
              window.__p2Bench.recordSyncWork(performance.now() - t0, ts);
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


def run_viewport_resize_churn(ws, viewport, dpr):
    _scroll_canvas_center(ws, "v-cmp-a")
    cdp_eval(ws, "window.__p2Bench.waitRafs(2)")
    s0 = cdp_eval(ws, "window.__p2Bench.snapshotCounters()")
    sizes = ((1280, 800), (1440, 900), (1024, 720), viewport)
    times = []
    for rw, rh in sizes:
        cdp_eval(ws, "window.__p2Bench.beginActivity();")
        ws.call("Emulation.setDeviceMetricsOverride", width=rw, height=rh, deviceScaleFactor=dpr, mobile=False)
        res = cdp_eval(
            ws,
            """(async () => {
              await new Promise((r) => setTimeout(r, 80));
              return await window.__p2Bench.waitSettled(undefined, 10000);
            })()""",
        )
        times.append(float(res["settledMs"]))
    s1 = cdp_eval(ws, "window.__p2Bench.snapshotCounters()")
    d = counter_delta(s0, s1)
    return {
        "resizeCount": len(times),
        "totalResizeMs": round(sum(times), 2),
        "medResizeMs": round(median(times), 2) if times else 0.0,
        "occAllocs": d["occ"]["occAllocs"],
        "appResizes": d["occ"]["appResizes"],
        "glDraws": d["gl"]["draws"],
    }


def run_steady_idle(ws, boot_heap_mb):
    _scroll_canvas_center(ws, "v-cmp-a")
    time.sleep(0.30)
    res = run_idle_window(ws, 1.00)
    final_heap = cdp_sample_js_heap_mb(ws)
    res["finalJsHeapMB"] = final_heap
    res["heapGrowthMB"] = round(final_heap - float(boot_heap_mb or 0.0), 2)
    return res


def run_trial(meta, scenarios, backend, dpr, viewport, args, multi_target=False):
    repo = meta["repo"]
    httpd, http_port = start_http_server(repo)
    cdp_port = free_port()
    profile = tempfile.mkdtemp(prefix="py2dmol_p2rank_bench_")
    proc = None
    ws = None
    resolved_profile = None
    try:
        gpu_flags = gpu_chrome_flags(
            backend,
            disable_shader_cache=args.disable_shader_cache,
            uncapped_vsync=args.uncapped_vsync,
        )
        proc, resolved_profile, ws = launch_cdp(cdp_port, profile, gpu_flags, disable_shader_cache=args.disable_shader_cache)
        ws.call(
            "Emulation.setDeviceMetricsOverride",
            width=viewport[0],
            height=viewport[1],
            deviceScaleFactor=dpr,
            mobile=False,
        )
        if args.cpu_throttle and args.cpu_throttle > 1.0:
            ws.call("Emulation.setCPUThrottlingRate", rate=args.cpu_throttle)
        url = f"http://127.0.0.1:{http_port}/examples/p2rank-visualization-examples.html"
        results = {}
        env_info = {}

        results["cold_boot"], env_info = run_cold_boot(ws, url)
        env_info["backend"] = backend
        env_info["viewport"] = f"{viewport[0]}x{viewport[1]}"
        env_info["cpuThrottle"] = args.cpu_throttle
        boot_heap = results["cold_boot"].get("jsHeapMB", 0.0)

        save_dir = os.path.join(args.save_pixels, meta["label"]) if (args.save_pixels and multi_target) else args.save_pixels
        check_dir = args.check_pixels
        if args.check_pixels and multi_target:
            sub_dir = os.path.join(args.check_pixels, meta["label"])
            if os.path.isdir(sub_dir):
                check_dir = sub_dir

        dispatch = {
            "startup_idle": lambda: run_idle_window(ws, 0.50),
            "visual_check": lambda: run_visual_check(
                ws,
                save_dir=save_dir,
                check_dir=check_dir,
                max_mean_diff=args.pixel_max_mean_diff,
                max_pct_gt12=args.pixel_max_pct_gt12,
            ),
            "sec1_drag_spin": lambda: run_sec1_drag_spin(ws),
            "sec2_sas_hover_sweep": lambda: run_sec2_sas_hover_sweep(ws),
            "sec4_surflab_remesh": lambda: run_sec4_surflab_remesh(ws),
            "sec5_uncapped_throughput": lambda: run_sec5_uncapped_throughput(ws),
            "sec5_sync3_drag": lambda: run_sec5_sync3_drag(ws),
            "sec5_sync3_flyto": lambda: run_sec5_sync3_flyto(ws),
            "sec5_sync3_interrupt_and_zoom": lambda: run_sec5_sync3_interrupt_and_zoom(ws),
            "sec5_feature_switch": lambda: run_sec5_feature_switch(ws),
            "sec1_recipe_switch": lambda: run_sec1_recipe_switch(ws),
            "sec3_feature_switch": lambda: run_sec3_feature_switch(ws),
            "sec6_micro_and_sec7_grid": lambda: run_sec6_micro_and_sec7_grid(ws),
            "sec9_pocket_toggle": lambda: run_sec9_pocket_toggle(ws),
            "sec10_clip_scrub": lambda: run_sec10_clip_scrub(ws),
            "theme_toggle": lambda: run_theme_toggle(ws),
            "scroll_sweep": lambda: run_scroll_sweep(ws),
            "viewport_resize_churn": lambda: run_viewport_resize_churn(ws, viewport, dpr),
            "steady_idle": lambda: run_steady_idle(ws, boot_heap),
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
        keys = []
        seen = set()
        for t in trials:
            for k, v in (t["scenarios"].get(sc) or {}).items():
                if k not in seen and isinstance(v, (int, float)) and not isinstance(v, bool):
                    seen.add(k)
                    keys.append(k)
        for k in keys:
            vals = [
                float(t["scenarios"][sc][k])
                for t in trials
                if sc in t["scenarios"] and isinstance(t["scenarios"][sc].get(k), (int, float))
            ]
            if not vals:
                continue
            agg[sc][k] = {
                "med": median(vals),
                "p25": percentile(vals, 0.25),
                "p75": percentile(vals, 0.75),
                "min": min(vals),
                "max": max(vals),
                "values": vals,
            }
    return agg


def compute_paired_stats(trials0, trials1):
    n = min(len(trials0), len(trials1))
    if n < 2:
        return {}
    paired = {}
    for sc, metric, _, _ in KEY_METRICS:
        diffs = []
        for i in range(n):
            v0 = (trials0[i]["scenarios"].get(sc) or {}).get(metric)
            v1 = (trials1[i]["scenarios"].get(sc) or {}).get(metric)
            if isinstance(v0, (int, float)) and isinstance(v1, (int, float)):
                diffs.append(float(v1) - float(v0))
        if len(diffs) == n:
            paired.setdefault(sc, {})[metric] = {
                "n": n,
                "hlDiff": hodges_lehmann_paired(diffs),
                "wilcoxonP": exact_wilcoxon_signed_rank_p(diffs),
            }
    return paired


def fmt_val(v, unit):
    if v is None:
        return "-"
    if unit == "count" or unit == "frames":
        return f"{v:.0f}" if abs(v - round(v)) < 1e-6 else f"{v:.1f}"
    if unit in ("deg", "zoom"):
        return f"{v:.3f}" if abs(v) < 10 else f"{v:.2f}"
    if unit == "pct":
        return f"{v:.1f}%"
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


def fmt_delta(base_val, new_val, unit, direction, paired_info=None):
    if base_val is None or new_val is None:
        return "-"
    diff = new_val - base_val
    p_tag = ""
    if paired_info and paired_info.get("wilcoxonP") is not None:
        p_tag = f", p={paired_info['wilcoxonP']:.3f}"
    if unit == "deg":
        sign = "+" if diff > 0 else ""
        return f"{sign}{diff:.3f}deg{p_tag}"
    if unit == "pct":
        sign = "+" if diff > 0 else ""
        return f"{sign}{diff:.1f}pp{p_tag}"
    if abs(base_val) < 1e-9:
        if abs(diff) < 1e-9:
            return "0"
        return f"+{fmt_val(diff, unit)}{p_tag}"
    pct = (diff / base_val) * 100.0
    better = (diff < -1e-9) if direction == "low" else (diff > 1e-9)
    tag = "faster/better" if better else ("regression" if abs(diff) > 1e-9 else "same")
    sign = "+" if pct > 0 else ""
    return f"{sign}{pct:.1f}% ({tag}{p_tag})"


def build_markdown_report(summary):
    targets = summary["targets"]
    paired = summary.get("pairedStats") or {}
    lines = ["# P2Rank Showcase Benchmark Report", ""]
    for t in targets:
        m = t["meta"]
        e = t["env"]
        extra = f", cpuThrottle={e['cpuThrottle']}x" if (e.get("cpuThrottle") or 1) > 1 else ""
        lines.append(
            f"- **{m['label']}**: git `{m['gitSha']}` (`{m['gitRef']}`), "
            f"py2Dmol `{m['py2dmolVersion']}`, bundle `{m['bundleBytes']}`B (`{m['bundleSha256'][:12]}`), "
            f"showcase `{m['showcaseBytes']}`B (`{m['showcaseSha256'][:12]}`), "
            f"GPU `{e.get('unmaskedRenderer')}` (backend={e.get('backend')}, dpr={e.get('dpr')}, {e.get('viewport')}{extra})"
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
            pi = (paired.get(sc) or {}).get(metric)
            d_str = fmt_delta(s0["med"] if s0 else None, s1["med"] if s1 else None, unit, direction, pi)
            lines.append(f"| `{sc}` | `{metric}` ({unit}) | {fmt_stat(s0, unit)} | {fmt_stat(s1, unit)} | {d_str} |")
    return "\n".join(lines) + "\n"


def check_against_baseline(cur_summary, base_path, target_label, max_reg_pct):
    base_data = json.load(open(base_path, encoding="utf-8"))
    candidates = base_data.get("targets") or []
    ref_target = None
    for t in candidates:
        if t.get("meta", {}).get("label") == target_label:
            ref_target = t
            break
    if ref_target is None and candidates:
        ref_target = candidates[-1]
    if not ref_target:
        raise RuntimeError(f"No targets found in baseline JSON: {base_path}")

    ref_sum = ref_target.get("summary") or {}
    cur_t = next((t for t in cur_summary["targets"] if t["meta"]["label"] == target_label), cur_summary["targets"][-1])
    cur_sum = cur_t["summary"]

    failures = []
    checked = 0
    for sc, metric, unit, direction in KEY_METRICS:
        b = ((ref_sum.get(sc) or {}).get(metric) or {}).get("med")
        c = ((cur_sum.get(sc) or {}).get(metric) or {}).get("med")
        if b is None or c is None:
            continue
        checked += 1
        floor = NOISE_FLOOR_BY_METRIC.get((sc, metric), NOISE_FLOOR_BY_UNIT.get(unit, 1.0))
        if direction == "low":
            allowed = max(b * (1.0 + max_reg_pct / 100.0), b + floor)
            if c > allowed:
                failures.append(f"{sc}.{metric}: {c:.2f}{unit} > allowed {allowed:.2f}{unit} (baseline={b:.2f}{unit})")
        else:
            allowed = min(b * max(0.0, 1.0 - max_reg_pct / 100.0), b - floor)
            if c < allowed:
                failures.append(f"{sc}.{metric}: {c:.2f}{unit} < allowed {allowed:.2f}{unit} (baseline={b:.2f}{unit})")
    return checked, ref_target.get("meta", {}).get("label", "?"), failures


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
    ap.add_argument("--uncapped-vsync", action="store_true", help="Disable Chrome VSync / frame rate limit")
    ap.add_argument("--cpu-throttle", type=float, default=1.0, help="Emulation CPU slowdown factor (e.g. 4.0)")
    ap.add_argument("--save-pixels", default=None, help="Save initial showcase PNG clips into this directory")
    ap.add_argument("--check-pixels", default=None, help="Compare initial PNG clips against reference directory")
    ap.add_argument("--pixel-max-mean-diff", type=float, default=2.5, help="Pixel check max mean channel diff")
    ap.add_argument("--pixel-max-pct-gt12", type=float, default=1.5, help="Pixel check max %% pixels > 12")
    ap.add_argument("--check-baseline", default=None, help="Check results against saved baseline JSON")
    ap.add_argument("--max-regression-pct", type=float, default=20.0, help="Max regression %% vs --check-baseline")
    ap.add_argument("--only", default=None, help="Comma-separated scenario names to run (cold_boot always runs first)")
    ap.add_argument("--json", default=None, help="Write full JSON output to this path")
    ap.add_argument("--md", default=None, help="Write Markdown table output to this path")
    ap.add_argument("--no-verify", action="store_true", help="Do not fail on drag/blank-render/interrupt checks")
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
        if (args.save_pixels or args.check_pixels) and "visual_check" not in scenarios:
            scenarios.insert(1, "visual_check")
    else:
        scenarios = list(ALL_SCENARIOS)

    trials_by_label = {m["label"]: [] for m in metas}
    for r in range(args.repeats):
        order = list(metas) if (r % 2 == 0) else list(reversed(metas))
        for meta in order:
            lbl = meta["label"]
            sys.stderr.write(
                f"[p2rank-bench] repeat {r + 1}/{args.repeats} target={lbl} "
                f"({meta['gitSha']}, backend={backend}, dpr={dpr})...\n"
            )
            sys.stderr.flush()
            tr = run_trial(meta, scenarios, backend, dpr, (vw, vh), args, multi_target=(len(metas) > 1))
            if not args.no_verify:
                vc = tr["scenarios"].get("visual_check")
                if vc and vc.get("minNonBlankPct", 0.0) < 20.0:
                    raise RuntimeError(f"{lbl}: visual_check minNonBlankPct={vc.get('minNonBlankPct')} < 20.0 ({vc})")
                s1 = tr["scenarios"].get("sec1_drag_spin")
                if s1 and s1.get("rotDeltaDeg", 0.0) <= 5.0:
                    raise RuntimeError(f"{lbl}: sec1_drag_spin rotDeltaDeg={s1.get('rotDeltaDeg')} <= 5")
                s5 = tr["scenarios"].get("sec5_sync3_drag")
                if s5 and s5.get("minDriverRotDeltaDeg", 0.0) <= 5.0:
                    raise RuntimeError(f"{lbl}: sec5_sync3_drag minDriverRotDeltaDeg={s5.get('minDriverRotDeltaDeg')} <= 5")
                s5iz = tr["scenarios"].get("sec5_sync3_interrupt_and_zoom")
                if s5iz and s5iz.get("interruptRotDeltaDeg", 0.0) <= 2.0:
                    raise RuntimeError(f"{lbl}: interruptRotDeltaDeg={s5iz.get('interruptRotDeltaDeg')} <= 2")
            trials_by_label[lbl].append(tr)
            if args.cooldown_sec > 0:
                time.sleep(args.cooldown_sec)

    targets_out = [
        {
            "meta": m,
            "env": trials_by_label[m["label"]][0]["env"],
            "summary": aggregate_trials(trials_by_label[m["label"]]),
            "trials": trials_by_label[m["label"]],
        }
        for m in metas
    ]
    paired_stats = {}
    if len(targets_out) == 2 and args.repeats >= 2:
        paired_stats = compute_paired_stats(targets_out[0]["trials"], targets_out[1]["trials"])

    summary = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "backend": backend,
        "dpr": dpr,
        "viewport": f"{vw}x{vh}",
        "repeats": args.repeats,
        "scenarios": scenarios,
        "targets": targets_out,
        "pairedStats": paired_stats,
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

    if args.check_baseline:
        checked, ref_lbl, failures = check_against_baseline(
            summary, args.check_baseline, metas[-1]["label"], args.max_regression_pct
        )
        if failures:
            sys.stderr.write(f"[p2rank-bench] BASELINE GATE FAILED vs {ref_lbl} ({checked} metrics checked):\n")
            for f in failures:
                sys.stderr.write(f"  {f}\n")
            raise SystemExit(1)
        sys.stderr.write(
            f"[p2rank-bench] Baseline gate OK vs {ref_lbl} ({checked} metrics checked, tol=+{args.max_regression_pct:g}%)\n"
        )


if __name__ == "__main__":
    main()
