/**
 * Supported TypeScript contract for py2Dmol-uw browser embed hosts.
 * Covers embed mounting, clip state, camera v1 serialization, batched updates,
 * synchronized multi-viewer cameras, and viewer disposal.
 */

export type Py2DmolInput = string | ArrayBuffer | ArrayBufferView;

export type Py2DmolShowInput = Py2DmolInput | Py2DmolFrame | Py2DmolFrame[];

export type Py2DmolMat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

export type Py2DmolClipTuple = [number | null, number | null, number];
export type Py2DmolClipInput = Py2DmolClipTuple | [number | null, number | null];

export type Py2DmolSelector =
  | string
  | number[]
  | {
      object?: string;
      chain?: string | string[];
      chains?: string[];
      res?: number | string | Array<number | string>;
      residues?: number | string | Array<number | string>;
      range?: [number, number];
      positions?: number[];
      indices?: number[];
      type?: string;
      within?: { of: Py2DmolSelector; angstroms: number };
      not?: Py2DmolSelector;
    };

export interface Py2DmolCameraState {
  v: 1;
  rotation: number[][];
  center: [number, number, number] | null;
  extent: number | null;
  aspect: [number, number] | null;
  zoom: number;
  ortho: number;
  clip: Py2DmolClipTuple | null;
  focalLength?: number;
}

export type Py2DmolCameraPatch = {
  v?: never;
  center?: [number, number, number] | { x: number; y: number; z: number } | null;
  extent?: number | null;
  aspect?: [number, number] | { x: number; y: number } | null;
  extentAspect?: [number, number] | { x: number; y: number } | null;
  extent_aspect?: [number, number] | { x: number; y: number } | null;
  zoom?: number;
  ortho?: number;
  clip?: Py2DmolClipInput | null;
  clipNear?: number | null;
  clipFar?: number | null;
  clipFade?: number;
  focalLength?: number;
  focal_length?: number;
} & (
  | { rotation: number[][]; rotation_matrix?: number[][] }
  | { rotation?: number[][]; rotation_matrix: number[][] }
);

export interface Py2DmolGetCameraOptions {
  includeFocalLength?: boolean;
}

export interface Py2DmolSetCameraOptions {
  animate?: boolean;
  durationMs?: number;
  silent?: boolean;
  reason?: string;
  syncReason?: string;
  motion?: boolean;
  motionMs?: number;
  preserveFocalLength?: boolean;
  wholeScene?: boolean;
  /** Apply valid fields from a partial or legacy camera payload and report warnings for invalid ones. */
  lenient?: boolean;
  onWarning?: (warnings: string[]) => void;
}

export interface Py2DmolCameraChangeOptions {
  debounceMs?: number;
  /** Skip callbacks when the camera update came from `syncCameras` (`reason === 'camera-sync'`). */
  ignoreSync?: boolean;
}

export interface Py2DmolRenderingOptions {
  style?: 'tube' | 'cartoon' | 'richardson' | 'ribbon' | '3d';
  /** Setting `false` turns direct GPU presentation off page-wide. */
  gpuDirect?: boolean;
  gpuDirectGroup?: HTMLElement | null;
  gpuDirectMode?: 'auto' | 'direct' | 'blit' | 'scratch' | 'off';
  gpuMeshCacheMax?: number;
  gpuMeshCacheMaxBytes?: number;
  scratchMinH?: number;
  ligandsFlat?: boolean;
  ligandMinScale?: number;
  [key: string]: unknown;
}

export interface Py2DmolWheelZoomPolicy {
  mode?: 'linear' | 'exp';
  step?: number;
  altStep?: number;
  minZoom?: number;
  maxZoom?: number;
  settleMs?: number;
  onZoom?: (zoom: number, event: WheelEvent) => void;
  filter?: (event: WheelEvent) => boolean;
}

export interface Py2DmolShowOptions {
  controls?: boolean;
  play?: boolean;
  box?: boolean;
  rotate?: boolean;
  select?: boolean;
  biounit?: boolean;
  assembly?: boolean | string;
  keepAuthorIds?: boolean;
  width?: number;
  height?: number;
  style?: string;
  cameraStorageKey?: string;
  async?: false;
  signal?: AbortSignal;
  /** Keep mounted viewer alive when temporarily detached from the DOM (default true, 20 ms grace window). */
  autoDispose?: boolean;
  autoDisposeGraceMs?: number;
  wheelZoom?: boolean | Py2DmolWheelZoomPolicy;
  rendering?: Py2DmolRenderingOptions;
  display?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Py2DmolMountGridItem {
  target: string | HTMLElement;
  text?: Py2DmolShowInput;
  data?: Py2DmolShowInput;
  options?: Py2DmolShowOptions;
}

export interface Py2DmolMountGridOptions extends Py2DmolShowOptions {
  sliceBudgetMs?: number;
  prewarm?: boolean;
  signal?: AbortSignal;
}

export interface Py2DmolSyncEvent {
  source: Py2DmolViewer;
  camera: Py2DmolCameraState;
  reason: string;
}

export interface Py2DmolSyncCamerasOptions {
  motion?: boolean;
  motionMs?: number;
  syncReason?: string;
  initialSync?: boolean;
  statusThrottleMs?: number;
  stopPeerMomentum?: boolean;
  stopAutoRotate?: boolean;
  isEnabled?: () => boolean;
  onSync?: (event: Py2DmolSyncEvent) => void;
}

export type Py2DmolSyncCleanup = (() => void) & {
  dispose: () => void;
};

/**
 * Frame geometry and per-position annotation arrays.
 * Note: mmCIF and BinaryCIF inputs populate `chains` and `residue_numbers` with
 * label IDs (`_atom_site.label_asym_id`, `label_seq_id`); PDB inputs use author IDs.
 * Pass `{ keepAuthorIds: true }` when parsing to also expose `auth_chains` and
 * `auth_residue_numbers` across formats.
 */
export interface Py2DmolFrame {
  coords: number[][];
  chains?: string[];
  residue_numbers?: number[];
  auth_chains?: string[];
  auth_residue_numbers?: number[];
  position_names?: string[];
  position_types?: string[];
  plddts?: number[];
  elements?: string[];
  bonds?: number[][];
  sidechains?: unknown;
  heavyAtoms?: {
    coords?: Float32Array | number[];
    owners?: Int32Array | number[];
    [key: string]: unknown;
  } | null;
  covalentLinks?: unknown;
  [key: string]: unknown;
}

export interface Py2DmolRemoveObjectOptions {
  skipRender?: boolean;
}

export interface Py2DmolSetActiveObjectOptions {
  frame?: number;
  skipRender?: boolean;
}

export interface Py2DmolClearContactsOptions {
  skipRender?: boolean;
  keepCross?: boolean;
  keepObjects?: boolean;
}

export interface Py2DmolUpdateFrameInPlaceOptions {
  objectName?: string;
  frameIndex?: number;
  keepTopology?: boolean;
  preserveCamera?: boolean;
  skipRender?: boolean;
  sidechains?: Set<number> | number[] | null;
  sse?: Record<number, 'H' | 'E' | 'C'> | null;
}

export interface Py2DmolViewMetrics {
  scale: number | null;
  center: { x: number; y: number; z: number } | null;
  wholeSceneSpan: boolean;
  baseHalf: { x: number; y: number } | null;
  viewportScale: number | null;
}

export interface Py2DmolPickProjection {
  rot: number[];
  viewShift: number[];
  sc: number;
  persp: boolean;
  fl: number;
  dw: number;
  dh: number;
  appPos: Float32Array | number[] | null;
  [key: string]: unknown;
}

export interface Py2DmolWorldToScreenResult {
  x: number;
  y: number;
  z: number;
  view: [number, number, number];
  pe: number;
  scale: number;
  visible: boolean;
  inBounds: boolean;
  clipped: boolean;
  behindCamera: boolean;
}

export interface Py2DmolHydrophobicityBand {
  min: number;
  hex: string;
  label: string;
}

export interface Py2DmolViewerState {
  rotation: number[][];
  center: { x: number; y: number; z: number } | null;
  extent: number | null;
  extentAspect: { x: number; y: number } | null;
  zoom: number;
  ortho: number;
  focalLength: number;
  currentFrame: number;
  readonly clipNear?: number | null;
  readonly clipFar?: number | null;
  readonly clipFade?: number;
  style?: string;
}

export interface Py2DmolViewer {
  readonly canvas: HTMLCanvasElement | null;
  readonly viewerState: Py2DmolViewerState;
  /** @deprecated Use getActiveObjectName() */
  readonly currentObjectName: string | null;
  /** @deprecated Use public object-management and read APIs (hasObject, getObjectNames, getObjectFrame, getObjectExtent, removeObject) */
  readonly objectsData: Record<string, { viewerState?: Py2DmolViewerState; maxExtent?: number; frames?: Py2DmolFrame[] }>;
  readonly clipNear: number | null;
  readonly clipFar: number | null;
  readonly clipFade: number;

  hasObject(name: string): boolean;
  getObjectNames(): string[];
  getActiveObjectName(): string | null;
  setActiveObject(name: string, opts?: Py2DmolSetActiveObjectOptions): boolean;
  removeObject(name: string, opts?: Py2DmolRemoveObjectOptions): boolean;
  clearAllObjects(): void;
  getObjectFrameCount(name?: string | null): number;
  /** Zero-copy read-only frame reference. Do not mutate returned frame or arrays. */
  getObjectFrame(name?: string | null, index?: number): Readonly<Py2DmolFrame> | null;
  getObjectExtent(name?: string | null): number | null;
  /** Zero-copy read-only `[x, y, z]` object center. Do not mutate returned tuple. */
  getObjectCenter(name?: string | null): readonly [number, number, number] | null;
  /** Returns a fresh copy of the resolved view or named object center `{x, y, z}` without mutating state. */
  getViewCenter(name?: string | null): { x: number; y: number; z: number } | null;
  getObjectStyle(name?: string | null): 'cartoon' | 'tube' | null;
  setStyleForObject(name: string, style: 'cartoon' | 'tube'): boolean;
  clearObjectRotation(name?: string | null): boolean;
  clearObjectColors(name?: string | null): boolean;
  clearContacts(name?: string | null, opts?: Py2DmolClearContactsOptions): boolean;
  setObjectOpacity(opacityMap: Record<string, number> | null, target?: string | object): boolean;

  addObject(name: string): void;
  addFrame(frame: Py2DmolFrame, objectName?: string): void;
  replaceFrame(
    frame: Py2DmolFrame,
    objectName?: string,
    opts?: { resetObject?: boolean; setFrame?: boolean }
  ): this;
  updateFrameInPlace(frame: Py2DmolFrame, opts?: Py2DmolUpdateFrameInPlaceOptions): this;
  setFrame(frameIndex: number, skipRender?: boolean): void;
  showObjects(names?: string[]): this;
  setShownObjects(names: string[] | null, skipRender?: boolean): boolean;
  drawnObjects(): string[];

  load(text: Py2DmolInput, name?: string, orient?: boolean, opts?: Py2DmolShowOptions): this;
  setColor(color: string, where?: Py2DmolSelector | string | number[] | Set<number>): this;
  setContacts(contacts: unknown[] | null, name?: string): this;
  setStyle(style: 'tube' | 'cartoon' | 'richardson' | 'ribbon' | '3d', quiet?: boolean): void;
  select(sel?: Py2DmolSelector): this;
  unselect(sel?: Py2DmolSelector): this;
  hide(sel?: Py2DmolSelector): this;
  show(sel?: Py2DmolSelector): this;
  showElements(sel?: Py2DmolSelector): this;
  hideElements(sel?: Py2DmolSelector): this;
  showSidechains(sel?: Py2DmolSelector): this;
  hideSidechains(sel?: Py2DmolSelector): this;
  clip(sel?: Py2DmolSelector | null): this;
  focus(sel?: Py2DmolSelector | null, opts?: Record<string, unknown>): this;
  orient(opts?: Record<string, unknown>): this;
  worldToScreen(
    xyz: readonly [number, number, number] | Float32Array | { x: number; y: number; z: number },
    opts?: { width?: number; height?: number; margin?: number; respectClip?: boolean }
  ): Py2DmolWorldToScreenResult | null;
  saveImage(opts?: Record<string, unknown>): unknown;
  toImage(opts?: Record<string, unknown>): unknown;
  enableCameraPersistence(storageKey: string): () => void;
  restoreStoredCamera(storageKey?: string): boolean;
  setDirectGroup(hostEl: HTMLElement | null, opts?: Record<string, unknown>): boolean;

  getViewMetrics(): Py2DmolViewMetrics;
  setViewSpanState(opts: {
    center?: { x: number; y: number; z: number } | null;
    extent?: number | null;
    extentAspect?: { x: number; y: number } | null;
    wholeSceneSpan?: boolean;
    baseHalf?: { x: number; y: number } | null;
    invalidateProjection?: boolean;
  }): boolean;
  getViewportScale(width?: number, height?: number, objectName?: string | null): number;
  setViewportScaleTransform(
    fn: ((baseScale: number, width: number, height: number, object?: unknown) => number | null | undefined) | null
  ): this;
  getPickProjection(): Py2DmolPickProjection | null;
  isProbeMode(): boolean;
  setProbeMode(enabled: boolean): this;
  onExternalCameraSync(cb: () => void): () => void;
  notifyExternalCameraSync(): void;
  setAutoRotate(on: boolean): this;
  isAutoRotating(): boolean;
  onAutoRotateChange(cb: (autoRotate: boolean) => void): () => void;
  onFrame(cb: (ev: { reason: string; durationMs: number; frameSeq: number }) => void): () => void;
  onDispose(cb: () => void): () => void;
  setLigandLodPolicy(policy: { flat?: boolean | null; minScale?: number | null } | null, opts?: { silent?: boolean }): this;
  setWheelZoomPolicy(policy: boolean | Py2DmolWheelZoomPolicy | null): this;
  invalidateCaches(opts?: { geometry?: boolean; shadows?: boolean; projection?: boolean; gpuFast?: boolean }): this;
  needsAOSettle(): boolean;
  scheduleAOSettle(delayMs?: number): void;
  isBatching(): boolean;
  isRenderPending(): boolean;
  setGpuDirectMode(mode: 'auto' | 'direct' | 'blit' | 'scratch' | 'off'): this;
  getGpuDirectMode(): 'auto' | 'direct' | 'blit' | 'scratch' | 'off';
  setCartoonDetail(detail: number | null | undefined, opts?: { explicit?: boolean }): this;

  batch<T>(fn: (viewer: this) => T): T;
  render(reason?: string): void;
  noteMotion(ms?: number): void;

  /** Pass `null` (or `null, null`, or `near, null`) to turn the clip slab off. */
  setClipSlab(near: number | string | null, far?: number | string | null): void;
  setClipFade(fade: number | string): void;
  clipSlabOn(): boolean;
  clipTo(sel?: Py2DmolSelector | null): this;

  validCamera(cam: unknown): boolean;
  getCamera(opts?: Py2DmolGetCameraOptions): Py2DmolCameraState | null;
  setCamera(state: Py2DmolCameraState | Py2DmolCameraPatch | string, opts?: Py2DmolSetCameraOptions): boolean;
  exportCameraJSON(pretty?: boolean, opts?: Py2DmolGetCameraOptions): string;
  importCameraJSON(jsonStr: string, opts?: Py2DmolSetCameraOptions): boolean;
  onCameraChange(cb: (camera: Py2DmolCameraState, reason?: string) => void, opts?: Py2DmolCameraChangeOptions): () => void;

  dispose(): void;
}

export interface Py2DmolGlobal {
  readonly version: number;
  readonly hydrophobicityBands: Py2DmolHydrophobicityBand[];
  show(
    target: string | HTMLElement,
    text: Py2DmolShowInput,
    options: Omit<Py2DmolShowOptions, 'async'> & { async: true }
  ): Promise<Py2DmolViewer>;
  show(target: string | HTMLElement, text: Py2DmolShowInput, options?: Py2DmolShowOptions): Py2DmolViewer;
  showAsync(target: string | HTMLElement, text: Py2DmolShowInput, options?: Py2DmolShowOptions): Promise<Py2DmolViewer>;
  mountGridAsync(items: Py2DmolMountGridItem[], options?: Py2DmolMountGridOptions): Promise<Py2DmolViewer[]>;
  getViewer(target: string | HTMLElement): Py2DmolViewer | null;
  configure(opts?: Record<string, unknown>): Record<string, unknown> | null;
  registerColormap(name: string, spec: unknown): unknown;
  getColormap(name: string): { name: string; reversed: boolean; lut: Uint8Array } | null;
  listColormaps(): string[];
  fetch(id: string): Promise<string>;
  fetchBinary(id: string): Promise<Uint8Array | string>;
  frameFromText(text: Py2DmolInput, opts?: Py2DmolShowOptions): Py2DmolFrame;
  framesFromText(text: Py2DmolInput, opts?: Py2DmolShowOptions): Py2DmolFrame[];
  framesFromTextAsync(text: Py2DmolInput, opts?: Py2DmolShowOptions): Promise<Py2DmolFrame[]>;
  frameFromBinary(data: Py2DmolInput, opts?: Py2DmolShowOptions): Py2DmolFrame;
  framesFromBinary(data: Py2DmolInput, opts?: Py2DmolShowOptions): Py2DmolFrame[];
  prewarmWorkers(count?: number): number;
  workerStats(): Record<string, unknown> | null;
  superpose(
    mobile: number[][],
    reference: number[][],
    options?: { from?: number[]; to?: number[]; reflection?: boolean }
  ): number[][];
  superposeTransform(
    mobile: number[][],
    reference: number[][],
    options?: { from?: number[]; to?: number[]; reflection?: boolean }
  ): { coords: number[][]; transform: { t: number[]; u: number[]; R: number[][]; det: number } };
  superposeFrame(
    mobileFrame: Py2DmolFrame,
    referenceFrame: Py2DmolFrame,
    options?: { from?: number[]; to?: number[]; reflection?: boolean }
  ): Py2DmolFrame;
  transformFrame(
    frame: Py2DmolFrame,
    xf: { t?: [number, number, number] | number[]; u?: number[] }
  ): Py2DmolFrame;
  paeFromJSON(json: unknown): Uint8Array | null;
  syncCameras(
    viewers: Array<Py2DmolViewer | { renderer?: Py2DmolViewer; _renderer?: Py2DmolViewer }>,
    options?: Py2DmolSyncCamerasOptions,
  ): Py2DmolSyncCleanup;
}

export interface Py2DmolPrewarmGLOptions {
  minW?: number;
  minH?: number;
  prewarm?: 'cartoon' | 'tube' | 'standalone';
  wantAO?: boolean;
  wantInk?: boolean;
  clean?: boolean;
  antialias?: boolean;
}

export interface Py2DmolOccStats {
  occAllocs: number;
  appResizes: number;
  aoPasses: number;
  aoSkipsMotion: number;
  visStateUploads: number;
  visSlots: number;
  projectCalls: number;
  projectMarkCalls: number;
  groupPresents: number;
  groupFrames: number;
  groupPanes: number;
  viewportOverlayPresents: number;
  voPanes: number;
  voSkippedOffscreen: number;
  scratchBlits: number;
  singlePresents: number;
  plainBlits: number;
  occW: number;
  occH: number;
  occTexW: number;
  occTexH: number;
  appW: number;
  appH: number;
  groupShown: boolean;
  viewportOverlayShown: boolean;
  [key: string]: unknown;
}

export interface Py2DmolCartoonGPU {
  available?: () => boolean;
  hasGL?: () => boolean;
  prewarmGL?: (opts?: Py2DmolPrewarmGLOptions) => boolean;
  maxBackingDim?: () => number;
  isConstrained?: () => boolean;
  occStats?: () => Py2DmolOccStats;
  setDirectGroup?: (groupEl: HTMLElement | null, opts?: Record<string, unknown>) => boolean;
  joinDirectGroup?: (groupEl: HTMLElement, viewer: Py2DmolViewer, opts?: Record<string, unknown>) => boolean;
  leaveDirectGroup?: (viewer: Py2DmolViewer) => boolean;
  releaseDirectGroup?: (groupEl: HTMLElement) => void;
  setDirectPresent?: (enabled: boolean) => boolean;
  directPresent?: () => boolean;
  holdDirect?: () => () => void;
  syncDirect?: () => void;
  invalidate?: (renderer?: Py2DmolViewer) => void;
  invalidateOwner?: (owner: Py2DmolViewer | null | undefined) => void;
  releaseOwner?: (owner: Py2DmolViewer) => void;
  setMeshCacheConfig?: (opts: { maxEntries?: number; maxBytes?: number }) => Record<string, unknown>;
  meshCacheStats?: () => Record<string, unknown>;
  screenFrame?: (renderer?: Py2DmolViewer) => Record<string, unknown> | null;
}

declare global {
  interface Window {
    py2Dmol?: Py2DmolGlobal;
    py2DmolUW?: Py2DmolGlobal;
    py2dmolCartoonGPU?: Py2DmolCartoonGPU;
  }
}
