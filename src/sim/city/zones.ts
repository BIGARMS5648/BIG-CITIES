// Zone painting: the `zone.paint` command and the `zonePlan` query share planZonePaint.
// Rules (design sheet §B): a tile takes a zone when it is owned, dry land, not reserved, without a
// building or road piece (any q), and within ZONING.roadReach tiles (Chebyshev) of a serving road
// piece (see isServingPiece). Painting `Zone.None` erases, except under buildings (those tiles
// are refused and keep their zone). Painting never touches tiles under a building. Zoning is free
// and undoable.
import type { Command, CommandResult } from '../protocol';
import type { Sim } from '../sim';
import type { World } from '../world';
import * as T from '../types';
import { Water, Zone, roadKey, tileIdx } from '../types';
import { ZONING } from '../../content/zones';
import { captureUndo } from '../progress/undo';
import { hasRoadAt, isServingPiece } from './lots';

const { MAP_H, MAP_W } = T;

/** Reason keys of zone.paint (besides err.badCommand); each has a ko and an en string. */
export const ZONE_ERROR_KEYS = ['err.zone.nothing'] as const;

type ZoneRect = { zone: Zone; x0: number; z0: number; x1: number; z1: number };

export interface ZonePlan {
  /** Tile indices whose zone would change, ascending. */
  tiles: number[];
  /** Tiles in the rectangle that would change but are refused by a rule. */
  blocked: number;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const validZone = (z: unknown): z is Zone => isInt(z) && z >= Zone.None && z <= Zone.Office;
export const isZoneRect = (c: ZoneRect): boolean => validZone(c.zone) && [c.x0, c.z0, c.x1, c.z1].every(isInt);

/**
 * Per tile of the clamped rectangle: whether a serving road piece lies within `reach` tiles
 * (Chebyshev). One road probe per tile of the rectangle grown by `reach`, then a 2D prefix sum.
 */
function roadReachMask(w: World, lx: number, lz: number, hx: number, hz: number, reach: number): (x: number, z: number) => boolean {
  const ex0 = Math.max(0, lx - reach), ez0 = Math.max(0, lz - reach);
  const ex1 = Math.min(MAP_W - 1, hx + reach), ez1 = Math.min(MAP_H - 1, hz + reach);
  const ew = ex1 - ex0 + 1, eh = ez1 - ez0 + 1;
  const sum = new Int32Array((ew + 1) * (eh + 1)); // sum[(z + 1) * (ew + 1) + x + 1] = count in [ex0, x] × [ez0, z]
  for (let z = 0; z < eh; z++) {
    let row = 0;
    for (let x = 0; x < ew; x++) {
      const idx = tileIdx(ex0 + x, ez0 + z);
      const p = w.roads.get(roadKey(idx, 2 * w.height[idx]));
      if (p && isServingPiece(w, p)) row++;
      sum[(z + 1) * (ew + 1) + x + 1] = sum[z * (ew + 1) + x + 1] + row;
    }
  }
  return (x, z) => {
    const a0 = Math.max(ex0, x - reach) - ex0, b0 = Math.max(ez0, z - reach) - ez0;
    const a1 = Math.min(ex1, x + reach) - ex0 + 1, b1 = Math.min(ez1, z + reach) - ez0 + 1;
    return sum[b1 * (ew + 1) + a1] - sum[b0 * (ew + 1) + a1] - sum[b1 * (ew + 1) + a0] + sum[b0 * (ew + 1) + a0] > 0;
  };
}

/** Which tiles of the rectangle (inclusive corners, any order, clamped to the map) a paint changes. Pure. */
export function planZonePaint(w: World, r: ZoneRect): ZonePlan {
  const lx = Math.max(0, Math.min(r.x0, r.x1)), hx = Math.min(MAP_W - 1, Math.max(r.x0, r.x1));
  const lz = Math.max(0, Math.min(r.z0, r.z1)), hz = Math.min(MAP_H - 1, Math.max(r.z0, r.z1));
  const tiles: number[] = [];
  let blocked = 0;
  if (lx > hx || lz > hz) return { tiles, blocked };
  const zone = r.zone;
  const near = zone === Zone.None ? null : roadReachMask(w, lx, lz, hx, hz, ZONING.roadReach);
  for (let z = lz; z <= hz; z++) {
    for (let x = lx; x <= hx; x++) {
      const i = tileIdx(x, z);
      if (w.zone[i] === zone) continue;
      const ok = near === null
        ? w.buildingAt[i] === 0
        : w.buildingAt[i] === 0 && w.isOwned(i) && w.water[i] === Water.None && w.reserved[i] === 0
          && !hasRoadAt(w, i) && near(x, z);
      if (ok) tiles.push(i); else blocked++;
    }
  }
  return { tiles, blocked };
}

/** The `zonePlan` query. */
export function zonePlanQuery(sim: Sim, r: ZoneRect): ZonePlan {
  return isZoneRect(r) ? planZonePaint(sim.world, r) : { tiles: [], blocked: 0 };
}

/** The `zone.paint` command: `{ ok, cost: 0, count }`, err.zone.nothing when no tile changes. */
export function zonePaintCommand(sim: Sim, cmd: Extract<Command, { t: 'zone.paint' }>, commit: boolean): CommandResult {
  if (!isZoneRect(cmd)) return { ok: false, reason: 'err.badCommand' };
  const plan = planZonePaint(sim.world, cmd);
  if (!plan.tiles.length) return { ok: false, reason: 'err.zone.nothing' };
  if (commit) {
    const entry = captureUndo(sim.rec, 0, plan.tiles[plan.tiles.length >> 1], () => {
      for (const i of plan.tiles) sim.rec.setLayer('zone', i, cmd.zone);
    });
    sim.history.push(entry);
  }
  return { ok: true, cost: 0, count: plan.tiles.length };
}
