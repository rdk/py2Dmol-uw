// ============================================================================
// src/cartoon/paintgl_draw.js
// ----------------------------
// AI Context: RESIDENT MESH UPLOAD, HULL, OCCLUSION, DRAWRESIDENT & DRAWINK
// Extracted from src/cartoon/paintgl.js via the shared _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLDraw = function (_h) {

function makeResident(faces, scale, prm, lines, ribCap) {
    const P0 = prm || _h.defaultParams();
    // INVARIANT: THREE GROUPS, AND EACH ONE CHANGES FOR ITS OWN REASONS.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l2781-three-groups-and-each-one-c
    let g0 = null, g1 = null, g2 = null;
    const nF = faces.length;
    for (let fi = 0; fi < nF; fi++) {
        const f = faces[fi];
        const g = f.disc ? 1 : (f.stick ? (f.sc ? 2 : 1) : 0);
        if (g === 0) {
            if (g0 !== null) g0.push(f);
        } else {
            if (g0 === null) g0 = faces.slice(0, fi);
            if (g === 1) (g1 || (g1 = [])).push(f);
            else (g2 || (g2 = [])).push(f);
        }
    }
    const groups = [g0 || faces, g1 || [], g2 || []];
    // 🔴 WHETHER THE SIDE CHAINS ARE STATIONED IS NEEDED BEFORE THE LOOP, NOT
    // AFTER IT. It used to be read where the parts are concatenated, which is
    // past the point where each part is BUILT - and the build has to know,
    // because a stationed face's outward normal comes from its station's frame
    // rather than from the winding. See the SM offset below.
    const stationedSide = (groups[2].length > 0 && !!groups[2][0].stationed);
    const RB = _h._DBG.rebuild || {};
    const t0 = performance.now();

    // ...and the same question for the side chains, asked once: the table has
    // to cover the ribbon AND them, since it describes them in that order.
    // 🔴 EXACTLY THE FACES THE TABLE WILL BE ACCEPTED FOR, and not "at least".
    // installStations takes a table only when it describes no more faces than
    // the rows it is handed (the ribbon's, and the stationed side group's after
    // them); a table can describe MORE - a ligand's sticks carry stations and are
    // counted by it, yet build into the `other` group, which is not a prefix of
    // the mesh - and then it is refused. Skipping the rows on "at least" left
    // that frame with a refused table and no rows to draw the ribbon from:
    // hemoglobin loaded after another structure came up as outlines and nothing
    // else, for good. The skip and the install now ask the same question.
    const sideRowsUnused = stationedSide && _h.stationDraw
        && _h.stationCoverCount === groups[0].length + groups[2].length
        && !(typeof window !== 'undefined' && _h._DBG.stationRowCheck);
    // ...the two that are worth keeping, each against a hash of its own faces
    const parts = [];
    for (let g = 0; g < 3; g++) {
        const face = groups[g];
        // CONTACTS RIDE WITH `other`: they are strokes rather than faces, and
        // they change when the contacts change, which is not when a side chain
        // does.
        const ln = (g === 1) ? lines : null;
        if (g === 2 && !face.length) {
            parts.push({
                count: 0, rad: 0, scale, centroids: _h.EMPTY_FILL,
                fill: _h.EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0,
                hasContacts: false, bytes: 0,
            });
            continue;
        }
        if (g === 2) {                      // always rebuilt: it is the change
            parts.push(_h.buildMeshPart(face, scale, P0, ln,
                sideRowsUnused, sideRowsUnused ? groups[0].length : 0));
            continue;
        }
        if (g === 1 && !face.length && (!ln || !ln.length)) {
            RB.otherReused = !_h.otherPart;
            _h.otherPart = null;
            parts.push({
                count: 0, rad: 0, scale, centroids: _h.EMPTY_FILL,
                fill: _h.EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0,
                hasContacts: false, bytes: 0,
            });
            continue;
        }
        const slot = g === 0 ? _h.ribbonPart : _h.otherPart;
        // 🔴 THE RIBBON'S INSTANCE ROWS ARE NOT DRAWN WHEN THE TABLE COVERS IT.
        // drawResident issues part 0 from the station buffer, so the 48 floats
        // a face contributes here are built, uploaded and never read. The test
        // is exact rather than hopeful: the table was made from this frame's
        // prims and says how many faces it describes, and it has to be every
        // one of them - a table covering a prefix leaves the rest to be drawn
        // from these rows.
        // 🔴 AND THE ROW CHECK FORCES THEM TO BE BUILT, or it compares a thing
        // with itself. With the rows skipped, makeResidentStations takes the
        // face-derived path - and the check's "other" derivation is that same
        // path, so it would agree perfectly while proving nothing. The flag is
        // tests/station_rows.py's alone.
        const rowsUnused = (g === 0) && _h.stationDraw
            && _h.stationCoverCount === face.length + (stationedSide ? groups[2].length : 0) && face.length > 0   // exactly what installStations will accept: see sideRowsUnused
            && !(typeof window !== 'undefined' && _h._DBG.stationRowCheck);
        // ...and the cache is keyed on it, because a part built without its
        // rows must never be handed to a frame that will draw them.
        if (g === 0 && typeof window !== 'undefined') {
            _h._DBG.ribbonRowsSkipped = (_h._DBG.ribbonRowsSkipped || 0)
                + (rowsUnused ? 1 : 0);
            _h._DBG.ribbonRowsBuilt = (_h._DBG.ribbonRowsBuilt || 0)
                + (rowsUnused ? 0 : 1);
        }
        const hasRibCap = (g === 0 && ribCap && ribCap.pieceCount > 0 && !rowsUnused);
        const totalFaceN = hasRibCap ? (ribCap.faceCount + face.length) : face.length;
        const canKeep = rowsUnused || (totalFaceN * _h.FILL_BYTES <= _h.MESH_KEEP_MAX_BYTES && !(hasRibCap && face.length > 0));
        const lKey = (g === 1) ? _h.linesKeyOf(ln) : 0;
        const extraKey = lKey ^ (rowsUnused ? 0x5bf03635 : 0);
        const hdrHash = canKeep ? _h._ribbonHdrHash(totalFaceN, P0) : 0;
        const mayHitSlot = !!(slot && canKeep && slot.nF === totalFaceN && slot.scale === scale
            && slot.hdrHash === hdrHash && slot.extraKey === extraKey);
        const hash = mayHitSlot
            ? (((hasRibCap ? _h._ribHashFromCollector(ribCap, scale, hdrHash) : _h.ribbonHashOf(face, scale, P0)) ^ extraKey) >>> 0)
            : 0;
        let part = (mayHitSlot && slot.hash === hash) ? slot.part : null;
        const cameFromCache = !!part;
        if (g === 0) {
            RB.ribbonReused = cameFromCache;
            if (typeof window !== 'undefined') {
                if (cameFromCache) _h._DBG.sidechainBuilds = (_h._DBG.sidechainBuilds || 0) + 1;
                else _h._DBG.ribbonBuilds = (_h._DBG.ribbonBuilds || 0) + 1;
            }
        }
        if (g === 1) RB.otherReused = cameFromCache;
        if (!part) {
            if (hasRibCap) {
                const ribPart0 = _h.buildRibbonMeshFromCollector(ribCap, scale, P0, (canKeep && face.length === 0) ? hdrHash : undefined);
                if (face.length > 0) {
                    const arrowPart = _h.buildMeshPart(face, scale, P0, ln, false, 0, undefined);
                    part = {
                        subparts: [ribPart0, arrowPart],
                        count: ribPart0.count + arrowPart.count,
                        rad: Math.max(ribPart0.rad, arrowPart.rad),
                        scale: ribPart0.scale,
                        centroids: _h.EMPTY_FILL,
                        fill: _h.EMPTY_FILL,
                        edges: null,
                        edgeSrc: null,
                        edgeCount: ribPart0.edgeCount + arrowPart.edgeCount,
                        hasContacts: !!(ribPart0.hasContacts || arrowPart.hasContacts),
                        bytes: ribPart0.bytes + arrowPart.bytes,
                        _ribHash: 0,
                    };
                } else {
                    part = ribPart0;
                }
            } else {
                part = _h.buildMeshPart(face, scale, P0, ln, rowsUnused, 0, canKeep ? hdrHash : undefined);
            }
            if (g === 0) {
                _h._DBG.mrRibbon = Object.assign({}, _h._DBG.mrPhase);
                _h._DBG.edgeStatsRibbon = Object.assign({}, _h._DBG.edgeStats);
            }
            const finalHash = canKeep ? ((part._ribHash ^ extraKey) >>> 0) : 0;
            const keep = (canKeep && part.bytes <= _h.MESH_KEEP_MAX_BYTES)
                ? { hash: finalHash, part, nF: totalFaceN, scale, hdrHash, extraKey }
                : null;
            if (g === 0) _h.ribbonPart = keep; else _h.otherPart = keep;
        } else {
            if (face.length > 0) _h.patchPalette(part, face, RB);
        }
        parts.push(part);
    }
    // ...and the ribbon's own faces, for the station rows. The fifteen static
    // floats a station row carries are all facesOf's - the colour and the three
    // flag words - so they can be read off the face instead of lifted out of a
    // 48-float instance row that the station path never draws. Kept only while
    // that path is on, for the same reason stationFillRows is.
    _h.stationFillFaces = _h.stationDraw ? (stationedSide ? groups[0].concat(groups[2]) : groups[0]) : null;
    RB.nRibbon = groups[0].length;
    RB.nOther = groups[1].length;
    RB.nSide = groups[2].length;
    RB.stickMs = +(performance.now() - t0).toFixed(1);
    const orderedParts = stationedSide ? [parts[0], parts[2], parts[1]] : parts;
    // 🔴 WHICH SPAN IS WHICH DEPENDS ON THIS, AND ONE READER DID NOT KNOW.
    // The mesh is ribbon, SIDE CHAINS, other when the table covers the side
    // chains too, and ribbon, other, side chains when it does not - so a span
    // index means two different parts. refreshSticksFrom read span 0 as "what
    // the stations cover" and spans 1 and 2 as "the sticks to rebuild", which
    // is only the second layout. See the note there.
    _h.residentStationedSide = stationedSide;
    return _h.installParts(orderedParts, scale);
}

function patchPalette(part, face, RB) {
    if (!part.fill || !part.fill.length) return;
    const ff32 = new Float32Array(part.fill.buffer, part.fill.byteOffset, part.fill.length);
    let patched = 0;
    for (let i = 0; i < face.length; i++) {
        const want = face[i].pal === undefined ? -1 : face[i].pal;
        const at = i * _h.FILL_STRIDE + _h.FILL_PAL_AT;
        if (ff32[at] !== want) { ff32[at] = want; patched++; }
    }
    if (RB) RB.palPatched = (RB.palPatched || 0) + patched;
}

function _appendPartEdgeSrc(src, edSrc, so, faceBase) {
    for (let i = 0; i < src.length; i += _h.ED_SRC) {
        const oa = src[i]; const ob = src[i + 1];
        const fa = src[i + 2]; const fb = src[i + 3];
        edSrc[so++] = oa < 0 ? -1 : oa + faceBase * 12;
        edSrc[so++] = ob < 0 ? -1 : ob + faceBase * 12;
        edSrc[so++] = fa < 0 ? -1 : fa + faceBase;
        edSrc[so++] = fb < 0 ? -1 : fb + faceBase;
        edSrc[so++] = src[i + 4];
        edSrc[so++] = src[i + 5];
        edSrc[so++] = src[i + 6];
    }
    return so;
}

function installParts(parts, scale) {
    let nFill = 0; let nEdge = 0; let nCen = 0; let count = 0;
    let rad = 0; let hasContacts = false; let edges = 0;
    let tailRadius = 0;
    let fillParts = 0; let onlyFillPart = null;
    let cenParts = 0; let onlyCenPart = null;
    for (let gi = 0; gi < parts.length; gi += 1) {
        const p = parts[gi];
        count += p.count;
        edges += p.edgeCount;
        if (p.rad > rad) rad = p.rad;
        if (gi > 0 && p.rad > tailRadius) tailRadius = p.rad;
        if (p.hasContacts) hasContacts = true;
        const sp = p.subparts;
        if (sp) {
            for (let si = 0; si < sp.length; si += 1) {
                const q = sp[si];
                if (q.fill.length > 0) { fillParts++; onlyFillPart = q; nFill += q.fill.length; }
                if (q.centroids.length > 0) { cenParts++; onlyCenPart = q; nCen += q.centroids.length; }
                if (q.edges && q.edges.length > 0) nEdge += q.edges.length;
            }
        } else {
            if (p.fill.length > 0) { fillParts++; onlyFillPart = p; nFill += p.fill.length; }
            if (p.centroids.length > 0) { cenParts++; onlyCenPart = p; nCen += p.centroids.length; }
            if (p.edges && p.edges.length > 0) nEdge += p.edges.length;
        }
    }
    // Allocate fresh GL handles whenever the previous live buffers are retained in meshCache.
    _h.activeCacheEntry = null;
    if (!_h.buf3 || _h.isCachedHandle('glFillBuf', _h.buf3)) _h.buf3 = _h.trackGL(_h.gl.createBuffer());
    if (!nEdge && _h.isCachedHandle('glEdgeBuf', _h.bufInk)) _h.bufInk = null;
    if (_h.palTex && _h.isCachedHandle('glPalTex', _h.palTex)) {
        _h.palTex = null; _h.palW = 0; _h.palH = 0; _h.appPalSig = '';
    }
    const singleFill = (fillParts === 1);
    const singleCen = (cenParts === 1 && !_h.stationDraw);
    const glFillReady = _h.isLiveGL(_h.buf3);
    const useSubFill = !singleFill && glFillReady && nFill > 65536
        && typeof _h.gl.bufferSubData === 'function'
        && !_h.stationDraw && !_h._DBG.gpuDiag && !_h._DBG.meshDigest;
    const fill = (singleFill || useSubFill) ? (singleFill ? onlyFillPart.fill : null) : new Uint32Array(nFill);
    const cen = singleCen ? onlyCenPart.centroids : new Float32Array(nCen);
    if (useSubFill) {
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf3);
        _h.gl.bufferData(_h.gl.ARRAY_BUFFER, nFill * 4, _h.gl.STATIC_DRAW);
    }
    let fo = 0; let co = 0;
    _h.residentPartSpans = [];
    let eSpan = 0; let fBase = 0;
    for (let gi = 0; gi < parts.length; gi++) {
        const p = parts[gi];
        const fo0 = fo; const co0 = co; const eo0 = eSpan;
        const sp = p.subparts;
        if (sp) {
            for (let si = 0; si < sp.length; si += 1) {
                const q = sp[si];
                if (q.fill.length) {
                    if (useSubFill) _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, fo * 4, q.fill);
                    else if (!singleFill) fill.set(q.fill, fo);
                    fo += q.fill.length;
                }
                if (!singleCen && q.centroids.length) cen.set(q.centroids, co);
                co += q.centroids.length;
                eSpan += q.edges ? q.edges.length : 0;
            }
        } else {
            if (p.fill.length) {
                if (useSubFill) _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, fo * 4, p.fill);
                else if (!singleFill) fill.set(p.fill, fo);
                fo += p.fill.length;
            }
            if (!singleCen && p.centroids.length) cen.set(p.centroids, co);
            co += p.centroids.length;
            eSpan += p.edges ? p.edges.length : 0;
        }
        _h.residentPartSpans.push({
            fillAt: fo0, fillLen: fo - fo0,
            cenAt: co0, cenLen: co - co0,
            edgeAt: eo0, edgeLen: eSpan - eo0,
            count: p.count, faceBase: fBase,
        });
        fBase += p.count;
    }
    if (!useSubFill) {
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf3);
        _h.gl.bufferData(_h.gl.ARRAY_BUFFER, fill, _h.gl.STATIC_DRAW);
    }
    // THE INSTANCE ROWS, FOR A CONSUMER THAT WANTS TO CHECK THEM. Behind the
    // same flag as __faces, because it is the whole mesh - 1.3 MB on a
    // mid-sized protein - and pinning that for the life of the page is what
    // the note on __gpuDiag above is about.
    //
    // 🔴 docs/archive/PERF_NOTES.md SAYS __fillHash AND __edgeHash WERE KEPT. They
    // were not: nothing in src/ has defined either for some time, and two
    // comments in this file were written against them on the strength of that
    // sentence. What is here is the array itself, which is strictly more than
    // a hash and is what a tolerance comparison needs.
    if (_h._DBG.gpuDiag) _h._DBG.fill = _h._unpackFillRows(fill);
    // ...and kept for the station path, which needs the row it lifts its flags
    // and colours out of. Only while that path is switched on: it is the whole
    // mesh, 1.3 MB on a mid-sized protein, and pinning it for everyone to hold
    // a copy nobody reads is what the note on __gpuDiag above is about.
    // 🔴 THE RIBBON PART'S OWN ROWS, NOT THE CONCATENATION. This was the
    // combined fill, which worked only because the ribbon is the first part in
    // it - and stops working the moment the ribbon contributes NO rows, which
    // is what happens when the station table covers it. The combined array is
    // then the TAIL's rows, and reading the table's fifteen floats out of them
    // gave a ligand's colour to a ribbon face: 18.2% of the frame on a
    // structure with side chains, and the table refusing on anything with a
    // tail at all. An empty array here now means exactly what it should - the
    // ribbon's rows were never built.
    _h.stationFillRows = _h.stationDraw ? (parts[0] ? (parts[0].subparts ? fill.subarray(0, _h.residentPartSpans[0].fillLen) : parts[0].fill) : fill) : null;

    let ed = null;
    let edSrc = null;
    let glEdgeReady = !nEdge;
    if (nEdge) {
        if (!_h.bufInk || _h.isCachedHandle('glEdgeBuf', _h.bufInk)) _h.bufInk = _h.trackGL(_h.gl.createBuffer());
        glEdgeReady = _h.isLiveGL(_h.bufInk);
        let edgeParts = 0; let onlyEdgePart = null; let anyEdgeSrc = false;
        for (let gi = 0; gi < parts.length; gi++) {
            const p = parts[gi];
            if (!p) continue;
            const sp = p.subparts;
            if (sp) {
                for (let si = 0; si < sp.length; si += 1) {
                    const q = sp[si];
                    if (q && q.edges && q.edges.length) { edgeParts++; onlyEdgePart = q; }
                    if (q && q.edgeSrc) anyEdgeSrc = true;
                }
            } else {
                if (p.edges && p.edges.length) { edgeParts++; onlyEdgePart = p; }
                if (p.edgeSrc) anyEdgeSrc = true;
            }
        }
        const useSubEdge = edgeParts > 1 && !anyEdgeSrc && glEdgeReady && nEdge > 65536
            && typeof _h.gl.bufferSubData === 'function'
            && !_h._DBG.gpuDiag && !_h._DBG.meshDigest && !_h._DBG.edgeCapture;
        if (edgeParts === 1 && !anyEdgeSrc) {
            ed = onlyEdgePart.edges;
            _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
            _h.gl.bufferData(_h.gl.ARRAY_BUFFER, ed, _h.gl.STATIC_DRAW);
        } else {
            if (useSubEdge) {
                _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
                _h.gl.bufferData(_h.gl.ARRAY_BUFFER, nEdge * 4, _h.gl.STATIC_DRAW);
            } else {
                ed = new Uint32Array(nEdge);
                edSrc = anyEdgeSrc ? new Int32Array(nEdge / _h.ED_FLOATS * _h.ED_SRC).fill(-1) : null;
            }
            let eo = 0;
            let so = 0;
            let faceBase = 0;
            for (let gi = 0; gi < parts.length; gi++) {
                const p = parts[gi];
                const sp = p.subparts;
                if (sp) {
                    for (let si = 0; si < sp.length; si += 1) {
                        const q = sp[si];
                        if (q.edges) {
                            if (useSubEdge) { if (q.edges.length) _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, eo * 4, q.edges); }
                            else ed.set(q.edges, eo);
                            eo += q.edges.length;
                            if (edSrc && q.edgeSrc) so = _h._appendPartEdgeSrc(q.edgeSrc, edSrc, so, faceBase);
                            else if (edSrc) so += (q.edges.length / _h.ED_FLOATS) * _h.ED_SRC;
                        }
                        faceBase += q.count;
                    }
                } else {
                    if (p.edges) {
                        if (useSubEdge) { if (p.edges.length) _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, eo * 4, p.edges); }
                        else ed.set(p.edges, eo);
                        eo += p.edges.length;
                        if (edSrc && p.edgeSrc) so = _h._appendPartEdgeSrc(p.edgeSrc, edSrc, so, faceBase);
                        else if (edSrc) so += (p.edges.length / _h.ED_FLOATS) * _h.ED_SRC;
                    }
                    faceBase += p.count;
                }
            }
            if (!useSubEdge) {
                _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
                _h.gl.bufferData(_h.gl.ARRAY_BUFFER, ed, _h.gl.STATIC_DRAW);
            }
        }
    }
    // ...kept, so the station path can rewrite the outline without rebuilding
    // the adjacency. Nothing else reads them.
    _h.residentEdges = ed && edSrc ? { ed, edSrc } : null;
    // ...and a COPY of them for the harness, which needs two builds side by
    // side in one process and cannot use these: `residentEdges` is replaced by
    // the next build and `ed` is the very buffer the refresh writes through.
    // Only while the flag is set - it is the whole outline, megabytes on a
    // large structure. See tests/station_edges.py.
    if (_h._DBG.edgeCapture) {
        _h._DBG.edgeCaptured = ed && edSrc
            ? { ed: _h._unpackEdgeRows(ed), edSrc: Int32Array.from(edSrc) }
            : null;
    }
    // ASKED OF THE WHOLE MESH, not of each part. They are kept and dropped
    // together - a mesh restored with its fills and without its outline is not
    // a mesh - so a fill just under the cap and an outline just over it must
    // not leave one of them pinned for a restore that can never happen.
    // Release duplicate CPU float arrays once uploaded into resident GL VBOs;
    // keep `ed` only when `edSrc` is present for station-table edge updates.
    const fillByteLen = nFill * 4;
    const edgeByteLen = nEdge * 4;
    const meshBytes = fillByteLen + edgeByteLen;
    const hold = _h.keepArrays && meshBytes <= _h.MESH_KEEP_MAX_BYTES;
    _h.lastFillBytes = (hold || glFillReady) ? fillByteLen : 0;
    _h.lastEdgeBytes = (hold || (nEdge && glEdgeReady)) ? edgeByteLen : 0;
    _h.lastFill = (hold && !glFillReady) ? fill : null;
    _h.lastEdges = (hold && (!glEdgeReady || edSrc)) ? ed : null;
    _h.edgeCount = edges;
    _h.residentHasContacts = hasContacts;

    if (_h._DBG.meshDigest) {
        const rowHash = (arr, stride) => {
            let acc = 0;
            for (let i = 0; i + stride <= arr.length; i += stride) {
                let h = 2166136261 >>> 0;
                for (let k = 0; k < stride; k++) {
                    const q = Math.round(arr[i + k] * 100) | 0;
                    h ^= q & 255; h = Math.imul(h, 16777619) >>> 0;
                    h ^= (q >>> 8) & 255; h = Math.imul(h, 16777619) >>> 0;
                    h ^= (q >>> 16) & 255; h = Math.imul(h, 16777619) >>> 0;
                }
                acc = (acc + h) >>> 0;
            }
            return acc;
        };
        const uFill = _h._unpackFillRows(fill);
        const uEd = ed ? _h._unpackEdgeRows(ed) : null;
        _h._DBG.meshDigest = { fill: rowHash(uFill, 48), fillN: uFill.length / 48,
            edges: uEd ? rowHash(uEd, 19) : 0, edgeN: uEd ? uEd.length / 19 : 0 };
    }

    // one texel per residue, sized to the structure (deferred to applyResidueOpacity in renderApp)
    if (!_h._deferVisAllocToApply) _h.ensureVisTexture(_h.resMap && _h.resMap.nBase ? _h.resMap.nBase : 1);
    // WHERE THE COLOURS COME FROM is the consumer's business: the harness has a
    // colour-scheme dropdown, the app has a five-level hierarchy it has already
    // resolved. Both hand over a function, and recolour() calls the same one -
    // which is what makes a colour change a texture upload and not a rebuild.
    if (_h.paletteSource) _h.setPalette(_h.paletteSource());
    _h.srCache = null; _h.srKey = '';
    _h.resident = { count, zMin: -rad, zMax: rad, scale, centroids: cen };
    // ...and what of that radius is NOT the ribbon, kept for the correction
    // that follows installStations. The station table describes the ribbon
    // alone, and the depth range still has to hold a side chain that reaches
    // further out than the backbone.
    _h.resident.tailRad = tailRadius;
    return _h.resident;
}

function canBuildCentroidHull() {
    const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    if (now - _h.hullBudgetResetMs >= 8) {
        _h.hullBudgetResetMs = now;
        _h.hullBuildBudget = 2;
    }
    if (_h.hullBuildBudget <= 0) return false;
    _h.hullBuildBudget--;
    return true;
}

function invalidateShadeRange(animated) {
    _h.activeCacheEntry = null;
    _h.srCache = null;
    _h.srKey = '';
    if (_h.resident) {
        _h.resident._srCache = null;
        _h.resident.hull = undefined;
        if (animated) _h.resident.hullAnimated = true;
    }
}

function buildCentroidHull(cen) {
    const nFloats = cen ? cen.length : 0;
    const nPts = (nFloats / 3) | 0;
    if (nPts <= 384) return null;

    const idxMin = new Int32Array(13);
    const idxMax = new Int32Array(13);
    const valMin = new Float64Array(13).fill(Infinity);
    const valMax = new Float64Array(13).fill(-Infinity);
    for (let i = 0, p = 0; i < nPts; i++, p += 3) {
        const x = cen[p], y = cen[p + 1], z = cen[p + 2];
        if (!(x === x && y === y && z === z)) continue;
        const xpy = x + y, xmy = x - y;
        const xzp = x + z, xzm = x - z, yzp = y + z, yzm = y - z;
        const d9 = xpy + z, d10 = xpy - z, d11 = xmy + z, d12 = xmy - z;
        if (x < valMin[0]) { valMin[0] = x; idxMin[0] = i; } if (x > valMax[0]) { valMax[0] = x; idxMax[0] = i; }
        if (y < valMin[1]) { valMin[1] = y; idxMin[1] = i; } if (y > valMax[1]) { valMax[1] = y; idxMax[1] = i; }
        if (z < valMin[2]) { valMin[2] = z; idxMin[2] = i; } if (z > valMax[2]) { valMax[2] = z; idxMax[2] = i; }
        if (xpy < valMin[3]) { valMin[3] = xpy; idxMin[3] = i; } if (xpy > valMax[3]) { valMax[3] = xpy; idxMax[3] = i; }
        if (xmy < valMin[4]) { valMin[4] = xmy; idxMin[4] = i; } if (xmy > valMax[4]) { valMax[4] = xmy; idxMax[4] = i; }
        if (xzp < valMin[5]) { valMin[5] = xzp; idxMin[5] = i; } if (xzp > valMax[5]) { valMax[5] = xzp; idxMax[5] = i; }
        if (xzm < valMin[6]) { valMin[6] = xzm; idxMin[6] = i; } if (xzm > valMax[6]) { valMax[6] = xzm; idxMax[6] = i; }
        if (yzp < valMin[7]) { valMin[7] = yzp; idxMin[7] = i; } if (yzp > valMax[7]) { valMax[7] = yzp; idxMax[7] = i; }
        if (yzm < valMin[8]) { valMin[8] = yzm; idxMin[8] = i; } if (yzm > valMax[8]) { valMax[8] = yzm; idxMax[8] = i; }
        if (d9 < valMin[9]) { valMin[9] = d9; idxMin[9] = i; } if (d9 > valMax[9]) { valMax[9] = d9; idxMax[9] = i; }
        if (d10 < valMin[10]) { valMin[10] = d10; idxMin[10] = i; } if (d10 > valMax[10]) { valMax[10] = d10; idxMax[10] = i; }
        if (d11 < valMin[11]) { valMin[11] = d11; idxMin[11] = i; } if (d11 > valMax[11]) { valMax[11] = d11; idxMax[11] = i; }
        if (d12 < valMin[12]) { valMin[12] = d12; idxMin[12] = i; } if (d12 > valMax[12]) { valMax[12] = d12; idxMax[12] = i; }
    }
    const dx = valMax[0] - valMin[0], dy = valMax[1] - valMin[1], dz = valMax[2] - valMin[2];
    const diag = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(diag > 1e-9)) return null;
    const eps = 1e-6 * diag;

    const seeds = [];
    for (let k = 0; k < 13; k++) {
        const a = idxMin[k], b = idxMax[k];
        if (seeds.indexOf(a) < 0) seeds.push(a);
        if (seeds.indexOf(b) < 0) seeds.push(b);
    }
    if (seeds.length < 4) return null;

    const p6 = [idxMin[0], idxMax[0], idxMin[1], idxMax[1], idxMin[2], idxMax[2]];
    let i0 = p6[0], i1 = p6[1], bestD2 = -1;
    for (let a = 0; a < 6; a++) {
        const ia = p6[a], ax = cen[ia * 3], ay = cen[ia * 3 + 1], az = cen[ia * 3 + 2];
        for (let b = a + 1; b < 6; b++) {
            const ib = p6[b];
            const ddx = cen[ib * 3] - ax, ddy = cen[ib * 3 + 1] - ay, ddz = cen[ib * 3 + 2] - az;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 > bestD2) { bestD2 = d2; i0 = ia; i1 = ib; }
        }
    }
    if (!(bestD2 > eps * eps)) return null;
    const p0x = cen[i0 * 3], p0y = cen[i0 * 3 + 1], p0z = cen[i0 * 3 + 2];
    const abx = cen[i1 * 3] - p0x, aby = cen[i1 * 3 + 1] - p0y, abz = cen[i1 * 3 + 2] - p0z;
    const ab2 = abx * abx + aby * aby + abz * abz;
    let i2 = -1, bestLineD2 = -1;
    for (let si = 0; si < seeds.length; si++) {
        const ic = seeds[si];
        if (ic === i0 || ic === i1) continue;
        const vx = cen[ic * 3] - p0x, vy = cen[ic * 3 + 1] - p0y, vz = cen[ic * 3 + 2] - p0z;
        const cx = aby * vz - abz * vy, cy = abz * vx - abx * vz, cz = abx * vy - aby * vx;
        const ld2 = (cx * cx + cy * cy + cz * cz) / ab2;
        if (ld2 > bestLineD2) { bestLineD2 = ld2; i2 = ic; }
    }
    if (i2 < 0 || !(bestLineD2 > eps * eps)) return null;
    const acx = cen[i2 * 3] - p0x, acy = cen[i2 * 3 + 1] - p0y, acz = cen[i2 * 3 + 2] - p0z;
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(nLen > 1e-12 * diag * diag)) return null;
    nx /= nLen; ny /= nLen; nz /= nLen;
    const pd = nx * p0x + ny * p0y + nz * p0z;
    let i3 = -1, bestAbsDist = -1, bestSigned = 0;
    for (let si = 0; si < seeds.length; si++) {
        const id = seeds[si];
        if (id === i0 || id === i1 || id === i2) continue;
        const dist = nx * cen[id * 3] + ny * cen[id * 3 + 1] + nz * cen[id * 3 + 2] - pd;
        const ad = Math.abs(dist);
        if (ad > bestAbsDist) { bestAbsDist = ad; i3 = id; bestSigned = dist; }
    }
    if (i3 < 0 || !(bestAbsDist > eps)) {
        for (let id = 0; id < nPts; id++) {
            if (id === i0 || id === i1 || id === i2) continue;
            const dist = nx * cen[id * 3] + ny * cen[id * 3 + 1] + nz * cen[id * 3 + 2] - pd;
            const ad = Math.abs(dist);
            if (ad > bestAbsDist) { bestAbsDist = ad; i3 = id; bestSigned = dist; }
        }
        if (i3 < 0 || !(bestAbsDist > eps)) return null;
    }
    if (bestSigned > 0) { const t = i1; i1 = i2; i2 = t; }

    const faces = [];
    function makeFace(a, b, c) {
        const ax = cen[a * 3], ay = cen[a * 3 + 1], az = cen[a * 3 + 2];
        const ux = cen[b * 3] - ax, uy = cen[b * 3 + 1] - ay, uz = cen[b * 3 + 2] - az;
        const vx = cen[c * 3] - ax, vy = cen[c * 3 + 1] - ay, vz = cen[c * 3 + 2] - az;
        let fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
        const fl = Math.sqrt(fnx * fnx + fny * fny + fnz * fnz);
        if (!(fl > 1e-18)) return null;
        fnx /= fl; fny /= fl; fnz /= fl;
        return { a, b, c, nx: fnx, ny: fny, nz: fnz, d: fnx * ax + fny * ay + fnz * az, dead: false, pts: null };
    }
    const f0 = makeFace(i0, i1, i2), f1 = makeFace(i0, i3, i1);
    const f2 = makeFace(i1, i3, i2), f3 = makeFace(i2, i3, i0);
    if (!f0 || !f1 || !f2 || !f3) return null;
    faces.push(f0, f1, f2, f3);

    const live = [0, 1, 2, 3];
    const visIdx = [];
    const visEdges = new Set();
    const horizon = [];
    const orphaned = [];

    function stepApex(pIdx, epsVis, reassign) {
        const px = cen[pIdx * 3], py = cen[pIdx * 3 + 1], pz = cen[pIdx * 3 + 2];
        visIdx.length = 0;
        for (let li = 0; li < live.length; li++) {
            const f = faces[live[li]];
            if (f.nx * px + f.ny * py + f.nz * pz - f.d > epsVis) visIdx.push(li);
        }
        if (!visIdx.length) return true;
        visEdges.clear();
        horizon.length = 0;
        orphaned.length = 0;
        for (let k = 0; k < visIdx.length; k++) {
            const f = faces[live[visIdx[k]]];
            visEdges.add(f.a * 4294967296 + f.b);
            visEdges.add(f.b * 4294967296 + f.c);
            visEdges.add(f.c * 4294967296 + f.a);
        }
        for (let k = 0; k < visIdx.length; k++) {
            const f = faces[live[visIdx[k]]];
            if (!visEdges.has(f.b * 4294967296 + f.a)) horizon.push(f.a, f.b);
            if (!visEdges.has(f.c * 4294967296 + f.b)) horizon.push(f.b, f.c);
            if (!visEdges.has(f.a * 4294967296 + f.c)) horizon.push(f.c, f.a);
            f.dead = true;
            if (f.pts) {
                for (let m = 0; m < f.pts.length; m++) orphaned.push(f.pts[m]);
                f.pts = null;
            }
        }
        if (horizon.length < 6) {
            for (let k = 0; k < visIdx.length; k++) faces[live[visIdx[k]]].dead = false;
            return true;
        }
        for (let k = visIdx.length - 1; k >= 0; k--) {
            const li = visIdx[k];
            const last = live.pop();
            if (li < live.length) live[li] = last;
        }
        const newStart = faces.length;
        for (let hi = 0; hi < horizon.length; hi += 2) {
            const nf = makeFace(horizon[hi], horizon[hi + 1], pIdx);
            if (!nf) return false;
            const nfi = faces.length;
            faces.push(nf);
            live.push(nfi);
        }
        if (reassign && orphaned.length) {
            const nEnd = faces.length;
            for (let m = 0; m < orphaned.length; m++) {
                const op = orphaned[m];
                if (op === pIdx) continue;
                const ox = cen[op * 3], oy = cen[op * 3 + 1], oz = cen[op * 3 + 2];
                let bf = -1, bd = eps;
                for (let fi = newStart; fi < nEnd; fi++) {
                    const nf = faces[fi];
                    const dist = nf.nx * ox + nf.ny * oy + nf.nz * oz - nf.d;
                    if (dist > bd) { bd = dist; bf = fi; }
                }
                if (bf >= 0) {
                    if (!faces[bf].pts) faces[bf].pts = [];
                    faces[bf].pts.push(op);
                }
            }
        }
        return true;
    }

    for (let si = 0; si < seeds.length; si++) {
        const s = seeds[si];
        if (s === i0 || s === i1 || s === i2 || s === i3) continue;
        if (!stepApex(s, eps, false)) return null;
    }

    const fCountInit = live.length;
    const fnx = new Float64Array(fCountInit), fny = new Float64Array(fCountInit);
    const fnz = new Float64Array(fCountInit), fd = new Float64Array(fCountInit);
    for (let li = 0; li < fCountInit; li++) {
        const f = faces[live[li]];
        fnx[li] = f.nx; fny[li] = f.ny; fnz[li] = f.nz; fd[li] = f.d + eps;
    }
    const cx = (cen[i0 * 3] + cen[i1 * 3] + cen[i2 * 3] + cen[i3 * 3]) * 0.25;
    const cy = (cen[i0 * 3 + 1] + cen[i1 * 3 + 1] + cen[i2 * 3 + 1] + cen[i3 * 3 + 1]) * 0.25;
    const cz = (cen[i0 * 3 + 2] + cen[i1 * 3 + 2] + cen[i2 * 3 + 2] + cen[i3 * 3 + 2]) * 0.25;
    let rIn = Infinity;
    for (let li = 0; li < fCountInit; li++) {
        const dIn = -(fnx[li] * cx + fny[li] * cy + fnz[li] * cz - fd[li]);
        if (dIn < rIn) rIn = dIn;
    }
    const rIn2 = rIn > 0 ? (rIn * 0.999) * (rIn * 0.999) : 0;

    for (let i = 0, p = 0; i < nPts; i++, p += 3) {
        const x = cen[p], y = cen[p + 1], z = cen[p + 2];
        const rx = x - cx, ry = y - cy, rz = z - cz;
        if (rx * rx + ry * ry + rz * rz <= rIn2) continue;
        let bf = -1, bd = 0;
        for (let li = 0; li < fCountInit; li++) {
            const dist = fnx[li] * x + fny[li] * y + fnz[li] * z - fd[li];
            if (dist > bd) { bd = dist; bf = live[li]; }
        }
        if (bf >= 0) {
            if (!faces[bf].pts) faces[bf].pts = [];
            faces[bf].pts.push(i);
        }
    }

    const work = [];
    for (let li = 0; li < live.length; li++) {
        const fi = live[li];
        if (faces[fi].pts && faces[fi].pts.length) work.push(fi);
    }
    let wi = 0, steps = 0;
    while (wi < work.length) {
        const fi = work[wi++];
        const f = faces[fi];
        if (f.dead || !f.pts || !f.pts.length) continue;
        if (++steps > 4096) return null;
        const pts = f.pts;
        let apex = -1, bestD = eps;
        for (let k = 0; k < pts.length; k++) {
            const idx = pts[k];
            const dist = f.nx * cen[idx * 3] + f.ny * cen[idx * 3 + 1] + f.nz * cen[idx * 3 + 2] - f.d;
            if (dist > bestD) { bestD = dist; apex = idx; }
        }
        if (apex < 0) { f.pts = null; continue; }
        const newStart = faces.length;
        if (!stepApex(apex, eps * 0.25, true)) return null;
        for (let j = newStart; j < faces.length; j++) {
            if (faces[j].pts && faces[j].pts.length) work.push(j);
        }
    }

    const hullSet = new Set();
    for (let li = 0; li < live.length; li++) {
        const f = faces[live[li]];
        hullSet.add(f.a); hullSet.add(f.b); hullSet.add(f.c);
    }
    if (hullSet.size < 4 || hullSet.size * 1.1 >= nPts) return null;
    const out = new Float32Array(hullSet.size * 3);
    let oi = 0;
    for (const idx of hullSet) {
        out[oi++] = cen[idx * 3];
        out[oi++] = cen[idx * 3 + 1];
        out[oi++] = cen[idx * 3 + 2];
    }
    return out;
}

function shadeRange() {
    if (!_h.resident || !_h.resident.centroids) return [_h.resident ? _h.resident.zMin : -1,
        _h.resident ? _h.resident.zMax : 1];
    const R = _h.viewRot;
    const a = R[2][0]; const b = R[2][1]; const d = R[2][2];
    const rc = _h.resident.count;
    if (_h.resident._srCache && _h.resident._srA === a && _h.resident._srB === b
        && _h.resident._srD === d && _h.resident._srCount === rc) {
        return _h.resident._srCache;
    }
    let pts = _h.resident.hull;
    if (pts === undefined) {
        if (_h.resident._srSeen && !_h.resident.hullAnimated
            && _h.resident.centroids.length > 384 * 3 && _h.canBuildCentroidHull()) {
            pts = _h.buildCentroidHull(_h.resident.centroids);
            _h.resident.hull = pts;
        } else {
            _h.resident._srSeen = true;
            pts = null;
        }
    }
    const c = pts || _h.resident.centroids;
    let lo = Infinity; let hi = -Infinity;
    for (let i = 0; i < c.length; i += 3) {
        const z = a * c[i] + b * c[i + 1] + d * c[i + 2];
        if (z < lo) lo = z;
        if (z > hi) hi = z;
    }
    if (!(hi > lo)) { lo = _h.resident.zMin; hi = _h.resident.zMax; }
    const res = _h.resident._srCache || [lo, hi];
    res[0] = lo; res[1] = hi;
    _h.resident._srCache = res;
    _h.resident._srA = a;
    _h.resident._srB = b;
    _h.resident._srD = d;
    _h.resident._srCount = rc;
    _h.srCache = res;
    _h.srKey = 'v';
    return res;
}

function invalidateFbo(target, attachments) {
    if (_h.gl && typeof _h.gl.invalidateFramebuffer === 'function' && attachments && attachments.length) {
        _h.gl.invalidateFramebuffer(target, attachments);
    }
}

function runOcclusion(cv, o) {
    // UNITS 4 AND 5, NOT 0 AND 1. The callers leave their own textures bound
    // on the low units - the cartoon reads its visibility map on 0 and its
    // palette on 1 - and this pass ran between those binds and the draw that
    // uses them. On 0 and 1 it left the depth field where the visibility map
    // should be and the raw occlusion where the palette should be: half the
    // drawing turned white and the density knob did nothing, because the damage
    // was in the palette rather than in the shadow.
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo);
        _h.setActiveViewport(0, 0, _h.activeW, _h.activeH);
        _h.gl.disable(_h.gl.DEPTH_TEST); _h.gl.depthMask(false);
        _h.ensureOccProgs(false);
        _h.gl.useProgram(_h.progAO);
        if (!_h.aoLocs || _h.aoLocs.prog !== _h.progAO) {
            _h.aoLocs = {
                prog: _h.progAO,
                uZTex: _h.uLoc(_h.progAO, 'uZTex'),
                uTexel: _h.uLoc(_h.progAO, 'uTexel'),
                uUVMax: _h.uLoc(_h.progAO, 'uUVMax'),
                uScale: _h.uLoc(_h.progAO, 'uScale'),
                uPersp: _h.uLoc(_h.progAO, 'uPersp'),
                uFL: _h.uLoc(_h.progAO, 'uFL'),
                uShadowCut: _h.uLoc(_h.progAO, 'uShadowCut'),
                uShadowMax: _h.uLoc(_h.progAO, 'uShadowMax'),
                uTintCut: _h.uLoc(_h.progAO, 'uTintCut'),
                uTintMax: _h.uLoc(_h.progAO, 'uTintMax'),
                uStrength: _h.uLoc(_h.progAO, 'uStrength'),
                uIntensity: _h.uLoc(_h.progAO, 'uIntensity'),
                uDensity: _h.uLoc(_h.progAO, 'uDensity'),
                uSelfBias: _h.uLoc(_h.progAO, 'uSelfBias'),
                uBlurAOTex: null,
                uBlurZTex: null,
                uBlurTexel: null,
                uBlurUVMax: null,
                blurProg: null,
            };
        }
        _h.gl.activeTexture(_h.gl.TEXTURE4);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.zTex);
        _h.gl.uniform1i(_h.aoLocs.uZTex, 4);
        _h.gl.uniform2f(_h.aoLocs.uTexel, 1 / _h.occTexW, 1 / _h.occTexH);
        _h.gl.uniform2f(_h.aoLocs.uUVMax,
            (_h.activeW - 0.5) / _h.occTexW, (_h.activeH - 0.5) / _h.occTexH);
        _h.gl.uniform1f(_h.aoLocs.uScale, o.scale);
        _h.gl.uniform1f(_h.aoLocs.uPersp, _h.isPersp() ? 1 : 0);
        _h.gl.uniform1f(_h.aoLocs.uFL, _h.focalLength());
        // The 2D renderer's own numbers: cutoff 2.0 x the reference bond and an
        // offset 2.5 x it for the shadow, 0.5 x / 2.5 x for the tint.
        const refLen = 3.8;
        _h.gl.uniform1f(_h.aoLocs.uShadowCut, refLen * 2.0);
        _h.gl.uniform1f(_h.aoLocs.uShadowMax, refLen * 2.0 + refLen * 2.5);
        _h.gl.uniform1f(_h.aoLocs.uTintCut, refLen * 0.5);
        _h.gl.uniform1f(_h.aoLocs.uTintMax, refLen * 0.5 + refLen * 2.5);
        _h.gl.uniform1f(_h.aoLocs.uStrength, o.strength);
        _h.gl.uniform1f(_h.aoLocs.uIntensity, o.intensity);
        // The areal density the kernel is scaled by: a calibrated constant now
        // rather than a measurement - see buildTube for the six-structure sweep
        // that says the measurement was the thing making structures disagree -
        // with tubeAOGain as the knob on top of it.
        _h.gl.uniform1f(_h.aoLocs.uDensity, o.density);
        // A sample less than about a tube's radius nearer is the SAME tube's
        // own bulge, not something in front of it. Without this every capsule
        // shades its own rim and the flat segments come out looking moulded.
        _h.gl.uniform1f(_h.aoLocs.uSelfBias, o.selfBias);
        const tmA = _h.tmStart('2-ao');
        _h.gl.drawArrays(_h.gl.TRIANGLES, 0, 3);
        _h.tmEnd(tmA);

        // RESOLVE: the 4x4 box that matches the interleaved rotation.
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo2);
        _h.setActiveViewport(0, 0, _h.activeW, _h.activeH);
        _h.gl.useProgram(_h.progBlur);
        if (_h.aoLocs.blurProg !== _h.progBlur) {
            _h.aoLocs.blurProg = _h.progBlur;
            _h.aoLocs.uBlurAOTex = _h.uLoc(_h.progBlur, 'uAOTex');
            _h.aoLocs.uBlurZTex = _h.uLoc(_h.progBlur, 'uZTex');
            _h.aoLocs.uBlurTexel = _h.uLoc(_h.progBlur, 'uTexel');
            _h.aoLocs.uBlurUVMax = _h.uLoc(_h.progBlur, 'uUVMax');
        }
        _h.gl.activeTexture(_h.gl.TEXTURE5);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.aoTex);
        _h.gl.uniform1i(_h.aoLocs.uBlurAOTex, 5);
        _h.gl.activeTexture(_h.gl.TEXTURE4);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.zTex);
        _h.gl.uniform1i(_h.aoLocs.uBlurZTex, 4);
        _h.gl.uniform2f(_h.aoLocs.uBlurTexel, 1 / _h.occTexW, 1 / _h.occTexH);
        _h.gl.uniform2f(_h.aoLocs.uBlurUVMax,
            (_h.activeW - 0.5) / _h.occTexW, (_h.activeH - 0.5) / _h.occTexH);
        const tmB = _h.tmStart('3-blur');
        _h.gl.drawArrays(_h.gl.TRIANGLES, 0, 3);
        _h.tmEnd(tmB);
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo);
        _h.invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.COLOR_ATTACHMENT0]);
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.zFbo);
        _h.invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.COLOR_ATTACHMENT0]);
}

function shadowUniforms(g) {
    if (g.__py2dmolShadow) return;
    g.__py2dmolShadow = true;
    const owner = new WeakMap();
    const getLoc = g.getUniformLocation.bind(g);
    g.getUniformLocation = (p, name) => {
        const loc = getLoc(p, name);
        if (loc) owner.set(loc, [p, String(name).replace(/\[0\]$/, '')]);
        return loc;
    };
    for (const k of _h.UNIFORM_SETTERS) {
        const f = g[k];
        if (typeof f !== 'function') continue;
        g[k] = function (loc) {
            f.apply(g, arguments);
            if (!_h.stationDraw || !_h.progStations) return;
            const o = loc && owner.get(loc);
            if (!o || o[0] !== _h.progStations) return;
            let m = _h.uniformShadow.get(o[0]);
            if (!m) _h.uniformShadow.set(o[0], m = new Map());
            const args = Array.prototype.slice.call(arguments, 1);
            if (args.length >= 2 && args[1] && typeof args[1].slice === 'function' && ArrayBuffer.isView(args[1])) {
                args[1] = args[1].slice();
            }
            m.set(o[1], [f, args]);
        };
    }
}

function mirrorUniforms(src, dst) {
    if (dst && dst._uc) dst._uc.fill(NaN);
    const n = _h.gl.getProgramParameter(src, _h.gl.ACTIVE_UNIFORMS);
    const shadow = (typeof window !== 'undefined' && _h._DBG.mirrorReadback)
        ? null : _h.uniformShadow.get(src);
    _h.gl.useProgram(dst);
    for (let i = 0; i < n; i += 1) {
        const info = _h.gl.getActiveUniform(src, i);
        if (!info) continue;
        const name = info.name.replace(/\[0\]$/, '');
        const to = _h.uLoc(dst, name);
        if (!to) continue;                   // dst may not use it; that is fine
        let v;
        if (shadow) {
            const rec = shadow.get(name);
            if (rec) { rec[0].call(_h.gl, to, ...rec[1]); continue; }
            v = _h.UNIFORM_ZERO[info.type];
            if (v === undefined) continue;
        } else {
            const from = _h.uLoc(src, name);
            if (!from) continue;
            v = _h.gl.getUniform(src, from);
        }
        switch (info.type) {
        case _h.gl.FLOAT: _h.gl.uniform1f(to, v); break;
        case _h.gl.FLOAT_VEC2: _h.gl.uniform2fv(to, v); break;
        case _h.gl.FLOAT_VEC3: _h.gl.uniform3fv(to, v); break;
        case _h.gl.FLOAT_VEC4: _h.gl.uniform4fv(to, v); break;
        case _h.gl.FLOAT_MAT3: _h.gl.uniformMatrix3fv(to, false, v); break;
        case _h.gl.FLOAT_MAT4: _h.gl.uniformMatrix4fv(to, false, v); break;
        case _h.gl.INT:
        case _h.gl.BOOL:
        case _h.gl.SAMPLER_2D:
        case _h.gl.SAMPLER_CUBE: _h.gl.uniform1i(to, v); break;
        default: break;
        }
    }
}

function drawResident(cv, prm, prmAO) {
    const P0 = prm || _h.defaultParams();
    if (P0.ortho !== undefined) _h.setOrtho(P0.ortho);
    if (!_h.resident) return;              // nothing built yet; the caller builds
    const wantAO = !!prmAO && _h.ensureOcc(_h.activeW, _h.activeH);
    if (_h.stationDraw && _h.residentStations && !_h.residentStations.stale) _h.ensureStationProg();
    // 🔴 ONE DRAW PATH, TWO WAYS OF FEEDING IT. The station program is the same
    // shader reading its geometry from a texture instead of from the instance
    // row (see VS3D_STATIONS), so everything below - the AO prepass, the ink,
    // the forty-odd uniforms - is identical and must not be forked. Only the
    // program handle and the attribute binding differ.
    // 🔴 AND ONLY WHILE THE TABLE IS CURRENT. A rebuild replaces the mesh and
    // leaves the stations describing the frame before it; drawing from them
    // then puts a correct picture's flags and colours on the previous frame's
    // geometry. Measured at 18.8% of pixels the first time a rebuild followed a
    // decline. The rebuild marks them stale and the draw falls back until a
    // caller installs again.
    const useStations = !!(_h.stationDraw && _h.progStations && _h.residentStations
        && !_h.residentStations.stale);
    const useClean = !useStations && _h.canUseCleanCartoon(wantAO);
    _h.ensureCartoonProgs(!!(P0.ink || _h.residentHasContacts), useClean);
    const activeClean = useClean && !_h.cleanProgsFailed && !!_h.prog3Clean;
    const P = useStations ? _h.progStations : (activeClean ? _h.prog3Clean : _h.prog3);
    // WHICH OF THE TWO PROGRAMS DREW, for a probe. They are different shaders
    // over different buffers, and a frame that falls back to the fill program
    // draws the ribbon from rows the station path does not build.
    if (typeof window !== 'undefined') {
        _h._DBG.drawProgram = useStations ? 'stations' : 'fill';
        _h._DBG.drawStale = _h.residentStations ? !!_h.residentStations.stale : null;
    }
    _h.gl.useProgram(P);
    const dstFbo = _h.layerTargetFbo || null;
    const dstVX = dstFbo ? 0 : _h.activeVX;
    const dstVY = dstFbo ? 0 : _h.activeVY;
    const dstToScreen = !dstFbo;
    if (dstFbo) _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, dstFbo);
    _h.setActiveViewport(dstVX, dstVY, _h.activeW, _h.activeH, dstToScreen);
    _h.gl.enable(_h.gl.DEPTH_TEST);
    _h.gl.depthFunc(_h.gl.LESS);
    if (!_h.composeKeepFrame) {
        _h.clearToPaper();
        _h.gl.clearDepth(1.0);
        _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | _h.gl.DEPTH_BUFFER_BIT);
    }
    const stride = (useStations ? _h.STATION_ROW : _h.FILL_STRIDE) * 4;
    const ul = _h.getPDrawULocs(P);
    const activeVbo = useStations ? _h.residentStations.buf : _h.buf3;
    let activeVao = null;
    if (useStations) {
        activeVao = _h.getOrCreateVAO(P, activeVbo, () => {
            const bindVaoAttr = (name, size, off) => {
                const l = _h.aLoc(P, name);
                if (l < 0) return;
                _h.gl.enableVertexAttribArray(l);
                _h.gl.vertexAttribPointer(l, size, _h.gl.FLOAT, false, stride, off);
                _h.gl.vertexAttribDivisor(l, 1);
            };
            bindVaoAttr('aStation', 1, 0); bindVaoAttr('aSurf', 1, 4); bindVaoAttr('aPiece', 1, 8);
            bindVaoAttr('aBase', 3, 12);
            bindVaoAttr('aFlags0', 4, 24); bindVaoAttr('aFlags1', 4, 40); bindVaoAttr('aFlags2', 4, 56);
        });
    } else {
        activeVao = _h.getOrCreateVAO(P, activeVbo, () => _h.bindPackedFillVAO(P, 0));
    }
    if (useStations) {
        _h.gl.activeTexture(_h.gl.TEXTURE4);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.residentStations.stationTex);
        _h.gl.uniform1i(ul.uStations, 4);
        _h.gl.uniform1f(ul.uStationW, _h.residentStations.stationW);
        _h.gl.activeTexture(_h.gl.TEXTURE5);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.residentStations.pieceTex);
        _h.gl.uniform1i(ul.uPieces, 5);
        _h.gl.uniform1f(ul.uPieceW, _h.residentStations.pieceW);
        _h.gl.activeTexture(_h.gl.TEXTURE0);
    }
    const R = _h.currentRot();
    _h.gl.uniformMatrix3fv(ul.uRot, false, _h.setRotMat3(R));
    _h.setU2f(P, 56, ul.uSize, _h.activeW, _h.activeH);
    _h.setU2f(P, 58, ul.uViewportOrg, dstVX, dstVY);
    const dzprog3 = _h.shiftZ();
    let zr3 = _h.composeZ || [_h.resident.zMin + dzprog3, _h.resident.zMax + dzprog3];
    if (!_h.composeZ && P0.layerZPad) zr3 = P0.layerZPad(zr3);
    _h.activeZRange = zr3;
    _h.gl.uniform2f(ul.uZRange, zr3[0], zr3[1]);
    _h.gl.uniform3f(ul.uShift,
        _h.viewShift[0], _h.viewShift[1], _h.viewShift[2]);
    if (P0.depthFloor < 1) {
        const sr = _h.shadeRange();
        _h.setU2f(P, 62, ul.uShadeRange, sr[0] + dzprog3, sr[1] + dzprog3);
    } else {
        _h.setU2f(P, 62, ul.uShadeRange, 0, 1);
    }
    _h.setU1f(P, 60, ul.uScale, _h.drawScale());
    _h.uploadClip(P, _h.drawScale());
    _h.setU1f(P, 21, ul.uPersp, _h.isPersp() ? 1 : 0);
    _h.setU1f(P, 22, ul.uFL, _h.focalLength());
    _h.setU1f(P, 23, ul.uShowRibbon, _h.showRibbon ? 1 : 0);
    _h.setU1f(P, 24, ul.uShowSticks, _h.showSticks ? 1 : 0);
    _h.setU1f(P, 45, ul.uDiscInk, P0.ink ? P0.inkWidth * _h.pixelRatio : 0);
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
    _h.setU1i(P, 25, ul.uVis, 0);
    _h.setU1f(P, 53, ul.uVisW, (_h.visTex && _h.visData && !_h.visData._isDefaultSolid) ? _h.visW : 0);
    _h.setU1f(P, 54, ul.uVisN, (_h.resMap && _h.resMap.nBase) ? _h.resMap.nBase : 1);
    _h.uploadStateUniforms(P, (prm && prm.renderer) || _h.appOwner, false);
    _h.gl.activeTexture(_h.gl.TEXTURE1);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.palTex);
    _h.setU1i(P, 26, ul.uPal, 1);
    _h.setU1f(P, 55, ul.uPalW, _h.palTex ? _h.palW : 0);
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.setU1f(P, 28, ul.uFlatCull, P0.flatCull ? 1 : 0);
    _h.setU3f(P, 29, ul.uPaper, _h.PAPER[0], _h.PAPER[1], _h.PAPER[2]);
    const sp = P0;
    _h.bindPaper(P, cv, sp.pencil);
    _h.setU1f(P, 32, ul.uShadeAmt, sp.shadeAmt);
    _h.setU1f(P, 33, ul.uInnerShade, sp.innerShade);
    _h.setU1f(P, 34, ul.uTintK0, sp.tintK0);
    _h.setU1f(P, 35, ul.uTintK1, sp.tintK1);
    _h.setU1f(P, 36, ul.uHiGain, sp.hiGain);
    _h.setU1f(P, 37, ul.uKnee, sp.knee);
    _h.setU1f(P, 38, ul.uStickKnee, sp.stickKnee);
    _h.setU1f(P, 39, ul.uDepthFloor, sp.depthFloor);
    _h.setU1f(P, 40, ul.uCel, sp.cel);
    _h.setU1f(P, 41, ul.uExact, sp.exact ? 1 : 0);
    _h.setTimerOn((typeof window !== 'undefined' && _h._DBG.gpuTimers === true));
    if (!activeVao) _h.gl.bindBuffer(_h.gl.ELEMENT_ARRAY_BUFFER, _h.quadIdx);

    if (wantAO) {
        const tmZ = _h.tmStart('c0-prepass');
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.zFbo);
        _h.setActiveViewport(0, 0, _h.activeW, _h.activeH);
        _h.setU2f(P, 58, ul.uViewportOrg, 0, 0);
        _h.gl.enable(_h.gl.DEPTH_TEST); _h.gl.depthMask(true);
        _h.gl.clearColor(-1e9, 0, 0, 1);       // -1e9 is "no surface here"
        _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | _h.gl.DEPTH_BUFFER_BIT);
        _h.setU1f(P, 42, ul.uZOnly, 1);
        _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0,
            _h.capInstances(useStations ? _h.residentStations.count : _h.resident.count));
        _h.setU1f(P, 42, ul.uZOnly, 0);
        _h.tmEnd(tmZ);
        if (activeVao) _h.gl.bindVertexArray(null);
        _h.invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.DEPTH_ATTACHMENT]);
        _h.runOcclusion(cv, prmAO);
        _h.gl.activeTexture(_h.gl.TEXTURE0);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
        _h.gl.activeTexture(_h.gl.TEXTURE1);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.palTex);
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, dstFbo);
        _h.setActiveViewport(dstVX, dstVY, _h.activeW, _h.activeH, dstToScreen);
        _h.setU2f(P, 58, ul.uViewportOrg, dstVX, dstVY);
        _h.gl.enable(_h.gl.DEPTH_TEST); _h.gl.depthMask(true);
        _h.gl.useProgram(P);
        if (activeVao) _h.gl.bindVertexArray(activeVao);
        _h.gl.activeTexture(_h.gl.TEXTURE3);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.aoTex2);
        _h.setU1i(P, 27, ul.uAOTex, 3);
        _h.gl.uniform2f(ul.uSizeF, _h.activeW, _h.activeH);
        _h.gl.uniform2f(ul.uAOTexel, 1 / _h.occTexW, 1 / _h.occTexH);
        _h.gl.uniform2f(ul.uAOUVMax,
            (_h.activeW - 0.5) / _h.occTexW, (_h.activeH - 0.5) / _h.occTexH);
    } else {
        _h.setU1f(P, 42, ul.uZOnly, 0);
    }
    _h.setU1f(P, 43, ul.uUseAO, wantAO ? 1 : 0);
    _h.setU1f(P, 44, ul.uAOAmt, wantAO && prmAO ? (typeof prmAO.amount === 'number' ? prmAO.amount : 0.8) : 0);

    const tmS = _h.tmStart('c1-surfaces');
    _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0,
        _h.capInstances(useStations ? _h.residentStations.count : _h.resident.count));
    _h.tmEnd(tmS);
    if (useStations && _h.residentStations.count < _h.resident.count) {
        const tailSpan = _h.residentPartSpans && _h.residentPartSpans[_h.residentStationedSide ? 2 : 1];
        const restAt = (tailSpan ? tailSpan.fillAt : _h.residentStations.count * _h.FILL_STRIDE) * 4;
        if (!_h.prog3) _h.ensureCartoonProgs(false, false);
        _h.gl.useProgram(_h.prog3);
        _h.getOrCreateVAO('rest:' + restAt, _h.buf3, () => _h.bindPackedFillVAO(_h.prog3, restAt));
        _h.mirrorUniforms(P, _h.prog3);
        _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0,
            _h.resident.count - _h.residentStations.count);
        if (restAt !== _h.residentStations.count * _h.FILL_BYTES) {
            _h._DBG.tailSpanDiffered = (_h._DBG.tailSpanDiffered || 0) + 1;
        }
        _h.gl.bindVertexArray(null);
        _h.gl.useProgram(P);
    } else if (activeVao) {
        _h.gl.bindVertexArray(null);
    }
    if (sp.ink || _h.residentHasContacts) _h.drawInk(cv, sp);
    if (wantAO) {
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo2);
        _h.invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.COLOR_ATTACHMENT0]);
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, dstFbo);
    }
    if (_h.prog) _h.gl.useProgram(_h.prog);
}

function drawInk(cv, prm) {
    const spI = prm || _h.defaultParams();
    if (!_h.edgeCount) return;
    const useClean = _h.canUseCleanCartoon(false);
    _h.ensureCartoonProgs(true, useClean);
    const PI = (useClean && !_h.cleanProgsFailed && _h.progInkClean) ? _h.progInkClean : _h.progInk;
    _h.gl.useProgram(PI);
    _h.gl.enable(_h.gl.DEPTH_TEST);
    _h.gl.depthFunc(_h.gl.LESS);
    _h.gl.depthMask(false);            // ink must not occlude ink
    _h.getOrCreateVAO(PI, _h.bufInk, () => _h.bindPackedInkVAO(PI));
    const R = _h.currentRot();
    const ulI = _h.getPInkULocs(PI);
    _h.gl.uniformMatrix3fv(ulI.uRot, false, _h.setRotMat3(R));
    _h.setU2f(PI, 56, ulI.uSize, _h.activeW, _h.activeH);
    const inkVX = _h.layerTargetFbo ? 0 : _h.activeVX;
    const inkVY = _h.layerTargetFbo ? 0 : _h.activeVY;
    _h.setU2f(PI, 58, ulI.uViewportOrg, inkVX, inkVY);
    const dzprogInk = _h.shiftZ();
    const zrInk = _h.composeZ || (spI.layerZPad ? _h.activeZRange : [_h.resident.zMin + dzprogInk, _h.resident.zMax + dzprogInk]);
    _h.gl.uniform2f(ulI.uZRange, zrInk[0], zrInk[1]);
    _h.gl.uniform3f(ulI.uShift,
        _h.viewShift[0], _h.viewShift[1], _h.viewShift[2]);
    const inkFloorVal = 1 - (1 - (spI.depthFloor === undefined ? 1 : spI.depthFloor)) * 0.35;
    if (inkFloorVal < 1) {
        const srI = _h.shadeRange();
        _h.setU2f(PI, 62, ulI.uShadeRange, srI[0] + dzprogInk, srI[1] + dzprogInk);
    } else {
        _h.setU2f(PI, 62, ulI.uShadeRange, 0, 1);
    }
    _h.setU1f(PI, 60, ulI.uScale, _h.drawScale());
    _h.uploadClip(PI, _h.drawScale());
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
    _h.setU1i(PI, 25, ulI.uVis, 0);
    _h.setU1f(PI, 53, ulI.uVisW, (_h.visTex && _h.visData && !_h.visData._isDefaultSolid) ? _h.visW : 0);
    _h.setU1f(PI, 54, ulI.uVisN, (_h.resMap && _h.resMap.nBase) ? _h.resMap.nBase : 1);
    _h.setU1f(PI, 21, ulI.uPersp, _h.isPersp() ? 1 : 0);
    _h.setU1f(PI, 22, ulI.uFL, _h.focalLength());
    _h.setU1f(PI, 23, ulI.uShowRibbon, _h.showRibbon ? 1 : 0);
    _h.setU1f(PI, 24, ulI.uShowSticks, _h.showSticks ? 1 : 0);
    _h.setU1f(PI, 46, ulI.uWidth, spI.inkWidth * _h.pixelRatio);
    _h.setU1f(PI, 47, ulI.uBias, spI.inkBias);
    _h.setU1f(PI, 48, ulI.uInkTint, spI.outlineTint || 0);
    _h.setU1f(PI, 49, ulI.uHandoff, spI.handoff);
    _h.setU1f(PI, 50, ulI.uBiasMax, spI.biasMax);
    _h.setU1f(PI, 51, ulI.uInkBase, _h.INK_BASE);
    _h.setU1f(PI, 52, ulI.uInkFloor, inkFloorVal);
    _h.setU3f(PI, 29, ulI.uPaperInk, _h.PAPER[0], _h.PAPER[1], _h.PAPER[2]);
    _h.gl.activeTexture(_h.gl.TEXTURE1);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.palTex);
    _h.setU1i(PI, 26, ulI.uPal, 1);
    _h.setU1f(PI, 55, ulI.uPalW, _h.palTex ? _h.palW : 0);
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.bindPaper(PI, cv, spI.pencil);
    const tmI = _h.tmStart('c2-ink');
    _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0,
        _h.capInstances(_h.edgeCount));
    _h.tmEnd(tmI);
    _h.tmCollect();
    _h.gl.bindVertexArray(null);
    _h.gl.depthMask(true);
}

return {
    makeResident,
    patchPalette,
    _appendPartEdgeSrc,
    installParts,
    canBuildCentroidHull,
    invalidateShadeRange,
    buildCentroidHull,
    shadeRange,
    invalidateFbo,
    runOcclusion,
    shadowUniforms,
    mirrorUniforms,
    drawResident,
    drawInk,
};
};
})();
