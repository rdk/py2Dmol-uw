// ============================================================================
// src/parts/ui_sync.js
// --------------------
// AI Context: NOTEBOOK LIVE SYNC, MAILBOX, BROADCAST CHANNEL & CAUSAL REPLAY
// Split out of src/parts/ui.js; shares classic global scope.
// ============================================================================

const _pageHubs = typeof WeakMap === 'function' ? new WeakMap() : null;
let _fallbackPageHub = null;
const DEFAULT_AUTO_DISPOSE_GRACE_MS = 1000;

function _getPageHub(doc) {
    if (!doc) return null;
    let hub = _pageHubs ? _pageHubs.get(doc) : _fallbackPageHub;
    if (hub) return hub;

    const byMailboxId = new Map();
    const entries = new Set();
    let observer = null;

    const disconnectIfEmpty = () => {
        if (entries.size === 0 && observer) {
            observer.disconnect();
            observer = null;
        }
    };

    const matchMailbox = (node) => {
        if (!node || node.nodeType !== 1) return null;
        const id = node.id;
        return (id && id.startsWith('py2dmol_live_') && byMailboxId.has(id))
            ? byMailboxId.get(id)
            : null;
    };

    const inspectSubtreeMailboxes = (root, outSet) => {
        if (!root || root.nodeType !== 1) return;
        const direct = matchMailbox(root);
        if (direct) outSet.add(direct);
        if (root.firstElementChild && typeof root.querySelectorAll === 'function'
            && (!root.id || !root.id.startsWith('py2dmol_live_'))) {
            const found = root.querySelectorAll('[id^="py2dmol_live_"]');
            for (let i = 0; i < found.length; i++) {
                const entry = matchMailbox(found[i]);
                if (entry) outSet.add(entry);
            }
        }
    };

    const handleMutations = (records) => {
        const mailboxTargets = new Set();
        let anyRemoved = false;

        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (rec.type === 'characterData') {
                const entry = matchMailbox(rec.target && rec.target.parentNode);
                if (entry) mailboxTargets.add(entry);
                continue;
            }
            if (rec.type === 'attributes') {
                const entry = matchMailbox(rec.target);
                if (entry) mailboxTargets.add(entry);
                continue;
            }
            const directTarget = matchMailbox(rec.target);
            if (directTarget) mailboxTargets.add(directTarget);
            if (rec.addedNodes && rec.addedNodes.length) {
                for (let j = 0; j < rec.addedNodes.length; j++) {
                    const n = rec.addedNodes[j];
                    if (n && n.nodeType === 1) inspectSubtreeMailboxes(n, mailboxTargets);
                }
            }
            if (rec.removedNodes && rec.removedNodes.length && !anyRemoved) {
                for (let j = 0; j < rec.removedNodes.length; j++) {
                    const rn = rec.removedNodes[j];
                    if (rn && rn.nodeType === 1) {
                        anyRemoved = true;
                        break;
                    }
                }
            }
        }

        const scheduleAutoDispose = (entry) => {
            if (!entry || entry.autoDispose === false) return;
            if (entry.disposeTimer) return;
            const delay = (typeof entry.autoDisposeGraceMs === 'number'
                && Number.isFinite(entry.autoDisposeGraceMs)
                && entry.autoDisposeGraceMs >= 0) ? entry.autoDisposeGraceMs : DEFAULT_AUTO_DISPOSE_GRACE_MS;
            const finish = () => {
                entry.disposeTimer = null;
                if (!entries.has(entry)) return;
                if (!entry.renderer || entry.renderer._disposed) {
                    hub.unregister(entry);
                    return;
                }
                const curEl = entry.container;
                if (curEl && curEl.isConnected) {
                    entry.wasConnected = true;
                    return;
                }
                hub.unregister(entry);
                try { entry.renderer.dispose(); } catch (_) {}
            };
            if (delay <= 0 || typeof setTimeout !== 'function') {
                finish();
                return;
            }
            entry.disposeTimer = setTimeout(finish, delay);
        };

        for (const entry of mailboxTargets) {
            if (!entry.renderer || entry.renderer._disposed) continue;
            try {
                entry.processMailbox();
            } catch (e) {
                console.error('py2Dmol mailbox processing error', e);
            }
        }

        for (const entry of Array.from(entries)) {
            if (!entry.renderer || entry.renderer._disposed) {
                hub.unregister(entry);
                continue;
            }
            const el = entry.container;
            if (!el) continue;
            if (el.isConnected) {
                entry.wasConnected = true;
                if (entry.disposeTimer) {
                    clearTimeout(entry.disposeTimer);
                    entry.disposeTimer = null;
                }
            } else if (anyRemoved && entry.wasConnected) {
                scheduleAutoDispose(entry);
            }
        }
        disconnectIfEmpty();
    };

    const ensureObserver = () => {
        if (observer || entries.size === 0 || typeof MutationObserver !== 'function') return;
        const root = doc.body || doc.documentElement;
        if (!root) return;
        observer = new MutationObserver(handleMutations);
        observer.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['data-seq'],
        });
    };

    hub = {
        register(entry) {
            entries.add(entry);
            if (entry.mailboxId) byMailboxId.set(entry.mailboxId, entry);
            if (entry.container && entry.container.isConnected) {
                entry.wasConnected = true;
            }
            ensureObserver();
            try {
                entry.processMailbox();
            } catch (e) {
                console.error('py2Dmol mailbox processing error', e);
            }
        },
        unregister(entry) {
            if (entry && entry.disposeTimer) {
                clearTimeout(entry.disposeTimer);
                entry.disposeTimer = null;
            }
            entries.delete(entry);
            if (entry && entry.mailboxId && byMailboxId.get(entry.mailboxId) === entry) {
                byMailboxId.delete(entry.mailboxId);
            }
            disconnectIfEmpty();
        },
    };
    if (_pageHubs) _pageHubs.set(doc, hub);
    else _fallbackPageHub = hub;
    return hub;
}

function wireNotebookLiveSync(ctx) {
    const {
        renderer, config, containerElement, viewerId, baseSeq,
        appliedSeqs, latestMetaFieldSeq, latestViewerFieldSeq,
        staticFramesByObj, frameOpsByObj, hasOooHistoryByObj,
        prepareNotebookFrame, scheduleScatterRefresh, applyMetadataToObject,
        applyShownObjects, applyClipSelector, applySidechainRequests,
        applyFocus, applyOrientRequest,
    } = ctx;
    let lastIncrementalSeq = baseSeq;

    const filterObjectMetaBySeq = (objectName, meta, seq) => {
        if (!meta || typeof seq !== 'number') return meta;
        const out = {};
        let kept = false;
        for (const [key, val] of Object.entries(meta)) {
            if (key === 'frame_colors_patch' && val && typeof val === 'object') {
                const patchOut = {};
                let patchKept = false;
                for (const [fi, col] of Object.entries(val)) {
                    const mk = objectName + '\0frame_color:' + fi;
                    const prev = latestMetaFieldSeq[mk];
                    if (prev === undefined || seq >= prev) {
                        latestMetaFieldSeq[mk] = seq;
                        patchOut[fi] = col;
                        patchKept = true;
                    }
                }
                if (patchKept) {
                    out.frame_colors_patch = patchOut;
                    kept = true;
                }
                continue;
            }
            const mk = objectName + '\0' + key;
            const prev = latestMetaFieldSeq[mk];
            if (prev === undefined || seq >= prev) {
                latestMetaFieldSeq[mk] = seq;
                out[key] = val;
                kept = true;
            }
        }
        return kept ? out : null;
    };

    const allowViewerFieldSeq = (fieldKey, seq) => {
        if (typeof seq !== 'number') return true;
        const prev = latestViewerFieldSeq[fieldKey];
        if (prev !== undefined && seq < prev) return false;
        latestViewerFieldSeq[fieldKey] = seq;
        return true;
    };

    const hasSeqGapBefore = (prevSeq, curSeq) => {
        const start = Math.max(prevSeq + 1, baseSeq >= 0 ? baseSeq + 1 : 2);
        for (let s = start; s < curSeq; s++) {
            if (!appliedSeqs.has(s)) return true;
        }
        return false;
    };

    const compactFrameOps = (ops) => {
        for (let i = 1; i < ops.length; i++) {
            const cur = ops[i];
            const prev = ops[i - 1];
            if (cur.kind !== 'replace') continue;
            if (hasSeqGapBefore(prev.endSeq, cur.seq)) continue;
            if (prev.kind === 'add' && prev.frames.length > 0) {
                prev.frames[prev.frames.length - 1] = cur.frame;
                prev.endSeq = cur.seq;
                ops.splice(i, 1);
                i--;
            } else if (prev.kind === 'replace') {
                prev.frame = cur.frame;
                prev.endSeq = cur.seq;
                ops.splice(i, 1);
                i--;
            }
        }
    };

    const replayObjFrames = (objectName) => {
        const obj = renderer.objectsData[objectName];
        if (!obj) return [];
        const baseFrames = staticFramesByObj[objectName];
        const want = baseFrames ? baseFrames.slice() : [];
        const ops = frameOpsByObj[objectName] || [];
        for (let i = 0; i < ops.length; i++) {
            const entry = ops[i];
            if (entry.kind === 'add') {
                for (let j = 0; j < entry.frames.length; j++) want.push(entry.frames[j]);
            } else if (entry.kind === 'replace') {
                if (want.length > 0) want[want.length - 1] = entry.frame;
                else want.push(entry.frame);
            }
        }
        obj.frames = want;
        obj._lastPlddtFrame = -1;
        obj._lastPaeFrame = -1;
        for (let fi = 0; fi < want.length; fi++) {
            const f = want[fi];
            if (typeof renderer._hasPlddtData === 'function' && renderer._hasPlddtData(f)) {
                obj._lastPlddtFrame = fi;
            }
            if (window.Heatmap && typeof window.Heatmap.isValid === 'function' && window.Heatmap.isValid(f && f.pae)) {
                obj._lastPaeFrame = fi;
            }
        }
        if (typeof renderer._recomputeObjectStats === 'function') {
            renderer._recomputeObjectStats(obj);
        }
        if (baseSeq >= 0 && ops.length > 0 && !hasSeqGapBefore(baseSeq, ops[0].seq)) {
            let contiguous = !hasSeqGapBefore(ops[ops.length - 1].endSeq, lastIncrementalSeq + 1);
            for (let i = 1; contiguous && i < ops.length; i++) {
                if (hasSeqGapBefore(ops[i - 1].endSeq, ops[i].seq)) contiguous = false;
            }
            if (contiguous) hasOooHistoryByObj[objectName] = false;
        }
        return want;
    };

    const insertFrameOp = (objectName, entry) => {
        let ops = frameOpsByObj[objectName];
        if (!ops) {
            ops = [];
            frameOpsByObj[objectName] = ops;
        }
        let idx = ops.length;
        while (idx > 0 && ops[idx - 1].seq > entry.seq) idx--;
        ops.splice(idx, 0, entry);
        compactFrameOps(ops);
    };

    const handleIncrementalStateUpdate = (newFramesByObject, changedMetadataByObject, seq = null, viewerBlock = null) => {
        /**
         * Processes incremental updates sent from Python.
         * Python only sends NEW frames and CHANGED metadata to minimize data transfer.
         *
         * @param {Object} newFramesByObject - {"objectName": [newFrame1, newFrame2, ...]}
         * @param {Object} changedMetadataByObject - {"objectName": {color, contacts, bonds, ...}}
         * @param {number|null} seq - Optional sequence number for de-duplication
         */

        let isOutOfOrder = false;
        if (typeof seq === 'number') {
            if (seq <= baseSeq || appliedSeqs.has(seq)) return;
            appliedSeqs.add(seq);
            isOutOfOrder = seq < lastIncrementalSeq;
            if (seq > lastIncrementalSeq) lastIncrementalSeq = seq;
        }

        // Create objects if they don't exist yet
        const newlyCreatedObjects = new Set();

        if (newFramesByObject) {
            for (const objectName of Object.keys(newFramesByObject)) {
                if (!renderer.objectsData[objectName]) {
                    renderer.addObject(objectName);
                    newlyCreatedObjects.add(objectName);
                }
            }
        }

        // Ensure objects exist when only metadata (e.g., scatter_config) arrives
        if (changedMetadataByObject) {
            for (const objectName of Object.keys(changedMetadataByObject)) {
                if (!renderer.objectsData[objectName]) {
                    renderer.addObject(objectName);
                    newlyCreatedObjects.add(objectName);
                }
            }
        }

        // Add new frames to each object
        if (newFramesByObject) {
            let addedFrames = false;
            let reorderedCurrent = false;
            for (const [objectName, newFrames] of Object.entries(newFramesByObject)) {
                if (!newFrames || newFrames.length === 0) continue;
                addedFrames = true;

                const objRec = renderer.objectsData[objectName];
                const prevLen = objRec && objRec.frames ? objRec.frames.length : 0;
                const existingOps = frameOpsByObj[objectName];
                const prevOpSeq = (existingOps && existingOps.length > 0)
                    ? existingOps[existingOps.length - 1].endSeq
                    : baseSeq;
                const needCausalReplay = typeof seq === 'number' && (
                    isOutOfOrder
                    || !!hasOooHistoryByObj[objectName]
                    || hasSeqGapBefore(prevOpSeq, seq)
                );
                if (needCausalReplay) {
                    hasOooHistoryByObj[objectName] = true;
                    const preparedList = [];
                    for (const frame of newFrames) {
                        const prepared = prepareNotebookFrame(frame);
                        Object.defineProperty(prepared, '_liveSeq', {
                            value: seq,
                            configurable: true,
                            writable: true,
                        });
                        preparedList.push(prepared);
                    }
                    insertFrameOp(objectName, { seq, endSeq: seq, kind: 'add', frames: preparedList });
                    replayObjFrames(objectName);
                    if (objectName === renderer.currentObjectName) reorderedCurrent = true;
                } else {
                    const addedPrepared = [];
                    for (const frame of newFrames) {
                        try {
                            const prepared = prepareNotebookFrame(frame);
                            renderer.addFrame(prepared, objectName);
                            addedPrepared.push(prepared);
                        } catch (e) {
                            console.error(`Error adding frame to '${objectName}':`, e);
                        }
                    }
                    if (typeof seq === 'number' && objRec && objRec.frames && objRec.frames.length > prevLen) {
                        for (let fi = prevLen; fi < objRec.frames.length; fi++) {
                            Object.defineProperty(objRec.frames[fi], '_liveSeq', {
                                value: seq,
                                configurable: true,
                                writable: true,
                            });
                        }
                        if (addedPrepared.length > 0) {
                            insertFrameOp(objectName, { seq, endSeq: seq, kind: 'add', frames: addedPrepared });
                        }
                    }
                }
            }

            if (addedFrames) {
                if (reorderedCurrent) {
                    renderer._invalidateSegmentCache();
                    const curObj = renderer.objectsData[renderer.currentObjectName];
                    const maxIdx = curObj && curObj.frames ? Math.max(0, curObj.frames.length - 1) : 0;
                    renderer.setFrame(renderer.currentFrame >= 0 ? Math.min(renderer.currentFrame, maxIdx) : maxIdx);
                }
                // Invalidate shadow cache since new frames may have different geometry
                renderer._invalidateShadowCache();
                renderer.lastShadowRotationMatrix = null;

                // Update UI once after all frames added
                renderer.updateUIControls();

                // Update PAE container visibility once at end
                if (window.Heatmap) {
                    window.Heatmap.syncToDrawn(renderer);
                }

                // Update scatter plot if frames were added (may have scatter data) -
                // ONCE PER DRAWN FRAME, not once per add(). A refresh rebuilds every
                // point and redraws them all, and this ran it twice an add (the
                // visibility call refreshes again): O(frames) per add(), which a
                // sampler streaming one add() a step turns quadratic. Several adds
                // landing between two frames now cost one refresh.
                if (renderer.scatterRenderer && renderer.currentObjectName) {
                    scheduleScatterRefresh();
                }

                // Trigger render to update shadows and display new frame
                if (!renderer.isPlaying) {
                    renderer.render('handleIncrementalStateUpdate');
                }
            }
        }

        // Apply changed metadata fields
        if (changedMetadataByObject) {
            const metaImpact = { rerender: false, reload: false };

            for (const [objectName, changedFieldsRaw] of Object.entries(changedMetadataByObject)) {
                const obj = renderer.objectsData[objectName];
                if (!obj) continue;
                const changedFields = filterObjectMetaBySeq(objectName, changedFieldsRaw, seq);
                if (!changedFields) continue;

                // ONE APPLIER, shared with handleReplaceFrame.
                applyMetadataToObject(obj, changedFields, metaImpact);

                // ...and the one thing the shared applier cannot do, because it
                // does not know which object is on screen
                if (changedFields.scatter_config
                        && objectName === renderer.currentObjectName
                        && renderer.scatterRenderer) {
                    renderer.updateScatterData(objectName);
                    renderer.updateScatterContainerVisibility();
                }

                // Only apply rotation/center for newly created objects
                if (newlyCreatedObjects.has(objectName)) {
                    if (changedFields.rotation_matrix && obj.viewerState) {
                        obj.viewerState.rotation = changedFields.rotation_matrix;
                        metaImpact.rerender = true;
                    }
                    if (changedFields.center && obj.viewerState) {
                        obj.viewerState.center = changedFields.center;
                        metaImpact.rerender = true;
                    }
                }
            }

            // Invalidate caches and reload frame only when topology/color metadata changed;
            // material-only updates (opacity / camera metadata) reuse segment & geometry caches.
            if (metaImpact.reload) {
                renderer._invalidateSegmentCache();
                renderer.setFrame(renderer.currentFrame);
            } else if (metaImpact.rerender) {
                renderer.render('handleIncrementalStateUpdate-material');
            }
        }

        // ...AND WHAT IS THE VIEWER'S RATHER THAN AN OBJECT'S. Last, because a slab
        // is fitted to residues and those residues have to be loaded first. The key
        // is read rather than its value's truth: `{clip: null}` is Python turning
        // the slab OFF, and an absent block is Python not mentioning it.
        if (viewerBlock && 'shown_objects' in viewerBlock && allowViewerFieldSeq('shown_objects', seq)) {
            applyShownObjects(viewerBlock.shown_objects);
        }
        if (viewerBlock && 'clip' in viewerBlock && allowViewerFieldSeq('clip', seq)) {
            applyClipSelector(viewerBlock.clip);
        }
        // ...AND THE ORIENTATION LAST, because it frames what is on screen and the
        // line above may have just changed that. Unlike the other two this is an
        // ACTION rather than a state: it carries a nonce so the same request asked
        // for twice arrives twice, where an unchanged clip is not resent at all.
        if (viewerBlock && viewerBlock.sidechains && allowViewerFieldSeq('sidechains', seq)) {
            applySidechainRequests(viewerBlock.sidechains);
        }
        if (viewerBlock && 'focus' in viewerBlock && allowViewerFieldSeq('focus', seq)) {
            applyFocus(viewerBlock.focus);
        }
        // ...and which view is in which slot (parts/slots.js) - a standing choice,
        // so order does not matter to it: a map named before it exists takes its
        // slot when it arrives.
        // null is "automatic again", which setSlots reads as a reset - the pair
        // that used to be spelled out here.
        if (viewerBlock && 'slots' in viewerBlock && renderer._slots && allowViewerFieldSeq('slots', seq)) {
            renderer.setSlots(viewerBlock.slots || null);
        }
        // ...and the PLUGINS' payloads (parts/plugins.js): {name: entry}, only the
        // ones that changed. An entry without `payloads` keeps what the viewer has
        // - an option changed, and the mesh it applies to was not re-sent. A
        // `source` is a plugin this page has never had: in Colab every output is
        // its own iframe, so the update cannot carry it as a <script> of its own,
        // and it is run here, in the viewer's document, before its payload binds.
        if (viewerBlock && viewerBlock.plugins) {
            applyPluginBlock(viewerBlock.plugins, seq);
        }
        if (viewerBlock && viewerBlock.orient && allowViewerFieldSeq('orient', seq)) {
            applyOrientRequest(viewerBlock.orient);
        }
    };

    function applyPluginBlock(block, seq) {
        const P = window.py2dmolPlugins;
        if (!P || !P.setPayload || !block || typeof block !== 'object') return;
        for (const name of Object.keys(block)) {
            const entry = block[name] || {};
            const freshMeta = allowViewerFieldSeq('plugin:' + name, seq);
            // Python sends the source only when this page has not had THAT source:
            // the first time, or after register_plugin was given new code. Run it
            // either way - register() ignores a copy it already has. Source uses
            // its own seq watermark so a late initial cell still registers the
            // plugin without letting an older cell overwrite a newer source.
            if (entry.source && allowViewerFieldSeq('plugin:' + name + ':source', seq)) {
                try {
                    const el = document.createElement('script');
                    el.setAttribute('data-py2dmol-plugin', name);
                    el.textContent = entry.source;
                    document.head.appendChild(el);
                } catch (err) {
                    console.error('py2Dmol: plugin "' + name + '" could not be loaded:', err);
                }
            }
            const hasPayloads = Array.isArray(entry.payloads);
            if (!freshMeta && !hasPayloads) continue;
            const data = {};
            if (freshMeta) {
                data.options = entry.options || {};
                data.version = entry.version;
                data.apiVersion = entry.apiVersion;
            }
            if (hasPayloads) {
                data.payloads = entry.payloads;
                if (Number.isInteger(entry.payloads_from) && entry.payloads_from >= 0) {
                    data.payloadsFrom = entry.payloads_from;
                } else if (!freshMeta) {
                    data.payloadsFrom = 0;
                }
            }
            P.setPayload(renderer, name, data);
        }
    }

    // 12c. Handle replace-frame updates (overwrite latest frame)
    /**
     * Handle replace-frame updates from Python replace() calls.
     *
     * Always replaces the LAST frame (or adds if no frames exist).
     *
     * @param {Object} frame - Frame data to replace with (coords, plddts, chains, etc.)
     * @param {Object} [meta={}] - Metadata (color, contacts, bonds, scatter_config)
     * @param {string|null} [objectName=null] - Target object name (defaults to current)
     * @param {number|null} [seq=null] - Sequence number for deduplication
     *
     * Behavior:
     *   - Removes LAST frame and adds new one
     *   - If no frames exist, simply adds the new frame
     *   - Builds trajectory incrementally as replace() is called
     *
     * Frame Processing:
     *   - Uses renderer.addFrame() to ensure proper validation and data processing
     *   - Updates _lastPlddtFrame and _lastPaeFrame tracking correctly
     *   - Maintains shadow cache invalidation
     *
     * @see handleIncrementalStateUpdate For add() operations (always appends)
     */
    const handleReplaceFrame = (frame, meta = {}, objectName = null, seq = null) => {
        let isOutOfOrder = false;
        if (typeof seq === 'number') {
            if (seq <= baseSeq || appliedSeqs.has(seq)) return;
            appliedSeqs.add(seq);
            isOutOfOrder = seq < lastIncrementalSeq;
            if (seq > lastIncrementalSeq) lastIncrementalSeq = seq;
        }

        const objName = objectName || renderer.currentObjectName || Object.keys(renderer.objectsData)[0] || '0';

        if (!renderer.objectsData[objName]) {
            renderer.addObject(objName);
        }
        const obj = renderer.objectsData[objName];

        const prepared = prepareNotebookFrame(frame);
        const existingOps = frameOpsByObj[objName];
        const prevOpSeq = (existingOps && existingOps.length > 0)
            ? existingOps[existingOps.length - 1].endSeq
            : baseSeq;
        const needCausalReplay = typeof seq === 'number' && (
            isOutOfOrder
            || !!hasOooHistoryByObj[objName]
            || hasSeqGapBefore(prevOpSeq, seq)
        );
        if (needCausalReplay) {
            hasOooHistoryByObj[objName] = true;
            Object.defineProperty(prepared, '_liveSeq', {
                value: seq,
                configurable: true,
                writable: true,
            });
            insertFrameOp(objName, { seq, endSeq: seq, kind: 'replace', frame: prepared });
            replayObjFrames(objName);
        } else {
            renderer.replaceFrame(prepared, objName);
            const targetIdx = obj.frames.length > 0 ? obj.frames.length - 1 : 0;
            if (typeof seq === 'number' && obj.frames[targetIdx]) {
                Object.defineProperty(obj.frames[targetIdx], '_liveSeq', {
                    value: seq,
                    configurable: true,
                    writable: true,
                });
                insertFrameOp(objName, { seq, endSeq: seq, kind: 'replace', frame: prepared });
            }
        }

        // Apply metadata using helper
        const filteredMeta = filterObjectMetaBySeq(objName, meta, seq);
        if (filteredMeta) applyMetadataToObject(obj, filteredMeta);


        renderer._invalidateShadowCache();
        renderer.lastShadowRotationMatrix = null;

        if (renderer.currentObjectName === objName) {
            if (renderer.scatterRenderer) {
                renderer.updateScatterData(objName);
                renderer.updateScatterContainerVisibility();
            }
            // replace() swaps coordinates while object, frame index and length
            // all stay the same, so the cartoon caches must be cleared by hand:
            // their key cannot see the difference.
            renderer._invalidateSegmentCache();
            renderer.setFrame(obj.frames.length > 0 ? obj.frames.length - 1 : 0);
        }
    };

    // 12c. Mailbox-based incremental delivery (single-slot, overwrite-only)
    const mailboxId = `py2dmol_live_${viewerId}`;
    let mailboxSeq = baseSeq;

    const processMailbox = () => {
        const node = document.getElementById(mailboxId);
        if (!node) return;

        const seqAttr = node.getAttribute('data-seq');
        if (seqAttr !== null && seqAttr !== '') {
            const attrSeq = Number(seqAttr);
            if (Number.isFinite(attrSeq) && attrSeq <= mailboxSeq) return;
        }

        const raw = node.textContent || '';
        if (!raw.trim()) return;

        let payload;
        try {
            payload = JSON.parse(raw);
        } catch (e) {
            console.error('py2Dmol mailbox JSON parse error', e);
            return;
        }

        const seq = typeof payload.seq === 'number' ? payload.seq : -1;
        if (seq <= mailboxSeq) return;
        mailboxSeq = seq;

        if (payload.frame && !payload.frames) {
            handleReplaceFrame(payload.frame, payload.meta || {}, payload.object || null, seq);
            return;
        }

        const frames = payload.frames || payload.new_frames || {};
        const meta = payload.meta || payload.changed_meta || {};
        handleIncrementalStateUpdate(frames, meta, seq, payload.viewer || null);
    };

    const mailboxEntry = {
        mailboxId,
        container: containerElement,
        renderer,
        wasConnected: !!(containerElement && containerElement.isConnected),
        autoDispose: config.autoDispose !== false,
        autoDisposeGraceMs: (typeof config.autoDisposeGraceMs === 'number'
            && Number.isFinite(config.autoDisposeGraceMs)
            && config.autoDisposeGraceMs >= 0) ? config.autoDisposeGraceMs : DEFAULT_AUTO_DISPOSE_GRACE_MS,
        disposeTimer: null,
        processMailbox,
    };
    const pageHub = _getPageHub(containerElement ? containerElement.ownerDocument : document);
    if (pageHub) {
        pageHub.register(mailboxEntry);
        renderer._onDispose(() => pageHub.unregister(mailboxEntry));
    } else {
        processMailbox();
    }

    // 13. Expose Public API
    // Use viewerId parameter passed to function
    if (viewerId) {
        window.py2dmol_viewers[viewerId] = {
            handleIncrementalStateUpdate, // Primary: Memory-efficient incremental state updates
            handleReplaceFrame,
            renderer // Expose the renderer instance for external access
        };

        // BroadcastChannel for cross-iframe communication.
        //
        // COLAB PUTS EVERY CELL OUTPUT IN ITS OWN IFRAME, so the object registered
        // just above is invisible to the script an add() writes and the direct call
        // in it does nothing. This channel is the only way the two meet.
        try {
            const channel = new BroadcastChannel(`py2dmol_${viewerId}`);
            const thisInstanceId = 'viewer_' + Math.random().toString(36).substring(2, 15);

            // THE REPLAY WINDOW. BroadcastChannel does not retain: a cell output
            // that posted its frames before this viewer's channel was open lost
            // them for good. On a notebook REOPEN that is the normal case, not an
            // edge - every output iframe loads at once and the viewer's is half a
            // megabyte against an update cell's kilobyte.
            //
            // So the viewer announces itself and the update cells post again (see
            // _send_incremental_update in viewer.py). They arrive in whatever order
            // the iframes happen to run, so during the 800 ms replay window messages
            // are held and sorted by seq before delivery. Outside the window nothing
            // is held and a live stream pays nothing: appliedSeqs deduplicates
            // already-applied updates (e.g. Jupyter direct call followed by its
            // broadcast copy), and causal op-log replay handles late out-of-order
            // updates. NotebookPublisher emits contiguous +1 sequence numbers
            // (show() takes seq 1).
            const REPLAY_MS = 800;
            let replayUntil = 0;
            let replayHeld = [];
            let replayTimer = null;
            // The channel closes with the viewer, and what the window holds is dropped.
            renderer._onDispose(() => { channel.close(); clearTimeout(replayTimer); replayHeld = []; });
            const drainReplay = () => {
                replayTimer = null;
                const held = replayHeld.sort((a, b) => a.seq - b.seq);
                replayHeld = [];
                for (const m of held) {
                    if (renderer._disposed) break;
                    try {
                        m.apply();
                    } catch (err) {
                        console.error('py2Dmol BroadcastChannel replay error', err);
                    }
                }
            };
            const deliver = (seq, apply) => {
                if (renderer._disposed) return;
                const now = performance.now();
                if (now >= replayUntil) {
                    try {
                        apply();
                    } catch (err) {
                        console.error('py2Dmol BroadcastChannel replay error', err);
                    }
                    return;
                }
                replayHeld.push({ seq: typeof seq === 'number' ? seq : -1, apply });
                if (!replayTimer) replayTimer = setTimeout(drainReplay, replayUntil - now);
            };

            // Install handler BEFORE announcing viewerReady so synchronous or
            // fast-peer replays never arrive before onmessage is attached.
            channel.onmessage = (event) => {
                if (!event || !event.data || typeof event.data !== 'object') return;
                const { operation, args, sourceInstanceId, seq } = event.data;

                // Ignore messages from this viewer instance (avoid echo)
                if (sourceInstanceId === thisInstanceId) return;
                if (!Array.isArray(args)) return;

                if (operation === 'incrementalStateUpdate') {
                    // Unpack new frames and changed metadata from args
                    // ...and the viewer-level block, which older cell outputs
                    // replayed from a saved notebook simply do not carry.
                    const [newFramesByObject, changedMetadataByObject, viewerBlock] = args;
                    deliver(seq, () => handleIncrementalStateUpdate(
                        newFramesByObject, changedMetadataByObject, seq,
                        viewerBlock || null));
                } else if (operation === 'replaceFrame') {
                    const [frame, metaArg, objectName] = args;  // persistence no longer needed
                    deliver(seq, () => handleReplaceFrame(frame, metaArg, objectName, seq));
                }
            };

            // Announce, and hold whatever the announcement shakes loose
            replayUntil = performance.now() + REPLAY_MS;
            channel.postMessage({
                operation: 'viewerReady',
                sourceInstanceId: thisInstanceId
            });
        } catch (e) {
            // BroadcastChannel not supported
        }

    } else {
        console.error("py2dmol: viewer_id not found in config. Cannot register API.");
    }
}
