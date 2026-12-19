// ============================================================================
// src/parts/edit.js
// -----------------
// AI Context: SELECTION EDITING, REMAPPING & FRAME/OBJECT MERGING (a part of Pseudo3DRenderer)
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'edit',
    proto: {
        /**
         * The side-chain table, rewritten for an extracted sub-structure.
         *
         * The table is keyed by POSITION INDEX, and a copy renumbers every
         * position - so it can neither be dropped (the copy then has no side
         * chains at all, and asking for them does nothing) nor carried across
         * unchanged (its indices would name whichever residues happen to land
         * on those numbers). It has to be remapped.
         *
         * A row needs BOTH its residue and its anchor to survive: the
         * coefficients are expressed in the anchor's backbone frame, and
         * without that residue there is no frame to rebuild them in. At the
         * edge of a selection an anchor can fall outside it, so a residue on
         * the boundary may come across without its side chain. That is honest -
         * the alternative is re-anchoring it to a frame the coefficients were
         * never measured against, which would point the side chain somewhere
         * arbitrary.
         *
         * @param {object} sc - the source table, or null
         * @param {Array<number>} selectedIndices - old indices, ascending
         * @returns {object|null} the remapped table
         */
        /**
         * Carry an object's DISPLAY STATE onto a copy of part of it.
         *
         * The frame arrays are extracted position by position; this is
         * everything else - the per-object state that says which of those
         * positions are drawn with a side chain, which carry an element
         * colouring, which nucleotides show a base, what secondary structure
         * has been forced on them, what colour they and their side chains were
         * given, and which pairs are joined by a contact. All of it is
         * keyed by POSITION INDEX, so a copy has to renumber it exactly the
         * way the side-chain table is renumbered, and drop whatever fell
         * outside the selection.
         *
         * None of it used to be carried at all: copying a selection you had
         * just posed - side chains out, coloured, bases showing - produced a
         * bare backbone, because a new object starts with none of these keys
         * and nothing filled them in.
         *
         * EVERY FIELD IS NAMED HERE. That is the trap this file keeps falling
         * into (see extractedFrame, and frameObj in src/app/): a state
         * carried field by field silently drops whatever nobody wrote down.
         * `tests/copy_selection.js` sets all of them and checks each one
         * survives - and separately walks the source for per-object keys that
         * nobody copies, so a new one added without a line here fails there.
         */
        _remapObjectState(src, dst, selectedIndices) {
            if (!src || !dst) return;
            const map = new Map();
            for (let i = 0; i < selectedIndices.length; i++) {
                map.set(selectedIndices[i], i);
            }
            this._renumberObjectState(src, dst, map, selectedIndices);
        },

        /**
         * RENUMBER EVERY PIECE OF PER-OBJECT STATE, from one field list.
         *
         * This was written out field by field - a paragraph each for the
         * position sets, the SSE map, the colour tree, the side-chain colours
         * and the contacts - which is five chances to forget one, and the
         * bonds were forgotten for as long as they have existed. The list is
         * OBJECT_STATE now, and each field says how it renumbers.
         *
         * `dst` may be `src` itself, or a scratch object copied over it
         * afterwards, which is what a Delete does: the remap reads while it
         * writes, and there the source and the destination are the same
         * object.
         *
         * @param {Map<number, number>} map old position -> new position
         * @param {Array<number>} selected the positions that survive, in order
         */
        _renumberObjectState(src, dst, map, selected) {
            const ctx = { map, selected, renderer: this };
            const prevOp = dst.opacity;
            for (const field of OBJECT_STATE) {
                if (!field.remap) continue;
                const out = field.remap(src[field.key], ctx);
                // undefined means "this object has none of that" - leave the
                // destination alone rather than writing an absence, which for
                // half of these fields means the opposite of nothing
                if (out !== undefined) dst[field.key] = out;
            }
            if (dst.opacity !== prevOp) {
                this._opacityVersion = (this._opacityVersion || 0) + 1;
                if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            }
        },

        _remapHeavyAtoms(heavy, selectedIndices) {
            if (!heavy || !heavy.coords || !heavy.owners || !heavy.owners.length) return null;
            const renumber = new Map();
            for (let i = 0; i < selectedIndices.length; i++) renumber.set(selectedIndices[i], i);
            const srcCoords = heavy.coords;
            const srcOwners = heavy.owners;
            const srcChains = heavy.chains;
            const srcChainNames = heavy.chainNames || [];
            const outCoords = [];
            const outOwners = [];
            const outChains = [];
            const chainDict = [];
            const chainRemap = new Map();
            for (let k = 0; k < srcOwners.length; k++) {
                const mappedOwner = renumber.get(srcOwners[k]);
                if (mappedOwner === undefined) continue;
                const k3 = k * 3;
                outCoords.push(srcCoords[k3], srcCoords[k3 + 1], srcCoords[k3 + 2]);
                outOwners.push(mappedOwner);
                const oldCid = srcChains ? srcChains[k] : 0;
                let newCid = chainRemap.get(oldCid);
                if (newCid === undefined) {
                    newCid = chainDict.length;
                    chainDict.push(srcChainNames[oldCid] !== undefined ? srcChainNames[oldCid] : 'A');
                    chainRemap.set(oldCid, newCid);
                }
                outChains.push(newCid);
            }
            if (!outOwners.length) return null;
            const ChainArr = chainDict.length > 65535 ? Uint32Array : Uint16Array;
            return {
                coords: new Float32Array(outCoords),
                owners: new Int32Array(outOwners),
                chains: new ChainArr(outChains),
                chainNames: chainDict,
            };
        },

        _remapSidechains(sc, selectedIndices, srcCoords, dstCoords) {
            if (!sc || !sc.pos || !sc.pos.length) return null;
            const renumber = new Map();
            for (let i = 0; i < selectedIndices.length; i++) {
                renumber.set(selectedIndices[i], i);
            }
            // THE FRAME A COEFFICIENT IS EXPRESSED IN MAY NOT EXIST IN THE COPY,
            // and where it does exist it may not be the SAME frame: it is built
            // from the anchor's neighbours, and a selection with a gap in it
            // puts a different residue next door. Both cases used to go
            // unnoticed - the rows were carried across with their numbers
            // renumbered and their coefficients untouched, so a copy of one
            // residue drew no side chain at all (measured: 3 rows in the table,
            // 0 atoms on screen), four residues drew one of four, and two runs
            // of three drew five of thirteen.
            //
            // So each row is taken back to a world offset using the frame it
            // was built in, and then put into whichever frame the copy can
            // actually build at that anchor - or left as a world offset, with
            // anchor -1, when the copy can build none.
            // BOTH coordinate arrays are required, and deliberately not
            // defaulted: the whole job here is comparing the frame the copy can
            // build against the one the source had, and a caller that passed
            // neither would get a table that renumbers cleanly and draws
            // nothing - which is the bug this exists to fix.
            const C = window.py2dmolCartoon;
            const localFrame = C && C.localFrame;
            // A NUCLEIC TRACE STEPS 5.5-6.5 A, and localFrame's default range is
            // the peptide's 3.0-4.2 - so every nucleotide read as a chain break
            // here, every row was dropped as "unframable at source", and a
            // copied RNA arrived with no bases at all. The range is the one the
            // table was BUILT with; anything else and the coefficients mean
            // something different in the copy from what they meant here.
            const nucLo = C && C.NUCLEIC_STEP_MIN;
            const nucHi = C && C.NUCLEIC_STEP_MAX;
            const types = this.positionTypes || [];
            // ...asked of the SOURCE index either way: a destination anchor is
            // the same residue, just renumbered.
            const isNuc = (which, i) => {
                const src = which === 's' ? i : selectedIndices[i];
                return types[src] === 'D' || types[src] === 'R';
            };
            const nSrc = srcCoords.length;
            const nDst = dstCoords.length;
            const srcAt = (i) => ({ x: srcCoords[i][0], y: srcCoords[i][1], z: srcCoords[i][2] });
            const dstAt = (i) => ({ x: dstCoords[i][0], y: dstCoords[i][1], z: dstCoords[i][2] });
            const fbuf = [0, 0, 0, 0, 0, 0, 0, 0, 0];
            const frameCache = new Map();
            const frameIn = (which, i) => {
                const key = which + i;
                if (!frameCache.has(key)) {
                    const at = which === 's' ? srcAt : dstAt;
                    const n = which === 's' ? nSrc : nDst;
                    const nuc = isNuc(which, i);
                    const ok = localFrame && (nuc
                        ? localFrame(at, n, i, fbuf, null, nucLo, nucHi)
                        : localFrame(at, n, i, fbuf, null));
                    frameCache.set(key, ok ? fbuf.slice() : null);
                }
                return frameCache.get(key);
            };
            const pos = []; const frameOf = []; const coef = [];
            const names = []; const elements = []; const onBackbone = [];
            const rowOf = new Map();          // old table row -> new table row
            for (let k = 0; k < sc.pos.length; k++) {
                const owner = renumber.get(sc.pos[k]);
                if (owner === undefined) continue;
                const srcAnchor = sc.frameOf[k];
                const dstAnchor = renumber.get(srcAnchor);
                const fSrc = frameIn('s', srcAnchor);
                if (!fSrc) continue;                  // unframable at source: it was never drawn
                const cx = sc.coef[k * 3];
                const cy = sc.coef[k * 3 + 1];
                const cz = sc.coef[k * 3 + 2];
                // the atom's offset from its anchor, in world axes
                const wx = fSrc[0] * cx + fSrc[3] * cy + fSrc[6] * cz;
                const wy = fSrc[1] * cx + fSrc[4] * cy + fSrc[7] * cz;
                const wz = fSrc[2] * cx + fSrc[5] * cy + fSrc[8] * cz;
                const fDst = dstAnchor === undefined ? null : frameIn('d', dstAnchor);
                rowOf.set(k, pos.length);
                pos.push(owner);
                if (fDst) {
                    frameOf.push(dstAnchor);
                    // world offset back into the copy's own frame
                    coef.push(fDst[0] * wx + fDst[1] * wy + fDst[2] * wz,
                        fDst[3] * wx + fDst[4] * wy + fDst[5] * wz,
                        fDst[6] * wx + fDst[7] * wy + fDst[8] * wz);
                } else {
                    // no frame in the copy: keep it as a world offset from the
                    // OWNER, which is the one position this row is certain of
                    const anchorPos = srcAt(srcAnchor);
                    const ownerPos = srcAt(sc.pos[k]);
                    frameOf.push(-1);
                    coef.push(anchorPos.x + wx - ownerPos.x,
                        anchorPos.y + wy - ownerPos.y,
                        anchorPos.z + wz - ownerPos.z);
                }
                names.push(sc.names[k]);
                elements.push(sc.elements[k]);
                // ...and whether this row is a backbone atom kept on purpose -
                // proline's ring-closing N. Dropped here, a copied proline goes
                // back to diving into the ribbon.
                onBackbone.push((sc.onBackbone && sc.onBackbone[k]) ? 1 : 0);
            }
            if (!pos.length) return null;
            // bonds are TABLE ROWS, not positions, so they renumber separately
            const bonds = [];
            for (let e = 0; e + 1 < sc.bonds.length; e += 2) {
                const a = rowOf.get(sc.bonds[e]);
                const b = rowOf.get(sc.bonds[e + 1]);
                if (a !== undefined && b !== undefined) bonds.push(a, b);
            }
            // The CA end is a row index too and renumbers the same way. Losing
            // it would leave a copied side chain floating free of its ribbon
            // with nothing joining them, while every atom and every other bond
            // came across intact.
            const toBackbone = [];
            for (const row of (sc.toBackbone || [])) {
                const a = rowOf.get(row);
                if (a !== undefined) toBackbone.push(a);
            }
            return {
                pos: new Int32Array(pos),
                frameOf: new Int32Array(frameOf),
                coef: new Float32Array(coef),
                bonds: new Int32Array(bonds),
                toBackbone: new Int32Array(toBackbone),
                names,
                elements,
                onBackbone: new Uint8Array(onBackbone),
            };
        },

        /**
         * DELETE THE SELECTED RESIDUES from this object, in place.
         *
         * The object stays the object: same name, same entry in the list, same
         * camera, same frame, same everything except the residues that are
         * gone. It is Hide with the positions actually removed - and it looks
         * the same while it happens, because nothing switches and nothing is
         * rebuilt around it.
         *
         * The frames come from the shared subset builder, which is also what
         * Copy uses, so there is one implementation of "these positions,
         * renumbered" rather than two that can drift. Everything keyed by
         * position index travels through the same remap Copy uses: side chains,
         * bases, per-residue colours, contacts, the MSA columns, and the
         * visibility mask.
         *
         * Destructive in the session only: nothing is written to disk.
         */
        _deleteSelection() {
            const name = this.currentObjectName;
            const object = name ? this.objectsData[name] : null;
            if (!object || !object.frames || !object.frames.length) return false;
            const sel = this.residueSelection;
            if (!sel || !sel.size) {
                console.warn('Nothing selected - nothing to delete.');
                return false;
            }
            const first = object.frames[0];
            const n = (first.coords || []).length;
            const keep = [];
            for (let i = 0; i < n; i++) if (!sel.has(i)) keep.push(i);
            if (!keep.length) {
                console.warn('That would delete every residue - use Clear All instead.');
                return false;
            }
            if (keep.length === n) return false;              // nothing selected here

            // WHERE EACH SURVIVOR ENDS UP, for everything that is keyed by
            // position index rather than carried in the frames.
            const newIndexOf = new Map();
            for (let k = 0; k < keep.length; k++) newIndexOf.set(keep[k], k);

            const frames = this._subsetFrames(object, keep);
            if (!frames.length) return false;

            // ...the pose, through the same remap Copy uses. Into a scratch
            // object first: the remap reads the source while it writes, and the
            // source here is the destination.
            const moved = {};
            this._remapObjectState(object, moved, keep);
            for (const key of Object.keys(moved)) object[key] = moved[key];

            // ...the MSA columns for the residues that are left
            if (object.msa && window.MSA && typeof window.MSA.extractSubset === 'function') {
                const holder = { frames: frames, msa: null };
                window.MSA.extractSubset(object, holder, first, keep);
                object.msa = holder.msa || null;
            }

            object.frames = frames;
            // 🔴 HOISTED FROM THE FRAME TO THE OBJECT, because that is what it
            // describes. src/io/parse.js reads the file's disulf records and
            // keeps them as RESIDUE pairs; they ride in on frame 0 because that
            // is the shape the ingestion path has, but a disulfide is a fact
            // about the molecule and every frame's is the same. Kept here so
            // _materialiseSidechains can find it without knowing which frame it
            // came from - and so a later frame that happens to omit it does not
            // take it away.
            for (const f of frames) {
                if (f && f.disulfideResidues && f.disulfideResidues.length) {
                    object.disulfideResidues = f.disulfideResidues;
                    break;
                }
            }
            // ...and the same for the other covalent links, for the same
            // reason: what the file declares about the molecule does not
            // change from one frame to the next.
            for (const f of frames) {
                if (f && f.covalentLinks && f.covalentLinks.length) {
                    object.covalentLinks = f.covalentLinks;
                    if (this._seedCovalentSidechains) this._seedCovalentSidechains(object);
                    break;
                }
            }
            this._recomputeObjectStats(object, false);        // ...but do not move the camera
            // ...AND THE LIGAND GROUPS, which are position indices like
            // everything else here and are computed nowhere but addFrame - so
            // an edit that rewrote the frames in place left them pointing at
            // whatever had moved into those slots. Cut one chain out of a
            // structure with a haem in each and the ones that were left drew
            // as loose spheres and stopped collapsing to one token in the
            // strip. Rebuilt from the frame rather than renumbered: the map is
            // derived from the frame in the first place, and there is one
            // function that does it.
            // (the ligand groups need no upkeep: they are derived from the
            // frames, which have just been replaced - see ligandGroupsForFrame)
            this._mergedLigCache = null;
            // (the object's own bond list is renumbered with everything else
            // keyed by position - see OBJECT_STATE)

            // THE MASK IS POSITION INDICES TOO. Renumbered rather than reset:
            // a delete is not a reason to un-hide the chain you were hiding.
            const vm = this.visibilityModel;
            if (vm && vm.positions && vm.positions.size) {
                const next = new Set();
                for (const i of vm.positions) {
                    const at = newIndexOf.get(i);
                    if (at !== undefined) next.add(at);
                }
                vm.positions = next;
            }
            if (object.visibilityState && object.visibilityState.positions) {
                const next = new Set();
                for (const i of object.visibilityState.positions) {
                    const at = newIndexOf.get(i);
                    if (at !== undefined) next.add(at);
                }
                object.visibilityState.positions = next;
            }

            // the selection named the residues that are gone
            this.clearResidueSelection();
            this._invalidateSegmentCache();
            this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;
            if (window.py2dmolCartoonGPU) window.py2dmolCartoonGPU.invalidate();
            // ...and the frame reloads where it was, which is what makes this
            // look like a hide rather than a reload
            const at = (this.currentFrame >= 0 && this.currentFrame < frames.length)
                ? this.currentFrame : 0;
            this.setFrame(at);
            this.updateUIControls();
            return true;
        },

        /**
         * THE FRAMES OF A SUBSET, position by position - the half of Copy that
         * Delete needs too.
         *
         * Lifted out of extractSelection unchanged rather than paraphrased: it
         * is the third field-by-field frame build in this codebase and the one
         * that has silently dropped side chains twice, so there is exactly one
         * of it. `keep` is sorted position indices; the frames come back
         * renumbered to match, and nothing is installed anywhere.
         */
        /**
         * The object's own measurements - centre, extent, spread - recomputed
         * over every frame it holds. Lifted out of addFrame so that anything
         * which CHANGES the frames can refresh them, and taking a flag for the
         * one part that is not a measurement: addFrame recentres the camera on
         * what it just loaded, and a delete must not.
         */
        _recomputeObjectStats(object, moveCamera = true) {
            if (!object || !object.frames) return;
            // 🔴 THE CENTRE, SPREAD AND EXTENT OF EVERY FRAME, ON EVERY addFrame -
            // AND IT WAS A WALK OVER EVERY POSITION OF EVERY FRAME, two Vec3s a
            // point. So a live trajectory paid O(frames) per add() and O(frames^2)
            // in all: measured on the ProteinEBM notebook's pattern (34 CA, one
            // add() per Langevin step) at 4.3 ms an add by 10,000 frames, part of
            // an add() that reached 30 ms by 20,000 - and the sampler produces
            // faster than that, so the page fell behind until the tab died.
            //
            // Each frame is summarised ONCE (sum, sum of squares, a bounding
            // sphere), cached against its coords array, which nothing edits in
            // place. The centre and the spread are exact sums of those. The
            // EXTENT stays exact too: a frame's sphere bounds its farthest point
            // from any centre, so only frames whose bound beats the best distance
            // found so far are walked - and the frame that held the extent last
            // time is walked first, which on a trajectory means almost no others.
            const sums = this._frameSums || (this._frameSums = new WeakMap());
            const summaryOf = (co) => {
                let s = sums.get(co);
                if (s && s.n === co.length) return s;
                let sx = 0, sy = 0, sz = 0, s2 = 0;
                let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
                for (let i = 0; i < co.length; i++) {
                    const c = co[i]; const x = c[0], y = c[1], z = c[2];
                    sx += x; sy += y; sz += z; s2 += x * x + y * y + z * z;
                    if (x < lx) lx = x; if (x > hx) hx = x;
                    if (y < ly) ly = y; if (y > hy) hy = y;
                    if (z < lz) lz = z; if (z > hz) hz = z;
                }
                const bx = (lx + hx) / 2, by = (ly + hy) / 2, bz = (lz + hz) / 2;
                let r2 = 0;
                for (let i = 0; i < co.length; i++) {
                    const c = co[i];
                    const dx = c[0] - bx, dy = c[1] - by, dz = c[2] - bz;
                    const d = dx * dx + dy * dy + dz * dz;
                    if (d > r2) r2 = d;
                }
                s = { co, n: co.length, sx, sy, sz, s2, bx, by, bz, r: Math.sqrt(r2) };
                sums.set(co, s);
                return s;
            };
            // ...AND THE SUMS RUN ON. A trajectory is appended to, so the totals
            // of the frames already counted carry over and only the new ones are
            // summarised. Anything else - a new frames array, a frame popped by
            // replaceFrame, a list that got shorter - starts again from zero.
            // The frames array is only ever replaced, emptied, popped or pushed
            // (grep `frames.`), so "same array, longer, last counted frame still
            // in place" means appended.
            const F = object.frames;
            let acc = object._statsAcc;
            const ok = acc && acc.frames === F && acc.n <= F.length
                && (acc.n === 0 || (F[acc.n - 1] && F[acc.n - 1].coords) === acc.lastCo);
            if (!ok) {
                acc = object._statsAcc = { frames: F, n: 0, live: [], lastCo: undefined,
                                           tx: 0, ty: 0, tz: 0, s2: 0, total: 0 };
            }
            for (let i = acc.n; i < F.length; i++) {
                const co = F[i] && F[i].coords;
                acc.lastCo = co;
                if (!co || !co.length) continue;
                const s = summaryOf(co);
                acc.live.push(s);
                acc.tx += s.sx; acc.ty += s.sy; acc.tz += s.sz; acc.s2 += s.s2; acc.total += s.n;
            }
            acc.n = F.length;
            const live = acc.live;
            const totalCount = acc.total, tx = acc.tx, ty = acc.ty, tz = acc.tz;
            let globalCenter = new Vec3(0, 0, 0);
            if (totalCount > 0) globalCenter = new Vec3(tx / totalCount, ty / totalCount, tz / totalCount);
            const gx = globalCenter.x, gy = globalCenter.y, gz = globalCenter.z;

            // spread: sum |p - c|^2 = sum|p|^2 - 2 c.sum p + N |c|^2, from the totals
            const cc = gx * gx + gy * gy + gz * gz;
            let sumDistSq = acc.s2 - 2 * (gx * tx + gy * ty + gz * tz) + totalCount * cc;
            if (sumDistSq < 0) sumDistSq = 0;

            // extent: exact, walking only frames whose bound can still win
            let maxDistSq = 0;
            const walk = (co) => {
                for (let i = 0; i < co.length; i++) {
                    const c = co[i];
                    const dx = c[0] - gx, dy = c[1] - gy, dz = c[2] - gz;
                    const d = dx * dx + dy * dy + dz * dz;
                    if (d > maxDistSq) maxDistSq = d;
                }
            };
            // 🔴 ...AND ON AN APPEND IT MAY BE GENEROUS BY UP TO 0.2%, NOT EXACT.
            // The farthest point from a MOVED centre needs every point again -
            // a trajectory's frames all reach about as far, so no bound prunes
            // them - and that was the last O(frames) cost of an add(): 2 ms at
            // 20,000 CA-only frames. Measured exactly once at a reference centre
            // (M), the farthest point is at most M + drift from the new one, and
            // the frames since are walked exactly; when the drift passes 0.1% of
            // M it is measured exactly again - and since the exact value is at
            // least M - drift, the answer is never more than 0.2% generous. Each add() moves the centre about
            // 1/N, so that is rare and grows rarer. Anything but an append - a
            // load, a pop, a new array - is exact, because `acc` starts over.
            const ref = acc.ref;
            const drift = ref ? Math.sqrt((gx - ref.cx) ** 2 + (gy - ref.cy) ** 2 + (gz - ref.cz) ** 2) : Infinity;
            if (ref && drift <= 0.001 * ref.M) {
                // M stays the exact farthest distance from the REFERENCE centre:
                // each frame is folded into it once, as it arrives.
                let m2 = ref.M * ref.M;
                for (let k = ref.n; k < live.length; k++) {
                    const co = live[k].co;
                    for (let i = 0; i < co.length; i++) {
                        const c = co[i];
                        const dx = c[0] - ref.cx, dy = c[1] - ref.cy, dz = c[2] - ref.cz;
                        const d = dx * dx + dy * dy + dz * dz;
                        if (d > m2) m2 = d;
                    }
                }
                ref.M = Math.sqrt(m2);
                ref.n = live.length;
                maxDistSq = (ref.M + drift) * (ref.M + drift);
            } else {
                const lastBest = object._extentSum;
                if (lastBest && live.includes(lastBest)) walk(lastBest.co);
                for (let k = 0; k < live.length; k++) {
                    const s = live[k];
                    if (s === lastBest) continue;
                    const dx = s.bx - gx, dy = s.by - gy, dz = s.bz - gz;
                    const ub = Math.sqrt(dx * dx + dy * dy + dz * dz) + s.r;
                    if (ub * ub <= maxDistSq) continue;
                    const before = maxDistSq;
                    walk(s.co);
                    if (maxDistSq > before) object._extentSum = s;
                }
                acc.ref = { cx: gx, cy: gy, cz: gz, M: Math.sqrt(maxDistSq), n: live.length };
            }
            const positionCount = totalCount;
            object.maxExtent = Math.sqrt(maxDistSq);
            // Calculate standard deviation: sqrt(mean of squared distances)
            object.stdDev = positionCount > 0 ? Math.sqrt(sumDistSq / positionCount) : 0;
            object.center = [globalCenter.x, globalCenter.y, globalCenter.z];
            if (moveCamera) {
                this.viewerState.center = { x: globalCenter.x, y: globalCenter.y, z: globalCenter.z };
            }
            object.totalPositions = totalCount;
            object.globalCenterSum = new Vec3(globalCenter.x * totalCount, globalCenter.y * totalCount, globalCenter.z * totalCount);
        },

        /**
         * The measurements a replaceFrame of the same molecule keeps: the centre
         * and spread as they were, the camera where it was, and the extent
         * widened - never narrowed - to reach every position of the new frame
         * from that held centre. Narrowing it would put the rebuild back on
         * every step that drew in, which is half the steps of anything moving.
         */
        _growHeldObjectStats(object, held) {
            const [cx, cy, cz] = held.center;
            let maxSq = held.maxExtent * held.maxExtent;
            const frame = object.frames[object.frames.length - 1];
            const co = frame && frame.coords;
            if (co) {
                for (let i = 0; i < co.length; i++) {
                    const dx = co[i][0] - cx, dy = co[i][1] - cy, dz = co[i][2] - cz;
                    const d = dx * dx + dy * dy + dz * dz;
                    if (d > maxSq) maxSq = d;
                }
            }
            // ...and when it does have to grow, it grows with a quarter to spare.
            // Growing to exactly what was reached rebuilt the mesh on every frame a
            // spreading structure went a hair further: measured on protein_fighter,
            // 7 of 20 spot checks through a fight and a knockout were rebuilds, each
            // for an extent a fraction of an Angstrom past the last (125.73 -> 125.85,
            // 135.74 -> 135.85), and not one was for anything else.
            const need = Math.sqrt(maxSq);
            object.center = held.center;
            object.maxExtent = need > held.maxExtent ? need * 1.25 : held.maxExtent;
        },

        _subsetFrames(object, keep) {
            const selectedIndices = keep;
            const selectedIndicesSet = new Set(keep);
            const out = [];
        // Extract all frames, not just the current one
        for (let frameIndex = 0; frameIndex < object.frames.length; frameIndex++) {
            const frame = object.frames[frameIndex];
            if (!frame || !frame.coords) {
                continue; // Skip invalid frames
            }

            // Resolve inherited plddt and PAE data before extracting
            const resolvedPlddt = this._resolvePlddtData(object, frameIndex);
            const resolvedPae = window.Heatmap ? window.Heatmap.resolveData(object, frameIndex) : null;

            // Use resolved data if available, otherwise use frame's own data
            const sourcePlddt = resolvedPlddt !== null ? resolvedPlddt : frame.plddts;
            const sourcePae = resolvedPae !== null ? resolvedPae : frame.pae;

            // Extract frame data for selected positions
            const extractedFrame = {
                coords: [],
                // the file this frame came from: a copy is the same frames
                // with fewer positions, so it is still that file's frame
                name: frame.name,
                chains: frame.chains ? [] : undefined,
                plddts: sourcePlddt ? [] : undefined,
                position_types: frame.position_types ? [] : undefined,
                position_names: frame.position_names ? [] : undefined,
                // a ligand atom's element, where the frame has it - a copy of
                // a ligand that lost this would lose its element colours and
                // its bond thresholds with it
                position_elements: frame.position_elements ? [] : undefined,
                residue_numbers: frame.residue_numbers ? [] : undefined,
                pae: undefined, // Will be handled separately
                bonds: undefined, // Will be handled separately
                // Keyed by position index, so a copy has to renumber it -
                // see _remapSidechains. Named here because this object is
                // built field by field and anything left out is dropped in
                // silence, which is how the copy came to have no side
                // chains at all. FILLED IN BELOW, once the coordinates
                // exist: the remap has to ask whether the COPY can build a
                // local frame at each anchor, and it cannot answer that
                // against coordinates that have not been extracted yet.
                sidechains: null,
            };

            // Extract data for each selected position
            for (const idx of selectedIndices) {
                if (idx >= 0 && idx < frame.coords.length) {
                    extractedFrame.coords.push(frame.coords[idx]);

                    if (frame.chains && idx < frame.chains.length) {
                        extractedFrame.chains.push(frame.chains[idx]);
                    }
                    if (sourcePlddt && idx < sourcePlddt.length) {
                        extractedFrame.plddts.push(sourcePlddt[idx]);
                    }
                    if (frame.position_types && idx < frame.position_types.length) {
                        extractedFrame.position_types.push(frame.position_types[idx]);
                    }
                    if (frame.position_names && idx < frame.position_names.length) {
                        extractedFrame.position_names.push(frame.position_names[idx]);
                    }
                    if (frame.position_elements && idx < frame.position_elements.length) {
                        extractedFrame.position_elements.push(frame.position_elements[idx]);
                    }
                    if (frame.residue_numbers && idx < frame.residue_numbers.length) {
                        extractedFrame.residue_numbers.push(frame.residue_numbers[idx]);
                    }
                }
            }

            extractedFrame.sidechains = this._remapSidechains(
                frame.sidechains, selectedIndices, frame.coords, extractedFrame.coords);
            extractedFrame.heavyAtoms = this._remapHeavyAtoms(frame.heavyAtoms, selectedIndices);

            // Filter PAE matrix if present (use resolved PAE data)
            // PAE can be Uint8Array (flattened, scaled x8) or 2D array (legacy)
            if (sourcePae) {
                const isUint8 = sourcePae instanceof Uint8Array;
                const is2DArray = Array.isArray(sourcePae) && sourcePae.length > 0 && Array.isArray(sourcePae[0]);
                const isFlatArray = Array.isArray(sourcePae) && sourcePae.length > 0 && !Array.isArray(sourcePae[0]);

                if (isUint8 || isFlatArray) {
                    // Uint8Array or flat array format: flattened N x N matrix
                    // Calculate N from the original PAE size
                    const originalN = Math.round(Math.sqrt(sourcePae.length));
                    const newN = selectedIndices.length;

                    // Create new flattened PAE array for extracted selection
                    const newPAE = new Uint8Array(newN * newN);

                    for (let i = 0; i < newN; i++) {
                        for (let j = 0; j < newN; j++) {
                            const originalI = selectedIndices[i];
                            const originalJ = selectedIndices[j];

                            // Bounds check
                            if (originalI < originalN && originalJ < originalN) {
                                const originalIdx = originalI * originalN + originalJ;
                                newPAE[i * newN + j] = sourcePae[originalIdx];
                            } else {
                                newPAE[i * newN + j] = 0; // Default value
                            }
                        }
                    }

                    extractedFrame.pae = newPAE;
                } else if (is2DArray) {
                    // Legacy 2D array format
                    const newPAE = [];
                    for (let i = 0; i < selectedIndices.length; i++) {
                        const row = [];
                        for (let j = 0; j < selectedIndices.length; j++) {
                            const originalI = selectedIndices[i];
                            const originalJ = selectedIndices[j];
                            if (originalI < sourcePae.length && originalJ < sourcePae[originalI].length) {
                                row.push(sourcePae[originalI][originalJ]);
                            } else {
                                row.push(0); // Default value if out of bounds
                            }
                        }
                        newPAE.push(row);
                    }
                    extractedFrame.pae = newPAE;
                }
            }

            // Filter bonds if present
            if (frame.bonds && Array.isArray(frame.bonds) && frame.bonds.length > 0) {
                const selectedIndicesSet = new Set(selectedIndices);
                // Create mapping from original indices to new indices
                const indexMap = new Map();
                for (let newIdx = 0; newIdx < selectedIndices.length; newIdx++) {
                    indexMap.set(selectedIndices[newIdx], newIdx);
                }

                // Extract bonds where both endpoints are in selection
                const extractedBonds = [];
                for (const [idx1, idx2] of frame.bonds) {
                    if (selectedIndicesSet.has(idx1) && selectedIndicesSet.has(idx2)) {
                        const newIdx1 = indexMap.get(idx1);
                        const newIdx2 = indexMap.get(idx2);
                        extractedBonds.push([newIdx1, newIdx2]);
                    }
                }
                if (extractedBonds.length > 0) {
                    extractedFrame.bonds = extractedBonds;
                }
            }

            out.push(extractedFrame);
        }
            return out;
        },

        _extractSelection() {
            // Check if we have a current object and frame
            if (!this.currentObjectName) {
                console.warn("No object loaded. Cannot extract selection.");
                return null;
            }

            const object = this.objectsData[this.currentObjectName];
            if (!object || !object.frames || object.frames.length === 0) {
                console.warn("No frames available. Cannot extract selection.");
                return null;
            }

            // Use first frame to determine selection (selection is frame-independent)
            const firstFrame = object.frames[0];
            if (!firstFrame || !firstFrame.coords) {
                console.warn("First frame has no coordinates. Cannot extract selection.");
                return null;
            }

            // THE SELECTION, and only the selection. Copy used to fall back to
            // the selection model and then to visiblePositions, so with nothing
            // selected it silently extracted whatever happened to be on screen -
            // an "extract" that quietly copied the whole structure. Selection
            // and visibility are separate concepts now (a drag selects and
            // leaves visibility alone), so falling back from one to the other
            // cannot be right. No selection means nothing to copy.
            const selectedPositions = (this.residueSelection && this.residueSelection.size > 0)
                ? new Set(this.residueSelection)
                : new Set();

            if (selectedPositions.size === 0) {
                console.warn("Nothing selected - select a region in the sequence view first.");
                return null;
            }

            // Convert to sorted array for consistent ordering
            const selectedIndices = Array.from(selectedPositions).sort((a, b) => a - b);

            // Generate object name with chain ranges: name_A1-100_B10-20 or name_A_B (if entire chains)
            const baseName = this.currentObjectName;

            // Group selected positions by chain and find position index ranges (use first frame for naming)
            const chainRanges = new Map(); // chain -> {min, max, selectedCount, totalCount}

            // First, count total positions per chain in original frame
            const chainTotalCounts = new Map(); // chain -> total position count
            if (firstFrame.chains) {
                for (let i = 0; i < firstFrame.chains.length; i++) {
                    const chain = firstFrame.chains[i];
                    chainTotalCounts.set(chain, (chainTotalCounts.get(chain) || 0) + 1);
                }
            }

            // Then, count selected positions per chain and find ranges
            const chainSelectedCounts = new Map(); // chain -> selected position count
            if (firstFrame.chains && firstFrame.residue_numbers) {
                for (const idx of selectedIndices) {
                    if (idx < firstFrame.chains.length && idx < firstFrame.residue_numbers.length) {
                        const chain = firstFrame.chains[idx];
                        const resIdx = firstFrame.residue_numbers[idx];

                        chainSelectedCounts.set(chain, (chainSelectedCounts.get(chain) || 0) + 1);

                        if (!chainRanges.has(chain)) {
                            chainRanges.set(chain, { min: resIdx, max: resIdx });
                        } else {
                            const range = chainRanges.get(chain);
                            range.min = Math.min(range.min, resIdx);
                            range.max = Math.max(range.max, resIdx);
                        }
                    }
                }
            }

            // Build name with chain ranges (or just chain IDs if entire chains are selected)
            let extractName = baseName;
            if (chainRanges.size > 0) {
                const chainParts = [];
                // Sort chains for consistent ordering
                const sortedChains = Array.from(chainRanges.keys()).sort();
                for (const chain of sortedChains) {
                    const range = chainRanges.get(chain);
                    const selectedCount = chainSelectedCounts.get(chain) || 0;
                    const totalCount = chainTotalCounts.get(chain) || 0;

                    // If entire chain is selected, just use chain ID
                    if (selectedCount === totalCount && totalCount > 0) {
                        chainParts.push(chain);
                    } else {
                        // Partial selection, use range format
                        chainParts.push(`${chain}${range.min}-${range.max}`);
                    }
                }
                extractName = `${baseName}_${chainParts.join('_')}`;
            } else {
                // Fallback if no chain/position info
                extractName = `${baseName}_extracted`;
            }

            // Ensure unique name
            let originalExtractName = extractName;
            let extractCounter = 1;
            while (this.objectsData[extractName] !== undefined) {
                extractName = `${originalExtractName}_${extractCounter}`;
                extractCounter++;
            }

            // Create new object
            this.addObject(extractName);

            // the frames themselves, built by the shared subset builder
            for (const extractedFrame of this._subsetFrames(object, selectedIndices)) {
                this.addFrame(extractedFrame, extractName);
            }

            // ...and the display state that goes with those positions: which
            // of them show a side chain or a base, their colours, and the
            // contacts between them. Frames carry coordinates; this carries
            // the pose.
            this._remapObjectState(object, this.objectsData[extractName], selectedIndices);

            // Extract MSA data for selected positions if MSA exists
            if (object.msa && object.msa.msasBySequence && object.msa.chainToSequence) {
                const extractedObject = this.objectsData[extractName];
                if (extractedObject) {
                    // Extract MSA data for the selected positions
                    if (window.MSA && typeof window.MSA.extractSubset === 'function') {
                        // Extract MSA data for the selected positions using the new module
                        window.MSA.extractSubset(object, extractedObject, firstFrame, selectedIndices);
                    }
                }
            }

            this._showObject(extractName);
            return extractName;
        },

        /**
         * PUT AN OBJECT ON SCREEN, whole: switch to it, load its first frame,
         * and bring everything that has its own copy of the data along - the
         * PAE panel, the scatter plot, the object dropdown, the sequence strip.
         *
         * Lifted out of extractSelection so Cut can end the same way. Cut makes
         * the copy, goes BACK to the source to take the residues out of it, and
         * has to land on the new object afterwards; without this it would be a
         * second copy of a dozen lines that were already easy to get wrong.
         */
        _showObject(name) {
            // synchronous: sets currentObjectName, leaves overlay mode if it is
            // on, and invalidates the caches
            this._switchToObject(name);
            this.setFrame(0);
            // The PAE renderer keeps its own copy of the matrix, so it is told
            // rather than left to notice.
            const obj = this.objectsData[name];
            if (window.Heatmap && obj) window.Heatmap.updateFrame(this, obj, 0);
            if (this.heatmapRenderer && this.heatmapRenderer.render) this.heatmapRenderer.render();
            this.updateScatterContainerVisibility();
            if (this.objectSelect) this.objectSelect.value = name;
            // everything visible, since nothing here has been hidden yet
            this.setVisibility({
                positions: new Set(), chains: new Set(), heatmapBoxes: [],
                visibilityMode: 'default',
            });
            // DROP THE SELECTION. It holds position indices into the object
            // that was current when the drag happened, and a different object
            // is current now - the same indices name different residues there,
            // or none at all. Carrying it over made a second Copy extract a
            // slice of the first copy rather than the region the user could
            // see highlighted.
            this.clearResidueSelection();
            this.updateUIControls();
            if (typeof window !== 'undefined' && window.SEQ && window.SEQ.buildView) {
                window.SEQ.buildView();
            }
        },

        /**
         * CUT: the copy Copy makes, minus the residues from where they came.
         *
         * Not a button that presses the other two, because the order is the
         * whole difficulty. Copy switches to the new object, and Delete works
         * on whatever is current - so pressing them in sequence deletes the
         * copy out of itself and leaves the original untouched, which is the
         * opposite of a cut. This goes back to the source with the selection it
         * had, takes them out there, and then lands on the piece that was cut.
         *
         * @returns {object|null} {name, removed} or null if there was nothing
         *          to cut
         */
        _cutSelection() {
            const src = this.currentObjectName;
            const sel = (this.residueSelection && this.residueSelection.size)
                ? new Set(this.residueSelection) : null;
            if (!src || !sel) {
                console.warn('Nothing selected - nothing to cut.');
                return null;
            }
            const made = this._extractSelection();
            if (!made) return null;
            // ...back to where they came from, with the selection that named
            // them, and out
            this._switchToObject(src);
            this.setResidueSelection(sel);
            const removed = this._deleteSelection() ? sel.size : 0;
            this._showObject(made);
            return { name: made, removed };
        },
        /**
         * Merge a range of frames into a single coordinate/property set with frameIdMap tracking.
         * This is the SINGLE SOURCE OF TRUTH for frame merging logic.
         * Used by both toggleOverlay() and addFrame() to ensure consistent behavior.
         *
         * @param {Object} object - The object containing frames to merge
         * @param {number} startFrame - Starting frame index (0-based)
         * @param {number} endFrame - Ending frame index (inclusive)
         * @returns {Object} Merged data object with coords, plddts, chains, frameIdMap, autoColor, etc.
         */
        _mergeFrameRange(object, startFrame, endFrame) {
            if (!object || object.frames.length === 0) {
                return null;
            }

            // Validate frame range
            startFrame = Math.max(0, startFrame);
            endFrame = Math.min(object.frames.length - 1, endFrame);

            if (startFrame > endFrame) {
                return null;
            }

            // Determine auto color mode based on first frame characteristics
            let autoColor = 'rainbow';  // Default
            const firstFrame = object.frames[0];
            if (firstFrame) {
                const firstFrameChains = firstFrame.chains || [];
                const uniqueFirstChains = new Set(firstFrameChains);
                const hasFirstPAE = firstFrame.pae && firstFrame.pae.length > 0;

                if (hasFirstPAE) {
                    autoColor = 'plddt';
                } else if (uniqueFirstChains.size > 1) {
                    autoColor = 'chain';
                } else {
                    autoColor = 'rainbow';
                }
            }

            // Initialize merge arrays
            const mergedCoords = [];
            const mergedPlddts = [];
            const mergedChains = [];
            const mergedPositionTypes = [];
            const mergedPositionNames = [];
            // ligand atom elements, blank-filled for the frames that have
            // none so the merged array stays in step with the coordinates
            const mergedPositionElements = [];
            const mergedResidueNumbers = [];
            const mergedBonds = [];
            const frameIdMap = [];
            // Nucleic base geometry. Frames that repeat the previous frame's
            // value carry none (Python delta-encodes it), so fall back to the
            // last one seen and then to the object-level copy; frames with no
            // base geometry at all contribute zero rows, which the cartoon
            // reads as "estimate this one".

            // Merge all frames in the range
            for (let frameIdx = startFrame; frameIdx <= endFrame; frameIdx++) {
                const frame = object.frames[frameIdx];
                if (!frame) continue;

                const frameCoords = frame.coords || [];
                const frameBonds = frame.bonds || [];
                const frameChains = frame.chains || Array(frameCoords.length).fill('A');
                const atomOffset = mergedCoords.length;
                const frameAtomCount = frameCoords.length;

                // Merge coords and build frameIdMap
                for (let i = 0; i < frameAtomCount; i++) {
                    mergedCoords.push(frameCoords[i]);
                    frameIdMap.push(frameIdx);
                }

                // Merge data fields - always create arrays with frameAtomCount elements
                const plddts = frame.plddts && frame.plddts.length === frameAtomCount ?
                    frame.plddts : Array(frameAtomCount).fill(50.0);
                const positionTypes = frame.position_types && frame.position_types.length === frameAtomCount ?
                    frame.position_types : Array(frameAtomCount).fill('P');
                const positionNames = frame.position_names && frame.position_names.length === frameAtomCount ?
                    frame.position_names : Array(frameAtomCount).fill('UNK');
                const residueNumbers = frame.residue_numbers && frame.residue_numbers.length === frameAtomCount ?
                    frame.residue_numbers : Array.from({ length: frameAtomCount }, (_, i) => i + 1);

                // ONE AT A TIME, not spread: `out.push(...src)` passes every
                // element as an argument and blows the stack between 100k and
                // 125k of them. A capsid overlaid on itself reaches that on its
                // own, and the failure is a thrown RangeError in the middle of
                // a load, not a slow frame.
                const append = (out, src) => {
                    for (let k = 0; k < src.length; k++) out.push(src[k]);
                };
                append(mergedPlddts, plddts);
                append(mergedPositionTypes, positionTypes);
                append(mergedPositionNames, positionNames);
                append(mergedPositionElements, (frame.position_elements
                    && frame.position_elements.length === frameAtomCount
                    ? frame.position_elements : Array(frameAtomCount).fill('')));
                append(mergedResidueNumbers, residueNumbers);

                // Preserve original chain IDs from this frame
                for (let i = 0; i < frameAtomCount; i++) {
                    mergedChains.push(frameChains[i] || 'A');
                }

                // Merge bonds with adjusted indices
                for (let i = 0; i < frameBonds.length; i++) {
                    const bond = frameBonds[i];
                    mergedBonds.push([bond[0] + atomOffset, bond[1] + atomOffset]);
                }
            }

            // Recalculate autoColor based on MERGED chains, not just first frame
            // This ensures multi-chain structures are properly colored by chain in overlay mode
            const uniqueMergedChains = new Set(mergedChains);
            const hasFirstPAE = firstFrame?.pae && firstFrame.pae.length > 0;

            if (hasFirstPAE) {
                autoColor = 'plddt';
            } else if (uniqueMergedChains.size > 1) {
                autoColor = 'chain';
            } else {
                autoColor = 'rainbow';
            }

            // Return merged data object
            return {
                coords: mergedCoords,
                plddts: mergedPlddts,
                chains: mergedChains,
                position_types: mergedPositionTypes,
                position_names: mergedPositionNames,
                position_elements: mergedPositionElements,
                residue_numbers: mergedResidueNumbers,
                // NO PAE ACROSS FRAMES. A matrix is a square over one
                // structure's residues, and an overlay holds several frames of
                // it at once; there is no such thing over the lot. This read
                // `this.pae`, which nothing has ever assigned - a dead
                // reference that reads as if the renderer kept one.
                pae: null,
                bonds: mergedBonds.length > 0 ? mergedBonds : null,
                frameIdMap: frameIdMap,
                autoColor: autoColor,
                startFrame: startFrame,
                endFrame: endFrame
            };
        },

        /**
         * ONE OBJECT'S FRAME, WITH EVERYTHING IT INHERITS RESOLVED.
         *
         * A frame stores only what changed: plddts, PAE and bonds may live on
         * the object or on an earlier frame instead. Both the single-object
         * load and the multi-object merge need the resolved article, so it is
         * built in one place.
         */
        _resolvedFrame(object, frameIndex) {
            const data = object?.frames?.[frameIndex];
            if (!data) return null;
            const resolvedPlddt = this._resolvePlddtData(object, frameIndex);
            const resolvedPae = window.Heatmap ? window.Heatmap.resolveData(object, frameIndex)
                : (data.pae || null);
            const resolved = {
                ...data,
                plddts: resolvedPlddt ?? data.plddts ?? null,
                pae: resolvedPae !== null ? resolvedPae : data.pae,
                // THE FRAME'S OWN BONDS COME FIRST. This asked the object
                // and nothing else, so the frame's list - the one _subsetFrames
                // renumbers when a Cut or a Delete rewrites the positions - was
                // never read: after cutting a chain out, the object still held
                // the bonds of the structure that was there before, and every
                // ligand in what was left drew as loose atoms with its sticks
                // either gone or joining the wrong pair. The object's list
                // stays as the fallback for frames that carry none of their
                // own, which is most of a trajectory.
                bonds: (data.bonds && data.bonds.length) ? data.bonds
                    : (object.bonds || null)
            };
            return object.alignTransform ? this._transformedFrame(resolved, object.alignTransform)
                : resolved;
        },


        /**
         * The frame an object is PARKED ON - live for the current object,
         * saved for every other. Read by the merge and by the aligner, which
         * must agree: aligning a trajectory on frame 12 and drawing frame 0
         * would superpose one thing and show another.
         */
        _parkedFrameIndex(name) {
            const object = this.objectsData?.[name];
            if (!object || !object.frames?.length) return -1;
            // 🔴 EVERY DRAWN OBJECT FOLLOWS THE ONE TIMELINE, through its own
            // policy. This read each non-edited object's SAVED frame, which
            // never advances - so playing a 100-frame trajectory beside a
            // 20-frame one left the second frozen on frame 0 for the whole
            // run, and the two objects were on screen together saying nothing
            // about each other. `this.currentFrame` is the position; see
            // _frameForObject for what each object makes of it.
            const t = this.currentFrame >= 0 ? this.currentFrame : 0;
            return this._frameForObject(name, t);
        },


        /**
         * SEVERAL OBJECTS AS ONE COORDINATE ARRAY.
         *
         * The overlay merges the frames of one object (_mergeFrameRange); this
         * merges the current frame of several objects, and the two are
         * deliberately the same shape. Downstream nothing knows the difference:
         * one array of positions, one bond list with the indices offset, and a
         * map saying where each position came from - handed to the cartoon as a
         * bonding group, exactly as frameIdMap is, so nothing joins across
         * sources.
         *
         * That the merge is real and not a composite is what buys shadowing,
         * depth sorting, picking and both GPU paths with no new code. The price
         * is that ONE style draws the lot; see docs/MULTI_OBJECT_PLAN.md.
         *
         * @param {string[]} names - objects to merge, in drawing order
         * @returns {Object|null} merged data, plus sourceIdMap (position ->
         *   index into sourceNames), sourceNames and sourceOffsets
         */
        _mergeObjects(names) {
            const list = (names || []).filter(
                n => this.objectsData?.[n]?.frames?.length);
            if (!list.length) return null;

            const coords = [];
            const plddts = [];
            const chains = [];
            const positionTypes = [];
            const positionNames = [];
            const positionElements = [];
            const residueNumbers = [];
            const bonds = [];
            const sourceIdMap = [];
            const sourceOffsets = [];
            const sourceNames = [];
            // ...and which frame each was taken from, so the colour hierarchy
            // can ask a source's OWN frame for a frame-level colour
            const sourceFrames = [];
            const sourceAutoColors = [];
            const sideRows = [];
            const heavyRows = [];
            let firstPae;

            for (const name of list) {
                const object = this.objectsData[name];
                // The frame each object is PARKED ON. The current object's is
                // live in this.currentFrame; every other object's was saved
                // when it was switched away from.
                const frameIdx = this._parkedFrameIndex(name);
                if (frameIdx < 0) continue;

                const frame = this._resolvedFrame(object, frameIdx);
                if (!frame) continue;

                const fc = frame.coords || [];
                const n = fc.length;
                if (!n) continue;

                const offset = coords.length;
                const src = sourceNames.length;
                sourceNames.push(name);
                sourceOffsets.push(offset);
                sourceFrames.push(frameIdx);

                const fill = (arr, fallback) => (arr && arr.length === n) ? arr : fallback();
                // APPENDED ONE AT A TIME, not spread. `out.push(...src)` passes
                // every element as an argument and blows the stack somewhere
                // between 100k and 125k of them - which a capsid or a ribosome
                // reaches on its own, and this is the path that puts two of
                // them in one array. Measured: 100,000 fine, 125,000 throws.
                const append = (out, src) => {
                    for (let k = 0; k < src.length; k++) out.push(src[k]);
                };
                const fChains = fill(frame.chains, () => Array(n).fill('A'));

                for (let i = 0; i < n; i++) {
                    coords.push(fc[i]);
                    sourceIdMap.push(src);
                    chains.push(fChains[i] || 'A');
                }
                append(plddts, fill(frame.plddts, () => Array(n).fill(50.0)));
                append(positionTypes, fill(frame.position_types, () => Array(n).fill('P')));
                append(positionNames, fill(frame.position_names, () => Array(n).fill('UNK')));
                append(positionElements, fill(frame.position_elements, () => Array(n).fill('')));
                append(residueNumbers, fill(frame.residue_numbers,
                    () => Array.from({ length: n }, (_, i) => i + 1)));

                for (const b of (frame.bonds || [])) {
                    bonds.push([b[0] + offset, b[1] + offset]);
                }
                sideRows.push({ table: frame.sidechains || null, offset });
                heavyRows.push({ heavy: frame.heavyAtoms || null, offset, name });
                if (firstPae === undefined) firstPae = frame.pae || null;
                // EACH OBJECT RESOLVES ITS OWN AUTO COLOUR, from its own
                // chains and its own PAE - a monomer rainbows, a complex
                // colours by chain, a predicted model by confidence, exactly
                // as each would on its own. One answer for the whole merge
                // made a dimer beside a monomer look like neither.
                const ownChains = new Set(fChains);
                sourceAutoColors.push(
                    (frame.pae && frame.pae.length) ? 'plddt'
                        : (ownChains.size > 1 ? 'chain' : 'rainbow'));
            }

            if (!coords.length) return null;

            // PAE is a matrix over ONE structure's residues; there is no such
            // thing across two. Kept when a single object is merged so that
            // path stays identical to loading it on its own, dropped otherwise
            // rather than quietly indexed into the wrong rows.
            const pae = (sourceNames.length === 1) ? (firstPae || null) : null;

            let autoColor;
            if (pae && pae.length > 0) autoColor = 'plddt';
            else if (new Set(chains).size > 1) autoColor = 'chain';
            else autoColor = 'rainbow';

            return {
                coords,
                plddts,
                chains,
                position_types: positionTypes,
                position_names: positionNames,
                position_elements: positionElements,
                residue_numbers: residueNumbers,
                pae,
                bonds: bonds.length > 0 ? bonds : null,
                sidechains: this._mergeSidechainTables(sideRows),
                heavyAtoms: (typeof this._mergeHeavyAtoms === 'function') ? this._mergeHeavyAtoms(heavyRows) : null,
                sourceIdMap,
                sourceNames,
                sourceOffsets,
                sourceFrames,
                sourceAutoColors,
                autoColor
            };
        },

        _mergeHeavyAtoms(parts) {
            const live = parts.filter(p => p.heavy && p.heavy.coords && p.heavy.owners && p.heavy.owners.length);
            if (!live.length) return null;
            if (live.length === 1 && live[0].offset === 0) return live[0].heavy;
            let total = 0;
            for (const p of live) total += p.heavy.owners.length;
            const coords = new Float32Array(total * 3);
            const owners = new Int32Array(total);
            const chainNames = [];
            const chainMap = new Map();
            const multi = parts.length > 1;
            const remapTables = [];
            for (const p of live) {
                const srcNames = p.heavy.chainNames || [];
                const cidRemap = new Int32Array(Math.max(1, srcNames.length));
                for (let ci = 0; ci < cidRemap.length; ci++) {
                    const base = srcNames[ci] !== undefined ? srcNames[ci] : 'A';
                    const key = multi ? `${p.name}:${base}` : base;
                    let mapped = chainMap.get(key);
                    if (mapped === undefined) {
                        mapped = chainNames.length;
                        chainNames.push(key);
                        chainMap.set(key, mapped);
                    }
                    cidRemap[ci] = mapped;
                }
                remapTables.push(cidRemap);
            }
            const chains = (chainNames.length > 65535) ? new Uint32Array(total) : new Uint16Array(total);
            let cursor = 0;
            for (let pi = 0; pi < live.length; pi++) {
                const h = live[pi].heavy;
                const m = h.owners.length;
                coords.set(h.coords.subarray(0, m * 3), cursor * 3);
                const cidRemap = remapTables[pi];
                const off = live[pi].offset;
                for (let k = 0; k < m; k++) {
                    owners[cursor + k] = h.owners[k] + off;
                    const oc = h.chains ? h.chains[k] : 0;
                    chains[cursor + k] = oc < cidRemap.length ? cidRemap[oc] : 0;
                }
                cursor += m;
            }
            return { coords, owners, chains, chainNames };
        },

        /**
         * The side tables of the merged objects, concatenated.
         *
         * Every index in a table is relative to its own object: `pos` and
         * `frameOf` are positions, `bonds` and `toBackbone` are ROWS of the
         * table itself. Both get their own offset. Without this a merged view
         * would grow side chains on the wrong residues rather than none.
         *
         * @param {Array<{table: Object|null, offset: number}>} parts
         */
        _mergeSidechainTables(parts) {
            const live = parts.filter(p => p.table && p.table.pos && p.table.pos.length);
            if (!live.length) return null;
            if (live.length === 1 && live[0].offset === 0) return live[0].table;

            const pos = []; const frameOf = []; const coef = [];
            const bonds = []; const toBackbone = []; const onBackbone = [];
            const names = []; const elements = [];
            let rowBase = 0;
            for (const { table, offset } of live) {
                const rows = table.pos.length;
                for (let i = 0; i < rows; i++) {
                    pos.push(table.pos[i] + offset);
                    frameOf.push(table.frameOf[i] + offset);
                    onBackbone.push(table.onBackbone ? table.onBackbone[i] : 0);
                    names.push(table.names[i]);
                    elements.push(table.elements[i]);
                }
                for (let i = 0; i < table.coef.length; i++) coef.push(table.coef[i]);
                for (let i = 0; i < table.bonds.length; i++) bonds.push(table.bonds[i] + rowBase);
                for (let i = 0; i < table.toBackbone.length; i++) {
                    toBackbone.push(table.toBackbone[i] + rowBase);
                }
                rowBase += rows;
            }
            return {
                pos: new Int32Array(pos),
                frameOf: new Int32Array(frameOf),
                coef: new Float32Array(coef),
                bonds: new Int32Array(bonds),
                toBackbone: new Int32Array(toBackbone),
                names,
                elements,
                onBackbone: new Uint8Array(onBackbone)
            };
        },
    },
});
}());
