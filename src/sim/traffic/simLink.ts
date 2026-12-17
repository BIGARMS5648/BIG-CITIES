// The vehicle simulation's hooks into Sim: a recorder that notes which road keys an edit changed
// (so Sim.onRoadsChanged can rebuild the lane graph and tell the traffic), the road sync itself,
// and the sandbox-only `debug.spawn` command.
import { UtilityRecorder } from '../services/utilities';
import type { CommandResult } from '../protocol';
import type { RoadGraph } from '../roads/graph';
import type { Sim } from '../sim';
import { roadKey, type RoadPiece } from '../types';
import { pickModel } from '../../content/vehicles';
import { KIND_INDEX } from './types';
import type { Traffic } from './vehicles';

/** The Sim's recorder (UtilityRecorder, itself a CityRecorder) that also collects the road keys set or deleted since the last sync. */
export class RoadChangeRecorder extends UtilityRecorder {
  private changed: number[] = [];

  override setRoad(p: RoadPiece): void {
    super.setRoad(p);
    this.changed.push(roadKey(p.idx, p.q));
  }

  override delRoad(key: number): void {
    super.delRoad(key);
    this.changed.push(key);
  }

  /** The changed keys since the last call (possibly repeated), then forgets them. */
  takeRoadChanges(): number[] | null {
    if (this.changed.length === 0) return null;
    const c = this.changed;
    this.changed = [];
    return c;
  }
}

/**
 * After a road edit (from Sim.onRoadsChanged): if road keys changed, rebuilds the lane graph in full (so slot numbering depends only
 * on the road set, which keeps a loaded game identical to the running one) and updates the traffic.
 */
export function syncRoads(rec: RoadChangeRecorder, graph: RoadGraph, traffic: Traffic): void {
  const keys = rec.takeRoadChanges();
  if (!keys) return;
  graph.rebuild();
  traffic.onRoadsChanged(keys);
}

/** `{ t: 'debug.spawn', from, to, kind }`: one vehicle between two road keys (sandbox games only). */
export function debugSpawnCommand(sim: Sim, cmd: { from: number; to: number; kind: string }, commit: boolean): CommandResult {
  const bad: CommandResult = { ok: false, reason: 'err.badCommand' };
  if (!sim.sandbox || typeof cmd.kind !== 'string' || !Object.hasOwn(KIND_INDEX, cmd.kind)) return bad;
  const kind = cmd.kind as keyof typeof KIND_INDEX;
  const g = sim.roads;
  if (!Number.isInteger(cmd.from) || !Number.isInteger(cmd.to) || g.slot(cmd.from) < 0 || g.slot(cmd.to) < 0) {
    return { ok: false, reason: 'err.road.notFound' };
  }
  if (!commit) return { ok: true };
  const model = pickModel(kind, sim.rng);
  const id = sim.traffic.spawn({ from: cmd.from, to: cmd.to, kind, model, purpose: 'debug', origin: 0, dest: 0 });
  return id >= 0 ? { ok: true } : bad;
}
