// Rivers: a cost field from every sea/lake tile, grown only uphill-or-level, gives each land
// tile a downhill route to standing water. Rivers trace those routes from high sources.
import { Water } from '../types';
import * as T from '../types';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { DX, DZ, MAP_H, MAP_W } = T;

const N = MAP_W * MAP_H;

class MinHeap {
  private keys = new Float64Array(1024);
  private vals = new Int32Array(1024);
  size = 0;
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
  lastKey = 0;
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

export interface RiverOptions {
  /** How many rivers to try to lay. */
  count: number;
  /** Minimum tiles a new river must add. */
  minLength: number;
  /** Lowest level a source may sit on. */
  minSourceLevel: number;
  /** Extra cost of routing through each tile (meander noise, places to stay clear of). */
  extraCost: Float32Array;
  /** Tiles a river may never use (corridor buffer, map edge band). */
  forbidden: Uint8Array;
  /** Sources keep at least this far from the map edge. */
  sourceMargin: number;
  /** Preferred source spots, tried first: the farthest-routed tile within 16 tiles of each. */
  hints?: { x: number; z: number }[];
}

/**
 * Lays rivers into `water`/`flow`. A river tile keeps the terrain level; it flows to a 4-neighbour
 * at the same or a lower level, and every other 4-neighbour is at least its level (no bank below
 * the water). Returns the number of rivers laid.
 */
export function layRivers(height: Uint8Array, water: Uint8Array, flow: Uint8Array, o: RiverOptions): number {
  const cost = new Float64Array(N).fill(Infinity);
  const down = new Int8Array(N).fill(-1); // Dir from a tile to its downstream neighbour
  const heap = new MinHeap();
  for (let i = 0; i < N; i++) {
    if (water[i] === Water.Sea || water[i] === Water.Lake) { cost[i] = 0; heap.push(0, i); }
  }
  while (heap.size > 0) {
    const a = heap.pop();
    if (heap.lastKey > cost[a]) continue;
    const ax = a % MAP_W, az = (a / MAP_W) | 0;
    for (let d = 0; d < 4; d++) {
      const bx = ax + DX[d], bz = az + DZ[d];
      if (bx < 0 || bz < 0 || bx >= MAP_W || bz >= MAP_H) continue;
      const b = bz * MAP_W + bx;
      if (water[b] !== Water.None || o.forbidden[b] || height[b] < height[a]) continue;
      if (hasLowBank(height, bx, bz, a)) continue;
      const c = cost[a] + 1 + o.extraCost[b];
      if (c < cost[b]) { cost[b] = c; down[b] = (d + 2) & 3; heap.push(c, b); }
    }
  }

  // Sources: high, far from water by route cost, spread apart.
  const cands: number[] = [];
  for (let i = 0; i < N; i++) {
    const x = i % MAP_W, z = (i / MAP_W) | 0;
    if (Math.min(x, z, MAP_W - 1 - x, MAP_H - 1 - z) < o.sourceMargin) continue;
    if (down[i] >= 0 && height[i] >= o.minSourceLevel && cost[i] > o.minLength) cands.push(i);
  }
  const score = (i: number) => cost[i] + 25 * height[i];
  cands.sort((p, q) => score(q) - score(p) || p - q);
  for (const h of [...(o.hints ?? [])].reverse()) {
    let best = -1;
    for (const i of cands) {
      const dx = Math.abs(i % MAP_W - h.x), dz = Math.abs(((i / MAP_W) | 0) - h.z);
      if (dx <= 16 && dz <= 16 && (best < 0 || cost[i] > cost[best])) best = i;
    }
    if (best >= 0) cands.unshift(best);
  }
  const sources: number[] = [];
  const path: number[] = [];
  for (const s of cands) {
    if (sources.length >= o.count) break;
    const sx = s % MAP_W, sz = (s / MAP_W) | 0;
    if (sources.some((t) => Math.max(Math.abs(t % MAP_W - sx), Math.abs(((t / MAP_W) | 0) - sz)) < 50)) continue;
    path.length = 0;
    let t = s;
    // Routes share one tree, so a later river that meets an earlier one simply joins it.
    while (water[t] === Water.None) {
      path.push(t);
      t = (((t / MAP_W) | 0) + DZ[down[t]]) * MAP_W + (t % MAP_W) + DX[down[t]];
    }
    if (path.length < o.minLength) continue;
    for (const p of path) {
      water[p] = Water.River;
      flow[p] = down[p] + 1;
    }
    sources.push(s);
  }
  return sources.length;
}

/** True when tile (x, z) has a 4-neighbour lower than itself other than `except`. */
function hasLowBank(height: Uint8Array, x: number, z: number, except: number): boolean {
  const h = height[z * MAP_W + x];
  for (let d = 0; d < 4; d++) {
    const nx = x + DX[d], nz = z + DZ[d];
    if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
    const j = nz * MAP_W + nx;
    if (j !== except && height[j] < h) return true;
  }
  return false;
}
