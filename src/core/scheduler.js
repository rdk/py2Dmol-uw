// ============================================================================
// src/core/scheduler.js
// ---------------------
// AI Context: DECK-WIDE DIRTY-VIEWER rAF SCHEDULER
// Single shared requestAnimationFrame scheduler across all viewers (zero idle
// rAF ticks when settled). Split out of src/core/mol.js.
// ============================================================================
// Single deck-wide dirty-viewer rAF scheduler (zero idle rAFs when settled).
const py2dmolScheduler = (window.py2dmolScheduler = window.py2dmolScheduler || (() => {
    const viewers = new Set();
    const beforeHooks = new Set();
    const afterHooks = new Set();
    let rafId = 0;
    let rafTicks = 0;
    let flushedViewers = 0;
    let prevRafTs = 0;
    let wasActivePrevTick = false;
    let emaRafMs = 16.7;
    let rrCursor = 0;
    let bgQuota = 0;
    const boxMap = typeof WeakMap === 'function' ? new WeakMap() : null;
    let boxRO = null;
    let vpIO = null;
    function ensureViewportObserver() {
        if (vpIO || typeof IntersectionObserver !== 'function') return vpIO;
        vpIO = new IntersectionObserver((entries) => {
            let woke = false;
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const v = boxMap ? boxMap.get(e.target) : null;
                if (!v) continue;
                const vis = !!e.isIntersecting;
                const prev = v._inViewport;
                v._inViewport = vis;
                if (vis && prev === false && needsTick(v)) woke = true;
            }
            if (woke) schedule();
        }, { rootMargin: '80px 0px' });
        return vpIO;
    }
    function ensureBoxObserver() {
        if (boxRO || typeof ResizeObserver !== 'function') return boxRO;
        boxRO = new ResizeObserver((entries) => {
            let woke = false;
            for (let i = 0; i < entries.length; i++) {
                const e = entries[i];
                const v = boxMap ? boxMap.get(e.target) : null;
                if (!v) continue;
                const r = e.contentRect;
                const ok = !!(r && (r.width > 0 || r.height > 0));
                v._boxOk = ok;
                v._boxValid = true;
                if (ok && needsTick(v)) woke = true;
            }
            if (woke) schedule();
        });
        return boxRO;
    }

    function isVisibleForTick(v) {
        const cv = v && v.canvas;
        if (!cv) return true;
        if (!cv.isConnected) return false;
        if (v._boxValid) return !!v._boxOk;
        const ok = !cv.getClientRects || cv.getClientRects().length > 0;
        v._boxOk = ok;
        if (!cv.getClientRects) {
            v._boxValid = true;
            return ok;
        }
        const ro = ensureBoxObserver();
        if (ro) {
            if (!v._boxObserved && boxMap) {
                boxMap.set(cv, v);
                try { ro.observe(cv); v._boxObserved = true; } catch (_) {}
            }
            v._boxValid = true;
        }
        const io = ensureViewportObserver();
        if (io && !v._vpObserved && boxMap) {
            boxMap.set(cv, v);
            try { io.observe(cv); v._vpObserved = true; } catch (_) {}
        }
        return ok;
    }

    function needsTick(v) {
        if (!v || v._disposed) return false;
        if (v._pendingSoon) return true;
        if (!v._hasRenderedFirstFrame) return true;
        if (v._renderOwed && isVisibleForTick(v)) return true;
        if (!v.isRecording && !v.isDragging && v.autoRotate && !v._uiPaused
            && v._inViewport !== false && isVisibleForTick(v)) return true;
        if (!v.isRecording && !v.isDragging && v._inertiaAllowed && v._inertiaAllowed()
            && (Math.abs(v.spinVelocityX || 0) > 1e-4 || Math.abs(v.spinVelocityY || 0) > 1e-4)) {
            return true;
        }
        if (v.isPlaying && v.currentFrame !== v.lastRenderedFrame) return true;
        if (v._needsAOSettle && v._isInMotion && !v._isInMotion()) return true;
        return false;
    }

    function isUrgentViewer(v) {
        if (v._pendingSoon || v._renderOwed || !v._hasRenderedFirstFrame) return true;
        if (v.isDragging || v.isZooming || v.isPlaying) return true;
        if (Math.abs(v.spinVelocityX || 0) > 1e-4 || Math.abs(v.spinVelocityY || 0) > 1e-4) return true;
        if (v._needsAOSettle && v._isInMotion && !v._isInMotion()) return true;
        return false;
    }

    function schedule() {
        if (rafId || typeof requestAnimationFrame !== 'function') return;
        rafId = requestAnimationFrame(flush);
    }

    const _urgentList = [];
    const _bgSpinList = [];
    let flushing = false;
    function flush(ts) {
        rafId = 0;
        rafTicks++;
        flushing = true;
        try {
            const nowMs = (typeof ts === 'number' && ts > 0) ? ts : performance.now();
            if (wasActivePrevTick && prevRafTs > 0) {
                const dt = nowMs - prevRafTs;
                if (dt > 0 && dt < 250) emaRafMs = emaRafMs * 0.72 + dt * 0.28;
            }
            prevRafTs = nowMs;

            for (const cb of beforeHooks) { try { cb(ts); } catch (_) {} }

            const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
            const softGL = !!(G && typeof G.isConstrained === 'function' && G.isConstrained());
            const inFlight = (G && typeof G.gpuInFlight === 'function') ? G.gpuInFlight() : 0;

            _urgentList.length = 0;
            _bgSpinList.length = 0;
            const urgent = _urgentList;
            const bgSpin = _bgSpinList;
            for (const v of viewers) {
                if (!v || v._disposed) { viewers.delete(v); continue; }
                if (!needsTick(v)) continue;
                if (isUrgentViewer(v)) urgent.push(v);
                else bgSpin.push(v);
            }

            const nBg = bgSpin.length;
            // Never allow runaway GPU command pileup on constrained/software renderers:
            // gate passive background spins via real non-blocking WebGL2 fence backpressure
            // and bounded AIMD quota (max <= 2 on software GL). On fast hardware GPUs where
            // inFlight stays 0 and emaRafMs < 24ms, bgQuota stays 0 (all viewers at 60fps).
            if (nBg >= 2 && (softGL || inFlight >= 2 || emaRafMs >= 26)) {
                if (bgQuota <= 0) {
                    bgQuota = softGL ? 1 : Math.max(2, Math.ceil(nBg / 2));
                } else if (softGL) {
                    if (inFlight >= 1 || emaRafMs > 36) bgQuota = 1;
                    else if (emaRafMs < 20 && bgQuota < 2) bgQuota = 2;
                } else {
                    if (inFlight >= 2 || emaRafMs > 36) bgQuota = Math.max(2, Math.floor(bgQuota * 0.7));
                    else if (emaRafMs < 21 && inFlight === 0) bgQuota = (bgQuota >= nBg ? 0 : bgQuota + 1);
                }
            } else if (!softGL && inFlight === 0 && emaRafMs < 24) {
                bgQuota = 0;
            }

            let gpuWorkIssued = 0;
            for (let i = 0; i < urgent.length; i++) {
                const v = urgent[i];
                if (!v || v._disposed) continue;
                v._schedulerThrottled = false;
                flushedViewers++;
                v.animate(nowMs);
                if (v.gpuDrewLastFrame) gpuWorkIssued++;
            }
            const pauseForGpu = (bgQuota > 0 && softGL && inFlight >= 1);
            const limit = pauseForGpu ? 0 : ((bgQuota > 0 && nBg > bgQuota) ? bgQuota : nBg);
            const throttled = (bgQuota > 0 && (limit < nBg || pauseForGpu));
            const tickT0 = performance.now();
            let ran = 0;
            const startIdx = nBg > 0 ? (rrCursor % nBg) : 0;
            for (let k = 0; k < limit; k++) {
                const v = bgSpin[(startIdx + k) % nBg];
                if (!v || v._disposed) continue;
                v._schedulerThrottled = throttled || inFlight > 0 || softGL;
                flushedViewers++;
                v.animate(nowMs);
                if (v.gpuDrewLastFrame) gpuWorkIssued++;
                ran++;
                if (throttled && (performance.now() - tickT0) > 10) break;
            }
            if (nBg > 0 && ran > 0) rrCursor = (startIdx + ran) % nBg;
            if (gpuWorkIssued > 0 && nBg >= 2 && G && typeof G.markGpuFrameEnd === 'function') {
                G.markGpuFrameEnd();
            }
            for (const cb of afterHooks) { try { cb(ts); } catch (_) {} }

            let anyPending = false;
            for (const v of viewers) {
                if (needsTick(v)) { anyPending = true; break; }
            }
            wasActivePrevTick = anyPending;
            if (anyPending) schedule();
        } finally {
            flushing = false;
            _urgentList.length = 0;
            _bgSpinList.length = 0;
        }
    }

    return {
        register(v) {
            if (!v) return;
            viewers.add(v);
            if (viewers.size >= 2 && v._gpuDirectMode !== 'blit' && v._gpuDirectMode !== 'scratch'
                && v.useGPU !== false && !(v.renderer && v.renderer.useGPU === false)) {
                const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
                if (G && typeof G.prewarmVO === 'function') G.prewarmVO();
            }
            if (needsTick(v)) schedule();
        },
        unregister(v) {
            if (v) {
                viewers.delete(v);
                const scrub = (list) => {
                    for (let i = list.length - 1; i >= 0; i--) {
                        if (list[i] === v) {
                            if (flushing) list[i] = null;
                            else list.splice(i, 1);
                        }
                    }
                };
                scrub(_urgentList);
                scrub(_bgSpinList);
                if (boxRO && v._boxObserved && v.canvas) {
                    try { boxRO.unobserve(v.canvas); } catch (_) {}
                    v._boxObserved = false;
                }
                if (vpIO && v._vpObserved && v.canvas) {
                    try { vpIO.unobserve(v.canvas); } catch (_) {}
                    v._vpObserved = false;
                }
                if (boxMap && v.canvas) boxMap.delete(v.canvas);
                v._boxValid = false;
                v._inViewport = true;
            }
        },
        markDirty(v, reason) {
            if (!v || v._disposed) return;
            v._pendingSoon = true;
            if (reason) v._soonReason = reason;
            if (reason !== 'vo-scroll' && reason !== 'vo-refresh' && reason !== 'vo-enter') v._boxValid = false;
            viewers.add(v);
            schedule();
        },
        wake(v) {
            if (v) viewers.add(v);
            schedule();
        },
        addHook(phase, cb) {
            if (typeof cb !== 'function') return () => {};
            const set = phase === 'before' ? beforeHooks : afterHooks;
            set.add(cb);
            return () => set.delete(cb);
        },
        stats() {
            let active = 0;
            for (const v of viewers) if (needsTick(v)) active++;
            return { running: !!rafId, rafTicks, flushedViewers, registered: viewers.size, active,
                urgentCount: _urgentList.length, bgSpinCount: _bgSpinList.length,
                emaRafMs: +emaRafMs.toFixed(1), bgQuota };
        },
    };
})());
