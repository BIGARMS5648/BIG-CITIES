// Rivers. Each river is routed as a coarse centreline over 4x4-tile cells (low ground, noise in
// the cost, climbing penalised), bent with low-frequency meanders, smoothed, rasterised with a
// width that grows downstream, and carved into the terrain: the river and a strip of valley
// floor beside it are lowered to a bed level that never rises downstream and drops one level at
// a time in clean lines across the full width. The step and no-sliver rules are then restored
// by lowering (locked tiles stay put) and the result is checked; a river that breaks a rule is
// undone and tried again from another source or with other meanders.
import { Water } from '../types';
import * as T from '../types';
import type { Rng } from '../rng';
import { distanceField } from './grid';
import * as G from './grid';
import { fbm, smoothstep } from './noise';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { DX, DZ, MAP_H, MAP_W } = T;
const { DX8, DZ8 } = G;
/** Water kinds as plain numbers (enum members can be slow getters under some loaders). */
const NONE = Water.None, SEA = Water.Sea, RIVER = Water.River, LAKE = Water.Lake;

const N = MAP_W * MAP_H;
/** Coarse routing cell size in tiles, and the coarse grid's side. */
const CS = 4, CG = MAP_W / CS, CN = CG * CG;
const CDX = [1, 1, 0, -1, -1, -1, 0, 1], CDZ = [0, 1, 1, 1, 0, -1, -1, -1];
/** Waterfalls are at least this many centreline tiles apart (the rule asks for 6 along the flow). */
const DROP_GAP = 10;
/** Tiles each side of a waterfall whose level is set by the straight drop line. */
const DROP_WINDOW = 4;
/** Extra valley floor (tiles) on each side of the water: level banks. */
const BANK = 2;
/** Longest axis-aligned straight run of the centreline (the rule allows 10). */
const MAX_RUN = 7;

class MinHeap {
  private keys = new Float64Array(256);
  private vals = new Int32Array(256);
  size = 0;
  lastKey = 0;
  push(k: number, v: number): void {
    if (this.size === this.keys.length) {
      const k2 = new Float64Array(this.size * 2), v2 = new Int32Array(this.size * 2);
      k2.set(this.keys); v2.set(this.vals);
      this.keys = k2; this.vals = v2;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] < k || (this.keys[p] === k && this.vals[p] <= v)) break;
      this.keys[i] = this.keys[p]; this.vals[i] = this.vals[p];
      i = p;
    }
    this.keys[i] = k; this.vals[i] = v;
  }
  /** Pops the smallest entry; its key is left in `lastKey`. */
  pop(): number {
    const top = this.vals[0];
    this.lastKey = this.keys[0];
    const k = this.keys[--this.size], v = this.vals[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && (this.keys[c + 1] < this.keys[c] || (this.keys[c + 1] === this.keys[c] && this.vals[c + 1] < this.vals[c]))) c++;
      if (this.keys[c] > k || (this.keys[c] === k && this.vals[c] >= v)) break;
      this.keys[i] = this.keys[c]; this.vals[i] = this.vals[c];
      i = c;
    }
    this.keys[i] = k; this.vals[i] = v;
    return top;
  }
}

export interface RiverSpec {
  /** Pass through one of these tiles (tried cheapest first), e.g. points in the start parcel's side bands. */
  via?: { x: number; z: number }[];
  /** Prefer a source near this tile. */
  hint?: { x: number; z: number };
  /** Only standing water accepted as the mouth (e.g. the sea at the valley's end); default any. */
  mouth?: (x: number, z: number) => boolean;
  minLength: number;
  maxLength: number;
  minSourceLevel: number;
  /** Shares of the length, counted from the mouth, at width 3 and then width 2 (the rest is 1). */
  wide3: number;
  wide2: number;
  /** Widen the last tiles before a sea or lake mouth by one. */
  flare: boolean;
  /**
   * Required: start-water rules are checked when it is laid, and if it cannot be laid its index
   * is listed in `layRivers`' `missed`; `generate` then re-rolls the map.
   */
  required?: boolean;
}

export interface RiverInput {
  height: Uint8Array; water: Uint8Array; flow: Uint8Array;
  /** Pinned levels (corridor); -1 elsewhere. Never changed. */
  lock: Int16Array;
  /** Tiles river water may never occupy (corridor buffer, start parcel core, map edge band). */
  forbidden: Uint8Array;
  /** Rule check of the whole map after a river is laid; a non-empty result undoes the river. */
  check: (required: boolean) => string[];
}

interface Sample { x: number; z: number; dx: number; dz: number; w: number }

/** Lays the rivers in order (later ones may join earlier ones). Returns how many were laid. */
export interface LayResult {
  /** Rivers laid. */
  laid: number;
  /** Indices of `required` specs that could not be laid. */
  missed: number[];
}

export function layRivers(inp: RiverInput, specs: RiverSpec[], rng: Rng): LayResult {
  let laid = 0;
  const missed: number[] = [];
  // How far each river tile sits from its centreline (flow prefers central tiles).
  const courses: Courses = { off: new Float32Array(N).fill(2), along: new Float32Array(N), id: new Int16Array(N).fill(-1), next: new Int32Array(N).fill(-1) };
  specs.forEach((spec, n) => {
    if (layOne(inp, spec, rng.fork(`river:${n}`), courses, laid)) laid++;
    else if (spec.required) missed.push(n);
  });
  return { laid, missed };
}

/** Per river tile: distance from its centreline, position along it (downstream grows), river id. */
interface Courses { off: Float32Array; along: Float32Array; id: Int16Array; next: Int32Array }
/** `next`: the following tile of the centre walk (-1 off the walk). */
interface CourseTile { off: number; along: number; next: number }

function layOne(inp: RiverInput, spec: RiverSpec, rng: Rng, courses: Courses, id: number): boolean {
  const { height, water, forbidden } = inp;
  const clear = distanceField((i) => forbidden[i] === 1).dist;
  // Coarse cells: lowest land level, standing water, room for a river.
  const cellH = new Int16Array(CN), wetLevel = new Int16Array(CN).fill(99), target = new Uint8Array(CN), blocked = new Uint8Array(CN), hug = new Float32Array(CN);
  for (let c = 0; c < CN; c++) {
    const cx = c % CG, cz = (c / CG) | 0;
    let lo = 99, wet = 0, other = 0, hi = 0;
    for (let z = cz * CS; z < cz * CS + CS; z++) {
      for (let x = cx * CS; x < cx * CS + CS; x++) {
        const i = z * MAP_W + x;
        if (water[i] === SEA || water[i] === LAKE) {
          if (!spec.mouth || spec.mouth(x, z)) { wet++; wetLevel[c] = Math.min(wetLevel[c], height[i]); } else other++;
          continue;
        }
        if (water[i] === RIVER) { wet++; wetLevel[c] = Math.min(wetLevel[c], height[i]); continue; }
        lo = Math.min(lo, height[i]); hi = Math.max(hi, height[i]);
      }
    }
    cellH[c] = lo === 99 ? 0 : lo;
    hug[c] = hi - (lo === 99 ? 0 : lo);
    if (wet >= 3) target[c] = 1;
    const ctr = (cz * CS + 2) * MAP_W + cx * CS + 2;
    if (!target[c] && (other > 0 || clear[ctr] < 5)) blocked[c] = 1;
  }
  const noiseSeed = rng.int(2 ** 31);
  const cellNoise = new Float32Array(CN);
  for (let c = 0; c < CN; c++) cellNoise[c] = fbm(c % CG, (c / CG) | 0, noiseSeed, 1 / 5, 2);

  // Upstream search from a set of cells: cost and length (tiles) of the best downstream route.
  const search = (seeds: number[], extraBlock?: Uint8Array) => {
    const cost = new Float64Array(CN).fill(Infinity), len = new Float32Array(CN), down = new Int16Array(CN).fill(-1);
    // The mouth's level: a river never runs over ground below the water it ends in.
    const floor = new Int16Array(CN);
    const heap = new MinHeap();
    for (const s of seeds) { cost[s] = 0; floor[s] = target[s] ? wetLevel[s] : 0; heap.push(0, s); }
    while (heap.size > 0) {
      const a = heap.pop();
      if (heap.lastKey > cost[a]) continue;
      const ax = a % CG, az = (a / CG) | 0;
      for (let d = 0; d < 8; d++) {
        const bx = ax + CDX[d], bz = az + CDZ[d];
        if (bx < 0 || bz < 0 || bx >= CG || bz >= CG) continue;
        const b = bz * CG + bx;
        if (blocked[b] || target[b] || extraBlock?.[b] || cellH[b] < floor[a]) continue;
        const step = d & 1 ? Math.SQRT2 : 1;
        // Water flows b → a: climbing (a above b) needs carving; ragged ground (hug) means a terrace edge.
        const c = cost[a] + step * (1 + 2.2 * cellNoise[b] + 0.5 * hug[b]) + 9 * Math.max(0, cellH[a] - cellH[b]);
        if (c < cost[b]) { cost[b] = c; len[b] = len[a] + step * CS; down[b] = a; floor[b] = floor[a]; heap.push(c, b); }
      }
    }
    return { cost, len, down };
  };
  const trace = (from: number, down: Int16Array): number[] => {
    const path = [from];
    for (let t = down[from]; t >= 0; t = down[t]) path.push(t);
    return path;
  };
  const cellOf = (x: number, z: number) => ((z / CS) | 0) * CG + ((x / CS) | 0);

  const targets: number[] = [];
  for (let c = 0; c < CN; c++) if (target[c]) targets.push(c);
  if (targets.length === 0) return false;
  const toWater = search(targets);

  // Candidate routes: [upper path (source → via or water), lower path (via → water) or []].
  const routes: number[][][] = [];
  const pickSources = (res: { cost: Float64Array; len: Float32Array; down: Int16Array }, minLen: number, maxLen: number, count: number): number[] => {
    const cands: number[] = [];
    for (let c = 0; c < CN; c++) {
      const cx = c % CG, cz = (c / CG) | 0;
      if (!Number.isFinite(res.cost[c]) || blocked[c] || target[c]) continue;
      if (Math.min(cx, cz, CG - 1 - cx, CG - 1 - cz) < 4) continue;
      if (cellH[c] < spec.minSourceLevel || res.len[c] < minLen || res.len[c] > maxLen) continue;
      cands.push(c);
    }
    const score = (c: number) => {
      let s = 18 * cellH[c] + res.len[c] + 25 * cellNoise[c];
      if (spec.hint) s -= 1.5 * Math.hypot((c % CG) * CS + 2 - spec.hint.x, ((c / CG) | 0) * CS + 2 - spec.hint.z);
      return s;
    };
    cands.sort((a, b) => score(b) - score(a) || a - b);
    const out: number[] = [];
    for (const c of cands) {
      if (out.some((o) => Math.max(Math.abs((o % CG) - (c % CG)), Math.abs(((o / CG) | 0) - ((c / CG) | 0))) < 6)) continue;
      out.push(c);
      if (out.length >= count) break;
    }
    return out;
  };
  if (spec.via) {
    const vias = spec.via.map((v) => cellOf(v.x, v.z)).filter((c) => Number.isFinite(toWater.cost[c]) && !blocked[c]);
    vias.sort((a, b) => toWater.cost[a] - toWater.cost[b] || a - b);
    for (const v of vias.slice(0, 5)) {
      const lower = trace(v, toWater.down);
      const block = new Uint8Array(CN);
      for (const c of lower) block[c] = 1;
      // Keep the upper course from doubling back along the lower one.
      for (const c of lower.slice(3)) for (let d = 0; d < 8; d++) {
        const nx = (c % CG) + CDX[d], nz = ((c / CG) | 0) + CDZ[d];
        if (nx >= 0 && nz >= 0 && nx < CG && nz < CG) block[nz * CG + nx] = 1;
      }
      block[v] = 0;
      const lowerLen = toWater.len[v];
      const up = search([v], block);
      for (const s of pickSources(up, Math.max(30, spec.minLength - lowerLen), spec.maxLength - lowerLen, 3)) {
        const upper = trace(s, up.down);
        // No hairpin at the via: the course may turn there by at most a right angle.
        const a = upper[Math.max(0, upper.length - 3)], b = lower[Math.min(lower.length - 1, 2)];
        const ux = (v % CG) - (a % CG), uz = ((v / CG) | 0) - ((a / CG) | 0);
        const lx = (b % CG) - (v % CG), lz = ((b / CG) | 0) - ((v / CG) | 0);
        if (ux * lx + uz * lz < 0) continue;
        routes.push([upper, lower.slice(1)]);
      }
    }
  } else {
    for (const s of pickSources(toWater, spec.minLength, spec.maxLength, 5)) routes.push([trace(s, toWater.down), []]);
  }

  const snapshot = { height: height.slice(), water: water.slice(), flow: inp.flow.slice() };
  for (const [upper, lower] of routes) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const cells = [...upper, ...lower];
      const samples = centreline(cells, lower.length > 0 ? upper.length - 1 : -1, spec, rng.int(2 ** 31), clear, attempt);
      const nearD = samples ? carveRiver(inp, samples, spec, courses, id, snapshot.height) : null;
      if (nearD && inp.check(spec.required === true).length === 0) {
        for (const [t, c] of nearD) {
          if (water[t] !== RIVER || courses.id[t] >= 0) continue;
          courses.off[t] = c.off; courses.along[t] = c.along; courses.id[t] = id; courses.next[t] = c.next;
        }
        return true;
      }
      height.set(snapshot.height); water.set(snapshot.water); inp.flow.set(snapshot.flow);
    }
  }
  return false;
}

/** Corner-cutting smoothing (one Chaikin pass), endpoints kept. */
function chaikin(p: { x: number; z: number }[]): { x: number; z: number }[] {
  const out = [p[0]];
  for (let i = 0; i + 1 < p.length; i++) {
    const a = p[i], b = p[i + 1];
    out.push({ x: 0.75 * a.x + 0.25 * b.x, z: 0.75 * a.z + 0.25 * b.z }, { x: 0.25 * a.x + 0.75 * b.x, z: 0.25 * a.z + 0.75 * b.z });
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Points every `step` tiles along a polyline. */
function resample(p: { x: number; z: number }[], step: number): { x: number; z: number }[] {
  const out = [p[0]];
  let carry = 0;
  for (let i = 0; i + 1 < p.length; i++) {
    const a = p[i], b = p[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
    let s = step - carry;
    while (s <= L) { out.push({ x: a.x + ((b.x - a.x) * s) / L, z: a.z + ((b.z - a.z) * s) / L }); s += step; }
    carry = L - (s - step);
  }
  return out;
}

/**
 * Coarse cells → smooth meandering centreline, one sample per tile of length, source first,
 * with the width at each sample. Meanders shrink where the clearance to forbidden tiles is small.
 */
function centreline(cells: number[], via: number, spec: RiverSpec, seed: number, clear: Uint8Array, attempt: number): Sample[] | null {
  let p = cells.map((c) => ({ x: (c % CG) * CS + 2, z: ((c / CG) | 0) * CS + 2 }));
  // Arc position of the via (meanders are gentler there, so the course stays in the side band).
  let sVia = -1e9;
  if (via >= 0) { sVia = 0; for (let i = 1; i <= via; i++) sVia += Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z); }
  // Carry the mouth a few tiles further into the water so the river surely reaches it.
  if (p.length >= 2) {
    const a = p[p.length - 2], b = p[p.length - 1];
    p.push({ x: b.x + (b.x - a.x), z: b.z + (b.z - a.z) });
  }
  p = resample(chaikin(chaikin(p)), 2);
  if (p.length < 8) return null;
  const amp = [6, 7.5, 4.5, 3][attempt];
  const wave = 30 + (seed % 15), phase = (seed % 628) / 100;
  let s = 0;
  const bent: { x: number; z: number }[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)];
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const nx = -(b.z - a.z) / L, nz = (b.x - a.x) / L;
    if (i > 0) s += Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z);
    const ends = Math.min(1, s / 12, (2 * (p.length - 1 - i)) / 10);
    const calm = 0.45 + 0.55 * smoothstep(8, 30, Math.abs(s - sVia));
    // A swing that never stops (so no stretch runs straight for long), its size and phase
    // wandering with noise so the bends do not repeat.
    const size = 0.65 + 0.7 * fbm(s, 0.5, seed, 1 / 40, 2), drift = 5 * fbm(s, 1.5, seed + 9, 1 / 70, 2);
    let off = amp * ends * calm * size * Math.sin((2 * Math.PI * s) / wave + phase + drift);
    // A bend that would come too close to forbidden tiles swings the other way, or shrinks.
    const roomy = (o: number) => {
      const bx = Math.round(p[i].x + nx * o), bz = Math.round(p[i].z + nz * o);
      return bx >= 0 && bz >= 0 && bx < MAP_W && bz < MAP_H && clear[bz * MAP_W + bx] >= 5;
    };
    if (!roomy(off) && roomy(-0.7 * off)) off *= -0.7;
    while (Math.abs(off) > 0.5 && !roomy(off)) off *= 0.7;
    bent.push({ x: p[i].x + nx * off, z: p[i].z + nz * off });
  }
  const q = resample(chaikin(chaikin(chaikin(bent))), 1);
  const total = q.length;
  const out: Sample[] = [];
  for (let i = 0; i < total; i++) {
    const a = q[Math.max(0, i - 2)], b = q[Math.min(total - 1, i + 2)];
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const fromMouth = total - 1 - i;
    const w = fromMouth < spec.wide3 * total ? 3 : fromMouth < (spec.wide3 + spec.wide2) * total ? 2 : 1;
    out.push({ x: q[i].x, z: q[i].z, dx: (b.x - a.x) / L, dz: (b.z - a.z) / L, w });
  }
  return out;
}

/**
 * Rasterises and carves one river. Returns false when it cannot be laid (no mouth, a bed that
 * would have to rise, forbidden tiles, too short).
 */
function carveRiver(inp: RiverInput, samples: Sample[], spec: RiverSpec, courses: Courses, id: number, orig: Uint8Array): Map<number, CourseTile> | null {
  const { height, water, forbidden } = inp;
  const tileAt = (x: number, z: number) => (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H ? -1 : z * MAP_W + x);
  const isStanding = (i: number) => water[i] === SEA || water[i] === LAKE;

  // 1. Centre tiles: a 4-connected walk through the samples; each tile keeps its sample index.
  let centre: { i: number; k: number }[] = [];
  let px = Math.floor(samples[0].x), pz = Math.floor(samples[0].z);
  centre.push({ i: px + pz * MAP_W, k: 0 });
  for (let k = 1; k < samples.length; k++) {
    const tx = Math.floor(samples[k].x), tz = Math.floor(samples[k].z);
    while (px !== tx || pz !== tz) {
      // Step along the axis whose move keeps closer to the true line.
      const ex = Math.abs(samples[k].x - (px + Math.sign(tx - px) + 0.5)) + Math.abs(samples[k].z - (pz + 0.5));
      const ez = Math.abs(samples[k].x - (px + 0.5)) + Math.abs(samples[k].z - (pz + Math.sign(tz - pz) + 0.5));
      if (tx !== px && (tz === pz || ex <= ez)) px += Math.sign(tx - px); else pz += Math.sign(tz - pz);
      centre.push({ i: px + pz * MAP_W, k });
    }
  }
  centre = jogStraightRuns(centre);
  const onWalk = new Set(centre.map((c) => c.i));
  const next = new Map<number, number>();
  for (let c = centre.length - 2; c >= 0; c--) next.set(centre[c].i, centre[c + 1].i);
  // 2. Cross-sections; the river ends where it first touches standing water or another river.
  const section = (c: { i: number; k: number }): number[] => {
    const s = samples[c.k], x = c.i % MAP_W, z = (c.i / MAP_W) | 0;
    const alongX = Math.abs(s.dx) >= Math.abs(s.dz);
    const frac = alongX ? s.z - z - 0.5 : s.x - x - 0.5;
    const w = s.w;
    const offs = w === 1 ? [0] : w === 2 ? [0, frac >= 0 ? 1 : -1] : w === 3 ? [-1, 0, 1] : [-1, 0, 1, frac >= 0 ? 2 : -2];
    return offs.map((o) => (alongX ? tileAt(x, z + o) : tileAt(x + o, z)));
  };
  const riverK = new Map<number, number>();
  let mouthLevel = -1, endK = -1, mouthStanding = false;
  const touchesWater = (i: number): number => {
    if (i < 0) return -1;
    if (water[i] !== NONE) return i;
    const x = i % MAP_W, z = (i / MAP_W) | 0;
    for (let d = 0; d < 4; d++) {
      const j = tileAt(x + DX[d], z + DZ[d]);
      if (j >= 0 && water[j] !== NONE) return j;
    }
    return -1;
  };
  for (let c = 0; c < centre.length && endK < 0; c++) {
    const tiles = section(centre[c]);
    for (const t of tiles) {
      const hit = touchesWater(t);
      if (hit < 0) continue;
      if (endK < 0 || height[hit] < mouthLevel) { mouthLevel = height[hit]; mouthStanding = isStanding(hit); }
      endK = centre[c].k;
    }
    for (const t of tiles) {
      if (t < 0 || forbidden[t]) return null;
      if (water[t] === NONE && !riverK.has(t)) riverK.set(t, centre[c].k);
    }
  }
  if (endK < 0 || endK < spec.minLength) return null;
  const L = endK + 1; // samples 0..L-1 carry the river

  // Mouth flare: the last few sections of a river into the sea or a lake widen by one.
  if (spec.flare && mouthStanding) {
    for (const c of centre) {
      if (c.k < L - 4 || c.k >= L) continue;
      const s = samples[c.k], save = s.w;
      s.w = Math.min(4, save + 1);
      for (const t of section(c)) if (t >= 0 && water[t] === NONE && !forbidden[t] && !riverK.has(t)) riverK.set(t, c.k);
      s.w = save;
    }
  }

  // 3. Valley floor: tiles within half the width plus the bank strip of a sample; nearest sample.
  const near = new Map<number, number>(), nearD = new Map<number, number>();
  const tmin = new Array<number>(L).fill(99);
  for (let k = 0; k < L; k++) {
    const s = samples[k], R = s.w / 2 + BANK;
    for (let z = Math.floor(s.z - R); z <= Math.floor(s.z + R); z++) {
      for (let x = Math.floor(s.x - R); x <= Math.floor(s.x + R); x++) {
        const i = tileAt(x, z);
        if (i < 0) continue;
        const d = Math.hypot(x + 0.5 - s.x, z + 0.5 - s.z);
        if (d > R) continue;
        tmin[k] = Math.min(tmin[k], height[i]);
        if (water[i] !== NONE) continue;
        if (!nearD.has(i) || d < nearD.get(i)!) { near.set(i, k); nearD.set(i, d); }
      }
    }
  }
  for (const [t, k] of riverK) if (!near.has(t)) { near.set(t, k); nearD.set(t, 0); }
  const byK: number[][] = Array.from({ length: L }, () => []);
  for (const [t, k] of near) if (k < L) byK[k].push(t);

  // 4. Bed levels, mouth first. The bed may rise (going upstream) only where the ground allows
  // a clean drop line: the course runs along an axis there and no tile on the high side of the
  // line is below the new level.
  const prefix = new Array<number>(L);
  for (let k = 0, m = 99; k < L; k++) { m = Math.min(m, tmin[k]); prefix[k] = m; }
  if (prefix[L - 1] < mouthLevel) return null;
  interface Drop { k: number; alongX: boolean; sign: number; line: number; high: number }
  const drops: Drop[] = [];
  const bed = new Array<number>(L);
  let cur = mouthLevel, last = L + 2;
  for (let k = L - 1; k >= 0; k--) {
    const want = Math.max(mouthLevel, prefix[k]);
    if (want > cur && last - k >= DROP_GAP && k >= 6) {
      const a = samples[Math.max(0, k - DROP_WINDOW)], b = samples[Math.min(L - 1, k + DROP_WINDOW)];
      const ddx = b.x - a.x, ddz = b.z - a.z;
      const alongX = Math.abs(ddx) >= Math.abs(ddz);
      const major = Math.abs(alongX ? ddx : ddz), minor = Math.abs(alongX ? ddz : ddx);
      if (minor <= 0.35 * major) {
        const sign = Math.sign(alongX ? ddx : ddz);
        const m0 = samples[k], m1 = samples[k + 1];
        const line = Math.round(alongX ? (m0.x + m1.x) / 2 : (m0.z + m1.z) / 2);
        const drop: Drop = { k, alongX, sign, line, high: cur + 1 };
        let ok = true;
        for (let j = Math.max(0, k - DROP_WINDOW); j <= Math.min(L - 1, k + DROP_WINDOW) && ok; j++) {
          for (const t of byK[j]) {
            if (highSide(drop, t) && height[t] < cur + 1) { ok = false; break; }
          }
        }
        if (ok) { cur++; drops.push(drop); last = k; }
      }
    }
    bed[k] = cur;
  }
  // Trim a source that would sit in a deep cut.
  let k0 = 0;
  while (k0 < L && tmin[k0] - bed[k0] >= 2) k0++;
  if (L - k0 < spec.minLength) return null;

  const levelOf = (t: number, k: number): number => {
    for (const d of drops) {
      if (Math.abs(k - d.k) <= DROP_WINDOW) return highSide(d, t) ? d.high : d.high - 1;
    }
    return bed[k];
  };

  // 5. Carve: river tiles to their level, valley floor no higher than its level.
  const carved: number[] = [];
  for (const [t, k] of near) {
    if (k < k0) continue;
    const lv = levelOf(t, k);
    if (riverK.has(t) && riverK.get(t)! >= k0) {
      water[t] = RIVER;
      if (height[t] !== lv) carved.push(t);
      height[t] = lv;
    } else if (height[t] > lv) { height[t] = lv; carved.push(t); }
  }
  if (!restoreRules(inp, orig, carved)) return null;
  const tiles = new Map<number, CourseTile>();
  for (const [t, k] of near) {
    const s = samples[k];
    tiles.set(t, { next: next.get(t) ?? -1, off: onWalk.has(t) ? 0 : 0.5 + nearD.get(t)!, along: k + (t % MAP_W + 0.5 - s.x) * s.dx + (((t / MAP_W) | 0) + 0.5 - s.z) * s.dz });
  }
  setFlows(inp, courses, tiles, id);
  return tiles;
}

/**
 * Breaks every axis-aligned run of the centre walk longer than MAX_RUN with a one-tile sideways
 * bump four tiles long, so no stretch of the course is ruler-straight.
 */
function jogStraightRuns(walk: { i: number; k: number }[]): { i: number; k: number }[] {
  for (let pass = 0; pass < 20; pass++) {
    let found = -1, d = 0;
    for (let c = 1, run = 1; c < walk.length && found < 0; c++) {
      const step = walk[c].i - walk[c - 1].i;
      run = c > 1 && step === walk[c - 1].i - walk[c - 2].i ? run + 1 : 1;
      if (run > MAX_RUN) { found = c - Math.floor(MAX_RUN / 2) - 1; d = step; }
    }
    if (found < 1) return walk;
    // Sideways offset: perpendicular to the run, alternating by position for variety.
    const side = (d === 1 || d === -1 ? MAP_W : 1) * ((found >> 2) & 1 ? 1 : -1);
    const out = walk.slice(0, found);
    const bump = walk.slice(found - 1, found + 3).map((w) => ({ i: w.i + side, k: w.k }));
    if (bump.some((b) => b.i < 0 || b.i >= N || Math.abs((b.i % MAP_W) - (walk[found].i % MAP_W)) > 4)) return walk;
    out.push(...bump, ...walk.slice(found + 2));
    walk = out;
  }
  return walk;
}

function highSide(d: { alongX: boolean; sign: number; line: number }, t: number): boolean {
  const c = d.alongX ? t % MAP_W : (t / MAP_W) | 0;
  return d.sign > 0 ? c < d.line : c >= d.line;
}

/**
 * Re-establishes the step rule around the carved tiles by lowering (river, standing water and
 * corridor tiles never move) and removes the slivers that leaves: a one-tile ridge is lowered,
 * a one-tile notch filled (never above the ground before carving) or else widened. Works
 * outward from the carved tiles only. False when a fixed tile would have to move.
 */
function restoreRules(inp: RiverInput, orig: Uint8Array, seeds: number[]): boolean {
  const { height, water, lock } = inp;
  const fixedTile = (i: number) => lock[i] >= 0 || water[i] !== NONE;
  const queue = seeds.slice();
  let touched = new Set<number>(seeds);
  for (let round = 0; round < 10; round++) {
    // Lower every 8-neighbour more than one level above a lowered tile, outward.
    while (queue.length > 0) {
      const i = queue.pop()!, x = i % MAP_W, z = (i / MAP_W) | 0, h = height[i];
      for (let k = 0; k < 8; k++) {
        const nx = x + DX8[k], nz = z + DZ8[k];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const j = nz * MAP_W + nx;
        if (height[j] <= h + 1) continue;
        if (fixedTile(j)) return false;
        height[j] = h + 1;
        queue.push(j);
        touched.add(j);
      }
    }
    const cand = new Set<number>();
    for (const t of touched) {
      cand.add(t);
      for (const j of [t - 1, t + 1, t - MAP_W, t + MAP_W]) if (j >= 0 && j < N) cand.add(j);
    }
    touched = new Set<number>();
    let fixed = 0;
    for (const i of cand) {
      if (fixedTile(i)) continue;
      const x = i % MAP_W, z = (i / MAP_W) | 0, h = height[i];
      let hiBoth = false, loAxis = 0;
      if (x > 0 && x < MAP_W - 1) { const a = height[i - 1], b = height[i + 1]; if (a < h && b < h) hiBoth = true; if (a > h && b > h) loAxis = 1; }
      if (z > 0 && z < MAP_H - 1) { const a = height[i - MAP_W], b = height[i + MAP_W]; if (a < h && b < h) hiBoth = true; if (a > h && b > h) loAxis = MAP_W; }
      if (hiBoth) { height[i] = h - 1; queue.push(i); touched.add(i); fixed++; continue; }
      if (!loAxis) continue;
      let canRaise = h + 1 <= orig[i];
      for (let k = 0; k < 8 && canRaise; k++) {
        const nx = x + DX8[k], nz = z + DZ8[k];
        if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H && height[nz * MAP_W + nx] < h) canRaise = false;
      }
      if (canRaise) { height[i] = h + 1; touched.add(i); fixed++; continue; }
      // A one-tile notch that cannot be filled: widen it instead.
      for (const j of [i - loAxis, i + loAxis]) {
        if (fixedTile(j)) continue;
        height[j] = h; queue.push(j); touched.add(j); fixed++;
        break;
      }
    }
    if (fixed === 0 && queue.length === 0) return true;
  }
  return queue.length === 0;
}

/**
 * Flow for every river tile. A tile beside standing water, a lower river tile or an earlier
 * river at its level flows there (a mouth, a waterfall, a confluence). Every other tile flows to
 * a same-level tile of its own river further along the centreline, preferring tiles near the
 * centreline; where there is none, to a same-level neighbour one step closer to an exit.
 */
function setFlows(inp: RiverInput, courses: Courses, cur: Map<number, CourseTile>, curId: number): void {
  const { height, water, flow } = inp;
  const idOf = (i: number) => (cur.has(i) && courses.id[i] < 0 ? curId : courses.id[i]);
  const offOf = (i: number) => (courses.id[i] >= 0 ? courses.off[i] : cur.get(i)?.off ?? 2);
  const alongOf = (i: number) => (courses.id[i] >= 0 ? courses.along[i] : cur.get(i)?.along ?? 0);
  const nextOf = (i: number) => (courses.id[i] >= 0 ? courses.next[i] : cur.get(i)?.next ?? -1);
  const dist = new Int32Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0; i < N; i++) {
    flow[i] = 0;
    if (water[i] !== RIVER) continue;
    const x = i % MAP_W, z = (i / MAP_W) | 0, me = idOf(i);
    let exit = -1, rank = 9;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], nz = z + DZ[d];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      const j = nz * MAP_W + nx;
      const r = (water[j] === SEA || water[j] === LAKE) && height[j] <= height[i] ? 0
        : water[j] === RIVER && height[j] < height[i] ? 1
        : water[j] === RIVER && height[j] === height[i] && idOf(j) >= 0 && idOf(j) < me ? 2 : 9;
      if (r < rank) { rank = r; exit = d; }
    }
    if (exit >= 0) { dist[i] = 0; flow[i] = exit + 1; q[tail++] = i; }
  }
  while (head < tail) {
    const a = q[head++], ax = a % MAP_W, az = (a / MAP_W) | 0;
    for (let d = 0; d < 4; d++) {
      const bx = ax + DX[d], bz = az + DZ[d];
      if (bx < 0 || bz < 0 || bx >= MAP_W || bz >= MAP_H) continue;
      const b = bz * MAP_W + bx;
      if (water[b] !== RIVER || dist[b] >= 0 || height[b] !== height[a]) continue;
      dist[b] = dist[a] + 1;
      q[tail++] = b;
    }
  }
  for (let i = 0; i < N; i++) {
    if (water[i] !== RIVER || dist[i] <= 0) continue;
    const x = i % MAP_W, z = (i / MAP_W) | 0, me = idOf(i), t = alongOf(i);
    // On the centre walk: on to the walk's next tile.
    const nx0 = nextOf(i);
    if (nx0 >= 0 && water[nx0] === RIVER && height[nx0] === height[i] && idOf(nx0) === me) {
      const d = nx0 - i === 1 ? 1 : nx0 - i === -1 ? 3 : nx0 - i === MAP_W ? 2 : 0;
      flow[i] = d + 1;
      continue;
    }
    let best = -1, bestScore = -Infinity, fallback = -1, fallbackOff = Infinity;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], nz = z + DZ[d];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      const j = nz * MAP_W + nx;
      if (water[j] !== RIVER || height[j] !== height[i]) continue;
      if (idOf(j) === me && alongOf(j) > t + 0.2) {
        const score = alongOf(j) - t - 2 * offOf(j);
        if (score > bestScore) { bestScore = score; best = d; }
      }
      if (dist[j] === dist[i] - 1 && offOf(j) < fallbackOff) { fallbackOff = offOf(j); fallback = d; }
    }
    const d = best >= 0 ? best : fallback;
    if (d >= 0) flow[i] = d + 1;
  }
}
