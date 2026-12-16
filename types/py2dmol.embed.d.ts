/**
 * Supported TypeScript contract for py2Dmol-uw browser embed hosts.
 * Covers embed mounting, clip state, camera v1 serialization, batched updates,
 * synchronized multi-viewer cameras, and viewer disposal.
 */

export type Py2DmolInput = string | ArrayBuffer | ArrayBufferView;

export type Py2DmolMat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

export type Py2DmolClipTuple = [number | null, number | null, number];

export type Py2DmolSelector =
  | string
  | number[]
  | {
      chain?: string;
      chains?: string[];
      res?: number | string | Array<number | string>;
      residues?: number | string | Array<number | string>;
      range?: [number, number];
      positions?: number[];
      indices?: number[];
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

export interface Py2DmolCameraPatch {
  v?: 1;
  rotation: number[][];
  center?: [number, number, number] | { x: number; y: number; z: number } | null;
  extent?: number | null;
  aspect?: [number, number] | { x: number; y: number } | null;
  zoom?: number;
  ortho?: number;
  clip?: Py2DmolClipTuple | null;
  clipNear?: number | null;
  clipFar?: number | null;
  clipFade?: number;
  focalLength?: number;
}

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
}

export interface Py2DmolCameraChangeOptions {
  debounceMs?: number;
}

export interface Py2DmolShowOptions {
  controls?: boolean;
  play?: boolean;
  box?: boolean;
  rotate?: boolean | number;
  select?: boolean;
  biounit?: boolean;
  assembly?: boolean | string;
  keepAuthorIds?: boolean;
  width?: number;
  height?: number;
  style?: string;
  cameraStorageKey?: string;
  async?: boolean;
  signal?: AbortSignal;
  rendering?: Record<string, unknown>;
  display?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Py2DmolMountGridItem {
  target: string | HTMLElement;
  text?: Py2DmolInput;
  data?: Py2DmolInput;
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

export interface Py2DmolViewerState {
  rotation: number[][];
  center: { x: number; y: number; z: number } | null;
  extent: number | null;
  extentAspect: { x: number; y: number } | null;
  zoom: number;
  ortho: number;
  focalLength: number;
  currentFrame: number;
  clipNear?: number | null;
  clipFar?: number | null;
  clipFade?: number;
  style?: string;
}

export interface Py2DmolViewer {
  readonly canvas: HTMLCanvasElement | null;
  readonly viewerState: Py2DmolViewerState;
  /** @deprecated Use getActiveObjectName() */
  readonly currentObjectName: string;
  /** @deprecated Use public object-management and read APIs (hasObject, getObjectNames, getObjectFrame, getObjectExtent, removeObject) */
  readonly objectsData: Record<string, { viewerState?: Py2DmolViewerState; maxExtent?: number; frames?: Py2DmolFrame[] }>;
  clipNear: number | null;
  clipFar: number | null;
  clipFade: number;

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
  replaceFrame(frame: Py2DmolFrame, objectName?: string): this;
  updateFrameInPlace(frame: Py2DmolFrame, opts?: Py2DmolUpdateFrameInPlaceOptions): this;
  setFrame(frameIndex: number, skipRender?: boolean): void;
  showObjects(names?: string[]): this;
  setShownObjects(names: string[] | null, skipRender?: boolean): boolean;
  drawnObjects(): string[];

  batch<T>(fn: (viewer: this) => T): T;
  render(reason?: string): void;
  noteMotion(ms?: number): void;

  setClipSlab(near: number | null, far: number | null): void;
  setClipFade(fade: number): void;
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
  show(target: string | HTMLElement, text: Py2DmolInput, options?: Py2DmolShowOptions): Py2DmolViewer;
  showAsync(target: string | HTMLElement, text: Py2DmolInput, options?: Py2DmolShowOptions): Promise<Py2DmolViewer>;
  mountGridAsync(items: Py2DmolMountGridItem[], options?: Py2DmolMountGridOptions): Promise<Py2DmolViewer[]>;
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
}

declare global {
  interface Window {
    py2Dmol?: Py2DmolGlobal;
    py2DmolUW?: Py2DmolGlobal;
    py2dmolCartoonGPU?: Py2DmolCartoonGPU;
  }
}
