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
export type Py2DmolClipInput =
  | Py2DmolClipTuple
  | [number | null, number | null]
  | [number | string | null, number | string | null, number | string]
  | [number | string | null, number | string | null];

export type Py2DmolSelector =
  | string
  | number[]
  | Set<number>
  | {
      object?: string;
      chain?: string | string[];
      positions?: Iterable<number>;
      range?: [number, number];
      residues?: Iterable<number | string>;
      type?: string | string[];
      near?: Py2DmolSelector;
      angstroms?: number;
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
  extent?: number | string | null;
  aspect?: [number, number] | { x: number; y: number } | null;
  extentAspect?: [number, number] | { x: number; y: number } | null;
  extent_aspect?: [number, number] | { x: number; y: number } | null;
  zoom?: number | string;
  ortho?: number | string;
  clip?: Py2DmolClipInput | null;
  clipNear?: number | string | null;
  clipFar?: number | string | null;
  clipFade?: number | string | null;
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
  name?: string;
  keepAuthorIds?: boolean;
  width?: number;
  height?: number;
  style?: string;
  cameraStorageKey?: string;
  async?: false;
  signal?: AbortSignal;
  /** Auto-dispose UI-wired viewers (`controls: true` or `play: true`) whose container stays detached past `autoDisposeGraceMs` (default true, 1000 ms grace window). Set false to keep detached UI-wired viewers alive. Bare embeds do not register with the page auto-dispose hub. */
  autoDispose?: boolean;
  /** Grace window in milliseconds before a detached UI-wired viewer is auto-disposed (default 1000). */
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

export type Py2DmolColorInput = string | readonly [number, number, number] | readonly [number, number, number, number];

export type Py2DmolVec3Input = readonly [number, number, number] | Float32Array | { x: number; y: number; z: number };

export type Py2DmolSurfaceMaterial = 'shaded' | 'fresnel' | 'glass' | 'silhouette' | 'flat' | 'wireframe' | 'mesh';

export type Py2DmolSurfaceColorMode = 'solid' | 'residue' | 'chain' | 'palette' | 'scalar';

export type Py2DmolSurfaceClipCap = boolean | 'none' | 'planar' | 'interior';

export interface Py2DmolScalarOpacitySpec {
  stops?: Array<[number, number]>;
  range?: [number, number];
  minOpacity?: number;
  maxOpacity?: number;
  discardBelow?: number | null;
  [key: string]: unknown;
}

/**
 * Shared cached surface mesh. Typed arrays and metadata are read-only cache
 * views shared across viewers reusing the same key; clone before mutating.
 */
export interface Py2DmolSurfaceMesh {
  _id?: number;
  vertexCount: number;
  triCount: number;
  positions: Float32Array;
  normals?: Float32Array;
  indices?: Uint32Array | Uint16Array;
  owners?: Int32Array;
  centre?: [number, number, number] | Float32Array;
  caOnly?: boolean;
  [key: string]: unknown;
}

export interface Py2DmolSurfaceProjectionSummary {
  cloudId: string;
  channel: string;
  vmin: number;
  vmax: number;
}

export interface Py2DmolSurfaceOptions {
  enabled?: boolean;
  source?: 'atoms' | 'isosurface';
  order?: number;
  opacity?: number;
  style?: Py2DmolSurfaceMaterial;
  colorMode?: Py2DmolSurfaceColorMode;
  solidColor?: Py2DmolColorInput;
  palette?: Record<string | number, Py2DmolColorInput> | Py2DmolColorInput[] | null;
  categoryVisible?: Record<string | number, boolean>;
  categoryOpacity?: Record<string | number, number>;
  colormap?: string;
  reverse?: boolean;
  vmin?: number;
  vmax?: number;
  scalarOpacity?: Py2DmolScalarOpacitySpec | null;
  opacityByScalar?: Py2DmolScalarOpacitySpec | null;
  projection?: null;
  clipCap?: Py2DmolSurfaceClipCap;
  clipCapColor?: Py2DmolColorInput | null;
  wireframeAlpha?: number | null;
  hideCartoon?: boolean;
  preset?: string;
  sigma?: number;
  iso?: number;
  spacing?: number;
  softProbe?: boolean;
  adaptSmall?: boolean;
  caOnly?: boolean;
  maxPoints?: number;
  excludeLigands?: boolean;
  includeShortPeptides?: boolean;
  chains?: string[] | null;
  atomSource?: 'visible' | 'heavyAtoms' | 'explicit' | string;
  atoms?:
    | Float32Array
    | number[]
    | Array<readonly [number, number, number] | { x: number; y: number; z: number }>
    | {
        coords: Float32Array | ArrayBufferView;
        owners?: Int32Array | number[];
        chains?: Uint16Array | Uint32Array | string[];
        chainNames?: string[];
        caOnly?: boolean;
        nResidues?: number;
      };
  owners?: Int32Array | number[];
  atomChains?: string[];
  sync?: boolean;
  [key: string]: unknown;
}

export interface Py2DmolIsosurfaceOptions extends Py2DmolSurfaceOptions {
  source?: 'isosurface';
  dims?: [number, number, number];
  origin?: [number, number, number];
  values?: Float32Array | number[];
  points?: Float32Array | number[] | Array<readonly [number, number, number]>;
  field?: unknown;
  grid?: unknown;
  cloudId?: string;
  transform?: number[] | number[][] | null;
  gridTransform?: number[] | number[][] | null;
  sign?: 'positive' | 'negative' | 'both' | string;
  smoothPasses?: number;
  posOwner?: number;
  negOwner?: number;
}

export interface Py2DmolSurfaceStylePatch {
  enabled?: boolean;
  order?: number;
  opacity?: number;
  style?: Py2DmolSurfaceMaterial;
  colorMode?: Py2DmolSurfaceColorMode;
  projection?: null;
  solidColor?: Py2DmolColorInput;
  palette?: Record<string | number, Py2DmolColorInput> | Py2DmolColorInput[] | null;
  categoryVisible?: Record<string | number, boolean>;
  categoryOpacity?: Record<string | number, number>;
  colormap?: string;
  reverse?: boolean;
  vmin?: number;
  vmax?: number;
  scalarOpacity?: Py2DmolScalarOpacitySpec | null;
  opacityByScalar?: Py2DmolScalarOpacitySpec | null;
  clipCap?: Py2DmolSurfaceClipCap;
  clipCapColor?: Py2DmolColorInput | null;
  wireframeAlpha?: number | null;
  hideCartoon?: boolean;
}

export interface Py2DmolSurfaceCategoryUpdates {
  visible?: Record<string | number, boolean>;
  opacity?: Record<string | number, number>;
  opacities?: Record<string | number, number>;
  colors?: Record<string | number, Py2DmolColorInput>;
}

export interface Py2DmolSurfaceState {
  id: string;
  enabled: boolean;
  source: 'atoms' | 'isosurface' | string;
  building: boolean;
  order: number;
  opacity: number;
  style: Py2DmolSurfaceMaterial | string;
  colorMode: Py2DmolSurfaceColorMode | string;
  colormap: string;
  reverse: boolean;
  vmin: number;
  vmax: number;
  scalarOpacity: Py2DmolScalarOpacitySpec | null;
  clipCap: Py2DmolSurfaceClipCap;
  wireframeAlpha: number | null;
  hideCartoon: boolean;
  preset: string | null;
  sigma: number;
  iso: number;
  sign: string | null;
  spacing: number;
  softProbe: boolean;
  adaptSmall: boolean;
  hasPalette: boolean;
  categoryVisible: Record<string, boolean> | null;
  categoryOpacity: Record<string, number> | null;
  caOnly: boolean;
  vertexCount: number;
  triCount: number;
  mesh: Py2DmolSurfaceMesh | null;
  projection: Py2DmolSurfaceProjectionSummary | null;
}

export interface Py2DmolSurfaceMeshCacheStats {
  entries: number;
  pending: number;
  leases: number;
  retainedBytes: number;
  cpuBytes: number;
  maxBytes: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface Py2DmolSurfaceMeshCacheConfig {
  maxEntries?: number;
  maxBytes?: number;
}

export type Py2DmolPointCloudShape = 'sphere' | 'disc' | 'ring' | 'glow' | string;

export type Py2DmolPointCloudColorMode = 'solid' | 'scalar' | 'category' | 'colors' | string;

export interface Py2DmolPointCloudCategorySpec {
  ids: ArrayLike<number>;
  colors?: Record<string | number, Py2DmolColorInput> | Py2DmolColorInput[];
  labels?: Record<string | number, string> | string[];
  visible?: Record<string | number, boolean>;
}

export interface Py2DmolPointCloudSpec {
  positions: Float32Array | number[] | Array<readonly [number, number, number] | { x: number; y: number; z: number }>;
  normals?: Float32Array | number[] | Array<readonly [number, number, number]>;
  colors?: Uint8Array | Uint8ClampedArray | Float32Array | number[] | Py2DmolColorInput[];
  radii?: Float32Array | number[];
  radius?: number;
  sizeScale?: number;
  channel?: string;
  values?: Float32Array | number[];
  channels?: Record<string, Float32Array | number[]>;
  activeChannel?: string;
  categories?: Record<string, Py2DmolPointCloudCategorySpec>;
  categoryIds?: ArrayLike<number>;
  categoryColors?: Record<string | number, Py2DmolColorInput> | Py2DmolColorInput[];
  categoryLabels?: Record<string | number, string> | string[];
  categoryVisible?: Record<string | number, boolean>;
  activeCategory?: string;
  filterChannel?: string;
  filterRange?: [number, number] | null;
  shape?: Py2DmolPointCloudShape;
  colorMode?: Py2DmolPointCloudColorMode;
  solidColor?: Py2DmolColorInput;
  colormap?: string;
  reverse?: boolean;
  vmin?: number;
  vmax?: number;
  scalarOpacity?: Py2DmolScalarOpacitySpec | null;
  opacityByScalar?: Py2DmolScalarOpacitySpec | null;
  opacity?: number;
  depthMode?: 'front' | 'scene';
  space?: 'view' | 'world';
  visible?: boolean;
  reproject?: boolean;
  sync?: boolean;
}

export interface Py2DmolPointCloudStylePatch {
  shape?: Py2DmolPointCloudShape;
  opacity?: number;
  radius?: number;
  sizeScale?: number;
  colorMode?: Py2DmolPointCloudColorMode;
  solidColor?: Py2DmolColorInput;
  colormap?: string;
  reverse?: boolean;
  activeChannel?: string;
  activeCategory?: string;
  filterChannel?: string;
  filterRange?: [number, number] | null;
  vmin?: number;
  vmax?: number;
  scalarOpacity?: Py2DmolScalarOpacitySpec | null;
  opacityByScalar?: Py2DmolScalarOpacitySpec | null;
  depthMode?: 'front' | 'scene';
  space?: 'view' | 'world';
  visible?: boolean;
}

export interface Py2DmolPointCloudCategoryUpdates {
  categoryName?: string;
  visible?: Record<string | number, boolean>;
  colors?: Record<string | number, Py2DmolColorInput>;
}

export interface Py2DmolPointCloudSummary {
  id: string;
  count: number;
  visible: boolean;
  shape: Py2DmolPointCloudShape;
  colorMode: Py2DmolPointCloudColorMode;
  opacity: number;
  radius: number;
  sizeScale: number;
  depthMode: 'front' | 'scene';
  space: 'view' | 'world';
  activeChannel: string | null;
  activeCategory: string | null;
  filterChannel: string | null;
  filterRange: number[] | null;
  colormap: string;
  reverse: boolean;
  vmin: number;
  vmax: number;
  scalarOpacity: Py2DmolScalarOpacitySpec | null;
  channels: Record<string, { min: number; max: number; finiteCount: number }>;
  categories: Record<string, Array<{ id: number; label: string; visible: boolean; color: [number, number, number, number] }>>;
}

export interface Py2DmolPointCloudProjectOptions {
  surfaceId?: string;
  colormap?: string;
  reverse?: boolean;
  vmin?: number;
  vmax?: number;
  scalarOpacity?: Py2DmolScalarOpacitySpec | null;
  opacityByScalar?: Py2DmolScalarOpacitySpec | null;
  cutoff?: number;
  eps?: number;
  power?: number;
  maxNeighbors?: number;
  cellSize?: number;
  sync?: boolean;
}

export interface Py2DmolPointCloudProjectionResult {
  values: Float32Array;
  valid: Uint8Array;
  vmin: number;
  vmax: number;
}

export interface Py2DmolPointCloudPickOptions {
  cloudId?: string;
  minPickPx?: number;
  pickRadiusScale?: number;
}

export interface Py2DmolPointCloudPickHit {
  cloudId: string;
  index: number;
  point: [number, number, number];
  viewZ: number;
  distance: number;
  values: Record<string, number>;
  categories: Record<string, { id: number; label: string }>;
}

export type Py2DmolShapeStyle = 'shaded' | 'fresnel' | 'glass' | 'wireframe' | 'mesh' | string;

export interface Py2DmolLayerBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  maxRad: number;
}

export interface Py2DmolShapeArrow {
  type?: 'arrow' | 'vector';
  start?: Py2DmolVec3Input;
  origin?: Py2DmolVec3Input;
  from?: Py2DmolVec3Input;
  end?: Py2DmolVec3Input;
  to?: Py2DmolVec3Input;
  dir?: Py2DmolVec3Input;
  length?: number;
  radius?: number;
  headRadius?: number;
  headLength?: number;
  color?: Py2DmolColorInput;
  opacity?: number;
}

export interface Py2DmolShapeSegment {
  type?: 'cylinder' | 'line' | 'bond' | 'dashed';
  start?: Py2DmolVec3Input;
  from?: Py2DmolVec3Input;
  a?: Py2DmolVec3Input;
  end?: Py2DmolVec3Input;
  to?: Py2DmolVec3Input;
  b?: Py2DmolVec3Input;
  radius?: number;
  dashed?: boolean;
  dashLength?: number;
  gapLength?: number;
  color?: Py2DmolColorInput;
  opacity?: number;
}

export interface Py2DmolShapeSphere {
  type?: 'sphere';
  center?: Py2DmolVec3Input;
  pos?: Py2DmolVec3Input;
  position?: Py2DmolVec3Input;
  radius?: number;
  color?: Py2DmolColorInput;
  opacity?: number;
  style?: Py2DmolShapeStyle;
  wireframe?: boolean;
  segments?: number;
}

export interface Py2DmolShapeEllipsoid {
  type?: 'ellipsoid';
  center?: Py2DmolVec3Input;
  pos?: Py2DmolVec3Input;
  position?: Py2DmolVec3Input;
  radii?: readonly [number, number, number] | Float32Array;
  radius?: number;
  axes?: number[][] | number[] | Float32Array;
  color?: Py2DmolColorInput;
  opacity?: number;
  style?: Py2DmolShapeStyle;
  wireframe?: boolean;
  segments?: number;
}

export type Py2DmolShapeItem =
  | Py2DmolShapeArrow
  | Py2DmolShapeSegment
  | Py2DmolShapeSphere
  | Py2DmolShapeEllipsoid;

export interface Py2DmolShapesSpec {
  enabled?: boolean;
  color?: Py2DmolColorInput;
  solidColor?: Py2DmolColorInput;
  radius?: number;
  headRadius?: number;
  headLength?: number;
  style?: Py2DmolShapeStyle;
  opacity?: number;
  depthMode?: 'front' | 'scene';
  visible?: boolean;
  arrows?: Py2DmolShapeArrow[];
  cylinders?: Py2DmolShapeSegment[];
  lines?: Py2DmolShapeSegment[];
  dashed?: Py2DmolShapeSegment[];
  ellipsoids?: Py2DmolShapeEllipsoid[];
  spheres?: Py2DmolShapeSphere[];
  items?: Py2DmolShapeItem[];
}

export interface Py2DmolVectorsSpec {
  enabled?: boolean;
  origins?: Float32Array | number[] | Py2DmolVec3Input[];
  positions?: Float32Array | number[] | Py2DmolVec3Input[];
  directions?: Float32Array | number[] | Py2DmolVec3Input[];
  vectors?: Float32Array | number[] | Py2DmolVec3Input[];
  scale?: number;
  lengths?: ArrayLike<number>;
  minLength?: number;
  maxLength?: number;
  values?: ArrayLike<number>;
  colormap?: string;
  reverse?: boolean;
  vmin?: number;
  vmax?: number;
  colors?: Py2DmolColorInput[];
  color?: Py2DmolColorInput;
  radii?: ArrayLike<number>;
  radius?: number;
  headRadius?: number;
  headLength?: number;
  opacity?: number;
  style?: Py2DmolShapeStyle;
  depthMode?: 'front' | 'scene';
  visible?: boolean;
}

export interface Py2DmolShapesStylePatch {
  enabled?: boolean;
  opacity?: number;
  style?: Py2DmolShapeStyle;
  depthMode?: 'front' | 'scene';
  visible?: boolean;
}

export interface Py2DmolShapesSummary {
  id: string;
  count: number;
  visible: boolean;
  opacity: number;
  style: Py2DmolShapeStyle;
  depthMode: 'front' | 'scene';
  bounds: Py2DmolLayerBounds;
}

export interface Py2DmolLabelItem {
  position?: Py2DmolVec3Input;
  pos?: Py2DmolVec3Input;
  xyz?: Py2DmolVec3Input;
  text?: string;
  label?: string;
  subtext?: string;
  color?: string | null;
  bg?: string | null;
  textColor?: string | null;
  borderColor?: string | null;
  offset?: [number, number] | null;
  fontSize?: number | null;
  dot?: boolean;
  dotRadius?: number | null;
}

export interface Py2DmolLabelsSpec {
  enabled?: boolean;
  items?: Py2DmolLabelItem[];
  labels?: Py2DmolLabelItem[];
  visible?: boolean;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string;
  bg?: string | null;
  textColor?: string | null;
  borderColor?: string | null;
  paddingX?: number;
  paddingY?: number;
  borderRadius?: number;
  dot?: boolean;
  dotRadius?: number;
  leader?: boolean;
  depthFade?: boolean;
  avoidOverlap?: boolean;
  respectClip?: boolean;
  opacity?: number;
  offset?: [number, number];
}

export interface Py2DmolLabelsStylePatch {
  enabled?: boolean;
  visible?: boolean;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string;
  paddingX?: number;
  paddingY?: number;
  borderRadius?: number;
  dotRadius?: number;
  bg?: string | null;
  textColor?: string | null;
  borderColor?: string | null;
  dot?: boolean;
  leader?: boolean;
  avoidOverlap?: boolean;
  respectClip?: boolean;
  depthFade?: boolean;
  opacity?: number;
  offset?: [number, number];
}

export interface Py2DmolLabelsSummary {
  id: string;
  visible: boolean;
  count: number;
  items: Array<{
    text: string;
    subtext: string;
    position: [number, number, number];
    color: string | null;
    screen: Py2DmolWorldToScreenResult | null;
  }>;
}

export interface Py2DmolClipPlaneSpec {
  enabled?: boolean;
  normal?: readonly [number, number, number] | string;
  axis?: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | string;
  invert?: boolean;
  point?: Py2DmolVec3Input;
  d?: number;
  offset?: number;
  cap?: Py2DmolSurfaceClipCap;
  capColor?: Py2DmolColorInput | null;
}

export interface Py2DmolClipPlaneState {
  normal: [number, number, number];
  point: [number, number, number];
  d: number;
  offset: number;
  cap: false | 'planar' | 'interior';
  capColor: Py2DmolColorInput | null;
}

export interface Py2DmolOrientToPointsOptions {
  outwardDir?: readonly [number, number, number] | null;
  padding?: number;
  minExtent?: number;
  animate?: boolean;
  durationMs?: number;
  keepSpin?: boolean;
  syncReason?: string;
  silent?: boolean;
}

export interface Py2DmolOrientToPocketOptions extends Py2DmolOrientToPointsOptions {
  category?: string;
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

export interface Py2DmolHighlightState {
  selected?: number[] | Set<number> | null;
  dimmed?: number[] | Set<number> | null;
  hovered?: number[] | Set<number> | null;
  dimUnmarked?: boolean;
  hoverColor?: [number, number, number] | [number, number, number, number];
  selectColor?: [number, number, number] | [number, number, number, number];
  dimColor?: [number, number, number] | [number, number, number, number];
}

export interface Py2DmolDirectPresentState {
  on: boolean;
  shown: boolean;
  owner: boolean;
  groupShown: boolean;
  viewportOverlayShown: boolean;
  inPage: boolean;
  holds: number;
}

/**
 * Public embed contract for a mounted viewer instance.
 * Unprefixed runtime helpers outside this interface are internal renderer or
 * test-probe plumbing. In `py2Dmol.embed.cpu.min.js`, WebGL2 3D layer methods
 * (surface, point cloud, shapes) are installed as safe no-op stubs.
 */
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
  /** Zero-copy frame intake: retains the caller's frame object and deduplicates identical metadata arrays against the previous frame. */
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
  setResidueSelection(positions: Iterable<number> | null): void;
  clearResidueSelection(): void;
  setHighlightState(spec: Py2DmolHighlightState | null, skipRender?: boolean): void;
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
  setClipPlane(spec: Py2DmolClipPlaneSpec | false | null): Py2DmolClipPlaneState[];
  setClipPlanes(specs: Py2DmolClipPlaneSpec | Py2DmolClipPlaneSpec[] | false | null): Py2DmolClipPlaneState[];
  clearClipPlanes(): Py2DmolClipPlaneState[];
  getClipPlanes(): Py2DmolClipPlaneState[];
  clipPlanesOn(): boolean;
  clipPlanesAccept(x: number, y: number, z: number): boolean;

  orientToPoints(
    xyzInput: Float32Array | number[] | Py2DmolVec3Input[],
    options?: Py2DmolOrientToPointsOptions
  ): this;
  orientToPocket(cloudId: string, pocketId: string | number, options?: Py2DmolOrientToPocketOptions): this;

  setSurface(opts?: Py2DmolSurfaceOptions | false): Promise<Py2DmolSurfaceMesh | null>;
  setSurface(id: string, opts?: Py2DmolSurfaceOptions | false, syncInputOrFrame?: Py2DmolFrame | Record<string, unknown>): Promise<Py2DmolSurfaceMesh | null>;
  setIsosurface(spec?: Py2DmolIsosurfaceOptions | false): Promise<Py2DmolSurfaceMesh | null>;
  setIsosurface(id: string, spec?: Py2DmolIsosurfaceOptions | false): Promise<Py2DmolSurfaceMesh | null>;
  updateSurfaceStyle(partial: Py2DmolSurfaceStylePatch): boolean;
  updateSurfaceStyle(id: string, partial: Py2DmolSurfaceStylePatch): boolean;
  setSurfaceCategoryState(updates: Py2DmolSurfaceCategoryUpdates): boolean;
  setSurfaceCategoryState(id: string, updates: Py2DmolSurfaceCategoryUpdates): boolean;
  removeSurface(id?: string): boolean;
  clearSurface(id?: string | null): boolean;
  getSurface(id?: string | null): Py2DmolSurfaceState | null;
  getSurfaces(): Record<string, Py2DmolSurfaceState>;
  surfaceMeshCacheStats(): Py2DmolSurfaceMeshCacheStats;
  configureSurfaceMeshCache(opts?: Py2DmolSurfaceMeshCacheConfig): Py2DmolSurfaceMeshCacheStats;

  setPointCloud(id: string, spec?: Py2DmolPointCloudSpec | false): Py2DmolPointCloudSummary | null;
  updatePointCloudStyle(partial: Py2DmolPointCloudStylePatch): boolean;
  updatePointCloudStyle(id: string, partial: Py2DmolPointCloudStylePatch): boolean;
  setPointCloudCategoryState(id: string, updates?: Py2DmolPointCloudCategoryUpdates): boolean;
  removePointCloud(id: string): boolean;
  getPointCloudSummary(id: string): Py2DmolPointCloudSummary | null;
  getPointCloudSummary(id?: null): Record<string, Py2DmolPointCloudSummary> | null;
  projectPointCloudToSurface(
    id: string,
    channel?: string,
    opts?: Py2DmolPointCloudProjectOptions
  ): Promise<Py2DmolPointCloudProjectionResult | null>;
  pickPointCloud(xCss: number, yCss: number, opts?: Py2DmolPointCloudPickOptions): Py2DmolPointCloudPickHit | null;

  setShapes(spec: Py2DmolShapesSpec | false): Py2DmolShapesSummary | null;
  setShapes(id: string, spec: Py2DmolShapesSpec | false): Py2DmolShapesSummary | null;
  setVectors(spec: Py2DmolVectorsSpec | false): Py2DmolShapesSummary | null;
  setVectors(id: string, spec: Py2DmolVectorsSpec | false): Py2DmolShapesSummary | null;
  updateShapesStyle(partial: Py2DmolShapesStylePatch): boolean;
  updateShapesStyle(id: string, partial: Py2DmolShapesStylePatch): boolean;
  removeShapes(id?: string): boolean;
  clearShapes(id?: string | null): boolean;
  getShapes(id: string): Py2DmolShapesSummary | null;
  getShapes(id?: null): Record<string, Py2DmolShapesSummary>;

  setLabels(spec: Py2DmolLabelsSpec | Py2DmolLabelItem[] | false): Py2DmolLabelsSummary | null;
  setLabels(id: string, spec: Py2DmolLabelsSpec | Py2DmolLabelItem[] | false): Py2DmolLabelsSummary | null;
  updateLabelsStyle(partial: Py2DmolLabelsStylePatch): boolean;
  updateLabelsStyle(id: string, partial: Py2DmolLabelsStylePatch): boolean;
  removeLabels(id?: string): boolean;
  clearLabels(id?: string | null): boolean;
  getLabels(id: string): Py2DmolLabelsSummary | null;
  getLabels(id?: null): Record<string, Py2DmolLabelsSummary>;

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
  /**
   * Synchronize cameras bidirectionally across 2+ viewer instances.
   * Remounting a synced container via `show(sameEl, ...)` preserves group membership;
   * disposing members until fewer than 2 remain automatically cleans up surviving listeners.
   */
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

/**
 * Public subset of `window.py2dmolCartoonGPU`. Additional unprefixed keys on
 * the runtime object are internal renderer/station/probe plumbing and not part
 * of the supported embed contract.
 */
export interface Py2DmolCartoonGPU {
  available?: () => boolean;
  hasGL?: () => boolean;
  prewarmGL?: (opts?: Py2DmolPrewarmGLOptions) => boolean;
  maxBackingDim?: () => number;
  isConstrained?: () => boolean;
  occStats?: () => Py2DmolOccStats;
  setDirectGroup?: (hostEl: HTMLElement | null, viewers?: Py2DmolViewer[], opts?: Record<string, unknown>) => boolean;
  joinDirectGroup?: (groupEl: HTMLElement, viewer: Py2DmolViewer, opts?: Record<string, unknown>) => boolean;
  leaveDirectGroup?: (viewer: Py2DmolViewer) => boolean;
  releaseDirectGroup?: (groupEl?: HTMLElement) => void;
  setDirectPresent?: (enabled: boolean) => void;
  directPresent?: () => Py2DmolDirectPresentState;
  holdDirect?: () => () => void;
  syncDirect?: (renderer: Py2DmolViewer) => boolean;
  invalidate?: (renderer?: Py2DmolViewer) => void;
  invalidateOwner?: (owner: Py2DmolViewer | null | undefined) => void;
  releaseOwner?: (owner: Py2DmolViewer) => void;
  setMeshCacheConfig?: (opts: { maxEntries?: number; maxBytes?: number }) => Record<string, unknown>;
  meshCacheStats?: () => Record<string, unknown>;
  screenFrame?: (renderer: Py2DmolViewer, phase: 'begin' | 'end' | string) => void;
}

export interface Py2DmolLayersStats {
  hasFbo: boolean;
  fboCount: number;
  fboBytes: number;
  peakFboBytes: number;
  fboPoolByteCap: number;
  fboW: number;
  fboH: number;
  msaaSamples: number;
  cloudCount: number;
  surfacePalCount: number;
  shapeCount: number;
  cmapCount: number;
  meshLruCount: number;
  meshGlBytes: number;
  ownerCount: number;
  epoch: number;
}

export interface Py2DmolLayersGlobal {
  hasActiveLayers?: (renderer: Py2DmolViewer) => boolean;
  releaseSurface?: (renderer: Py2DmolViewer, id: string) => void;
  releaseUnusedSurfaceMeshes?: (renderer: Py2DmolViewer) => void;
  releaseShape?: (renderer: Py2DmolViewer, id: string) => void;
  releaseCloud?: (renderer: Py2DmolViewer, id: string) => void;
  releaseOwner?: (renderer: Py2DmolViewer) => void;
  releaseOwnerIfEmpty?: (renderer: Py2DmolViewer) => void;
  stats?: () => Py2DmolLayersStats;
  [key: string]: unknown;
}

export interface Py2DmolSurfaceCacheGlobal {
  configure?: (opts?: Py2DmolSurfaceMeshCacheConfig) => Py2DmolSurfaceMeshCacheStats;
  setConfig?: (opts?: Py2DmolSurfaceMeshCacheConfig) => Py2DmolSurfaceMeshCacheStats;
  clear?: () => void;
  releaseOwner?: (viewer: Py2DmolViewer) => void;
  releaseLease?: (viewer: Py2DmolViewer, slotId: string, expectedLease?: unknown) => void;
  meshCacheStats?: () => Py2DmolSurfaceMeshCacheStats;
  stats?: () => Py2DmolSurfaceMeshCacheStats;
  [key: string]: unknown;
}

export interface Py2DmolWorkers {
  prewarm?(count?: number): number;
  getStats?(): Record<string, unknown>;
  terminate?(): void;
  /**
   * Compute per-residue local frames and bounds on a worker thread.
   * When `coordsF32` is a `Float32Array`, its underlying `ArrayBuffer` is
   * transferred (detached, `byteLength === 0`) for zero-copy handoff. Pass a
   * copy (`coordsF32.slice()`) or plain array if you need to retain the input.
   */
  computeGeometryAsync?(
    coordsF32: Float32Array | ArrayLike<number>,
    n: number,
    verifyTransfer?: boolean,
  ): Promise<{ n: number; frames: Float32Array; summary: Float32Array; transferBytes?: number } | null>;
  [key: string]: unknown;
}

declare global {
  interface Window {
    py2Dmol?: Py2DmolGlobal;
    py2DmolUW?: Py2DmolGlobal;
    py2dmolCartoonGPU?: Py2DmolCartoonGPU;
    py2dmolLayers?: Py2DmolLayersGlobal;
    py2dmolSurfaceCache?: Py2DmolSurfaceCacheGlobal;
    py2dmolWorkers?: Py2DmolWorkers;
  }
}
