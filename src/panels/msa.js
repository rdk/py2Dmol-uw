// ============================================================================
// src/panels/msa.js
// -------------------------------
// AI Context: MSA VIEWER
// - Visualizes Multiple Sequence Alignments.
// - Supports multiple modes: MSA, PSSM, Logo, Coverage.
// - Implements client-side filtering and sorting of sequences.
// ============================================================================
// MSA VIEWER MODULE
// ============================================================================
/**
 * DATA FLOW ARCHITECTURE
 * 
 * 1. SOURCE DATA (immutable after loading)
 *    sourceMSA ← Loaded from file/API, never modified
 *    
 * 2. FILTERING PIPELINE (creates displayedMSA)
 *    sourceMSA 
 *      → buildSelectionMask()           [marks selected/dimmed positions]
 *      → filterByCoverage()             [filters sequences by coverage]
 *      → filterByIdentity()             [filters sequences by identity]
 *      → sortByIdentity()               [sorts by identity (optional)]
 *      → displayedMSA                   [final data with selectionMask]
 * 
 * 3. RENDERING (all 4 modes read displayedMSA)
 *    displayedMSA → MSA Mode      [direct visualization]
 *    displayedMSA → PSSM Mode     [via computePositionFrequencies]
 *    displayedMSA → Logo Mode     [via computePositionFrequencies]
 *    displayedMSA → Coverage Mode [via computeCoverageDataset]
 * 
 * 4. UPDATE TRIGGERS (re-run pipeline)
 *    - Selection change          → applyFiltersAndRender()
 *    - Coverage slider           → applyFiltersAndRender()
 *    - Identity slider           → applyFiltersAndRender()
 *    - Sort toggle               → applyFiltersAndRender()
 * 
 * NAMING CONVENTIONS:
 *    compute*    - Pure calculations (no state changes)
 *    filter*     - Returns filtered subset
 *    apply*      - Updates state + triggers render
 *    build*      - Creates canvas/view setup
 *    render*     - Draws to canvas
 *    get*        - Retrieves/derives data
 */

(function () {
    'use strict';

    // Uses shared window.C2S(width, height, { trackTransforms: true }) from src/core/svg.js.
    const { DAYHOFF_GROUP_DEFINITIONS, DAYHOFF_COLORS, DAYHOFF_GROUPS, AMINO_ACIDS_ORDERED, DAYHOFF_GROUP_BOUNDARIES, getDayhoffColor, AMINO_ACID_BACKGROUND_FREQUENCIES, getBackgroundFrequency, clamp01, isQuerySequence, isGapResidue, computeSequenceCoverage, computeSequenceIdentity, blockOccupancy, occupancyMaskCache, occupancyMask, scoringMaskFor, annotateChainBlocks, chainsOfBlocks, UNIPROT_ENTRY_NAME, speciesOfRow, rowsBySpecies, rowsWithoutQuery, pairedRowsOnly, splitByChainBlocks, combinePairedAlignments, COVERAGE_COLOR_STOPS, interpolateColor, getCoverageColor, filterByCoverage, filterByIdentity, sortByIdentity, readFastaRecords, A3M_CLEAN, FASTA_CLEAN, parseA3M, parseFasta, parseSTO, computeColumnMap, padOrTruncateSequence, getEntropyColor, extractSequences, mapEntropyToStructure, computeMSAProperties } = _py2dmolMsaData;
    const { LETTER_BASE_FONT, glyphMetricsCache, getGlyphMetrics, drawScaledLetter, SEQUENCE_ROW_HEIGHT, CHAR_WIDTH, NAME_COLUMN_WIDTH, Y_AXIS_WIDTH, TICK_ROW_HEIGHT, TICK_INTERVAL, TARGET_DPI, STANDARD_DPI, DPI_MULTIPLIER, SCROLLBAR_WIDTH, SCROLLBAR_PADDING, SCROLLBAR_TRACK_COLOR, SCROLLBAR_THUMB_COLOR, SCROLLBAR_THUMB_COLOR_NO_SCROLL, MIN_CANVAS_WIDTH, DEFAULT_COVERAGE_HEIGHT, clearCanvas, getCanvasPositionFromMouse, truncateSequenceName, getCharWidthForMode, getContainerDimensions, getMSAStageDimensions, getLogicalCanvasDimensions, getScrollableAreaForMode, getScrollableAreaDimensions, CHAIN_RULE_COLOR, CHAIN_LABEL_COLOR, CHAIN_LABEL_FONT, CHAIN_LABEL_PAD, chainLabelPlacements, drawChainBoundaries, truncateText, drawSequenceLabel, downloadFile, ensureValidDimensions, clampMin, ensurePositive, createCanvasElement, createCanvasContainer, createResizeHandle, recalculateScaleFactors } = _py2dmolMsaRender;

    // === Letter-mode helpers (WebLogo-style glyph scaling) ===

    // ============================================================================
    // INTERNAL STATE
    // ============================================================================
    // ============================================================================
    // DATA STATE - Single Source of Truth
    // ============================================================================

    // Primary MSA data (what user currently sees after all filters applied)
    let displayedMSA = null; // { sequences: [], querySequence: string, queryLength: number, residueNumbers: [] }

    // Source data (immutable after loading, never filtered)
    let sourceMSA = null; // Original unfiltered MSA data

    // Position mapping
    let positionToResidueMap = null; // Array mapping MSA positions to structure residue_numbers values

    // Canvas data for each mode
    let msaCanvasData = null; // Canvas-based structure for MSA mode
    let pssmCanvasData = null; // Canvas-based structure for PSSM mode
    let logoCanvasData = null; // Canvas-based structure for Logo mode
    let coverageCanvasData = null; // Canvas-based structure for Coverage mode

    // View state
    let msaViewMode = 'msa'; // 'msa', 'pssm', 'logo', or 'coverage'
    let useBitScore = true; // true for bit-score, false for probabilities
    let renderScheduled = false;
    let msaRenderRaf = 0;
    const msaDeferredTimers = new Set();
    const boundMsaRenderers = typeof WeakSet === 'function' ? new WeakSet() : null;

    // Filter and sort settings
    let shouldSortByIdentity = true; // true for sorted by similarity, false for original order
    let activeChainId = null; // Current chain ID
    let minCoverageThreshold = 0.75;
    let previewCoverageThreshold = 0.75;
    let minIdentityThreshold = 0.15;
    let previewIdentityThreshold = 0.15;

    // Virtual scrolling state
    let visibleSequenceStart = 0;
    let visibleSequenceEnd = 0;
    let scrollTop = 0;
    let scrollLeft = 0;

    // DPI scaling

    // Scrollbar constants

    // Amino acid groups with custom colors

    DAYHOFF_GROUP_DEFINITIONS.forEach(group => {
        DAYHOFF_COLORS[group.name] = group.color;
        group.aminoAcids.forEach(aa => {
            DAYHOFF_GROUPS[aa] = group.name;
        });
    });
    DAYHOFF_COLORS.gap = { r: 200, g: 200, b: 200 };
    DAYHOFF_COLORS.other = { r: 150, g: 150, b: 150 };

    let currentIndex = 0;
    for (let i = 1; i < DAYHOFF_GROUP_DEFINITIONS.length; i++) {
        currentIndex += DAYHOFF_GROUP_DEFINITIONS[i - 1].aminoAcids.length;
        DAYHOFF_GROUP_BOUNDARIES.push(currentIndex);
    }

    // Standard amino acid background frequencies
    // These are the natural occurrence frequencies of amino acids in proteins

    // Callbacks
    let callbacks = {
        getRenderer: null
    };

    // ============================================================================
    // CONSTANTS
    // ============================================================================

    // ============================================================================
    // HELPER FUNCTIONS
    // ============================================================================

    // ============================================================================
    // UTILITY FUNCTIONS
    // ============================================================================

    function scheduleRender() {
        if (renderScheduled) return;
        renderScheduled = true;
        msaRenderRaf = requestAnimationFrame(() => {
            msaRenderRaf = 0;
            renderScheduled = false;
            renderForMode(msaViewMode);
        });
    }

    function buildViewForMode(mode) {
        switch (mode) {
            case 'msa':
                buildMSAView();
                break;
            case 'pssm':
                buildPSSMView();
                break;
            case 'logo':
                buildLogoView();
                break;
            case 'coverage':
                buildCoverageView();
                break;
        }
    }

    function renderForMode(mode) {
        switch (mode) {
            case 'msa':
                renderMSACanvas();
                break;
            case 'pssm':
                renderPSSMCanvas();
                break;
            case 'logo':
                renderLogoCanvas();
                break;
            case 'coverage':
                renderCoverageCanvas();
                break;
        }
    }

    // ============================================================================
    // CORE COMPUTATIONS (Pure Functions)
    // ============================================================================

    // INVARIANT: PAIRED ALIGNMENTS: ONE QUERY, SEVERAL CHAINS A multimer alignment is the chains' queries concatenated, and row s is one...
    // Full note: docs/INCIDENT_HISTORIES.md#msa-l207-paired-alignments-one-query

    /** Which blocks this row has any residue in. */

    /**
     * The columns a row is scored over: its own blocks, ANDed with a selection.
     *
     * Cached by occupancy pattern, because a two-chain alignment has three of
     * them and ten thousand rows - building an array per row per filter pass is
     * the difference between a mask and a memory leak with a heartbeat.
     */

    /** A row's scoring mask, or the selection mask unchanged when unpaired. */

    /**
     * Record each row's blocks, and score it over them. Idempotent.
     *
     * Called on BOTH `sequences` and `sequencesOriginal`: sortByIdentity copies
     * its records, so the two arrays hold different objects, and the filter
     * pipeline reads the ORIGINAL one - annotating only what is on screen would
     * be scored correctly until the first filter pass and wrongly after it.
     */

    /** The chains a paired alignment spans, or null. */

    // INVARIANT: PAIRING PER-CHAIN ALIGNMENTS BY SPECIES THE ALPHAFOLD 3 SERVER SHIPS ITS PAIRING AS FOUR FILES, AND THEY ARE NOT ROW-ALIGNED.
    // Full note: docs/INCIDENT_HISTORIES.md#msa-l253-pairing-per-chain-alignments

    /**
     * The organism an alignment row belongs to, or null.
     *
     * 🔴 THE UNIPROT ENTRY NAME, NOT `OX=`, BECAUSE THAT IS WHAT ALPHAFOLD
     * PAIRS ON. `msa_features.extract_species_ids` reads the mnemonic out of
     * `sp|P56422|MOAE_HELPY` and gets `HELPY`; `OX=` is the numeric taxon and
     * separates STRAINS - 85962, 102617 and 210 are three ids for Helicobacter
     * pylori, and on one real two-chain download pairing by them found 514
     * "species" where the model saw far fewer and paired more deeply. A viewer
     * that pairs differently from the model shows a picture of an alignment
     * nothing was folded from.
     *
     * `OX=`/`TaxID=` remains as a FALLBACK and only that: it is what a header
     * with no UniProt entry name can still answer, and it is never consulted
     * when the entry name is there.
     */

    /** Rows grouped by species, in file order - which is similarity order. */

    /** Every row of an alignment except the query. */

    /**
     * A paired alignment with its unpaired rows taken out.
     *
     * 🔴 A PAIRED VIEW ANSWERS "WHICH ORGANISMS HAVE BOTH CHAINS", and the
     * unpaired rows do not answer it. They are half a row each - one chain's
     * homolog with the other chain's columns gapped - so in the coverage plot
     * they are a block-diagonal staircase under the thing you came to look at,
     * and in the conservation they are depth that says nothing about the
     * interface.
     *
     * NOTHING IS LOST BY DROPPING THEM HERE, and that is the condition on this
     * being right: every chain's own alignment is registered beside the paired
     * one - supplied by the source, or sliced off the concatenation by
     * splitByChainBlocks - so the full depth is one entry away in the picker.
     * A row counts as paired when it occupies more than one block, which on
     * three chains includes a row that has two of them.
     */

    /**
     * A concatenated alignment cut back into one alignment per chain.
     *
     * The columns of a block, with the rows that have nothing in them dropped -
     * which for the unpaired block is most of them. It is what makes
     * `pairedRowsOnly` safe: the rows it removes are still here, at their own
     * chain's width, where they mean what they always meant.
     */

    /**
     * Per-chain alignments as ONE alignment over the concatenated query.
     *
     * @param {{chain: string, paired: Object|null, unpaired: Object|null}[]} perChain
     *   in the order the chains appear in the structure
     * @returns {Object|null} an msaData carrying chainBlocks, or null
     */

    // ============================================================================
    // SELECTION STATE HELPERS
    // ============================================================================

    /**
     * Get current selection state from renderer
     * @returns {{positions: Map|null, chains: Array<string>|null}}
     */
    function getSelectionState() {
        if (!callbacks.getRenderer) {
            return { positions: null, chains: null };
        }

        const renderer = callbacks.getRenderer();
        if (!renderer?.currentObjectName) {
            return { positions: null, chains: null };
        }

        const obj = renderer.objectsData[renderer.currentObjectName];
        if (!obj?.msa || !activeChainId) {
            return { positions: null, chains: null };
        }

        // Get chains that map to this MSA.
        // A PAIRED ALIGNMENT ANSWERS FOR ITSELF. `chainToSequence` holds one
        // entry per chain, so a chain that also has its own alignment resolves
        // to that one - and the dimming would then be computed for a different
        // MSA from the one on screen. The blocks name the chains directly.
        const blockChains = chainsOfBlocks(sourceMSA);
        const querySeq = obj.msa.chainToSequence[activeChainId];
        const msaEntry = querySeq && obj.msa.msasBySequence[querySeq];
        const chains = blockChains || msaEntry?.chains || [activeChainId];

        // Get selection positions from object's MSA state (per-object storage)
        const positions = obj.msa.selectedPositions !== undefined
            ? obj.msa.selectedPositions
            : null;

        return { positions, chains };
    }

    // ============================================================================
    // FILTERING & TRANSFORMATION
    // ============================================================================

    /**
     * Unified filtering pipeline - applies all filters in correct order
     * @param {Object} sourceData - Original unfiltered MSA data
     * @param {Object} options - Filter options
     * @returns {Object} Filtered MSA data
     */
    function computeFilteredMSA(sourceData, options = {}) {
        const {
            selectedPositions = null,
            chains = null,
            minCoverage = minCoverageThreshold,
            minIdentity = minIdentityThreshold,
            shouldSort = shouldSortByIdentity
        } = options;

        // Prepare base data structure
        const baseMSAData = {
            sequences: sourceData.sequencesOriginal || sourceData.sequences,
            querySequence: sourceData.querySequence,
            queryLength: sourceData.queryLength,
            queryIndex: sourceData.queryIndex || 0
        };
        // 🔴 `chainBlocks` TRAVELS WITH THE ALIGNMENT, and the return below is
        // rebuilt field by field - so a key not named there is a key thrown
        // away, and the filtered copy that reaches every view would be a
        // paired MSA that has forgotten it is one: no boundaries drawn, no
        // block-aware scores, and the unpaired rows deleted by the very next
        // pass. It is a local rather than a field of baseMSAData because the
        // three filter calls take it as an argument; one reader, one writer.
        const blocks = sourceData.chainBlocks || null;
        if (sourceData.residueNumbers) {
            baseMSAData.residueNumbers = [...sourceData.residueNumbers];
        }
        if (sourceData.sequencesOriginal) {
            baseMSAData.sequencesOriginal = sourceData.sequencesOriginal;
        }

        // 1. Build selection mask (marks selected vs dimmed positions) - for visual dimming only
        const selectionProcessed = buildSelectionMask(baseMSAData, chains, selectedPositions);

        // 2. Filter by coverage (removes low-coverage sequences)
        // Note: Pass null for mask so filtering is based on all positions, not just selected ones
        let filtered = filterByCoverage(selectionProcessed.sequences, minCoverage, null, blocks);

        // 3. Filter by identity (removes low-identity sequences)
        // Note: Pass null for mask so filtering is based on all positions, not just selected ones
        filtered = filterByIdentity(filtered, selectionProcessed.querySequence, minIdentity, null, blocks);

        // 4. Sort if enabled
        // Note: Pass null for mask so sorting is based on all positions, not just selected ones
        if (shouldSort) {
            filtered = sortByIdentity(filtered, selectionProcessed.querySequence, selectionProcessed.queryLength, null, blocks);
        }

        return {
            sequences: filtered,
            querySequence: selectionProcessed.querySequence,
            queryLength: selectionProcessed.queryLength,
            queryIndex: selectionProcessed.queryIndex || 0,
            residueNumbers: selectionProcessed.residueNumbers,
            chainBlocks: blocks,
            selectionMask: selectionProcessed.selectionMask // Include selection mask for dimming
        };
    }

    /**
     * By identity, query first - and in a paired alignment, PAIRED first.
     *
     * 🔴 THE BLOCK STRUCTURE IS THE PICTURE, AND AN IDENTITY SORT SHUFFLES IT
     * AWAY. A paired alignment arrives as the paired rows stacked above the
     * unpaired ones, and that stacking is what makes the coverage view read as
     * a solid slab over a block-diagonal staircase. Sorted on identity alone,
     * a well-conserved single-chain homolog outranks a distant paired one and
     * the two groups interleave into a speckle that says nothing about
     * pairing. So pairing is the FIRST key and identity the second, which
     * leaves the ordering inside each group exactly what it always was.
     */

    /**
     * The records in a FASTA-shaped file: `>header` then sequence lines.
     *
     * ONE READER, TWO FORMATS. parseA3M and parseFasta each carried their own
     * copy of this loop - twenty-five identical lines whose ONLY difference was
     * what they did to the accumulated sequence. A3M strips the lowercase
     * insertion columns; plain FASTA keeps the gaps and only upper-cases. That
     * is the `clean` argument, and it is the whole of the difference.
     *
     * The two copies had already begun to drift in their comments, which is how
     * copies go before they drift in their code.
     */

    // A3M: lowercase columns are insertions relative to the query, and are
    // dropped so every row lines up with it.
    // FASTA: the alignment is already rectangular; keep the gaps as they are.

    // Get canvas container dimensions (accounting for padding)

    // Helper specifically for coverage mode: measure available width next to header

    /**
     * Calculate scroll limits for a given mode
     * @param {string} mode - 'msa', 'pssm', 'logo', or 'coverage'
     * @param {number} charWidth - Character width for the mode
     * @param {number} canvasWidth - Canvas width
     * @param {number} canvasHeight - Canvas height
     * @returns {Object} Object with horizontal and vertical scroll limits
     */
    function getScrollLimitsForMode(mode, charWidth, canvasWidth, canvasHeight) {
        // For coverage mode, use sourceMSA if available
        const dataToUse = (mode === 'coverage' && sourceMSA) ? sourceMSA : displayedMSA;
        if (!dataToUse) {
            return {
                horizontal: { total: 0, max: 0 },
                vertical: { total: 0, max: 0 }
            };
        }

        const { scrollableAreaX, scrollableAreaWidth, scrollableAreaHeight } =
            getScrollableAreaForMode(mode, canvasWidth, canvasHeight);

        const totalScrollableWidth = dataToUse.queryLength * charWidth;
        const maxScrollX = Math.max(0, totalScrollableWidth - scrollableAreaWidth);

        let totalScrollableHeight = 0;
        let maxScrollY = 0;

        if (mode === 'msa') {
            totalScrollableHeight = (dataToUse.sequences.length - 1) * SEQUENCE_ROW_HEIGHT;
            maxScrollY = Math.max(0, totalScrollableHeight - scrollableAreaHeight);
        }

        return {
            horizontal: {
                total: totalScrollableWidth,
                max: maxScrollX
            },
            vertical: {
                total: totalScrollableHeight,
                max: maxScrollY
            }
        };
    }

    function clampScrollTop(canvasHeight) {
        if (!displayedMSA) return;
        const { scrollableAreaHeight } = getScrollableAreaDimensions(canvasHeight);
        const totalScrollableHeight = (displayedMSA.sequences.length - 1) * SEQUENCE_ROW_HEIGHT;
        const maxScroll = Math.max(0, totalScrollableHeight - scrollableAreaHeight);
        scrollTop = Math.max(0, Math.min(scrollTop, maxScroll));
    }

    function clampScrollLeft(canvasWidth, charWidth) {
        if (!displayedMSA) return;
        let scrollableAreaX = 0;
        if (msaViewMode === 'msa') {
            scrollableAreaX = NAME_COLUMN_WIDTH;
        } else if (msaViewMode === 'pssm') {
            scrollableAreaX = CHAR_WIDTH;
        } else if (msaViewMode === 'logo') {
            scrollableAreaX = Y_AXIS_WIDTH;
        }

        const scrollableAreaWidth = canvasWidth - scrollableAreaX - (msaViewMode === 'msa' ? SCROLLBAR_WIDTH : 0);
        const totalContentWidth = displayedMSA.queryLength * charWidth;
        const maxScrollLeft = Math.max(0, totalContentWidth - scrollableAreaWidth);
        scrollLeft = Math.max(0, Math.min(scrollLeft, maxScrollLeft));
    }

    function getVisibleSequenceRange(canvasHeight) {
        if (!displayedMSA || !msaCanvasData) return { start: 0, end: 0 };
        const { scrollableAreaHeight } = getScrollableAreaDimensions(canvasHeight);
        clampScrollTop(canvasHeight);
        const startSequenceIndex = Math.max(1, Math.floor(scrollTop / SEQUENCE_ROW_HEIGHT));
        const visibleRows = Math.ceil(scrollableAreaHeight / SEQUENCE_ROW_HEIGHT);
        // Minimal buffer - just 1 sequence above and 2 below for smooth edges
        const topBuffer = 1;
        const bottomBuffer = 2;
        const start = Math.max(1, startSequenceIndex - topBuffer);
        const endSequenceIndex = Math.min(displayedMSA.sequences.length, startSequenceIndex + visibleRows + bottomBuffer);
        return { start: start, end: endSequenceIndex };
    }

    // ============================================================================
    // WHERE ONE CHAIN ENDS AND THE NEXT BEGINS
    // ============================================================================
    //
    // 🔴 A BOUNDARY IS DRAWN IN COLUMNS, AND EVERYTHING ELSE HERE IS TOO -
    // which is the one thing that keeps this honest. `panels/heatmap.js` has the
    // same drawing and learned it the hard way: it held its boxes in RESIDUES
    // and drew them in CELLS, and the same rectangle came out 1.2x off in one
    // of the two places it was drawn. Blocks are columns of the alignment, the
    // canvases lay out columns, and there is no second unit to convert to.

    /**
     * A rule at each internal chain boundary, and each chain's letter.
     *
     * The label is placed at the leftmost VISIBLE column of its block rather
     * than at the block's centre, so a chain scrolled half off the canvas is
     * still named - the centre of a long block is off screen most of the time.
     *
     * @param {Object} opts
     * @param {function(number): number} opts.xOf  column -> canvas x
     */
    // The clear space a chain letter keeps around itself. It shares the tick
    // row with the residue numbers, and 3px of lead put the letter on top of a
    // digit whenever a tick fell near a boundary - which is most boundaries,
    // since a block starts at a round number about as often as anywhere else.

    /**
     * Where each visible chain letter goes, as boxes.
     *
     * 🔴 ONE ANSWER, READ TWICE: the tick row asks so it can leave the space,
     * and the label pass asks so it can draw in it. Two copies of this
     * arithmetic would drift by a pixel and the gap would close again.
     */

    /** The blocks the view is currently drawing, or null. */
    function activeChainBlocks() {
        const blocks = displayedMSA?.chainBlocks;
        return blocks && blocks.length > 1 ? blocks : null;
    }

    function drawTickMarks(ctx, logicalWidth, scrollLeft, charWidth, scrollableAreaX, minX, maxX, tickY = 0) {
        if (!displayedMSA) return;
        const tickRowHeight = TICK_ROW_HEIGHT;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, tickY, logicalWidth, tickRowHeight);

        const visibleStartPos = Math.floor(scrollLeft / charWidth);
        const visibleEndPos = Math.min(displayedMSA.queryLength, visibleStartPos + Math.ceil((maxX - minX) / charWidth) + 1);

        // Use filtered residueNumbers from displayedMSA if available, otherwise fall back to global positionToResidueMap
        const residueNumbers = displayedMSA.residueNumbers || positionToResidueMap;

        // THE CHAIN LETTERS COME FIRST, as boxes, because they and the
        // residue numbers share this one 15px row and the letter is the thing
        // that must stay legible: a number can be inferred from its
        // neighbours, and "which chain am I looking at" cannot.
        const tickBlocks = activeChainBlocks();
        const labelBoxes = tickBlocks ? chainLabelPlacements(ctx, {
            blocks: tickBlocks,
            xOf: (col) => scrollableAreaX - scrollLeft + col * charWidth,
            minX, maxX
        }) : [];

        let xOffset = scrollableAreaX - (scrollLeft % charWidth);
        for (let pos = visibleStartPos; pos < visibleEndPos && pos < displayedMSA.queryLength; pos++) {
            // Use residue_numbers if available, otherwise use 1-based position numbering
            let tickValue;
            if (residueNumbers && pos < residueNumbers.length && residueNumbers[pos] !== null) {
                tickValue = residueNumbers[pos];
            } else {
                tickValue = pos + 1; // Default: 1-based position numbering (for filtered positions)
            }

            // Show tick at position 1, or every TICK_INTERVAL positions
            // For residue_numbers, show tick if it's 1 or divisible by TICK_INTERVAL
            const shouldShowTick = (tickValue === 1 || tickValue % TICK_INTERVAL === 0);

            if (shouldShowTick) {
                const tickX = xOffset;
                if (tickX + charWidth >= minX && tickX < maxX) {
                    const drawX = Math.max(minX, tickX);
                    const drawWidth = Math.min(charWidth, maxX - drawX);
                    const centerX = drawX + drawWidth / 2;
                    ctx.font = '10px monospace';
                    const half = ctx.measureText(tickValue.toString()).width / 2;
                    // ...and a number that would land in a chain letter's clear
                    // space is not drawn. Dimming or shifting it would put two
                    // things in one place by another name.
                    const clash = labelBoxes.some((box) =>
                        centerX + half > box.left && centerX - half < box.right);
                    if (!clash) {
                        ctx.fillStyle = '#333';
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(tickValue.toString(), centerX, tickY + tickRowHeight / 2);
                    }
                }
            }
            xOffset += charWidth;
        }

        // ...and the chains, in every view that draws a tick row: the MSA, the
        // PSSM, the logo and both of their exports. One call, because the tick
        // row is the one piece of furniture all four share.
        const blocks = activeChainBlocks();
        if (blocks) {
            drawChainBoundaries(ctx, {
                blocks,
                xOf: (col) => scrollableAreaX - scrollLeft + col * charWidth,
                top: tickY,
                bottom: tickY + tickRowHeight,
                minX, maxX,
                labelY: tickY + tickRowHeight / 2
            });
        }
    }

    /**
     * Build mapping from MSA positions to structure residue_numbers values
     * @param {string} chainId - Chain ID to map
     * @returns {Array|null} - Array mapping MSA position to residue_numbers, or null if not available
     */
    function computePositionToResidueMapping(chainId, querySequence = null) {
        if (!callbacks.getRenderer) return null;

        const renderer = callbacks.getRenderer();
        if (!renderer || !renderer.currentObjectName) return null;

        const obj = renderer.objectsData[renderer.currentObjectName];
        if (!obj || !obj.frames || obj.frames.length === 0) return null;
        if (!obj.msa || !obj.msa.msasBySequence || !obj.msa.chainToSequence) return null;

        const frame = obj.frames[renderer.currentFrame >= 0 ? renderer.currentFrame : 0];
        if (!frame || !frame.chains || !frame.residue_numbers) return null;

        // A PAIRED ALIGNMENT IS NOT ONE CHAIN'S, so the ticks are not one
        // chain's either: every block carries its own chain's numbering, and
        // the column map is what knows which is which.
        const columnMap = computeColumnMap(sourceMSA, frame);
        if (columnMap) return columnMap.map(entry => (entry ? entry.residueNumber : null));

        const querySeq = obj.msa.chainToSequence[chainId];
        if (!querySeq) return null;

        const msaEntry = obj.msa.msasBySequence[querySeq];
        if (!msaEntry) return null;

        // Use provided querySequence or fall back to stored MSA data
        const msaQuerySequence = querySequence || msaEntry.displayedMSA?.querySequence;
        if (!msaQuerySequence) return null;

        // Extract chain sequences from structure using internal helper
        const chainSequences = extractSequences(frame);
        const chainSequence = chainSequences[chainId];
        if (!chainSequence) return null;

        // Find representative positions for this chain (position_types === 'P')
        const chainPositions = []; // Array of position indices for this chain
        const positionCount = frame.chains.length;

        for (let i = 0; i < positionCount; i++) {
            if (frame.chains[i] === chainId && frame.position_types && frame.position_types[i] === 'P') {
                chainPositions.push(i);
            }
        }

        if (chainPositions.length === 0) return null;

        // Sort positions by residue number to match sequence order
        chainPositions.sort((a, b) => {
            const residueNumA = frame.residue_numbers ? frame.residue_numbers[a] : a;
            const residueNumB = frame.residue_numbers ? frame.residue_numbers[b] : b;
            return residueNumA - residueNumB;
        });

        // Map MSA positions to structure residue numbers
        // Query sequence has no gaps, so mapping is straightforward
        const residueNumbersMap = new Array(msaQuerySequence.length).fill(null);

        const msaQueryUpper = msaQuerySequence.toUpperCase();
        const chainSeqUpper = chainSequence.toUpperCase();
        const minLength = Math.min(msaQueryUpper.length, chainSeqUpper.length, chainPositions.length);

        for (let i = 0; i < minLength; i++) {
            // Check if this MSA position matches the chain sequence position
            if (msaQueryUpper[i] === chainSeqUpper[i]) {
                // Match found - map to structure residue_numbers
                const positionIdx = chainPositions[i];
                if (positionIdx < frame.residue_numbers.length) {
                    residueNumbersMap[i] = frame.residue_numbers[positionIdx];
                }
            }
        }

        return residueNumbersMap;
    }

    /**
     * The structure position each column of a PAIRED alignment stands for.
     *
     * 🔴 ONE WALK, AND THERE WERE ALREADY TWO COPIES OF IT.
     * `computePositionToResidueMapping` above turns columns into residue
     * NUMBERS for the ticks, and `applySelectionToMSA` in src/app/main.js walks
     * the same columns against the same chain to turn a structure selection
     * into MSA columns - the same loop, the same match test, in two files. This
     * is that walk done once, per chain, offset into the concatenated query by
     * the chain's own block, and both of the others read it.
     *
     * A column outside every anchor - a leading residue the structure does not
     * model - is null, which is what it means.
     *
     * @returns {{chain: string, position: number, residueNumber: number|null}[]|null}
     *   indexed by column, or null when the frame cannot answer
     */

    // ============================================================================
    // SHARED UTILITIES
    // ============================================================================

    /**
     * Truncate text if it exceeds max width (no ellipsis)
     * @param {CanvasRenderingContext2D} ctx - Canvas context
     * @param {string} text - Text to truncate
     * @param {number} maxWidth - Maximum width in pixels
     * @returns {string} Truncated text
     */

    /**
     * Draw a sequence label in the name column
     * @param {CanvasRenderingContext2D} ctx - Canvas context
     * @param {string} labelText - Text to display
     * @param {number} rowY - Top Y coordinate of the row
     * @param {number} rowHeight - Height of the row
     * @param {number} nameColumnWidth - Width of name column
     * @param {Object} options - Rendering options
     * @returns {Object} Information about the drawn label
     */

    /**
     * Draw query sequence row (used by MSA, PSSM, and Logo modes)
     */
    function drawQuerySequence(ctx, logicalWidth, queryY, queryRowHeight, querySeq, scrollLeft, scrollableAreaX, visibleStartPos, visibleEndPos, labelWidth, totalWidth, drawUnderline = true, charWidth = CHAR_WIDTH) {
        if (!displayedMSA || !querySeq) return;

        // Draw white background, but don't cover the y-axis area (start from labelWidth)
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(labelWidth, queryY, logicalWidth - labelWidth, queryRowHeight);

        const minX = labelWidth;
        const maxX = logicalWidth;
        let xOffset = scrollableAreaX - (scrollLeft % charWidth);

        for (let pos = visibleStartPos; pos < visibleEndPos && pos < querySeq.sequence.length; pos++) {
            if (xOffset + charWidth < minX) {
                xOffset += charWidth;
                continue;
            }
            if (xOffset >= maxX) break;

            const aa = querySeq.sequence[pos];
            const color = getDayhoffColor(aa);
            let r = color.r, g = color.g, b = color.b;

            // Apply dimming if position not selected
            const isSelected = !displayedMSA.selectionMask || displayedMSA.selectionMask[pos];
            if (!isSelected) {
                const dimFactor = 0.4;
                r = Math.floor(r + (255 - r) * (1 - dimFactor));
                g = Math.floor(g + (255 - g) * (1 - dimFactor));
                b = Math.floor(b + (255 - b) * (1 - dimFactor));
            }

            if (xOffset + charWidth >= minX && xOffset < maxX) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(minX, queryY, maxX - minX, queryRowHeight);
                ctx.clip();

                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fillRect(xOffset, queryY, charWidth, queryRowHeight);

                ctx.fillStyle = isSelected ? '#000' : '#999';
                ctx.font = '10px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(aa, xOffset + charWidth / 2, queryY + queryRowHeight / 2);

                ctx.restore();
            }

            xOffset += charWidth;
        }

        // Draw underline (only if requested, for logo mode we draw it above)
        if (drawUnderline) {
            const underlineY = queryY + queryRowHeight;
            const underlineWidth = logicalWidth; // Draw line across full canvas width
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(0, underlineY);
            ctx.lineTo(underlineWidth, underlineY);
            ctx.stroke();
        }
    }

    /**
     * Draw horizontal scrollbar (used by PSSM and Logo modes)
     */
    function drawHorizontalScrollbar(ctx, logicalWidth, logicalHeight, scrollableAreaX, scrollableAreaWidth, labelWidth, totalScrollableWidth) {
        if (!displayedMSA) return;

        const maxScrollX = Math.max(0, totalScrollableWidth - scrollableAreaWidth);
        const hScrollbarY = logicalHeight - SCROLLBAR_WIDTH;
        const hScrollbarWidth = logicalWidth - scrollableAreaX;

        // Fill label area
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, hScrollbarY, labelWidth, SCROLLBAR_WIDTH);

        // Draw scrollbar track
        ctx.fillStyle = SCROLLBAR_TRACK_COLOR;
        ctx.fillRect(scrollableAreaX, hScrollbarY, hScrollbarWidth, SCROLLBAR_WIDTH);

        if (maxScrollX > 0) {
            const scrollRatioX = scrollLeft / maxScrollX;
            const thumbWidth = Math.max(20, (scrollableAreaWidth / totalScrollableWidth) * scrollableAreaWidth);
            const thumbX = scrollableAreaX + scrollRatioX * (scrollableAreaWidth - thumbWidth);

            ctx.fillStyle = SCROLLBAR_THUMB_COLOR;
            ctx.fillRect(thumbX, hScrollbarY + SCROLLBAR_PADDING, thumbWidth, SCROLLBAR_WIDTH - SCROLLBAR_PADDING * 2);
        }
    }

    // ============================================================================
    // RENDERING (Simplified - using new mapping)
    // ============================================================================

    /**
     * Build selection mask for MSA positions
     * Marks which positions are selected (true) vs dimmed (false)
     * @param {Object} sourceMSAData - Original MSA data
     * @param {Array<string>} chains - Array of chain IDs that map to this MSA
     * @param {Map<string, Set<number>>} msaSelectedPositions - Map of chainId -> Set of selected MSA positions
     * @returns {Object} - MSA data with selectionMask array
     */
    
    // filterBySelectedPositions() removed - now only using dim mode

    // ============================================================================
    // RENDERERS (Mode-Specific Drawing)
    // ============================================================================

    
    

    
    

    // Moved to src/panels/msa_render.js: renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext

    // Moved to src/panels/msa_render.js: renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext

    // ============================================================================
    // SHARED INTERACTION MANAGER
    // ============================================================================
    // Consolidates event handling for all three modes to eliminate duplication

    // Moved to src/panels/msa_interact.js: ViewInteractionManager

    // Track active interaction manager for cleanup
    let activeInteractionManager = null;

    // ============================================================================
    // SHARED CANVAS/CONTAINER CREATION
    // ============================================================================
    // Consolidates canvas and container setup to eliminate duplication

    // Helper: Get canvas data for a specific mode
    
    // Helper: Set visibility for all canvas containers based on current mode
    
    // Helper: Ensure dimensions are valid, using fallback if needed

    // Helper: Clamp value to minimum

    // Helper: Ensure positive value

    // Helper: Create canvas element with proper sizing

    // Helper: Create canvas container element

    // Helper: Create resize handle element

    // Helper: Recalculate scale factors for PSSM and Logo modes

    // Render function map for mode-based rendering (lazy initialization)
    
    
    // ============================================================================
    // VIEW BUILDERS (Mode-Specific Setup)
    // ============================================================================

    
    
    

    
    // Helper function to apply filters and update view
    // This preserves selection state
    
    
    // Moved to src/panels/msa_render.js: renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext

    // ============================================================================
    // SVG EXPORT HELPERS
    // ============================================================================

    // Render PSSM to any context (canvas or SVG) - full view, no scrolling
    // Moved to src/panels/msa_render.js: renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext

    // Render Logo to any context (canvas or SVG) - full view, no scrolling
    // Moved to src/panels/msa_render.js: renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext

    // ============================================================================
    // EXTERNAL API
    // ============================================================================

    // Entropy color: low entropy (conserved, blue) to high entropy (variable, red/yellow)

    /**
     * Extract chain sequences from frame data
     * @param {Object} frame - Frame data with chains, position_names, residue_numbers
     * @returns {Object} - Map of chainId -> sequence string
     */

    /**
     * Map entropy values from sequence MSA logic to structure positions.
     * @param {Object} objectData - The 3D molecule object data (contains frames, msa)
     * @param {Number} frameIndex - Index of the current frame to map to
     * @return {Array<number>} Entropy vector aligned to `frame.chains` length (-1 for no data)
     */

    // Export module
const {
    buildSelectionMask,
    renderMSACanvas,
    drawScrollbars,
    computePositionFrequencies,
    computeLogOddsScores,
    getCanvasDataForMode,
    setCanvasVisibility,
    getRenderFunction,
    createViewCanvas,
    buildMSAView,
    buildPSSMView,
    buildLogoView,
    computeCoverageDataset,
    applyFiltersAndRender,
    buildCoverageView,
    extractMSASubset,
} = _py2dmolMsaViews({
    AMINO_ACIDS_ORDERED,
    CHAR_WIDTH,
    DEFAULT_COVERAGE_HEIGHT,
    DPI_MULTIPLIER,
    MIN_CANVAS_WIDTH,
    NAME_COLUMN_WIDTH,
    SCROLLBAR_PADDING,
    SCROLLBAR_THUMB_COLOR,
    SCROLLBAR_THUMB_COLOR_NO_SCROLL,
    SCROLLBAR_TRACK_COLOR,
    SCROLLBAR_WIDTH,
    SEQUENCE_ROW_HEIGHT,
    TICK_ROW_HEIGHT,
    get ViewInteractionManager() { return ViewInteractionManager; },
    Y_AXIS_WIDTH,
    activeChainBlocks,
    get activeChainId() { return activeChainId; },
    get activeInteractionManager() { return activeInteractionManager; }, set activeInteractionManager(v) { activeInteractionManager = v; },
    buildViewForMode,
    get callbacks() { return callbacks; },
    clampMin,
    clampScrollLeft,
    clampScrollTop,
    clearCanvas,
    computeFilteredMSA,
    computeMSAProperties,
    computeSequenceCoverage,
    computeSequenceIdentity,
    get coverageCanvasData() { return coverageCanvasData; }, set coverageCanvasData(v) { coverageCanvasData = v; },
    createCanvasContainer,
    createCanvasElement,
    createResizeHandle,
    get displayedMSA() { return displayedMSA; }, set displayedMSA(v) { displayedMSA = v; },
    drawChainBoundaries,
    drawSequenceLabel,
    drawTickMarks,
    ensurePositive,
    ensureValidDimensions,
    extractSequences,
    getBackgroundFrequency,
    getCanvasPositionFromMouse,
    getCharWidthForMode,
    getContainerDimensions,
    getDayhoffColor,
    getLogicalCanvasDimensions,
    getMSAStageDimensions,
    getScrollLimitsForMode,
    getScrollableAreaForMode,
    getSelectionState,
    getVisibleSequenceRange,
    isGapResidue,
    isQuerySequence,
    get logoCanvasData() { return logoCanvasData; }, set logoCanvasData(v) { logoCanvasData = v; },
    get minCoverageThreshold() { return minCoverageThreshold; },
    get minIdentityThreshold() { return minIdentityThreshold; },
    get msaCanvasData() { return msaCanvasData; }, set msaCanvasData(v) { msaCanvasData = v; },
    msaDeferredTimers,
    get msaViewMode() { return msaViewMode; },
    padOrTruncateSequence,
    get positionToResidueMap() { return positionToResidueMap; }, set positionToResidueMap(v) { positionToResidueMap = v; },
    get pssmCanvasData() { return pssmCanvasData; }, set pssmCanvasData(v) { pssmCanvasData = v; },
    recalculateScaleFactors,
    get renderCoverageCanvas() { return renderCoverageCanvas; },
    get renderLogoCanvas() { return renderLogoCanvas; },
    get renderPSSMCanvas() { return renderPSSMCanvas; },
    scheduleRender,
    scoringMaskFor,
    get scrollLeft() { return scrollLeft; },
    get scrollTop() { return scrollTop; },
    get shouldSortByIdentity() { return shouldSortByIdentity; },
    get sourceMSA() { return sourceMSA; },
    get visibleSequenceEnd() { return visibleSequenceEnd; }, set visibleSequenceEnd(v) { visibleSequenceEnd = v; },
    get visibleSequenceStart() { return visibleSequenceStart; }, set visibleSequenceStart(v) { visibleSequenceStart = v; },
});
const {
    renderPSSMCanvas, renderLogoCanvas, renderCoverageCanvas, renderPSSMToContext, renderLogoToContext
} = _py2dmolMsaRender.createViewRenderers({
    AMINO_ACIDS_ORDERED,
    CHAR_WIDTH,
    DAYHOFF_GROUP_BOUNDARIES,
    SEQUENCE_ROW_HEIGHT,
    TICK_ROW_HEIGHT,
    Y_AXIS_WIDTH,
    clearCanvas,
    computeCoverageDataset,
    computeLogOddsScores,
    computePositionFrequencies,
    drawChainBoundaries,
    drawHorizontalScrollbar,
    drawQuerySequence,
    drawScaledLetter,
    drawTickMarks,
    getBackgroundFrequency,
    getCoverageColor,
    getDayhoffColor,
    getLogicalCanvasDimensions,
    getScrollableAreaForMode,
    isGapResidue,
    get coverageCanvasData() { return coverageCanvasData; },
    get displayedMSA() { return displayedMSA; },
    get logoCanvasData() { return logoCanvasData; },
    get pssmCanvasData() { return pssmCanvasData; },
    get scrollLeft() { return scrollLeft; },
    get useBitScore() { return useBitScore; },
});
const {
    ViewInteractionManager
} = _py2dmolMsaInteract({
    SCROLLBAR_WIDTH,
    getCanvasPositionFromMouse,
    getLogicalCanvasDimensions,
    scheduleRender,
    get scrollLeft() { return scrollLeft; }, set scrollLeft(v) { scrollLeft = v; },
    get scrollTop() { return scrollTop; }, set scrollTop(v) { scrollTop = v; },
});

    window.MSA = {
        // PAIRED ALIGNMENTS. The app detects the concatenation (it is the side
        // that knows the structure's chains) and hands the blocks over; the
        // panel is what knows how a row is scored and drawn against them.
        annotateChainBlocks: annotateChainBlocks,
        chainsOfBlocks: chainsOfBlocks,
        combinePairedAlignments: combinePairedAlignments,
        pairedRowsOnly: pairedRowsOnly,
        splitByChainBlocks: splitByChainBlocks,
        speciesOfRow: speciesOfRow,
        computeColumnMap: computeColumnMap,

        setCallbacks: function (cb) {
            callbacks = Object.assign({}, callbacks, cb);
            const r = callbacks.getRenderer ? callbacks.getRenderer() : null;
            if (r) _hookMsaRendererDispose(r);
        },

        parseA3M: parseA3M,
        parseFasta: parseFasta,
        parseSTO: parseSTO,

        getMSAData: function () {
            return displayedMSA;
        },

        /**
         * Apply filters to MSA data and return filtered copy
         * This is a utility function that can be used externally to filter any MSA data
         * @param {Object} displayedMSAToFilter - MSA data object to filter
         * @param {number} minCoverageThreshold - Minimum coverage threshold (0-1)
         * @param {number} minIdentityThreshold - Minimum identity threshold (0-1)
         * @returns {Object} - Filtered MSA data object
         */
        applyFiltersToMSA: function (displayedMSAToFilter, minCoverageThreshold, minIdentityThreshold) {
            if (!displayedMSAToFilter || !displayedMSAToFilter.sequences) {
                return null;
            }

            const blocks = displayedMSAToFilter.chainBlocks || null;
            const sequencesToFilter = displayedMSAToFilter.sequencesOriginal || displayedMSAToFilter.sequences;
            let filtered = filterByCoverage(sequencesToFilter, minCoverageThreshold, null, blocks);
            filtered = filterByIdentity(filtered, displayedMSAToFilter.querySequence, minIdentityThreshold, null, blocks);

            return {
                querySequence: displayedMSAToFilter.querySequence,
                queryLength: displayedMSAToFilter.queryLength,
                sequences: filtered,
                chainBlocks: blocks,
                sequencesOriginal: displayedMSAToFilter.sequencesOriginal || displayedMSAToFilter.sequences
            };
        },

        setCoverageCutoff: function (cutoff) {
            minCoverageThreshold = clamp01(cutoff);
            applyFiltersAndRender();
        },

        getCoverageCutoff: function () {
            return minCoverageThreshold;
        },

        setPreviewCoverageCutoff: function (cutoff) {
            previewCoverageThreshold = clamp01(cutoff);
        },

        applyPreviewCoverageCutoff: function () {
            this.setCoverageCutoff(previewCoverageThreshold);
        },

        setIdentityCutoff: function (cutoff) {
            minIdentityThreshold = clamp01(cutoff);
            applyFiltersAndRender();
        },

        getIdentityCutoff: function () {
            return minIdentityThreshold;
        },

        setPreviewIdentityCutoff: function (cutoff) {
            previewIdentityThreshold = clamp01(cutoff);
        },

        applyPreviewIdentityCutoff: function () {
            this.setIdentityCutoff(previewIdentityThreshold);
        },

        setMSAData: function (data, chainId = null) {
            const curR = callbacks.getRenderer ? callbacks.getRenderer() : null;
            if (curR) _hookMsaRendererDispose(curR);

            // Ensure container lays out header + stage as grid
            (function ensureMSALayout() {
                const container = document.getElementById('msa-viewer-container');
                const stage = document.getElementById('msaView');
                if (!container || !stage) return;
                container.style.display = 'grid';
                container.style.gridTemplateRows = 'auto auto'; // Both auto-size to content
                stage.style.position = 'relative';
            })();

            if (!chainId && callbacks.getRenderer) {
                const renderer = callbacks.getRenderer();
                if (renderer && renderer.currentObjectName) {
                    const obj = renderer.objectsData[renderer.currentObjectName];
                    if (obj && obj.msa) {
                        if (obj.msa.defaultChain) {
                            chainId = obj.msa.defaultChain;
                        } else if (obj.msa.availableChains && obj.msa.availableChains.length > 0) {
                            chainId = obj.msa.availableChains[0];
                        }
                    }
                }
            }
            activeChainId = chainId;
            sourceMSA = data;

            // Build residue_numbers mapping from structure if available BEFORE filtering
            // This maps MSA positions to structure residue_numbers values for display
            if (!sourceMSA.residueNumbers) {
                // Build residue_numbers mapping from structure if available
                // Pass the querySequence directly from sourceMSA to avoid circular dependency
                const mapping = computePositionToResidueMapping(chainId, sourceMSA.querySequence);
                if (mapping) {
                    sourceMSA.residueNumbers = mapping;
                }
            }

            // Apply unified filtering pipeline (no selection on initial load)
            const { positions: msaSelectedPositions, chains: chainsForMSA } = getSelectionState();
            displayedMSA = computeFilteredMSA(sourceMSA, {
                selectedPositions: msaSelectedPositions,
                chains: chainsForMSA,
                minCoverage: minCoverageThreshold,
                minIdentity: minIdentityThreshold,
                shouldSort: shouldSortByIdentity
            });

            // Update global position map
            positionToResidueMap = displayedMSA.residueNumbers || null;

            // Copy computed properties from original data if they exist
            if (sourceMSA.frequencies) {
                displayedMSA.frequencies = sourceMSA.frequencies;
            }
            if (sourceMSA.logOdds) {
                displayedMSA.logOdds = sourceMSA.logOdds;
            }

            // Compute properties if not already present (for filtered data, recompute)
            // Compute and store frequencies and logOdds once when MSA is set
            computePositionFrequencies(); // This will compute and store in displayedMSA.frequencies
            // logOdds will be computed on-demand when needed for logo view

            let canvasWidth = 916;
            let charWidth = getCharWidthForMode(msaViewMode);
            if (msaViewMode === 'msa' && msaCanvasData && msaCanvasData.canvas) {
                canvasWidth = msaCanvasData.canvas.width / DPI_MULTIPLIER;
            } else if (msaViewMode === 'pssm' && pssmCanvasData && pssmCanvasData.canvas) {
                canvasWidth = pssmCanvasData.canvas.width / DPI_MULTIPLIER;
            } else if (msaViewMode === 'logo' && logoCanvasData && logoCanvasData.canvas) {
                canvasWidth = logoCanvasData.canvas.width / DPI_MULTIPLIER;
            }
            clampScrollLeft(canvasWidth, charWidth);

            const msaContainer = document.getElementById('msa-viewer-container');
            if (msaContainer) {
                msaContainer.style.setProperty('display', 'block', 'important');
            }

            const msaViewEl = document.getElementById('msaView');
            if (msaViewEl) {
                msaViewEl.classList.remove('hidden');
            }

            buildViewForMode(msaViewMode);
        },

        setChain: function (chainId) {
            activeChainId = chainId;
            if (callbacks.getRenderer) {
                const renderer = callbacks.getRenderer();
                if (renderer && renderer.currentObjectName) {
                    const obj = renderer.objectsData[renderer.currentObjectName];
                    if (obj && obj.msa && obj.msa.msasBySequence && obj.msa.chainToSequence) {
                        const querySeq = obj.msa.chainToSequence[chainId];
                        if (querySeq && obj.msa.msasBySequence[querySeq]) {
                            const { displayedMSA } = obj.msa.msasBySequence[querySeq];
                            this.setMSAData(displayedMSA, chainId);
                        }
                    }
                }
            }
        },

        getCurrentChain: function () {
            return activeChainId;
        },

        updateMSAViewSelectionState: function () {
            // Update selection mask for visual dimming only (no filtering)
            if (!sourceMSA || !displayedMSA) {
                return;
            }

            // Get selection data and chain mappings
            const { positions: msaSelectedPositions, chains: chainsForMSA } = getSelectionState();

            // Update only the selection mask in displayedMSA (for dimming)
            const selectionProcessed = buildSelectionMask(displayedMSA, chainsForMSA, msaSelectedPositions);
            displayedMSA.selectionMask = selectionProcessed.selectionMask;

            // Just re-render the current view with updated dimming
            scheduleRender();
        },

        getMSAMode: function () {
            return msaViewMode;
        },

        saveLogoAsSvg: function () {
            if (!logoCanvasData || !logoCanvasData.canvas || !displayedMSA) {
                console.error('Logo canvas or MSA data not available');
                return;
            }

            const canvas = logoCanvasData.canvas;
            const { logicalHeight } = getLogicalCanvasDimensions(canvas);

            // Calculate full width needed for all positions
            const LABEL_WIDTH = Y_AXIS_WIDTH;
            const fullWidth = LABEL_WIDTH + (displayedMSA.queryLength * CHAR_WIDTH);

            // Create SVG context with full width
            const svgCtx = new window.C2S(fullWidth, logicalHeight, { trackTransforms: true });

            // Render to SVG context (full view, no scrolling)
            renderLogoToContext(svgCtx, fullWidth, logicalHeight, true);

            // Get SVG string and download
            const svgString = svgCtx.getSerializedSvg();
            downloadFile(svgString, 'msa_logo', 'svg', 'image/svg+xml;charset=utf-8');
        },

        savePSSMAsSvg: function () {
            if (!pssmCanvasData || !pssmCanvasData.canvas || !displayedMSA) {
                console.error('PSSM canvas or MSA data not available');
                return;
            }

            const canvas = pssmCanvasData.canvas;
            const { logicalHeight } = getLogicalCanvasDimensions(canvas);

            // Calculate full width needed for all positions
            const LABEL_WIDTH = CHAR_WIDTH;
            const fullWidth = LABEL_WIDTH + (displayedMSA.queryLength * CHAR_WIDTH);

            // Create SVG context with full width
            const svgCtx = new window.C2S(fullWidth, logicalHeight, { trackTransforms: true });

            // Render to SVG context (full view, no scrolling)
            renderPSSMToContext(svgCtx, fullWidth, logicalHeight, true);

            // Get SVG string and download
            const svgString = svgCtx.getSerializedSvg();
            downloadFile(svgString, 'msa_pssm', 'svg', 'image/svg+xml;charset=utf-8');
        },

        savePSSMAsCsv: function () {
            if (!displayedMSA) {
                console.error('MSA data not available');
                return;
            }

            const frequencies = computePositionFrequencies();
            if (!frequencies || frequencies.length === 0) {
                console.error('No frequency data available');
                return;
            }

            // Build CSV output
            let csv = 'Position,' + AMINO_ACIDS_ORDERED.join(',') + '\n';

            for (let pos = 0; pos < frequencies.length; pos++) {
                const posData = frequencies[pos];
                const line = [pos + 1]; // 1-indexed position

                for (const aa of AMINO_ACIDS_ORDERED) {
                    const prob = posData[aa] || 0;
                    line.push(prob.toFixed(4));
                }

                csv += line.join(',') + '\n';
            }

            // Download CSV
            downloadFile(csv, 'msa_pssm', 'csv', 'text/csv;charset=utf-8');
        },

        saveMSAAsFasta: function () {
            if (!displayedMSA || !displayedMSA.sequences || displayedMSA.sequences.length === 0) {
                console.error('MSA data not available');
                return;
            }

            // Build FASTA output from currently filtered/visible sequences
            let fasta = '';

            for (const seq of displayedMSA.sequences) {
                // FASTA format: >name\nsequence\n
                const name = seq.name || 'Unknown';
                const sequence = seq.sequence || '';

                // Ensure name starts with '>' if it doesn't already
                const fastaName = name.startsWith('>') ? name : '>' + name;
                fasta += fastaName + '\n';
                fasta += sequence + '\n';
            }

            // Download FASTA
            downloadFile(fasta, 'msa_sequences', 'fasta', 'text/plain;charset=utf-8');
        },

        setMSAMode: function (mode) {
            if (msaViewMode !== mode && displayedMSA) {
                const oldCharWidth = msaViewMode === 'msa' ? CHAR_WIDTH / 2 : CHAR_WIDTH;
                const newCharWidth = mode === 'msa' ? CHAR_WIDTH / 2 : CHAR_WIDTH;
                const charPosition = scrollLeft / oldCharWidth;
                scrollLeft = charPosition * newCharWidth;
            }

            msaViewMode = mode;
            buildViewForMode(mode);

            // Always render after mode switch (even if canvas was reused)
            // Use requestAnimationFrame to ensure DOM updates are complete
            requestAnimationFrame(() => {
                renderForMode(mode);
            });

            // Adjust scroll position after mode switch
            if (displayedMSA) {
                let canvasWidth = 916;
                let charWidth = getCharWidthForMode(mode);
                let scrollableAreaX = 0;

                if (mode === 'msa' && msaCanvasData && msaCanvasData.canvas) {
                    canvasWidth = msaCanvasData.canvas.width / DPI_MULTIPLIER;
                    scrollableAreaX = NAME_COLUMN_WIDTH;
                    charWidth = CHAR_WIDTH / 2;
                } else if (mode === 'pssm' && pssmCanvasData && pssmCanvasData.canvas) {
                    canvasWidth = pssmCanvasData.canvas.width / DPI_MULTIPLIER;
                    scrollableAreaX = CHAR_WIDTH;
                    charWidth = CHAR_WIDTH;
                } else if (mode === 'logo' && logoCanvasData && logoCanvasData.canvas) {
                    canvasWidth = logoCanvasData.canvas.width / DPI_MULTIPLIER;
                    scrollableAreaX = Y_AXIS_WIDTH;
                    charWidth = CHAR_WIDTH;
                } else if (mode === 'coverage' && coverageCanvasData && coverageCanvasData.canvas) {
                    canvasWidth = coverageCanvasData.canvas.width / DPI_MULTIPLIER;
                    scrollableAreaX = Y_AXIS_WIDTH;
                    charWidth = CHAR_WIDTH;
                }

                if (canvasWidth > 0) {
                    const scrollableAreaWidth = canvasWidth - scrollableAreaX - (mode === 'msa' ? SCROLLBAR_WIDTH : 0);
                    const totalScrollableWidth = displayedMSA.queryLength * charWidth;
                    const maxScrollX = Math.max(0, totalScrollableWidth - scrollableAreaWidth);
                    const oldScrollLeft = scrollLeft;
                    scrollLeft = Math.max(0, Math.min(maxScrollX, scrollLeft));
                    if (oldScrollLeft !== scrollLeft) {
                        scheduleRender();
                    }
                }
            }
        },

        getUseBitScore: function () {
            return useBitScore;
        },

        setUseBitScore: function (value) {
            useBitScore = value;
            if (msaViewMode === 'logo') {
                scheduleRender();
            }
        },

        getSortSequences: function () {
            return shouldSortByIdentity;
        },

        setSortSequences: function (value) {
            shouldSortByIdentity = value;
            if (sourceMSA) {
                // Use unified filtering pipeline
                applyFiltersAndRender();
            }
        },

        getSequenceCounts: function () {
            const filtered = displayedMSA ? displayedMSA.sequences.length : 0;
            // Use sequencesOriginal for total count (all sequences before any filtering)
            // If sequencesOriginal doesn't exist, fall back to sequences
            const total = sourceMSA
                ? (sourceMSA.sequencesOriginal ? sourceMSA.sequencesOriginal.length : sourceMSA.sequences.length)
                : 0;
            return { filtered, total };
        },

        clear: function () {
            if (activeInteractionManager) {
                activeInteractionManager.cleanup();
                activeInteractionManager = null;
            }
            if (msaRenderRaf) {
                if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(msaRenderRaf);
                msaRenderRaf = 0;
            }
            renderScheduled = false;
            for (const tid of msaDeferredTimers) clearTimeout(tid);
            msaDeferredTimers.clear();
            if (pssmCanvasData && Array.isArray(pssmCanvasData.listeners)) {
                for (const l of pssmCanvasData.listeners) {
                    l.element.removeEventListener(l.event, l.handler);
                }
                pssmCanvasData.listeners = [];
            }

            // Cleanup resize observers before clearing data
            if (msaCanvasData?.resizeObserver) {
                msaCanvasData.resizeObserver.disconnect();
            }
            if (pssmCanvasData?.resizeObserver) {
                pssmCanvasData.resizeObserver.disconnect();
            }
            if (logoCanvasData?.resizeObserver) {
                logoCanvasData.resizeObserver.disconnect();
            }
            if (coverageCanvasData?.resizeObserver) {
                coverageCanvasData.resizeObserver.disconnect();
            }

            // Remove containers from DOM
            const containers = document.querySelectorAll('.msa-canvas');
            containers.forEach(container => {
                if (container.parentElement) {
                    container.parentElement.removeChild(container);
                }
            });

            displayedMSA = null;
            sourceMSA = null;
            msaCanvasData = null;
            pssmCanvasData = null;
            logoCanvasData = null;
            coverageCanvasData = null;

            // Reset state variables to initial values
            activeChainId = null;
        },

        buildMSAView: buildMSAView,
        buildPSSMView: buildPSSMView,
        buildLogoView: buildLogoView,
        computeMSAProperties: computeMSAProperties,
        extractSubset: extractMSASubset,

        // MSA utility functions (moved from the web app and core/mol.js)
        extractSequences: extractSequences,
        getEntropyColor: getEntropyColor,
        mapEntropyToStructure: mapEntropyToStructure
    };

    // ============================================================================
    // MOVED LOGIC FROM APP.JS AND VIEWER-MOL.JS
    // ============================================================================

    /**
     * Extract MSA data for selected positions
     * Maps structure positions to MSA positions and extracts only selected MSA regions
     * @param {Object} sourceObject - Original object with MSA data
     * @param {Object} extractedObject - New extracted object
     * @param {Object} frame - Frame data for mapping
     * @param {Array} selectedIndices - Array of selected position indices
     */
    
    function _hookMsaRendererDispose(renderer) {
        if (!renderer || renderer._disposed || typeof renderer._onDispose !== 'function') return;
        if (boundMsaRenderers) {
            if (boundMsaRenderers.has(renderer)) return;
            boundMsaRenderers.add(renderer);
        } else if (renderer._msaDisposeHooked) {
            return;
        } else {
            renderer._msaDisposeHooked = true;
        }
        renderer._onDispose(() => {
            const cur = callbacks.getRenderer ? callbacks.getRenderer() : null;
            if (!cur || cur === renderer) {
                if (window.MSA && typeof window.MSA.clear === 'function') window.MSA.clear();
            }
        });
    }

})();
