// Lots: where a zone building may stand. Pure functions over the world, shared by growth, the
// access check and any preview. A lot is `w` frontage tiles along a ground-level zonable road ×
// `d` tiles deep; `rot` is the side facing that road.
//
// Geometry. The front row starts at its lowest-index tile `f` and runs along +X (rot N or S) or
// +Z (rot E or W); the lot extends away from the road (opposite(rot)) by `d` rows. A building
// stores the footprint's minimum corner (x, z) and its size in its own frame (w = frontage,
// d = depth), so its world size is w × d for rot N/S and d × w for rot E/W.
import type { World } from '../world';
import * as T from '../types';
import { Dir, Water, Zone, opposite, parcelOf, roadKey, tileIdx, tileX, tileZ, type Building, type RoadPiece, type TileIndex } from '../types';
import { ROADS } from '../../content/roads';
import { LOT_SIZES } from '../../content/buildings';
import { roundaboutCentreOf } from '../roads/network';

const { DX, DZ, MAP_H, MAP_W, MAX_Q } = T;

export interface Lot {
  /** Minimum corner of the footprint. */
  x: number;
  z: number;
  /** Frontage and depth (the building's own frame). */
  w: number;
  d: number;
  rot: Dir;
  zone: Zone;
  /** roadKey of the piece in front of the first (lowest-index) frontage tile. */
  access: number;
}

/** Number of road pieces per tile, when the caller keeps one (faster than probing every q). */
export type RoadCount = Uint8Array;

/** Whether tile `idx` holds a road piece at any q. */
export function hasRoadAt(w: World, idx: TileIndex, roads?: RoadCount): boolean {
  if (roads) return roads[idx] !== 0;
  for (let q = 0; q <= MAX_Q; q++) if (w.roads.has(roadKey(idx, q))) return true;
  return false;
}

/**
 * Whether `p` can serve lots and zoning: a flat ground piece (surface on dry land at its tile's
 * level) of a zonable type that is not part of a roundabout ring. Ramps, bridges, tunnels,
 * highways and rings do not serve.
 */
export function isServingPiece(w: World, p: RoadPiece): boolean {
  return p.ramp === 0 && p.q === 2 * w.height[p.idx] && w.water[p.idx] === Water.None
    && ROADS[p.type].zonable && roundaboutCentreOf(w, p.idx) < 0;
}

/** roadKey of the serving piece beside tile `idx` on `side` at terrain `level`, or -1. */
export function servingRoad(w: World, idx: TileIndex, side: Dir, level: number): number {
  const x = tileX(idx) + DX[side], z = tileZ(idx) + DZ[side];
  if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) return -1;
  const n = tileIdx(x, z);
  if (w.height[n] !== level) return -1;
  const key = roadKey(n, 2 * level);
  const p = w.roads.get(key);
  return p && isServingPiece(w, p) ? key : -1;
}

/** World-space size of a lot: [size along X, size along Z]. */
export const lotExtent = (l: { w: number; d: number; rot: Dir }): [number, number] =>
  (l.rot === Dir.N || l.rot === Dir.S ? [l.w, l.d] : [l.d, l.w]);

/** Every tile of a lot or building footprint, in index order. */
export function lotTiles(l: { x: number; z: number; w: number; d: number; rot: Dir }): TileIndex[] {
  const [sx, sz] = lotExtent(l);
  const out: TileIndex[] = [];
  for (let z = l.z; z < l.z + sz; z++) for (let x = l.x; x < l.x + sx; x++) out.push(tileIdx(x, z));
  return out;
}

/** The front row (the tiles facing `rot`), lowest index first. */
export function frontTiles(l: { x: number; z: number; w: number; d: number; rot: Dir }): TileIndex[] {
  const out: TileIndex[] = [];
  for (let k = 0; k < l.w; k++) {
    switch (l.rot) {
      case Dir.N: out.push(tileIdx(l.x + k, l.z)); break;
      case Dir.S: out.push(tileIdx(l.x + k, l.z + l.d - 1)); break;
      case Dir.E: out.push(tileIdx(l.x + l.d - 1, l.z + k)); break;
      default: out.push(tileIdx(l.x, l.z + k)); break;
    }
  }
  return out;
}

/**
 * Whether tile `idx` may be part of a new lot of `zone` at `level`: zoned `zone`, dry land at
 * `level`, owned, not reserved, without road pieces at any q, without a building.
 */
export function lotTileFree(w: World, idx: TileIndex, zone: Zone, level: number, roads?: RoadCount): boolean {
  return w.zone[idx] === zone && w.height[idx] === level && w.water[idx] === Water.None && w.owned[parcelOf(idx)] === 1
    && w.reserved[idx] === 0 && w.buildingAt[idx] === 0 && !hasRoadAt(w, idx, roads);
}

/** Minimum corner of the lot whose first frontage tile is (fx, fz). */
function lotCorner(fx: number, fz: number, rot: Dir, d: number): [number, number] {
  switch (rot) {
    case Dir.N: return [fx, fz];
    case Dir.S: return [fx, fz - d + 1];
    case Dir.E: return [fx - d + 1, fz];
    default: return [fx, fz];
  }
}

/**
 * The lot of frontage `lw` and depth `ld` whose first frontage tile is `f`, facing `rot`, or
 * null when it does not fit: every tile free (lotTileFree, the zone and level of `f`) and every
 * front tile served by a road on side `rot` at that level.
 */
export function fitLot(w: World, f: TileIndex, rot: Dir, lw: number, ld: number, roads?: RoadCount): Lot | null {
  const zone = w.zone[f] as Zone;
  if (zone === Zone.None) return null;
  const level = w.height[f];
  const access = servingRoad(w, f, rot, level);
  if (access < 0) return null;
  const [x, z] = lotCorner(tileX(f), tileZ(f), rot, ld);
  const lot: Lot = { x, z, w: lw, d: ld, rot, zone, access };
  const [sx, sz] = lotExtent(lot);
  if (x < 0 || z < 0 || x + sx > MAP_W || z + sz > MAP_H) return null;
  for (let tz = z; tz < z + sz; tz++) {
    for (let tx = x; tx < x + sx; tx++) if (!lotTileFree(w, tileIdx(tx, tz), zone, level, roads)) return null;
  }
  const front = frontTiles(lot);
  for (let k = 1; k < front.length; k++) if (servingRoad(w, front[k], rot, level) < 0) return null;
  return lot;
}

/**
 * Whether a depth-1 lot would strand a back tile: a tile directly behind one of its front tiles
 * that is zoned the same, free and valid for a lot at the lot's level (lotTileFree) and has no
 * serving road on any of its other three sides, so no lot could ever reach it once this one stands.
 */
export function strandsBackTile(w: World, lot: Lot, roads?: RoadCount): boolean {
  if (lot.d !== 1) return false;
  const back = opposite(lot.rot);
  const front = frontTiles(lot);
  const level = w.height[front[0]];
  for (const f of front) {
    const bx = tileX(f) + DX[back], bz = tileZ(f) + DZ[back];
    if (bx < 0 || bz < 0 || bx >= MAP_W || bz >= MAP_H) continue;
    const b = tileIdx(bx, bz);
    if (!lotTileFree(w, b, lot.zone, level, roads)) continue;
    let served = false;
    for (let side = 0; side < 4 && !served; side++) if (side !== lot.rot && servingRoad(w, b, side as Dir, level) >= 0) served = true;
    if (!served) return true;
  }
  return false;
}

/**
 * The lots that can start at frontage tile `f`: one per lot size of its zone (largest first, deeper
 * first among equal areas), each with the lowest `Dir` that fits (a corner tile facing two roads
 * prefers the lower Dir) and does not strand a back tile (strandsBackTile). When every fitting lot
 * would strand one, the unfiltered lots (lowest fitting Dir per size): building beats building nothing.
 * (With today's table the fallback never triggers: every zone with depth-1 lots also has a 1×2 lot,
 * which fits wherever a depth-1 lot would strand a free back tile. `sizes` exists for that test.)
 */
export function lotCandidates(w: World, f: TileIndex, roads?: RoadCount, sizes = LOT_SIZES[w.zone[f]] ?? []): Lot[] {
  const all: Lot[] = [], kept: Lot[] = [];
  for (const [lw, ld] of sizes) {
    let first: Lot | null = null;
    for (let rot = 0; rot < 4; rot++) {
      const lot = fitLot(w, f, rot as Dir, lw, ld, roads);
      if (!lot) continue;
      first ??= lot;
      if (!strandsBackTile(w, lot, roads)) { kept.push(lot); break; }
    }
    if (first) all.push(first);
  }
  return kept.length ? kept : all;
}

/** Whether any lot can start at frontage tile `f` (lotCandidates is non-empty). */
export function hasLot(w: World, f: TileIndex, roads?: RoadCount): boolean {
  const zone = w.zone[f];
  if (zone === Zone.None || w.buildingAt[f] !== 0) return false;
  for (const [lw, ld] of LOT_SIZES[zone] ?? []) {
    for (let rot = 0; rot < 4; rot++) if (fitLot(w, f, rot as Dir, lw, ld, roads)) return true;
  }
  return false;
}

/** Terrain level of a building's lot. */
export const lotLevel = (w: World, b: Building): number => w.height[tileIdx(b.x, b.z)];

/** Whether the building's `access` is a serving piece in front of one of its front tiles. */
export function accessValid(w: World, b: Building): boolean {
  const level = lotLevel(w, b);
  for (const f of frontTiles(b)) if (servingRoad(w, f, b.rot, level) === b.access) return true;
  return false;
}

/** The serving piece in front of the building's first front tile that has one, or -1 (same `rot`). */
export function relinkAccess(w: World, b: Building): number {
  const level = lotLevel(w, b);
  for (const f of frontTiles(b)) {
    const k = servingRoad(w, f, b.rot, level);
    if (k >= 0) return k;
  }
  return -1;
}
