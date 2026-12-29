// ============================================================================
// src/cartoon/geom_palette.js
// ---------------------------
// AI Context: LOOK DEFAULTS, SS PALETTES, OVERRIDE KEYS & SECCOLOR RESOLVER
// Extracted from src/cartoon/geom.js; registers window.py2dmolCartoonPalette.
// ============================================================================
(function () {
'use strict';

function createCartoonPalette(host) {
const {
    DETAIL_DEFAULT_N, FADE_DEFAULT, PENCIL_DEFAULT, PRESET_WIDTH, RICH_HILITE_DEFAULT, RICH_THICK_DEFAULT, RICH_TINT_DEFAULT, SHEET_FLAT_DEFAULT, _DBG, assignSecondary, dropShortStrands, linksOf, ringsOf
} = host;

function thicknessAsked(renderer) {
    // AS ASKED, not as the GPU floored it. paintgl raises cartoonThickness to
    // GPU_RIBBON_THICK while it captures so a ribbon piece is a closed solid,
    // and records what it raised FROM. Two rules read the thickness for a
    // stick - is it the reader's, and how thick is it - and both must ask the
    // same question, so both come through here.
    return (renderer._thickAsAsked !== undefined)
        ? renderer._thickAsAsked : renderer.cartoonThickness;
}

function thicknessIsChosen(renderer) {
    const asked = thicknessAsked(renderer);
    if (asked === undefined || asked === null) return false;
    const look = renderer.style === 'cartoon'
        ? (renderer.stylePreset || 'richardson') : 'tube';
    const d = LOOK_DEFAULTS[look];
    if (!d || typeof d.thickness !== 'number') return true;   // no default to be
    return asked !== d.thickness;
}

const LOOK_DEFAULTS = {
    // Every style-owned control appears here, because a switch of look
    // re-asserts all of them: any key left out kept whatever the previous
    // one's slider was at - a high Outline set in cartoon silently
    // survived into richardson, whose panel hides the slider, leaving no
    // way to see or fix it.
    //
    // WIDTH IS THE SAME IN ALL THREE (PRESET_WIDTH). It is shared rather
    // than style-owned, so switching preset never moves it; _lineWidthUserSet
    // in core/mol.js still lets a real drag survive a switch, but with the
    // three values equal that latch no longer decides what you see.
    richardson: {
        width: PRESET_WIDTH,
        // Lighter ink than the plain ribbon's 2.0. A Richardson drawing is
        // pencil: the outline states the edge, it does not weigh it down.
        outlineWidth: 1.0,
        thickness: RICH_THICK_DEFAULT,
        outlineTint: RICH_TINT_DEFAULT,
        highlight: RICH_HILITE_DEFAULT,
        sheetFlat: SHEET_FLAT_DEFAULT,
        pencil: PENCIL_DEFAULT,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        // Richardson is pencil on paper: the modelling is lighter than a
        // rendered solid, and the inner face of a helix is meant to read
        // pale rather than shadowed.
        shade: 0.7,
        // Richardson shades smoothly: the drawings are pencil on paper,
        // graded rather than posterised, and the grain supplies the texture
        // that flat banding would otherwise have to.
        smooth: true,
    },
    ribbon: {
        width: PRESET_WIDTH,
        outlineWidth: 2.0,
        thickness: 0,
        outlineTint: 0,
        highlight: 1.8,
        sheetFlat: 0,
        pencil: 0,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        shade: 1,
        smooth: false,
    },
    // '3D': shaded solid geometry - a real slab, no ink, smooth shading
    // at full highlight, flattened sheets. A PRESET of the cartoon style
    // (like richardson), reachable from the Preset dropdown or
    // view(preset='3d'); unlike richardson it keeps the standard per-SS
    // geometry profile.
    '3d': {
        width: PRESET_WIDTH,
        outlineWidth: 0,
        // 1.0 A of slab - a half-thickness of 0.5, four times the ribbon's
        // usual RIBBON_TH_A. This preset is solid shaded geometry rather
        // than a drawing, and a thin slab under full highlight reads as a
        // lit sheet of paper rather than as an object.
        //
        // The control is a TOTAL thickness in Angstrom. It used to sit at
        // 0.5 so that the LIGAND sticks, which followed it, came out square;
        // that is no longer a consideration - a ligand keeps its own section
        // and only a preset asking for 0 reaches it - so this value now
        // describes the ribbon alone.
        thickness: 1.0,
        outlineTint: 0,
        // 3.0, as richardson's: the preset is shaded solid geometry with no ink, so the
        // highlight is the only thing that states an edge, and at 2.0 a helix turning away
        // read flat. Measured against 2.0 on a barrel: 12.4% of the inked pixels move, by
        // a mean of 14 levels and a worst of 45 - the lit faces lift, the geometry is
        // untouched. Asked for on protein_fighter, which draws its dark theme with it.
        highlight: 3.0,
        sheetFlat: 1.0,
        pencil: 0,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        shade: 1,
        smooth: true,
    },
};
// INVARIANT: TUBE STARTS FROM THE RIBBON VALUES, but it is a STYLE in its own right - tube and cartoon are the two the Style control offers...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3946-tube-starts-from-the-ribbon
LOOK_DEFAULTS.tube = Object.assign({}, LOOK_DEFAULTS.ribbon, {
    // the heavier outline tube has always had; Ribbon is 2.0, Richardson 1.0
    outlineWidth: 3.0,
});

// INVARIANT: Colour by secondary structure.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3968-colour-by-secondary-structur
const SS_PALETTES = {
    // the canonical PyMOL idiom (color red, ss h / yellow, ss s / green
    // loops); orange nucleic, and a magenta ligand that pops the binding
    // site the way a PyMOL selection does. THE DEFAULT.
    pymol: {
        H: { r: 224, g: 96, b: 96 },
        E: { r: 240, g: 208, b: 96 },
        C: { r: 126, g: 200, b: 126 },
        N: { r: 240, g: 160, b: 90 },
        L: { r: 200, g: 120, b: 200 },
    },
    // RasMol / Jmol "structure" colouring: magenta helices, yellow
    // sheets, near-white coil - carried by the ink outlines here.
    jmol: {
        H: { r: 232, g: 100, b: 170 },
        E: { r: 240, g: 208, b: 96 },
        C: { r: 235, g: 235, b: 230 },
        N: { r: 150, g: 190, b: 235 },
        L: { r: 150, g: 150, b: 150 },
    },
};
const ssPaletteOf = (renderer) =>
    SS_PALETTES[renderer && renderer.ssPalette] || SS_PALETTES.pymol;

// predictBackbone and assignSecondary are exported for tests/sheet_bench.js
// and tests/ss_bench.js: scoring a reimplementation lets the two drift apart
// silently, so the benchmarks call the same functions the renderer calls.
//
// 🔴 makeSec, smoothSec AND extendSec ARE NOT HERE ANY MORE. They were the
// superseded C-alpha-only pipeline, exported for no reason but that the
// benchmarks compare against them - nothing the app can reach called them, and
// they shipped in every bundle anyway. They live in tests/ss_legacy.js now,
// which loads into the same context and puts them back on this object; the app
// neither downloads nor parses them. SS_PARAMS stays because the live path
// reads two of its fields.

// Near-white, not pure white: a pure white edge disappears into the page.
const SHEET_EDGE_RGB = { r: 244, g: 246, b: 240 };
// PER-RESIDUE SECONDARY-STRUCTURE OVERRIDE.
// renderer.objectsData[name].sse maps a position index to 'H', 'E' or 'C' and wins over
// whatever the assignment produced, so a user can force a region to draw as
// helix/strand/loop from the GUI (or from Python) without touching geometry.
// Applied in BOTH places that derive sec - the draw stage and secForColor -
// because those are separately cached, and colouring from a different SS
// string than the geometry is exactly the bug secForColor exists to prevent.
const SS_LETTERS = { H: 1, E: 1, C: 1 };
// Stored PER OBJECT as `sse`, exactly like `color`: both are keyed by
// position index, so both are only meaningful against the object they were
// set on. Python's set_sse and the GUI's SSE control write the same field.
const sseOf = (renderer) => {
    if (!renderer) return null;
    // MERGED INDICES, like everything else the drawing reads. Each object
    // stores the override in its own numbering, so a second object's
    // forced helix would land on the first object's residues.
    const ms = renderer.multiState;
    if (ms && ms.enabled && ms.sourceNames && renderer.sourceOffsetOf) {
        const out = {};
        let any = false;
        for (const nm of ms.sourceNames) {
            const ob = renderer.objectsData && renderer.objectsData[nm];
            const own = (ob && ob.sse) || null;
            if (!own) continue;
            const off = renderer.sourceOffsetOf(nm);
            for (const k of Object.keys(own)) { out[Number(k) + off] = own[k]; any = true; }
        }
        return any ? out : null;
    }
    const o = renderer.objectsData && renderer.currentObjectName
        ? renderer.objectsData[renderer.currentObjectName] : null;
    return (o && o.sse) || null;
};
const sseKey = (renderer) => {
    const ov = sseOf(renderer);
    if (!ov) return '';
    // part of the cache key, so editing the override invalidates both caches
    const ks = Object.keys(ov);
    return '|ss' + ks.length + ':' + ks.join(',') + ':' + ks.map((k) => ov[k]).join('');
};

// Stored PER OBJECT as `pairs`: { [i]: j, [j]: i } mapping paired nucleotide
// position indices for DNA/RNA duplex rungs. Python's set_basepairs and the
// set_basepairs writes this field.
const pairsOf = (renderer) => {
    if (!renderer) return null;
    const ms = renderer.multiState;
    if (ms && ms.enabled && ms.sourceNames && renderer.sourceOffsetOf) {
        const out = {};
        let any = false;
        for (const nm of ms.sourceNames) {
            const ob = renderer.objectsData && renderer.objectsData[nm];
            const own = (ob && ob.pairs) || null;
            if (!own) continue;
            const off = renderer.sourceOffsetOf(nm);
            for (const k of Object.keys(own)) {
                out[Number(k) + off] = Number(own[k]) + off;
                any = true;
            }
        }
        return any ? out : null;
    }
    const o = renderer.objectsData && renderer.currentObjectName
        ? renderer.objectsData[renderer.currentObjectName] : null;
    return (o && o.pairs) || null;
};

const pairsKey = (renderer) => {
    const ov = pairsOf(renderer);
    if (!ov) return '';
    const ks = Object.keys(ov);
    return '|pairs' + ks.length + ':' + ks.join(',') + ':' + ks.map((k) => ov[k]).join(',');
};

// EXPORTED, because the WebGL2 port's rebuild signature needs this exact
// digest. An sse edit changes which residues are helix, strand or loop, so
// it changes the GEOMETRY - and the port cannot reach it through
// _cartoonSecKey: that is only refreshed while the 2D pass runs, which on
// the GPU path happens inside the capture, i.e. AFTER the signature has
// been compared. The mesh would never rebuild, so the capture would never
// run, so the key would never update - a stale picture that stays stale.
//
// Attached here rather than in the export literal above because that
// literal is built before this const exists.

/**
 * WHAT AN SS ASSIGNMENT WAS COMPUTED FOR - the object, the frame, the size,
 * both merges, and any forced letters.
 *
 * ONE BUILDER, because there were two and they disagreed: the draw stage
 * named the merged objects in its key and the colour path did not, so with
 * several objects on screen the colour path could never match the cache
 * the drawing had just filled and recomputed the whole assignment for
 * itself - and its shorter key could describe two different merges of the
 * same total length.
 */
// INVARIANT: THE SAME STATEMENT THE MESH KEYS ASK FOR (core/mol.js:_coordsKey): which objects, which frames, how many positions, and three...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l4155-the-same-statement-the-mesh
const secCacheKey = (renderer, n) => (
    ((renderer._coordsKey ? renderer._coordsKey()
            : `${renderer.currentObjectName}|${renderer.currentFrame}|${n}`
              + `|${!!(renderer.overlayState && renderer.overlayState.enabled)}`
              + `|${(renderer.multiState && renderer.multiState.enabled
                  && renderer.multiState.sourceNames)
                  ? renderer.multiState.sourceNames.join(',') : ''}`))
    + sseKey(renderer)
    + pairsKey(renderer));

const applySse = (sec, renderer) => {
    const ov = sseOf(renderer);
    if (!sec) return sec;
    if (ov) {
        for (const k in ov) {
            const i = +k;
            if (i >= 0 && i < sec.length && SS_LETTERS[ov[k]]) sec[i] = ov[k];
        }
    }
    // ...and an override is held to the same rule our own answer is - see
    // dropShortStrands, which is where that rule and its reasons live.
    return dropShortStrands(sec);
};

const secForColor = (renderer) => {
    const n = renderer.coords ? renderer.coords.length : 0;
    if (!n) return null;
    const key = secCacheKey(renderer, n);
    if (renderer._cartoonSec && renderer._cartoonSecKey === key) {
        return renderer._cartoonSec;
    }
    if (renderer._ssColorSec && renderer._ssColorKey === key) {
        return renderer._ssColorSec;
    }
    // Same call the draw stage makes, so the colours cannot disagree with
    // the geometry: colouring from a different pipeline used to tint the
    // last residue of every helix as coil while the ribbon drew it as helix.
    const secT0 = (typeof window !== 'undefined') ? performance.now() : 0;
    if (typeof window !== 'undefined') {
        _DBG.ssBuilds = (_DBG.ssBuilds || 0) + 1;
    }
    const groupSrcC = renderer.sourceGroups ? renderer.sourceGroups() : null;
    const assigned = assignSecondary(renderer.coords, n, renderer.positionTypes,
        { names: renderer.positionNames,
            rings: ringsOf(renderer.segmentIndices, n),
            groups: (groupSrcC && groupSrcC.length === n) ? groupSrcC : null,
            links: linksOf(renderer.segmentIndices, n) });
    const sec = applySse(assigned.sec, renderer);
    renderer._ssColorSec = sec;
    renderer._ssColorLadders = assigned.ladders;
    renderer._ssColorKey = key;
    if (typeof window !== 'undefined') {
        _DBG.ssMs = (_DBG.ssMs || 0) + (performance.now() - secT0);
    }
    return sec;
};
// 🔴 ATTACHED HERE AND NOT IN THE EXPORT BLOCK ABOVE, which runs before this
// const exists: assigning it there throws "Cannot access 'secCacheKey' before
// initialization" the first time anything renders, which is the same trap the
// sseKey note beside that block describes.
//
// paintgl's rebuild signature is the consumer: the outline's edge set is baked
// per strand face, so the signature has to know which residues are strands THIS
// frame. `renderer._cartoonSec` is the last frame the draw stage ran, and a
// signature reading that notices a letter one frame late - it draws one stale
// picture and rebuilds after. secForColor is keyed on the frame and caches, so
// asking it costs the assignment once rather than twice.

if (typeof window !== 'undefined' && window.py2dmolCartoon) {
    window.py2dmolCartoon.secondaryFor = secForColor;

    /**
     * WHAT COLOUR EACH SEGMENT IS IN ss MODE, resolved WITHOUT drawing.
     *
     * ss colouring is not a palette lookup: the colour is `ssPal[ssCls]` for
     * the interval, and that was computed inside the geometry pass, where the
     * secondary structure and the interval's two residues were already to hand.
     * So the resolved palette only existed after a mesh had been built, and
     * entering or leaving ss mode had to rebuild one - not because the geometry
     * differs (it does not: 1019 mesh faces and 201 ribbon prims in chain,
     * rainbow and ss alike) but because the colours were computed in there.
     *
     * The rule needs three things and none of them are geometry: the SS
     * assignment, which secForColor already caches; the palette; and each
     * segment's two residues, which segmentIndices carries as idx1 and idx2.
     * So it is resolvable here, and the draw pass READS this rather than
     * computing its own - one answer, two callers, and no way for the picture
     * and the texture to disagree about what colour a helix is.
     *
     * 🔴 NULL FOR ANYTHING BUT PLAIN ss. An override is per RESIDUE, so the two
     * ends of an interval can differ, and that difference CUTS the ribbon at
     * its midpoint - real geometry, which no repaint can produce. Those still
     * rebuild, and `hasColorOverrides` stays in the mesh signature for them.
     *
     * 🔴 AND THE CLASS RULE IS THE DRAW PASS'S, COPIED EXACTLY: both ends agree
     * -> that class; otherwise H if either end is H; else coil. A helix wins
     * its transition intervals because the ribbon is still spiralling across
     * them, where a strand stops dead at its arrow tip. Getting this wrong
     * would tint one interval at each element boundary and nothing else, which
     * is the kind of difference that survives a long time.
     */
    const resolveSegmentColors = (renderer, colors) => {
        if (!renderer || !colors) return null;
        const mode = renderer._getEffectiveColorMode
            ? renderer._getEffectiveColorMode() : renderer.colorMode;
        const ssMode = mode === 'ss';
        const getOv = renderer.getColorOverride
            ? renderer.getColorOverride.bind(renderer) : null;
        // 🔴 OVERRIDES TOO, AND THAT IS NOT SCOPE CREEP - IT IS THE FIX.
        // Resolving only ss left the OTHER resolution living on
        // renderer._cartoonPalette, written by the draw pass. Leaving ss
        // without a rebuild then repainted from that field, which still held
        // the ss colours: 7.84% of the frame wrong, worst channel 152. A
        // second, staler source of the same answer is exactly the thing this
        // function exists to remove, so it answers for both and the field is
        // never consulted on the repaint path at all.
        const hasOv = !!(getOv && (() => {
            const names = renderer.drawnObjects ? renderer.drawnObjects()
                : [renderer.currentObjectName];
            for (const nm of names) {
                const c = (renderer.objectsData && renderer.objectsData[nm] || {}).color;
                if (c && c.type === 'advanced' && c.value
                    && (c.value.position || c.value.chain)) return true;
            }
            return false;
        })());
        // 🔴 IT NO LONGER RETURNS NULL FOR A PLAIN MODE, because `colors` is
        // NOT already the answer: it gives each segment its FIRST residue's
        // colour, and the drawing cuts every interval at its midpoint so the
        // far half can take the SECOND residue's. Those halves are what the
        // GPU's slot 2 reads, and this is the function the repaint path calls
        // - so without them a colour change that does not rebuild drew every
        // band half a residue downstream, which is the fault in the draw
        // pass by a second route.
        const segs = renderer.segmentIndices;
        if (!segs || !segs.length) return null;
        // residue -> the segment that STARTS at it, which is the one holding
        // its colour. Built once here rather than searched per segment.
        let nPos = 0;
        for (const seg of segs) {
            if (!seg) continue;
            if (seg.idx1 + 1 > nPos) nPos = seg.idx1 + 1;
            if (seg.idx2 + 1 > nPos) nPos = seg.idx2 + 1;
        }
        const segAt = new Int32Array(nPos).fill(-1);
        // 🔴 BACKBONE SEGMENTS ONLY, AND THE TEST IS bbSeg's OWN. `halves` is
        // shared: core/mol.js puts a MIXED BOND's two element colours there -
        // the carbon end takes the residue's colour and the far end its
        // element's - and the ribbon's colour cut writes into the same map.
        // They never collide because a backbone bond is carbon to carbon, so
        // nothing fills a half for one; write halves for every segment in the
        // list and the ribbon's answer lands on every SIDE-CHAIN bond as
        // well, and the oxygen loses its red and the nitrogen its blue.
        // Reported that way within the hour.
        const isBackbone = (seg) => !!seg
            && (seg.type === 'P' || seg.type === 'D' || seg.type === 'R')
            && seg.contactIdx1 === undefined && seg.idx2 === seg.idx1 + 1;
        for (let k = 0; k < segs.length; k++) {
            if (isBackbone(segs[k]) && segAt[segs[k].idx1] < 0) segAt[segs[k].idx1] = k;
        }
        const sec = ssMode ? secForColor(renderer) : null;
        if (ssMode && !sec) return null;
        const getCol = renderer.getAtomColor
            ? renderer.getAtomColor.bind(renderer) : null;
        const ssPal = ssPaletteOf(renderer);
        const types = renderer.positionTypes;
        const out = colors.slice();
        const halves = colors.halves ? colors.halves.slice() : [];
        out.halves = halves;
        // Multiple segments often share the same atom/residue override lookup; memoize within this pass.
        const ovMemo = hasOv ? new Array(nPos) : null;
        const ovFor = (idx) => {
            if (!hasOv) return null;
            if (idx < 0 || idx >= nPos) return getOv(idx);
            let v = ovMemo[idx];
            if (v === undefined) {
                v = getOv(idx);
                ovMemo[idx] = v;
            }
            return v;
        };
        for (let k = 0; k < segs.length && k < out.length; k++) {
            const seg = segs[k];
            if (!seg) continue;
            const i = seg.idx1;
            const iN = seg.idx2;
            const isProt = !types || (types[i] === 'P' && types[iN] === 'P');
            // the draw pass's own rule, copied: both ends agree -> that class;
            // otherwise H if either end is H; else coil. A helix wins its
            // transition intervals because the ribbon is still spiralling
            // across them, where a strand stops dead at its arrow tip.
            const pal = (ssMode && isProt)
                ? (ssPal[(sec[i] === sec[iN]) ? sec[i]
                    : ((sec[i] === 'H' || sec[iN] === 'H') ? 'H' : 'C')] || ssPal.C)
                : null;
            // INVARIANT: THE POSITION THE RENDERER RESOLVES A SEGMENT FROM, NOT idx1.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-l4381-the-position-the-renderer-re
            const ovAt = (typeof renderer._colorSegmentPosition === 'function')
                ? renderer._colorSegmentPosition(seg) : i;
            const ovI = ovFor(ovAt);
            const ovN = ovFor(iN);
            const base = colors[k];
            // the far end's own colour, the same way the draw pass reads it
            const kFar = (iN >= 0 && iN < segAt.length) ? segAt[iN] : -1;
            const baseFar = (kFar >= 0 ? colors[kFar] : null)
                || (getCol ? getCol(iN) : null) || base;
            const col = ovI || pal || base;
            const colFar = ovN || pal || baseFar;
            if (col) out[k] = col;
            // ...and BOTH halves, always - for a RIBBON segment: the rib
            // face reads slot 1 or 2 of its segment whether or not the two
            // ends differ, so leaving them out is the far half drawing the
            // near residue's colour. Anything else keeps whatever the caller
            // put there, which for a mixed bond is its element split.
            if (col && colFar && isBackbone(seg)) halves[k] = { a: col, b: colFar };
        }
        return out;
    };
    window.py2dmolCartoon.resolveSegmentColors = resolveSegmentColors;
}
// WRITTEN DIRECTLY, AND core/mol.js IS NOT ASSUMED TO BE THERE. The old comment
// here said the register helper was "module scoped ... and not exposed on
// window", which was simply untrue - core/mol.js declares at global scope, so
// its functions are as reachable as getAllValidColorModes is from three other
// files. The real reason is thirteen test harnesses that load this file ALONE,
// against a mock canvas, with no renderer anywhere: calling into core would
// make every one of them throw on load. A subsystem that can be loaded by
// itself cannot reach upward, so it writes the table it shares.
if (!window.py2dmol_customColors) window.py2dmol_customColors = {};
{
    window.py2dmol_customColors.ss = ((i, renderer) => {
        const pal = ssPaletteOf(renderer);
        const types = renderer.positionTypes;
        if (types && types[i] !== 'P') {
            // nucleic backbone (and, through it, the base plates) gets
            // its own colour; everything else non-protein is ligand
            return (types[i] === 'D' || types[i] === 'R') ? pal.N : pal.L;
        }
        const sec = secForColor(renderer);
        if (!sec) return pal.C;
        return pal[sec[i]] || pal.C;
    });
}

return {
    thicknessAsked, thicknessIsChosen, LOOK_DEFAULTS, SS_PALETTES, ssPaletteOf,
    SHEET_EDGE_RGB, SS_LETTERS, sseOf, sseKey, pairsOf, pairsKey,
    secCacheKey, applySse, secForColor,
};
}

window.py2dmolCartoonPalette = { createCartoonPalette };
})();
