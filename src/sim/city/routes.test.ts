// The route memo (routes.ts) must be a pure memo: whatever it returns equals a fresh free-flow search
// on the current graph, after any sequence of road edits (17A ruling, Q2). The property test mixes
// several edits between reads, reads only some entries in between (each answer checked), and checks
// every live entry.
import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Rng } from '../rng';
import { RoadGraph } from '../roads/graph';
import { findPath } from '../roads/path';
import { bulldozeRect } from '../roads/pieces';
import { commitRoad, planRoad } from '../roads/placement';
import { blockGrid, emptyWorld } from '../traffic/testScenarios';
import { roadKey, tileIdx, type RoadTypeId } from '../types';
import type { World } from '../world';
import { RouteCache } from './routes';
import { ROUTES } from '../../content/population';

const X0 = 100, Z0 = 100, SPAN = 36;

/** Applies `change` through a recorder and rebuilds the graph incrementally; returns the changed keys. */
function edit(w: World, g: RoadGraph, change: (rec: DeltaRecorder) => void): number[] {
  const rec = new DeltaRecorder(w);
  change(rec);
  const d = rec.take();
  const keys = [...(d?.roadsDel ?? []), ...(d?.roadsSet ?? []).map((p) => roadKey(p.idx, p.q))];
  if (keys.length) g.rebuild(keys);
  return keys;
}

function randomEdit(w: World, g: RoadGraph, rng: Rng): number[] {
  const x = X0 + rng.int(SPAN), z = Z0 + rng.int(SPAN);
  const r = rng.next();
  if (r < 0.45) {
    const types: RoadTypeId[] = ['street', 'street', 'oneway', 'dirt', 'highway'];
    const type = types[rng.int(types.length)];
    const len = 1 + rng.int(9);
    const horizontal = rng.next() < 0.5, back = rng.next() < 0.5;
    const x1 = horizontal ? x + (back ? -len : len) : x, z1 = horizontal ? z : z + (back ? -len : len);
    const plan = planRoad(w, { type, from: tileIdx(x, z), to: tileIdx(x1, z1), mode: 'auto' }, { ignoreOwnership: true, free: true });
    if (!plan.ok) return [];
    return edit(w, g, (rec) => commitRoad(w, rec, plan));
  }
  const s = rng.int(3);
  return edit(w, g, (rec) => bulldozeRect(w, rec, x, z, x + s, z + s));
}

const keysOf = (w: World) => [...w.roads.keys()].sort((a, b) => a - b);

describe('route memo', () => {
  test('a route equals a fresh free-flow search; the second ask is a hit', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 6, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0 + 1), 0), b = roadKey(tileIdx(X0 + 30, Z0 + 33), 0);
    const r = cache.get(a, b)!;
    expect(Array.from(r.path)).toEqual(findPath(g, a, b, { vehicle: 'car' }));
    expect(cache.searches).toBe(1);
    expect(cache.get(a, b)).toBe(r);
    expect(cache.searches).toBe(1);
  });

  test('no route: null, remembered until an edit', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 2, 6);
    blockGrid(w, X0 + 40, Z0, 2, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0 + 1), 0), b = roadKey(tileIdx(X0 + 40, Z0 + 1), 0);
    expect(cache.get(a, b)).toBeNull();
    expect(cache.get(a, b)).toBeNull();
    expect(cache.searches).toBe(1);
    // Joining the two grids far away from both ends still invalidates the remembered "no route".
    const keys = edit(w, g, (rec) => commitRoad(w, rec, planRoad(w, { type: 'street', from: tileIdx(X0 + 12, Z0 + 6), to: tileIdx(X0 + 40, Z0 + 6), mode: 'auto' }, { ignoreOwnership: true, free: true })));
    cache.roadsChanged(keys);
    expect(Array.from(cache.get(a, b)!.path)).toEqual(findPath(g, a, b, { vehicle: 'car' }));
  });

  test('an edit far from a search keeps its entry; an edit beside it drops it', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 6, 6);
    blockGrid(w, X0, Z0 + 60, 2, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0 + 1), 0), b = roadKey(tileIdx(X0 + 6, Z0 + 5), 0);
    cache.get(a, b);
    // Far away: kept.
    cache.roadsChanged(edit(w, g, (rec) => bulldozeRect(w, rec, X0 + 3, Z0 + 72, X0 + 3, Z0 + 72)));
    cache.get(a, b);
    expect(cache.searches).toBe(1);
    // A whole grid away but on the same network: the search never got there, so kept as well.
    cache.roadsChanged(edit(w, g, (rec) => bulldozeRect(w, rec, X0 + 33, Z0 + 36, X0 + 33, Z0 + 36)));
    cache.get(a, b);
    expect(cache.searches).toBe(1);
    // On the route: dropped.
    cache.roadsChanged(edit(w, g, (rec) => bulldozeRect(w, rec, X0, Z0 + 3, X0, Z0 + 3)));
    expect(Array.from(cache.get(a, b)!.path)).toEqual(findPath(g, a, b, { vehicle: 'car' }));
    expect(cache.searches).toBe(2);
  });

  test('a change on a tile beside the searched area drops the entry (a slot\'s moves read the pieces beside it)', () => {
    const w = emptyWorld();
    const lay = (x0: number, z0: number, x1: number, z1: number) => {
      const plan = planRoad(w, { type: 'street', from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' }, { ignoreOwnership: true, free: true });
      expect(plan.ok).toBe(true);
      return plan;
    };
    // One straight street: the search reads exactly its row.
    commitRoad(w, new DeltaRecorder(w), lay(X0, Z0, X0 + 12, Z0));
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0), 0), b = roadKey(tileIdx(X0 + 12, Z0), 0);
    cache.get(a, b);
    // A separate street on the row beside it (not joined): no slot of the row changes, but the rule is
    // conservative and drops the entry; one more row away keeps it.
    cache.roadsChanged(edit(w, g, (rec) => commitRoad(w, rec, lay(X0 + 3, Z0 + 2, X0 + 8, Z0 + 2))));
    cache.get(a, b);
    expect(cache.searches).toBe(1);
    cache.roadsChanged(edit(w, g, (rec) => commitRoad(w, rec, lay(X0 + 3, Z0 + 1, X0 + 8, Z0 + 1))));
    cache.get(a, b);
    expect(cache.searches).toBe(2);
  });

  test('the dropped area reaches the last column of the searched area (the changed tiles\' box is clipped to it)', () => {
    const w = emptyWorld();
    const lay = (x0: number, z0: number, x1: number, z1: number) => {
      const plan = planRoad(w, { type: 'street', from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' }, { ignoreOwnership: true, free: true });
      expect(plan.ok).toBe(true);
      return plan;
    };
    commitRoad(w, new DeltaRecorder(w), lay(X0, Z0, X0 + 12, Z0));
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0), 0), b = roadKey(tileIdx(X0 + 12, Z0), 0);
    cache.get(a, b);
    // A street on the next row starting two columns past the end: kept.
    cache.roadsChanged(edit(w, g, (rec) => commitRoad(w, rec, lay(X0 + 14, Z0 + 1, X0 + 18, Z0 + 1))));
    cache.get(a, b);
    expect(cache.searches).toBe(1);
    // Extended to the column diagonally beside the end (not joined to it): its box covers the end tile.
    cache.roadsChanged(edit(w, g, (rec) => commitRoad(w, rec, lay(X0 + 13, Z0 + 1, X0 + 14, Z0 + 1))));
    cache.get(a, b);
    expect(cache.searches).toBe(2);
  });

  test('more changes than the log holds between asks: the full check keeps and drops the same entries', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 6, 6);
    blockGrid(w, X0, Z0 + 60, 2, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const k = (x: number, z: number) => roadKey(tileIdx(X0 + x, Z0 + z), 0);
    const near: [number, number] = [k(0, 1), k(6, 5)], cut: [number, number] = [k(24, 1), k(30, 5)];
    cache.get(...near);
    cache.get(...cut);
    // Plain tiles of the far grid, bulldozed one per change.
    const far: [number, number][] = [];
    for (const z of [60, 66, 72]) for (let x = 1; x <= 11; x++) if (x !== 6) far.push([x, z]);
    for (const x of [0, 6, 12]) for (let z = 61; z <= 71; z++) if (z !== 66) far.push([x, z]);
    const n = ROUTES.changeLogMax + 8;
    expect(far.length).toBeGreaterThanOrEqual(n);
    for (let i = 0; i < n; i++) {
      // One change in the middle cuts the second route's street.
      const [x, z] = i === 17 ? [24, 3] : far[i];
      cache.roadsChanged(edit(w, g, (rec) => bulldozeRect(w, rec, X0 + x, Z0 + z, X0 + x, Z0 + z)));
    }
    for (const [a, b] of [near, cut]) expect(Array.from(cache.get(a, b)!.path)).toEqual(findPath(g, a, b, { vehicle: 'car' }));
    expect(cache.searches).toBe(3); // the near route kept, the cut one searched again
    expect(cache.dropped).toBe(1);
  });

  test('a graph rebuilt behind its back (version moved) clears the memo', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 2, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0 + 1), 0), b = roadKey(tileIdx(X0 + 6, Z0 + 5), 0);
    cache.get(a, b);
    g.rebuild();
    cache.get(a, b);
    expect(cache.searches).toBe(2);
  });

  test('a change it was not told about, then one it was told about: the memo still clears (versions must follow on)', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 6, 6);
    blockGrid(w, X0, Z0 + 60, 2, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const a = roadKey(tileIdx(X0, Z0 + 1), 0), b = roadKey(tileIdx(X0 + 6, Z0 + 5), 0);
    const before = Array.from(cache.get(a, b)!.path);
    // On the route, not told; then far away, told.
    expect(before).toContain(roadKey(tileIdx(X0 + 2, Z0), 0));
    edit(w, g, (rec) => bulldozeRect(w, rec, X0 + 2, Z0, X0 + 2, Z0));
    cache.roadsChanged(edit(w, g, (rec) => bulldozeRect(w, rec, X0 + 3, Z0 + 72, X0 + 3, Z0 + 72)));
    const fresh = findPath(g, a, b, { vehicle: 'car' });
    expect(fresh).not.toEqual(before);
    expect(Array.from(cache.get(a, b)!.path)).toEqual(fresh);
    expect(cache.searches).toBe(2);
  });

  test('the least recently used entry goes first when the memo is full', () => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 4, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g, 3);
    const k = (x: number, z: number) => roadKey(tileIdx(X0 + x, Z0 + z), 0);
    cache.get(k(0, 1), k(6, 1)); cache.get(k(0, 2), k(6, 2)); cache.get(k(0, 3), k(6, 3));
    cache.get(k(0, 1), k(6, 1)); // refresh the first
    cache.get(k(0, 4), k(6, 4)); // drops the second
    expect(cache.size).toBe(3);
    const before = cache.searches;
    cache.get(k(0, 1), k(6, 1));
    expect(cache.searches).toBe(before);
    cache.get(k(0, 2), k(6, 2));
    expect(cache.searches).toBe(before + 1);
  });

  test.each([1, 2, 3, 4, 5, 6])('random edits (seed %i): every entry equals a fresh search on the current graph', (seed) => {
    const w = emptyWorld();
    blockGrid(w, X0, Z0, 6, 6);
    const g = new RoadGraph(w);
    const cache = new RouteCache(g);
    const rng = new Rng(seed);
    const pairs: [number, number][] = [];
    let checked = 0;
    for (let round = 0; round < 60; round++) {
      // Several edits between reads, of different kinds.
      const edits = 1 + rng.int(3);
      for (let e = 0; e < edits; e++) cache.roadsChanged(randomEdit(w, g, rng));
      // Read some pairs (new and old), not all.
      const keys = keysOf(w);
      for (let q = 0; q < 8 && keys.length > 1; q++) {
        const p: [number, number] = [keys[rng.int(keys.length)], keys[rng.int(keys.length)]];
        if (p[0] !== p[1]) pairs.push(p);
      }
      // What the memo answers (checked against the changes since it was last asked) equals a fresh search.
      for (const [a, b] of pairs) {
        if (rng.next() < 0.5) continue;
        const r = cache.get(a, b);
        expect(r === null ? null : Array.from(r.path), `round ${round}: asked ${a} → ${b}`).toEqual(findPath(g, a, b, { vehicle: 'car' }));
      }
      // Every live entry equals a fresh search now (after checking the whole memo).
      for (const [from, to, path] of cache.entries()) {
        const fresh = findPath(g, from, to, { vehicle: 'car' });
        expect(path === null ? null : Array.from(path), `round ${round}: ${from} → ${to}`).toEqual(fresh);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(cache.searches).toBeLessThan(cache.asks); // the memo did keep entries through edits
  });
});
