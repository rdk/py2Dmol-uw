// ============================================================================
// src/parts/coords.js
// -------------------
// AI Context: COORDINATE & FRAME INGESTION (a part of Pseudo3DRenderer)
// _materialiseSidechains, _loadDataIntoRenderer, setCoords, and _loadFrameData.
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'coords',
    proto: {
        /**
         * SIDE CHAINS BECOME LIGAND POSITIONS.
         *
         * The atoms arrive as a side table of local-frame coefficients (see
         * buildSidechainTable in src/io/parse.js) which no hot path reads. When a
         * residue is switched on, its atoms are materialised here into ordinary
         * positions of type 'L' with ordinary bonds between them - which is to
         * say, into a ligand. Everything downstream then works with no new code
         * at all: both styles draw them, both depth-sort them correctly against
         * the backbone, picking and selection reach them, and the cartoon draws
         * them as the same sticks it gives a real ligand.
         *
         * They are APPENDED, never inserted. Every position index already in
         * use - selection sets, colour overrides, sse overrides, PAE rows,
         * the sequence strip - keeps its meaning, and a trailing run of 'L'
         * positions is what a file with ligands in it looks like anyway.
         *
         * Coordinates are rebuilt in the file's own frame here, which is exact
         * for the tube style. The cartoon moves its backbone after this point
         * (sheet projection, flattening) and re-derives them from the moved
         * positions - see the side-chain pass in cartoon/geom.js.
         *
         * @returns {object} a NEW data object with the atoms appended; `data`
         *   itself is left alone. The visibility sets are the exception - they
         *   outlive the frame load and are updated in place, both to drop a
         *   previous pass's indices and to follow the residues switched on.
         */
        _materialiseSidechains(data) {
            const sc = data.sidechains;
            // in merged indices when several objects are on screen
            const show = this.shownSidechainSet();
            this.sidechainMap = null;
            // Drop anything a PREVIOUS materialisation added. Visibility sets
            // outlive a frame load, so turning side chains off would otherwise
            // leave indices in them that now point past the end of the
            // coordinate array - and those get saved into the object's
            // visibilityState and carried forward.
            //
            // THE SELECTION IS ONE OF THOSE SETS. A click in the 3D view can
            // land on a side-chain atom, which selects an APPENDED index; hide
            // the side chains and that index points past the end. Everything
            // that reads the selection then asks about a position that no
            // longer exists - the panel's toggles tally it as not-visible and
            // the main chain read as half hidden the moment side chains went.
            const nBase = data.coords.length;
            for (const set of [this.visiblePositions, this.residueSelection,
                this.visibilityModel && this.visibilityModel.positions]) {
                if (!set) continue;
                for (const i of set) if (i >= nBase) set.delete(i);
            }
            // ...and any bond a previous materialisation added. This is not
            // belt and braces: setCoords PERSISTS the bond list onto the object
            // (`objectsData[name].bonds = bonds`) and _loadFrameData reads it
            // back, so without this each show appends to the previous show's
            // list. Hiding leaves those bonds behind - harmlessly, since they
            // are then out of range and skipped - and showing again brings them
            // back into range pointing at DIFFERENT atoms, which draws bonds
            // between unrelated side chains. That is the show/hide/show
            // corruption.
            //
            // The test is exact rather than a guess: a frame's own bonds cannot
            // reference a position the frame does not have, so anything
            // touching an index at or past nBase came from a previous pass.
            let bonds = data.bonds || null;
            if (bonds && bonds.some(([a, b]) => a >= nBase || b >= nBase)) {
                bonds = bonds.filter(([a, b]) => a < nBase && b < nBase);
                data = { ...data, bonds };
            }
            if (!sc || !show || !show.size || !sc.pos.length) return data;
            const localFrame = window.py2dmolCartoon && window.py2dmolCartoon.localFrame;
            if (!localFrame) return data;

            const n = data.coords.length;
            const at = (i) => ({ x: data.coords[i][0], y: data.coords[i][1], z: data.coords[i][2] });
            const fr = [0, 0, 0, 0, 0, 0, 0, 0, 0];
            const frames = new Map();
            // A NUCLEIC TRACE STEPS FURTHER. localFrame's default range is the
            // peptide's, and a base rebuilt through it lands nowhere: the frame
            // fails, the atom is dropped, and the table looks empty. Same range
            // the table was BUILT with, or the coefficients mean something else
            // here than they did there.
            const C0 = window.py2dmolCartoon;
            const nucLo = C0 && C0.NUCLEIC_STEP_MIN;
            const nucHi = C0 && C0.NUCLEIC_STEP_MAX;
            // THE TYPES OF THE FRAME BEING MATERIALISED, not the renderer's.
            //
            // this.positionTypes still describes the array that is being
            // REPLACED - setCoords has not run yet - so on any load that
            // changes the shape of the array it answers about the wrong
            // structure. Leaving Multi with a nucleic object on screen is that
            // case: the types were the merged array's, so index 3 of the RNA
            // read as some protein residue of the object beside it, the base
            // was rebuilt through the peptide's step range, localFrame failed
            // for every one of them, and all 347 atoms were dropped in
            // silence - the bases the user had just switched to full atoms
            // simply were not drawn.
            //
            // The frame carries its own types, exactly as long as its
            // coordinates. There is nothing to be out of step with.
            const posTypes = data.position_types || this.positionTypes || [];
            const frameAt = (i) => {
                if (!frames.has(i)) {
                    const nuc = posTypes[i] === 'D' || posTypes[i] === 'R';
                    const ok = nuc
                        ? localFrame(at, n, i, fr, null, nucLo, nucHi)
                        : localFrame(at, n, i, fr, null);
                    frames.set(i, ok ? fr.slice() : null);
                }
                return frames.get(i);
            };

            // EVERY per-position array has to grow together. setCoords feeds
            // each one through _setDataField, which silently replaces an array
            // whose length does not match the coordinate count with a default -
            // it does not warn, and it does not fail. Missing plddts that way
            // filled every position with 50, the low-confidence band, and an
            // AlphaFold model turned entirely red the moment a side chain was
            // shown. The ones here are exactly the ones _setDataField handles;
            // adding another there means adding it here.
            const coords = data.coords.slice();
            const types = (data.position_types || []).slice();
            const chains = (data.chains || []).slice();
            const names = (data.position_names || []).slice();
            const numbers = (data.residue_numbers || []).slice();
            // Only present where a ligand was loaded. Left empty otherwise
            // rather than grown to the coordinate count: _setDataField would
            // take a short array for a missing one and fill in the default,
            // which is the same blank.
            const atomEls = (data.position_elements || []).slice();
            const plddts = data.plddts ? data.plddts.slice() : null;
            const bondsOut = (data.bonds || []).slice();
            // position index -> {anchor, cx, cy, cz}, so the cartoon can put
            // these back where the flattened backbone actually is
            const map = new Map();
            const idxOf = new Map();       // table row -> new position index

            for (let k = 0; k < sc.pos.length; k++) {
                const owner = sc.pos[k];
                if (!show.has(owner)) continue;
                const anchor = sc.frameOf[k];
                // ANCHOR -1: the coefficients are a plain offset from the
                // owner's own position, in world axes, because the structure
                // this row belongs to cannot build a local frame at all.
                // `localFrame` needs a residue before and two after (see its
                // 1 <= i <= n-3 guard) and an unbroken chain through them, so a
                // copy of one residue, or of anything under four, or of runs
                // with gaps between them, has no frame anywhere. The offsets
                // are baked at copy time, where the frame still existed.
                //
                // What this costs is the only thing the frame buys: these
                // atoms do not follow the backbone when a sheet is flattened.
                // A structure too short to be framed is also too short to be
                // flattened, so there is nothing to follow.
                const f = anchor >= 0 ? frameAt(anchor) : null;
                if (anchor >= 0 && !f) continue;
                const o = at(anchor >= 0 ? anchor : owner);
                const cx = sc.coef[k * 3], cy = sc.coef[k * 3 + 1], cz = sc.coef[k * 3 + 2];
                const idx = coords.length;
                coords.push(f ? [
                    o.x + f[0] * cx + f[3] * cy + f[6] * cz,
                    o.y + f[1] * cx + f[4] * cy + f[7] * cz,
                    o.z + f[2] * cx + f[5] * cy + f[8] * cz,
                ] : [o.x + cx, o.y + cy, o.z + cz]);
                types.push('L');
                chains.push(chains[owner] !== undefined ? chains[owner] : '');
                names.push(names[owner] !== undefined ? names[owner] : '');
                numbers.push(numbers[owner] !== undefined ? numbers[owner] : 0);
                // The table knows this atom's name and element; the arrays are
                // where every other consumer looks for them. The NAME is
                // dropped from a saved table and nothing draws with it.
                // 🔴 THE ELEMENT IS NOT, AND THE COMMENT THAT USED TO STAND
                // HERE WAS WRONG: it said a reloaded session colours from
                // `sidechainMap.el` instead, "which is where it always came
                // from" - and that field is filled from `sc.elements`, two
                // lines below, so dropping the array emptied both and a
                // reloaded session drew every side chain flat. See
                // trimSidechainTable for the measurement.
                if (atomEls.length) atomEls.push((sc.elements && sc.elements[k]) || '');
                // pLDDT is a per-RESIDUE confidence, so an atom of that residue
                // carries the residue's own value - which also keeps a side
                // chain the same colour as the backbone it grows out of.
                if (plddts) plddts.push(plddts[owner] !== undefined ? plddts[owner] : 50);
                // el: the atom's ELEMENT, carried so a bond can be coloured by
                // what it joins. Nothing else knows it - the side-chain table
                // has it, but by the time a segment is coloured the table row
                // is long gone and only the position index remains.
                map.set(idx, { anchor, cx, cy, cz, owner,
                    el: (sc.elements && sc.elements[k]) || '',
                    // a backbone atom kept on purpose - proline's ring-closing
                    // N. The drawing lifts it onto the ribbon's surface; every
                    // other consumer uses the atom where it was measured.
                    bb: (sc.onBackbone && sc.onBackbone[k]) ? 1 : 0 });
                idxOf.set(k, idx);
            }
            if (!idxOf.size) return data;
            // A SIDE CHAIN IS VISIBLE EXACTLY WHEN ITS RESIDUE IS. Visibility is
            // a Set of position indices, and in the DEFAULT "show everything"
            // mode it is not empty - it is filled with every index there was at
            // the time. Appending positions without extending it therefore hides
            // them: they are drawn, sorted and then filtered out for not being
            // in a set that was written before they existed. That is invisible
            // from every angle except the screen, so it is done here, next to
            // the append, rather than left to a caller to remember.
            // one rule, three callers - see withSidechainAtoms. The map is
            // not on the renderer yet at this point in the load, so it is
            // handed in.
            const follow = (set) => {
                if (!set || !set.size) return;
                for (const [idx, e] of map) {
                    if (set.has(e.owner)) set.add(idx);
                }
            };
            // EXPLICIT bonds, so the distance guess never runs on them: a side
            // chain's connectivity is known, and letting a 2.0 A cutoff re-derive
            // it would bond atoms across a fold that merely sit close.
            // EXPLICIT bonds, so the distance guess never runs on them: a side
            // chain's connectivity is known, and letting a 2.0 A cutoff re-derive
            // it would bond atoms across a fold that merely sit close.
            for (let e = 0; e + 1 < sc.bonds.length; e += 2) {
                const a = idxOf.get(sc.bonds[e]);
                const b = idxOf.get(sc.bonds[e + 1]);
                if (a !== undefined && b !== undefined) bondsOut.push([a, b]);
            }
            // ...and the CA end joins the BACKBONE POSITION itself. The CA is
            // already drawn - the backbone runs through it - so the table does
            // not carry a copy, and the side chain hangs off the position that
            // is really there rather than off a coincident duplicate of it.
            for (const row of (sc.toBackbone || [])) {
                const a = idxOf.get(row);
                if (a === undefined) continue;
                const owner = sc.pos[row];
                if (owner >= 0 && owner < nBase) bondsOut.push([owner, a]);
            }
            // DISULFIDES, FOUND IN THE GEOMETRY, between the cysteines whose
            // side chains are actually drawn.
            //
            // The file's own record is no use here. `_struct_conn` is parsed
            // and its `disulf` rows reach convertParsedToFrameData, but they
            // name atoms - chain:seq:SG - and a protein's positions are one per
            // residue, so the lookup finds no SG and the bond is dropped in
            // silence. Measured on 3PTB: six disulf records in, zero bonds out,
            // every bond that reached the renderer belonging to the ligand.
            // Detecting them here instead also covers PDB files with no SSBOND
            // records and CIFs with no struct_conn at all.
            //
            // 2.5 A, and the number is not a guess. Over every SG-SG pair in
            // the corpus the bonded ones run 1.79-2.09 A and the next pair is
            // at 3.36 - a 1.3 A gap, so anything from 2.1 to 3.3 finds exactly
            // the same 16 disulfides. 2.5 sits in the middle of it.
            //
            // ONLY BETWEEN MATERIALISED ATOMS, which is what makes "if both are
            // enabled" fall out for free: an SG exists as a position only while
            // its cysteine's side chain is shown, so a bond to a hidden partner
            // has nothing to attach to and is simply not found. It is also why
            // this is redone on every materialisation rather than stored -
            // indices are reissued whenever the set changes, and a remembered
            // pair would point at the wrong atoms.
            const SS_MAX = 2.5;
            // idxOf is table row -> position index, which is the way round
            // needed to ask an atom its NAME: sidechainMap carries the frame
            // it was rebuilt in, not its row.
            const sgIdx = [];
            for (const [row, idx] of idxOf) {
                if (sc.names[row] === 'SG') sgIdx.push(idx);
            }
            // Recorded as well as bonded, because nothing downstream can tell a
            // disulfide from the CB-SG bond beside it - both join two appended
            // atoms and both are about 2 A long - so without this the feature
            // cannot be tested or inspected at all.
            const ssFound = [];
            // 🔴 THE FILE FIRST, AND THEN NOTHING ELSE. A disulfide is a fact
            // about the molecule, not about this frame's coordinates, and the
            // mmCIF says so: `_struct_conn` carries disulf rows and src/io/parse.js
            // now keeps them as RESIDUE pairs, because as atom pairs they never
            // resolved - a protein residue is one position and there is no SG
            // to look up.
            //
            // Deriving them from a 2.5 A distance is right on a still
            // structure - over the corpus the bonded SG-SG pairs run 1.79-2.09 A
            // and the next pair is at 3.36, so the threshold sits in a 1.3 A
            // gap - and wrong the moment anything moves. On a 0.45 A breathing
            // trajectory of 3PTB the count took FOUR DISTINCT VALUES IN SIX
            // FRAMES, losing real bonds and finding them again, and the segment
            // list, the ribbon and the sticks all moved with it. A sampler
            // trajectory is the same fault with the volume up: its early steps
            // are not a molecule yet.
            //
            // So where the file declares them, they are the answer, whole. A
            // file that bothers to write disulf rows writes all of them, and
            // supplementing a declared set from the geometry would put the
            // flicker straight back.
            const ssObj = this.objectsData
                && this.objectsData[this.currentObjectName];
            const declared = ssObj && ssObj.disulfideResidues;
            const useDeclared = !!(declared && declared.length);
            if (useDeclared) {
                // residue -> the SG position it materialised as, this frame
                const sgOfOwner = new Map();
                for (const idx of sgIdx) {
                    const o = map.get(idx);
                    if (o && o.owner !== undefined) sgOfOwner.set(o.owner, idx);
                }
                for (const [r1, r2] of declared) {
                    const a = sgOfOwner.get(r1);
                    const b = sgOfOwner.get(r2);
                    // ...and a partner whose side chain is not shown has no SG
                    // to bond to, which is the same rule the distance scan got
                    // for free by only ever seeing materialised atoms.
                    if (a === undefined || b === undefined) continue;
                    bondsOut.push([a, b]);
                    ssFound.push([a, b]);
                }
            }
            // ...and the distance rule only where the file said nothing. Its
            // own reasoning, and its 2.5 A, are below unchanged; what has
            // changed is that it is now the FALLBACK rather than the rule.
            for (let a = 0; !useDeclared && a < sgIdx.length; a++) {
                for (let b = a + 1; b < sgIdx.length; b++) {
                    // [x, y, z] ARRAYS, which is what this function appends -
                    // not the Vector3 objects the base coords are. Reading .x
                    // off one gives undefined, every comparison is NaN, and the
                    // detector silently finds nothing: measured, 0 of 3PTB's 6.
                    const p1 = coords[sgIdx[a]]; const p2 = coords[sgIdx[b]];
                    if (!p1 || !p2) continue;
                    // NEVER A RESIDUE TO ITSELF. Alt-loc conformers of one
                    // cysteine sit ~1.8 A apart - measured on 2R8S, whose CYS
                    // L194 and H148 are each modelled twice - which is well
                    // inside the cutoff and would draw a bond from a residue to
                    // itself. Capture already keeps only the first conformer,
                    // so this cannot fire today; it costs a comparison and
                    // stops the day that changes from being a mystery.
                    const o1 = map.get(sgIdx[a]); const o2 = map.get(sgIdx[b]);
                    if (o1 && o2 && o1.owner === o2.owner) continue;
                    const dx = p1[0] - p2[0];
                    const dy = p1[1] - p2[1];
                    const dz = p1[2] - p2[2];
                    if (dx * dx + dy * dy + dz * dz <= SS_MAX * SS_MAX) {
                        bondsOut.push([sgIdx[a], sgIdx[b]]);
                        ssFound.push([sgIdx[a], sgIdx[b]]);
                    }
                }
            }
            this.disulfides = ssFound;

            // 🔴 AND THE FILE'S OTHER COVALENT LINKS, WHICH NEED THE SAME
            // MACHINERY AND NOT THE DISTANCE RULE. A `covale` record naming a
            // side-chain atom - CYS SG to a haem's CAB, an inhibitor's CF to
            // CYS 188 on 1A09 - resolves to nothing while the protein is one
            // position per residue, so src/io/parse.js keeps it as a residue
            // plus an atom NAME and this is where it becomes a bond.
            //
            // NO DISTANCE FALLBACK HERE, deliberately, where the disulfides
            // have one. A disulfide is an SG to an SG at a length nothing else
            // in a protein takes, so a geometric rule can find them; a covalent
            // link is any atom to any atom at any of the lengths an ordinary
            // contact also has, and guessing them would draw sticks through
            // every bound ligand in the corpus. What is not declared is not
            // drawn.
            //
            // ONLY BETWEEN MATERIALISED ATOMS, the same rule the disulfides
            // get for free: an end naming a side-chain atom exists only while
            // that side chain is shown, and a link with one end missing is not
            // half a bond, it is no bond. An end with NO atom name is a ligand
            // atom, which is a position whether anything is shown or not.
            const links = ssObj && ssObj.covalentLinks;
            if (links && links.length) {
                // (residue, atom name) -> the position it materialised as
                const atomOf = new Map();
                for (const [row, idx] of idxOf) {
                    const o = map.get(idx);
                    if (o && o.owner !== undefined) {
                        atomOf.set(o.owner + ':' + sc.names[row], idx);
                    }
                }
                for (const [ra, rb, na, nb] of links) {
                    const a = na ? atomOf.get(ra + ':' + na) : ra;
                    const b = nb ? atomOf.get(rb + ':' + nb) : rb;
                    if (a === undefined || b === undefined) continue;
                    bondsOut.push([a, b]);
                }
            }
            // VISIBILITY LAST, once every appended position exists. It walks the
            // side-chain map and gives each atom its owner's visibility, and the
            // midpoints created by bond splitting are appended AFTER the atoms -
            // so running it earlier left them out of the visible set and they
            // vanished from the drawing.
            follow(this.visiblePositions);
            follow(this.visibilityModel && this.visibilityModel.positions);
            this.sidechainMap = map;
            // The coordinate array just changed length, so segments built for
            // the old one are wrong. The cache keys on frame and object name,
            // neither of which moves when a side chain is toggled, so it would
            // happily be reused and none of this would ever be drawn.
            if (this._invalidateSegmentCache) this._invalidateSegmentCache();
            return {
                ...data,
                coordsFlat: null,
                coords, position_types: types, chains,
                position_names: names, residue_numbers: numbers, bonds: bondsOut,
                position_elements: atomEls.length ? atomEls : data.position_elements,
                plddts: plddts || data.plddts,
            };
        },

        _loadDataIntoRenderer(data, skipRender = false) {
            if (data && ((data.coordsFlat && data.coordsFlat.length > 0) || (data.coords && data.coords.length > 0))) {
                // The side table itself is kept as-is; _materialiseSidechains
                // turns the switched-on part of it into real positions.
                this.sidechains = data.sidechains || null;
                data = this._materialiseSidechains(data);
                let coords;
                if (data.coordsFlat && data.coordsFlat.length > 0) {
                    const cf = data.coordsFlat;
                    const cLen = (cf.length / 3) | 0;
                    coords = new Array(cLen);
                    for (let ci = 0; ci < cLen; ci++) {
                        const o3 = ci * 3;
                        coords[ci] = new Vec3(cf[o3], cf[o3 + 1], cf[o3 + 2]);
                    }
                } else {
                    const srcCoords = data.coords;
                    const cLen = srcCoords.length;
                    coords = new Array(cLen);
                    for (let ci = 0; ci < cLen; ci++) {
                        const c = srcCoords[ci];
                        coords[ci] = new Vec3(c[0], c[1], c[2]);
                    }
                }
                // Pass other data fields directly, allowing them to be undefined
                this.setCoords(
                    coords,
                    data.plddts,
                    data.chains,
                    data.position_types,
                    (data.pae && data.pae.length > 0),
                    data.position_names,
                    data.residue_numbers,
                    skipRender,
                    data.bonds,
                    data.position_elements
                );
            } else {
                console.warn(`[_loadDataIntoRenderer] No data to load: coords=${data?.coords?.length}`);
            }
        },

        setCoords(coords, plddts, chains, positionTypes, hasPAE = false, positionNames, residueNumbers, skipRender = false, bonds = null, positionElements = null) {
            // Invalidate shadow cache when coordinates change (different geometry needs new shadows)
            this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            this.coords = coords;

            // WHAT THE FRAME RESOLVED TO, and nothing written back.
            //
            // This used to store the bonds it was handed onto the current
            // object, which made object.bonds a cache pretending to be data:
            // the object's list was rewritten on every load, so an edit that
            // left it in the old numbering was quietly healed the next time a
            // frame came through - until a path came along where no frame
            // carried bonds of its own and the stale list was all there was.
            // The object's list is DECLARED now (addFrame writes it, an edit
            // renumbers it) and read as a fallback in _resolvedFrame.
            if (bonds !== null && bonds !== undefined) {
                this.bonds = bonds;
            } else if (this.currentObjectName && this.objectsData[this.currentObjectName] && this.objectsData[this.currentObjectName].bonds) {
                // No bonds for this frame - use object's stored bonds
                this.bonds = this.objectsData[this.currentObjectName].bonds;
            } else {
                // No bonds - will use distance calculation
                this.bonds = null;
            }

            const n = this.coords.length;

            // Ensure colorMode is valid
            const validModes = getAllValidColorModes();
            if (!this.colorMode || !validModes.includes(this.colorMode)) {
                this.colorMode = 'auto';
            }

            // Map entropy to structure if entropy mode is active
            if (this.colorMode === 'entropy' && this.currentObjectName && this.objectsData[this.currentObjectName] && window.MSA) {
                this.entropy = this.entropyForDrawn();
                this._updateEntropyOptionVisibility();
            } else {
                // Clear entropy when not in entropy mode
                this.entropy = undefined;
                this._updateEntropyOptionVisibility();
            }

            // Mark colors as needing update when coordinates change
            //
            // 🔴 ...AND REMEMBER WHETHER ANYONE ELSE HAD ALREADY ASKED. The
            // colours do not read a coordinate - every mode resolves from
            // chains, names, pLDDTs, entropy or the palette - so a frame step
            // of a trajectory recomputes an array identical to the one it
            // replaces. Measured on _traj_9fog.pdb: 9 of 10 steps, 1.1 ms a
            // step of a 4.2 ms step.
            //
            // The recompute at the end of this function can therefore be
            // skipped when nothing the colours DO read has moved - but only
            // when the flag was raised HERE and not by the colourblind toggle,
            // an element edit, a mode switch or a reset, which have their own
            // reasons and no key of ours would see. Reading it before setting
            // it is what tells the two apart, and it needs no cooperation from
            // any of those sites: a new one that sets the flag is HARD by
            // default, which is the safe polarity.
            const colorsAskedElsewhere = this.colorsNeedUpdate;
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;

            // THE CACHES BELONG TO ONE OBJECT, and nothing said so.
            //
            // _setDataField falls back to the last array it saw whenever the
            // frame does not carry one, which is right WITHIN an object - a
            // trajectory writes chains on frame 0 and omits them after - and
            // wrong the moment the object changes. The only guard was
            // `length === n`, so two objects of the SAME LENGTH inherit each
            // other's: load a 60-residue two-chain complex, switch to a
            // 60-residue single-chain model that carries no chains of its own,
            // and it is drawn as two chains, coloured by a chain break that is
            // not in it. Every field routed through here does it - plddts,
            // types, names, residue numbers, atoms and elements alike.
            //
            // So the run of calls below is one object's, and the caches are
            // dropped when that object is not the one they were filled for.
            // Here rather than inside _setDataField, because the seven calls
            // share the decision: the first would flip the owner and the other
            // six would then read the stale arrays as if they belonged.
            if (this._dataCacheObject !== this.currentObjectName) {
                this._dataCacheObject = this.currentObjectName;
                this.cachedPlddts = null;
                this.cachedChains = null;
                this.cachedPositionTypes = null;
                this.cachedPositionNames = null;
                this.cachedResidueNumbers = null;
                this.cachedPositionAtoms = null;
                this.cachedPositionElements = null;
            }

            // Use provided data if available, otherwise inherit from cache, otherwise use defaults
            this._setDataField('plddts', 'cachedPlddts', plddts, n, (n) => Array(n).fill(50.0));
            this._setDataField('chains', 'cachedChains', chains, n, (n) => Array(n).fill('A'));
            this._setDataField('positionTypes', 'cachedPositionTypes', positionTypes, n, (n) => Array(n).fill('P'));
            this._setDataField('positionNames', 'cachedPositionNames', positionNames, n, (n) => Array(n).fill('UNK'));
            this._setDataField('residueNumbers', 'cachedResidueNumbers', residueNumbers, n, (n) => Array.from({ length: n }, (_, i) => i + 1));
            // Blank everywhere but a ligand atom, which is the only position
            // that stands for one atom of the file rather than a whole residue.
            this._setDataField('positionElements', 'cachedPositionElements', positionElements, n, (n) => Array(n).fill(''));

            // Calculate what 'auto' should resolve to
            // Priority: plddt (if PAE present) > chain (if multi-chain) > rainbow
            // In overlay mode, use merged auto color based on all frames
            // 🔴 ONE QUESTION, NOT A SET OF EVERY CHAIN ID. This was
            // `new Set(this.chains)` and the only thing asked of it is whether
            // there is more than one distinct chain - so it built a hash set of
            // 3,348 strings on a big structure, on every setCoords, which is
            // every frame of a trajectory. A scan that stops at the second
            // distinct value answers the same question, and the answer is
            // remembered against the ARRAY: a trajectory hands the same chains
            // array to every frame, so past the first it costs a comparison.
            const chArr = this.chains;
            if (this._multiChainFor !== chArr) {
                let multi = false;
                if (chArr && chArr.length > 1) {
                    const first = chArr[0];
                    for (let ci = 1; ci < chArr.length; ci += 1) {
                        if (chArr[ci] !== first) { multi = true; break; }
                    }
                }
                this._multiChainFor = chArr;
                this._multiChain = multi;
            }
            const manyChains = this._multiChain;
            if (this.multiState && this.multiState.enabled) {
                // EACH OBJECT KEEPS ITS OWN SCHEME. A monomer rainbows, a
                // complex colours by chain, a predicted model by confidence -
                // the same answer each would get on its own, resolved per
                // source in _mergeObjects and read back through
                // _autoColorFor. What is left here is the fallback for
                // anything that asks without a position, and for it the merge
                // as a whole answers by object.
                // ...and when only ONE object is drawn through the merge -
                // which happens whenever the object on screen is not the one
                // being edited - it is coloured as itself, not as "object 0 of
                // one", which would be a single flat colour.
                const own = this.multiState.sourceAutoColors;
                this.resolvedAutoColor = (own && own.length === 1)
                    ? own[0] : 'object';
            } else if (this.overlayState.enabled && this.overlayState.autoColor) {
                this.resolvedAutoColor = this.overlayState.autoColor;
            } else {
                if (hasPAE) {
                    this.resolvedAutoColor = 'plddt';
                } else if (manyChains) {
                    this.resolvedAutoColor = 'chain';
                } else {
                    this.resolvedAutoColor = 'rainbow';
                }
            }

            // Sync dropdown to renderer's colorMode (if dropdown exists).
            // THROUGH THE SHELL'S HELPER, because the SSE modes carry their
            // palette in the value - `ss:pymol` - and assigning the bare mode
            // would leave the box blank on a select that has no plain 'ss'
            // option showing. parts/ui.js installs it; without it (a harness
            // building a renderer by hand) the mode alone is what it always
            // was.
            if (this.colorSelect && this.colorMode) {
                const want = this._colorSelectValue
                    ? this._colorSelectValue() : this.colorMode;
                if (this.colorSelect.value !== want) {
                    this.colorSelect.value = want;
                }
            }

            // ...keyed by SOURCE AND CHAIN when several objects are merged, so
            // 🔴 THE CHAIN TABLES ARE NOT A FUNCTION OF THE COORDINATES, and
            // this whole section was rebuilt on every setCoords - which is
            // every frame of a trajectory. It walks the positions twice with a
            // string chain key per position, allocates `perChainIndices` and
            // (with more than one object loaded) `_chainColorKeys` at full
            // length, and builds the chain index map from a Set and a sort per
            // object. On a 3,348-position tube step the profile put 6% of the
            // frame in _buildChainIndexMap and chainKeyAt alone.
            //
            // What it reads: the chains array, the position types, the source
            // grouping, which objects are loaded and which one is current. A
            // trajectory changes none of them - it hands the same arrays to
            // every frame - so the tables are keyed on those by IDENTITY and
            // rebuilt when one of them is a different array.
            const __groupsNow = this.sourceGroups();
            const __msNow = (this.multiState && this.multiState.enabled
                && this.multiState.sourceNames)
                ? this.multiState.sourceNames.join('\u0001') : '';
            const __namesNow = Object.keys(this.objectsData || {}).join('\u0001');
            const __chainsFresh = this._chainTablesFor !== this.chains
                || this._chainTablesTypes !== this.positionTypes
                || this._chainTablesGroups !== __groupsNow
                || this._chainTablesNames !== __namesNow
                || this._chainTablesObject !== this.currentObjectName
                // ...and WHICH SOURCES the merge is showing, by name: the
                // grouping array can stay the same object while the names it
                // indexes change, and `_chainColorKeys` is built from them.
                || this._chainTablesMs !== __msNow
                || !this.perChainIndices || this.perChainIndices.length !== n;
            if (__chainsFresh) {
                // 🔴 AND THE TABLES ARE EMPTIED INSIDE THE GUARD, NOT ABOVE IT.
                // These two lines stood before the freshness test, so EVERY
                // setCoords wiped them and only a fresh frame filled them in
                // again - which is fine while every frame is fresh, and is a
                // silent failure the moment one is not. A held mesh makes frames
                // that are not: with the tables held across a step, the map was
                // cleared and never rebuilt, every chainIndexMap.get missed,
                // and getAtomColor fell through to `colorArray[0]`. Ten chains
                // of a nucleosome all came out the same green. Measured on
                // _traj_1aoi.pdb: ten distinct segment colours before a
                // playback and one after, with chainKeyAt still answering
                // 'A', 'B', 'E', 'H' correctly the whole time - the keys were
                // never the problem, the map they were looked up in was empty.
                //
                // A cache that is CLEARED outside the test that refills it is
                // not a cache; it is a way of losing data on the exact path the
                // test was added to make fast.
                this.chainIndexMap = new Map();
                // Track which chains contain only ligands (no P/D/R atoms)
                this.ligandOnlyChains = new Set();
                this._chainTablesFor = this.chains;
                this._chainTablesTypes = this.positionTypes;
                this._chainTablesGroups = __groupsNow;
                this._chainTablesNames = __namesNow;
                this._chainTablesObject = this.currentObjectName;
                this._chainTablesMs = __msNow;
                // two structures that both have a chain A do not share its colour.
                // Null otherwise, and then the key is the plain id - see
                // chainColorKeyAt.
                {
                    // KEYED BY OBJECT NAME once more than one object is loaded, so
                    // an object's colours do not move when another is switched on
                    // or off. Never for the overlay: it puts every frame of ONE
                    // object in the array, and chain A is the same chain A in all
                    // of them - keyed per frame it would come out a different
                    // colour in each, which the overlay has never looked like.
                    const ms = this.multiState;
                    const loaded = Object.keys(this.objectsData || {});
                    const grp = (ms && ms.enabled) ? this.sourceGroups() : null;
                    const nameOf = (i) => {
                        if (grp && ms.sourceNames) {
                            const s = grp[i];
                            if (s >= 0 && s < ms.sourceNames.length) return ms.sourceNames[s];
                        }
                        return this.currentObjectName;
                    };
                    this._chainColorKeys = (loaded.length > 1)
                        ? this.chains.map((c, i) => nameOf(i) + '|' + (c || 'A'))
                        : null;
                }
                if (this.chains.length > 0) {
                    // Every chain of every LOADED object, in load order - see
                    // _buildChainIndexMap. Not just the drawn ones, or an object's
                    // colours would move as its neighbours came and went.
                    this._buildChainIndexMap();
                    const sortedUniqueChains = [...this.chainIndexMap.keys()];

                    // WHICH CHAINS ARE LIGAND-ONLY: one pass over the positions,
                    // not one pass PER CHAIN.
                    //
                    // This asked, for every chain, "does any position in it carry a
                    // polymer type" by scanning the whole position list - so it
                    // cost chains x positions. On a capsid that is 1,356 chains
                    // against 313,236 positions: 425 million string comparisons,
                    // and 3.6 s of a 16 s load, all of it inside setCoords.
                    //
                    // The question is per POSITION, not per chain: walk the
                    // positions once, note the chain of each polymer one, and any
                    // chain not noted is ligand-only. Same answer, O(n + chains).
                    const polymerChains = new Set();
                    const pTypesP = this.positionTypes;
                    const chsP = this.chains;
                    const cKeysP = this._chainColorKeys;
                    let prevPChain = null;
                    for (let i = 0; i < n; i++) {
                        const type = pTypesP[i];
                        if (type === 'P' || type === 'D' || type === 'R') {
                            const cid = cKeysP ? cKeysP[i] : (chsP[i] || 'A');
                            if (cid !== prevPChain) {
                                prevPChain = cid;
                                polymerChains.add(cid);
                            }
                        }
                    }
                    for (const chainId of sortedUniqueChains) {
                        if (!polymerChains.has(chainId)) {
                            this.ligandOnlyChains.add(chainId);
                        }
                    }
                }

                // No longer need polymerPositionIndices - all positions are treated the same
                // (One position = one position, no distinction between polymer/ligand)

                // WHERE EACH RESIDUE SITS ALONG ITS CHAIN, and how long that
                // chain is - one walk, because the second answer falls out of the
                // first. The index counts 0, 1, 2... along each chain, so the
                // rainbow's range for that chain is 0 to the last index it handed
                // out; it was recomputed by a second pass over every position that
                // could only ever arrive at the same two numbers, and both passes
                // built a chain key per position to do it.
                //
                // A MERGED VIEW RAMPS EACH SOURCE ON ITS OWN - each frame of a
                // trajectory, or each object, running its own blue-to-red rather
                // than taking a slice of one ramp spread over the lot. Two copies
                // of the same protein should look like two copies of it. So the
                // count along a chain restarts at each source, and the scales are
                // kept per source; with one source they are kept per chain, and
                // the other table is left null so nothing reads the wrong one.
                this.perChainIndices = new Array(n);
                const chainIndices = Object.create(null);        // running count, per chain
                const groups = this.sourceGroups();
                let lastFrame = -1;             // the source the walk is inside
                const scales = {};              // src -> chain -> {min, max}
                this.sourceRainbowScales = groups ? scales : null;
                this.chainRainbowScales = groups ? null : {};
                const directScales = this.chainRainbowScales;
                const pTypes = this.positionTypes;
                const chArr2 = this.chains;
                const cKeys = this._chainColorKeys;
                const ligOnly = this.ligandOnlyChains;
                let lastChain = null;
                let lastCount = 0;
                let lastScale = null;
                for (let i = 0; i < n; i++) {
                    const type = pTypes[i];
                    const chainId = cKeys ? cKeys[i] : (chArr2[i] || 'A');
                    if (groups) {
                        const src = groups[i];
                        // Chain A of the second source is not a continuation of
                        // chain A of the first, so the count along it starts again.
                        if (src !== lastFrame) {
                            if (lastChain !== null) {
                                chainIndices[lastChain] = lastCount;
                                if (lastCount > 0 && lastCount - 1 > lastScale.max) lastScale.max = lastCount - 1;
                                lastChain = null;
                            }
                            for (const key in chainIndices) chainIndices[key] = 0;
                            lastFrame = src;
                        }
                    }
                    const counts = (type === 'P' || type === 'D' || type === 'R'
                        || (type === 'L' && ligOnly.has(chainId)));
                    if (!counts) {
                        this.perChainIndices[i] = 0;   // a ligand in a mixed chain
                        continue;
                    }
                    if (chainId !== lastChain) {
                        if (lastChain !== null) {
                            chainIndices[lastChain] = lastCount;
                            if (lastCount > 0 && lastCount - 1 > lastScale.max) lastScale.max = lastCount - 1;
                        }
                        lastChain = chainId;
                        lastCount = chainIndices[chainId] || 0;
                        if (groups) {
                            const bySrc = scales[lastFrame] || (scales[lastFrame] = {});
                            lastScale = bySrc[chainId] || (bySrc[chainId] = { min: 0, max: 0 });
                        } else {
                            lastScale = directScales[chainId] || (directScales[chainId] = { min: 0, max: 0 });
                        }
                    }
                    this.perChainIndices[i] = lastCount++;
                }
                if (lastChain !== null) {
                    chainIndices[lastChain] = lastCount;
                    if (lastCount > 0 && lastCount - 1 > lastScale.max) lastScale.max = lastCount - 1;
                }

            }
            // Pre-allocate rotatedCoords array
            if (this.rotatedCoords.length !== n) {
                const rc = new Array(n);
                for (let i = 0; i < n; i++) rc[i] = new Vec3(0, 0, 0);
                this.rotatedCoords = rc;
            }

            // Check if we can reuse cached segment indices (bonds don't change within a frame)
            // ...AND THE ARRAY IT WAS BUILT FROM, by identity. The frame and
            // the object name do not describe the coordinate array once
            // several objects can be merged into it, or once side chains can
            // be appended to it: both leave that pair unchanged. Every path
            // that replaces the array does build a NEW one (see
            // _loadDataIntoRenderer), so a pointer comparison is exact - and
            // it cannot be forgotten the way an explicit invalidation can.
            //
            // The explicit invalidations stay: they are for the other
            // direction, where the array is the same and the segments are not
            // - a contact added, a bond list changed, the backbone hidden.
            // 🔴 AND CONNECTIVITY IS STILL INFERRED FROM A DISTANCE, which is
            // what Keep SSE used to paper over. 5.0 A between protein alpha
            // carbons, with no hysteresis, so a pair sitting near the threshold
            // crosses it as the structure breathes: measured on a 3,348-residue
            // trajectory the segment count goes 3336 -> 3337 -> 3336, twice
            // every fifteen frames. The ribbon visibly breaks and rejoins, the
            // face list changes, this cache misses and the frame rebuilds.
            //
            // Keep SSE asserted "these frames are one molecule moving" and let
            // the cache outlive the frame on that promise. It was REMOVED, and
            // the threshold it was covering for is the thing to fix: hysteresis
            // on the bond test, which needs no flag and no mode. The whole of
            // that argument, with the measurements and the dead ends, is in
            // docs/FRAME_STABILITY.md - read it before rebuilding any of it.
            const segmentCacheHolds = this.cachedSegmentIndicesCoords === this.coords
                && this.cachedSegmentIndicesFrame === this.currentFrame
                && this.cachedSegmentIndicesObjectName === this.currentObjectName;
            const canUseCache = this.cachedSegmentIndices !== null
                && segmentCacheHolds
                && this.cachedSegmentIndices.length > 0;

            // Expand rotatedCoords to match coords array BEFORE any segment operations
            // This must happen whether using cache or generating new segments
            const currentCoordsLength = this.coords.length;
            while (this.rotatedCoords.length < currentCoordsLength) {
                this.rotatedCoords.push(new Vec3(0, 0, 0));
            }

            if (canUseCache) {
                // Reuse cached segment indices (deep copy to avoid mutation)
                this.segmentIndices = this.cachedSegmentIndices.map(seg => ({ ...seg }));
                // ...and the cyclic set with them. It is rebuilt beside the
                // segments in the branch below and was never restored here,
                // which did not show while the cache only ever hit within one
                // frame - the set was already this frame's. Kept across frames
                // it would be whatever the last rebuild left.
                if (this.cachedCyclicChains) {
                    this.cyclicChains = new Set(this.cachedCyclicChains);
                }
            } else {
                // HOW OFTEN THE SEGMENT LIST IS ACTUALLY REBUILT, beside
                // window.__py2dmolDebug.faceBuilds for the mesh. This carries the secondary
                // structure assignment and the base pairing with it, so it is
                // the other expensive thing a frame can be made to redo, and it
                // was not countable at all.
                if (typeof window !== 'undefined') {
                    (window.__py2dmolDebug || (window.__py2dmolDebug = {})).segmentBuilds = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).segmentBuilds || 0) + 1;
                }
                // Generate Segment Definitions ONCE
                this.segmentIndices = [];
                // rebuilt alongside them: which chains close head to tail
                this.cyclicChains = new Set();
                const cutoffs = this.config.cutoffs || {};
                const proteinChainbreak = cutoffs.protein_bond ?? 5.0;
                const nucleicChainbreak = cutoffs.nucleic_bond ?? 7.5;
                // 🔴 ONE FLAT NUMBER FOR EVERY PAIR OF ELEMENTS, and it was
                // the whole of what a notebook had: viewer.py forwards only
                // bonds a caller supplied by hand, so this fallback IS the
                // notebook's ligand chemistry, while the website got
                // src/io/parse.js's element table. One question, two answers,
                // decided by which page you were on.
                //
                // src/io/bonds.js is the table now and both read it. The flat
                // number stays as the fallback for a pair it does not name and
                // as an EXPLICIT override: `cutoffs.ligand_bond` set by a
                // caller means that number and nothing else, which is what it
                // has always meant. The rule is ligandBondRule there, so
                // tests/loaders.js asks the question this asks.
                const ligandRule = ligandBondRule(this.positionElements, cutoffs);
                // 🔴 A CHAIN BREAK IS A FACT ABOUT THE SEQUENCE, NOT A DISTANCE.
                //
                // Residue i is bonded to i+1 because they are consecutive in a
                // chain. The distance test exists to catch the case where they
                // are NOT consecutive - missing density, an unmodelled loop -
                // and the residue NUMBERING already names that: a gap in the
                // numbering is the break, and it says so whatever the atoms are
                // doing.
                //
                // Deciding it from geometry instead is wrong exactly where the
                // geometry is not a molecule yet. On the x_t track of a sampler
                // trajectory (tests/make_traj.py --diffusion) every one of the
                // 127 consecutive CA-CA distances at step 0 is over the 5.0 A
                // line, so the chain shatters into 128 pieces and the first four
                // steps draw no cartoon at all; the segment count then takes ten
                // distinct values over sixteen steps and every step is a full
                // rebuild.
                //
                // OFF BY DEFAULT, and the reason is the same as everywhere else
                // here: it changes what is drawn, so it is measured and opted
                // into rather than assumed. renderer.sequenceConnectivity, or
                // config.cutoffs.chainbreak = 'sequence'.
                //
                // 🔴 AND IT FALLS BACK PER PAIR, not per structure. A file with
                // no usable numbering - a synthetic trace, a format that drops
                // it - would otherwise bond its whole chain into one line
                // regardless of what the coordinates say. Where either number
                // is missing, that pair is decided by distance exactly as
                // before.
                const bySequence = this.sequenceConnectivity === true
                    || cutoffs.chainbreak === 'sequence';
                const resNums = this.residueNumbers;
                const consecutive = (a, b) => {
                    if (!resNums) return null;
                    const p1 = resNums[a];
                    const p2 = resNums[b];
                    if (!Number.isFinite(p1) || !Number.isFinite(p2)) return null;
                    // ...and EQUAL counts as consecutive, because an insertion
                    // code puts 100 and 100A side by side under one number.
                    return (p2 - p1) === 1 || p2 === p1;
                };
                const proteinChainbreakSq = proteinChainbreak * proteinChainbreak;
                const nucleicChainbreakSq = nucleicChainbreak * nucleicChainbreak;

                const ligandIndicesByChain = new Map(); // Group ligands by chain
                const chainPolymerBounds = new Map(); // Track first/last polymer per chain
                // Nothing joins across sources - see sourceGroups().
                const srcGroups = this.sourceGroups();

                const isPolymerArr = new Uint8Array(n);
                const segPosTypes = this.positionTypes;
                for (let pi = 0; pi < n; pi++) {
                    const t = segPosTypes[pi];
                    if (t === 'P' || t === 'D' || t === 'R') isPolymerArr[pi] = 1;
                }

                // HYSTERESIS: a pair that was joined breaks at 5.5 A, one that
                // was broken joins at 4.5, so a structure breathing across 5.0
                // does not cut and rejoin its ribbon - which is a new segment
                // count and a full mesh rebuild - on every step. The memory is
                // the OBJECT's (a reload is a new entry, and opens on the
                // exact cutoff), not the segment cache's: the cache is dropped
                // by a dozen things that do not move a position, and a
                // recompute at the same frame without the memory broke a
                // 5.4 A pair it had just held joined.
                const hPad = cutoffs.chainbreak_hysteresis ?? 0.5;
                const joinOwner = this.objectsData
                    ? this.objectsData[this.currentObjectName] || null : null;
                const prevJoined = (joinOwner && this._polymerJoinedOwner === joinOwner
                    && this._polymerJoined && this._polymerJoined.length === n)
                    ? this._polymerJoined : null;
                const prevCyclic = prevJoined ? this._polymerCyclic : null;
                const nextJoined = new Uint8Array(n);

                const getChainbreakDistSq = (type1, type2, wasJoined) => {
                    const base = ((type1 === 'D' || type1 === 'R') && (type2 === 'D' || type2 === 'R'))
                        ? nucleicChainbreak : proteinChainbreak;
                    if (wasJoined === undefined || wasJoined === null || !(hPad > 0)) {
                        return base * base;
                    }
                    const d = Math.max(0.1, base + (wasJoined ? hPad : -hPad));
                    return d * d;
                };

                const segChs = this.chains;
                const segCoords = this.coords;
                const segPci = this.perChainIndices;
                const segList = this.segmentIndices;
                const segCKeys = this._chainColorKeys;
                const fixedBreak = !prevJoined || !(hPad > 0);
                let lastPolyChain = null;
                let lastPolyBound = null;
                let lastLigChain = null;
                let lastLigList = null;

                for (let i = 0; i < n; i++) {
                    if (isPolymerArr[i]) {
                        const type = segPosTypes[i];
                        // PER (OBJECT, CHAIN). The first and last polymer of
                        // "chain A" decide whether it closes head to tail; by
                        // bare id that ran from one object's first residue to
                        // another object's last, and the ring it tested for
                        // spanned two structures.
                        const chainId = segCKeys ? segCKeys[i] : (segChs[i] || 'A');

                        // Track first and last polymer index per chain
                        if (chainId === lastPolyChain) {
                            lastPolyBound.last = i;
                        } else {
                            lastPolyChain = chainId;
                            lastPolyBound = chainPolymerBounds.get(chainId);
                            if (!lastPolyBound) {
                                lastPolyBound = { first: i, last: i };
                                chainPolymerBounds.set(chainId, lastPolyBound);
                            } else {
                                lastPolyBound.last = i;
                            }
                        }

                        if (i < n - 1) {
                            if (isPolymerArr[i + 1]) {
                                const type1 = type;
                                const type2 = segPosTypes[i + 1];
                                const samePolymerType = (type1 === type2) ||
                                    ((type1 === 'D' || type1 === 'R') && (type2 === 'D' || type2 === 'R'));

                                // ...and that both ends came from the same
                                // source - the same frame of a trajectory, or
                                // the same object of a multi-object view.
                                const sameSource = !srcGroups
                                    || srcGroups[i] === srcGroups[i + 1];

                                const ch1 = segChs[i];
                                if (samePolymerType && ch1 === segChs[i + 1] && sameSource) {
                                    const start = segCoords[i];
                                    const end = segCoords[i + 1];
                                    const dx = start.x - end.x, dy = start.y - end.y, dz = start.z - end.z;
                                    const distSq = dx * dx + dy * dy + dz * dz;
                                    const chainbreakDistSq = fixedBreak
                                        ? (((type1 === 'D' || type1 === 'R') && (type2 === 'D' || type2 === 'R'))
                                            ? nucleicChainbreakSq : proteinChainbreakSq)
                                        : getChainbreakDistSq(type1, type2, prevJoined[i] === 1);
                                    const bySeq = bySequence ? consecutive(i, i + 1) : null;
                                    const joined = bySeq === null
                                        ? distSq < chainbreakDistSq : bySeq;

                                    if (joined) {
                                        nextJoined[i] = 1;
                                        segList.push({
                                            idx1: i,
                                            idx2: i + 1,
                                            colorIndex: segPci[i],
                                            origIndex: i,
                                            chainId: ch1 || 'A',
                                            type: type1,
                                            len: Math.sqrt(distSq)
                                        });
                                    }
                                }
                            }
                        }
                    } else if (segPosTypes[i] === 'L'
                        && !(this.sidechainMap && this.sidechainMap.has(i))) {
                        // Group ligand indices by chain - PER OBJECT, or the
                        // fallback below bonds one structure's ligand atoms to
                        // another's whenever both call the chain A.
                        const chainId = segCKeys ? segCKeys[i] : (segChs[i] || 'A');
                        if (chainId !== lastLigChain) {
                            lastLigChain = chainId;
                            lastLigList = ligandIndicesByChain.get(chainId);
                            if (!lastLigList) {
                                lastLigList = [];
                                ligandIndicesByChain.set(chainId, lastLigList);
                            }
                        }
                        lastLigList.push(i);
                    }
                }
                this._polymerJoined = nextJoined;
                this._polymerJoinedOwner = joinOwner;

                // Check for cyclic peptides (first-to-last bond) per chain
                const cyclic = (typeof this.config.rendering?.cyclic === 'boolean') ? this.config.rendering.cyclic : true;
                if (cyclic) {
                    for (const [chainId, bounds] of chainPolymerBounds.entries()) {
                        const firstIdx = bounds.first;
                        const lastIdx = bounds.last;

                        // Skip if only one position in chain or same position
                        if (firstIdx === lastIdx) continue;

                        // Check if both are polymer positions of compatible type
                        if (isPolymerArr[firstIdx] && isPolymerArr[lastIdx]) {
                            const type1 = this.positionTypes[firstIdx];
                            const type2 = this.positionTypes[lastIdx];
                            const samePolymerType = (type1 === type2) ||
                                ((type1 === 'D' || type1 === 'R') && (type2 === 'D' || type2 === 'R'));

                            if (samePolymerType) {
                                const start = this.coords[firstIdx];
                                const end = this.coords[lastIdx];
                                const distSq = start.distanceToSq(end);
                                const wasCyc = prevCyclic ? prevCyclic.has(chainId) : null;
                                const chainbreakDistSq = getChainbreakDistSq(type1, type2, wasCyc);

                                if (distSq < chainbreakDistSq) {
                                    // this chain is a ring - the rainbow ramp
                                    // wraps the full hue circle for it
                                    this.cyclicChains.add(chainId);
                                    this.segmentIndices.push({
                                        idx1: firstIdx,
                                        idx2: lastIdx,
                                        colorIndex: this.perChainIndices[firstIdx],
                                        origIndex: firstIdx,
                                        // the BARE id here, like every other
                                        // segment: segInfo.chainId is only ever
                                        // compared between segments that share
                                        // a position, which are in the same
                                        // object by construction, and a key
                                        // among bare ids would read as a
                                        // different chain at every joint.
                                        chainId: this.chains[firstIdx] || 'A',
                                        type: type1,
                                        len: Math.sqrt(distSq)
                                    });
                                }
                            }
                        }
                    }
                }

                // only while rings are looked for: switched off, "no rings" is
                // not a memory, and switching back on must close at 5.0
                this._polymerCyclic = cyclic ? new Set(this.cyclicChains) : null;

                // ONE SEGMENT PER BOND. The explicit list below and the ligand
                // distance search further down routinely find the SAME pair -
                // a PDB ligand usually arrives with both CONECT records and
                // atoms close enough to bond - and emitting it twice is not
                // merely wasteful. The cartoon style reads connectivity off
                // these segments to decide how bonds meet: a duplicate doubles
                // every atom's apparent degree, so a two-bond atom looks like a
                // four-way junction and never joins as a run, while a junction's
                // mitre gets pairs of IDENTICAL leg directions, its determinant
                // vanishes and it gives up. Every bond then draws as a loose box
                // with square ends. On a heme: 99 segments for 50 real bonds.
                const emittedBondKeys = new Set();
                const bondKey = (i, j) => (i < j ? i + '-' + j : j + '-' + i);

                // Compute explicit bonds (from user input or structure file)
                // These can be between ANY position types (P, D, R, L, etc.)
                if (this.bonds && Array.isArray(this.bonds) && this.bonds.length > 0) {
                    // Use explicit bond definitions
                    for (const [idx1, idx2] of this.bonds) {
                        // Validate indices
                        if (idx1 < 0 || idx1 >= this.coords.length ||
                            idx2 < 0 || idx2 >= this.coords.length) {
                            continue;
                        }

                        // A bond never spans two sources - two frames of a
                        // trajectory, or two objects.
                        if (srcGroups && srcGroups[idx1] !== srcGroups[idx2]) {
                            continue;
                        }

                        const start = this.coords[idx1];
                        const end = this.coords[idx2];
                        const distSq = start.distanceToSq(end);
                        const chainId = this.chains[idx1] || 'A';
                        // Determine segment type based on position types of both ends
                        const type1 = this.positionTypes?.[idx1] || 'L';
                        const type2 = this.positionTypes?.[idx2] || 'L';
                        // Use most restrictive type (P > D/R > L)
                        const segmentType = (type1 === 'P' || type2 === 'P') ? 'P' :
                            ((type1 === 'D' || type2 === 'D') ? 'D' :
                                ((type1 === 'R' || type2 === 'R') ? 'R' : 'L'));

                        if (emittedBondKeys.has(bondKey(idx1, idx2))) continue;
                        emittedBondKeys.add(bondKey(idx1, idx2));

                        this.segmentIndices.push({
                            idx1: idx1,
                            idx2: idx2,
                            colorIndex: 0,
                            origIndex: idx1,
                            chainId: chainId,
                            type: segmentType,
                            len: Math.sqrt(distSq)
                        });
                    }
                }

                // === Generate ligand bonds ===
                // DISTANCE BONDING IS A GUESS, AND ONLY FILLS IN WHERE THE FILE
                // SAID NOTHING, per ligand and only for a ligand the list does
                // not fully describe. The rule and its reasons are
                // fillLigandBonds in src/io/bonds.js, which tests/loaders.js
                // calls as well; what is left here is drawing what it finds.
                const objLigGroups = this.mergedLigandGroups();
                const ligCoords = this.coords;
                fillLigandBonds(objLigGroups, ligandIndicesByChain, this.bonds,
                    ligCoords.length,
                    (a, b) => ligCoords[a].distanceToSq(ligCoords[b]),
                    ligandRule,
                    (idx1, idx2, distSq) => {
                        // already found as an explicit bond?
                        if (emittedBondKeys.has(bondKey(idx1, idx2))) return;
                        emittedBondKeys.add(bondKey(idx1, idx2));
                        this.segmentIndices.push({
                            idx1: idx1,
                            idx2: idx2,
                            colorIndex: 0,
                            origIndex: idx1,
                            // the BARE id, like every other segment - the map
                            // key carries the object now
                            chainId: this.chains[idx1] || 'A',
                            type: 'L',
                            len: Math.sqrt(distSq)
                        });
                    });

                // Find all disconnected positions (any type) that don't appear in any segment
                // and add them as zero-length segments (will render as circles)
                const positionsInSegments = new Set();
                for (const segInfo of this.segmentIndices) {
                    positionsInSegments.add(segInfo.idx1);
                    positionsInSegments.add(segInfo.idx2);
                }

                // Add all disconnected positions as zero-length segments
                for (let i = 0; i < this.coords.length; i++) {
                    if (!positionsInSegments.has(i)) {
                        // This position is disconnected - add as zero-length segment
                        const positionType = this.positionTypes[i] || 'P';
                        const chainId = this.chains[i] || 'A';
                        const colorIndex = this.perChainIndices[i] || 0;

                        this.segmentIndices.push({
                            idx1: i,
                            idx2: i, // Same index = zero-length segment (will render as circle)
                            colorIndex: colorIndex,
                            origIndex: i,
                            chainId: chainId,
                            type: positionType,
                            len: 0 // Zero length indicates disconnected position
                        });
                    }
                }

                // Add contact segments from object-level contacts.
                // PER OBJECT, EACH IN ITS OWN NUMBERING. A contact is either a
                // pair of position indices, which belong to the object that
                // stored them, or a pair of chain+residue references, which
                // must be looked up among THAT object's positions - both
                // structures have a chain A, and an unwindowed search finds
                // whichever comes first in the merged array.
                // ...AND THE VIEWER'S OWN LIST, which is not any object's and is
                // where a contact BETWEEN two of them lives. Both ends are
                // addresses, so there is no window to apply and no owner to
                // ask: it is drawn whenever both ends are on screen.
                const contactSources = this.drawnObjects().map((cName) => ({
                    list: (this.objectsData[cName] || {}).contacts,
                    win: this.localRangeOf(cName),
                }));
                contactSources.push({ list: this.crossContacts, win: null });
                for (const src of contactSources) {
                    const object = { contacts: src.list };
                    const win = src.win;
                    if (object && object.contacts && Array.isArray(object.contacts) && object.contacts.length > 0) {
                        for (const contact of object.contacts) {
                            const resolved = this._resolveContactToIndices(contact, n, win);

                            if (resolved && resolved.idx1 >= 0 && resolved.idx1 < n &&
                                resolved.idx2 >= 0 && resolved.idx2 < n && resolved.idx1 !== resolved.idx2) {

                                const start = this.coords[resolved.idx1];
                                const end = this.coords[resolved.idx2];
                                const totalDist = Math.sqrt(start.distanceToSq(end));
                                const chainId = this.chains[resolved.idx1] || 'A';

                                this.segmentIndices.push({
                                    idx1: resolved.idx1,
                                    idx2: resolved.idx2,
                                    colorIndex: 0,
                                    origIndex: resolved.idx1,
                                    chainId: chainId,
                                    type: 'C',
                                    len: totalDist,
                                    contactIdx1: resolved.idx1,
                                    contactIdx2: resolved.idx2,
                                    contactWeight: resolved.weight || 1.0,
                                    contactColor: resolved.color || null
                                });
                            }
                        }
                    }
                }

                // Make sure all data arrays are the same length
                //
                // 🔴 PADDED INTO A COPY, NOT INTO THE ARRAY ITSELF. These are
                // the FRAME'S arrays - _setDataField assigns them straight
                // through - so pushing into one wrote a default into the file's
                // own data, where it outlived the render that needed it. It was
                // invisible while each frame owned its arrays; addFrame now
                // shares equal metadata between the frames of a trajectory, and
                // one padded array would be every frame's. Copy-on-write, and
                // only when something is actually short, which _setDataField
                // makes rare.
                const finalN = this.coords.length;
                const padTo = (arr, fill) => {
                    if (!arr || arr.length >= finalN) return arr;
                    const out = arr.slice();
                    while (out.length < finalN) out.push(fill);
                    return out;
                };
                this.plddts = padTo(this.plddts, 50.0);
                this.chains = padTo(this.chains, 'A');
                // Default to protein type for intermediate positions
                this.positionTypes = padTo(this.positionTypes, 'P');
                this.positionNames = padTo(this.positionNames, 'UNK');
                this.residueNumbers = padTo(this.residueNumbers, -1);
                if (this.perChainIndices) {
                    this.perChainIndices = padTo(this.perChainIndices, 0);
                }
            }

            // Cache the calculated segment indices for this frame
            // This block was previously inside the `if (!this.cachedSegmentIndices || ...)` block.
            // Moving it here ensures it runs whenever segments are generated or updated,
            // regardless of whether they were loaded from cache or newly computed.
            if (this.currentFrame >= 0 && this.currentObjectName) {
                this.cachedSegmentIndices = this.segmentIndices.map(seg => ({ ...seg }));
                this.cachedSegmentIndicesCoords = this.coords;
                this.cachedSegmentIndicesFrame = this.currentFrame;
                this.cachedSegmentIndicesObjectName = this.currentObjectName;
                this.cachedCyclicChains = this.cyclicChains
                    ? new Set(this.cyclicChains) : null;
            }

            // WHICH POSITIONS ARE LONE ATOMS - bonded to nothing, so drawn as a
            // ball of their element's van der Waals radius rather than as a
            // segment of anything. The click target and the selection band are
            // sized from that (see projectPosition and radiusAt), so this has
            // to be true of whatever list we ended up with: taken from
            // segmentIndices rather than from the loop that builds them,
            // because the CACHED branch above skips that loop entirely and a
            // set left over from the previous structure sizes the wrong things.
            this._loneAtoms = new Set();
            for (const sg of this.segmentIndices) {
                if (sg && sg.idx1 === sg.idx2) this._loneAtoms.add(sg.idx1);
            }

            // Ensure static adjacency list and arrays exist
            // This must run regardless of whether we used cache or generated segments
            const numSegments = this.segmentIndices.length;
            const numPositions = this.coords.length;

            // Check if we need to (re)build the optimization structures
            // Rebuild if:
            // 1. adjList is missing or wrong size (coords changed)
            // 2. segmentOrder is missing or too small (segments increased)
            // 3. We just generated new segments (canUseCache was false)

            const needBuild = !this.adjList ||
                this.adjList.length !== numPositions ||
                !this.segmentOrder ||
                this.segmentOrder.length < numSegments ||
                !canUseCache;

            if (needBuild) {
                // Build adjacency list
                this.adjList = new Array(numPositions);
                for (let i = 0; i < numPositions; i++) this.adjList[i] = [];

                // Allocate arrays if needed
                if (!this.segmentOrder || this.segmentOrder.length < numSegments) {
                    this.segmentOrder = new Int32Array(numSegments);
                    this.segmentFrame = new Int32Array(numSegments);
                    this.segmentEndpointFlags = new Uint8Array(numSegments);
                }

                // Allocate screen coordinate arrays
                if (!this.screenX || this.screenX.length < numPositions) {
                    this.screenX = new Float32Array(numPositions);
                    this.screenY = new Float32Array(numPositions);
                    this.screenRadius = new Float32Array(numPositions);
                    // ...and HOW BIG THE THING IS ACTUALLY DRAWN, which is a
                    // different question from how big a click target it wants
                    // and is what anything MARKING it has to measure off.
                    this.screenDrawRadius = new Float32Array(numPositions);
                    this.screenValid = new Int32Array(numPositions);
                }

                // Populate adjacency list
                for (let i = 0; i < numSegments; i++) {
                    const seg = this.segmentIndices[i];
                    if (seg.idx1 < numPositions) this.adjList[seg.idx1].push(i);
                    if (seg.idx2 < numPositions) this.adjList[seg.idx2].push(i);
                }
            }

            // Pre-allocate segData array
            const m = this.segmentIndices.length;
            if (this.segData.length !== m) {
                this.segData = Array.from({ length: m }, () => ({
                    x: 0, y: 0, z: 0, len: 0, zVal: 0, gx: -1, gy: -1
                }));
            }

            // Pre-calculate colors ONCE (if not plddt)
            // effectiveColorMode is not available yet during setCoords, so it will be calculated on demand
            //
            // ...or keep the ones we have, when the key says every input the
            // colours read is the one they were computed from. See
            // _segmentColourKey, which answers null whenever it cannot be sure
            // and so falls back to computing them.
            const colourKey = colorsAskedElsewhere ? null : this._segmentColourKey();
            if (colourKey === null || colourKey !== this._segmentColourKeyValue
                || !this.colors || this.colors.length !== m) {
                this.colors = this._calculateSegmentColors();
                this._colorVersion = (this._colorVersion || 0) + 1;
                this._segmentColourKeyValue = colourKey;
                if (typeof window !== 'undefined') {
                    (window.__py2dmolDebug || (window.__py2dmolDebug = {})).colourBuilds = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).colourBuilds || 0) + 1;
                }
            } else if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).colourKept = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).colourKept || 0) + 1;
            }
            this.colorsNeedUpdate = false;

            // NOT THE pLDDT COLOURS. The draw path builds them itself the
            // moment the colour mode actually asks for them - it has to, since
            // the mode can change without the coordinates changing - so doing
            // it here as well is a second pass over every position for an
            // array most structures never read. Marked stale instead.
            this.plddtColors = [];
            this.plddtColorsNeedUpdate = true;

            // Apply initial mask and render once
            // Don't render before applying mask - _composeAndApplyMask will handle rendering
            this._composeAndApplyMask(skipRender);

            // Dispatch event to notify sequence viewer that colors have changed (e.g., when frame changes)
            document.dispatchEvent(new CustomEvent('py2dmol-color-change'));
        },

        // Load frame data without rendering (for decoupled animation)
        _loadFrameData(frameIndex, skipRender = false) {
            if (!this.currentObjectName) return;
            const object = this.objectsData[this.currentObjectName];
            // 🔴 A TIMELINE POSITION, NOT THIS OBJECT'S OWN INDEX. Every
            // caller passes the position the strip is on, and the timeline is
            // as long as the LONGEST drawn object - so a position past this
            // object's end is ordinary rather than an error, and returning on
            // it left the canvas holding the previous frame while the merge
            // beside it had moved. Resolved through the one translation, which
            // is the same one _parkedFrameIndex hands the merge.
            frameIndex = this._frameForObject(this.currentObjectName, frameIndex);
            if (!object || frameIndex < 0 || frameIndex >= object.frames.length) {
                return;
            }

            // Inherited plddt, PAE and bonds resolved in the one place the
            // merge reads them from too.
            const resolvedData = this._resolvedFrame(object, frameIndex);
            if (!resolvedData) return;

            // Load 3D data (with skipRender option)
            this._loadDataIntoRenderer(resolvedData, skipRender);
            this._noteArrayLoaded();

            // Load PAE data (use resolved value)
            if (window.Heatmap) {
                // We use updateFrame which handles data setting and visibility
                window.Heatmap.updateFrame(this, object, frameIndex);
            } else if (this.heatmapRenderer) {
                this.heatmapRenderer.setData(resolvedData.pae ?? null);
            }

            // Reset selection to default (show all) when loading a new object's frame
            // Check if object actually changed (not just frame change within same object)
            const objectChanged = this.previousObjectName !== null &&
                this.previousObjectName !== this.currentObjectName;

            if (objectChanged) {
                // Object changed: reset to default (show all positions of new object)
                this.showAll();
                this.previousObjectName = this.currentObjectName; // Update tracking
            } else if (this.visibilityModel.visibilityMode === 'explicit' &&
                this.visibilityModel.positions.size === 0) {
                // Selection was explicitly cleared, reset to default
                this.showAll();
            }

            // Update UI controls (but don't render yet)
            this.updateUIControls();

            // Map entropy to structure if entropy mode is active
            if (this.colorMode === 'entropy' && this.currentObjectName && this.objectsData[this.currentObjectName] && window.MSA) {
                this.entropy = this.entropyForDrawn();
                this._updateEntropyOptionVisibility();
            }
        },
    },
});
}());
