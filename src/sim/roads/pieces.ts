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
  const out = [key], seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    const cur = w.roads.get(out[i])!;
    for (let d = 0; d < 4; d++) {
      if (!((cur.conn >> d) & 1)) continue;
      const n = roadNeighbour(w, out[i], d as Dir);
      if (n === -1 || seen.has(n) || !isStructurePiece(w, w.roads.get(n)!)) continue;
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/**
 * What removing `key` removes: its structure (see structureOf) plus every ramp/bridge/tunnel
 * structure attached to it, which would otherwise be left dangling (e.g. the bridge after the flat
 * tile at its end is removed). Ordinary ground neighbours stay.
 */
export function removalGroup(w: World, key: number): number[] {
  const out = structureOf(w, key), seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    const p = w.roads.get(out[i])!;
    for (let d = 0; d < 4; d++) {
      if (!((p.conn >> d) & 1)) continue;
      const n = roadNeighbour(w, out[i], d as Dir);
      if (n === -1 || seen.has(n) || !isStructurePiece(w, w.roads.get(n)!)) continue;
      for (const k of structureOf(w, n)) if (!seen.has(k)) { seen.add(k); out.push(k); }
    }
  }
  return out;
}

/**
 * Removes the pieces `keys` together with everything removalGroup attaches to them and clears the
 * facing conn/exits bits of the neighbours that stay. A neighbour left with fewer than three
 * connections loses its junction control. Removing a ring tile also frees the roundabout centre.
 * Returns the removed keys.
 */
export function removeRoads(w: World, rec: DeltaRecorder, keys: number[]): number[] {
  const all = new Set<number>();
  const centres: TileIndex[] = [];
  for (const k of keys) {
    if (all.has(k)) continue;
    const ring = ringOf(w, k);
    if (ring && !centres.includes(ring.centre)) centres.push(ring.centre);
    for (const s of removalGroup(w, k)) all.add(s);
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

/**
 * Keys a bulldoze rectangle (inclusive tile corners, any order) removes: ground and bridge pieces
 * on tiles inside it, tunnels only when the whole tunnel is inside, each with its removalGroup;
 * a group with any piece on an unowned parcel is left alone. Pure.
 */
export function collectBulldoze(w: World, x0: number, z0: number, x1: number, z1: number): number[] {
  const lx = Math.max(0, Math.min(x0, x1)), hx = Math.min(MAP_W - 1, Math.max(x0, x1));
  const lz = Math.max(0, Math.min(z0, z1)), hz = Math.min(MAP_H - 1, Math.max(z0, z1));
  const inside = (i: TileIndex) => tileX(i) >= lx && tileX(i) <= hx && tileZ(i) >= lz && tileZ(i) <= hz;
  const out: number[] = [], taken = new Set<number>();
  for (let z = lz; z <= hz; z++) {
    for (let x = lx; x <= hx; x++) {
      forEachRoadAt(w, tileIdx(x, z), (p, key) => {
        if (taken.has(key)) return;
        const group = removalGroup(w, key);
        const pieces = group.map((k) => w.roads.get(k)!);
        if (pieceKind(w, p) === 'tunnel' && !pieces.every((o) => pieceKind(w, o) !== 'tunnel' || inside(o.idx))) return;
        if (!pieces.every((o) => w.isOwned(o.idx))) return;
        for (const k of group) taken.add(k);
        out.push(key);
      });
    }
  }
  return out;
}

/** Removes what collectBulldoze finds; returns the removed keys. */
export function bulldozeRect(w: World, rec: DeltaRecorder, x0: number, z0: number, x1: number, z1: number): number[] {
  const keys = collectBulldoze(w, x0, z0, x1, z1);
  return keys.length ? removeRoads(w, rec, keys) : [];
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
  for (const [k, out] of RING_EDGES) {
    const ringPiece = pieces[k];
    const x = tileX(ringPiece.idx) + DX[out], z = tileZ(ringPiece.idx) + DZ[out];
    const nIdx = tileIdx(x, z), back = opposite(out);
    const arm = w.roads.get(roadKey(nIdx, q));
    if (!arm || arm.ramp !== 0 || pieceKind(w, arm) !== 'ground' || !w.isOwned(nIdx) || roundaboutCentreOf(w, nIdx) >= 0) continue;
    const np = { ...arm, conn: arm.conn | (1 << back) };
    // A one-way arm with no exit is a dead end flowing toward the ring: it enters only.
    // Any other one-way arm flows away from the ring: it is an exit only. Two-way arms are both.
    const flowsIn = ROADS[arm.type].oneWay && arm.exits === 0;
    const flowsOut = ROADS[arm.type].oneWay && !flowsIn;
    if (!flowsOut) np.exits |= 1 << back;
    ringPiece.conn |= 1 << out;
    if (!flowsIn) ringPiece.exits |= 1 << out;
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
