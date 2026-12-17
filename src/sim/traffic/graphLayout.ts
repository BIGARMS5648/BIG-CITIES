// The road graph's slot layout, saved with the vehicles. After incremental rebuilds a slot depends
// on the edit history (freed slots are reused), and slots order ties in the path search and the
// junction pass, so a loaded game must get back the very same layout to run on identically.
// RoadGraph has no API for that; restoreLayout sets its slot table through its private fields
// (count, free, slotOfKey, keys) and then re-derives every piece with a keyed rebuild, which keeps
// all slots. A `RoadGraph.restoreSlots(keys)` method would be the cleaner home for this.
import type { RoadGraph } from '../roads/graph';
import type { World } from '../world';

interface GraphSlots {
  count: number;
  free: number[];
  slotOfKey: Int32Array;
  keys: Int32Array;
  ensureCapacity(n: number): void;
}

/** roadKey of every slot below slotCount (−1 for a free slot). */
export function saveLayout(g: RoadGraph): Int32Array {
  return g.keys.slice(0, g.slotCount);
}

/** Whether `keys` can be a layout: an Int32Array of road keys (−1 for free slots), none twice. */
export function layoutValid(keys: unknown): keys is Int32Array {
  if (!ArrayBuffer.isView(keys) || Object.prototype.toString.call(keys) !== '[object Int32Array]') return false;
  const seen = new Set<number>();
  for (const k of keys as Int32Array) {
    if (k === -1) continue;
    if (k < 0 || seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

/**
 * Gives `g` the slot layout `keys` (checked with layoutValid) and re-derives every piece. Keys
 * without a piece in the world become free slots; pieces the layout lacks (written to the world
 * without a road edit reaching the graph) then take the lowest free slots, as an edit would give them.
 */
export function restoreLayout(g: RoadGraph, w: World, keys: Int32Array): void {
  const gs = g as unknown as GraphSlots;
  for (let s = 0; s < gs.count; s++) if (gs.keys[s] >= 0) gs.slotOfKey[gs.keys[s]] = -1;
  gs.ensureCapacity(keys.length);
  gs.keys.fill(-1);
  gs.free = [];
  const all: number[] = [];
  for (let s = 0; s < keys.length; s++) {
    const k = keys[s] >= 0 && w.roads.has(keys[s]) ? keys[s] : -1;
    gs.keys[s] = k;
    if (k >= 0) { gs.slotOfKey[k] = s; all.push(k); } else gs.free.push(s);
  }
  gs.count = keys.length;
  for (const k of w.roads.keys()) if (gs.slotOfKey[k] < 0) all.push(k);
  g.rebuild(all);
}
