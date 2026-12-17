// The road piece model on the world: what a piece is (ground, bridge, tunnel), which pieces
// form one structure, removing pieces, and the 3×3 roundabout.
import type { DeltaRecorder } from '../delta';
import type { World } from '../world';
import * as T from '../types';
import {
  Ctrl, Dir, Feature, Water, Zone, opposite, roadKey, tileIdx, tileX, tileZ,
  type RoadPiece, type TileIndex,
} from '../types';
import { ROADS, ROUNDABOUT_COST_MULT } from '../../content/roads';
import { RESERVED_ROUNDABOUT, forEachRoadAt, roadNeighbour, roundaboutCentreOf } from './network';

const { DX, DZ, MAP_H, MAP_W } = T;

export type PieceKind = 'ground' | 'bridge' | 'tunnel';

/** Number of set bits in a 4-bit Dir mask. */
export function sideCount(mask: number): number {
  return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1) + ((mask >> 3) & 1);
}

/** Whether `mask` is exactly two opposite sides (N+S or E+W). */
export const isStraightMask = (mask: number): boolean => mask === 0b0101 || mask === 0b1010;

/**
 * Where a piece sits relative to the terrain of its tile (derived, never stored):
 * `ground` when its surface is at ground level (a ramp whose low or high edge is at ground level
 * counts), `bridge` when above ground or over water, `tunnel` when below ground.
 */
export function pieceKind(w: World, p: RoadPiece): PieceKind {
  const g = 2 * w.height[p.idx];
  if (p.ramp === 0) {
    if (p.q > g || (p.q === g && w.water[p.idx] !== Water.None)) return 'bridge';
    return p.q === g ? 'ground' : 'tunnel';
  }
  if (p.q === g || p.q + p.ramp === g) return 'ground';
  return p.q > g ? 'bridge' : 'tunnel';
}

/** The q range a piece sweeps: [q, q + ramp]. */
export function pieceSpan(p: { q: number; ramp: number }): [number, number] {
  return [p.q, p.q + p.ramp];
}

/** Vertical gap between two swept q ranges (negative when they overlap). */
export function spanGap(a: { q: number; ramp: number }, b: { q: number; ramp: number }): number {
  return Math.max(a.q - (b.q + b.ramp), b.q - (a.q + a.ramp));
}

/** Minimum vertical gap between two pieces at the same tile (one terrain level). */
export const MIN_CLEARANCE = 2;

/** Ramps, bridges and tunnels: straight-only pieces that belong to a larger structure. */
export function isStructurePiece(w: World, p: RoadPiece): boolean {
  return p.ramp !== 0 || pieceKind(w, p) !== 'ground';
}

/** The eight ring tiles of a roundabout around `centre`, in driving order (W edge → SW → S → … → NW). */
export function ringTiles(centre: TileIndex): TileIndex[] {
  const x = tileX(centre), z = tileZ(centre);
  return [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]].map(([dx, dz]) => tileIdx(x + dx, z + dz));
}

/** The q of a roundabout's ring (its tiles are flat ground at the centre's level). */
export const ringQ = (w: World, centre: TileIndex): number => 2 * w.height[centre];

/** Keys of the ring pieces of the roundabout that `key` belongs to, or null. */
function ringOf(w: World, key: number): { centre: TileIndex; keys: number[] } | null {
  const p = w.roads.get(key);
  if (!p) return null;
  const centre = roundaboutCentreOf(w, p.idx);
  if (centre < 0 || p.q !== ringQ(w, centre)) return null;
  const q = ringQ(w, centre);
  return { centre, keys: ringTiles(centre).map((i) => roadKey(i, q)).filter((k) => w.roads.has(k)) };
}

/**
 * Every key of the structure `key` belongs to: a whole roundabout ring; or the contiguous run of
 * ramps, bridge and tunnel pieces (e.g. a ramp pair, a bridge with its approach ramps, an elevated
 * road, a tunnel); or just `key` for an ordinary ground piece. Empty if there is no piece.
 */
export function structureOf(w: World, key: number): number[] {
  const p = w.roads.get(key);
  if (!p) return [];
  const ring = ringOf(w, key);
  if (ring) return ring.keys;
  if (!isStructurePiece(w, p)) return [key];
  const found = [key], seen = new Set(found);
  for (let i = 0; i < found.length; i++) {
    const cur = w.roads.get(found[i])!;
    for (let d = 0; d < 4; d++) {
      if (!((cur.conn >> d) & 1)) continue;
      const n = roadNeighbour(w, found[i], d as Dir);
      if (n === -1 || seen.has(n) || !isStructurePiece(w, w.roads.get(n)!)) continue;
      seen.add(n);
      found.push(n);
    }
  }
  return found;
}

/**
 * The ramp/bridge/tunnel structures attached to the ground piece `key` (each as its key list).
 * Removing `key` alone would leave each of them with a dangling end: `key` is their anchor.
 */
export function attachedStructures(w: World, key: number): number[][] {
  const p = w.roads.get(key);
  if (!p || isStructurePiece(w, p)) return [];
  const out: number[][] = [];
  for (let d = 0; d < 4; d++) {
    if (!((p.conn >> d) & 1)) continue;
    const n = roadNeighbour(w, key, d as Dir);
    if (n !== -1 && isStructurePiece(w, w.roads.get(n)!)) out.push(structureOf(w, n));
  }
  return out;
}

/**
 * Removes the pieces `keys`, each with its whole structure (see structureOf: a tile of a ramp pair,
 * bridge or tunnel takes the whole structure, a ring tile the whole roundabout and its centre
 * reservation), and clears the facing conn/exits bits of the neighbours that stay. A neighbour left
 * with fewer than three connections loses its junction control. Returns the removed keys.
 * Callers removing a ground anchor also remove its attachedStructures (planBulldoze does).
 */
export function removeRoads(w: World, rec: DeltaRecorder, keys: number[]): number[] {
  const all = new Set<number>();
  const centres: TileIndex[] = [];
  for (const k of keys) {
    if (all.has(k)) continue;
    const ring = ringOf(w, k);
    if (ring && !centres.includes(ring.centre)) centres.push(ring.centre);
    for (const s of structureOf(w, k)) all.add(s);
  }
  const changed = new Map<number, RoadPiece>();
  for (const k of all) {
    const p = w.roads.get(k)!;
    for (let d = 0; d < 4; d++) {
      if (!((p.conn >> d) & 1)) continue;
      const n = roadNeighbour(w, k, d as Dir);
      if (n === -1 || all.has(n)) continue;
      const np = changed.get(n) ?? { ...w.roads.get(n)! };
      const bit = 1 << opposite(d as Dir);
      np.conn &= ~bit;
      np.exits &= ~bit;
      if (sideCount(np.conn) < 3) np.ctrl = Ctrl.None;
      changed.set(n, np);
    }
  }
  for (const k of all) rec.delRoad(k);
  for (const np of changed.values()) rec.setRoad(np);
  for (const c of centres) rec.setLayer('reserved', c, 0);
  return [...all];
}

/** What a bulldoze rectangle removes (every key, structures included) and what it protects. */
export interface BulldozePlan {
  remove: number[];
  /** Pieces in the rectangle that stay: `err.bulldoze.anchored` or `err.road.unowned`. */
  kept: { key: number; reason: string }[];
  /** Zone buildings whose lot intersects the rectangle (removed whole), ascending ids. */
  buildings: number[];
  /** Bulldozing refunds nothing and costs nothing. */
  cost: number;
}

/**
 * Plans a bulldoze rectangle (inclusive tile corners, any order). Never removes what the rectangle
 * did not touch, and never leaves a structure dangling:
 * - a structure (ramp pair, bridge run with its ramps, elevated road, roundabout) goes as a whole
 *   when the rectangle holds one of its tiles; a tunnel only when both portals are inside;
 * - a ground piece (or a whole roundabout) goes, unless it anchors a structure that does not go:
 *   then it is kept (anchored);
 * - anything with a piece on an unowned parcel is kept (unowned);
 * - every zone building with a lot tile in the rectangle goes whole (zones stay). Pure.
 */
export function planBulldoze(w: World, x0: number, z0: number, x1: number, z1: number): BulldozePlan {
  const lx = Math.max(0, Math.min(x0, x1)), hx = Math.min(MAP_W - 1, Math.max(x0, x1));
  const lz = Math.max(0, Math.min(z0, z1)), hz = Math.min(MAP_H - 1, Math.max(z0, z1));
  const inside = (i: TileIndex) => tileX(i) >= lx && tileX(i) <= hx && tileZ(i) >= lz && tileZ(i) <= hz;
  const owned = (keys: number[]) => keys.every((k) => w.isOwned(w.roads.get(k)!.idx));
  const remove = new Set<number>(), seen = new Set<number>(), grounds: number[][] = [];
  const kept: { key: number; reason: string }[] = [];
  const buildings = new Set<number>();
  for (let z = lz; z <= hz; z++) for (let x = lx; x <= hx; x++) if (w.buildingAt[tileIdx(x, z)]) buildings.add(w.buildingAt[tileIdx(x, z)]);
  // Structures first: whether a ground piece may go depends on them.
  for (let z = lz; z <= hz; z++) {
    for (let x = lx; x <= hx; x++) {
      forEachRoadAt(w, tileIdx(x, z), (p, key) => {
        if (seen.has(key)) return;
        const group = structureOf(w, key);
        for (const k of group) seen.add(k);
        if (!isStructurePiece(w, p)) { grounds.push(group); return; } // a ground piece or a whole roundabout
        const tunnel = group.map((k) => w.roads.get(k)!).filter((o) => pieceKind(w, o) === 'tunnel');
        if (tunnel.length && !tunnel.every((o) => inside(o.idx))) return; // only both portals inside
        if (!owned(group)) { kept.push({ key, reason: 'err.road.unowned' }); return; }
        for (const k of group) remove.add(k);
      });
    }
  }
  for (const group of grounds) {
    const key = group[0];
    if (!owned(group)) { kept.push({ key, reason: 'err.road.unowned' }); continue; }
    const free = group.every((g) => attachedStructures(w, g).every((s) => s.every((k) => remove.has(k))));
    if (free) for (const k of group) remove.add(k);
    else kept.push({ key, reason: 'err.bulldoze.anchored' });
  }
  return { remove: [...remove], kept, buildings: [...buildings].sort((a, b) => a - b), cost: 0 };
}

/** Removes what planBulldoze finds; returns the removed keys. */
export function bulldozeRect(w: World, rec: DeltaRecorder, x0: number, z0: number, x1: number, z1: number): number[] {
  const { remove } = planBulldoze(w, x0, z0, x1, z1);
  return remove.length ? removeRoads(w, rec, remove) : [];
}

export interface RoundaboutPlan {
  ok: boolean;
  /** i18n key when not ok. */
  reason?: string;
  cost: number;
  centre: TileIndex;
  /** Final state of every piece the roundabout creates (ring) or changes (arms outside it). */
  pieces: RoadPiece[];
}

/** Ring pieces in driving order (see ringTiles): conn of each, and its exit to the next ring tile. */
const RING_CONN = [
  [Dir.N, Dir.S], [Dir.N, Dir.E], [Dir.W, Dir.E], [Dir.W, Dir.N], [Dir.S, Dir.N], [Dir.S, Dir.W], [Dir.E, Dir.W], [Dir.E, Dir.S],
] as const; // [from previous, to next]
/** Ring index of each edge-middle tile and its outward side. */
const RING_EDGES: readonly [number, Dir][] = [[0, Dir.W], [2, Dir.S], [4, Dir.E], [6, Dir.N]];

/** The outward side of ring tile `idx` if it is the edge middle of a roundabout, else -1. */
export function ringOutward(w: World, idx: TileIndex): Dir | -1 {
  const c = roundaboutCentreOf(w, idx);
  if (c < 0) return -1;
  const dx = tileX(idx) - tileX(c), dz = tileZ(idx) - tileZ(c);
  if (dx !== 0 && dz !== 0) return -1;
  return dx < 0 ? Dir.W : dx > 0 ? Dir.E : dz < 0 ? Dir.N : Dir.S;
}

/**
 * Plans a 3×3 roundabout centred on `centre`: all nine tiles inside the map, owned, flat ground at
 * one level, without buildings, reservations, water or road pieces near ground level. Eight
 * `oneway` ring pieces circulate counter-clockwise seen from above (W edge → S → E → N);
 * existing flat ground roads touching an edge middle from outside become arms. Pure.
 */
export function planRoundabout(w: World, centre: TileIndex, opts: { free?: boolean } = {}): RoundaboutPlan {
  const fail = (reason: string): RoundaboutPlan => ({ ok: false, reason, cost: 0, centre, pieces: [] });
  if (!Number.isInteger(centre) || centre < 0 || centre >= MAP_W * MAP_H) return fail('err.road.outOfMap');
  const cx = tileX(centre), cz = tileZ(centre);
  if (cx < 1 || cz < 1 || cx > MAP_W - 2 || cz > MAP_H - 2) return fail('err.road.outOfMap');
  const q = ringQ(w, centre);
  const ring = ringTiles(centre);
  for (const i of [...ring, centre].sort((a, b) => a - b)) {
    if (!w.isOwned(i)) return fail('err.road.unowned');
    if (w.buildingAt[i] !== 0 || w.reserved[i] !== 0) return fail('err.road.building');
    if (w.water[i] !== Water.None) return fail('err.road.water');
    if (2 * w.height[i] !== q) return fail('err.road.tooSteep');
    let clash = false;
    forEachRoadAt(w, i, (p) => { if (spanGap(p, { q, ramp: 0 }) < MIN_CLEARANCE) clash = true; });
    if (clash) return fail('err.road.clearance');
  }
  const pieces: RoadPiece[] = ring.map((idx, k) => {
    const [prev, next] = RING_CONN[k];
    return { idx, q, type: 'oneway', conn: (1 << prev) | (1 << next), exits: 1 << next, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None };
  });
  for (const [k, outSide] of RING_EDGES) {
    const ringPiece = pieces[k];
    const x = tileX(ringPiece.idx) + DX[outSide], z = tileZ(ringPiece.idx) + DZ[outSide];
    const nIdx = tileIdx(x, z), back = opposite(outSide);
    const arm = w.roads.get(roadKey(nIdx, q));
    if (!arm || arm.ramp !== 0 || pieceKind(w, arm) !== 'ground' || !w.isOwned(nIdx) || roundaboutCentreOf(w, nIdx) >= 0) continue;
    const np = { ...arm, conn: arm.conn | (1 << back) };
    // A one-way arm with no exit is a dead end flowing toward the ring: it enters only.
    // Any other one-way arm flows away from the ring: it is an exit only. Two-way arms are both.
    const flowsIn = ROADS[arm.type].oneWay && arm.exits === 0;
    const flowsOut = ROADS[arm.type].oneWay && !flowsIn;
    if (!flowsOut) np.exits |= 1 << back;
    ringPiece.conn |= 1 << outSide;
    if (!flowsIn) ringPiece.exits |= 1 << outSide;
    pieces.push(np);
  }
  const cost = opts.free ? 0 : 8 * ROADS.oneway.cost * ROUNDABOUT_COST_MULT;
  return { ok: true, cost, centre, pieces };
}

/** Applies a valid roundabout plan: ring and arm pieces, the centre reservation, cleared surface. */
export function commitRoundabout(_w: World, rec: DeltaRecorder, plan: RoundaboutPlan): void {
  if (!plan.ok) throw new Error(`commitRoundabout: plan is not valid (${plan.reason})`);
  for (const p of plan.pieces) rec.setRoad(p);
  for (const i of [...ringTiles(plan.centre), plan.centre]) {
    rec.setLayer('feature', i, Feature.None);
    rec.setLayer('zone', i, Zone.None);
  }
  rec.setLayer('reserved', plan.centre, RESERVED_ROUNDABOUT);
}
