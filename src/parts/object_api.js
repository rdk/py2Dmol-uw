// ============================================================================
// src/parts/object_api.js
// -----------------------
// AI Context: OBJECT LIFECYCLE & HOST API (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'object_api',
    proto: {
        // Clear all objects
        /** Return true if a named object is currently loaded on the viewer. */
        hasObject(name) {
            return !!(typeof name === 'string' && name.length > 0
                && this.objectsData && Object.prototype.hasOwnProperty.call(this.objectsData, name));
        },

        /** Return loaded object names in insertion order. */
        getObjectNames() {
            return this.objectsData ? Object.keys(this.objectsData) : [];
        },

        /** Return the active object name, or null when no object is active. */
        getActiveObjectName() {
            return this.currentObjectName || null;
        },

        /** Switch the active object cleanly and load its active frame. */
        setActiveObject(name, opts) {
            if (this._disposed || !this.hasObject(name)) return false;
            if (this.currentObjectName === name) {
                if (this.objectSelect && this.objectSelect.value !== name) {
                    this.objectSelect.value = name;
                }
                if (opts && Number.isFinite(opts.frame)) {
                    const frames = (this.objectsData[name] && this.objectsData[name].frames) || [];
                    const at = Math.max(0, Math.min(frames.length - 1, opts.frame));
                    this.setFrame(frames.length ? at : -1, !!(opts && opts.skipRender));
                    if (typeof this.updateUIControls === 'function') this.updateUIControls();
                }
                return true;
            }
            const skipRender = !!(opts && opts.skipRender);
            this.stopAnimation();
            if (typeof this._switchToObject === 'function') {
                this._switchToObject(name, { skipRender });
            } else {
                this.currentObjectName = name;
            }
            if (this.objectSelect) {
                this.objectSelect.value = name;
            }
            const frames = (this.objectsData[name] && this.objectsData[name].frames) || [];
            const at = (opts && Number.isFinite(opts.frame))
                ? Math.max(0, Math.min(frames.length - 1, opts.frame))
                : (frames.length ? Math.min(Math.max(0, this.currentFrame), frames.length - 1) : -1);
            this.setFrame(frames.length ? at : -1, skipRender);
            if (typeof this.updateUIControls === 'function') this.updateUIControls();
            return true;
        },

        /** Return the number of loaded frames for an object (defaults to the active object). */
        getObjectFrameCount(name) {
            const target = (name === undefined || name === null) ? this.currentObjectName : name;
            const obj = this.hasObject(target) ? this.objectsData[target] : null;
            return (obj && Array.isArray(obj.frames)) ? obj.frames.length : 0;
        },

        /**
         * Return a direct reference to an object's stored frame without cloning.
         * Defaults to the active object and frame 0; returns null when absent.
         */
        getObjectFrame(name, index = 0) {
            const target = (name === undefined || name === null) ? this.currentObjectName : name;
            const obj = this.hasObject(target) ? this.objectsData[target] : null;
            if (!obj || !Array.isArray(obj.frames)) return null;
            const idx = (index === undefined || index === null) ? 0 : (index | 0);
            return (idx >= 0 && idx < obj.frames.length) ? obj.frames[idx] : null;
        },

        /** Return an object's positive bounding half-span (`maxExtent` in Angstroms), or null. */
        getObjectExtent(name) {
            const target = (name === undefined || name === null) ? this.currentObjectName : name;
            const obj = this.hasObject(target) ? this.objectsData[target] : null;
            const r = obj ? obj.maxExtent : undefined;
            return (typeof r === 'number' && Number.isFinite(r) && r > 0) ? r : null;
        },

        /** Return a direct reference to an object's 3-element center array, or null. */
        getObjectCenter(name) {
            const target = (name === undefined || name === null) ? this.currentObjectName : name;
            const obj = this.hasObject(target) ? this.objectsData[target] : null;
            return (obj && Array.isArray(obj.center) && obj.center.length === 3) ? obj.center : null;
        },

        _readObjectCentroid(object) {
            if (object && object.totalPositions > 0) {
                const s = object.globalCenterSum;
                const inv = 1 / object.totalPositions;
                const gx = s.x * inv, gy = s.y * inv, gz = s.z * inv;
                const xf = (!this.multiState || !this.multiState.enabled) ? object.alignTransform : null;
                const xt = xf && xf.t ? xf.t : null;
                const xu = xf && xf.u ? xf.u : null;
                return (xt && xu)
                    ? {
                        x: xt[0] + xu[0] * gx + xu[1] * gy + xu[2] * gz,
                        y: xt[1] + xu[3] * gx + xu[4] * gy + xu[5] * gz,
                        z: xt[2] + xu[6] * gx + xu[7] * gy + xu[8] * gz,
                    }
                    : { x: gx, y: gy, z: gz };
            }
            return { x: 0, y: 0, z: 0 };
        },

        /** Return a copy of the resolved 3D view/object center `{x, y, z}` without mutating viewer state. */
        getViewCenter(name) {
            if (name !== undefined && name !== null) {
                if (!this.hasObject(name)) return null;
                return this._readObjectCentroid(this.objectsData[name]);
            }
            const c = this.viewerState && this.viewerState.center;
            if (c) return { x: c.x, y: c.y, z: c.z };
            const active = this.hasObject(this.currentObjectName) ? this.objectsData[this.currentObjectName] : null;
            return this._readObjectCentroid(active);
        },

        /** Return current framing scale, center, and view-span metrics for host overlays and camera tools. */
        getViewMetrics() {
            const vs = this.viewerState;
            const c = (vs && vs.center) || this._viewCenter || null;
            const dw = this.displayWidth || this.width || 0;
            const dh = this.displayHeight || this.height || 0;
            return {
                scale: (typeof this._viewScale === 'number' && Number.isFinite(this._viewScale)) ? this._viewScale : null,
                center: c ? { x: c.x, y: c.y, z: c.z } : null,
                wholeSceneSpan: Boolean(vs && vs._wholeSceneSpan),
                baseHalf: (vs && vs._baseHalf) ? { x: vs._baseHalf.x, y: vs._baseHalf.y } : null,
                viewportScale: (dw > 0 && dh > 0 && typeof this._viewportScale === 'function')
                    ? this._viewportScale(dw, dh) : null,
            };
        },

        /** Update framing view-span flags (`wholeSceneSpan`, `baseHalf`, optional `center`/`extent`/`extentAspect`). */
        setViewSpanState(opts) {
            const vs = this.viewerState;
            if (!vs) return false;
            if (opts && typeof opts === 'object') {
                if (opts.center !== undefined) {
                    vs.center = opts.center ? { x: Number(opts.center.x), y: Number(opts.center.y), z: Number(opts.center.z) } : null;
                }
                if (opts.extent !== undefined) vs.extent = opts.extent;
                if (opts.extentAspect !== undefined) {
                    vs.extentAspect = opts.extentAspect ? { x: Number(opts.extentAspect.x), y: Number(opts.extentAspect.y) } : null;
                }
                if (opts.wholeSceneSpan !== undefined) vs._wholeSceneSpan = Boolean(opts.wholeSceneSpan);
                if (opts.baseHalf !== undefined) {
                    vs._baseHalf = opts.baseHalf ? { x: Number(opts.baseHalf.x), y: Number(opts.baseHalf.y) } : null;
                }
                if (opts.invalidateProjection && typeof this._invalidateScreenProjection === 'function') {
                    this._invalidateScreenProjection();
                }
            }
            return true;
        },

        /** Compute the current viewport scale in pixels per Angstrom for a given viewport size and object. */
        getViewportScale(width, height, objectName) {
            const w = (typeof width === 'number' && width > 0) ? width : (this.displayWidth || this.width || 0);
            const h = (typeof height === 'number' && height > 0) ? height : (this.displayHeight || this.height || 0);
            const obj = (objectName !== undefined && objectName !== null && this.hasObject(objectName))
                ? this.objectsData[objectName] : undefined;
            return this._viewportScale(w, h, obj);
        },

        /** Install or clear a host transform `(baseScale, width, height, object) => scale` on viewport scaling. */
        setViewportScaleTransform(fn) {
            this._viewportScaleTransform = typeof fn === 'function' ? fn : null;
            return this;
        },

        /** Return cached projection basis `{ rot, viewShift, sc, persp, fl, dw, dh, appPos }` from the last draw. */
        getPickProjection() {
            return this._appPickPending || null;
        },

        /** Return whether this viewer is running in probe/compact mode. */
        isProbeMode() {
            return Boolean(this._probeOnly);
        },

        /** Toggle probe/compact mode on this viewer. */
        setProbeMode(enabled) {
            this._probeOnly = Boolean(enabled);
            return this;
        },

        /** Subscribe to external camera sync/fly cancellations (e.g. to stop host drag momentum). */
        onExternalCameraSync(cb) {
            if (typeof cb !== 'function') return () => undefined;
            if (!this._externalCameraSyncListeners) this._externalCameraSyncListeners = new Set();
            this._externalCameraSyncListeners.add(cb);
            return () => {
                if (this._externalCameraSyncListeners) {
                    this._externalCameraSyncListeners.delete(cb);
                    if (this._externalCameraSyncListeners.size === 0) this._externalCameraSyncListeners = null;
                }
            };
        },

        /** Notify subscribed external camera sync listeners and any legacy `_onExternalCameraSync` hook. */
        notifyExternalCameraSync() {
            if (typeof this._onExternalCameraSync === 'function') {
                try { this._onExternalCameraSync(); } catch (_) {}
            }
            if (!this._externalCameraSyncListeners || this._externalCameraSyncListeners.size === 0) return;
            for (const cb of Array.from(this._externalCameraSyncListeners)) {
                try { cb(); } catch (_) {}
            }
        },

        _notifyAutoRotateChange() {
            if (!this._autoRotateListeners || this._autoRotateListeners.size === 0) return;
            const on = !!this.autoRotate;
            for (const cb of Array.from(this._autoRotateListeners)) {
                try { cb(on); } catch (_) {}
            }
        },

        /** Enable or disable auto-rotation imperatively and keep UI controls and listeners synchronized. */
        setAutoRotate(on) {
            if (this._disposed) return this;
            if (typeof this._setAutoRotate === 'function') {
                this._setAutoRotate(on);
            } else {
                this.autoRotate = !!on;
                if (this.rotationCheckbox) this.rotationCheckbox.checked = this.autoRotate;
            }
            return this;
        },

        /** Return true while auto-rotation is enabled. */
        isAutoRotating() {
            return Boolean(this.autoRotate);
        },

        /** Subscribe to auto-rotation state changes. Returns an unsubscribe function. */
        onAutoRotateChange(cb) {
            if (typeof cb !== 'function') return () => undefined;
            if (!this._autoRotateListeners) this._autoRotateListeners = new Set();
            this._autoRotateListeners.add(cb);
            return () => {
                if (this._autoRotateListeners) {
                    this._autoRotateListeners.delete(cb);
                    if (this._autoRotateListeners.size === 0) this._autoRotateListeners = null;
                }
            };
        },

        /** Invalidate cached geometry, shadow, projection, or fast-snap state after host updates. */
        invalidateCaches(opts = {}) {
            if (this._disposed) return this;
            const geometry = opts.geometry !== false;
            const shadows = opts.shadows !== false;
            if (geometry && typeof this._invalidateSegmentCache === 'function') {
                this._invalidateSegmentCache();
            }
            if (shadows && typeof this._invalidateShadowCache === 'function') {
                this._invalidateShadowCache();
            }
            if (opts.projection && typeof this._invalidateScreenProjection === 'function') {
                this._invalidateScreenProjection();
            }
            if (opts.gpuFast) {
                this._gpuFastSnap = null;
                this._gpuFastSpan = null;
                this._sourceGroupsCache = null;
                this._mergedSetCache = null;
                this._mergedLigCache = null;
                this._styleMaskCache = null;
                this._dataCacheObject = null;
                this._chainTablesObject = null;
                this._chainTablesNames = null;
            }
            return this;
        },

        /** Return true if a high-quality ambient-occlusion settle pass is pending. */
        needsAOSettle() {
            return Boolean(this._needsAOSettle);
        },

        /** Schedule a deferred AO settle render pass after `delayMs`. */
        scheduleAOSettle(delayMs = 140) {
            if (this._disposed) return;
            if (typeof this._scheduleAOSettle === 'function') this._scheduleAOSettle(delayMs);
        },

        /** Return true while executing inside a `batch()` callback. */
        isBatching() {
            return (this._batchDepth || 0) > 0;
        },

        /** Return true if a batched or scheduled render is pending. */
        isRenderPending() {
            return Boolean(this._renderOwed || this._pendingSoon);
        },

        /** Set this viewer's GPU direct presentation mode (`'auto' | 'direct' | 'blit' | 'scratch' | 'off'`). */
        setGpuDirectMode(mode) {
            const m = String(mode || 'auto');
            if (m !== 'auto' && m !== 'direct' && m !== 'blit' && m !== 'scratch' && m !== 'off') {
                throw new Error(`setGpuDirectMode: invalid mode ${JSON.stringify(mode)}`);
            }
            this._gpuDirectMode = m;
            return this;
        },

        /** Return this viewer's GPU direct presentation mode. */
        getGpuDirectMode() {
            return this._gpuDirectMode || 'auto';
        },

        /** Set or reset cartoon spline detail and its explicit-override flag, invalidating geometry caches. */
        setCartoonDetail(detail, opts = {}) {
            if (detail === null || detail === undefined) {
                this._cartoonDetailExplicit = Boolean(opts && opts.explicit);
            } else if (typeof detail === 'number' && Number.isFinite(detail)) {
                this.cartoonDetail = Math.max(1, Math.round(detail));
                this._cartoonDetailExplicit = (opts && opts.explicit !== undefined) ? Boolean(opts.explicit) : true;
            }
            if (typeof this._invalidateSegmentCache === 'function') this._invalidateSegmentCache();
            return this;
        },

        /** Clear an object's intrinsic `rotation_matrix` (without touching frames). */
        clearObjectRotation(name) {
            const target = (name === undefined || name === null) ? this.currentObjectName : name;
            const obj = this.hasObject(target) ? this.objectsData[target] : null;
            if (!obj) return false;
            if (!Object.prototype.hasOwnProperty.call(obj, 'rotation_matrix')) return false;
            delete obj.rotation_matrix;
            if (typeof this._invalidateShadowCache === 'function') this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;
            return true;
        },

        /** Clear explicit per-residue/per-chain/per-frame color overrides on one or all objects without rendering. */
        clearObjectColors(name) {
            if (!this.objectsData) return false;
            let changed = false;
            const clearOne = (obj) => {
                if (!obj || typeof obj !== 'object') return;
                if (obj.color !== undefined) {
                    delete obj.color;
                    changed = true;
                }
                if (Array.isArray(obj.frames)) {
                    for (let i = 0; i < obj.frames.length; i++) {
                        const fr = obj.frames[i];
                        if (fr && fr.color !== undefined) {
                            delete fr.color;
                            changed = true;
                        }
                    }
                }
            };
            if (name !== undefined && name !== null) {
                if (this.hasObject(name)) clearOne(this.objectsData[name]);
            } else {
                for (const key of Object.keys(this.objectsData)) {
                    clearOne(this.objectsData[key]);
                }
            }
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;
            if (changed) {
                this._colorVersion = (this._colorVersion || 0) + 1;
                this._segmentColourKeyValue = null;
            }
            return changed;
        },

        /** Clear per-object and/or viewer-wide contact lines cleanly. */
        clearContacts(name, opts) {
            if (this._disposed) return false;
            const hasName = typeof name === 'string' && name.length > 0;
            if (hasName) {
                const obj = this.hasObject(name) ? this.objectsData[name] : null;
                if (!obj) return false;
                obj.contacts = null;
            } else {
                if (!opts || !opts.keepCross) {
                    this.crossContacts = [];
                }
                if ((!opts || !opts.keepObjects) && this.objectsData) {
                    for (const key of Object.keys(this.objectsData)) {
                        const obj = this.objectsData[key];
                        if (obj && typeof obj === 'object') {
                            obj.contacts = null;
                        }
                    }
                }
            }
            if (typeof this._invalidateSegmentCache === 'function') this._invalidateSegmentCache();
            if (typeof this.reloadDrawn === 'function') this.reloadDrawn(true);
            else if (this.hasObject(this.currentObjectName)) {
                this.setFrame(this.currentFrame < 0 ? 0 : this.currentFrame, true);
            }
            if (!opts || !opts.skipRender) {
                if (typeof this.render === 'function') this.render('clear-contacts');
            }
            return true;
        },

        /**
         * ONE OBJECT GOES, AND THE REST OF THE PAGE DOES NOT.
         *
         * 🔴 THE COUNTERPART OF `addObject`, AND THERE WAS NONE. The only way
         * to be rid of an object was `clearAllObjects`, so a caller that
         * wanted to recycle ITS own object had to throw away everything the
         * reader had beside it - reported through LocalFold, where pressing
         * Fold after restoring a past session destroyed the restored fold
         * along with the previous run. One file had written the delete out by
         * hand (`parts/embed.js`), which is the other half of the same gap.
         *
         * 🔴 AND A NAME LIVES IN SIX PLACES, WHICH IS WHY THIS IS A VERB. The
         * data, the shown set, the cross contacts, the focus memory, the
         * merge caches and whichever object is being edited - a hand-rolled
         * `delete objectsData[name]` leaves five of them pointing at
         * something that no longer exists, and each fails differently:
         * a shown set naming a dead object merges nothing under a lit Multi
         * button, a cross contact resolves one end and draws to the origin.
         *
         * With nothing left it hands over to `clearAllObjects`, which is the
         * same act for every object at once and already resets the rest.
         */
        removeObject(name, opts) {
            if (this._disposed || !this.hasObject(name)) return false;
            const others = Object.keys(this.objectsData).filter((n) => n !== name);
            if (others.length === 0) { this.clearAllObjects(opts); return true; }

            const removedObj = this.objectsData[name];
            const wasActive = this.currentObjectName === name;
            const wasShown = !!(this.shownObjects instanceof Set
                ? this.shownObjects.has(name) : wasActive);

            delete this.objectsData[name];
            if (this._framedObjects) this._framedObjects.delete(name);
            if (this.shownObjects instanceof Set && this.shownObjects.has(name)) {
                const left = [...this.shownObjects].filter((n) => n !== name);
                this.setShownObjects(left.length > 0 ? left : null, true);
            }
            if (Array.isArray(this.crossContacts) && this.crossContacts.length > 0) {
                this.crossContacts = this.crossContacts.filter((c) => {
                    const o0 = Array.isArray(c) ? c[0]?.object : (c?.a?.object ?? c?.from?.object);
                    const o1 = Array.isArray(c) ? c[1]?.object : (c?.b?.object ?? c?.to?.object);
                    return o0 !== name && o1 !== name;
                });
            }
            if (this._focusByObject) delete this._focusByObject[name];
            this._forgetPending(name);
            this._opacityVersion = (this._opacityVersion || 0) + 1;
            if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            this._ghostMaskCache = null;

            const sc = (typeof window !== 'undefined') ? window.py2dmolSurfaceCache : null;
            if (this._surfaceLayers && this._surfaceLayers.size > 0) {
                for (const [slotId, st] of this._surfaceLayers) {
                    if (!st || st.atomSource === 'explicit' || st.source === 'isosurface') continue;
                    const pending = st._pendingSync;
                    const syncedToRemoved = st._syncObj === name
                        || (st._syncShownSig && st._syncShownSig.split('|').includes(name))
                        || !!(pending && (pending.obj === name
                            || (pending.shownSig && pending.shownSig.split('|').includes(name))));
                    if (!syncedToRemoved) continue;
                    if (this._surfaceBuildGens) {
                        this._surfaceBuildGens.set(slotId, (this._surfaceBuildGens.get(slotId) || 0) + 1);
                    }
                    if (this._surfaceInFlightGens) this._surfaceInFlightGens.set(slotId, 0);
                    if (this._surfaceInFlightPromises) this._surfaceInFlightPromises.delete(slotId);
                    if (sc && typeof sc.releaseLease === 'function') sc.releaseLease(this, slotId);
                    const hadMesh = !!st.mesh;
                    st.mesh = null;
                    st.meshKey = '';
                    st.building = false;
                    st.pendingMeshKey = '';
                    st._pendingSync = null;
                    st._syncObj = null;
                    st._syncShownSig = '';
                    st._syncCoordsRef = null;
                    st._syncCoordsVer = -1;
                    if (hadMesh) st.version = (st.version || 0) + 1;
                    const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
                    if (hadMesh && layers && typeof layers.releaseSurface === 'function') {
                        layers.releaseSurface(this, slotId);
                    }
                }
            }
            this._surfMergedFrame = null;
            this._surfMergedCoords = null;
            this._surfMergedSig = null;

            // ...and every cache keyed on what is merged or cached per object.
            this._sourceGroupsCache = null;
            this._mergedSetCache = null;
            this._mergedLigCache = null;
            this._styleMaskCache = null;
            this._gpuFastSnap = null;
            if (this._gcObj === removedObj) this._gcObj = null;
            if (this._polymerJoinedOwner === removedObj) this._polymerJoinedOwner = null;
            if (this._dataCacheObject === name) this._dataCacheObject = null;
            if (this._chainTablesObject === name) this._chainTablesObject = null;
            this._chainTablesNames = null;
            if (this.cachedSegmentIndicesObjectName === name) this.cachedSegmentIndicesObjectName = null;
            if (this.previousObjectName === name) this.previousObjectName = null;
            // NOT `_drawnStatsKey`, WHICH IS A METHOD. I nulled it here as
            // though it were the cache it names, and the next merge died on
            // `this._drawnStatsKey is not a function`. The cached answer lives
            // on multiState (`stats`/`statsKey`, see parts/multi.js), and
            // clearing the key is enough: a stats object whose key no longer
            // matches is recomputed.
            if (this.multiState) {
                this.multiState.stats = null;
                this.multiState.statsKey = null;
            }
            if (typeof this._invalidateSegmentCache === 'function') this._invalidateSegmentCache();
            if (typeof this._invalidateShadowCache === 'function') this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            if (this.objectSelect) {
                for (const option of [...this.objectSelect.options]) {
                    if (option.value === name) option.remove();
                }
            }
            // ...and if it was the one being edited, the reader lands on
            // another rather than on nothing.
            if (wasActive) {
                const next = others[others.length - 1];
                if (typeof this._switchToObject === "function") this._switchToObject(next, { skipRender: !!(opts && opts.skipRender) });
                else { this.currentObjectName = next; this.setFrame(0, !!(opts && opts.skipRender)); }
                if (this.objectSelect) this.objectSelect.value = next;
            } else if (typeof this.updateUIControls === "function") {
                this.updateUIControls();
            }
            // AND WHAT IS DRAWN IS REBUILT, NOT JUST INVALIDATED. With
            // several objects on screen the drawn array is a MERGE of them,
            // and taking one out of the shown set does not rebuild it: the
            // probe read 152 positions before and 152 after removing one of
            // two 76-residue objects - the right names, the right set, and
            // the departed object still in the picture.
            if (typeof this.reloadDrawn === "function") this.reloadDrawn(true);
            if (!(opts && opts.skipRender) && (wasActive || wasShown) && !this._switchQuiet) {
                if (typeof this.render === 'function') this.render('removeObject');
            }
            return true;
        },

        /** The app's file queue, where there is one - see removeObject. */
        _forgetPending(name) {
            if (typeof window !== 'undefined' && window.py2dmolForgetPending) {
                window.py2dmolForgetPending(name);
            }
        },

        _clearAuxLayers(layersRef) {
            const layers = layersRef || ((typeof window !== 'undefined') ? window.py2dmolLayers : null);
            const sc = (typeof window !== 'undefined') ? window.py2dmolSurfaceCache : null;
            if (sc && typeof sc.releaseOwner === 'function') sc.releaseOwner(this);
            if (this._surfaceBuildGens) {
                for (const k of Array.from(this._surfaceBuildGens.keys())) {
                    this._surfaceBuildGens.set(k, (this._surfaceBuildGens.get(k) || 0) + 1);
                }
            }
            if (this._surfaceInFlightGens) this._surfaceInFlightGens.clear();
            if (this._surfaceInFlightPromises) this._surfaceInFlightPromises.clear();
            this._surfaceLayer = null;
            if (this._surfaceLayers) this._surfaceLayers.clear();
            this._surfaceCache = null;
            if (this._surfaceLru) this._surfaceLru.length = 0;
            this._surfMergedFrame = null;
            this._surfMergedCoords = null;
            this._surfMergedSig = null;
            if (this._pointLayers) this._pointLayers.clear();
            if (this._shapeLayers) this._shapeLayers.clear();
            if (this._labelLayers) this._labelLayers.clear();
            this.clipPlanes = [];
            if (layers && typeof layers.releaseOwner === 'function') layers.releaseOwner(this);
        },

        clearAllObjects(opts) {
            if (this._disposed) return;
            // ...and the app's queue of loaded files, all of it: an object
            // rebuilt from a stale entry is a ghost (see removeObject).
            this._forgetPending();
            // THE VIEWER'S OWN CONTACTS GO TOO. An object's contacts belong to
            // it and vanish with it; these join two objects and live on the
            // viewer, so clearing the objects left them pointing at names that
            // no longer exist - inherited by whatever was loaded next, drawn or
            // silently dropped depending on whether the ends still resolved.
            this.crossContacts = [];
            // ...AND THE FOCUS MODE, for the same reason one line up: it holds
            // a snapshot naming objects that are about to stop existing, and a
            // latch that survives the clear puts the next structure straight
            // into a mode the reader did not ask for, wearing the previous
            // session's selection mark. Nothing is restored - there is nothing
            // left to restore it onto - except that mark, which the mode
            // borrowed from the reader and not from the structure.
            if (this._resetFocusState) this._resetFocusState();
            this.stopAnimation();

            // Reset data
            this.objectsData = Object.create(null);
            this.currentObjectName = null;
            // ...AND BACK TO THE RESTING STATE, WHICH IS null. It was an
            // empty SET, and the reasoning was sound as far as it went - a set
            // naming objects that no longer exist would open the next load
            // into a merge of one - but an empty set is not "nothing is shown".
            // `objectMultiOn` IS `shownObjects instanceof Set`, so an empty one
            // is MULTI, ON, with every object switched off: a mode the reader
            // never asked for, surviving a Clear All.
            //
            // And in that mode `addObject` joins each new object to the set,
            // which is exactly right when the reader chose Multi - a file
            // dropped while two structures are up must appear - so loading
            // three files after a Clear All merged all three. Nothing in the
            // markup said so beyond the Multi button being lit.
            //
            // null has no dead names either, which is the whole of what the
            // empty set was for, and it is the state a fresh viewer starts in.
            // Reported through LocalFold, where each object is a different
            // prediction run: a restored session came back merged, so the
            // frames would not advance and `auto` colouring resolved to chain
            // instead of pLDDT (a merge of two objects has no PAE - see
            // _mergeObjects).
            this.shownObjects = null;
            this._framedObjects = new Set();
            this.multiState.enabled = false;
            this.multiState.sourceIdMap = null;
            this.multiState.sourceNames = null;
            this.multiState.sourceOffsets = null;
            this.multiState.sourceFrames = null;
            this.multiState.stats = null;
            this.multiState.statsKey = null;
            this._sourceGroupsCache = null;
            this._mergedSetCache = null;
            this._mergedLigCache = null;
            this._styleMaskCache = null;
            this._gpuFastSnap = null;
            this._gcObj = null;
            this._polymerJoinedOwner = null;
            this._dataCacheObject = null;
            this._chainTablesObject = null;
            this._chainTablesNames = null;
            this.cachedSegmentIndicesObjectName = null;
            this.previousObjectName = null;
            this.visibilityModel = { positions: new Set(), chains: new Set(), heatmapBoxes: [], visibilityMode: 'default' };
            this.visibilityMask = null;
            if (typeof this.clearResidueSelection === 'function') this.clearResidueSelection(opts && opts.skipRender ? { skipRender: true } : undefined);
            this.clipNear = null;
            this.clipFar = null;
            this.clipAuto = null;
            if (typeof this._syncClipButton === 'function') this._syncClipButton();
            this._opacityVersion = (this._opacityVersion || 0) + 1;
            if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            this._ghostMaskCache = null;
            if (typeof this._invalidateSegmentCache === 'function') this._invalidateSegmentCache();
            if (typeof this._invalidateShadowCache === 'function') this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            // Reset object dropdown
            if (this.objectSelect) {
                this.objectSelect.innerHTML = ''; // Clear all options
            }

            // Clear PAE
            if (this.heatmapRenderer) {
                this.heatmapRenderer.setData(null);
            }

            this._clearAuxLayers();

            // Set to empty frame, which clears canvas and updates UI
            this.setFrame(-1, !!(opts && opts.skipRender));
        },

        // Comprehensive reset method - resets all controls and state to defaults
        resetAll() {
            // Stop all active operations
            if (this.isPlaying) {
                this.stopAnimation();
            }
            if (this.isRecording) {
                this.stopRecording();
            }

            // Clear all objects
            this.clearAllObjects();

            // Reset camera to initial state
            this.viewerState = {
                rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                zoom: 1.0,
                // seeded from the control - see the first of these three defaults
                ortho: this._orthoSetting(),
                focalLength: 200.0,
                center: null,
                extent: null,
                extentAspect: null,
                currentFrame: -1
            };
            this.isDragging = false;
            this.spinVelocityX = 0;
            this.spinVelocityY = 0;
            this.clipAuto = null;
            this.clipNear = null;
            this.clipFar = null;
            this.clipFade = 0.1;
            if (this._syncClipButton) this._syncClipButton();
            const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
            this._clearAuxLayers(layers);

            // Reset renderer state to defaults
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;
            this.shadowEnabled = true;
            this.autoRotate = false;
            this.colorblindMode = false;
            this.animationSpeed = 100;
            // cartoonShade, lineWidth, relativeOutlineWidth and outlineMode are
            // NOT set here. They belong to the look, and the look is applied
            // once at the end of this method - see the note there.
            this.currentFrame = -1;
            this.lastRenderedFrame = -1;
            if (this.shadowSlider) {
                this.shadowSlider.value = 0.5;
                this.shadowStrength = 0.5;
                this.shadowEnabled = true;
            }
            if (this.outlineModeButton) {
                this.updateOutlineButtonStyle();
            }
            if (this.rotationCheckbox) {
                this.rotationCheckbox.checked = false;
            }
            if (this.colorblindCheckbox) {
                this.colorblindCheckbox.checked = false;
            }
            if (this.orthoSlider) {
                this.orthoSlider.value = '0.5';
                // Update camera perspective - trigger input event to update camera
                this.orthoSlider.dispatchEvent(new Event('input'));
            }
            if (this.frameSlider) {
                this.frameSlider.value = '0';
                this.frameSlider.max = '0';
            }
            if (this.frameCounter) {
                this.frameCounter.textContent = '0/0';
            }
            if (this.playButton) {
                this.playButton.textContent = '▶︎';
            }
            if (this.recordButton) {
                this.recordButton.classList.remove('btn-toggle');
                this.recordButton.disabled = false;
            }

            // Clear selection
            this.hideAll();

            // ...AND THE LOOK, FROM THE ONE PLACE THAT KNOWS IT.
            //
            // This method used to state cartoonShade, lineWidth,
            // relativeOutlineWidth and outlineMode as literals - a fourth copy
            // of numbers that LOOK_DEFAULTS already holds - so Clear All
            // dropped richardson's shade of 0.7 to 1 and its outline of 1.0 to
            // 3.0 and left them there, on a viewer still calling itself
            // richardson. Loading again did not put them back, because nothing
            // re-enters the style you are already in.
            //
            // The latches go first: a reset that kept "the user has dragged
            // this" would restore the preset and then immediately override it
            // with the drag it is supposed to be clearing.
            // _widthByStyle is the per-style memory of a dragged Width; there
            // is deliberately no single "the user took it over" latch, because
            // one flag for both styles is how a tube radius arrived in cartoon
            // as a ribbon width - see tests/interaction.js, which forbids the
            // name outright and caught it being written back here.
            this._widthByStyle = {};
            this._applyLookDefaults(
                this.style === 'cartoon' ? (this.stylePreset || 'richardson') : 'tube');
            if (this._syncStylePanel) this._syncStylePanel();

            // Update UI controls
            this.updateUIControls();

            // Trigger render to show empty state
            this.render();
        },
    },
});
}());
