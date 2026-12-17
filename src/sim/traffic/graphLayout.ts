// The road graph's slot layout, saved with the vehicles. After incremental rebuilds a slot depends
// on the edit history (freed slots are reused), and slots order ties in the path search and the
// junction pass; the capacity decides at which later edit the per-slot tables grow. A loaded game
// gets both back (RoadGraph.restoreSlots) to run on identically, also through later edits.
import { KEY_SPACE, type RoadGraph } from '../roads/graph';

/** roadKey of every slot below slotCount (−1 for a free slot). */
export function saveLayout(g: RoadGraph): Int32Array {
  return g.keys.slice(0, g.slotCount);
}

/**
 * Whether `keys` and `capacity` can be a layout: an Int32Array of road keys (−1 for free slots),
 * none twice, and an integer capacity of at least 64 and at least the slots.
 */
export function layoutValid(keys: unknown, capacity: unknown): keys is Int32Array {
  if (!ArrayBuffer.isView(keys) || Object.prototype.toString.call(keys) !== '[object Int32Array]') return false;
  const ks = keys as Int32Array;
  if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < Math.max(64, ks.length) || capacity > KEY_SPACE) return false;
  const seen = new Set<number>();
  for (const k of ks) {
    if (k === -1) continue;
    if (k < 0 || k >= KEY_SPACE || seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}
