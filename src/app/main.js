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

async function buildPendingObject(text, name, paeData, targetObjectName, tempBatch, chainFilter) {
    let models;
    let modresMap = null;
    let chemCompMap = null;
    let cachedLoops = null;
    let conectMap = null;
    let structConn = null;
    let chemCompBondMap = null;

    try {
        const wantBU = !!(window.viewerConfig && window.viewerConfig.ui?.biounit);
        const isBCIF = typeof isBinaryCifInput === 'function' && isBinaryCifInput(text);
        const isCIF = isBCIF || /^\s*data_/m.test(text) || /_atom_site\./.test(text);


        // Parse all models first
        let parseResult;

        if (isBCIF) {
            setStage('Reading BinaryCIF');
            await yieldToBrowser();
            const bcifBytes = (typeof isGzipBinaryInput === 'function' && isGzipBinaryInput(text))
                ? await decompressGzipBinaryAsync(text)
                : text;
            parseResult = parseBcif(bcifBytes, wantBU);
            models = parseResult.models;
            cachedLoops = parseResult.loops;
            chemCompMap = parseResult.chemCompMap;
            structConn = parseResult.structConn;
            chemCompBondMap = parseResult.chemCompBondMap;
        } else if (isCIF) {
            setStage('Reading metadata');
            await yieldToBrowser();
            setStage('Reading atoms');
            parseResult = await parseCIFAsync(text);
            models = parseResult.models;
            cachedLoops = parseResult.loops;
            chemCompMap = parseResult.chemCompMap;
            structConn = parseResult.structConn;
            chemCompBondMap = parseResult.chemCompBondMap;
        } else {
            parseResult = parsePDB(text);
            models = parseResult.models;
            modresMap = parseResult.modresMap;
            conectMap = parseResult.conectMap;
            // ...and SSBOND, which parsePDB shapes as struct_conn disulf rows
            // so both formats resolve by the same rule downstream.
            structConn = parseResult.structConn || null;
        }

        if (!models || models.every(m => m.length === 0)) {
            throw new Error(`Could not parse any models or atoms from ${name}.`);
        }

        // CHAIN SELECTION, applied before anything downstream sees the atoms -
        // ahead of the biounit expansion in particular, so asking for one chain
        // of an assembly does not first build every copy of every chain and
        // then throw most of it away.
        if (chainFilter && chainFilter.length) {
            const exact = new Set(chainFilter);
            const loose = new Set(chainFilter.map((c) => c.toUpperCase()));
            const keep = (a) => {
                const ch = a && a.chain;
                if (ch === undefined || ch === null) return false;
                return exact.has(ch) || loose.has(String(ch).toUpperCase());
            };
            const filtered = models.map((m) => m.filter(keep));
            if (filtered.every((m) => m.length === 0)) {
                const present = [...new Set(models.flat()
                    .map((a) => a && a.chain).filter((c) => c !== undefined && c !== null))];
                throw new Error(`No chain ${chainFilter.join(', ')} in this entry. `
                    + `Chains present: ${present.join(', ') || 'none'}.`);
            }
            models = filtered;
        }

        // Apply biounit transformation to all models if requested
        if (wantBU && models.length > 0) {

            // Fast-negative: only scan for BU if the file hints it's present
            const hasBiounitHints = isBCIF
                ? !!(cachedLoops && cachedLoops.length > 0)
                : (isCIF
                    ? /_pdbx_struct_(assembly_gen|oper_list)\./.test(text)
                    : /REMARK 350/.test(text));

            // Extract operations ONCE for all models using unified function
            // Pass cached loops to avoid re-parsing
            const operations = hasBiounitHints
                ? extractBiounitOperations(isBCIF ? '' : text, isCIF, cachedLoops)
                : null;
            if (hasBiounitHints) {
            }

            if (operations && operations.length > 0) {
                // Apply operations to each model using unified function
                models = models.map(modelAtoms =>
                    applyBiounitOperationsToAtoms(modelAtoms, operations)
                );
            }
            // If no operations found, models stay as-is (no transformation needed)
        }
    } catch (e) {
        console.error("Parsing failed:", e);
        setStatus(`Error: ${e.message}`, true);
        return 0;
    }

    let framesAdded = 0;
    const loadAsFramesCheckbox = document.getElementById('loadAsFramesCheckbox');
    const alignFramesCheckbox = document.getElementById('alignFramesCheckbox');
    const shouldAlign = alignFramesCheckbox ? alignFramesCheckbox.checked : false;

    // Check if object with same name already exists in tempBatch or pendingObjects
    // If it exists in tempBatch (current upload batch), reuse it to accumulate frames
    // If it exists in pendingObjects (from previous upload), replace it
    const existingTempIndex = tempBatch.findIndex(obj => obj.name === targetObjectName);
    let targetObject;

    if (existingTempIndex >= 0) {
        // Reuse existing object from current batch to accumulate frames
        targetObject = tempBatch[existingTempIndex];
    } else {
        // Check if object exists in pendingObjects (from previous upload) and remove it
        const existingGlobalIndex = pendingObjects.findIndex(obj => obj.name === targetObjectName);
        if (existingGlobalIndex >= 0) {
            pendingObjects.splice(existingGlobalIndex, 1);
        }

        // Create new object and add to tempBatch
        targetObject = { name: targetObjectName, frames: [] };
        tempBatch.push(targetObject);
    }

    const isTrajectory = (loadAsFramesCheckbox.checked ||
        targetObject.frames.length > 0 ||
        models.length > 1);

    // WHAT THE CRYSTAL BROUGHT, DROPPED BEFORE ANYTHING SEES IT. A buffer salt
    // or a cryoprotectant is a real residue in the file and not a part of the
    // molecule; drawn beside the one ligand that matters it has the same
    // weight. Filtered at the ATOM list, like the ligand switch below it, so
    // nothing downstream - positions, bonds, the sequence panel, picking -
    // ever learns they were there. Switch it off and they all come back.
    // See CRYSTAL_ADDITIVES in src/io/parse.js for what is on the list and, more
    // importantly, what is deliberately not.
    function maybeFilterAdditives(atoms) {
        if (window.viewerConfig?.ui?.filterAdditives === false) return atoms;
        const drop = window.CRYSTAL_ADDITIVES;
        if (!drop || !drop.size) return atoms;
        // ...AND THE IONS THERE ARE HUNDREDS OF. A single magnesium is an
        // active site; 4UG0's 239 are the mortar a ribosome is built with.
        // Counted per RESIDUE, and only for single-atom ones - see
        // CROWD_ION_COUNT in src/io/parse.js.
        const crowd = window.CROWD_ION_COUNT || 20;
        const per = new Map();          // code -> { res, mono }
        let runKey = null; let runCode = null; let runLen = 0;
        const flush = () => {
            if (runCode === null) return;
            let e = per.get(runCode);
            if (!e) { e = { res: 0, mono: true }; per.set(runCode, e); }
            e.res++;
            if (runLen > 1) e.mono = false;
        };
        for (const a of atoms) {
            if (!a || a.record !== 'HETATM') continue;
            const key = a.chain + ':' + a.resSeq + ':' + a.resName;
            if (key !== runKey) { flush(); runKey = key; runCode = a.resName; runLen = 0; }
            runLen++;
        }
        flush();
        const crowded = new Set();
        for (const [code, e] of per) {
            if (e.mono && e.res > crowd) crowded.add(code);
        }
        let n = 0;
        const kept = atoms.filter((a) => {
            if (!a || a.record !== 'HETATM') return true;
            if (!drop.has(a.resName) && !crowded.has(a.resName)) return true;
            n++;
            return false;
        });
        return n ? kept : atoms;
    }

    function maybeFilterLigands(atoms) {
        const shouldLoadLigands = window.viewerConfig?.ui?.loadLigands ?? false;
        if (shouldLoadLigands) return atoms;

        // Use modresMap and chemCompMap from parent scope (from parse results)
        // Group positions by residue to check for structural characteristics
        const residueMap = new Map();
        // Grouped by RUN, not by rebuilding the key for every atom - see
        // convertParsedToFrameData in src/io/parse.js, which groups the same way and
        // explains why.
        let runChain = null, runSeq = null, runName = null, residue = null;
        for (const atom of atoms) {
            if (!atom) continue;
            if (residue === null || atom.chain !== runChain
                || atom.resSeq !== runSeq || atom.resName !== runName) {
                const resKey = `${atom.chain}:${atom.resSeq}:${atom.resName}`;
                residue = residueMap.get(resKey);
                if (!residue) {
                    residue = {
                        resName: atom.resName,
                        record: atom.record,
                        chain: atom.chain,
                        resSeq: atom.resSeq,
                        atoms: []
                    };
                    residueMap.set(resKey, residue);
                }
                runChain = atom.chain; runSeq = atom.resSeq; runName = atom.resName;
            }
            residue.atoms.push(atom);
        }

        // Convert residueMap to array for connectivity checks
        const allResidues = Array.from(residueMap.values());

        // Grouped by chain in file order - see inFileChainOrder
        inFileChainOrder(allResidues);

        // Use the same classification logic as convertParsedToFrameData
        // to ensure consistency (with connectivity checks)
        const result = atoms.filter(a => {
            if (!a) return false;
            // ATOM records are always kept (standard protein/nucleic)
            if (a.record !== 'HETATM') return true;

            // For HETATM: check if it's a real amino acid or nucleic acid
            const resKey = `${a.chain}:${a.resSeq}:${a.resName}`;
            const residue = residueMap.get(resKey);
            if (!residue) return false;

            // Use the unified classification functions from src/io/parse.js with connectivity checks
            const is_protein = isRealAminoAcid(residue, modresMap, chemCompMap, allResidues);
            const nucleicType = isRealNucleicAcid(residue, modresMap, chemCompMap, allResidues);

            // Keep if it's a real protein or nucleic acid, filter out if it's a ligand
            return is_protein || (nucleicType !== null);
        });


        return result;
    }

    // ========================================================================
    // STEP 1: Load all frames into memory
    // ========================================================================
    const rawFrames = [];
    let previousBonds = undefined; // Track bonds for change detection
    // 🔴 THE MODELS OF ONE FILE ARE ALWAYS FRAMES OF ONE OBJECT.
    //
    // "Load as Frames" answers a question about FILES - do several structures
    // become one object with frames, or one object each - and it used to
    // answer a second question with the same tick: whether the MODELS inside a
    // single file were split into `NAME_model_2`, `NAME_model_3` and so on.
    // That was survivable while the box was ticked by default. It is not now
    // that it is not: dropping ONE 20-model NMR ensemble would come back as
    // twenty objects, which is nothing the reader asked for and has nothing to
    // do with how many files they dropped.
    //
    // `isTrajectory` above already reads `models.length > 1` on its own, so
    // the two halves of the old behaviour disagreed with each other anyway.
    for (let i = 0; i < models.length; i++) {

        // ONLY THE PAE NEEDS THIS, so only build it when there is a PAE.
        //
        // Everything down to the end of this block exists to produce
        // originalIsLigandPosition, and that is read in exactly one place -
        // the `if (paeData)` branch below - to line a PAE matrix up with the
        // positions it was computed for. Building it unconditionally means a
        // SECOND full convertParsedToFrameData over every atom, plus a residue
        // map and a per-position classification, for every structure whether
        // it has a PAE or not.
        //
        // On 3J3Q that is 2.7 s of a 13 s load: convertParsedToFrameData
        // measured 5.5 s across both call sites against 2.8 s for the one that
        // feeds the drawing.
        let originalFrameData = null;
        const originalIsLigandPosition = [];
        if (paeData) {
            // Convert original model to identify which positions are ligands
            // This is needed to filter PAE matrix correctly
            // We need to identify ligands in the ORIGINAL model to map PAE positions correctly
            // IMPORTANT: includeAllResidues=true ensures ALL positions are included to match PAE matrix size
            originalFrameData = convertParsedToFrameData(models[i], modresMap, chemCompMap, true, conectMap, structConn, chemCompBondMap);

            // Build position map from original model for classification
            const originalResidueMap = new Map();
            for (const atom of models[i]) {
                if (!atom || atom.resName === 'HOH') continue;
                const resKey = `${atom.chain}:${atom.resSeq}:${atom.resName}`;
                if (!originalResidueMap.has(resKey)) {
                    originalResidueMap.set(resKey, {
                        resName: atom.resName,
                        record: atom.record,
                        chain: atom.chain,
                        resSeq: atom.resSeq,
                        atoms: []
                    });
                }
                originalResidueMap.get(resKey).atoms.push(atom);
            }

            // Convert to array for connectivity checks
            const originalAllResidues = Array.from(originalResidueMap.values());
            inFileChainOrder(originalAllResidues);

            // Map each position in originalFrameData to its corresponding position and check if it's a ligand
            

            // Cache classification results per position to avoid re-classifying the same position
            const residueClassificationCache = new Map(); // resKey -> {is_protein, nucleicType}

            if (originalFrameData.position_types && originalFrameData.position_names && originalFrameData.residue_numbers) {
                for (let idx = 0; idx < originalFrameData.position_types.length; idx++) {
                    const positionType = originalFrameData.position_types[idx];
                    const resName = originalFrameData.position_names[idx];
                    const resSeq = originalFrameData.residue_numbers[idx];
                    const chain = originalFrameData.chains ? originalFrameData.chains[idx] : '';

                    // Find the position in the original model
                    const resKey = chain + ':' + resSeq + ':' + resName;
                    const residue = originalResidueMap.get(resKey);

                    if (residue) {
                        // Check cache first to avoid re-classifying the same position
                        let classification = residueClassificationCache.get(resKey);
                        if (!classification) {
                            // Use the same classification logic as maybeFilterLigands (with connectivity checks)
                            const is_protein = isRealAminoAcid(residue, modresMap, chemCompMap, originalAllResidues);
                            const nucleicType = isRealNucleicAcid(residue, modresMap, chemCompMap, originalAllResidues);

                            // Cache the result
                            classification = { is_protein, nucleicType };
                            residueClassificationCache.set(resKey, classification);
                        }

                        // It's a ligand if it's NOT protein AND NOT nucleic acid
                        originalIsLigandPosition.push(!classification.is_protein && classification.nucleicType === null);
                    } else {
                        // If we can't find the residue, use the position type as fallback
                        originalIsLigandPosition.push(positionType === 'L');
                    }
                }
            } else {
                // Fallback: use position_types if available
                originalIsLigandPosition.push(...(originalFrameData.position_types ?
                    originalFrameData.position_types.map(type => type === 'L') :
                    Array(originalFrameData.coords.length).fill(false)));
            }
        }

        // Filter ligands from model
        setStage('Grouping residues');
        // ...but only where there is something to wait for: a trajectory runs
        // this loop once per model, and a model can be 0.1 ms of work against a
        // 4 ms clamped timer. See yieldIfBusy in src/io/parse.js.
        await yieldIfBusy();
        const model = maybeFilterLigands(maybeFilterAdditives(models[i]));

        // Convert parsed atoms to frame data
        // Pass conectMap (PDB) and structConn (CIF) for bond resolution
        setStage('Building positions');
        await yieldIfBusy();
        let frameData = await convertParsedToFrameDataAsync(
            model,
            modresMap,
            chemCompMap,
            false, // includeAllResidues = false (normal mode)
            conectMap,
            structConn,
            chemCompBondMap
        );
        setStage('Preparing frames');
        if (frameData.coords.length === 0) continue;

        // Store PAE data
        if (paeData) {
            // Check if ligands should be filtered (loadLigands=false means ignoreLigands=true)
            const loadLigands = window.viewerConfig && window.viewerConfig.ui?.loadLigands !== undefined
                ? window.viewerConfig.ui.loadLigands
                : true; // Default to loading ligands
            const ignoreLigands = !loadLigands;

            if (ignoreLigands && originalIsLigandPosition.length > 0) {
                // PAE matrix indices map directly to position indices in originalFrameData
                // We need to filter out ligand positions from the PAE matrix

                // Count total ligands identified

                // Determine dimensions
                const isFlat = !!paeData.buffer;
                const n = isFlat ? Math.sqrt(paeData.length) : paeData.length;
                const m = originalIsLigandPosition.length;

                // First, check if PAE size matches originalFrameData size
                if (n === m) {
                    // Sizes match - PAE includes all positions, filter out ligands
                    frameData.pae = filterPAEForLigands(paeData, originalIsLigandPosition);
                } else if (n < m) {
                    // PAE is smaller - it might already exclude ligands, but we need to verify
                    // Count how many ligands are in the first n positions
                    let ligandCountInPAERange = 0;
                    for (let i = 0; i < n; i++) {
                        if (originalIsLigandPosition[i]) {
                            ligandCountInPAERange++;
                        }
                    }

                    if (ligandCountInPAERange > 0) {
                        // PAE includes some ligands in its range, filter them out
                        // Create a truncated ligand position array for the PAE range
                        const truncatedLigandPositions = originalIsLigandPosition.slice(0, n);
                        frameData.pae = filterPAEForLigands(paeData, truncatedLigandPositions);
                    } else {
                        // No ligands in PAE range - PAE already excludes ligands, use as-is
                        frameData.pae = isFlat ? paeData.slice() : paeData.map(row => [...row]);
                    }
                } else {
                    // PAE is larger - truncate to match originalFrameData size, then filter
                    console.warn(`PAE matrix size (${n}) is larger than frame data size (${m}). Truncating and filtering...`);

                    if (isFlat) {
                        // Truncate flat array to m x m
                        const truncated = new paeData.constructor(m * m);
                        for (let i = 0; i < m; i++) {
                            for (let j = 0; j < m; j++) {
                                truncated[i * m + j] = paeData[i * n + j];
                            }
                        }
                        frameData.pae = filterPAEForLigands(truncated, originalIsLigandPosition);
                    } else {
                        const truncatedPae = paeData.slice(0, m).map(row =>
                            row.slice(0, m)
                        );
                        frameData.pae = filterPAEForLigands(truncatedPae, originalIsLigandPosition);
                    }
                }
            } else {
                frameData.pae = (paeData && paeData.buffer) ? paeData.slice() : paeData.map(row => [...row]);
            }
        } else {
            frameData.pae = null;
        }

        // Extract ligand bonds from the model (per-frame with change detection)
        // Only include bonds in frameObj if they differ from previous frame
        let bonds = undefined;

        // Check if explicit bonds were already parsed and returned in frameData
        if (frameData.bonds && frameData.bonds.length > 0) {
            // This frame has explicit bonds defined
            bonds = frameData.bonds;
        } else if (i === 0) {
            // Only compute fallback bonds for frame 0 (will be inherited by other frames)
            const hasLigands = frameData.position_types && frameData.position_types.some(type => type === 'L');

            if (hasLigands) {
                // Fallback: Extract bonds using distance-based method
                const extractedBonds = extractLigandBondsFromAtoms(model, frameData);
                if (extractedBonds && extractedBonds.length > 0) {
                    bonds = extractedBonds;
                }
            }
            // If no ligands, silently skip bond extraction
        }
        // For frames > 0 without explicit bonds: undefined = inherit from frame 0 in viewer

        // Deep copy frame data
        const frameObj = {
            coords: frameData.coords.map(c => [...c]),
            chains: frameData.chains ? [...frameData.chains] : undefined,
            position_types: frameData.position_types ? [...frameData.position_types] : undefined,
            plddts: frameData.plddts ? [...frameData.plddts] : undefined,
            position_names: frameData.position_names ? [...frameData.position_names] : undefined,
            // 🔴 THE FILE'S OWN DISULFIDES, BY RESIDUE, and named here because
            // this copy is field by field: a field nobody writes down is
            // silently dropped, which is the trap this file keeps falling into
            // (see _remapObjectState's note, and extractedFrame). Without this
            // line the renderer never learns the file declared any, falls back
            // to its 2.5 A distance rule, and the count flickers frame to
            // frame on anything that moves.
            disulfideResidues: frameData.disulfideResidues
                ? frameData.disulfideResidues.map((q) => [...q]) : undefined,
            // ...and the file's other covalent links - [resA, resB, atomA,
            // atomB] - named here for exactly the reason above it: this copy is
            // field by field, so a field nobody writes down is dropped without
            // a word, and the renderer would never learn the haem is bonded to
            // anything.
            covalentLinks: frameData.covalentLinks
                ? frameData.covalentLinks.map((q) => [...q]) : undefined,
            // A LIGAND ATOM'S OWN NAME AND ELEMENT, present only where the file
            // had a ligand in it. The element is what colour-by-element reads;
            // the name is what the atom is called.
            position_elements: frameData.position_elements ? [...frameData.position_elements] : undefined,
            residue_numbers: frameData.residue_numbers ? [...frameData.residue_numbers] : undefined,
            pae: frameData.pae,
            // Carried by REFERENCE, not copied. This is a read-only table of
            // typed arrays, rebuilt from scratch on every parse and never
            // mutated, so copying it would double the memory to no end. It has
            // to be listed here at all because this object is assembled field by
            // field - anything not named is silently dropped, which is how side
            // chains came to be captured, stored and then lost before the
            // renderer ever saw them.
            //
            // Coefficients are relative to the residue's own backbone frame, so
            // the re-centring that happens to coords below does not touch them.
            sidechains: frameData.sidechains,
            // WHERE THIS FRAME CAME FROM. Loading a folder of predictions as
            // frames used to lose which file each one was: the object took one
            // name and the frames were numbered. The strip shows this beside
            // the frame counter, so a frame you are looking at can be named.
            // A multi-model file adds the model's own number, since the file
            // name alone would say the same thing for every frame in it.
            name: models.length > 1 ? `${name} #${i + 1}` : name
        };

        // Only include bond data if it differs from previous frame (optimization)
        // Compare current bonds with previous frame's bonds
        const bondsChanged = (i === 0) || // Always include for first frame
            (bonds !== undefined && bonds !== previousBonds);

        if (bondsChanged && bonds !== undefined) {
            frameObj.bonds = bonds;
        }
        // If bonds haven't changed, omit from frameObj - viewer will inherit

        // Track bonds for next iteration
        if (bonds !== undefined) {
            previousBonds = bonds;
        }

        rawFrames.push(frameObj);
    }


    if (rawFrames.length === 0) {
        setStatus(`Warning: Found models, but no backbone atoms in ${name}.`, true);
        return 0;
    }

    // ========================================================================
    // STEP 2: Align each new frame to the first frame (if alignment is enabled)
    // ========================================================================
    // When loading as frames, targetObject.frames already contains previous frames
    // We need to align new frames (rawFrames) to the first frame in targetObject.frames
    if (isTrajectory && shouldAlign) {
        // Determine reference frame: first frame in targetObject (if exists) or first in rawFrames
        const referenceFrames = targetObject.frames.length > 0 ? targetObject.frames : rawFrames;
        const firstFrame = referenceFrames[0];

        if (firstFrame && rawFrames.length > 0) {
            // WHICH CHAIN TO ALIGN ON. The Align chain field, when it names one
            // the structure has; otherwise the first chain in the reference
            // frame, which is what this always did.
            //
            // A name that is not there is SAID, not silently ignored: asking to
            // align on B and getting A without being told is the kind of thing
            // that is only noticed much later, in a figure.
            let alignmentChainId = null;
            const wanted = (document.getElementById('alignChainInput')?.value || '').trim();
            if (wanted && firstFrame.chains) {
                if (firstFrame.chains.includes(wanted)) {
                    alignmentChainId = wanted;
                } else {
                    // ...case-insensitively too, since chain ids are usually
                    // typed in whatever case is to hand
                    const hit = firstFrame.chains.find((c) => c
                        && c.toUpperCase() === wanted.toUpperCase());
                    if (hit) alignmentChainId = hit;
                }
                if (alignmentChainId === null) {
                    setStatus(`No chain "${wanted}" in ${targetObjectName} - aligning on `
                        + `the first chain instead.`, true);
                }
            }
            if (alignmentChainId === null
                && firstFrame.chains && firstFrame.chains.length > 0) {
                // Find first non-empty chain ID
                for (let j = 0; j < firstFrame.chains.length; j++) {
                    const chainId = firstFrame.chains[j];
                    if (chainId && chainId.trim() !== '') {
                        alignmentChainId = chainId;
                        break;
                    }
                }
            }

            // Extract alignment coordinates from reference frame (first frame)
            const firstFrameAlignCoords = [];
            if (alignmentChainId !== null) {
                for (let j = 0; j < firstFrame.coords.length; j++) {
                    if (firstFrame.chains && firstFrame.chains[j] === alignmentChainId) {
                        firstFrameAlignCoords.push([...firstFrame.coords[j]]); // Copy array
                    }
                }
            } else {
                // No chain information - use all positions from reference frame
                for (let j = 0; j < firstFrame.coords.length; j++) {
                    firstFrameAlignCoords.push([...firstFrame.coords[j]]); // Copy array
                }
            }

            // Align each new frame in rawFrames to the reference frame
            for (let i = 0; i < rawFrames.length; i++) {
                const currFrame = rawFrames[i];

                // Extract alignment coordinates from current frame
                const currFrameAlignCoords = [];
                if (alignmentChainId !== null) {
                    for (let j = 0; j < currFrame.coords.length; j++) {
                        if (currFrame.chains && currFrame.chains[j] === alignmentChainId) {
                            currFrameAlignCoords.push([...currFrame.coords[j]]); // Copy array
                        }
                    }
                } else {
                    // No chain information - use all positions
                    for (let j = 0; j < currFrame.coords.length; j++) {
                        currFrameAlignCoords.push([...currFrame.coords[j]]); // Copy array
                    }
                }

                // Only align if we have matching coordinate counts
                if (firstFrameAlignCoords.length > 0 &&
                    currFrameAlignCoords.length > 0 &&
                    firstFrameAlignCoords.length === currFrameAlignCoords.length) {
                    try {
                        // Align current frame to reference frame
                        const alignedCoords = align_a_to_b(
                            currFrame.coords,           // All coordinates of current frame
                            currFrameAlignCoords,       // Alignment subset of current frame
                            firstFrameAlignCoords       // Alignment subset of reference frame
                        );

                        // Update all coordinates in the frame
                        for (let k = 0; k < currFrame.coords.length; k++) {
                            currFrame.coords[k][0] = alignedCoords[k][0];
                            currFrame.coords[k][1] = alignedCoords[k][1];
                            currFrame.coords[k][2] = alignedCoords[k][2];
                        }
                    } catch (e) {
                        console.error(`Alignment failed for frame ${targetObject.frames.length + i + 1} of ${targetObjectName}:`, e);
                        setStatus(
                            `Warning: Alignment failed for frame ${targetObject.frames.length + i + 1} in ${targetObjectName}. See console.`,
                            true
                        );
                    }
                } else if (firstFrameAlignCoords.length !== currFrameAlignCoords.length) {
                    // Chain length mismatch - log warning
                    console.warn(
                        `Alignment skipped for frame ${targetObject.frames.length + i + 1} of ${targetObjectName}: ` +
                        `chain length mismatch (reference: ${firstFrameAlignCoords.length}, frame: ${currFrameAlignCoords.length})`
                    );
                }
            }
        }
    }

    // ========================================================================
    // STEP 3: NOTHING. FRAMES KEEP THE COORDINATES THEIR FILE GAVE THEM.
    // ========================================================================
    // There was a centring here, and it moved every frame so that its first
    // chain's centroid sat on the reference frame's - the object's own first
    // frame, or the first of the batch. It was for DRIFT: frame 30 of a
    // trajectory that has wandered off, put back beside frame 0.
    //
    // 🔴 IT ONLY EVER RAN WITH ALIGN FRAMES OFF, WHICH IS THE ONE STATE THAT
    // ASKS FOR NOTHING TO MOVE. With the switch on, STEP 2 has already placed
    // every frame by Kabsch - the rotation AND the translation - so the block
    // took a zero offset and did nothing; with it off, it translated each
    // frame onto the first one's centre. Reported exactly that way: "when I
    // disable this, frames are still being aligned, or at least being centred
    // to match the first frame". A switch whose OFF position still moves the
    // structure halfway is worse than no switch.
    //
    // So the drift removal is gone rather than gated: gated on the switch it
    // is unreachable code, since the only state it fires in is the one the
    // switch turns off. Align Frames is the whole of "put these frames on top
    // of each other"; off means the file's own coordinates, which is also what
    // makes an unaligned trajectory show the drift it actually has.
    // The camera still frames each object on its own centre
    // (_recomputeObjectStats), so a structure far from the origin is drawn
    // where it always was.

    // ========================================================================
    // STEP 4: Add processed frames to targetObject
    // ========================================================================
    for (const rawFrame of rawFrames) {
        targetObject.frames.push(rawFrame);
        framesAdded++;
    }

    if (framesAdded === 0) {
        setStatus(`Warning: Found models, but no backbone atoms in ${name}.`, true);
    }

    return framesAdded;
}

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

function applyPendingObjects() {
    const viewerContainer = document.getElementById('viewer-container');
    const topPanelContainer = document.getElementById('sequence-viewer-container');
    const objectSelect = document.getElementById('objectSelect');
    const r = viewerApi?.renderer;

    if (!viewerApi || pendingObjects.length === 0) {
        if (viewerContainer) viewerContainer.style.display = 'none';
        setStatus(readyStatus());
        return;
    }

    const snapshot = r ? {
        object: r.currentObjectName,
        frame: (typeof r.currentFrame === 'number') ? r.currentFrame : null
    } : null;

    const existing = new Set(Object.keys(r?.objectsData || {}));
    const newNames = [];

    if (r) r._batchLoading = true;

    for (const obj of pendingObjects) {
        if (!obj || !obj.frames || obj.frames.length === 0) continue;

        // ...AND ONLY THE ONES THIS LOAD BROUGHT. `pendingObjects` accumulates
        // across loads and is only emptied by Clear All, so this loop rebuilt
        // EVERY object already in the viewer on every load - dropping what each
        // one remembered: its hidden backbone, its side chains, its bases, its
        // forced SSE, its colours, its contacts. Colour a residue, load a
        // second file, and the colour was gone.
        //
        // An object already put into the renderer is left alone. A re-FETCH
        // replaces its pending entry with a fresh one (see the splice where a
        // batch is queued), so it is unmarked and IS rebuilt - which is what
        // "always replace to avoid mixing data" was for.
        if (obj._appliedToRenderer && existing.has(obj.name)) {
            newNames.push(obj.name);
            continue;
        }

        // Always replace objects with the same name to avoid mixing data
        if (existing.has(obj.name)) {
            if (r.objectSelect) {
                const option = r.objectSelect.querySelector(`option[value="${obj.name}"]`);
                if (option) option.remove();
            }
            if (objectSelect) {
                const option = objectSelect.querySelector(`option[value="${obj.name}"]`);
                if (option) option.remove();
            }
            if (r.objectsData[obj.name]) {
                delete r.objectsData[obj.name];
            }
            existing.delete(obj.name);
        }

        // Create and feed frames (new or replaced)
        r.addObject(obj.name);
        obj._appliedToRenderer = true;
        newNames.push(obj.name);
        for (const frame of obj.frames) {
            r.addFrame(frame, obj.name);
        }

        // Set MSA data (replacing any existing MSA)
        if (r && obj.msa && r.objectsData[obj.name]) {
            r.objectsData[obj.name].msa = obj.msa;
        }

        // Set contacts data (replacing any existing contacts)
        if (r && obj.contacts && r.objectsData[obj.name]) {
            r.objectsData[obj.name].contacts = obj.contacts;
            // Invalidate segment cache so contacts are regenerated
            r.cachedSegmentIndices = null;
            // Trigger re-render to show contacts
            if (r.currentObjectName === obj.name) {
                const currentFrame = r.currentFrame;
                r.setFrame(currentFrame);
            }
        }
    }

    if (pendingObjects.length > 0) {
        // Ensure canvas dimensions are set before showing container to prevent ResizeObserver render
        const canvasContainer = viewerContainer?.querySelector('#canvasContainer');
        const canvas = viewerContainer?.querySelector('#canvas');
        if (canvasContainer && canvas && r) {
            // Set explicit dimensions to prevent ResizeObserver from detecting a size change
            const computed = window.getComputedStyle(canvasContainer);
            const width = parseInt(computed.width) || 600;
            const height = parseInt(computed.height) || 600;
            if (width > 0 && height > 0) {
                canvas.style.width = width + 'px';
                canvas.style.height = height + 'px';
                // SAME DPR POLICY as core/mol.js's canvas setup, and the two
                // must stay in step or the app sizes for one resolution and the
                // renderer draws at another.
                //
                // THE 1.5x CAP IS GONE. It bought performance by drawing fewer
                // pixels than the display has - on a 2x screen a 598px canvas
                // got an 897px backing store and the result was resampled up,
                // which is exactly the softness it looks like. That trade was
                // worth making when every frame was a full canvas repaint; it
                // is the wrong way round now that the GPU path draws a frame in
                // a couple of milliseconds and paint is not the bottleneck.
                // window.canvasDPR still overrides, so window.canvasDPR = 1.5
                // puts the old behaviour back without a rebuild.
                const dpr = window.canvasDPR !== undefined
                    ? window.canvasDPR : (window.devicePixelRatio || 1);
                canvas.width = width * dpr;
                canvas.height = height * dpr;
                const ctx = canvas.getContext('2d');
                ctx.scale(dpr, dpr);
                r._updateCanvasDimensions?.();
            }
        }
        if (viewerContainer) viewerContainer.style.display = 'flex';
        if (topPanelContainer) topPanelContainer.style.display = 'block';
    }

    if (r) r._batchLoading = false;

    if (newNames.length > 0) {
        // THE FILE JUST DROPPED, which on this path is the last of them - a
        // drop is a request to look at what was dropped, whatever is already
        // on the page. Choosing by frame count was tried here too and declined
        // with the notebook's; see parts/ui.js for the reasoning and what the
        // attempt turned up.
        const show = newNames[newNames.length - 1];
        if (r?._switchToObject) r._switchToObject(show);
        tubeByDefaultIfBig(r, show);
        dropToTubeIfCartoonWontFit(r);
        // a new object is a new depth range, and loading one does not go
        // through the object dropdown's change event
        setTimeout(syncClipPanelToObject, 0);
        if (r?.objectSelect) r.objectSelect.value = show;
        if (objectSelect) objectSelect.value = show;
        if (r?.updateHeatmapPanelVisibility) r.updateHeatmapPanelVisibility();
        if (r?.updateScatterContainerVisibility) r.updateScatterContainerVisibility();
        if (typeof updateObjectNavigationButtons === 'function') updateObjectNavigationButtons();
        if (window.SEQ?.clearPreview) window.SEQ.clearPreview();
        // Re-run the Ortho slider now the object is in and switched to. Focal
        // length is scaled by the object's size, which is only known once it is
        // loaded, and the switch above restores that object's own viewerState -
        // so this has to come last or it gets overwritten.
        if (r?.orthoSlider) r.orthoSlider.dispatchEvent(new Event('input'));
        if (typeof window !== 'undefined' && window.SEQ && (window.SEQ.buildViewDeferred || window.SEQ.buildView)) {
            (window.SEQ.buildViewDeferred || window.SEQ.buildView)();
        }
        if (window.updateMSAChainSelectorIndex) window.updateMSAChainSelectorIndex();
        if (window.updateMSAContainerVisibility) window.updateMSAContainerVisibility();
        if (r?.updateUIControls) r.updateUIControls();
        updateFrameNameLabel();

        // Load frame and apply best view rotation WITHOUT intermediate renders
        if (r?.setFrame) {
            r.setFrame(0, true); // Load frame, skip intermediate render
        }
        if (typeof applyBestViewRotation === 'function') applyBestViewRotation(false); // Will render once
    } else if (snapshot?.object && r?.objectsData?.[snapshot.object]) {
        // No new objects: restore the previous object/frame
        if (r?._switchToObject) r._switchToObject(snapshot.object);
        if (typeof snapshot.frame === 'number' && r?.setFrame) r.setFrame(snapshot.frame);
        if (r?.render) r.render();
        if (r?.objectSelect) r.objectSelect.value = snapshot.object;
        if (objectSelect) objectSelect.value = snapshot.object;
        if (r?.updateHeatmapPanelVisibility) r.updateHeatmapPanelVisibility();
        if (typeof updateObjectNavigationButtons === 'function') updateObjectNavigationButtons();
        if (window.SEQ?.clearPreview) window.SEQ.clearPreview();
        if (typeof window !== 'undefined' && window.SEQ && (window.SEQ.buildViewDeferred || window.SEQ.buildView)) {
            (window.SEQ.buildViewDeferred || window.SEQ.buildView)();
        }
        if (window.updateMSAChainSelectorIndex) window.updateMSAChainSelectorIndex();
        if (window.updateMSAContainerVisibility) window.updateMSAContainerVisibility();
    } else {
        setStatus("Error: No valid structures were loaded to display.", true);
        if (viewerContainer) viewerContainer.style.display = 'none';
    }
}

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

