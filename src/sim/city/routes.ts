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
//   its rectangle;
// - "no route" entries are dropped by every change (the answer may come from the component check,
//   which reads the whole graph);
// - a rebuild the memo was not told about (graph.version moved, or moved by more than the one rebuild
//   of a change it is told about) clears everything.
// The check is lazy, so a road edit costs the same however full the memo is: roadsChanged only logs
// the change (its tiles grown by one, as a summed-area table over their box), and an entry is checked
// against the changes logged since it was last seen when it is next asked for (dropped if one touches
// it). Every ROUTES.logMax changes (or table cells) the whole memo is checked once and the log emptied.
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
  /** Changes counted (RouteCache.changes) when the entry was last known valid. */
  seen: number;
}

/** A logged road change: the box of its changed tiles grown by one (clipped to the map) and a summed-area table of those tiles over it. */
interface Change {
  x0: number; z0: number; x1: number; z1: number;
  /** Table width (box width + 1); the table has (box height + 1) rows. */
  sw: number;
  sat: Int32Array;
}

/** Whether change c marks a tile inside entry e's rectangle. */
function touches(c: Change, e: Entry): boolean {
  if (e.x1 < c.x0 || e.x0 > c.x1 || e.z1 < c.z0 || e.z0 > c.z1) return false;
  // The entry's rectangle clipped to the box, in table coordinates.
  const x0 = (e.x0 > c.x0 ? e.x0 : c.x0) - c.x0, x1 = (e.x1 < c.x1 ? e.x1 : c.x1) - c.x0 + 1;
  const z0 = (e.z0 > c.z0 ? e.z0 : c.z0) - c.z0, z1 = (e.z1 < c.z1 ? e.z1 : c.z1) - c.z0 + 1;
  const s = c.sat, sw = c.sw;
  return s[z1 * sw + x1] - s[z0 * sw + x1] - s[z1 * sw + x0] + s[z0 * sw + x0] > 0;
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
  /** Changes not yet checked against every entry; log[i] is change number logBase + i. */
  private readonly log: Change[] = [];
  private logBase = 0;
  private logCells = 0;

  constructor(private readonly graph: RoadGraph, private readonly maxEntries: number = ROUTES.cacheMaxEntries) {
    this.version = graph.version;
  }

  /** Entries held (some may be invalid until asked for or checked). */
  get size(): number { return this.map.size; }
  /** Road changes counted so far. */
  private get changes(): number { return this.logBase + this.log.length; }

  /** The free-flow car route from → to, or null when there is none. */
  get(from: number, to: number): Route | null {
    this.asks++;
    const g = this.graph;
    if (g.version !== this.version) this.reset();
    const k = from * PAIR + to;
    const hit = this.map.get(k);
    if (hit) {
      this.map.delete(k);
      if (this.valid(hit)) {
        this.map.set(k, hit); // most recently used goes last
        return hit.route;
      }
      this.dropped++;
    }
    this.searches++;
    const t = this.touched;
    t[0] = 0; t[1] = 0; t[2] = W - 1; t[3] = H - 1;
    const path = findPath(g, from, to, { vehicle: 'car', touched: t });
    const route = path ? { path: Int32Array.from(path), cost: pathCost(g, path, { vehicle: 'car' }) } : null;
    const seen = this.changes;
    const e: Entry = route
      ? { from, to, route, x0: t[0], z0: t[1], x1: t[2], z1: t[3], seen }
      : { from, to, route, x0: 0, z0: 0, x1: W - 1, z1: H - 1, seen };
    this.map.set(k, e);
    if (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value!);
    return route;
  }

  /** Whether entry e is still valid (no logged change since it was last seen touches it); marks it seen. */
  private valid(e: Entry): boolean {
    const now = this.changes;
    if (e.seen === now) return true;
    if (e.route === null) return false;
    for (let i = e.seen - this.logBase; i < this.log.length; i++) if (touches(this.log[i], e)) return false;
    e.seen = now;
    return true;
  }

  /**
   * After an incremental graph rebuild for `keys` (the changed road keys): logs the change; entries
   * whose search read a slot the rebuild re-derived (a changed tile or a tile beside one) are dropped
   * when next asked for, or by the next full check.
   */
  roadsChanged(keys: readonly number[]): void {
    // Exactly one rebuild since the last change it was told about; anything else (a rebuild behind
    // its back, or none) and the log cannot describe the graph: start again.
    if (this.graph.version !== this.version + 1) { this.reset(); return; }
    this.version = this.graph.version;
    if (!keys.length) return;
    if (!this.map.size) { this.logBase = this.changes + 1; this.log.length = 0; this.logCells = 0; return; }
    let x0 = W, z0 = H, x1 = -1, z1 = -1;
    for (const key of keys) {
      const idx = key % 65536, x = idx % W, z = (idx - x) / W;
      if (x - 1 < x0) x0 = x - 1; if (x + 1 > x1) x1 = x + 1; if (z - 1 < z0) z0 = z - 1; if (z + 1 > z1) z1 = z + 1;
    }
    if (x0 < 0) x0 = 0; if (z0 < 0) z0 = 0; if (x1 > W - 1) x1 = W - 1; if (z1 > H - 1) z1 = H - 1;
    const bw = x1 - x0 + 1, bh = z1 - z0 + 1, sw = bw + 1;
    const sat = new Int32Array(sw * (bh + 1));
    // Mark the tiles (grown by one) at their cell, then integrate.
    for (const key of keys) {
      const idx = key % 65536, x = idx % W, z = (idx - x) / W;
      const xa = Math.max(x0, x - 1), xb = Math.min(x1, x + 1), za = Math.max(z0, z - 1), zb = Math.min(z1, z + 1);
      for (let zz = za; zz <= zb; zz++) for (let xx = xa; xx <= xb; xx++) sat[(zz - z0 + 1) * sw + xx - x0 + 1] = 1;
    }
    for (let z = 1; z <= bh; z++) {
      let row = 0;
      for (let x = 1; x <= bw; x++) {
        row += sat[z * sw + x];
        sat[z * sw + x] = sat[(z - 1) * sw + x] + row;
      }
    }
    this.log.push({ x0, z0, x1, z1, sw, sat });
    this.logCells += sat.length;
    if (this.log.length >= ROUTES.changeLogMax || this.logCells > ROUTES.changeLogCells) this.checkAll();
  }

  /** Checks every entry against the log (dropping the invalid ones) and empties it. */
  private checkAll(): void {
    this.map.forEach((e, k) => { if (!this.valid(e)) { this.map.delete(k); this.dropped++; } });
    this.logBase = this.changes;
    this.log.length = 0;
    this.logCells = 0;
  }

  private reset(): void {
    this.map.clear();
    this.logBase = this.changes;
    this.log.length = 0;
    this.logCells = 0;
    this.version = this.graph.version;
  }

  clear(): void { this.reset(); }

  /** Every entry valid now as [from, to, path or null] (tests; checks the whole memo first). */
  *entries(): IterableIterator<[number, number, Int32Array | null]> {
    if (this.graph.version !== this.version) this.reset();
    this.checkAll();
    for (const e of this.map.values()) yield [e.from, e.to, e.route ? e.route.path : null];
  }

  /** Bytes held by the paths and the change log, plus a per-entry overhead estimate (entry object, Map slot, typed array header). */
  bytes(): number {
    let b = this.logCells * 4;
    for (const e of this.map.values()) b += 160 + (e.route ? e.route.path.byteLength : 0);
    return b;
  }
}
