// Read-only measurements of a generated map. Used by the tests, tools/mapdump.ts and later tasks.
import { Dir, Feature, MAX_LEVEL, PARCEL_COUNT, START_PARCEL, Water } from '../types';
import * as T from '../types';
import { FLAT_STRIP, START_HI, START_LO, STEP_GAP, STRIP, corridorTile } from './corridor';
import type { GeneratedMap } from './generate';
import { distanceField } from './grid';
import * as G from './grid';
import type { MapPresetId } from './presets';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { DX, DZ, MAP_H, MAP_W, PARCEL, parcelOf, tileIdx, tileX, tileZ } = T;
/** Water kinds as plain numbers (enum members can be slow getters under some loaders). */
const NONE = Water.None, SEA = Water.Sea, RIVER = Water.River, LAKE = Water.Lake;
const { DX8, DZ8 } = G;

const N = MAP_W * MAP_H;

/** 64-bit FNV-style hash of every layer and the entry, as 16 hex digits. */
export function hashGenerated(m: GeneratedMap): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  const mix = (v: number) => {
    a = Math.imul(a ^ (v & 0xff), 0x01000193);
    b = Math.imul(b ^ (v & 0xff), 0x85ebca6b) ^ (b >>> 13);
  };
  for (const layer of [m.height, m.water, m.flow, m.ground, m.resource, m.feature]) {
    for (let i = 0; i < layer.length; i++) mix(layer[i]);
  }
  for (const v of [m.entry.idx, m.entry.idx >>> 8, m.entry.idx >>> 16, m.entry.dir, m.entry.length]) mix(v);
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Largest level difference between any two 8-neighbours (water tiles included). */
export function maxNeighborStep(m: GeneratedMap): number {
  let worst = 0;
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const h = m.height[tileIdx(x, z)];
      // Half of the neighbourhood covers every pair once.
      for (let k = 0; k < 4; k++) {
        const nx = x + DX8[k], nz = z + DZ8[k];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const d = Math.abs(h - m.height[tileIdx(nx, nz)]);
        if (d > worst) worst = d;
      }
    }
  }
  return worst;
}

/** Tiles whose west+east or north+south neighbours are both higher or both lower (1-wide ridge/trench). */
export function sliverCount(m: GeneratedMap): number {
  return sliverTiles(m.height).length;
}

export function sliverTiles(height: Uint8Array): number[] {
  const out: number[] = [];
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = tileIdx(x, z), h = height[i];
      if (x > 0 && x < MAP_W - 1) {
        const w = height[i - 1], e = height[i + 1];
        if ((w > h && e > h) || (w < h && e < h)) { out.push(i); continue; }
      }
      if (z > 0 && z < MAP_H - 1) {
        const n = height[i - MAP_W], s = height[i + MAP_W];
        if ((n > h && s > h) || (n < h && s < h)) out.push(i);
      }
    }
  }
  return out;
}

const inStart = (x: number, z: number) => x >= START_LO && x < START_HI && z >= START_LO && z < START_HI;

/** Share of start-parcel tiles that are land with all 4 neighbours at the same level. */
export function flatShareOfStartParcel(m: GeneratedMap): number {
  let flat = 0;
  for (let z = START_LO; z < START_HI; z++) {
    for (let x = START_LO; x < START_HI; x++) {
      const i = tileIdx(x, z), h = m.height[i];
      if (m.water[i] !== NONE) continue;
      if (m.height[i - 1] === h && m.height[i + 1] === h && m.height[i - MAP_W] === h && m.height[i + MAP_W] === h) flat++;
    }
  }
  return flat / (PARCEL * PARCEL);
}

/** Everything wrong with the entry corridor; empty when it meets the generator's guarantees. */
export function entryProblems(m: GeneratedMap): string[] {
  const p: string[] = [];
  const { idx, dir, length } = m.entry;
  const x0 = tileX(idx), z0 = tileZ(idx);
  const onEdge = dir === Dir.S ? z0 === 0 : dir === Dir.N ? z0 === MAP_H - 1 : dir === Dir.E ? x0 === 0 : x0 === MAP_W - 1;
  if (!onEdge) p.push(`entry tile ${x0},${z0} is not on the edge opposite dir ${dir}`);
  if (!(length > 0)) return [...p, 'entry length must be positive'];
  const last = corridorTile(m.entry, length - 1, 0);
  if (last < 0) return [...p, 'corridor leaves the map'];
  const lx = tileX(last), lz = tileZ(last);
  const along = DX[dir] !== 0 ? lx : lz;
  const wantAlong = DX[dir] + DZ[dir] > 0 ? START_LO + 1 : START_HI - 2;
  if (!inStart(lx, lz) || along !== wantAlong) p.push(`corridor ends at ${lx},${lz}, not exactly 2 tiles inside the start parcel`);
  const across = (DX[dir] !== 0 ? z0 : x0) - START_LO;
  if (across < 12 || across > 36) p.push(`corridor meets the start parcel side at tile ${across} (must be 12..36)`);
  const lv: number[] = [];
  for (let i = 0; i < length; i++) {
    const c = corridorTile(m.entry, i, 0);
    lv.push(m.height[c]);
    for (let off = -STRIP; off <= STRIP; off++) {
      const t = corridorTile(m.entry, i, off);
      if (t < 0) { p.push(`corridor strip leaves the map at ${i},${off}`); continue; }
      if (m.water[t] !== NONE) p.push(`water on the corridor strip at ${tileX(t)},${tileZ(t)}`);
      if (m.feature[t] !== Feature.None) p.push(`feature on the corridor strip at ${tileX(t)},${tileZ(t)}`);
      if (Math.abs(off) <= FLAT_STRIP && m.height[t] !== lv[i]) p.push(`corridor not level across its width at ${i}`);
    }
  }
  let lastStep = -Infinity;
  for (let i = 1; i < length; i++) {
    if (lv[i] === lv[i - 1]) continue;
    if (Math.abs(lv[i] - lv[i - 1]) > 1) p.push(`corridor jumps ${lv[i - 1]}→${lv[i]} at ${i}`);
    if (i < STEP_GAP || length - i < STEP_GAP) p.push(`corridor level change at ${i} is within ${STEP_GAP} of an end`);
    if (i - lastStep < STEP_GAP) p.push(`corridor level changes at ${lastStep} and ${i} are closer than ${STEP_GAP}`);
    lastStep = i;
  }
  return p;
}

export function entryReachesStartParcel(m: GeneratedMap): boolean {
  return entryProblems(m).length === 0;
}

/** Everything wrong with the rivers; empty when every river rule holds. */
export function riverProblems(m: GeneratedMap): string[] {
  const p: string[] = [];
  const corridor = new Uint8Array(N);
  for (let i = 0; i < m.entry.length; i++) {
    const c = corridorTile(m.entry, i, 0);
    if (c >= 0) corridor[c] = 1;
  }
  const nearCorridor = distanceField((i) => corridor[i] === 1).dist;
  for (let i = 0; i < N; i++) {
    const isRiver = m.water[i] === RIVER;
    if (isRiver !== (m.flow[i] !== 0)) { p.push(`river/flow mismatch at ${tileX(i)},${tileZ(i)}`); continue; }
    if (!isRiver) continue;
    const x = tileX(i), z = tileZ(i), dir = m.flow[i] - 1;
    if (dir > 3) { p.push(`bad flow value at ${x},${z}`); continue; }
    const nx = x + DX[dir], nz = z + DZ[dir];
    if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) { p.push(`river flows off the map at ${x},${z}`); continue; }
    const down = tileIdx(nx, nz);
    if (m.water[down] === NONE) p.push(`river at ${x},${z} flows onto land`);
    if (m.height[down] > m.height[i]) p.push(`river flows uphill at ${x},${z}`);
    for (let d = 0; d < 4; d++) {
      const bx = x + DX[d], bz = z + DZ[d];
      if (d === dir || bx < 0 || bz < 0 || bx >= MAP_W || bz >= MAP_H) continue;
      const b = tileIdx(bx, bz);
      if (m.height[b] >= m.height[i]) continue;
      // A lower river tile beside a river tile means a section that is not level (or a ragged waterfall).
      p.push(m.water[b] === RIVER ? `river section not level at ${x},${z}` : `river bank lower than the river at ${x},${z}`);
    }
    if (nearCorridor[i] <= STRIP) p.push(`river within ${STRIP} tiles of the corridor at ${x},${z}`);
    const edge = Math.min(x, z, MAP_W - 1 - x, MAP_H - 1 - z);
    if (edge < 3 && m.water[down] !== SEA) p.push(`river within 3 tiles of the map edge at ${x},${z}`);
  }
  // Waterfalls along one flow path are at least WATERFALL_GAP tiles apart.
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== RIVER) continue;
    const d0 = downstreamOf(m, i);
    if (d0 < 0 || m.height[d0] >= m.height[i]) continue;
    let t = d0;
    for (let k = 1; k < WATERFALL_GAP && t >= 0 && m.water[t] === RIVER; k++) {
      const u = downstreamOf(m, t);
      if (u >= 0 && m.height[u] < m.height[t]) { p.push(`waterfalls closer than ${WATERFALL_GAP} tiles at ${tileX(i)},${tileZ(i)}`); break; }
      t = u;
    }
  }
  // Rivers stay out of the start parcel's centre (left free to build on).
  for (let z = START_LO + START_CORE; z < START_HI - START_CORE; z++) {
    for (let x = START_LO + START_CORE; x < START_HI - START_CORE; x++) {
      if (m.water[tileIdx(x, z)] === RIVER) { p.push(`river in the start parcel's centre at ${x},${z}`); z = START_HI; break; }
    }
  }
  // Every river must end in the sea or a lake (no cycles).
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== RIVER) continue;
    let t = i, steps = 0;
    while (m.water[t] === RIVER && steps <= N) {
      const dir = m.flow[t] - 1;
      if (dir < 0 || dir > 3) break;
      t = tileIdx(tileX(t) + DX[dir], tileZ(t) + DZ[dir]);
      steps++;
    }
    if (m.water[t] !== SEA && m.water[t] !== LAKE) { p.push(`river from ${tileX(i)},${tileZ(i)} does not reach sea or lake`); break; }
  }
  return p;
}

/** Minimum distance along the flow between two waterfalls. */
export const WATERFALL_GAP = 6;
/** Rivers keep out of the start parcel's central (PARCEL - 2 * START_CORE)² tiles. */
const START_CORE = 12;

/** The river tile's downstream neighbour, or -1 when the flow is invalid or leaves the map. */
function downstreamOf(m: GeneratedMap, i: number): number {
  const dir = m.flow[i] - 1;
  if (dir < 0 || dir > 3) return -1;
  const x = tileX(i) + DX[dir], z = tileZ(i) + DZ[dir];
  return x < 0 || z < 0 || x >= MAP_W || z >= MAP_H ? -1 : tileIdx(x, z);
}

export interface RiverCourse {
  /** Tiles along the course's flow path, source first; ends where it meets water or an earlier course. */
  tiles: number[];
  /** Width at each course tile: the shorter of the river's x and z runs through the tile. */
  widths: number[];
}

export interface RiverShapeStats {
  courses: RiverCourse[];
  /** Longest run of equal flow directions along any course (an axis-aligned straight stretch). */
  longestStraightRun: number;
  /** Share of course steps whose direction differs from the step three tiles earlier. */
  turnShare: number;
  /** Course tiles per width (index = width, capped at 8). */
  widthHistogram: number[];
}

/** Shorter of the river's x and z runs through tile i (a cross-section width). */
function riverWidthAt(m: GeneratedMap, i: number): number {
  const x = tileX(i), z = tileZ(i);
  const run = (dx: number, dz: number) => {
    let n = 1;
    for (const s of [-1, 1]) {
      for (let k = 1; ; k++) {
        const nx = x + s * k * dx, nz = z + s * k * dz;
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H || m.water[tileIdx(nx, nz)] !== RIVER) break;
        n++;
      }
    }
    return n;
  };
  return Math.min(run(1, 0), run(0, 1));
}

/**
 * The rivers' centre courses, read from the flow: from the head with the longest flow path, then
 * from every other head whose path is still new for at least 20 tiles. A traced course claims its
 * whole cross-section, so the parallel flow paths of a wide river are not counted again.
 */
export function riverShapeStats(m: GeneratedMap): RiverShapeStats {
  const len = new Int32Array(N);
  const inflow = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== RIVER) continue;
    const d = downstreamOf(m, i);
    if (d >= 0) inflow[d] = 1;
  }
  const pathLen = (s: number): number => {
    const stack: number[] = [];
    let t = s;
    while (t >= 0 && m.water[t] === RIVER && len[t] === 0 && stack.length <= N) { stack.push(t); t = downstreamOf(m, t); }
    let l = t >= 0 && m.water[t] === RIVER ? len[t] : 0;
    while (stack.length > 0) len[stack.pop()!] = ++l;
    return len[s];
  };
  const heads: number[] = [];
  for (let i = 0; i < N; i++) if (m.water[i] === RIVER && !inflow[i]) { pathLen(i); heads.push(i); }
  heads.sort((a, b) => len[b] - len[a] || a - b);
  const claimed = new Uint8Array(N);
  const claim = (i: number) => {
    claimed[i] = 1;
    const x = tileX(i), z = tileZ(i);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let k = 1; k <= 3; k++) {
        const nx = x + k * dx, nz = z + k * dz;
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H || m.water[tileIdx(nx, nz)] !== RIVER) break;
        claimed[tileIdx(nx, nz)] = 1;
      }
    }
  };
  const courses: RiverCourse[] = [];
  for (const h of heads) {
    if (claimed[h]) continue;
    const tiles: number[] = [];
    for (let t = h; t >= 0 && m.water[t] === RIVER && !claimed[t] && tiles.length <= N; t = downstreamOf(m, t)) tiles.push(t);
    if (tiles.length < 20) continue;
    for (const t of tiles) claim(t);
    courses.push({ tiles, widths: tiles.map((t) => riverWidthAt(m, t)) });
  }
  let longestStraightRun = 0, turns = 0, steps = 0;
  const widthHistogram = new Array<number>(9).fill(0);
  for (const c of courses) {
    const dirs = c.tiles.map((t) => m.flow[t]);
    let run = 0;
    for (let k = 0; k < dirs.length; k++) {
      run = k > 0 && dirs[k] === dirs[k - 1] ? run + 1 : 1;
      longestStraightRun = Math.max(longestStraightRun, run);
      if (k >= 3) { steps++; if (dirs[k] !== dirs[k - 3]) turns++; }
    }
    for (const w of c.widths) widthHistogram[Math.min(8, w)]++;
  }
  return { courses, longestStraightRun, turnShare: steps > 0 ? turns / steps : 0, widthHistogram };
}

export interface StartWaterAccess {
  /** Buildable start-parcel land tiles 4-adjacent to water (the tile and its land 4-neighbours share a level). */
  shoreTiles: number;
  /** Share of the start parcel under water. */
  waterShare: number;
  /** Share of the start parcel that is land reachable from the corridor's arrival tile without crossing water. */
  connectedLandShare: number;
}

export function startWaterAccess(m: GeneratedMap): StartWaterAccess {
  let shoreTiles = 0, water = 0;
  for (let z = START_LO; z < START_HI; z++) {
    for (let x = START_LO; x < START_HI; x++) {
      const i = tileIdx(x, z), h = m.height[i];
      if (m.water[i] !== NONE) { water++; continue; }
      let wet = false, level = true;
      for (let d = 0; d < 4; d++) {
        const j = tileIdx(x + DX[d], z + DZ[d]);
        if (m.water[j] !== NONE) wet = true;
        else if (m.height[j] !== h) level = false;
      }
      if (wet && level) shoreTiles++;
    }
  }
  const seen = new Uint8Array(N);
  const arrival = corridorTile(m.entry, m.entry.length - 1, 0);
  const stack = [arrival];
  let connected = 0;
  if (arrival >= 0 && m.water[arrival] === NONE) seen[arrival] = 1; else stack.length = 0;
  while (stack.length > 0) {
    const i = stack.pop()!, x = tileX(i), z = tileZ(i);
    connected++;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], nz = z + DZ[d];
      if (!inStart(nx, nz)) continue;
      const j = tileIdx(nx, nz);
      if (!seen[j] && m.water[j] === NONE) { seen[j] = 1; stack.push(j); }
    }
  }
  const area = PARCEL * PARCEL;
  return { shoreTiles, waterShare: water / area, connectedLandShare: connected / area };
}

/** Start-parcel water access limits (see `startWaterAccess`). */
export const START_SHORE_MIN = 16, START_WATER_MAX = 0.12, START_CONNECTED_MIN = 0.55;

/**
 * Longest straight terrace edge (a run of equal level changes along one axis), ignoring the
 * corridor and its surroundings, whose straight sides are by design.
 */
export function longestStraightEdge(m: GeneratedMap): number {
  const nearCorridor = new Uint8Array(N);
  for (let k = 0; k < m.entry.length; k++) {
    for (let off = -(STRIP + 4); off <= STRIP + 4; off++) {
      const t = corridorTile(m.entry, k, off);
      if (t >= 0) nearCorridor[t] = 1;
    }
  }
  let best = 0;
  // Edges between (x, z) and (x, z + 1), scanned along x; then between (x, z) and (x + 1, z) along z.
  for (const horizontal of [true, false]) {
    for (let a = 0; a < (horizontal ? MAP_H - 1 : MAP_W - 1); a++) {
      let run = 0, prev = 0;
      for (let b = 0; b < (horizontal ? MAP_W : MAP_H); b++) {
        const i = horizontal ? tileIdx(b, a) : tileIdx(a, b);
        const j = horizontal ? i + MAP_W : i + 1;
        const key = nearCorridor[i] || nearCorridor[j] ? 0 : (m.height[i] - m.height[j]);
        run = key !== 0 && key === prev ? run + 1 : key !== 0 ? 1 : 0;
        prev = key;
        if (run > best) best = run;
      }
    }
  }
  return best;
}

export interface RiverStats { rivers: number; tiles: number; drops: number; longest: number }

/** Sources (river tiles nothing flows into), tiles, level drops (waterfalls) and longest source→mouth run. */
export function riverStats(m: GeneratedMap): RiverStats {
  const inflow = new Uint8Array(N);
  let tiles = 0, drops = 0;
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== RIVER) continue;
    tiles++;
    const dir = m.flow[i] - 1;
    const down = tileIdx(tileX(i) + DX[dir], tileZ(i) + DZ[dir]);
    inflow[down] = 1;
    if (m.height[down] < m.height[i]) drops++;
  }
  let rivers = 0, longest = 0;
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== RIVER || inflow[i]) continue;
    rivers++;
    let t = i, len = 0;
    while (m.water[t] === RIVER && len < N) {
      const dir = m.flow[t] - 1;
      t = tileIdx(tileX(t) + DX[dir], tileZ(t) + DZ[dir]);
      len++;
    }
    if (len > longest) longest = len;
  }
  return { rivers, tiles, drops, longest };
}

export function levelHistogram(m: GeneratedMap): number[] {
  const h = new Array<number>(MAX_LEVEL + 1).fill(0);
  for (let i = 0; i < N; i++) h[m.height[i]]++;
  return h;
}

export function waterShare(m: GeneratedMap, kind: Water): number {
  let n = 0;
  for (let i = 0; i < N; i++) if (m.water[i] === kind) n++;
  return n / N;
}

/** Tile count per Resource value (index = Resource). */
export function resourceCounts(m: GeneratedMap): number[] {
  const c = [0, 0, 0, 0, 0];
  for (let i = 0; i < N; i++) c[m.resource[i]]++;
  return c;
}

/** Share of water tiles (any kind) per parcel, indexed pz * 5 + px. */
export function parcelWaterShares(m: GeneratedMap): number[] {
  const c = new Array<number>(PARCEL_COUNT).fill(0);
  for (let i = 0; i < N; i++) if (m.water[i] !== NONE) c[parcelOf(i)]++;
  return c.map((v) => v / (PARCEL * PARCEL));
}

/** Sizes of 4-connected land masses (river tiles count as land), largest first. */
export function landmassSizes(m: GeneratedMap): number[] {
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const sizes: number[] = [];
  for (let s = 0; s < N; s++) {
    if (seen[s] || m.water[s] === SEA) continue;
    let top = 0, size = 0;
    stack[top++] = s;
    seen[s] = 1;
    while (top > 0) {
      const i = stack[--top], x = tileX(i), z = tileZ(i);
      size++;
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const j = tileIdx(nx, nz);
        if (!seen[j] && m.water[j] !== SEA) { seen[j] = 1; stack[top++] = j; }
      }
    }
    sizes.push(size);
  }
  return sizes.sort((a, b) => b - a);
}

export interface OuterIsland { size: number; gap: number; maxLevel: number }

/** Land masses of at least `min` tiles other than the largest: size, Chebyshev gap to the largest, top level. */
export function outerIslands(m: GeneratedMap, min = 60): OuterIsland[] {
  const label = new Int32Array(N).fill(-1);
  const stack = new Int32Array(N);
  const sizes: number[] = [], tops: number[] = [];
  for (let s = 0; s < N; s++) {
    if (label[s] >= 0 || m.water[s] === SEA) continue;
    const id = sizes.length;
    let top = 0, size = 0, high = 0;
    stack[top++] = s;
    label[s] = id;
    while (top > 0) {
      const i = stack[--top], x = tileX(i), z = tileZ(i);
      size++;
      high = Math.max(high, m.height[i]);
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const j = tileIdx(nx, nz);
        if (label[j] < 0 && m.water[j] !== SEA) { label[j] = id; stack[top++] = j; }
      }
    }
    sizes.push(size); tops.push(high);
  }
  if (sizes.length === 0) return [];
  const main = sizes.indexOf(Math.max(...sizes));
  const dist = distanceField((i) => label[i] === main).dist;
  const gap = new Array<number>(sizes.length).fill(255);
  for (let i = 0; i < N; i++) if (label[i] >= 0 && label[i] !== main) gap[label[i]] = Math.min(gap[label[i]], dist[i] - 1);
  const out: OuterIsland[] = [];
  sizes.forEach((size, id) => { if (id !== main && size >= min) out.push({ size, gap: gap[id], maxLevel: tops[id] }); });
  return out.sort((a, b) => b.size - a.size);
}

export interface StartParcelStats { flat: number; sea: number; features: number }

export function startParcelStats(m: GeneratedMap): StartParcelStats {
  let sea = 0, features = 0;
  for (let i = 0; i < N; i++) {
    if (parcelOf(i) !== START_PARCEL) continue;
    if (m.water[i] === SEA) sea++;
    if (m.feature[i] !== Feature.None) features++;
  }
  const area = PARCEL * PARCEL;
  return { flat: flatShareOfStartParcel(m), sea: sea / area, features: features / area };
}

/** Terrain and water rules (steps, slivers, rivers, standing water); empty when they all hold. */
export function terrainWaterProblems(m: GeneratedMap): string[] {
  const v: string[] = [];
  const step = maxNeighborStep(m);
  if (step > 1) v.push(`max neighbour step ${step}`);
  const slivers = sliverCount(m);
  if (slivers > 0) v.push(`${slivers} sliver tiles`);
  v.push(...riverProblems(m).slice(0, 5));
  for (let i = 0; i < N; i++) {
    if (m.water[i] === SEA && m.height[i] !== 0) { v.push(`sea above level 0 at ${tileX(i)},${tileZ(i)}`); break; }
  }
  // Standing water never spills over a cliff: every neighbour of a sea/lake tile is at least its level.
  outer: for (let i = 0; i < N; i++) {
    if (m.water[i] !== LAKE && m.water[i] !== SEA) continue;
    const x = tileX(i), z = tileZ(i);
    for (let k = 0; k < 8; k++) {
      const nx = x + DX8[k], nz = z + DZ8[k];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      if (m.height[tileIdx(nx, nz)] < m.height[i]) { v.push(`standing water above a lower neighbour at ${x},${z}`); break outer; }
    }
  }
  return v;
}

/** Start parcel rules: flat share, water access (shore tiles only when `shore`), sea, features. */
export function startProblems(m: GeneratedMap, preset: MapPresetId, shore = true): string[] {
  const v: string[] = [];
  const sp = startParcelStats(m);
  if (sp.flat < 0.6) v.push(`start parcel flat share ${sp.flat.toFixed(3)}`);
  const seaAllowed = preset === 'bay' || preset === 'islands' ? 0.15 : 0;
  if (sp.sea > seaAllowed) v.push(`start parcel sea share ${sp.sea.toFixed(3)}`);
  if (sp.features > 0.06) v.push(`start parcel feature share ${sp.features.toFixed(3)}`);
  const access = startWaterAccess(m);
  if (shore && access.shoreTiles < START_SHORE_MIN) v.push(`start parcel has ${access.shoreTiles} buildable shore tiles`);
  if (access.waterShare > START_WATER_MAX) v.push(`start parcel water share ${access.waterShare.toFixed(3)}`);
  if (access.connectedLandShare < START_CONNECTED_MIN) v.push(`start parcel connected land share ${access.connectedLandShare.toFixed(3)}`);
  return v;
}

/** Every hard rule from the generator's contract; empty when the map is valid. */
/** A parcel counts as drowned when more than this share of it is water. */
export const DROWNED_SHARE = 0.85;

/** How many parcels besides the start parcel may be drowned: some on bay and islands, none elsewhere. */
export function maxDrownedParcels(preset: MapPresetId): number {
  return preset === 'bay' || preset === 'islands' ? 6 : 0;
}

/** Parcels other than the start parcel that are more than `DROWNED_SHARE` water. */
export function drownedParcels(m: GeneratedMap): number {
  return parcelWaterShares(m).filter((s, i) => i !== START_PARCEL && s > DROWNED_SHARE).length;
}

export function hardRuleViolations(m: GeneratedMap, preset: MapPresetId): string[] {
  const v = [...startProblems(m, preset), ...entryProblems(m).slice(0, 5), ...terrainWaterProblems(m)];
  const drowned = drownedParcels(m);
  if (drowned > maxDrownedParcels(preset)) v.push(`${drowned} drowned parcels (max ${maxDrownedParcels(preset)})`);
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== NONE && m.feature[i] !== Feature.None) { v.push(`feature on water at ${tileX(i)},${tileZ(i)}`); break; }
  }
  return v;
}
