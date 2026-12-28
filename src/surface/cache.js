// ============================================================================
// src/surface/cache.js
// --------------------
// AI Context: Unified SurfaceMeshCache (LRU + in-flight dedup + byte budget)
// Split out of src/parts/surface.js; loaded before src/parts/surface.js.
// ============================================================================
(function () {
'use strict';

window.py2dmolCreateSurfaceMeshCache = function (_h) {
const {
    DEFAULT_SURFACE_CACHE_MAX_BYTES,
    DEFAULT_SURFACE_CACHE_MAX_ENTRIES,
    _cacheInputsEqual,
    _freezeSurfaceMesh,
    _isLeaseLive,
    _measureCacheInputBytes,
    _measureMeshTypedBytes,
    _stripInputTypedArrays,
} = _h;

class SurfaceMeshCache {
    constructor(opts) {
        const o = opts || {};
        this._maxBytes = (typeof o.maxBytes === 'number' && Number.isFinite(o.maxBytes) && o.maxBytes >= 0)
            ? o.maxBytes : DEFAULT_SURFACE_CACHE_MAX_BYTES;
        this._maxEntries = (typeof o.maxEntries === 'number' && Number.isFinite(o.maxEntries) && o.maxEntries >= 0)
            ? Math.floor(o.maxEntries) : DEFAULT_SURFACE_CACHE_MAX_ENTRIES;
        this._finished = new Map();     // key -> entry[]
        this._lruOrder = new Set();     // oldest -> newest
        this._pending = new Map();      // key -> pendingRec[]
        this._viewerLeases = new WeakMap(); // viewer -> Map<slotId, lease>
        this._disposeHooked = new WeakSet();
        this._retainedBytes = 0;
        this._hits = 0;
        this._misses = 0;
        this._evictions = 0;
    }

    _hookViewerDispose(viewer) {
        if (!viewer || typeof viewer._onDispose !== 'function' || this._disposeHooked.has(viewer)) return;
        this._disposeHooked.add(viewer);
        viewer._onDispose(() => { this.releaseOwner(viewer); });
    }

    _getViewerLeaseMap(viewer, create) {
        if (!viewer) return null;
        let m = this._viewerLeases.get(viewer);
        if (!m && create) {
            m = new Map();
            this._viewerLeases.set(viewer, m);
        }
        return m || null;
    }

    _clearLeaseFromRecord(lease) {
        if (!lease || !lease.record) return;
        const rec = lease.record;
        if (rec.leases) rec.leases.delete(lease);
        if (lease.kind === 'pending') {
            if (rec.leases && rec.leases.size === 0 && !rec.settled) {
                rec.cancelled = true;
                this._removePendingRecord(rec.key, rec);
                const workers = (typeof window !== 'undefined') ? window.py2dmolWorkers : null;
                if (rec.buildCancelKey && workers && typeof workers.cancelByKey === 'function') {
                    workers.cancelByKey(rec.buildCancelKey);
                }
            }
        }
    }

    releaseLease(viewer, slotId, expectedLease) {
        if (!viewer) return false;
        const m = this._viewerLeases.get(viewer);
        if (!m) return false;
        const lease = m.get(slotId);
        if (!lease) return false;
        if (expectedLease !== undefined && lease !== expectedLease) return false;
        m.delete(slotId);
        this._clearLeaseFromRecord(lease);
        return true;
    }

    releaseOwner(viewer) {
        if (!viewer) return 0;
        const m = this._viewerLeases.get(viewer);
        if (!m) return 0;
        let n = 0;
        for (const lease of m.values()) {
            this._clearLeaseFromRecord(lease);
            n++;
        }
        m.clear();
        this._viewerLeases.delete(viewer);
        return n;
    }

    _attachLease(kind, record, viewer, slotId, gen) {
        if (!viewer) return null;
        this._hookViewerDispose(viewer);
        this.releaseLease(viewer, slotId);
        const lease = { kind, record, key: record.key, viewer, slotId, gen };
        record.leases.add(lease);
        this._getViewerLeaseMap(viewer, true).set(slotId, lease);
        return lease;
    }

    rebindFinishedMesh(key, mesh, viewer, slotId, gen) {
        this.releaseLease(viewer, slotId);
        if (!key || !mesh || !viewer) return null;
        const list = this._finished.get(key);
        if (!list) return null;
        for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (entry && entry.mesh === mesh) {
                this._lruOrder.delete(entry);
                this._lruOrder.add(entry);
                return this._attachLease('finished', entry, viewer, slotId, gen);
            }
        }
        return null;
    }

    _detachViewerLeaseIfSame(lease) {
        if (!lease || !lease.viewer) return;
        const m = this._viewerLeases.get(lease.viewer);
        if (m && m.get(lease.slotId) === lease) m.delete(lease.slotId);
    }

    _pruneEntryLeases(entry) {
        if (!entry || !entry.leases || entry.leases.size === 0) return 0;
        for (const lease of Array.from(entry.leases)) {
            if (!_isLeaseLive(lease)) {
                entry.leases.delete(lease);
                this._detachViewerLeaseIfSame(lease);
            }
        }
        return entry.leases.size;
    }

    _findFinished(key, input) {
        const list = this._finished.get(key);
        if (!list) return null;
        for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (_cacheInputsEqual(entry.input, input)) return entry;
        }
        return null;
    }

    _findPending(key, input) {
        const list = this._pending.get(key);
        if (!list) return null;
        for (let i = 0; i < list.length; i++) {
            const rec = list[i];
            if (!rec.cancelled && !rec.settled && _cacheInputsEqual(rec.input, input)) return rec;
        }
        return null;
    }

    _addPendingRecord(key, rec) {
        let list = this._pending.get(key);
        if (!list) {
            list = [];
            this._pending.set(key, list);
        }
        list.push(rec);
    }

    _removePendingRecord(key, rec) {
        const list = this._pending.get(key);
        if (!list) return;
        const idx = list.indexOf(rec);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) this._pending.delete(key);
    }

    _deleteFinishedEntry(entry) {
        if (!entry) return;
        this._lruOrder.delete(entry);
        const list = this._finished.get(entry.key);
        if (list) {
            const idx = list.indexOf(entry);
            if (idx >= 0) list.splice(idx, 1);
            if (list.length === 0) this._finished.delete(entry.key);
        }
        this._retainedBytes -= entry.bytes;
        if (this._retainedBytes < 0) this._retainedBytes = 0;
        for (const lease of entry.leases) this._detachViewerLeaseIfSame(lease);
        entry.leases.clear();
    }

    _evict(protectedEntry) {
        if (this._maxBytes <= 0 || this._maxEntries <= 0) {
            for (const entry of Array.from(this._lruOrder)) {
                if (entry === protectedEntry) continue;
                this._deleteFinishedEntry(entry);
                this._evictions++;
            }
            if (protectedEntry && (this._maxBytes <= 0 || this._maxEntries <= 0)) {
                this._deleteFinishedEntry(protectedEntry);
                this._evictions++;
            }
            return;
        }
        if (this._lruOrder.size <= this._maxEntries && this._retainedBytes <= this._maxBytes) return;
        // Pass 1: evict oldest entries with zero active leases
        for (const entry of Array.from(this._lruOrder)) {
            if (this._lruOrder.size <= this._maxEntries && this._retainedBytes <= this._maxBytes) break;
            if (entry === protectedEntry) continue;
            if (this._pruneEntryLeases(entry) === 0) {
                this._deleteFinishedEntry(entry);
                this._evictions++;
            }
        }
        // Pass 2: enforce budget strictly by LRU if leased entries still exceed cap
        for (const entry of Array.from(this._lruOrder)) {
            if (this._lruOrder.size <= this._maxEntries && this._retainedBytes <= this._maxBytes) break;
            if (entry === protectedEntry) continue;
            this._deleteFinishedEntry(entry);
            this._evictions++;
        }
    }

    hasEntry(entry) {
        return !!(entry && this._lruOrder.has(entry));
    }

    hasKeyOrPending(key) {
        return !!(key && (this._finished.has(key) || this._pending.has(key)));
    }

    _storeFinished(key, input, mesh) {
        if (!key || !mesh) return null;
        const meshBytes = _measureMeshTypedBytes(mesh);
        const inputBytes = _measureCacheInputBytes(input);
        if (this._maxBytes <= 0 || this._maxEntries <= 0 || meshBytes > this._maxBytes) {
            this._evict(null);
            return null;
        }
        let storedInput = input;
        let bytes = meshBytes + inputBytes;
        if (bytes > this._maxBytes) {
            storedInput = _stripInputTypedArrays(input);
            bytes = meshBytes;
        }
        const existing = this._findFinished(key, storedInput);
        if (existing) {
            existing.mesh = mesh;
            existing.input = storedInput;
            this._retainedBytes += bytes - existing.bytes;
            existing.bytes = bytes;
            this._lruOrder.delete(existing);
            this._lruOrder.add(existing);
            this._evict(existing);
            return this._lruOrder.has(existing) ? existing : null;
        }
        const entry = { key, input: storedInput, mesh, bytes, leases: new Set() };
        let list = this._finished.get(key);
        if (!list) {
            list = [];
            this._finished.set(key, list);
        }
        list.push(entry);
        this._lruOrder.add(entry);
        this._retainedBytes += bytes;
        this._evict(entry);
        return this._lruOrder.has(entry) ? entry : null;
    }

    acquire({ key, input, viewer, slotId, gen, noWorker, buildFn, onStored }) {
        const hit = this._findFinished(key, input);
        if (hit) {
            this._hits++;
            this._lruOrder.delete(hit);
            this._lruOrder.add(hit);
            const lease = this._attachLease('finished', hit, viewer, slotId, gen);
            if (typeof onStored === 'function') onStored(hit);
            return { hit: true, sharedPending: false, mesh: hit.mesh, promise: null, lease };
        }

        if (!noWorker) {
            const pendingHit = this._findPending(key, input);
            if (pendingHit) {
                this._hits++;
                const lease = this._attachLease('pending', pendingHit, viewer, slotId, gen);
                if (typeof onStored === 'function') pendingHit.onStoredList.push(onStored);
                return { hit: false, sharedPending: true, mesh: null, promise: pendingHit.promise, lease };
            }
        }

        this._misses++;
        const buildCancelKey = 'surfBuild:' + (_h.nextBuildKeyId());
        const rec = {
            key,
            input,
            buildCancelKey,
            leases: new Set(),
            onStoredList: typeof onStored === 'function' ? [onStored] : [],
            promise: null,
            cancelled: false,
            settled: false,
        };
        const initLease = this._attachLease('pending', rec, viewer, slotId, gen);
        // Publish pending record BEFORE invoking worker or synchronous fallback
        this._addPendingRecord(key, rec);

        const settlePending = () => {
            if (rec.settled) return;
            rec.settled = true;
            this._removePendingRecord(key, rec);
        };

        const finalizeBuilt = (built) => {
            settlePending();
            const liveWaiters = [];
            for (const lease of rec.leases) {
                const vm = this._viewerLeases.get(lease.viewer);
                const stillCurrent = !!(vm && vm.get(lease.slotId) === lease);
                this._detachViewerLeaseIfSame(lease);
                if (!rec.cancelled && stillCurrent && _isLeaseLive(lease)) {
                    liveWaiters.push(lease);
                }
            }
            rec.leases.clear();
            if (built) {
                if (!built._id) built._id = _h.nextMeshId();
                _freezeSurfaceMesh(built);
                if (!rec.cancelled && liveWaiters.length > 0) {
                    const entry = this._storeFinished(key, input, built);
                    if (entry) {
                        for (let i = 0; i < liveWaiters.length; i++) {
                            const lw = liveWaiters[i];
                            this._attachLease('finished', entry, lw.viewer, lw.slotId, lw.gen);
                        }
                        for (let i = 0; i < rec.onStoredList.length; i++) {
                            try { rec.onStoredList[i](entry); } catch (_) {}
                        }
                    }
                }
            }
            rec.onStoredList.length = 0;
            return built;
        };

        let rawOut;
        try {
            rawOut = buildFn(buildCancelKey);
        } catch (syncErr) {
            settlePending();
            for (const lease of rec.leases) this._detachViewerLeaseIfSame(lease);
            rec.leases.clear();
            rec.onStoredList.length = 0;
            const rej = Promise.reject(syncErr);
            rej.catch(() => {});
            rec.promise = rej;
            return { hit: false, sharedPending: false, mesh: null, promise: rej, lease: initLease };
        }

        if (!rawOut || typeof rawOut.then !== 'function') {
            const built = finalizeBuilt(rawOut || null);
            const resP = Promise.resolve(built);
            rec.promise = resP;
            return { hit: false, sharedPending: false, mesh: built, promise: resP, synchronous: true, lease: initLease };
        }

        const wrapped = rawOut.then(
            (built) => finalizeBuilt(built || null),
            (err) => {
                settlePending();
                for (const lease of rec.leases) this._detachViewerLeaseIfSame(lease);
                rec.leases.clear();
                rec.onStoredList.length = 0;
                throw err;
            }
        );
        // Guard against unhandled rejection if all waiters dispose mid-build
        wrapped.catch(() => {});
        rec.promise = wrapped;
        return { hit: false, sharedPending: false, mesh: null, promise: wrapped, lease: initLease };
    }

    setConfig(opts) {
        const parseCap = (v, floorInt) => {
            if (v === Infinity) return Infinity;
            if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return floorInt ? Math.floor(v) : v;
            return undefined;
        };
        if (opts === null || opts === 'auto') {
            this._maxBytes = DEFAULT_SURFACE_CACHE_MAX_BYTES;
            this._maxEntries = DEFAULT_SURFACE_CACHE_MAX_ENTRIES;
        } else if (typeof opts === 'number') {
            const cap = parseCap(opts, false);
            if (cap !== undefined) this._maxBytes = cap;
        } else if (opts && typeof opts === 'object') {
            if (opts.maxBytes === null || opts.maxBytes === 'auto') this._maxBytes = DEFAULT_SURFACE_CACHE_MAX_BYTES;
            else {
                const mb = parseCap(opts.maxBytes, false);
                if (mb !== undefined) this._maxBytes = mb;
            }
            if (opts.maxEntries === null || opts.maxEntries === 'auto') this._maxEntries = DEFAULT_SURFACE_CACHE_MAX_ENTRIES;
            else {
                const me = parseCap(opts.maxEntries, true);
                if (me !== undefined) this._maxEntries = me;
            }
        }
        this._evict(null);
        return this.meshCacheStats();
    }

    configure(opts) {
        return this.setConfig(opts);
    }

    clear() {
        for (const list of this._pending.values()) {
            for (let i = 0; i < list.length; i++) {
                const rec = list[i];
                rec.cancelled = true;
                rec.settled = true;
                for (const lease of rec.leases) this._detachViewerLeaseIfSame(lease);
                rec.leases.clear();
            }
        }
        this._pending.clear();
        for (const entry of Array.from(this._lruOrder)) {
            this._deleteFinishedEntry(entry);
        }
        this._finished.clear();
        this._lruOrder.clear();
        this._retainedBytes = 0;
    }

    meshCacheStats() {
        let pending = 0;
        for (const list of this._pending.values()) pending += list.length;
        let leases = 0;
        for (const entry of this._lruOrder) leases += this._pruneEntryLeases(entry);
        for (const list of this._pending.values()) {
            for (let i = 0; i < list.length; i++) leases += list[i].leases.size;
        }
        return {
            entries: this._lruOrder.size,
            pending,
            leases,
            retainedBytes: this._retainedBytes,
            cpuBytes: this._retainedBytes,
            maxBytes: this._maxBytes,
            maxEntries: this._maxEntries,
            hits: this._hits,
            misses: this._misses,
            evictions: this._evictions,
        };
    }

    stats() {
        return this.meshCacheStats();
    }
}

return SurfaceMeshCache;
};
}());
