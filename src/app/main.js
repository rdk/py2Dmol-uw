// ============================================================================
// src/app/main.js
// ---------------
// AI Context: STANDALONE WEB APP LOGIC
// - Entry point for the standalone website version (index.html).
// - Handles file uploads (PDB, CIF, JSON) and URL fetching.
// - Manages global UI state (sidebar, modals, settings).
// - Parses raw file data before sending it to `core/mol.js`.
// - NOT used in the Python/Jupyter environment.
// ============================================================================
// APP.JS - Application logic, UI handlers, and initialization
// ============================================================================

// ============================================================================
// GLOBAL STATE
// ============================================================================

let viewerApi = null;
let pendingObjects = [];
let scatterViewer = null;

// THE SELECTION PANEL'S TWO COUPLINGS TO THIS PAGE, and the only two it has.
// parts/selectpanel.js was the web app's own file and closed over exactly
// these two names; it
// is shared now, so the website hands them over rather than being the file's
// only possible home. The renderer is a GETTER because `viewerApi` is replaced
// when a viewer is rebuilt.
if (typeof py2dmolSelectionHost === 'function') {
    py2dmolSelectionHost({
        renderer: () => viewerApi?.renderer,
        setStatus: (m, err) => setStatus(m, err),
        afterChange: () => applySelectionToMSA(),
    });
}

/**
 * What the status line says when there is nothing loaded.
 *
 * A PAGE EMBEDDING THIS APP LOADS THINGS ITS OWN WAY. "Upload a file or fetch
 * an ID" names two controls this page happens to have; a page that swaps them
 * for something else - folding a sequence, say - would be telling the reader to
 * press a button that is not there. Read at call time rather than captured,
 * because the message is set again on every clear.
 */
function readyStatus() {
    return window.py2dmolReadyMessage || "Ready. Upload a file or fetch an ID.";
}

// Helper function to check if PAE data is valid
function isValidPAE(pae) {
    return pae && ((Array.isArray(pae) && pae.length > 0) || (pae.buffer && pae.length > 0));
}

// Helper function to check if object data has PAE (checks frames directly)
function checkObjectHasPAE(objData) {
    if (!objData || !objData.frames || objData.frames.length === 0) return false;
    return objData.frames.some(frame => isValidPAE(frame.pae));
}


// Rotation animation state

// Constants
const FIXED_WIDTH = 600;
const FIXED_HEIGHT = 600;
const PAE_PLOT_SIZE = 300;
const DEFAULT_MSA_COVERAGE = 0.75;
const DEFAULT_MSA_IDENTITY = 0.15;

// ============================================================================
// INITIALIZATION
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('viewer-container')) {
        initializeApp();
    }
});

function initializeApp() {
    // Initialize viewer config
    initializeViewerConfig();

    // Setup canvas dimensions
    setupCanvasDimensions();

    // Initialize the renderer
    try {
        const viewerContainer = document.getElementById('viewer-container');
        initializePy2DmolViewer(viewerContainer);
    } catch (e) {
        console.error("Failed to initialize viewer:", e);
        setStatus("Error: Failed to initialize viewer. See console.", true);
        return;
    }


    // Get viewer API reference
    viewerApi = window.py2dmol_viewers[window.viewerConfig.viewer_id];

    // OPEN ON RICHARDSON. config.rendering.style only picks the draw path; the
    // values that make a preset look like itself - thickness, tint, highlight,
    // outline width, pencil, smooth - live in LOOK_DEFAULTS and are applied by
    // setPreset. The constructor does not call it (the Python path sends those
    // values itself), and the deferred py2dmol_cartoon_loaded route does not
    // help here: the plugin is already loaded by DOMContentLoaded, so that
    // event has long since fired. Without this line the page draws a cartoon
    // wearing tube's sliders.
    if (viewerApi?.renderer?.setPreset) viewerApi.renderer.setPreset('richardson');

    // USE GPU: the rendering backend, for both styles. Hidden entirely where
    // WebGL2 is absent - a control that cannot do anything is worse than none -
    // and the renderer falls back to the 2D path by itself for anything the GPU
    // declines, so this is only ever a request.
    (() => {
        const cb = document.getElementById('useGpuCheckbox');
        if (!cb) return;
        const G = window.py2dmolCartoonGPU;
        if (!G || !G.available()) {
            const row = document.getElementById('useGpuRow');
            if (row && row.remove) row.remove();
            return;
        }
        const apply = () => {
            const r = viewerApi && viewerApi.renderer;
            if (!r) return;
            r.useGPU = cb.checked;
            // the mesh was built from state that may have moved on while this
            // was off, so ask for a fresh one rather than trusting it
            G.invalidate();
            r.render('useGpuCheckbox');
        };
        cb.addEventListener('change', apply);
        apply();
    })();

    // Setup MSA viewer callbacks (after viewerApi is initialized)
    if (window.MSA) {
        window.MSA.setCallbacks({
            getRenderer: () => viewerApi?.renderer || null,
            getObjectSelect: () => document.getElementById('objectSelect'),
            applySelection: applySelection,
            onMSAFilterChange: (filteredMSAData, chainId) => {
                // Recompute properties when MSA filters change
                if (!viewerApi?.renderer || !chainId || !filteredMSAData) return;

                const objectName = viewerApi.renderer.currentObjectName;
                if (!objectName) return;

                const obj = viewerApi.renderer.objectsData[objectName];
                if (!obj || !obj.msa) return;

                // Clear properties to force recomputation with filtered data
                filteredMSAData.frequencies = null;
                filteredMSAData.entropy = null;
                filteredMSAData.logOdds = null;

                // Recompute properties (frequencies and entropy) from filtered MSA
                MSA.computeMSAProperties(filteredMSAData);

                // Apply filters to all MSAs (will reuse computed entropy for active chain)
                const { coverageCutoff, identityCutoff } = getCurrentMSAFilters();
                applyFiltersToAllMSAs(objectName, {
                    coverageCutoff,
                    identityCutoff,
                    activeChainId: chainId,
                    activeFilteredMSAData: filteredMSAData
                });

                // Refresh entropy colors for all chains
                refreshEntropyColors();
            }
        });
    }

    // Setup all event listeners
    setupEventListeners();

    // Initialize drag and drop
    initDragAndDrop();

    // Set initial state
    const heatmapCanvas = document.getElementById('heatmapCanvas');
    if (heatmapCanvas) {
        heatmapCanvas.style.display = 'none';
    }
    setStatus(readyStatus());
}

function refreshEntropyColors() {
    if (!viewerApi?.renderer) {
        return;
    }

    const renderer = viewerApi.renderer;

    // Always map entropy to structure when MSA data is available
    // This ensures the entropy dropdown option becomes visible
    if (renderer.currentObjectName && renderer.objectsData[renderer.currentObjectName] && window.MSA) {
        // ...for everything DRAWN, not one object: one object's alignment laid
        // over a merged array colours the second structure by the first one's
        // conservation. See entropyForDrawn.
        renderer.entropy = renderer.entropyForDrawn
            ? renderer.entropyForDrawn()
            : window.MSA.mapEntropyToStructure(renderer.objectsData[renderer.currentObjectName], renderer.currentFrame >= 0 ? renderer.currentFrame : 0);
        if (renderer._updateEntropyOptionVisibility) renderer._updateEntropyOptionVisibility();
    }

    // Only re-render and update colors if entropy mode is active
    if (renderer.colorMode === 'entropy') {
        renderer.colors = null;
        renderer.colorsNeedUpdate = true;
        renderer.render('main.js: refreshEntropyColors');
        document.dispatchEvent(new CustomEvent('py2dmol-color-change'));

        if (typeof updateColors === 'function') {
            window.SEQ?.updateColors();
        }
    }
}

function getCurrentMSAFilters() {
    const coverage = typeof window.MSA?.getCoverageCutoff === 'function'
        ? window.MSA.getCoverageCutoff()
        : DEFAULT_MSA_COVERAGE;
    const identity = typeof window.MSA?.getIdentityCutoff === 'function'
        ? window.MSA.getIdentityCutoff()
        : DEFAULT_MSA_IDENTITY;
    return {
        coverageCutoff: Number.isFinite(coverage) ? coverage : DEFAULT_MSA_COVERAGE,
        identityCutoff: Number.isFinite(identity) ? identity : DEFAULT_MSA_IDENTITY
    };
}

/**
 * Apply filters to all MSAs in an object and update their entropy
 * Uses MSA.applyFiltersToMSA to avoid code duplication
 * @param {string} objectName - Name of the object
 * @param {Object} options - Configuration options
 */
function applyFiltersToAllMSAs(objectName, options = {}) {
    if (!viewerApi?.renderer || !objectName || !window.MSA?.applyFiltersToMSA) return;
    const obj = viewerApi.renderer.objectsData[objectName];
    if (!obj || !obj.msa || !obj.msa.msasBySequence) return;

    const {
        coverageCutoff = DEFAULT_MSA_COVERAGE,
        identityCutoff = DEFAULT_MSA_IDENTITY,
        activeChainId = null,
        activeFilteredMSAData = null
    } = options;

    const activeQuerySeq = activeChainId && obj.msa.chainToSequence
        ? obj.msa.chainToSequence[activeChainId]
        : null;
    const activeEntropy = activeFilteredMSAData?.entropy;
    const activeFreqs = activeFilteredMSAData?.frequencies;

    // Short-circuit if only one unique MSA and we already have its entropy
    const uniqueMSAs = Object.keys(obj.msa.msasBySequence);
    if (uniqueMSAs.length === 1 && activeQuerySeq && activeEntropy) {
        const msaEntry = obj.msa.msasBySequence[uniqueMSAs[0]];
        if (msaEntry?.msaData) {
            msaEntry.msaData.entropy = activeEntropy;
            // the frequencies THOSE came from, or the object carries the
            // filtered entropy beside the unfiltered counts - see the note
            // further down, where the same pairing is kept
            if (activeFreqs) msaEntry.msaData.frequencies = activeFreqs;
        }
        return;
    }

    for (const [querySeq, msaEntry] of Object.entries(obj.msa.msasBySequence)) {
        const sourceData = msaEntry.msaData;
        if (!sourceData) continue;

        // Reuse entropy from active chain if it matches
        if (activeQuerySeq && querySeq === activeQuerySeq && activeEntropy) {
            sourceData.entropy = activeEntropy;
            continue;
        }

        // Apply filters using MSA's method (avoids code duplication)
        const filteredMSA = window.MSA.applyFiltersToMSA(sourceData, coverageCutoff, identityCutoff);
        if (!filteredMSA) continue;

        // Compute entropy from filtered sequences
        MSA.computeMSAProperties(filteredMSA);

        if (filteredMSA.entropy) {
            sourceData.entropy = filteredMSA.entropy;
        } else {
            delete sourceData.entropy;
        }
        // ...AND THE FREQUENCIES THEY CAME FROM. The entropy here is over the
        // FILTERED alignment, while sourceData.frequencies were computed over
        // every sequence in the file when the MSA was merged - two numbers on
        // one object describing two different alignments. The logo and the PSSM
        // read the frequencies (setMSA copies them into the displayed MSA), so
        // the picture disagreed with the colours the structure was wearing:
        // measured on AF-P0A8I3, column 173 read E = 0.9438 over 12,021
        // sequences while the entropy beside it was over the 10,613 that passed
        // the filters, where E is 0.9754.
        if (filteredMSA.frequencies) {
            sourceData.frequencies = filteredMSA.frequencies;
        } else {
            delete sourceData.frequencies;
        }
    }
}

function initializeViewerConfig() {
    // Get DOM elements for config sync
    const biounitEl = document.getElementById('biounitCheckbox');
    const loadLigandsEl = document.getElementById('loadLigandsCheckbox');
    const cyclicEl = document.getElementById('cyclicCheckbox');

    // Initialize global viewer config (nested structure matching Python)
    window.viewerConfig = {
        // THE PANEL AND THE CLICK, one key. This page has always had both -
        // main.js used to assign renderer.selectionEnabled = true by hand
        // beside the tools it wired, because the markup was here and nowhere
        // else. parts/panel.js builds the panel now and parts/ui.js mounts it
        // on this flag, so the page asks rather than reaching in.
        selection: { enabled: true },
        // 🔴 AND THE CONFIDENCE TRACE IS NOT ONE OF THEM, DELIBERATELY. The
        // panel is in this bundle and the box is in index.html, but nothing
        // here turns it on: `src/io/parse.js` reads a B-FACTOR column into
        // `plddts` for every file there is, so switching it on for the website
        // would offer a plot titled pLDDT over a 1987 crystal structure, and
        // grow a tab row on a page that had one view a moment ago.
        //
        // A host that knows its structures ARE predictions asks for it in one
        // line - `window.Plddt.initialize(renderer)` - which is how LocalFold
        // has it. `py2Dmol.view(plddt=True)` and `{plddt: {enabled: true}}` are
        // the same switch for the notebook and the embed, where the caller is
        // the one who loaded the data and knows what it is.
        display: {
            size: [FIXED_WIDTH, FIXED_HEIGHT],
            rotate: false,
            autoplay: false,
            controls: true,
            box: true
        },
        rendering: {
            shadow: true,
            outline: "full",  // "none", "partial", or "full"
            width: 3.0,
            // The web app opens on the Richardson cartoon. The concrete slider
            // values do not come from here - they come from LOOK_DEFAULTS, via
            // the setPreset call in initializeApp - so this names the look and
            // the table supplies it. Python still opens on tube.
            style: "cartoon",
            preset: "richardson",
            ortho: 0.5,  // Normalized 0-1 range (1.0 = full orthographic)
            // OFF here, though the renderer's own default (and Python's) is on.
            // The test is a distance one - a chain's first and last residue
            // within the chain-break cutoff - so a linear chain whose termini
            // happen to fold together passes it, and gets a bond drawn where
            // there is none plus a rainbow ramp wrapped right round, which
            // paints its N and C ends the same colour. Python is scripted by
            // someone who knows what they loaded; the web app takes whatever is
            // dropped on it, so here it is asked for.
            cyclic: false
        },
        color: {
            mode: "auto",
            colorblind: false
        },
        heatmap: {
            enabled: true,
            size: PAE_PLOT_SIZE
        },
        scatter: {
            enabled: false,
            size: 340,
            xlabel: null,
            ylabel: null,
            xlim: null,
            ylim: null
        },
        overlay: {
            enabled: false
        },
        // Web app specific settings (not part of Python config)
        ui: {
            biounit: true,
            // ON BY DEFAULT, like the biological unit beside it. A ligand is
            // usually the reason the structure is being looked at, and leaving
            // it out silently reads as the file not having one.
            loadLigands: true,
            filterAdditives: true
        },
        viewer_id: "standalone-viewer-1"
    };

    // Store config in py2dmol_configs for core/mol.js to access
    if (!window.py2dmol_configs) {
        window.py2dmol_configs = Object.create(null);
    }
    window.py2dmol_configs[window.viewerConfig.viewer_id] = window.viewerConfig;

    // Helper to sync config changes to py2dmol_configs
    window.syncViewerConfig = function () {
        if (window.viewerConfig && window.viewerConfig.viewer_id) {
            window.py2dmol_configs[window.viewerConfig.viewer_id] = window.viewerConfig;
        }
    };

    // Sync UI with config
    if (biounitEl) {
        biounitEl.checked = window.viewerConfig.ui.biounit;
    }
    // THE OPTIONS FOLD AWAY. They are defaults, and a default that is right
    // does not need to be on screen - but it does need to be one click away,
    // so the button says whether it is open both in its caret and in
    // aria-expanded.
    const optBtn = document.getElementById('fetchOptionsButton');
    const optPanel = document.getElementById('fetchOptions');
    if (optBtn && optPanel) {
        optBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const open = optPanel.hidden;
            optPanel.hidden = !open;
            optBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
    }
    const filterAddEl = document.getElementById('filterAdditivesCheckbox');
    if (filterAddEl) {
        filterAddEl.checked = window.viewerConfig.ui.filterAdditives !== false;
        filterAddEl.addEventListener('change', () => {
            window.viewerConfig.ui.filterAdditives = filterAddEl.checked;
        });
    }
    if (loadLigandsEl) {
        loadLigandsEl.checked = window.viewerConfig.ui.loadLigands;
    } // Wire change listeners
    if (biounitEl) {
        biounitEl.addEventListener('change', () => {
            window.viewerConfig.ui.biounit = biounitEl.checked;
        });
    }

    if (loadLigandsEl) {
        loadLigandsEl.addEventListener('change', () => {
            window.viewerConfig.ui.loadLigands = loadLigandsEl.checked;
        });
    }

    // DETECT CYCLIC is not a load option, though it sits among them: nothing is
    // re-fetched and nothing is re-parsed, so it applies to what is ALREADY on
    // screen rather than only to the next structure. Its neighbours here are
    // load-time by necessity - you cannot add a biounit you did not download -
    // and this one has no such excuse, so flipping it shows the answer.
    //
    // The ring is closed in setCoords, not in render, so a repaint alone would
    // change nothing at all: the frame has to be reloaded. Same trap the
    // side-chain and contact toggles hit.
    if (cyclicEl) {
        cyclicEl.checked = !!window.viewerConfig.rendering.cyclic;
        cyclicEl.addEventListener('change', () => {
            // The renderer normalises window.viewerConfig in place and keeps
            // THAT object as its own this.config, so writing here reaches it.
            if (!window.viewerConfig.rendering) window.viewerConfig.rendering = {};
            window.viewerConfig.rendering.cyclic = cyclicEl.checked;
            if (window.syncViewerConfig) window.syncViewerConfig();
            const renderer = viewerApi?.renderer;
            if (!renderer || !renderer.currentObjectName) return;
            if (renderer._invalidateSegmentCache) renderer._invalidateSegmentCache();
            renderer.cachedSegmentIndices = null;
            // ...of whatever is DRAWN, which may be several objects
            if (renderer.reloadDrawn) renderer.reloadDrawn(true);
            renderer.render('detect cyclic');
        });
    }
}

function setupCanvasDimensions() {
    const canvasContainer = document.getElementById('canvasContainer');
    const canvas = document.getElementById('canvas');
    const viewerColumn = document.getElementById('viewerColumn');

    // 🔴 THE SECOND WRITER OF THE SAME INLINE WIDTH, and guarding only the
    // first one bought nothing. src/parts/viewport.js writes the canvas box
    // too and honours `data-autosize="css"` on the container; this is the
    // website's own copy of the same three lines, so it has to be told
    // separately or the flag is half-wired - measured at a 390px viewport as
    // a page that stacked its columns correctly and still overflowed by 234px,
    // with the container reading `width: 600px` inline and data-autosize set.
    //
    // AN INLINE WIDTH IS ONE NO STYLESHEET CAN OVERRIDE. That is the whole
    // reason the flag exists; see the banner in src/parts/viewport.js.
    if (canvasContainer && canvasContainer.dataset.autosize === 'css') return;

    canvasContainer.style.width = `${FIXED_WIDTH}px`;
    canvasContainer.style.height = `${FIXED_HEIGHT}px`;
    canvas.width = FIXED_WIDTH;
    canvas.height = FIXED_HEIGHT;
    viewerColumn.style.minWidth = `${FIXED_WIDTH}px`;
}

/**
 * Handle example button click - generic function that works for any example button
 * @param {string} value - The ID/value to set in the input field
 */
function handleExampleButtonClick(value) {
    // Detect which page we're on
    const fetchIdInput = document.getElementById('fetch-id');
    const fetchUniprotInput = document.getElementById('fetch-uniprot-id');
    const isMSAPage = fetchUniprotInput !== null;

    // Determine which input field and handler to use
    const inputField = isMSAPage ? fetchUniprotInput : fetchIdInput;
    const handler = handleFetch;

    if (inputField && value) {
        inputField.value = value;
        handler();
    }
}

/**
 * Setup example buttons
 * Buttons should have data-example-value attribute with the ID to fetch
 */
function setupExampleButtons() {
    // Find all buttons with data-example-value attribute
    const exampleButtons = document.querySelectorAll('[data-example-value]');

    exampleButtons.forEach(button => {
        const value = button.getAttribute('data-example-value');
        if (value) {
            button.addEventListener('click', () => {
                handleExampleButtonClick(value);
            });
        }
    });
}

function getMSACanvasContainers() {
    return Array.from(document.querySelectorAll('.msa-canvas'));
}

function showMSACanvasContainers() {
    getMSACanvasContainers().forEach(container => {
        container.style.display = 'block';
        container.style.visibility = 'visible';
    });
}

function removeMSACanvasContainers() {
    const containers = getMSACanvasContainers();
    containers.forEach(container => {
        // Remove resize observers if they exist
        if (container.resizeObserver) {
            container.resizeObserver.disconnect();
        }
        // Remove from DOM
        if (container.parentElement) {
            container.parentElement.removeChild(container);
        }
    });
}

function clearMSAState() {
    // Remove containers from DOM to prevent accumulation
    removeMSACanvasContainers();
    // Clear MSA viewer internal state (this will also clear canvas data references)
    if (window.MSA?.clear) {
        try {
            window.MSA.clear();
        } catch (err) {
            console.warn('MSA Viewer clear failed:', err);
        }
    }
    const sequenceCountEl = document.getElementById('msaSequenceCount');
    if (sequenceCountEl) {
        sequenceCountEl.textContent = '-';
    }
}

function setupEventListeners() {
    // Fetch button
    document.getElementById('fetch-btn').addEventListener('click', handleFetch);

    // Upload button
    const uploadButton = document.getElementById('upload-button');
    const fileUploadInput = document.getElementById('file-upload');
    uploadButton.addEventListener('click', () => fileUploadInput.click());
    fileUploadInput.addEventListener('change', handleFileUpload);

    // Example buttons (unified)
    setupExampleButtons();

    // Save state button (main save button at top-right)
    const saveStateButton = document.getElementById('saveStateButton');
    if (saveStateButton) {
        saveStateButton.addEventListener('click', saveViewerState);
    }

    // Save button (camera). Handled by core/mol.js via setUIControls: it
    // opens the Save panel, which is now the ONE way to make a still or a
    // video. The separate record button it used to sit beside is gone.

    // ...the panel's own three actions, its rows and its listeners are
    // wired by parts/selectpanel.js's wireSelectionPanel, called from
    // parts/ui.js so the notebook and the embed get them too.

    // Navigation buttons
    const orientToggle = document.getElementById('orientToggle');
    const prevObjectButton = document.getElementById('prevObjectButton');
    const nextObjectButton = document.getElementById('nextObjectButton');

    // CLIP. The renderer owns the planes and what they do; this is the panel
    // that sets them. Closing the panel is what commits, so Clip reads as a
    // mode rather than as an action - which is what it is.
    setupClipPanel();

    if (orientToggle) {
        // Handle click on the label/span (not the hidden checkbox)
        const orientSpan = orientToggle.querySelector('span');
        if (orientSpan) {
            orientSpan.addEventListener('click', (e) => {
                e.preventDefault();
                applyBestViewRotation();
            });
        }
    }
    // Hand-drawn build-up, beside Colorblind and Dark. Unchecking it (or
    // touching the structure) skips to the finished picture, so it is never
    // something you have to wait out.
    const drawCheckbox = document.getElementById('drawCheckbox');
    if (drawCheckbox) {
        drawCheckbox.addEventListener('change', () => {
            const renderer = viewerApi?.renderer;
            if (!renderer) return;
            renderer.drawCheckbox = drawCheckbox;
            renderer.setDrawMode(drawCheckbox.checked);
        });
    }
    if (prevObjectButton) prevObjectButton.addEventListener('click', gotoPreviousObject);
    if (nextObjectButton) nextObjectButton.addEventListener('click', gotoNextObject);

    // Object and color select
    const objectSelect = document.getElementById('objectSelect');
    // Note: colorSelect event listener is handled in core/mol.js initializePy2DmolViewer()
    // We don't need a duplicate listener here

    if (objectSelect) {
        objectSelect.addEventListener('change', showPickedObject);
        objectSelect.addEventListener('change', handleObjectChange);
    }
    attachObjectList();

    // Attach sequence controls
    const sequenceView = document.getElementById('sequenceView');
    const sequenceActions = document.querySelector('.sequence-actions');

    // Sequence panel is always visible now
    if (sequenceView) {
        sequenceView.classList.remove('hidden');
        const container = document.getElementById('sequence-viewer-container');
        if (container) {
            container.classList.remove('collapsed');
        }
        if (sequenceActions) {
            sequenceActions.style.display = 'flex';
        }
    }
    // Sequence view mode dropdown
    const sequenceModeSelect = document.getElementById('sequenceModeSelect');

    // Helper function to sync dropdown with current mode
    function updateSequenceModeDropdown() {
        if (sequenceModeSelect && window.SEQ) {
            const currentMode = window.SEQ.getMode ? window.SEQ.getMode() : true;
            sequenceModeSelect.value = currentMode ? 'sequence' : 'chain';
        }
    }

    if (sequenceModeSelect && window.SEQ) {
        // Set initial value
        const initialMode = window.SEQ.getMode ? window.SEQ.getMode() : true;
        sequenceModeSelect.value = initialMode ? 'sequence' : 'chain';

        // Handle mode change
        sequenceModeSelect.addEventListener('change', (e) => {
            const mode = e.target.value;
            const sequenceMode = mode === 'sequence';
            if (window.SEQ) {
                window.SEQ.setMode(sequenceMode);
            }
            // Always try to rebuild - window.SEQ?.buildView() will return early if no data is available
            window.SEQ?.buildView();
        });
    }

    // Initialize sequence mode to enabled by default
    if (window.SEQ) {
        window.SEQ.setMode(true);
    }

    // Initialize dropdown state to reflect default sequence mode
    updateSequenceModeDropdown();

    // Expose update function globally for programmatic mode changes
    window.updateSequenceModeDropdown = updateSequenceModeDropdown;

    // Monitor frame changes to update sequence view and scatter plot during animation
    let lastCheckedFrame = -1;
    function checkFrameChange() {
        if (viewerApi?.renderer) {
            const renderer = viewerApi.renderer;
            const currentFrame = renderer.currentFrame;
            if (currentFrame !== lastCheckedFrame && currentFrame >= 0) {
                lastCheckedFrame = currentFrame;

                // Dispatch frame change event for scatter plot and other listeners
                document.dispatchEvent(new CustomEvent('py2dmol-frame-change', {
                    detail: { frameIndex: currentFrame }
                }));

                // Check if sequence view needs updating
                const objectName = renderer.currentObjectName;
                if (objectName && renderer.objectsData[objectName]) {
                    const object = renderer.objectsData[objectName];
                    if (object.frames && object.frames.length > currentFrame) {
                        // Rebuild sequence view if sequence changed - AFTER the
                        // paint when it is a real rebuild, because nothing the
                        // structure canvas draws depends on the strip and this
                        // is a watcher, not a user's gesture. Measured on the
                        // 1M4X capsid: this call landed inside the rAF that
                        // would have painted, and held the first picture back
                        // by the 1.9 s the strip takes to build.
                        //
                        // The deferred form is synchronous whenever the strip
                        // would not rebuild, which is every step of a playback,
                        // so the per-frame colour and selection pass is not
                        // pushed a frame behind the canvas.
                        (window.SEQ?.buildViewDeferred || window.SEQ?.buildView)?.();
                    }
                }
            }
        }
        requestAnimationFrame(checkFrameChange);
    }
    // Start monitoring frame changes
    requestAnimationFrame(checkFrameChange);

    // ---- SELECTION TOOLS -------------------------------------------------
    // Colour / secondary structure / visibility applied to the residues the
    // user has selected in the sequence view. The selection model already
    // exists (renderer.getVisibility); until now its only consumer was
    // visibility, so these hang off the same source of truth.

    //
    // CLICK-SELECTION IS NOT ASSIGNED HERE ANY MORE. It came from
    // `selection: {enabled: true}` in this page's own config, which is also
    // what makes parts/ui.js mount the panel - one key for the gesture and the
    // control it fills, so neither can arrive without the other.
    // A REFUSED STYLE SAYS SO. The cartoon build is refused before it can kill
    // the tab (see _cartoonWouldFit), and the renderer warns to the console and
    // puts the dropdown back - which from the outside is a menu that flicks
    // back to Tube on its own. The hook exists so that whoever has a status
    // line can use it; this is that.
    if (viewerApi?.renderer) {
        viewerApi.renderer.onStyleRefused = (fit) => {
            setStatus(`Cartoon needs about ${Number(fit.needMB).toLocaleString()} MB,`
                + ` ${Number(fit.freeMB).toLocaleString()} MB free - staying in tube`, true);
        };
    }



    // Select all / Unselect / Invert are wired by panels/seq.js now - they are
    // the strip's buttons, and a host that mounts the strip without this app
    // needs them to work too. See wireStripTools there.

    // Update copy selection button state when selection changes
    // Copy's enabled state is handled with the rest of the selection tools
    // (updateSelectionToolsState): it acts on the selection like they do. It
    // used to have its own rule - enabled only when the selection was a PARTIAL
    // subset of the visible set - which was a Show-mode notion and, kept
    // alongside the group's state, would have fought it and left Copy stuck.

    // Clear all objects button
    const clearAllButton = document.getElementById('clearAllButton');
    if (clearAllButton) {
        clearAllButton.addEventListener('click', (e) => {
            e.preventDefault();
            clearAllObjects();
        });
    }


    // Listen for the custom event dispatched by the renderer when color settings change
    // the strip's header names the frame, so it follows the frame
    document.addEventListener('py2dmol-frame-change', updateFrameNameLabel);
    document.addEventListener('py2dmol-color-change', () => {
        // Update colors in sequence view when color mode changes
        window.SEQ?.updateColors();
        window.SEQ?.updateSelection();
        // Update PAE viewer colors when color mode changes
        if (viewerApi?.renderer?.heatmapRenderer) {
            viewerApi.renderer.heatmapRenderer.render();
        }
    });

    // Listen for selection changes (including PAE selections)
    document.addEventListener('py2dmol-visibility-change', (e) => {
        // Sync chain pills with selection model
        syncChainPillsToSelection();
        // Update sequence view
        window.SEQ?.updateSelection();
        // Update MSA selection mapping and view
        applySelectionToMSA();
    });

    // Update navigation button states
    updateObjectNavigationButtons();
}

// ============================================================================
// UI HELPER FUNCTIONS
// ============================================================================

// WHICH STEP THE LOAD IS ON - and nothing more precise than that.
//
// There was a percentage here, weighted per stage and driven by the parser's
// real position in the file. It was honest and it was not worth its keep: the
// weights were guesses for every structure except the one they were measured
// on, and a number that jumps 20% and then sits still tells you less than the
// word "Building positions" does.
//
// The reporting exists at all only because the loader runs in slices - without
// a yield there is no moment between "started" and "finished" at which the
// browser could paint anything, and the line would never change.
//
// Nothing is shown for a load that finishes quickly. A word that flashes up and
// vanishes reads as a glitch, and under this it is most loads.
const STAGE_REVEAL_MS = 250;
let stageShown = 0;
// Set when a load has to change the style out from under the user; see
// dropToTubeIfCartoonWontFit.
let styleFallbackNote = '';
let stageRevealTimer = 0;
let stageLabel = '';

function beginProgress() {
    // ...and take it off the screen with it. The note is sticky so the messages
    // that follow it in ITS load cannot bury it; leaving it up through the next
    // load would have it describing a structure that is no longer there - and a
    // quick load writes nothing over it, so nothing else would clear it.
    if (styleFallbackNote) {
        const el = document.getElementById('status-message');
        if (el && el.textContent.indexOf(styleFallbackNote) >= 0) el.textContent = '';
    }
    styleFallbackNote = '';
    stageLabel = '';
    stageShown = 0;
    if (stageRevealTimer) clearTimeout(stageRevealTimer);
    stageRevealTimer = setTimeout(() => {
        stageRevealTimer = 0;
        stageShown = 1;
        paintStage();
    }, STAGE_REVEAL_MS);
}

function paintStage() {
    if (!stageShown || !stageLabel) return;
    setStatus(`${stageLabel}...`);
}

/** Name the step the load has reached. Repeats are free. */
function setStage(label) {
    if (!label || label === stageLabel) return;
    stageLabel = label;
    paintStage();
}

function endProgress(silent = false) {
    if (stageRevealTimer) { clearTimeout(stageRevealTimer); stageRevealTimer = 0; }
    const wasShowing = stageShown && stageLabel;
    stageShown = 0;
    stageLabel = '';
    // THE LAST STEP MUST NOT BE THE LAST WORD. The final stage - setCoords and
    // the first render - runs with the main thread pinned, so the last thing
    // painted is whatever step had been reached before it started. Not every
    // caller writes its own result line afterwards, and the ones that do write
    // it after this returns, so leaving "Drawing..." on screen would strand a
    // finished load looking stuck. silent is for setStatus, which is about to
    // write the real message itself.
    // ...AND IT SAYS WHAT LOADED. "Loaded." with the style note appended read
    // as a bare "showing tube", which is an answer to a question nobody asked.
    if (wasShowing && !silent) setStatus(loadSummary());
}


/**
 * WHAT A FINISHED LOAD SAYS, in one line.
 *
 * It used to say "Successfully fetched and loaded 1 object(s) (1 total frame).
 * 313,236 residues - showing tube; pick Cartoon in Style for the ribbon." -
 * four sentences, three of them about the machinery and one telling the user
 * which menu to open. A status line is a receipt, not a manual: what arrived,
 * how big it is, and anything the app decided on its own.
 *
 * @param {string} extra a few words about the MSA, or nothing
 */
function loadSummary(extra) {
    const r = viewerApi?.renderer;
    const name = r && r.currentObjectName;
    const n = (r && r.coords && r.coords.length) || 0;
    const frames = (r && r.objectsData && r.objectsData[name]
        && r.objectsData[name].frames && r.objectsData[name].frames.length) || 1;
    const bits = [];
    if (name) bits.push(name);
    if (n) bits.push(`${n.toLocaleString()} residues`);
    if (frames > 1) bits.push(`${frames} frames`);
    if (extra) bits.push(extra);
    return bits.join(', ') || 'Loaded.';
}


function setStatus(message, isError = false) {
    // A LOAD THAT FAILED IS A LOAD THAT ENDED. Every failure path in the
    // loader reports through here, so this is the one place that reliably
    // catches them all - without it a later slice's percentage overwrites the
    // error message with a claim that the load is still going.
    if (isError && typeof endProgress === 'function') endProgress(true);
    if (styleFallbackNote && !isError) {
        // ONE LINE, so the note joins the message rather than following it as
        // a second sentence.
        message = message ? `${message} - ${styleFallbackNote}` : styleFallbackNote;
    }
    const statusElement = document.getElementById('status-message');
    if (statusElement) {
        // #status-message is what index.html has; the #status fallback below
        // is for a shell that does not carry one.
        statusElement.textContent = message;
        statusElement.style.display = 'block';
        statusElement.className = isError ? 'error' : 'info';

        // Keep messages visible - do not auto-hide
    } else {
        // index.html style (fallback if status-message doesn't exist)
        const statusElementIndex = document.getElementById('status');
        if (statusElementIndex) {
            statusElementIndex.textContent = message;
            statusElementIndex.className = `mt-4 text-sm font-medium ${isError ? 'text-red-700 bg-red-100 border-red-200' : 'text-blue-700 bg-blue-50 border-blue-200'
                } p-2 rounded-lg border`;
            statusElementIndex.classList.remove('hidden');
        }
    }
}

function gotoPreviousObject() {
    const objectSelect = document.getElementById('objectSelect');
    if (!objectSelect || objectSelect.options.length === 0) return;

    const currentIndex = objectSelect.selectedIndex;
    const newIndex = currentIndex > 0 ? currentIndex - 1 : objectSelect.options.length - 1;
    objectSelect.selectedIndex = newIndex;
    objectSelect.dispatchEvent(new Event('change'));
}

function gotoNextObject() {
    const objectSelect = document.getElementById('objectSelect');
    if (!objectSelect || objectSelect.options.length === 0) return;

    const currentIndex = objectSelect.selectedIndex;
    const newIndex = currentIndex < objectSelect.options.length - 1 ? currentIndex + 1 : 0;
    objectSelect.selectedIndex = newIndex;
    objectSelect.dispatchEvent(new Event('change'));
}

function updateObjectNavigationButtons() {
    const objectSelect = document.getElementById('objectSelect');
    const prevButton = document.getElementById('prevObjectButton');
    const nextButton = document.getElementById('nextObjectButton');

    if (!objectSelect || !prevButton || !nextButton) return;

    const shouldDisable = objectSelect.options.length <= 1;
    prevButton.disabled = shouldDisable;
    nextButton.disabled = shouldDisable;

    // Add greyed-out class for visual feedback
    if (shouldDisable) {
        prevButton.classList.add('greyed-out');
        nextButton.classList.add('greyed-out');
    } else {
        prevButton.classList.remove('greyed-out');
        nextButton.classList.remove('greyed-out');
    }
}


// ============================================================================
// BEST VIEW ROTATION ANIMATION
// ============================================================================

// PyMOL's clip, as ONE control: two handles on a single track, Far on the left
// and Near on the right. They cannot cross - the renderer keeps them half an
// Angstrom apart - so the range always names a slab that exists.
//
// The travel is the structure's reach plus half of it at either end, so a
// handle can be pushed right through (drawing nothing, a legible mistake) or
// pulled clear of it (cutting nothing).
// The RANGE is what this object can span - its rest state, which is the reach
// of the structure - and the VALUES are where the planes currently are. Taking
// the range from the current slab instead shrinks the track every time it is
// refilled: after switching away from a clipped object and back, the handles
// could not be pulled out past the cut they were already at.
// THE TRACK IS THE STRUCTURE'S DEPTH IN THIS VIEW, so moving a knob cuts
// something straight away. The ENDS mean off - a knob at its limit stores the
// rest state (a radius) rather than this number, so parking it there cuts
// nothing however the structure is then turned. See clipViewExtent.
function fillClipPanel() {
    const r = viewerApi?.renderer;
    if (!r) return;
    const view = r.clipViewExtent();
    const rest = r.clipSlabDefault();
    if (!view || !rest) return;
    const span = view.near - view.far;
    const lo = view.far;
    const hi = view.near;
    const at = { clipNear: r.clipSlabOn() ? r.clipNear : rest.near,
        clipFar: r.clipSlabOn() ? r.clipFar : rest.far };
    for (const id of ['clipNear', 'clipFar']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.min = lo.toFixed(2);
        el.max = hi.toFixed(2);
        el.step = Math.max(0.05, span / 400).toFixed(3);
        // a plane parked beyond the structure shows as a knob at the end
        el.value = Math.max(lo, Math.min(hi, at[id])).toFixed(2);
    }
    // ...and the soft edge, which rides with the object like the planes do
    // the control is a PERCENTAGE and the renderer a fraction; one conversion,
    // here and at the listener, rather than a slider reading 0.15
    const fade = document.getElementById('clipFadeSlider');
    if (fade) {
        fade.value = String(Math.round(
            100 * (typeof r.clipFade === 'number' ? r.clipFade : 0)));
    }
    syncFadeEnabled();
    showClipValues();
}

// A SOFT EDGE NEEDS AN EDGE. Clip opens with both planes parked at the rest
// state - a radius, which holds the whole structure from any angle - so nothing
// is outside the slab and a fade has nothing to fade: the knob moved and the
// picture did not, which reads as a broken control rather than as an honest
// nothing. It stays disabled until a plane is actually cutting.
function clipCuts() {
    const r = viewerApi?.renderer;
    if (!r || !r.clipSlabOn()) return false;
    const view = r.clipViewExtent();
    if (!view) return false;
    const EPS = 1e-6;
    return r.clipNear < view.near - EPS || r.clipFar > view.far + EPS;
}

function syncFadeEnabled() {
    const fade = document.getElementById('clipFadeSlider');
    if (!fade) return;
    const dead = !clipCuts();
    fade.disabled = dead;
    fade.style.opacity = dead ? '0.4' : '';
    fade.title = dead
        ? 'Nothing is being clipped yet - move a knob in, and Fade softens the cut'
        : 'Soft edge: how far outside each plane the drawing fades out instead of '
            + 'stopping. 0 is a hard cut.';
}

// The blue bar between the knobs. No figures beside it: where the knobs are is
// the answer, and Angstrom along the camera's own depth is not a number anyone
// reads off a slider.
function showClipValues() {
    const r = viewerApi?.renderer;
    if (!r) return;
    const bar = document.getElementById('clipSpan');
    const near = document.getElementById('clipNear');
    const far = document.getElementById('clipFar');
    if (!bar || !near || !far || !r.clipSlabOn()) return;
    const lo = parseFloat(near.min); const hi = parseFloat(near.max);
    const at = (v) => Math.max(0, Math.min(100, 100 * (v - lo) / Math.max(1e-6, hi - lo)));
    // from the KNOBS, which are clamped into the track - a plane parked out at
    // the rest state belongs at the end of the bar, not off it
    const l = at(parseFloat(far.value));
    const rgt = at(parseFloat(near.value));
    bar.style.left = l.toFixed(2) + '%';
    bar.style.width = Math.max(0, rgt - l).toFixed(2) + '%';
}

// THE PANEL FOLLOWS THE OBJECT. The slab rides with the object (see
// _switchToObject in core/mol.js), so switching shows the new object's own
// clip - and an object that has never been clipped gets the rest state, which
// cuts nothing, rather than the previous object's Angstrom.
function syncClipPanelToObject() {
    const panel = document.getElementById('clipPanel');
    const cb = document.getElementById('clipCheckbox');
    const r = viewerApi?.renderer;
    if (!r || !cb || !panel || panel.hidden) return;
    const slab = r.clipSlabOn()
        ? { near: r.clipNear, far: r.clipFar }
        : r.clipSlabDefault();
    if (!slab) { cb.checked = false; panel.hidden = true; r.clipEditing = false; return; }
    r.clipEditing = true;
    r.setClipSlab(slab.near, slab.far);
    fillClipPanel();
}

function setupClipPanel() {
    const cb = document.getElementById('clipCheckbox');
    const panel = document.getElementById('clipPanel');
    if (!cb) return;
    const push = () => {
        const r = viewerApi?.renderer;
        const near = document.getElementById('clipNear');
        const far = document.getElementById('clipFar');
        if (!r || !near || !far) return;
        // A KNOB AT ITS END MEANS NO PLANE ON THAT SIDE. The track spans what
        // is in front of you now; the rest state spans the structure from any
        // angle. Storing the track's end would mean a slab tight to this view,
        // which starts cutting the moment you turn - the fault that put the
        // rest state on a radius in the first place.
        const rest = r.clipSlabDefault() || { near: parseFloat(near.value), far: parseFloat(far.value) };
        // WITHIN ONE STEP OF THE END IS AT THE END. The value is quantised to
        // the step, so a knob dragged all the way to the right lands on 12.637
        // against a maximum of 12.65 and an exact test never fires - which put
        // the plane a step inside the structure and started cutting the moment
        // it was turned.
        const step = parseFloat(near.step) || 0;
        const nz = parseFloat(near.value) >= parseFloat(near.max) - step
            ? rest.near : parseFloat(near.value);
        const fz = parseFloat(far.value) <= parseFloat(far.min) + step
            ? rest.far : parseFloat(far.value);
        r.setClipSlab(nz, fz);
        // the renderer keeps the two apart rather than letting them cross, so
        // read back what it took - clamped into the track, since a plane parked
        // out at the rest state has no position on it
        near.value = Math.max(parseFloat(near.min),
            Math.min(parseFloat(near.max), r.clipNear)).toFixed(2);
        far.value = Math.max(parseFloat(far.min),
            Math.min(parseFloat(far.max), r.clipFar)).toFixed(2);
        syncFadeEnabled();
        showClipValues();
    };
    for (const id of ['clipNear', 'clipFar']) {
        const el = document.getElementById(id);
        if (el) el.addEventListener('input', push);
    }
    // THE SOFT EDGE IS A FRACTION OF THE SLAB, not an Angstrom count: the same
    // setting then reads the same on a peptide and on a ribosome, and it does
    // not have to be re-set every time the planes move.
    const fadeEl = document.getElementById('clipFadeSlider');
    if (fadeEl) {
        fadeEl.addEventListener('input', () => {
            const r = viewerApi?.renderer;
            if (r && r.setClipFade) r.setClipFade(parseFloat(fadeEl.value) / 100);
        });
    }
    // AUTO: THE SLAB THE SELECTION ASKS FOR, and the rest state when there is
    // no selection to ask. It replaces Reset rather than joining it - with
    // nothing picked the two are the same answer, and a cut is nearly always
    // wanted around something rather than at a depth chosen by dragging.
    const auto = document.getElementById('clipAutoButton');
    if (auto) {
        auto.addEventListener('click', (e) => {
            e.preventDefault();
            const r = viewerApi?.renderer;
            if (!r || !r.autoClip) return;
            // ...and it KEEPS the slab on the selection as the model turns -
            // see _refreshAutoClip. Pressing it again at another angle used to
            // give a different answer, because the cut had stayed where the
            // selection had been.
            if (!r.autoClip()) return;
            fillClipPanel();
        });
    }
    // THE BUTTON PUTS THE PANEL AWAY, IT DOES NOT UNDO THE CUT. Switching Clip
    // off leaves the slab where it was set - which is the point of setting it.
    cb.addEventListener('change', () => {
        const r = viewerApi?.renderer;
        if (!r || !r.setClipSlab) { cb.checked = false; return; }
        if (!cb.checked) {
            r.clipEditing = false;
            if (panel) panel.hidden = true;
            return;
        }
        // A slab needs something to cut: with nothing loaded the renderer has
        // no reach to offer, and the control must not claim otherwise.
        const slab = r.clipSlabOn()
            ? { near: r.clipNear, far: r.clipFar }     // reopening: as it was left
            : r.clipSlabDefault();
        if (!slab) { cb.checked = false; return; }
        r.clipEditing = true;
        r.setClipSlab(slab.near, slab.far);
        if (panel) panel.hidden = false;
        fillClipPanel();
    });
}

// WHICH FILE THE CURRENT FRAME CAME FROM, in the sequence strip's header.
// Frames carry a name only when they were loaded from separate files (or from a
// multi-model file); anything else leaves the label empty rather than inventing
// one.
function updateFrameNameLabel() {
    const el = document.getElementById('frameNameLabel');
    if (!el) return;
    const r = viewerApi?.renderer;
    const obj = r && r.objectsData ? r.objectsData[r.currentObjectName] : null;
    const frames = obj && obj.frames;
    if (!frames || !frames.length) { el.textContent = ''; return; }
    // ...and only where there is more than one FRAME, since for a single
    // structure the object picker beside it already says the same word - and
    // with several objects it says it too, which is why the object name is not
    // repeated here.
    const i = (typeof r.currentFrame === 'number' && r.currentFrame >= 0) ? r.currentFrame : 0;
    const f = frames[i];
    el.textContent = (frames.length > 1 && f && f.name) ? f.name : '';
    el.title = el.textContent;
}

// ORIENT LIVES IN src/parts/orient.js NOW, because a notebook and an embed
// want it too and it is geometry, not chrome. What stayed here is the app's
// one answer: which renderer.
//
// It used to pass the #objectSelect value as `name`, on the reasoning that
// only this page has that dropdown - viewer.html has one too, and either way
// the value is renderer.currentObjectName, which is what orientToBestView
// falls back to. Where the two CAN differ it was the wrong one: in Multi the
// picker is greyed out and clicking in the strip moves the edited object
// (adoptObjectOfSelection) without touching it, so a stale dropdown value
// aimed the camera at whatever was picked before Multi was pressed.
function applyBestViewRotation(animate = true) {
    if (!viewerApi || !viewerApi.renderer || !window.py2dmolOrient) return;
    window.py2dmolOrient.orientToBestView(viewerApi.renderer, { animate });
}

// ============================================================================
// STRUCTURE PROCESSING
// ============================================================================

// Biounit extraction and application functions are now in src/io/parse.js
// Using unified functions: extractBiounitOperations, applyBiounitOperationsToAtoms


/**
 * Convert color name or hex/rgba string to RGB object
 * @param {string} colorStr - Color string (name, hex, or rgba)
 * @returns {{r: number, g: number, b: number}|null} RGB object or null if invalid
 */
function parseContactColor(colorStr) {
    if (!colorStr || typeof colorStr !== 'string') return null;

    const colorLower = colorStr.toLowerCase().trim();

    // Common color names
    const colorNames = {
        'red': { r: 255, g: 0, b: 0 },
        'green': { r: 0, g: 255, b: 0 },
        'blue': { r: 0, g: 0, b: 255 },
        'yellow': { r: 255, g: 255, b: 0 },
        'orange': { r: 255, g: 165, b: 0 },
        'purple': { r: 128, g: 0, b: 128 },
        'cyan': { r: 0, g: 255, b: 255 },
        'magenta': { r: 255, g: 0, b: 255 },
        'pink': { r: 255, g: 192, b: 203 },
        'brown': { r: 165, g: 42, b: 42 },
        'black': { r: 0, g: 0, b: 0 },
        'white': { r: 255, g: 255, b: 255 },
        'gray': { r: 128, g: 128, b: 128 },
        'grey': { r: 128, g: 128, b: 128 }
    };

    if (colorNames[colorLower]) {
        return colorNames[colorLower];
    }

    // Hex color (#ff0000 or ff0000)
    if (colorStr.startsWith('#') || /^[0-9a-fA-F]{6}$/.test(colorStr)) {
        const hex = colorStr.startsWith('#') ? colorStr.slice(1) : colorStr;
        if (hex.length === 6) {
            const r = parseInt(hex.slice(0, 2), 16);
            const g = parseInt(hex.slice(2, 4), 16);
            const b = parseInt(hex.slice(4, 6), 16);
            if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
                return { r, g, b };
            }
        }
    }

    // RGBA format: rgba(255, 0, 0, 0.8) or rgb(255, 0, 0)
    const rgbaMatch = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)/);
    if (rgbaMatch) {
        const r = parseInt(rgbaMatch[1], 10);
        const g = parseInt(rgbaMatch[2], 10);
        const b = parseInt(rgbaMatch[3], 10);
        if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
            return { r, g, b };
        }
    }

    return null;
}

function parseContactsFile(text) {
    const contacts = [];
    const lines = text.split('\n');

    for (const line of lines) {
        const trimmed = line.trim();
        // Skip empty lines and comment lines (starting with #)
        if (!trimmed || trimmed.startsWith('#')) continue;

        const parts = trimmed.split(/\s+/);

        // Position indices format: "10 50 1.0" or "10 50 1.0 red" (weight is required)
        if (parts.length >= 3) {
            const idx1 = parseInt(parts[0], 10);
            const idx2 = parseInt(parts[1], 10);
            const weight = parseFloat(parts[2]);

            if (!isNaN(idx1) && !isNaN(idx2) && !isNaN(weight) && weight > 0) {
                const contact = [idx1, idx2, weight];
                // Optional color (4th part)
                if (parts.length >= 4) {
                    const color = parseContactColor(parts.slice(3).join(' ')); // Join in case color has spaces
                    if (color) {
                        contact.push(color);
                    }
                }
                contacts.push(contact);
                continue;
            }
        }

        // Chain + residue format: "A 10 B 50 0.5" or "A 10 B 50 0.5 yellow" (weight is required)
        if (parts.length >= 5) {
            const chain1 = parts[0];
            const res1 = parseInt(parts[1], 10);
            const chain2 = parts[2];
            const res2 = parseInt(parts[3], 10);
            const weight = parseFloat(parts[4]);

            if (!isNaN(res1) && !isNaN(res2) && !isNaN(weight) && weight > 0) {
                const contact = [chain1, res1, chain2, res2, weight];
                // Optional color (6th part)
                if (parts.length >= 6) {
                    const color = parseContactColor(parts.slice(5).join(' ')); // Join in case color has spaces
                    if (color) {
                        contact.push(color);
                    }
                }
                contacts.push(contact);
            }
        }
    }

    return contacts;
}

async function addMetadataToExistingObject({ msaFiles, jsonFiles, contactFiles, loadMSA, loadPAE }) {
    if (!viewerApi || !viewerApi.renderer) {
        setStatus("No viewer available. Please load a structure first.", true);
        return { objectsLoaded: 0, framesAdded: 0, structureCount: 0, paePairedCount: 0, isTrajectory: false };
    }

    const renderer = viewerApi.renderer;
    const objectSelect = document.getElementById('objectSelect');
    const currentObjectName = objectSelect && objectSelect.value ? objectSelect.value : renderer.currentObjectName;

    if (!currentObjectName || !renderer.objectsData[currentObjectName]) {
        setStatus("No object selected. Please load a structure first.", true);
        return { objectsLoaded: 0, framesAdded: 0, structureCount: 0, paePairedCount: 0, isTrajectory: false };
    }

    const object = renderer.objectsData[currentObjectName];
    let metadataAdded = [];

    // Process PAE files
    if (loadPAE && jsonFiles.length > 0) {
        for (const jsonFile of jsonFiles) {
            try {
                const jsonText = await jsonFile.readAsync("text");
                const jsonObject = JSON.parse(jsonText);

                if (!jsonObject.objects) {
                    const paeData = extractPaeFromJSON(jsonObject);
                    if (paeData) {
                        for (const frame of object.frames) {
                            frame.pae = paeData;
                        }
                        const currentFrame = renderer.currentFrame;
                        renderer.setFrame(currentFrame);
                        metadataAdded.push(`PAE from ${jsonFile.name}`);
                    }
                }
            } catch (e) {
                console.warn(`Failed to process PAE file ${jsonFile.name}:`, e);
            }
        }
    }

    // Process MSA files
    if (loadMSA && msaFiles.length > 0) {
        const chainSequences = MSA.extractSequences(object.frames[0]);
        const msaDataList = [];

        for (const msaFile of msaFiles) {
            try {
                const msaText = await msaFile.readAsync("text");
                const fileName = msaFile.name.toLowerCase();
                const isA3M = fileName.endsWith('.a3m');
                const isFasta = fileName.endsWith('.fasta') || fileName.endsWith('.fa') || fileName.endsWith('.fas');
                const isSTO = fileName.endsWith('.sto');

                if (!isA3M && !isFasta && !isSTO) continue;

                let msaData = null;
                if (isA3M && window.MSA && window.MSA.parseA3M) {
                    msaData = window.MSA.parseA3M(msaText);
                } else if (isFasta && window.MSA && window.MSA.parseFasta) {
                    msaData = window.MSA.parseFasta(msaText);
                } else if (isSTO && window.MSA && window.MSA.parseSTO) {
                    msaData = window.MSA.parseSTO(msaText);
                }

                if (msaData && msaData.querySequence) {
                    msaDataList.push({ msaData, filename: msaFile.name });
                }
            } catch (e) {
                console.warn(`Failed to process MSA file ${msaFile.name}:`, e);
            }
        }

        if (msaDataList.length > 0) {
            const { chainToMSA, msaToChains, pairedMSAs } = matchMSAsToChains(msaDataList, chainSequences);
            const msaObj = storeMSADataInObject(object, chainToMSA, msaToChains, pairedMSAs);

            if (msaObj && msaObj.availableChains.length > 0) {
                const defaultChainSeq = msaObj.chainToSequence[msaObj.defaultChain];
                if (defaultChainSeq && msaObj.msasBySequence[defaultChainSeq]) {
                    const { msaData } = msaObj.msasBySequence[defaultChainSeq];
                    if (window.MSA) {
                        loadMSADataIntoViewer(msaData, msaObj.defaultChain, currentObjectName);
                        metadataAdded.push(`MSA for ${msaObj.availableChains.length} chain(s)`);
                        // 🔴 AND THE SECTION HAS TO BE SHOWN, WHICH IS NOT WHAT
                        // `showMSACanvasContainers` DOES. That one shows the
                        // `.msa-canvas` boxes; `#msa-buttons` - the section
                        // holding the header, the filters, the chain picker AND
                        // those boxes - is `display: none` in the markup and is
                        // only ever turned on by updateMSAContainerVisibility.
                        // So an alignment added to an existing object built its
                        // canvas, drew it, wired its interactions, and stayed
                        // invisible. Never seen through the file input, which
                        // reaches a different branch that does call it, and
                        // always the case through `py2dmolLoadFiles` - the door
                        // a host page adds an alignment through.
                        if (window.updateMSAContainerVisibility) window.updateMSAContainerVisibility();
                        if (window.updateMSAChainSelectorIndex) window.updateMSAChainSelectorIndex();
                    }
                }
            }
        }
    }

    // Process contact files
    for (const contactFile of contactFiles) {
        try {
            const text = await contactFile.readAsync("text");
            const contacts = parseContactsFile(text);

            if (contacts.length > 0) {
                // Clear any existing contacts and replace with new ones
                object.contacts = contacts;
                // Invalidate segment cache so contacts are regenerated
                renderer.cachedSegmentIndices = null;
                const currentFrame = renderer.currentFrame;
                renderer.setFrame(currentFrame);
                metadataAdded.push(`${contacts.length} contact(s) from ${contactFile.name}`);
            } else {
                const errorMsg = `Warning: No valid contacts found in ${contactFile.name}. Expected format: "0 30 1.0" or "A 10 B 50 0.5" (weight required). Optional color: "0 30 1.0 red" or "A 10 B 50 0.5 yellow". Lines starting with # are comments.`;
                setStatus(errorMsg, true);
            }
        } catch (e) {
            setStatus(`Error processing contacts file ${contactFile.name}: ${e.message}`, true);
        }
    }

    if (metadataAdded.length > 0) {
        setStatus(`Added to ${currentObjectName}: ${metadataAdded.join(', ')}`);
    } else {
        setStatus("No metadata could be added to the current object.", true);
    }

    return { objectsLoaded: 0, framesAdded: 0, structureCount: 0, paePairedCount: 0, isTrajectory: false };
}

// Moved to src/app/pending.js: buildPendingObject

// THE PAGE OPENS ON CARTOON, so a structure can arrive that the cartoon build
// cannot survive - a capsid asks for gigabytes of prims and takes the tab with
// it. setStyle refuses that switch, but nothing refuses a structure loaded into
// a viewer already in cartoon, which before the default changed could not
// happen. Same test setStyle uses, same escape hatch (renderer.cartoonForce).
// TUBE IS THE DEFAULT PAST TWO THOUSAND RESIDUES.
//
// Not the same rule as dropToTubeIfCartoonWontFit below, which is about a
// cartoon that cannot be BUILT - tens of thousands of positions and a heap
// that will not hold them. This one is about what is worth looking at: past
// a couple of thousand residues the ribbon is a tangle at any zoom that fits
// it on screen, it costs several times a tube to draw, and the first thing to
// do with it is turn it down. Starting there and letting the user reach for
// the cartoon is the better of the two wrong-by-default choices.
//
// It was a thousand, which took the cartoon away from structures that still
// read perfectly well as one - a ribosomal subunit is a tangle, a couple of
// ordinary chains is not.
//
// ONLY WHILE NOBODY HAS CHOSEN. Picking a style in the Style panel sets
// renderer.styleChosen, and a restored session sets it too - a saved view says
// what it wants. Without that, loading a second structure would undo a choice
// made after the first.
const BIG_STRUCTURE_RESIDUES = 2000;

/**
 * ...AND THE SAME RULE FOR WHAT IS ON SCREEN, which is not the same question
 * once several objects can be drawn at once.
 *
 * The rule below decides from the object being LOADED, because it runs while
 * that object is being switched to and the renderer's arrays still describe
 * the previous one. In Multi that is the wrong structure to ask about: load a
 * ribosome (tube, correctly), load a peptide beside it (cartoon, correctly for
 * the peptide), then show both - and 17,618 positions are drawn as a ribbon
 * because the last thing loaded was small. Measured: an eye toggle there costs
 * 1.2 s on the GPU path and 250 ms on the CPU one, against 50-120 ms for the
 * same pair in tube.
 *
 * So the drawn set gets the same rule, counted off the LIVE array - which by
 * this point is the merge, and is exactly what will be drawn.
 */
function tubeByDefaultForDrawn(r) {
    if (!r || r.cartoonForce || !r.setStyle || !r.positionsOfObjects) return;
    const t = r.positionTypes;
    if (!t || !t.length) return;
    // PER OBJECT, because the style is per object: a ribosome is a tangle as a
    // ribbon whatever it is standing next to, and the peptide beside it is not
    // a tangle whatever IT is standing next to. Counted off the live array, so
    // this is the structure that will actually be drawn.
    let big = 0;
    for (const nm of r.drawnObjects()) {
        const o = r.objectsData[nm];
        // hand-picked stays picked - for this object, or globally from a
        // restored session, which says what it wants
        if (!o || o.styleChosen || r.styleChosen) continue;
        let n = 0;
        for (const i of r.positionsOfObjects([nm])) {
            const ty = t[i];
            if (ty === 'P' || ty === 'D' || ty === 'R') n++;
        }
        if (!n) continue;
        const want = n > BIG_STRUCTURE_RESIDUES ? 'tube' : 'cartoon';
        if (r.styleForObject(nm) === want) continue;
        r.setStyleForObject(nm, want);
        if (want === 'tube') big = Math.max(big, n);
    }
    // ...and the renderer's own style follows the object being EDITED, which
    // is what the Style panel describes and what a single-object frame draws.
    const cur = r.styleForObject(r.currentObjectName);
    if (cur !== r.style) r.setStyle(cur, true);
    if (big) {
        styleFallbackNote = 'showing tube';
        setStatus('');
    }
}

function tubeByDefaultIfBig(r, objectName) {
    // A HAND-PICKED STYLE IS STICKY AND AN AUTOMATIC ONE IS NOT. Choosing in
    // the Style panel sets styleChosen, and from then on this rule keeps out
    // of the way for every object - a stated preference is a preference. What
    // the rule decides on its own belongs to the structure it decided about.
    if (!r || r.styleChosen || r.cartoonForce) return;
    if (!r.setStyle) return;
    // COUNTED OFF THE FRAME, not off the renderer. This runs while the object
    // is being switched to, and renderer.positionTypes is still the PREVIOUS
    // object's at that point - empty on the first load, so the rule read every
    // structure as nothing and never fired. Measured on 1AOI: 0 types against
    // the frame's 1,097.
    const obj = r.objectsData && r.objectsData[objectName];
    const frame = obj && obj.frames && obj.frames[0];
    if (!frame) return;
    // RESIDUES, not positions: a position is a residue for protein and nucleic
    // acid, but a ligand contributes one per atom and side chains append more,
    // so counting coordinates would put a 300-residue structure with a big
    // ligand over the line. A frame with no types at all is all backbone.
    const t = frame.position_types;
    let n = 0;
    if (t && t.length) {
        for (let i = 0; i < t.length; i++) {
            if (t[i] === 'P' || t[i] === 'D' || t[i] === 'R') n++;
        }
    } else {
        n = (frame.coords && frame.coords.length) || 0;
    }
    // BOTH WAYS, which is the whole of it. This used to return unless the
    // renderer was already on cartoon, so the first big structure switched it
    // to tube and every structure after it stayed there however small: load a
    // ribosome, fetch a peptide, get a tube. The decision is about the
    // structure being loaded, so it has to be able to answer either way.
    const want = n > BIG_STRUCTURE_RESIDUES ? 'tube' : 'cartoon';
    if (r.style === want) return;
    r.setStyle(want);
    if (want === 'tube') {
        // A NOTE, NOT A LESSON. It used to end "; pick Cartoon in Style for
        // the ribbon", which is the app explaining its own menus on a status
        // line - and it rode along on every load message after it.
        styleFallbackNote = 'showing tube';
        setStatus('');
    }
}

function dropToTubeIfCartoonWontFit(r) {
    if (!r || r.style !== 'cartoon' || r.cartoonForce) return;
    if (!r._cartoonWouldFit || !r.setStyle) return;
    const fit = r._cartoonWouldFit();
    if (fit.ok) return;
    r.setStyle('tube');
    // STICKY, because this happens mid-load and the messages that come after it
    // - "Loaded.", the fetch summary, an MSA result - would each bury it. It
    // rides along on whatever the load ends up saying, and the next load clears
    // it. Silently changing what the user is looking at is not an option.
    styleFallbackNote = `cartoon needs ~${fit.needMB} MB - showing tube`;
    setStatus('');
}

/**
 * AN OBJECT THAT IS REMOVED IS REMOVED FROM THE QUEUE TOO.
 *
 * 🔴 `pendingObjects` OUTLIVES THE OBJECT IT MADE, AND THE NEXT LOAD REBUILDS
 * IT. `applyPendingObjects` skips an entry that is `_appliedToRenderer` AND
 * still in `objectsData`, so the moment `removeObject` takes one out the stale
 * entry stops being skipped and the next `py2dmolLoadFiles` puts the object
 * back - with the one frame the queue holds and none of the metadata that
 * followed it. No name means EVERY name, for the renderer's own
 * `clearAllObjects`, which is not this file's and never knew the queue existed.
 *
 * It is the app's list, so the app owns the forgetting; `core/mol.js` reaches
 * it through this global because it is in bundles this file is not.
 */
function py2dmolForgetPending(name) {
    pendingObjects = name === undefined
        ? [] : pendingObjects.filter((obj) => obj?.name !== name);
}
window.py2dmolForgetPending = py2dmolForgetPending;

// Moved to src/app/pending.js: applyPendingObjects

// This function updates the chain buttons and sequence view
// based on the renderer's selection model
function syncChainPillsToSelection() {
    // Chain buttons and sequence are now drawn on canvas, update via updateSelection
    // The function will check internally if canvas data exists
    window.SEQ?.updateSelection();
}

function applySelection(previewPositions = null) {
    if (!viewerApi || !viewerApi.renderer) return;

    const objectName = viewerApi.renderer.currentObjectName;
    if (!objectName) {
        if (viewerApi.renderer.resetVisibility) {
            viewerApi.renderer.resetVisibility();
        } else {
            viewerApi.renderer.visiblePositions = null;
            viewerApi.renderer.render();
        }
        return;
    }

    // Get current selection
    const current = viewerApi.renderer.getVisibility();

    // Get visible chains from selection model (chain buttons are now on canvas)
    let visibleChains = current?.chains || new Set();
    // If in default mode with no explicit chains, all chains are visible
    if (current?.visibilityMode === 'default' && (!current.chains || current.chains.size === 0)) {
        // Get all chains from renderer
        if (viewerApi.renderer.chains) {
            visibleChains = new Set(viewerApi.renderer.chains);
        }
    }

    // Use preview selection if provided, otherwise use current selection
    const positionsToUse = previewPositions !== null ? previewPositions : current.positions;

    viewerApi.renderer.setVisibility({
        positions: positionsToUse,
        chains: visibleChains
        // Keep current PAE boxes and mode
    });

    // the selection tools act on this selection, so their enabled state
    // follows it - this is the one place every selection change passes through
    if (window.updateSelectionToolsState) window.updateSelectionToolsState();

    // Note: updateSelection will be called via event listener
}


function clearAllObjects() {
    // Clear all batched objects
    pendingObjects = [];

    // Clear PAE tracking

    // Hide viewer and top panel
    const viewerContainer = document.getElementById('viewer-container');
    const topPanelContainer = document.getElementById('sequence-viewer-container');
    const msaContainer = document.getElementById('msa-buttons');
    if (viewerContainer) {
        viewerContainer.style.display = 'none';
    }
    if (topPanelContainer) {
        topPanelContainer.style.display = 'none';
    }
    if (msaContainer) {
        msaContainer.style.display = 'none';
    }

    // Clear MSA data
    if (window.MSA && window.MSA.clear) {
        try {
            window.MSA.clear();
        } catch (e) {
            console.error("Failed to clear MSA viewer:", e);
        }
    }

    // Use viewer's comprehensive reset method
    if (viewerApi && viewerApi.renderer) {
        try {
            viewerApi.renderer.resetAll();
            // Reset status message
            setStatus(readyStatus());
        } catch (e) {
            console.error("Failed to reset viewer:", e);
            setStatus("Error: Failed to reset viewer. See console.", true);
        }
    } else {
        // No viewer initialized yet, just reset status
        setStatus(readyStatus());
    }
}

// Sequence viewer is now in panels/seq.js module
// Set up callbacks to connect module to web app functions
if (window.SEQ) {
    window.SEQ.setCallbacks({
        getRenderer: () => viewerApi?.renderer || null,
        getObjectSelect: () => document.getElementById('objectSelect'),
        applySelection: applySelection
    });
}

