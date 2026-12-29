// ============================================================================
// src/cartoon/paintgl_cache.js
// -----------------------------
// AI Context: SIGNATURES, MESH CACHE, OWNER LIFECYCLE, PROJECTION & SNAP MATCHING
// Extracted from src/cartoon/paintgl.js via the shared _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLCache = function (_h) {

function ref() {
    return (window.py2dmolCartoon && window.py2dmolCartoon.SHADING) || {};
}

function _numOr(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : d;
}

function fillParamsInto(r, out) {
    const rich = r.cartoonRichardson === true;
    const C = _h.ref();
    const fade = Math.max(0, Math.min(1, _h._numOr(Number(r.cartoonFade), 0)));
    const outlineW = _h._numOr(r.relativeOutlineWidth, 0);
    const inkOn = outlineW > 0 && r.outlineMode !== 'none';
    const zoomW = Math.max(0.35, Math.min(1.5,
        (r.viewerState && r.viewerState.zoom) || 1));
    out.rich = rich;
    out.frame = 'welded';
    out.ink = inkOn;
    out.creaseDeg = 180;
    out.flatCull = (typeof window !== 'undefined' && _h._DBG.flatCull === true);
    out.exact = false;
    out.cel = r.cartoonSmooth === true ? 0.0 : 1.0;
    out.shadeAmt = _h._numOr(r.cartoonShade, 1);
    out.hiGain = _h._numOr(r.cartoonHighlight, 1);
    out.innerShade = 0.22;
    out.tintK0 = _h._numOr(C.RICH_TINT_K0, 0.15);
    out.tintK1 = _h._numOr(C.RICH_TINT_K1, 0.6);
    out.knee = rich ? _h._numOr(C.RICH_HI_KNEE, 0.25) : _h._numOr(C.HI_KNEE, 0.55);
    out.stickKnee = _h._numOr(C.HI_KNEE, 0.55);
    out.depthFloor = 1 - fade;
    out.ortho = r.viewerState && r.viewerState.ortho !== undefined
        ? r.viewerState.ortho : 1;
    out.pencil = r.cartoonPencil !== undefined ? r.cartoonPencil : (rich ? 1 : 0);
    out.inkWidth = Math.max(_h._numOr(C.INK_W_MIN, 0.35),
        outlineW * zoomW * _h._numOr(C.INK_W_MUL, 0.55))
        * (r._exportPxScale || 1);
    out.handoff = _h._numOr(r.cartoonHandoff, _h.HANDOFF_TOL);
    out.inkBias = 0.002;
    out.biasMax = 0.004;
    out.outlineTint = _h._numOr(r.cartoonOutlineTint, 0);
    return out;
}

function paramsFromRenderer(r) {
    return _h.fillParamsInto(r, {});
}

function _mixContact(h, code) {
    return Math.imul(h ^ (code & 0xffff), 16777619) >>> 0;
}

function _mixContactStr(h, s) {
    h = _h._mixContact(h, s.length);
    for (let i = 0; i < s.length; i++) {
        h = _h._mixContact(h, s.charCodeAt(i));
    }
    return _h._mixContact(h, 0xff);
}

function _hashContactVal(h, v, depth) {
    if (v === undefined) return _h._mixContact(h, 0);
    if (v === null) return _h._mixContact(h, 1);
    const t = typeof v;
    if (t === 'number') {
        h = _h._mixContact(h, 3);
        const q = Number.isFinite(v) ? (Math.round(v * 1000) | 0) : 0x7fffffff;
        h = _h._mixContact(h, q & 0xffff);
        return _h._mixContact(h, (q >>> 16) & 0xffff);
    }
    if (t === 'boolean') return _h._mixContact(h, v ? 5 : 6);
    if (t === 'string') return _h._mixContactStr(_h._mixContact(h, 4), v);
    if (Array.isArray(v)) {
        h = _h._mixContact(h, 7);
        h = _h._mixContact(h, v.length);
        if (depth >= 4) return h;
        for (let i = 0; i < v.length; i++) {
            h = _h._hashContactVal(h, v[i], depth + 1);
        }
        return h;
    }
    if (t === 'object') {
        h = _h._mixContact(h, 8);
        if (depth >= 4) return h;
        const keys = Object.keys(v).sort();
        h = _h._mixContact(h, keys.length);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            h = _h._mixContactStr(h, k);
            h = _h._hashContactVal(h, v[k], depth + 1);
        }
        return h;
    }
    return _h._mixContactStr(_h._mixContact(h, 9), String(v));
}

function contactKeyOf(renderer) {
    const names = (renderer && renderer.drawnObjects) ? renderer.drawnObjects()
        : (renderer && renderer.currentObjectName ? [renderer.currentObjectName] : []);
    let h = 2166136261 >>> 0;
    let n = 0;
    for (const nm of names) {
        const o = (renderer.objectsData || {})[nm];
        if (!o || !Array.isArray(o.contacts) || !o.contacts.length) continue;
        n += o.contacts.length;
        h = _h._mixContactStr(h, String(nm));
        for (const c of o.contacts) {
            h = _h._hashContactVal(h, c, 0);
        }
    }
    return n ? (n + ':' + h.toString(36)) : 'none';
}

function pluginKeyOf(r) {
    return (typeof window !== 'undefined' && window.py2dmolPlugins
        && window.py2dmolPlugins.key) ? window.py2dmolPlugins.key(r) : '';
}

function sharedGeometryKey(r, topological) {
    const o = (r.objectsData || {})[r.currentObjectName];
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet()
        : ((o && o.hiddenBackbone) || null);
    return [
        r.currentObjectName,
        // INVARIANT: WHAT THE COORDINATE ARRAY HOLDS AND WHAT IS IN IT, in the renderer's own words (core/mol.js:_coordsKey): every drawn object...
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4413-what-the-coordinate-array-ho
        topological && r._topologyKey ? r._topologyKey()
            : r._coordsKey ? r._coordsKey()
            : (r.currentFrame + '|' + ((r.multiState && r.multiState.enabled
                && r.multiState.sourceNames) ? r.multiState.sourceNames.join(',') : '')
               + '|' + _h.coordsProbe(r.coords, r._coordsVersion || 0)),
        r.segmentIndices && r.segmentIndices.length,
        // THE MASK BY WHAT IS IN IT. It is rebuilt from the objects' own
        // records whenever the drawn set changes, so an identical picture
        // arrives as a different Set - and by identity that rebuilt everything
        // for nothing on every eye toggle.
        _h.setKeyOf(r.visiblePositions),
        // 🔴 LINE WIDTH IS NOT TOPOLOGY EITHER. widthScale = lineWidth / 3 is
        // the RIBBON's own half-width, not just the sticks' - which is why it
        // is in this key at all - and a half-width is slot 3 of a station. It
        // leaves the piece, station and face counts alone at every value:
        // 196/449/1019 on 1UBQ at 1.5, 3, 4.5 and 6, and 234/543/1238 on 1EHZ.
        // See tests/topology_survey.py, which asks the renderer rather than
        // remembering the answer.
        //
        // OUT OF THE TOPOLOGICAL KEY ONLY. It stays in the full signature,
        // because the mesh a repaint would reuse really is different geometry,
        // and it stays in both for the TUBE path - line 7554 calls this
        // function with no topological argument, so that key is unaffected.
        ...(topological ? [] : [r.lineWidth]),
        // per-residue side chains change the segment list
        r.sidechainMap ? r.sidechainMap.size : 0,
        // 🔴 BY CONTENT, LIKE THE MASK ABOVE, AND IT USED TO BE BY IDENTITY.
        // The argument is the mask's, word for word: the app rebuilds its
        // per-object sets whenever the drawn set changes, so an identical
        // picture arrives as a Set with a new identity and the spare mesh is
        // thrown away for a picture it has already built. Measured on two
        // objects, hiding one and showing it again: 0 rebuilds bare, 1 with a
        // hidden backbone in play. tests/rebuild_returns.py.
        (bb && bb.size) ? 'nobb' + _h.setKeyOf(bb) : 'bb',
        // CONTACTS ARE GEOMETRY. Their endpoints, weight and colour are all
        // baked in when the mesh is built - a contact's width is CONTACT_WIDTH
        // times its own stored weight, in Angstrom - so the width slider and
        // the colour swatch both need a rebuild to be seen.
        _h.contactKeyOf(r),
        // A PLUGIN'S GEOMETRY IS GEOMETRY OF THE MESH: its strokes and faces are
        // built into it, so the registry states a KEY that moves whenever what
        // its plugins would emit moves. Without this term a plugin that
        // registers, changes an option or is handed a new payload never
        // appears - the signature is the only thing that asks for a rebuild.
        // Excluded from the topological key so per-frame plugins and live
        // plugin updates can rewrite the `other` span via refreshSticksFrom
        // on the station fast path without forcing a full mesh rebuild.
        ...(topological ? [] : [_h.pluginKeyOf(r)]),
        // INVARIANT: THE STRAND SET IS NOT IN HERE, and it was for an hour.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4482-the-strand-set-is-not-in-her
    ];
}

function coordsProbe(co, ver = 0) {
    if (!co || !co.length) return '0';
    const n = co.length;
    let s = '';
    for (const i of [0, n >> 1, n - 1]) {
        const p = co[i];
        if (p) s += (((p.x + p.y * 3 + p.z * 7) * 1000) | 0) + ',';
    }
    return n + ':' + s + (ver ? '|v' + ver : '');
}

function signatureOf(r, w, h, colors, topological) {
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    return _h.sharedGeometryKey(r, topological).concat([
        // the extent of what is DRAWN - the merge has its own, and the camera
        // scale is built from it.
        //
        // 🔴 NOT WHEN THE VIEW SPAN IS SET. With viewerState.extent set - by
        // the app, or by the orient flight and focus mode through setViewSpan -
        // the scale is built from THAT (_viewHalfSpan: `extent || maxExtent`)
        // and maxExtent reaches nothing that is drawn, so it is not topology and
        // stays out of the topological key. Measured on protein_fighter, which
        // pins its camera and steps two chains with replaceFrame: the held
        // extent grows a quarter at a time as the fight spreads, and each
        // grow step was one full rebuild - the first jump of a round (the apex
        // is the highest point yet reached) and the fighters walking apart
        // each landed one, 50-95 ms a hitch on the jump itself. With the term
        // out those frames take the station path like every other.
        (topological && r.viewerState && r.viewerState.extent > 0) ? 'pinned'
            : ((r.drawnStats && r.drawnStats()) || o || {}).maxExtent,
        ...(topological ? [] : [w, h]),
        // INVARIANT: THICKNESS AND FLATNESS ARE NOT TOPOLOGY, so they are left out of the topological key - the one the station fast path compares.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4542-thickness-and-flatness-are-n
        ...(topological ? [] : [r.cartoonThickness, r.cartoonSheetFlat]),
        // 🔴 AND ANY NEW PER-STATION KNOB BELONGS ON THAT LINE, NOT OUTSIDE
        // THE SIGNATURE ALTOGETHER. A quantity that moves the half-width or
        // half-thickness and nothing else - not the station count, not the
        // piece cuts, not the face list - goes in the full signature and out of
        // the topological one, and the station path then answers it with two
        // texture writes instead of a rebuild. Left out of BOTH, renderApp
        // takes the `sig === appSig` early-out and draws the resident mesh
        // unchanged: measured at 0.000% of pixels across the whole range of the
        // knob, which is what "zero rebuilds" looks like when it means "zero
        // effect". The SS morph was built and removed here; that is the lesson
        // it left. See the SS axis sections in docs/archive/PERF_NOTES.md.
        r.cartoonDetail,
        // 🔴 THE STICK LEVEL OF DETAIL, AND IT IS THE ANSWER IN HERE, NOT THE
        // ZOOM. cartoon/geom.js draws a stick thinner than two pixels as one
        // double-sided quad instead of a six-face box, and that decision is
        // baked into the resident mesh - while the zoom that moves it is a
        // REDRAW and rebuilds nothing (the capture is taken at the live zoom
        // and the draw divides it out again). Left out, a nucleosome built
        // while small stayed flat all the way in, which is the fault the
        // sampling rule in geom.js already refuses by name. A boolean, so a
        // crossing costs exactly one rebuild and zooming inside a regime
        // costs nothing.
        (window.py2dmolCartoon && window.py2dmolCartoon.stickLodFlat
            && typeof r._viewportScale === 'function')
            ? window.py2dmolCartoon.stickLodFlat(r, r._viewportScale(w, h, o))
            : false,
        r.cartoonArrows,
        // INVARIANT: RICHARDSON STAYS, AND IT IS THE COUNTEREXAMPLE TO THE WHOLE RULE ABOVE.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4587-richardson-stays-and-it-is
        r.cartoonRichardson,
        r.cartoonStyle,
        // NOT colorMode. Colour is a texture: three texels per segment against
        // a mesh that never moves, and putting the mode in here made every
        // scheme change a full rebuild - 45 to 95 ms where the upload is under
        // one. What DOES belong is the half-bond table, because element colour
        // is not a colour at all as far as the geometry is concerned: the
        // RENDERER cuts a bond at its midpoint when the palette carries
        // `halves`, and that happens at capture.
        colors && colors.halves ? 'halves:' + colors.halves.length : 'nohalves',
        // INVARIANT: ...and the thing that makes a colour change GEOMETRY.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4613-and-the-thing-that-makes
        (function () {
            // ANY DRAWN OBJECT'S per-position colours, not the current one's:
            // the mesh is captured for the whole picture, and a second
            // object's overrides cut its bonds just as the first one's do.
            const names = r.drawnObjects ? r.drawnObjects() : [r.currentObjectName];
            for (const nm of names) {
                const c = ((r.objectsData || {})[nm] || {}).color;
                if (c && c.type === 'advanced' && c.value
                    && (c.value.position || c.value.chain)) return true;
            }
            return false;
        }()),
        // INVARIANT: THE OUTLINE IS 91% OF A BUILD AND IS SKIPPED WHEN IT IS OFF, so switching it ON is a rebuild by construction and deliberately...
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4643-the-outline-is-91-of-a-buil
        (((r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none')
            || !!(_h.residentEdges && _h.residentEdges.ed && _h.residentEdges.ed.length)),
        // FORCED SECONDARY STRUCTURE IS GEOMETRY. objectsData[name].sse maps a
        // position to 'H', 'E' or 'C' and wins over the assignment, so editing
        // it turns a loop into a strand - a different ribbon, not a different
        // colour. The 2D pass folds the same digest into its own secKey.
        (window.py2dmolCartoon && window.py2dmolCartoon.sseKey
            ? window.py2dmolCartoon.sseKey(r) : ''),
        // FORCED BASE PAIRING IS GEOMETRY. objectsData[name].pairs maps
        // paired nucleotide indices, which places the rungs and flips the normals.
        (window.py2dmolCartoon && window.py2dmolCartoon.pairsKey
            ? window.py2dmolCartoon.pairsKey(r) : ''),
        // A BASE PLATE IS GEOMETRY, and which residues have one is a per-object
        // set the 2D pass reads while it builds them (baseShown). Nothing else
        // here moves when it changes - a plate is drawn from the ribbon frame,
        // not from a position - so hiding a base rebuilt nothing and the GPU
        // went on drawing the plate from the cached mesh. BY CONTENT: this said
        // "by identity, like the visibility mask", and the mask had already been
        // moved off identity for the reason above - a comment naming a fix that
        // had been superseded, holding the bug it was copied from.
        (() => { const b = r.mergedObjectSet ? r.mergedObjectSet('bases')
            : (o && o.bases); return b ? 'b' + _h.setKeyOf(b) : 'ball'; })(),
        // ELEMENT COLOURS ARE GEOMETRY, for the reason the halves term above
        // gives: a bond whose ends differ is CUT at its midpoint when the mesh
        // is captured. Switching elements off uncuts it, and the halves term
        // cannot see that - it is a length, and the array keeps its length
        // whatever is in it. BY CONTENT, for the reason the backbone term
        // gives: setElementsFor assigns a new Set every time, and so does
        // mergedObjectSet on any change to which objects are drawn.
        (() => { const e = r.mergedObjectSet ? r.mergedObjectSet('elements')
            : (o && o.elements); return e ? 'e' + _h.setKeyOf(e) : 'eall'; })(),
        // THE NUCLEIC TRACE SMOOTHING IS GEOMETRY: it moves the rails, the
        // plates and the rungs together (see smoothNucleicTrace), so switching
        // it rebuilds rather than repaints.
        // 🔴 NA SMOOTH MOVES THE TRACE, NOT THE MAPPING. It leaves the piece,
        // station and face counts alone on a nucleic chain - 234/543/1238 on
        // 1EHZ at both values - which is the same shape of answer thickness
        // and line width give, and a moved trace is exactly what a station's
        // `mid` carries. tests/topology_survey.py names it; the line stands or
        // falls on tests/station_controls.py, because richardson looks
        // identical on the counts and is not carried.
        ...(topological ? [] : [r.naSmooth === false ? 'naraw' : 'nasmooth']),
        r.cartoonBasePlates === false ? 'noplates' : 'plates',
    ]).join('|');
}

function captureFrom(renderer, w, h, colors) {
    // ONE 2D GEOMETRY PASS PER FRAME IS THE CLAIM heldCapture MAKES. Counted,
    // because it is the most expensive thing a fast frame does - the whole
    // ribbon pipeline, assignment and all - and a second one would double it
    // without changing a pixel. tests/capture_once.py divides by frames.
    if (typeof window !== 'undefined') {
        _h._DBG.captures2D = (_h._DBG.captures2D || 0) + 1;
    }
    const keep = {
        noViewCull: renderer._noViewCull, frameProbe: renderer._frameProbe,
        probeOnly: renderer._probeOnly, primProbe: renderer._primProbe,
        posProbe: renderer._posProbe, traceProbe: renderer._traceProbe,
        pencil: renderer.cartoonPencil, zoom: renderer.viewerState.zoom,
        noFoldCuts: renderer._noFoldCuts,
        thick: renderer.cartoonThickness, hxRel: renderer.cartoonHelixThRel,
        clipNear: renderer.clipNear, clipFar: renderer.clipFar,
    };
    // NOTHING IS CLIPPED WHILE CAPTURING, for the same reason nothing is
    // view-culled: this is harvesting GEOMETRY, not painting a frame. The 2D
    // pass drops whole primitives outside the slab - it cannot cut one - so a
    // mesh built while a clip was on would be missing every piece that straddles
    // a plane, and the shader would then cut what was left. Measured: a mesh
    // rebuilt under a slab drew 40,617 ink pixels where the same slab over a
    // complete mesh drew 41,520, and the missing 2% were exactly the boundary
    // pieces. The shader does the cutting; the mesh holds everything.
    // HOW MANY TIMES THE 2D PASS HAS BEEN RUN TO HARVEST GEOMETRY. This is the
    // expensive half of both a rebuild and a station frame, so "once per frame"
    // is a claim worth being able to check rather than assume.
    if (typeof window !== 'undefined') {
        _h._DBG.captures = (_h._DBG.captures || 0) + 1;
    }
    renderer.clipNear = null;
    renderer.clipFar = null;
    // INVARIANT: GIVE THE FLAT PIECES A REAL THICKNESS, on this path only.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4743-give-the-flat-pieces-a-real
    const rich = renderer.cartoonRichardson === true;
    const ribThick = typeof renderer.cartoonGpuRibbonThick === 'number'
        ? renderer.cartoonGpuRibbonThick : _h.GPU_RIBBON_THICK;
    const hxTh = typeof renderer.cartoonGpuHelixTh === 'number'
        ? renderer.cartoonGpuHelixTh : _h.GPU_RICH_HELIX_TH;
    if (rich) {
        if (hxTh > 0) renderer.cartoonHelixThRel = hxTh;
    } else if (ribThick > 0) {
        // 🔴 WHAT THE READER ASKED FOR SURVIVES THE FLOOR, because geom.js's
        // stick rule reads INTENT off this number - see _thickAsAsked there.
        renderer._thickAsAsked = renderer.cartoonThickness;
        renderer.cartoonThickness = Math.max(renderer.cartoonThickness || 0, ribThick);
    }
    // INVARIANT: AND NO ORIENTATION-FOLD CUTS, ON THIS PATH, ALWAYS.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4771-and-no-orientation-fold-cuts
    renderer._noFoldCuts = renderer._keepFoldCuts !== true;
    renderer._noViewCull = true;
    renderer._frameProbe = true;
    renderer._probeOnly = true;
    renderer._primProbe = null;
    renderer._posProbe = null;        // ...and the DRAWN position of each residue
    // ...AND THE CENTRE LINE BETWEEN THEM, which the selection mark traces so
    // it follows the ribbon's curve rather than chording it.
    //
    // 🔴 ASKED FOR ON EVERY BUILD, NOT ONLY WHEN SOMETHING IS SELECTED. This
    // path captures on a mesh REBUILD and selecting does not rebuild - that is
    // the whole point of the mesh cache - so a probe gated on the selection is
    // asked for at exactly the moments the answer is not wanted, and never at
    // the moment it is. It is recorded whenever the cartoon builds and kept in
    // the pre-rotation space, which is what makes it outlive the rebuild.
    //
    // Capped by size, and the renderer owns the cap: the 2D painter asks the
    // same question on its own path, and one number in two files is the drift
    // this codebase keeps paying for.
    renderer._traceProbe = (renderer._wantRibbonTrace
        && renderer._wantRibbonTrace()) ? null : undefined;
    // INVARIANT: CAPTURED AT THE LIVE ZOOM, not at 1.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4828-captured-at-the-live-zoom-n
    const useRibCap = !_h.stationDraw && !_h._DBG.gpuDiag && !_h._DBG.stationFaceProbes && renderer._keepFoldCuts !== true;
    if (useRibCap) {
        const segN = renderer.segmentIndices ? renderer.segmentIndices.length : 0;
        _h._gpuRibCap.reset(segN > 1024 ? Math.min(262144, segN * 4) : 0);
        renderer._gpuRibCollector = _h._gpuRibCap;
    } else {
        renderer._gpuRibCollector = null;
    }
    renderer.cartoonPencil = 0;
    _h.setCapturing(true);
    try {
        window.py2dmolCartoon.render(renderer, _h.nullCtx(w, h), w, h, colors);
        // READ THE PROBES HERE, inside the try. A return expression is
        // evaluated before `finally` runs, and `finally` puts every hook back
        // where it found it - so a caller reading renderer._posProbe afterwards
        // gets the value from BEFORE the capture, which is undefined. The drawn
        // positions were silently never collected, appPos stayed null, and the
        // per-frame re-projection returned immediately: the selection halo and
        // the sequence highlight kept whatever screen coordinates the last 2D
        // render had left, and drifted the moment the model turned.
        // ...and no capZoom: the zoom is inside the half-span the view span
        // multiplier is built from, so recording it here and dividing it out
        // at draw time would apply it twice.
        return { prims: renderer._primProbe || [], ribCap: useRibCap ? _h._gpuRibCap : null, scale: renderer._viewScale,
            pos: renderer._posProbe, trace: renderer._traceProbe };
    } finally {
        renderer._gpuRibCollector = null;
        _h.setCapturing(false);
        renderer._noFoldCuts = keep.noFoldCuts;
        renderer._noViewCull = keep.noViewCull;
        renderer._frameProbe = keep.frameProbe;
        renderer._probeOnly = keep.probeOnly;
        renderer._primProbe = keep.primProbe;
        renderer._traceProbe = keep.traceProbe;
        renderer._posProbe = keep.posProbe;
        renderer.cartoonPencil = keep.pencil;
        renderer.viewerState.zoom = keep.zoom;
        renderer.cartoonThickness = keep.thick;
        renderer._thickAsAsked = undefined;
        renderer.cartoonHelixThRel = keep.hxRel;
        renderer.clipNear = keep.clipNear;
        renderer.clipFar = keep.clipFar;
    }
}

function captureMesh(sig) {
    if (!sig || !_h.resident) return null;
    const hasFill = !!(_h.lastFill || (_h.gl && _h.buf3 && _h.lastFillBytes > 0));
    const stationsOnly = !hasFill && !!(_h.residentStations && _h.residentStations.count >= _h.resident.count && _h.resident.count > 0);
    if (!hasFill && !stationsOnly) return null;
    const hasEdges = _h.edgeCount > 0 && !!(_h.lastEdges || (_h.gl && _h.bufInk && _h.lastEdgeBytes > 0));
    const stationSnap = _h.stationsSnapshot(_h.residentStations);
    return {
        sig,
        fill: _h.lastFill,
        edges: _h.lastEdges,
        hasEdges,
        stationsOnly,
        fillBytes: _h.lastFillBytes,
        edgeBytes: _h.lastEdgeBytes,
        owner: _h.appOwner,
        edgeCount: _h.edgeCount,
        resident: _h.resident,
        pal: _h.appPalComplete,
        pos: _h.appPos,
        stdDev: _h.sceneStdDev,
        nBase: (_h.resMap && _h.resMap.nBase) || 0,
        scMap: (_h.resMap && _h.resMap.sidechainMap) || null,
        // 🔴 AND THE OUTLINE'S PROVENANCE AND LAYOUT, which are as much part of
        // a mesh as its buffers. `edSrc` is what refreshEdgesFromStations
        // rebuilds every edge row from, and the part spans are where each
        // group's rows landed in them. Neither was kept, so a restored mesh got
        // its own edge BUFFER back and then had it rewritten from the PREVIOUS
        // mesh's provenance - measured on _traj_3ptb.pdb by playing forward and
        // scrolling back to frame 0: the outline came back with 7,684 grey
        // pixels where the same frame drawn forward has 9,442, a fifth of it
        // simply missing.
        edSrc: _h.residentEdges ? _h.residentEdges.edSrc : null,
        edgeRich: _h.edgeRichPreset,
        spans: _h.residentPartSpans,
        // ...and WHICH ORDER those spans are in, which is as much part of a
        // mesh as the spans themselves: ribbon, side chains, other when the
        // table covers the side chains, and ribbon, other, side chains when it
        // does not. Left behind, a restored mesh is read with the LAST built
        // mesh's layout - the same shape of fault as the `edSrc` note above -
        // and refreshSticksFrom then measures the station coverage against the
        // wrong parts and refuses, which is a rebuild on every step.
        stationedSide: _h.residentStationedSide,
        // a SNAPSHOT: the arrays without the GL handles - see stationsSnapshot
        residentStations: stationSnap,
        hasContacts: _h.residentHasContacts,
        pluginKey: _h.residentPluginKey,
        glFillBuf: (_h.gl && _h.buf3 && hasFill) ? _h.buf3 : null,
        glEdgeBuf: (_h.gl && _h.bufInk && hasEdges) ? _h.bufInk : null,
        glPalTex: (_h.gl && _h.palTex) ? _h.palTex : null,
        glPalW: _h.palW,
        glPalH: _h.palH,
        glPalSig: _h.appPalSig,
        srCache: _h.srCache,
        srKey: _h.srKey,
        bytes: _h.lastFillBytes + _h.lastEdgeBytes + (stationsOnly && stationSnap ? (stationSnap.bytes || 0) : 0),
    };
}

function restoreMeshGL(m, hasEdges, skipUnsharedRelease) {
    if (m.stationsOnly && !m.residentStations) return false;
    const reuseFill = m.stationsOnly || _h.isLiveGL(m.glFillBuf);
    const reuseEdge = !hasEdges || _h.isLiveGL(m.glEdgeBuf);
    if (reuseFill && reuseEdge) {
        const keepFill = m.stationsOnly ? null : m.glFillBuf;
        const keepPal = _h.isLiveGL(m.glPalTex) ? m.glPalTex : null;
        if (!skipUnsharedRelease) {
            _h.releaseUnsharedLiveGL(keepFill, hasEdges ? m.glEdgeBuf : null, keepPal);
        }
        _h.buf3 = keepFill;
        _h.bufInk = hasEdges ? m.glEdgeBuf : null;
        _h.palTex = keepPal;
        _h.palW = keepPal ? m.glPalW : 0;
        _h.palH = keepPal ? m.glPalH : 0;
        _h.appPalSig = keepPal ? (m.glPalSig || '') : '';
        return true;
    }
    if ((!m.stationsOnly && !m.fill) || (hasEdges && !m.edges)) return false;
    if (!m.stationsOnly && (!_h.buf3 || _h.isCachedHandle('glFillBuf', _h.buf3))) _h.buf3 = _h.trackGL(_h.gl.createBuffer());
    if (hasEdges && (!_h.bufInk || _h.isCachedHandle('glEdgeBuf', _h.bufInk))) _h.bufInk = _h.trackGL(_h.gl.createBuffer());
    if (_h.palTex && _h.isCachedHandle('glPalTex', _h.palTex)) _h.palTex = null;
    _h.palW = 0; _h.palH = 0; _h.appPalSig = '';
    if (!m.stationsOnly) {
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf3);
        _h.gl.bufferData(_h.gl.ARRAY_BUFFER, m.fill, _h.gl.STATIC_DRAW);
    } else if (!skipUnsharedRelease && _h.buf3 && !_h.isCachedHandle('glFillBuf', _h.buf3)) {
        _h.dropGLBuf(_h.buf3);
        _h.buf3 = null;
    } else if (m.stationsOnly) {
        _h.buf3 = null;
    }
    if (hasEdges && _h.bufInk) {
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
        _h.gl.bufferData(_h.gl.ARRAY_BUFFER, m.edges, _h.gl.STATIC_DRAW);
    }
    if (m._inMeshCache) _h.adjustMeshEntryRefs(m, -1);
    m.glFillBuf = m.stationsOnly ? null : _h.buf3;
    m.glEdgeBuf = hasEdges ? _h.bufInk : null;
    m.glPalTex = null; m.glPalW = 0; m.glPalH = 0; m.glPalSig = '';
    if (m._inMeshCache) _h.adjustMeshEntryRefs(m, 1);
    return true;
}

function activateMesh(m, skipUnsharedRelease) {
    if (!m || !_h.gl) return false;
    const hasEdges = !!(m.hasEdges || m.edges);
    if (!_h.restoreMeshGL(m, hasEdges, skipUnsharedRelease)) return false;
    _h.edgeCount = hasEdges ? m.edgeCount : 0;
    // ...and the two things the edge refresh reads, which travel with the mesh
    // they describe. See the note in captureMesh.
    _h.residentEdges = (hasEdges && m.edges && m.edSrc) ? { ed: m.edges, edSrc: m.edSrc } : null;
    _h.edgeRichPreset = !!m.edgeRich;
    _h.residentPartSpans = m.spans || [];
    _h.residentStationedSide = !!m.stationedSide;
    // 🔴 ALWAYS, AND FROM DATA. This assigned the cached table only when there
    // was one - so a mesh cached without a table left the OUTGOING table in
    // place beside it - and assigned it by reference, handles and all.
    if (_h.residentStations || m.residentStations) _h.activateStations(m.residentStations);
    _h.residentHasContacts = !!m.hasContacts;
    _h.residentPluginKey = m.pluginKey || '';
    _h.resident = m.resident;
    _h.appPalComplete = m.pal;
    _h.appPos = m.pos;
    _h.setStdDev(m.stdDev);
    const rm = m._resMap || (m._resMap = { nBase: m.nBase, sidechainMap: m.scMap });
    _h.setResidueMap(rm);
    if (!_h._deferVisAllocToApply && !_h.visTex) _h.ensureVisTexture(m.nBase || 1);
    _h.lastFill = m.fill;
    _h.lastEdges = m.edges;
    _h.lastFillBytes = m.fillBytes || (m.fill ? m.fill.byteLength : 0);
    _h.lastEdgeBytes = m.edgeBytes || (m.edges ? m.edges.byteLength : 0);
    _h.srCache = m.srCache || null;
    _h.srKey = m.srKey || '';
    return true;
}

function collectLiveOwners() {
    const owners = new Set();
    if (typeof window === 'undefined' || !window.py2dmol_viewers) return owners;
    for (const v of Object.values(window.py2dmol_viewers)) {
        const r = v && v.renderer;
        if (r && (!r.canvas || r.canvas.isConnected !== false)) owners.add(r);
    }
    return owners;
}

function evictMeshCache(protectedSig) {
    if (_h.meshCacheMaxEntries <= 0 || _h.meshCacheMaxBytes <= 0) {
        _h.clearCacheEntries();
        return;
    }
    if (_h.meshCache.size <= _h.meshCacheMaxEntries && _h.meshCacheBytesTotal <= _h.meshCacheMaxBytes) return;
    const capEntries = _h.effectiveMeshCacheMaxEntries();
    if (_h.meshCache.size <= capEntries && _h.meshCacheBytesTotal <= _h.meshCacheMaxBytes) return;
    let liveOwners = null;
    const dropEntry = (k, e) => {
        _h.meshCacheDelete(k);
        if (_h.spareMesh === e) _h.spareMesh = null;
        _h.freeMeshGL(e);
    };
    // Pass 1: evict detached or superseded entries before touching active viewers' live meshes.
    for (const [k, e] of _h.meshCache.entries()) {
        if (_h.meshCache.size <= capEntries && _h.meshCacheBytesTotal <= _h.meshCacheMaxBytes) break;
        if (k === protectedSig || k === _h.appSig) continue;
        if (!liveOwners) liveOwners = _h.collectLiveOwners();
        const owner = e && e.owner;
        if (!(owner && liveOwners.has(owner) && owner._lastGpuSig === k)) dropEntry(k, e);
    }
    // Pass 2: enforce budget strictly by oldest LRU if active owners alone exceed caps.
    for (const [k, e] of _h.meshCache.entries()) {
        if (_h.meshCache.size <= capEntries && _h.meshCacheBytesTotal <= _h.meshCacheMaxBytes) break;
        if (k === protectedSig || k === _h.appSig) continue;
        dropEntry(k, e);
    }
}

function keepMesh(sig, protectedSig) {
    if (_h.appResized || _h.meshCacheMaxEntries <= 0 || _h.meshCacheMaxBytes <= 0) {
        _h.spareMesh = null;
        return;
    }
    if (_h.activeCacheEntry && _h.activeCacheEntry.sig === sig && _h.activeCacheEntry._inMeshCache
        && (_h.activeCacheEntry.stationsOnly ? !_h.buf3 : _h.activeCacheEntry.glFillBuf === _h.buf3)
        && _h.activeCacheEntry.glEdgeBuf === _h.bufInk
        && _h.activeCacheEntry.glPalTex === _h.palTex) {
        _h.spareMesh = _h.activeCacheEntry;
        if (typeof window !== 'undefined') {
            _h._DBG.spareMesh = _h.activeCacheEntry._spareMeta
                || (_h.activeCacheEntry._spareMeta = { sig: _h.activeCacheEntry.sig, bytes: _h.activeCacheEntry.bytes });
        }
        return;
    }
    const m = _h.captureMesh(sig);
    if (!m || m.bytes > _h.meshCacheMaxBytes) {
        _h.spareMesh = null;
        return;
    }
    if (_h.meshCache.has(sig)) {
        const prev = _h.meshCache.get(sig);
        if (prev !== m) _h.freeMeshGL(prev);
        _h.meshCacheDelete(sig);
    }
    _h.spareMesh = m;
    _h.meshCacheSet(sig, m);
    _h.evictMeshCache(protectedSig);
    if (typeof window !== 'undefined') {
        _h._DBG.spareMesh = _h.spareMesh
            ? (_h.spareMesh._spareMeta || (_h.spareMesh._spareMeta = { sig: _h.spareMesh.sig, bytes: _h.spareMesh.bytes }))
            : null;
    }
}

function restoreMesh(sig) {
    let m = (_h.spareMesh && _h.spareMesh.sig === sig) ? _h.spareMesh : null;
    if (!m && _h.meshCache.has(sig)) {
        m = _h.meshCache.get(sig);
    }
    if (!m) return false;
    // INVARIANT: A MESH CACHED BEFORE THE TABLE EXISTED IS NOT A RESTORE - IT IS THE TABLE THROWN AWAY.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l5135-a-mesh-cached-before-the-tab
    if (m.stationsOnly && (!_h.stationDraw || !m.residentStations)) return false;
    if (_h.stationDraw && _h.residentStations && !m.residentStations) return false;
    const capEntries = _h.effectiveMeshCacheMaxEntries();
    const canKeepInPlace = !!(!_h.appResized && _h.meshCache.has(sig)
        && _h.meshCache.size < capEntries && _h.meshCacheBytesTotal <= _h.meshCacheMaxBytes);
    if (canKeepInPlace) {
        const outReady = !!(_h.activeCacheEntry && _h.activeCacheEntry._inMeshCache
            && (_h.activeCacheEntry.stationsOnly ? !_h.buf3 : _h.activeCacheEntry.glFillBuf === _h.buf3)
            && _h.activeCacheEntry.glEdgeBuf === _h.bufInk
            && _h.activeCacheEntry.glPalTex === _h.palTex);
        if (!outReady && _h.appSig && _h.appSig !== sig) _h.keepMesh(_h.appSig, sig);
        _h.spareMesh = m;
        const ok = _h.activateMesh(m, outReady);
        _h.activeCacheEntry = (ok && m._inMeshCache) ? m : null;
        if (!ok) _h.spareMesh = null;
        return ok;
    }
    // Remove `sig` before `keepMesh(appSig, sig)` so the newly active resident
    // mesh does not occupy a cache slot during cyclic K+1 viewer switching.
    if (_h.meshCache.has(sig)) _h.meshCacheDelete(sig);
    // 🔴 AND IT DOES NOT CARRY THE STATION TABLE. The slot holds a mesh -
    // fills, edges, centroids, the residue map - and on the station path the
    // ribbon's GEOMETRY is not in any of those: it is in the station textures,
    // which describe whatever frame was drawn last. So a restore is only half
    // the picture, and the caller must not let it claim the signature until
    // the other half has been written. See the note at the call site.
    _h.keepMesh(_h.appSig, sig);         // the exchange
    const ok = _h.activateMesh(m, false);
    _h.activeCacheEntry = null;
    _h.spareMesh = ok ? m : null;
    return ok;
}

function releaseOwner(renderer) {
    _h.liveOwnersCached = -1;
    if (!renderer) return;
    _h.rendererFailCount.delete(renderer);
    if (_h.appOwner === renderer || (_h.activeCacheEntry && _h.activeCacheEntry.owner === renderer)) {
        _h.activeCacheEntry = null;
    }
    if (_h.tubeOwner === renderer || (_h.activeTubeEntry && _h.activeTubeEntry.owner === renderer)) {
        _h.activeTubeEntry = null;
    }
    for (const [k, e] of [..._h.meshCache.entries()]) {
        if (e && e.owner === renderer) {
            _h.meshCacheDelete(k);
            if (_h.spareMesh === e) _h.spareMesh = null;
            _h.freeMeshGL(e);
        }
    }
    if (_h.spareMesh && _h.spareMesh.owner === renderer) {
        _h.freeMeshGL(_h.spareMesh);
        _h.spareMesh = null;
    }
    for (const [k, e] of [..._h.tubeCache.entries()]) {
        if (e && e.owner === renderer) {
            _h.tubeCacheDelete(k);
            if (_h.spareTube === e) _h.spareTube = null;
            _h.freeTubeGL(e);
        }
    }
    if (_h.spareTube && _h.spareTube.owner === renderer) {
        _h.freeTubeGL(_h.spareTube);
        _h.spareTube = null;
    }
    if (_h.tubeOwner === renderer) {
        if (_h.bufTube && !_h.isCachedTubeHandle('glTubeBuf', _h.bufTube)) _h.dropGLBuf(_h.bufTube);
        _h.bufTube = _h.gl ? _h.trackGL(_h.gl.createBuffer()) : null;
        _h.tubeOwner = null;
        _h.tubeSig = null;
        _h.tubeLive = null;
        _h.tubeCount = 0;
    }
    const ownedVisSlot = _h.rendererVisSlots.get(renderer);
    if (ownedVisSlot) {
        if (_h.visSlotRegistry) _h.visSlotRegistry.unregister(ownedVisSlot);
        if (ownedVisSlot.countedEpoch === _h.glEpoch) {
            _h.visSlotCount = Math.max(0, _h.visSlotCount - 1);
            ownedVisSlot.countedEpoch = -1;
        }
        if (ownedVisSlot.tex && _h.gl && _h.isLiveGL(ownedVisSlot.tex)) _h.dropGLTex(ownedVisSlot.tex);
        if (_h.visTex === ownedVisSlot.tex) {
            _h.visTex = null; _h.visW = 0; _h.visH = 0; _h.visData = null; _h.visStamp = ''; _h.visStateStamp = '';
        }
        _h.rendererVisSlots.delete(renderer);
    }
    if (_h.appOwner === renderer) {
        _h.releaseUnsharedLiveGL(null, null, null);
        _h.buf3 = null; _h.bufInk = null;
        _h.palTex = null; _h.palW = 0; _h.palH = 0; _h.appPalSig = '';
        _h.edgeCount = 0;
        _h.clearResident();
        _h.setAppState(null);
        _h.lastFill = null; _h.lastEdges = null;
        _h.lastFillBytes = 0; _h.lastEdgeBytes = 0;
    }
    if (_h._DIRECT.getLastRenderOwner() === renderer) _h._DIRECT.setLastRenderOwner(null);
    if (_h._DIRECT.getDirectOwner() === renderer) _h.releaseDirect();
    _h.leaveViewportOverlay(renderer);
    _h.leaveDirectGroup(renderer);
}

function invalidateOwner(renderer) {
    if (!renderer) return;
    if (_h.appOwner === renderer || (_h.activeCacheEntry && _h.activeCacheEntry.owner === renderer)) {
        _h.activeCacheEntry = null;
    }
    if (_h.tubeOwner === renderer || (_h.activeTubeEntry && _h.activeTubeEntry.owner === renderer)) {
        _h.activeTubeEntry = null;
    }
    for (const [k, e] of [..._h.meshCache.entries()]) {
        if (e && e.owner === renderer) {
            _h.meshCacheDelete(k);
            if (_h.spareMesh === e) _h.spareMesh = null;
            _h.freeMeshGL(e);
        }
    }
    if (_h.spareMesh && _h.spareMesh.owner === renderer) {
        _h.freeMeshGL(_h.spareMesh);
        _h.spareMesh = null;
        if (typeof window !== 'undefined' && _h._DBG.spareMesh) _h._DBG.spareMesh = null;
    }
    for (const [k, e] of [..._h.tubeCache.entries()]) {
        if (e && e.owner === renderer) {
            _h.tubeCacheDelete(k);
            if (_h.spareTube === e) _h.spareTube = null;
            _h.freeTubeGL(e);
        }
    }
    if (_h.spareTube && _h.spareTube.owner === renderer) {
        _h.freeTubeGL(_h.spareTube);
        _h.spareTube = null;
    }
    if (_h.appOwner === renderer) {
        _h.setAppState(null);
        _h.appColourKey = ''; _h.appPalComplete = true; _h.appPalSig = '';
        _h.lastFill = null; _h.lastEdges = null;
        _h.lastFillBytes = 0; _h.lastEdgeBytes = 0;
        _h.ribbonPart = null; _h.otherPart = null;
        _h.clearResident();
        _h.appOwner = null;
    }
    if (_h.tubeOwner === renderer) {
        _h.tubeOwner = null;
        _h.tubeSig = null;
        _h._TUBE.tubeTriKey = null;
        _h.tubeLive = null;
        _h.tubeCount = 0;
    }
}

function invalidate() {
    _h.setAppState(null); _h.appColourKey = ''; _h.appPalComplete = true; _h.appPalSig = '';
    _h.tubeSig = null; _h._TUBE.tubeTriKey = null;
    _h.clearMeshCache();
    _h.clearTubeCache();
    _h.lastFill = null; _h.lastEdges = null;
    _h.ribbonPart = null;
    _h.otherPart = null;
    _h.clearResident();
}

function viewSpanOf(renderer, canFast) {
    const fs = renderer._gpuFastSpan;
    const useFastCache = !!(canFast && !renderer.shownObjects && !(renderer.overlayState && renderer.overlayState.enabled));
    if (useFastCache && fs) {
        const o = renderer.objectsData && renderer.objectsData[renderer.currentObjectName];
        const vs = renderer.viewerState;
        const c = vs && vs.center;
        if (fs.o === o && fs.vsCenter === c && fs.maxExtent === (o && o.maxExtent)
            && fs.zoom === (vs && vs.zoom) && fs.ortho === (vs && vs.ortho)
            && fs.extent === (vs && vs.extent) && fs.extAsp === (vs && vs.extentAspect)
            && (!c || (fs.cx === c.x && fs.cy === c.y && fs.cz === c.z))) {
            return fs.res;
        }
    }
    const o = (renderer.drawnStats && renderer.drawnStats())
        || (renderer.objectsData && renderer.objectsData[renderer.currentObjectName]);
    let c = renderer.viewerState.center;
    if (!c && renderer._computeViewCentre) c = renderer._computeViewCentre(o);
    const fallbackExtent = (renderer.viewerState && renderer.viewerState.extent > 0)
        ? renderer.viewerState.extent
        : ((o && o.maxExtent > 0) ? o.maxExtent : 30.0);
    const half = renderer._viewHalfSpan
        ? renderer._viewHalfSpan(o)
        : { x: fallbackExtent, y: fallbackExtent };
    if (!useFastCache) {
        _h._viewSpanSlowScratch.centre[0] = c ? c.x : 0;
        _h._viewSpanSlowScratch.centre[1] = c ? c.y : 0;
        _h._viewSpanSlowScratch.centre[2] = c ? c.z : 0;
        _h._viewSpanSlowScratch.half = half;
        return _h._viewSpanSlowScratch;
    }
    let res = fs ? fs.res : null;
    if (!res) res = { centre: [0, 0, 0], half };
    res.centre[0] = c ? c.x : 0;
    res.centre[1] = c ? c.y : 0;
    res.centre[2] = c ? c.z : 0;
    res.half = half;
    const rawO = renderer.objectsData && renderer.objectsData[renderer.currentObjectName];
    const vs = renderer.viewerState;
    const vc = vs && vs.center;
    const rec = fs || (renderer._gpuFastSpan = {
        o: null, vsCenter: null, cx: 0, cy: 0, cz: 0,
        maxExtent: undefined, zoom: undefined, ortho: undefined,
        extent: undefined, extAsp: undefined, res,
    });
    rec.o = rawO;
    rec.vsCenter = vc;
    rec.cx = vc ? vc.x : 0; rec.cy = vc ? vc.y : 0; rec.cz = vc ? vc.z : 0;
    rec.maxExtent = rawO && rawO.maxExtent;
    rec.zoom = vs && vs.zoom; rec.ortho = vs && vs.ortho;
    rec.extent = vs && vs.extent; rec.extAsp = vs && vs.extentAspect;
    rec.res = res;
    return res;
}

function _layerZPadFn(zr) {
    return _h._layerZPadLayers.expandZRange(_h._layerZPadRenderer, zr, _h._layerZPadCentre);
}

function _fillLayerPassInput(fbo, w, h, vx, vy, displayWidth, displayHeight, rot, scale, centre, persp, fl, zRange, ca, paper, cNear, cFar, cFade, cPlanes) {
    _h._layerClipScratch.near = cNear;
    _h._layerClipScratch.far = cFar;
    _h._layerClipScratch.fade = cFade;
    const p = _h._layerPassInput;
    p.fbo = fbo; p.w = w; p.h = h; p.vx = vx; p.vy = vy;
    p.displayWidth = displayWidth; p.displayHeight = displayHeight;
    p.rot = rot; p.scale = scale; p.centre = centre;
    p.persp = persp; p.fl = fl; p.zRange = zRange;
    p.clearAlpha = ca; p.paper = paper;
    p.clip = _h._layerClipScratch; p.clipPlanes = cPlanes;
    return p;
}

function spanFit(displayWidth, displayHeight, half) {
    const hx = (half && half.x > 0) ? half.x : 1;
    const hy = (half && half.y > 0) ? half.y : 1;
    return Math.min(displayWidth / (hx * 2), displayHeight / (hy * 2));
}

function captureAppProjection(renderer, dw, dh) {
    if (!_h.appPos || !_h.appPos.length) return null;
    const R = _h.currentRot();
    let buf = renderer._appPickBuf;
    if (!buf) {
        buf = {
            appPos: _h.appPos,
            rot: [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
            viewShift: [0, 0, 0],
            persp: false,
            fl: 0,
            sc: 1,
            dw: 0,
            dh: 0,
        };
        renderer._appPickBuf = buf;
    }
    buf.appPos = _h.appPos;
    const br = buf.rot;
    const b0 = br[0], b1 = br[1], b2 = br[2];
    const r0 = R[0], r1 = R[1], r2 = R[2];
    b0[0] = r0[0]; b0[1] = r0[1]; b0[2] = r0[2];
    b1[0] = r1[0]; b1[1] = r1[1]; b1[2] = r1[2];
    b2[0] = r2[0]; b2[1] = r2[1]; b2[2] = r2[2];
    buf.viewShift[0] = _h.viewShift[0];
    buf.viewShift[1] = _h.viewShift[1];
    buf.viewShift[2] = _h.viewShift[2];
    buf.persp = _h.isPersp();
    buf.fl = _h.focalLength();
    buf.sc = _h.drawScale() / _h.pixelRatio;
    buf.dw = dw;
    buf.dh = dh;
    return buf;
}

function projectPositions(renderer, dw, dh, snap, onlySet) {
    const n = renderer.coords ? renderer.coords.length : 0;
    const src = snap ? snap.appPos : _h.appPos;
    if (!src || !renderer.screenX || renderer.screenX.length < n) return false;
    const R = snap ? snap.rot : _h.currentRot();
    const persp = snap ? snap.persp : _h.isPersp();
    const fl = snap ? snap.fl : _h.focalLength();
    // EXACTLY WHAT THE FILLS ARE DRAWN AT, in display pixels: the mesh's scale
    // carries the zoom and the view span it was captured under, and drawScale
    // divides both out and applies the live ones. A halo that used a different
    // scale from the picture it sits on is a halo in the wrong place.
    const sc = snap ? snap.sc : (_h.drawScale() / _h.pixelRatio);
    const outW = snap ? snap.dw : dw;
    const outH = snap ? snap.dh : dh;
    const vs = snap ? snap.viewShift : _h.viewShift;
    const cx = outW / 2;
    const cy = outH / 2;
    renderer.screenFrameId++;
    const fid = renderer.screenFrameId;
    const mask = renderer.visiblePositions;
    const marked = renderer.selectionInk ? renderer.selectionInk() : renderer.residueSelection;
    const shown = (i) => !mask || (mask.has ? mask.has(i) : !!mask[i])
        || !!(marked && marked.has(i));
    const lw = (renderer.lineWidth || 3.0) * sc;
    const projectOne = (i) => {
        const o = i * 3;
        if (o + 2 >= src.length || !(src[o] === src[o])) {
            renderer.screenValid[i] = 0;
            return;
        }
        if (!shown(i)) { renderer.screenValid[i] = 0; return; }
        const x = src[o] + vs[0];
        const y = src[o + 1] + vs[1];
        const z = src[o + 2] + vs[2];
        const vx = R[0][0] * x + R[0][1] * y + R[0][2] * z;
        const vy = R[1][0] * x + R[1][1] * y + R[1][2] * z;
        const vz = R[2][0] * x + R[2][1] * y + R[2][2] * z;
        let pe = 1;
        if (persp) {
            const dz = fl - vz;
            if (dz <= 0.1) { renderer.screenValid[i] = 0; return; }
            pe = fl / dz;
        }
        renderer.screenX[i] = cx + vx * sc * pe;
        renderer.screenY[i] = cy - vy * sc * pe;
        const rr = renderer._positionRadiiPx
            ? renderer._positionRadiiPx(i, lw, 0.5, pe, sc) : null;
        renderer.screenRadius[i] = rr ? rr.pick : Math.max(2, lw * 0.25 * pe);
        if (rr && renderer.screenDrawRadius) renderer.screenDrawRadius[i] = rr.drawn;
        renderer.screenValid[i] = fid;
    };
    if (onlySet && onlySet.size) {
        _h.projectMarkCalls++;
        for (const i of onlySet) {
            if (i >= 0 && i < n) projectOne(i);
        }
        return true;
    }
    _h.projectCalls++;
    for (let i = 0; i < n; i++) projectOne(i);
    renderer._pickIdx = null;
    if (renderer._appPickPending === snap) renderer._appPickPending = null;
    return true;
}

function projectPending(renderer, snap, onlySet) {
    if (!renderer || !snap) return false;
    return _h.projectPositions(renderer, snap.dw, snap.dh, snap, onlySet);
}

function bufferFits(w, h) {
    if (!_h.gl) return true;                 // nothing made yet; the caller inits
    return _h.gl.drawingBufferWidth >= w && _h.gl.drawingBufferHeight >= h;
}

function wakeTrackedViewers(reason, extraViewers) {
    const toWake = new Set(extraViewers || []);
    if (_h._DIRECT.getDirectOwner()) toWake.add(_h._DIRECT.getDirectOwner());
    if (_h._DIRECT.getLastRenderOwner()) toWake.add(_h._DIRECT.getLastRenderOwner());
    for (const g of _h._DIRECT.getDirectGroups().values()) {
        for (const v of g.viewers) toWake.add(v);
    }
    for (const v of _h._DIRECT.getVoViewers()) toWake.add(v);
    for (const v of _h._DIRECT.getVoKnownViewers()) toWake.add(v);
    if (typeof window !== 'undefined' && window.py2dmol_viewers) {
        for (const entry of Object.values(window.py2dmol_viewers)) {
            if (entry && entry.renderer) toWake.add(entry.renderer);
        }
    }
    const sched = (typeof window !== 'undefined') ? window.py2dmolScheduler : null;
    for (const v of toWake) {
        if (!v || v._disposed || (v.canvas && v.canvas.isConnected === false)) continue;
        if (sched && typeof sched.markDirty === 'function') sched.markDirty(v, reason);
        else if (typeof v.renderSoon === 'function') v.renderSoon(reason);
    }
}

function createAppCanvas(w, h, compose, forceVO, renderer, ctx) {
    const cv = document.createElement('canvas');
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        let useVO = !!(_h._DIRECT.getViewportOverlayOn() || forceVO);
        if (!useVO && !compose && _h._DIRECT.getDirectWant() && _h._DIRECT.getDirectHolds() <= 0 && _h._DIRECT.getDirectGroups().size === 0
            && window.py2dmol_viewers) {
            let gpuCount = 0;
            for (const k in window.py2dmol_viewers) {
                const r = window.py2dmol_viewers[k] && window.py2dmol_viewers[k].renderer;
                if (r && r.useGPU !== false && !r._disposed
                    && r._gpuDirectMode !== 'blit' && r._gpuDirectMode !== 'scratch') {
                    if (++gpuCount >= 2) { useVO = true; break; }
                }
            }
        }
        if (useVO) {
            const de = (!forceVO && document.documentElement) ? document.documentElement : null;
            const vwCss = Math.max(1, (de && de.clientWidth) || window.innerWidth || 1);
            const vhCss = Math.max(1, (de && de.clientHeight) || window.innerHeight || 1);
            const dpr = window.devicePixelRatio || 1;
            const scaleMul = _h.softwareGL ? Math.min(1, 1.0 / Math.max(1, dpr)) : 1;
            cv.width = Math.max(1, Math.round(vwCss * dpr * scaleMul));
            cv.height = Math.max(1, Math.round(vhCss * dpr * scaleMul));
        } else if (w > 0 && h > 0) {
            // Single direct-present viewer uses exact canvas size w x h immediately so ANGLE doesn't resize the GL swapchain on frame 0.
            if (renderer && ctx && _h.canPresent(renderer, ctx, compose)) {
                cv.width = w;
                cv.height = h;
            } else {
                cv.width = _h.bucketDim(w);
                cv.height = _h.bucketDim(h);
            }
        }
    }
    cv.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        if (cv !== _h.appCv) return;
        const tracked = [];
        if (_h._DIRECT.getDirectOwner()) tracked.push(_h._DIRECT.getDirectOwner());
        for (const g of _h._DIRECT.getDirectGroups().values()) {
            for (const v of g.viewers) tracked.push(v);
        }
        for (const v of _h._DIRECT.getVoViewers()) tracked.push(v);
        for (const v of _h._DIRECT.getVoKnownViewers()) tracked.push(v);
        _h.releaseViewportOverlay();
        _h.releaseDirect();
        for (const g of _h._DIRECT.getDirectGroups().values()) {
            if (_h.appCv && g.layerWrap && _h.appCv.parentNode === g.layerWrap) {
                g.layerWrap.removeChild(_h.appCv);
            }
            if (g.layerWrap) g.layerWrap.style.display = 'none';
            g.needsClear = true;
            g.geomDirty = true;
            g._lastAppCss = '';
            g._lastAppW = 0; g._lastAppH = 0; g._lastDprX = 0; g._lastDprY = 0;
        }
        _h._DIRECT.setDirectGroupShown(false);
        _h._DIRECT.setActiveDirectGroup(null);
        _h._DIRECT.getDirectGroupDrew().clear();
        if (_h.appCv && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
        _h._DIRECT.setDirectShown(false); _h._DIRECT.setDirectGeom('');
        _h.appCv = null; _h.setAppState(null); _h.tubeSig = null; _h.clearResident(); _h.clearGL();
        _h.wakeTrackedViewers('webglcontextlost', tracked);
    });
    return cv;
}

function prewarmVO() {
    if (_h.gl || !_h.available() || !_h._DIRECT.getDirectWant() || _h._DIRECT.getDirectHolds() > 0 || _h._DIRECT.getDirectGroups().size > 0) return false;
    if (!_h.appCv) _h.appCv = _h.createAppCanvas(0, 0, null, true);
    return _h.initGL(_h.appCv);
}

function prewarmGL(opts) {
    if (!_h.available()) return false;
    const cfg = (opts && typeof opts === 'object') ? opts : {};
    const mode = cfg.prewarm || 'cartoon';
    const prewarmOpts = {
        prewarm: mode,
        wantAO: cfg.wantAO === true,
        wantInk: cfg.wantInk !== false,
        clean: cfg.clean === true,
    };
    if (typeof cfg.antialias === 'boolean') prewarmOpts.antialias = cfg.antialias;
    const maxCap = Math.min(2048, _h.maxGLBackingDim());
    const rawW = (typeof cfg.minW === 'number' && Number.isFinite(cfg.minW) && cfg.minW > 0)
        ? Math.min(maxCap, Math.round(cfg.minW)) : 0;
    const rawH = (typeof cfg.minH === 'number' && Number.isFinite(cfg.minH) && cfg.minH > 0)
        ? Math.min(maxCap, Math.round(cfg.minH)) : 0;
    const targetW = rawW > 0 ? _h.bucketDim(rawW) : 0;
    const targetH = rawH > 0 ? _h.bucketDim(rawH) : 0;
    if (!_h.appCv) {
        _h.appCv = _h.createAppCanvas(0, 0, null, false);
        if (targetW > 0 && targetH > 0) {
            _h.appCv.width = targetW;
            _h.appCv.height = targetH;
        }
    } else if (targetW > 0 && targetH > 0
        && !_h.appOwner && !_h._DIRECT.getDirectShown() && !_h._DIRECT.getDirectGroupShown() && !_h._DIRECT.getViewportOverlayShown()) {
        if (_h.appCv.width < targetW) _h.appCv.width = targetW;
        if (_h.appCv.height < targetH) _h.appCv.height = targetH;
    }
    if (!_h.gl) return _h.initGL(_h.appCv, prewarmOpts);
    _h.prewarmAppProgs(prewarmOpts);
    return true;
}

function _appPrewarmOpts(renderer, prewarmMode) {
    const mode = prewarmMode || 'cartoon';
    const wantAO = mode === 'tube'
        ? (!renderer || renderer.shadowEnabled !== false)
        : !!(renderer && renderer.cartoonAO === true && renderer.shadowEnabled !== false);
    const wantInk = !renderer || (renderer.outlineMode !== 'none' && (renderer.relativeOutlineWidth || 0) > 0);
    const hasClip = !!(renderer && ((renderer.clipSlabOn && renderer.clipSlabOn())
        || (renderer.clipPlanes && renderer.clipPlanes.length > 0)));
    const hasOp = !!(renderer && ((typeof renderer.drawnOpacity === 'function'
        && renderer.drawnOpacity() && renderer.drawnOpacity().size > 0)
        || (renderer._highlightState && renderer._highlightState.dimUnmarked)));
    return {
        prewarm: mode,
        wantAO,
        wantInk,
        clean: mode === 'cartoon' && !wantAO && !hasClip && !hasOp,
    };
}

function ensureAppCanvasAndGL(renderer, ctx, w, h, compose, prewarmMode) {
    if (!_h.appCv) _h.appCv = _h.createAppCanvas(w, h, compose, false, renderer, ctx);
    if (_h.gl) return true;
    if (!_h.initGL(_h.appCv, _h._appPrewarmOpts(renderer, prewarmMode))) return false;
    return true;
}

function checkDeferredSoftwareGL(renderer, ctx, w, h, compose, prewarmMode) {
    if (_h.softwareGLChecked || !_h.gl || !renderer || !renderer._glColdRendered) return null;
    _h.detectSoftwareGL(_h.gl);
    if (_h.softwareGL && !_h.swAaDropped) {
        _h.swAaDropped = true;
        try {
            const ext = _h.gl.getExtension('WEBGL_lose_context');
            if (ext) ext.loseContext();
        } catch (_) {}
        if (_h.appCv && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
        _h.clearGL();
        _h.appCv = _h.createAppCanvas(w, h, compose, false, renderer, ctx);
        const nextInfo = _h.prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!nextInfo) return false;
        if (!_h.initGL(_h.appCv, { antialias: false, ..._h._appPrewarmOpts(renderer, prewarmMode) })) {
            _h.availCache = false;
            return false;
        }
        if (typeof window !== 'undefined' && window.py2dmol_viewers) {
            for (const entry of Object.values(window.py2dmol_viewers)) {
                const other = entry && entry.renderer;
                if (other && other !== renderer && !other._disposed && other._glColdRendered && typeof other.renderSoon === 'function') {
                    other.renderSoon('sw-gl-reset');
                }
            }
        }
        return nextInfo;
    }
    return null;
}

function makePalSourceFn(renderer) {
    if (renderer._gpuPalFn) return renderer._gpuPalFn;
    const fn = () => {
        const C = window.py2dmolCartoon;
        const live = (C && C.resolveSegmentColors)
            ? C.resolveSegmentColors(renderer, _h.appColors) : null;
        return live || _h.appColors;
    };
    renderer._gpuPalFn = fn;
    return fn;
}

function hasActivePlugin(r) {
    if (typeof window === 'undefined') return false;
    const P = window.py2dmolPlugins;
    if (!P) return false;
    if (P.list) return P.list.length > 0;
    return !!(P.key && P.key(r));
}

function fastMatchGpuSnap(r, w, h, colors) {
    const s = r._gpuFastSnap;
    if (!s || _h.stationDraw) return null;
    if (_h.hasActivePlugin(r)) return null;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return null;
    if (s.w !== w || s.h !== h || s.objName !== r.currentObjectName) return null;
    const objs = r.objectsData;
    const o = objs && objs[r.currentObjectName];
    if (s.o !== o || s.frame !== r.currentFrame) return null;
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return null;
    const fi = r.currentFrame >= 0 ? r.currentFrame : 0;
    const fr = o && o.frames && o.frames[fi];
    if (s.frObj !== fr || (fr && fr.color)) return null;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    if (s.coords !== co || s.coordsLen !== coLen || s.coordsVer !== (r._coordsVersion || 0)) return null;
    if (coLen > 0) {
        const p0 = co[0];
        const pm = co[coLen >> 1];
        const pe = co[coLen - 1];
        if (s.p0 !== p0 || s.pm !== pm || s.pe !== pe) return null;
        if (p0 && (p0.x !== s.p0x || p0.y !== s.p0y || p0.z !== s.p0z)) return null;
        if (pm && (pm.x !== s.pmx || pm.y !== s.pmy || pm.z !== s.pmz)) return null;
        if (pe && (pe.x !== s.pex || pe.y !== s.pey || pe.z !== s.pez)) return null;
    }
    const segLen = r.segmentIndices ? r.segmentIndices.length : -1;
    if (s.segLen !== segLen) return null;
    const vp = r.visiblePositions;
    if (s.visPos !== vp || s.visPosSize !== (vp ? vp.size : -1)) return null;
    const scSize = r.sidechainMap ? r.sidechainMap.size : 0;
    if (s.scMap !== r.sidechainMap || s.scSize !== scSize) return null;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    if (s.shownSc !== shownSc || s.shownScSize !== (shownSc ? shownSc.size : -1)) return null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    if (s.bb !== bb || s.bbSize !== (bb ? bb.size : -1)) return null;
    const vs = r.viewerState;
    if (s.zoom !== (vs && vs.zoom) || s.ortho !== (vs && vs.ortho)
        || s.vsExtent !== (vs && vs.extent) || s.extAsp !== (vs && vs.extentAspect)
        || s.maxExtent !== (o && o.maxExtent)) return null;
    if (s.lineWidth !== r.lineWidth || s.thick !== r.cartoonThickness
        || s.flat !== r.cartoonSheetFlat || s.detail !== r.cartoonDetail
        || s.arrows !== r.cartoonArrows || s.rich !== r.cartoonRichardson
        || s.cstyle !== r.cartoonStyle || s.row !== r.relativeOutlineWidth
        || s.omode !== r.outlineMode || s.naSmooth !== r.naSmooth
        || s.plates !== r.cartoonBasePlates || s.showSticks !== r.showSticks
        || s.contactWidth !== r.contactWidth || s.exportPx !== r._exportPxScale) return null;
    const wantInk = (r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none';
    const hasResEd = !!(_h.residentEdges && _h.residentEdges.ed && _h.residentEdges.ed.length);
    if (s.wantInk !== wantInk || (!wantInk && s.sigHasEdge !== hasResEd)) return null;
    if (s.oBases !== (o && o.bases) || s.oBasesSize !== (o && o.bases ? o.bases.size : -1)) return null;
    if (s.oElems !== (o && o.elements) || s.oElemsSize !== (o && o.elements ? o.elements.size : -1)) return null;
    if (s.colors !== colors || s.halvesLen !== (colors && colors.halves ? colors.halves.length : 0)) return null;
    if (s.colorMode !== r.colorMode || s.ssPalette !== r.ssPalette) return null;
    const effMode = r._getEffectiveColorMode ? r._getEffectiveColorMode() : (r.colorMode || '');
    if (s.effMode !== effMode) return null;
    return s;
}

function recordGpuSnap(r, w, h, colors, sigBody, sig, palSig, colourKey, modelCenter) {
    if (_h.stationDraw) return;
    if (_h.hasActivePlugin(r)) return;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return;
    const fi = r.currentFrame >= 0 ? r.currentFrame : 0;
    const fr = o && o.frames && o.frames[fi];
    if (fr && fr.color) return;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    const p0 = coLen > 0 ? co[0] : null;
    const pm = coLen > 0 ? co[coLen >> 1] : null;
    const pe = coLen > 0 ? co[coLen - 1] : null;
    const vp = r.visiblePositions;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    const vs = r.viewerState;
    const wantInk = (r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none';
    const hasResEd = !!(_h.residentEdges && _h.residentEdges.ed && _h.residentEdges.ed.length);
    const mc = [modelCenter[0], modelCenter[1], modelCenter[2]];
    let resMapObj = r._gpuResMap;
    if (!resMapObj) resMapObj = (r._gpuResMap = { nBase: coLen, sidechainMap: r.sidechainMap || null });
    else { resMapObj.nBase = coLen; resMapObj.sidechainMap = r.sidechainMap || null; }
    r._gpuFastSnap = {
        w, h,
        objName: r.currentObjectName, o,
        frame: r.currentFrame, frObj: fr,
        coords: co, coordsLen: coLen, coordsVer: r._coordsVersion || 0,
        p0, pm, pe,
        p0x: p0 ? p0.x : 0, p0y: p0 ? p0.y : 0, p0z: p0 ? p0.z : 0,
        pmx: pm ? pm.x : 0, pmy: pm ? pm.y : 0, pmz: pm ? pm.z : 0,
        pex: pe ? pe.x : 0, pey: pe ? pe.y : 0, pez: pe ? pe.z : 0,
        segLen: r.segmentIndices ? r.segmentIndices.length : -1,
        visPos: vp, visPosSize: vp ? vp.size : -1,
        scMap: r.sidechainMap, scSize: r.sidechainMap ? r.sidechainMap.size : 0,
        shownSc, shownScSize: shownSc ? shownSc.size : -1,
        bb, bbSize: bb ? bb.size : -1,
        zoom: vs && vs.zoom, ortho: vs && vs.ortho,
        vsExtent: vs && vs.extent, extAsp: vs && vs.extentAspect,
        maxExtent: o && o.maxExtent,
        lineWidth: r.lineWidth, thick: r.cartoonThickness,
        flat: r.cartoonSheetFlat, detail: r.cartoonDetail,
        arrows: r.cartoonArrows, rich: r.cartoonRichardson,
        cstyle: r.cartoonStyle, row: r.relativeOutlineWidth,
        omode: r.outlineMode, naSmooth: r.naSmooth,
        plates: r.cartoonBasePlates, showSticks: r.showSticks,
        contactWidth: r.contactWidth, exportPx: r._exportPxScale,
        wantInk, sigHasEdge: wantInk || hasResEd,
        oBases: o && o.bases, oBasesSize: o && o.bases ? o.bases.size : -1,
        oElems: o && o.elements, oElemsSize: o && o.elements ? o.elements.size : -1,
        colors, halvesLen: colors && colors.halves ? colors.halves.length : 0,
        colorMode: r.colorMode, ssPalette: r.ssPalette,
        effMode: r._getEffectiveColorMode ? r._getEffectiveColorMode() : (r.colorMode || ''),
        sigBody, sig, palSig, colourKey,
        modelCenter: mc, resMap: resMapObj,
        palSourceFn: _h.makePalSourceFn(r),
    };
}

function syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig) {
    let rm = fastSnap ? fastSnap.resMap : renderer._gpuResMap;
    if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
    else if (!fastSnap) { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
    if (_h.resMap !== rm) _h.setResidueMap(rm);
    _h.setPaletteSource(fastSnap ? fastSnap.palSourceFn : _h.makePalSourceFn(renderer));
    _h.setDefaultParams(prmGetter);
    _h.setSize(displayWidth, displayHeight);
    if (sig && (_h.appOwner !== renderer || _h.appSig !== sig)) {
        _h.appOwner = renderer || null;
        renderer._lastGpuSig = sig;
    }
}

const _raSt = {
    stationFast: false,
    stationMeshThisFrame: null,
    pluginNow: '',
    reenter: false,
};

function _tryStationFastPath(renderer, displayWidth, displayHeight, colors, sig, topoSig, prm, stationOwnerKey) {
    _raSt.stationFast = false;
    _raSt.stationMeshThisFrame = null;
    _raSt.reenter = false;
        if (!_h.stationDraw) {
            _h.stationDecline = 'the station path is off (setStationDraw)';
        } else if (!_h.appTopoSig) {
            _h.stationDecline = 'there was no previous topological key to compare'
                + ' against - the last frame did not leave one';
        }
        if (_h.stationDraw && topoSig !== _h.appTopoSig && _h.appTopoSig) {
            const a = String(_h.appTopoSig).split('|');
            const b = String(topoSig).split('|');
            const at = [];
            for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
                if (a[i] !== b[i]) at.push(`${i}: ${a[i]} -> ${b[i]}`);
            }
            _h._DBG.topoMoved = at;
            _h.stationDecline = 'the topological key moved at ' + at.join('; ');
        }
        // INVARIANT: AND THE TABLE MUST COVER THE WHOLE MESH, NOT A PREFIX OF IT.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6199-and-the-table-must-cover-the
        const tail = _h.resident ? _h.resident.count - (_h.residentStations
            ? _h.residentStations.count : 0) : 0;
        // 🔴 A CONTACT OR A PLUGIN LINE IS ALL EDGES AND NO FILL, so on a
        // structure with no ligand `tail` is 0 and the tail was never rebuilt:
        // every contact and plugin line stayed where the mesh was built while
        // the ribbon moved on (tests/station_tail.py, 1,890 and 4,316 px).
        // A plugin whose key moved needs no term of its own here - anything it
        // drew is already fill or edges, and one that starts drawing changes
        // the prim count, which fails the station mapping and rebuilds.
        const tailEdges = (_h.residentPartSpans && _h.residentPartSpans.length >= 3)
            ? (_h.residentStationedSide
                ? _h.residentPartSpans[2].edgeLen
                : _h.residentPartSpans[1].edgeLen + _h.residentPartSpans[2].edgeLen)
            : 0;
        const pluginNow = _h.pluginKeyOf(renderer);
        _raSt.pluginNow = pluginNow;
        const pluginMoved = pluginNow !== _h.residentPluginKey;
        const hasTail = tail > 0 || tailEdges > 0;
        // 🔴 EVERY WAY PAST THIS BRANCH HAS TO HAVE A NAME. The four conditions
        // below are each a decline, and two of them - no resident mesh, no
        // station table - were not named by anything above: a frame that
        // rebuilt for one of those reported "no reason recorded", which is the
        // fault stationDecline was added to fix, one layer further in.
        if (sig !== _h.appSig && !_h.stationDecline) {
            if (!_h.resident) {
                _h.stationDecline = 'there is no resident mesh to update';
            } else if (!_h.residentStations) {
                _h.stationDecline = 'there is no station table: '
                    + (_h.stationRefusal || 'installStations did not run');
            }
        }
        // 🔴 WHY THIS GATE SAID NO, named. A frame that takes neither the
        // station path nor a rebuild draws the PREVIOUS frame's geometry under
        // this frame's coordinates, and the counters for the two paths both
        // read zero - so the reason has to be recorded where the decision is
        // made. See tests/outline_sync.py --play, the first wrap after Play.
        if (typeof window !== 'undefined' && _h._DBG.gateProbe) {
            _h._DBG.gateWhy = {
                // the two strings themselves, because "they are equal" is not
                // the same fact as "they should have been"
                sigNow: String(sig), sigWas: String(_h.appSig),
                sigSame: sig === _h.appSig,
                noResident: !_h.resident,
                noStations: !_h.residentStations,
                notDrawing: !_h.stationDraw,
                topoMoved: topoSig !== _h.appTopoSig,
            };
        }
        // INVARIANT: A RESIZE IS A REDRAW FOR THE RIBBON AND NOT YET FOR THE TAIL.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6268-a-resize-is-a-redraw-for-the
        const canvasMoved = !!_h.resident && _h.resident.capW !== undefined
            && (_h.resident.capW !== displayWidth || _h.resident.capH !== displayHeight);
        if (_h.stationDraw && canvasMoved && hasTail && !_h.stationDecline) {
            _h.stationDecline = `the canvas moved to ${displayWidth}x${displayHeight}`
                + ` and ${tail} rows (${tailEdges / _h.ED_FLOATS} edges) are a tail, which is rebuilt by unprojecting`
                + " this frame's capture at the MESH's scale and cannot follow";
        }
        if (sig !== _h.appSig && _h.resident && _h.residentStations && _h.stationDraw
            && topoSig === _h.appTopoSig && !(canvasMoved && hasTail)) {
            const mesh = _h.stationMeshNow(renderer, displayWidth, displayHeight, colors);
            _raSt.stationMeshThisFrame = mesh;
            // 🔴 AND THE TAIL IS REBUILT BEFORE THE RIBBON IS TOUCHED. The
            // station table describes rib prims; side chains, ligands and
            // contacts have no stations and were being issued from the frame
            // the mesh was built at - 1.53% of the frame on 1TIM with 74 side
            // chains out. refreshSticksFrom rewrites just those two parts.
            //
            // FIRST, because it is the one that can refuse: it validates every
            // span before it writes, so a refusal leaves the buffers untouched
            // and this falls back to a full rebuild with nothing half-applied.
            // updateStations, by contrast, has already rewritten the textures
            // by the time it can tell you it worked.
            _h.lastStickRefresh = null;
            // ...and the cheap question first: if the ribbon's own mapping has
            // moved this frame rebuilds regardless, and rebuilding the sticks
            // on the way to finding that out is pure waste.
            const matched = !!mesh && _h.stationsMatch(mesh);
            // ...and when it did not match, what a splice would have been.
            // Recorded whether or not anything acts on it, so the shape of the
            // decline can be sized before it is relied on.
            _h._STATIONS.lastSplicePlan = matched ? null : _h.stationSplicePlan(mesh);
            if (!mesh) {
                _h.stationDecline = 'the capture produced no mesh: '
                    + (_h.stationRefusal || 'stationMeshOf returned nothing');
            } else if (!matched) {
                _h.stationDecline = 'the station mapping moved: '
                    + (_h.lastStationUpdate || 'no reason recorded');
            }
            // 🔴 AT THE SCALE THE CAPTURE WAS TAKEN AT, NOT THE MESH'S. The
            // tail - ligands, base plates, contacts - is rebuilt by
            // unprojecting THIS frame's prims, and `unproject` divides by the
            // scale that projected them. Handed `resident.scale` it divided
            // by the scale of the BUILD, so every tail coordinate came out
            // multiplied by live/built: at zoom 1 the two are equal and
            // nothing shows, and at any other zoom the ligand is thrown that
            // many times further from the centre. Reported as distortion
            // after zooming in, playing, and zooming out - which is exactly
            // the sequence that plays frames at a zoom the mesh was not built
            // at. Measured on an AlphaFold 3 fold: 11,218 of 498,436 pixels
            // against a rebuild of the same frame at zoom 3, 14,111 at 3.5,
            // 51 at zoom 1. The model space the rows land in is the same
            // either way; only the number that gets them there was wrong.
            const tailOk = !matched || !hasTail
                || _h.refreshSticksFrom(mesh.prims, mesh.capScale || _h.resident.scale, prm);
            if (!tailOk) {
                _h.stationRefusal = `${tail} of ${_h.resident.count} rows (${tailEdges / _h.ED_FLOATS} edges) are not`
                    + ' described by stations, and rebuilding them failed: '
                    + (_h.lastStickRefresh ? _h.lastStickRefresh.why : 'no mesh');
                _h.stationDecline = _h.stationRefusal;
            }
            if (mesh && matched && tailOk && _h.updateStations(mesh)) {
                // 🔴 AND THE OVERLAY MOVES WITH THE PICTURE. Committed only on
                // the branch that actually took the step: on the other one the
                // frame is rebuilt below and fills these itself.
                const np = _h.modelPositions(mesh.pos);
                if (np) { _h.appPos = np; _h._DBG.gpuPosCount = mesh.pos.length; }
                _h.setAppState(sig, renderer);
                _h.residentPluginKey = pluginNow;
                _h.appColors = colors;
                // INVARIANT: AND THE COLOURS ARE UPLOADED, NOT MERELY RECORDED.
                // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6356-and-the-colours-are-uploaded
                const stationKey = _h.colourKeyOf(colors);
                if (stationKey !== _h.appColourKey) {
                    _h.appColourKey = stationKey;
                    _h.appColors = colors;
                    if (_h.appPalComplete) {
                        _h.recolour();
                        _h.appPalSig = _h.palSigOf(renderer, colors);
                    } else {
                        // Baked colours: the mesh carries them per instance, so
                        // there is no texture to repaint and this frame has to
                        // be built. Same answer the colour-only branch gives.
                        _h.setAppState(null);
                        _h.appPalSig = '';
                        _h.heldCapture = null;
                        _raSt.reenter = true; return false;
                    }
                }
                _raSt.stationFast = true;
                _h.stationEverFast = true;   // it paid once; it stays for good
                // ...and the capture goes with it: nothing below will rebuild,
                // and the prims are the largest thing a frame holds.
                _h.heldCapture = null;
                _h._DBG.stationFastPath = (_h._DBG.stationFastPath || 0) + 1;
            } else {
                _h._DBG.stationSlowPath = (_h._DBG.stationSlowPath || 0) + 1;
                if (!_h.stationDecline) {
                    _h.stationDecline = 'updateStations refused after the mapping'
                        + ' matched: ' + (_h.lastStationUpdate || 'no reason'
                            + ' recorded');
                }
            }
        }
        // INVARIANT: A DECLINE ON A STRUCTURE THE TABLE HAS NEVER HELPED.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6408-a-decline-on-a-structure-the
        if (_h.stationAuto && renderer._autoStationTable !== false
            && _h.stationDraw && !_raSt.stationFast && !_h.stationEverFast
            && sig !== _h.appSig) {
            if (topoSig !== _h.appTopoSig || pluginMoved) _h.stationTries = 0;
            else _h.stationTries += 1;
            if (_h.stationTries >= _h.STATION_TRY_LIMIT) {
                _h.stationGaveUpFor = stationOwnerKey;
                _h.stationAuto = false;
                _h.stationTries = 0;
                _h.setStationDraw(false);
                _h.clearResidentStations();
                if (typeof window !== 'undefined') {
                    _h._DBG.stationGaveUp = (_h._DBG.stationGaveUp || 0) + 1;
                }
            }
        }
    return _raSt.stationFast;
}

function _rebuildResidentMesh(renderer, displayWidth, displayHeight, colors, sig, topoSig, prm, prmGetter, pluginNow) {
            // ...and whatever the station path was holding describes the mesh
            // about to be replaced. See useStations in drawResident.
            if (_h.residentStations) _h.residentStations.stale = true;
            // the mesh about to be replaced goes in the spare slot, so the way
            // back is an upload rather than a build
            _h.keepMesh(_h.appSig);
            // THE ONE THING ON THIS PATH THAT DOES NEED rotatedCoords. The
            // renderer skips its rotation loop when it expects the GPU to take
            // the frame (see _renderToContext), and a steady frame here never
            // touches the array - but a REBUILD does, twice: the scene radius
            // below is measured from it, and captureFrom runs the whole 2D
            // renderer, which is built on it. Settle the debt before either.
            if (typeof renderer._ensureRotated === 'function') renderer._ensureRotated();
            // THE RESIDUE MAP, so a side-chain face knows which residue owns it.
            // The app numbers side-chain positions above the backbone and keeps
            // the mapping on the renderer, which is the same shape the harness
            // builds for itself.
            let rm = renderer._gpuResMap;
            if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
            else { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
            _h.setResidueMap(rm);
            _h.setSize(displayWidth, displayHeight);
            _h.setPaletteSource(_h.makePalSourceFn(renderer));
            _h.setDefaultParams(prmGetter);
            _h.appColors = colors;
            _h.appColourKey = _h.colourKeyOf(colors);
            // THE SCENE'S RADIUS, which is what sets the focal length and so the
            // whole perspective. RMS about the centroid, the renderer's own
            // measure - see focalLength().
            const co = renderer.rotatedCoords;
            let cx = 0; let cy = 0; let cz = 0;
            const n = renderer.coords.length;
            for (let i = 0; i < n; i++) { cx += co[i].x; cy += co[i].y; cz += co[i].z; }
            if (n > 0) { cx /= n; cy /= n; cz /= n; }
            let sq = 0;
            for (let i = 0; i < n; i++) {
                const dx = co[i].x - cx; const dy = co[i].y - cy; const dz = co[i].z - cz;
                sq += dx * dx + dy * dy + dz * dz;
            }
            _h.setStdDev(n > 0 ? Math.sqrt(sq / n) : 30);

            // DISPLAY PIXELS, not device. The capture is a real call into the
            // 2D renderer, and it sizes its projection from the width it is
            // handed: given the device size it centred at 448 instead of 299
            // and computed a scale 1.5x too large, so the unprojection came
            // back with model coordinates that were both offset and oversized -
            // the structure drawn half again too big and off to one side. The
            // ratio is applied ONCE, at the draw, and nowhere else.
            const RB = (_h._DBG.rebuild = { t0: performance.now() });
            // LIVE BYTES AT EACH STAGE, and nothing at all when nobody is
            // asking: this is the hot path, and a closure and an object per
            // build to hold numbers no one reads is exactly the kind of cost
            // a diagnostic must not have. `window.gc` needs
            // --js-flags=--expose-gc or the reading is garbage, not retention.
            const hm = _h._DBG.heapProbe ? (() => {
                const HS = (_h._DBG.heapStages = {});
                return (k, extra) => {
                    if (window.gc) { window.gc(); window.gc(); }
                    HS[k] = Math.round(
                        ((performance.memory || {}).usedJSHeapSize || 0) / 1e6);
                    if (extra !== undefined) HS[k + 'N'] = extra;
                };
            })() : () => {};
            hm('start');
            // 🔴 THE STATION PATH'S CAPTURE, WHERE IT MADE ONE AND WAS THEN
            // DECLINED. Same renderer, same size, same colours, same frame -
            // it is this frame's capture, and capturing again is paying twice
            // for one answer. See heldCapture.
            const reuse = _h.heldCapture;
            _h.heldCapture = null;
            const { prims, ribCap, scale, pos, trace } = reuse || _h.captureFrom(renderer,
                displayWidth, displayHeight, colors);
            // WHERE THE RIBBON RAN, handed straight to the renderer: the
            // capture puts `_traceProbe` back the way it found it, so without
            // this the samples exist for a moment and are dropped. Stored in
            // the pre-rotation space by _storeRibbonTrace, because THIS is the
            // path where the mesh outlives the rotation it was captured at.
            if (trace && renderer._storeRibbonTrace) {
                renderer._storeRibbonTrace(trace);
            }
            hm('afterCapture', prims.length + (ribCap ? ribCap.pieceCount : 0));
            RB.capture = +(performance.now() - RB.t0).toFixed(1);
            if (!prims.length && !(ribCap && ribCap.pieceCount)) return false;
            // 🔴 THE STATION TABLE'S MESH, FROM THESE PRIMS, BEFORE facesOf
            // EATS THEM. facesOf(consume) nulls each prim as it reads it and
            // the array is emptied straight after, so this is the last moment
            // the prims exist. Building it here rather than at the install
            // below is what stops a frame with no fast-path mesh - the one that
            // INSTALLS the table - capturing the same frame a second time.
            if (_h.stationDraw && !_raSt.stationMeshThisFrame) {
                _raSt.stationMeshThisFrame = _h.stationMeshFrom(renderer, { prims, pos }, _h.currentModelCenter);
            }
            // ...and how many faces it covers, for makeResident to decide with.
            _h.stationCoverCount = (_h.stationDraw && _raSt.stationMeshThisFrame)
                ? _raSt.stationMeshThisFrame.faceCount : -1;
            _h.stationCoverMesh = (_h.stationCoverCount >= 0) ? _raSt.stationMeshThisFrame : null;
            if (_h._DBG.stationFloatProbe && _h.stationCoverMesh) {
                _h._DBG.lastStations = Float32Array.from(_h.stationCoverMesh.stations);
                _h._DBG.lastPieces = Float32Array.from(_h.stationCoverMesh.pieces);
            }
            const { faces, lines, paletteComplete } = _h.facesOf(prims, prm, true);
            // 🔴 THE REBUILD COUNTER, AND THIS IS THE LINE THAT DEFINES ONE.
            // Not "renderApp ran" and not "the signature changed" - a rebuild
            // is the capture turned into faces and a mesh, which is the work
            // the station path exists to skip. dev.html's rebuild light reads
            // this, and tests/station_* divide by it: __labelsHeld and friends
            // accumulate PER BUILD, so a probe dividing by frames instead
            // reports a multiple of the truth, which one of mine did.
            _h._DBG.faceBuilds = (_h._DBG.faceBuilds || 0) + 1;
            hm('afterFaces', faces.length);
            // DROPPED AS SOON AS THE FACES EXIST. The capture's primitive list
            // is the single largest thing this build allocates - 288,611 prims
            // and 541 MB on a 135,780-position assembly - and nothing reads it
            // again. It stayed reachable through the whole of makeResident
            // simply because the binding was still in scope, so its cost was
            // part of the peak rather than part of a stage. Emptying the array
            // releases every prim the faces did not keep a reference to.
            prims.length = 0;
            hm('primsDropped');
            RB.facesOf = +(performance.now() - RB.t0).toFixed(1);
            const prevDeferVis = _h._deferVisAllocToApply;
            _h._deferVisAllocToApply = true;
            try {
                _h.makeResident(faces, scale, prm, lines, ribCap);
            } finally {
                _h._deferVisAllocToApply = prevDeferVis;
            }
            hm('afterMesh');
            // ...and the stage-1 measurement, when a probe asks. Here as well
            // as after a station update, because a structure that never moves
            // never takes that path and would report nothing.
            if (_h._DBG.edgeTopology && _h.stationCoverMesh) {
                _h._DBG.edgeTopologyResult = _h.edgeTopology(_h.stationCoverMesh);
            }
            RB.total = +(performance.now() - RB.t0).toFixed(1);
            // the mesh's scale already carries the zoom it was captured at, so
            // the draw multiplies by the RATIO rather than by the zoom itself
            if (_h.resident) {
                const capFr = _h.viewSpanOf(renderer);
                _h.resident.capCentre = [_h.currentModelCenter[0], _h.currentModelCenter[1], _h.currentModelCenter[2]];
                _h.resident.capHalf = { x: capFr.half.x, y: capFr.half.y };
                _h.resident.capW = displayWidth;
                _h.resident.capH = displayHeight;
            }
            // THE DRAWN POSITIONS, in model space. Everything on top of the
            // canvas - the selection halo, the sequence hover, click-picking -
            // reads renderer.screenX/screenY, and the 2D pass fills them at the
            // END of a render that the GPU path no longer runs every frame. So
            // the positions are captured once and re-projected per frame, which
            // is exactly what that tail does.
            // a diagnostic, and the one that matters: zero here means the
            // overlay has nothing to project and will silently go stale
            _h._DBG.gpuPosCount = pos ? pos.length : 0;
            _h.appPos = _h.modelPositions(pos);
            _h.setAppState(sig, renderer);
            _h.residentPluginKey = pluginNow;
            // ...and what the mesh's TOPOLOGY was, which is what the trajectory
            // fast path above compares against. Recorded here and nowhere else:
            // this is the only place a mesh is actually built.
            _h.appTopoSig = topoSig;
            // CAN THIS MESH BE REPAINTED AT ALL? Only if every face knows which
            // slot of `colors` it took. A prim whose colour did NOT come from
            // the palette - an ss-mode colour, or any per-residue override,
            // which is what a SELECTION is - reports ciPalette false and
            // carries a baked colour instead. Recolouring such a mesh changes
            // nothing, which is exactly how selecting a residue stopped
            // showing: the ribbon kept the colour it was captured with. Where
            // the palette is incomplete a colour change rebuilds instead.
            // 🔴 AND THE STATION TABLE IS REBUILT WITH THE MESH. Without this
            // the path can only ever be installed by hand: a rebuild marks the
            // table stale and nothing puts it back, so the first frame that
            // needs one falls back for good. Costs a second capture, on the
            // path that was already the slow one - and there are none of those
            // in a trajectory once the topology holds.
            if (_h.stationDraw && _h.stationFillRows) {
                // ...from the mesh this frame already built where there is one.
                // It came from the same prims the rebuild above just used - the
                // capture is shared through heldCapture - so it describes this
                // frame's faces, which is exactly what the table has to
                // describe. Only a frame that never tried the fast path
                // captures here.
                const sm = _raSt.stationMeshThisFrame
                    || _h.stationMeshNow(renderer, displayWidth, displayHeight, colors);
                if (sm) _h.installStations(sm, _h.stationFillRows);
                // INVARIANT: AND THE RIBBON'S SHARE OF THE DEPTH RANGE IS RETAKEN FROM THE TABLE, because that is where every LATER frame takes it from.
                // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6644-and-the-ribbon-s-share-of-th
                if (sm && _h.resident && _h.residentStations && _h.residentStations.count > 0
                    && _h.resident.centroids
                    && _h.resident.centroids.length >= _h.residentStations.count * 3) {
                    const sr = _h.stationBoundsInto(sm, _h.resident.centroids,
                        _h.residentStations.count);
                    if (sr > 0) {
                        const radius = Math.max(sr, _h.resident.tailRad || 0);
                        _h.resident.zMin = -radius;
                        _h.resident.zMax = radius;
                        _h.resident.rad = radius;
                        _h.invalidateShadeRange(false);
                    }
                }
            }
            _h.appPalComplete = paletteComplete !== false;
            _h.appPalSig = _h.palSigOf(renderer, colors);
            // ...reported, because it decides whether a colour change is an
            // upload or a rebuild, and one baked face out of a hundred
            // thousand is the difference. tests/gpu_recolour.py reads it.
            if (typeof window !== 'undefined') {
                _h._DBG.palComplete = _h.appPalComplete;
                // ...and the signature itself, so a probe can say WHICH term
                // moved rather than that something did. Same trick __topoMoved
                // plays for the topology key.
                _h._DBG.lastSig = sig;
            }
    return true;
}

function _finishDrawAndCompose(renderer, ctx, displayWidth, displayHeight, w, h, colors, compose, targetInfo, fastSnap, prm, prmGetter, sigBody, sig, syncedOwner) {
        if (!_h.resident) return false;
        if (!syncedOwner) {
            _h.syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig);
        }
        if (!fastSnap) {
            _h.recordGpuSnap(renderer, w, h, colors, sigBody, sig, _h.appPalSig, _h.appColourKey, _h.currentModelCenter);
        }
        const fr = _h.viewSpanOf(renderer, !_h.stationDraw);
        const capC = _h.resident.capCentre || _h.currentModelCenter;
        const ignoreCapCanvas = (typeof window !== 'undefined' && _h._DBG.ignoreCapCanvas);
        const capCanvasW = ignoreCapCanvas ? displayWidth : (_h.resident.capW || displayWidth);
        const capCanvasH = ignoreCapCanvas ? displayHeight : (_h.resident.capH || displayHeight);
        _h._viewShiftScratch[0] = capC[0] - fr.centre[0];
        _h._viewShiftScratch[1] = capC[1] - fr.centre[1];
        _h._viewShiftScratch[2] = capC[2] - fr.centre[2];
        _h.setViewTransform(_h.spanFit(displayWidth, displayHeight, fr.half)
            / _h.spanFit(capCanvasW, capCanvasH, _h.resident.capHalf || fr.half),
            _h._viewShiftScratch);
        // ...and tell the renderer what the picture is actually drawn at. A pan
        // converts its drag from pixels to Angstrom with this, and on a GPU
        // frame the 2D block that normally sets it never runs - so without this
        // a pan after an Orient moves by the wrong amount. The tube GPU path
        // sets it for the same reason (core/mol.js).
        renderer._viewScale = _h.drawScale() / _h.pixelRatio;
        // THE CARTOON'S OWN OCCLUSION, when it is asked for. GPU only, and off
        // OFF UNTIL ASKED FOR, renderer.cartoonAO === true. It works and it is
        // calibrated (see CARTOON_AO_DENSITY), but it is a look being invented
        // rather than a pass being ported: the 2D cartoon has no occlusion, so
        // with it on by default the GPU switch would change the drawing.
        //
        // Its two constants are not the tube's. Density is the areal weight of
        // the kernel and a ribbon covers far more Angstrom per drawn thing than
        // a tube does; the self-bias is what stops a surface shading itself, so
        // for a slab it is about half the thickness rather than a tube radius -
        // with a floor, because the ribbon preset's thickness is 0.
        const rawWantAO = renderer.cartoonAO === true
            && renderer.shadowEnabled !== false
            // ...and never in a composed frame: see the tube's copy of this
            && !(compose && compose.z);
        const coarseAO = rawWantAO && _h.isMotionCoarse(renderer, ctx, compose);
        const wantAO = rawWantAO && !coarseAO;
        if (coarseAO) {
            _h.aoSkipsMotion++;
            renderer._needsAOSettle = true;
            if (typeof renderer._scheduleAOSettle === 'function') renderer._scheduleAOSettle();
        } else if (wantAO) {
            _h.aoPasses++;
            renderer._needsAOSettle = false;
        }
        let aoOpts = null;
        if (wantAO) {
            aoOpts = _h._aoOptsScratch;
            aoOpts.scale = _h.drawScale();
            aoOpts.strength = typeof renderer.shadowStrength === 'number' ? renderer.shadowStrength : 0.5;
            aoOpts.intensity = typeof renderer.shadowIntensity === 'number' ? renderer.shadowIntensity : 0.95;
            aoOpts.density = typeof renderer.cartoonAODensity === 'number' ? renderer.cartoonAODensity : _h.CARTOON_AO_DENSITY;
            aoOpts.selfBias = typeof renderer.cartoonAOSelfBias === 'number'
                ? renderer.cartoonAOSelfBias
                : Math.max(0.8, (renderer.cartoonThickness || 0) * 0.5 + 0.5);
            aoOpts.amount = typeof renderer.cartoonAOAmount === 'number' ? renderer.cartoonAOAmount : _h.CARTOON_AO_AMOUNT;
        }
        // GHOSTED RESIDUES, WRITTEN INTO THE TEXTURE THE MESH IS ALREADY
        // TESTED AGAINST. Here rather than where the opacity is SET, because
        // the texture belongs to the mesh: ensureVisTexture fills it solid
        // whenever the structure's size changes, so a fade set before a
        // rebuild would be quietly undone. Applying it on the frame, against a
        // stamp, costs one comparison when nothing has moved.
        _h.applyResidueOpacity(renderer);
        prm.renderer = renderer;
        const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
        const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(renderer));
        const voVisible = !(targetInfo.mode === 'viewport-overlay' && !targetInfo.visible);
        if (voVisible) {
            const frCur = _h.viewSpanOf(renderer, !_h.stationDraw);
            _h.setClipPlanes(renderer._viewSpaceClipPlanes ? renderer._viewSpaceClipPlanes(frCur.centre, _h.currentRot()) : null);
            _h.layerTargetFbo = layersActive ? layers.beginSceneTarget(_h.activeW, _h.activeH, renderer, compose, _h.clipPlanesMeta) : null;
            if (layersActive) {
                _h._layerZPadLayers = layers; _h._layerZPadRenderer = renderer; _h._layerZPadCentre = frCur.centre;
                prm.layerZPad = _h._layerZPadFn;
            } else {
                prm.layerZPad = null;
            }
            try {
                _h.drawResident(_h.appCv, prm, aoOpts);
                if (layersActive && !(compose && compose.deferPresent)) {
                    layers.compositeAndPresent(renderer, _h._fillLayerPassInput(
                        _h.layerTargetFbo, _h.activeW, _h.activeH, _h.activeVX, _h.activeVY,
                        displayWidth, displayHeight, _h.currentRot(), _h.drawScale(), frCur.centre,
                        _h.isPersp(), _h.focalLength(), _h.activeZRange, _h.clearAlpha, _h.PAPER,
                        _h.clipNear, _h.clipFar, _h.clipFade, _h.clipPlanesMeta
                    ));
                }
            } finally {
                _h.layerTargetFbo = null;
                prm.layerZPad = null;
                _h._layerZPadLayers = null; _h._layerZPadRenderer = null; _h._layerZPadCentre = null;
                _h._layerPassInput.rot = null; _h._layerPassInput.centre = null; _h._layerPassInput.zRange = null; _h._layerPassInput.clipPlanes = null;
            }
        }
        if (!compose) renderer._pickPending = null;
        renderer._appPickPending = voVisible ? _h.captureAppProjection(renderer, displayWidth, displayHeight) : null;
        // ...and onto the canvas the app owns, under whatever transform it is
        // holding, which is why this saves and restores it - or, presenting
        // directly, the layer is placed under that canvas and nothing is copied.
        _h.finishRenderTarget(renderer, ctx, compose, targetInfo);
        if (renderer && _h.rendererFailCount.has(renderer)) _h.rendererFailCount.delete(renderer);
        return true;
}

function renderApp(renderer, ctx, displayWidth, displayHeight, colors, compose) {
    if (!window.py2dmolCartoon || typeof document === 'undefined') return false;
    if (renderer && (_h.rendererFailCount.get(renderer) || 0) >= _h.GPU_RENDERER_FAIL_LIMIT) return false;
    // ONE PAINTER OF A COMPOSED FRAME, when the caller says so: do not clear
    // what the other one drew, share its depth range, and leave the blit to
    // whoever goes last. See composeKeepFrame.
    _h.composeKeepFrame = !!(compose && compose.keep);
    _h.composeZ = (compose && compose.z) || null;
    // ANY 2D CANVAS, AT ITS OWN SIZE - the screen's, or the one saveImage makes
    // for an export. An SVG context is still the 2D path's: there is no vector
    // to hand back from a raster. See appSizeFor for the rest of the argument.
    if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    if (!(w > 0 && h > 0)) return false;
    // INVARIANT: DO NOT BUILD A MESH FOR A SIZE NOBODY CHOSE.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l5913-do-not-build-a-mesh-for-a-si
    if (ctx.canvas.__viewportProvisional && !compose) return false;
    try {
        let hadGl = !!_h.gl;
        if (_h.gl && (w > _h.maxGLBackingDim() || h > _h.maxGLBackingDim())) return false;
        if (!_h.ensureAppCanvasAndGL(renderer, ctx, w, h, compose, 'cartoon')) { _h.availCache = false; return false; }
        if (w > _h.maxGLBackingDim() || h > _h.maxGLBackingDim()) return false;
        let targetInfo = _h.prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!targetInfo) return false;
        const swTarget = _h.checkDeferredSoftwareGL(renderer, ctx, w, h, compose, 'cartoon');
        if (swTarget === false) return false;
        if (swTarget) { targetInfo = swTarget; hadGl = false; }
        _h.syncDirectGroupSurface(renderer, targetInfo);
        if (!hadGl) _h.setAppState(null);
        // INVARIANT: ...and the SPARE IS DROPPED, because it holds a mesh captured on the old canvas and the slot is found by SIGNATURE.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l5943-and-the-spare-is-dropped

        if (!_h.bufferFits(_h.activeW, _h.activeH)) { _h.restoreExportTarget(renderer, targetInfo); return false; }
        _h.setRot(renderer.viewerState.rotation);
        _h.setOrtho(renderer.viewerState && renderer.viewerState.ortho);
        _h.setZoomExact((renderer.viewerState && renderer.viewerState.zoom) || 1);
        _h.setPixelRatio(displayWidth > 0 ? _h.activeW / displayWidth : 1);
        _h.setClearAlpha(renderer.isTransparent ? 0 : 1);
        _h.setFocalLength(renderer.viewerState && renderer.viewerState.focalLength);
        // the clip slab, in the same view space the geometry is drawn in
        _h.setClipSlab(renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipNear : 0,
            renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipFar : 0,
            renderer.clipFadeWidth ? renderer.clipFadeWidth() : 0);
        // dark mode is the renderer's background, exactly as the 2D pass reads it
        const dark = renderer.backgroundColor === '#000000';
        _h.setPaper(dark ? [0, 0, 0] : [255, 255, 255], dark ? 255 : 0);
        const prm = _h.fillParamsInto(renderer, renderer._gpuPrm || (renderer._gpuPrm = {}));
        const prmGetter = renderer._gpuPrmFn || (renderer._gpuPrmFn = () => prm);

        // 🔴 THE CANVAS IS THE LAST TERM AND IT IS SEPARABLE, so a frame that
        // differs ONLY by the size of the box can be told apart from one that
        // differs by anything else. Everything else in the key describes the
        // mesh; the size describes the camera.
        const fastSnap = _h.fastMatchGpuSnap(renderer, w, h, colors);
        const sigBody = fastSnap ? fastSnap.sigBody : _h.signatureOf(renderer, 0, 0, colors);
        const ownerTag = _h.objIdOf(renderer);
        const ownerSigBody = ownerTag + '|' + sigBody;
        const sig = fastSnap ? fastSnap.sig : (ownerSigBody + '|wh' + w + 'x' + h);
        // ...and if that is all that moved, the mesh already in hand IS this
        // frame's mesh. Adopt the key and fall through to the draw - no
        // rebuild, no station update, nothing to go stale, because nothing
        // about the geometry has changed. tests/resize_reuse.py measures the
        // picture this produces against the same frame rebuilt.
        if (sig !== _h.appSig && _h.resident && _h.appSig && _h.appOwner === renderer
            && String(_h.appSig).slice(0, String(_h.appSig).lastIndexOf('|wh')) === ownerSigBody) {
            _h.setAppState(sig, renderer, true);
        }
        // ...and the topology-only key only when something could use it. It is a
        // second full key built from a dozen terms, every frame, and with the
        // station path off nothing ever compares it.
        let topoSig = _h.stationDraw ? (ownerTag + '|' + _h.signatureOf(renderer, w, h, colors, true)) : null;
        // ...AND IS IT THE ONE WE PUT DOWN A MOMENT AGO? Switching an object
        // off and on again alternates between two meshes, and rebuilding each
        // time runs the whole 2D pass and the outline pass for geometry that
        // has not changed. Coming back to a mesh already built is two uploads.
        // WORTH KEEPING A MESH AT ALL? Only where an eye can switch one off
        // and on again, which means more than one object on the page.
        // ...on always: MESH_KEEP_MAX_BYTES is the cap that matters, and a
        // single-object page alternates as much as a multi-object one.
        _h.setKeepMeshArrays(true);
        // INVARIANT: A TRAJECTORY GETS THE STATION TABLE WITHOUT BEING ASKED, and it is a claim about nothing: where the face-to-station mapping...
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6009-a-trajectory-gets-the-statio
        const stationOwnerKey = ownerTag + ':' + (renderer.currentObjectName || '');
        if (_h.stationGaveUpFor !== null
            && _h.stationGaveUpFor !== stationOwnerKey) {
            _h.stationGaveUpFor = null;
        }
        if (!_h.stationDraw && renderer._autoStationTable !== false
            && _h.stationGaveUpFor !== stationOwnerKey) {
            const ob = (renderer.objectsData || {})[renderer.currentObjectName];
            if (ob && ((ob.frames && ob.frames.length > 1) || ob._stationEligible)) {
                _h.setStationDraw(true);
                _h.stationAuto = true;
                _h.stationTries = 0;
                _h.stationEverFast = false;
                // 🔴 AND THE TOPOLOGICAL KEY WITH IT, OR THE FIRST FRAME OF A
                // TRAJECTORY COSTS TWO REBUILDS. It is computed above, where
                // stationDraw was still false, so it was null - and the build
                // that follows records a null key. The next frame then finds
                // "there was no previous topological key to compare against"
                // and rebuilds a second time to record one. Two builds at the
                // start of every playback, which is how it was reported:
                // "video still rebuilding at times when first played".
                topoSig = ownerTag + '|' + _h.signatureOf(renderer, w, h, colors, true);
            }
        }
        // INVARIANT: A RESTORED MESH DOES NOT CLAIM THE SIGNATURE WHILE THE STATION TABLE STILL DESCRIBES ANOTHER FRAME.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6070-a-restored-mesh-does-not-cla
        const prevDeferVis = _h._deferVisAllocToApply;
        _h._deferVisAllocToApply = true;
        let restored = false;
        try {
            restored = sig !== _h.appSig && _h.restoreMesh(sig);
        } finally {
            _h._deferVisAllocToApply = prevDeferVis;
        }
        // ...and the probe's escape hatch, so the gate can put the fault back
        // and watch itself fail. tests/outline_sync.py --stale-restore.
        const stationsOwe = restored && _h.stationDraw && !!_h.residentStations
            && !_h._DBG.allowStaleRestore;
        if (restored) {
            if (!stationsOwe) _h.setAppState(sig, renderer);
            else {
                _h.appOwner = renderer || null;
                _h.appResized = false;
                if (renderer) renderer._lastGpuSig = sig;
            }
            _h.appTopoSig = topoSig;
            _h.appColors = colors;
            _h.appColourKey = fastSnap ? fastSnap.colourKey : _h.colourKeyOf(colors);
            _h.setPaletteSource(fastSnap ? fastSnap.palSourceFn : _h.makePalSourceFn(renderer));
            _h.setDefaultParams(prmGetter);
            let rm = fastSnap ? fastSnap.resMap : renderer._gpuResMap;
            if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
            else if (!fastSnap) { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
            _h.setResidueMap(rm);
            _h.setSize(displayWidth, displayHeight);
            const wantPalSig = fastSnap ? fastSnap.palSig : _h.palSigOf(renderer, colors);
            if (!_h.palTex || _h.appPalSig !== wantPalSig) {
                _h.recolour();
                _h.appPalSig = wantPalSig;
            }
        }
        _h.currentModelCenter = fastSnap ? fastSnap.modelCenter : _h.modelCenterInto(renderer, _h._modelCenterScratch);
        _h.currentCapCentre = _h.viewSpanOf(renderer, !_h.stationDraw).centre;
        let stationFast = false;
        _h.stationDecline = null;
        _h.stationCoverCount = -1;
        _h.stationCoverMesh = null;
        _h.heldCapture = null;
        // INVARIANT: THE TRAJECTORY FAST PATH, AND IT ARMS ITSELF.
        // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l6138-the-trajectory-fast-path-an
        stationFast = _tryStationFastPath(renderer, displayWidth, displayHeight, colors, sig, topoSig, prm, stationOwnerKey);
        if (_raSt.reenter) {
            return _h.renderApp(renderer, ctx, displayWidth, displayHeight, colors);
        }
        let syncedOwner = false;
        if (!stationFast && (sig !== _h.appSig || !_h.resident)) {
            if (!_rebuildResidentMesh(renderer, displayWidth, displayHeight, colors, sig, topoSig, prm, prmGetter, _raSt.pluginNow)) {
                return false;
            }
        } else {
            // Ensure current owner's palette source, residue map, params, and size are always active on same-sig or station hits.
            _h.syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig);
            syncedOwner = true;
            // A COLOUR CHANGE IS AN UPLOAD, not a rebuild - three texels per
            // segment against a mesh that never moves.
            const key = fastSnap ? fastSnap.colourKey : _h.colourKeyOf(colors);
            const wantPalSig = fastSnap ? fastSnap.palSig : _h.palSigOf(renderer, colors);
            if (key !== _h.appColourKey || wantPalSig !== _h.appPalSig) {
                _h.appColors = colors;
                _h.appColourKey = key;
                if (_h.appPalComplete) {
                    _h.recolour();
                    _h.appPalSig = wantPalSig;
                } else {
                    _h.setAppState(null);
                    _h.appPalSig = '';
                    return _h.renderApp(renderer, ctx, displayWidth, displayHeight, colors, compose);
                }
            } else if (colors !== _h.appColors) {
                _h.appColors = colors;
            }
        }
        return _finishDrawAndCompose(renderer, ctx, displayWidth, displayHeight, w, h, colors, compose, targetInfo, fastSnap, prm, prmGetter, sigBody, sig, syncedOwner);
    } catch (err) {
        // A FAILURE HERE FALLS BACK, it does not break the viewer. The 2D path
        // is still complete and still correct; the GPU is an accelerator.
        if (window.console) window.console.warn('cartoon GPU path unavailable:', err);
        _h._DBG.gpuLastError = String((err && err.message) || err);
        const contextLost = !_h.gl || (typeof _h.gl.isContextLost === 'function' && _h.gl.isContextLost());
        if (contextLost) {
            _h.releaseViewportOverlay();
            _h.releaseDirect();
            _h.setAppState(null);
            _h.clearResident();
            _h.clearGL();
            if (_h.appCv && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
            _h.appCv = null;
        } else {
            if (renderer) _h.rendererFailCount.set(renderer, (_h.rendererFailCount.get(renderer) || 0) + 1);
            try {
                _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
                _h.gl.disable(_h.gl.SCISSOR_TEST);
            } catch (_) {}
            _h.activeClip = false;
            _h.layerTargetFbo = null;
        }
        return false;
    } finally {
        _raSt.stationMeshThisFrame = null;
    }
}

function setKeyOf(set) {
    if (!set) return 'all';
    let d = _h.visDigests.get(set);
    if (d === undefined) {
        let a = set.size >>> 0;
        let b = 2166136261 >>> 0;
        for (const i of set) {
            a = (a + Math.imul(i | 0, 2654435761)) >>> 0;
            b = (b ^ (i | 0)) >>> 0;
        }
        d = 'v' + set.size + ':' + a.toString(36) + ':' + b.toString(36);
        _h.visDigests.set(set, d);
    }
    return d;
}

function colourKeyOf(colors, renderer) {
    if (!colors || !colors.length) return 'nocol';
    const ends = (renderer && typeof renderer._tubeEndpointColors === 'function')
        ? renderer._tubeEndpointColors(colors) : null;
    const digestKey = ends || colors;
    let d = _h.colourDigests.get(digestKey);
    if (d === undefined) {
        const halves = ends ? null : (colors.halves || null);
        let a = colors.length >>> 0;
        const mixC = (c) => {
            if (!c) { a = (a * 31 + 7) >>> 0; return; }
            a = (Math.imul(a, 16777619) ^ (((c.r | 0) << 16) | ((c.g | 0) << 8) | (c.b | 0))) >>> 0;
        };
        for (let i = 0; i < colors.length; i++) {
            const c = colors[i];
            mixC(c);
            if (ends) {
                mixC(ends.near[i]);
                mixC(ends.far[i]);
            } else if (halves && halves[i]) {
                mixC(halves[i].a);
                mixC(halves[i].b);
            }
        }
        d = 'c' + colors.length + ':' + a.toString(36);
        _h.colourDigests.set(digestKey, d);
    }
    return d;
}

return {
    ref,
    _numOr,
    fillParamsInto,
    paramsFromRenderer,
    _mixContact,
    _mixContactStr,
    _hashContactVal,
    contactKeyOf,
    pluginKeyOf,
    sharedGeometryKey,
    coordsProbe,
    signatureOf,
    captureFrom,
    captureMesh,
    restoreMeshGL,
    activateMesh,
    collectLiveOwners,
    evictMeshCache,
    keepMesh,
    restoreMesh,
    releaseOwner,
    invalidateOwner,
    invalidate,
    viewSpanOf,
    _layerZPadFn,
    _fillLayerPassInput,
    spanFit,
    captureAppProjection,
    projectPositions,
    projectPending,
    bufferFits,
    wakeTrackedViewers,
    createAppCanvas,
    prewarmVO,
    prewarmGL,
    _appPrewarmOpts,
    ensureAppCanvasAndGL,
    checkDeferredSoftwareGL,
    makePalSourceFn,
    hasActivePlugin,
    fastMatchGpuSnap,
    recordGpuSnap,
    syncActiveOwnerBindings,
    renderApp,
    setKeyOf,
    colourKeyOf,
};
};
})();
