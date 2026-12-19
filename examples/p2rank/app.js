// P2Rank showcase: shared state, palettes, fetch/gzip/parsers, pack loader, viewer helpers.
'use strict';

let isDarkTheme = false;

const DATA_BASE = 'data/p2rank-1fbl/';

const PALETTES = {
  official: {
    0: '#94a3b8',
    1: '#4f81d6',
    2: '#5c4fb5',
    3: '#9d5bd2',
    4: '#a84a94',
    5: '#d65a7e',
    6: '#b8634a',
    7: '#c99a3b',
  },
  vivid: {
    0: '#94a3b8',
    1: '#d96b27',
    2: '#2b82b8',
    3: '#7c5cc4',
    4: '#2f8f6b',
    5: '#c94c63',
    6: '#b88928',
    7: '#2b8c8c',
  },
};
let activePaletteKey = 'official';

function pocketPalette() {
  return PALETTES[activePaletteKey];
}

const PHARM_COLORS = {
  0: '#94a3b8',
  1: '#c88a2e',
  2: '#7c5bb8',
  3: '#2e8b67',
  4: '#c84b4b',
  5: '#346ec2',
  6: '#c25587',
};
const PHARM_LABELS = {
  0: '0: Neutral',
  1: '1: Hydrophobic',
  2: '2: Aromatic',
  3: '3: H-Donor',
  4: '4: H-Acceptor',
  5: '5: Cation',
  6: '6: Anion',
};

const FEATURE_PACKS = [
  { id: 'core', label: 'core', url: 'layers/core.csv.gz', cols: 5, sizeKb: 167, desc: 'xyz, score, pocket' },
  { id: 'hydrophobicity', label: 'hydrophobicity', url: 'layers/hydrophobicity.csv.gz', cols: 9, sizeKb: 272, desc: 'hydropathy, aromatic, polar' },
  { id: 'electrostatics', label: 'electrostatics', url: 'layers/electrostatics.csv.gz', cols: 10, sizeKb: 247, desc: 'charge, H-bonds, ionizable' },
  { id: 'volsite', label: 'volsite', url: 'layers/volsite.csv.gz', cols: 6, sizeKb: 164, desc: '6 VolSite pharmacophores' },
  { id: 'geometry', label: 'geometry', url: 'layers/geometry.csv.gz', cols: 7, sizeKb: 279, desc: 'protrusion, bfactor, density' },
  { id: 'propensity', label: 'propensity', url: 'layers/propensity.csv.gz', cols: 3, sizeKb: 133, desc: 'atom_table propensities' },
];

const FEATURE_META = {
  'score': { label: 'Ligandability Score', pack: 'core', cmap: 'reds', range: 'p2p98', desc: 'P2Rank random-forest pocket ligandability score (0..0.94) across SAS points.' },
  'chem.hydrophobic': { label: 'Hydrophobic Contacts', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Weighted hydrophobic atom neighborhood density at each SAS probe point.' },
  'chem.hydrophilic': { label: 'Hydrophilic Contacts', pack: 'hydrophobicity', cmap: 'coolwarm', range: 'p2p98', desc: 'Weighted hydrophilic atom neighborhood density.' },
  'chem.hydrophatyIndex': { label: 'Hydropathy Index', pack: 'hydrophobicity', cmap: 'coolwarm', range: 'symmetric', desc: 'Kyte-Doolittle style local hydropathy score (diverging around 0).' },
  'chem.aliphatic': { label: 'Aliphatic Character', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Local aliphatic sidechain neighborhood weight.' },
  'chem.aromatic': { label: 'Aromatic Character', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Local aromatic ring neighborhood density.' },
  'chem.polar': { label: 'Polar Character', pack: 'hydrophobicity', cmap: 'coolwarm', range: 'p2p98', desc: 'Local polar functional group weight.' },
  'chem.sulfur': { label: 'Sulfur / Met / Cys', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Proximity weight to sulfur-bearing sidechains.' },
  'chem.hydroxyl': { label: 'Hydroxyl (-OH)', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Ser/Thr/Tyr hydroxyl group neighborhood density.' },
  'chem.amide': { label: 'Amide Groups', pack: 'hydrophobicity', cmap: 'reds', range: 'p2p98', desc: 'Asn/Gln sidechain & backbone amide proximity.' },
  'chem.posCharge': { label: 'Positive Charge', pack: 'electrostatics', cmap: 'reds', range: 'p2p98', desc: 'Positively charged / basic atom neighborhood field.' },
  'chem.negCharge': { label: 'Negative Charge', pack: 'electrostatics', cmap: 'coolwarm', range: 'p2p98', desc: 'Negatively charged / acidic atom neighborhood field.' },
  'chem.basic': { label: 'Basic Residues', pack: 'electrostatics', cmap: 'reds', range: 'p2p98', desc: 'Local basic residue character.' },
  'chem.acidic': { label: 'Acidic Residues', pack: 'electrostatics', cmap: 'coolwarm', range: 'p2p98', desc: 'Local acidic residue character.' },
  'chem.ionizable': { label: 'Ionizable Atoms', pack: 'electrostatics', cmap: 'reds', range: 'p2p98', desc: 'Combined ionizable sidechain field.' },
  'chem.hBondDonor': { label: 'H-Bond Donor Field', pack: 'electrostatics', cmap: 'coolwarm', range: 'p2p98', desc: 'Chem feature hydrogen-bond donor strength.' },
  'chem.hBondAcceptor': { label: 'H-Bond Acceptor Field', pack: 'electrostatics', cmap: 'reds', range: 'p2p98', desc: 'Chem feature hydrogen-bond acceptor strength.' },
  'chem.hBondDonorAcceptor': { label: 'H-Bond Donor/Acceptor', pack: 'electrostatics', cmap: 'coolwarm', range: 'p2p98', desc: 'Combined hydrogen-bonding amphiphilic capacity.' },
  'chem.hDonorAtoms': { label: 'H-Donor Atom Count', pack: 'electrostatics', cmap: 'coolwarm', range: 'p2p98', desc: 'Distance-weighted donor atom count near the SAS point.' },
  'chem.hAcceptorAtoms': { label: 'H-Acceptor Atom Count', pack: 'electrostatics', cmap: 'reds', range: 'p2p98', desc: 'Distance-weighted acceptor atom count near the SAS point.' },
  'derived.netCharge': { label: 'Net Charge (Pos - Neg)', pack: 'electrostatics', cmap: 'rwb', range: 'symmetric', desc: 'Derived electrostatic balance: chem.posCharge - chem.negCharge (blue negative, red positive).' },
  'volsite.vsHydrophobic': { label: 'VolSite Hydrophobic', pack: 'volsite', cmap: 'reds', range: 'p2p98', desc: 'VolSite cavity pharmacophore hydrophobic interaction intensity.' },
  'volsite.vsAromatic': { label: 'VolSite Aromatic', pack: 'volsite', cmap: 'reds', range: 'p2p98', desc: 'VolSite aromatic ring-stacking propensity (3.5x enriched in 1FBL Pocket 1).' },
  'volsite.vsCation': { label: 'VolSite Cation', pack: 'volsite', cmap: 'reds', range: 'p2p98', desc: 'VolSite cationic pharmacophore density.' },
  'volsite.vsAnion': { label: 'VolSite Anion', pack: 'volsite', cmap: 'coolwarm', range: 'p2p98', desc: 'VolSite anionic pharmacophore density.' },
  'volsite.vsAcceptor': { label: 'VolSite H-Acceptor', pack: 'volsite', cmap: 'coolwarm', range: 'p2p98', desc: 'VolSite hydrogen-bond acceptor interaction field.' },
  'volsite.vsDonor': { label: 'VolSite H-Donor', pack: 'volsite', cmap: 'coolwarm', range: 'p2p98', desc: 'VolSite hydrogen-bond donor interaction field.' },
  'derived.dominantPharmacophore': { label: 'VolSite Pharmacophore Class', pack: 'volsite', cmap: 'reds', range: 'minmax', isCategorical: true, desc: 'Derived categorical argmax across the 6 normalized VolSite pharmacophore channels.' },
  'protrusion.protrusion': { label: 'Cavity Buriedness (Protrusion)', pack: 'geometry', cmap: 'coolwarm', range: 'p2p98', desc: 'Heavy-atom neighbor count within sphere: HIGHER = deeper buried concavity/cleft (Pocket 1 mean 135.8 vs surface 70.1).' },
  'bfactor.bfactor': { label: 'Crystallographic B-Factor', pack: 'geometry', cmap: 'coolwarm', range: 'p2p98', desc: 'Local atomic B-factor mobility projected onto SAS points.' },
  'chem.atoms': { label: 'Local Atom Count', pack: 'geometry', cmap: 'reds', range: 'p2p98', desc: 'Raw count of nearby heavy atoms within the neighborhood radius.' },
  'chem.atomDensity': { label: 'Local Atom Density', pack: 'geometry', cmap: 'reds', range: 'p2p98', desc: 'Distance-weighted heavy atom packing density.' },
  'chem.atomC': { label: 'Carbon Density', pack: 'geometry', cmap: 'reds', range: 'p2p98', desc: 'Local carbon atom density.' },
  'chem.atomO': { label: 'Oxygen Density', pack: 'geometry', cmap: 'reds', range: 'p2p98', desc: 'Local oxygen atom density.' },
  'chem.atomN': { label: 'Nitrogen Density', pack: 'geometry', cmap: 'coolwarm', range: 'p2p98', desc: 'Local nitrogen atom density.' },
  'atom_table.apRawValids': { label: 'Ligand-Binding Propensity (apRawValids)', pack: 'propensity', cmap: 'reds', range: 'p2p98', desc: 'P2Rank empirical atom-type ligand-binding propensity sum over valid atoms.' },
  'atom_table.apRawInvalids': { label: 'Raw Invalid Propensity', pack: 'propensity', cmap: 'coolwarm', range: 'p2p98', desc: 'P2Rank atom-table non-binding / invalid atom propensity term.' },
  'atom_table.atomicHydrophobicity': { label: 'Atomic Hydrophobicity Table', pack: 'propensity', cmap: 'coolwarm', range: 'p2p98', desc: 'Residue-atom table hydrophobicity weighted around each SAS point.' },
  'derived.apValidRatio': { label: 'Binding Propensity Ratio', pack: 'propensity', cmap: 'reds', range: 'minmax', desc: 'Derived ratio: apRawValids / (apRawValids + apRawInvalids).' },
  'custom.druggability': { label: 'Custom Composite Druggability', pack: 'custom', cmap: 'reds', range: 'p2p98', desc: 'On-the-fly composite: norm(score) * norm(protrusion) * norm(hydrophobic).' },
};

const QUICK_CHIPS = [
  { key: 'score', label: 'Ligandability (score)' },
  { key: 'chem.hydrophatyIndex', label: 'Hydropathy Index' },
  { key: 'derived.netCharge', label: 'Net Charge (derived)' },
  { key: 'protrusion.protrusion', label: 'Cavity Buriedness (protrusion)' },
  { key: 'volsite.vsAromatic', label: 'VolSite Aromatic' },
  { key: 'volsite.vsHydrophobic', label: 'VolSite Hydrophobic' },
  { key: 'derived.dominantPharmacophore', label: 'VolSite Pharmacophore Class' },
  { key: 'chem.hBondDonor', label: 'H-Bond Donors' },
  { key: 'chem.hBondAcceptor', label: 'H-Bond Acceptors' },
  { key: 'bfactor.bfactor', label: 'B-Factor (Mobility)' },
  { key: 'atom_table.apRawValids', label: 'Binding Propensity' },
];

const GRID_CHANNEL_META = {
  'electrostatics.potential': { label: 'Electrostatic Potential', cmap: 'rwb', range: 'symmetric', desc: 'Cavity interior electrostatic potential (blue negative, white neutral, red positive).' },
  'electrostatics.field_magnitude': { label: 'Electric Field Magnitude', cmap: 'reds', range: 'p2p98', desc: '3D electrostatic gradient strength |E| highlighting catalytic dipole regions.' },
  'electrostatics.positive': { label: 'Positive Electrostatic Contribution', cmap: 'reds', range: 'p2p98', desc: 'Cumulative positive-charge electrostatic field inside pocket cavities.' },
  'electrostatics.negative': { label: 'Negative Electrostatic Contribution', cmap: 'coolwarm', range: 'p2p98', desc: 'Cumulative negative-charge electrostatic field inside pocket cavities.' },
  'electrostatics.polarity': { label: 'Electrostatic Polarity Index', cmap: 'rwb', range: 'symmetric', desc: 'Normalized balance (pos - neg) / (pos + neg) from -1 (acidic) to +1 (basic).' },
  'volsite_smooth.vsHydrophobic': { label: 'VolSite Smooth Hydrophobic', cmap: 'reds', range: 'p2p98', desc: 'Gaussian-smoothed hydrophobic interaction density at cavity grid voxels.' },
  'volsite_smooth.vsAromatic': { label: 'VolSite Smooth Aromatic', cmap: 'reds', range: 'p2p98', desc: 'Gaussian-smoothed aromatic ring stacking density inside pockets.' },
  'volsite_smooth.vsAcceptor': { label: 'VolSite Smooth H-Acceptor', cmap: 'coolwarm', range: 'p2p98', desc: 'Gaussian-smoothed H-bond acceptor interaction field.' },
  'volsite_smooth.vsDonor': { label: 'VolSite Smooth H-Donor', cmap: 'coolwarm', range: 'p2p98', desc: 'Gaussian-smoothed H-bond donor interaction field.' },
  'volsite_smooth.vsCation': { label: 'VolSite Smooth Cation', cmap: 'reds', range: 'p2p98', desc: 'Gaussian-smoothed cationic pharmacophore intensity.' },
  'volsite_smooth.vsAnion': { label: 'VolSite Smooth Anion', cmap: 'coolwarm', range: 'p2p98', desc: 'Gaussian-smoothed anionic pharmacophore intensity (zinc-coordinating cleft).' },
  'volsite.vsHydrophobic': { label: 'VolSite Binary Hydrophobic', cmap: 'reds', range: 'minmax', desc: 'Binary (0/1) hydrophobic voxel flag inside pocket cavities.' },
  'volsite.vsAromatic': { label: 'VolSite Binary Aromatic', cmap: 'reds', range: 'minmax', desc: 'Binary (0/1) aromatic ring pharmacophore voxel flag.' },
  'volsite.vsAcceptor': { label: 'VolSite Binary H-Acceptor', cmap: 'coolwarm', range: 'minmax', desc: 'Binary (0/1) hydrogen-bond acceptor voxel flag.' },
  'volsite.vsDonor': { label: 'VolSite Binary H-Donor', cmap: 'coolwarm', range: 'minmax', desc: 'Binary (0/1) hydrogen-bond donor voxel flag.' },
  'volsite.vsCation': { label: 'VolSite Binary Cation', cmap: 'reds', range: 'minmax', desc: 'Binary (0/1) cationic pharmacophore voxel flag.' },
  'volsite.vsAnion': { label: 'VolSite Binary Anion', cmap: 'coolwarm', range: 'minmax', desc: 'Binary (0/1) anionic pharmacophore voxel flag.' },
  'derived.gridPharmacophore': { label: 'Dominant VolSite Pharmacophore Class', cmap: 'reds', range: 'minmax', isCategorical: true, desc: 'Categorical argmax across the 6 normalized smooth VolSite grid channels.' },
  'derived.gridBinaryCount': { label: 'Multi-Pharmacophore Binary Count (0..6)', cmap: 'reds', range: 'minmax', desc: 'Number of simultaneous active binary VolSite flags at each voxel.' },
};

// Global parsed prediction state
const state = {
  isBundled1fbl: true,
  cifText: '',
  baseFrames: null,
  baseFramesLite: null,
  baseFrame: null,
  predictions: [],
  residues: [],
  pocketDescriptors: [],
  pocketDescriptorById: new Map(),
  pocketGrid: null,
  gridChannelStats: new Map(),
  gridAxesById: new Map(),
  authResToPos: new Map(),
  posToResidueInfo: [],
  atomSerialToInfo: new Map(),
  htaPositions: [],
  metalPositions: [],
  pocketResiduePositions: new Map(),
  allPocketResidueSet: new Set(),
  residueProbByPos: new Float32Array(0),
  residuePocketByPos: new Int32Array(0),
  nSas: 0,
  positions: null,
  normals: null,
  pocketIds: null,
  channels: {},
  categories: {},
  packState: new Map(),
  channelStats: new Map(),
  channelVersion: 1,
  explicitSpecs: new Map(),
  lastFetchMs: 0,
  lastParseMs: 0,
};

// =========================================================================
// FETCH, GZIP DECOMPRESSION & CSV / PDB / CIF PARSERS
// =========================================================================
async function fetchText(url) {
  const t0 = performance.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  const txt = await res.text();
  return { text: txt, bytes: txt.length, fetchMs: performance.now() - t0, decodeMs: 0 };
}

async function fetchGzipText(url) {
  const t0 = performance.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  const buf = await res.arrayBuffer();
  const fetchMs = performance.now() - t0;
  const t1 = performance.now();
  const txt = await gunzipArrayBuffer(buf);
  const decodeMs = performance.now() - t1;
  return { text: txt, bytes: buf.byteLength, fetchMs, decodeMs };
}

async function gunzipArrayBuffer(buf) {
  const bytes = new Uint8Array(buf);
  if (!(bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  throw new Error('DecompressionStream("gzip") is not available in this browser');
}

function parsePredictionsCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const hdr = lines[0].split(',').map((s) => s.trim());
  const idx = (k) => hdr.indexOf(k);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(',').map((s) => s.trim());
    const resTokens = (parts[idx('residue_ids')] || '').split(/\s+/).filter(Boolean);
    const atomTokens = (parts[idx('surf_atom_ids')] || '').split(/\s+/).filter(Boolean).map(Number);
    out.push({
      id: i,
      name: parts[idx('name')],
      rank: Number(parts[idx('rank')]),
      score: Number(parts[idx('score')]),
      probability: Number(parts[idx('probability')]),
      sasPoints: Number(parts[idx('sas_points')]),
      surfAtoms: Number(parts[idx('surf_atoms')]),
      center: [
        Number(parts[idx('center_x')]),
        Number(parts[idx('center_y')]),
        Number(parts[idx('center_z')]),
      ],
      residueIds: resTokens,
      surfAtomIds: atomTokens,
    });
  }
  return out;
}

function parseResiduesCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const hdr = lines[0].split(',').map((s) => s.trim());
  const idx = (k) => hdr.indexOf(k);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(',').map((s) => s.trim());
    out.push({
      chain: parts[idx('chain')],
      residueLabel: parts[idx('residue_label')],
      residueName: parts[idx('residue_name')],
      score: Number(parts[idx('score')]),
      zscore: Number(parts[idx('zscore')]),
      probability: Number(parts[idx('probability')]),
      pocket: Number(parts[idx('pocket')]),
    });
  }
  return out;
}

function parsePocketDescriptorsCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const hdr = lines[0].split(',').map((s) => s.trim());
  const idx = (k) => hdr.indexOf(k);
  const num = (parts, k) => {
    const i = idx(k);
    const v = i >= 0 ? Number(parts[i]) : NaN;
    return Number.isFinite(v) ? v : 0;
  };
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(',').map((s) => s.trim());
    const name = idx('name') >= 0 ? parts[idx('name')] : `pocket${i}`;
    const rank = num(parts, 'rank') || i;
    const m = String(name).match(/(\d+)$/);
    const id = m ? Number(m[1]) : rank;
    out.push({
      id,
      name,
      rank,
      score: num(parts, 'score'),
      probability: num(parts, 'probability'),
      center: [num(parts, 'center_x'), num(parts, 'center_y'), num(parts, 'center_z')],
      numResidues: num(parts, 'num_residues'),
      numSurfaceAtoms: num(parts, 'num_surface_atoms'),
      numGridPoints: num(parts, 'num_grid_points'),
      volume: num(parts, 'volume'),
      sphericity: num(parts, 'sphericity'),
      radiusOfGyration: num(parts, 'radius_of_gyration'),
      lambda1: num(parts, 'principal_moments.lambda1'),
      lambda2: num(parts, 'principal_moments.lambda2'),
      lambda3: num(parts, 'principal_moments.lambda3'),
      netCharge: num(parts, 'pocket_net_charge'),
      chargePos: num(parts, 'pocket_charge_polarity.positive'),
      chargeNeg: num(parts, 'pocket_charge_polarity.negative'),
      polarityRatio: num(parts, 'pocket_charge_polarity.ratio'),
      dipoleMagnitude: num(parts, 'pocket_dipole_magnitude'),
    });
  }
  return out;
}

function computeCovarianceAxes3x3(pts, cx, cy, cz) {
  const n = (pts.length / 3) | 0;
  if (n < 3) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let c00 = 0, c01 = 0, c02 = 0, c11 = 0, c12 = 0, c22 = 0;
  for (let i = 0; i < n; i++) {
    const dx = pts[i * 3] - cx;
    const dy = pts[i * 3 + 1] - cy;
    const dz = pts[i * 3 + 2] - cz;
    c00 += dx * dx; c01 += dx * dy; c02 += dx * dz;
    c11 += dy * dy; c12 += dy * dz; c22 += dz * dz;
  }
  const a = [
    [c00 / n, c01 / n, c02 / n],
    [c01 / n, c11 / n, c12 / n],
    [c02 / n, c12 / n, c22 / n],
  ];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep++) {
    const pairs = [[0, 1], [0, 2], [1, 2]];
    for (const [p, q] of pairs) {
      const g = Math.abs(a[p][q]);
      if (g < 1e-12) continue;
      const diff = a[q][q] - a[p][p];
      const tau = diff / (2 * a[p][q]);
      const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      const app = a[p][p], aqq = a[q][q], apq = a[p][q];
      a[p][p] = app - t * apq;
      a[q][q] = aqq + t * apq;
      a[p][q] = a[q][p] = 0;
      for (let r = 0; r < 3; r++) {
        if (r !== p && r !== q) {
          const arp = a[r][p], arq = a[r][q];
          a[r][p] = a[p][r] = c * arp - s * arq;
          a[r][q] = a[q][r] = s * arp + c * arq;
        }
        const vrp = v[r][p], vrq = v[r][q];
        v[r][p] = c * vrp - s * vrq;
        v[r][q] = s * vrp + c * vrq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[j][j] - a[i][i]);
  return order.map((col) => {
    const x = v[0][col], y = v[1][col], z = v[2][col];
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  });
}

function parsePocketGridCsv(text) {
  const parsed = parseCsvColumns(text);
  const n = parsed.rowCount;
  const cols = parsed.columns;
  const positions = new Float32Array(n * 3);
  const xs = cols.x || new Float32Array(n);
  const ys = cols.y || new Float32Array(n);
  const zs = cols.z || new Float32Array(n);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = xs[i];
    positions[i * 3 + 1] = ys[i];
    positions[i * 3 + 2] = zs[i];
  }
  const pocketIds = Int32Array.from(cols.pocket || new Float32Array(n), (v) => Math.trunc(v));
  const channels = {};
  for (const h of parsed.headers) {
    if (h === 'x' || h === 'y' || h === 'z' || h === 'pocket') continue;
    channels[h] = cols[h];
  }
  // Derive dominant smooth VolSite pharmacophore class (matches PHARM_COLORS/PHARM_LABELS 0..6)
  const vh = channels['volsite_smooth.vsHydrophobic'];
  const va = channels['volsite_smooth.vsAromatic'];
  const vd = channels['volsite_smooth.vsDonor'];
  const vx = channels['volsite_smooth.vsAcceptor'];
  const vc = channels['volsite_smooth.vsCation'];
  const vn = channels['volsite_smooth.vsAnion'];
  if (vh && va && vd && vx && vc && vn) {
    const ph = new Float32Array(n);
    const norms = [1.8, 0.75, 0.85, 0.90, 0.28, 0.42];
    for (let i = 0; i < n; i++) {
      const vals = [vh[i] / norms[0], va[i] / norms[1], vd[i] / norms[2], vx[i] / norms[3], vc[i] / norms[4], vn[i] / norms[5]];
      let bestIdx = 0;
      let bestV = 0.22;
      for (let k = 0; k < 6; k++) {
        if (vals[k] > bestV) {
          bestV = vals[k];
          bestIdx = k + 1;
        }
      }
      ph[i] = bestIdx;
    }
    channels['derived.gridPharmacophore'] = ph;
  }
  // Derive active binary pharmacophore flag count per voxel (0..6)
  const bh = channels['volsite.vsHydrophobic'];
  const ba = channels['volsite.vsAromatic'];
  const bd = channels['volsite.vsDonor'];
  const bx = channels['volsite.vsAcceptor'];
  const bc = channels['volsite.vsCation'];
  const bn = channels['volsite.vsAnion'];
  if (bh && ba && bd && bx && bc && bn) {
    const cntArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      cntArr[i] = (bh[i] > 0.5 ? 1 : 0) + (ba[i] > 0.5 ? 1 : 0) + (bd[i] > 0.5 ? 1 : 0) + (bx[i] > 0.5 ? 1 : 0) + (bc[i] > 0.5 ? 1 : 0) + (bn[i] > 0.5 ? 1 : 0);
    }
    channels['derived.gridBinaryCount'] = cntArr;
  }
  return { count: n, positions, pocketIds, channels };
}

function parseCsvColumns(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(',').map((s) => s.trim());
  const n = lines.length - 1;
  const cols = {};
  for (const h of headers) cols[h] = new Float32Array(n);
  const m = headers.length;
  for (let i = 0; i < n; i++) {
    const line = lines[i + 1];
    let start = 0;
    for (let c = 0; c < m; c++) {
      let comma = line.indexOf(',', start);
      if (comma < 0) comma = line.length;
      cols[headers[c]][i] = Number(line.slice(start, comma));
      start = comma + 1;
    }
  }
  return { headers, columns: cols, rowCount: n };
}

function parsePointsPdb(text) {
  const lines = text.split(/\r?\n/);
  const pos = [];
  const score = [];
  const pocket = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith('HETATM') && !l.startsWith('ATOM  ')) continue;
    const x = Number(l.slice(30, 38));
    const y = Number(l.slice(38, 46));
    const z = Number(l.slice(46, 54));
    const bf = Number(l.slice(60, 66));
    const resSeq = Number(l.slice(22, 26));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    pos.push(x, y, z);
    score.push(Number.isFinite(bf) ? bf : 0);
    pocket.push(Number.isFinite(resSeq) ? resSeq : 0);
  }
  return {
    positions: new Float32Array(pos),
    score: new Float32Array(score),
    pocket: new Float32Array(pocket),
    count: (pos.length / 3) | 0,
  };
}

function buildCifLookups(cifText, frame) {
  const lines = cifText.split(/\r?\n/);
  const cols = [];
  let inAtomSite = false;
  let atomLinesStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('_atom_site.')) {
      inAtomSite = true;
      cols.push(l);
    } else if (inAtomSite && (l.startsWith('ATOM ') || l.startsWith('HETATM '))) {
      atomLinesStart = i;
      break;
    } else if (inAtomSite && l.startsWith('#')) {
      inAtomSite = false;
    }
  }
  const cIdx = (name) => cols.indexOf('_atom_site.' + name);
  const iGroup = cIdx('group_PDB');
  const iId = cIdx('id');
  const iAtom = cIdx('label_atom_id');
  const iAlt = cIdx('label_alt_id');
  const iComp = cIdx('label_comp_id');
  const iLabelAsym = cIdx('label_asym_id');
  const iLabelSeq = cIdx('label_seq_id');
  const iX = cIdx('Cartn_x');
  const iY = cIdx('Cartn_y');
  const iZ = cIdx('Cartn_z');
  const iAuthSeq = cIdx('auth_seq_id');
  const iAuthAsym = cIdx('auth_asym_id');

  // Build label (chain, seq) -> frame position index from parsed frame
  const labelToFramePos = new Map();
  const htaPositions = [];
  const metalPositions = [];
  for (let p = 0; p < frame.coords.length; p++) {
    const ch = frame.chains[p];
    const pt = frame.position_types ? frame.position_types[p] : 'P';
    const pn = frame.position_names ? frame.position_names[p] : '';
    const rn = frame.residue_numbers ? frame.residue_numbers[p] : (p + 1);
    if (pt === 'P') {
      labelToFramePos.set(`${ch}:${rn}`, p);
    } else if (pn === 'HTA') {
      htaPositions.push(p);
    } else if (pt === 'L') {
      metalPositions.push(p);
    }
  }

  const authResToPos = new Map();
  const posToResidueInfo = new Array(frame.coords.length);
  const atomSerialToInfo = new Map();

  if (atomLinesStart >= 0) {
    for (let i = atomLinesStart; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l || l.startsWith('#') || l.startsWith('loop_') || l.startsWith('_')) {
        if (l.startsWith('_') && !l.startsWith('_atom_site.')) break;
        continue;
      }
      const parts = l.split(/\s+/);
      if (parts.length < cols.length) continue;
      const grp = parts[iGroup];
      const serial = Number(parts[iId]);
      const comp = parts[iComp];
      if (comp === 'HOH') continue;
      const alt = iAlt >= 0 ? parts[iAlt] : '.';
      if (alt !== '.' && alt !== '?' && alt !== 'A') continue;

      const lAsym = parts[iLabelAsym];
      const lSeq = parts[iLabelSeq];
      const aAsym = iAuthAsym >= 0 ? parts[iAuthAsym] : lAsym;
      const aSeq = iAuthSeq >= 0 ? parts[iAuthSeq] : lSeq;
      const x = Number(parts[iX]);
      const y = Number(parts[iY]);
      const z = Number(parts[iZ]);

      let ownerPos = -1;
      if (grp === 'ATOM' && lSeq !== '.' && lSeq !== '?') {
        const kLabel = `${lAsym}:${lSeq}`;
        const fPos = labelToFramePos.get(kLabel);
        if (fPos !== undefined) {
          ownerPos = fPos;
          const authKey = `${aAsym}_${aSeq}`;
          if (!authResToPos.has(authKey)) {
            authResToPos.set(authKey, fPos);
            posToResidueInfo[fPos] = { chain: aAsym, authSeq: aSeq, comp, key: authKey };
          }
        }
      }
      if (Number.isFinite(serial)) {
        atomSerialToInfo.set(serial, {
          id: serial,
          x, y, z,
          chain: aAsym,
          comp,
          atomName: iAtom >= 0 ? parts[iAtom] : '',
          ownerPos,
        });
      }
    }
  } else {
    // Fixed-column PDB ATOM / HETATM fallback for local .pdb / .pdb.gz files
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln.startsWith('ATOM  ') && !ln.startsWith('HETATM')) continue;
      const grp = ln.slice(0, 6).trim();
      const serial = parseInt(ln.slice(6, 11).trim(), 10);
      const atomName = ln.slice(12, 16).trim();
      const alt = (ln[16] || ' ').trim();
      if (alt && alt !== 'A') continue;
      const comp = ln.slice(17, 20).trim();
      if (comp === 'HOH') continue;
      const aAsym = (ln[21] || ' ').trim() || 'A';
      const aSeq = ln.slice(22, 26).trim();
      const x = parseFloat(ln.slice(30, 38));
      const y = parseFloat(ln.slice(38, 46));
      const z = parseFloat(ln.slice(46, 54));

      let ownerPos = -1;
      if (grp === 'ATOM' && aSeq) {
        let fPos = labelToFramePos.get(`${aAsym}:${aSeq}`);
        if (fPos === undefined) fPos = labelToFramePos.get(`${aAsym}:${parseInt(aSeq, 10)}`);
        if (fPos !== undefined) {
          ownerPos = fPos;
          const authKey = `${aAsym}_${aSeq}`;
          if (!authResToPos.has(authKey)) {
            authResToPos.set(authKey, fPos);
            posToResidueInfo[fPos] = { chain: aAsym, authSeq: aSeq, comp, key: authKey };
          }
        }
      }
      if (Number.isFinite(serial) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        atomSerialToInfo.set(serial, {
          id: serial,
          x, y, z,
          chain: aAsym,
          comp,
          atomName,
          ownerPos,
        });
      }
    }
  }
  return { authResToPos, posToResidueInfo, atomSerialToInfo, htaPositions, metalPositions };
}

function computeOutwardSasNormals(sasPos, frame) {
  const nSas = (sasPos.length / 3) | 0;
  const normals = new Float32Array(nSas * 3);
  // Collect protein heavy atom positions
  const ha = frame.heavyAtoms;
  const ptCoords = [];
  if (ha && ha.coords && ha.owners) {
    const types = frame.position_types || [];
    for (let i = 0; i < ha.owners.length; i++) {
      const own = ha.owners[i];
      if (own >= 0 && types[own] === 'P') {
        ptCoords.push(ha.coords[i * 3], ha.coords[i * 3 + 1], ha.coords[i * 3 + 2]);
      }
    }
  } else {
    for (let i = 0; i < frame.coords.length; i++) {
      if (!frame.position_types || frame.position_types[i] === 'P') {
        ptCoords.push(frame.coords[i][0], frame.coords[i][1], frame.coords[i][2]);
      }
    }
  }
  const atomArr = new Float32Array(ptCoords);
  const cellSize = 4.0;
  const inv = 1 / cellSize;
  const grid = new Map();
  const nAtom = (atomArr.length / 3) | 0;
  for (let i = 0; i < nAtom; i++) {
    const ix = Math.floor(atomArr[i * 3] * inv);
    const iy = Math.floor(atomArr[i * 3 + 1] * inv);
    const iz = Math.floor(atomArr[i * 3 + 2] * inv);
    const k = `${ix},${iy},${iz}`;
    let list = grid.get(k);
    if (!list) { list = []; grid.set(k, list); }
    list.push(i);
  }

  for (let s = 0; s < nSas; s++) {
    const sx = sasPos[s * 3], sy = sasPos[s * 3 + 1], sz = sasPos[s * 3 + 2];
    const ci = Math.floor(sx * inv), cj = Math.floor(sy * inv), ck = Math.floor(sz * inv);
    let bestD2 = Infinity;
    let bx = 0, by = 0, bz = 1;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = grid.get(`${ci + dx},${cj + dy},${ck + dz}`);
          if (!list) continue;
          for (let m = 0; m < list.length; m++) {
            const ai = list[m];
            const vx = sx - atomArr[ai * 3];
            const vy = sy - atomArr[ai * 3 + 1];
            const vz = sz - atomArr[ai * 3 + 2];
            const d2 = vx * vx + vy * vy + vz * vz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bx = vx; by = vy; bz = vz;
            }
          }
        }
      }
    }
    const len = Math.hypot(bx, by, bz);
    if (len > 1e-5) {
      normals[s * 3] = bx / len;
      normals[s * 3 + 1] = by / len;
      normals[s * 3 + 2] = bz / len;
    } else {
      normals[s * 3] = 0;
      normals[s * 3 + 1] = 0;
      normals[s * 3 + 2] = 1;
    }
  }
  return normals;
}

function computeChannelStats(arr, pocketIds) {
  const n = arr.length;
  const sorted = Array.from(arr).filter(Number.isFinite).sort((a, b) => a - b);
  const min = sorted.length ? sorted[0] : 0;
  const max = sorted.length ? sorted[sorted.length - 1] : 1;
  const p2 = sorted.length ? sorted[Math.floor(0.02 * (sorted.length - 1))] : min;
  const p98 = sorted.length ? sorted[Math.floor(0.98 * (sorted.length - 1))] : max;
  let p1Sum = 0, p1Count = 0, bgSum = 0, bgCount = 0;
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    if (!Number.isFinite(v)) continue;
    if (pocketIds[i] === 1) { p1Sum += v; p1Count++; }
    else if (pocketIds[i] === 0) { bgSum += v; bgCount++; }
  }
  return {
    min, max, p2, p98,
    p1Mean: p1Count ? p1Sum / p1Count : 0,
    bgMean: bgCount ? bgSum / bgCount : 0,
  };
}

function computeRangeForFeature(key, rangeMode) {
  const st = state.channelStats.get(key);
  const meta = FEATURE_META[key] || { range: 'p2p98' };
  if (!st) return { vmin: 0, vmax: 1 };
  if (rangeMode === 'auto' && key === 'protrusion.protrusion') {
    return { vmin: 15, vmax: 145 };
  }
  const mode = rangeMode === 'auto' ? (meta.range || 'p2p98') : rangeMode;
  if (mode === 'minmax') {
    return { vmin: st.min, vmax: st.max > st.min ? st.max : st.min + 1 };
  }
  if (mode === 'symmetric') {
    const m = Math.max(Math.abs(st.p2), Math.abs(st.p98), 0.1);
    return { vmin: -m, vmax: m };
  }
  // p2p98
  let lo = st.p2;
  let hi = st.p98;
  if (hi <= lo + 1e-5) { lo = st.min; hi = st.max; }
  if (hi <= lo + 1e-5) hi = lo + 1;
  return { vmin: lo, vmax: hi };
}

function computeGridRange(key, rangeMode) {
  const st = state.gridChannelStats.get(key);
  const meta = GRID_CHANNEL_META[key] || { range: 'p2p98' };
  if (!st) return { vmin: 0, vmax: 1 };
  const mode = rangeMode === 'auto' ? (meta.range || 'p2p98') : rangeMode;
  if (mode === 'minmax') {
    return { vmin: st.min, vmax: st.max > st.min ? st.max : st.min + 1 };
  }
  if (mode === 'symmetric') {
    const m = Math.max(Math.abs(st.p2), Math.abs(st.p98), 0.1);
    return { vmin: -m, vmax: m };
  }
  let lo = st.p2;
  let hi = st.p98;
  if (hi <= lo + 1e-5) { lo = st.min; hi = st.max; }
  if (hi <= lo + 1e-5) hi = lo + 1;
  return { vmin: lo, vmax: hi };
}

function getGridSubset(pocketFilter) {
  const g = state.pocketGrid;
  if (!g) return null;
  if (!pocketFilter || pocketFilter === 'all') {
    return {
      count: g.count,
      indices: Array.from({ length: g.count }, (_, i) => i),
      positions: g.positions,
      pocketIds: g.pocketIds,
      channels: g.channels,
    };
  }
  const targetPid = Number(pocketFilter);
  const idxs = [];
  for (let i = 0; i < g.count; i++) {
    if (g.pocketIds[i] === targetPid) idxs.push(i);
  }
  const m = idxs.length;
  const pos = new Float32Array(m * 3);
  const pids = new Int32Array(m);
  const chs = {};
  const chKeys = Object.keys(g.channels);
  for (const k of chKeys) chs[k] = new Float32Array(m);
  for (let k = 0; k < m; k++) {
    const idx = idxs[k];
    pos[k * 3] = g.positions[idx * 3];
    pos[k * 3 + 1] = g.positions[idx * 3 + 1];
    pos[k * 3 + 2] = g.positions[idx * 3 + 2];
    pids[k] = g.pocketIds[idx];
    for (const ck of chKeys) chs[ck][k] = g.channels[ck][idx];
  }
  return { count: m, indices: idxs, positions: pos, pocketIds: pids, channels: chs };
}

function cmapCssGradient(cmap, rev) {
  let stops = ['#440154', '#31688e', '#35b779', '#fde725'];
  if (cmap === 'coolwarm') stops = ['#3b4cc0', '#dddcdc', '#b40426'];
  else if (cmap === 'rwb') stops = ['#2157d1', '#f2f2f5', '#d12429'];
  else if (cmap === 'rdbu') stops = ['#b2182b', '#ef8a62', '#f7f7f7', '#67a9cf', '#2166ac'];
  else if (cmap === 'puor') stops = ['#7f3b08', '#e08214', '#f7f7f7', '#8073ac', '#2d004b'];
  else if (cmap === 'ylorrd') stops = ['#ffffcc', '#fd8d3c', '#bd0026'];
  else if (cmap === 'teal') stops = ['#e6f4f1', '#2a9d8f', '#0f4c5c'];
  else if (cmap === 'alabasterCrimson') stops = ['#eef2f6', '#e07a5f', '#b91c1c'];
  else if (cmap === 'turbo') stops = ['#30123b', '#28bbec', '#a2fc3c', '#fb8022', '#7a0403'];
  else if (cmap === 'reds') stops = ['#f2ebe0', '#d11a24'];
  const ordered = rev ? stops.slice().reverse() : stops;
  return `linear-gradient(90deg, ${ordered.join(', ')})`;
}

// =========================================================================
// MODULAR PACK LOADER + DERIVED CHANNELS
// =========================================================================
const packPromises = new Map();

async function ensurePackLoaded(packId, prefetched = null) {
  const existing = state.packState.get(packId);
  if (existing && existing.loaded) return existing;
  if (packPromises.has(packId)) return await packPromises.get(packId);

  const meta = FEATURE_PACKS.find((p) => p.id === packId);
  if (!meta) throw new Error(`Unknown pack: ${packId}`);

  const p = (async () => {
    const { text, bytes, fetchMs, decodeMs } = prefetched || await fetchGzipText(DATA_BASE + meta.url);
    const tParse = performance.now();
    const parsed = parseCsvColumns(text);
    const parseMs = performance.now() - tParse;

    if (packId === 'core') {
      const n = parsed.rowCount;
      state.nSas = n;
      const pos = new Float32Array(n * 3);
      const xs = parsed.columns.x;
      const ys = parsed.columns.y;
      const zs = parsed.columns.z;
      for (let i = 0; i < n; i++) {
        pos[i * 3] = xs[i];
        pos[i * 3 + 1] = ys[i];
        pos[i * 3 + 2] = zs[i];
      }
      state.positions = pos;
      state.normals = computeOutwardSasNormals(pos, state.baseFrame);
      state.pocketIds = Int32Array.from(parsed.columns.pocket, (v) => Math.trunc(v));
      state.channels.score = parsed.columns.score;
      state.channelStats.set('score', computeChannelStats(parsed.columns.score, state.pocketIds));
      state.categories.pocket = buildPocketCategorySpec(state.pocketIds);
    } else {
      for (const col of parsed.headers) {
        state.channels[col] = parsed.columns[col];
        state.channelStats.set(col, computeChannelStats(parsed.columns[col], state.pocketIds));
      }
    }

    // Compute derived layers when their parent pack arrives
    if (packId === 'electrostatics') {
      const posC = state.channels['chem.posCharge'];
      const negC = state.channels['chem.negCharge'];
      const net = new Float32Array(state.nSas);
      for (let i = 0; i < state.nSas; i++) net[i] = posC[i] - negC[i];
      state.channels['derived.netCharge'] = net;
      state.channelStats.set('derived.netCharge', computeChannelStats(net, state.pocketIds));
    } else if (packId === 'volsite') {
      const vh = state.channels['volsite.vsHydrophobic'];
      const va = state.channels['volsite.vsAromatic'];
      const vc = state.channels['volsite.vsCation'];
      const vn = state.channels['volsite.vsAnion'];
      const vx = state.channels['volsite.vsAcceptor'];
      const vd = state.channels['volsite.vsDonor'];
      const ph = new Float32Array(state.nSas);
      const norms = [2.6, 0.9, 0.9, 1.0, 0.35, 0.70];
      for (let i = 0; i < state.nSas; i++) {
        const vals = [vh[i] / norms[0], va[i] / norms[1], vd[i] / norms[2], vx[i] / norms[3], vc[i] / norms[4], vn[i] / norms[5]];
        let bestIdx = 0;
        let bestV = 0.35;
        for (let k = 0; k < 6; k++) {
          if (vals[k] > bestV) {
            bestV = vals[k];
            bestIdx = k + 1;
          }
        }
        ph[i] = bestIdx;
      }
      state.channels['derived.dominantPharmacophore'] = ph;
      state.channelStats.set('derived.dominantPharmacophore', computeChannelStats(ph, state.pocketIds));
      state.categories.pharmacophore = {
        ids: ph,
        colors: PHARM_COLORS,
        labels: PHARM_LABELS,
      };
    } else if (packId === 'propensity') {
      const val = state.channels['atom_table.apRawValids'];
      const inv = state.channels['atom_table.apRawInvalids'];
      const ratio = new Float32Array(state.nSas);
      for (let i = 0; i < state.nSas; i++) {
        const denom = val[i] + inv[i];
        ratio[i] = denom > 1e-6 ? val[i] / denom : 0;
      }
      state.channels['derived.apValidRatio'] = ratio;
      state.channelStats.set('derived.apValidRatio', computeChannelStats(ratio, state.pocketIds));
    }

    state.channelVersion++;
    state.lastFetchMs = Math.round(fetchMs);
    state.lastParseMs = Math.round(decodeMs + parseMs);
    const info = { loaded: true, bytes, fetchMs, decodeMs, parseMs, totalMs: fetchMs + decodeMs + parseMs };
    state.packState.set(packId, info);
    renderPackUi();
    if (vMicro && state.predictions.length) {
      const pObj = state.predictions.find((pr) => pr.id === currentMicroPocket) || state.predictions[0];
      if (pObj) renderMicroProfileCard(pObj);
    }
    return info;
  })();

  packPromises.set(packId, p);
  try {
    return await p;
  } finally {
    packPromises.delete(packId);
  }
}

function buildPocketCategorySpec(pocketIds) {
  const pal = pocketPalette();
  const colors = { 0: pal[0] };
  const labels = { 0: 'Surface (Background SAS)' };
  for (const p of state.predictions) {
    colors[p.id] = pal[p.id];
    labels[p.id] = `${p.name} (score=${p.score.toFixed(1)}, p=${p.probability.toFixed(2)})`;
  }
  return { ids: pocketIds, colors, labels };
}

// =========================================================================
// VIEWER HELPERS
// =========================================================================
const allViewers = [];
const RECIPE_MINI_W = 320;
const RECIPE_MINI_H = 210;
const MINI_LABEL_STYLE = { fontSize: 9.5, paddingX: 5, paddingY: 2.2, borderRadius: 5, dotRadius: 2.5, offset: [0, -10] };
function setCompactLabels(mv, id, items, compact) {
  if (!mv || typeof mv.setLabels !== 'function') return;
  mv.setLabels(id, compact ? Object.assign({ items }, MINI_LABEL_STYLE) : items);
}
let recipeMountQueue = Promise.resolve();
let recipeGeneration = 0;
const recipeGalleries = new Map();
const mountedRecipeViewers = [];

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightJsCode(src) {
  const tokenRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`])*`|'(?:\\[\s\S]|[^'\n])*'|"(?:\\[\s\S]|[^"\n])*")|\b(const|let|var|async|await|function|return|new|true|false|null|undefined|if|else|for|of|in|try|catch|finally|throw)\b|\b(py2Dmol|Promise|Math|Float32Array|Uint8Array|Int32Array|JSON|document|window|console)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\s*:)|(\.)([A-Za-z_$][\w$]*)(?=\s*\()|([{}()[\].,:;=?+\-*/<>!&|]+)/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > last) out += escapeHtml(src.slice(last, m.index));
    if (m[1]) {
      out += `<span class="tok-com">${escapeHtml(m[1])}</span>`;
    } else if (m[2]) {
      out += `<span class="tok-str">${escapeHtml(m[2])}</span>`;
    } else if (m[3]) {
      out += `<span class="tok-kw">${m[3]}</span>`;
    } else if (m[4]) {
      out += `<span class="tok-cls">${m[4]}</span>`;
    } else if (m[5]) {
      out += `<span class="tok-num">${m[5]}</span>`;
    } else if (m[6]) {
      out += `<span class="tok-key">${escapeHtml(m[6])}</span>`;
    } else if (m[7] && m[8]) {
      out += `<span class="tok-punc">.</span><span class="tok-fn">${escapeHtml(m[8])}</span>`;
    } else if (m[9]) {
      out += `<span class="tok-punc">${escapeHtml(m[9])}</span>`;
    }
    last = tokenRe.lastIndex;
  }
  if (last < src.length) out += escapeHtml(src.slice(last));
  return out;
}

function renderHighlightedCode(codeEl, src) {
  if (!codeEl) return;
  const clean = String(src || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  codeEl.dataset.rawCode = clean;
  const det = codeEl.closest ? codeEl.closest('details') : null;
  if (det && !det.open) {
    codeEl.dataset.hlDirty = '1';
    if (!det.dataset.hlBound) {
      det.dataset.hlBound = '1';
      det.addEventListener('toggle', () => {
        if (!det.open) return;
        det.querySelectorAll('code[data-hl-dirty="1"]').forEach((el) => {
          const raw = el.dataset.rawCode || '';
          if (el.dataset.hlRendered !== raw) {
            const lines = highlightJsCode(raw).split('\n');
            el.innerHTML = lines.map((ln) => `<span class="code-line">${ln || ' '}</span>`).join('');
            el.dataset.hlRendered = raw;
          }
          delete el.dataset.hlDirty;
        });
      });
    }
    return;
  }
  if (codeEl.dataset.hlRendered === clean && codeEl.dataset.hlDirty !== '1') return;
  const lines = highlightJsCode(clean).split('\n');
  codeEl.innerHTML = lines.map((ln) => `<span class="code-line">${ln || ' '}</span>`).join('');
  codeEl.dataset.hlRendered = clean;
  delete codeEl.dataset.hlDirty;
}

document.addEventListener('click', (e) => {
  const copyBtn = e.target.closest('.code-copy-btn[data-copy-for]');
  if (!copyBtn) return;
  const target = document.getElementById(copyBtn.dataset.copyFor);
  const raw = target ? (target.dataset.rawCode || target.textContent || '') : '';
  if (!raw) return;
  const flash = (msg) => {
    copyBtn.textContent = msg;
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1300);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(raw).then(() => flash('Copied')).catch(() => flash('Blocked'));
  } else {
    flash('No Clipboard');
  }
});

function buildSelfContainedCode(cfg) {
  const loads = cfg.loads || {};
  const packUrls = Array.isArray(loads.packUrls) ? loads.packUrls.filter(Boolean) : (loads.packUrl ? [loads.packUrl] : []);
  const bg = (cfg.palette && cfg.palette.bg) || (isDarkTheme ? 'black' : 'white');
  const steelHex = (cfg.palette && cfg.palette.steel) || (isDarkTheme ? '#a8b2cc' : '#bcc5d6');
  const htaHex = (cfg.palette && cfg.palette.hta) || '#b8326a';
  const metalsHex = (cfg.palette && cfg.palette.metals) || '#2b7a78';
  const pal = pocketPalette();
  const lines = [];

  lines.push(`// Self-sufficient py2Dmol script: ${cfg.title || 'P2Rank 1FBL Visualization'}`);
  lines.push(`const BASE = 'data/p2rank-1fbl/';`);
  lines.push(`const loadText = async (u) => {`);
  lines.push(`  const r = await fetch(u);`);
  lines.push(`  if (!u.endsWith('.gz')) return await r.text();`);
  lines.push(`  const b = new Uint8Array(await r.arrayBuffer());`);
  lines.push(`  if (!(b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b)) return new TextDecoder().decode(b);`);
  lines.push(`  return await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();`);
  lines.push(`};`);

  const needCsv = !!(loads.pred || loads.res || loads.points || packUrls.length || loads.grid || loads.desc);
  if (needCsv) {
    lines.push(`const parseCsv = (t) => {`);
    lines.push(`  const rows = t.trim().split(/\\r?\\n/), h = rows[0].split(',').map((s) => s.trim());`);
    lines.push(`  return rows.slice(1).filter(Boolean).map((ln) => {`);
    lines.push(`    const c = ln.split(','); return Object.fromEntries(h.map((k, i) => [k, (c[i] || '').trim()]));`);
    lines.push(`  });`);
    lines.push(`};`);
  }

  const fetchNames = ['cifText'];
  const fetchUrls = [`BASE + '1fbl.cif.gz'`];
  if (loads.pred) { fetchNames.push('predCsv'); fetchUrls.push(`BASE + '1fbl.cif_predictions.csv'`); }
  if (loads.res) { fetchNames.push('resCsv'); fetchUrls.push(`BASE + '1fbl.cif_residues.csv'`); }
  if (loads.points) { fetchNames.push('coreCsv'); fetchUrls.push(`BASE + 'layers/core.csv.gz'`); }
  if (packUrls.length === 1) {
    fetchNames.push('packCsv');
    fetchUrls.push(`BASE + '${packUrls[0]}'`);
  } else {
    packUrls.forEach((pu, idx) => {
      fetchNames.push(`packCsv${idx}`);
      fetchUrls.push(`BASE + '${pu}'`);
    });
  }
  if (loads.pointsPdb) { fetchNames.push('ptsPdbTxt'); fetchUrls.push(`BASE + '1fbl.cif_points.pdb.gz'`); }
  if (loads.grid) { fetchNames.push('gridCsv'); fetchUrls.push(`BASE + '1fbl.cif_pocket_grid.csv.gz'`); }
  if (loads.desc) { fetchNames.push('descCsv'); fetchUrls.push(`BASE + '1fbl.cif_pocket_descriptors.csv.gz'`); }

  lines.push('');
  lines.push(`const [${fetchNames.join(', ')}] = await Promise.all([`);
  for (const u of fetchUrls) lines.push(`  loadText(${u}),`);
  lines.push(`]);`);
  if (cfg.customColormap) {
    lines.push('');
    if (cfg.customColormap.lutDiscrete) {
      lines.push(`const _pharmLut = new Uint8Array(256 * 4);`);
      lines.push(`const _pharmStops = ${JSON.stringify(cfg.customColormap.stops)};`);
      lines.push(`for (let i = 0; i < 256; i++) {`);
      lines.push(`  const h = _pharmStops[Math.min(_pharmStops.length - 1, Math.round((i / 255) * (_pharmStops.length - 1)))].slice(1);`);
      lines.push(`  _pharmLut[i*4] = parseInt(h.slice(0,2), 16); _pharmLut[i*4+1] = parseInt(h.slice(2,4), 16); _pharmLut[i*4+2] = parseInt(h.slice(4,6), 16); _pharmLut[i*4+3] = 255;`);
      lines.push(`}`);
      lines.push(`py2Dmol.registerColormap('${cfg.customColormap.name}', _pharmLut);`);
    } else {
      lines.push(`py2Dmol.registerColormap('${cfg.customColormap.name}', ${JSON.stringify(cfg.customColormap.stops)});`);
    }
  }

  lines.push('');
  lines.push(`// Mount viewer with biounit: false so 1FBL coordinates match P2Rank 1:1`);
  lines.push(`const viewer = py2Dmol.show(document.getElementById('viewer'), cifText, {`);
  lines.push(`  width: 520,`);
  lines.push(`  height: 460,`);
  lines.push(`  bg: '${bg}',`);
  lines.push(`  style: '${cfg.style || 'richardson'}',`);
  lines.push(`  biounit: ${cfg.biounit === true},`);
  lines.push(`  keepHeavyAtoms: ${cfg.keepHeavyAtoms !== false},`);
  lines.push(`});`);

  const surfListPre = Array.isArray(cfg.surfaces) ? cfg.surfaces : (cfg.surface ? [cfg.surface] : []);
  const hasWallPatch = surfListPre.some((sf) => sf.explicit === 'wall-patch');
  const needResLookup = cfg.colorMode === 'pocket-res' || cfg.colorMode === 'res-prob'
    || (cfg.sidechains && cfg.sidechains !== 'none') || (cfg.clipPocket && cfg.clipPocket > 0) || hasWallPatch;
  const hasHiddenPockets = !!(cfg.hiddenPockets && cfg.hiddenPockets.length);
  if (loads.pred) {
    lines.push('');
    lines.push(`const pockets = parseCsv(predCsv).map((r, idx) => ({`);
    lines.push(`  id: Number(r.rank) || idx + 1,`);
    lines.push(`  score: Number(r.score) || 0,`);
    lines.push(`  prob: Number(r.probability) || 0,`);
    lines.push(`  center: [Number(r.center_x), Number(r.center_y), Number(r.center_z)],`);
    lines.push(`  residueIds: String(r.residue_ids || '').split(/\\s+/).filter(Boolean),`);
    lines.push(`  surfAtomIds: String(r.surf_atom_ids || '').split(/\\s+/).filter(Boolean).map(Number),`);
    lines.push(`}));`);
    lines.push(`const POCKET_COLORS = ${JSON.stringify(pal)};`);
  }
  const needPaletteConst = !loads.pred && (
    (cfg.surface && cfg.surface.explicit === 'all-grid-pockets')
    || (cfg.surfaces && cfg.surfaces.some((s) => s.explicit === 'all-grid-pockets' || s.colorMode === 'palette'))
    || (cfg.clouds && cfg.clouds.some((c) => ['grid-pockets-cat', 'sas-pockets', 'sas-pearl-crimson', 'sas-pdb', 'sas-all', 'sas-hidden-proj', 'desc-axes', 'desc-bubbles'].includes(c.kind)))
    || cfg.vectors || cfg.labels || cfg.shapes
  );
  if (needPaletteConst) {
    lines.push('');
    lines.push(`const POCKET_COLORS = ${JSON.stringify(pal)};`);
  }
  if (hasHiddenPockets) {
    lines.push(`const HIDDEN_POCKETS = new Set(${JSON.stringify(cfg.hiddenPockets)});`);
  }

  const needNormals = !!(cfg.clouds && cfg.clouds.some((c) => c.needsNormals));
  const objExpr = `const obj = viewer.objectsData[viewer.currentObjectName];`;
  const colorActive = !cfg.hideStructure && cfg.colorMode !== 'none';
  if (colorActive || needResLookup || cfg.showHta || cfg.showMetals || cfg.hideHta || cfg.hideMetals || needNormals) {
    lines.push('');
    lines.push(`// Configure steel-grey protein (${steelHex}), HTA inhibitor, ZN/CA ions & pocket residues`);
    lines.push(objExpr);
    lines.push(`const frame = obj.frames[0];`);
    if (needResLookup) {
      lines.push(`const labelResToIdx = new Map();`);
      lines.push(`frame.chains.forEach((ch, i) => { if (frame.position_types[i] === 'P') labelResToIdx.set(ch + ':' + frame.residue_numbers[i], i); });`);
      lines.push(`const resKeyToIdx = new Map();`);
      lines.push(`const cifLines = cifText.split(/\\r?\\n/), cifCols = [];`);
      lines.push(`let cifAtomStart = -1, inSite = false;`);
      lines.push(`for (let i = 0; i < cifLines.length; i++) {`);
      lines.push(`  const t = cifLines[i].trim();`);
      lines.push(`  if (t.startsWith('_atom_site.')) { inSite = true; cifCols.push(t); }`);
      lines.push(`  else if (inSite && (t.startsWith('ATOM ') || t.startsWith('HETATM '))) { cifAtomStart = i; break; }`);
      lines.push(`  else if (inSite && t.startsWith('#')) { inSite = false; }`);
      lines.push(`}`);
      lines.push(`if (cifAtomStart >= 0) {`);
      lines.push(`  const colOf = (k) => cifCols.indexOf('_atom_site.' + k);`);
      lines.push(`  const iGrp = colOf('group_PDB'), iAlt = colOf('label_alt_id'), iComp = colOf('label_comp_id');`);
      lines.push(`  const iLA = colOf('label_asym_id'), iLS = colOf('label_seq_id'), iAA = colOf('auth_asym_id'), iAS = colOf('auth_seq_id');`);
      lines.push(`  for (let i = cifAtomStart; i < cifLines.length; i++) {`);
      lines.push(`    const t = cifLines[i].trim();`);
      lines.push(`    if (!t || t.startsWith('#') || t.startsWith('loop_') || t.startsWith('_')) { if (t.startsWith('_') && !t.startsWith('_atom_site.')) break; continue; }`);
      lines.push(`    const p = t.split(/\\s+/); if (p.length < cifCols.length || p[iGrp] !== 'ATOM' || p[iComp] === 'HOH') continue;`);
      lines.push(`    const alt = iAlt >= 0 ? p[iAlt] : '.'; if (alt !== '.' && alt !== '?' && alt !== 'A') continue;`);
      lines.push(`    const fIdx = labelResToIdx.get(p[iLA] + ':' + p[iLS]);`);
      lines.push(`    const authKey = (iAA >= 0 ? p[iAA] : p[iLA]) + '_' + (iAS >= 0 ? p[iAS] : p[iLS]);`);
      lines.push(`    if (fIdx !== undefined && !resKeyToIdx.has(authKey)) resKeyToIdx.set(authKey, fIdx);`);
      lines.push(`  }`);
      lines.push(`} else {`);
      lines.push(`  frame.chains.forEach((ch, i) => resKeyToIdx.set(ch + '_' + frame.residue_numbers[i], i));`);
      lines.push(`}`);
    }
    if (colorActive || cfg.showHta || cfg.showMetals || cfg.hideHta || cfg.hideMetals) {
      if (cfg.showHta || cfg.hideHta) {
        lines.push(`const htaPos = [];`);
        lines.push(`frame.position_names.forEach((n, i) => { if (n === 'HTA') htaPos.push(i); });`);
      }
      if (cfg.showMetals || cfg.hideMetals) {
        lines.push(`const metalPos = [];`);
        lines.push(`frame.position_names.forEach((n, i) => { if (n === 'ZN' || n === 'CA') metalPos.push(i); });`);
      }
      if (colorActive || cfg.showHta || cfg.showMetals) {
        lines.push(`const posAssigned = new Map();`);
        if (colorActive) {
          lines.push(`frame.position_types.forEach((t, i) => { if (t === 'P') posAssigned.set(i, '${steelHex}'); });`);
        }
        if (cfg.colorMode === 'pocket-res' && loads.pred) {
          if (cfg.pocketResId) {
            lines.push(`const targetP = pockets.find((p) => p.id === ${cfg.pocketResId});`);
            lines.push(`if (targetP) targetP.residueIds.forEach((k) => {`);
            lines.push(`  const pi = resKeyToIdx.get(k); if (pi !== undefined) posAssigned.set(pi, POCKET_COLORS[targetP.id]);`);
            lines.push(`});`);
          } else {
            const pList = hasHiddenPockets ? `pockets.filter((p) => !HIDDEN_POCKETS.has(p.id))` : `pockets`;
            lines.push(`${pList}.forEach((p) => p.residueIds.forEach((k) => {`);
            lines.push(`  const pi = resKeyToIdx.get(k); if (pi !== undefined) posAssigned.set(pi, POCKET_COLORS[p.id]);`);
            lines.push(`}));`);
          }
        } else if (cfg.colorMode === 'res-prob' && loads.res) {
          lines.push(`parseCsv(resCsv).forEach((r) => {`);
          lines.push(`  const pi = resKeyToIdx.get(r.chain.trim() + '_' + String(r.residue_label).trim());`);
          lines.push(`  const pr = Math.pow(Math.max(0, Math.min(1, Number(r.probability) || 0)), 0.7);`);
          lines.push(`  if (pi === undefined || pr <= 0.01) return;`);
          lines.push(`  const stops = pr < 0.5 ? [[188,197,214], [224,142,92]] : [[224,142,92], [186,52,62]];`);
          lines.push(`  const f = pr < 0.5 ? pr * 2 : (pr - 0.5) * 2;`);
          lines.push(`  const hex = '#' + [0, 1, 2].map((c) => Math.round(stops[0][c] + (stops[1][c] - stops[0][c]) * f).toString(16).padStart(2, '0')).join('');`);
          lines.push(`  posAssigned.set(pi, hex);`);
          lines.push(`});`);
        }
        if (cfg.showHta) {
          lines.push(`htaPos.forEach((i) => posAssigned.set(i, '${htaHex}'));`);
        }
        if (cfg.showMetals) {
          lines.push(`metalPos.forEach((i) => posAssigned.set(i, '${metalsHex}'));`);
        }
        lines.push(`const byColor = {};`);
        lines.push(`posAssigned.forEach((hex, pi) => { (byColor[hex] = byColor[hex] || []).push(pi); });`);
        lines.push(`viewer.batch(() => {`);
        lines.push(`  viewer.setColor('chain');`);
        lines.push(`  Object.entries(byColor).forEach(([hex, positions]) => {`);
        lines.push(`    if (positions.length) viewer.setColor(hex, { positions });`);
        lines.push(`  });`);
        lines.push(`});`);
      }
      if (cfg.hideHta) {
        lines.push(`if (htaPos.length) viewer.hide({ positions: htaPos });`);
      }
      if (cfg.hideMetals) {
        lines.push(`if (metalPos.length) viewer.hide({ positions: metalPos });`);
      }
    }
  }

  if (cfg.hideStructure) {
    lines.push(`viewer.setOpacity({ range: [0, viewer.coords.length] }, 0);`);
    lines.push(`viewer.render('hide-structure');`);
  }

  if (cfg.sidechains && cfg.sidechains !== 'none') {
    if (cfg.sidechains === 'pocket1' || typeof cfg.sidechains === 'number') {
      const pid = typeof cfg.sidechains === 'number' ? cfg.sidechains : 1;
      lines.push(`const pSc = pockets.find((p) => p.id === ${pid})?.residueIds.map((k) => resKeyToIdx.get(k)).filter((v) => v !== undefined) || [];`);
      lines.push(`viewer.showSidechains({ positions: pSc });`);
    } else {
      const scList = hasHiddenPockets ? `pockets.filter((p) => !HIDDEN_POCKETS.has(p.id))` : `pockets`;
      lines.push(`const allPocketRes = ${scList}.flatMap((p) => p.residueIds.map((k) => resKeyToIdx.get(k)).filter((v) => v !== undefined));`);
      lines.push(`viewer.showSidechains({ positions: allPocketRes });`);
    }
  }

  const preClipCamera = (!cfg.orient && (cfg.camera || cfg.heroView)) ? (cfg.camera || HERO_CAMERA) : null;
  if (preClipCamera && cfg.clipPocket && cfg.clipPocket > 0) {
    lines.push('');
    lines.push(`viewer.setCamera(${JSON.stringify({ v: preClipCamera.v, rotation: preClipCamera.rotation, zoom: preClipCamera.zoom })}, { animate: false });`);
  }

  if (cfg.clipPocket && cfg.clipPocket > 0) {
    lines.push(`const clipPos = (pockets.find((p) => p.id === ${cfg.clipPocket})?.residueIds.map((k) => resKeyToIdx.get(k)).filter((v) => v !== undefined) || [])${cfg.showHta ? '.concat(htaPos)' : ''};`);
    lines.push(`viewer.clip({ positions: clipPos });`);
  }

  if (loads.points) {
    lines.push('');
    lines.push(`// Parse 19,959 SAS points & channels from core.csv.gz${packUrls.length ? ' + ' + packUrls.join(', ') : ''}`);
    lines.push(`const sasRows = parseCsv(coreCsv);`);
    if (packUrls.length === 1) {
      lines.push(`const packRows = parseCsv(packCsv);`);
      lines.push(`sasRows.forEach((r, i) => Object.assign(r, packRows[i]));`);
    } else if (packUrls.length > 1) {
      lines.push(`const extraPacks = [${packUrls.map((_, idx) => `parseCsv(packCsv${idx})`).join(', ')}];`);
      lines.push(`extraPacks.forEach((rows) => sasRows.forEach((r, i) => Object.assign(r, rows[i])));`);
    }
    lines.push(`const sasPos = new Float32Array(sasRows.flatMap((r) => [Number(r.x), Number(r.y), Number(r.z)]));`);
    lines.push(`const sasScore = new Float32Array(sasRows.map((r) => Number(r.score)));`);
    lines.push(`const sasPockets = new Int32Array(sasRows.map((r) => Number(r.pocket)));`);
    if (needNormals) {
      lines.push(`// Compute outward normals relative to nearest polymer atom for tangent surfels`);
      lines.push(`const normRef = frame.heavyAtoms?.coords?.length ? frame.heavyAtoms.coords : frame.coords;`);
      lines.push(`const normFlat = !Array.isArray(normRef[0]);`);
      lines.push(`const normCount = normFlat ? Math.floor(normRef.length / 3) : normRef.length;`);
      lines.push(`const sasNormals = new Float32Array(sasRows.length * 3);`);
      lines.push(`for (let i = 0; i < sasRows.length; i++) {`);
      lines.push(`  const x = sasPos[i * 3], y = sasPos[i * 3 + 1], z = sasPos[i * 3 + 2];`);
      lines.push(`  let bestD = 1e9, nx = 0, ny = 0, nz = 1;`);
      lines.push(`  for (let a = 0; a < normCount; a++) {`);
      lines.push(`    const ax = normFlat ? normRef[a * 3] : normRef[a][0];`);
      lines.push(`    const ay = normFlat ? normRef[a * 3 + 1] : normRef[a][1];`);
      lines.push(`    const az = normFlat ? normRef[a * 3 + 2] : normRef[a][2];`);
      lines.push(`    const dx = x - ax, dy = y - ay, dz = z - az;`);
      lines.push(`    const d = dx * dx + dy * dy + dz * dz;`);
      lines.push(`    if (d < bestD) { bestD = d; nx = dx; ny = dy; nz = dz; }`);
      lines.push(`  }`);
      lines.push(`  const len = Math.hypot(nx, ny, nz) || 1;`);
      lines.push(`  sasNormals[i * 3] = nx / len; sasNormals[i * 3 + 1] = ny / len; sasNormals[i * 3 + 2] = nz / len;`);
      lines.push(`}`);
    }
    const hasElectro = packUrls.some((u) => u.includes('electrostatics'));
    const hasVolsite = packUrls.some((u) => u.includes('volsite'));
    const hasPropensity = packUrls.some((u) => u.includes('propensity'));
    const hasCustomDrug = cfg.clouds && cfg.clouds.some((c) => c.activeChannel === 'custom.druggability');
    if (hasElectro) {
      lines.push(`const netCharge = new Float32Array(sasRows.map((r) => Number(r['chem.posCharge']) - Number(r['chem.negCharge'])));`);
    }
    if (hasVolsite) {
      lines.push(`const PHARM_CH = ['volsite.vsHydrophobic', 'volsite.vsAromatic', 'volsite.vsDonor', 'volsite.vsAcceptor', 'volsite.vsCation', 'volsite.vsAnion'];`);
      lines.push(`const PHARM_NORMS = [2.6, 0.9, 0.9, 1.0, 0.35, 0.70];`);
      lines.push(`const pharmIds = new Int32Array(sasRows.map((r) => {`);
      lines.push(`  let best = 0, bestV = 0.35;`);
      lines.push(`  PHARM_CH.forEach((k, idx) => { const v = (Number(r[k]) || 0) / PHARM_NORMS[idx]; if (v > bestV) { bestV = v; best = idx + 1; } });`);
      lines.push(`  return best;`);
      lines.push(`}));`);
      lines.push(`const PHARM_COLORS = ${JSON.stringify(PHARM_COLORS)};`);
    }
    if (hasPropensity) {
      lines.push(`const apValidRatio = new Float32Array(sasRows.map((r) => {`);
      lines.push(`  const v = Number(r['atom_table.apRawValids']) || 0, iv = Number(r['atom_table.apRawInvalids']) || 0;`);
      lines.push(`  return (v + iv) > 1e-6 ? v / (v + iv) : 0;`);
      lines.push(`}));`);
    }
    if (hasCustomDrug) {
      lines.push(`const p2p98Norm = (arr) => {`);
      lines.push(`  const s = Array.from(arr).sort((a, b) => a - b);`);
      lines.push(`  const lo = s[Math.floor(0.02 * (s.length - 1))], sp = Math.max(1e-6, s[Math.floor(0.98 * (s.length - 1))] - lo);`);
      lines.push(`  return arr.map((v) => Math.max(0, Math.min(1, (v - lo) / sp)));`);
      lines.push(`};`);
      lines.push(`const nS = p2p98Norm(sasScore), nP = p2p98Norm(new Float32Array(sasRows.map((r) => Number(r['protrusion.protrusion'])))), nH = p2p98Norm(new Float32Array(sasRows.map((r) => Number(r['chem.hydrophobic']))));`);
      lines.push(`const customDruggability = new Float32Array(sasRows.length);`);
      lines.push(`for (let i = 0; i < sasRows.length; i++) customDruggability[i] = Math.pow(nS[i] * nP[i] * nH[i], 1 / 3);`);
    }
  }

  if (loads.pointsPdb) {
    lines.push('');
    lines.push(`// Parse native P2Rank PDB point cloud (HETATM ... STP <pocket> ... <bFactor=score>)`);
    lines.push(`const pdbPts = [], pdbScores = [], pdbPockets = [];`);
    lines.push(`ptsPdbTxt.split(/\\r?\\n/).forEach((ln) => {`);
    lines.push(`  if (!ln.startsWith('HETATM') && !ln.startsWith('ATOM')) return;`);
    lines.push(`  pdbPockets.push(parseInt(ln.slice(22, 26), 10) || 0);`);
    lines.push(`  pdbPts.push(parseFloat(ln.slice(30, 38)), parseFloat(ln.slice(38, 46)), parseFloat(ln.slice(46, 54)));`);
    lines.push(`  pdbScores.push(parseFloat(ln.slice(60, 66)) || 0);`);
    lines.push(`});`);
  }

  if (loads.grid) {
    lines.push('');
    lines.push(`// Parse 1,271 interior 1.2 A cavity lattice voxels from pocket_grid.csv.gz`);
    lines.push(`const gridRows = parseCsv(gridCsv)${cfg.gridPocketFilter ? `.filter((r) => Number(r.pocket) === ${cfg.gridPocketFilter})` : ''};`);
    lines.push(`const gridPos = new Float32Array(gridRows.flatMap((r) => [Number(r.x), Number(r.y), Number(r.z)]));`);
    lines.push(`const gridPockets = new Int32Array(gridRows.map((r) => Number(r.pocket)));`);
  }

  if (loads.desc) {
    lines.push('');
    lines.push(`const descRows = parseCsv(descCsv);`);
  }

  const surfList = Array.isArray(cfg.surfaces) ? cfg.surfaces : (cfg.surface ? [cfg.surface] : []);
  for (let si = 0; si < surfList.length; si++) {
    lines.push('');
    const sf = surfList[si];
    const slotPrefix = sf.id ? `'${sf.id}', ` : '';
    const atomVar = surfList.length > 1 ? `explicitAtoms${si + 1}` : 'explicitAtoms';
    if (sf.clear) {
      lines.push(`viewer.clearSurface();`);
    } else if (sf.explicit) {
      if (sf.explicit === 'pocket-sas') {
        const pid = sf.explicitPocket || 1;
        lines.push(`// Build explicit negative-mold atom set from Pocket ${pid} SAS points`);
        lines.push(`const moldPts${si} = sasRows.filter((r) => Number(r.pocket) === ${pid}).flatMap((r) => [Number(r.x), Number(r.y), Number(r.z)]);`);
        lines.push(`const ${atomVar} = { coords: new Float32Array(moldPts${si}), owners: new Int32Array(moldPts${si}.length / 3) };`);
      } else if (sf.explicit === 'all-sas') {
        lines.push(`const moldPts${si} = sasRows.filter((r) => Number(r.pocket) > 0).flatMap((r) => [Number(r.x), Number(r.y), Number(r.z)]);`);
        lines.push(`const ${atomVar} = { coords: new Float32Array(moldPts${si}), owners: new Int32Array(moldPts${si}.length / 3) };`);
      } else if (sf.explicit === 'pocket-grid' || sf.explicit === 'all-grid') {
        lines.push(`// Meshing cavity skin directly from 1.2 A grid lattice points`);
        lines.push(`const ${atomVar} = { coords: gridPos, owners: new Int32Array(gridRows.length) };`);
      } else if (sf.explicit === 'all-grid-pockets') {
        lines.push(`// Keep each pocket in its own chain (P1..P7) with owners matching POCKET_COLORS keys`);
        lines.push(`const gridChains${si} = Array.from(gridPockets, (p) => 'P' + p);`);
        lines.push(`const ${atomVar} = { coords: gridPos, owners: gridPockets, chains: gridChains${si} };`);
      } else if (sf.explicit === 'wall-patch') {
        const pid = sf.explicitPocket || 1;
        lines.push(`// Extract pocket-lining protein heavy atoms by P2Rank surf_atom_ids`);
        lines.push(`const atomPosById = new Map();`);
        lines.push(`const iId = cifCols.indexOf('_atom_site.id'), iX = cifCols.indexOf('_atom_site.Cartn_x'), iY = cifCols.indexOf('_atom_site.Cartn_y'), iZ = cifCols.indexOf('_atom_site.Cartn_z');`);
        lines.push(`const iWGrp = cifCols.indexOf('_atom_site.group_PDB'), iWA = cifCols.indexOf('_atom_site.auth_asym_id'), iWLA = cifCols.indexOf('_atom_site.label_asym_id'), iWS = cifCols.indexOf('_atom_site.auth_seq_id'), iWLS = cifCols.indexOf('_atom_site.label_seq_id'), iWAlt = cifCols.indexOf('_atom_site.label_alt_id');`);
        lines.push(`for (let i = Math.max(0, cifAtomStart); cifAtomStart >= 0 && i < cifLines.length; i++) {`);
        lines.push(`  const t = cifLines[i].trim(); if (!t || t.startsWith('#') || t.startsWith('loop_') || t.startsWith('_')) { if (t.startsWith('_') && !t.startsWith('_atom_site.')) break; continue; }`);
        lines.push(`  const f = t.split(/\\s+/); if (f.length < cifCols.length || f[iWGrp] !== 'ATOM') continue;`);
        lines.push(`  const alt = iWAlt >= 0 ? f[iWAlt] : '.'; if (alt !== '.' && alt !== '?' && alt !== 'A') continue;`);
        lines.push(`  const ak = (iWA >= 0 ? f[iWA] : f[iWLA]) + '_' + (iWS >= 0 ? f[iWS] : f[iWLS]);`);
        lines.push(`  atomPosById.set(Number(f[iId]), [Number(f[iX]), Number(f[iY]), Number(f[iZ]), ak]);`);
        lines.push(`}`);
        lines.push(`const wallIds = new Set(pockets.find((p) => p.id === ${pid})?.surfAtomIds || []);`);
        lines.push(`const wallCoords = [], wallOwners = [];`);
        lines.push(`wallIds.forEach((id) => { const a = atomPosById.get(id); if (a) { wallCoords.push(a[0], a[1], a[2]); wallOwners.push(resKeyToIdx.get(a[3]) ?? 0); } });`);
        lines.push(`const ${atomVar} = { coords: new Float32Array(wallCoords), owners: new Int32Array(wallOwners) };`);
      }
      const eo = sf.explicitOpt || {};
      lines.push(`await viewer.setSurface(${slotPrefix}{`);
      lines.push(`  atomSource: 'explicit',`);
      lines.push(`  atoms: ${atomVar},`);
      lines.push(`  style: '${sf.style}',`);
      lines.push(`  opacity: ${Number(sf.opacity).toFixed(2)},`);
      if (eo.sigma !== undefined) lines.push(`  sigma: ${eo.sigma},`);
      if (eo.iso !== undefined) lines.push(`  iso: ${eo.iso},`);
      if (eo.spacing !== undefined) lines.push(`  spacing: ${eo.spacing},`);
      if (eo.adaptSmall === false) lines.push(`  adaptSmall: false,`);
      if (sf.order !== undefined) lines.push(`  order: ${sf.order},`);
      if (sf.preset) lines.push(`  preset: '${sf.preset}',`);
      lines.push(`  colorMode: '${sf.colorMode}',`);
      if (sf.colorMode === 'palette') lines.push(`  palette: POCKET_COLORS,`);
      if (sf.colorMode === 'solid' && sf.solidColor) lines.push(`  solidColor: '${sf.solidColor}',`);
      if (sf.categoryVisible) lines.push(`  categoryVisible: ${JSON.stringify(sf.categoryVisible)},`);
      if (sf.clipCap !== undefined) lines.push(`  clipCap: ${typeof sf.clipCap === 'string' ? `'${sf.clipCap}'` : sf.clipCap},`);
      if (sf.clipCapColor) lines.push(`  clipCapColor: '${sf.clipCapColor}',`);
      if (sf.hideCartoon) lines.push(`  hideCartoon: true,`);
      lines.push(`});`);
    } else {
      lines.push(`// Render Gaussian Molecular Surface${sf.id ? ` (${sf.id})` : ''}`);
      lines.push(`await viewer.setSurface(${slotPrefix}{`);
      lines.push(`  style: '${sf.style}',`);
      lines.push(`  opacity: ${Number(sf.opacity).toFixed(2)},`);
      lines.push(`  preset: '${sf.preset || 'standard'}',`);
      if (sf.softProbe) lines.push(`  softProbe: true,`);
      if (sf.order !== undefined) lines.push(`  order: ${sf.order},`);
      lines.push(`  colorMode: '${sf.colorMode || 'residue'}',`);
      if (sf.colorMode === 'solid' && sf.solidColor) lines.push(`  solidColor: '${sf.solidColor}',`);
      if (sf.clipCap !== undefined) lines.push(`  clipCap: ${typeof sf.clipCap === 'string' ? `'${sf.clipCap}'` : sf.clipCap},`);
      if (sf.clipCapColor) lines.push(`  clipCapColor: '${sf.clipCapColor}',`);
      lines.push(`  hideCartoon: ${!!sf.hideCartoon},`);
      lines.push(`  excludeLigands: ${sf.excludeLigands !== false},`);
      lines.push(`});`);
    }
  }

  if (cfg.isosurface) {
    const iso = cfg.isosurface;
    lines.push('');
    lines.push(`// Surface Nets scalar-field electrostatic isosurface`);
    lines.push(`await viewer.setIsosurface('${iso.id || 'esp-iso'}', {`);
    lines.push(`  points: gridPos,`);
    lines.push(`  values: new Float32Array(gridRows.map((r) => Number(r['electrostatics.potential']) || 0)),`);
    lines.push(`  iso: ${Number(iso.iso).toFixed(2)},`);
    lines.push(`  sign: '${iso.sign || 'both'}',`);
    lines.push(`  style: '${iso.style || 'mesh'}',`);
    lines.push(`  opacity: ${Number(iso.opacity || 0.72).toFixed(2)},`);
    lines.push(`  colorMode: 'palette',`);
    lines.push(`  palette: { 1: '${iso.posColor || '#2563eb'}', 2: '${iso.negColor || '#dc2626'}' },`);
    lines.push(`  hideCartoon: ${!!iso.hideCartoon},`);
    lines.push(`});`);
  }

  for (const c of (cfg.clouds || [])) {
    lines.push('');
    if (c.kind === 'sas-bg') {
      lines.push(`// Subtle background solvent surfels`);
      lines.push(`const bgIdx = sasRows.map((r, i) => Number(r.pocket) === 0 ? i : -1).filter((i) => i >= 0);`);
      lines.push(`viewer.setPointCloud('sas-bg', {`);
      lines.push(`  positions: new Float32Array(bgIdx.flatMap((i) => [sasPos[i*3], sasPos[i*3+1], sasPos[i*3+2]])),`);
      lines.push(`  normals: new Float32Array(bgIdx.flatMap((i) => [sasNormals[i*3], sasNormals[i*3+1], sasNormals[i*3+2]])),`);
      lines.push(`  categories: { pocket: { ids: new Int32Array(bgIdx.length), colors: { 0: '${pal[0]}' } } },`);
      lines.push(`  shape: 'surfel',`);
      lines.push(`  radius: ${Number(c.radius || 0.24).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.22).toFixed(2)},`);
      lines.push(`  colorMode: 'category',`);
      lines.push(`});`);
    } else if (c.kind === 'sas-pockets') {
      const pf = c.pocketFilter && c.pocketFilter > 0 ? Number(c.pocketFilter) : 0;
      const keepSlots = !!c.preserveCategorySlots;
      const pFilterExpr = pf > 0
        ? `Number(r.pocket) === ${pf}`
        : ((!keepSlots && hasHiddenPockets) ? `(Number(r.pocket) > 0 && !HIDDEN_POCKETS.has(Number(r.pocket)))` : `Number(r.pocket) > 0`);
      lines.push(`// Catalytic pocket glyphs colored by pocket rank`);
      lines.push(`const pkIdx = sasRows.map((r, i) => ${pFilterExpr} ? i : -1).filter((i) => i >= 0);`);
      lines.push(`viewer.setPointCloud('${c.id || 'pockets'}', {`);
      lines.push(`  positions: new Float32Array(pkIdx.flatMap((i) => [sasPos[i*3], sasPos[i*3+1], sasPos[i*3+2]])),`);
      if (c.needsNormals) {
        lines.push(`  normals: new Float32Array(pkIdx.flatMap((i) => [sasNormals[i*3], sasNormals[i*3+1], sasNormals[i*3+2]])),`);
      }
      lines.push(`  channels: { score: new Float32Array(pkIdx.map((i) => sasScore[i])) },`);
      if (keepSlots && hasHiddenPockets) {
        lines.push(`  categories: { pocket: { ids: new Int32Array(pkIdx.map((i) => sasPockets[i])), colors: POCKET_COLORS, visible: Object.assign({ 0: ${!!c.backgroundVisible} }, ...pockets.map((p) => ({ [p.id]: !HIDDEN_POCKETS.has(p.id) }))) } },`);
      } else {
        lines.push(`  categories: { pocket: { ids: new Int32Array(pkIdx.map((i) => sasPockets[i])), colors: POCKET_COLORS } },`);
      }
      lines.push(`  activeChannel: '${c.activeChannel || 'score'}',`);
      lines.push(`  activeCategory: '${c.activeCategory || 'pocket'}',`);
      lines.push(`  colorMode: '${c.colorMode || 'category'}',`);
      if (c.colormap) lines.push(`  colormap: '${c.colormap}',`);
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      if (c.depthMode && c.depthMode !== 'scene') lines.push(`  depthMode: '${c.depthMode}',`);
      lines.push(`  radius: ${Number(c.radius || 0.45).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.96).toFixed(2)},`);
      if (c.filterChannel) {
        lines.push(`  filterChannel: '${c.filterChannel}',`);
        lines.push(`  filterRange: [${Number(c.filterRange[0]).toFixed(2)}, ${Number(c.filterRange[1]).toFixed(2)}],`);
      }
      lines.push(`});`);
    } else if (c.kind === 'sas-pearl-crimson') {
      lines.push(`// Per-point radii and warm pearl->amber->crimson RGBA ramp from ligandability score`);
      lines.push(`const pkRadii = new Float32Array(sasRows.length);`);
      lines.push(`const pkRgba = new Uint8Array(sasRows.length * 4);`);
      lines.push(`const stops = [[214, 222, 234], [230, 146, 68], [196, 36, 56]];`);
      lines.push(`sasScore.forEach((s, i) => {`);
      lines.push(`  const t = Math.max(0, Math.min(1, s / 0.7));`);
      lines.push(`  pkRadii[i] = 0.18 + t * 0.40;`);
      lines.push(`  const seg = t < 0.5 ? 0 : 1, f = t < 0.5 ? t * 2 : (t - 0.5) * 2;`);
      lines.push(`  for (let k = 0; k < 3; k++) pkRgba[i*4+k] = Math.round(stops[seg][k] + (stops[seg+1][k] - stops[seg][k]) * f);`);
      lines.push(`  pkRgba[i*4+3] = sasPockets[i] > 0 ? 245 : 140;`);
      lines.push(`});`);
      lines.push(`viewer.setPointCloud('sas', {`);
      lines.push(`  positions: sasPos,`);
      lines.push(`  radii: pkRadii,`);
      lines.push(`  colors: pkRgba,`);
      lines.push(`  channels: { score: sasScore },`);
      lines.push(`  categories: { pocket: { ids: sasPockets, colors: POCKET_COLORS, visible: { 0: ${!!c.showBg} } } },`);
      lines.push(`  colorMode: 'colors',`);
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      if (c.depthMode && c.depthMode !== 'scene') lines.push(`  depthMode: '${c.depthMode}',`);
      lines.push(`  opacity: ${Number(c.opacity || 0.96).toFixed(2)},`);
      if (c.minScore && c.minScore > 0) {
        lines.push(`  filterChannel: 'score',`);
        lines.push(`  filterRange: [${Number(c.minScore).toFixed(2)}, 1.00],`);
      }
      lines.push(`});`);
    } else if (c.kind === 'sas-centroids') {
      lines.push(`// Front-depth centroid spheres sized by pocket probability`);
      lines.push(`viewer.setPointCloud('sas', {`);
      lines.push(`  positions: new Float32Array(pockets.flatMap((p) => p.center)),`);
      lines.push(`  radii: new Float32Array(pockets.map((p) => 1.2 + p.prob * 1.5)),`);
      lines.push(`  categories: { pocket: { ids: new Int32Array(pockets.map((p) => p.id)), colors: POCKET_COLORS } },`);
      lines.push(`  activeCategory: 'pocket',`);
      lines.push(`  colorMode: 'category',`);
      lines.push(`  shape: 'sphere',`);
      lines.push(`  depthMode: 'front',`);
      lines.push(`  opacity: ${Number(c.opacity || 0.85).toFixed(2)},`);
      lines.push(`});`);
    } else if (c.kind === 'sas-pdb') {
      lines.push(`viewer.setPointCloud('sas', {`);
      lines.push(`  positions: new Float32Array(pdbPts),`);
      lines.push(`  channels: { score: new Float32Array(pdbScores) },`);
      lines.push(`  categories: { pocket: { ids: new Int32Array(pdbPockets), colors: POCKET_COLORS, visible: { 0: ${!!c.showBg} } } },`);
      lines.push(`  activeChannel: 'score',`);
      lines.push(`  activeCategory: 'pocket',`);
      lines.push(`  colorMode: '${c.colorMode || 'scalar'}',`);
      if (!c.colorMode || c.colorMode === 'scalar') {
        lines.push(`  colormap: '${c.colormap || 'reds'}',`);
        lines.push(`  vmin: ${Number(c.vmin !== undefined ? c.vmin : 0.02).toFixed(2)},`);
        lines.push(`  vmax: ${Number(c.vmax !== undefined ? c.vmax : 0.36).toFixed(2)},`);
      }
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      if (c.depthMode && c.depthMode !== 'scene') lines.push(`  depthMode: '${c.depthMode}',`);
      lines.push(`  radius: ${Number(c.radius || 0.45).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.95).toFixed(2)},`);
      if (c.filterChannel) {
        lines.push(`  filterChannel: '${c.filterChannel}',`);
        lines.push(`  filterRange: [${Number(c.filterRange[0]).toFixed(2)}, ${Number(c.filterRange[1]).toFixed(2)}],`);
      }
      lines.push(`});`);
    } else if (c.kind === 'sas-all' || c.kind === 'sas-hidden-proj') {
      const ch = c.activeChannel || 'score';
      const isNet = ch === 'derived.netCharge';
      const isPharm = ch === 'derived.dominantPharmacophore';
      const isRatio = ch === 'derived.apValidRatio';
      const isCustomDrug = ch === 'custom.druggability';
      if (!isNet && !isPharm && !isRatio && !isCustomDrug && ch !== 'score') {
        lines.push(`const chVals = new Float32Array(sasRows.map((r) => Number(r['${ch}'])));`);
      }
      const chanExpr = ch === 'score'
        ? 'sasScore'
        : (isNet ? 'netCharge' : (isPharm ? 'new Float32Array(pharmIds)' : (isRatio ? 'apValidRatio' : (isCustomDrug ? 'customDruggability' : 'chVals'))));
      const chKeyName = ch === 'score' ? 'score' : ch;
      lines.push(`viewer.setPointCloud('${c.id || 'sas'}', {`);
      lines.push(`  positions: sasPos,`);
      if (c.needsNormals) lines.push(`  normals: sasNormals,`);
      lines.push(`  channels: { '${chKeyName}': ${chanExpr} },`);
      if (isPharm) {
        lines.push(`  categories: { pharmacophore: { ids: pharmIds, colors: PHARM_COLORS } },`);
        lines.push(`  activeCategory: 'pharmacophore',`);
      } else {
        lines.push(`  categories: { pocket: { ids: sasPockets, colors: POCKET_COLORS, visible: { 0: ${c.showBg !== false} } } },`);
        lines.push(`  activeCategory: 'pocket',`);
      }
      lines.push(`  activeChannel: '${chKeyName}',`);
      lines.push(`  colorMode: '${c.colorMode || 'scalar'}',`);
      if (c.colormap) lines.push(`  colormap: '${c.colormap}',`);
      if (c.vmin !== undefined) lines.push(`  vmin: ${Number(c.vmin).toFixed(2)},`);
      if (c.vmax !== undefined) lines.push(`  vmax: ${Number(c.vmax).toFixed(2)},`);
      if (c.filterChannel) {
        lines.push(`  filterChannel: '${c.filterChannel}',`);
        lines.push(`  filterRange: [${Number(c.filterRange[0]).toFixed(2)}, ${Number(c.filterRange[1]).toFixed(2)}],`);
      }
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      if (c.depthMode && c.depthMode !== 'scene') lines.push(`  depthMode: '${c.depthMode}',`);
      if (c.radius !== undefined) lines.push(`  radius: ${Number(c.radius).toFixed(2)},`);
      if (c.opacity !== undefined) lines.push(`  opacity: ${Number(c.opacity).toFixed(2)},`);
      if (c.visible === false) lines.push(`  visible: false,`);
      lines.push(`});`);
    } else if (c.kind === 'grid-bg-lattice') {
      lines.push(`viewer.setPointCloud('grid-bg-lattice', {`);
      lines.push(`  positions: gridPos,`);
      lines.push(`  solidColor: '${isDarkTheme ? '#7c8ba1' : '#b2bdd0'}',`);
      lines.push(`  colorMode: 'solid',`);
      lines.push(`  shape: 'sphere',`);
      lines.push(`  radius: 0.22,`);
      lines.push(`  opacity: 0.28,`);
      lines.push(`});`);
    } else if (c.kind === 'grid-pockets-cat') {
      lines.push(`viewer.setPointCloud('${c.id || 'grid-seeds'}', {`);
      lines.push(`  positions: gridPos,`);
      lines.push(`  categories: { pocket: { ids: gridPockets, colors: POCKET_COLORS } },`);
      lines.push(`  activeCategory: 'pocket',`);
      lines.push(`  colorMode: 'category',`);
      lines.push(`  shape: 'sphere',`);
      lines.push(`  radius: ${Number(c.radius || 0.28).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.88).toFixed(2)},`);
      if (c.visible === false) lines.push(`  visible: false,`);
      lines.push(`});`);
    } else if (c.kind === 'grid-pharm') {
      lines.push(`const G_CH = ['volsite_smooth.vsHydrophobic', 'volsite_smooth.vsAromatic', 'volsite_smooth.vsDonor', 'volsite_smooth.vsAcceptor', 'volsite_smooth.vsCation', 'volsite_smooth.vsAnion'];`);
      lines.push(`const gridPharmIds = new Int32Array(gridRows.map((r) => {`);
      lines.push(`  let best = 0, bestV = 0.08;`);
      lines.push(`  G_CH.forEach((k, idx) => { const v = Number(r[k]) || 0; if (v > bestV) { bestV = v; best = idx + 1; } });`);
      lines.push(`  return best;`);
      lines.push(`}));`);
      lines.push(`viewer.setPointCloud('grid-cloud', {`);
      lines.push(`  positions: gridPos,`);
      lines.push(`  categories: { pharmacophore: { ids: gridPharmIds, colors: ${JSON.stringify(PHARM_COLORS)} } },`);
      lines.push(`  activeCategory: 'pharmacophore',`);
      lines.push(`  colorMode: 'category',`);
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      lines.push(`  radius: ${Number(c.radius || 0.50).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.94).toFixed(2)},`);
      lines.push(`});`);
    } else if (c.kind === 'grid-scalar') {
      const ch = c.channel;
      if (ch === 'derived.gridBinaryCount') {
        lines.push(`const gridVals = new Float32Array(gridRows.map((r) => ['volsite.vsHydrophobic', 'volsite.vsAromatic', 'volsite.vsAcceptor', 'volsite.vsDonor', 'volsite.vsCation', 'volsite.vsAnion'].reduce((a, k) => a + (Number(r[k]) || 0), 0)));`);
      } else {
        lines.push(`const gridVals = new Float32Array(gridRows.map((r) => Number(r['${ch}']) || 0));`);
      }
      if (c.scaleRadii) {
        lines.push(`const gridRadii = new Float32Array(gridVals.map((v) => Math.max(0.24, ${Number(c.radius || 0.85).toFixed(2)} * (0.42 + 1.18 * Math.max(0, Math.min(1, (v - (${Number(c.vmin).toFixed(2)})) / Math.max(1e-6, ${Number(c.vmax - c.vmin).toFixed(2)})))))));`);
      }
      lines.push(`viewer.setPointCloud('${c.id || 'grid-cloud'}', {`);
      lines.push(`  positions: gridPos,`);
      lines.push(`  channels: { '${ch}': gridVals },`);
      lines.push(`  categories: { pocket: { ids: gridPockets } },`);
      lines.push(`  activeChannel: '${ch}',`);
      lines.push(`  colorMode: 'scalar',`);
      lines.push(`  colormap: '${c.colormap}',`);
      lines.push(`  vmin: ${Number(c.vmin).toFixed(2)},`);
      lines.push(`  vmax: ${Number(c.vmax).toFixed(2)},`);
      if (c.filterRange) {
        lines.push(`  filterChannel: '${ch}',`);
        lines.push(`  filterRange: [${Number(c.filterRange[0]).toFixed(2)}, Infinity],`);
      }
      if (c.scaleRadii) lines.push(`  radii: gridRadii,`);
      lines.push(`  shape: '${c.shape || 'sphere'}',`);
      lines.push(`  radius: ${Number(c.radius || 0.50).toFixed(2)},`);
      lines.push(`  opacity: ${Number(c.opacity || 0.92).toFixed(2)},`);
      if (c.visible === false) lines.push(`  visible: false,`);
      lines.push(`});`);
    } else if (c.kind === 'desc-axes') {
      lines.push(`// Draw GPU principal moment cylinders + wireframe inertia ellipsoids + 3D labels`);
      lines.push(`const cyls = [], ells = [], lbls = [];`);
      lines.push(`const AXIS_HEX = ['#d47624', '#2486a8', '#8454b2'];`);
      lines.push(`descRows.forEach((d) => {`);
      lines.push(`  const pid = Number(String(d.name || '').match(/(\\d+)$/)?.[1] || d.rank), c = [Number(d.center_x), Number(d.center_y), Number(d.center_z)];`);
      lines.push(`  const pts = gridRows.filter((r) => Number(r.pocket) === pid);`);
      lines.push(`  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;`);
      lines.push(`  pts.forEach((r) => { const dx = r.x - c[0], dy = r.y - c[1], dz = r.z - c[2]; xx += dx*dx; xy += dx*dy; xz += dx*dz; yy += dy*dy; yz += dy*dz; zz += dz*dz; });`);
      lines.push(`  const mul = (M, v) => [M[0]*v[0]+M[1]*v[1]+M[2]*v[2], M[1]*v[0]+M[3]*v[1]+M[4]*v[2], M[2]*v[0]+M[4]*v[1]+M[5]*v[2]];`);
      lines.push(`  const norm = (v) => { const L = Math.hypot(...v) || 1; return v.map((x) => x / L); };`);
      lines.push(`  const M1 = [xx, xy, xz, yy, yz, zz]; let e1 = norm([1, 0.3, 0.2]); for (let k = 0; k < 16; k++) e1 = norm(mul(M1, e1));`);
      lines.push(`  const l1 = e1.reduce((a, x, i) => a + x * mul(M1, e1)[i], 0);`);
      lines.push(`  const M2 = [M1[0]-l1*e1[0]*e1[0], M1[1]-l1*e1[0]*e1[1], M1[2]-l1*e1[0]*e1[2], M1[3]-l1*e1[1]*e1[1], M1[4]-l1*e1[1]*e1[2], M1[5]-l1*e1[2]*e1[2]];`);
      lines.push(`  let e2 = norm([-e1[1], e1[0], 0.2]); for (let k = 0; k < 16; k++) e2 = norm(mul(M2, e2));`);
      lines.push(`  const e3 = norm([e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]]);`);
      lines.push(`  const rVec = [Number(d['principal_moments.lambda1']), Number(d['principal_moments.lambda2']), Number(d['principal_moments.lambda3'])].map((lam) => Math.max(0.8, 1.8 * Math.sqrt(Math.max(0.1, lam))));`);
      lines.push(`  [e1, e2, e3].forEach((dir, ax) => {`);
      lines.push(`    const h = rVec[ax];`);
      lines.push(`    cyls.push({ start: [c[0]-dir[0]*h, c[1]-dir[1]*h, c[2]-dir[2]*h], end: [c[0]+dir[0]*h, c[1]+dir[1]*h, c[2]+dir[2]*h], radius: ax === 0 ? 0.26 : 0.19, color: AXIS_HEX[ax] });`);
      lines.push(`  });`);
      lines.push(`  ells.push({ center: c, radii: rVec, axes: [e1, e2, e3], style: 'wireframe', color: POCKET_COLORS[pid] || '#64748b' });`);
      lines.push(`  lbls.push({ position: c, text: 'P' + pid, subtext: 'S=' + Number(d.sphericity).toFixed(2), color: POCKET_COLORS[pid] });`);
      lines.push(`});`);
      lines.push(`viewer.setShapes('desc-axes', { cylinders: cyls, ellipsoids: ells, depthMode: 'front', opacity: 0.94 });`);
      lines.push(`viewer.setLabels('desc-labels', lbls);`);
    } else if (c.kind === 'desc-charge' || c.kind === 'desc-sphericity') {
      const col = c.kind === 'desc-charge' ? 'pocket_net_charge' : 'sphericity';
      const chName = c.kind === 'desc-charge' ? 'netCharge' : 'sphericity';
      lines.push(`const byId = new Map(descRows.map((d) => [Number(String(d.name || '').match(/(\\d+)$/)?.[1] || d.rank), Number(d.${col})]));`);
      lines.push(`const voxelVals = new Float32Array(gridRows.map((r) => byId.get(Number(r.pocket)) || 0));`);
      lines.push(`viewer.setPointCloud('desc-cloud', {`);
      lines.push(`  positions: gridPos,`);
      lines.push(`  channels: { ${chName}: voxelVals },`);
      lines.push(`  activeChannel: '${chName}',`);
      lines.push(`  colorMode: 'scalar',`);
      lines.push(`  colormap: '${c.colormap}',`);
      lines.push(`  vmin: ${Number(c.vmin).toFixed(3)},`);
      lines.push(`  vmax: ${Number(c.vmax).toFixed(3)},`);
      lines.push(`  shape: 'sphere',`);
      lines.push(`  radius: 0.50,`);
      lines.push(`});`);
    } else if (c.kind === 'desc-dipole') {
      lines.push(`// Draw GPU 3D dipole arrows from electrostatic dipole orientation + Debye callouts`);
      lines.push(`const origins = [], directions = [], vecColors = [], dipLabels = [];`);
      lines.push(`descRows.forEach((d) => {`);
      lines.push(`  const pid = Number(String(d.name || '').match(/(\\d+)$/)?.[1] || d.rank), c = [Number(d.center_x), Number(d.center_y), Number(d.center_z)], mag = Number(d.pocket_dipole_magnitude);`);
      lines.push(`  let vx = 0, vy = 0, vz = 0;`);
      lines.push(`  gridRows.forEach((r) => { if (Number(r.pocket) === pid) { const q = Number(r['electrostatics.potential']) || 0; vx += q * (r.x - c[0]); vy += q * (r.y - c[1]); vz += q * (r.z - c[2]); } });`);
      lines.push(`  const norm = Math.hypot(vx, vy, vz) || 1;`);
      lines.push(`  const len = 3.2 + mag * 0.42;`);
      lines.push(`  origins.push(c); directions.push([vx / norm * len, vy / norm * len, vz / norm * len]);`);
      lines.push(`  vecColors.push(mag > 8 ? '#dc2626' : (mag > 4 ? '#ea580c' : '#2563eb'));`);
      lines.push(`  dipLabels.push({ position: c, text: 'P' + pid, subtext: mag.toFixed(1) + ' D', color: mag > 8 ? '#dc2626' : '#0284c7' });`);
      lines.push(`});`);
      lines.push(`viewer.setVectors('desc-dipole', { origins, directions, colors: vecColors, radius: 0.34, headRadius: 0.72, headLength: 1.45, depthMode: 'front' });`);
      lines.push(`viewer.setLabels('desc-labels', dipLabels);`);
    } else if (c.kind === 'desc-bubbles') {
      lines.push(`viewer.setPointCloud('desc-cloud', {`);
      lines.push(`  positions: new Float32Array(descRows.flatMap((d) => [Number(d.center_x), Number(d.center_y), Number(d.center_z)])),`);
      lines.push(`  radii: new Float32Array(descRows.map((d) => Math.cbrt((3 * Number(d.volume)) / (4 * Math.PI)))),`);
      lines.push(`  categories: { pocket: { ids: new Int32Array(descRows.map((d) => Number(String(d.name || '').match(/(\\d+)$/)?.[1] || d.rank))), colors: POCKET_COLORS } },`);
      lines.push(`  activeCategory: 'pocket',`);
      lines.push(`  colorMode: 'category',`);
      lines.push(`  shape: 'sphere',`);
      lines.push(`  opacity: 0.68,`);
      lines.push(`});`);
    }
  }

  if (cfg.project) {
    const pr = cfg.project;
    lines.push('');
    lines.push(`await viewer.projectPointCloudToSurface('${pr.cloud}', '${pr.channel}', {`);
    if (pr.sync) lines.push(`  sync: true,`);
    if (pr.surfaceId) lines.push(`  surfaceId: '${pr.surfaceId}',`);
    lines.push(`  colormap: '${pr.colormap}',`);
    if (pr.reverse) lines.push(`  reverse: true,`);
    lines.push(`  vmin: ${Number(pr.vmin).toFixed(2)},`);
    lines.push(`  vmax: ${Number(pr.vmax).toFixed(2)},`);
    if (pr.cutoff !== undefined) lines.push(`  cutoff: ${pr.cutoff},`);
    if (pr.power !== undefined) lines.push(`  power: ${pr.power},`);
    if (pr.maxNeighbors !== undefined) lines.push(`  maxNeighbors: ${pr.maxNeighbors},`);
    lines.push(`});`);
    if (pr.scalarOpacity) {
      lines.push(`viewer.updateSurfaceStyle('${pr.surfaceId || 'default'}', { scalarOpacity: ${JSON.stringify(pr.scalarOpacity)} });`);
    }
  }

  if (cfg.clipPlane) {
    const cp = cfg.clipPlane;
    lines.push('');
    lines.push(`viewer.setClipPlane({ normal: ${JSON.stringify(cp.normal)}, point: ${JSON.stringify(cp.point)}, cap: ${typeof cp.cap === 'string' ? `'${cp.cap}'` : cp.cap}${cp.capColor ? `, capColor: '${cp.capColor}'` : ''} });`);
  }

  if (cfg.znCoordination) {
    lines.push('');
    lines.push(`// Dashed GPU coordination bonds within 2.65 A of catalytic ZN`);
    lines.push(`viewer.setShapes('zn-coord', {`);
    lines.push(`  dashed: ${JSON.stringify(cfg.znCoordination)},`);
    lines.push(`  depthMode: 'front',`);
    lines.push(`  opacity: 0.96,`);
    lines.push(`});`);
  }

  if (cfg.vectors) {
    const vec = cfg.vectors;
    lines.push('');
    lines.push(`viewer.setVectors('${vec.id || 'vectors'}', ${JSON.stringify(vec.spec)});`);
  }

  if (cfg.labels) {
    lines.push('');
    lines.push(`viewer.setLabels('pocket-labels', ${JSON.stringify(cfg.labels)});`);
  }

  if (cfg.orient) {
    lines.push('');
    lines.push(`viewer.orientToPocket('${cfg.orient.cloud}', ${cfg.orient.pocket}, { animate: true, padding: ${cfg.orient.padding || 1.35}, category: 'pocket' });`);
  } else if (cfg.camera || cfg.heroView) {
    const cam = cfg.camera || HERO_CAMERA;
    if (!(cfg.clipPocket && cfg.clipPocket > 0)) {
      lines.push('');
      lines.push(`viewer.setCamera(${JSON.stringify({ v: cam.v, rotation: cam.rotation, zoom: cam.zoom })}, { animate: false });`);
    }
  }

  return lines.join('\n');
}

function scrollParentViewerIntoView(viewerBoxId) {
  const el = viewerBoxId ? document.getElementById(viewerBoxId) : null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.top < 74 || r.bottom > window.innerHeight + 120) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function enqueueRecipeMount(fn) {
  const task = recipeMountQueue.then(fn, fn);
  recipeMountQueue = task.catch(() => {});
  return task;
}

function disposeRecipeGalleries() {
  recipeGeneration++;
  for (const g of recipeGalleries.values()) {
    if (g && g.io) {
      try { g.io.disconnect(); } catch (_) {}
    }
    if (g && g.trayEl) g.trayEl.innerHTML = '';
  }
  recipeGalleries.clear();
  for (const rv of mountedRecipeViewers) {
    try { if (rv.viewer && rv.viewer.dispose) rv.viewer.dispose(); } catch (_) {}
  }
  mountedRecipeViewers.length = 0;
}

function createRecipeGallery(opts) {
  const { key, trayId, recipes, initialActiveId, viewerBoxId, onSelect } = opts;
  const trayEl = document.getElementById(trayId);
  if (!trayEl) return { setActive: () => {}, mountNow: () => Promise.resolve() };
  trayEl.innerHTML = '';

  const myGen = recipeGeneration;
  let activeId = initialActiveId || '';
  const cardsById = new Map();
  let mountPromise = null;

  for (const r of recipes) {
    const card = document.createElement('div');
    card.className = 'recipe-card' + (r.id === activeId ? ' active' : '');
    card.dataset.recipeId = r.id;

    const stage = document.createElement('div');
    stage.className = 'recipe-stage';
    const host = document.createElement('div');
    host.className = 'recipe-canvas-host';
    const badge = document.createElement('span');
    badge.className = 'recipe-badge';
    badge.textContent = r.badge;
    stage.appendChild(host);
    stage.appendChild(badge);

    const meta = document.createElement('div');
    meta.className = 'recipe-meta';
    const headRow = document.createElement('div');
    headRow.className = 'recipe-head-row';
    const titleEl = document.createElement('span');
    titleEl.className = 'recipe-title';
    titleEl.textContent = r.title;
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'recipe-open-btn';
    openBtn.textContent = r.id === activeId ? 'Active in Controls' : 'Open in Controls';
    headRow.appendChild(titleEl);
    headRow.appendChild(openBtn);
    const desc = document.createElement('div');
    desc.className = 'recipe-desc';
    desc.textContent = r.desc;
    meta.appendChild(headRow);
    meta.appendChild(desc);

    card.appendChild(stage);
    card.appendChild(meta);
    trayEl.appendChild(card);
    cardsById.set(r.id, { card, host, openBtn, recipe: r });

    openBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setActive(r.id);
      onSelect(r.id);
      scrollParentViewerIntoView(viewerBoxId);
    });
  }

  function setActive(id) {
    activeId = id || '';
    for (const [rid, entry] of cardsById.entries()) {
      const isAct = rid === activeId;
      entry.card.classList.toggle('active', isAct);
      entry.openBtn.textContent = isAct ? 'Active in Controls' : 'Open in Controls';
    }
  }

  function mountNow() {
    if (mountPromise) return mountPromise;
    mountPromise = (async () => {
      for (const r of recipes) {
        await enqueueRecipeMount(async () => {
          if (myGen !== recipeGeneration) return;
          const entry = cardsById.get(r.id);
          if (!entry || entry.viewer || (!state.baseFrames && !state.cifText)) return;
          const bg = isDarkTheme ? 'black' : 'white';
          const frameInput = (r.keepHeavyAtoms !== false ? state.baseFrames : state.baseFramesLite) || state.cifText;
          const mv = py2Dmol.show(entry.host, frameInput, {
            width: RECIPE_MINI_W,
            height: RECIPE_MINI_H,
            bg,
            style: 'richardson',
            biounit: false,
            select: false,
            keepHeavyAtoms: r.keepHeavyAtoms !== false,
            rendering: {
              gpuDirectMode: 'scratch',
            },
          });
          if (myGen !== recipeGeneration) {
            try { mv.dispose(); } catch (_) {}
            return;
          }
          entry.viewer = mv;
          const onTheme = async () => {
            if (r.onTheme) await r.onTheme(mv);
          };
          mountedRecipeViewers.push({ viewer: mv, onTheme });
          ensureCartoonGpuStyle(mv);
          await r.setup(mv);
          mv.render('recipe-init');
        });
      }
    })();
    return mountPromise;
  }

  let io = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        void mountNow();
      }
    }, { rootMargin: '260px 0px' });
    io.observe(trayEl);
  }

  const handle = { trayEl, io, setActive, mountNow };
  recipeGalleries.set(key, handle);
  return handle;
}

function showOpts(wrap, extra) {
  const bg = isDarkTheme ? 'black' : 'white';
  const extraObj = extra || {};
  const rendering = Object.assign({
    gpuDirectMode: 'scratch',
  }, extraObj.rendering || {});
  const out = Object.assign({
    width: wrap.clientWidth || 480,
    height: wrap.clientHeight || 420,
    bg,
    style: 'richardson',
    biounit: false,
    keepHeavyAtoms: true,
  }, extraObj);
  out.rendering = rendering;
  return out;
}

function setStructureGhostOpacity(v, alpha) {
  if (!v || !v.coords || typeof v.setOpacity !== 'function') return;
  v.setOpacity({ range: [0, v.coords.length] }, alpha);
  v.render('ghost-opacity');
}

const HERO_ROT = [
  [0.337773, 0.746473, 0.573313],
  [-0.119379, -0.570217, 0.812774],
  [0.933626, -0.342975, -0.103491],
];
const HERO_CAMERA = { v: 1, rotation: HERO_ROT, center: null, extent: null, zoom: 1.18 };

// Single recipe catalog for Section 1 Pocket Gallery (piloted on 'fresnel-glow').
// Live controls, copied snippet generation, and thumbnail mini-viewers all resolve from
// this single definition via resolvePocketRecipe().
const POCKET_RECIPES = {
  'fresnel-glow': {
    id: 'fresnel-glow',
    chipLabel: 'Glass Shell + Pocket Glow',
    title: 'Fresnel Glass + Pocket Glow',
    snippetTitle: 'Glass Shell + Soft Additive Pocket Glow',
    badge: 'Translucent',
    desc: 'Neutral depth-peeled glass lets additive pocket glows read cleanly against steel helices.',
    tag: 'Glass Shell + Pocket Glow (Monochrome Fresnel + Additive Cavity Glow)',
    asset: {
      base: DATA_BASE,
      cif: '1fbl.cif.gz',
      predictions: '1fbl.cif_predictions.csv',
      points: 'layers/core.csv.gz',
      biounit: false,
      keepHeavyAtoms: true,
    },
    loads: { pred: true, points: true },
    style: 'richardson',
    colorMode: 'steel',
    palettes: {
      light: {
        bg: 'white',
        bgHex: '#ffffff',
        steel: '#bcc5d6',
        solidColor: '#b2bdd0',
        hta: '#b8326a',
        metals: '#2b7a78',
      },
      dark: {
        bg: 'black',
        bgHex: '#000000',
        steel: '#a8b2cc',
        solidColor: '#7c8ba1',
        hta: '#b8326a',
        metals: '#2b7a78',
      },
    },
    context: {
      showHta: true,
      showMetals: true,
      sidechains: 'none',
    },
    surface: {
      style: 'fresnel',
      opacity: 0.34,
      preset: 'standard',
      colorMode: 'solid',
      hideCartoon: false,
      excludeLigands: true,
    },
    pointCloud: {
      kind: 'sas-pockets',
      id: 'pockets',
      shape: 'glow',
      radius: 0.85,
      opacity: 0.56,
      colorMode: 'category',
      activeChannel: 'score',
      activeCategory: 'pocket',
      visible: true,
      backgroundVisible: false,
    },
    clip: {
      pocket: 0,
    },
    camera: {
      mode: 'hero',
      state: HERO_CAMERA,
      animate: false,
    },
    // Explicit previewPolicy: thumbnail mini-viewers differ ONLY in surface meshing preset
    // ('coarse' instead of 'standard') for faster tray startup; point-cloud radius is unified
    // at 0.85 across live controls, copied snippets, and thumbnail previews.
    previewPolicy: {
      surfacePreset: 'coarse',
      reason: 'Use coarse surface meshing in 320x210 recipe preview cards for faster tray startup.',
    },
  },
};

function resolvePocketRecipe(recipeId, opts = {}) {
  const def = POCKET_RECIPES[recipeId];
  if (!def) return null;
  const dark = opts.dark !== undefined ? !!opts.dark : isDarkTheme;
  const target = opts.target || 'live';
  const pal = dark ? def.palettes.dark : def.palettes.light;
  const showHta = opts.showHta !== undefined ? !!opts.showHta : !!def.context.showHta;
  const showMetals = opts.showMetals !== undefined ? !!opts.showMetals : !!def.context.showMetals;
  const sidechains = opts.sidechains !== undefined ? opts.sidechains : def.context.sidechains;
  const clipPocket = opts.clipPocket !== undefined ? opts.clipPocket : def.clip.pocket;
  const hiddenPockets = Array.isArray(opts.hiddenPockets) ? opts.hiddenPockets.slice() : [];
  const hiddenSet = new Set(hiddenPockets);

  const visibleMap = { 0: !!def.pointCloud.backgroundVisible };
  for (const p of state.predictions) {
    visibleMap[p.id] = !!def.pointCloud.visible && !hiddenSet.has(p.id);
  }
  const surfacePreset = (target === 'preview' && def.previewPolicy && def.previewPolicy.surfacePreset)
    ? def.previewPolicy.surfacePreset
    : def.surface.preset;

  return {
    def,
    palette: pal,
    surface: Object.assign({}, def.surface, {
      preset: surfacePreset,
      solidColor: pal.solidColor,
    }),
    pointCloud: Object.assign({}, def.pointCloud, {
      visibleMap,
    }),
    context: { showHta, showMetals, sidechains },
    hiddenPockets,
    clipPocket,
    camera: def.camera,
  };
}

function applyHeroView(v) {
  if (!v || !state.isBundled1fbl) return;
  v.setCamera(HERO_CAMERA, { animate: false });
}

function applyViewerTheme(v, dark, bgHex) {
  if (!v) return;
  v.backgroundColor = bgHex || (dark ? '#000000' : '#ffffff');
  v.colorsNeedUpdate = true;
  v.plddtColorsNeedUpdate = true;
  v.render('theme');
}

function ensureCartoonGpuStyle(v) {
  if (!v) return;
  if (v.style !== 'cartoon') v.setStyle('richardson');
  applyViewerTheme(v, isDarkTheme);
}

function resetObjectColors(v) {
  if (v && typeof v.clearObjectColors === 'function') v.clearObjectColors();
}

function themeColors() {
  return {
    steel: isDarkTheme ? '#a8b2cc' : '#bcc5d6',
    glass: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
    rim: isDarkTheme ? '#94a3b8' : '#7b8aa1',
    cap: isDarkTheme ? '#3b4a62' : '#d8e0ec',
    accentBlue: isDarkTheme ? '#60a5fa' : '#7a9ec7',
  };
}

function proteinBaseHex() {
  return themeColors().steel;
}

function applyPositionColorsFast(v, baseMode, posToColorMap, extraPositionsByColor, steelOverrideHex) {
  if (!v || typeof v.batch !== 'function') return;
  const wantSteel = !baseMode || baseMode === 'steel' || baseMode === 'chain';
  const posMap = {};
  if (wantSteel && state.baseFrame && state.baseFrame.position_types) {
    const baseHex = steelOverrideHex || proteinBaseHex();
    const types = state.baseFrame.position_types;
    for (let i = 0; i < types.length; i++) {
      if (types[i] === 'P') posMap[i] = baseHex;
    }
  }
  if (posToColorMap) {
    for (const [k, hex] of Object.entries(posToColorMap)) posMap[k] = hex;
  }
  if (extraPositionsByColor) {
    for (const { positions, color } of extraPositionsByColor) {
      for (const pi of positions) posMap[pi] = color;
    }
  }
  const byColor = new Map();
  for (const [k, hex] of Object.entries(posMap)) {
    let arr = byColor.get(hex);
    if (!arr) { arr = []; byColor.set(hex, arr); }
    arr.push(Number(k));
  }
  if (typeof v.clearObjectColors === 'function') v.clearObjectColors();
  v.batch(() => {
    v.setColor(wantSteel ? 'chain' : baseMode);
    for (const [hex, positions] of byColor.entries()) {
      if (positions.length) v.setColor(hex, { positions });
    }
  });
}

function sampleColorStops(stops, t) {
  const x = Math.max(0, Math.min(1, t));
  const idxF = x * (stops.length - 1);
  const i0 = Math.min(stops.length - 2, Math.floor(idxF));
  const f = idxF - i0;
  const c0 = stops[i0], c1 = stops[i0 + 1];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}

const REDS_STOPS = [[188, 197, 214], [224, 142, 92], [186, 52, 62]];

function buildResidueProbColorMap(usePocketColorsOnly) {
  const map = {};
  const pal = pocketPalette();
  const baseHex = proteinBaseHex();
  if (state.baseFrame && state.baseFrame.position_types) {
    for (let i = 0; i < state.baseFrame.position_types.length; i++) {
      if (state.baseFrame.position_types[i] === 'P') map[i] = baseHex;
    }
  }
  if (usePocketColorsOnly) {
    for (const p of state.predictions) {
      const resPos = state.pocketResiduePositions.get(p.id) || [];
      for (const pi of resPos) map[pi] = pal[p.id];
    }
    return map;
  }
  for (let i = 0; i < state.residueProbByPos.length; i++) {
    if (state.baseFrame.position_types[i] !== 'P') continue;
    const pr = state.residueProbByPos[i];
    if (pr > 0.01) map[i] = sampleColorStops(REDS_STOPS, Math.pow(Math.max(0, Math.min(1, pr)), 0.7));
  }
  return map;
}

function makeCloudSpec(opts) {
  const o = opts || {};
  const pal = pocketPalette();
  const catPocket = Object.assign({}, state.categories.pocket, {
    colors: Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] }))),
  });
  const categories = { pocket: catPocket };
  if (state.categories.pharmacophore) {
    categories.pharmacophore = state.categories.pharmacophore;
  }
  return Object.assign({
    positions: state.positions,
    normals: state.normals,
    channels: Object.assign({}, state.channels),
    categories,
    activeChannel: o.activeChannel || 'score',
    activeCategory: o.activeCategory || 'pocket',
    radius: 0.45,
    sizeScale: 1.0,
    shape: 'sphere',
    colorMode: 'category',
    colormap: 'reds',
    opacity: 0.95,
  }, o);
}

// Subset SAS points to only pocket points (pocket > 0, ~1,082 pts)
let pocketSubsetCache = null;
function getPocketSubsetData() {
  if (pocketSubsetCache && pocketSubsetCache.ver === state.channelVersion) return pocketSubsetCache.data;
  const idxs = [];
  for (let i = 0; i < state.nSas; i++) {
    if (state.pocketIds[i] > 0) idxs.push(i);
  }
  const m = idxs.length;
  const pos = new Float32Array(m * 3);
  const norm = new Float32Array(m * 3);
  const pIds = new Int32Array(m);
  const score = new Float32Array(m);
  for (let k = 0; k < m; k++) {
    const i = idxs[k];
    pos[k * 3] = state.positions[i * 3];
    pos[k * 3 + 1] = state.positions[i * 3 + 1];
    pos[k * 3 + 2] = state.positions[i * 3 + 2];
    norm[k * 3] = state.normals[i * 3];
    norm[k * 3 + 1] = state.normals[i * 3 + 1];
    norm[k * 3 + 2] = state.normals[i * 3 + 2];
    pIds[k] = state.pocketIds[i];
    score[k] = state.channels.score[i];
  }
  const data = { count: m, indices: idxs, positions: pos, normals: norm, pocketIds: pIds, score };
  pocketSubsetCache = { ver: state.channelVersion, data };
  return data;
}

