// ============================================================================
// src/panels/seq.js
// -------------------------------
// AI Context: SEQUENCE VIEWER
// - Renders the protein/nucleotide sequence.
// - Handles sequence-structure interaction (hover, click).
// - Supports virtual scrolling for large sequences.
// ============================================================================
// SEQUENCE VIEWER MODULE
// ============================================================================
// This module provides sequence viewer functionality for py2Dmol.
// It can be used in both web and Python interfaces.
// Now uses canvas-based rendering for improved performance.

(function () {
'use strict';

const _DBG = (typeof window !== 'undefined') ? (window.__py2dmolDebug || (window.__py2dmolDebug = {})) : {};

// ============================================================================
// INTERNAL STATE
// ============================================================================
let sequenceCanvasData = null; // { canvas, ctx, allResidueData, layout, mode }
let lastSequenceFrameIndex = -1; // Track which frame the sequence view is showing
let sequenceViewMode = true;  // Default: show sequence (enabled by default)
let lastSequenceUpdateHash = null;
let renderScheduled = false; // Flag to prevent multiple queued renders
let sequenceRenderRaf = 0;
let activeSequenceDragCleanup = null;
const boundSeqRenderers = typeof WeakSet === 'function' ? new WeakSet() : null;
// HOVER IS THE RENDERER'S, NOT OURS. This module used to own a second
// canvas over the molecule and paint the hover marks and their tooltip on
// it, on its own schedule - which is how they went out of step with the
// picture underneath (see _paintOverlays in core/mol.js). It now reports
// what is hovered and the renderer draws it in the same frame as the
// molecule. These two are kept only so a change to one does not clear the
// other: the strip sets the marks, the 3D canvas sets the readout.
let hoverAtoms = null;         // Set of position indices, or null
let hoveredResidueInfo = null; // { chain, resName, resSeq } for the readout

// Virtual scrolling state
let scrollTop = 0;
let scrollLeft = 0;
const SCROLLBAR_WIDTH = 15;
const SCROLLBAR_PADDING = 2;
const SCROLLBAR_TRACK_COLOR = '#f0f0f0';
const SCROLLBAR_THUMB_COLOR = '#b0b0b0';
const SCROLLBAR_THUMB_COLOR_NO_SCROLL = '#d0d0d0';

// Per-object preview state (single source of truth for preview during drag)
const previewByObject = new Map();

// Callbacks for integration with host application
let callbacks = {
    getRenderer: null,           // () => renderer instance
    getObjectSelect: null,        // () => objectSelect element
    // no highlight callbacks: hover goes straight to renderer.setHover,
    // which paints it with the frame
    applyResidueSelection: null,         // (previewPositions) => void
    // (objectName, chain) => boolean. False leaves that chain out of the strip
    // - and out of its Select all and Invert, which act on what the strip
    // lists. For a host that draws something that is not a sequence: a
    // placeholder trace standing in for residues not designed yet would
    // otherwise show as a row of whatever residue name it was built from.
    // Asked at each build; a host whose answers change calls setCallbacks
    // again (or SEQ.clear()), which is what makes the next build ask again.
    listsChain: null
};
// Bumped whenever listsChain is set, so the strip's key - which is
// otherwise a function of the frame arrays alone - sees a new filter.
let listsChainGen = 0;

/** Does the strip list this chain of this object? */
function stripLists(name, chain) {
    return !callbacks.listsChain || callbacks.listsChain(name, chain) !== false;
}

/** ...and this renderer position, which is what the strip's buttons act on. */
function stripListsPosition(renderer, i) {
    if (!callbacks.listsChain) return true;
    const owner = renderer.ownerOf ? renderer.ownerOf(i) : null;
    const name = owner ? owner.name : renderer.currentObjectName;
    const chain = (renderer.chains && renderer.chains[i]) || 'A';
    return stripLists(name, chain);
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

// Get current object name from renderer
// A drag in the sequence strip picks a SELECTION - a set of residues the
// tools act on - and never changes what is visible. Visibility is its own
// explicit action (the Show / Hide buttons, and Show all / Hide all).
//
// These used to be the same thing: a drag set the visible set, so selecting
// a region in order to recolour it hid the rest of the structure. That is
// why selection and visibility are now separate, the way they are in PyMOL.

function getCurrentObjectName() {
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    return renderer?.currentObjectName || null;
}

// Get preview selection for current object
function getLocalPreview() {
    const name = getCurrentObjectName();
    return name ? (previewByObject.get(name) || null) : null;
}

// Set preview selection for current object.
//
// ALSO pushes it to the 3D view, live. A drag only commits on mouseup, so
// the band in the viewer used to sit still until you let go; the renderer
// shows a preview for the cost of a blit (it snapshots the finished frame
// and repaints just the halo), so this is cheap enough to do on every
// pointer move regardless of how big the structure is. Every drag path -
// residues, chains, touch - goes through here, so hooking it once covers
// all of them.
function setLocalPreview(setOrNull) {
    const name = getCurrentObjectName();
    if (!name) return;
    if (setOrNull && setOrNull.size > 0) {
        // Store a copy to avoid external mutation
        previewByObject.set(name, new Set(setOrNull));
    } else {
        previewByObject.delete(name);
    }
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer || !renderer.updateSelectionPreview) return;
    if (setOrNull && setOrNull.size > 0) renderer.updateSelectionPreview(setOrNull);
    else endPreviewOnRenderer();
}

/**
 * Hand the view back to the committed selection.
 *
 * The caller that clears is either committing (a render follows) or cancelling
 * (this restores it), so a repaint here is the safe end. Two callers - a drag
 * ending, and a rebuild forgetting everything - so it is one function.
 */
function endPreviewOnRenderer() {
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer || !renderer.endSelectionPreview) return;
    // 🔴 WAS A PREVIEW BEING SHOWN - not "is there a snapshot". This read
    // `_previewLive`, and those are two different questions: `_previewLive`
    // means a clean-frame snapshot exists, and _snapshotCleanFrame sets it on
    // EVERY render that reaches the overlay stage. So after any frame at all
    // this was true, and forgetPositionState - which runs on every sequence
    // rebuild, and so on every step of a trajectory - repainted the picture to
    // undo a preview that was never on screen.
    //
    // `_selectionPreview` is the preview itself, null unless one is up. Ending
    // one that was never shown changes nothing to draw.
    const wasShowing = !!renderer._selectionPreview;
    renderer.endSelectionPreview();
    if (wasShowing) renderer.render('selection preview end');
}

// ============================================================================
// A RESIDUE WHOSE LETTER CHANGED FLASHES.
//
// A designed sequence changes frame by frame - a hunt's cycles, a trajectory
// of mutations - and the strip used to swap the letters in silence, so the
// one thing worth seeing (which residues moved) had to be found by reading
// two rows against each other. Every build remembers each residue's letter by
// object, chain and number; the next build's differences light up and fade
// over FLASH_MS. Keyed on the residue and not the position index, because an
// index is the renderer's and shifts when anything before it does.
//
// The first build after clear(), an empty strip, or a replaced object
// instance remembers and flashes nothing: those mean the structure under the
// strip is a different one, and every letter of a new structure is not a
// change.
// ============================================================================
const FLASH_MS = 1500;
let lastLetters = null;              // residue key -> letter, as last built
const lastObjectRefs = new Map();    // object name -> objectsData[name] reference last built
const flashStarted = new Map();      // residue key -> performance.now() at the change
const residueKey = (rd) => rd.object + '\u0000' + rd.chain + '\u0000' + rd.resSeq;

function resetLetterFlashState() {
    lastLetters = null;
    lastObjectRefs.clear();
    flashStarted.clear();
}

function noteLetterChanges(allResidueData, sections) {
    const now = performance.now();
    const curObjects = new Map();
    if (Array.isArray(sections)) {
        for (const sec of sections) {
            if (sec && sec.name !== undefined) curObjects.set(sec.name, sec.object);
        }
    }
    const sameObject = new Map();
    for (const [name, objRef] of curObjects) {
        sameObject.set(name, lastObjectRefs.has(name) && lastObjectRefs.get(name) === objRef);
    }
    // Drop flashes for objects that left the strip or were replaced by a new object instance.
    for (const key of Array.from(flashStarted.keys())) {
        const sep = key.indexOf('\u0000');
        const objName = sep >= 0 ? key.slice(0, sep) : key;
        if (!sameObject.get(objName)) flashStarted.delete(key);
    }
    const letters = new Map();
    for (const rd of allResidueData) {
        if (!(rd.positionIndex >= 0) || rd.isLigandToken) continue;
        const key = residueKey(rd);
        letters.set(key, rd.letter);
        if (lastLetters !== null && sameObject.get(rd.object)
            && lastLetters.has(key) && lastLetters.get(key) !== rd.letter) {
            flashStarted.set(key, now);
        }
    }
    lastLetters = letters;
    lastObjectRefs.clear();
    for (const [name, objRef] of curObjects) {
        lastObjectRefs.set(name, objRef);
    }
}

/** How lit a residue still is, 1 at the change down to 0; 0 for one that never changed. */
function flashLevel(rd, now) {
    const at = flashStarted.get(residueKey(rd));
    if (at === undefined) return 0;
    return Math.max(0, 1 - (now - at) / FLASH_MS);
}

function drawFlash(ctx, letter, x, y, width, height, level) {
    ctx.fillStyle = `rgba(255, 196, 0, ${0.9 * level})`;
    ctx.fillRect(x, y, width, height);
    ctx.fillStyle = '#000000';
    ctx.fillText(letter, x + width / 2, y + height / 2);
}

// Schedule render using requestAnimationFrame to throttle
function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    sequenceRenderRaf = requestAnimationFrame(() => {
        sequenceRenderRaf = 0;
        renderScheduled = false;
        renderSequenceCanvas();
    });
}

// Get mouse/touch position relative to canvas
function getCanvasPositionFromMouse(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    // Support both mouse and touch events
    const clientX = e.clientX !== undefined ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : e.changedTouches[0].clientX);
    const clientY = e.clientY !== undefined ? e.clientY : (e.touches && e.touches[0] ? e.touches[0].clientY : e.changedTouches[0].clientY);

    // Get mouse position relative to canvas (in display pixels)
    const displayX = clientX - rect.left;
    const displayY = clientY - rect.top;

    // Scale to canvas logical coordinates (accounting for DPI multiplier)
    // Calculate DPI multiplier (200 DPI / 96 DPI standard)
    const targetDPI = 200;
    const standardDPI = 96;
    const dpiMultiplier = targetDPI / standardDPI;
    // Canvas internal size is dpiMultiplier * display size, but context is scaled, so we want display pixels
    const scaleX = (canvas.width / dpiMultiplier) / rect.width;
    const scaleY = (canvas.height / dpiMultiplier) / rect.height;

    return {
        x: displayX * scaleX,
        y: displayY * scaleY
    };
}

// Find position at canvas position
function getResidueAtCanvasPosition(x, y, layout) {
    if (!layout || !layout.residuePositions) return null;

    for (const pos of layout.residuePositions) {
        if (x >= pos.x && x < pos.x + pos.width && y >= pos.y && y < pos.y + pos.height) {
            return pos; // Return position object with residueData
        }
    }
    return null;
}

// Find chain label at canvas position
function getChainLabelAtCanvasPosition(x, y, layout) {
    if (!layout || !layout.chainLabelPositions) return null;

    for (const pos of layout.chainLabelPositions) {
        if (x >= pos.x && x < pos.x + pos.width && y >= pos.y && y < pos.y + pos.height) {
            return pos;
        }
    }
    return null;
}

// Unified detection function for all selectable items
/**
 * THE BOX A CHAIN ITEM WAS DRAWN IN.
 *
 * By chain id alone this found the FIRST label with that id, which with
 * several objects on screen is another object's row - so every chain A but
 * the first was untestable: clicking it matched nothing and selected
 * nothing. Chain ids are unique inside a file and nowhere else.
 */
function chainBoxOf(layout, item) {
    const boxes = layout.chainLabelPositions || [];
    return boxes.find((p) => p.chainId === item.chainId
        && (p.object || null) === (item.object || null))
        || boxes.find((p) => p.chainId === item.chainId);
}

/**
 * EVERY POSITION OF ONE CHAIN OF ONE OBJECT, in the renderer's indices.
 *
 * Read off the layout, which knows both - rather than off an object's
 * frame, which knows neither the merged indices nor which object the
 * caller meant. Every chain-wide act goes through this: selecting a chain,
 * hovering its label, deciding whether the label should show an override
 * colour.
 */
function cellsOfChain(layout, chainId, objectName) {
    // 🔴 ONE PASS FOR THE WHOLE LAYOUT, CACHED ON IT - not one pass per call.
    // The chain-label loop asks this for EVERY LABEL ON SCREEN, on every
    // frame, and each call walked all the cells: 309,416 of them on 7Y7A,
    // twenty-odd labels, sixty times a second. It measured 70 ms of a 91 ms
    // scroll step - the whole of "the sequence viewer is slow to scroll" on a
    // large structure. The index is built the first time it is wanted and
    // hangs off the layout object, so a rebuilt layout gets a fresh one.
    if (!layout) return [];
    let index = layout.__chainCells;
    if (!index) {
        index = new Map();
        const mixed = new Set();          // chains with objectless cells
        for (const rp of (layout.residuePositions || [])) {
            const rd = rp.residueData;
            if (!rd || rd.chain === undefined || rd.chain === null) continue;
            const ids = rd.positionIndices
                || (rd.positionIndex >= 0 ? [rd.positionIndex] : []);
            if (!ids.length) continue;
            // Keyed by (object, chain) AND by chain alone, because the caller
            // may not name an object - the same two answers the scan gave.
            // The bare key is every cell of that chain, which is the answer
            // when no object is named. The (object, chain) key is the answer
            // when one is - EXCEPT where a cell carries no object at all: the
            // scan counted those in either way, so a chain holding both kinds
            // falls back to the scan rather than to a subset.
            const bare = '\u0000' + rd.chain;
            let all = index.get(bare);
            if (!all) { all = []; index.set(bare, all); }
            for (const i of ids) all.push(i);
            if (rd.object === undefined || rd.object === null) {
                mixed.add(rd.chain);
            } else {
                const key = rd.object + '\u0000' + rd.chain;
                let arr = index.get(key);
                if (!arr) { arr = []; index.set(key, arr); }
                for (const i of ids) arr.push(i);
            }
        }
        index.mixed = mixed;
        try {
            Object.defineProperty(layout, '__chainCells',
                { value: index, enumerable: false, configurable: true });
        } catch (e) { layout.__chainCells = index; }
    }
    if (!objectName) return index.get('\u0000' + chainId) || [];
    // A chain whose cells do not all name an object is the one case the index
    // cannot answer in one lookup - the scan took objectless cells whatever
    // object was asked for. Rare enough to be worth a scan and not worth a
    // wrong answer.
    if (index.mixed && index.mixed.has(chainId)) {
        const out = [];
        for (const rp of (layout.residuePositions || [])) {
            const rd = rp.residueData;
            if (!rd || rd.chain !== chainId) continue;
            if (rd.object && rd.object !== objectName) continue;
            const ids = rd.positionIndices
                || (rd.positionIndex >= 0 ? [rd.positionIndex] : []);
            for (const i of ids) out.push(i);
        }
        return out;
    }
    return index.get(objectName + '\u0000' + chainId) || [];
}

/**
 * EVERY POSITION OF ONE CHAIN, from the layout when it drew the cells and from
 * the object's frame when it did not.
 *
 * CHAIN MODE DRAWS NO CELLS. The layout's `residuePositions` are pushed only on
 * the sequence-mode branch, so in chain mode the strip is chain labels and
 * nothing else - and everything that counted a chain by walking those cells got
 * zero. positionsOfChain has carried this fallback for the click path all
 * along, which is why selecting a chain reached the 3D view while the strip
 * showed nothing at all.
 */
function chainPositionSet(renderer, layout, chainId, objectName) {
    const out = new Set(cellsOfChain(layout, chainId, objectName));
    if (out.size) return out;
    const name = objectName || (renderer && renderer.currentObjectName);
    const obj = renderer && renderer.objectsData ? renderer.objectsData[name] : null;
    const frame = obj && obj.frames ? obj.frames[0] : null;
    const off = (renderer && renderer.sourceOffsetOf) ? renderer.sourceOffsetOf(name) : 0;
    if (frame && frame.chains) {
        for (let i = 0; i < frame.chains.length; i++) {
            if (frame.chains[i] === chainId) out.add(i + off);
        }
    }
    return out;
}

function getSelectableItemAtPosition(x, y, layout, sequenceViewMode) {
    if (!layout || !layout.selectableItems) return null;

    // Adjust Y coordinate for scroll offset
    const adjustedY = y + scrollTop;

    // Filter items based on mode
    let items = layout.selectableItems;
    if (!sequenceViewMode) {
        // In chain mode, only chain items are selectable
        items = items.filter(item => item.type === 'chain');
    }

    // Separate items by type for priority checking
    const residueLigandItems = items.filter(item => item.type === 'residue' || item.type === 'ligand');
    const chainItems = items.filter(item => item.type === 'chain');

    // Priority 1: Check position/ligand items first (exact bounds)
    // These should take precedence over chain items in sequence mode
    for (const item of residueLigandItems) {
        const bounds = item.bounds;
        if (x >= bounds.x && x < bounds.x + bounds.width &&
            adjustedY >= bounds.y && adjustedY < bounds.y + bounds.height) {
            return item;
        }
    }

    // Priority 2: Check chain items
    // In sequence mode, only match if clicking in the actual chain button area
    // In chain mode, match if both X and Y are within button bounds (preserve column position)
    for (const item of chainItems) {
        const bounds = item.bounds;

        if (sequenceViewMode) {
            // In sequence mode, only match chain button if clicking in button area
            // Use chainLabelPositions to get actual button bounds
            const chainPos = chainBoxOf(layout, item);
            if (chainPos) {
                if (x >= chainPos.x && x < chainPos.x + chainPos.width &&
                    adjustedY >= chainPos.y && adjustedY < chainPos.y + chainPos.height) {
                    return item;
                }
            }
        } else {
            // In chain mode, check if BOTH X and Y are within button bounds
            // This preserves column position when dragging vertically between rows
            // Use chainLabelPositions to get actual button bounds (not full row)
            const chainPos = chainBoxOf(layout, item);
            if (chainPos) {
                if (x >= chainPos.x && x < chainPos.x + chainPos.width &&
                    adjustedY >= chainPos.y && adjustedY < chainPos.y + chainPos.height) {
                    return item;
                }
            }
        }
    }
    return null;
}

// ============================================================================
// CANVAS RENDERING FUNCTIONS
// ============================================================================

// Draw chain label on canvas
// Moved to src/panels/seq_render.js: drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas

// Draw position character on canvas
// Moved to src/panels/seq_render.js: drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas

// Draw ligand token on canvas (collapsed ligand representation)
// Moved to src/panels/seq_render.js: drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas

// Draw scrollbars (vertical only for sequence viewer)
// Moved to src/panels/seq_render.js: drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas

// Main canvas rendering function
// "All of them", for a reader that only asks whether one is in. Cheaper than
// the answer it replaces by exactly the number of positions - see the note in
// renderSequenceCanvas. Anything that ITERATES what is visible needs a real
// Set and must not be handed this.
const ALL_POSITIONS = { has: () => true, size: Infinity };

// Moved to src/panels/seq_render.js: drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas

// ============================================================================
// MAIN SEQUENCE VIEWER FUNCTIONS
// ============================================================================

// THE PICTURE FIRST, THE SEQUENCE A FRAME LATER.
//
// Building the view lays out one entry per residue - a layout record, a
// residue record and a selectable item each - and on a 313,000-residue
// capsid that is 214 ms. It runs from _switchToObject, which is on the
// path between "the coordinates are ready" and "something is on screen",
// so the whole of it is spent with a blank canvas up.
//
// Nothing the structure canvas draws reads any of it, so it can wait. Two
// frames: the first lets the render that follows the switch actually
// paint, the second runs the build. Requests coalesce, and a synchronous
// buildView in between is harmless - it caches on the frame it built from
// and the deferred call returns early.
let deferredBuild = 0;
// Protein amino acid mapping (3-letter to 1-letter)
const threeToOne = {
    'ALA': 'A', 'ARG': 'R', 'ASN': 'N', 'ASP': 'D', 'CYS': 'C', 'GLU': 'E', 'GLN': 'Q', 'GLY': 'G', 'HIS': 'H', 'ILE': 'I',
    'LEU': 'L', 'LYS': 'K', 'MET': 'M', 'PHE': 'F', 'PRO': 'P', 'SER': 'S', 'THR': 'T', 'TRP': 'W', 'TYR': 'Y', 'VAL': 'V',
    'SEC': 'U', 'PYL': 'O',
    // modified and D-amino acids resolve to their parent's letter, the
    // same way gemmi's one_letter_code does; without these a D-peptide
    // reads as a row of X in the sequence panel
    'MSE': 'M', 'HSD': 'H', 'HSE': 'H', 'HID': 'H', 'HIE': 'H', 'HIP': 'H',
    'DAL': 'A', 'DAR': 'R', 'DSG': 'N', 'DAS': 'D', 'DCY': 'C',
    'DGN': 'Q', 'DGL': 'E', 'DHI': 'H', 'DIL': 'I', 'DLE': 'L',
    'DLY': 'K', 'MED': 'M', 'DPN': 'F', 'DPR': 'P', 'DSN': 'S',
    'DTH': 'T', 'DTR': 'W', 'DTY': 'Y', 'DVA': 'V'
};

// DNA nucleotide mapping
const dnaMapping = {
    'DA': 'A', 'DT': 'T', 'DC': 'C', 'DG': 'G',
    'A': 'A', 'T': 'T', 'C': 'C', 'G': 'G',  // Alternative naming
    'ADE': 'A', 'THY': 'T', 'CYT': 'C', 'GUA': 'G'  // Alternative naming
};

// RNA nucleotide mapping
const rnaMapping = {
    'A': 'A', 'U': 'U', 'C': 'C', 'G': 'G',
    'RA': 'A', 'RU': 'U', 'RC': 'C', 'RG': 'G',  // Alternative naming
    'ADE': 'A', 'URA': 'U', 'CYT': 'C', 'GUA': 'G',  // Alternative naming
    'URI': 'U', 'UMP': 'U', 'URD': 'U',  // Uridine variations
    'RURA': 'U', 'RURI': 'U'  // More RNA uracil variations
};

// Detect sequence type based on position names
const detectSequenceType = (positionNames) => {
    if (positionNames.length === 0) return 'protein';

    let dnaCount = 0;
    let rnaCount = 0;
    let proteinCount = 0;

    // First pass: check for unambiguous indicators (U = RNA, T/DT = DNA)
    let hasU = false;
    let hasT = false;

    for (const resName of positionNames) {
        const upperResName = (resName || '').toString().trim().toUpperCase();

        // RNA-specific: U is RNA-only
        if (upperResName === 'U' || upperResName.startsWith('RU') || upperResName.includes('URI') || upperResName.includes('URA')) {
            hasU = true;
            rnaCount++;
        }
        // DNA-specific: T or DT is DNA-only
        else if (upperResName === 'T' || upperResName === 'DT' || upperResName.startsWith('DT')) {
            hasT = true;
            dnaCount++;
        }
        // Check mappings (A, C, G are in both)
        else if (dnaMapping[upperResName]) {
            dnaCount++;
        }
        else if (rnaMapping[upperResName]) {
            rnaCount++;
        }
        // Check protein
        else if (threeToOne[upperResName]) {
            proteinCount++;
        }
    }

    // If we found U (RNA-specific) and no T, it's definitely RNA
    if (hasU && !hasT) {
        return 'rna';
    }
    // If we found T/DT (DNA-specific) and no U, it's DNA
    if (hasT && !hasU) {
        return 'dna';
    }

    // Otherwise, determine type based on majority
    if (dnaCount > rnaCount && dnaCount > proteinCount) {
        return 'dna';
    } else if (rnaCount > dnaCount && rnaCount > proteinCount) {
        return 'rna';
    } else {
        return 'protein';
    }
};

/**
 * ONE RESIDUE'S LETTER, given what kind of chain it is in.
 *
 * Module scope, along with the three mappings: they are constants, they were
 * being rebuilt on every strip build, and the strip is about to build one
 * section per object on screen rather than one in total.
 */
function positionLetter(position, chainType) {
let upper = (position.resName || '').toString().trim().toUpperCase();

// Map modified residues to standard equivalents (e.g., MSE -> MET)
// Use getStandardResidueName if available (from src/io/parse.js), otherwise use local mapping
if (typeof getStandardResidueName === 'function') {
    upper = getStandardResidueName(upper).toUpperCase();
} else {
    // Fallback: local mapping for common modifications
    const modifiedToStandard = {
        'MSE': 'MET', 'PTR': 'TYR', 'SEP': 'SER', 'TPO': 'THR',
        'FME': 'MET', 'HYP': 'PRO', 'PCA': 'GLU', 'ALY': 'LYS',
        '5MDA': 'DA', '5MDC': 'DC', '5MDG': 'DG',
        'M6A': 'A', 'M5C': 'C', 'M7G': 'G', 'PSU': 'U'
    };
    if (modifiedToStandard[upper]) {
        upper = modifiedToStandard[upper];
    }
}

if (chainType === 'dna') {
    return dnaMapping[upper] || 'N';
} else if (chainType === 'rna') {
    if (rnaMapping[upper]) return rnaMapping[upper];
    if (upper === 'U') return 'U';
    if (upper.includes('U') || upper.includes('URI') || upper.includes('URA')) return 'U';
    if (upper.includes('A') && !upper.includes('D')) return 'A';
    if (upper.includes('C') && !upper.includes('D')) return 'C';
    if (upper.includes('G') && !upper.includes('D')) return 'G';
    return 'N';
} else {
    return threeToOne[upper] || 'X';
}
}

/**
 * ONE OBJECT'S SEQUENCE, as rows waiting to be laid out.
 *
 * The strip used to be built for a single object - the one being edited -
 * while the canvas could be showing several, so anything selected in
 * another object was invisible here, and two objects' chain A were the same
 * row name. The strip is a list of SECTIONS now, one per drawn object, and
 * this builds one of them.
 *
 * Indices leave here as the RENDERER'S: several objects share one
 * coordinate array and every object after the first sits at an offset in
 * it, so a cell built with the object's own index would colour itself from
 * another object's residue and clicking it would select one. The frame
 * arrays are read with the object's own `i`.
 *
 * @returns {Object|null} null when the object has nothing to show
 */
// IDENTITY TOKENS FOR THE SECTION KEY. A WeakMap so a frame that goes away
// takes its token with it; the counter only ever goes up.
const sectionIds = new WeakMap();
let sectionIdNext = 1;

/**
 * THE OBJECT'S LIGAND GROUPS, THROUGH THE ACCESSOR - and this is the ONE place
 * in this file that names the field.
 *
 * The groups are derived from the frame and cached against it; an object no
 * longer carries them, and tests/interaction.js allows exactly one reader here
 * as the fallback for a renderer too old to have `ligandGroupsOf`. Both the key
 * and the section want them, so one helper rather than two copies of the same
 * fallback - the second copy is what that test caught.
 */
function ligandGroupsOfObject(renderer, object) {
    return (renderer.ligandGroupsOf
        ? renderer.ligandGroupsOf(object) : object.ligandGroups) || new Map();
}

/**
 * WHICH FRAME OF AN OBJECT THE STRIP WOULD SHOW, and the arrays it would read.
 * The head of buildObjectSection, factored out so the key below can be asked
 * WITHOUT materialising a single entry - which on a capsid is 2,081,520
 * objects to answer a question about four array identities.
 *
 * Answers null under exactly the conditions buildObjectSection answers null,
 * so the two agree about which objects contribute a section at all.
 */
function sectionSourceOf(renderer, name) {
    const object = renderer.objectsData && renderer.objectsData[name];
    if (!object || !object.frames || !object.frames.length) return null;

    const frameIndex = renderer.currentFrame >= 0 ? renderer.currentFrame : 0;
    // ...the frame THIS object is on, which for anything but the object
    // being edited is the one it was parked on
    const own = (name === renderer.currentObjectName)
        ? frameIndex
        : ((object.viewerState && object.viewerState.currentFrame) || 0);
    const frame = object.frames[Math.max(0, Math.min(own, object.frames.length - 1))];
    if (!frame || !frame.coords || !frame.coords.length) return null;

    const positionNames = frame.position_names || [];
    const residueNumbers = frame.residue_numbers || [];
    const chains = frame.chains || [];
    const positionTypes = frame.position_types || [];

    let n = 0;
    if (positionNames.length > 0) n = positionNames.length;
    else if (chains.length > 0) n = chains.length;
    else if (frame.coords) n = Math.floor(frame.coords.length / 3);
    if (n === 0) return null;

    const seqOffset = renderer.sourceOffsetOf ? renderer.sourceOffsetOf(name) : 0;
    return { object, own, frame, positionNames, residueNumbers, chains,
        positionTypes, n, seqOffset };
}

/** The key for one object's section, in constant time. See the note by `sig`. */
function sectionKeyOf(renderer, name) {
    const src = sectionSourceOf(renderer, name);
    if (!src) return null;
    const idOf = (v) => {
        if (!v || typeof v !== 'object') return 0;
        let t = sectionIds.get(v);
        if (!t) { t = sectionIdNext += 1; sectionIds.set(v, t); }
        return t;
    };
    const ownGroups = ligandGroupsOfObject(renderer, src.object);
    let sig = (src.n * 31) >>> 0;
    const mix = (v) => { sig = (((sig * 16777619) >>> 0) ^ (v >>> 0)) >>> 0; };
    mix(idOf(src.positionNames)); mix(idOf(src.residueNumbers));
    mix(idOf(src.chains)); mix(idOf(src.positionTypes));
    mix(src.seqOffset | 0);
    mix(listsChainGen);
    mix(ownGroups.size || 0);
    if (ownGroups.forEach) {
        ownGroups.forEach((v, k) => {
            const t = String(k); mix(t.length);
            for (let i = 0; i < t.length; i++) mix(t.charCodeAt(i));
        });
    }
    return name + ':' + sig + ':' + src.n;
}

/** The whole strip's key, or null when something cannot be keyed. */
function sequenceKeyOf(renderer) {
    const drawn = (renderer.drawnObjects ? renderer.drawnObjects() : []).slice();
    const parts = [];
    for (const name of drawn) {
        const k = sectionKeyOf(renderer, name);
        if (k) parts.push(k);
    }
    if (!parts.length) return null;
    return parts.join(',');
}

function buildObjectSection(renderer, name) {
    const src = sectionSourceOf(renderer, name);
    if (!src) return null;
    const { object, own, frame, positionNames, residueNumbers, chains,
        positionTypes, n, seqOffset } = src;

    const entries = [];
    const listed = new Map();
    for (let i = 0; i < n; i++) {
        const chain = (chains && chains.length > i && chains[i]) ? chains[i] : 'A';
        if (!listed.has(chain)) listed.set(chain, stripLists(name, chain));
        if (!listed.get(chain)) continue;
        entries.push({
            object: name,
            chain,
            resName: (positionNames && positionNames.length > i && positionNames[i]) ? positionNames[i] : 'UNK',
            resSeq: (residueNumbers && residueNumbers.length > i && residueNumbers[i] != null) ? residueNumbers[i] : (i + 1),
            positionIndex: i + seqOffset, // renderer index, not the object's own
            positionType: (positionTypes && positionTypes.length > i && positionTypes[i]) ? positionTypes[i] : 'P'
        });
    }

    // every chain left out: there is nothing of this object to show
    if (!entries.length) return null;

    // HOW MANY ENTRIES THE PANEL HAS MATERIALISED, which is one object per
    // position per build - the number that made the double build visible.
    // Sort by chain, then by position index (maintains order within chain)
    entries.sort((a, b) => {
        if (a.chain < b.chain) return -1;
        if (a.chain > b.chain) return 1;
        return a.positionIndex - b.positionIndex;
    });
    if (typeof window !== 'undefined') {
        _DBG.seqEntries = (_DBG.seqEntries || 0) + entries.length;
    }

    const boundaries = [];
    let currentChain = null;
    let chainStart = 0;
    for (let i = 0; i < entries.length; i++) {
        if (entries[i].chain !== currentChain) {
            if (currentChain !== null) {
                boundaries.push({ chain: currentChain, startIndex: chainStart, endIndex: i - 1 });
            }
            currentChain = entries[i].chain;
            chainStart = i;
        }
    }
    if (currentChain !== null) {
        boundaries.push({ chain: currentChain, startIndex: chainStart, endIndex: entries.length - 1 });
    }

    const chainSequenceTypes = {};
    for (const b of boundaries) {
        chainSequenceTypes[b.chain] = detectSequenceType(
            entries.slice(b.startIndex, b.endIndex + 1).map((r) => r.resName));
    }

    // ...and this object's ligand groups, in the same index space the
    // entries speak. Offset once, here, rather than at each comparison.
    const ownGroups = ligandGroupsOfObject(renderer, object);
    const ligandGroups = seqOffset
        ? new Map(Array.from(ownGroups, ([k, v]) => [k, v.map((i) => i + seqOffset)]))
        : ownGroups;

    // 🔴 WHAT THE BUILD BELOW ACTUALLY READS, HASHED - not which frame it came
    // from. The strip used to be keyed on `frameIndex`, so every step of a
    // trajectory rebuilt it: a new canvas, a new layout, 494 cells re-measured
    // and re-drawn, for a strip whose letters had not moved. Nothing the build
    // reads is per-frame (grep `section.` between the guard and the end of the
    // build: entries, boundaries, chainSequenceTypes, ligandGroups, name,
    // hasPositionNames), and what IS per-frame - the colours and the selection
    // - is applied by the two calls the guard makes instead.
    //
    // 🔴 THE KEY IS ASKED FOR SEPARATELY AND IN CONSTANT TIME. Everything
    // above is a deterministic function of position_names, chains,
    // residue_numbers and position_types plus `n` and the offset - the entries,
    // their order, the boundaries and the per-chain sequence types alike - so
    // sectionKeyOf answers the whole question from those four identities
    // without materialising a single entry.
    //
    // The first version hashed every entry's chain, residue name, number, index
    // and type, character by character. On a capsid that is 2,081,520 entries,
    // and `mix` and `mixStr` came to 3.7% of a 12.9 s load - a cost this file
    // introduced while removing a larger one.
    //
    // 🔴 IT ONLY WORKS BECAUSE addFrame SHARES THOSE ARRAYS between the frames
    // of a trajectory (see tests/frame_share.py). Before that, every frame
    // carried its own equal-but-distinct copies and identity would have said
    // "different" on every step, which is the answer this key exists to avoid.
    //
    // 🔴 AND THE FOUR TERMS ARE NECESSARY TOGETHER AND UNFALSIFIABLE APART.
    // Dropping any one of them leaves every gate passing, because the cases
    // they run - a trajectory of one molecule, then a different structure -
    // move all four at once or none. They are all here because the entries read
    // all four, not because anything proves each one.
    return {
        name,
        object,
        frame,
        frameIndex: own,
        entries,
        boundaries,
        chainSequenceTypes,
        ligandGroups,
        hasPositionNames: positionNames && positionNames.length === n,
    };
}

/**
 * WHICH OBJECTS THE STRIP SHOWS: the ones on screen, in the order they are
 * drawn - so the strip and the picture agree - and the object being edited
 * when nothing is on screen at all, so the panels always have something to
 * describe.
 */
function sequenceSections(renderer) {
    // WHAT IS ON SCREEN, and nothing else. With every object switched off
    // there is no sequence to show: the strip goes quiet rather than
    // describing a structure nobody can see.
    const drawn = (renderer.drawnObjects ? renderer.drawnObjects() : []).slice();
    const out = [];
    for (const name of drawn) {
        const sec = buildObjectSection(renderer, name);
        if (sec) out.push(sec);
    }
    return out;
}

// WHICH OBJECTS AND FRAMES THE LAST BUILD WAS OF. The same frame of the
// same object is a different strip once another object is beside it.
let lastSequenceShownKey = '';

/**
 * THE STRIP WITH NOTHING ON SCREEN.
 *
 * Every object switched off is a state the user can ask for, and a strip
 * still listing residues then is describing a picture that is not there -
 * worse, its clicks would select things nobody can see. It says so and its
 * tools go dead until something is switched back on.
 */
function showEmptyStrip(sequenceViewEl) {
    sequenceCanvasData = null;
    lastSequenceShownKey = '';
    resetLetterFlashState();
    if (sequenceViewEl) {
        sequenceViewEl.innerHTML = '';
        const note = document.createElement('div');
        note.className = 'sequence-empty-note';
        note.textContent = 'No objects on screen';
        sequenceViewEl.appendChild(note);
    }
    setStripEnabled(false);
}

// ============================================================================
// 🔴 THE STRIP'S OWN BUTTONS ARE WIRED HERE, NOT BY THE APP.
//
// Select all, Unselect and Invert sit in the strip's header (#selectAllResidues,
// #clearAllResidues, #invertSelection) and this file enables and disables them,
// but their listeners were in src/app/main.js's initializeApp - so a host that
// mounts the strip itself (the markup beside its own viewer, the renderer
// through setCallbacks) got three buttons that greyed and un-greyed correctly
// and did nothing when pressed, and had to write the same three handlers out
// again. They act on the renderer `getRenderer` names, through the selection
// setters, so a host's viewer and the website's are the same case.
//
// Wired once per element (a build is frequent and a second listener is a second
// selection change), at the first build - the earliest moment a renderer can
// exist - and on load for a page whose buttons are there before any structure.
// ============================================================================
function wireStripTools() {
    if (typeof document === 'undefined') return;
    const wire = (id, act) => {
        const el = document.getElementById(id);
        if (!el || el.dataset.seqWired) return;
        el.dataset.seqWired = '1';
        el.addEventListener('click', (e) => {
            e.preventDefault();
            const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
            if (!renderer || !renderer.coords) return;
            act(renderer);
            if (window.SEQ?.updateColors) window.SEQ.updateColors();
        });
    };
    // Select all / Unselect act on the SELECTION, not on visibility. Visibility
    // is still reachable - Select all then Show - but it is not a separate pair
    // of controls, which kept implying that selecting and showing were the same
    // act. THROUGH THE SETTER: it stores and dispatches, and being the one
    // funnel is what lets Focus hang off a selection however it was made.
    wire('selectAllResidues', (renderer) => {
        const all = new Set();
        for (let i = 0; i < renderer.coords.length; i++) {
            if (stripListsPosition(renderer, i)) all.add(i);
        }
        renderer.setResidueSelection(all);
        renderer.render('select all');
    });
    wire('clearAllResidues', (renderer) => {
        renderer.clearResidueSelection();
        renderer.render('unselect');
    });
    // INVERT: everything that is not selected now - over what is on screen, not
    // over every position the object holds. A residue the clip has cut away or
    // a chain that is hidden is not something the viewer is offering, and
    // sweeping it into the selection by pressing a button is how a selection
    // comes to contain things nobody can see. With nothing selected this is
    // Select all, which is the sensible reading of "invert nothing".
    wire('invertSelection', (renderer) => {
        const cur = renderer.residueSelection;
        const visible = renderer.visiblePositions;
        const next = new Set();
        for (let i = 0; i < renderer.coords.length; i++) {
            if (cur && cur.has(i)) continue;
            if (visible && !visible.has(i)) continue;
            if (renderer._pickable && !renderer._pickable(i)) continue;
            if (!stripListsPosition(renderer, i)) continue;
            next.add(i);
        }
        renderer.setResidueSelection(next);
        renderer.render('invert selection');
    });
    // ...and the header row that holds them, hidden by the stylesheet until a
    // shell shows it. Shown here because the buttons are this panel's now.
    const actions = document.querySelector('#sequence-viewer-container .sequence-actions');
    if (actions && document.getElementById('sequenceView')) actions.style.display = 'flex';
}
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', wireStripTools, { once: true });
    } else {
        wireStripTools();
    }
}

/** The strip's own controls, dead while there is nothing to act on. */
function setStripEnabled(on) {
    const box = document.getElementById('sequence-viewer-container');
    if (box) box.classList.toggle('is-empty', !on);
    for (const id of ['selectAllResidues', 'clearAllResidues', 'invertSelection',
        'sequenceModeSelect']) {
        const el = document.getElementById(id);
        if (el) el.disabled = !on;
    }
}

// ============================================================================
// 🔴 THE STRIP IS A BITMAP AND ITS BOX IS FLUID NOW.
//
// The canvas is laid out at `width: 100%` and its backing store is sized once,
// from the container width measured AT BUILD TIME. While the page was a fixed
// 948px those could not disagree. Fluid, they disagree the moment anything
// resizes - a rotated phone, a dragged window, a panel opening - and the
// browser simply scales the bitmap into the new box: measured on a 6MRR strip,
// the horizontal scale ran 0.75x at 320px to 2.74x at 1200 while the vertical
// stayed exactly 1.0. That is what "the letters are squished" is.
//
// WIDTH ONLY, or this is an infinite loop: a rebuild sets the canvas HEIGHT
// from the content it just laid out, which resizes this same element.
//
// It rebuilds through buildSequenceViewDeferred so it inherits the two things
// a rebuild has to do - forgetPositionState() at SCHEDULE time, because the
// canvas the pointer is over is about to be destroyed and no mouseleave will
// ever arrive, and the rAF coalescing that stops a drag-resize rebuilding
// every frame.
// ============================================================================
let sequenceWidthObserver = null;
let sequenceObservedWidth = 0;
function watchSequenceWidth(el) {
    if (sequenceWidthObserver || !el || typeof ResizeObserver !== 'function') return;
    sequenceObservedWidth = Math.round(el.getBoundingClientRect().width);
    sequenceWidthObserver = new ResizeObserver(() => {
        const w = Math.round(el.getBoundingClientRect().width);
        if (Math.abs(w - sequenceObservedWidth) < 2) return;   // our own height change
        sequenceObservedWidth = w;
        buildSequenceViewDeferred();
    });
    sequenceWidthObserver.observe(el);
}

function buildSequenceViewDeferred() {
    if (typeof requestAnimationFrame !== 'function') { buildSequenceView(); return; }
    // 🔴 A CALL THAT WILL NOT REBUILD HAS NOTHING TO DEFER. What is left when
    // the key matches is the colour and selection pass over a strip that
    // already exists - cheap, and wanted NOW, because deferring it leaves the
    // strip's highlight two frames behind the canvas. It would also forget the
    // position state below on every frame of a playback, which is state a
    // pointer sitting over the strip depends on.
    if (!stripWouldRebuild()) { buildSequenceView(); return; }
    // ...FORGOTTEN NOW, NOT IN TWO FRAMES. The canvas standing between here and
    // the rebuild still has its listeners and its own layout, so a pointer
    // moving over it in that window would light positions from the structure
    // that is being replaced.
    forgetPositionState();
    if (deferredBuild) return;
    // 🔴 THE INNER HANDLE IS KEPT TOO. This was a nested pair with only the
    // OUTER id stored, so once the outer frame had fired there was a build
    // pending that nothing could cancel - and cancelling it is exactly what a
    // direct build needs to do. Reassigning at each stage means `deferredBuild`
    // always names the request that is actually outstanding.
    deferredBuild = requestAnimationFrame(() => {
        deferredBuild = requestAnimationFrame(() => {
            deferredBuild = 0;
            buildSequenceView();
        });
    });
}

/**
 * WHAT THE WHOLE STRIP COSTS, asked from the outside so the answer includes
 * the parts that are not in this file's own counters - the layout pass, the
 * canvas, the colouring. `_DBG.seqMs` beside `_DBG.seqBuilds` and
 * `_DBG.seqRebuilds`: calls, of which some are rebuilds, in some
 * milliseconds. tests/panel_idle.py reads all three.
 */
function buildSequenceView() {
    const __sqT0 = (typeof performance !== 'undefined') ? performance.now() : 0;
    try { return buildSequenceViewInner(); } finally {
        if (typeof window !== 'undefined') {
            _DBG.seqMs = (_DBG.seqMs || 0)
                + ((typeof performance !== 'undefined') ? performance.now() - __sqT0 : 0);
        }
    }
}

/**
 * WHICH STRIP IS ON SCREEN, as a string - or null when there is nothing to
 * show. Every term is an array identity or a number, so asking costs nothing;
 * building the sections to ask costs 2,081,520 entry objects on a capsid.
 *
 * It lives out here because TWO callers need it and only one of them builds:
 * buildSequenceViewDeferred asks whether a call would rebuild at all before it
 * decides to wait for a frame. Inlined in the builder, that second caller
 * would have had to restate it, and a restated key goes stale.
 */
function shownKeyOf(sequenceViewEl, renderer) {
    // 🔴 AND THE BOX IS AN INPUT, so before the FIRST build - when no observer
    // has measured it - read it once here and never again.
    if (!sequenceWidthObserver) {
        sequenceObservedWidth = Math.round(
            sequenceViewEl.getBoundingClientRect().width);
    }
    const objectsKey = sequenceKeyOf(renderer);
    if (objectsKey === null) return null;
    return objectsKey
        + '|w' + sequenceObservedWidth + '|m' + (sequenceViewMode ? 1 : 0);
}

/**
 * Would a build actually rebuild the strip, or fall through to the colour and
 * selection pass? The same question the builder's early-out asks, asked from
 * outside so a caller can know whether it has anything worth deferring.
 */
function stripWouldRebuild() {
    if (!sequenceCanvasData) return true;
    const el = (typeof document !== 'undefined')
        ? document.getElementById('sequenceView') : null;
    if (!el) return true;
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer) return true;
    const objectSelect = callbacks.getObjectSelect ? callbacks.getObjectSelect() : null;
    if (!(objectSelect?.value || renderer?.currentObjectName)) return true;
    const key = shownKeyOf(el, renderer);
    return key === null || lastSequenceShownKey !== key;
}

function buildSequenceViewInner() {
    // 🔴 A DIRECT BUILD SETTLES A DEFERRED ONE, because it produces exactly
    // what that build would have produced. Without this the two both run: on a
    // load, checkFrameChange calls this directly while a deferred build is
    // already queued, and the queued one then rebuilds the identical view.
    // Every position is visited twice - 4,163,040 entries built for a
    // 2,081,520-position capsid - and each entry is an object, so it is
    // allocation as much as time.
    if (deferredBuild) {
        if (typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(deferredBuild);
        }
        deferredBuild = 0;
    }
    // HOW MANY TIMES THE WHOLE VIEW HAS BEEN BUILT. One per load is the answer;
    // it was two, and on a capsid that is 4,163,040 entry objects instead of
    // 2,081,520. _DBG.seqTrace = true also records where each build came
    // from, which is how the second one was identified - off by default,
    // because taking a stack is not free and builds are rare.
    if (typeof window !== 'undefined') {
        _DBG.seqBuilds = (_DBG.seqBuilds || 0) + 1;
        if (_DBG.seqTrace) {
            try {
                const st = String(new Error().stack || '').split('\n').slice(1, 5)
                    .map((l) => l.trim().split(' ')[1] || l.trim()).join(' <- ');
                (_DBG.seqBuildFrom = _DBG.seqBuildFrom || []).push(st);
            } catch (e) { /* stacks are a nicety */ }
        }
    }
    const sequenceViewEl = document.getElementById('sequenceView');
    if (!sequenceViewEl) return;
    wireStripTools();

    // 🔴 NOTHING IS THROWN AWAY UNTIL THE STRIP IS KNOWN TO HAVE CHANGED.
    // These four lines used to run HERE, above the "is this the same strip?"
    // test below - and one of them nulls `sequenceCanvasData`, which is the
    // first half of that test's condition. So the early-out could never fire:
    // it had been dead since it was written, and the strip was rebuilt from
    // nothing on every call. (It could not have worked where it stood in any
    // case - `innerHTML = ''` has already removed the canvas it would have
    // kept.) `wipe()` is the same four lines, moved past the decision.
    const wipe = () => {
        lastSequenceUpdateHash = null;
        sequenceCanvasData = null;
        // ...AND THE INDICES, which the DOM below is about to make meaningless.
        forgetPositionState();
        sequenceViewEl.innerHTML = '';
    };

    // Get renderer instance
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer) { wipe(); resetLetterFlashState(); return; }
    _hookSeqRendererDispose(renderer);

    // Get object name from dropdown first, fallback to renderer's currentObjectName
    const objectSelect = callbacks.getObjectSelect ? callbacks.getObjectSelect() : null;
    const objectName = objectSelect?.value || renderer?.currentObjectName;
    if (!objectName || !renderer) { wipe(); resetLetterFlashState(); return; }

    // ONE SECTION PER OBJECT ON SCREEN. With one object this is the strip
    // as it has always been; with several it is one after another, each
    // under its own name, because the canvas is showing all of them and a
    // strip that showed one was describing a third of the picture.
    const currentFrameIndex = renderer.currentFrame >= 0 ? renderer.currentFrame : 0;

    // IS THIS THE SAME STRIP? The sections answer it completely: which
    // objects, which frame of each, and how many rows each came to - the
    // last of those is what changes when side chains appear or a Copy
    // renumbers something.
    //
    // It used to compare the current object's frame with the one built
    // last, which meant that changing WHICH OBJECT IS EDITED rebuilt the
    // whole strip - a new canvas, losing the scroll position and any
    // element a caller was holding - to draw exactly the same rows with a
    // different heading marked.
    //
    // 🔴 AND IT IS THE CONTENT, NOT THE FRAME NUMBER. `frameIndex` in this key
    // meant every step of a trajectory was a different strip - and a
    // trajectory's frames are the same molecule, so the rebuilt strip was
    // letter for letter the one it replaced. sectionKeyOf keys on exactly what
    // the build reads (see buildObjectSection); the per-frame part, which is
    // the colouring and the selection, is what the two calls below apply.
    // Measured on _traj_1tim.pdb, 494 residues: 1.29 ms a step, one build a
    // step, and the strip's scroll position thrown away on each.
    //
    // 🔴 AND THE BOX IS AN INPUT TOO, WHICH THE DEAD GUARD WAS HIDING. The
    // layout below divides the container's width into characters per line, so
    // the same letters in a narrower box are a DIFFERENT strip - and while the
    // early-out could never fire, every resize rebuilt by accident. With it
    // alive, a resize that is not in this key leaves a bitmap of the old width
    // stretched across the new box: tests/mobile_layout.py caught exactly that,
    // at 0.78x, 1.40x and 2.57x. `sequenceObservedWidth` is what the resize
    // observer already maintains, so this costs no layout read of its own.
    // The mode is here for the same reason - it changes what the rows contain.
    // ...and before the FIRST build there is no observer to have measured it.
    // Left at its initial 0 the first key would name a width the strip was
    // never laid out at, and the next call would rebuild once to correct it -
    // harmless, and it shows up as a rebuild in tests/panel_idle.py, which is
    // reason enough not to have it. One layout read, once, and never again:
    // the observer owns the number from here on.
    //
    // 🔴 AND THE KEY IS ASKED BEFORE THE SECTIONS ARE BUILT, not after. Every
    // term of it comes from array identities and two numbers, so it costs
    // nothing - while BUILDING the sections to ask is 2,081,520 entry objects
    // on a capsid and 3,348 on every step of a 9FOG trajectory, thrown away
    // the moment the key matches.
    const shownKey = shownKeyOf(sequenceViewEl, renderer);
    if (shownKey === null) {
        wipe();
        showEmptyStrip(sequenceViewEl);
        return;
    }
    setStripEnabled(true);
    if (sequenceCanvasData && lastSequenceShownKey === shownKey) {
        // Sequence hasn't changed, just update colors and selection
        updateSequenceViewColors();
        updateSequenceViewSelectionState();
        lastSequenceFrameIndex = currentFrameIndex;
        return;
    }

    // ...and only now is there a reason to materialise them.
    const sections = sequenceSections(renderer);
    if (!sections.length) {
        wipe();
        showEmptyStrip(sequenceViewEl);
        return;
    }

    // PAST HERE THE STRIP IS ACTUALLY REBUILT - the canvas, the layout and
    // every cell. `__seqBuilds` counts the calls; this counts the ones that
    // did the work, which is the number a frame step must not raise.
    if (typeof window !== 'undefined') {
        _DBG.seqRebuilds = (_DBG.seqRebuilds || 0) + 1;
    }
    wipe();
    lastSequenceFrameIndex = currentFrameIndex;
    lastSequenceShownKey = shownKey;

    // ...and the sizing below wants every section's chains, not one's.
    // The rows themselves are laid out per section, each shadowing these
    // names with its own - see the loop.

    // Canvas rendering settings
    const charWidth = 10; // Monospace character width
    const charHeight = 14; // Line height
    const spacing = 4; // Spacing between elements

    // Chain button uses same dimensions as sequence characters
    // Find the maximum chain ID length to make all buttons the same size
    const maxChainIdLength = Math.max(3, ...sections.flatMap(
        (x) => x.boundaries.map((b) => b.chain.length)));
    const chainButtonWidth = (charWidth * maxChainIdLength + 20) * 2 / 3; // Fixed width for all buttons (2/3 of original size)

    // Calculate dynamic line breaks based on container width
    // Get actual container width to fill it completely
    const containerRect = sequenceViewEl ? sequenceViewEl.getBoundingClientRect() : null;
    // Use actual measured width, or fallback to calculated width if not available
    const sequenceContainerWidth = 948; // Known container width from HTML
    const containerBoxPadding = 12; // --container-padding from CSS
    const availableWidth = sequenceContainerWidth - (containerBoxPadding * 2); // 924px
    const containerWidth = containerRect && containerRect.width > 0 ? containerRect.width : availableWidth;
    // 🔴 THE SCROLLBAR COMES OUT OF THE WIDTH, IT IS NOT ADDED TO IT. The
    // backing store below is `sequenceWidth + SCROLLBAR_WIDTH` while the canvas
    // is laid out at `width: 100%` - the container's width, with no scrollbar
    // added - so the bitmap was 15px wider than the box it was squeezed into
    // and every letter came out 4.4% narrow. Permanent, at every size, and
    // invisible while the page was a fixed 948px because it was still 4.4%.
    const sequenceWidth = Math.max(charWidth, containerWidth - SCROLLBAR_WIDTH);
    const charsPerLine = Math.floor(sequenceWidth / charWidth);

    // Create canvas element
    const canvas = document.createElement('canvas');
    canvas.id = 'sequenceCanvas';
    canvas.style.cursor = 'crosshair';
    canvas.style.display = 'block';
    canvas.style.width = '100%';

    // Store all position data (not elements)
    const allResidueData = [];

    // Calculate layout positions
    const layout = {
        charWidth,
        charHeight,
        spacing,
        chainButtonWidth,
        charsPerLine,
        chainLabelPositions: [],
        objectLabelPositions: [],   // one heading per object, when several
        residuePositions: [],
        selectableItems: [] // Unified selectable items array
    };

    let currentY = spacing;
    let maxWidth = 0;

    // ONE SECTION PER OBJECT ON SCREEN, one after another down the strip.
    // Everything inside is the code that used to run once; the per-section
    // names shadow the outer ones so the body did not have to change.
    for (const section of sections) {
    const sortedPositionEntries = section.entries;
    const chainBoundaries = section.boundaries;
    const chainSequenceTypes = section.chainSequenceTypes;
    const hasPositionNames = section.hasPositionNames;
    const getPositionLetter = (position) => positionLetter(position,
        chainSequenceTypes[position.chain] || 'protein');

    // ...UNDER ITS NAME, and only when there is more than one: a single
    // object needs no heading, and the strip then looks exactly as it
    // always has.
    if (sections.length > 1) {
        layout.objectLabelPositions.push({
            object: section.name,
            x: spacing,
            y: currentY,
            width: containerWidth - spacing * 2,
            height: charHeight
        });
        currentY += charHeight + spacing;
    }

    if (sequenceViewMode) {
        // Get ligand groups from renderer (computed using shared utility)
        // THIS SECTION'S ligand groups, already in the index space its
        // entries speak - see buildObjectSection. Read from the FIRST
        // section for every one of them, no section but the first could
        // match a group, so every object after it drew its ligands one
        // atom per cell instead of collapsing them to a token.
        const ligandGroups = section.ligandGroups;

        // Reverse map: position index -> ligand group key.
        //
        // BUILT ONCE, not once per chain. It does not depend on the chain,
        // and rebuilding it inside the loop below is quadratic in exactly
        // the case that hurts: 7Y7A has 6,390 chains and about 207,000
        // ligand positions, which is 1.3 billion Map writes and a minute
        // and a half of a frozen tab, all to produce the same map 6,390
        // times. processedLigandGroups stays inside the loop - that one is
        // genuinely per-chain.
        const positionToLigandGroup = new Map();
        for (const [groupKey, positionIndicesInGroup] of ligandGroups) {
            for (const positionIndex of positionIndicesInGroup) {
                positionToLigandGroup.set(positionIndex, groupKey);
            }
        }

        // SEQUENCE MODE: One row per chain
        for (const boundary of chainBoundaries) {
            const chainId = boundary.chain;
            const chainPositions = sortedPositionEntries.slice(boundary.startIndex, boundary.endIndex + 1);

            // Chain label position
            const chainLabelX = spacing;
            const chainLabelY = currentY;
            const actualButtonWidth = chainButtonWidth + Math.round(4 * 2 / 3);
            const chainLabelHeight = charHeight;

            layout.chainLabelPositions.push({
                chainId,
                object: section.name,
                positionIndex: chainPositions[0].positionIndex,
                x: chainLabelX,
                y: chainLabelY,
                width: actualButtonWidth,
                height: chainLabelHeight
            });

            // Sequence positions
            let currentX = chainLabelX + actualButtonWidth + spacing;
            let lineStartX = currentX;
            let lineY = currentY;
            let maxLineY = lineY; // Track maximum Y for this chain

            let lastResSeq = null;
            let lastPositionType = null;
            const ligandTokenWidth = charWidth * 2; // Ligand tokens take 2 character widths

            // Track which ligand groups we've already processed
            const processedLigandGroups = new Set();

            // Group positions into display items (regular positions or ligand tokens)
            const displayItems = [];
            let i = 0;
            while (i < chainPositions.length) {
                const position = chainPositions[i];

                // Check if this position belongs to a ligand group
                const ligandGroupKey = positionToLigandGroup.get(position.positionIndex);

                if (ligandGroupKey && !processedLigandGroups.has(ligandGroupKey)) {
                    // This position is part of a ligand group - create ligand token
                    const ligandPositionIndices = ligandGroups.get(ligandGroupKey);
                    if (ligandPositionIndices && ligandPositionIndices.length > 0) {
                        // Find the first position of this ligand group in chainPositions (for ordering)
                        let firstPositionInChain = null;
                        let firstPositionIdxInChain = -1;
                        for (let j = 0; j < chainPositions.length; j++) {
                            if (ligandPositionIndices.includes(chainPositions[j].positionIndex)) {
                                firstPositionInChain = chainPositions[j];
                                firstPositionIdxInChain = chainPositions[j].positionIndex;
                                break;
                            }
                        }

                        if (firstPositionInChain) {
                            // Create ligand token even if position name is missing (use fallback name)
                            // This ensures ligands are grouped even when residue_numbers/position_names are missing
                            const ligandResName = (hasPositionNames && firstPositionInChain.resName && firstPositionInChain.resName !== 'UNK')
                                ? firstPositionInChain.resName
                                : 'LIG'; // Fallback name for ligands without position names

                            // Create ligand token (color will be computed dynamically at render time)
                            displayItems.push({
                                type: 'ligand',
                                resSeq: firstPositionInChain.resSeq,
                                resName: ligandResName,
                                positionIndices: ligandPositionIndices,
                                chain: firstPositionInChain.chain
                            });

                            // Mark this ligand group as processed
                            processedLigandGroups.add(ligandGroupKey);

                            // Skip all positions in this ligand group
                            while (i < chainPositions.length && ligandPositionIndices.includes(chainPositions[i].positionIndex)) {
                                i++;
                            }
                            continue;
                        }
                    }
                }

                // Regular position (ligands with grouping are handled above)
                displayItems.push({
                    type: 'atom',
                    atom: position
                });
                i++;
            }

            // Now render display items
            for (let itemIdx = 0; itemIdx < displayItems.length; itemIdx++) {
                const item = displayItems[itemIdx];
                const prevItem = itemIdx > 0 ? displayItems[itemIdx - 1] : null;

                // Determine width for this item
                const itemWidth = item.type === 'ligand' ? ligandTokenWidth : charWidth;

                // Check if we need to wrap
                if (currentX + itemWidth > sequenceWidth - spacing) {
                    currentX = lineStartX;
                    lineY += charHeight; // No extra spacing between wrapped lines in same chain
                    maxLineY = Math.max(maxLineY, lineY);
                }

                // Add spacing/gaps between items
                if (prevItem) {
                    const prevResSeq = prevItem.type === 'ligand' ? prevItem.resSeq : prevItem.atom.resSeq;
                    const prevPositionType = prevItem.type === 'ligand' ? 'L' : prevItem.atom.positionType;
                    const currResSeq = item.type === 'ligand' ? item.resSeq : item.atom.resSeq;
                    const currPositionType = item.type === 'ligand' ? 'L' : item.atom.positionType;

                    const positionTypeChanged = prevPositionType !== currPositionType;
                    const ligandResSeqChanged = currPositionType === 'L' && prevPositionType === 'L' && prevResSeq !== currResSeq;
                    const samePositionType = prevPositionType === currPositionType;
                    const resSeqDiff = currResSeq - prevResSeq;
                    const resSeqChanged = prevResSeq !== currResSeq;
                    const isChainBreak = samePositionType &&
                        resSeqChanged &&
                        (prevPositionType === 'P' || prevPositionType === 'D' || prevPositionType === 'R') &&
                        resSeqDiff > 1;

                    if (positionTypeChanged || ligandResSeqChanged) {
                        // Add spacer
                        currentX += charWidth;
                    } else if (isChainBreak) {
                        // Add gap characters
                        const numMissingResidues = resSeqDiff - 1;
                        for (let g = 0; g < numMissingResidues; g++) {
                            // Check wrap
                            if (currentX + charWidth > containerWidth - spacing) {
                                currentX = lineStartX;
                                lineY += charHeight; // No extra spacing between wrapped lines in same chain
                                maxLineY = Math.max(maxLineY, lineY);
                            }

                            layout.residuePositions.push({
                                residueData: {
                                    positionIndex: -1, // Gap marker
                                    letter: '-',
                                    color: { r: 240, g: 240, b: 240 },
                                    resSeq: prevResSeq + g + 1,
                                    object: section.name,
                                    chain: item.chain
                                },
                                x: currentX,
                                y: lineY,
                                width: charWidth,
                                height: charHeight
                            });
                            currentX += charWidth;
                        }
                    }
                }

                // Check wrap before adding item
                if (currentX + itemWidth > sequenceWidth - spacing) {
                    currentX = lineStartX;
                    lineY += charHeight; // No extra spacing between wrapped lines in same chain
                    maxLineY = Math.max(maxLineY, lineY);
                }

                if (item.type === 'ligand') {
                    // Create ligand token data (color will be computed dynamically at render time)
                    const ligandTokenData = {
                        isLigandToken: true,
                        positionIndices: item.positionIndices,
                        ligandName: item.resName,
                        resSeq: item.resSeq,
                        // WHICH OBJECT'S chain A this is: the strip has one
                        // section per object on screen and the ids collide
                        object: section.name,
                        chain: item.chain,
                        resName: item.resName
                    };
                    allResidueData.push(ligandTokenData);

                    // Store position
                    layout.residuePositions.push({
                        residueData: ligandTokenData,
                        x: currentX,
                        y: lineY,
                        width: itemWidth,
                        height: charHeight
                    });
                } else {
                    // Regular position
                    const atom = item.atom;
                    const letter = getPositionLetter(atom);

                    // Store position data (color will be computed dynamically at render time)
                    const residueData = {
                        positionIndex: atom.positionIndex,
                        letter,
                        resSeq: atom.resSeq,
                        object: section.name,
                        chain: atom.chain,
                        resName: atom.resName // Store position name for tooltip
                    };
                    allResidueData.push(residueData);

                    // Store position
                    layout.residuePositions.push({
                        residueData,
                        x: currentX,
                        y: lineY,
                        width: itemWidth,
                        height: charHeight
                    });
                }

                currentX += itemWidth;
                if (item.type === 'ligand') {
                    lastResSeq = item.resSeq;
                    lastPositionType = 'L';
                } else {
                    lastResSeq = item.atom.resSeq;
                    lastPositionType = item.atom.positionType;
                }
            }

            // Update currentY for next chain (use maxLineY to account for wrapping)
            currentY = maxLineY + charHeight + spacing;
            maxWidth = Math.max(maxWidth, currentX);
        }
    } else {
        // CHAIN MODE: Inline chain labels that wrap
        let currentX = spacing;
        let lineStartX = spacing;
        let lineY = currentY;

        for (const boundary of chainBoundaries) {
            const chainId = boundary.chain;
            const actualButtonWidth = chainButtonWidth + Math.round(4 * 2 / 3);

            // Check if we need to wrap
            if (currentX + actualButtonWidth > containerWidth - spacing) {
                currentX = lineStartX;
                lineY += charHeight + spacing;
            }

            layout.chainLabelPositions.push({
                chainId,
                object: section.name,
                positionIndex: sortedPositionEntries[boundary.startIndex].positionIndex,
                x: currentX,
                y: lineY,
                width: actualButtonWidth,
                height: charHeight
            });

            currentX += actualButtonWidth + spacing;
            maxWidth = Math.max(maxWidth, currentX);
        }

        currentY = lineY + charHeight + spacing;
    }
    }   // ...end of the per-section loop

    // Build unified selectableItems array
    let itemIndex = 0;

    // Add chain items (one per chain), each against ITS OWN object's rows:
    // two objects both have a chain A, and matching on the id alone gave
    // one of them the other's residues.
    const sectionByName = new Map(sections.map((x) => [x.name, x]));
    for (const chainPos of layout.chainLabelPositions) {
        const chainId = chainPos.chainId;
        const owner = sectionByName.get(chainPos.object) || sections[0];
        const boundary = owner.boundaries.find(b => b.chain === chainId);
        if (boundary) {
            const chainPositions = owner.entries.slice(boundary.startIndex, boundary.endIndex + 1);
            const positionIndices = chainPositions.map(a => a.positionIndex);

            // For chain items, expand hit box to full row height to eliminate gaps
            // Find the row height (next chain's Y - this chain's Y, or end of canvas)
            let rowHeight = chainPos.height;
            if (sequenceViewMode) {
                // In sequence mode, each chain is one row
                // Find next chain's Y position
                let nextChainY = Infinity;
                for (const nextChainPos of layout.chainLabelPositions) {
                    if (nextChainPos.y > chainPos.y) {
                        nextChainY = Math.min(nextChainY, nextChainPos.y);
                    }
                }
                if (nextChainY !== Infinity) {
                    rowHeight = nextChainY - chainPos.y;
                } else {
                    // Last chain - use charHeight as minimum
                    rowHeight = Math.max(charHeight, rowHeight);
                }
            }

            layout.selectableItems.push({
                type: 'chain',
                id: `chain-${chainPos.object || ''}-${chainId}`,
                chainId: chainId,
                object: chainPos.object,
                positionIndices: positionIndices,
                bounds: {
                    x: chainPos.x,
                    y: chainPos.y,
                    width: chainPos.width,
                    height: rowHeight // Full row height to eliminate gaps
                },
                index: itemIndex++
            });
        }
    }

    // Add position and ligand items (only in sequence mode, or if we want them in chain mode too)
    if (sequenceViewMode) {
        for (const residuePos of layout.residuePositions) {
            const residueData = residuePos.residueData;
            let positionIndices;
            let type;

            if (residueData.isLigandToken && residueData.positionIndices) {
                type = 'ligand';
                positionIndices = residueData.positionIndices;
            } else if (residueData.positionIndex >= 0) {
                type = 'residue';
                positionIndices = [residueData.positionIndex];
            } else {
                continue; // Skip invalid items
            }

            layout.selectableItems.push({
                type: type,
                id: type === 'ligand'
                    ? `ligand-${residueData.positionIndices[0]}`
                    : `residue-${residueData.positionIndex}`,
                positionIndices: positionIndices,
                residueData: residueData,
                bounds: {
                    x: residuePos.x,
                    y: residuePos.y,
                    width: residuePos.width,
                    height: residuePos.height
                },
                index: itemIndex++
            });
        }
    }

    // ========================================================================
    // HOW MANY LINES THE STRIP SHOWS, and 🔴 A FIXED COUNT IS THE WRONG CEILING.
    //
    // 32 lines is width-independent, and the number of lines a sequence needs
    // is not: narrow the box and each line holds fewer residues, so it takes
    // MORE lines - the strip grows exactly as the screen it has to fit gets
    // smaller. Measured on 4HHB, the box was 294px of a 1200px desktop (35% of
    // the viewport) and 544px on a 390px phone (64%), pinned at the 32-line
    // ceiling the whole way down.
    //
    // The count is now whatever fits a quarter of the VIEWPORT, capped at 32
    // and floored at 8, so it shrinks with the thing it has to fit in. A phone
    // shows about 14 lines, a tall window still shows its 32, and the desktop
    // is untouched for anything that never reached the old ceiling - 4HHB needs
    // 17 lines and gets them. The custom scrollbar already handles whatever
    // does not fit, so this costs scrolling and nothing else.
    // ========================================================================
    // HOW MANY LINES WE SHOW is the setting; the height follows from it.
    const MAX_VISIBLE_LINES = 32;   // the ceiling on a tall window
    const MIN_VISIBLE_LINES = 8;    // ...below this a strip is not worth its room
    const VIEWPORT_SHARE = 0.25;
    const viewportH = (typeof window !== 'undefined' && window.innerHeight) || 0;
    const linesThatFit = viewportH
        ? Math.floor((viewportH * VIEWPORT_SHARE - spacing) / charHeight)
        : MAX_VISIBLE_LINES;
    const maxVisibleLines = Math.max(MIN_VISIBLE_LINES,
        Math.min(MAX_VISIBLE_LINES, linesThatFit));
    const maxVisibleHeight = maxVisibleLines * charHeight + spacing;
    const fullContentHeight = currentY; // Full content height (actual total)

    // Store fullContentHeight in layout for later use
    layout.fullContentHeight = fullContentHeight;
    layout.scrollbarWidth = SCROLLBAR_WIDTH;

    // Canvas dimensions: visible area + scrollbar space
    // Add SCROLLBAR_WIDTH to width to prevent scrollbar from overlapping content
    const logicalWidth = sequenceWidth + SCROLLBAR_WIDTH;
    const logicalHeight = Math.min(fullContentHeight, maxVisibleHeight);

    // Set canvas internal dimensions to achieve 200 DPI (pixels per inch)
    // Standard web DPI is 96, so 200 DPI = 200/96 ≈ 2.083x multiplier
    const targetDPI = 200;
    const standardDPI = 96;
    const dpiMultiplier = targetDPI / standardDPI;

    // Canvas logical size is fixed to visible area (not full content)
    canvas.width = logicalWidth * dpiMultiplier;
    canvas.height = logicalHeight * dpiMultiplier;

    // Set display size (CSS pixels) - canvas is fixed visible size
    canvas.style.width = '100%';
    canvas.style.height = logicalHeight + 'px';

    // Remove native scrolling - we'll use custom scrollbar
    sequenceViewEl.style.overflowY = 'visible';
    sequenceViewEl.style.maxHeight = 'none';

    const ctx = canvas.getContext('2d');

    // Scale context by DPI multiplier to account for high-resolution canvas
    ctx.scale(dpiMultiplier, dpiMultiplier);

    sequenceViewEl.appendChild(canvas);
    // ...and from here on, follow the box. Installed once; #sequenceView itself
    // survives a rebuild (only its innerHTML is cleared), so the observer does.
    watchSequenceWidth(sequenceViewEl);

    // Store structure
    // NO chainBoundaries OR sortedPositionEntries HERE. They describe one
    // section, and there can be several; everything that used them asks
    // the layout instead, which carries the object with every cell.
    sequenceCanvasData = {
        canvas,
        ctx,
        allResidueData,
        layout,
        mode: sequenceViewMode
    };
    noteLetterChanges(allResidueData, sections);

    // Setup canvas event handlers
    setupCanvasSequenceEvents();

    // Initial render
    renderSequenceCanvas();
}

// Canvas-based sequence event handlers
// Moved to src/panels/seq_interact.js: setupCanvasSequenceEvents

// Update colors in sequence view when color mode changes
// Colors are now computed dynamically in renderSequenceCanvas(), so we just need to trigger a re-render
function updateSequenceViewColors() {
    if (!sequenceCanvasData) return;

    // Invalidate hash to force redraw with new colors (computed dynamically)
    lastSequenceUpdateHash = null;
    scheduleRender();
}

function updateSequenceViewSelectionState() {
    if (!sequenceCanvasData) return;

    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer) return;

    // 🔴 HOW MANY ARE VISIBLE, NOT WHICH ONES. This built a Set of the visible
    // positions - and in the default case, where nothing is selected and the
    // mask is null, that means adding every index of the structure, 3,348 of
    // them on a big one - and then used it for its SIZE and nothing else. The
    // set was dead by the next line: the hash below is the only reader, and the
    // rest of the function schedules a redraw.
    //
    // It is called from the render path, so a trajectory paid for it on every
    // frame. The sizes are all available without materialising anything.
    const previewSelectionSet = getLocalPreview();
    let visibleCount = 0;
    if (previewSelectionSet && previewSelectionSet.size > 0) {
        visibleCount = previewSelectionSet.size;
    } else if (renderer.visibilityModel && renderer.visibilityModel.positions
        && renderer.visibilityModel.positions.size > 0) {
        visibleCount = renderer.visibilityModel.positions.size;
    } else if (renderer.visiblePositions === null) {
        // null mask means all positions are visible (default mode)
        visibleCount = renderer.coords ? renderer.coords.length : 0;
    } else if (renderer.visiblePositions && renderer.visiblePositions.size > 0) {
        visibleCount = renderer.visiblePositions.size;
    }

    // Create hash to detect if selection actually changed
    // Include previewSelectionSet in hash to ensure live feedback during drag
    const previewHash = previewSelectionSet ? previewSelectionSet.size : 0;
    const currentHash = visibleCount + previewHash + (renderer?.visiblePositions === null ? 'all' : 'some');
    if (currentHash === lastSequenceUpdateHash && !previewSelectionSet) {
        return; // No change, skip update (unless we have preview selection for live feedback)
    }
    lastSequenceUpdateHash = currentHash;

    // Trigger canvas redraw
    scheduleRender();
}

// ============================================================================
// HOVER
// ============================================================================

// Hand the renderer what is hovered; it paints it with the frame.
function pushHover() {
    const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
    if (!renderer || !renderer.setHover) return;
    const i = hoveredResidueInfo;
    // "A GLY 39" - chain, residue, number. Three words in the order you
    // would say them, rather than three labelled lines.
    //
    // ...WITH THE OBJECT IN FRONT when more than one is on screen: chain A
    // residue 39 exists in both, and the readout was the same words for
    // two different molecules.
    const many = (renderer.drawnObjects ? renderer.drawnObjects().length : 1) > 1;
    const where = (many && i && i.object) ? i.object + ' ' : '';
    renderer.setHover(hoverAtoms,
        i ? { text: `${where}${i.chain} ${i.resName} ${i.resSeq}` } : null);
}

function setHoverAtoms(atoms) {
    hoverAtoms = (atoms && atoms.size) ? atoms : null;
}

/**
 * FORGET EVERY SET OF POSITION INDICES THIS MODULE IS HOLDING.
 *
 * An index only means a residue against the structure it was taken from, and
 * these outlive one: the hover (here and on the renderer) and the drag preview
 * (keyed by object NAME, so it survives the object that made it - right for a
 * switch, wrong after a Cut, which renumbers what is left).
 *
 * 🔴 THE ONLY THING THAT EVER TOOK THE HOVER BACK WAS A MOUSEMOVE OR A
 * MOUSELEAVE ON THE STRIP'S CANVAS, and a rebuild destroys that canvas
 * (`innerHTML = ''`), so the mouseleave can never arrive. The last hover stayed
 * lit over residues that had come to mean something else: copy a selection,
 * move the pointer up to a chain label, and part of the old one is still
 * marked - reported as an echo of past positions.
 *
 * Called from the REBUILD rather than only from clear(), because Cut rebuilds
 * without clearing (app/main.js) - and at SCHEDULE time for the deferred one,
 * which is two frames later and is the path a switch takes.
 */
function forgetPositionState() {
    setHoverAtoms(null);
    hoveredResidueInfo = null;
    pushHover();                 // ...or this module forgets and the picture does not
    previewByObject.clear();
    endPreviewOnRenderer();
}

function _hookSeqRendererDispose(renderer) {
    if (!renderer || renderer._disposed || typeof renderer._onDispose !== 'function') return;
    if (boundSeqRenderers) {
        if (boundSeqRenderers.has(renderer)) return;
        boundSeqRenderers.add(renderer);
    } else if (renderer._seqDisposeHooked) {
        return;
    } else {
        renderer._seqDisposeHooked = true;
    }
    renderer._onDispose(() => {
        const cur = callbacks.getRenderer ? callbacks.getRenderer() : null;
        if (!cur || cur === renderer) {
            if (window.SEQ && typeof window.SEQ.clear === 'function') window.SEQ.clear();
        }
    });
}

// ============================================================================
// PUBLIC API
// ============================================================================

const {
    drawChainLabelOnCanvas, drawResidueCharOnCanvas, drawLigandTokenOnCanvas, drawScrollbars, renderSequenceCanvas
} = _py2dmolSeqRender({
    ALL_POSITIONS,
    FLASH_MS,
    SCROLLBAR_PADDING,
    SCROLLBAR_THUMB_COLOR,
    SCROLLBAR_THUMB_COLOR_NO_SCROLL,
    SCROLLBAR_TRACK_COLOR,
    SCROLLBAR_WIDTH,
    cellsOfChain,
    chainPositionSet,
    drawFlash,
    flashLevel,
    flashStarted,
    getLocalPreview,
    scheduleRender,
    get callbacks() { return callbacks; },
    get scrollTop() { return scrollTop; }, set scrollTop(v) { scrollTop = v; },
    get sequenceCanvasData() { return sequenceCanvasData; },
});
const {
    setupCanvasSequenceEvents
} = _py2dmolSeqInteract({
    SCROLLBAR_WIDTH,
    cellsOfChain,
    getCanvasPositionFromMouse,
    getChainLabelAtCanvasPosition,
    getLocalPreview,
    getResidueAtCanvasPosition,
    getSelectableItemAtPosition,
    pushHover,
    scheduleRender,
    setHoverAtoms,
    setLocalPreview,
    get activeSequenceDragCleanup() { return activeSequenceDragCleanup; }, set activeSequenceDragCleanup(v) { activeSequenceDragCleanup = v; },
    get callbacks() { return callbacks; },
    get hoveredResidueInfo() { return hoveredResidueInfo; }, set hoveredResidueInfo(v) { hoveredResidueInfo = v; },
    get lastSequenceUpdateHash() { return lastSequenceUpdateHash; }, set lastSequenceUpdateHash(v) { lastSequenceUpdateHash = v; },
    get scrollTop() { return scrollTop; }, set scrollTop(v) { scrollTop = v; },
    get sequenceCanvasData() { return sequenceCanvasData; },
    get sequenceViewMode() { return sequenceViewMode; },
});

window.SEQ = {
    // Initialize callbacks
    setCallbacks: function (cb) {
        callbacks = Object.assign({}, callbacks, cb);
        if (cb && 'listsChain' in cb) listsChainGen += 1;
        const renderer = callbacks.getRenderer ? callbacks.getRenderer() : null;
        if (renderer) _hookSeqRendererDispose(renderer);
    },

    // WHAT THE STRIP LAID OUT, for tests: the sections, the chain rows and
    // the cells, each carrying the object it belongs to. Read-only, and the
    // only way from outside to ask what the strip is actually showing.
    layout: () => (sequenceCanvasData
        ? Object.assign({ scrollTop }, sequenceCanvasData.layout) : null),

    // Main functions
    buildView: buildSequenceView,
    buildViewDeferred: buildSequenceViewDeferred,
    updateColors: updateSequenceViewColors,
    updateSelection: updateSequenceViewSelectionState,

    // HOVERING THE 3D VIEW USES THE SAME READOUT as hovering the sequence -
    // one box, wherever the pointer is, rather than two that could drift
    // apart. The renderer calls this; this module owns the text, the
    // renderer draws it. Pass null to clear.
    setHoveredResidue: function (info) {
        hoveredResidueInfo = info || null;
        pushHover();
    },

    // WHICH POSITIONS ARE MARKED. The marks and the readout are set
    // separately - the strip sets marks while the 3D canvas sets the
    // readout - so each is its own call and neither clears the other.
    setHoverAtoms: function (atoms) {
        setHoverAtoms(atoms);
        pushHover();
    },

    // State management
    setMode: function (mode) {
        sequenceViewMode = mode;
    },

    getMode: function () {
        return sequenceViewMode;
    },

    // Clear state
    clear: function () {
        if (activeSequenceDragCleanup) {
            try { activeSequenceDragCleanup(); } catch (_) {}
            activeSequenceDragCleanup = null;
        }
        if (deferredBuild) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(deferredBuild);
            deferredBuild = 0;
        }
        if (sequenceRenderRaf) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(sequenceRenderRaf);
            sequenceRenderRaf = 0;
        }
        renderScheduled = false;
        if (sequenceWidthObserver) {
            try { sequenceWidthObserver.disconnect(); } catch (_) {}
            sequenceWidthObserver = null;
        }
        sequenceObservedWidth = 0;
        lastSequenceShownKey = '';
        if (typeof document !== 'undefined') {
            const el = document.getElementById('sequenceView');
            if (el) el.innerHTML = '';
        }
        sequenceCanvasData = null;
        resetLetterFlashState();
        lastSequenceFrameIndex = -1;
        lastSequenceUpdateHash = null;
        // 🔴 ...AND EVERY SET OF POSITION INDICES THIS MODULE IS HOLDING.
        //
        // clear() runs on viewer disposal/reset when the structure under the
        // strip is gone (object switches go through buildView, which tracks
        // objectsData references in lastObjectRefs to suppress flashes across
        // replaced structures and empty strips). An index only
        // means a residue against the structure it was taken from. The hover
        // and the drag preview are sets of them, and neither was dropped:
        //
        //   * `hoverAtoms` lives here and `renderer.highlightedAtoms` lives
        //     there, and the ONLY thing that ever took them back was a
        //     mousemove or a mouseleave on the strip's canvas. A rebuild
        //     DESTROYS that canvas (`innerHTML = ''`), so the mouseleave can
        //     never arrive: the last hover stayed lit over residues that now
        //     mean something else. Copy a selection, move the pointer up to a
        //     chain label, and part of the old selection is still marked -
        //     reported as an echo of past positions.
        //   * `previewByObject` is keyed by object NAME, so a preview survives
        //     the object that made it. That is right for a switch, where the
        //     object is unchanged, and wrong after a CUT, which removes
        //     residues from the source and renumbers what is left.
        //
        // ...through the one helper, which the rebuild calls too.
        forgetPositionState();
    },

    // Clear preview for current object
    clearPreview: function () {
        setLocalPreview(null);
        lastSequenceUpdateHash = null;
        scheduleRender();
    }
};

})();
