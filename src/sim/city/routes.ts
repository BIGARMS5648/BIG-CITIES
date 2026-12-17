// The route memo of the trip system: free-flow car routes by (from, to) road key, so a city of
// 20,000 households does not search a path for every trip (17A ruling, Q2).
//
// A pure memo. Every entry equals what findPath(graph, from, to, { vehicle: 'car' }) returns on the
// CURRENT graph, so the memo never changes a result: it is not saved and not hashed, a loaded game
// starts with it empty and still runs exactly like the game it was saved from (only slower at first).
// That holds because:
// - a search reads only the slots inside the tile rectangle it reports (PathOptions.touched), and a
//   slot's data (moves, entry rules, costs) depends only on its own piece and the pieces on the 4 tiles
//   beside it (RoadGraph.derive), while slots keep their numbers through incremental rebuilds;
// - so after a road change, an entry stays valid unless a changed tile, or a tile beside one, lies in
//   its rectangle (roadsChanged drops those);
// - "no route" entries are dropped by every change (the answer may come from the component check,
//   which reads the whole graph);
// - a rebuild the memo was not told about (graph.version moved) clears everything.
// Eviction is least-recently-used and only costs speed.
import type { RoadGraph } from '../roads/graph';
import { findPath, pathCost } from '../roads/path';
import { MAP_H, MAP_W } from '../types';
import { ROUTES } from '../../content/population';

const W = MAP_W, H = MAP_H;
/** Number of possible road keys (see roads/graph.ts KEY_SPACE); pair key = from × this + to. */
const PAIR = 65536 * 17;

export interface Route {
  /** Road keys from `from` to `to`. */
  readonly path: Int32Array;
  /** Free-flow cost in seconds (pathCost without congestion). */
  readonly cost: number;
}

interface Entry {
  from: number;
  to: number;
  route: Route | null;
  /** Touched tile rectangle; for "no route" the whole map. */
  x0: number; z0: number; x1: number; z1: number;
}

export class RouteCache {
  /** Searches run (cache misses). Statistics only: not state. */
  searches = 0;
  /** Calls of get(). */
  asks = 0;
  /** Entries dropped by road changes. */
  dropped = 0;
  private readonly map = new Map<number, Entry>();
  private version: number;
  private readonly touched = new Int32Array(4);
  /** Summed-area table of changed tiles (grown by one), (W + 1) × (H + 1). */
  private sat = new Int32Array(0);

  constructor(private readonly graph: RoadGraph, private readonly maxEntries: number = ROUTES.cacheMaxEntries) {
    this.version = graph.version;
  }

  get size(): number { return this.map.size; }

  /** The free-flow car route from → to, or null when there is none. */
  get(from: number, to: number): Route | null {
    this.asks++;
    const g = this.graph;
    if (g.version !== this.version) { this.map.clear(); this.version = g.version; }
    const k = from * PAIR + to;
    const hit = this.map.get(k);
    if (hit) {
      // Most recently used goes last.
      this.map.delete(k);
      this.map.set(k, hit);
      return hit.route;
    }
    this.searches++;
    const t = this.touched;
    t[0] = 0; t[1] = 0; t[2] = W - 1; t[3] = H - 1;
    const path = findPath(g, from, to, { vehicle: 'car', touched: t });
    const route = path ? { path: Int32Array.from(path), cost: pathCost(g, path, { vehicle: 'car' }) } : null;
    const e: Entry = route
      ? { from, to, route, x0: t[0], z0: t[1], x1: t[2], z1: t[3] }
      : { from, to, route, x0: 0, z0: 0, x1: W - 1, z1: H - 1 };
    this.map.set(k, e);
    if (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value!);
    return route;
  }

  /**
   * After an incremental graph rebuild for `keys` (the changed road keys): drops every entry whose
   * search read a slot the rebuild re-derived (a changed tile or a tile beside one).
   */
  roadsChanged(keys: readonly number[]): void {
    this.version = this.graph.version;
    if (!keys.length || !this.map.size) return;
    const SW = W + 1;
    if (this.sat.length === 0) this.sat = new Int32Array(SW * (H + 1));
    const s = this.sat;
    s.fill(0);
    // Mark tiles (grown by one) at their cell, then integrate.
    let gx0 = W, gz0 = H, gx1 = -1, gz1 = -1;
    for (const key of keys) {
      const idx = key % 65536, x = idx % W, z = (idx - x) / W;
      const xa = x > 0 ? x - 1 : 0, xb = x < W - 1 ? x + 1 : W - 1, za = z > 0 ? z - 1 : 0, zb = z < H - 1 ? z + 1 : H - 1;
      for (let zz = za; zz <= zb; zz++) for (let xx = xa; xx <= xb; xx++) s[(zz + 1) * SW + xx + 1] = 1;
      if (xa < gx0) gx0 = xa; if (xb > gx1) gx1 = xb; if (za < gz0) gz0 = za; if (zb > gz1) gz1 = zb;
    }
    for (let z = 1; z <= H; z++) {
      let row = 0;
      for (let x = 1; x <= W; x++) {
        row += s[z * SW + x];
        s[z * SW + x] = s[(z - 1) * SW + x] + row;
      }
    }
    for (const [k, e] of this.map) {
      if (e.x1 < gx0 || e.x0 > gx1 || e.z1 < gz0 || e.z0 > gz1) continue;
      const n = s[(e.z1 + 1) * SW + e.x1 + 1] - s[e.z0 * SW + e.x1 + 1] - s[(e.z1 + 1) * SW + e.x0] + s[e.z0 * SW + e.x0];
      if (n > 0) { this.map.delete(k); this.dropped++; }
    }
  }

  clear(): void { this.map.clear(); }

  /** Every live entry as [from, to, path or null] (tests). */
  *entries(): IterableIterator<[number, number, Int32Array | null]> {
    for (const e of this.map.values()) yield [e.from, e.to, e.route ? e.route.path : null];
  }

  /** Bytes held by the paths, plus a per-entry overhead estimate (entry object, Map slot, typed array header). */
  bytes(): number {
    let b = 0;
    for (const e of this.map.values()) b += 160 + (e.route ? e.route.path.byteLength : 0);
    return b;
  }
}
