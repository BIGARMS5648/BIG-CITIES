// Read-only measurements of a generated map. Used by the tests, tools/mapdump.ts and later tasks.
import { Dir, Feature, MAX_LEVEL, PARCEL_COUNT, START_PARCEL, Water, parcelOf, tileIdx, tileX, tileZ } from '../types';
import * as T from '../types';
import { FLAT_STRIP, START_HI, START_LO, STEP_GAP, STRIP, corridorTile } from './corridor';
import type { GeneratedMap } from './generate';
import { distanceField } from './grid';
import * as G from './grid';
import type { MapPresetId } from './presets';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { DX, DZ, MAP_H, MAP_W, PARCEL } = T;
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
      if (m.water[i] !== Water.None) continue;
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
      if (m.water[t] !== Water.None) p.push(`water on the corridor strip at ${tileX(t)},${tileZ(t)}`);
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
    const isRiver = m.water[i] === Water.River;
    if (isRiver !== (m.flow[i] !== 0)) { p.push(`river/flow mismatch at ${tileX(i)},${tileZ(i)}`); continue; }
    if (!isRiver) continue;
    const x = tileX(i), z = tileZ(i), dir = m.flow[i] - 1;
    if (dir > 3) { p.push(`bad flow value at ${x},${z}`); continue; }
    const nx = x + DX[dir], nz = z + DZ[dir];
    if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) { p.push(`river flows off the map at ${x},${z}`); continue; }
    const down = tileIdx(nx, nz);
    if (m.water[down] === Water.None) p.push(`river at ${x},${z} flows onto land`);
    if (m.height[down] > m.height[i]) p.push(`river flows uphill at ${x},${z}`);
    for (let d = 0; d < 4; d++) {
      const bx = x + DX[d], bz = z + DZ[d];
      if (d === dir || bx < 0 || bz < 0 || bx >= MAP_W || bz >= MAP_H) continue;
      if (m.height[tileIdx(bx, bz)] < m.height[i]) p.push(`river bank lower than the river at ${x},${z}`);
    }
    if (nearCorridor[i] <= STRIP) p.push(`river within ${STRIP} tiles of the corridor at ${x},${z}`);
    const edge = Math.min(x, z, MAP_W - 1 - x, MAP_H - 1 - z);
    if (edge < 3 && m.water[down] !== Water.Sea) p.push(`river within 3 tiles of the map edge at ${x},${z}`);
  }
  // Every river must end in the sea or a lake (no cycles).
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== Water.River) continue;
    let t = i, steps = 0;
    while (m.water[t] === Water.River && steps <= N) {
      const dir = m.flow[t] - 1;
      if (dir < 0 || dir > 3) break;
      t = tileIdx(tileX(t) + DX[dir], tileZ(t) + DZ[dir]);
      steps++;
    }
    if (m.water[t] !== Water.Sea && m.water[t] !== Water.Lake) { p.push(`river from ${tileX(i)},${tileZ(i)} does not reach sea or lake`); break; }
  }
  return p;
}

export interface RiverStats { rivers: number; tiles: number; drops: number; longest: number }

/** Sources (river tiles nothing flows into), tiles, level drops (waterfalls) and longest source→mouth run. */
export function riverStats(m: GeneratedMap): RiverStats {
  const inflow = new Uint8Array(N);
  let tiles = 0, drops = 0;
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== Water.River) continue;
    tiles++;
    const dir = m.flow[i] - 1;
    const down = tileIdx(tileX(i) + DX[dir], tileZ(i) + DZ[dir]);
    inflow[down] = 1;
    if (m.height[down] < m.height[i]) drops++;
  }
  let rivers = 0, longest = 0;
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== Water.River || inflow[i]) continue;
    rivers++;
    let t = i, len = 0;
    while (m.water[t] === Water.River && len < N) {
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
  for (let i = 0; i < N; i++) if (m.water[i] !== Water.None) c[parcelOf(i)]++;
  return c.map((v) => v / (PARCEL * PARCEL));
}

/** Sizes of 4-connected land masses (river tiles count as land), largest first. */
export function landmassSizes(m: GeneratedMap): number[] {
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const sizes: number[] = [];
  for (let s = 0; s < N; s++) {
    if (seen[s] || m.water[s] === Water.Sea) continue;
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
        if (!seen[j] && m.water[j] !== Water.Sea) { seen[j] = 1; stack[top++] = j; }
      }
    }
    sizes.push(size);
  }
  return sizes.sort((a, b) => b - a);
}

export interface StartParcelStats { flat: number; sea: number; features: number }

export function startParcelStats(m: GeneratedMap): StartParcelStats {
  let sea = 0, features = 0;
  for (let i = 0; i < N; i++) {
    if (parcelOf(i) !== START_PARCEL) continue;
    if (m.water[i] === Water.Sea) sea++;
    if (m.feature[i] !== Feature.None) features++;
  }
  const area = PARCEL * PARCEL;
  return { flat: flatShareOfStartParcel(m), sea: sea / area, features: features / area };
}

/** Every hard rule from the generator's contract; empty when the map is valid. */
export function hardRuleViolations(m: GeneratedMap, preset: MapPresetId): string[] {
  const v: string[] = [];
  const step = maxNeighborStep(m);
  if (step > 1) v.push(`max neighbour step ${step}`);
  const slivers = sliverCount(m);
  if (slivers > 0) v.push(`${slivers} sliver tiles`);
  const sp = startParcelStats(m);
  if (sp.flat < 0.6) v.push(`start parcel flat share ${sp.flat.toFixed(3)}`);
  const seaAllowed = preset === 'bay' || preset === 'islands' ? 0.15 : 0;
  if (sp.sea > seaAllowed) v.push(`start parcel sea share ${sp.sea.toFixed(3)}`);
  if (sp.features > 0.06) v.push(`start parcel feature share ${sp.features.toFixed(3)}`);
  v.push(...entryProblems(m).slice(0, 5));
  v.push(...riverProblems(m).slice(0, 5));
  for (let i = 0; i < N; i++) {
    if (m.water[i] !== Water.None && m.feature[i] !== Feature.None) { v.push(`feature on water at ${tileX(i)},${tileZ(i)}`); break; }
  }
  for (let i = 0; i < N; i++) {
    if (m.water[i] === Water.Sea && m.height[i] !== 0) { v.push(`sea above level 0 at ${tileX(i)},${tileZ(i)}`); break; }
  }
  // Standing water never spills over a cliff: every neighbour of a sea/lake tile is at least its level.
  outer: for (let i = 0; i < N; i++) {
    if (m.water[i] !== Water.Lake && m.water[i] !== Water.Sea) continue;
    const x = tileX(i), z = tileZ(i);
    for (let k = 0; k < 8; k++) {
      const nx = x + DX8[k], nz = z + DZ8[k];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      if (m.height[tileIdx(nx, nz)] < m.height[i]) { v.push(`standing water above a lower neighbour at ${x},${z}`); break outer; }
    }
  }
  return v;
}
