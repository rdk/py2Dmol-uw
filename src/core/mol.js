// ============================================================================
// src/core/mol.js
// ---------------
// AI Context: CORE PSEUDO3DRENDERER CLASS & VIEWER INITIALIZER
// Constants/palettes/normalizeConfig live in src/core/mol_config.js;
// rotation & projection methods live in src/parts/projection.js.
// ============================================================================
// INVARIANT: PARTS OF Pseudo3DRenderer THAT LIVE IN SIBLING FILES A part file pushes `{name, proto, statics}` onto window.py2dmolMolParts...
// Full note: docs/INCIDENT_HISTORIES.md#mol-l1303-parts-of-pseudo3drenderer-th
function installMolParts(Cls) {
    const parts = (typeof window !== 'undefined' && window.py2dmolMolParts) || [];
    if (parts._cachedProtoDesc && parts._sealed) {
        Object.defineProperties(Cls.prototype, parts._cachedProtoDesc);
        const statics = parts._cachedMolStatics;
        for (let i = 0; i < statics.length; i++) {
            Object.defineProperties(Cls, statics[i]);
        }
        return null;
    }
    const from = new Map();
    const entries = [];
    const protoDesc = {};
    const staticsList = [];
    for (const part of parts) {
        for (const [name, desc] of
            Object.entries(Object.getOwnPropertyDescriptors(part.proto || {}))) {
            if (from.has(name)) {
                throw new Error(`two viewer-mol parts define ${name}:`
                    + ` ${from.get(name)} and ${part.name}`);
            }
            from.set(name, part.name);
            Object.defineProperty(Cls.prototype, name, desc);
            protoDesc[name] = desc;
            entries.push([name, desc]);
        }
        if (part.statics) {
            const sd = Object.getOwnPropertyDescriptors(part.statics);
            Object.defineProperties(Cls, sd);
            staticsList.push(sd);
        }
    }
    if (!parts._sealed) {
        parts._sealed = true;
        parts.push = (p) => {
            throw new Error(`the viewer-mol part "${p && p.name}" loaded after the`
                + ' first viewer was created, so its methods would be missing from'
                + ' it - move its <script> above core/mol.js (and remember the'
                + ' notebook PREPENDS, so its order there is reversed)');
        };
    }
    parts._cachedMolEntries = entries;
    parts._cachedProtoDesc = protoDesc;
    parts._cachedMolStatics = staticsList;
    return from;
}

let _cachedRendererCls = null;
let _cachedRendererParts = null;

function initializePy2DmolViewer(containerElement, viewerId) {
    const _molParts = (typeof window !== 'undefined' && window.py2dmolMolParts) || null;
    if (!_cachedRendererCls || _cachedRendererParts !== _molParts || (_molParts && !_molParts._sealed)) {

    // ============================================================================
    // PSEUDO-3D RENDERER
    // ============================================================================
    class Pseudo3DRenderer {
        constructor(canvas, viewerConfig) {
            this.canvas = canvas;
            this.ctx = canvas.getContext('2d');

            // Store screen positions of positions for fast highlight drawing
            // Array of {x, y, radius} for each position index, updated during render()
            // Used by sequence viewer to draw highlights on overlay canvas
            this.positionScreenPositions = null;

            // Unified cutoff for performance optimizations (inertia, caching, grid-based shadows)
            this.LARGE_MOLECULE_CUTOFF = 1000;

            // Store display dimensions (CSS size) for calculations
            // Internal resolution is scaled by devicePixelRatio, but we work in display pixels
            // Initialize cached dimensions (will be updated on resize)
            this.displayWidth = parseInt(canvas.style.width) || canvas.width;
            this.displayHeight = parseInt(canvas.style.height) || canvas.height;

            // Store viewer-specific config on instance for reliable access in methods
            // Use provided config or fallback to window.viewerConfig
            const config = viewerConfig || normalizeConfig(window.viewerConfig);
            this.config = config;

            // Update global viewerConfig for backward compatibility
            window.viewerConfig = config;

            // Current render state
            this.coords = []; // This is now an array of Vec3 objects
            // WHICH OBJECTS THE CAMERA HAS ALREADY BEEN FRAMED FOR. A merge
            // re-frames for an object that is new to it and holds still for
            // one being switched back on - see _applyShownObjects.
            this._framedObjects = new Set();
            this.plddts = [];
            this.chains = [];
            this.positionTypes = [];
            this.entropy = undefined; // Entropy vector mapped to structure positions

            // Viewer state - Color mode: auto, chain, rainbow, plddt, DeepMind, entropy, or custom
            const validModes = getAllValidColorModes();
            this.colorMode = (config.color?.mode && validModes.includes(config.color.mode)) ? config.color.mode : 'auto';
            // Ensure it's always valid
            if (!this.colorMode || !validModes.includes(this.colorMode)) {
                this.colorMode = 'auto';
            }

            // What 'auto' resolves to (calculated when data loads)
            this.resolvedAutoColor = 'rainbow';

            // Unified viewer state (rotation, zoom, perspective, center/extent, frame)
            this.viewerState = {
                rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                zoom: 1.0,
                // seeded from the control, not hardcoded: a new object must not
                // silently discard the ortho setting the viewer is already on
                ortho: this._orthoSetting(),
                focalLength: 200.0,
                center: null,
                extent: null,
                extentAspect: null,
                currentFrame: -1
            };

            // Render style: 'tube' (default segment pipeline below) or 'cartoon'
            // (secondary-structure cartoon; draw stage delegated to cartoon/geom.js)
            const _st = config.rendering?.style;
            let _style = (_st === 'cartoon') ? 'cartoon' : 'tube';
            if (_style === 'cartoon' && !window.py2dmolCartoon) {
                // The plugin may simply not have been loaded yet (index.html
                // loads it after this file). Fall back to ribbon so the dropdown
                // never labels a ribbon "Cartoon", and take the requested style
                // as soon as the plugin announces itself. setStyle applies the
                // preset, so nothing is lost by deferring.
                this._pendingStyle = _style;
                _style = 'tube';
                const onCartoonLoaded = () => {
                    if (this._disposed) return;
                    const want = this._pendingStyle;
                    this._pendingStyle = null;
                    if (want) this.setStyle(want);
                };
                window.addEventListener('py2dmol_cartoon_loaded', onCartoonLoaded, { once: true });
                this._onDispose(() => window.removeEventListener('py2dmol_cartoon_loaded', onCartoonLoaded));
            }
            this.style = _style;
            // Richardson is the cartoon draw path with a per-SS profile preset.
            // ...set properly a few lines down, once stylePreset is resolved.
            // It used to be decided HERE, by whether the config NAMED the
            // preset - while stylePreset below defaults to richardson when it
            // does not. So a viewer built with style:'cartoon' and no preset
            // reported stylePreset 'richardson' and drew none of it: every
            // fallback in this constructor asks cartoonRichardson, and it was
            // false. py2Dmol.view(style='cartoon') has never been Richardson.
            this.cartoonRichardson = false;
            // Preset LABEL for the GUI dropdown; the concrete values arrive
            // as normal settings, so this only names them.
            // 'ribbon' (plain cartoon) is the default, and the only other
            // values are 'richardson' and '3d'. This used to fall back to
            // 'custom', a preset that was removed - leaving the dropdown with a
            // value it does not list.
            const _p = config.rendering?.preset;
            this.stylePreset = (_p === '3d' || _p === 'ribbon') ? _p : 'richardson';
            // ...and the flag follows the RESOLVED preset, so the defaults below
            // are the ones the named preset actually asks for. Gated on the
            // style for the same reason setStyle gates it: tube has no preset,
            // and coming back to cartoon goes through setPreset, which sets it
            // again from the name it kept.
            this.cartoonRichardson = this.style === 'cartoon'
                && this.stylePreset === 'richardson';
            // THE PRESET'S OWN VALUES, FROM THE ONE TABLE THAT HOLDS THEM.
            //
            // Every default below used to be written here a second time, as
            // `cartoonRichardson ? a : b` - a copy of two rows of
            // LOOK_DEFAULTS, which is what _applyLookDefaults reads when the
            // same preset is chosen from the panel. The two copies disagreed:
            // width was 2.0 here and 3.0 there, and smooth was false here and
            // true there, so a viewer BUILT as richardson drew differently from
            // one SWITCHED to richardson. Nothing compares those two paths, so
            // nothing said.
            //
            // Absent when no cartoon file is loaded - the tube-only embed - and
            // then none of these fields is ever read.
            const _look = (window.py2dmolCartoon && window.py2dmolCartoon.LOOK_DEFAULTS)
                || {};
            const _d = _look[this.style === 'cartoon' ? this.stylePreset : 'tube'] || {};
            // ...a config value wins; the preset's is the fallback; the literal
            // is only for a build with no cartoon at all.
            const _pick = (raw, key, floor) => {
                const n = Number(raw);
                if (Number.isFinite(n) && n >= 0) return n;
                return _d[key] !== undefined ? _d[key] : floor;
            };
            // Richardson's per-SS thickness is a set of RATIOS scaled by this
            // control, so the global default of 0 (flat ribbons) would cancel
            // the preset and the style would appear to do nothing. Fall back to
            // the preset's own default instead - an explicit thickness, 0
            // included, is still honoured.
            this.cartoonThickness = _pick(config.rendering?.thickness, 'thickness', 0);
            // arrows / pencil / sheet_flat are resolved here rather than left
            // undefined for cartoon/geom.js to default: leaving them unset let
            // the sliders seed themselves from a different value than the draw
            // path was using, so the panel read 0.85 while the render was flat.
            this.cartoonArrows = config.rendering?.arrows !== undefined
                ? config.rendering.arrows !== false
                : (_d.arrows !== undefined ? _d.arrows !== false : true);
            // DNA/RNA base plates on/off (the Bases toggle); default on
            this.cartoonBasePlates = config.rendering?.base_plates !== false;
            this.cartoonPencil = Math.min(1, _pick(config.rendering?.pencil, 'pencil', 0));
            this.cartoonSheetFlat = Math.min(1,
                _pick(config.rendering?.sheet_flat, 'sheetFlat', 0));
            // Cartoon sampling density; 0.5 = tuned default, lower = faceted
            // (and cheaper). Clamped again inside cartoon/geom.js.
            // integer 2-8: subdivisions per helix residue at the floor
            this._cartoonDetailExplicit = Boolean(config.rendering?._detailExplicit);
            this.cartoonDetail = Math.min(8, Math.max(2, Math.round(
                _pick(config.rendering?.detail, 'detail', 4) || 4)));
            // depth fade toward the paper (the Fade slider); off by default
            this.cartoonFade = Math.min(1, _pick(config.rendering?.fade, 'fade', 0));
            // Cel shading: one flat tone per face per piece instead of the
            // smooth per-station gradient.
            // smooth = gradient shading; off = flat tone bands (cel)
            this.cartoonSmooth = (config.rendering?.smooth !== undefined)
                ? config.rendering.smooth === true
                : (_d.smooth !== undefined ? _d.smooth === true
                    : this.style !== 'cartoon');
            this.cartoonLigandsFlat = config.rendering?.ligandsFlat === true;
            const _lms = Number(config.rendering?.ligandMinScale);
            this.cartoonLigandMinScale = (Number.isFinite(_lms) && _lms > 0) ? _lms : 0;
            this._wheelZoomPolicy = this._normalizeWheelZoomPolicy(config.wheelZoom);
            this._frameSeq = 0;
            // WHICH PAINTER, DECIDED BY WHICH PAINTER IS LOADED.
            //
            // Every build outside the website ships exactly one: the notebook
            // and py2Dmol.embed.min.js carry cartoon/paintgl.js, py2Dmol.embed.cpu.min.js
            // carries cartoon/paint2d.js. Asking for the other one is not a
            // preference, it is a request for a file that is not in the
            // download - so there is nothing for a flag to mean, and
            // py2Dmol.view(gpu=...) and py2Dmol.show({gpu}) are both gone.
            //
            // The WEBSITE is the one build with both, and there the choice is
            // real: index.html's checkbox assigns renderer.useGPU directly, and
            // config.rendering.gpu seeds it. So an explicit setting still wins
            // where it can be honoured, and elsewhere the bundle answers.
            const _gl = !!window.py2dmolCartoonGPU;
            const _2d = typeof window.py2dmolCartoonPaint === 'function';
            this.useGPU = (_gl && _2d)
                ? config.rendering?.gpu === true      // both here: as configured
                : _gl;                                 // otherwise: whatever is
            // ...and whether its frame is shown on its own canvas rather than
            // copied onto this one. Page-wide, like the painter it configures,
            // and on by default: a config that says false turns it off for
            // the page, as py2dmolCartoonGPU.setDirectPresent(false) does.
            if (_gl && config.rendering?.gpuDirect === false
                && typeof window.py2dmolCartoonGPU.setDirectPresent === 'function') {
                window.py2dmolCartoonGPU.setDirectPresent(false);
            }
            if (_gl && typeof window.py2dmolCartoonGPU.setMeshCacheConfig === 'function'
                && (config.rendering?.gpuMeshCacheMax !== undefined
                    || config.rendering?.gpuMeshCacheMaxBytes !== undefined)) {
                window.py2dmolCartoonGPU.setMeshCacheConfig({
                    maxEntries: config.rendering.gpuMeshCacheMax,
                    maxBytes: config.rendering.gpuMeshCacheMaxBytes,
                });
            }
            // Highlight gain: 0 = the old ceiling at the base colour, 1 = a
            // full lift toward white on faces pointing at the light.
            this.cartoonHighlight = _pick(config.rendering?.highlight, 'highlight', 1.8);
            // Outline tint: 0 = black ink, 1 = ribbon mode's 0.7 colour tint.
            // Richardson outlines are a tint of the element colour (see
            // RICH_TINT_DEFAULT); an explicit value still wins.
            this.cartoonOutlineTint = Math.min(1,
                _pick(config.rendering?.outline_tint, 'outlineTint', 0));

            this.lineWidth = (typeof config.rendering?.width === 'number')
                ? config.rendering.width
                : (_d.width !== undefined ? _d.width : 3.0);
            // INVARIANT: Width is a SHARED control - ribbon uses it too - so a style switch has to decide whether to impose the new style's preset on it.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l1602-width-is-a-shared-control
            this._widthByStyle = {};
            // INVARIANT: Same idea for THICKNESS, and for the ligand's sake.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l1619-same-idea-for-thickness-and
            this.relativeOutlineWidth = (typeof _d.outlineWidth === 'number')
                ? _d.outlineWidth : 3.0;
            this.shadowIntensity = 0.95;

            // Set defaults from config, with fallback
            this.shadowEnabled = (typeof config.rendering?.shadow === 'boolean') ? config.rendering.shadow : true;
            // SHADE: the cartoon's directional shading (light + inner
            // shadow). Separate from 'shadow', which is the ribbon's
            // cast-shadow effect (and reserved for real cartoon shadows).
            // 0 = flat colour, 1 = full modelling. Was a boolean toggle; the
            // panel now exposes it as a slider, and 0 matches the old "off".
            // ...and its default is the PRESET's, like thickness and pencil
            // above. Richardson's is 0.7 (LOOK_DEFAULTS), and a flat 1 here was
            // the last field still disagreeing with setPreset('richardson')
            // once the flag was fixed.
            this.cartoonShade = Math.min(1, Math.max(0,
                _pick(config.rendering?.shade, 'shade', 1)));
            // page background: 'white' (default) or 'black'; the cartoon's
            // paper, fade target and base ink all derive from it
            this.backgroundColor = config.display?.background === 'black'
                ? '#000000' : '#ffffff';
            this.shadowStrength = (typeof config.rendering?.shadow_strength === 'number') ? config.rendering.shadow_strength : 0.5;
            // Outline mode: 'none', 'partial', or 'full'
            if (typeof config.rendering?.outline === 'string' && ['none', 'partial', 'full'].includes(config.rendering.outline)) {
                this.outlineMode = config.rendering.outline;
            } else if (typeof config.rendering?.outline === 'boolean') {
                // Backward compatibility: true -> 'full', false -> 'none'
                this.outlineMode = config.rendering.outline ? 'full' : 'none';
            } else {
                this.outlineMode = 'full'; // Default to full
            }
            this.colorblindMode = (typeof config.color?.colorblind === 'boolean') ? config.color.colorblind : false;

            // Width multipliers are now always based on TYPE_BASELINES (no robust scaling)

            this.isTransparent = false; // Default to white background

            // Performance
            this.chainRainbowScales = {};
            this.perChainIndices = [];
            this.chainIndexMap = new Map(); // Initialize chain index map
            this.ligandOnlyChains = new Set(); // Chains that contain only ligands (no P/D/R atoms)
            this.rotatedCoords = [];
            this.cyclicChains = new Set();   // chains whose backbone closes head to tail
            // Scale and centre of the last frame drawn, filled in by render().
            // A pan needs both to turn a drag in pixels into a shift in
            // Angstroms of viewerState.center.
            this._viewScale = null;
            this._viewCenter = null;
            this.segmentIndices = [];
            this.segData = [];
            this.colors = [];
            this.plddtColors = [];
            // Flags to track when color arrays need recalculation
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;
            this._colorVersion = 0;

            // Allocation-free rendering
            // Pre-allocated arrays to replace Maps/Sets in render loop
            this.adjList = null;         // Array of arrays: adjList[posIdx] = [segIdx1, segIdx2, ...]
            this.segmentOrder = null;    // Int32Array: segmentOrder[segIdx] = renderOrderIndex
            this.segmentFrame = null;    // Int32Array: segmentFrame[segIdx] = frameId (last rendered frame)
            this.renderFrameId = 0;      // Counter for render frames to validate segmentFrame entries

            // Micro-optimizations
            this.segmentEndpointFlags = null; // Uint8Array: bit 0=start, bit 1=end
            this.screenX = null;              // Float32Array: screen X for each position
            this.screenY = null;              // Float32Array: screen Y for each position
            this.screenRadius = null;         // Float32Array: screen radius for each position
            this.screenValid = null;          // Int32Array: frameId if valid/visible, 0 otherwise
            this.screenFrameId = 0;           // Counter for screen projection validity

            // Animation & State
            this.objectsData = Object.create(null);
            this.currentObjectName = null;
            this.previousObjectName = null; // Track previous object to detect changes
            this.currentFrame = -1;
            this.animationFrameId = null; // Track active requestAnimationFrame loop to avoid duplicates

            // Cache segment indices per frame (bonds don't change within a frame)
            this.cachedSegmentIndices = null;
            this.cachedSegmentIndicesCoords = null;
            this.cachedSegmentIndicesFrame = -1;
            this.cachedSegmentIndicesObjectName = null;
            this.cachedCyclicChains = null;

            // Playback
            this.isPlaying = false;
            this.animationSpeed = 100; // ms per frame
            this.speedOptions = [100, 50, 25]; // ms per frame: 1x, 2x, 4x
            this.speedIndex = this.speedOptions.indexOf(this.animationSpeed);
            if (this.speedIndex === -1) {
                this.speedIndex = 0;
                this.animationSpeed = this.speedOptions[this.speedIndex];
            }
            this.frameAdvanceTimer = null; // Independent timer for frame advancement
            this.lastRenderedFrame = -1; // Track what frame was last rendered
            this.recordingFrameSequence = null; // Timeout ID for sequential recording

            // Overlay mode (for merging multiple frames in same view)
            // UNIFIED overlay state object
            this.overlayState = {
                enabled: false,              // Is overlay mode currently active?
                shouldAutoEnable: (typeof config.overlay?.enabled === 'boolean') ? config.overlay.enabled : false,
                frameIdMap: null,            // Maps atom index → frame index (null if not merged)
                autoColor: null              // Auto color determination (rainbow/chain/plddt)
            };

            // Several objects shown at once, merged into one coordinate array
            // the same way the overlay merges frames - see _mergeObjects and
            // docs/MULTI_OBJECT_PLAN.md. The two are mutually exclusive: a merge is
            // of frames or of objects, never both.
            this.multiState = {
                enabled: false,              // Is more than one object merged in?
                sourceIdMap: null,           // position -> index into sourceNames
                sourceNames: null,           // the objects merged, in drawing order
                sourceOffsets: null,         // where each of them starts
                sourceFrames: null,          // the frame each was taken from
                sourceAutoColors: null,      // what 'auto' means for each of them
                stats: null,                 // centre and extent of the lot - see drawnStats
                autoColor: null
            };

            // Debug properties
            this.lastOperationMode = 'unknown'; // Track mode: 'single-frame', 'merged', 'overlay-toggle', etc.

            // Interaction state
            this.isDragging = false; // Used for selection preview
            this.isPanning = false;
            this._autoRotate = (typeof config.display?.rotate === 'boolean') ? config.display.rotate : false;
            this.autoplay = (typeof config.display?.autoplay === 'boolean') ? config.display.autoplay : false;

            // Inertia
            this.spinVelocityX = 0;
            this.spinVelocityY = 0;
            this.lastDragTime = 0;
            this.lastDragX = 0;
            this.lastDragY = 0;
            this.zoomTimeout = null; // Timeout for clearing zoom flag

            // Touch
            this.initialPinchDistance = 0;

            // Track slider interaction
            this.isSliderDragging = false;

            // PAE and Visibility
            this.heatmapRenderer = null;
            // Set of position indices to SHOW; null means everything is
            // visible. Was called visibilityMask, which invited the wrong
            // mental model - it is not a per-residue boolean array.
            this.visiblePositions = null;
            // THE CLIP SLAB, in view space: keep what lies between clipFar
            // and clipNear along the camera's own z. null for no clipping. It
            // cuts the DRAWING, not the visibility - see the note on setClipSlab.
            this.clipNear = null;
            this.clipFar = null;
            this.clipFade = CLIP_FADE_DEFAULT;
            this._lastCommittedClipNear = null;
            this._lastCommittedClipFar = null;
            this._lastCommittedClipFade = CLIP_FADE_DEFAULT;
            this._autoRotateListeners = null;
            this._externalCameraSyncListeners = null;
            if (this._frameListeners) { this._frameListeners.clear(); this._frameListeners = null; }
            this._viewportScaleTransform = null;
            // Whether the CONTROLS are up. Separate from the slab itself,
            // which stays where it was set: switching Clip off puts the panel
            // away, it does not undo the cut. Reset is what uncuts.
            this.clipEditing = false;
            this.highlightedAtom = null; // To store position index for highlighting (property name kept for API compatibility)
            this.highlightedAtoms = null; // To store Set of position indices for highlighting multiple positions (property name kept for API compatibility)

            // INVARIANT: Unified selection model (sequence/chain + PAE) positions: Set of position indices (0, 1, 2, ...) - one position per entry in...
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l1809-unified-selection-model-seq
            this.selectionEnabled = !!(this.config?.selection?.enabled);
            this.visibilityModel = {
                positions: new Set(), // Position indices: 0, 1, 2, ... (one position per entry in frame data)
                chains: new Set(),
                heatmapBoxes: [],
                visibilityMode: 'default' // Start in default mode (show all)
            };

            // Ligand groups: derived from each object's frame on demand -
            // see ligandGroupsForFrame and renderer.ligandGroupsOf
            // (removed from renderer-level to fix bug where loading object B overwrites object A's groups)

            // Explicit bonds: Array of [idx1, idx2] pairs defining bonds between any atoms/positions
            // Can be between P (protein), D (DNA), R (RNA), L (ligand), or mixed types
            // If provided, these bonds are rendered as regular segments with proper type handling
            this.bonds = null;

            // UI elements
            this.playButton = null;
            this.overlayButton = null;
            this.recordButton = null;
            this.saveImageButton = null;
            this.frameSlider = null;
            this.frameCounter = null;
            this.objectSelect = null;
            this.controlsContainer = null;
            this.speedButton = null;
            this.rotationCheckbox = null;
            this.lineWidthSlider = null;
            this.outlineWidthSlider = null;
            this.shadeSlider = null;
            this.outlineModeButton = null; // Button that cycles through outline modes (index.html)
            this.outlineModeSelect = null; // Dropdown for outline modes (viewer.html)
            this.colorblindCheckbox = null;
            this.orthoSlider = null;
            this.shadowSlider = null;

            // Recording state. The recorder itself lives in _recSink for as
            // long as a recording is running - see _makeVideoSink.
            this.isRecording = false;
            this._recSink = null;
            this.recordingEndFrame = 0;

            // Cache shadow/tint arrays during dragging for performance
            this._invalidateShadowCache();
            this.isZooming = false; // Track zoom state to skip shadow recalculation
            this.isOrientAnimating = false; // Track orient animation state to skip shadow recalculation
            this.lastShadowRotationMatrix = null; // Track rotation matrix for shadow caching
            this._motionQuality = 'auto';
            this._motionCoarseUntil = 0;
            this._needsAOSettle = false;
            this._aoSettleTimer = null;

            // Batch loading flag to suppress unnecessary renders during bulk data loading
            this._batchLoading = false;
            // WHICH OBJECTS ARE ON SCREEN. Empty means "just the current one",
            // which is every session today; the object list will write names
            // into it. Read through drawnObjects(), never directly, so the
            // day it holds several the callers need no changing.
            // See docs/MULTI_OBJECT_PLAN.md.
            this.shownObjects = null;

            // CONTACTS THAT BELONG TO NO ONE OBJECT, because their two ends are
            // in different ones. Object-level contacts stay where they are and
            // travel with their object (OBJECT_STATE); these are the viewer's,
            // with both ends written as addresses - {object, chain, residue} -
            // so they survive renumbering and a reload without an index in
            // sight, and they draw whenever both ends are on screen.
            this.crossContacts = [];

            // Width multipliers are now always based on TYPE_BASELINES (no scaling factors needed)

            // Cached width multipliers per type (calculated once per molecule load)
            this.typeWidthMultipliers = {
                'atom': ATOM_WIDTH_MULTIPLIER
            };

            this.setupInteraction();
            this._gpuDirectMode = (config && config.rendering && config.rendering.gpuDirectMode) || 'auto';
            this._constructed = true;
            if (config && config.rendering && config.rendering.gpuDirectGroup) {
                this.setDirectGroup(config.rendering.gpuDirectGroup, config.rendering);
            }
            py2dmolScheduler.register(this);
        }

        setDirectGroup(hostEl, opts = {}) {
            const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
            if (!G) return false;
            if (hostEl && typeof G.joinDirectGroup === 'function') {
                return G.joinDirectGroup(hostEl, this, opts);
            }
            if (!hostEl && typeof G.leaveDirectGroup === 'function') {
                return G.leaveDirectGroup(this);
            }
            return false;
        }

        get autoRotate() { return !!this._autoRotate; }
        set autoRotate(v) {
            const next = !!v;
            if (this._autoRotate === next) return;
            this._autoRotate = next;
            if (!this._constructed) return;
            if (next) py2dmolScheduler.wake(this);
            else if (this._needsAOSettle && typeof this._scheduleAOSettle === 'function') {
                this._scheduleAOSettle(20);
            }
            this._notifyAutoRotateChange();
        }

        // Interaction & drag-render methods live in src/parts/interaction.js (window.py2dmolMolParts).

        /**
         * Run `fn` when this viewer is disposed.
         *
         * WHATEVER A MOUNT TAKES THAT OUTLIVES IT IS GIVEN BACK HERE. An
         * observer on the host, a listener on the window or the document and a
         * BroadcastChannel all hold the renderer through their callbacks, so
         * one left behind keeps a disposed viewer alive with its frames and its
         * canvas, and calls into it: twenty structure changes on one element
         * kept twenty renderers, and one resize then drew all of them. Each
         * site that takes such a subscription registers its release here, in
         * one line, beside the line that takes it.
         */
        _normalizeWheelZoomPolicy(raw) {
            if (raw === false) return false;
            if (!raw || raw === true || typeof raw !== 'object') return null;
            const mode = raw.mode === 'exp' ? 'exp' : 'linear';
            const step = (typeof raw.step === 'number' && Number.isFinite(raw.step) && raw.step > 0) ? raw.step : 0.001;
            const altStep = (typeof raw.altStep === 'number' && Number.isFinite(raw.altStep) && raw.altStep > 0) ? raw.altStep : 0;
            const minZoom = (typeof raw.minZoom === 'number' && Number.isFinite(raw.minZoom) && raw.minZoom > 0) ? raw.minZoom : 0.1;
            const maxZoom = (typeof raw.maxZoom === 'number' && Number.isFinite(raw.maxZoom) && raw.maxZoom >= minZoom) ? raw.maxZoom : Math.max(5, minZoom);
            const settleMs = (typeof raw.settleMs === 'number' && Number.isFinite(raw.settleMs) && raw.settleMs >= 0) ? raw.settleMs : 100;
            return {
                mode,
                step,
                altStep,
                minZoom,
                maxZoom,
                settleMs,
                onZoom: typeof raw.onZoom === 'function' ? raw.onZoom : null,
                filter: typeof raw.filter === 'function' ? raw.filter : null,
            };
        }

        setWheelZoomPolicy(policy) {
            this._wheelZoomPolicy = this._normalizeWheelZoomPolicy(policy);
            return this;
        }

        setLigandLodPolicy(policy, opts) {
            const p = (policy && typeof policy === 'object') ? policy : null;
            const nextFlat = p ? (p.flat === true) : false;
            const rawMin = p && p.minScale !== undefined && p.minScale !== null ? Number(p.minScale) : 0;
            const nextMinScale = (Number.isFinite(rawMin) && rawMin > 0) ? rawMin : 0;
            const prevFlat = this.cartoonLigandsFlat === true;
            const prevMin = (Number.isFinite(this.cartoonLigandMinScale) && this.cartoonLigandMinScale > 0)
                ? this.cartoonLigandMinScale : 0;
            const changed = nextFlat !== prevFlat || Math.abs(nextMinScale - prevMin) > 1e-6;
            this.cartoonLigandsFlat = nextFlat;
            this.cartoonLigandMinScale = nextMinScale;
            if (changed) {
                const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
                if (G && typeof G.invalidateOwner === 'function') {
                    G.invalidateOwner(this);
                }
                if (!(opts && opts.silent) && !this._disposed) {
                    this.render('ligand-lod');
                }
            }
            return this;
        }

        onFrame(fn) {
            if (typeof fn !== 'function' || this._disposed) return () => undefined;
            const listeners = this._frameListeners || (this._frameListeners = new Set());
            listeners.add(fn);
            return () => {
                if (this._frameListeners) this._frameListeners.delete(fn);
            };
        }

        onDispose(fn) {
            return this._onDispose(fn);
        }

        _onDispose(fn) {
            if (this._disposed) { try { fn(); } catch (_) {} return () => undefined; }
            const cleanups = this._cleanups || (this._cleanups = []);
            cleanups.push(fn);
            return () => {
                if (!this._cleanups) return;
                const idx = this._cleanups.indexOf(fn);
                if (idx >= 0) this._cleanups.splice(idx, 1);
            };
        }

        dispose() {
            this._disposed = true;
            this.isDragging = false;
            this.isPanning = false;
            this.isZooming = false;
            this.spinVelocityX = 0;
            this.spinVelocityY = 0;
            this._inkSkipped = false;
            if (typeof window !== 'undefined' && window.py2dmolOrient && typeof window.py2dmolOrient.cancelOrient === 'function') {
                try { window.py2dmolOrient.cancelOrient(this); } catch (_) {}
            }
            if (this._orientAnim) {
                if (this._orientAnim._rafId && typeof cancelAnimationFrame === 'function') {
                    try { cancelAnimationFrame(this._orientAnim._rafId); } catch (_) {}
                    this._orientAnim._rafId = 0;
                }
                this._orientAnim.active = false;
            }
            this.isOrientAnimating = false;
            if (this._focusAnim) {
                if (this._focusAnim._rafId && typeof cancelAnimationFrame === 'function') {
                    try { cancelAnimationFrame(this._focusAnim._rafId); } catch (_) {}
                    this._focusAnim._rafId = 0;
                }
                this._focusAnim = null;
            }
            if (this._activeDragCleanup) {
                try { this._activeDragCleanup(); } catch (_) {}
                this._activeDragCleanup = null;
            }
            if (this._cleanups) {
                for (const fn of this._cleanups.splice(0)) { try { fn(); } catch (_) {} }
            }
            this._autoRotateListeners = null;
            this._externalCameraSyncListeners = null;
            if (this._frameListeners) { this._frameListeners.clear(); this._frameListeners = null; }
            this._viewportScaleTransform = null;
            this._pendingSoon = false;
            this._cancelDragRender();
            this.stopAnimation();
            if (this.zoomTimeout) { clearTimeout(this.zoomTimeout); this.zoomTimeout = null; }
            if (this._aoSettleTimer) { clearTimeout(this._aoSettleTimer); this._aoSettleTimer = null; }
            if (this._inkSettleTimer) { clearTimeout(this._inkSettleTimer); this._inkSettleTimer = null; }
            if (this._unseenRO) { this._unseenRO.disconnect(); this._unseenRO = null; }
            if (Array.isArray(this._heatmapPool)) {
                for (const slot of this._heatmapPool) {
                    if (slot && slot.hm && typeof slot.hm.destroy === 'function') {
                        try { slot.hm.destroy(); } catch (_) {}
                    }
                }
                this._heatmapPool = [];
            }
            if (this.heatmapRenderer && typeof this.heatmapRenderer.destroy === 'function') {
                try { this.heatmapRenderer.destroy(); } catch (_) {}
            }
            this.heatmapRenderer = null;
            if (this.scatterRenderer && typeof this.scatterRenderer.destroy === 'function') {
                try { this.scatterRenderer.destroy(); } catch (_) {}
            }
            this.scatterRenderer = null;
            if (this.plddtRenderer && typeof this.plddtRenderer.destroy === 'function') {
                try { this.plddtRenderer.destroy(); } catch (_) {}
            }
            this.plddtRenderer = null;
            this._slots = null;
            this.setDirectGroup(null);
            py2dmolScheduler.unregister(this);
            const gpu = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
            if (gpu && typeof gpu.releaseOwner === 'function') gpu.releaseOwner(this);
            const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
            if (layers && typeof layers.releaseOwner === 'function') layers.releaseOwner(this);
            this._surfaceLayer = null;
            if (this._surfaceLayers) this._surfaceLayers.clear();
            this._surfaceLayers = null;
            this._surfaceCache = null;
            if (this._surfaceLru) this._surfaceLru.length = 0;
            if (this._pointLayers) this._pointLayers.clear();
            this._pointLayers = null;
            if (this._shapeLayers) this._shapeLayers.clear();
            this._shapeLayers = null;
            if (this._labelLayers) this._labelLayers.clear();
            this._labelLayers = null;
            this.clipPlanes = null;
            this._surfMergedFrame = null;
            this._surfMergedCoords = null;
            this.objectsData = Object.create(null);
            this.currentObjectName = null;
            this.shownObjects = null;
            this.coords = [];
            this.rotatedCoords = [];
            if (this._cameraListeners) {
                for (const entry of this._cameraListeners) {
                    if (entry && entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
                }
                this._cameraListeners = null;
            }
            if (typeof window !== 'undefined' && this.viewerId) {
                const reg = window.py2dmol_viewers ? window.py2dmol_viewers[this.viewerId] : null;
                const isViewerOwner = !reg || reg.renderer === this;
                if (window.py2dmol_viewers && reg && reg.renderer === this) {
                    delete window.py2dmol_viewers[this.viewerId];
                }
                if (window.py2dmol_configs && isViewerOwner) {
                    const curCfg = window.py2dmol_configs[this.viewerId];
                    if (curCfg && (!this._registryConfig || curCfg === this._registryConfig || curCfg === this.config)) {
                        delete window.py2dmol_configs[this.viewerId];
                    }
                }
            }
        }

        setClearColor(isTransparent) {
            this.isTransparent = isTransparent;
            this.render('setClearColor'); // Re-render with new clear color
        }

        // --- Unified Selection API ---

        // [END PATCH]

        // --- PAE / Visibility ---
        /**
         * WHICH VIEW IS IN WHICH SLOT - AN ORDERED LIST, one name per slot,
         * each `structure`, `scatter` or a map's key:
         *
         *     v.setSlots(['structure', 'contact']);   // slot 1, slot 2
         *     v.setSlots('pae');                      // slot 1; the rest choose
         *     v.setSlots({views: ['pae'], count: 1}); // one box, the PAE in it
         *     v.setSlots(null);                       // automatic again
         *
         * A SHORT LIST NAMES THE SLOTS IT REACHES and leaves the rest
         * choosing for themselves, so naming the first box is not also an
         * answer about how many boxes there are - that is `count`.
         * `{big, small}` is the first version's spelling and still works.
         * The slots are parts/slots.js; these two are on every viewer so the
         * verb exists wherever it is documented, and a viewer with nothing to
         * swap SAYS so rather than doing nothing.
         */
        setSlots(opts) {
            if (!this._slots) {
                throw new Error('py2Dmol: this viewer has one view and no slots'
                    + ' - they come with controls: true and a heatmap or scatter box');
            }
            this._slots.setSlots(opts);
        }

        /** The list, with `.big`/`.small` on it for what read those. */
        getSlots() {
            if (this._slots) return this._slots.getSlots();
            const out = ['structure'];
            out.big = 'structure';
            out.small = null;
            out.count = 1;
            return out;
        }

        setHeatmapRenderer(heatmapRenderer) {
            this.heatmapRenderer = heatmapRenderer;
        }

        setScatterRenderer(scatterRenderer) {
            this.scatterRenderer = scatterRenderer;
        }

        // Re-routed setResidueVisibility to use the new unified selection model
        setResidueVisibility(selection) {
            if (selection === null) {
                // Clear only PAE contribution; leave sequence/chain selections intact
                this.setVisibility({ heatmapBoxes: 'clear' });
            } else {
                const { i_start, i_end, j_start, j_end } = selection;
                this.setVisibility({ heatmapBoxes: [{ i_start, i_end, j_start, j_end }] });
            }
        }
        // [END PATCH]

        // Helper to set data field with inheritance from cache
        _setDataField(fieldName, cacheFieldName, value, n, defaultFn) {
            // 🔴 THE DEFAULT IS BUILT ONCE PER SHAPE, NOT ONCE PER FRAME. A
            // field the frames do not carry - position_elements on a CA-only
            // trajectory, say - took a fresh n-element array on every step, so
            // its contents never changed and its IDENTITY changed every time.
            // That is an allocation a frame, and it defeats every cache that
            // asks "is this the same data?" the cheap way: the segment colour
            // key compared six arrays by identity and one of them was new each
            // step, so the key never matched once.
            //
            // Cached per field and per length, and only for the DEFAULT - a
            // real array is passed through exactly as before.
            const def = () => {
                const c = (this._defaultFields || (this._defaultFields = {}))[fieldName];
                if (c && c.n === n) return c.arr;
                const arr = defaultFn(n);
                this._defaultFields[fieldName] = { n, arr };
                return arr;
            };
            if (value && value.length === n) {
                this[fieldName] = value;
                this[cacheFieldName] = value;
            } else if (value === null) {
                // Explicit null: use defaults, don't cache
                this[fieldName] = def();
            } else if (this[cacheFieldName] && this[cacheFieldName].length === n) {
                this[fieldName] = this[cacheFieldName];
            } else {
                this[fieldName] = def();
            }
        }

        // Helper method to invalidate segment cache
        _invalidateSegmentCache() {
            // 🔴 THE RIBBON TRACE IS NOT DROPPED HERE, and it used to be.
            //
            // The reasoning looked sound - the trace is a curve through these
            // segments, so it goes stale with them - and it broke the thing it
            // was protecting: toggling Cyclic invalidates AFTER the rebuild
            // that would have refilled it, so the trace went to null and
            // nothing ever asked for another. The selection went back to
            // chording every helix and stayed that way.
            //
            // It does not need dropping. A cartoon BUILD refills it, and a
            // build happens exactly when the ribbon changes - that is what the
            // mesh signature is for, and it is deliberately generous. Between
            // two builds the ribbon is the same ribbon.
            this.cachedSegmentIndices = null;
            this.cachedSegmentIndicesCoords = null;
            this.cachedSegmentIndicesFrame = -1;
            this.cachedSegmentIndicesObjectName = null;
            this.cachedCyclicChains = null;
            // INVARIANT: Everything the cartoon path derives from the unrotated coordinates goes stale whenever segments do.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l2259-everything-the-cartoon-path
            {
                this._cartoonSec = null;
                this._cartoonSecKey = null;
                // INVARIANT: THE PAIRING IS NOT CLEARED HERE, AND THAT IS THE SAME LESSON THE PARAGRAPH ABOVE RECORDS.
                // Full note: docs/INCIDENT_HISTORIES.md#mol-l2296-the-pairing-is-not-cleared-h
                this._cartoonLadder = null;
                this._cartoonLadderKey = null;
                this._cartoonSheet = null;
                this._cartoonSheetKey = null;
                this._ssColorSec = null;
                this._ssColorLadders = null;
                this._ssColorKey = null;
            }
        }

        /**
         * Switch render style: 'tube' (the segment pipeline in this file) or
         * 'cartoon' (secondary-structure cartoon, drawn by cartoon/geom.js).
         *
         * Those are the only two DRAW PATHS, and so the only two styles.
         * Richardson is not a third: it is the cartoon path driven by a
         * different per-SS profile, which makes it a PRESET (see setPreset).
         * It used to be a style value as well, which meant every consumer -
         * the dropdown, the panel row filter, the delegation check - carried a
         * special case reading "...or richardson" to undo the mistake.
         */
        /**
         * @param {string} style 'tube' or 'cartoon'
         * @param {boolean} [quiet] set the style WITHOUT drawing. For a caller
         *   that is about to draw anyway - _switchToObject restores an object's
         *   style before its frames are loaded, so the render here would build
         *   the picture out of the PREVIOUS object's coordinates and throw it
         *   away a moment later. Measured on a ribosome-to-peptide switch:
         *   1,150-1,550 ms of a 2 s switch, all of it wasted.
         */
        /**
         * EVERYTHING A STYLE OWNS, in one list.
         *
         * A style switch re-asserts every one of these from LOOK_DEFAULTS
         * (see _applyLookDefaults), which is right the first time a style is
         * entered and wrong every time after: the settings are single fields
         * on the renderer, so tube's defaults land on top of the cartoon
         * numbers and the cartoon's land back on top of tube's. With one
         * object on screen that only cost you your own adjustments. With the
         * style per object it became visible as objects interfering with each
         * other - select a tube object and the cartoon object beside it was
         * suddenly drawn with tube's thickness and outline.
         *
         * So each style keeps its own set, remembered when you leave it and
         * put back when you return. `_widthByStyle` did exactly this for the
         * width slider alone, for the same reason ("a tube radius arrived in
         * cartoon as a ribbon width"); this is that rule for the rest of them.
         *
         * A field added to the Style panel belongs here, or it will be the one
         * that leaks between styles next.
         */

        // Helper to invalidate shadow and tint cache
        _invalidateShadowCache() {
            this.cachedShadows = null;
            this.cachedTints = null;
        }

        // Switch to a different object (handles save/restore of selection state)

        // Extract current selection to a new object
        /**
         * Drop the residue selection and tell the UI. The selection is a set of
         * position indices, so it is only meaningful against the object it was
         * made on - anything that changes which object is current must clear it
         * rather than let stale indices be reinterpreted.
         */
        /**
         * Residue index under a client-space point, or -1 for empty background.
         *
         * Hit-tests the backbone SEGMENTS, not the residue centres. Testing
         * discs around each Ca leaves the chain a string of beads with gaps
         * between them - consecutive Ca are 3.8 A apart while the disc is a
         * quarter of the stroke width, so ~65% of the pixels the user can see
         * inked picked nothing at all. Clicks landed in the gaps and simply
         * did not register.
         *
         * FRONTMOST wins among everything under the cursor. Ranking candidates
         * by screen distance ignores depth, so a residue on the far side of the
         * molecule beats the one drawn on top of it - you would click what you
         * can see and get what is behind it. Depth decides first; screen
         * distance only separates candidates at equal depth.
         */

        /**
         * What every drawn position is drawn at, as a Map of the ones that are
         * not solid. Empty - null - is the ordinary case and costs nothing.
         *
         * This is the read side of setOpacity: the fade is stored per object
         * and the picture is drawn from one array, so somebody has to put the
         * two together. Built here rather than in the painter because the
         * mapping is the renderer's - see ownerOf and localRangeOf - and a
         * painter that worked it out itself would be a second copy of it.
         */
        drawnOpacity() {
            const multi = !!(this.shownObjects || (this.overlayState && this.overlayState.enabled)
                || (this.multiState && this.multiState.enabled));
            const ver = this._opacityVersion || 0;
            const c = this._drawnOpacityCache || (this._drawnOpacityCache = {
                valid: false, ver: -1, multi: false, obj: null, mapRef: null,
                shownRef: null, shownSize: -1, offsetsRef: null, posCount: -1,
                names: [], mapRefs: [], out: new Map(), hasEntries: false,
            });
            if (!multi) {
                const o = this.hasObject(this.currentObjectName) ? this.objectsData[this.currentObjectName] : null;
                if (!o || !o.opacity) return null;
                if (c.valid && !c.multi && c.ver === ver && c.obj === o && c.mapRef === o.opacity) {
                    return c.hasEntries ? c.out : null;
                }
                c.out.clear();
                for (const k in o.opacity) c.out.set(Number(k), o.opacity[k]);
                c.valid = true; c.multi = false; c.ver = ver; c.obj = o; c.mapRef = o.opacity;
                c.shownRef = null; c.shownSize = -1; c.offsetsRef = null; c.posCount = -1;
                c.hasEntries = c.out.size > 0;
                return c.hasEntries ? c.out : null;
            }
            const names = this.drawnObjects ? this.drawnObjects() : [];
            const curShown = this.shownObjects || null;
            const curSize = curShown ? curShown.size : -1;
            const ms = this.multiState;
            const offsetsRef = ms ? ms.sourceOffsets : null;
            const posCount = this.coords ? this.coords.length : 0;
            let hit = !!(c.valid && c.multi && c.ver === ver && c.obj === this.currentObjectName
                && c.shownRef === curShown && c.shownSize === curSize
                && c.offsetsRef === offsetsRef && c.posCount === posCount
                && c.names && c.names.length === names.length);
            if (hit) {
                for (let i = 0; i < names.length; i++) {
                    const nm = names[i];
                    const o = this.objectsData && this.objectsData[nm];
                    const map = (o && o.opacity) || null;
                    if (c.names[i] !== nm || c.mapRefs[i] !== map) {
                        hit = false;
                        break;
                    }
                }
            }
            if (hit) {
                return c.hasEntries ? c.out : null;
            }
            c.out.clear();
            c.names.length = names.length;
            c.mapRefs.length = names.length;
            for (let i = 0; i < names.length; i++) {
                const name = names[i];
                const o = this.objectsData && this.objectsData[name];
                const map = (o && o.opacity) || null;
                c.names[i] = name;
                c.mapRefs[i] = map;
                if (!map) continue;
                let any = false;
                for (const _k in map) { any = true; break; }
                if (!any) continue;
                const off = this.localRangeOf
                    ? (this.localRangeOf(name).off || 0) : 0;
                for (const k in map) c.out.set(Number(k) + off, map[k]);
            }
            c.valid = true; c.multi = true; c.ver = ver; c.obj = this.currentObjectName;
            c.mapRef = null; c.shownRef = curShown; c.shownSize = curSize;
            c.offsetsRef = offsetsRef; c.posCount = posCount;
            c.hasEntries = c.out.size > 0;
            return c.hasEntries ? c.out : null;
        }

        /** What this position is drawn at, 1 unless something ghosted it. */

        /**
         * MOVE TO A FRAME DURING PLAYBACK, loading whatever that means.
         *
         * Three cases, and every animation and recording path needs all three:
         * in overlay mode every frame is already in the array and loading one
         * would destroy the merge; with several objects merged, the merge is
         * rebuilt so the OTHER objects stay on screen; otherwise the frame is
         * loaded as it always was. Each of these call sites used to test the
         * overlay alone, so playing an animation with two objects up dropped
         * one of them on the first tick.
         */

        // Check if an object has scatter data (or scatter is explicitly enabled for the active object)

        // Toggle play/pause

        /**
         * Show or hide the Entropy color option based on whether entropy data is available
         */

        /**
         * EVERY RESIDUE WITHIN `cutoff` ANGSTROM OF THIS ONE, atom to atom.
         *
         * The same question PyMOL answers with `byres (all within 5 of sele)`,
         * and it has to be asked of ATOMS: a 5 A neighbourhood measured between
         * trace points is not a contact shell, it is a list of residues whose
         * CAs happen to be close, and it misses the side chain reaching past
         * them - which is the whole reason anyone asks.
         *
         * The atoms exist whether or not they are DRAWN. A side chain is a
         * table of coefficients in the residue's own frame (see
         * _materialiseSidechains); this rebuilds them for the test and throws
         * them away, so a neighbourhood is the same before and after anyone
         * turns side chains on.
         *
         * Two passes, because rebuilding every side chain in a 300,000-residue
         * assembly to answer a question about twelve of them is not a search,
         * it is a rebuild. The first bins TRACE points and keeps anything whose
         * trace is within cutoff + 2 x SIDECHAIN_REACH; the second rebuilds
         * only those and measures exactly.
         *
         * The seed comes back with the answer, as PyMOL's byres does.
         *
         * `opts.sidechainsOnly` measures SIDE CHAIN TO SIDE CHAIN, with the
         * trace atom left out of both ends - the CA of a protein, the C4' of a
         * nucleotide. A backbone runs past everything it folds against, so an
         * any-atom shell around a binding-site residue is half main chain; this
         * asks the other question, which is which residues have their SIDE
         * CHAINS near each other. A residue with no side-chain atoms at all
         * (glycine, or anything in a backbone-only model) is not in the answer,
         * because it has nothing to measure.
         *
         * A LIGAND KEEPS EVERY ATOM in that mode. It has no backbone to leave
         * out - each of its heavy atoms is a position of its own - so what an
         * interaction with a ligand means is any of those against a side chain
         * or against another ligand.
         */

        /**
         * Calculates width multiplier for a given molecule type.
         * Always uses TYPE_BASELINES (no length-based scaling).
         * @param {string} type - Molecule type ('L', 'P', 'D', 'R', 'C')
         * @returns {number} Width multiplier
         */
        _calculateTypeWidthMultiplier(type) {
            // Always use baseline (no length-based scaling)
            const baseline = TYPE_BASELINES[type] ?? TYPE_BASELINES['P'];
            return baseline;
        }

        /**
         * Gets width multiplier for a segment.
         * Uses cached type-based width (calculated once per molecule load).
         * @param {object} segData - Segment data (not used, kept for API compatibility)
         * @param {object} segInfo - Segment info (has type, idx1, idx2)
         * @returns {number} Width multiplier
         */
        _calculateSegmentWidthMultiplier(segData, segInfo) {
            // Use cached width multiplier for this type (O(1) lookup)
            const type = segInfo.type;
            const baseMultiplier = this.typeWidthMultipliers?.[type] ?? this._calculateTypeWidthMultiplier(type);

            // CONTACTS: a fixed width, divided back out of the Line Width the
            // caller is about to multiply by, so the control cannot reach them.
            // Their own stored weight still scales it.
            if (type === 'C') {
                const lw = this.lineWidth || 3.0;
                const w = segInfo.contactWeight !== undefined ? segInfo.contactWeight : 1;
                return (CONTACT_WIDTH_A / lw) * w;
            }

            // INVARIANT: A SIDE CHAIN IS NOT A LIGAND, even though it is drawn as ligand positions so the ligand machinery can build it.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l2592-a-side-chain-is-not-a-ligand
            if (this._isSidechainSegment && this._isSidechainSegment(segInfo)) {
                return SIDECHAIN_WIDTH;
            }

            return baseMultiplier;
        }

        // Update cached canvas dimensions (call on resize)
        _updateCanvasDimensions() {
            this.displayWidth = parseInt(this.canvas.style.width) || this.canvas.width;
            this.displayHeight = parseInt(this.canvas.style.height) || this.canvas.height;
            // EVERY NUMBER IN THE CAPTURE PANEL IS DERIVED FROM THIS. The image
            // size, the recording sizes, the whole Video menu - all computed
            // when the panel was built, and all wrong the moment the window is
            // dragged wider. Rebuilt rather than patched: the panel is a dozen
            // elements, its state lives in _captureOpts, and there is no
            // half-edited field to lose.
            if (this._savePanel && this._saveAnchor && !this._captureBusy) {
                this._rebuildSavePanel(true);      // every size in it just changed
            }
        }

        // RENDER (Core drawing logic)
        /**
         * May a throw keep spinning after the user lets go?
         *
         * Two tests, and the second is the one that matters. A COASTING SPIN IS
         * NOT A GESTURE: isDragging is already false while it runs, so the
         * cartoon's gesture degrade does not apply and every coasting frame is
         * drawn at FULL cost - outline and all. On a structure that was only
         * just keeping up during the drag, letting go is therefore the most
         * expensive thing that can happen, and it goes on redrawing for a
         * second or more after the user has stopped asking for anything.
         *
         * So inertia is allowed only where a full-quality frame is actually
         * affordable, measured the same way the ink degrade measures it
         * (the cheapest of the last five inked frames - see the note there on
         * why the minimum and not the median), and never above the segment
         * cutoff. Cost is the honest test - a segment count says nothing about
         * canvas size, detail or the machine - but the count stays as a floor
         * for styles that never report a time.
         */
        _inertiaAllowed() {
            return this.smoothAnimationOk();
        }

        /**
         * Will the GPU draw this frame? Asked by anything that budgets a frame,
         * because the answer changes what a frame COSTS by more than an order of
         * magnitude and every cost heuristic here predates it.
         *
         * The conditions are the two draw hooks' own, kept together so they
         * cannot drift: the flag, a working WebGL2, and an entry point for the
         * current style. Still a guess and not a promise - the hook may decline
         * the frame for a reason only it can see (a lost context, an export
         * canvas) - so callers must stay correct if it turns out wrong. Every
         * caller does: they choose between two ways of drawing the same picture.
         */
        /* THE GPU TUBE FRAME, and everything it needs to draw one.
         *
         * The 2D tube pass and this one want almost disjoint things. The 2D
         * pass needs a depth order, per-endpoint cap flags and a projected
         * screen position for every atom, because it strokes the picture itself
         * with a painter that has no depth buffer. The GPU needs the segment
         * list, the colours and the view scale, and derives the rest on the
         * card. This method is that short list; the long one below it is what
         * the 2D pass still runs when this returns false.
         *
         * Returns false for anything it cannot do - no WebGL2, a lost context,
         * an export context - having done no work worth speaking of, so the
         * caller falls through to the full path unharmed.
         */
        /* WILL THE GPU TUBE PATH TAKE THIS FRAME? Asked before the rotation
         * loop, which is why it cannot simply be "did _tubeGPUFrame succeed".
         * It repeats the refusals _tubeGPUFrame itself makes, and like
         * _gpuWillDraw it is a guess: being wrong costs one rotation done late
         * rather than early, never a wrong picture.
         */
        _tubeGPUWillTake(ctx) {
            return this.style !== 'cartoon' && this._gpuWillTake(ctx);
        }

        /* The same question for either style, and the one the CLEAR depends on.
         * Same standing as _gpuWillDraw: a guess made before the attempt, whose
         * cost when wrong is a repaint, never a wrong picture.
         */
        _gpuWillTake(ctx, style) {
            if (this.useGPU !== true) return false;
            // INVARIANT: DRAW IS A 2D EFFECT, so the frame has to be a 2D one.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l2704-draw-is-a-2d-effect-so-the
            if (this.drawMode) return false;
            const G = window.py2dmolCartoonGPU;
            if (!G) return false;
            if ((style || this.style) === 'cartoon') {
                if (typeof G.render !== 'function' || !window.py2dmolCartoon) return false;
            } else if (typeof G.renderTube !== 'function') return false;
            // A 2D CANVAS IS A 2D CANVAS, the screen's or an export's. It used
            // to insist on the screen one, which is why Capture was always the
            // 2D drawing however the viewer was drawn: saveImage renders into a
            // canvas of its own at k times the size, and that is a display of
            // k times the density as far as this stage is concerned. An SVG
            // context is still refused - there is no vector to hand back from a
            // raster - and so is a buffer the driver will not make that big,
            // which the GPU module checks for itself.
            if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
            return true;
        }

        /* THE POINT THE VIEW TURNS ABOUT. O(1), and separate from the rotation
         * because a pan reads _viewCenter on the next gesture whether or not
         * anything was rotated this frame.
         */
        _computeViewCentre(object) {
            if (object === undefined && this.objectsData && this.currentObjectName) {
                object = this.objectsData[this.currentObjectName];
            }
            let c = this.viewerState.center;
            if (!c) {
                if (object && object.totalPositions > 0) {
                    const s = object.globalCenterSum;
                    const tp = object.totalPositions;
                    const xf = (!this.multiState || !this.multiState.enabled) ? object.alignTransform : null;
                    const xt = xf && xf.t ? xf.t : null;
                    const xu = xf && xf.u ? xf.u : null;
                    let gc = (this._gcObj === object) ? this._gcVal : null;
                    if (!gc || this._gcN !== tp || this._gcX !== s.x
                        || this._gcY !== s.y || this._gcZ !== s.z || this._gcXf !== xf) {
                        const inv = 1 / tp;
                        const gx = s.x * inv, gy = s.y * inv, gz = s.z * inv;
                        gc = (xt && xu)
                            ? new Vec3(
                                xt[0] + xu[0] * gx + xu[1] * gy + xu[2] * gz,
                                xt[1] + xu[3] * gx + xu[4] * gy + xu[5] * gz,
                                xt[2] + xu[6] * gx + xu[7] * gy + xu[8] * gz)
                            : new Vec3(gx, gy, gz);
                        this._gcObj = object;
                        this._gcVal = gc;
                        this._gcN = tp;
                        this._gcX = s.x;
                        this._gcY = s.y;
                        this._gcZ = s.z;
                        this._gcXf = xf;
                    }
                    c = gc;
                } else {
                    c = this._zeroVec3 || (this._zeroVec3 = new Vec3(0, 0, 0));
                }
            }
            // A pan MOVES this point; remember it so the first drag has
            // something to move even when the view is still on the default
            // (null) centre.
            const vc = this._viewCenter;
            if (vc) { vc.x = c.x; vc.y = c.y; vc.z = c.z; }
            else this._viewCenter = { x: c.x, y: c.y, z: c.z };
            return c;
        }

        /* EVERY POSITION INTO VIEW SPACE: the object's own rotation_matrix
         * (best_view) first, then the user's. Lifted out of _renderToContext
         * unchanged so that the GPU tube path can decide not to call it.
         */
        /**
         * IS THE RIBBON TRACE WORTH RECORDING? Asked by both painters, so the
         * cap is one number in one place rather than the same 20,000 written
         * into geom's caller and into paintgl's.
         *
         * It is about five points per residue: nothing on a protein, two
         * million numbers on a capsid - where the ribbons are a pixel wide and
         * the difference between a chord and a curve does not exist.
         */
        _wantRibbonTrace() {
            const n = (this.coords || []).length;
            const sc = this.sidechainMap ? this.sidechainMap.size : 0;
            return (n - sc) <= 20000;
        }

        /**
         * THE DRAWN RIBBON'S CENTRE LINE, KEPT IN A SPACE THAT SURVIVES A
         * TURN.
         *
         * cartoon/geom.js records it in ROTATED space - `M * (v - c)` for the
         * rotation and view centre of the frame that drew it - which is fine
         * for the 2D painter, that runs geom every frame, and useless on the
         * GPU path, where geom runs only on a mesh REBUILD and the reader
         * turns the view between rebuilds. A trace kept in that space is the
         * last rebuild's picture: feeding it to the projection put the PICKER
         * on stale geometry and `tests/multi_object.py` reported "nothing was
         * pickable even while drawn".
         *
         * So it is stored the way the coordinates themselves are - before the
         * user rotation and the centring - and re-rotated at use. Both
         * painters call this while their own frame's rotation is still
         * current, which is what makes the inverse below the right one.
         */
        _storeRibbonTrace(samples) {
            if (!samples || !samples.length) { this._ribbonTrace = null; return; }
            const m = this.viewerState.rotation;
            const m00 = m[0][0], m10 = m[1][0], m20 = m[2][0];
            const m01 = m[0][1], m11 = m[1][1], m21 = m[2][1];
            const m02 = m[0][2], m12 = m[1][2], m22 = m[2][2];
            const object = this.objectsData[this.currentObjectName];
            const c = this._computeViewCentre(object) || { x: 0, y: 0, z: 0 };
            const cx = c.x, cy = c.y, cz = c.z;
            const out = [];
            for (let i = 0; i < samples.length; i++) {
                const pts = samples[i];
                if (!pts || !pts.length) continue;
                const flat = new Float64Array(pts.length * 3);
                for (let k = 0, o = 0; k < pts.length; k++, o += 3) {
                    const p = pts[k];
                    const px = p[0], py = p[1], pz = p[2];
                    // M is orthonormal, so its inverse is its transpose
                    flat[o] = m00 * px + m10 * py + m20 * pz + cx;
                    flat[o + 1] = m01 * px + m11 * py + m21 * pz + cy;
                    flat[o + 2] = m02 * px + m12 * py + m22 * pz + cz;
                }
                out[i] = flat;
            }
            this._ribbonTrace = out;
        }

        /* WHAT A ROTATION NEEDS THAT DOES NOT CHANGE PER POSITION. Taken once
         * so the full loop and the partial one below cannot disagree about the
         * matrices or the centre - which is the only way a halo could land
         * somewhere the picture is not.
         */
        
        /* ONE POINT INTO VIEW SPACE, written into `out` (anything with x, y, z:
         * a Vec3 of rotatedCoords, or a scratch object). The whole of the
         * arithmetic, once: the object's own rotation (best_view) about its
         * centre, then the user's about the view centre. _rotateAt is this at a
         * position and _modelToView is this for a point a plugin hands in -
         * there is no third copy to drift.
         */
        
        /* ONE POSITION INTO VIEW SPACE. Both rotation paths call this; there is
         * no second copy of the arithmetic to drift.
         */
        
        /* A MODEL-SPACE POINT INTO VIEW SPACE, THE WAY A POSITION GOES - for the
         * plugins, whose geometry is in the coordinates of the file it came
         * from. `xf` is the object's alignment, {t, u} as parts/align.js holds
         * it: _resolvedFrame applies it to every coordinate on the way in, so a
         * point that skips it lands where the file put the object and not where
         * the picture shows it. Pass null for an object that has none. Returns
         * a fresh [x, y, z] in Angstrom, about the view centre.
         */
        
        
        
        /* SETTLE A DEFERRED ROTATION. Called by everything that reads
         * rotatedCoords on a GPU frame: picking, the selection halo, and
         * renderApp when it rebuilds the cartoon mesh. Cheap and idempotent -
         * a no-op unless a frame actually skipped the loop.
         */
        
        /**
         * A SCREEN-SPACE INDEX FOR PICKING, so a hover is not a scan of the
         * whole structure.
         *
         * pickResidueAt walks every segment and every position on every call,
         * and the mousemove handler calls it on every move to keep the sequence
         * panel's hover readout current. That is fine at a few thousand
         * positions and it is not fine at two million:
         *
         *     1AOI   1,103 positions      0.14 ms a pick
         *     9FOG   3,559                0.10 ms
         *     1M4X   2,081,520           44.3 ms a pick, 3.9 s per 100 moves
         *
         * A capsid froze the page while the pointer was over it, to update a
         * readout - and threw the answer away unchanged most of the time, since
         * the handler only acts when the picked residue CHANGES.
         *
         * THE INDEX IS A UNIFORM GRID OVER THE CANVAS, and the trick that makes
         * a query one cell lookup rather than a neighbourhood search is that
         * each item is inserted into every cell its own PICK RADIUS reaches.
         * So a point is a candidate exactly when the cursor's cell is one it
         * was inserted into, and the exact test that follows is unchanged.
         *
         * 🔴 A SEGMENT CAN BE LONGER THAN THE SCREEN. At high zoom one CA-CA
         * bond spans many cells, and inserting it into all of them is worse
         * than not indexing it. Anything covering more than SEG_CELL_LIMIT
         * cells goes in a `big` list that every query checks - bounded work,
         * and correct rather than clever.
         *
         * 🔴 AND THE CANDIDATES ARE SORTED BACK INTO INDEX ORDER. `offer`
         * resolves an exact tie - same depth to 1e-6, same distance - by
         * keeping the first it saw, so visiting candidates in cell order rather
         * than index order could pick the other one of a tied pair. Sorting
         * costs nothing on a handful of candidates and makes the indexed answer
         * identical to the exhaustive one, which tests/pick_index.py checks
         * point by point rather than trusting this paragraph.
         */
        _pickIndex(w, h) {
            const fid = this.screenFrameId;
            const cached = this._pickIdx;
            if (cached && cached.fid === fid && cached.w === w && cached.h === h) {
                return cached;
            }
            const CELL = 32;
            const SEG_CELL_LIMIT = 24;
            const cols = Math.max(1, Math.ceil(w / CELL));
            const rows = Math.max(1, Math.ceil(h / CELL));
            const pts = new Array(cols * rows);
            const segCells = new Array(cols * rows);
            const naCells = new Array(cols * rows);
            const bigSegs = [];
            const bigNa = [];
            const PICK_W = PICK_WIDTH_SCALE;
            const sx = this.screenX; const sy = this.screenY;
            const sr = this.screenRadius; const sv = this.screenValid;

            // which cells a screen-space box touches, clipped to the grid
            const c0 = (v) => Math.max(0, Math.min(cols - 1, Math.floor(v / CELL)));
            const r0 = (v) => Math.max(0, Math.min(rows - 1, Math.floor(v / CELL)));
            const touches = (x0, y0, x1, y1) => (x1 >= 0 && y1 >= 0 && x0 <= w && y0 <= h);

            if (sx && sv) {
                for (let i = 0; i < sx.length; i++) {
                    if (sv[i] !== fid) continue;
                    const rad = Math.max(4, sr[i]) * PICK_W;
                    const x0 = sx[i] - rad; const y0 = sy[i] - rad;
                    const x1 = sx[i] + rad; const y1 = sy[i] + rad;
                    if (!touches(x0, y0, x1, y1)) continue;
                    const ca = c0(x0); const cb = c0(x1);
                    const ra = r0(y0); const rb = r0(y1);
                    for (let cy = ra; cy <= rb; cy++) {
                        for (let cx = ca; cx <= cb; cx++) {
                            const k = cy * cols + cx;
                            (pts[k] || (pts[k] = [])).push(i);
                        }
                    }
                }
            }
            const segs = this.segmentIndices;
            if (segs && sx && sv) {
                for (let s2 = 0; s2 < segs.length; s2++) {
                    const a = segs[s2].idx1; const b = segs[s2].idx2;
                    if (sv[a] !== fid || sv[b] !== fid) continue;
                    const rad = Math.max(Math.max(4, sr[a]), Math.max(4, sr[b])) * PICK_W;
                    const x0 = Math.min(sx[a], sx[b]) - rad;
                    const y0 = Math.min(sy[a], sy[b]) - rad;
                    const x1 = Math.max(sx[a], sx[b]) + rad;
                    const y1 = Math.max(sy[a], sy[b]) + rad;
                    if (!touches(x0, y0, x1, y1)) continue;
                    const ca = c0(x0); const cb = c0(x1);
                    const ra = r0(y0); const rb = r0(y1);
                    if ((cb - ca + 1) * (rb - ra + 1) > SEG_CELL_LIMIT) {
                        bigSegs.push(s2);
                        continue;
                    }
                    for (let cy = ra; cy <= rb; cy++) {
                        for (let cx = ca; cx <= cb; cx++) {
                            const k = cy * cols + cx;
                            (segCells[k] || (segCells[k] = [])).push(s2);
                        }
                    }
                }
            }
            const naPick = (this._naPickId === fid) ? this._naPick : null;
            if (naPick) {
                for (let k2 = 0; k2 < naPick.length; k2++) {
                    const q = naPick[k2].poly;
                    if (!q || !q.length) continue;
                    let x0 = Infinity; let y0 = Infinity;
                    let x1 = -Infinity; let y1 = -Infinity;
                    for (let v = 0; v < q.length; v++) {
                        if (q[v][0] < x0) x0 = q[v][0];
                        if (q[v][0] > x1) x1 = q[v][0];
                        if (q[v][1] < y0) y0 = q[v][1];
                        if (q[v][1] > y1) y1 = q[v][1];
                    }
                    if (!touches(x0, y0, x1, y1)) continue;
                    const ca = c0(x0); const cb = c0(x1);
                    const ra = r0(y0); const rb = r0(y1);
                    if ((cb - ca + 1) * (rb - ra + 1) > SEG_CELL_LIMIT) {
                        bigNa.push(k2);
                        continue;
                    }
                    for (let cy = ra; cy <= rb; cy++) {
                        for (let cx = ca; cx <= cb; cx++) {
                            const k = cy * cols + cx;
                            (naCells[k] || (naCells[k] = [])).push(k2);
                        }
                    }
                }
            }
            const idx = { fid, w, h, cell: CELL, cols, rows, pts, segCells,
                naCells, bigSegs, bigNa };
            this._pickIdx = idx;
            if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).pickIndexBuilds = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).pickIndexBuilds || 0) + 1;
            }
            return idx;
        }

        /* PAY FOR THE SCREEN POSITIONS AT THE MOMENT SOMETHING READS THEM.
         *
         * On the GPU tube path the frame leaves an IOU rather than a
         * projection: rotatedCoords may be a view out of date and screenX and
         * friends may be unwritten. There are exactly two readers in the
         * codebase - pickResidueAt and _paintSelectionHalo - and both call this
         * first. A no-op on every other path, where the 2D pass has already
         * filled both as a side effect of drawing.
         */
        _ensurePickProjection() {
            this._ensureRotated();
            const ap = this._appPickPending;
            if (ap) {
                this._appPickPending = null;
                const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
                if (G && typeof G.projectPending === 'function') {
                    G.projectPending(this, ap, null);
                }
            }
            const p = this._pickPending;
            if (p) {
                this._pickPending = null;
                this._projectForPicking(p.dw, p.dh, p.scale);
            }
        }

        /**
         * THE POSITIONS ONE STYLE DRAWS, and only those: an object's own
         * positions, intersected with whatever the visibility mask allows.
         *
         * CACHED, because both painters key their geometry on the mask BY
         * IDENTITY - a fresh Set every frame is a rebuilt mesh every frame.
         * The answer depends on the drawn set, the mask and the array, and on
         * nothing else; all three are only ever replaced, never edited.
         */
        _styleMaskFor(names, slot, baseMask) {
            const cache = this._styleMaskCache || (this._styleMaskCache = {});
            // THE MASK THE FRAME STARTED WITH, passed in - not the live one.
            // The live one is being SWAPPED as each painter takes its turn, so
            // asking for the second painter's share while the first painter's
            // is installed intersected one object's positions with another
            // object's, and came out empty: the tube half of the frame simply
            // did not draw.
            const vis = baseMask === undefined ? this.visiblePositions : baseMask;
            const key = names.join(',');
            const hit = cache[slot];
            if (hit && hit.vis === vis && hit.arr === this.coords && hit.key === key) {
                return hit.out;
            }
            const own = this.positionsOfObjects(names);
            let out = own;
            if (vis) {
                out = new Set();
                for (const i of own) if (vis.has(i)) out.add(i);
            }
            cache[slot] = { vis, arr: this.coords, key, out };
            return out;
        }

        /**
         * TWO PAINTERS, ONE FRAME.
         *
         * An object carries its own style, so a merge can hold a ribosome
         * drawn as a tube beside a peptide drawn as a ribbon. The two are
         * different geometry models and stay different - but on the GPU they
         * write into the same framebuffer with the same depth buffer, so
         * interleaving them is free and exact: nearer wins, per pixel, with no
         * sorting anywhere. (The 2D path cannot do this. Its painter resolves
         * overlap by paint order, and two independent sorts cannot be merged
         * without one depth-sorted stream across both models - which is the
         * problem docs/PAINT_ORDER.md records every attempt at.)
         *
         * Each painter is shown only its own objects, by swapping the
         * visibility mask for the duration: both of them already build their
         * geometry from that mask and key it on the mask's contents, so
         * subsetting comes for free and each keeps its own mesh.
         *
         * ONE DEPTH RANGE FOR BOTH. Each model normally maps view z through
         * its OWN bounding range, and two different ranges are two different
         * depth scales - the picture would sort by which model a pixel came
         * from rather than by depth. The range handed to both is the drawn
         * extent, which contains everything either of them can draw.
         */
        /**
         * THE STYLE THE PICTURE IS DRAWN IN.
         *
         * `this.style` is the style of the object being EDITED - what the
         * Style panel describes and what a switch back to single-object mode
         * restores. It is not always what is on screen: light one eye on an
         * object you are not editing and the picture is that object's, so it
         * is drawn the way THAT object wants to be drawn.
         *
         * With two styles among the drawn objects there is no single answer
         * and the mixed path takes the frame; this returns the edited object's
         * so that everything downstream still has one to fall back on.
         */
        _drawStyle() {
            if (!this.shownObjects || !this.shownObjects.size) {
                return this.styleForObject(this.currentObjectName);
            }
            const groups = this.drawnStyleGroups();
            if (groups.size === 1) return groups.keys().next().value;
            return this.style;
        }

        _mixedGPUFrame(ctx, displayWidth, displayHeight, colors, object, groups) {
            const G = window.py2dmolCartoonGPU;
            if (!G || !G.render || !G.renderTube || !window.py2dmolCartoon) return false;
            if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
            const cartoonNames = groups.get('cartoon') || [];
            const tubeNames = groups.get('tube') || [];
            if (!cartoonNames.length || !tubeNames.length) return false;
            const framed = this.drawnStats() || object;
            // ...AND NO WIDER THAN IT HAS TO BE. Every depth bias in both
            // shaders - the outline's, the tube's skirt and caps - is a
            // constant in NDC, so widening the range makes each of them stand
            // for a LARGER distance in Angstrom. Measured on 1TIM + 1UBQ with
            // a range 20% too wide: the cartoon's outline lost to the tube
            // behind it over a fifth of the pixels where the two overlap.
            // maxExtent is already the bounding radius of what is drawn; the
            // margin covers a capsule's bulge and a ribbon's thickness.
            const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
            const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(this));
            const baseR = ((framed && framed.maxExtent > 0) ? framed.maxExtent : 30) + 4;
            const R = (layersActive && typeof layers.expandRadius === 'function')
                ? layers.expandRadius(this, baseR, framed) : baseR;
            const z = this._mixComposeZ || (this._mixComposeZ = [0, 0]);
            z[0] = -R; z[1] = R;
            const composeC = this._mixComposeC || (this._mixComposeC = { keep: false, blit: false, deferPresent: false, z });
            composeC.keep = false; composeC.blit = false; composeC.deferPresent = layersActive; composeC.z = z;
            const composeT = this._mixComposeT || (this._mixComposeT = { keep: false, blit: true, deferPresent: false, z });
            composeT.blit = true; composeT.deferPresent = false; composeT.z = z;
            const keep = this.visiblePositions;
            const keepStyle = this.style;
            this._keepStyleSettings(keepStyle);
            let prev = null;
            let drew = false;
            try {
                this.visiblePositions = this._styleMaskFor(cartoonNames, 'cartoon', keep);
                this.style = 'cartoon';
                prev = this._installStyleProfile('cartoon');
                const okC = G.render(this, ctx, displayWidth, displayHeight, colors, composeC);
                this.visiblePositions = this._styleMaskFor(tubeNames, 'tube', keep);
                this.style = 'tube';
                this._installStyleProfile('tube');
                // ...and it only KEEPS the frame if there is one to keep
                composeT.keep = !!okC;
                const okT = this._tubeGPUFrame(ctx, displayWidth, displayHeight,
                    colors, object, composeT);
                // the tube declining after the cartoon drew would leave the
                // frame on the offscreen canvas and never on the page
                if (okC && !okT) {
                    if (layersActive && typeof layers.compositeDeferred === 'function') {
                        layers.compositeDeferred(this, displayWidth, displayHeight, z);
                    }
                    G.blit(ctx);
                }
                drew = !!okC || !!okT;
                // WHICH HALF DREW, for the probes: two painters that decline
                // silently are indistinguishable from one that drew badly.
                if (typeof window !== 'undefined') {
                    (window.__py2dmolDebug || (window.__py2dmolDebug = {})).mixedFrame = { cartoon: !!okC, tube: !!okT,
                        nCartoon: this._styleMaskFor(cartoonNames, 'cartoon', keep).size,
                        nTube: this._styleMaskFor(tubeNames, 'tube', keep).size };
                }
            } finally {
                this.visiblePositions = keep;
                this.style = keepStyle;
                this._restoreStyleProfile(prev);
            }
            return drew;
        }

        _tubeGPUFrame(ctx, displayWidth, displayHeight, colors, object, compose) {
            const G = window.py2dmolCartoonGPU;
            if (!G || !G.renderTube) return false;
            // the same refusals renderTube makes, asked before spending
            // anything: an SVG export wants the vector the 2D pass produces,
            // and there is none in a raster. A PNG export is a canvas like any
            // other and the GPU draws it - see _gpuWillTake.
            if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;

            const segments = this.segmentIndices;
            const n = segments ? segments.length : 0;
            if (!n) return false;

            // WHICH SEGMENTS ARE DRAWN - and in no particular order, which is
            // the whole point of being here. The 2D pass sorts this list back
            // to front because its painter has nothing else to resolve overlap
            // with; the GPU has a depth buffer.
            //
            // KEPT BETWEEN FRAMES. The answer depends on the mask and the
            // segment list and on nothing else - not on the view - so turning
            // the model does not change it. Rescanning anyway cost 2.5 ms of a
            // 20 ms frame at 320,000 positions.
            //
            // Pointer comparison is exact here: core/mol.js only ever
            // ASSIGNS visiblePositions (null, a new Set, or a freshly combined
            // one) and rebuilds segmentIndices into a new array. Neither is
            // edited in place, so an unchanged pointer is an unchanged answer.
            const vis = this.visiblePositions;
            // ...and the backbone switch, which changes WHICH segments are in
            // the list. Left out of the key the cached order outlived the
            // toggle and the backbone stayed on screen until something else
            // invalidated it.
            const noBB = this.backboneHiddenSet();
            let order = this._gpuTubeOrder;
            let cnt;
            if (order && this._gpuTubeVisSrc === vis && this._gpuTubeSegSrc === segments
                    && this._gpuTubeSegN === n && this._gpuTubeNoBB === noBB) {
                cnt = this._gpuTubeCount;
            } else {
                if (!order || order.length < n) order = this._gpuTubeOrder = new Int32Array(n);
                cnt = 0;
                for (let i = 0; i < n; i++) {
                    const s = segments[i];
                    let ok;
                    if (noBB && !this._isSidechainSegment(s)
                            && noBB.has(s.idx1) && noBB.has(s.idx2)) {
                        ok = false;
                    } else if (!vis) {
                        ok = true;
                    } else if (s.type === 'C' && s.contactIdx1 !== undefined
                            && s.contactIdx2 !== undefined) {
                        // a contact is visible with its ORIGINAL endpoints, not
                        // the intermediate positions it was expanded into
                        ok = vis.has(s.contactIdx1) && vis.has(s.contactIdx2);
                    } else {
                        ok = vis.has(s.idx1) && vis.has(s.idx2);
                    }
                    if (ok) order[cnt++] = i;
                }
                this._gpuTubeVisSrc = vis;
                this._gpuTubeNoBB = noBB;
                this._gpuTubeSegSrc = segments;
                this._gpuTubeSegN = n;
                this._gpuTubeCount = cnt;
            }
            if (!cnt) return false;

            // THE VIEW SCALE, the one number from the block below that is still
            // needed up here: the GPU draws with it and a pan drag converts
            // screen pixels to Angstroms with it. Arithmetic, not a pass.
            const scale = this._viewportScale(displayWidth, displayHeight, object);
            this._viewScale = scale;
            const pxScale = this._exportPxScale || 1;

            // renderShadows is FALSE and not a question. The CPU occlusion pass
            // is what this path exists to not run; the GPU computes its own from
            // a depth prepass, at a cost that follows pixels rather than
            // segments.
            const tubeInput = this._gpuTubePassInput || (this._gpuTubePassInput = {
                order: null, count: 0, segments: null, segData: null, colors: null,
                shadows: null, tints: null, renderShadows: false, outlineWidthPx: 0,
                compose: null, object: null,
            });
            tubeInput.order = order;
            tubeInput.count = cnt;
            tubeInput.segments = segments;
            tubeInput.segData = this.segData;
            tubeInput.colors = colors;
            tubeInput.outlineWidthPx = this.relativeOutlineWidth * pxScale;
            tubeInput.compose = compose || null;
            tubeInput.object = object;
            const tubeOk = G.renderTube(this, ctx, displayWidth, displayHeight, tubeInput);
            tubeInput.order = null; tubeInput.segments = null; tubeInput.segData = null;
            tubeInput.colors = null; tubeInput.compose = null; tubeInput.object = null;
            if (!tubeOk) return false;

            // NOT PROJECTED NOW. Nothing in the picture needs screen
            // positions - the card has them - and the two things that do
            // (pickResidueAt, _paintSelectionHalo) run on an event, not on a
            // frame. What is recorded is enough to do it when one of them asks.
            this._appPickPending = null;
            const pp = this._pickPendingScratch || (this._pickPendingScratch = { dw: 0, dh: 0, scale: 1 });
            pp.dw = displayWidth; pp.dh = displayHeight; pp.scale = scale;
            this._pickPending = pp;
            return true;
        }

        /* SCREEN POSITIONS FOR EVERYTHING THAT IS NOT THE PICTURE - picking,
         * the selection halo, the sequence overlay. The 2D pass writes these as
         * a side effect of projecting each segment's endpoints; nothing on the
         * GPU path projects on the CPU at all, so they are written here.
         *
         * A flat loop over positions rather than a walk over segment endpoints
         * with a per-position "did I already do this one" test: same answer,
         * and it was 6.3 ms of a 60 ms frame done the other way. The cartoon
         * path has its own version of this (projectPositions in
         * cartoon/paintgl.js) for the same reason.
         */
        /**
         * HOW BIG POSITION i IS ON SCREEN - the two answers, from one place.
         *
         *   drawn  the radius of the thing that is actually painted. What
         *          anything MARKING the position measures off.
         *   pick   the radius that counts as a hit, which is deliberately
         *          bigger than the drawn thing for a ribbon: a residue is a
         *          click target the size of a residue, not the width of the
         *          tape drawn through it.
         *
         * The two differ, and confusing them is what put a selection band
         * through the middle of a metal: the band took the picking radius and
         * halved it, which is a fair estimate of a RIBBON's width and simply
         * wrong for a ball drawn at a known radius.
         *
         * A LONE ATOM IS THE CASE THE ESTIMATE CANNOT COVER. It is not a
         * segment of anything - it is drawn as a ball of its element's van der
         * Waals radius, a zinc 1.39 A against a potassium's 2.75 - so its size
         * comes from the element and follows the zoom, and there is nothing to
         * estimate. Everything else keeps the old estimate exactly.
         *
         * Here rather than in either caller because there are TWO projections
         * (this and projectPosition, the older per-position one) and they had
         * already drifted: sizing a metal in one of them left the other
         * handing out the width of a bond.
         */
        
        /**
         * THE SCREEN POSITIONS DESCRIBE A PICTURE THAT IS NO LONGER THERE.
         *
         * screenX/Y and friends are written once per drawn frame and stamped
         * with screenFrameId; everything that reads them (pickResidueAt, the
         * selection halo) checks the stamp. A frame that draws NOTHING never
         * runs the projection loop, so the stamps from the last real frame
         * stayed valid and the picker went on answering out of them: with every
         * object switched off, clicking blank canvas selected a residue, and
         * double-clicking it selected a whole chain of a molecule that was not
         * on screen.
         *
         * Bumping the id is the whole invalidation - every stamp is now stale.
         * The pending GPU projection has to go with it, or _ensurePickProjection
         * would re-stamp the very coordinates being retired.
         */
        
        /* WHAT A PROJECTION NEEDS THAT DOES NOT CHANGE PER POSITION. Same
         * argument as _rotationCtx: the full loop and _projectMarks share it,
         * so they cannot disagree about the camera.
         */
        
        /* ONE POSITION ONTO THE SCREEN. */
        
        /**
         * PROJECT A HANDFUL OF POSITIONS, FOR THE SELECTION HALO.
         *
         * The halo needs screen positions for what is MARKED - a few residues
         * and their side chains - and got them by rotating and projecting the
         * whole structure, every frame. On a 2,081,520-position capsid,
         * rotating with five residues selected:
         *
         *     nothing selected     0.13 ms a frame
         *     five selected       70.87 ms a frame   (31.6 rotating, 34.0 projecting)
         *
         * a 560x slowdown to draw a ring around five things. This does the same
         * arithmetic - literally, through _rotateAt and _projectAt - for the
         * marks alone.
         *
         * 🔴 IT LEAVES BOTH DEBTS STANDING. _pickPending and _rotPending are
         * NOT cleared, because the arrays are now partial: only the marks carry
         * the new frame id, and everything else carries an older one, so
         * `sv[i] === fid` is false for them - which is exactly what the halo
         * wants and exactly what picking must not be given. pickResidueAt calls
         * _ensurePickProjection, which finds the pending frame still there and
         * projects the lot. So a frame pays for the marks and a CLICK pays for
         * the structure, which is the right way round: one happens sixty times
         * a second and the other when a person does something.
         *
         * Returns false when it cannot - no pending frame, arrays not sized -
         * and the caller falls back to the full projection.
         */
        
        
        /**
         * HOW MANY PIXELS PER ANGSTROM, and the only place that decides it.
         *
         * 🔴 THERE WERE TWO. The GPU tube path computes the scale for itself
         * (it does not run the 2D block at all) and the 2D block computed it
         * again a thousand lines later - the same padding, the same extent,
         * the same min(). Giving the two screen axes their true shares was
         * written into one of them and measured as no change at all, because
         * the default build draws the tube on the GPU and never reached it.
         *
         * The extent is a RADIUS - how big - and extentAspect is how it is
         * SHAPED, normalised so the longer screen axis is 1. Both axes used to
         * get the radius unchanged, which fits the structure into a SQUARE of
         * side min(w, h) whatever the window is: a 598x298 viewer drew a rod
         * across 280 of its 598 pixels, laid out correctly by the best-view
         * search - which does read the aspect - and then framed as if the
         * canvas were square.
         *
         * The aspect is measured once, by parts/orient.js, under the rotation
         * it chose. Absent it is 1:1 and this is exactly what it always was.
         * It belongs to that rotation: turning a long structure end-on
         * afterwards can push it past the edge, and Orient reframes it.
         */
        /**
         * THE HALF-WIDTH AND HALF-HEIGHT BEING FRAMED, IN ANGSTROM.
         *
         * `extent`, `extentAspect` and `zoom` are four numbers that produce
         * exactly two, and the slack between them is where this file's camera
         * bugs have lived: orient and focus normalising the aspect differently,
         * the aspect assigned on completion while the extent interpolated, a
         * session saving one and not the other, a cached mesh dividing out the
         * size and not the shape, a linear zoom ramp against a geometric
         * extent. None of those are expressible once there is one answer.
         *
         *   extent * aspect.x  is the half-width the view span asks for
         *   dividing by zoom   is the same as multiplying the scale by it
         *
         * so the whole view span is this pair, and the scale is what fits it.
         * The three places that used to combine the fields themselves -
         * _viewportScale, cartoon/paintgl.js's view-span multiplier, and the
         * flight in parts/orient.js - ask here instead.
         *
         * @returns {{x: number, y: number}} Angstrom
         */
        /**
         * THE PROJECTION THE VIEWER IS ON: the slider when there is one, the
         * config when there is not.
         *
         * 🔴 IT WAS `slider ? value : 1` IN FOUR PLACES, so an embed and a
         * notebook - neither of which has an ortho slider - were ALWAYS
         * orthographic, whatever the config said. `normalizeConfig` carried
         * `rendering.ortho` and nothing read it: the same family as the `gpu`
         * and `shade` keys before it, except that this one is also documented
         * in viewer.py's signature and in embed.html, so three surfaces
         * promised a setting that did nothing.
         */
        
        
        
        _gpuWillDraw(ctx) {
            if (this.useGPU !== true) return false;
            if (this.drawMode) return false;      // see _gpuWillTake
            // 🔴 AND THE CONTEXT, WHEN THERE IS ONE. This asked from STATE
            // alone, and the comment beside it said being wrong costs a
            // repaint and never a wrong picture - which was true while the
            // answer only chose WHEN to do work. It also gates the CPU
            // occlusion pass, and that is work the fallback NEEDS: an SVG
            // export refuses the GPU (see _gpuWillTake) but this said yes, so
            // the shadows were never computed and the vector came out flat.
            // gpu + tube + svg, reported as "the shadow is lost".
            if (ctx && (ctx.getSerializedSvg || !ctx.drawImage || !ctx.canvas)) {
                return false;
            }
            const G = window.py2dmolCartoonGPU;
            if (!G || typeof G.available !== 'function' || !G.available()) return false;
            return this.style === 'cartoon'
                ? (typeof G.render === 'function' && !!window.py2dmolCartoon)
                : typeof G.renderTube === 'function';
        }

        /**
         * Can this structure carry a SMOOTH ANIMATION - one that draws many
         * frames in a row at full quality and is judged on whether it flows?
         *
         * Three things ask: inertia after a throw, the orient fly-to, and any
         * future tween. They all fail the same way. An animation that cannot
         * hold a frame rate does not read as slow, it reads as BROKEN - a
         * one-second orient at 80 ms a frame is twelve frames, which is a
         * slideshow, and a throw that stutters feels like the viewer has locked
         * up. Jumping straight to the answer is not a degraded version of the
         * animation, it is the better outcome.
         *
         * Two tests, because they catch different things. The measured cost is
         * the honest one - it knows about canvas size, detail and the machine,
         * none of which a count does. It is also the one that goes stale, so
         * the history behind it is keyed on the canvas as well as the object.
         * The segment count is a floor for the styles and first frames that
         * have never reported a cost.
         */
        smoothAnimationOk() {
            if (this._gpuWillDraw()) return !this._frameOverBudget();
            let visible = this.segmentIndices ? this.segmentIndices.length : 0;
            if (this.visiblePositions && this.segmentIndices) {
                visible = 0;
                for (let i = 0; i < this.segmentIndices.length; i++) {
                    const seg = this.segmentIndices[i];
                    if (this.visiblePositions.has(seg.idx1)
                        && this.visiblePositions.has(seg.idx2)) {
                        visible++;
                    }
                }
            }
            if (visible > this.LARGE_MOLECULE_CUTOFF) return false;
            return !this._frameOverBudget();
        }

        /**
         * Is a full-quality frame too expensive to draw during a gesture?
         * The cartoon plugin records the CHEAPEST of the last five INKED frames
         * as _lastInkedMs - every source of noise here only ever makes a frame
         * slower, so the cheapest of them is the one paying for the drawing
         * alone. Undefined means nothing has reported a cost yet (a style that
         * does not measure, or the very first frame), and an unknown cost is
         * not evidence of a slow one.
         */
        _frameOverBudget() {
            const budget = (typeof this.cartoonGestureInk === 'number')
                ? this.cartoonGestureInk : 25;
            // The same three-sample rule the ink degrade uses. A drag's or an
            // orient's FIRST full-quality frame is its most expensive - JIT and
            // cold caches - and vetoing the animation on that one sample is how
            // a structure that animates perfectly well got jumped instead of
            // flown. The plugin excludes cache-building frames from the history
            // outright; this guards the warm-up frames that follow one.
            const hist = this._inkedMs;
            if (!hist || hist.length < 3) return false;
            return this._lastInkedMs !== undefined && this._lastInkedMs > budget;
        }

        /**
         * A gesture that dropped the outline has to put it back. Without this
         * the last degraded frame is simply what stays on screen once the
         * gesture ends, and the outline never returns until something else
         * happens to redraw. One settle rather than a hook in each gesture
         * handler - there are four (mouseup, two touch paths, and the zoom
         * timeout, which does not re-render at all), and one settle also covers
         * gestures none of them know about.
         *
         * It RESCHEDULES while a gesture is still running rather than returning.
         * Bailing out was a real bug: the timer only has to land inside a
         * still-running gesture once - trivial during a slow scroll or a long
         * drag - and the settle was then lost for good, leaving the outline off
         * until something unrelated redrew.
         */
        _scheduleSettle() {
            if (this._disposed) return;
            clearTimeout(this._inkSettleTimer);
            this._inkSettleTimer = setTimeout(() => {
                this._inkSettleTimer = null;
                if (this._disposed) return;
                if (this.isDragging || this.isZooming) {
                    this._scheduleSettle();
                    return;
                }
                if (!this._inkSkipped) return;
                this._inkSkipped = false;
                this.render('gestureSettle');
            }, 140);
        }

        /**
         * ONE RENDER A FRAME, FOR A CONTROL THAT FIRES ON EVERY STEP.
         *
         * A range input fires `input` for every pixel of the drag, and four of
         * the style panel's sliders change GEOMETRY - detail, thickness, sheet
         * flat and width, which is the ribbon's own half-width. Each of those
         * events rebuilt the mesh synchronously: measured on 1UBQ, twelve
         * events gave twelve rebuilds, and on the structures the GPU path
         * exists for that is seconds of work for frames nobody sees, with the
         * slider frozen until they are done.
         *
         * Coalescing to one render per animation frame draws the value the
         * slider actually stopped at and nothing in between. The LAST event
         * always lands, because a frame is always scheduled when none is
         * pending and the callback reads the tag written most recently.
         *
         * 🔴 render() ITSELF STAYS SYNCHRONOUS, and that is deliberate. Dozens
         * of probes call render() and read pixels on the next line, and they
         * are right to - making the common path async to fix a slider would
         * trade a real cost for a much larger one. This is opt-in, and only the
         * handlers that fire in bursts use it.
         */
        renderSoon(reason = 'Unknown') {
            this._soonReason = reason;
            py2dmolScheduler.markDirty(this, reason);
        }

        /** Group mutating calls (colors, opacity, selections) into a single synchronous render(). */
        batch(fn) {
            this._batchDepth = (this._batchDepth || 0) + 1;
            try {
                return fn(this);
            } finally {
                this._batchDepth -= 1;
                if (this._batchDepth === 0 && this._batchPendingReason != null) {
                    const pending = this._batchPendingReason;
                    this._batchPendingReason = null;
                    this.render(pending);
                }
            }
        }

        render(reason = 'Unknown') {
            // A disposed viewer draws nothing, whoever still holds it.
            if (this._disposed) return;
            if (this._batchDepth > 0) {
                this._batchPendingReason = reason;
                return;
            }
            this._pendingSoon = false;
            this._zoomRaf = null;
            // A STYLE BEING SET WITHOUT DRAWING. _switchToObject restores an
            // object's style before its frames are loaded, so anything drawn
            // here is built out of the PREVIOUS object's coordinates and thrown
            // away a moment later - see setStyle's quiet flag.
            if (this._quietStyle || this._switchQuiet) return;
            // INVARIANT: ...AND A SIZE NOBODY CHOSE IS THE SAME KIND OF HOLD.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l3890-and-a-size-nobody-chose-i
            if (this.canvas && this.canvas.__viewportProvisional) return;
            // An auto slab follows its selection through a rotation; everything
            // below reads the planes, so it is brought up to date first.
            this._refreshAutoClip();
            if (this.currentFrame < 0) {
                // Clear canvas if no frame is set
                this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
                return;
            }
            const hasFrameListeners = !!(this._frameListeners && this._frameListeners.size > 0);
            const frameT0 = hasFrameListeners
                ? ((typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now())
                : 0;
            this._renderToContext(this.ctx, this.displayWidth, this.displayHeight);
            this._hasRenderedFirstFrame = true;
            if (this._inkSkipped) this._scheduleSettle();
            if (typeof this._onCameraRendered === 'function') {
                this._onCameraRendered(reason);
            }
            if (hasFrameListeners && this._frameListeners && this._frameListeners.size > 0) {
                const frameNow = (typeof performance !== 'undefined' && typeof performance.now === 'function')
                    ? performance.now() : Date.now();
                this._frameSeq = (this._frameSeq || 0) + 1;
                const frameEv = {
                    reason: reason ? String(reason) : '',
                    durationMs: Math.max(0, frameNow - frameT0),
                    frameSeq: this._frameSeq,
                };
                for (const cb of Array.from(this._frameListeners)) {
                    try { cb(frameEv); } catch (_) {}
                }
            }
        }

        // Core rendering logic - can render to any context (canvas, SVG, etc.)

        /**
         * THE PICTURE IS DRAWN IN THE DRAWN OBJECT'S STYLE - and with that
         * STYLE'S SETTINGS.
         *
         * `this.style` belongs to the object being EDITED, which is not always
         * the object on screen: pick a tube object, then switch ITS eye off,
         * and what is left is a cartoon while the renderer still holds tube's
         * numbers - thickness 0, no pencil, a 3.0 outline. The cartoon was
         * then drawn with them, which is a plain ribbon: the drawing dropped
         * to Ribbon while the preset dropdown still said Richardson, because
         * the preset had not changed. Only the numbers had.
         *
         * The mixed path already installs a profile per pass; this is the same
         * rule for an ordinary single-style frame, which is why both go
         * through _installStyleProfile.
         */
        _renderToContext(ctx, displayWidth, displayHeight) {
            // A SCREEN FRAME IS BRACKETED for the GPU painter, so a frame it
            // did not draw hides the layer it may be presenting under this
            // canvas (see paintgl's direct presentation). An export's context
            // is not the screen and is not bracketed.
            const G = window.py2dmolCartoonGPU;
            const screen = ctx === this.ctx && !!G && typeof G.screenFrame === 'function';
            if (screen) G.screenFrame(this, 'begin');
            try {
                this._renderGhosted(ctx, displayWidth, displayHeight);
            } finally {
                if (screen) G.screenFrame(this, 'end');
            }
        }

        /**
         * A GHOSTED SELECTION, ON THE 2D PAINTER: two frames and a crossfade.
         *
         * paintgl.js fades a residue through one texel and an ordered dither,
         * and the 2D painter had nothing - a setOpacity drew at full strength,
         * and a 0 that hides on the GPU drew solid here. It cannot be a
         * globalAlpha per primitive: cartoon/paint2d.js says why at "PAINT GOES
         * DOWN OPAQUE" - a ribbon is quads overlapping along their seams, and
         * at any alpha below 1 every overlap doubles up and the tessellation
         * shows through as a mesh.
         *
         * So the frame is drawn TWICE, whole, and blended. The first pass hides
         * every faded position; the second, on a canvas of its own, draws them
         * as well; the second goes over the first at the fade's alpha. Where
         * nothing faded is in view the two frames are the same pixels and the
         * blend changes nothing; where a faded piece lies in front, the reader
         * sees through it to what the first pass drew behind; where it lies
         * behind something solid it is covered in both. That is translucency
         * with the painter's own depth order and no mask - and the faded
         * piece's outlines fade with it, as they do on the GPU.
         *
         * One pass more per distinct alpha (in practice one), and none at all
         * when nothing is faded or the GPU will take the frame, which fades by
         * itself. An SVG export draws the second pass into the same file inside
         * a group carrying the opacity (core/svg.js's beginGroup).
         */
        _renderGhosted(ctx, displayWidth, displayHeight) {
            if (this._gpuWillTake(ctx, this._drawStyle())) {
                this._renderStyled(ctx, displayWidth, displayHeight);
                return;
            }
            const fade = (typeof this.drawnOpacity === 'function') ? this.drawnOpacity() : null;
            if (!fade || !fade.size) {
                this._renderStyled(ctx, displayWidth, displayHeight);
                return;
            }
            const svg = typeof ctx.getSerializedSvg === 'function';
            if (svg ? typeof ctx.beginGroup !== 'function'
                : !(ctx.canvas && ctx.drawImage && typeof document !== 'undefined')) {
                throw new Error('py2dmol: a faded selection needs a canvas or the SVG '
                    + 'context to draw on, and this context is neither');
            }
            const keep = this.visiblePositions;
            const passes = this._ghostMasks(fade, keep);
            try {
                this.visiblePositions = passes.solid;
                this._renderStyled(ctx, displayWidth, displayHeight, false);
                for (const { alpha, mask } of passes.levels) {
                    this.visiblePositions = mask;
                    if (svg) {
                        ctx.beginGroup(alpha);
                        try { this._renderStyled(ctx, displayWidth, displayHeight, false); }
                        finally { ctx.endGroup(); }
                        continue;
                    }
                    const cv = this._ghostCanvas || (this._ghostCanvas = document.createElement('canvas'));
                    if (cv.width !== ctx.canvas.width) cv.width = ctx.canvas.width;
                    if (cv.height !== ctx.canvas.height) cv.height = ctx.canvas.height;
                    const g = cv.getContext('2d');
                    g.setTransform(ctx.getTransform());
                    this._renderStyled(g, displayWidth, displayHeight, false);
                    ctx.save();
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.globalAlpha = alpha;
                    ctx.drawImage(cv, 0, 0);
                    ctx.restore();
                }
            } finally {
                this.visiblePositions = keep;
            }
            // ...and the band and the hover marks once, over the blend
            this._invalidateSelectionPreview();
            this._paintOverlays(ctx, this._exportPxScale || 1, true);
        }

        /**
         * The visibility each pass of _renderGhosted draws with: `solid`
         * without any faded position, and one mask per distinct alpha with that
         * alpha's positions added back. A 0 is in neither - it hides, as it
         * does on the GPU. Kept between frames on the fade's version and the
         * mask it was cut from, because a turn of the model changes neither
         * and a position Set the size of the structure is not free.
         */
        _ghostMasks(fade, keep) {
            const n = this.coords ? this.coords.length : 0;
            const key = ((this._opacityVersion || 0) + '|' + n + '|'
                + (this.drawnObjects ? this.drawnObjects().join(',') : ''));
            const c = this._ghostMaskCache;
            if (c && c.key === key && c.keep === keep) return c.passes;
            const solid = new Set();
            for (let i = 0; i < n; i++) {
                if ((!keep || keep.has(i)) && !fade.has(i)) solid.add(i);
            }
            const byAlpha = new Map();
            for (const [i, a] of fade) {
                if (!(a > 0) || i >= n || (keep && !keep.has(i))) continue;
                if (!byAlpha.has(a)) byAlpha.set(a, []);
                byAlpha.get(a).push(i);
            }
            const levels = [...byAlpha.keys()].sort((x, y) => y - x).map((alpha) => {
                const mask = new Set(solid);
                for (const i of byAlpha.get(alpha)) mask.add(i);
                return { alpha, mask };
            });
            const passes = { solid, levels };
            this._ghostMaskCache = { key, keep, passes };
            return passes;
        }

        _renderStyled(ctx, displayWidth, displayHeight, overlays = true) {
            const drawStyle = this._drawStyle();
            if (drawStyle === this.style) {
                this._drawFrame(ctx, displayWidth, displayHeight, overlays);
                return;
            }
            const styleWas = this.style;
            const profileWas = this._installStyleProfile(drawStyle);
            this.style = drawStyle;
            // WHAT THE FRAME WAS ACTUALLY DRAWN WITH, for the probes: the
            // fields are put back before anything outside can read them, so
            // there is otherwise no way to tell a Richardson from a ribbon
            // except by looking at the pixels.
            if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).drawProfile = { style: drawStyle,
                    thickness: this.cartoonThickness, pencil: this.cartoonPencil,
                    sheetFlat: this.cartoonSheetFlat,
                    outline: this.relativeOutlineWidth,
                    richardson: this.cartoonRichardson };
            }
            try {
                this._drawFrame(ctx, displayWidth, displayHeight, overlays);
            } finally {
                this.style = styleWas;
                this._restoreStyleProfile(profileWas);
            }
        }

        // Core rendering logic - can render to any context (canvas, SVG, etc.)
        /**
         * Which segment ends get a rounded cap: the OUTER ones.
         *
         * A segment end is outer when no other drawn segment shares that
         * position - the tip of a chain, or the edge of what visibility has
         * left on screen. Interior joints stay square, because a cap there
         * would show through the neighbour abutting it.
         *
         * Ninety-seven lines lifted out of _drawFrame, from between the shadow
         * pass and the projection loop. It closes over exactly three things -
         * free_vars said so before anything moved - and writes its answer into
         * this.segmentEndpointFlags, which it reads off the instance itself.
         *
         * @param {Array} segments - every segment, drawn or not
         * @param {Int32Array|Array} visibleOrder - indices of the drawn ones
         * @param {number} numRendered - how many of visibleOrder are live
         */
        _markOuterEndpoints(segments, visibleOrder, numRendered) {
        // DETECT OUTER ENDPOINTS - For rounded edges on outer segments
        // ====================================================================
        // Build a map of position connections to identify outer endpoints
        // Allocation-free endpoint detection
        // Use pre-computed adjList and frame-based tracking to avoid Map/Set creation

        // 1. Mark visible segments in the frame tracking array
        this.renderFrameId++;
        const currentFrameId = this.renderFrameId;
        const segmentOrder = this.segmentOrder;
        const segmentFrame = this.segmentFrame;

        for (let i = 0; i < numRendered; i++) {
            const segIdx = visibleOrder[i];
            segmentOrder[segIdx] = i; // Store render order (0 is furthest)
            segmentFrame[segIdx] = currentFrameId; // Mark as visible in this frame
        }

        // 2. Pre-compute which endpoints should be rounded
        // Iterate over visible segments and check their endpoints using adjList
        // Use Uint8Array for flags instead of Map
        const segmentEndpointFlags = this.segmentEndpointFlags;

        for (let i = 0; i < numRendered; i++) {
            const segIdx = visibleOrder[i];
            const segInfo = segments[segIdx];
            const isZeroSized = segInfo.idx1 === segInfo.idx2;
            const currentOrderIdx = i; // We know the order is 'i' from the loop
            const isPolymer = segInfo.type === 'P' || segInfo.type === 'D' || segInfo.type === 'R';

            // Extract properties once (used by both endpoint checks)
            const currentChainId = segInfo.chainId;
            const currentType = segInfo.type;

            // Helper to check if endpoint should be rounded
            const shouldRoundEndpoint = (positionIndex) => {
                // Zero-sized segments always round
                if (isZeroSized) return true;

                // Contacts always have rounded endpoints
                if (currentType === 'C') return true;

                // Check connected segments using static adjacency list
                const connectedSegments = this.adjList[positionIndex];
                if (!connectedSegments) return true; // Should not happen if adjList is built correctly

                // Filter for RELEVANT visible segments sharing this position
                let relevantCount = 0;
                let lowestOrderIdx = currentOrderIdx;

                const len = connectedSegments.length;
                for (let k = 0; k < len; k++) {
                    const otherSegIdx = connectedSegments[k];

                    // 1. Check visibility: must be in current frame
                    if (segmentFrame[otherSegIdx] !== currentFrameId) continue;

                    const otherSeg = segments[otherSegIdx];

                    // 2. Check connectivity type rules
                    let isRelevant = false;
                    if (isPolymer) {
                        // For polymers: must match type and chain
                        if (otherSeg.type === currentType && otherSeg.chainId === currentChainId) {
                            isRelevant = true;
                        }
                    } else {
                        // For ligands: only check other ligands
                        if (otherSeg.type === 'L') {
                            isRelevant = true;
                        }
                    }

                    if (isRelevant) {
                        relevantCount++;

                        // Check render order
                        const otherOrderIdx = segmentOrder[otherSegIdx];
                        if (otherOrderIdx < lowestOrderIdx) {
                            lowestOrderIdx = otherOrderIdx;
                        }
                    }
                }

                // Logic:
                // 1. If only 1 relevant segment (itself), it's an outer endpoint -> Round
                // 2. If multiple, only round if THIS segment is the one rendered first (lowest order)
                if (relevantCount <= 1) return true;

                return currentOrderIdx === lowestOrderIdx;
            };

            let flags = 0;
            if (shouldRoundEndpoint(segInfo.idx1)) flags |= 1; // Bit 0: Start
            if (shouldRoundEndpoint(segInfo.idx2)) flags |= 2; // Bit 1: End
            segmentEndpointFlags[segIdx] = flags;
        }
        }

    }

    // ...and the methods that live in sibling files, onto the class just made
    installMolParts(Pseudo3DRenderer);
    _cachedRendererCls = Pseudo3DRenderer;
    _cachedRendererParts = _molParts;
    }
    const RendererCls = _cachedRendererCls;

    // ...and the container wired to it: the canvas, the controls, the data
    // the page arrived with, and the public API. See parts/ui.js.
    //
    // TWO WIRERS, CHOSEN BY THE CONFIG AND NEVER BY WHAT HAPPENS TO BE LOADED.
    // parts/ui.js expects the notebook's markup - forty-two controls it looks
    // up by id - and parts/embed.js expects a bare canvas. A page that asks for
    // the embed and did not load it gets a clear error here, not the panel
    // wirer reaching for controls that are not there.
    const rawConfig = (window.py2dmol_configs || {})[viewerId]
        || window.viewerConfig || {};
    if (rawConfig.embed) {
        if (typeof wireEmbedUI !== 'function') {
            console.error('py2dmol: config.embed is set but parts/embed.js is not'
                + ' loaded - use one of the embed bundles.');
            return;
        }
        wireEmbedUI(containerElement, viewerId, RendererCls);
        return;
    }
    wireViewerUI(containerElement, viewerId, RendererCls);

} // <-- End of initializePy2DmolViewer
