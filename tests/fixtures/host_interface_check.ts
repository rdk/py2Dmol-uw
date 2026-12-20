import type {
  Py2DmolCameraState,
  Py2DmolClipTuple,
  Py2DmolFrame,
  Py2DmolGlobal,
  Py2DmolMountGridItem,
  Py2DmolOccStats,
  Py2DmolPrewarmGLOptions,
  Py2DmolShowOptions,
  Py2DmolSyncCleanup,
  Py2DmolViewer,
} from '../../types/py2dmol.embed';

declare const hostEl: HTMLElement;
declare const hostEl2: HTMLElement;
declare const cifText: string;

export async function verifyHostInterface(py2dmol: Py2DmolGlobal): Promise<void> {
  const controller = new AbortController();
  const showOpts: Py2DmolShowOptions = {
    controls: false,
    play: false,
    box: false,
    rotate: false,
    signal: controller.signal,
  };

  const syncViewer: Py2DmolViewer = py2dmol.show(hostEl, cifText, showOpts);
  const syncPromiseViewer: Py2DmolViewer = await py2dmol.show(hostEl, cifText, {
    ...showOpts,
    async: true,
    autoDispose: false,
    autoDisposeGraceMs: 0,
    rendering: { gpuDirect: true, gpuDirectMode: 'auto', ligandsFlat: false, ligandMinScale: 4.5 },
    wheelZoom: { mode: 'exp', step: 0.0015, altStep: 0.0005 },
  });
  void syncPromiseViewer;
  const lookedUpViewer: Py2DmolViewer | null = py2dmol.getViewer(hostEl);
  void lookedUpViewer;

  const asyncViewer: Py2DmolViewer = await py2dmol.showAsync(hostEl2, cifText, {
    biounit: true,
    signal: controller.signal,
  });

  const gridItems: Py2DmolMountGridItem[] = [
    { target: hostEl, text: cifText, options: { signal: controller.signal } },
    { target: hostEl2, data: new Uint8Array([1, 2, 3]) },
  ];
  const gridViewers: Py2DmolViewer[] = await py2dmol.mountGridAsync(gridItems, {
    sliceBudgetMs: 8,
    prewarm: true,
    signal: controller.signal,
  });

  const cleanup: Py2DmolSyncCleanup = py2dmol.syncCameras([syncViewer, asyncViewer, ...gridViewers], {
    motion: true,
    motionMs: 160,
    onSync: ({ camera }) => {
      const syncedClip: Py2DmolClipTuple | null = camera.clip;
      void syncedClip;
    },
  });

  syncViewer.batch((v) => {
    v.setClipSlab(12, -12);
    v.setClipSlab(null);
    v.setClipSlab(null, null);
    v.setClipFade('0.4');
    v.render('camera-sync');
  });

  const unsubCamChange = syncViewer.onCameraChange(
    (_cam, _reason) => {},
    { debounceMs: 50, ignoreSync: true }
  );
  unsubCamChange();

  const unsubFrame = syncViewer.onFrame(({ reason, durationMs, frameSeq }) => {
    void [reason, durationMs, frameSeq];
  });
  unsubFrame();
  const unsubDisp = syncViewer.onDispose(() => {});
  unsubDisp();
  syncViewer.setLigandLodPolicy({ flat: false, minScale: 4.5 }, { silent: true });
  syncViewer.setWheelZoomPolicy({ mode: 'exp', step: 0.0015, altStep: 0.0005 });
  syncViewer.setWheelZoomPolicy(false);
  window.py2dmolCartoonGPU?.invalidateOwner?.(syncViewer);

  const cam: Py2DmolCameraState | null = syncViewer.getCamera({ includeFocalLength: false });
  if (cam) {
    const clipVal: [number | null, number | null, number] | null = cam.clip;
    void clipVal;
    const applied: boolean = asyncViewer.setCamera(cam, { animate: false, silent: true });
    void applied;
  }

  const patchApplied: boolean = asyncViewer.setCamera(
    {
      rotation_matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      clip: [12, -12],
    },
    { lenient: true, onWarning: (_warnings: string[]) => {} }
  );
  void patchApplied;

  const metrics = syncViewer.getViewMetrics();
  const spanApplied: boolean = syncViewer.setViewSpanState({
    wholeSceneSpan: false,
    baseHalf: { x: 10, y: 10 },
    invalidateProjection: true,
  });
  const vpScale: number = syncViewer.getViewportScale(300, 300, 'structure');
  syncViewer.setViewportScaleTransform((base) => base * 0.9);
  const pickProj = syncViewer.getPickProjection();
  const wasProbe: boolean = syncViewer.isProbeMode();
  syncViewer.setProbeMode(!wasProbe);
  const unsubExtSync = syncViewer.onExternalCameraSync(() => {});
  syncViewer.notifyExternalCameraSync();
  unsubExtSync();
  const unsubAutoRot = syncViewer.onAutoRotateChange(() => {});
  syncViewer.setAutoRotate(true);
  const rotating: boolean = syncViewer.isAutoRotating();
  unsubAutoRot();
  syncViewer.invalidateCaches({ geometry: true, shadows: true, projection: true, gpuFast: true });
  const aoNeeded: boolean = syncViewer.needsAOSettle();
  syncViewer.scheduleAOSettle(40);
  const batching: boolean = syncViewer.isBatching();
  const renderPending: boolean = syncViewer.isRenderPending();
  syncViewer.setGpuDirectMode('scratch');
  const directMode = syncViewer.getGpuDirectMode();
  syncViewer.setCartoonDetail(3, { explicit: true });
  syncViewer.replaceFrame(
    { coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 1, 0]] },
    'structure',
    { resetObject: true, setFrame: false }
  );
  syncViewer.load(cifText, 'reloaded', true);
  syncViewer.setStyle('cartoon');
  syncViewer.setColor('red', { chain: 'A' });
  syncViewer.setContacts([[0, 1, 1.0]]);
  syncViewer.select('A').unselect().hide({ type: 'L' }).show({ type: 'L' });
  syncViewer.showElements().hideElements().showSidechains().hideSidechains();
  syncViewer.clip().focus().orient();
  const screenPt = syncViewer.worldToScreen([0, 0, 0]);
  void [
    metrics, spanApplied, vpScale, pickProj, rotating, aoNeeded, batching,
    renderPending, directMode, screenPt, py2dmol.hydrophobicityBands,
  ];
  const parsedOne = py2dmol.frameFromText(cifText);
  const superposed = py2dmol.superposeFrame(parsedOne, parsedOne);
  void py2dmol.transformFrame(superposed, { t: [1, 0, 0] });
  void py2dmol.paeFromJSON(null);
  void py2dmol.workerStats();
  void py2dmol.configure({ gpuDirect: true });

  const nullSlabApplied: boolean = asyncViewer.setCamera(
    {
      v: 1,
      rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      center: null,
      extent: null,
      aspect: null,
      zoom: 1.0,
      ortho: 0.5,
      clip: [null, null, 0.2],
    },
    { animate: false }
  );
  void nullSlabApplied;

  const exported: string = syncViewer.exportCameraJSON(true);
  const imported: boolean = asyncViewer.importCameraJSON(exported, { animate: false });
  void imported;

  // Public object-management and zero-copy read APIs
  const hasStruct: boolean = syncViewer.hasObject('structure');
  const names: string[] = syncViewer.getObjectNames();
  const active: string | null = syncViewer.getActiveObjectName();
  const frameCount: number = syncViewer.getObjectFrameCount(active);
  const frame0: Readonly<Py2DmolFrame> | null = syncViewer.getObjectFrame(active, 0);
  const extent: number | null = syncViewer.getObjectExtent(active);
  const center: readonly [number, number, number] | null = syncViewer.getObjectCenter(active);
  const viewCenter: { x: number; y: number; z: number } | null = syncViewer.getViewCenter(active);
  const objStyle: 'cartoon' | 'tube' | null = syncViewer.getObjectStyle(active);
  const styled: boolean = syncViewer.setStyleForObject('structure', 'cartoon');
  const switched: boolean = syncViewer.setActiveObject('structure', { frame: 0, skipRender: true });
  const rotCleared: boolean = syncViewer.clearObjectRotation(active);
  const colCleared: boolean = syncViewer.clearObjectColors(active);
  const updatedInPlace: Py2DmolViewer = syncViewer.updateFrameInPlace(
    {
      coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 1, 0]],
      plddts: [90, 91, 92],
    },
    {
      keepTopology: true,
      preserveCamera: true,
      skipRender: true,
      sidechains: null,
      sse: { 0: 'H', 1: 'H', 2: 'C' },
    }
  );
  const contactsCleared: boolean = syncViewer.clearContacts(null, { skipRender: true });
  const opacitySet: boolean = syncViewer.setObjectOpacity({ '0': 0.5 }, 'structure');
  const removed: boolean = syncViewer.removeObject('partner', { skipRender: true });

  // 3D layers, overlays, clip planes, and spatial orient APIs
  const surfMesh = await syncViewer.setSurface({ spacing: 1.5, opacity: 0.4, style: 'fresnel', colorMode: 'solid', solidColor: '#38bdf8' });
  const surfNamed = await syncViewer.setSurface('pocket', { preset: 'pocket', opacity: 0.6, sync: true });
  const isoMesh = await syncViewer.setIsosurface('esp', { dims: [2, 2, 2], origin: [0, 0, 0], spacing: 1.0, values: new Float32Array(8), iso: 0.5, sign: 'both' });
  const surfStyled: boolean = syncViewer.updateSurfaceStyle('pocket', { opacity: 0.5, hideCartoon: false });
  const surfCatOk: boolean = syncViewer.setSurfaceCategoryState('pocket', { visible: { 1: true }, opacity: { 1: 0.8 }, colors: { 1: '#f59e0b' } });
  const surfState = syncViewer.getSurface('pocket');
  const allSurfs = syncViewer.getSurfaces();
  const surfCacheStats = syncViewer.configureSurfaceMeshCache({ maxEntries: 8 });
  const surfCacheRead = syncViewer.surfaceMeshCacheStats();
  const cloudSum = syncViewer.setPointCloud('pockets', {
    positions: new Float32Array([0, 0, 0, 1, 0, 0]),
    values: new Float32Array([0.1, 0.9]),
    categoryIds: [1, 2],
    reproject: false,
    shape: 'sphere',
  });
  const pcStyled: boolean = syncViewer.updatePointCloudStyle('pockets', { opacity: 0.8, sizeScale: 1.2 });
  const pcCatOk: boolean = syncViewer.setPointCloudCategoryState('pockets', { visible: { 1: true }, colors: { 1: '#10b981' } });
  const pcRead = syncViewer.getPointCloudSummary('pockets');
  const pcAll = syncViewer.getPointCloudSummary();
  const projRes = await syncViewer.projectPointCloudToSurface('pockets', 'default', { surfaceId: 'pocket', colormap: 'viridis' });
  const pickHit = syncViewer.pickPointCloud(100, 100, { cloudId: 'pockets', minPickPx: 4 });
  const shapesSum = syncViewer.setShapes('axes', {
    arrows: [{ start: [0, 0, 0], end: [1, 0, 0], color: '#ef4444' }],
    spheres: [{ center: [0, 0, 0], radius: 0.5 }],
  });
  const vecsSum = syncViewer.setVectors('disp', { origins: [[0, 0, 0]], directions: [[0, 1, 0]], colormap: 'plasma' });
  const shapesStyled: boolean = syncViewer.updateShapesStyle('axes', { opacity: 0.7 });
  const shapesRead = syncViewer.getShapes('axes');
  const labelsSum = syncViewer.setLabels('notes', { items: [{ position: [0, 0, 0], text: 'Site A' }], avoidOverlap: true });
  const labelsStyled: boolean = syncViewer.updateLabelsStyle('notes', { fontSize: 12 });
  const labelsRead = syncViewer.getLabels('notes');
  const planes1 = syncViewer.setClipPlane({ axis: 'z', offset: 0, cap: 'planar' });
  const planesN = syncViewer.setClipPlanes([{ normal: [0, 0, 1], point: [0, 0, 0] }]);
  const planesOn: boolean = syncViewer.clipPlanesOn();
  const planeAcc: boolean = syncViewer.clipPlanesAccept(0, 0, 1);
  const planesGet = syncViewer.getClipPlanes();
  const planesCleared = syncViewer.clearClipPlanes();
  syncViewer.orientToPoints([[0, 0, 0], [5, 0, 0]], { animate: false, padding: 1.2 });
  syncViewer.orientToPocket('pockets', 1, { animate: false });
  syncViewer.removeLabels('notes');
  syncViewer.clearLabels();
  syncViewer.removeShapes('axes');
  syncViewer.clearShapes();
  syncViewer.removePointCloud('pockets');
  syncViewer.removeSurface('pocket');
  syncViewer.clearSurface();
  const layerStats = window.py2dmolLayers?.stats?.();
  const surfCacheGlobal = window.py2dmolSurfaceCache?.meshCacheStats?.();
  void [
    hasStruct, names, active, frameCount, frame0, extent, center, viewCenter,
    objStyle, styled, switched, rotCleared, colCleared, updatedInPlace, contactsCleared, opacitySet, removed,
    surfMesh, surfNamed, isoMesh, surfStyled, surfCatOk, surfState, allSurfs, surfCacheStats, surfCacheRead,
    cloudSum, pcStyled, pcCatOk, pcRead, pcAll, projRes, pickHit,
    shapesSum, vecsSum, shapesStyled, shapesRead, labelsSum, labelsStyled, labelsRead,
    planes1, planesN, planesOn, planeAcc, planesGet, planesCleared, layerStats, surfCacheGlobal,
  ];
  syncViewer.clearAllObjects();

  cleanup.dispose();
  cleanup();
  syncViewer.dispose();
  asyncViewer.dispose();
}

export function checkGlobalWindowTyping(): Py2DmolGlobal | undefined {
  const prewarmOpts: Py2DmolPrewarmGLOptions = {
    minW: 1024,
    minH: 1024,
    prewarm: 'cartoon',
    wantAO: false,
    wantInk: true,
  };
  const prewarmed: boolean | undefined = window.py2dmolCartoonGPU?.prewarmGL?.(prewarmOpts);
  const stats: Py2DmolOccStats | undefined = window.py2dmolCartoonGPU?.occStats?.();
  if (stats) {
    const _frames: number = stats.groupFrames;
    const _panes: number = stats.groupPanes;
    const _voPanes: number = stats.voPanes;
    void [_frames, _panes, _voPanes];
  }
  const _directPresent = window.py2dmolCartoonGPU?.directPresent?.();
  const _directOn: boolean | undefined = _directPresent?.on;
  const _cacheStats = window.py2dmolCartoonGPU?.meshCacheStats?.();
  void [prewarmed, _directPresent, _directOn, _cacheStats];
  return window.py2Dmol ?? window.py2DmolUW;
}

export function verifyHostContractUpdates(v: Py2DmolViewer): void {
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  v.setCamera({ rotation: I, clip: ['12', '-12', '0.3'], clipFade: null });
  v.select({ near: { chain: 'A' }, angstroms: 5, not: { type: 'L' } });
  v.setResidueSelection([0, 1]);
  v.clearResidueSelection();
  v.setHighlightState({ selected: [0], dimmed: [1], dimUnmarked: true }, true);
  v.setHighlightState(null, true);
  window.py2dmolCartoonGPU?.setDirectGroup?.(hostEl, [v]);
  window.py2dmolCartoonGPU?.setDirectPresent?.(true);
  const synced: boolean | undefined = window.py2dmolCartoonGPU?.syncDirect?.(v);
  window.py2dmolCartoonGPU?.screenFrame?.(v, 'begin');
  void synced;
  // @ts-expect-error selector key `within` is rejected at runtime; use `near`/`angstroms`
  v.select({ within: { of: 'A', angstroms: 5 } });
  // @ts-expect-error selector key `chains` is rejected at runtime; use `chain`
  v.select({ chains: ['A'] });
}

// Negative compile-time checks: object-form clip, invalid tuple lengths, readonly clip fields,
// and partial camera patches claiming `v: 1` must fail strict tsc.
export function rejectHostMisuses(v: Py2DmolViewer): void {
  const objName: string | null = v.currentObjectName;
  void objName;
  // @ts-expect-error clipFade is read-only; use setClipFade()
  v.clipFade = 0.5;
  // @ts-expect-error partial patch with v: 1 must not be accepted without full Py2DmolCameraState fields
  v.setCamera({ v: 1, rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] });
}

const badObjectClip: Py2DmolCameraState = {
  v: 1,
  rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  center: null,
  extent: null,
  aspect: null,
  zoom: 1,
  ortho: 0.5,
  // @ts-expect-error object-form clip must be rejected by Py2DmolCameraState
  clip: { near: 10, far: -10, fade: 0.1 },
};
void badObjectClip;

// @ts-expect-error 2-element clip tuple is incomplete (fade element required)
const badShortTuple: Py2DmolClipTuple = [10, -10];
void badShortTuple;

export function verifyReadonlyReturns(v: Py2DmolViewer): void {
  const f = v.getObjectFrame();
  if (f) {
    // @ts-expect-error Readonly<Py2DmolFrame> must forbid property reassignment
    f.coords = [];
  }
  const c = v.getObjectCenter();
  if (c) {
    // @ts-expect-error readonly [number, number, number] must forbid index assignment
    c[0] = 0;
  }
}
