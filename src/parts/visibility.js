// ============================================================================
// src/parts/visibility.js
// -----------------------
// AI Context: VISIBILITY & MASK COMPOSITION (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'visibility',
    proto: {
        setVisibility(patch, skip3DRender = false) {
            if (!patch) return;
            if (patch.positions !== undefined) {
                const a = patch.positions;
                this.visibilityModel.positions = (a instanceof Set) ? new Set(a) : new Set(Array.from(a || []));
            }
            if (patch.chains !== undefined) {
                const c = patch.chains;
                this.visibilityModel.chains = (c instanceof Set) ? new Set(c) : new Set(Array.from(c || []));
            }
            // 🔴 BOTH SPELLINGS, because this is a patch key on a public
            // setter. The field is `heatmapBoxes` now - a box dragged on the
            // contact map was never a PAE box - but `paeBoxes:` is what
            // every caller written before the rename passes, and an unknown
            // key on a patch object is dropped without a word.
            const boxPatch = (patch.heatmapBoxes !== undefined)
                ? patch.heatmapBoxes : patch.paeBoxes;
            if (boxPatch !== undefined) {
                if (boxPatch === 'clear' || boxPatch === null) {
                    this.visibilityModel.heatmapBoxes = [];
                } else if (Array.isArray(boxPatch)) {
                    this.visibilityModel.heatmapBoxes = boxPatch.map(b => ({
                        i_start: Math.max(0, Math.floor(b.i_start ?? 0)),
                        i_end: Math.max(0, Math.floor(b.i_end ?? 0)),
                        j_start: Math.max(0, Math.floor(b.j_start ?? 0)),
                        j_end: Math.max(0, Math.floor(b.j_end ?? 0))
                    }));
                }
            }
            if (patch.visibilityMode !== undefined) {
                this.visibilityModel.visibilityMode = patch.visibilityMode;
            }

            // Normalize default mode: if in default mode with empty positions, populate with all positions
            // This ensures default mode always has positions filled, simplifying all selection logic
            if (this.visibilityModel.visibilityMode === 'default' &&
                (!this.visibilityModel.positions || this.visibilityModel.positions.size === 0)) {
                const n = this.coords ? this.coords.length : 0;
                this.visibilityModel.positions = new Set();
                for (let i = 0; i < n; i++) {
                    this.visibilityModel.positions.add(i);
                }
            }

            // Save selection state to the object it belongs to - or to each
            // of them, when several are merged. See _saveVisibilityToObjects.
            this._saveVisibilityToObjects();

            this._composeAndApplyMask(skip3DRender);
        },

        getVisibility() {
            const m = this.visibilityModel;

            // Normalize default mode: if in default mode with empty positions, populate with all positions
            // This ensures getVisibility() always returns positions populated for default mode
            let positions = new Set(m.positions);
            if (m.visibilityMode === 'default' && positions.size === 0) {
                const n = this.coords ? this.coords.length : 0;
                positions = new Set();
                for (let i = 0; i < n; i++) {
                    positions.add(i);
                }
            }

            return {
                positions: positions,
                chains: new Set(m.chains),
                heatmapBoxes: m.heatmapBoxes.map(b => ({ ...b })),
                visibilityMode: m.visibilityMode
            };
        },

        resetVisibility() {
            this.visibilityModel = {
                positions: new Set(),
                chains: new Set(),
                heatmapBoxes: [],
                visibilityMode: 'default'
            };
            // ...AND THE OBJECTS' OWN RECORDS WITH IT. Every other write to
            // the live mask files itself down per object (see setVisibility);
            // this one did not, so the records still said what had been hidden
            // and the next merge rebuild - one click of an eye - composed the
            // hiding straight back out of them. Reachable only with no object
            // or an empty array today, which is luck rather than design: the
            // invariant is that the live mask and the records never disagree.
            this._saveVisibilityToObjects();
            this._composeAndApplyMask();
        },

        // Reset to default state: show all positions
        showAll() {
            const n = this.coords ? this.coords.length : 0;
            if (n === 0) {
                this.resetVisibility();
                return;
            }

            // Select all positions (one position per entry in frame data)
            const allPositions = new Set();
            for (let i = 0; i < n; i++) {
                allPositions.add(i);
            }

            // Select all chains - by (object, chain), like everything else
            const allChains = new Set();
            for (let i = 0; i < (this.chains ? this.chains.length : 0); i++) {
                allChains.add(this.chainKeyAt(i));
            }

            // Clear PAE boxes when resetting to default (select all)
            this.setVisibility({
                positions: allPositions,
                chains: allChains,
                heatmapBoxes: [],
                visibilityMode: 'default'
            });
        },

        // Clear all selections: show nothing (explicit mode)
        hideAll() {
            this.setVisibility({
                positions: new Set(),
                chains: new Set(),
                heatmapBoxes: [],
                visibilityMode: 'explicit'
            });
        },

        /**
         * WHAT ONE OBJECT SHOWS, in the merged array's numbering.
         *
         * THE ONE RULE, and there used to be two. A visibility record holds
         * three contributors - residues picked in the strip, whole chains, and
         * boxes drawn on the PAE matrix - and they combine by UNION, with the
         * mode deciding what an EMPTY answer means: `default` shows everything
         * (nobody has asked for anything), `explicit` shows nothing (someone
         * asked for nothing).
         *
         * The rebuild path used to have its own version of this that knew
         * about positions and chains and nothing else, and it wrote its answer
         * back through setVisibility with `heatmapBoxes: []` - so every rebuild of
         * the coordinate array (an eye, a side chain, a frame step) silently
         * erased the boxes and dropped the mode back to default. Draw a box on
         * a prediction, switch on a second object, and the whole structure
         * came back: measured, 7 residues visible before and all 144 after.
         *
         * @returns {Set<number>|null} null means "all of this object" - not
         *   the same as an empty set, which means none of it.
         */
        _visibleForObject(name, off, end) {
            const o = this.objectsData && this.objectsData[name];
            const st = o && o.visibilityState;
            const hasPos = !!(st && st.positions && st.positions.size);
            const hasChains = !!(st && st.chains && st.chains.size);
            const boxes = (st && st.heatmapBoxes) || [];
            const explicit = !!(st && st.visibilityMode === 'explicit');
            if (!st || (!hasPos && !hasChains && !boxes.length && !explicit)) return null;

            // 🔴 AND THE SAME ANSWER WITHOUT BUILDING IT, where the record
            // already says it covers everything. `positions` is in the object's
            // own numbering and the span is its length, so a set at least that
            // big names every local index there is - which is "all of this
            // object", which is null. Nothing else may be restricting: a chain
            // set or a heatmap box would cut it down again.
            //
            // This is the common case, not a corner: setVisibility normalises
            // default mode by filling `positions` with every index, so an
            // object nobody has touched arrives here with a full set. Building
            // it out cost 395 ms on a capsid, for null.
            //
            // An OVERLAY does not take this path and must not: `positions` is
            // in frame 0's numbering while the span covers every frame, so the
            // comparison is false and the loop below runs, which is right.
            if (hasPos && !hasChains && !boxes.length
                && (end - off) > 0 && st.positions.size >= (end - off)) {
                return null;
            }

            const out = new Set();
            // ...THE FRAMES OF AN OVERLAY ARE ONE OBJECT. The record is in
            // frame 0's numbering and the array holds every frame end to end,
            // so a residue picked once is picked in all of them.
            const ov = this.overlayState && this.overlayState.enabled
                && this.overlayState.frameIdMap;
            const spans = [];
            if (ov) {
                const map = this.overlayState.frameIdMap;
                let at = 0;
                for (let i = 1; i <= map.length; i++) {
                    if (i === map.length || map[i] !== map[at]) {
                        spans.push([off + at, i - at]);
                        at = i;
                    }
                }
            } else {
                spans.push([off, end - off]);
            }
            const add = (local) => {
                for (const [base, len] of spans) {
                    if (local >= 0 && local < len) out.add(base + local);
                }
            };

            // THE ALGEBRA, and it is not symmetric: RESIDUES AND CHAINS
            // INTERSECT, and the PAE boxes UNION with the result.
            //
            // A chain set is a FILTER over the residues - "of these residues,
            // the ones in these chains", and with no residues named, all of
            // those chains - while a box drawn on the matrix ADDS its rows and
            // columns to whatever is already showing. Making chains a
            // contributor instead of a filter shows the whole structure the
            // moment anything writes a chain set, which is most of the time.
            if (hasPos || hasChains) {
                const first = spans[0];
                for (let local = 0; local < first[1]; local++) {
                    // CHAIN IDENTITY IS (OBJECT, CHAIN) - chainKeyAt - even
                    // though the record belongs to one object, because that is
                    // the vocabulary everything that WRITES the set uses (the
                    // panel, the strip). Compared as bare ids, hiding chain A
                    // of one object hid chain A of the other.
                    if (hasChains && !st.chains.has(this.chainKeyAt(first[0] + local))) continue;
                    if (hasPos && !st.positions.has(local)) continue;
                    add(local);
                }
            }
            // 🔴 A SET THAT COVERS THE WHOLE OBJECT IS "ALL OF THIS OBJECT",
            // WHICH IS WHAT NULL MEANS. Saying it as a set rather than as null
            // is the same answer at ten times the price, and the caller then
            // discovers it covers everything and produces a null mask anyway.
            //
            // It is reached constantly, not rarely: setVisibility normalises
            // default mode by populating `positions` with EVERY index - "this
            // ensures default mode always has positions filled, simplifying all
            // selection logic" - so hasPos is true for an object nobody has
            // touched, and this builds one entry per position to say so.
            //
            // Measured inside _composeAndApplyMask on a 2,081,520-position
            // capsid, which ends with visiblePositions === null either way:
            //
            //     this loop            395 ms -> 0
            //     copying it into vis  204 ms -> 0
            //
            // The span is finite here - the caller passes the next object's
            // offset, or the base count for the last - so this is a count, not
            // a guess.
            const span = end - off;
            if (out.size >= span && span > 0) return null;
            if (out.size) return out;
            // nothing asked for: everything, or nothing, per the mode
            return explicit ? out : null;
        },

        /**
         * THE LIVE MASK, COMPOSED FROM THE OBJECTS' OWN RECORDS.
         *
         * One composer for every path that needs one: a selection made in the
         * strip, a box drawn on the PAE matrix, an eye switched in Multi, a
         * side chain appended, a frame step. The records are the truth and the
         * mask is derived; the mask means nothing except against the array it
         * was built for, which is why rebuilding it is the answer rather than
         * translating the old one.
         */
        _composeAndApplyMask(skip3DRender = false) {
            const n = this.coords ? this.coords.length : 0;
            if (n === 0) {
                this.visiblePositions = null;
                if (!skip3DRender) {
                    this.render('_composeAndApplyMask: empty coords');
                }
                return;
            }
            const ms = this.multiState;
            const merged = !!(ms && ms.enabled && ms.sourceNames);
            const names = merged ? ms.sourceNames
                : (this.currentObjectName ? [this.currentObjectName] : []);
            const offsets = merged ? ms.sourceOffsets : [0];
            const base = this._baseCount();

            // 🔴 ASK WHETHER ANYTHING IS HIDDEN BEFORE BUILDING A SET THAT SAYS
            // NOTHING IS. _visibleForObject returns null for an object with no
            // restriction at all, and where every object answers null the mask
            // below is null too - "everything" - so the Set that was built to
            // reach that answer was filled with every position and thrown away.
            // On a capsid that is 2,081,520 additions to a hash set, and the
            // set itself, for a value of null: 353 ms in _composeAndApplyMask
            // and 237 ms in Set.add on the load profile.
            //
            // One pass over the OBJECTS first - there are a handful of them -
            // and the common case never allocates.
            const owns = [];
            let everything = true;
            for (let s = 0; s < names.length; s++) {
                const off = offsets[s];
                const end = (s + 1 < offsets.length) ? offsets[s + 1] : base;
                const own = this._visibleForObject(names[s], off, end);
                owns.push(own);
                if (own !== null) everything = false;
            }
            const vis = new Set();
            if (!everything) {
                for (let s = 0; s < names.length; s++) {
                    const off = offsets[s];
                    const end = (s + 1 < offsets.length) ? offsets[s + 1] : base;
                    const own = owns[s];
                    if (own === null) {
                        for (let i = off; i < end; i++) vis.add(i);
                        continue;
                    }
                    for (const i of own) vis.add(i);
                }
            }
            // ...AND THE SIDE-CHAIN ATOMS, which are positions too and are in
            // nobody's record: they are not residues of any object. Left out,
            // every side chain in the picture went out the moment the array
            // was rebuilt - including on objects nobody had touched.
            // ...and only where there IS a mask: with nothing hidden the mask
            // is null, which already includes every side-chain atom.
            if (!everything) this.withSidechainAtoms(vis, true);

            const oldVisiblePositions = this.visiblePositions;
            // NULL IS "EVERYTHING", and it is worth reaching: every drawing
            // path tests the mask per position, so a mask naming every
            // position is a hash lookup per position for an answer that is
            // always yes.
            this.visiblePositions = (everything || vis.size >= n) ? null : vis;

            // Clear shadow cache when visibility changes: which segments are
            // drawn decides which cast.
            // ...and NOT-A-MASK is null OR undefined: a renderer that has
            // never composed one has neither, and `=== null` alone read the
            // size of undefined.
            const visibilityChanged = (
                oldVisiblePositions !== this.visiblePositions
                && (!oldVisiblePositions || !this.visiblePositions
                    || oldVisiblePositions.size !== this.visiblePositions.size)
            );
            if (visibilityChanged && !skip3DRender) {
                this._invalidateShadowCache();
                this.lastShadowRotationMatrix = null;
            }
            if (!skip3DRender) this.render('_composeAndApplyMask');

            // Always dispatch: the sequence strip and the PAE panel draw their
            // own version of the selection and have no other way to hear.
            if (typeof document !== 'undefined') {
                try {
                    document.dispatchEvent(new CustomEvent('py2dmol-visibility-change', {
                        detail: {
                            hasSelection: this.visiblePositions !== null
                                && this.visiblePositions.size > 0,
                            visibilityModel: {
                                positions: Array.from(this.visibilityModel.positions),
                                chains: Array.from(this.visibilityModel.chains),
                                heatmapBoxes: this.visibilityModel.heatmapBoxes.map((b) => ({ ...b })),
                                visibilityMode: this.visibilityModel.visibilityMode
                            }
                        }
                    }));
                } catch (e) {
                    console.warn('Failed to dispatch selection change event:', e);
                }
            }
        },
    },
});
}());
