// ============================================================================
// src/parts/residue_sets.js
// -------------------------
// AI Context: RESIDUE SETS, PREVIEW & CONTACT RESOLUTION (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'residue_sets',
    proto: {
        residuesWithin(seed, cutoff, opts) {
            const scOnly = !!(opts && opts.sidechainsOnly);
            const out = new Set(seed || []);
            const co = this.coords;
            const n = co ? co.length : 0;
            const cut = Number(cutoff);
            if (!n || !out.size || !isFinite(cut) || cut <= 0) return out;
            const xyz = (i) => {
                const c = co[i];
                if (!c) return null;
                return Array.isArray(c) ? c : [c.x, c.y, c.z];
            };
            // ---- pass 1: trace points, on a grid ----------------------------
            const REACH = SIDECHAIN_REACH_A;
            const coarse = cut + 2 * REACH;
            const cell = Math.max(coarse, 1e-3);
            const key = (x, y, z) => x + ',' + y + ',' + z;
            const cellOf = (p) => [Math.floor(p[0] / cell), Math.floor(p[1] / cell),
                Math.floor(p[2] / cell)];
            // KEPT BETWEEN CALLS. Binning every position is the whole cost on a
            // large assembly - 313,236 of them on 3J3Q, 40 ms of a 48 ms search
            // - and growing a shell means asking again and again against the
            // same coordinates. Keyed by the array's identity and the cell
            // size: viewer-mol only ever ASSIGNS coords, so an unchanged
            // pointer is an unchanged structure.
            let g = this._nearGrid;
            if (!g || g.src !== co || g.cell !== cell || g.n !== n) {
                const bins0 = new Map();
                for (let i = 0; i < n; i++) {
                    const p = xyz(i);
                    if (!p) continue;
                    const c = cellOf(p);
                    const k = key(c[0], c[1], c[2]);
                    let arr = bins0.get(k);
                    if (!arr) { arr = []; bins0.set(k, arr); }
                    arr.push(i);
                }
                g = { src: co, cell, n, bins: bins0 };
                this._nearGrid = g;
            }
            const bins = g.bins;
            const near = new Set();
            const coarse2 = coarse * coarse;
            for (const i of out) {
                const p = xyz(i);
                if (!p) continue;
                const c = cellOf(p);
                for (let dx = -1; dx <= 1; dx++) {
                    for (let dy = -1; dy <= 1; dy++) {
                        for (let dz = -1; dz <= 1; dz++) {
                            const arr = bins.get(key(c[0] + dx, c[1] + dy, c[2] + dz));
                            if (!arr) continue;
                            for (const j of arr) {
                                if (out.has(j)) continue;
                                const q = xyz(j);
                                if (!q) continue;
                                const ddx = p[0] - q[0]; const ddy = p[1] - q[1];
                                const ddz = p[2] - q[2];
                                if (ddx * ddx + ddy * ddy + ddz * ddz <= coarse2) near.add(j);
                            }
                        }
                    }
                }
            }
            if (!near.size) return out;
            // ---- pass 2: every atom of the seed against every atom of those --
            const atomsFor = this._atomsOfResidues(new Set([...out, ...near]));
            const cut2 = cut * cut;
            // index 0 of every list is the trace point itself, so leaving the
            // backbone out is a slice rather than a second pass over the table.
            //
            // A LIGAND IS ALL SIDE CHAIN. Its atoms are positions in their own
            // right - no trace point, no backbone - so slicing one off would
            // throw away a real atom, and a single-atom ligand would drop out
            // of the search altogether. An interaction with a ligand is any of
            // its heavy atoms against a side chain or another ligand, which is
            // what this leaves.
            const ptypes = this.positionTypes || [];
            const atomsOf = (i) => {
                const list = atomsFor.get(i);
                if (!list) return null;
                if (!scOnly || ptypes[i] === 'L') return list;
                return list.length > 1 ? list.slice(1) : null;
            };
            const seedAtoms = [];
            for (const i of out) {
                const list = atomsOf(i);
                if (list) for (const p of list) seedAtoms.push(p);
            }
            if (!seedAtoms.length) return out;
            for (const j of near) {
                const list = atomsOf(j);
                if (!list) continue;
                let hit = false;
                for (const q of list) {
                    for (const p of seedAtoms) {
                        const dx = p[0] - q[0]; const dy = p[1] - q[1]; const dz = p[2] - q[2];
                        if (dx * dx + dy * dy + dz * dz <= cut2) { hit = true; break; }
                    }
                    if (hit) break;
                }
                if (hit) out.add(j);
            }
            // A LIGAND COMES BACK WHOLE. Each of its heavy atoms is a position
            // of its own, so a side chain reaching one corner of a benzamidine
            // would otherwise select that corner - a single atom floating in
            // the middle of a molecule nobody asked to take apart. The same
            // expansion a click on one of its atoms gets.
            const groups = this.mergedLigandGroups();
            if (groups && groups.size && typeof expandLigandSelection === 'function') {
                for (const i of expandLigandSelection(out, groups)) out.add(i);
            }
            return out;
        },

        /**
         * Every atom of each of these residues, in world space: the position
         * itself, plus its side-chain table rows rebuilt through the frame they
         * were measured in - drawn or not. Keyed by residue.
         */
        _atomsOfResidues(want) {
            const co = this.coords;
            const out = new Map();
            if (!co || !want || !want.size) return out;
            const xyz = (i) => {
                const c = co[i];
                if (!c) return null;
                return Array.isArray(c) ? c : [c.x, c.y, c.z];
            };
            for (const i of want) {
                const p = xyz(i);
                if (p) out.set(i, [p]);
            }
            const sc = this.sidechains;
            const C = (typeof window !== 'undefined') ? window.py2dmolCartoon : null;
            const localFrame = C && C.localFrame;
            if (!sc || !sc.pos || !localFrame) return out;
            const n = co.length;
            const at = (i) => {
                const p = xyz(i);
                return p ? { x: p[0], y: p[1], z: p[2] } : { x: 0, y: 0, z: 0 };
            };
            const types = this.positionTypes || [];
            const fr = [0, 0, 0, 0, 0, 0, 0, 0, 0];
            const frames = new Map();
            const frameAt = (i) => {
                if (!frames.has(i)) {
                    const nuc = types[i] === 'D' || types[i] === 'R';
                    const ok = nuc
                        ? localFrame(at, n, i, fr, null, C.NUCLEIC_STEP_MIN, C.NUCLEIC_STEP_MAX)
                        : localFrame(at, n, i, fr, null);
                    frames.set(i, ok ? fr.slice() : null);
                }
                return frames.get(i);
            };
            for (let k = 0; k < sc.pos.length; k++) {
                const owner = sc.pos[k];
                if (!out.has(owner)) continue;
                const anchor = sc.frameOf[k];
                const f = anchor >= 0 ? frameAt(anchor) : null;
                if (anchor >= 0 && !f) continue;
                const o = at(anchor >= 0 ? anchor : owner);
                const cx = sc.coef[k * 3]; const cy = sc.coef[k * 3 + 1];
                const cz = sc.coef[k * 3 + 2];
                out.get(owner).push(f ? [
                    o.x + f[0] * cx + f[3] * cy + f[6] * cz,
                    o.y + f[1] * cx + f[4] * cy + f[7] * cz,
                    o.z + f[2] * cx + f[5] * cy + f[8] * cz,
                ] : [o.x + cx, o.y + cy, o.z + cz]);
            }
            return out;
        },

        /**
         * The positions to FRAME a set on: every atom of the things it names.
         *
         * A residue is ONE position here - the trace point - so orienting on a
         * single residue framed a single point and fell back to the 8 Angstrom
         * floor, pointing the camera at a CA with the side chain the user was
         * looking at hanging off to one side. Its atoms exist as positions
         * whenever the side chain is drawn (they are appended: see
         * _materialiseSidechains), and they are what the residue actually
         * occupies, so the view span takes them.
         *
         * A ligand is the same argument one level up: its atoms are separate
         * positions and picking one means the ligand, so the rest of the group
         * comes too.
         *
         * Framing only. The SELECTION is untouched - what is selected is what
         * the user picked, and the panel, Copy and Delete all read that.
         */
        framingPositions(set) {
            if (!set || !set.size) return set;
            const out = new Set(set);
            const sc = this.sidechainMap;
            if (sc && sc.size) {
                for (const [idx, e] of sc) {
                    if (e && out.has(e.owner)) out.add(idx);
                }
            }
            const groups = this.mergedLigandGroups();
            if (groups && groups.size && typeof expandLigandSelection === 'function') {
                for (const i of expandLigandSelection(out, groups)) out.add(i);
            }
            // ...and nothing that is not on screen: a hidden atom is not part
            // of what the view is being framed on
            const vis = this.visiblePositions;
            if (vis) for (const i of out) if (!vis.has(i)) out.delete(i);
            return out.size ? out : set;
        },

        /**
         * WHICH RESIDUES ARE DRAWN WITHOUT THEIR BACKBONE.
         *
         * Hiding a residue takes its side chain with it; this takes the ribbon
         * (or the tube) and LEAVES the side chain, which is how you look at a
         * binding site without the fold in front of it. Per residue and per
         * object, beside `sidechains` and `bases` and for the same reason -
         * position indices only mean anything against the object they were set
         * on. Empty or missing means the whole backbone is drawn.
         */
        backboneHiddenSet() {
            const set = this.mergedObjectSet('hiddenBackbone');
            return (set instanceof Set && set.size) ? set : null;
        },

        /** Is this position's backbone hidden? */
        backboneHiddenAt(i) {
            const set = this.backboneHiddenSet();
            return !!set && set.has(i);
        },

        /**
         * Hide or show the backbone of these positions. Returns false when
         * nothing changed, so the caller can skip the redraw.
         */
        setBackboneHiddenFor(positions, hidden) {
            let changed = false;
            // A selection can reach two objects at once in a merged view, and
            // each keeps its own set in its own numbering - see writeGroups.
            for (const g of this.writeGroups(positions)) {
                const cur = g.object.hiddenBackbone instanceof Set
                    ? new Set(g.object.hiddenBackbone) : new Set();
                let mine = false;
                for (const i of g.positions) {
                    if (hidden ? !cur.has(i) : cur.has(i)) mine = true;
                    if (hidden) cur.add(i); else cur.delete(i);
                }
                if (!mine) continue;
                changed = true;
                // A NEW SET EVERY TIME, like the visibility mask: both mesh
                // signatures compare it by identity, so editing one in place
                // would leave the GPU redrawing the cached backbone.
                g.object.hiddenBackbone = cur.size ? cur : null;
            }
            return changed;
        },

        sidechainOwners() {
            const sc = this.sidechains;
            if (!sc || !sc.pos || !sc.pos.length) return null;
            if (this._scOwnersFor !== sc) {
                this._scOwnersFor = sc;
                this._scOwners = new Set(sc.pos);
            }
            return this._scOwners;
        },

        /** Does any of `positions` have a side chain to draw? */
        hasSidechainsFor(positions) {
            const owners = this.sidechainOwners();
            if (!owners) return false;
            for (const i of positions) if (owners.has(i)) return true;
            return false;
        },

        /**
         * Is there anything here whose elements could be coloured? A residue
         * with a side chain, or a ligand atom that knows what element it is -
         * see elementOwners. Everything else is a position standing for a whole
         * residue, which has no single element to colour by.
         */
        hasElementsFor(positions) {
            const owners = this.elementOwners();
            if (!owners) return false;
            for (const i of positions) if (owners.has(i)) return true;
            return false;
        },

        /**
         * Show or hide element colours for these residues.
         *
         * NULL MEANS ALL, the same way `bases` reads it and the opposite of
         * `sidechains`: element colouring is on by default, so an object nobody
         * has touched has it everywhere. An EMPTY set means none, which is what
         * selecting everything and hiding it gives, and has to be
         * distinguishable from "never asked". Materialising from the full set
         * of side-chain owners is what makes hiding a few work.
         *
         * @returns {boolean} whether anything changed and a redraw is due
         */
        setElementsFor(positions, on) {
            const owners = this.elementOwners();
            if (!owners) return false;
            let changed = false;
            for (const g of this.writeGroups(positions)) {
                const { off, end } = this.localRangeOf(g.name);
                let cur;
                if (g.object.elements instanceof Set) {
                    cur = new Set(g.object.elements);
                } else {
                    // this object's own element owners, in its own numbering
                    cur = new Set();
                    for (const o of owners) {
                        if (o >= off && o < end) cur.add(o - off);
                    }
                }
                let mine = false;
                for (const i of g.positions) {
                    if (!owners.has(i + off)) continue;
                    if (on ? !cur.has(i) : cur.has(i)) mine = true;
                    if (on) cur.add(i); else cur.delete(i);
                }
                if (!mine) continue;
                changed = true;
                g.object.elements = cur;
            }
            if (!changed) return false;
            // colours are cached; this changes them
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;
            return true;
        },

        /**
         * Are any of these positions nucleotides - i.e. is there a base to show
         * or hide? The Bases row is offered only where the answer is yes, the
         * same way the Side chains row is hidden for a selection that has none.
         * Position types 'D' and 'R' are DNA and RNA.
         */
        /**
         * Does this selection have a secondary structure to force?
         *
         * SECONDARY STRUCTURE IS A PROTEIN BACKBONE PROPERTY. A nucleotide has
         * no helix or sheet to be in, and the assignment never gives one a
         * letter, so the SSE control did nothing at all on a DNA or RNA
         * selection - it just sat there offering four states none of which
         * could apply.
         */
        /**
         * WHICH SECONDARY STRUCTURE THESE POSITIONS ARE FORCED TO.
         *
         * Three answers, because a selection is a set: one letter if every
         * protein position in it is forced to that letter, 'none' if not one of
         * them is forced - the state a structure nobody has touched is in - and
         * '' if they disagree, which is a state of its own and not a letter.
         *
         * Only 'P' positions count. A nucleotide is never assigned a letter and
         * cannot be forced to one, so a selection of a duplex plus one helix
         * would otherwise read as mixed for a reason the user cannot act on.
         */
        forcedSseFor(positions) {
            const single = this.currentObjectName
                ? this.objectsData[this.currentObjectName] : null;
            const t = this.positionTypes || [];
            let seen = null;
            let n = 0;
            for (const i of positions) {
                if (t[i] !== 'P') continue;
                n++;
                // sse is a map keyed by position, per object, so a merged
                // index has to be resolved back to the object that wrote it
                const o = this.ownerOf(i);
                const ov = (o ? this.objectsData[o.name]?.sse : single && single.sse) || null;
                const at = o ? o.local : i;
                const letter = (ov && ov[at]) || 'none';
                if (seen === null) seen = letter;
                else if (seen !== letter) return '';
            }
            return n ? seen : 'none';
        },

        /**
         * What the ASSIGNMENT makes of these positions, where the drawing has
         * already worked it out. Read off the cache the cartoon pass fills, and
         * '' when there is none: running the assignment from here would put a
         * whole SS pipeline behind a panel refresh, and on a capsid that is a
         * second of it for a word in a menu.
         */
        /**
         * WHAT THE ASSIGNMENT SAYS these residues are - one letter, or '' when
         * they disagree or nothing can be said.
         *
         * ASKED FOR, not scavenged. This used to read the two SS caches and
         * give up when both were absent, which is most of the time: they are
         * built during a render and _invalidateSegmentCache drops them, so
         * adding a contact or showing a side chain emptied them. The panel's
         * control then said "Helix" after one click and "DSSP" after the next
         * with nothing about the structure having changed - the instability
         * was in the question, not the answer. The cartoon module computes it
         * on a miss and caches it the same way the colour path does.
         */
        assignedSseFor(positions) {
            const n = this.coords ? this.coords.length : 0;
            let sec = (this._cartoonSec && this._cartoonSec.length === n)
                ? this._cartoonSec
                : ((this._ssColorSec && this._ssColorSec.length === n)
                    ? this._ssColorSec : null);
            if (!sec) {
                const C = (typeof window !== 'undefined') ? window.py2dmolCartoon : null;
                if (C && C.secondaryFor && n) {
                    const built = C.secondaryFor(this);
                    if (built && built.length === n) sec = built;
                }
            }
            if (!sec) return '';
            const t = this.positionTypes || [];
            let seen = null;
            for (const i of positions) {
                if (t[i] !== 'P') continue;
                const letter = sec[i] || 'C';
                if (seen === null) seen = letter;
                else if (seen !== letter) return '';
            }
            return seen || '';
        },

        hasSseFor(positions) {
            const t = this.positionTypes;
            if (!t) return false;
            for (const i of positions) {
                if (t[i] === 'P') return true;
            }
            return false;
        },

        hasBasesFor(positions) {
            const t = this.positionTypes;
            if (!t) return false;
            for (const i of positions) {
                if (t[i] === 'D' || t[i] === 'R') return true;
            }
            return false;
        },

        /**
         * Show or hide the base plates of these positions.
         *
         * NULL MEANS ALL, unlike `sidechains` where null means none. A duplex
         * has always been drawn with its rungs, so an object nobody has touched
         * keeps them; an EMPTY set means none, which is what selecting
         * everything and hiding it has to give. Materialising the set on first
         * use from "every nucleotide" is what makes hiding a few work: the set
         * has to start full, or hiding three bases would hide all but three.
         *
         * @returns {boolean} whether anything changed and a redraw is due
         */
        setBasesFor(positions, on) {
            const t = this.positionTypes || [];
            let changed = false;
            for (const g of this.writeGroups(positions)) {
                // MATERIALISED PER OBJECT. The set has to start full or hiding
                // three bases would hide all but three - and "full" is that
                // object's own nucleotides, not every nucleotide on screen.
                const { off, end } = this.localRangeOf(g.name);
                const isBase = (local) => {
                    const at = local + off;
                    return t[at] === 'D' || t[at] === 'R';
                };
                let cur;
                if (g.object.bases instanceof Set) {
                    cur = new Set(g.object.bases);
                } else {
                    cur = new Set();
                    // end is Infinity for a lone object - see localRangeOf
                    const stop = Math.min(end, t.length);
                    for (let i = off; i < stop; i++) {
                        if (t[i] === 'D' || t[i] === 'R') cur.add(i - off);
                    }
                }
                let mine = false;
                for (const i of g.positions) {
                    if (!isBase(i)) continue;
                    if (on ? !cur.has(i) : cur.has(i)) mine = true;
                    if (on) cur.add(i); else cur.delete(i);
                }
                if (!mine) continue;
                changed = true;
                g.object.bases = cur;
            }
            // 🔴 AND A CHANGE HERE IS A CHANGE TO THE GEOMETRY, so it has to
            // say so. A base plate is built in the CAPTURE - it is a rung
            // between two rails, in group 1 of the mesh beside the ligands -
            // so turning the bases off removes faces from the drawing, and a
            // plain repaint draws the resident mesh that still has them.
            //
            // Nothing else was saying it. The panel's own path happens to
            // invalidate whenever the SIDE CHAINS also changed, because
            // _setSidechains does - and it returns early when they did not, so
            // Hide on a structure with no side chains shown (which is every
            // nucleic structure at rest) changed the bases and rebuilt nothing.
            // Reported on 1YNE: hide, plate, hide, and the hairpin came back as
            // two translucent spheres and a handful of stray lines, drawn from
            // a mesh built for a state that no longer existed. The 2D painter
            // drew the same state correctly throughout, which is what said the
            // geometry was right and the MESH was stale.
            //
            // The same shape as every other cache fault in this file, and the
            // same fix: the verb that changes what is drawn is the verb that
            // invalidates. Doing it here rather than in the panel also gives it
            // to the embed's and the notebook's routes, which never touched the
            // panel at all.
            if (changed) {
                this._invalidateSegmentCache();
                // ...a RELOAD, not a repaint: the plates are geometry, and the
                // capture is what builds them
                this.reloadDrawn(true);
            }
            return changed;
        },

        /**
         * LIVE SELECTION PREVIEW, for the cost of a blit.
         *
         * A drag in the sequence strip only commits its selection on mouseup,
         * so the band in the 3D view used to sit still until you let go. Simply
         * committing on every mousemove is not the answer: that is a full
         * re-render of the molecule per pointer event, which is fine on a
         * peptide and hopeless on a ribosome.
         *
         * The molecule does not change during such a drag - only which residues
         * are marked - so the finished frame is snapshotted once at the start
         * and each update is that image blitted back plus one halo pass. Cost
         * is independent of structure size.
         *
         * The snapshot is dropped by any real render (see _invalidateSelectionPreview),
         * so a rotation, a frame step or a colour change during a preview cannot
         * leave a stale picture behind - the next update just re-snapshots.
         */
        beginSelectionPreview() {
            // Kept as the public way in, but the snapshot itself is taken by
            // the render (_snapshotCleanFrame) - which is the only moment the
            // canvas holds the molecule and nothing else. Capturing here would
            // take the last frame's overlays with it.
            if (this._previewLive) return true;
            this._wantPreviewSnapshot = true;
            try {
                this.render('selection preview snapshot');
            } finally {
                this._wantPreviewSnapshot = false;
            }
            return !!this._previewLive;
        },

        /**
         * Show `set` as the selection without touching the real one. Falls back
         * to a normal render if there is no usable snapshot, so a caller never
         * has to decide which path it is on.
         */
        updateSelectionPreview(set) {
            this._selectionPreview = set || null;
            // ONE compositor for everything drawn on top of the molecule: the
            // preview is a selection that has not been committed, and it lands
            // on the same clean frame the hover marks do.
            this._repaintOverlays();
        },

        /** Drop the preview; the next real render draws the committed selection. */
        endSelectionPreview() {
            this._previewLive = false;
            this._selectionPreview = null;
        },

        _invalidateSelectionPreview() {
            this._previewLive = false;
        },



        _resolveContactToIndices(contact, maxIndex = null, window = null) {
            if (!contact || !Array.isArray(contact)) return null;
            // The slice of the array belonging to the object that stored this
            // contact - the whole array when nothing is merged.
            const off = window ? window.off : 0;
            const stop = window ? window.end : Infinity;

            // AN ADDRESS AT EITHER END IS RESOLVED GLOBALLY, and that is the
            // whole of what makes a cross-object contact possible. The two
            // forms below both add ONE object's offset to BOTH ends and refuse
            // anything past its slice, so a contact between two structures
            // could not be written at all - parts/selectpanel.js says so out loud
            // when you try: "there is nowhere to store it".
            if ((contact[0] && typeof contact[0] === 'object' && !Array.isArray(contact[0]))
                || (contact[1] && typeof contact[1] === 'object' && !Array.isArray(contact[1]))) {
                const i1 = this._resolveContactEnd(contact[0]);
                const i2 = this._resolveContactEnd(contact[1]);
                if (i1 < 0 || i2 < 0) return null;
                return {
                    idx1: i1, idx2: i2,
                    weight: typeof contact[2] === 'number' ? contact[2] : 1.0,
                    color: (contact[3] && typeof contact[3] === 'object') ? contact[3] : null,
                };
            }

            // Extract weight and color
            let weight = 1.0;
            let color = null;

            if (contact.length >= 3 && typeof contact[0] === 'number' && typeof contact[1] === 'number') {
                // Direct indices format: [idx1, idx2, weight, color?]
                weight = typeof contact[2] === 'number' ? contact[2] : 1.0;
                if (contact.length >= 4 && typeof contact[3] === 'object' && contact[3] !== null) {
                    color = contact[3]; // Color object {r, g, b}
                }
                const i1 = contact[0] + off;
                const i2 = contact[1] + off;
                if (i1 >= stop || i2 >= stop) return null;
                return { idx1: i1, idx2: i2, weight: weight, color: color };
            } else if (contact.length >= 5 && typeof contact[0] === 'string') {
                // Chain + residue format: [chain1, res1, chain2, res2, weight, color?]
                const [chain1, res1, chain2, res2] = contact;
                weight = typeof contact[4] === 'number' ? contact[4] : 1.0;
                if (contact.length >= 6 && typeof contact[5] === 'object' && contact[5] !== null) {
                    color = contact[5]; // Color object {r, g, b}
                }

                // Find position indices matching chain+residue
                // Only search in original structure positions (before intermediate positions were added)
                const searchLimit = Math.min(
                    maxIndex !== null ? maxIndex : this.chains.length, stop);
                let idx1 = -1, idx2 = -1;

                // Debug: log available chains and residue ranges for first failed contact
                let debugLogged = false;

                for (let i = off; i < searchLimit; i++) {
                    // Skip intermediate positions (they have residueNumber = -1)
                    if (this.residueNumbers[i] === -1) continue;

                    if (this.chains[i] === chain1 && this.residueNumbers[i] === res1 && idx1 === -1) {
                        idx1 = i;
                    }
                    if (this.chains[i] === chain2 && this.residueNumbers[i] === res2 && idx2 === -1) {
                        idx2 = i;
                    }
                    if (idx1 !== -1 && idx2 !== -1) break;
                }

                if (idx1 === -1 || idx2 === -1) {
                    // Enhanced debugging: show what's available in the structure
                    if (!debugLogged) {
                        const availableChains = new Set();
                        const chainResidueRanges = {};
                        for (let i = 0; i < Math.min(searchLimit, 1000); i++) { // Limit to first 1000 for performance
                            if (this.residueNumbers[i] === -1) continue;
                            const chain = this.chains[i];
                            const resNum = this.residueNumbers[i];
                            availableChains.add(chain);
                            if (!chainResidueRanges[chain]) {
                                chainResidueRanges[chain] = { min: resNum, max: resNum, samples: [] };
                            } else {
                                chainResidueRanges[chain].min = Math.min(chainResidueRanges[chain].min, resNum);
                                chainResidueRanges[chain].max = Math.max(chainResidueRanges[chain].max, resNum);
                            }
                            if (chainResidueRanges[chain].samples.length < 10) {
                                chainResidueRanges[chain].samples.push(resNum);
                            }
                        }
                        console.warn(`Could not resolve contact: [${chain1}, ${res1}, ${chain2}, ${res2}]`);
                        console.warn(`  Available chains:`, Array.from(availableChains).sort());
                        console.warn(`  Residue ranges:`, Object.keys(chainResidueRanges).map(chain =>
                            `${chain}: ${chainResidueRanges[chain].min}-${chainResidueRanges[chain].max} (samples: ${chainResidueRanges[chain].samples.slice(0, 5).join(', ')})`
                        ));
                        console.warn(`  Searching in first ${searchLimit} positions`);
                        debugLogged = true;
                    } else {
                        console.warn(`Could not resolve contact: [${chain1}, ${res1}, ${chain2}, ${res2}]`);
                    }
                    return null;
                }

                return { idx1, idx2, weight: weight, color: color };
            }

            console.warn(`Invalid contact format:`, contact);
            return null;
        },
    },
});
}());
