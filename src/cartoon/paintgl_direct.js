// ============================================================================
// src/cartoon/paintgl_direct.js
// -----------------------------
// Direct presentation layer, multi-host `gpuDirectGroup` lifecycle, and
// Viewport-Fixed Single WebGL2 Overlay (VO) scheduling and blitting.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLDirect = function createDirectPresenter(_h) {
    const {
        setActiveViewport,
        growCanvasBucket,
        noteGroupFramePresented,
        APP_SHRINK_FRAMES,
    } = _h;

    const DIRECT_HANDOFF_WINDOW_MS = 500;
    const DIRECT_HANDOFF_LIMIT = 3;
    const DIRECT_SUPPRESS_MS = 1500;
    let directWant = true;   // the default; core/mol.js's DEFAULT_CONFIG.rendering.gpuDirect says the same
    let directOwner = null;     // the renderer whose canvas the layer sits under
    let directShown = false;    // the layer is in the page and visible
    let directGeom = '';        // where it was last placed, to place it again only when that moves
    let directRadius = '';      // cached computed borderRadius matching directGeom
    let directDrew = false;     // this screen frame was presented (reset at 'begin')
    let ownerHandoffTimes = []; // recent directOwner switches across competing viewers
    let directSuppressUntil = 0;
    let lastRenderOwner = null;

    // Viewport-Fixed Single WebGL2 Overlay state: when >= DIRECT_HANDOFF_LIMIT viewers
    // compete within DIRECT_HANDOFF_WINDOW_MS (or multi-viewer spin runs without directGroup),
    // render all visible slots directly into one fixed-to-viewport appCv via gl.viewport/scissor.
    let viewportOverlayOn = false;
    let viewportOverlayUntil = 0;
    let viewportOverlayShown = false;
    let viewportOverlayPresents = 0;
    let voSkippedOffscreen = 0;
    const voKnownViewers = new Set();
    const voViewers = new Set();
    const voSlots = new Map();
    const voDrew = new Set();
    let voDirty = true;
    let voGeomDirty = true;
    let voHasClipOrPinned = false;
    let voNeedsClear = true;
    let voTickMeasured = false;
    let voW = 0, voH = 0, voCssW = 0, voCssH = 0, voDprX = 1, voDprY = 1;
    let voScratchW = 0, voScratchH = 0;
    let voLastSX = 0, voLastSY = 0, voLastIW = 0, voLastIH = 0, voLastDPR = 1;
    let voLastAppCss = '';
    let voListenersAttached = false;
    let voHooksAttached = false;
    let voRO = null;
    let voMO = null;
    let voScrollCb = null;
    let voResizeCb = null;

    let directMO = null;
    let directRO = null;
    let directSyncRaf = 0;
    let directObservedCv = null;

    function scheduleDirectSync() {
        if (!directShown || !directOwner || directSyncRaf) return;
        if (typeof requestAnimationFrame !== 'function') return;
        directSyncRaf = requestAnimationFrame(() => {
            directSyncRaf = 0;
            directDrew = false;
            if (directShown && directOwner) syncDirect(directOwner);
        });
    }

    function detachDirectObservers() {
        if (directSyncRaf && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(directSyncRaf);
            directSyncRaf = 0;
        }
        if (directMO) { directMO.disconnect(); directMO = null; }
        if (directRO) { directRO.disconnect(); directRO = null; }
        directObservedCv = null;
    }

    function attachDirectObservers(cv) {
        if (!cv || typeof document === 'undefined') return;
        if (directObservedCv === cv && (directMO || directRO)) return;
        detachDirectObservers();
        directObservedCv = cv;
        if (typeof MutationObserver === 'function') {
            const root = document.body || document.documentElement;
            if (root) {
                directMO = new MutationObserver(() => scheduleDirectSync());
                directMO.observe(root, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['style', 'class', 'hidden'],
                });
            }
        }
        if (typeof ResizeObserver === 'function') {
            directRO = new ResizeObserver(() => scheduleDirectSync());
            directRO.observe(cv);
            if (cv.parentNode) directRO.observe(cv.parentNode);
        }
    }

    const directGroups = new Map();
    const rendererToGroup = new WeakMap();
    let activeDirectGroup = null; /* local */
    let directGroupShown = false;
    const directGroupDrew = new Set();

    function detachDirectGroupObservers(g) {
        if (!g) return;
        if (g.mo) { g.mo.disconnect(); g.mo = null; }
        if (g.ro) { g.ro.disconnect(); g.ro = null; }
        if (g.observedCanvases) g.observedCanvases.clear();
    }

    function wakeGroupMembers(g, exceptRenderer) {
        if (!g || typeof window === 'undefined' || !window.py2dmolScheduler) return;
        for (const m of g.viewers) {
            if (m && m !== exceptRenderer && m.canvas && m.canvas.isConnected) {
                window.py2dmolScheduler.markDirty(m, 'group-surface');
            }
        }
    }

    function syncGroupObservers(g) {
        if (!g || !g.ro || !g.observedCanvases) return;
        for (const cv of Array.from(g.observedCanvases)) {
            let stillMember = false;
            for (const v of g.viewers) {
                if (v && v.canvas === cv) { stillMember = true; break; }
            }
            if (!stillMember) {
                try { g.ro.unobserve(cv); } catch (_) {}
                g.observedCanvases.delete(cv);
            }
        }
        for (const v of g.viewers) {
            const cv = v && v.canvas;
            if (cv && !g.observedCanvases.has(cv)) {
                g.ro.observe(cv);
                g.observedCanvases.add(cv);
            }
        }
    }

    function freezeGroupFrames(g) {
        if (!g || activeDirectGroup !== g || !directGroupShown || !_h.appCv) return;
        if (_h.gl && typeof _h.gl.flush === 'function') _h.gl.flush();
        for (const v of g.viewers) {
            const cv = v && v.canvas;
            const ctx = v && v.ctx;
            const slot = g.slots.get(v);
            if (!cv || !ctx || !ctx.drawImage || !slot || !(slot.vw > 0 && slot.vh > 0)) continue;
            const sx = slot.rx;
            const sy = slot.topPx;
            const cw = Math.min(slot.vw, Math.max(0, _h.appCv.width - sx));
            const ch = Math.min(slot.vh, Math.max(0, _h.appCv.height - sy));
            if (cw > 0 && ch > 0) {
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalCompositeOperation = 'destination-over';
                ctx.drawImage(_h.appCv, sx, sy, cw, ch, 0, 0, cv.width, cv.height);
                ctx.restore();
                v._overlay2dDirty = true;
                v.__groupClearedOnce = false;
            }
        }
        if (g.layerWrap) g.layerWrap.style.display = 'none';
        g.needsClear = true;
        directGroupShown = false;
        activeDirectGroup = null;
        directGroupDrew.clear();
    }

    function releaseOneDirectGroup(g) {
        if (!g) return;
        detachDirectGroupObservers(g);
        if (_h.appCv && g.layerWrap && _h.appCv.parentNode === g.layerWrap) {
            g.layerWrap.removeChild(_h.appCv);
        }
        if (g.layerWrap && g.layerWrap.parentNode) {
            g.layerWrap.parentNode.removeChild(g.layerWrap);
        }
        if (g.hostEl && g.__groupIsolation !== undefined) {
            g.hostEl.style.isolation = g.__groupIsolation;
            delete g.__groupIsolation;
        }
        for (const v of g.viewers) {
            directGroupDrew.delete(v);
            if (rendererToGroup.get(v) === g) rendererToGroup.delete(v);
            if (v && v.canvas && v.__groupPaper !== undefined) {
                v.canvas.style.background = v.__groupPaper;
                delete v.__groupPaper;
            }
            if (v) {
                delete v.__groupCanvasReady;
                delete v.__groupCanvasEl;
                delete v.__groupClearedOnce;
            }
        }
        directGroups.delete(g.hostEl);
        if (activeDirectGroup === g) {
            activeDirectGroup = null;
            directGroupShown = false;
            directGroupDrew.clear();
        }
    }

    function releaseDirectGroup(hostEl) {
        if (hostEl) {
            releaseOneDirectGroup(directGroups.get(hostEl));
            return;
        }
        for (const g of Array.from(directGroups.values())) {
            releaseOneDirectGroup(g);
        }
        activeDirectGroup = null;
        directGroupShown = false;
        directGroupDrew.clear();
    }

    function getOrCreateDirectGroup(hostEl, opts = {}) {
        let g = directGroups.get(hostEl);
        if (!g) {
            g = {
                hostEl,
                layerWrap: null,
                viewers: new Set(),
                slots: new Map(),
                observedCanvases: new Set(),
                gwCss: 0,
                ghCss: 0,
                gwPx: 0,
                ghPx: 0,
                dprX: 1,
                dprY: 1,
                scratchH: Math.max(0, opts.scratchMinH || 0),
                geomDirty: true,
                needsClear: true,
                _lastAppCss: '',
                _lastAppW: 0,
                _lastAppH: 0,
                _lastDprX: 0,
                _lastDprY: 0,
                mo: null,
                ro: null,
            };
            directGroups.set(hostEl, g);
        } else if (typeof opts.scratchMinH === 'number') {
            g.scratchH = Math.max(g.scratchH, opts.scratchMinH);
        }
        return g;
    }

    function setDirectGroup(hostEl, viewers = [], opts = {}) {
        if (!hostEl) { releaseDirectGroup(); return false; }
        if (directOwner) releaseDirect();
        const g = getOrCreateDirectGroup(hostEl, opts);
        const nextSet = new Set();
        for (const v of viewers) if (v) nextSet.add(v);
        for (const prev of Array.from(g.viewers)) {
            if (!nextSet.has(prev)) {
                g.viewers.delete(prev);
                g.slots.delete(prev);
                directGroupDrew.delete(prev);
                if (rendererToGroup.get(prev) === g) rendererToGroup.delete(prev);
                if (prev.canvas && prev.__groupPaper !== undefined) {
                    prev.canvas.style.background = prev.__groupPaper;
                    delete prev.__groupPaper;
                }
                delete prev.__groupCanvasReady;
                delete prev.__groupCanvasEl;
                delete prev.__groupClearedOnce;
            }
        }
        for (const v of nextSet) {
            const prevGroup = rendererToGroup.get(v);
            if (prevGroup && prevGroup !== g) leaveDirectGroup(v);
            g.viewers.add(v);
            rendererToGroup.set(v, g);
        }
        syncGroupObservers(g);
        g.geomDirty = true;
        g.needsClear = true;
        return true;
    }

    function joinDirectGroup(hostEl, renderer, opts = {}) {
        if (!hostEl || !renderer) return false;
        if (directOwner) releaseDirect();
        const prevGroup = rendererToGroup.get(renderer);
        if (prevGroup && prevGroup.hostEl !== hostEl) leaveDirectGroup(renderer);
        const g = getOrCreateDirectGroup(hostEl, opts);
        g.viewers.add(renderer);
        rendererToGroup.set(renderer, g);
        syncGroupObservers(g);
        g.geomDirty = true;
        g.needsClear = true;
        return true;
    }

    function leaveDirectGroup(renderer) {
        if (!renderer) return false;
        const g = rendererToGroup.get(renderer);
        if (!g) return false;
        g.viewers.delete(renderer);
        g.slots.delete(renderer);
        directGroupDrew.delete(renderer);
        rendererToGroup.delete(renderer);
        syncGroupObservers(g);
        if (renderer.canvas && renderer.__groupPaper !== undefined) {
            renderer.canvas.style.background = renderer.__groupPaper;
            delete renderer.__groupPaper;
        }
        delete renderer.__groupCanvasReady;
        delete renderer.__groupCanvasEl;
        delete renderer.__groupClearedOnce;
        g.geomDirty = true;
        g.needsClear = true;
        if (g.viewers.size === 0) releaseOneDirectGroup(g);
        else wakeGroupMembers(g, null);
        return true;
    }

    function canUseDirectGroup(renderer, ctx, compose) {
        if (!directWant || directHolds > 0 || compose) return null;
        if (!renderer || !renderer.canvas || ctx !== renderer.ctx) return null;
        if (renderer.canvas.isConnected === false) return null;
        const g = rendererToGroup.get(renderer);
        if (!g || !g.hostEl || !g.hostEl.isConnected) return null;
        return g.viewers.has(renderer) ? g : null;
    }

    function measureDirectGroup(g) {
        if (!g || !g.hostEl || !g.hostEl.isConnected) return false;
        const hostEl = g.hostEl;
        const gRect = hostEl.getBoundingClientRect();
        if (!(gRect.width > 0 && gRect.height > 0)) return false;
        let dprX = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
        let dprY = dprX;
        for (const v of g.viewers) {
            const cv = v && v.canvas;
            if (cv && cv.isConnected && cv.width > 0 && cv.height > 0) {
                const cr = cv.getBoundingClientRect();
                if (cr.width > 0 && cr.height > 0) {
                    dprX = cv.width / cr.width;
                    dprY = cv.height / cr.height;
                    break;
                }
            }
        }
        const gwCss = Math.max(1, gRect.width);
        const ghCss = Math.max(1, gRect.height);
        const gwPx = Math.max(1, Math.round(gwCss * dprX));
        const ghPx = Math.max(1, Math.round(ghCss * dprY));
        if (gwPx !== g.gwPx || ghPx !== g.ghPx) {
            g.needsClear = true;
        }
        g.gwCss = gwCss;
        g.ghCss = ghCss;
        g.gwPx = gwPx;
        g.ghPx = ghPx;
        g.dprX = dprX;
        g.dprY = dprY;

        if (!g.layerWrap && typeof document !== 'undefined') {
            const wrap = document.createElement('div');
            wrap.setAttribute('data-py2dmol-group-layer', '');
            g.layerWrap = wrap;
        }
        if (getComputedStyle(hostEl).position === 'static') hostEl.style.position = 'relative';
        if (g.__groupIsolation === undefined) {
            g.__groupIsolation = hostEl.style.isolation;
            hostEl.style.isolation = 'isolate';
        }
        const wrap = g.layerWrap;
        if (wrap) {
            wrap.style.cssText = 'position:absolute;left:0;top:0;width:' + gwCss + 'px;height:'
                + ghCss + 'px;overflow:hidden;pointer-events:none;z-index:0;';
            if (wrap.parentNode !== hostEl || hostEl.firstChild !== wrap) {
                hostEl.insertBefore(wrap, hostEl.firstChild);
            }
        }
        g.slots.clear();
        for (const v of g.viewers) {
            const cv = v && v.canvas;
            if (!cv || !cv.isConnected || !(cv.width > 0 && cv.height > 0)) continue;
            const cr = cv.getBoundingClientRect();
            const rx = Math.max(0, Math.round((cr.left + cv.clientLeft - gRect.left - hostEl.clientLeft) * dprX));
            const topPx = Math.max(0, Math.round((cr.top + cv.clientTop - gRect.top - hostEl.clientTop) * dprY));
            g.slots.set(v, { rx, topPx, vw: cv.width, vh: cv.height });
        }
        if (!g.ro && typeof ResizeObserver === 'function') {
            g.ro = new ResizeObserver(() => {
                if (!directGroups.has(hostEl)) return;
                g.geomDirty = true;
                g.needsClear = true;
                wakeGroupMembers(g, null);
            });
            g.ro.observe(hostEl);
        }
        syncGroupObservers(g);
        if (!g.mo && typeof MutationObserver === 'function') {
            g.mo = new MutationObserver((muts) => {
                if (!directGroups.has(hostEl)) return;
                if (muts && muts.length) {
                    let relevant = false;
                    for (let i = 0; i < muts.length; i++) {
                        const t = muts[i].target;
                        if (t === g.layerWrap || t === _h.appCv) continue;
                        relevant = true;
                        break;
                    }
                    if (!relevant) return;
                }
                g.geomDirty = true;
            });
            g.mo.observe(hostEl, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'hidden'],
            });
        }
        g.geomDirty = false;
        return true;
    }

    function syncDirectGroupCss(g) {
        const grp = g || activeDirectGroup;
        if (!grp || !grp.layerWrap || !_h.appCv) return;
        const wrap = grp.layerWrap;
        const moved = _h.appCv.parentNode !== wrap;
        if (!moved && grp._lastAppW === _h.appCv.width && grp._lastAppH === _h.appCv.height
            && grp._lastDprX === grp.dprX && grp._lastDprY === grp.dprY && grp._lastAppCss) {
            return;
        }
        const nextCss = 'position:absolute;left:0;top:0;width:'
            + (_h.appCv.width / grp.dprX) + 'px;height:'
            + (_h.appCv.height / grp.dprY) + 'px;pointer-events:none;display:block;';
        if (moved || grp._lastAppCss !== nextCss) {
            _h.appCv.style.cssText = nextCss;
            grp._lastAppCss = nextCss;
        }
        grp._lastAppW = _h.appCv.width;
        grp._lastAppH = _h.appCv.height;
        grp._lastDprX = grp.dprX;
        grp._lastDprY = grp.dprY;
        if (moved) wrap.appendChild(_h.appCv);
    }

    function clipAncestorsOf(cv, stCache) {
        if (cv.__voClipAncestors) return cv.__voClipAncestors;
        const out = [];
        let pinned = false;
        let el = cv.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
            let info = stCache && stCache.get(el);
            if (!info) {
                const st = getComputedStyle(el);
                const ox = st.overflowX, oy = st.overflowY;
                const pos = st.position;
                info = {
                    clipped: !!((ox && ox !== 'visible') || (oy && oy !== 'visible')),
                    pinned: (pos === 'fixed' || pos === 'sticky'),
                };
                if (stCache) stCache.set(el, info);
            }
            if (info.clipped) out.push(el);
            if (info.pinned) pinned = true;
            el = el.parentElement;
        }
        cv.__voHasPinned = pinned;
        cv.__voClipAncestors = out;
        return out;
    }

    function wakeViewportOverlayViewers(exceptRenderer) {
        if (typeof window === 'undefined' || !window.py2dmolScheduler) return;
        const sched = window.py2dmolScheduler;
        for (const m of voViewers) {
            if (!m || m === exceptRenderer || !m.canvas || !m.canvas.isConnected) continue;
            const s = voSlots.get(m);
            if (s && s.visible) sched.markDirty(m, 'vo-refresh');
        }
    }

    function onViewportOverlayInvalidate(isGeom) {
        if (!viewportOverlayOn) return;
        voDirty = true;
        if (isGeom) voGeomDirty = true;
        voNeedsClear = true;
        if (typeof window !== 'undefined' && window.py2dmolScheduler) {
            const sched = window.py2dmolScheduler;
            let wokeAny = false;
            for (const m of voViewers) {
                if (!m || !m.canvas || !m.canvas.isConnected) continue;
                const s = voSlots.get(m);
                if (!s || s.visible) {
                    sched.markDirty(m, 'vo-scroll');
                    wokeAny = true;
                }
            }
            if (!wokeAny) sched.wake();
        }
    }

    function endViewportOverlayFrame() {
        _h.voTickActive = false;
        _h.liveOwnersCached = -1;
        _h.activeClip = false;
        voTickMeasured = false;
        if (_h.gl) _h.gl.disable(_h.gl.SCISSOR_TEST);
    }

    function beginViewportOverlayFrame() {
        _h.voTickActive = true;
        _h.liveOwnersCached = -1;
        if (!viewportOverlayOn || !directWant || directHolds > 0 || directGroups.size > 0) return;
        if (typeof window !== 'undefined') {
            const sx = window.scrollX || window.pageXOffset || 0;
            const sy = window.scrollY || window.pageYOffset || 0;
            const iw = window.innerWidth || 0;
            const ih = window.innerHeight || 0;
            const dprNow = window.devicePixelRatio || 1;
            if (iw !== voLastIW || ih !== voLastIH || dprNow !== voLastDPR) {
                voDirty = true;
                voGeomDirty = true;
                voNeedsClear = true;
            } else if (sx !== voLastSX || sy !== voLastSY) {
                voDirty = true;
                voNeedsClear = true;
            }
        }
        voDrew.clear();
        voTickMeasured = false;
        if (voDirty) measureViewportOverlay(null);
    }

    function attachViewportOverlayListeners() {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (!voHooksAttached && window.py2dmolScheduler && typeof window.py2dmolScheduler.addHook === 'function') {
            window.py2dmolScheduler.addHook('before', beginViewportOverlayFrame);
            window.py2dmolScheduler.addHook('after', endViewportOverlayFrame);
            voHooksAttached = true;
        }
        if (voListenersAttached) return;
        voListenersAttached = true;
        voScrollCb = (ev) => {
            const t = ev && ev.target;
            const isDocScroll = !t || t === document || t === window
                || t === document.documentElement || t === document.body;
            onViewportOverlayInvalidate(!isDocScroll);
        };
        voResizeCb = () => onViewportOverlayInvalidate(true);
        window.addEventListener('scroll', voScrollCb, { passive: true, capture: true });
        window.addEventListener('resize', voResizeCb, { passive: true });
        if (typeof ResizeObserver === 'function' && !voRO) {
            voRO = new ResizeObserver((entries) => {
                if (!viewportOverlayOn) return;
                let changed = false;
                if (entries && entries.length) {
                    for (let i = 0; i < entries.length; i++) {
                        const e = entries[i];
                        const t = e && e.target;
                        const bb = e && e.borderBoxSize && e.borderBoxSize[0];
                        const cr = e && e.contentRect;
                        if (!t || (!bb && !cr)) { changed = true; break; }
                        const w = Math.round((bb ? bb.inlineSize : cr.width) * 100);
                        const h = Math.round((bb ? bb.blockSize : cr.height) * 100);
                        if (t.__voRoW !== w || t.__voRoH !== h) {
                            t.__voRoW = w;
                            t.__voRoH = h;
                            changed = true;
                        }
                    }
                } else {
                    changed = true;
                }
                if (changed) onViewportOverlayInvalidate(true);
            });
            if (document.documentElement) {
                const de = document.documentElement;
                const dr = de.getBoundingClientRect();
                de.__voRoW = Math.round(dr.width * 100);
                de.__voRoH = Math.round(dr.height * 100);
                voRO.observe(de);
            }
        }
        if (typeof MutationObserver === 'function' && !voMO && document.body) {
            voMO = new MutationObserver((muts) => {
                if (!viewportOverlayOn) return;
                for (const m of muts) {
                    const t = m.target;
                    if (t === _h.appCv || (t && t.__py2dmolVoCanvas)) continue;
                    if (m.type === 'childList'
                        && (!m.addedNodes.length || (m.addedNodes.length === 1 && m.addedNodes[0] === _h.appCv))
                        && (!m.removedNodes.length || (m.removedNodes.length === 1 && m.removedNodes[0] === _h.appCv))) {
                        continue;
                    }
                    if (t && t.nodeType === 1) {
                        const isAttr = (m.type === 'attributes');
                        for (const v of voViewers) {
                            const vc = v && v.canvas;
                            if (!vc) continue;
                            if (t === vc || (t.contains && t.contains(vc))) {
                                vc.__voClipAncestors = null;
                                vc.__voHasPinned = false;
                                if (!isAttr) v.__voPosChecked = false;
                            }
                        }
                    }
                    voDirty = true;
                    voGeomDirty = true;
                    voNeedsClear = true;
                    break;
                }
            });
            voMO.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'hidden'],
            });
        }
    }

    function detachViewportOverlayListeners() {
        if (typeof window !== 'undefined') {
            if (voScrollCb) window.removeEventListener('scroll', voScrollCb, true);
            if (voResizeCb) window.removeEventListener('resize', voResizeCb);
        }
        voScrollCb = null;
        voResizeCb = null;
        voListenersAttached = false;
        if (voRO) { voRO.disconnect(); voRO = null; }
        if (voMO) { voMO.disconnect(); voMO = null; }
    }

    function restoreVoViewerCss(v) {
        if (!v || !v.canvas) return;
        const cv = v.canvas;
        if (v.__voStyled) {
            if (v.__voPaper !== undefined) cv.style.background = v.__voPaper;
            if (v.__voPos !== undefined) cv.style.position = v.__voPos;
            if (v.__voZ !== undefined) cv.style.zIndex = v.__voZ;
        }
        delete v.__voStyled;
        delete v.__voPaper;
        delete v.__voPos;
        delete v.__voZ;
        delete v.__voStaticPos;
        delete v.__voPinned;
        delete cv.__voRoW;
        delete cv.__voRoH;
        delete v.__voPosChecked;
        delete v.__voClearedOnce;
        delete cv.__py2dmolVoCanvas;
        delete cv.__voClipAncestors;
        delete cv.__voHasPinned;
    }

    function leaveViewportOverlay(renderer) {
        _h.liveOwnersCached = -1;
        voKnownViewers.delete(renderer);
        voViewers.delete(renderer);
        voSlots.delete(renderer);
        voDrew.delete(renderer);
        voGeomDirty = true;
        if (voRO && renderer && renderer.canvas) {
            try { voRO.unobserve(renderer.canvas); } catch (_) {}
        }
        restoreVoViewerCss(renderer);
        if (viewportOverlayOn && voViewers.size === 0) {
            releaseViewportOverlay();
        } else if (viewportOverlayShown) {
            voNeedsClear = true;
        }
    }

    function releaseViewportOverlay() {
        detachViewportOverlayListeners();
        _h.activeClip = false;
        if (_h.gl) _h.gl.disable(_h.gl.SCISSOR_TEST);
        if (_h.appCv) {
            _h.appCv.removeAttribute('data-py2dmol-viewport-overlay');
            if ((viewportOverlayShown || !directOwner) && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
        }
        for (const v of voViewers) restoreVoViewerCss(v);
        voViewers.clear();
        voSlots.clear();
        voDrew.clear();
        viewportOverlayOn = false;
        viewportOverlayUntil = 0;
        viewportOverlayShown = false;
        voDirty = true;
        voGeomDirty = true;
        voHasClipOrPinned = false;
        voNeedsClear = true;
        voTickMeasured = false;
        voLastAppCss = '';
        voW = 0; voH = 0; voCssW = 0; voCssH = 0;
        voScratchW = 0; voScratchH = 0;
    }

    function countConnectedVoKnown() {
        let n = 0;
        for (const m of voKnownViewers) {
            if (m && !m._disposed && m.canvas && m.canvas.isConnected) n++;
            else voKnownViewers.delete(m);
        }
        return n;
    }

    function activateViewportOverlay(now, triggerRenderer) {
        viewportOverlayOn = true;
        viewportOverlayUntil = now + DIRECT_SUPPRESS_MS;
        voDirty = true;
        voGeomDirty = true;
        voNeedsClear = true;
        releaseDirect();
        for (const m of voKnownViewers) {
            if (m && m.canvas && m.canvas.isConnected && !m._disposed) voViewers.add(m);
            else voKnownViewers.delete(m);
        }
        if (triggerRenderer && triggerRenderer.canvas && triggerRenderer.canvas.isConnected) {
            voViewers.add(triggerRenderer);
        }
        attachViewportOverlayListeners();
        wakeViewportOverlayViewers(triggerRenderer);
    }

    function canUseViewportOverlay(renderer, ctx, compose) {
        if (!directWant || directHolds > 0 || compose) return false;
        if (!viewportOverlayOn) return false;
        if (!renderer || !renderer.canvas || ctx !== renderer.ctx) return false;
        if (renderer.canvas.isConnected === false || renderer._disposed) return false;
        if (renderer._gpuDirectMode === 'blit' || renderer._gpuDirectMode === 'scratch') return false;
        if (rendererToGroup.has(renderer)) return false;
        return true;
    }

    function measureViewportOverlay(ensureRenderer) {
        if (typeof document === 'undefined' || typeof window === 'undefined' || !_h.appCv) return false;
        if (ensureRenderer) voViewers.add(ensureRenderer);
        const iwNow = window.innerWidth || 0;
        const ihNow = window.innerHeight || 0;
        const dpr = window.devicePixelRatio || 1;
        if (!voGeomDirty && !voHasClipOrPinned && viewportOverlayShown && voSlots.size > 0
            && voW > 0 && voH > 0 && iwNow === voLastIW && ihNow === voLastIH
            && dpr === voLastDPR && (!ensureRenderer || voSlots.has(ensureRenderer))) {
            let allValid = (voViewers.size === voSlots.size);
            if (allValid) {
                for (const [v, s] of voSlots) {
                    const cv = v && v.canvas;
                    if (!v || v._disposed || !cv || !cv.isConnected || !v.__voStyled
                        || cv.width !== s.canvasW || cv.height !== s.canvasH) {
                        allValid = false;
                        break;
                    }
                }
            }
            if (allValid) {
                const sx = window.scrollX || window.pageXOffset || 0;
                const sy = window.scrollY || window.pageYOffset || 0;
                voLastSX = sx;
                voLastSY = sy;
                const totalH = voH + voScratchH;
                let moved = false;
                const newlyVisible = [];
                for (const [v, s] of voSlots) {
                    const left = s.docLeft - sx;
                    const top = s.docTop - sy;
                    const cL = Math.max(0, s.clipDocL - sx);
                    const cT = Math.max(0, s.clipDocT - sy);
                    const cR = Math.min(voCssW, s.clipDocR - sx);
                    const cB = Math.min(voCssH, s.clipDocB - sy);
                    const vx = Math.round(left * voDprX);
                    const topPx = Math.round(top * voDprY);
                    const vy = totalH - (topPx + s.vh);
                    const scX = Math.max(0, Math.round(cL * voDprX));
                    const scX1 = Math.min(voW, Math.round(cR * voDprX));
                    const scY = Math.max(voScratchH, totalH - Math.round(cB * voDprY));
                    const scY1 = Math.min(totalH, totalH - Math.round(cT * voDprY));
                    const scW = Math.max(0, scX1 - scX);
                    const scH = Math.max(0, scY1 - scY);
                    const visible = (scW > 0 && scH > 0 && s.vw <= voW && s.vh <= voH && s.cssW > 0 && s.cssH > 0);
                    if (s.vx !== vx || s.vy !== vy || s.scX !== scX || s.scY !== scY
                        || s.scW !== scW || s.scH !== scH || s.visible !== visible) {
                        if (visible || s.visible) moved = true;
                        if (!s.visible && visible) newlyVisible.push(v);
                        s.vx = vx; s.vy = vy;
                        s.scX = scX; s.scY = scY; s.scW = scW; s.scH = scH;
                        s.visible = visible;
                    }
                }
                if (moved) voNeedsClear = true;
                voDirty = false;
                voTickMeasured = true;
                if (moved && typeof window !== 'undefined' && window.py2dmolScheduler) {
                    wakeViewportOverlayViewers(ensureRenderer);
                } else if (newlyVisible.length && typeof window !== 'undefined' && window.py2dmolScheduler) {
                    for (const v of newlyVisible) {
                        if (v !== ensureRenderer) window.py2dmolScheduler.markDirty(v, 'vo-enter');
                    }
                }
                return true;
            }
        }

        const vwCss = Math.max(1, (document.documentElement && document.documentElement.clientWidth) || iwNow || 1);
        const vhCss = Math.max(1, (document.documentElement && document.documentElement.clientHeight) || ihNow || 1);
        voLastSX = window.scrollX || window.pageXOffset || 0;
        voLastSY = window.scrollY || window.pageYOffset || 0;
        voLastIW = iwNow || vwCss;
        voLastIH = ihNow || vhCss;
        voLastDPR = dpr;

        // Seed all connected GPU viewers before batched reads so cold multi-canvas
        // grids trigger a single read/write pass instead of N serial forced layouts.
        if ((voGeomDirty || voSlots.size === 0 || !ensureRenderer || !voSlots.has(ensureRenderer))
            && typeof window !== 'undefined' && window.py2dmol_viewers) {
            const viewersMap = window.py2dmol_viewers;
            for (const k in viewersMap) {
                const entry = viewersMap[k];
                const r = entry && entry.renderer;
                const cvR = r && r.canvas;
                if (r && r.useGPU === true && !r._disposed && cvR && cvR.isConnected
                    && cvR.width > 0 && cvR.height > 0
                    && !rendererToGroup.has(r)) {
                    voViewers.add(r);
                }
            }
        }

        // 1. Batched read phase: measure all active canvases before any style writes.
        const measured = [];
        let anyClipOrPinned = false;
        const ancStyleCache = new Map();
        const ancRectCache = new Map();
        for (const v of Array.from(voViewers)) {
            const cv = v && v.canvas;
            if (!v || v._disposed || !cv || !cv.isConnected || !(cv.width > 0 && cv.height > 0)) {
                voViewers.delete(v);
                voSlots.delete(v);
                continue;
            }
            const cr = cv.getBoundingClientRect();
            const ancs = clipAncestorsOf(cv, ancStyleCache);
            const ancRects = [];
            for (let i = 0; i < ancs.length; i++) {
                const a = ancs[i];
                let ar = ancRectCache.get(a);
                if (!ar) { ar = a.getBoundingClientRect(); ancRectCache.set(a, ar); }
                ancRects.push(ar);
            }
            if (!v.__voStyled || !v.__voPosChecked) {
                if (!v.__voStyled) {
                    v.__voPaper = cv.style.background;
                    v.__voPos = cv.style.position;
                    v.__voZ = cv.style.zIndex;
                }
                const cpos = getComputedStyle(cv).position;
                if (!v.__voStyled) v.__voStaticPos = (cpos === 'static');
                v.__voPinned = (cpos === 'fixed' || cpos === 'sticky');
                v.__voPosChecked = true;
            }
            if (v.__voPinned || cv.__voHasPinned) anyClipOrPinned = true;
            measured.push({ v, cv, cr, ancRects });
        }

        const scaleMul = _h.softwareGL ? Math.min(1, 1.0 / Math.max(1, dpr)) : 1;
        const effDprX = dpr * scaleMul;
        const effDprY = dpr * scaleMul;
        const nextW = Math.max(1, Math.round(vwCss * effDprX));
        const nextH = Math.max(1, Math.round(vhCss * effDprY));
        const totalW = Math.max(nextW, voScratchW);
        const totalH = nextH + voScratchH;

        let moved = (nextW !== voW || nextH !== voH || _h.appCv.width !== totalW || _h.appCv.height !== totalH);
        const newlyVisible = [];
        for (let i = 0; i < measured.length; i++) {
            const { v, cv, cr, ancRects } = measured[i];
            const cw = cv.width, ch = cv.height;
            const w = Math.max(1, Math.round(cr.width > 0 ? cr.width * effDprX : cw * scaleMul));
            const h = Math.max(1, Math.round(cr.height > 0 ? cr.height * effDprY : ch * scaleMul));
            const left = cr.left, top = cr.top;
            let ancL = cr.left, ancT = cr.top, ancR = cr.right, ancB = cr.bottom;
            for (let k = 0; k < ancRects.length; k++) {
                const ar = ancRects[k];
                if (ar.left > ancL) ancL = ar.left;
                if (ar.top > ancT) ancT = ar.top;
                if (ar.right < ancR) ancR = ar.right;
                if (ar.bottom < ancB) ancB = ar.bottom;
            }
            const cL = Math.max(0, ancL);
            const cT = Math.max(0, ancT);
            const cR = Math.min(vwCss, ancR);
            const cB = Math.min(vhCss, ancB);
            const vx = Math.round(left * effDprX);
            const topPx = Math.round(top * effDprY);
            const vy = totalH - (topPx + h);
            const scX0 = Math.max(0, Math.round(cL * effDprX));
            const scX1 = Math.min(nextW, Math.round(cR * effDprX));
            const scY0 = Math.max(voScratchH, totalH - Math.round(cB * effDprY));
            const scY1 = Math.min(totalH, totalH - Math.round(cT * effDprY));
            const scW = Math.max(0, scX1 - scX0);
            const scH = Math.max(0, scY1 - scY0);
            const visible = (scW > 0 && scH > 0 && w <= nextW && h <= nextH && cr.width > 0 && cr.height > 0);
            const prev = voSlots.get(v);
            if (prev && (prev.vx !== vx || prev.vy !== vy || prev.vw !== w || prev.vh !== h
                || prev.scX !== scX0 || prev.scY !== scY0 || prev.scW !== scW || prev.scH !== scH
                || prev.visible !== visible)) {
                if (visible || prev.visible) moved = true;
                if (!prev.visible && visible) newlyVisible.push(v);
            } else if (!prev && visible) {
                newlyVisible.push(v);
            }
            voSlots.set(v, {
                vx, vy, vw: w, vh: h, canvasW: cw, canvasH: ch,
                scX: scX0, scY: scY0, scW, scH, visible,
                docLeft: left + voLastSX, docTop: top + voLastSY,
                clipDocL: ancL + voLastSX, clipDocT: ancT + voLastSY,
                clipDocR: ancR + voLastSX, clipDocB: ancB + voLastSY,
                cssW: cr.width, cssH: cr.height,
            });
        }

        voW = nextW; voH = nextH; voCssW = vwCss; voCssH = vhCss; voDprX = effDprX; voDprY = effDprY;
        voHasClipOrPinned = anyClipOrPinned;

        // 2. Batched write phase: apply canvas backing resize and CSS cleanly.
        if (_h.appCv.width !== totalW || _h.appCv.height !== totalH) {
            _h.appCv.width = totalW;
            _h.appCv.height = totalH;
            _h.appResizes++;
            moved = true;
        }
        if (_h.appCv.hasAttribute('data-py2dmol-layer')) _h.appCv.removeAttribute('data-py2dmol-layer');
        if (!_h.appCv.hasAttribute('data-py2dmol-viewport-overlay')) {
            _h.appCv.setAttribute('data-py2dmol-viewport-overlay', '');
        }
        const cssTotalW = totalW / effDprX;
        const cssTotalH = totalH / effDprY;
        const clipR = Math.max(0, cssTotalW - voCssW);
        const clipB = Math.max(0, cssTotalH - voCssH);
        const clipCss = (clipR > 0 || clipB > 0)
            ? ('clip-path:inset(0 ' + clipR + 'px ' + clipB + 'px 0);') : '';
        const appCss = 'position:fixed;left:0;top:0;width:' + cssTotalW + 'px;height:'
            + cssTotalH + 'px;' + clipCss + 'pointer-events:none;z-index:1;display:block;';
        if (voLastAppCss !== appCss) {
            _h.appCv.style.cssText = appCss;
            voLastAppCss = appCss;
        }
        if (document.body && _h.appCv.parentNode !== document.body) {
            document.body.appendChild(_h.appCv);
            moved = true;
        }
        viewportOverlayShown = true;

        for (let i = 0; i < measured.length; i++) {
            const { v, cv, cr } = measured[i];
            if (!v.__voStyled) {
                cv.__py2dmolVoCanvas = true;
                if (v.__voStaticPos) cv.style.position = 'relative';
                if (cv.style.background !== 'transparent') cv.style.background = 'transparent';
                if (cv.style.zIndex !== '2') cv.style.zIndex = '2';
                v.__voStyled = true;
                if (voRO) {
                    cv.__voRoW = Math.round(cr.width * 100);
                    cv.__voRoH = Math.round(cr.height * 100);
                    voRO.observe(cv);
                }
            }
        }

        if (moved) voNeedsClear = true;
        voDirty = false;
        voGeomDirty = (measured.length === 0);
        voTickMeasured = true;
        if (moved && typeof window !== 'undefined' && window.py2dmolScheduler) {
            wakeViewportOverlayViewers(ensureRenderer);
        } else if (newlyVisible.length && typeof window !== 'undefined' && window.py2dmolScheduler) {
            for (const v of newlyVisible) {
                if (v !== ensureRenderer) window.py2dmolScheduler.markDirty(v, 'vo-enter');
            }
        }
        return true;
    }

    function prepareViewportOverlayTarget(renderer, ctx, w, h) {
        attachViewportOverlayListeners();
        voViewers.add(renderer);
        let slot = voSlots.get(renderer);
        if (voDirty || !slot || slot.canvasW !== w || slot.canvasH !== h) {
            if (!voTickMeasured || !slot || slot.canvasW !== w || slot.canvasH !== h) {
                measureViewportOverlay(renderer);
                slot = voSlots.get(renderer);
            }
        }
        if (!slot || slot.vw > voW || slot.vh > voH) return null;
        _h.activeVX = slot.vx;
        _h.activeVY = slot.vy;
        _h.activeW = slot.vw;
        _h.activeH = slot.vh;
        _h.activeClip = true;
        _h.activeScX = slot.scX;
        _h.activeScY = slot.scY;
        _h.activeScW = slot.scW;
        _h.activeScH = slot.scH;
        return {
            mode: 'viewport-overlay',
            visible: slot.visible,
            needsClearVO: voNeedsClear,
            grew: false,
            needsClearGroup: false,
        };
    }

    function prepareRenderTarget(renderer, ctx, w, h, compose) {
        const isOffscreenExport = !!(renderer && ctx && ctx !== renderer.ctx);
        const recordExportRestore = (prevW, prevH, extra) => {
            if (!isOffscreenExport || !(prevW > 0 && prevH > 0) || !_h.appCv) return null;
            if (_h.appCv.width === prevW && _h.appCv.height === prevH) return null;
            const rec = Object.assign({ restoreW: prevW, restoreH: prevH }, extra || null);
            if (compose && compose.blit === false) {
                if (!_h.pendingExportRestore) _h.pendingExportRestore = rec;
                return null;
            }
            return rec;
        };
        const grp = canUseDirectGroup(renderer, ctx, compose);
        if (grp) {
            if (directOwner) releaseDirect();
            if (viewportOverlayOn) releaseViewportOverlay();
            let switchedGroup = false;
            if (activeDirectGroup && activeDirectGroup !== grp) {
                freezeGroupFrames(activeDirectGroup);
                grp.needsClear = true;
                grp.geomDirty = true;
                switchedGroup = true;
            }
            activeDirectGroup = grp;
            let slot = grp.slots.get(renderer);
            if (grp.geomDirty || !slot || slot.vw !== w || slot.vh !== h) {
                measureDirectGroup(grp);
                slot = grp.slots.get(renderer);
            }
            if (slot && grp.gwPx > 0 && grp.ghPx > 0) {
                const reqW = Math.max(grp.gwPx, slot.rx + w, w);
                const reqH = Math.max(grp.ghPx, slot.topPx + h) + (grp.scratchH || 0);
                const grew = growCanvasBucket(_h.appCv, reqW, reqH);
                _h.activeVX = slot.rx;
                _h.activeVY = Math.max(0, _h.appCv.height - (slot.topPx + h));
                _h.activeW = w;
                _h.activeH = h;
                _h.activeClip = false;
                return {
                    mode: 'group',
                    group: grp,
                    grew,
                    switchedGroup,
                    needsClearGroup: grew || grp.needsClear || switchedGroup,
                };
            }
        }
        if (activeDirectGroup && directGroupShown) {
            const grpActive = activeDirectGroup;
            const prevW = _h.appCv ? _h.appCv.width : 0;
            const prevH = _h.appCv ? _h.appCv.height : 0;
            const prevScratchH = grpActive.scratchH || 0;
            const reqW = Math.max(grpActive.gwPx || 0, w);
            grpActive.scratchH = Math.max(prevScratchH, h);
            const reqH = (grpActive.ghPx || 0) + h;
            const grew = growCanvasBucket(_h.appCv, reqW, reqH);
            const exp = recordExportRestore(prevW, prevH, {
                restoreGroup: grpActive,
                restoreScratchH: prevScratchH,
            });
            _h.activeVX = 0;
            _h.activeVY = 0;
            _h.activeW = w;
            _h.activeH = h;
            _h.activeClip = false;
            return Object.assign({ mode: 'scratch', group: grpActive, grew, needsClearGroup: grew }, exp);
        }
        trackRenderOwner(renderer);
        if (!compose && renderer && renderer.canvas && ctx === renderer.ctx
            && renderer._gpuDirectMode !== 'blit' && renderer._gpuDirectMode !== 'scratch') {
            voKnownViewers.add(renderer);
            if (!viewportOverlayOn && typeof window !== 'undefined' && window.py2dmol_viewers) {
                const vs = window.py2dmol_viewers;
                for (const id in vs) {
                    const vr = vs[id] && vs[id].renderer;
                    if (vr && !vr._disposed && vr.canvas && vr.canvas.isConnected
                        && vr.canvas.width > 0 && vr._gpuDirectMode !== 'blit'
                        && vr._gpuDirectMode !== 'scratch') {
                        voKnownViewers.add(vr);
                    }
                }
            }
            if (!viewportOverlayOn && countConnectedVoKnown() >= DIRECT_HANDOFF_LIMIT) {
                keepOwnerFrame(renderer);
                if (!viewportOverlayOn) activateViewportOverlay(performance.now(), renderer);
            }
        }
        if (!viewportOverlayOn) keepOwnerFrame(renderer);   // before the canvas is resized or drawn: it may be another viewer's layer
        if (canUseViewportOverlay(renderer, ctx, compose)) {
            const voTarget = prepareViewportOverlayTarget(renderer, ctx, w, h);
            if (voTarget) return voTarget;
        }
        _h.activeClip = false;
        const willSingle = canPresent(renderer, ctx, compose);
        _h.activeVX = 0; _h.activeVY = 0; _h.activeW = w; _h.activeH = h;
        if (willSingle) {
            if (_h.appCv.width !== w || _h.appCv.height !== h) {
                _h.appCv.width = w; _h.appCv.height = h;
                _h.appResizes++;
                _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
            }
        } else if (viewportOverlayShown) {
            const prevW = _h.appCv ? _h.appCv.width : 0;
            const prevH = _h.appCv ? _h.appCv.height : 0;
            const prevSW = voScratchW;
            const prevSH = voScratchH;
            if (!isOffscreenExport && w <= 2048 && h <= 2048) {
                // Reserve a clipped offscreen scratch strip below voH so scratch/blit viewers never clobber visible grid pixels.
                const nextSW = Math.max(w, voScratchW);
                const nextSH = Math.max(h, voScratchH);
                const needW = Math.max(voW, nextSW);
                const needH = voH + nextSH;
                const resized = (_h.appCv.width !== needW || _h.appCv.height !== needH
                    || nextSW !== voScratchW || nextSH !== voScratchH);
                voScratchW = nextSW;
                voScratchH = nextSH;
                if (resized) {
                    if (_h.appCv.width !== needW) _h.appCv.width = needW;
                    if (_h.appCv.height !== needH) _h.appCv.height = needH;
                    _h.appResizes++;
                    _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
                    const dprX = voDprX || 1;
                    const dprY = voDprY || 1;
                    const cssW = needW / dprX;
                    const cssH = needH / dprY;
                    const cR = Math.max(0, cssW - voCssW);
                    const cB = Math.max(0, cssH - voCssH);
                    const appCss = 'position:fixed;left:0;top:0;width:' + cssW + 'px;height:' + cssH
                        + 'px;clip-path:inset(0 ' + cR + 'px ' + cB + 'px 0);pointer-events:none;z-index:1;display:block;';
                    if (voLastAppCss !== appCss) {
                        _h.appCv.style.cssText = appCss;
                        voLastAppCss = appCss;
                    }
                    voDirty = true;
                    voGeomDirty = true;
                    voNeedsClear = true;
                    wakeViewportOverlayViewers(renderer);
                }
                return { mode: 'scratch', grew: resized, needsClearGroup: false };
            }
            // Offscreen exports and oversized frames use transient blit backing without retaining huge voScratch backing.
            growCanvasBucket(_h.appCv, Math.max(w, voW), Math.max(h, voH));
            const exp = recordExportRestore(prevW, prevH, {
                restoreVoScratchW: prevSW,
                restoreVoScratchH: prevSH,
            });
            if (!exp) wakeViewportOverlayViewers(renderer);
            return Object.assign({ mode: 'blit', grew: false, needsClearGroup: false }, exp);
        } else {
            const prevW = _h.appCv ? _h.appCv.width : 0;
            const prevH = _h.appCv ? _h.appCv.height : 0;
            growCanvasBucket(_h.appCv, w, h);
            const exp = recordExportRestore(prevW, prevH, null);
            return Object.assign({ mode: 'blit', grew: false, needsClearGroup: false }, exp);
        }
        return { mode: willSingle ? 'single' : 'blit', grew: false, needsClearGroup: false };
    }

    function syncDirectGroupSurface(renderer, info) {
        if (!info) return;
        if (info.mode === 'viewport-overlay') {
            if ((info.needsClearVO || voNeedsClear) && _h.gl && _h.appCv) {
                voNeedsClear = false;
                _h.gl.disable(_h.gl.SCISSOR_TEST);
                _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
                _h.gl.viewport(0, 0, _h.appCv.width, _h.appCv.height);
                _h.gl.clearColor(0, 0, 0, 0);
                _h.gl.clear(_h.gl.COLOR_BUFFER_BIT);
            }
            return;
        }
        const g = info.group || activeDirectGroup;
        if (!g || (info.mode !== 'group' && info.mode !== 'scratch')) return;
        if (info.needsClearGroup && g.gwPx > 0 && g.ghPx > 0 && _h.gl) {
            g.needsClear = false;
            const cw = Math.min(_h.appCv.width, g.gwPx);
            const ch = Math.min(_h.appCv.height, g.ghPx);
            const y0 = Math.max(0, _h.appCv.height - ch);
            _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
            setActiveViewport(0, y0, cw, ch);
            _h.gl.clearColor(0, 0, 0, 0);
            _h.gl.clear(_h.gl.COLOR_BUFFER_BIT);
            if (info.grew || info.switchedGroup) wakeGroupMembers(g, info.mode === 'group' ? renderer : null);
        }
        if (info.mode === 'group' || (info.mode === 'scratch' && info.grew)) {
            syncDirectGroupCss(g);
        }
    }

    function presentViewportOverlay(renderer, ctx, info) {
        if (renderer && renderer.canvas && renderer.canvas.style.background !== 'transparent') {
            renderer.canvas.style.background = 'transparent';
        }
        const clearIfDirty = () => {
            if (!renderer.__voClearedOnce || renderer._overlay2dDirty) {
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
                ctx.restore();
                renderer.__voClearedOnce = true;
                renderer._overlay2dDirty = false;
            }
        };
        if (!info || !info.visible) {
            voSkippedOffscreen++;
            clearIfDirty();
            return;
        }
        voDrew.add(renderer);
        viewportOverlayPresents++;
        clearIfDirty();
    }

    function presentDirectGroup(renderer, ctx, group) {
        const g = group || activeDirectGroup;
        if (!g || !g.layerWrap || !_h.appCv) return;
        const cv = renderer.canvas;
        if (!renderer.__groupCanvasReady || renderer.__groupCanvasEl !== cv) {
            if (renderer.__groupPaper === undefined) renderer.__groupPaper = cv.style.background;
            if (getComputedStyle(cv).position === 'static') cv.style.position = 'relative';
            renderer.__groupCanvasReady = true;
            renderer.__groupCanvasEl = cv;
        }
        if (cv.style.background !== 'transparent') {
            if (cv.style.background) renderer.__groupPaper = cv.style.background;
            cv.style.background = 'transparent';
        }
        if (g.layerWrap.style.display !== 'block') g.layerWrap.style.display = 'block';
        syncDirectGroupCss(g);
        activeDirectGroup = g;
        directGroupShown = true;
        directGroupDrew.add(renderer);
        if (!renderer.__groupClearedOnce || renderer._overlay2dDirty) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
            ctx.restore();
            renderer.__groupClearedOnce = true;
            renderer._overlay2dDirty = false;
        }
    }

    function finishRenderTarget(renderer, ctx, compose, info) {
        _h.activeClip = false;
        if (_h.gl) _h.gl.disable(_h.gl.SCISSOR_TEST);
        if (renderer) renderer._glColdRendered = true;
        const m = info ? info.mode : 'blit';
        if (m === 'viewport-overlay') {
            presentViewportOverlay(renderer, ctx, info);
        } else if (m === 'group') {
            presentDirectGroup(renderer, ctx, info && info.group);
            _h.groupPresents++;
            noteGroupFramePresented();
        } else if (m === 'single' && canPresent(renderer, ctx, compose)) {
            presentApp(renderer, ctx);
            _h.singlePresents++;
        } else if (!compose || compose.blit !== false) {
            blitApp(ctx, _h.activeVX, _h.activeVY, _h.activeW, _h.activeH);
            if (renderer && renderer.ctx === ctx) renderer._overlay2dDirty = true;
            if (viewportOverlayShown && m !== 'scratch') { voNeedsClear = true; voDirty = true; voGeomDirty = true; }
            if (m === 'scratch') _h.scratchBlits++;
            else _h.plainBlits++;
        }
        if (!compose || compose.blit !== false) {
            const expRestore = (info && info.restoreW > 0 && info.restoreH > 0)
                ? info
                : ((_h.pendingExportRestore && _h.pendingExportRestore.restoreW > 0 && _h.pendingExportRestore.restoreH > 0)
                    ? _h.pendingExportRestore : null);
            if (expRestore && _h.appCv) {
                if (expRestore.restoreGroup) {
                    expRestore.restoreGroup.scratchH = expRestore.restoreScratchH || 0;
                }
                if (expRestore.restoreVoScratchW !== undefined) {
                    voScratchW = expRestore.restoreVoScratchW;
                    voScratchH = expRestore.restoreVoScratchH;
                }
                if (_h.appCv.width !== expRestore.restoreW || _h.appCv.height !== expRestore.restoreH) {
                    _h.appCv.width = expRestore.restoreW;
                    _h.appCv.height = expRestore.restoreH;
                    _h.appResizes++;
                    _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
                }
                if (activeDirectGroup && directGroupShown) {
                    activeDirectGroup.needsClear = true;
                    activeDirectGroup.geomDirty = true;
                    syncDirectGroupCss(activeDirectGroup);
                    wakeGroupMembers(activeDirectGroup, null);
                } else if (viewportOverlayShown) {
                    voNeedsClear = true;
                    voDirty = true;
                    voGeomDirty = true;
                    wakeViewportOverlayViewers(renderer);
                }
                _h.pendingExportRestore = null;
            }
        }
    }

    function setDirectPresent(on) {
        directWant = !!on;
        if (!directWant) { releaseDirect(); releaseDirectGroup(); releaseViewportOverlay(); }
        else { directSuppressUntil = 0; ownerHandoffTimes = []; }
    }
    function releaseDirect() {
        detachDirectObservers();
        if (_h.appCv && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
        if (directOwner && directOwner.canvas && directOwner.__directPaper !== undefined) {
            directOwner.canvas.style.background = directOwner.__directPaper;
            delete directOwner.__directPaper;
            const parent = directOwner.canvas.parentNode;
            if (parent && parent.__directIsolation !== undefined) { parent.style.isolation = parent.__directIsolation; delete parent.__directIsolation; }
        }
        directOwner = null; directShown = false; directGeom = ''; directRadius = '';
    }
    function noteDirectHandoff(triggerRenderer) {
        const now = performance.now();
        ownerHandoffTimes = ownerHandoffTimes.filter((t) => (now - t) < DIRECT_HANDOFF_WINDOW_MS);
        ownerHandoffTimes.push(now);
        // Multiple alternating viewers trigger DOM layout/layerize thrash in single-layer mode;
        // promote seamlessly to the viewport-fixed shared WebGL2 overlay instead of falling back to blits.
        if (ownerHandoffTimes.length >= DIRECT_HANDOFF_LIMIT) {
            activateViewportOverlay(now, triggerRenderer);
            return true;
        }
        return false;
    }
    function trackRenderOwner(renderer) {
        const now = performance.now();
        if (viewportOverlayOn && lastRenderOwner && lastRenderOwner !== renderer && now < viewportOverlayUntil) {
            viewportOverlayUntil = now + DIRECT_SUPPRESS_MS;
        } else if (directSuppressUntil > 0 && lastRenderOwner && lastRenderOwner !== renderer && now < directSuppressUntil) {
            directSuppressUntil = now + DIRECT_SUPPRESS_MS;
        }
        lastRenderOwner = renderer;
    }
    function canPresent(renderer, ctx, compose) {
        if (viewportOverlayOn) return false;
        if (directSuppressUntil > 0 && performance.now() < directSuppressUntil) return false;
        if (renderer && (renderer._gpuDirectMode === 'blit' || renderer._gpuDirectMode === 'scratch')) return false;
        // an owner whose canvas has left the page (show() built a new viewer in
        // the same container, say) gives the layer up to the next one that asks
        if (directOwner && directOwner !== renderer && !(directOwner.canvas && directOwner.canvas.isConnected)) releaseDirect();
        return directWant && directHolds === 0 && !compose && !!renderer && !!renderer.canvas && ctx === renderer.ctx
            && renderer.canvas.isConnected !== false
            && (!directOwner || directOwner === renderer);
    }
    function presentApp(renderer, ctx) {
        if (activeDirectGroup && directGroupShown) freezeGroupFrames(activeDirectGroup);
        if (viewportOverlayOn) releaseViewportOverlay();
        const cv = renderer.canvas;
        if (directOwner !== renderer) {
            directOwner = renderer;
            renderer.__directPaper = cv.style.background;
            if (getComputedStyle(cv).position === 'static') cv.style.position = 'relative';
            // THE LAYER GOES AFTER THE CANVAS, at z-index -1, so a host or a probe
            // that takes the first canvas in the container still gets the app's.
            // Under the parent's own stacking context (isolation: isolate, which
            // changes no layout), so -1 sits above the parent's background rather
            // than behind it.
            // ...and marked, for a host or a probe that counts canvases
            _h.appCv.setAttribute('data-py2dmol-layer', '');
            const parent = cv.parentNode;
            if (parent && parent.style && parent.__directIsolation === undefined) {
                parent.__directIsolation = parent.style.isolation;
                parent.style.isolation = 'isolate';
            }
        }
        // the app's canvas goes clear, so the layer shows through; parts/ui.js
        // paints the paper onto it on a background change, so this is per frame
        if (cv.style.background !== 'transparent') cv.style.background = 'transparent';
        placeLayer(cv, !directShown);
        directShown = true;
        attachDirectObservers(cv);
        if (_h.appCv.parentNode !== cv.parentNode || cv.nextSibling !== _h.appCv) cv.parentNode.insertBefore(_h.appCv, cv.nextSibling);
        // the paper the 2D pass painted comes off, and the overlays go on over the layer
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();
        if (renderer) renderer._overlay2dDirty = false;
        directDrew = true;
    }
    // WHERE THE LAYER GOES: over the canvas's CONTENT box (inside its border, which
    // the canvas keeps drawing over the layer), with its corners, since the embed
    // rounds them. PLACED BEFORE IT IS INSERTED - in the flow for even a moment it
    // is a block as tall as itself, the canvas moves down by that, and the offsets
    // read after are where the canvas was pushed to. Written only when the place
    // moved, or when `force` says the layer is coming back from hidden.
    function placeLayer(cv, force) {
        const left = cv.offsetLeft + cv.clientLeft, top = cv.offsetTop + cv.clientTop;
        const geom = left + ',' + top + ',' + cv.clientWidth + ',' + cv.clientHeight;
        if (geom === directGeom && !force) return false;
        if (geom !== directGeom) {
            directGeom = geom;
            directRadius = getComputedStyle(cv).borderRadius || '0';
        }
        _h.appCv.style.cssText = 'position:absolute;left:' + left + 'px;top:' + top + 'px;width:'
            + cv.clientWidth + 'px;height:' + cv.clientHeight + 'px;pointer-events:none;z-index:-1;border-radius:'
            + (directRadius || '0') + ';';
        return true;
    }
    // 🔴 THE PAGE MOVES WITHOUT THE VIEWER DRAWING. The layer is absolutely placed
    // at offsets measured when the owner last presented, so anything that moved
    // the canvas since - a block inserted above it in its own parent, a font or an
    // image loading above it, a notebook output growing - left the picture where
    // the canvas used to be while the canvas and its overlays moved on: measured
    // 70px off on the website with a block inserted inside #canvasContainer, and a
    // whole embed's picture outside its box. Asked every frame from the renderer's
    // own animation loop (core/mol.js animate), which already runs every frame, so
    // this adds no wakeups: when nothing moved it is four property reads on a
    // layout that is already clean.
    function syncDirect(renderer) {
        if (!directShown || !_h.appCv || directOwner !== renderer || !_h.appCv.parentNode) return false;
        // 🔴 NOT AFTER A FRAME THAT DREW, ONCE. presentApp has just placed the layer for
        // that frame, and placing it reads offsetLeft, clientWidth and getComputedStyle - a
        // layout the page may owe, measured at 0.49 ms a frame of self time on a fight in
        // protein_fighter, which draws on every frame. This exists for the frames where
        // nothing drew and the page moved underneath, so the flag is CONSUMED rather than
        // tested: the frame after a draw skips, and a page that then stops drawing is
        // followed from the next frame on. Left as a plain test it skipped for good, since
        // nothing clears the flag until the next draw - tests/gpu_direct.py's inserted
        // block, which moves the canvas with no render, stayed 37 px behind.
        if (directDrew) { directDrew = false; return false; }
        const cv = renderer.canvas;
        if (!cv || !cv.isConnected) return false;
        return placeLayer(cv, false);
    }
    // HELD OFF WHILE SOMETHING READS THE APP'S CANVAS. A recording samples that
    // canvas (captureStream, or a GIF's drawImage of it), and with the layer on it
    // would get the overlays alone. A hold counts; while any stands the frame is
    // blitted as it always was and the layer is hidden; the release puts it back.
    let directHolds = 0;
    function holdDirect() {
        directHolds += 1;
        for (const g of directGroups.values()) {
            if (g.layerWrap) g.layerWrap.style.display = 'none';
        }
        directGroupShown = false;
        if (viewportOverlayShown && _h.appCv) {
            _h.appCv.style.display = 'none';
            voLastAppCss = '';
            viewportOverlayShown = false;
            voNeedsClear = true;
        }
        let released = false;
        return () => {
            if (!released) {
                released = true;
                directHolds = Math.max(0, directHolds - 1);
                if (directHolds === 0 && directGroups.size > 0) {
                    for (const g of directGroups.values()) {
                        g.needsClear = true;
                        wakeGroupMembers(g, null);
                    }
                }
                if (directHolds === 0 && viewportOverlayOn) {
                    voDirty = true;
                    voGeomDirty = true;
                    voNeedsClear = true;
                    wakeViewportOverlayViewers(null);
                }
            }
        };
    }
    function hideDirect() {
        detachDirectObservers();
        if (directShown && _h.appCv) { _h.appCv.style.display = 'none'; directShown = false; }
    }
    function keepOwnerFrame(renderer) {
        if (activeDirectGroup && directGroupShown) return;
        if (!directShown || !_h.appCv || !directOwner || directOwner === renderer) return;
        const ctx = directOwner.ctx;
        if (ctx && ctx.drawImage) {
            if (_h.gl && typeof _h.gl.flush === 'function') _h.gl.flush();
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
            ctx.drawImage(_h.appCv, 0, 0, ctx.canvas.width, ctx.canvas.height);
            ctx.restore();
            directOwner._overlay2dDirty = true;
        }
        hideDirect();
        noteDirectHandoff(renderer);
    }
    function screenFrame(renderer, phase) {
        if (phase === 'begin') {
            directDrew = false;
            directGroupDrew.delete(renderer);
            voDrew.delete(renderer);
            return;
        }
        if (directOwner === renderer && !directDrew) hideDirect();
        const grp = rendererToGroup.get(renderer);
        if (grp && activeDirectGroup === grp && !directGroupDrew.has(renderer)) {
            const slot = grp.slots.get(renderer);
            if (slot && _h.gl && _h.appCv) {
                _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
                setActiveViewport(slot.rx, Math.max(0, _h.appCv.height - (slot.topPx + slot.vh)), slot.vw, slot.vh);
                _h.gl.clearColor(0, 0, 0, 0);
                _h.gl.clear(_h.gl.COLOR_BUFFER_BIT);
            }
        }
        if (viewportOverlayOn && voViewers.has(renderer) && !voDrew.has(renderer)) {
            const slot = voSlots.get(renderer);
            if (slot && slot.visible) {
                if (_h.gl && _h.appCv) {
                    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
                    _h.gl.enable(_h.gl.SCISSOR_TEST);
                    _h.gl.scissor(slot.scX, slot.scY, slot.scW, slot.scH);
                    _h.gl.clearColor(0, 0, 0, 0);
                    _h.gl.clear(_h.gl.COLOR_BUFFER_BIT);
                    _h.gl.disable(_h.gl.SCISSOR_TEST);
                }
                restoreVoViewerCss(renderer);
            }
        }
    }
    function directPresent() {
        return { on: directWant, shown: directShown || directGroupShown || viewportOverlayShown,
            owner: !!(directOwner || directGroups.size > 0 || viewportOverlayOn),
            groupShown: directGroupShown, viewportOverlayShown,
            inPage: !!(_h.appCv && _h.appCv.parentNode), holds: directHolds };
    }

    /* THE OFFSCREEN CANVAS ONTO THE ONE THE APP OWNS, under whatever transform it
     * is holding - which is why this saves and restores it. Exported as well,
     * because a composed frame's last painter may be the one that declined, and
     * the pixels the first one drew still have to reach the page.
     */
    function blitApp(ctx, sx, sy, sw, sh) {
        if (!_h.appCv || !ctx || !ctx.drawImage) return false;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const dw = sw || ctx.canvas.width;
        const dh = sh || ctx.canvas.height;
        const ox = sx || 0;
        const oy = Math.max(0, _h.appCv.height - ((sy || 0) + dh));
        const cw = Math.min(dw, Math.max(0, _h.appCv.width - ox));
        const ch = Math.min(dh, Math.max(0, _h.appCv.height - oy));
        if (cw > 0 && ch > 0) {
            if (_h.gl && typeof _h.gl.flush === 'function') _h.gl.flush();
            ctx.drawImage(_h.appCv, ox, oy, cw, ch, 0, 0, dw, dh);
        }
        ctx.restore();
        return true;
    }

    return {
        getDirectWant: () => directWant,
        setDirectWant: (v) => { directWant = v; },
        getDirectOwner: () => directOwner,
        setDirectOwner: (v) => { directOwner = v; },
        getDirectShown: () => directShown,
        setDirectShown: (v) => { directShown = v; },
        setDirectGeom: (v) => { directGeom = v; },
        setDirectRadius: (v) => { directRadius = v; },
        getDirectHolds: () => directHolds,
        setDirectHolds: (v) => { directHolds = v; },
        getLastRenderOwner: () => lastRenderOwner,
        setLastRenderOwner: (v) => { lastRenderOwner = v; },
        setOwnerHandoffTimes: (v) => { ownerHandoffTimes = v; },
        setDirectSuppressUntil: (v) => { directSuppressUntil = v; },
        getDirectGroups: () => directGroups,
        getDirectGroupShown: () => directGroupShown,
        setDirectGroupShown: (v) => { directGroupShown = v; },
        getDirectGroupDrew: () => directGroupDrew,
        getActiveDirectGroup: () => activeDirectGroup,
        setActiveDirectGroup: (v) => { activeDirectGroup = v; },
        getViewportOverlayOn: () => viewportOverlayOn,
        getViewportOverlayShown: () => viewportOverlayShown,
        getViewportOverlayPresents: () => viewportOverlayPresents,
        getVoSkippedOffscreen: () => voSkippedOffscreen,
        getVoViewers: () => voViewers,
        getVoKnownViewers: () => voKnownViewers,
        scheduleDirectSync,
        detachDirectObservers,
        attachDirectObservers,
        releaseDirectGroup,
        setDirectGroup,
        joinDirectGroup,
        leaveDirectGroup,
        canUseDirectGroup,
        measureDirectGroup,
        syncDirectGroupCss,
        releaseViewportOverlay,
        leaveViewportOverlay,
        activateViewportOverlay,
        canUseViewportOverlay,
        measureViewportOverlay,
        prepareViewportOverlayTarget,
        prepareRenderTarget,
        syncDirectGroupSurface,
        presentViewportOverlay,
        presentDirectGroup,
        finishRenderTarget,
        setDirectPresent,
        releaseDirect,
        noteDirectHandoff,
        trackRenderOwner,
        canPresent,
        presentApp,
        placeLayer,
        syncDirect,
        holdDirect,
        hideDirect,
        keepOwnerFrame,
        screenFrame,
        directPresent,
        blitApp,
    };
};
}());
