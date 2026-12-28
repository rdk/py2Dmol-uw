// ============================================================================
// src/cartoon/paintgl_tube.js
// ---------------------------
// AI Context: GPU TUBE BUILDER, CACHE & RENDER PATH
// Extracted from src/cartoon/paintgl.js via the _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLTube = function (_h) {
const {
    AO_GAIN,
    APP_SHRINK_FRAMES,
    CAP_Z,
    GPU_RENDERER_FAIL_LIMIT,
    MESH_KEEP_MAX_BYTES,
    SKIRT_Z,
    TUBE_AO_DENSITY,
    _DBG,
    _drawTubeOptsScratch,
    _fillLayerPassInput,
    _layerPassInput,
    _layerZPadFn,
    aLoc,
    applyResidueOpacity,
    bucketDim,
    bufferFits,
    cachedTubeRefs,
    checkDeferredSoftwareGL,
    clearGL,
    clearToPaper,
    clipPlanesMeta,
    collectLiveOwners,
    colourKeyOf,
    currentRot,
    decRef,
    dropGLBuf,
    effectiveMeshCacheMaxEntries,
    ensureAppCanvasAndGL,
    ensureOccProgs,
    ensureTubeProg,
    focalLength,
    freeTubeGL,
    getOrCreateVAO,
    getPTubeULocs,
    hasActivePlugin,
    incRef,
    invalidateFbo,
    isCachedTubeHandle,
    isLiveGL,
    isMotionCoarse,
    isPersp,
    maxGLBackingDim,
    objIdOf,
    rendererFailCount,
    runOcclusion,
    setActiveViewport,
    setClearAlpha,
    setClipPlanes,
    setClipSlab,
    setFocalLength,
    setOrtho,
    setPaper,
    setPixelRatio,
    setResidueMap,
    setRot,
    setRotMat3,
    sharedGeometryKey,
    tmCollect,
    tmEnd,
    tmStart,
    trackGL,
    tubeCache,
    tubeCacheClear,
    tubeCacheDelete,
    tubeCacheSet,
    uLoc,
    uploadClip,
    uploadStateUniforms,
    viewSpanOf,
} = _h;
let tubeShadowTick = 0;
// the key of the last tube whose plugins emitted triangles - see renderTubeApp
let tubeTriKey = null;
function tubeKeyOf(renderer, S) {
    if (S.renderShadows) return 'shaded:' + (++tubeShadowTick);
    return sharedGeometryKey(renderer).concat([
        // COLOUR IS GEOMETRY HERE, unlike the cartoon: an instance carries its
        // own colour, so a recolour is a rebuilt buffer either way and there is
        // no palette texture to repaint instead. By CONTENT (see colourKeyOf),
        // so coming back to a picture already built is an upload, not a build.
        colourKeyOf(S.colors, renderer),
        // how many of the ordered segments are actually drawn
        S.count,
        // ...and whether this tube draws the plugins: alone it does, as one
        // painter of a composed frame it does not - the cartoon half has them
        S.compose ? 'composed' : '',
    ]).join('|');
}

/* A TUBE IS A VALUE TOO.
 *
 * The cartoon mesh learned this the hard way - a restore that put back the
 * buffers and forgot the visibility texture drew half a structure - and the
 * tube kept the same shape of state loose: an instance buffer, a count, a
 * centre and a density, four module variables set by one function and read by
 * another. There is less of it and it costs less to rebuild, so this is not
 * about speed; it is that "everything a build decides" should be one thing
 * that one function installs, in both paths, so neither can grow a second
 * writer.
 *
 * The scratch array is REUSED between builds, so a captured value has to own a
 * copy - which is also what makes the spare slot honest.
 */
function tubeCacheKeyOf(renderer, sig) {
    return (renderer ? objIdOf(renderer) : '0') + '|' + sig;
}

function captureTube(sig) {
    if (!_h.tubeLive || !sig) return null;
    const ck = tubeCacheKeyOf(_h.tubeOwner, sig);
    return Object.assign({}, _h.tubeLive, {
        sig,
        cacheKey: ck,
        owner: _h.tubeOwner,
        glTubeBuf: isLiveGL(_h.bufTube) ? _h.bufTube : null,
    });
}

function evictTubeCache(protectedKey) {
    if (_h.meshCacheMaxEntries <= 0 || _h.meshCacheMaxBytes <= 0) {
        const entries = Array.from(tubeCache.values());
        const sp = _h.spareTube;
        _h.spareTube = null;
        tubeCacheClear();
        for (const entry of entries) freeTubeGL(entry);
        if (sp) freeTubeGL(sp);
        return;
    }
    if (tubeCache.size <= _h.meshCacheMaxEntries && _h.tubeCacheBytesTotal <= _h.meshCacheMaxBytes) return;
    const capEntries = effectiveMeshCacheMaxEntries();
    if (tubeCache.size <= capEntries && _h.tubeCacheBytesTotal <= _h.meshCacheMaxBytes) return;
    let liveOwners = null;
    const dropEntry = (k, e) => {
        tubeCacheDelete(k);
        if (_h.spareTube === e) _h.spareTube = null;
        freeTubeGL(e);
    };
    for (const [k, e] of tubeCache.entries()) {
        if (tubeCache.size <= capEntries && _h.tubeCacheBytesTotal <= _h.meshCacheMaxBytes) break;
        if (k === protectedKey) continue;
        if (!liveOwners) liveOwners = collectLiveOwners();
        const owner = e && e.owner;
        if (!(owner && liveOwners.has(owner) && owner._lastTubeCacheKey === k)) dropEntry(k, e);
    }
    for (const [k, e] of tubeCache.entries()) {
        if (tubeCache.size <= capEntries && _h.tubeCacheBytesTotal <= _h.meshCacheMaxBytes) break;
        if (k === protectedKey) continue;
        dropEntry(k, e);
    }
}

function activateTube(m, skipUnsharedRelease) {
    _h.activeTubeEntry = null;
    _h.activeCacheEntry = null;
    if (!m || !_h.gl) return false;
    const reuseBuf = isLiveGL(m.glTubeBuf);
    if (reuseBuf) {
        if (!skipUnsharedRelease && _h.bufTube && _h.bufTube !== m.glTubeBuf && !isCachedTubeHandle('glTubeBuf', _h.bufTube)) {
            dropGLBuf(_h.bufTube);
        }
        _h.bufTube = m.glTubeBuf;
    } else if (m.data) {
        if (!_h.bufTube || isCachedTubeHandle('glTubeBuf', _h.bufTube)) {
            _h.bufTube = trackGL(_h.gl.createBuffer());
        }
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufTube);
        _h.gl.bufferData(_h.gl.ARRAY_BUFFER, m.data, _h.gl.STATIC_DRAW);
        if (m._inTubeCache) {
            decRef(cachedTubeRefs.glTubeBuf, m.glTubeBuf);
            incRef(cachedTubeRefs.glTubeBuf, _h.bufTube);
        }
        m.glTubeBuf = _h.bufTube;
    } else {
        return false;
    }
    _h.tubeLive = m;
    _h.tubeCount = m.count;
    _h.tubeCentre = m.centre;
    _h.tubeRange = m.range;
    _h.tubeDensity = m.density;
    return m.count > 0;
}

function keepTube(sig, protectedKey) {
    if (_h.meshCacheMaxEntries <= 0 || _h.meshCacheMaxBytes <= 0) {
        _h.spareTube = null;
        return;
    }
    if (_h.activeTubeEntry && _h.activeTubeEntry.sig === sig && _h.activeTubeEntry._inTubeCache
        && _h.activeTubeEntry === _h.tubeLive && _h.activeTubeEntry.glTubeBuf === _h.bufTube) {
        _h.spareTube = _h.activeTubeEntry;
        if (typeof window !== 'undefined') {
            _DBG.spareTube = _h.activeTubeEntry._spareMeta
                || (_h.activeTubeEntry._spareMeta = { sig: _h.activeTubeEntry.sig, bytes: _h.activeTubeEntry.bytes });
        }
        return;
    }
    const m = captureTube(sig);
    if (!m || m.bytes > _h.meshCacheMaxBytes) {
        _h.spareTube = null;
        return;
    }
    const ck = m.cacheKey;
    if (tubeCache.has(ck)) {
        const prev = tubeCache.get(ck);
        if (prev !== m) freeTubeGL(prev);
        tubeCacheDelete(ck);
    }
    _h.spareTube = m;
    tubeCacheSet(ck, m);
    evictTubeCache(protectedKey);
    if (typeof window !== 'undefined') {
        _DBG.spareTube = _h.spareTube
            ? (_h.spareTube._spareMeta || (_h.spareTube._spareMeta = { sig: _h.spareTube.sig, bytes: _h.spareTube.bytes }))
            : null;
    }
}

function restoreTube(sig, renderer) {
    const ck = tubeCacheKeyOf(renderer, sig);
    let m = (_h.spareTube && _h.spareTube.cacheKey === ck) ? _h.spareTube : null;
    if (!m && tubeCache.has(ck)) m = tubeCache.get(ck);
    if (!m) return false;
    const capEntries = effectiveMeshCacheMaxEntries();
    const canKeepInPlace = !!(tubeCache.has(ck) && tubeCache.size < capEntries
        && _h.tubeCacheBytesTotal <= _h.meshCacheMaxBytes);
    if (canKeepInPlace) {
        const outReady = !!(_h.activeTubeEntry && _h.activeTubeEntry._inTubeCache
            && _h.activeTubeEntry === _h.tubeLive && _h.activeTubeEntry.glTubeBuf === _h.bufTube);
        if (!outReady && _h.tubeSig) keepTube(_h.tubeSig, ck);
        _h.spareTube = m;
        const ok = activateTube(m, outReady);
        _h.activeTubeEntry = (ok && m._inTubeCache) ? m : null;
        if (!ok) _h.spareTube = null;
        return ok;
    }
    if (tubeCache.has(ck)) tubeCacheDelete(ck);
    keepTube(_h.tubeSig, ck);
    const ok = activateTube(m, false);
    _h.activeTubeEntry = null;
    _h.spareTube = ok ? m : null;
    return ok;
}

// ...the two before the residues are the ends' ball colours, and the two after
// them are the POSITIONS the segment runs between - carried so the tube can be
// ghosted the way the cartoon is. See uVis in VSTUBE.
const TUBE_FLOATS = 18;
function buildTube(renderer, S, plug) {
    if (!_h.gl) return false;
    const co = renderer.coords || [];
    const n = co.length;
    const order = S.order || [];
    const cnt = Math.min(S.count === undefined ? order.length : S.count, order.length);
    if (!cnt || !n) { _h.tubeCount = 0; _h.tubeLive = null; return false; }
    // the centre the app subtracts before rotating, so this is the same model
    // space the cartoon mesh lives in
    let cx = 0; let cy = 0; let cz = 0;
    for (let i = 0; i < n; i++) { cx += co[i].x; cy += co[i].y; cz += co[i].z; }
    cx /= n; cy /= n; cz /= n;
    const lw = renderer.lineWidth || 3.0;
    // HOW MANY DRAWN SEGMENTS TOUCH EACH POSITION. An end shared with the next
    // segment is not an end of anything - the chain runs straight through it -
    // and a round outline cap there draws a rim between every pair of residues,
    // which is what makes a backbone read as a string of sausages rather than a
    // tube. The 2D pass has the same rule (shouldRoundEndpoint): the outline is
    // butt-capped along the chain and rounded only where the chain stops.
    // A COUNTER PER POSITION, in a typed array kept between rebuilds rather
    // than a fresh Map. The Map was 2n insertions of boxed integer keys and
    // measured 5.4 ms on 4UG0 against 0.3 for this; the array is cleared by
    // rewriting only the entries this pass touches, so clearing is free too.
    if (!_h.tubeTouch || _h.tubeTouch.length < n) _h.tubeTouch = new Int32Array(n);
    const touch = _h.tubeTouch;
    if (!_h.tubeClaim || _h.tubeClaim.length < n) _h.tubeClaim = new Int32Array(n);
    const claim = _h.tubeClaim;
    const jointCaps = renderer.cartoonJointCaps !== false;
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined) continue;
        touch[sg2.idx1] = 0; touch[sg2.idx2] = 0;
        claim[sg2.idx1] = 0; claim[sg2.idx2] = 0;
    }
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        // contacts are annotation laid ACROSS the chain, not links in it: they
        // must not turn a real chain terminus into an interior joint, and they
        // keep their own round ends
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        touch[sg2.idx1]++;
        touch[sg2.idx2]++;
    }
    // WHICH SEGMENT OWNS EACH JOINT'S BALL: the one that STARTS there.
    //
    // The 2D pass paints along the chain and the LATER segment's cap covers
    // the earlier one, so what shows at a joint is the OUTGOING segment's ball.
    // Claiming on first come gave it to the incoming one instead - the same
    // picture with the two colours the other way round, which is what did not
    // match. Claimed here rather than in the emit below because the incoming
    // segment reaches the position first there and would take it.
    //
    // claim holds the owner's slot as k + 1, so 0 still means unclaimed.
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        if (touch[sg2.idx1] > 1 && claim[sg2.idx1] === 0) claim[sg2.idx1] = k + 1;
    }
    // ...and a joint where NOTHING starts - two chains meeting head to head -
    // still needs an owner, or both sides give up the ball and the tie is back.
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        if (touch[sg2.idx2] > 1 && claim[sg2.idx2] === 0) claim[sg2.idx2] = k + 1;
    }
    // EACH SEGMENT'S FINAL COLOUR AND WHERE ITS INSTANCE LANDED, so a joint can
    // be given one colour after the fact. Both are per k, and the emit skips
    // some segments, so the slot is not the loop index.
    const colOf = new Float64Array(cnt);
    const colBOf = new Float64Array(cnt);
    const slotOf = new Int32Array(cnt).fill(-1);
    const ends = (renderer && typeof renderer._tubeEndpointColors === 'function')
        ? renderer._tubeEndpointColors(S.colors) : null;
    const halves = ends ? null : (S.colors && S.colors.halves) || null;
    // REUSED. At 30,000 segments this is a 1.5 MB allocation, and it was being
    // made every frame to hold bytes that had not changed.
    const nPlug = plug ? plug.lines.length + plug.dots.length : 0;
    const need = (cnt + nPlug) * TUBE_FLOATS;
    if (!_h.tubeData || _h.tubeData.length < need) _h.tubeData = new Float32Array(need);
    const data = _h.tubeData;
    let o = 0;
    let count = 0;
    let rad = 0;
    for (let k = 0; k < cnt; k++) {
        const idx = order[k];
        const sg = S.segments[idx];
        if (!sg) continue;
        const i1 = sg.idx1;
        const i2 = sg.idx2;
        if (i1 === undefined || i2 === undefined || i1 >= n || i2 >= n) continue;
        const base = S.colors && S.colors[idx];
        if (!base) continue;
        const hv = halves && halves[idx];
        const baseA = (ends && ends.near[idx]) || (hv && hv.a) || base;
        const baseB = (ends && ends.far[idx]) || (hv && hv.b) || baseA;
        // THE LOOP'S OWN COLOUR, arrived at the same way: a contact stays bright
        // and flat, everything else is tinted toward white by the occlusion it
        // sits under and then multiplied down by it.
        let rA = baseA.r / 255;
        let gA = baseA.g / 255;
        let bA = baseA.b / 255;
        let rB = baseB.r / 255;
        let gB = baseB.g / 255;
        let bB = baseB.b / 255;
        if (sg.type !== 'C' && S.renderShadows) {
            const tf = (0.50 * S.tints[idx]) / 3;
            const sf = 0.20 + 0.80 * S.shadows[idx];
            rA = (rA + (1 - rA) * tf) * sf;
            gA = (gA + (1 - gA) * tf) * sf;
            bA = (bA + (1 - bA) * tf) * sf;
            rB = (rB + (1 - rB) * tf) * sf;
            gB = (gB + (1 - gB) * tf) * sf;
            bB = (bB + (1 - bB) * tf) * sf;
        }
        const wm = renderer._calculateSegmentWidthMultiplier
            ? renderer._calculateSegmentWidthMultiplier(S.segData && S.segData[idx], sg) : 1;
        const a = co[i1];
        const c2 = co[i2];
        data[o++] = a.x - cx; data[o++] = a.y - cy; data[o++] = a.z - cz;
        data[o++] = c2.x - cx; data[o++] = c2.y - cy; data[o++] = c2.z - cz;
        data[o++] = Math.max(0.02, lw * wm * 0.5);      // radius, Angstrom
        data[o++] = rA * 255; data[o++] = gA * 255; data[o++] = bA * 255;
        // a free end gets a cap. Written out rather than through a closure
        // built per segment, which is what it was.
        // WHO CARRIES THE CAP AT A JOINT.
        //
        // The 2D pass lays a filled outline disc at every interior joint - for
        // whichever segment is drawn FIRST there - and the neighbours' fills
        // cover all but the outside of the elbow. That rim around every bend is
        // the biggest single difference between the two outlines: 490 of 1TIM's
        // 984 segment ends, 17,353 of 4UG0's 34,896.
        //
        // Letting BOTH segments round at a joint does not reproduce it - they
        // fight, and print the arc across the joint that the butt cut exists to
        // stop (measured: six times the interior marks). Only ONE may carry it.
        //
        // Which one does not matter, and that is what makes this portable. The
        // two share the position, so they would draw the SAME disc - same
        // centre, same radius, same depth - where the 2D pass has to pick the
        // back-most because it paints in order. So the owner is simply the
        // first segment to reach the position here: deterministic, independent
        // of the view, and therefore no reason to rebuild when the model turns.
        //
        // 2 marks a joint cap, 1 a free end. They differ in depth - see uCapZ.
        // ...AND THE CLAIM IS MADE WHETHER OR NOT THE OUTLINE WANTS IT. The
        // owner's round FILL is what closes the elbow now that the other side
        // is cut square there, so a joint always needs an owner; 3 is that
        // owner with no outline arc, which is what cartoonJointCaps = false
        // asks for. Gating the claim itself on the flag left both sides butt-
        // cut and opened a notch at every bend.
        const isC = sg.type === 'C';
        const jointOwn = jointCaps ? 2 : 3;
        let cA = 0, cB = 0;
        if (isC || touch[i1] <= 1) cA = 1;
        else if (claim[i1] === k + 1) cA = jointOwn;
        if (isC || touch[i2] <= 1) cB = 1;
        else if (claim[i2] === k + 1) cB = jointOwn;
        data[o++] = cA;
        data[o++] = cB;
        data[o++] = isC ? 1 : 0;                        // annotation: no shading
        // THE BALL COLOUR AT EACH END, its own for now. A joint's two segments
        // are patched to share the owner's below, once every segment's colour
        // has been worked out - the owner may be a segment this loop has not
        // reached yet, and its colour is not simply its palette entry: the
        // occlusion tint above is per segment.
        const packedA = (Math.round(rA * 255) * 65536) + (Math.round(gA * 255) * 256)
            + Math.round(bA * 255);
        const packedB = (Math.round(rB * 255) * 65536) + (Math.round(gB * 255) * 256)
            + Math.round(bB * 255);
        colOf[k] = packedA;
        colBOf[k] = packedB;
        slotOf[k] = count;
        data[o++] = packedA;
        data[o++] = packedB;
        // WHICH TWO RESIDUES THIS SEGMENT RUNS BETWEEN. Both, not one: a
        // segment spanning a ghosted residue and a solid one is half of each,
        // and taking a single end would snap it to whichever end was written.
        data[o++] = i1;
        data[o++] = i2;
        data[o++] = packedB;
        count++;
        const dax = a.x - cx; const day = a.y - cy; const daz = a.z - cz;
        const da = dax * dax + day * day + daz * daz;
        if (da > rad) rad = da;
        const dbx = c2.x - cx; const dby = c2.y - cy; const dbz = c2.z - cz;
        const db = dbx * dbx + dby * dby + dbz * dbz;
        if (db > rad) rad = db;
    }
    // ...AND NOW GIVE EACH JOINT ONE COLOUR. Both segments meeting at an atom
    // paint the ball there in the owner's colour, so the depth buffer's choice
    // between their two surfaces stops being visible: there is no colour
    // boundary inside the lens for it to place. See the fragment shader.
    for (let k = 0; k < cnt; k++) {
        const slot = slotOf[k];
        if (slot < 0) continue;
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.type === 'C') continue;
        const at = slot * TUBE_FLOATS;
        const ownA = claim[sg2.idx1] - 1;
        const ownB = claim[sg2.idx2] - 1;
        if (ownA >= 0 && slotOf[ownA] >= 0) {
            data[at + 13] = colOf[ownA];
            const ownSgA = S.segments[order[ownA]];
            if (ownSgA && ownSgA.idx1 !== sg2.idx1) data[at + 13] = colBOf[ownA];
        }
        if (ownB >= 0 && slotOf[ownB] >= 0) {
            data[at + 14] = colOf[ownB];
            const ownSgB = S.segments[order[ownB]];
            if (ownSgB && ownSgB.idx1 !== sg2.idx2) data[at + 14] = colBOf[ownB];
        }
    }
    // A PLUGIN'S LINES AND BALLS ARE CAPSULES TOO (parts/plugins.js
    // collectModel): model-space endpoints - a ball's two coincide - a radius
    // in Angstrom and a colour, which is every byte an instance holds. Free
    // round ends; residue -1, owned by no residue; and 1 in the annotation
    // slot, flat and unshaded like a contact - or 2 where the plugin asked for
    // no ink, which VSTUBE reads as "no rim".
    // THEIR REACH DOES NOT JOIN THE DEPTH RANGE, unlike the cartoon's
    // (buildMeshPart). The tube writes gl_FragDepth CLAMPED into the range, so
    // a piece beyond the structure's depth sorts to the front or the back of
    // it - which is the right order against the structure - and is never cut
    // off; stretching the range would only spend the structure's own depth
    // precision. Measured: a cube 2.9x the structure's radius draws the same
    // with and without the fold.
    if (plug) {
        const put = (pa, pb, rr, cc, ink) => {
            data[o++] = pa[0] - cx; data[o++] = pa[1] - cy; data[o++] = pa[2] - cz;
            data[o++] = pb[0] - cx; data[o++] = pb[1] - cy; data[o++] = pb[2] - cz;
            data[o++] = Math.max(0.02, rr);
            data[o++] = cc.r; data[o++] = cc.g; data[o++] = cc.b;
            data[o++] = 1; data[o++] = 1;
            data[o++] = ink ? 1 : 2;
            const packed = (cc.r * 65536) + (cc.g * 256) + cc.b;
            data[o++] = packed; data[o++] = packed;
            data[o++] = -1; data[o++] = -1;
            data[o++] = packed;
            count++;
        };
        for (const ln of plug.lines) put(ln.a, ln.b, ln.rad, ln.c, ln.ink);
        for (const dt of plug.dots) put(dt.p, dt.p, dt.rad, dt.c, dt.ink);
    }
    rad = Math.sqrt(rad) + 2;    // room for the capsule's own bulge
    // HOW MANY SEGMENTS PER SQUARE ANGSTROM the occlusion pass should assume.
    // Each of its taps stands for a patch of the sampling disc, and what the
    // CPU sums over that patch is SEGMENTS - so the two only agree if the pass
    // is told the areal density.
    //
    // MEASURED, THIS WAS THE THING MAKING STRUCTURES DISAGREE. It used to be
    // count / (pi * rad^2) with rad the distance to the FARTHEST atom - an
    // extreme, so one long loop set it for the whole structure and the density,
    // which goes as 1/r^2, collapsed for the bulk nowhere near it. On Q5VSL9
    // the farthest CA is 77.9 A out against an RMS radius of 35.7.
    //
    // Replacing the extreme with the RMS radius fixes that much, and measuring
    // what the shader actually NEEDS says to go further. Sweeping the gain
    // against the 2D pass on six structures from 75 to 311,880 segments, the
    // product the shader consumes - density x gain - comes out essentially
    // constant, while the measured density does not:
    //
    //     1UBQ      75 seg   required product 0.173
    //     3CHY     127                        0.160
    //     1TIM     492                        0.181
    //     Q5VSL9   836                        0.187
    //     4UG0  17,448                        0.127
    //     3J3Q 311,880                        0.162
    //
    // 1.5x across the set, against 4.3x for the RMS density and 5.3x for the
    // old one. So the measurement was contributing the variance rather than
    // removing it, and the honest value is a constant. The occlusion estimate
    // already responds to crowding on its own - a tap in a crowded structure
    // hits something nearer - which is presumably why scaling it by crowding
    // a second time overshot.
    //
    // tubeAOGain still multiplies this, so it stays the knob it was.
    // HOW MANY TIMES THE INSTANCE DATA HAS BEEN BUILT, for the probes: a
    // restore that quietly rebuilt would otherwise look identical.
    if (typeof window !== 'undefined') {
        _DBG.tubeBuilds = (_DBG.tubeBuilds || 0) + 1;
    }
    // ...and everything this build decided goes in as ONE value. `data` is the
    // scratch array and is written over by the next build, so the value takes
    // a copy of exactly the bytes it uses.
    const bytes = data.slice(0, o);
    if (!_h.bufTube || isCachedTubeHandle('glTubeBuf', _h.bufTube)) {
        _h.bufTube = trackGL(_h.gl.createBuffer());
    }
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufTube);
    _h.gl.bufferData(_h.gl.ARRAY_BUFFER, bytes, _h.gl.STATIC_DRAW);
    const cpuKeep = (bytes.byteLength <= MESH_KEEP_MAX_BYTES) ? bytes : null;
    return activateTube({
        data: cpuKeep, count, centre: [cx, cy, cz],
        range: [-rad, rad],
        density: TUBE_AO_DENSITY, bytes: bytes.byteLength,
        glTubeBuf: _h.bufTube,
        owner: renderer,
    });
}

/* Two passes, outline then fill, exactly the order the 2D pass strokes them in
 * per segment - only here the depth buffer does the sorting, so all the
 * outlines can go down first and every tube is still outlined against whatever
 * is behind it. The outline is pushed away from the eye so a segment's own fill
 * wins where the two coincide.
 */
function drawTube(cv, renderer, prm) {
    if (!_h.gl || !_h.tubeCount) return false;
    _h.timerOn = (typeof window !== 'undefined' && _DBG.gpuTimers === true);
    // DEVICE PIXELS PER DISPLAY PIXEL, measured against the display size THIS
    // frame is for. renderer.displayWidth is the screen's, and an export is a
    // different size entirely: read from it, a 300 dpi export scaled the tube
    // by the ratio between the two and drew the structure three times too
    // large. The caller passes the size it is drawing at.
    const dw = (prm && prm.displayWidth > 0 ? prm.displayWidth : 0)
        || renderer.displayWidth || _h.activeW;
    const ratio = dw > 0 ? _h.activeW / dw : 1;
    ensureTubeProg();
    _h.gl.useProgram(_h.progTube);
    const ulT = getPTubeULocs(_h.progTube);
    const outW = (renderer.outlineMode !== 'none')
        ? Math.max(0, prm.outlineWidthPx || 0) : 0;
    const dstFbo = _h.layerTargetFbo || null;
    const dstVX = dstFbo ? 0 : _h.activeVX;
    const dstVY = dstFbo ? 0 : _h.activeVY;
    const dstToScreen = !dstFbo;
    const rawWantAO = renderer.shadowEnabled !== false;
    const coarseAO = rawWantAO && !!(prm && prm.motionCoarse);
    const wantAO = rawWantAO && !coarseAO && ensureOcc(_h.activeW, _h.activeH);
    if (!wantAO) {
        if (dstFbo) _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, dstFbo);
        setActiveViewport(dstVX, dstVY, _h.activeW, _h.activeH, dstToScreen);
        _h.gl.uniform2f(ulT.uViewportOrg, dstVX, dstVY);
        _h.gl.enable(_h.gl.DEPTH_TEST);
        _h.gl.depthFunc(_h.gl.LESS);
        _h.gl.depthMask(true);
        if (!_h.composeKeepFrame) {
            clearToPaper();
            _h.gl.clearDepth(1.0);
            _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | _h.gl.DEPTH_BUFFER_BIT);
        }
    }
    const stride = TUBE_FLOATS * 4;
    const tubeVao = getOrCreateVAO(_h.progTube, _h.bufTube, () => {
        const bind = (name, size, off) => {
            const l = aLoc(_h.progTube, name);
            if (l < 0) return;
            _h.gl.enableVertexAttribArray(l);
            _h.gl.vertexAttribPointer(l, size, _h.gl.FLOAT, false, stride, off);
            _h.gl.vertexAttribDivisor(l, 1);
        };
        bind('aP0', 3, 0); bind('aP1', 3, 12); bind('aRad', 1, 24); bind('aTCol', 3, 28);
        bind('aCapA', 1, 40); bind('aCapB', 1, 44); bind('aNoAO', 1, 48);
        bind('aJCol', 2, 52);
        bind('aResA', 1, 60); bind('aResB', 1, 64);
        bind('aTColB', 1, 68);
    });
    const R = currentRot();
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
    _h.gl.uniform1i(ulT.uVis, 0);
    _h.gl.uniform1f(ulT.uVisW, (_h.visTex && _h.visData && !_h.visData._isDefaultSolid) ? _h.visW : 0);
    _h.gl.uniform1f(ulT.uVisN, (_h.resMap && _h.resMap.nBase) ? _h.resMap.nBase : 1);
    uploadStateUniforms(_h.progTube, renderer, true);
    _h.gl.uniformMatrix3fv(ulT.uRot, false, setRotMat3(R));
    _h.gl.uniform2f(ulT.uSize, _h.activeW, _h.activeH);
    const fr = viewSpanOf(renderer, true);
    const sx = _h.tubeCentre[0] - fr.centre[0];
    const sy = _h.tubeCentre[1] - fr.centre[1];
    const sz = _h.tubeCentre[2] - fr.centre[2];
    _h.gl.uniform3f(ulT.uShift, sx, sy, sz);
    const dzTube = R[2][0] * sx + R[2][1] * sy + R[2][2] * sz;
    let zrTube = _h.composeZ || [_h.tubeRange[0] + dzTube, _h.tubeRange[1] + dzTube];
    if (!_h.composeZ && prm && prm.layerZPad) zrTube = prm.layerZPad(zrTube);
    _h.activeZRange = zrTube;
    _h.gl.uniform2f(ulT.uZRange, zrTube[0], zrTube[1]);
    _h.gl.uniform1f(ulT.uScale, (renderer._viewScale || 1) * ratio);
    uploadClip(_h.progTube, (renderer._viewScale || 1) * ratio);
    _h.gl.uniform1f(ulT.uPersp, isPersp() ? 1 : 0);
    _h.gl.uniform1f(ulT.uFL, focalLength());
    _h.gl.uniform1f(ulT.uRatio, ratio);
    _h.gl.uniform1f(ulT.uDepthCue, 0);
    _h.gl.uniform2f(ulT.uSizeF, _h.activeW, _h.activeH);

    if (coarseAO) {
        _h.aoSkipsMotion++;
        renderer._needsAOSettle = true;
        if (typeof renderer._scheduleAOSettle === 'function') renderer._scheduleAOSettle();
    } else if (wantAO) {
        _h.aoPasses++;
        renderer._needsAOSettle = false;
    }
    const useG = !dstFbo && !!_h.gFbo && !_h.composeZ && !(prm && prm.layerZPad);
    if (wantAO) {
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.zFbo);
        setActiveViewport(0, 0, _h.activeW, _h.activeH);
        _h.gl.uniform2f(ulT.uViewportOrg, 0, 0);
        _h.gl.enable(_h.gl.DEPTH_TEST); _h.gl.depthMask(true);
        _h.gl.clearColor(-1e9, 0, 0, 1);
        _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | _h.gl.DEPTH_BUFFER_BIT);
        _h.gl.uniform1f(ulT.uZOnly, 1);
        _h.gl.uniform1f(ulT.uUseAO, 0);
        _h.gl.uniform1f(ulT.uGrowPx, 0);
        _h.gl.uniform1f(ulT.uPushZ, 0);
        _h.gl.uniform1f(ulT.uSkirtZ, 0);
        _h.gl.uniform1f(ulT.uEndCaps, 1);
        _h.gl.uniform1f(ulT.uCapZ, 0);
        _h.gl.uniform1f(ulT.uDarken, 1.0);
        _h.gl.uniform1f(ulT.uLit, 0);
        const tmZ = tmStart('1-prepass');
        _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0, _h.tubeCount);
        tmEnd(tmZ);
        _h.gl.bindVertexArray(null);

        runOcclusion(cv, {
            scale: (renderer._viewScale || 1) * ratio,
            strength: typeof renderer.shadowStrength === 'number' ? renderer.shadowStrength : 0.5,
            intensity: typeof renderer.shadowIntensity === 'number' ? renderer.shadowIntensity : 0.95,
            density: _h.tubeDensity
                * (typeof renderer.tubeAOGain === 'number' ? renderer.tubeAOGain : AO_GAIN),
            selfBias: Math.max(0.6, (renderer.lineWidth || 3) * 0.5 * 1.1),
        });

        _h.gl.useProgram(_h.progTube);
        _h.gl.bindVertexArray(tubeVao);
        const destX = useG ? 0 : dstVX;
        const destY = useG ? 0 : dstVY;
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, useG ? _h.gFbo : dstFbo);
        _h.gl.activeTexture(_h.gl.TEXTURE1);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.aoTex2);
        _h.gl.uniform1i(ulT.uAOTex, 1);
        setActiveViewport(destX, destY, _h.activeW, _h.activeH, !useG && dstToScreen);
        _h.gl.uniform2f(ulT.uViewportOrg, destX, destY);
        _h.gl.uniform2f(ulT.uAOTexel, 1 / _h.occTexW, 1 / _h.occTexH);
        _h.gl.uniform2f(ulT.uAOUVMax,
            (_h.activeW - 0.5) / _h.occTexW, (_h.activeH - 0.5) / _h.occTexH);
        _h.gl.enable(_h.gl.DEPTH_TEST);
        _h.gl.depthMask(true);
        if (useG) _h.gl.depthFunc(_h.gl.LEQUAL);
        if (!_h.composeKeepFrame) {
            clearToPaper();
            _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | (useG ? 0 : _h.gl.DEPTH_BUFFER_BIT));
        }
    }
    _h.gl.uniform1f(ulT.uZOnly, 0);
    _h.gl.uniform1f(ulT.uUseAO, wantAO ? 1 : 0);
    _h.gl.uniform1f(ulT.uDepthCue, renderer.cartoonTubeDepthCue === true && !wantAO ? 1 : 0);
    _h.gl.uniform1f(ulT.uGrowPx, outW * 0.5);
    _h.gl.uniform1f(ulT.uPushZ, 0.0008);
    _h.gl.uniform1f(ulT.uSkirtZ, typeof renderer.cartoonSkirtZ === 'number'
        ? renderer.cartoonSkirtZ : SKIRT_Z);
    _h.gl.uniform1f(ulT.uEndCaps, renderer.outlineMode === 'partial' ? 0 : 1);
    _h.gl.uniform1f(ulT.uCapZ, typeof renderer.cartoonCapZ === 'number' ? renderer.cartoonCapZ : CAP_Z);
    _h.gl.uniform1f(ulT.uDarken, 0.7);
    _h.gl.uniform1f(ulT.uLit,
        renderer.cartoonTubeLit === true ? 1 : 0);
    const tmF = tmStart('4-draw');
    _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0, _h.tubeCount);
    tmEnd(tmF);
    _h.gl.bindVertexArray(null);
    if (wantAO && useG) {
        const tmC = tmStart('5-copy');
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
        setActiveViewport(_h.activeVX, _h.activeVY, _h.activeW, _h.activeH, true);
        _h.gl.disable(_h.gl.DEPTH_TEST);
        ensureOccProgs(true);
        _h.gl.useProgram(_h.progCopy);
        _h.gl.activeTexture(_h.gl.TEXTURE0);
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.cTex);
        _h.gl.uniform1i(uLoc(_h.progCopy, 'uSrc'), 0);
        _h.gl.uniform2f(uLoc(_h.progCopy, 'uViewportOrg'), _h.activeVX, _h.activeVY);
        _h.gl.drawArrays(_h.gl.TRIANGLES, 0, 3);
        _h.gl.enable(_h.gl.DEPTH_TEST);
        tmEnd(tmC);
        _h.gl.depthFunc(_h.gl.LESS);
        _h.gl.depthMask(true);
    }
    if (wantAO) {
        if (useG) {
            _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.gFbo);
            invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.COLOR_ATTACHMENT0, _h.gl.DEPTH_ATTACHMENT]);
        } else {
            _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.zFbo);
            invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.DEPTH_ATTACHMENT]);
        }
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo2);
        invalidateFbo(_h.gl.FRAMEBUFFER, [_h.gl.COLOR_ATTACHMENT0]);
        _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, useG ? null : dstFbo);
    }
    tmCollect();
    return true;
}
// The two offscreen targets, at the drawing buffer's own size. Recreated only
// when that size changes.
//
// IT BORROWS THE ACTIVE TEXTURE UNIT AND MUST GIVE IT BACK. Every texture it
// makes is bound to whatever unit is current, and the unit that is current here
// is the fills program's uVis - so on the frame that allocates these, the
// visibility map became a depth texture, every residue read as hidden, and the
// cartoon's depth prepass came out EMPTY: no depth field, therefore no shadow,
// at any density. It resized on the first AO frame and again on every canvas
// resize, which is exactly the frame anyone looks at.
function ensureOcc(w, h) {
    if (!_h.occExtChecked) {
        _h.occExtChecked = true;
        _h.occOk = !!_h.gl.getExtension('EXT_color_buffer_float');
    }
    if (!_h.occOk) return false;
    _h.occW = w; _h.occH = h;
    const maxDim = maxGLBackingDim();
    if (w > maxDim || h > maxDim) return false;
    const bwReq = bucketDim(w);
    const bhReq = bucketDim(h);
    let targetW = bwReq;
    let targetH = bhReq;
    if (_h.zFbo && _h.occTexW >= w && _h.occTexH >= h) {
        _h.occShrinkMaxW = Math.max(_h.occShrinkMaxW, bwReq);
        _h.occShrinkMaxH = Math.max(_h.occShrinkMaxH, bhReq);
        _h.occShrinkFrames++;
        if (_h.occShrinkMaxW * _h.occShrinkMaxH > _h.occTexW * _h.occTexH * 0.5) {
            _h.occShrinkFrames = 0; _h.occShrinkMaxW = 0; _h.occShrinkMaxH = 0;
            return true;
        }
        if (_h.occShrinkFrames < APP_SHRINK_FRAMES || (_h.occShrinkMaxW >= _h.occTexW && _h.occShrinkMaxH >= _h.occTexH)) {
            return true;
        }
        targetW = _h.occShrinkMaxW;
        targetH = _h.occShrinkMaxH;
    }
    _h.occShrinkFrames = 0; _h.occShrinkMaxW = 0; _h.occShrinkMaxH = 0;
    const bw = (_h.zFbo && _h.occTexW >= w && _h.occTexH >= h) ? targetW : Math.max(_h.occTexW || 0, bwReq);
    const bh = (_h.zFbo && _h.occTexW >= w && _h.occTexH >= h) ? targetH : Math.max(_h.occTexH || 0, bhReq);
    const hadBound = _h.gl.getParameter(_h.gl.TEXTURE_BINDING_2D);
    const tex = (fmt, type, internal) => {
        const t = _h.gl.createTexture();
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, t);
        _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, internal, bw, bh, 0, fmt, type, null);
        _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MIN_FILTER, _h.gl.NEAREST);
        _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MAG_FILTER, _h.gl.NEAREST);
        _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_S, _h.gl.CLAMP_TO_EDGE);
        _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_T, _h.gl.CLAMP_TO_EDGE);
        return t;
    };
    if (_h.cTex) _h.gl.deleteTexture(_h.cTex);
    if (_h.gFbo) _h.gl.deleteFramebuffer(_h.gFbo);
    _h.cTex = null; _h.gFbo = null;
    if (_h.zTex) _h.gl.deleteTexture(_h.zTex);
    if (_h.aoTex) _h.gl.deleteTexture(_h.aoTex);
    if (_h.aoTex2) _h.gl.deleteTexture(_h.aoTex2);
    if (_h.aoFbo2) _h.gl.deleteFramebuffer(_h.aoFbo2);
    if (_h.zRb) _h.gl.deleteRenderbuffer(_h.zRb);
    if (_h.zFbo) _h.gl.deleteFramebuffer(_h.zFbo);
    if (_h.aoFbo) _h.gl.deleteFramebuffer(_h.aoFbo);
    _h.zTex = tex(_h.gl.RED, _h.gl.FLOAT, _h.gl.R32F);
    _h.aoTex = tex(_h.gl.RG, _h.gl.UNSIGNED_BYTE, _h.gl.RG8);
    _h.aoTex2 = tex(_h.gl.RG, _h.gl.UNSIGNED_BYTE, _h.gl.RG8);
    // A REAL DEPTH BUFFER FOR THE PREPASS. The capsules resolve their own
    // overlaps with gl_FragDepth; without somewhere to write it the nearest
    // surface is whichever segment happened to be drawn last.
    _h.zRb = _h.gl.createRenderbuffer();
    _h.gl.bindRenderbuffer(_h.gl.RENDERBUFFER, _h.zRb);
    _h.gl.renderbufferStorage(_h.gl.RENDERBUFFER, _h.gl.DEPTH_COMPONENT24, bw, bh);
    _h.zFbo = _h.gl.createFramebuffer();
    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.zFbo);
    _h.gl.framebufferTexture2D(_h.gl.FRAMEBUFFER, _h.gl.COLOR_ATTACHMENT0, _h.gl.TEXTURE_2D, _h.zTex, 0);
    _h.gl.framebufferRenderbuffer(_h.gl.FRAMEBUFFER, _h.gl.DEPTH_ATTACHMENT, _h.gl.RENDERBUFFER, _h.zRb);
    const okZ = _h.gl.checkFramebufferStatus(_h.gl.FRAMEBUFFER) === _h.gl.FRAMEBUFFER_COMPLETE;
    _h.aoFbo = _h.gl.createFramebuffer();
    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo);
    _h.gl.framebufferTexture2D(_h.gl.FRAMEBUFFER, _h.gl.COLOR_ATTACHMENT0, _h.gl.TEXTURE_2D, _h.aoTex, 0);
    const okA = _h.gl.checkFramebufferStatus(_h.gl.FRAMEBUFFER) === _h.gl.FRAMEBUFFER_COMPLETE;
    _h.aoFbo2 = _h.gl.createFramebuffer();
    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.aoFbo2);
    _h.gl.framebufferTexture2D(_h.gl.FRAMEBUFFER, _h.gl.COLOR_ATTACHMENT0, _h.gl.TEXTURE_2D, _h.aoTex2, 0);
    const okB = _h.gl.checkFramebufferStatus(_h.gl.FRAMEBUFFER) === _h.gl.FRAMEBUFFER_COMPLETE;
    // THE PICTURE, WITH THE PREPASS'S DEPTH BUFFER ALREADY IN IT.
    //
    // A renderbuffer can be attached to more than one framebuffer, and that one
    // fact is the optimisation: the prepass leaves zRb holding the depth of
    // every visible surface, so the draw that follows can test against a
    // COMPLETE depth buffer instead of building one as it goes. With the
    // conservative-depth quad in front of it, the hardware then rejects a
    // hidden capsule before its fragment shader runs - all of them, not just
    // the ones that happen to be drawn after their occluder.
    //
    // The cost is that the picture lands in a texture and has to be blitted to
    // the canvas, which is one full-screen copy the GPU does in its sleep.
    _h.cTex = tex(_h.gl.RGBA, _h.gl.UNSIGNED_BYTE, _h.gl.RGBA8);
    _h.gFbo = _h.gl.createFramebuffer();
    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, _h.gFbo);
    _h.gl.framebufferTexture2D(_h.gl.FRAMEBUFFER, _h.gl.COLOR_ATTACHMENT0, _h.gl.TEXTURE_2D, _h.cTex, 0);
    _h.gl.framebufferRenderbuffer(_h.gl.FRAMEBUFFER, _h.gl.DEPTH_ATTACHMENT, _h.gl.RENDERBUFFER, _h.zRb);
    const okG = _h.gl.checkFramebufferStatus(_h.gl.FRAMEBUFFER) === _h.gl.FRAMEBUFFER_COMPLETE;
    _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
    _h.occTexW = bw; _h.occTexH = bh; _h.occAllocs++;
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, hadBound);
    if (!okZ || !okA || !okB) { _h.occOk = false; _h.occTexW = 0; _h.occTexH = 0; return false; }
    if (!okG) { _h.gFbo = null; }      // the draw then goes straight to the canvas
    return true;
}

function drawTubeInstances() {
    _h.gl.bindBuffer(_h.gl.ELEMENT_ARRAY_BUFFER, _h.quadIdx);
    _h.gl.drawElementsInstanced(_h.gl.TRIANGLES, 6, _h.gl.UNSIGNED_BYTE, 0, _h.tubeCount);
}

/* The tube style's app entry. Same contract as renderApp: draws into the
 * offscreen WebGL canvas and blits, returns false for anything it cannot do so
 * the 2D path takes the frame instead.
 *
 * The instance buffer is rebuilt when the geometry or the COLOURS change - and
 * for this style the colours are most of it, because they carry the screen-space
 * occlusion core/mol.js computes and caches. That cache is rebuilt when a
 * gesture settles, so during a drag the digest is unchanged and the frame is one
 * uniform and two draw calls.
 */
function fastMatchTubeSnap(r, S) {
    const s = r._tubeFastSnap;
    if (!s || !S || S.renderShadows) return null;
    if (hasActivePlugin(r)) return null;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return null;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (s.objName !== r.currentObjectName || s.o !== o || s.frame !== r.currentFrame) return null;
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return null;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    if (s.coords !== co || s.coordsLen !== coLen || s.coordsVer !== (r._coordsVersion || 0)) return null;
    if (coLen > 0) {
        const p0 = co[0], pm = co[coLen >> 1], pe = co[coLen - 1];
        if (s.p0 !== p0 || s.pm !== pm || s.pe !== pe) return null;
        if (p0 && (p0.x !== s.p0x || p0.y !== s.p0y || p0.z !== s.p0z)) return null;
        if (pm && (pm.x !== s.pmx || pm.y !== s.pmy || pm.z !== s.pmz)) return null;
        if (pe && (pe.x !== s.pex || pe.y !== s.pey || pe.z !== s.pez)) return null;
    }
    const segLen = r.segmentIndices ? r.segmentIndices.length : -1;
    if (s.segLen !== segLen) return null;
    const vp = r.visiblePositions;
    if (s.visPos !== vp || s.visPosSize !== (vp ? vp.size : -1)) return null;
    if (s.scMap !== r.sidechainMap || s.scSize !== (r.sidechainMap ? r.sidechainMap.size : 0)) return null;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    if (s.shownSc !== shownSc || s.shownScSize !== (shownSc ? shownSc.size : -1)) return null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    if (s.bb !== bb || s.bbSize !== (bb ? bb.size : -1)) return null;
    if (s.lineWidth !== r.lineWidth || s.contactWidth !== r.contactWidth) return null;
    if (s.colors !== S.colors || s.count !== S.count || s.compose !== !!S.compose) return null;
    return s;
}

function recordTubeSnap(r, S, key, ck) {
    if (!S || S.renderShadows || hasActivePlugin(r)) return;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    const p0 = coLen > 0 ? co[0] : null;
    const pm = coLen > 0 ? co[coLen >> 1] : null;
    const pe = coLen > 0 ? co[coLen - 1] : null;
    const vp = r.visiblePositions;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    let rm = r._gpuResMap;
    if (!rm) rm = (r._gpuResMap = { nBase: coLen, sidechainMap: r.sidechainMap || null });
    else { rm.nBase = coLen; rm.sidechainMap = r.sidechainMap || null; }
    r._tubeFastSnap = {
        objName: r.currentObjectName, o, frame: r.currentFrame,
        coords: co, coordsLen: coLen, coordsVer: r._coordsVersion || 0, p0, pm, pe,
        p0x: p0 ? p0.x : 0, p0y: p0 ? p0.y : 0, p0z: p0 ? p0.z : 0,
        pmx: pm ? pm.x : 0, pmy: pm ? pm.y : 0, pmz: pm ? pm.z : 0,
        pex: pe ? pe.x : 0, pey: pe ? pe.y : 0, pez: pe ? pe.z : 0,
        segLen: r.segmentIndices ? r.segmentIndices.length : -1,
        visPos: vp, visPosSize: vp ? vp.size : -1,
        scMap: r.sidechainMap, scSize: r.sidechainMap ? r.sidechainMap.size : 0,
        shownSc, shownScSize: shownSc ? shownSc.size : -1,
        bb, bbSize: bb ? bb.size : -1,
        lineWidth: r.lineWidth, contactWidth: r.contactWidth,
        colors: S.colors, count: S.count, compose: !!S.compose,
        key, ck, resMap: rm,
    };
}

function renderTubeApp(renderer, ctx, displayWidth, displayHeight, S) {
    if (typeof document === 'undefined') return false;
    if (renderer && (rendererFailCount.get(renderer) || 0) >= GPU_RENDERER_FAIL_LIMIT) return false;
    const compose = S && S.compose;
    _h.composeKeepFrame = !!(compose && compose.keep);
    _h.composeZ = (compose && compose.z) || null;
    if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    if (!(w > 0 && h > 0)) return false;
    try {
        let hadGl = !!_h.gl;
        if (_h.gl && (w > maxGLBackingDim() || h > maxGLBackingDim())) return false;
        if (!ensureAppCanvasAndGL(renderer, ctx, w, h, compose, 'tube')) { _h.availCache = false; return false; }
        if (w > maxGLBackingDim() || h > maxGLBackingDim()) return false;
        let targetInfo = prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!targetInfo) return false;
        const swTarget = checkDeferredSoftwareGL(renderer, ctx, w, h, compose, 'tube');
        if (swTarget === false) return false;
        if (swTarget) { targetInfo = swTarget; hadGl = false; }
        if (!hadGl) _h.tubeSig = null;
        syncDirectGroupSurface(renderer, targetInfo);

        if (!bufferFits(_h.activeW, _h.activeH)) { restoreExportTarget(renderer, targetInfo); return false; }
        setRot(renderer.viewerState.rotation);
        setOrtho(renderer.viewerState && renderer.viewerState.ortho);
        setPixelRatio(displayWidth > 0 ? _h.activeW / displayWidth : 1);
        setFocalLength(renderer.viewerState && renderer.viewerState.focalLength);
        setClearAlpha(renderer.isTransparent ? 0 : 1);
        // the clip slab, in the same view space the geometry is drawn in
        setClipSlab(renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipNear : 0,
            renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipFar : 0,
            renderer.clipFadeWidth ? renderer.clipFadeWidth() : 0);
        const dark = renderer.backgroundColor === '#000000';
        setPaper(dark ? [0, 0, 0] : [255, 255, 255], dark ? 255 : 0);

        // REBUILT EVERY FRAME, and that is not a compromise. The visible list,
        // the depth order and the occlusion shading are all decided upstream per
        // frame, so there is no view for which last frame's instances are still
        // right. It is one Float32Array of twelve floats per drawn segment - 480 KB
        // at ten thousand segments - against the thousands of arc and stroke
        // calls it replaces.
        // REBUILT WHEN IT CHANGES, NOT EVERY FRAME.
        //
        // It used to be rebuilt every frame, on the reasoning that the visible
        // list, the depth order and the occlusion shading are decided per frame
        // upstream. Two of those three are no longer true and the third never
        // was: the GPU sorts with a depth buffer, it computes its own occlusion
        // from a depth prepass, and the instance data - two model-space
        // endpoints, a radius in Angstrom, a colour and two cap flags - has
        // never contained a single view-dependent number. Turning the model
        // does not change one byte of it.
        //
        // Measured on 4UG0: 18 ms of a 26 ms frame, every frame, to arrive at
        // the buffer that was already there.
        const tubeFast = fastMatchTubeSnap(renderer, S);
        const key = tubeFast ? tubeFast.key : tubeKeyOf(renderer, S);
        if (key === tubeTriKey) return false;
        let ck = tubeFast ? tubeFast.ck : '';
        if (key !== _h.tubeSig || _h.tubeOwner !== renderer || !_h.tubeCount) {
            if (!ck) ck = tubeCacheKeyOf(renderer, key);
            if (!restoreTube(key, renderer)) {
                keepTube(_h.tubeSig, ck);
                const PL = (typeof window !== 'undefined') ? window.py2dmolPlugins : null;
                const plug = (!compose && PL && PL.collectModel)
                    ? PL.collectModel(renderer, S.object || null) : null;
                if (plug && plug.tris) { tubeTriKey = key; _h.tubeSig = null; _h.tubeOwner = null; return false; }
                if (!buildTube(renderer, S, plug)) { _h.tubeSig = null; _h.tubeOwner = null; return false; }
            }
            _h.tubeSig = key;
            _h.tubeOwner = renderer;
            if (_h.tubeLive) {
                _h.tubeLive.sig = key;
                _h.tubeLive.cacheKey = ck;
                _h.tubeLive.owner = renderer;
            }
            if (renderer) renderer._lastTubeCacheKey = ck;
        }
        if (!_h.tubeCount) return false;
        if (!tubeFast) {
            if (!ck) ck = tubeCacheKeyOf(renderer, key);
            recordTubeSnap(renderer, S, key, ck);
        }
        let rmT = tubeFast ? tubeFast.resMap : renderer._gpuResMap;
        if (!rmT) rmT = (renderer._gpuResMap = { nBase: renderer.coords ? renderer.coords.length : 0, sidechainMap: renderer.sidechainMap || null });
        else if (!tubeFast) { rmT.nBase = renderer.coords ? renderer.coords.length : 0; rmT.sidechainMap = renderer.sidechainMap || null; }
        setResidueMap(rmT);
        applyResidueOpacity(renderer, rmT.nBase || 1);
        const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
        const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(renderer));
        if (!(targetInfo.mode === 'viewport-overlay' && !targetInfo.visible)) {
            const motionCoarse = isMotionCoarse(renderer, ctx, compose);
            const frT = viewSpanOf(renderer, true);
            setClipPlanes(renderer._viewSpaceClipPlanes ? renderer._viewSpaceClipPlanes(frT.centre, currentRot()) : null);
            _h.layerTargetFbo = layersActive ? layers.beginSceneTarget(_h.activeW, _h.activeH, renderer, compose, clipPlanesMeta) : null;
            if (layersActive) {
                _h._layerZPadLayers = layers; _h._layerZPadRenderer = renderer; _h._layerZPadCentre = frT.centre;
                _drawTubeOptsScratch.layerZPad = _layerZPadFn;
            } else {
                _drawTubeOptsScratch.layerZPad = null;
            }
            _drawTubeOptsScratch.outlineWidthPx = S.outlineWidthPx || 0;
            _drawTubeOptsScratch.hasOcclusion = !!S.renderShadows;
            _drawTubeOptsScratch.displayWidth = displayWidth;
            _drawTubeOptsScratch.motionCoarse = motionCoarse;
            try {
                if (!drawTube(_h.appCv, renderer, _drawTubeOptsScratch)) return false;
                if (layersActive && !(compose && compose.deferPresent)) {
                    const ratioT = displayWidth > 0 ? _h.activeW / displayWidth : 1;
                    layers.compositeAndPresent(renderer, _fillLayerPassInput(
                        _h.layerTargetFbo, _h.activeW, _h.activeH, _h.activeVX, _h.activeVY,
                        displayWidth, displayHeight, currentRot(), (renderer._viewScale || 1) * ratioT, frT.centre,
                        isPersp(), focalLength(), _h.activeZRange, _h.clearAlpha, _h.PAPER,
                        _h.clipNear, _h.clipFar, _h.clipFade, clipPlanesMeta
                    ));
                }
            } finally {
                _h.layerTargetFbo = null;
                _drawTubeOptsScratch.layerZPad = null;
                _h._layerZPadLayers = null; _h._layerZPadRenderer = null; _h._layerZPadCentre = null;
                _layerPassInput.rot = null; _layerPassInput.centre = null; _layerPassInput.zRange = null; _layerPassInput.clipPlanes = null;
            }
        }
        finishRenderTarget(renderer, ctx, compose, targetInfo);
        if (renderer && rendererFailCount.has(renderer)) rendererFailCount.delete(renderer);
        return true;
    } catch (err) {
        if (window.console) window.console.warn('tube GPU path unavailable:', err);
        _DBG.gpuLastError = String((err && err.message) || err);
        const contextLost = !_h.gl || (typeof _h.gl.isContextLost === 'function' && _h.gl.isContextLost());
        if (contextLost) {
            releaseViewportOverlay();
            releaseDirect();
            _h.tubeSig = null;
            clearGL();
            if (_h.appCv && _h.appCv.parentNode) _h.appCv.parentNode.removeChild(_h.appCv);
            _h.appCv = null;
        } else {
            if (renderer) rendererFailCount.set(renderer, (rendererFailCount.get(renderer) || 0) + 1);
            try {
                _h.gl.bindFramebuffer(_h.gl.FRAMEBUFFER, null);
                _h.gl.disable(_h.gl.SCISSOR_TEST);
            } catch (_) {}
            _h.activeClip = false;
            _h.layerTargetFbo = null;
        }
        return false;
    }
}

return {
    ensureOcc,
    evictTubeCache,
    renderTubeApp,
    get tubeTriKey() { return tubeTriKey; }, set tubeTriKey(v) { tubeTriKey = v; },
};
};
}());
