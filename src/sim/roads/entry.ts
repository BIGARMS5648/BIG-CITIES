// The entry highway: the game's own road along the generator's entry corridor, from the map
// edge to two tiles inside the start parcel. Its map-edge piece is the outside connection.
import type { DeltaRecorder } from '../delta';
import type { World } from '../world';
import * as T from '../types';
import { roadKey, tileIdx, tileX, tileZ } from '../types';
import { commitRoad, planRoad } from './placement';

const { DX, DZ } = T;

/** Lays the entry highway; called once for a new world (not on load). Throws if the corridor cannot hold it. */
export function layEntryHighway(w: World, rec: DeltaRecorder): void {
  const { idx, dir, length } = w.entry;
  const end = tileIdx(tileX(idx) + DX[dir] * (length - 1), tileZ(idx) + DZ[dir] * (length - 1));
  const plan = planRoad(w, { type: 'highway', from: idx, to: end, mode: 'auto' }, { ignoreOwnership: true, free: true });
  if (!plan.ok) {
    const bad = plan.tiles.find((t) => !t.valid);
    const where = bad ? ` at ${tileX(bad.idx)},${tileZ(bad.idx)}` : '';
    throw new Error(`Entry highway cannot be laid on ${w.preset} seed ${w.seed}: ${plan.reason}${where} (map generator bug)`);
  }
  commitRoad(w, rec, plan);
}

/** roadKey of the entry highway's map-edge piece (origin/destination of outside trips), or -1. */
export function outsideConnection(w: World): number {
  const key = roadKey(w.entry.idx, 2 * w.height[w.entry.idx]);
  return w.roads.has(key) ? key : -1;
}
