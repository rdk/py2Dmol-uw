// ============================================================================
// src/parts/colors.js
// -------------------
// AI Context: COLOR, ELEMENT & PALETTE MODES (a part of Pseudo3DRenderer)
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'colors',
    proto: {
        /**
         * WHAT 'auto' MEANS FOR ONE POSITION.
         *
         * With several objects merged it is not one answer: each resolved its
         * own from its own chains and its own PAE when the merge was built, so
         * a monomer beside a dimer rainbows while the dimer colours by chain -
         * which is what each of them looks like on its own, and what was asked
         * for. Without a position to go on, the merge answers by object.
         */
        _autoColorFor(i) {
            const ms = this.multiState;
            if (i !== undefined && ms && ms.enabled && ms.sourceAutoColors) {
                const g = this.sourceGroups();
                const s = g ? g[i] : -1;
                if (s >= 0 && ms.sourceAutoColors[s]) return ms.sourceAutoColors[s];
            }
            return this.resolvedAutoColor || 'rainbow';
        },

        _getEffectiveColorMode(atIndex) {
            const validModes = getAllValidColorModes();

            // Check for object-level color mode first
            if (this.currentObjectName && this.objectsData[this.currentObjectName]) {
                const objectColorMode = this.objectsData[this.currentObjectName].colorMode;
                if (objectColorMode && validModes.includes(objectColorMode)) {
                    // If object color mode is 'auto', resolve to calculated mode
                    if (objectColorMode === 'auto') {
                        return this._autoColorFor(atIndex);
                    }
                    return objectColorMode;
                }
            }

            // Fall back to global color mode
            if (!this.colorMode || !validModes.includes(this.colorMode)) {
                console.warn('Invalid colorMode:', this.colorMode, 'resetting to auto');
                this.colorMode = 'auto';
            }

            // If 'auto', resolve to the calculated mode
            if (this.colorMode === 'auto') {
                return this._autoColorFor(atIndex);
            }

            return this.colorMode;
        },

        /**
         * Get the color for a position based on current color mode
         * @param {number} atomIndex - Position index (0-based array index into coords/positionTypes arrays).
         *                             Note: Parameter name kept as 'atomIndex' for API compatibility, but represents a position index.
         *                             For proteins/DNA/RNA, one position = one residue (represented by CA/C4').
         *                             For ligands, one position = one heavy atom.
         * @returns {{r: number, g: number, b: number}} RGB color object
         */
        /**
         * The EXPLICIT colour override for a position, or null if its colour
         * comes from a mode (chain/rainbow/plddt/ss).
         *
         * Exists because the cartoon plugin resolves secondary-structure colour
         * per INTERVAL rather than per residue, and so re-derives colour itself
         * instead of calling getAtomColor. Without this it had no way to tell a
         * palette colour from one the user had set by hand, and overwrote the
         * latter - a region coloured from the selection tools stayed the palette
         * colour in ss mode.
         * @param {number} atomIndex
         * @returns {{r:number,g:number,b:number}|null},
         */
        /**
         * A side-chain atom's colour, resolved through the RESIDUE it belongs
         * to. Side-chain atoms are positions only while they are drawn, and
         * their indices are reissued whenever the set changes, so nothing can
         * be stored against them; `sidechainColor` is keyed by residue instead.
         * Unset means follow the residue, so recolouring a main chain carries
         * its side chains with it unless they were given a colour of their own.
         * @returns {number} the position index to resolve colour from
         */
        _colorPositionFor(atomIndex) {
            const e = this.sidechainMap && this.sidechainMap.get(atomIndex);
            return e ? e.owner : atomIndex;
        },

        /**
         * PyMOL's element colours, for the atoms a side chain can contain.
         *
         * Sulfur is the gold this exists for: a disulfide drawn in the residue's
         * own colour is indistinguishable from the carbon skeleton either side
         * of it, and the whole point of drawing one is that it reads as a
         * cross-link. The rest are here because a table with one entry invites
         * the next one to be added somewhere else.
         *
         * SELENIUM for selenomethionine - the connectivity table already knows
         * MSE, and a structure phased that way has Se where a methionine's S
         * would be. No MSE in this repo's corpus, so it is untested on real
         * data and is deliberately the same family of colour as sulfur.
         *
         * CARBON IS ABSENT ON PURPOSE. It follows the residue's own colour, the
         * way PyMOL's colour-by-element leaves the carbon skeleton alone: a
         * side chain that turned grey when you coloured its residue would lose
         * the thing the colour was for.
         */


        /**
         * A segment's colour when BOTH its ends are the same non-carbon element.
         *
         * Both ends, deliberately. This renderer draws a bond as ONE stick with
         * one colour, where PyMOL splits it at the midpoint and gives each half
         * its own atom's colour. Colouring a mixed bond by either end would be
         * a coin toss - a CB-SG bond is half carbon - so only a bond whose two
         * ends agree takes an element colour. For the atoms a side chain
         * actually contains that means exactly one thing: the S-S of a
         * disulfide.
         */
        /**
         * What each END of a bond should be coloured, by its atom's element.
         *
         * PyMOL cuts a bond at its midpoint and gives each half its own atom's
         * colour. This says what the two halves should be; the renderer does the
         * cutting, because it is a drawing decision and nothing outside the
         * drawing should have to know about it. An earlier attempt put a real
         * midpoint POSITION in the coordinate array instead, and then every
         * data-level pass - distance bonding, picking, visibility, saving - had
         * to be taught to ignore it. A midpoint is not an atom.
         *
         * NULL FOR CARBON, so it follows the residue's own colour: a side chain
         * that was coloured stays coloured, with only its heteroatoms standing
         * out. That is PyMOL's colour-by-element too.
         */
        /**
         * This position's element, whatever kind of position it is.
         *
         * Two sources, because there are two kinds of atom in the array. An
         * appended side-chain atom carries its element in sidechainMap, put
         * there when the table was materialised; a LIGAND atom is a position of
         * the file's own, and its element was read off the file at capture and
         * kept in positionElements. Everything else - an alpha carbon, a C4' -
         * stands for a whole residue rather than an atom and has none.
         */
        elementAt(index) {
            const e = this.sidechainMap && this.sidechainMap.get(index);
            if (e) return (e.el || '').toUpperCase();
            const el = this.positionElements && this.positionElements[index];
            return el ? el.toUpperCase() : '';
        },

        /**
         * Which position owns this atom's element switch. A side-chain atom is
         * switched with its residue, so it answers with the owner; a ligand
         * atom is its own, since a ligand is selected atom by atom.
         */
        _elementOwnerOf(index) {
            const e = this.sidechainMap && this.sidechainMap.get(index);
            return e ? e.owner : index;
        },

        /**
         * Every position whose element could be coloured: the residues with a
         * side chain, plus the ligand atoms that know what they are.
         *
         * Cached against the two things it is built from - the side-chain table
         * and the element array - because it is asked on every selection change
         * and both are replaced wholesale rather than edited.
         */
        elementOwners() {
            const sc = this.sidechains;
            const els = this.positionElements;
            if (this._elOwnersScFor !== sc || this._elOwnersElFor !== els) {
                this._elOwnersScFor = sc;
                this._elOwnersElFor = els;
                const out = new Set(sc && sc.pos ? sc.pos : []);
                const types = this.positionTypes || [];
                if (els) {
                    for (let i = 0; i < els.length; i++) {
                        if (els[i] && types[i] === 'L' && !(this.sidechainMap
                            && this.sidechainMap.has(i))) out.add(i);
                    }
                }
                this._elOwners = out.size ? out : null;
            }
            return this._elOwners;
        },

        _segmentElementHalves(segInfo) {
            const ea = this.elementAt(segInfo.idx1);
            const eb = this.elementAt(segInfo.idx2);
            if (!ea && !eb) return null;
            // ...unless these atoms' elements were switched off. Absent means
            // ON for everything, so a structure nobody has touched keeps them.
            // Asked per END rather than for the bond: a ligand atom answers for
            // itself, so the two ends of a bond can be switched separately, and
            // half of one is still worth drawing.
            // per object, in merged indices - see mergedObjectSet
            const only = this.mergedObjectSet('elements');
            const on = (i) => !only || only.has(this._elementOwnerOf(i));
            const T = this.constructor.ELEMENT_COLORS;
            const ca = (ea && on(segInfo.idx1)) ? (T[ea] || null) : null;
            const cb = (eb && on(segInfo.idx2)) ? (T[eb] || null) : null;
            if (!ca && !cb) return null;
            return { a: ca, b: cb };
        },

        /**
         * A segment's colour when its own atom is a coloured element.
         *
         * PyMOL cuts a bond at its midpoint and gives each half its atom's
         * colour. That is done here by CUTTING THE BOND ITSELF, in
         * _materialiseSidechains: a bond between two different elements is
         * emitted as two bonds meeting at a real midpoint position, each
         * running from ITS atom to the middle. So by the time a segment is
         * coloured it already has one atom and one meaning, and this is just
         * "what element is idx1".
         *
         * Splitting there rather than in the renderer is the whole trick. A
         * half-bond that is an ordinary bond between two ordinary positions is
         * seen consistently by everything downstream - the incidence map, the
         * run-joining, the degree and mitre logic, the ink pass, picking. An
         * earlier version instead emitted two BOND RECORDS naming the same pair
         * of atoms, which lies to all of that, and bonds went missing.
         *
         * NULL FOR CARBON and for a midpoint, so those follow the residue's own
         * colour: a side chain that was coloured stays coloured, with only its
         * heteroatoms standing out. That is PyMOL's colour-by-element too.
         */
        _segmentElementColor(segInfo) {
            const h = this._segmentElementHalves(segInfo);
            if (!h || !h.a || !h.b) return null;
            return (h.a === h.b) ? h.a : null;
        },

        /**
         * Which position a SEGMENT resolves its colour from.
         *
         * A segment normally takes `origIndex`, which is its first index. That
         * is wrong for the bond joining a side chain to its backbone: it is
         * emitted as [owner, CB], so origIndex is the BACKBONE alpha carbon and
         * the bond kept the main chain's colour while every other bond of the
         * same side chain took the side chain's. Reported as colouring a side
         * chain leaving its CA-CB bond behind.
         *
         * A bond with one end on a side-chain atom is part of that side chain,
         * so it resolves through that end. Safe where no side-chain colour is
         * set: `_colorPositionFor` sends a side-chain atom back to its owner,
         * which is the position it would have used anyway.
         */
        _colorSegmentPosition(segInfo) {
            if (this.sidechainMap) {
                if (this.sidechainMap.has(segInfo.idx2)) return segInfo.idx2;
                if (this.sidechainMap.has(segInfo.idx1)) return segInfo.idx1;
            }
            return segInfo.origIndex;
        },

        /** An explicit side-chain colour for this atom, if one was set. */
        _sidechainColorOf(atomIndex) {
            const e = this.sidechainMap && this.sidechainMap.get(atomIndex);
            if (!e) return null;
            // per object, keyed by ITS position numbers
            const own = this.ownerOf(e.owner);
            const obj = this.objectsData[own ? own.name : this.currentObjectName];
            const at = own ? own.local : e.owner;
            const v = obj && obj.sidechainColor && obj.sidechainColor[at];
            if (!v || typeof v !== 'string') return null;
            if (v[0] === '#') return hexToRgb(v);
            const named = namedColorsMap[v.toLowerCase()];
            if (named) return hexToRgb(named);
            // ...OTHERWISE IT IS A MODE, AND IT IS RESOLVED HERE RATHER THAN
            // WHEN IT WAS SET. Freezing it into hexes would be right for
            // hydrophobicity, which is a fact about the residue's identity and
            // never changes, and wrong for every other mode: plddt is per
            // frame, rainbow follows the chain scale, entropy arrives with an
            // alignment. A mode stored as a mode keeps answering.
            //
            // Through _colorForMode, NOT getAtomColor: the mode is the whole
            // point of the call, and getAtomColor would let the residue's own
            // explicit colour beat it - which is exactly the thing a
            // side-chain mode is being asked to differ from.
            const mode = (v === 'auto')
                ? this._getEffectiveColorMode(e.owner) : v;
            return this._colorForMode(e.owner, mode) || null;
        },

        /**
         * Which residues have side-chain atoms to show at all.
         *
         * Glycine has none, nor does a nucleotide, nor any residue in a
         * backbone-only model - so "show side chains" is meaningless for a
         * selection made entirely of those, and the control for it should not
         * be offered. Cached against the table's identity rather than rebuilt
         * per call: it is asked on every selection change and the table can run
         * to tens of thousands of atoms.
         *
         * @returns {Set<number>|null} owning position indices, or null if the
         *          structure carries no side-chain data at all
         */
        /**
         * Is this segment part of a side chain rather than the backbone?
         *
         * One endpoint in the side-chain map is enough, which is what keeps the
         * CA-CB bond: CA is a base position and CB an appended one, so the bond
         * that anchors a side chain counts as side chain and the atom it hangs
         * from stays on screen. A contact is not backbone either - it is an
         * annotation between two residues and has nothing to do with the fold.
         */
        _isSidechainSegment(segInfo) {
            if (!segInfo) return false;
            if (segInfo.type === 'C') return true;
            const sc = this.sidechainMap;
            if (!sc || !sc.size) return false;
            return sc.has(segInfo.idx1) || sc.has(segInfo.idx2);
        },
        /**
         * A COLOUR MODE'S ANSWER FOR ONE POSITION, and nothing else.
         *
         * This was the tail of getAtomColor and had no other way in, so a
         * caller that wanted "what would plddt say here" had to go through the
         * whole hierarchy - literal colours, frame colours, the side-chain
         * override - and get one of those back instead. `_sidechainColorOf`
         * wants exactly this: a side chain told to follow a MODE follows the
         * mode, not the residue's own explicit colour, which is the one thing
         * that call is asking to differ from.
         *
         * `atomIndex` is already resolved through _colorPositionFor by every
         * caller: a side-chain atom is coloured as the residue it belongs to.
         */
        _colorForMode(atomIndex, effectiveColorMode) {
            const type = (this.positionTypes && atomIndex < this.positionTypes.length) ? this.positionTypes[atomIndex] : undefined;
            let color;

            // Ligands should always be grey in chain and rainbow modes (not plddt)
            const isLigand = type === 'L';

            if (effectiveColorMode === 'hydrophobicity') {
                // BY RESIDUE IDENTITY, so it is the same answer in every frame
                // of a trajectory and needs nothing from the file but the name.
                color = getHydrophobicityColor(
                    this.positionNames && this.positionNames[atomIndex]);
            } else if (effectiveColorMode === 'plddt') {
                const plddt = (this.plddts[atomIndex] !== null && this.plddts[atomIndex] !== undefined) ? this.plddts[atomIndex] : 50;
                color = getPlddtColor(plddt, this.colorblindMode);
            } else if (effectiveColorMode === 'deepmind') {
                const plddt = (this.plddts[atomIndex] !== null && this.plddts[atomIndex] !== undefined) ? this.plddts[atomIndex] : 50;
                color = getPlddtAFColor(plddt, this.colorblindMode);
            } else if (effectiveColorMode === 'entropy') {
                // Get entropy value from mapped entropy vector
                const entropy = (this.entropy && atomIndex < this.entropy.length && this.entropy[atomIndex] !== undefined && this.entropy[atomIndex] >= 0)
                    ? this.entropy[atomIndex]
                    : undefined;
                if (entropy !== undefined && window.MSA && window.MSA.getEntropyColor) {
                    color = window.MSA.getEntropyColor(entropy, this.colorblindMode);
                } else {
                    // No entropy data for this position (ligand, RNA/DNA, or unmapped) - use default grey
                    color = DEFAULT_GREY;
                }
            } else if (effectiveColorMode === 'object') {
                // One colour per object, from the chain palette, chosen by LOAD
                // ORDER - not by position in the merge, which changes whenever
                // something is switched on or off and would repaint the objects
                // that stayed. A ligand is grey everywhere else; here it
                // belongs to an object like everything else does, and greying
                // it would hide which.
                const owner = this.ownerOf(atomIndex);
                const loaded = Object.keys(this.objectsData || {});
                const at = Math.max(0, loaded.indexOf(
                    owner ? owner.name : this.currentObjectName));
                const colorArray = this.colorblindMode ? chainColorsColorblind : chainColors;
                color = hexToRgb(colorArray[at % colorArray.length]);
            } else if (effectiveColorMode === 'chain') {
                // by SOURCE and chain: both objects have a chain A
                const chainId = this.chainKeyAt(atomIndex);
                if (isLigand && !this.ligandOnlyChains.has(chainId)) {
                    // Ligands in chains with P/D/R positions are grey
                    color = DEFAULT_GREY;
                } else {
                    // Regular positions, or ligands in ligand-only chains, get chain color
                    if (this.chainIndexMap && this.chainIndexMap.has(chainId)) {
                        const chainIndex = this.chainIndexMap.get(chainId);
                        const colorArray = this.colorblindMode ? chainColorsColorblind : chainColors;
                        const hex = colorArray[chainIndex % colorArray.length];
                        color = hexToRgb(hex);
                    } else {
                        // Fallback: use a default color if chainIndexMap is not initialized
                        const colorArray = this.colorblindMode ? chainColorsColorblind : chainColors;
                        const hex = colorArray[0]; // Use first color as default
                        color = hexToRgb(hex);
                    }
                }
            } else if (window.py2dmol_customColors && window.py2dmol_customColors[effectiveColorMode]) {
                // Custom color mode registered by external code
                const customColorFunc = window.py2dmol_customColors[effectiveColorMode];
                try {
                    color = customColorFunc(atomIndex, this);
                    if (!color) {
                        color = { r: 128, g: 128, b: 128 }; // Fallback grey if function returns null
                    }
                } catch (e) {
                    console.error(`Error in custom color function for mode "${effectiveColorMode}":`, e);
                    color = { r: 128, g: 128, b: 128 };
                }
            } else { // rainbow
                if (isLigand) {
                    // All ligands are grey in rainbow mode
                    color = DEFAULT_GREY;
                } else {
                    // Regular positions get rainbow color
                    const chainId = this.chainKeyAt(atomIndex);

                    // In overlay mode, use per-frame scales; otherwise use global scales
                    let scale = null;
                    const rgroups = this.sourceGroups();
                    if (rgroups && this.sourceRainbowScales) {
                        const src = rgroups[atomIndex];
                        scale = this.sourceRainbowScales[src] && this.sourceRainbowScales[src][chainId];
                    } else {
                        scale = this.chainRainbowScales && this.chainRainbowScales[chainId];
                    }

                    if (scale && scale.min !== Infinity && scale.max !== -Infinity) {
                        const colorIndex = this.perChainIndices && atomIndex < this.perChainIndices.length ? this.perChainIndices[atomIndex] : 0;
                        color = getRainbowColor(colorIndex, scale.min, scale.max,
                            this.colorblindMode, this.cyclicChains && this.cyclicChains.has(chainId));
                    } else {
                        // Fallback: if scale not found, use a default rainbow based on colorIndex
                        const colorIndex = (this.perChainIndices && atomIndex < this.perChainIndices.length ? this.perChainIndices[atomIndex] : 0) || 0;
                        color = getRainbowColor(colorIndex, 0, Math.max(1, colorIndex),
                            this.colorblindMode, this.cyclicChains && this.cyclicChains.has(chainId));
                    }
                }
            }

            return color;
        },

        getAtomColor(atomIndex, effectiveColorMode = null) {
            if (atomIndex < 0 || atomIndex >= this.coords.length) {
                return DEFAULT_GREY;
            }
            // same rule as getColorOverride: a side chain is coloured as its
            // residue unless it was given a colour of its own
            const ownSc = this._sidechainColorOf(atomIndex);
            if (ownSc) return ownSc;
            atomIndex = this._colorPositionFor(atomIndex);

            // Resolve color through the unified hierarchy
            // In overlay mode, determine which frame this atom belongs to from frameIdMap
            let frameIndex = this.currentFrame >= 0 ? this.currentFrame : 0;
            if (this.overlayState.enabled && this.overlayState.frameIdMap && atomIndex < this.overlayState.frameIdMap.length) {
                frameIndex = this.overlayState.frameIdMap[atomIndex];
            }

            const chainId = this.chains[atomIndex] || 'A';

            const context = {
                frameIndex: frameIndex,
                posIndex: atomIndex,
                chainId: chainId,
                renderer: this
            };

            const { resolvedMode, resolvedLiteralColor } = resolveColorHierarchy(context, null);

            // Use resolved color mode (frame color takes priority over passed-in global mode)
            // If resolveColorHierarchy found a specific mode, use it
            // IMPORTANT: 'auto' is not a real color mode, it must be resolved via _getEffectiveColorMode()
            if (resolvedMode && resolvedMode !== 'auto' && resolvedMode !== this.colorMode) {
                effectiveColorMode = resolvedMode;
            } else if (!effectiveColorMode || effectiveColorMode === 'auto' || resolvedMode === 'auto') {
                // Resolve 'auto' to actual mode - and to THIS POSITION'S, which
                // in a merged view is its own object's answer
                effectiveColorMode = this._getEffectiveColorMode(atomIndex);
            }

            // If we have a resolved literal color, use it immediately (highest priority)
            if (resolvedLiteralColor !== null) {
                let literalColor;
                if (typeof resolvedLiteralColor === 'string' && resolvedLiteralColor.startsWith('#')) {
                    literalColor = hexToRgb(resolvedLiteralColor);
                } else if (typeof resolvedLiteralColor === 'string') {
                    // Try to convert named color to hex
                    const hex = namedColorsMap[resolvedLiteralColor.toLowerCase()];
                    literalColor = hex ? hexToRgb(hex) : DEFAULT_GREY;
                } else if (resolvedLiteralColor && typeof resolvedLiteralColor === 'object' && (resolvedLiteralColor.r !== undefined || resolvedLiteralColor.g !== undefined || resolvedLiteralColor.b !== undefined)) {
                    literalColor = resolvedLiteralColor; // Already RGB object
                }
                if (literalColor) {
                    return literalColor;
                }
            }

            return this._colorForMode(atomIndex, effectiveColorMode);
        },

        // Get chain color for a given chain ID (for UI elements like sequence viewer)
        getChainColorForChainId(chainId, objectName) {
            if (!this.chainIndexMap || !chainId) {
                return DEFAULT_GREY; // Default lightened gray
            }
            // The strip belongs to ONE object - the current one unless told
            // otherwise - so a bare chain id is that object's chain id, and in
            // a merged view it has to be keyed with the object to find the
            // colour that chain is actually drawn in.
            const key = this.chainKeyFor(chainId, objectName);
            const chainIndex = (this.chainIndexMap.has(key)
                ? this.chainIndexMap.get(key)
                : this.chainIndexMap.get(chainId)) || 0;
            const colorArray = this.colorblindMode ? chainColorsColorblind : chainColors;
            const hex = colorArray[chainIndex % colorArray.length];
            return hexToRgb(hex);
        },

        // Calculate segment colors (chain or rainbow)
        // Uses getAtomColor() as single source of truth for all color logic
        /**
         * A KEY OVER EVERYTHING THE SEGMENT COLOURS READ, or null for "do not
         * try".
         *
         * The colours are a pure function of the palette and of per-position
         * data - chains, names, types, elements, pLDDTs, entropy, the per-chain
         * indices and rainbow scales, the cyclic set - plus the segment list
         * they are indexed by. None of it is a coordinate. So a frame step of a
         * trajectory recomputes an array identical to the one it replaces, and
         * this is what lets setCoords notice.
         *
         * 🔴 IT ANSWERS null RATHER THAN GUESSING. Everything below the bail-out
         * list resolves per POSITION through a hierarchy that can name a mode or
         * a literal at object, frame, chain or position scope, and a custom mode
         * is an arbitrary function of the renderer. A key over those would be a
         * list that goes stale - the failure mode this file has been bitten by
         * twice - so they are refused outright and the colours are computed, as
         * they always were. What is left is the ordinary case: one object, one
         * mode, no overrides, which is nearly every page.
         *
         * 🔴 AND THE ARRAYS ARE COMPARED BY IDENTITY, WHICH ONLY MEANS ANYTHING
         * BECAUSE addFrame SHARES THEM. Before that, every frame of a
         * trajectory carried its own equal-but-distinct chains and names, and
         * this key changed on every step for no reason. See tests/frame_share.py.
         */
        _segmentColourKey() {
            // Merged and overlay views resolve a mode per atom; a custom mode
            // is a function we cannot key on; a colour spec anywhere resolves
            // per position through the hierarchy, and a FRAME may carry one, so
            // a frame step can legitimately repaint.
            if (this.sourceGroups()) return null;
            const objectName = this.currentObjectName;
            const object = this.objectsData && this.objectsData[objectName];
            if (!object || object.color) return null;
            const frames = object.frames || [];
            for (const fr of frames) if (fr && fr.color) return null;
            const mode = this._getEffectiveColorMode();
            // Entropy is rebuilt from the alignment on every setCoords, so its
            // identity says nothing about its contents.
            if (mode === 'entropy') return null;
            // 🔴 THE MODE IN USE, NOT WHETHER ANY CUSTOM MODE EXISTS. cartoon/
            // geom.js registers `ss` on load, unconditionally and on every
            // page, so "are there custom modes?" is always yes and this key
            // never once matched. `ss` in particular MUST bail - it reads the
            // secondary-structure assignment, which is derived from the
            // coordinates and is the one thing here that a frame step does
            // move - but only when it is the mode being drawn.
            const custom = (typeof window !== 'undefined') && window.py2dmol_customColors;
            if (custom && custom[mode]) return null;

            // Identity tokens, so an array can be compared in O(1).
            if (!this._idTokens) { this._idTokens = new WeakMap(); this._idNext = 1; }
            const idOf = (v) => {
                if (v === null || v === undefined) return 0;
                if (typeof v !== 'object') return 0;
                let t = this._idTokens.get(v);
                if (!t) { t = this._idNext += 1; this._idTokens.set(v, t); }
                return t;
            };

            let h = 2166136261 >>> 0;
            const mix = (x) => { h = (((h * 16777619) >>> 0) ^ (x >>> 0)) >>> 0; };
            const mixStr = (v) => {
                const t = String(v); mix(t.length);
                for (let i = 0; i < t.length; i++) mix(t.charCodeAt(i));
            };

            mixStr(mode);
            mixStr(objectName || '');
            mix(this.colorblindMode ? 1 : 0);
            // 'object' mode colours by LOAD ORDER, so the set and its order count.
            mixStr(Object.keys(this.objectsData || {}).join('\u0001'));
            for (const a of [this.chains, this.positionNames, this.positionTypes,
                this.positionElements, this.plddts, this.entropy]) {
                mix(idOf(a));
            }
            // Derived per position from the chains and the coordinates - the
            // rainbow ramp's domain, and whether a chain closes on itself.
            const pci = this.perChainIndices;
            mix(pci ? pci.length : 0);
            if (pci) for (let i = 0; i < pci.length; i++) mix(pci[i] | 0);
            const cyc = this.cyclicChains;
            mix(cyc ? cyc.size : 0);
            if (cyc) for (const k of cyc) mixStr(k);
            const scales = this.chainRainbowScales;
            if (scales) {
                for (const k of Object.keys(scales).sort()) {
                    mixStr(k);
                    mix((scales[k].min * 1000) | 0);
                    mix((scales[k].max * 1000) | 0);
                }
            }
            // ...and the list they are indexed BY. A pair breaking or forming
            // changes which position each colour describes.
            const segs = this.segmentIndices || [];
            mix(segs.length);
            for (let i = 0; i < segs.length; i++) {
                const g = segs[i];
                mix(g.idx1 | 0); mix(g.idx2 | 0); mix(g.colorIndex | 0);
                mix(g.type ? g.type.charCodeAt(0) : 0);
                mix(g.contactColor ? 1 : 0);
            }
            return String(h) + ':' + segs.length;
        },

        _calculateSegmentColors(effectiveColorMode = null) {
            const m = this.segmentIndices.length;
            if (m === 0) return [];

            // A merged view colours per source, so each atom resolves its own
            // mode; otherwise the effective mode is cached rather than asked
            // again for every position.
            let usePerAtomColorMode = !!this.sourceGroups();
            if (!effectiveColorMode && !usePerAtomColorMode) {
                effectiveColorMode = this._getEffectiveColorMode();
            }

            // ...and, alongside them, what each END should be where the two
            // differ. The renderer cuts such a bond at its middle and paints the
            // halves from this.
            //
            // CARRIED ON THE COLOUR ARRAY, not in a field of its own. Colour
            // arrays are CACHED - recomputed only when one is missing, changes
            // length, or is explicitly invalidated - and there are two of them,
            // the plain one and the pLDDT one. A separate field is written only
            // by whichever function last ran, so a cached array would be served
            // beside halves belonging to a different segment list, or to the
            // other colour mode, and the half-colours landed on whatever bond
            // now sat at that index: carbon bonds coming out red. Riding on the
            // array makes that impossible - they are cached and invalidated as
            // one thing.
            const halves = new Array(m).fill(null);
            const out = this.segmentIndices.map((segInfo, segI) => {
                // Contacts use custom color if provided, otherwise yellow
                if (segInfo.type === 'C') {
                    if (segInfo.contactColor) {
                        return segInfo.contactColor; // Use custom color from contact file
                    }
                    return DEFAULT_CONTACT_COLOR; // Default yellow
                }

                const h = this._segmentElementHalves(segInfo);
                if (h && h.a && h.b && h.a === h.b) return h.a;
                const positionIndex = this._colorSegmentPosition(segInfo);
                // In overlay mode with per-frame colors, pass null so getAtomColor resolves per-atom
                const colorMode = usePerAtomColorMode ? null : effectiveColorMode;
                const base = this.getAtomColor(positionIndex, colorMode);
                if (h && h.a !== h.b) halves[segI] = { a: h.a || base, b: h.b || base };
                return base;
            });
            out.halves = halves;
            return out;
        },

        // Calculate pLDDT colors
        _calculatePlddtColors() {
            const m = this.segmentIndices.length;
            if (m === 0) return [];

            const colors = new Array(m);
            // see _calculateSegmentColors: the halves ride on the array
            colors.halves = new Array(m).fill(null);
            const effectiveMode = this._getEffectiveColorMode();

            // Select the appropriate plddt color function based on effective color mode
            const plddtFunc = (effectiveMode === 'deepmind') ? getPlddtAFColor : getPlddtColor;

            for (let i = 0; i < m; i++) {
                const segInfo = this.segmentIndices[i];

                // Contacts: use custom color if provided, otherwise yellow
                if (segInfo.type === 'C') {
                    const contactColor = segInfo.contactColor || DEFAULT_CONTACT_COLOR;
                    colors[i] = contactColor;
                    continue;
                }

                const elc = this._segmentElementColor(segInfo);
                if (elc) { colors[i] = elc; continue; }
                const hp = this._segmentElementHalves(segInfo);
                const positionIndex = this._colorSegmentPosition(segInfo);
                const type = segInfo.type;
                let color;

                // An EXPLICIT colour (selection tools, or set_color from
                // Python) wins over the pLDDT ramp. This array is built
                // straight from the pLDDT values and used INSTEAD of
                // _calculateSegmentColors, which is the path that consults the
                // colour hierarchy - so without this, overriding a colour did
                // nothing at all in plddt/deepmind mode, including the 'auto'
                // mode that resolves to plddt for an AlphaFold model.
                const ov = this.getColorOverride
                    ? this.getColorOverride(positionIndex) : null;
                if (ov) {
                    colors[i] = ov;
                    // 🔴 AND IT STILL HAS TWO HALVES. This branch `continue`d
                    // straight past the halves assignment at the foot of the
                    // loop, so an override flattened a mixed bond to one
                    // colour and the heteroatom end lost its element colour -
                    // in plddt/deepmind ONLY, because _calculateSegmentColors
                    // reaches its own halves line by falling through rather
                    // than by jumping. An override is the colour of the atom
                    // that has no element of its own; it was never an answer
                    // for the other end. `hp` is computed above and was simply
                    // unused here.
                    if (hp && hp.a !== hp.b) {
                        colors.halves[i] = { a: hp.a || ov, b: hp.b || ov };
                    }
                    continue;
                }

                if (type === 'L') {
                    const plddt1 = (this.plddts[positionIndex] !== null && this.plddts[positionIndex] !== undefined) ? this.plddts[positionIndex] : 50;
                    color = plddtFunc(plddt1, this.colorblindMode);
                } else {
                    const plddts = this.plddts;
                    const plddt1 = (plddts[positionIndex] !== null && plddts[positionIndex] !== undefined) ? plddts[positionIndex] : 50;
                    const plddt2_idx = (segInfo.idx2 < this.coords.length) ? segInfo.idx2 : segInfo.idx1;
                    const plddt2 = (plddts[plddt2_idx] !== null && plddts[plddt2_idx] !== undefined) ? plddts[plddt2_idx] : 50;
                    color = plddtFunc((plddt1 + plddt2) / 2, this.colorblindMode);
                }

                if (hp && hp.a !== hp.b) {
                    colors.halves[i] = { a: hp.a || color, b: hp.b || color };
                }
                colors[i] = color;
            }
            return colors;
        },

        // Resolve per-segment near/far endpoint colours for the tube style
        // without mutating colors.halves (which the cartoon path reserves for
        // heteroatom splits; see tests/element_halves.py).
        _tubeEndpointColors(colors) {
            const segs = this.segmentIndices || [];
            const m = segs.length;
            if (!colors || !m) return null;
            if (!this._tubeEndsCache) this._tubeEndsCache = new WeakMap();
            const cached = this._tubeEndsCache.get(colors);
            if (cached && cached.segs === segs && cached.segLen === m) return cached;

            const nCoords = (this.coords && this.coords.length) || 0;
            const bbNext = new Int32Array(nCoords);
            bbNext.fill(-1);
            const hasScFn = typeof this._isSidechainSegment === 'function';
            for (let k = 0; k < m; k++) {
                const sg = segs[k];
                if (!sg || sg.idx1 === sg.idx2) continue;
                if (sg.type !== 'P' && sg.type !== 'D' && sg.type !== 'R') continue;
                if (hasScFn && this._isSidechainSegment(sg)) continue;
                if (sg.idx1 >= 0 && sg.idx1 < nCoords && bbNext[sg.idx1] < 0) {
                    bbNext[sg.idx1] = k;
                }
            }

            const near = new Array(m);
            const far = new Array(m);
            const halves = colors.halves || null;
            const hasGetAtomColor = typeof this.getAtomColor === 'function';
            for (let i = 0; i < m; i++) {
                const sg = segs[i];
                const base = colors[i];
                if (!sg || !base || sg.type === 'C' || sg.idx1 === sg.idx2) {
                    near[i] = base;
                    far[i] = base;
                    continue;
                }
                const hv = halves && halves[i];
                if (hv && hv.a && hv.b) {
                    near[i] = hv.a;
                    far[i] = hv.b;
                    continue;
                }
                near[i] = base;
                const isSc = hasScFn && !!this._isSidechainSegment(sg);
                if ((sg.type === 'P' || sg.type === 'D' || sg.type === 'R') && !isSc) {
                    const nextIdx = (sg.idx2 >= 0 && sg.idx2 < nCoords) ? bbNext[sg.idx2] : -1;
                    const nextSg = nextIdx >= 0 ? segs[nextIdx] : null;
                    if (nextSg && nextSg.type === sg.type && nextSg.chainId === sg.chainId && colors[nextIdx]) {
                        far[i] = colors[nextIdx];
                    } else if (hasGetAtomColor) {
                        far[i] = this.getAtomColor(sg.idx2) || base;
                    } else {
                        far[i] = base;
                    }
                } else if (sg.type === 'L' && !isSc && hasGetAtomColor) {
                    far[i] = this.getAtomColor(sg.idx2) || base;
                } else {
                    far[i] = base;
                }
            }
            const entry = { segs, segLen: m, near, far };
            this._tubeEndsCache.set(colors, entry);
            return entry;
        },

        /**
         * Compares two rotation matrices for equality.
         * @param {Array} m1 - First rotation matrix
         * @param {Array} m2 - Second rotation matrix
         * @returns {boolean} True if matrices are equal (within tolerance)
         */
        _rotationMatricesEqual(m1, m2) {
            if (!m1 || !m2) return false;
            const tolerance = 1e-6;
            for (let i = 0; i < 3; i++) {
                for (let j = 0; j < 3; j++) {
                    if (Math.abs(m1[i][j] - m2[i][j]) > tolerance) {
                        return false;
                    }
                }
            }
            return true;
        },

        /**
         * Creates a deep copy of a rotation matrix.
         * @param {Array} matrix - Rotation matrix to copy
         * @returns {Array} Deep copy of matrix
         */
        _deepCopyMatrix(matrix) {
            return [
                [matrix[0][0], matrix[0][1], matrix[0][2]],
                [matrix[1][0], matrix[1][1], matrix[1][2]],
                [matrix[2][0], matrix[2][1], matrix[2][2]]
            ];
        },

        /**
         * Resolves contact specification to position indices.
         * @param {Array} contact - Contact specification: [idx1, idx2, weight, color?] or [chain1, res1, chain2, res2, weight, color?]
         * @returns {{idx1: number, idx2: number, weight: number, color: {r: number, g: number, b: number}|null}|null} Resolved indices, weight, and color or null if invalid
         */
        /**
         * ONE END OF A CONTACT, WRITTEN AS AN ADDRESS.
         *
         *     {object: 'A', chain: 'X', residue: 12},
         *     {object: 'B', position: 34},
         *
         * Resolved against the WHOLE merged array, which is what lets the two
         * ends live in different structures. `object` picks the slice to search
         * - without it the search is global, and with two structures on screen
         * that means chain A of whichever comes first.
         *
         * `residue` is the author number from the file; `position` is an index
         * into that object's own numbering, or the merged array's when no
         * object is named. Returns -1 for anything it cannot find, and the
         * caller drops the contact.
         */
        _resolveContactEnd(end) {
            if (typeof end === 'number') return end;
            if (!end || typeof end !== 'object') return -1;
            if (end.object !== undefined && end.object !== null) {
                if (!this.hasObject(end.object)) return -1;
                if (typeof this.drawnObjects === 'function' && !this.drawnObjects().includes(end.object)) {
                    return -1;
                }
            }
            // ...THE SAME SELECTOR AS EVERYTHING ELSE, which is what stops an
            // endpoint growing its own key names. It had `residue` where the
            // grammar says `residues`, and `position` where it says
            // `positions` - near-misses of exactly the kind that make an API
            // feel bigger than it is.
            //
            // EXACTLY ONE POSITION, or it is not an address. A selector that
            // matches a whole chain is a perfectly good selector and a
            // hopeless endpoint, and silently taking its first position would
            // draw a line to a residue nobody named.
            const set = positionsFor(this, end);
            if (set.size === 1) return set.values().next().value;
            console.warn('py2dmol: a contact endpoint must name ONE residue;'
                + ` ${JSON.stringify(end)} names ${set.size}`);
            return -1;
        },
    },
    statics: {
        get SELECTION_BAND() { return selectionBandFor; },
        get ELEMENT_COLORS() {
            return {
                N: { r: 51, g: 51, b: 255 },      // blue
                O: { r: 255, g: 76, b: 76 },      // red
                S: { r: 229, g: 198, b: 64 },     // gold
                SE: { r: 240, g: 161, b: 54 },    // a warmer gold
                // THE REST IS PYMOL'S TABLE, read off layer1/Color.cpp and
                // converted from its 0..1 floats - so a reader who knows PyMOL
                // already knows these colours. The four above turn out to be
                // PyMOL's too (nitrogen 0.2/0.2/1, oxygen 1/0.3/0.3, sulfur
                // 0.9/0.775/0.25); only selenium differs, and that one is kept
                // as it is - PyMOL's is a flat orange, this is warmer and reads
                // beside the gold sulfur it usually accompanies.
                //
                // The metals are the reason this table grew. A lone ion takes
                // its colour from here (idx1 === idx2, so both `halves` agree
                // and _segmentElementColor returns it) - and with no entry it
                // fell back to the position's own colour, so a zinc came out
                // whatever the ligand palette handed it: orange in one chain,
                // green in the next, which says nothing about what it is.
                H: { r: 230, g: 230, b: 230 },   // 0.9 grey, not white
                P: { r: 255, g: 128, b: 0 },      // orange
                F: { r: 179, g: 255, b: 255 },   // pale cyan, PyMOL's
                CL: { r: 31, g: 240, b: 31 },     // green
                BR: { r: 166, g: 41, b: 41 },
                I: { r: 148, g: 0, b: 148 },
                // group 1 and 2: violet and green, the CPK convention
                NA: { r: 171, g: 92, b: 242 },
                K: { r: 143, g: 64, b: 212 },
                MG: { r: 138, g: 255, b: 0 },
                CA: { r: 61, g: 255, b: 0 },
                // ...and the transition metals, which is what a structure
                // usually has one of
                MN: { r: 156, g: 122, b: 199 },
                FE: { r: 224, g: 102, b: 51 },    // rust
                CO: { r: 240, g: 144, b: 160 },
                NI: { r: 80, g: 208, b: 80 },
                CU: { r: 200, g: 128, b: 51 },    // copper
                ZN: { r: 125, g: 128, b: 176 },   // silver, slightly blue
                MO: { r: 84, g: 181, b: 181 },
                CD: { r: 255, g: 217, b: 143 },
                PT: { r: 208, g: 208, b: 224 },
                AU: { r: 255, g: 209, b: 35 },    // gold, and actually gold
                HG: { r: 184, g: 184, b: 208 },
                // CARBON IS DELIBERATELY ABSENT and must stay absent: a null
                // sends the atom to its residue's own colour, so a coloured
                // side chain stays coloured with only its heteroatoms standing
                // out. Adding C here would repaint every ligand mid-grey.
            };
        },
    },
});
}());
