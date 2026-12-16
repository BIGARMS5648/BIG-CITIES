// Read-only helpers over the road network. These define what "connected" means for every
// later consumer (lane graph, pathfinding, renderer, tools).
import type { World } from '../world';
import * as T from '../types';
import { opposite, roadKey, tileIdx, tileX, tileZ, type Dir, type RoadPiece, type TileIndex } from '../types';

const { DX, DZ, MAP_H, MAP_W, MAX_Q } = T;

/** `reserved` layer values. */
export const RESERVED_ROUNDABOUT = 1;

/**
 * q of the piece's surface at its `side` edge. Flat: q. Ramp: q + ramp on the side `rampDir`,
 * q on the opposite side, NaN on its flanks (a ramp has no edge there and never connects there).
 */
export function edgeHeight(p: RoadPiece, side: Dir): number {
  if (p.ramp === 0) return p.q;
  if (side === p.rampDir) return p.q + p.ramp;
  if (side === opposite(p.rampDir)) return p.q;
  return Number.NaN;
}

/** Whether traffic may leave `p` through `side`. */
export function canExit(p: RoadPiece, side: Dir): boolean {
  return ((p.exits >> side) & 1) === 1;
}

/**
 * The roadKey of the piece connected to `key` through `side`, or -1. Connected means: both
 * pieces have the facing conn bits and their facing edges are at the same height. Direction
 * (exits) is ignored.
 */
export function roadNeighbour(w: World, key: number, side: Dir): number {
  const p = w.roads.get(key);
  if (!p || !((p.conn >> side) & 1)) return -1;
  const x = tileX(p.idx) + DX[side], z = tileZ(p.idx) + DZ[side];
  if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) return -1;
  const h = edgeHeight(p, side);
  if (Number.isNaN(h)) return -1;
  const n = tileIdx(x, z), back = opposite(side);
  // The neighbour's facing edge is at h: flat at h, a ramp whose low edge faces us (q = h), or
  // a ramp whose high edge faces us (q = h - 1 or h - 2).
  for (let q = h; q >= Math.max(0, h - 2); q--) {
    const nk = roadKey(n, q);
    const o = w.roads.get(nk);
    if (o && ((o.conn >> back) & 1) && edgeHeight(o, back) === h) return nk;
  }
  return -1;
}

/** Calls `fn` for every piece stacked at tile `idx`, lowest q first (q = 0..MAX_Q). */
export function forEachRoadAt(w: World, idx: TileIndex, fn: (p: RoadPiece, key: number) => void): void {
  for (let q = 0; q <= MAX_Q; q++) {
    const key = roadKey(idx, q);
    const p = w.roads.get(key);
    if (p) fn(p, key);
  }
}

/** Whether `idx` is the (piece-less, reserved) centre tile of a roundabout. */
export function isRoundaboutCentre(w: World, idx: TileIndex): boolean {
  return w.reserved[idx] === RESERVED_ROUNDABOUT;
}

/** The centre tile of the roundabout whose ring contains `idx`, or -1. */
export function roundaboutCentreOf(w: World, idx: TileIndex): number {
  const x = tileX(idx), z = tileZ(idx);
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dz === 0) continue;
      const cx = x + dx, cz = z + dz;
      if (cx < 0 || cz < 0 || cx >= MAP_W || cz >= MAP_H) continue;
      if (isRoundaboutCentre(w, tileIdx(cx, cz))) return tileIdx(cx, cz);
    }
  }
  return -1;
}
