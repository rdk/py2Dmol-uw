// ============================================================================
// src/parts/picking.js
// --------------------
// AI Context: PICKING, SELECTION & OPACITY VERBS (a part of Pseudo3DRenderer)
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'picking',
    proto: {
        pickResidueAt(clientX, clientY) {
            this._ensurePickProjection();
            if (!this.canvas || !this.screenX || !this.screenValid) return -1;
            const rect = this.canvas.getBoundingClientRect();
            const px = clientX - rect.left;
            const py = clientY - rect.top;
            const fid = this.screenFrameId;
            const rotated = this.rotatedCoords;
            const zOf = (i) => ((rotated && rotated[i]) ? rotated[i].z : 0);

            let best = -1;
            let bestZ = -Infinity;
            let bestD2 = Infinity;
            // WHICH SEGMENT WON, kept so a CONTACT can be picked as one thing.
            // The loop below already tests contact segments - it has to, or the
            // line would not be clickable at all - but it attributes the hit to
            // the nearer END, so clicking a contact selected one of its two
            // residues and the fact that it was a contact was thrown away.
            // Recording the winner lets pickGroupAt widen it to the pair.
            let bestSeg = null;
            // WHAT IS CLIPPED AWAY CANNOT BE CLICKED. The slab cuts the drawing,
            // and picking has to agree with the drawing or the click lands on
            // something nobody can see - the residue behind the near plane,
            // which is exactly the one the clip was set to get out of the way.
            // Tested on the depth the cursor is at along a segment, which is
            // the same number the shader discards on.
            const clipped = (z) => !this.clipAccepts(z);
            // +z is toward the viewer (see Coordinate System)
            const offer = (idx, d2, z, seg) => {
                if (clipped(z)) return;
                if (z > bestZ + 1e-6 || (Math.abs(z - bestZ) <= 1e-6 && d2 < bestD2)) {
                    bestZ = z; bestD2 = d2; best = idx; bestSeg = seg || null;
                }
            };

            // The drawn ribbon is wider than the picking radius, which is
            // derived from the tube stroke - widen the target so the fat parts
            // of a helix or a sheet arrow are clickable, but not so far that
            // clicking clear background stops deselecting.
            const PICK_W = PICK_WIDTH_SCALE;

            // 🔴 THE CANDIDATES, FROM THE INDEX WHERE THERE IS ONE. Three lists
            // instead of three whole-structure scans; `null` means take
            // everything, which is what the escape hatch and a cursor outside
            // the canvas both fall back to. See _pickIndex.
            const rectW = rect.width; const rectH = rect.height;
            let candSeg = null; let candPt = null; let candNa = null;
            // 🔴 THE INDEX IS EARNED BY THE SECOND PICK OF A PROJECTION, and
            // that is not a tuning detail - without it this is a REGRESSION on
            // the very structure it was written for.
            //
            // The index is keyed on screenFrameId, which bumps on every drawn
            // frame. Building it walks every position and every segment: 146 ms
            // on a 2,081,520-position capsid, against 44 ms for the scan it
            // replaces. So one pick per projection - which is exactly what
            // hovering over a view that is auto-rotating gives you, a new frame
            // between every mouse move - would build an index, use it once,
            // and throw it away, three times slower than scanning.
            //
            // Counting picks per projection separates the two cases with no
            // guessing: a still view being hovered picks many times against one
            // projection and the build is repaid on the second pick; a moving
            // view picks once per projection and never builds at all.
            if (this._pickFid !== fid) {
                this._pickFid = fid;
                this._pickRuns = 1;
            } else {
                this._pickRuns = (this._pickRuns || 1) + 1;
            }
            const worthIndexing = this._pickRuns > 1;
            if (worthIndexing && this._pickIndexOff !== true && px >= 0 && py >= 0
                && px <= rectW && py <= rectH) {
                const ix = this._pickIndex(rectW, rectH);
                const cx = Math.max(0, Math.min(ix.cols - 1, Math.floor(px / ix.cell)));
                const cy = Math.max(0, Math.min(ix.rows - 1, Math.floor(py / ix.cell)));
                const k = cy * ix.cols + cx;
                // 🔴 IN INDEX ORDER, BY MERGING - NOT BY SORTING. Both lists
                // are built by walking items in ascending order, so each is
                // already ascending and a sort only rediscovers that. On a
                // capsid a cell holds ~15,000 segments and the sort ran on
                // every query: 1.97 ms a pick, of which the sort was most.
                // Where there is nothing to merge - the usual case, since a
                // `big` item is one spanning more than SEG_CELL_LIMIT cells -
                // the cell's own array is used as it stands, with no copy.
                const merge = (cell, big) => {
                    if (!big.length) return cell || [];
                    if (!cell || !cell.length) return big;
                    const outM = new Array(cell.length + big.length);
                    let i2 = 0; let j2 = 0; let o2 = 0;
                    while (i2 < cell.length && j2 < big.length) {
                        outM[o2++] = (cell[i2] <= big[j2]) ? cell[i2++] : big[j2++];
                    }
                    while (i2 < cell.length) outM[o2++] = cell[i2++];
                    while (j2 < big.length) outM[o2++] = big[j2++];
                    return outM;
                };
                candSeg = merge(ix.segCells[k], ix.bigSegs);
                candPt = (ix.pts[k] || []);
                candNa = merge(ix.naCells[k], ix.bigNa);
            }

            const segs = this.segmentIndices;
            if (segs) {
                const nSeg = candSeg ? candSeg.length : segs.length;
                for (let si = 0; si < nSeg; si++) {
                    const s = candSeg ? candSeg[si] : si;
                    const a = segs[s].idx1; const b = segs[s].idx2;
                    if (this.screenValid[a] !== fid || this.screenValid[b] !== fid) continue;
                    const ax = this.screenX[a]; const ay = this.screenY[a];
                    const bx = this.screenX[b]; const by = this.screenY[b];
                    const vx = bx - ax; const vy = by - ay;
                    const len2 = vx * vx + vy * vy;
                    // clamp to the segment: t outside [0,1] means the nearest
                    // point is an endpoint, which its own segment also covers
                    let t = len2 > 1e-9 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
                    if (t < 0) t = 0; else if (t > 1) t = 1;
                    const cxp = ax + vx * t; const cyp = ay + vy * t;
                    const dx = cxp - px; const dy = cyp - py;
                    const d2 = dx * dx + dy * dy;
                    const ra = Math.max(4, this.screenRadius[a]);
                    const rb = Math.max(4, this.screenRadius[b]);
                    const rad = (ra + (rb - ra) * t) * PICK_W;
                    if (d2 > rad * rad) continue;
                    // attribute the hit to the nearer end, and take the depth
                    // where the cursor actually is along the segment
                    offer(t < 0.5 ? a : b, d2, zOf(a) + (zOf(b) - zOf(a)) * t, segs[s]);
                }
            }

            // Positions no segment covers: chain termini, ligands, lone atoms.
            const nPt = candPt ? candPt.length : this.screenX.length;
            for (let pi = 0; pi < nPt; pi++) {
                const i = candPt ? candPt[pi] : pi;
                if (this.screenValid[i] !== fid) continue;
                const rad = Math.max(4, this.screenRadius[i]) * PICK_W;
                const dx = this.screenX[i] - px;
                const dy = this.screenY[i] - py;
                const d2 = dx * dx + dy * dy;
                if (d2 <= rad * rad) offer(i, d2, zOf(i));
            }

            // NUCLEIC BASE PLATES. A rung reaches several Angstrom off the
            // backbone, so the segment test above cannot see it: clicking a
            // plate missed, or picked whichever backbone was nearest. The
            // cartoon records one screen outline per HALF rung, each tagged
            // with its own residue, so a click selects the base it is actually
            // over rather than its partner across the pair.
            // ...and only if they were drawn by the frame these screen
            // positions came from - see _naPickId, set where they are built.
            const naPick = (this._naPickId === fid) ? this._naPick : null;
            if (naPick && naPick.length) {
                const nNa = candNa ? candNa.length : naPick.length;
                for (let ki = 0; ki < nNa; ki++) {
                    const k = candNa ? candNa[ki] : ki;
                    const e = naPick[k];
                    const q = e.poly;
                    let inside = false;
                    for (let a2 = 0, b2 = q.length - 1; a2 < q.length; b2 = a2++) {
                        if (((q[a2][1] > py) !== (q[b2][1] > py))
                            && (px < (q[b2][0] - q[a2][0]) * (py - q[a2][1])
                                / (q[b2][1] - q[a2][1]) + q[a2][0])) {
                            inside = !inside;
                        }
                    }
                    if (inside) offer(e.res, 0, e.z);
                }
            }
            // Cleared unless a CONTACT won, so a later pick cannot inherit it.
            this._pickedContact = (bestSeg && bestSeg.type === 'C'
                && bestSeg.contactIdx1 !== undefined)
                ? [bestSeg.contactIdx1, bestSeg.contactIdx2] : null;
            return best;
        },

        /**
         * The positions a pick should really select. A residue is one thing to
         * click on, and so is a LIGAND - but a ligand is stored as loose atoms,
         * so picking one returns a single atom and selected one bond's worth of
         * it. Ligand groups are already known (the bonding search uses them), so
         * a pick inside one widens to the whole group; anything else is itself.
         */
        /**
         * Is this position one a click in the viewer may land on? False for
         * anything the clip slab has cut away - the drawing does not show it,
         * so a selection made in the viewer must not contain it.
         */
        _pickable(i) {
            if (!this.clipSlabOn()) return true;
            this._ensureRotated();
            const c = this.rotatedCoords && this.rotatedCoords[i];
            return !c || this.clipAccepts(c.z);
        },

        pickGroupAt(i) {
            if (i < 0) return [];
            // A CONTACT IS ONE THING TO CLICK, and what it names is the pair it
            // joins - selecting one end of it says nothing you did not already
            // know from where you clicked. Only when the contact is what was
            // actually hit: a click on a residue that happens to be a contact
            // endpoint is a click on the residue, and the segment test in
            // pickResidueAt has already decided which of the two was nearer.
            const pc = this._pickedContact;
            if (pc && (pc[0] === i || pc[1] === i)) {
                // both ends, unless the clip has taken one of them
                return [pc[0], pc[1]].filter((k) => this._pickable(k));
            }
            // A SIDE CHAIN IS PART OF ITS RESIDUE, not a molecule of its own.
            // It is stored as ligand positions so the ligand machinery draws it
            // (see _materialiseSidechains), but that is an implementation
            // detail and it must not leak into what a click means: clicking a
            // leucine's side chain has to select the leucine, so the sequence
            // strip highlights it and every selection tool acts on it. Falling
            // through to the ligand branch below would instead select the loose
            // atoms - which are not residues, so the sequence strip would show
            // nothing at all and the click would appear to do nothing.
            const sc = this.sidechainMap;
            if (sc && sc.has(i)) return [sc.get(i).owner];
            const types = this.positionTypes;
            if (types && types[i] !== 'L') return [i];   // a residue is itself
            // WHOLE MOLECULE = THE CONNECTED COMPONENT over ligand bonds. Not
            // the parsed ligand group: that exists only for ligands read out of
            // a structure file, and a ligand handed straight to add() has none,
            // so grouping by it would still select one atom there. Connectivity
            // is what "this molecule" means, and it is already computed.
            const segs = this.segmentIndices;
            if (segs && segs.length) {
                const adj = new Map();
                for (const s of segs) {
                    if (s.type !== 'L' || s.idx1 === s.idx2) continue;
                    if (!adj.has(s.idx1)) adj.set(s.idx1, []);
                    if (!adj.has(s.idx2)) adj.set(s.idx2, []);
                    adj.get(s.idx1).push(s.idx2);
                    adj.get(s.idx2).push(s.idx1);
                }
                if (adj.has(i)) {
                    const seen = new Set([i]);
                    const stack = [i];
                    while (stack.length) {
                        for (const nb of adj.get(stack.pop()) || []) {
                            if (seen.has(nb)) continue;
                            seen.add(nb); stack.push(nb);
                        }
                    }
                    return Array.from(seen);
                }
            }
            // a lone atom with no bonds still belongs to its parsed group -
            // ITS object's, in merged indices, or a click on the second
            // structure's ion is matched against the first structure's groups
            const groups = this.mergedLigandGroups();
            if (groups && groups.size) {
                for (const members of groups.values()) {
                    if (members.indexOf(i) >= 0) return members.slice();
                }
            }
            return [i];
        },

        /**
         * The selection AS DRAWN: the residue selection, plus the side-chain
         * atoms of every selected residue.
         *
         * `residueSelection` stays residues and nothing else, because that is
         * what everything reading it expects - the sequence strip maps its
         * entries to rows, the selection tools act on them one residue at a
         * time, and the side-chain toggle asks whether its own set already
         * contains them. Putting loose atoms in there breaks all three.
         *
         * But the OUTLINE has to cover the side chain too, or selecting a
         * residue highlights its backbone and leaves the sticks growing out of
         * it unmarked - and worse, the two ways in disagree: clicking a side
         * chain would light up the ribbon and not the thing you clicked. Both
         * styles ink from this instead, so both agree however the selection was
         * made.
         *
         * Cached against the selection and the map it expands through, since it
         * is asked for on every frame and changes only when one of those does.
         */
        selectionInk() {
            const sel = (this.residueSelection && this.residueSelection.size)
                ? this.residueSelection : null;
            const sc = this.sidechainMap;
            if (!sel || !sc || !sc.size) return sel;
            if (this._selInkFor === sel && this._selInkMap === sc) return this._selInk;
            const out = new Set(sel);
            for (const [idx, e] of sc) {
                if (sel.has(e.owner)) out.add(idx);
            }
            this._selInkFor = sel;
            this._selInkMap = sc;
            this._selInk = out;
            return out;
        },

        /** Set the residue selection and tell every surface that draws it. */
        /**
         * REPLACE THE SELECTION WITH WHATEVER A SELECTOR NAMES.
         *
         * The third verb beside clipTo and orientTo, and it exists for the
         * same reason: a shell that resolves a selector itself is a second
         * copy of the translation, and the copies drift. `src/app/objects.js`
         * wanted "select this whole object" for its list rows and reached for
         * positionsFor directly - which tests/interaction.js refuses by name.
         *
         * REPLACES by default, which is what a click means. `mode` is the
         * embed's relative pair by another spelling - 'add' and 'remove' -
         * because a shift-click on a list row is exactly that question, and
         * that pair lives in parts/embed.js, which is in no web bundle. One
         * translation, three things to do with the answer, rather than a
         * second walk of the selector in the shell that wanted the other two.
         */
        selectTo(sel, mode) {
            const named = positionsFor(this, sel);
            if (!mode || mode === 'replace') {
                this.setResidueSelection(named);
                return;
            }
            const next = new Set(this.residueSelection || []);
            if (mode === 'remove') for (const i of named) next.delete(i);
            else for (const i of named) next.add(i);
            // ...and an empty result needs no special case: setResidueSelection
            // stores null for an empty set, which IS "nothing is selected".
            // (A clearResidueSelection branch was written here first and
            // measured as a no-op - the end state is identical either way.)
            this.setResidueSelection(next);
        },

        setResidueSelection(positions) {
            // A SET OR AN ARRAY. Every caller inside this repo passes a Set, so
            // the test was `positions.size` - and an array has no `.size`, so
            // setResidueSelection([10, 11, 12]) read as falsy and CLEARED the
            // selection instead of making one. Silently: the natural JS spelling
            // did the opposite of what it says. An embed has no sequence strip
            // to select with, so an array is the only way it can ask.
            const many = positions
                && (positions.size || (Array.isArray(positions) && positions.length));
            const next = many ? new Set(positions) : null;
            this.residueSelection = next;
            if (typeof document !== 'undefined') {
                document.dispatchEvent(new CustomEvent('py2dmol-residue-selection-change'));
            }
        },

        clearResidueSelection() {
            if (!this.residueSelection) return false;
            this.residueSelection = null;
            if (typeof document !== 'undefined') {
                document.dispatchEvent(new CustomEvent('py2dmol-residue-selection-change'));
            }
            return true;
        },

        /**
         * GHOST A SELECTION, WITHOUT REBUILDING ANYTHING.
         *
         * The fourth verb beside clipTo, orientTo and selectTo, and it answers
         * the case none of them can: a side chain inside the fold, confirmed
         * present in the scene and hidden by the cartoon in front of it from
         * every angle worth looking from. Reorienting the camera is the
         * mitigation people reach for and it is not one - the feature is
         * genuinely inside.
         *
         * 🔴 IT IS A TEXEL, NOT A MESH. cartoon/paintgl.js keeps one texel per
         * residue that its vertex shader already tests every face against, and
         * the fragment shader already fades the clip slab by DROPPING PIXELS on
         * an ordered dither rather than blending. So an opacity composes with
         * the slab through the machinery both were already using: one
         * texSubImage2D per residue changed, no capture, no geometry, and no
         * ordering problem - which is what a blended fill would have needed and
         * this path keeps no back-to-front order to give it.
         *
         * The OUTLINES stay solid, by choice: a ghosted region reads as a line
         * drawing over a faded fill, which is what an illustrator draws and
         * what the ink pass can do without carrying a residue index it has no
         * room for - its vertex row is exactly sixteen attributes' worth.
         *
         * @param {*} sel      any selector selectTo takes, or null for all
         * @param {number} a   0 hides, 1 is solid; anything between ghosts
         */
        /**
         * Set transient GPU per-residue highlight/selection/dim state without
         * rebuilding residue colors or palette textures.
         */
        setHighlightState(spec, skipRender = false) {
            this._highlightState = spec || null;
            this._highlightStateVersion = (this._highlightStateVersion || 0) + 1;
            if (!skipRender) this.render('highlight-state');
        },

        setOpacity(sel, alphaIn) {
            const alpha = Math.max(0, Math.min(1, Number(alphaIn)));
            // 🔴 ON THE OBJECT, IN THE OBJECT'S OWN NUMBERING - like its side
            // chains, their colours, its elements and its base plates. It was
            // a Map on the RENDERER, keyed by drawn position, on the argument
            // that ghosting is a way of LOOKING at a structure rather than a
            // property of one. That argument produced two wrong behaviours in
            // a row: the fade followed the indices into the next structure
            // loaded, and guarding against that dropped the fade whenever
            // anything was ADDED, because adding changes the position count.
            // Both are the same mistake - a per-position fact keyed by a
            // number that means different things at different times.
            const groups = (typeof this._writeTargets === 'function')
                ? this._writeTargets(sel === undefined ? null : sel)
                : [{ object: this.objectsData[this.currentObjectName],
                     name: this.currentObjectName,
                     positions: [...positionsFor(this, sel)] }];
            let changed = false;
            for (const g of groups) {
                if (!g.object) continue;
                // 🔴 ALREADY IN THE OBJECT'S OWN NUMBERING. writeGroups exists
                // to do exactly that conversion - "the positions in ITS
                // numbering" - and objectPositions never leaves it. Taking the
                // offset off again here stored a merged second object's fade
                // at NEGATIVE indices, which read back at the FIRST object's
                // residues: ghosting 6MRR faded 1UBQ instead.
                // A PLAIN OBJECT keyed by position, exactly like
                // sidechainColor beside it in OBJECT_STATE - which is what
                // remapPositionMap renumbers and what a session saves. A Map
                // would need its own case in both and would be a second shape
                // for the same idea.
                const cur = g.object.opacity || {};
                for (let p = 0; p < g.positions.length; p++) {
                    const local = g.positions[p];
                    const was = (cur[local] === undefined) ? 1 : cur[local];
                    if (was !== alpha) changed = true;
                    if (alpha >= 1) delete cur[local]; else cur[local] = alpha;
                }
                let hasAny = false;
                for (const _k in cur) { hasAny = true; break; }
                g.object.opacity = hasAny ? cur : null;
            }
            if (changed) {
                this._opacityVersion = (this._opacityVersion || 0) + 1;
                if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            }
            return changed;
        },

        /**
         * Replace an object's residue-opacity map (texel/material state only;
         * leaves segment, shadow, coordinate, and GPU geometry caches intact).
         */
        setObjectOpacity(opacityMap, target) {
            const obj = (typeof target === 'string')
                ? (this.hasObject(target) ? this.objectsData[target] : null)
                : (target || (this.hasObject(this.currentObjectName) ? this.objectsData[this.currentObjectName] : null));
            if (!obj) return false;
            let next = null;
            if (opacityMap && typeof opacityMap === 'object') {
                for (const k of Object.keys(opacityMap)) {
                    if (!next) next = Object.create(null);
                    next[k] = opacityMap[k];
                }
            }
            if (obj.opacity === null && next === null) return false;
            obj.opacity = next;
            this._opacityVersion = (this._opacityVersion || 0) + 1;
            if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            return true;
        },

        opacityOf(idx) {
            const owner = this.ownerOf ? this.ownerOf(idx) : null;
            const name = owner ? owner.name : this.currentObjectName;
            const local = owner ? owner.local : idx;
            const o = this.objectsData && this.objectsData[name];
            const map = o && o.opacity;
            const v = map ? map[local] : undefined;
            return (v === undefined) ? 1 : v;
        },
    },
});
}());
