// ============================================================================
// src/parts/halo.js
// -----------------
// AI Context: SELECTION HALO & OVERLAYS (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'halo',
    proto: {
        /**
         * Paint the selection as a translucent band over the finished drawing.
         *
         * NOT depth-sorted, and deliberately so: this is a UI indicator, not
         * part of the molecule, and its whole job is to say WHERE the selection
         * is - including when it is behind something. Inked into the geometry
         * (the old way) a selection on the far side was occluded by everything
         * in front of it, which is the case you most need it for.
         *
         * Drawn INSIDE the render rather than on the sequence viewer's DOM
         * overlay, because that overlay is a separate canvas: it is skipped
         * during drags, has to be kept in size-sync with the main one, and is
         * not part of a saved image. Compositing here costs one pass and gives
         * the live view, gestures and exports the same answer.
         *
         * The band follows the DRAWN positions (screenX/screenY are written at
         * the flattened, projected coordinates), so it sits on the ribbon you
         * can see rather than on the raw trace.
         */
        /**
         * Keep the finished molecule frame, overlays not yet painted, so that a
         * change to what is MARKED does not have to redraw what is DRAWN.
         *
         * Not during a gesture: mid-drag the picture is superseded a frame
         * later, and the copy would be paid for on every frame of a rotation
         * for a hover that cannot happen while the pointer is holding the
         * canvas. The gesture just leaves no snapshot, and the first hover
         * afterwards pays one ordinary render to make one.
         */
        _snapshotCleanFrame(ctx) {
            this._previewLive = false;
            if (this._exportPxScale) return;
            const c = this.canvas;
            if (!c || !c.width || !c.height || c.__py2dmolVoCanvas) return;
            if (!ctx || ctx.canvas !== c) return;              // an export target
            if (this.isDragging || this.isZooming || this.isOrientAnimating || this.isSpinning) return;
            if (!this._wantPreviewSnapshot && ((this.autoRotate && !this._uiPaused)
                || Math.abs(this.spinVelocityX || 0) > 1e-4
                || Math.abs(this.spinVelocityY || 0) > 1e-4)) return;
            if (typeof document === 'undefined' || !document.createElement) return;
            if (!this._previewCanvas) this._previewCanvas = document.createElement('canvas');
            const snap = this._previewCanvas;
            if (snap.width !== c.width || snap.height !== c.height) {
                snap.width = c.width;
                snap.height = c.height;
            }
            const sctx = snap.getContext('2d');
            if (!sctx) return;
            sctx.setTransform(1, 0, 0, 1, 0, 0);
            sctx.clearRect(0, 0, snap.width, snap.height);
            sctx.drawImage(c, 0, 0);
            this._previewLive = true;
        },

        /**
         * WHAT IS HOVERED, from whoever knows - the sequence strip, today.
         * `atoms` are position indices to mark, `info` is {lines: [...]} for the
         * corner tooltip, or null for neither. Repaints the overlays over the
         * clean frame; falls back to an ordinary render when there is no
         * snapshot to blit.
         */
        setHover(atoms, info) {
            const next = (atoms && atoms.size) ? atoms : null;
            const had = !!(this.highlightedAtoms && this.highlightedAtoms.size)
                || !!this.hoverInfo;
            this.highlightedAtoms = next;
            // the singular field is the older API for the same thing; a set
            // arriving here supersedes it, or the two disagree on screen
            this.highlightedAtom = null;
            this.hoverInfo = (info && info.text) ? info : null;
            if (!next && !this.hoverInfo && !had) return;      // nothing to undraw
            this._repaintOverlays();
        },

        /** Blit the clean frame back and put the overlays on it. */
        _repaintOverlays() {
            const ctx = this.ctx || (this.canvas && this.canvas.getContext('2d'));
            if (!ctx || !this._previewLive || !this._previewCanvas) {
                this.render('overlay repaint');
                return;
            }
            if (ctx === this.ctx) this._overlay2dDirty = true;
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            ctx.drawImage(this._previewCanvas, 0, 0);
            ctx.restore();
            this._paintOverlays(ctx, this._exportPxScale || 1);
        },

        /**
         * EVERYTHING THAT SITS ON TOP OF THE MOLECULE, in one pass at the end
         * of the frame: the selection band, then the hover marks and their
         * tooltip.
         *
         * This used to be two canvases. The hover half lived on a second canvas
         * the sequence viewer owned and painted on its own schedule, which is
         * how it went out of step with the picture underneath: that paint
         * resized its canvas and read getBoundingClientRect twice - a forced
         * synchronous layout per frame - so the frame skipped it during a drag,
         * a zoom and the orient fly-to, and skipped it BEFORE the clear. The
         * marks stayed where they were while the structure turned under them,
         * and a settle timer put them right afterwards. Painted here they are
         * the same frame, from the same projection, and cannot disagree.
         */
        _paintOverlays(ctx, pxScale = 1, fromRender = false) {
            const hasPreview = !!this._selectionPreview;
            const hasSel = !!(this.residueSelection && this.residueSelection.size);
            const hasHov = !this._exportPxScale && !!(
                (this.highlightedAtoms && this.highlightedAtoms.size)
                || (this.highlightedAtom !== null && this.highlightedAtom !== undefined)
            );
            const hasHoverText = !this._exportPxScale && !!(this.hoverInfo && this.hoverInfo.text);
            let hasLabels = false;
            if (this._labelLayers && this._labelLayers.size > 0) {
                for (const l of this._labelLayers.values()) {
                    if (l && l.visible && l.items && l.items.length > 0) { hasLabels = true; break; }
                }
            }
            if (!hasPreview && !hasSel && !hasHov && !hasHoverText && !hasLabels) {
                if (fromRender && !this._voBound) this._snapshotCleanFrame(ctx);
                return;
            }
            const sel = this._selectionPreview
                || (this.selectionInk ? this.selectionInk() : this.residueSelection);
            const hov = this._exportPxScale ? null : this.hoverSet();
            if ((!sel || !sel.size) && (!hov || !hov.size) && !hasHoverText && !hasLabels) {
                if (fromRender && !this._voBound) this._snapshotCleanFrame(ctx);
                return;
            }
            if (fromRender) this._snapshotCleanFrame(ctx);
            let band = sel;
            if (hov && hov.size) {
                band = new Set(hov);
                if (sel) for (const i of sel) band.add(i);
            }
            if (band && band.size) this._paintSelectionHalo(ctx, pxScale, band);
            if (!this._exportPxScale) this._paintHoverReadout(ctx, pxScale);
            if (hasLabels && !ctx.getSerializedSvg && typeof this._paintLabels === 'function') {
                this._paintLabels(ctx, pxScale);
            }
        },

        /** The hovered positions, from either field, or null. */
        hoverSet() {
            if (this.highlightedAtoms && this.highlightedAtoms.size) {
                return this.highlightedAtoms;
            }
            if (this.highlightedAtom !== null && this.highlightedAtom !== undefined) {
                return new Set([this.highlightedAtom]);
            }
            return null;
        },

        /**
         * WHAT IS UNDER THE POINTER, named: "A GLY 39", bottom left, one line.
         *
         * No box behind it. A panel with a label per line was more furniture
         * than the three words need, and it sat in the bottom RIGHT, which is
         * where the structure usually is once it has been oriented on
         * something. The colour follows the paper instead of a background
         * plate: dark text on white, light on the 3d preset's black.
         */
        _paintHoverReadout(ctx, pxScale = 1) {
            const text = this.hoverInfo && this.hoverInfo.text;
            if (!text) return;
            if (ctx === this.ctx) this._overlay2dDirty = true;
            const H = this.displayHeight || (this.canvas ? this.canvas.height : 0);
            // NO setTransform HERE. The app has already scaled this context by
            // the device ratio, and everything else on this canvas - the halo,
            // the structure itself - is drawn through it in DISPLAY pixels.
            // Resetting the transform threw that scale away: on a 2x screen the
            // text came out half size and "the bottom" landed in the middle of
            // the canvas, which is exactly how it was reported. There is no
            // pxScale here because this never runs in an export.
            ctx.save();
            ctx.font = '14px monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillStyle = (this.backgroundColor === '#000000')
                ? HOVER_TEXT_DARK_CSS : HOVER_TEXT_LIGHT_CSS;
            ctx.fillText(text, HOVER_TEXT_MARGIN, H - HOVER_TEXT_MARGIN);
            ctx.restore();
        },

        _paintSelectionHalo(ctx, pxScale = 1, set = null) {
            // WHICH MARK, AND THE EARLIEST POSSIBLE EXIT FOR 'none'. Before the
            // projection below, which is a per-frame debt this method settles
            // on the GPU tube path - a reader who has turned the mark off
            // should not pay for one.
            const mark = SELECTION_MARKS.indexOf(this.selectionMark) >= 0
                ? this.selectionMark : 'highlight';
            if (mark === 'none') return;
            // A RING NEEDS SOMEWHERE OF ITS OWN TO PUNCH, and two callers
            // cannot give it one: an SVG export, where `destination-out` means
            // nothing and compositing a raster layer would put a BITMAP in the
            // file, and a context with no document behind it (the node
            // harnesses hand in a recording mock, where createElement answers
            // and getContext does not). Both fall back to the highlight,
            // which is the mark this had always been.
            const wantRing = mark === 'outline' && !ctx.getSerializedSvg;
            // a live drag preview wins: it is what the user is pointing at
            const sel = set || this._selectionPreview
                || (this.selectionInk ? this.selectionInk() : this.residueSelection);
            if (!sel || !sel.size) return;
            if (ctx === this.ctx) this._overlay2dDirty = true;
            // WHAT WILL BE MARKED, WORKED OUT BEFORE ANYTHING IS PROJECTED.
            // It used to be computed after, which was fine while the projection
            // was all-or-nothing; _projectMarks needs to be told what to
            // project, so the marks have to exist first. Nothing here reads a
            // screen position - it is the selection plus the side chains those
            // residues own.
            const scOwned0 = this.sidechainMap;
            let marks = sel;
            if (scOwned0 && scOwned0.size) {
                let extra = null;
                for (const [idx0, e] of scOwned0) {
                    if (!e || !sel.has(e.owner) || sel.has(idx0)) continue;
                    if (!extra) extra = new Set(sel);
                    extra.add(idx0);
                }
                if (extra) marks = extra;
            }

            // Only now, and only because there IS a selection to place. On the
            // GPU tube path the frame did not project anything; this is where
            // that debt is settled, and it is settled once per frame at most.
            //
            // 🔴 AND ONLY FOR WHAT IS MARKED, WHERE THAT IS THE SMALLER JOB.
            // The full projection is O(positions) and runs every frame a
            // selection is on screen: 70.87 ms a frame against 0.13 with
            // nothing selected, on a capsid. _projectMarks does the same
            // arithmetic for the marks alone and leaves the pending frame
            // standing, so a later CLICK still gets the whole structure
            // projected. See the note there.
            //
            // The threshold is not a tuning knob so much as "is there anything
            // to save": below it the full projection is already cheap, and
            // taking the partial path would leave a debt for the next pick to
            // settle for no gain.
            // `_haloFullProjection` forces the old path, which is what
            // tests/halo_partial.py compares against - a halo that lands one
            // pixel off is a wrong picture, not a slow one.
            // 🔴 BOTH SWITCHES EXIST FOR tests/halo_partial.py, and the second
            // one is not optional: the threshold keeps SMALL structures on the
            // full path, which is right - the projection is already cheap there
            // - and it means a gate that only compared the two paths where the
            // threshold allows would compare the full path with itself on every
            // structure small enough to test quickly. `_haloMarksProjection`
            // forces the partial path so the arithmetic is checked everywhere,
            // and the file asserts the path was actually taken.
            const npAll = this.coords ? this.coords.length : 0;
            const wantPartial = this._haloMarksProjection === true
                || (this._haloFullProjection !== true && marks.size * 8 < npAll);
            if (!(wantPartial && this._projectMarks(marks))) {
                this._ensurePickProjection();
            }
            const fid = this.screenFrameId;
            const sx = this.screenX; const sy = this.screenY;
            const sr = this.screenRadius; const sv = this.screenValid;
            if (!sx || !sv) return;
            // A SELECTED RESIDUE INCLUDES ITS SIDE CHAIN, wherever one is drawn.
            // Picking a residue selects the residue - one position - and its
            // atoms are appended positions of their own, so the band stopped at
            // the backbone and the side chain the user was looking at was the
            // one part of it left unmarked. Marked here rather than added to
            // the SELECTION, which stays what was picked: Copy, Delete and the
            // panel all read that, and they mean the residue.
            const drawn = (i) => i >= 0 && i < sv.length && sv[i] === fid && marks.has(i);
            const idx = Array.from(marks).filter(drawn);
            if (!idx.length) return;
            idx.sort((a, b) => a - b);
            const chains = this.chains;
            const sc = this.sidechainMap;

            // THE BAND FOLLOWS WHAT IS ACTUALLY CONNECTED.
            //
            // A backbone is a linear chain, so consecutive residues of the same
            // chain join up. AN ATOM IS NOT: a side chain is a tree - a leucine
            // branches at CG - and a ligand is whatever the chemistry says,
            // with its atoms sitting in the array in the order the file listed
            // them. Index order says nothing about which of those are bonded.
            // Joining them by index draws a bond from CD1 to CD2 that does not
            // exist, runs a band from the last atom of one side chain to the
            // first of the next straight through empty space, and - reported
            // on 3PTB - joins a calcium ion to the first carbon of a
            // benzamidine that is 20 A away, because they are neighbours in the
            // array. So every atom position is joined along its BONDS instead,
            // the same connectivity the sticks themselves are drawn from.
            //
            // Type 'L' is the test rather than the side-chain map: an appended
            // side-chain atom and a ligand atom of the file's own are both
            // atoms, and only one of the two is in that map.
            const edges = [];
            const touched = new Set();
            const addEdge = (a, b) => {
                edges.push(a, b);
                touched.add(a); touched.add(b);
            };
            const types = this.positionTypes || [];
            const isAtom = (i) => types[i] === 'L' || !!(sc && sc.has(i));
            for (let k = 1; k < idx.length; k++) {
                const a = idx[k - 1]; const b = idx[k];
                if (b !== a + 1) continue;                     // a gap
                if (isAtom(a) || isAtom(b)) continue;          // bonds decide these
                // ...and never across the join between two objects, which
                // consecutive indices with the same chain id would otherwise
                // be: see chainKeyAt.
                if (chains && this.chainKeyAt(a) !== this.chainKeyAt(b)) continue;
                addEdge(a, b);
            }
            // 🔴 FROM THE SEGMENTS, WHICH IS WHAT THE STICKS ARE DRAWN FROM.
            //
            // This used to read `this.bonds` - the bond list a FILE carried -
            // and the comment above already claimed it was using the sticks'
            // own connectivity. On the website the two agree, because
            // src/io/parse.js derives ligand bonds and hands them over. On the
            // NOTEBOOK path they do not: viewer.py only ever passes bonds a
            // caller supplied by hand, so `this.bonds` is null for an ordinary
            // ligand - and the renderer falls back to distance for the STICKS
            // ("No bonds - will use distance calculation" in setCoords) while
            // the mark had no fallback at all. Every atom came out as an
            // isolated position, and an isolated position is drawn as a
            // zero-length segment with a round cap: a ring around each atom
            // instead of a band along the bonds. Reported from a notebook,
            // where 3PTB's benzamidine has ten bonds in the segment list and
            // none in `this.bonds`.
            //
            // The segment list is the one answer both are built from, so there
            // is nothing to keep in step.
            // ...AND ONLY WHEN SOMETHING SELECTED IS AN ATOM. Every edge this
            // finds has an atom at one end - that is the test inside the loop -
            // so a selection of ordinary residues cannot produce one, and
            // walking the segment list to discover that is pure cost: it is one
            // entry per drawn bond, 13,689 on a ribosome, EVERY FRAME while
            // anything is selected. Measured on 4UG0 with 20 residues selected:
            // 0.46 ms a frame against 0.02. The scan for an atom is over the
            // SELECTION, which is the small set.
            let anyAtom = false;
            for (let k = 0; k < idx.length; k++) {
                if (isAtom(idx[k])) { anyAtom = true; break; }
            }
            const segsAll = anyAtom ? this.segmentIndices : null;
            if (segsAll && segsAll.length) {
                for (const sg of segsAll) {
                    if (!sg || sg.type === 'C') continue;   // contacts, below
                    const a = sg.idx1; const b = sg.idx2;
                    if (a === undefined || b === undefined) continue;
                    if (!drawn(a) || !drawn(b)) continue;
                    if (!isAtom(a) && !isAtom(b)) continue;
                    addEdge(a, b);
                }
            } else if (anyAtom && this.bonds) {
                // ...and the file's own list where there are no segments yet,
                // which is a frame that has not been drawn.
                for (const [a, b] of this.bonds) {
                    if (!drawn(a) || !drawn(b)) continue;
                    if (!isAtom(a) && !isAtom(b)) continue;
                    addEdge(a, b);
                }
            }

            // A SELECTED CONTACT IS MARKED ALONG ITS LINE. Selecting a contact
            // selects the pair it joins, and marking two residues at opposite
            // ends of a structure says nothing about which contact was meant -
            // there may be several between the same chains. The band runs along
            // the contact itself, from the same edge list, so it composites in
            // one stroke with the rest and cannot double-darken where it meets
            // a marked residue.
            const segsC = this.segmentIndices;
            if (segsC) {
                for (let i = 0; i < segsC.length; i++) {
                    const sg = segsC[i];
                    if (!sg || sg.type !== 'C') continue;
                    const a = sg.contactIdx1; const b = sg.contactIdx2;
                    if (a === undefined || b === undefined) continue;
                    if (!sel.has(a) || !sel.has(b)) continue;
                    if (!drawn(a) || !drawn(b)) continue;
                    addEdge(a, b);
                }
            }

            ctx.save();
            const onDark = this.backgroundColor === '#000000';
            ctx.strokeStyle = wantRing
                ? (onDark ? SELECTION_OUTLINE_DARK : SELECTION_OUTLINE_LIGHT)
                : SELECTION_HALO_CSS;
            if (wantRing) ctx.globalAlpha = SELECTION_OUTLINE_ALPHA;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            // ONE path, stroked ONCE. A translucent colour composites per draw
            // call, so anything drawn twice comes out darker where it overlaps:
            // a selected stretch would be banded light and dark residue by
            // residue, and every branch point would show as a blot. A single
            // stroked path composites the whole union in one go and comes out
            // flat. That is also why an isolated atom is a ZERO-LENGTH segment
            // rather than a filled arc - with a round cap it draws the same
            // circle, but inside the same path and the same single stroke.
            // EACH PART GETS THE BAND ITS OWN THICKNESS ASKS FOR. One width for
            // the whole selection is the max over it, so a side chain - a stick
            // a third the backbone's width - was marked with the backbone's
            // band and disappeared inside it. The width is a function of the
            // radius, so the edges are bucketed by the width they want and each
            // bucket is stroked once.
            // THE PICKING RADIUS IS NOT THE DRAWN ONE, anywhere. screenRadius is
            // a residue-sized CLICK TARGET - the same 5.29 px for a CA as the
            // 5.33 for the CD1 hanging off it - and banding at face value made
            // the mark heavier than the thing it marks. The side chains were
            // the loud case, because their sticks really are half the width;
            // the backbone was over-banded by the same rule and looked normal
            // only because it had always looked like that.
            //
            // So one fraction, everywhere: the band is measured off half the
            // picking radius, which puts it around the ribbon rather than over
            // it and takes the default view from 24.9 px to 12.5.
            // ONE QUESTION, ASKED ONCE: how big is this position drawn. The
            // projection answers it (screenDrawRadius) - exactly for a lone
            // atom, and by the old half-the-click-target estimate for a ribbon,
            // which is what this fraction always meant. Asking it here instead
            // needs a branch per kind of thing, and a metal was the first kind
            // the estimate was wrong about rather than the only one.
            const sdr = this.screenDrawRadius;
            const radiusAt = (i) => (sdr && sdr[i])
                || ((sr[i] || 2) * SELECTION_HALO_RADIUS_FRAC);
            // ...AND WHAT AN ORDINARY RESIDUE MEASURES AT THIS VIEW, which is
            // what sets how far the mark sticks out. The two are the same
            // number for a residue and differ for anything drawn at a size of
            // its own: a zinc's ball is 6.89 px where the residue radius is
            // 1.86, so a margin taken from the ball's own radius made the ring
            // around a metal three and a half times the ring around the chain
            // next to it - the same 1.3, meaning something different because
            // the radius under it meant something different.
            const refAt = (i) => (sr[i] || 2) * SELECTION_HALO_RADIUS_FRAC;
            const bandFor = (r, ref) => selectionBandFor(r, pxScale, ref,
                wantRing ? SELECTION_OUTLINE_GAIN : SELECTION_HALO_GAIN);
            // ...QUANTISED, so a hundred residues do not become a hundred
            // strokes: half a pixel is finer than the eye reads on a band.
            const bucketOf = (r, ref) => Math.round(bandFor(r, ref) * 2) / 2;
            const groups = new Map();
            const addTo = (key, fn) => {
                let g = groups.get(key);
                if (!g) { g = []; groups.set(key, g); }
                g.push(fn);
            };
            // an edge takes the THINNER of its two ends: the band has to sit
            // inside the thicker one rather than swallow the thinner
            // 🔴 ALONG THE RIBBON, NOT ACROSS IT. A straight line between two
            // residues chords the drawn curve, and on a helix - which is a
            // ribbon spiralling THROUGH those residues - the chord falls 17 to
            // 22 px from the curve at a working zoom, against a band 9 px
            // wide. The mark zig-zagged over the thing it was marking.
            //
            // cartoon/geom.js records where it actually ran (`_traceProbe`,
            // about five points per residue) and the renderer keeps it in the
            // pre-rotation space, so this is the DRAWING's own curve rather
            // than a second smoothing to keep in step with it. Absent - the
            // tube, a structure over the size cap, a frame the cartoon has not
            // drawn - it is the straight line it always was, which is what the
            // tube draws anyway.
            // ...AND ONLY WHILE A CARTOON IS WHAT DREW IT. The trace outlives
            // a build on purpose, so after switching to the tube it is still
            // there, describing a ribbon that is no longer on the screen - and
            // a tube IS the straight lines between its residues.
            const trace = (this.style === 'cartoon') ? this._ribbonTrace : null;
            // THE PROJECTION, BUILT HERE RATHER THAN BORROWED. There are two
            // routines that fill screenX/screenY - the deferred one for the
            // GPU tube and the drawing pass everything else goes through - and
            // on a cached GPU cartoon frame NEITHER runs: the positions are
            // last frame's, still stamped valid because nothing moved. So a
            // parameter block left behind by one of them is a thing that is
            // usually there, which is the worst kind of dependency. Every term
            // is on the viewer state anyway.
            const pv = (this._viewScale && this.canvas) ? {
                cx: (this.canvas.clientWidth || this.canvas.width) / 2,
                cy: (this.canvas.clientHeight || this.canvas.height) / 2,
                scale: this._viewScale,
                persp: isPerspective(this.viewerState),
                fl: this.viewerState.focalLength,
                rot: this.viewerState.rotation,
                centre: this._computeViewCentre(
                    this.objectsData[this.currentObjectName]),
            } : null;
            const traceBetween = (a, b) => {
                if (!trace || !pv) return null;
                const lo = a < b ? a : b;
                return (b === lo + 1 || a === lo + 1) ? trace[lo] : null;
            };
            let lastX = 0; let lastY = 0;      // the path log's own scratch
            const strokeTrace = (c, flat, forward, log) => {
                const m = pv.rot;
                const ce = pv.centre || { x: 0, y: 0, z: 0 };
                const n = flat.length / 3;
                for (let k = 0; k < n; k++) {
                    const j = (forward ? k : n - 1 - k) * 3;
                    const dx = flat[j] - ce.x;
                    const dy = flat[j + 1] - ce.y;
                    const dz = flat[j + 2] - ce.z;
                    const rx = m[0][0] * dx + m[0][1] * dy + m[0][2] * dz;
                    const ry = m[1][0] * dx + m[1][1] * dy + m[1][2] * dz;
                    const rz = m[2][0] * dx + m[2][1] * dy + m[2][2] * dz;
                    let pe = 1;
                    if (pv.persp) {
                        const dzz = pv.fl - rz;
                        if (dzz <= 0.1) return false;      // behind the eye
                        pe = pv.fl / dzz;
                    }
                    const px = pv.cx + rx * pv.scale * pe;
                    const py = pv.cy - ry * pv.scale * pe;
                    if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
                    if (log) {
                        if (k > 0) log.drawn += Math.hypot(px - lastX, py - lastY);
                        lastX = px; lastY = py; log.pts++;
                    }
                }
                return true;
            };
            // WHAT THE MARK ACTUALLY STROKED, for a probe that has to tell a
            // curve from a chord without reading pixels. Off unless asked.
            const pathLog = (typeof window !== 'undefined' && (window.__py2dmolDebug || (window.__py2dmolDebug = {})).haloPath)
                ? ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).haloPath = { chord: 0, drawn: 0, pts: 0, curved: 0 })
                : null;
            for (let k = 0; k + 1 < edges.length; k += 2) {
                const a = edges[k]; const b = edges[k + 1];
                const r = Math.min(radiusAt(a), radiusAt(b));
                const flat = traceBetween(a, b);
                if (pathLog) {
                    pathLog.chord += Math.hypot(sx[b] - sx[a], sy[b] - sy[a]);
                    if (flat) pathLog.curved++;
                }
                addTo(bucketOf(r, Math.min(refAt(a), refAt(b))), (c) => {
                    // ...and the straight line is the fallback INSIDE the
                    // closure, because whether a sample projects at all is a
                    // per-frame question: a point behind the eye has no screen
                    // position, and half a curve is worse than a chord.
                    if (flat && strokeTrace(c, flat, a < b, pathLog)) return;
                    if (pathLog) {
                        pathLog.drawn += Math.hypot(sx[b] - sx[a], sy[b] - sy[a]);
                        pathLog.pts += 2;
                    }
                    c.moveTo(sx[a], sy[a]); c.lineTo(sx[b], sy[b]);
                });
            }
            for (const i of idx) {
                if (touched.has(i)) continue;
                const r = radiusAt(i);
                // a hair of length, so a round cap has something to cap
                addTo(bucketOf(r, refAt(i)), (c) => {
                    c.moveTo(sx[i], sy[i]); c.lineTo(sx[i] + 0.01, sy[i]);
                });
            }
            // ONE COMPOSITE, HOWEVER MANY WIDTHS. A translucent colour darkens
            // wherever two strokes overlap - a backbone band and the side-chain
            // band leaving it would show a blot at every CA - so the widths are
            // drawn OPAQUE into a scratch layer and that layer is composited
            // once. Same flat wash as the single stroke this replaces, without
            // being held to a single width.
            // THE HIGHLIGHT SKIPS THE LAYER when it has a single width - one
            // translucent stroke composites correctly on its own. A RING
            // cannot: the punch below is `destination-out`, and against the
            // finished frame that would erase the DRAWING.
            const one = wantRing ? false : groups.size <= 1;
            let lctx = ctx;
            let layer = null;
            if (!one && typeof document !== 'undefined' && ctx.canvas) {
                layer = this._haloLayer
                    || (this._haloLayer = document.createElement('canvas'));
                if (layer.width !== ctx.canvas.width || layer.height !== ctx.canvas.height) {
                    layer.width = ctx.canvas.width; layer.height = ctx.canvas.height;
                }
                lctx = layer.getContext('2d');
                // ...and with no real 2d context behind it, the highlight it is.
                if (!lctx || typeof lctx.beginPath !== 'function') {
                    lctx = ctx; layer = null;
                } else {
                lctx.setTransform(1, 0, 0, 1, 0, 0);
                lctx.clearRect(0, 0, layer.width, layer.height);
                if (ctx.getTransform) {
                    const m = ctx.getTransform();
                    lctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
                }
                lctx.strokeStyle = wantRing
                    ? (onDark ? SELECTION_OUTLINE_DARK : SELECTION_OUTLINE_LIGHT)
                    : SELECTION_HALO_SOLID_CSS;
                lctx.lineJoin = 'round';
                lctx.lineCap = 'round';
                }
            }
            for (const [width, fns] of groups) {
                lctx.lineWidth = width;
                lctx.beginPath();
                for (const fn of fns) fn(lctx);
                lctx.stroke();
            }
            // ...AND THE MIDDLE COMES BACK OUT, for a ring. Each width group
            // is stroked again, thinner by two ring widths, with the layer as
            // the destination - so what is left of every band is its rim. One
            // group's punch may cut into another's rim where a side chain
            // crosses its backbone, and that is right: the mark is the outline
            // of the UNION, and a rim buried inside the union is not part of
            // it.
            if (layer && wantRing) {
                lctx.save();
                lctx.globalCompositeOperation = 'destination-out';
                for (const [width, fns] of groups) {
                    const inner = width - 2 * SELECTION_OUTLINE_PX * pxScale;
                    if (inner <= 0) continue;      // thinner than its own rim
                    lctx.lineWidth = inner;
                    lctx.beginPath();
                    for (const fn of fns) fn(lctx);
                    lctx.stroke();
                }
                lctx.restore();
            }
            if (layer) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalAlpha = wantRing
                    ? SELECTION_OUTLINE_ALPHA : SELECTION_HALO_ALPHA;
                ctx.drawImage(layer, 0, 0);
            }
            ctx.restore();
        },

        getColorOverride(atomIndex) {
            if (atomIndex < 0 || !this.coords || atomIndex >= this.coords.length) return null;
            const own = this._sidechainColorOf(atomIndex);
            if (own) return own;
            atomIndex = this._colorPositionFor(atomIndex);
            let frameIndex = this.currentFrame >= 0 ? this.currentFrame : 0;
            if (this.overlayState?.enabled && this.overlayState.frameIdMap
                && atomIndex < this.overlayState.frameIdMap.length) {
                frameIndex = this.overlayState.frameIdMap[atomIndex];
            }
            const context = {
                frameIndex,
                posIndex: atomIndex,
                chainId: this.chains[atomIndex] || 'A',
                renderer: this,
            };
            const { resolvedLiteralColor } = resolveColorHierarchy(context, null);
            if (resolvedLiteralColor === null || resolvedLiteralColor === undefined) return null;
            if (typeof resolvedLiteralColor === 'string') {
                if (resolvedLiteralColor.startsWith('#')) return hexToRgb(resolvedLiteralColor);
                const hex = namedColorsMap[resolvedLiteralColor.toLowerCase()];
                return hex ? hexToRgb(hex) : null;
            }
            if (typeof resolvedLiteralColor === 'object'
                && resolvedLiteralColor.r !== undefined) return resolvedLiteralColor;
            return null;
        },
    },
});
}());
