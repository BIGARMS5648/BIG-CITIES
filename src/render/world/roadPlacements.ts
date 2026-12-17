// Road pieces → model placements. The one place that decides what a road piece looks like: the
// built roads (RoadLayer), the previews (GhostLayer via planPlacements) and anything else that
// draws roads go through roadPlacements, so they can never differ. Pure: reads the World only.
//
// Coordinates: a placement is the model's origin in world units (x, z: tile centre for tiles; y: the
// model's origin), rotY a three.js rotation about +Y (−clockwise quarter turns · π/2), scale uniform
// and `sy` an extra vertical stretch.
import { ROAD_FURNITURE, ROAD_LOOK, ROAD_TILES, ROUNDABOUT_TILE } from '../../content/roadTiles';
import { ROADS } from '../../content/roads';
import { RESERVED_ROUNDABOUT, forEachRoadAt, roadNeighbour, roundaboutCentreOf } from '../../sim/roads/network';
import { pieceKind, ringQ, ringTiles, sideCount } from '../../sim/roads/pieces';
import { roadShape } from '../../sim/roads/shape';
import * as T from '../../sim/types';
import { Ctrl, Dir, Water, opposite, rightOf, roadKey, tileIdx, tileX, tileZ, type RoadPiece } from '../../sim/types';
import type { World } from '../../sim/world';

const { DX, DZ, Q_H, LEVEL_H, MAP_W, MAP_H } = T;
const HALF_PI = Math.PI / 2;

export interface RoadPlacement {
  /** Model id. */
  id: string;
  x: number;
  y: number;
  z: number;
  /** Rotation about +Y in radians. */
  rotY: number;
  scale: number;
  /** Vertical stretch on top of `scale` (default 1). */
  sy?: number;
}

/** World Y of the carriageway of a piece at road height q (the vehicle renderer drives on it). */
export function roadSurfaceY(q: number): number {
  return q * Q_H + ROAD_LOOK.lift + ROAD_LOOK.surface;
}

/** rotY of `turns` clockwise quarter turns. */
const rotOf = (turns: number): number => -((turns & 3) * HALF_PI);
/** rotY that turns a model facing `faces` as authored to face `to`. */
const facing = (faces: Dir, to: Dir): number => rotOf(to - faces);

/** Appends the placements of the piece `key` (the piece itself and its furniture) to `out`. */
export function roadPlacements(w: World, key: number, out: RoadPlacement[]): void {
  const p = w.roads.get(key);
  if (!p) return;
  const cx = tileX(p.idx) + 0.5, cz = tileZ(p.idx) + 0.5;

  // A roundabout ring is one 3×3 model at its centre, drawn by the first ring tile.
  const centre = roundaboutCentreOf(w, p.idx);
  if (centre >= 0 && p.q === ringQ(w, centre)) {
    if (ringTiles(centre)[0] === p.idx)
      out.push({ id: ROUNDABOUT_TILE.model, x: tileX(centre) + 0.5, y: roadSurfaceY(p.q) - ROAD_LOOK.surface, z: tileZ(centre) + 0.5, rotY: rotOf(ROUNDABOUT_TILE.rot), scale: 1 });
    return;
  }

  const { shape, rot } = roadShape(w, key);
  const t = ROAD_TILES[p.type][shape];
  if (!t.model) return;
  const sy = t.sy ?? 1;
  const y = roadSurfaceY(p.q) - (t.surface ?? ROAD_LOOK.surface) * sy;
  out.push({ id: t.model, x: cx, y, z: cz, rotY: rotOf(t.rot + rot), scale: 1, ...(t.sy ? { sy } : {}) });
  for (const e of t.extras ?? []) out.push({ id: e.model, x: cx, y, z: cz, rotY: rotOf(e.rot + rot), scale: 1 });

  const ground = w.height[p.idx] * LEVEL_H;
  if (shape === 'bridge') piers(w, p, key, y, ground, out);
  else if (shape === 'ramp1' || shape === 'ramp2') embankment(p, ground, out);
  else if (shape !== 'tunnel' && shape !== 'tunnel-portal') abutment(w, p, ground, out);
  if (shape === 'straight' && (p.type === 'street' || p.type === 'oneway')) streetLight(p, cx, cz, out);
  if ((shape === 'straight' || shape === 'bridge') && ROADS[p.type].oneWay) arrows(w, p, key, cx, cz, out);
  if ((shape === 'tee' || shape === 'cross') && p.ctrl !== Ctrl.None) junctionPosts(p, cx, cz, out);
}

/** Stacked pier segments under a bridge deck: both ends of a run and every n-th tile, none over another road. */
function piers(w: World, p: RoadPiece, key: number, frameY: number, ground: number, out: RoadPlacement[]): void {
  let others = 0;
  forEachRoadAt(w, p.idx, () => others++);
  if (others > 1) return;
  const alongX = (p.conn & (1 << Dir.E)) !== 0;
  const along = alongX ? tileX(p.idx) : tileZ(p.idx);
  let end = false;
  for (let d = 0; d < 4; d++) {
    if (!((p.conn >> d) & 1)) continue;
    const n = roadNeighbour(w, key, d as Dir);
    const np = n === -1 ? undefined : w.roads.get(n);
    if (!np || np.ramp !== 0 || pieceKind(w, np) !== 'bridge') end = true;
  }
  if (!end && along % ROAD_LOOK.pillarEvery !== 0) return;
  const floor = w.water[p.idx] !== Water.None ? ground - ROAD_LOOK.pillarBelowWater : ground;
  // The frame's own origin carries the z-fight lift: a deck whose frame stands on the floor needs none.
  const n = Math.ceil((frameY - ROAD_LOOK.lift - floor) / ROAD_LOOK.pillarStep - 1e-3);
  const x = tileX(p.idx) + 0.5, z = tileZ(p.idx) + 0.5;
  for (let i = 1; i <= n; i++) out.push({ id: ROAD_FURNITURE.pillar.model, x, y: frameY - i * ROAD_LOOK.pillarStep, z, rotY: 0, scale: 1 });
}

/** Fill blocks (one per q step) between the ground and a ramp that starts above it. */
function embankment(p: RoadPiece, ground: number, out: RoadPlacement[]): void {
  const gq = Math.round(ground / Q_H);
  const x = tileX(p.idx) + 0.5, z = tileZ(p.idx) + 0.5;
  for (let q = gq; q < p.q; q++) out.push({ id: ROAD_FURNITURE.fill.model, x, y: q * Q_H + ROAD_LOOK.lift, z, rotY: 0, scale: 1 });
}

/**
 * Fill blocks under a ground tile whose road continues onto a lower tile (the top of a ramp, the end of
 * a bridge): they close the cliff under the road's edge, from the lower tile's ground up to this one.
 */
function abutment(w: World, p: RoadPiece, ground: number, out: RoadPlacement[]): void {
  const top = Math.min(p.q, Math.round(ground / Q_H));
  let lowest = w.height[p.idx];
  const x0 = tileX(p.idx), z0 = tileZ(p.idx);
  for (let d = 0; d < 4; d++) {
    if (!((p.conn >> d) & 1)) continue;
    const nx = x0 + DX[d], nz = z0 + DZ[d];
    if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H) lowest = Math.min(lowest, w.height[tileIdx(nx, nz)]);
  }
  const low = Math.round((lowest * LEVEL_H) / Q_H);
  for (let q = low; q < top; q++) out.push({ id: ROAD_FURNITURE.fill.model, x: x0 + 0.5, y: q * Q_H + ROAD_LOOK.lift, z: z0 + 0.5, rotY: 0, scale: 1 });
}

/** A street light on every n-th tile along a straight street, sides alternating, its arm over the road. */
function streetLight(p: RoadPiece, cx: number, cz: number, out: RoadPlacement[]): void {
  const alongX = (p.conn & (1 << Dir.E)) !== 0;
  const along = alongX ? tileX(p.idx) : tileZ(p.idx);
  const every = ROAD_LOOK.lightEvery;
  if (along % every !== 0) return;
  const flip = (Math.floor(along / every) & 1) === 1;
  const side: Dir = alongX ? (flip ? Dir.S : Dir.N) : flip ? Dir.W : Dir.E;
  const r = ROAD_LOOK.lightInset;
  out.push({
    id: ROAD_FURNITURE.light.model, x: cx + DX[side] * r, y: roadSurfaceY(p.q) - ROAD_LOOK.surface, z: cz + DZ[side] * r,
    rotY: facing(ROAD_FURNITURE.light.faces, opposite(side)), scale: 1,
  });
}

/** One-way arrows, one per lane, on every n-th tile and on the tile after a junction. */
function arrows(w: World, p: RoadPiece, key: number, cx: number, cz: number, out: RoadPlacement[]): void {
  if (sideCount(p.exits) !== 1) return;
  const d = (31 - Math.clz32(p.exits)) as Dir;
  const along = d === Dir.E || d === Dir.W ? tileX(p.idx) : tileZ(p.idx);
  let afterJunction = false;
  const back = roadNeighbour(w, key, opposite(d));
  if (back !== -1) afterJunction = sideCount(w.roads.get(back)!.conn) >= 3;
  if (!afterJunction && along % ROAD_LOOK.arrowEvery !== 0) return;
  const r = rightOf(d), y = roadSurfaceY(p.q) + ROAD_LOOK.arrowLift;
  for (const o of ROADS[p.type].laneOffsets)
    out.push({ id: ROAD_FURNITURE.arrow.model, x: cx + DX[r] * o, y, z: cz + DZ[r] * o, rotY: facing(ROAD_FURNITURE.arrow.faces, d), scale: ROAD_LOOK.arrowScale, sy: ROAD_LOOK.arrowFlat });
}

/** The junction furniture of piece `p` for its control (`p.ctrl`): traffic lights or stop signs; none without a control. */
export function controlPlacements(p: RoadPiece): RoadPlacement[] {
  const out: RoadPlacement[] = [];
  if (p.ctrl !== Ctrl.None) junctionPosts(p, tileX(p.idx) + 0.5, tileZ(p.idx) + 0.5, out);
  return out;
}

/** Traffic lights or stop signs at the kerb corner right of each approach, facing the approaching driver. */
function junctionPosts(p: RoadPiece, cx: number, cz: number, out: RoadPlacement[]): void {
  const post = p.ctrl === Ctrl.Signal ? ROAD_FURNITURE.signal : ROAD_FURNITURE.stop;
  const a = ROAD_LOOK.postInset, y = roadSurfaceY(p.q) - ROAD_LOOK.surface;
  for (let s = 0; s < 4; s++) {
    if (!((p.conn >> s) & 1)) continue;
    if (p.ctrl === Ctrl.StopNS && s !== Dir.N && s !== Dir.S) continue;
    if (p.ctrl === Ctrl.StopEW && s !== Dir.E && s !== Dir.W) continue;
    const r = rightOf(opposite(s as Dir));
    out.push({ id: post.model, x: cx + a * (DX[s] + DX[r]), y, z: cz + a * (DZ[s] + DZ[r]), rotY: facing(post.faces, s as Dir), scale: 1 });
  }
}

/**
 * `base` with `over` laid on top, read-only (`over` = pieces that are planned, not built). Every read
 * (get, has, size, iteration) sees both; every write throws, so code handed the planned view can
 * neither change the world nor silently read a half-empty map.
 */
class OverlayRoads extends Map<number, RoadPiece> {
  constructor(private readonly base: ReadonlyMap<number, RoadPiece>, private readonly over: ReadonlyMap<number, RoadPiece>) {
    super();
  }
  override get(k: number): RoadPiece | undefined {
    return this.over.get(k) ?? this.base.get(k);
  }
  override has(k: number): boolean {
    return this.over.has(k) || this.base.has(k);
  }
  override get size(): number {
    let n = this.base.size;
    for (const k of this.over.keys()) if (!this.base.has(k)) n++;
    return n;
  }
  override *entries(): MapIterator<[number, RoadPiece]> {
    for (const [k, p] of this.base) yield [k, this.over.get(k) ?? p];
    for (const e of this.over) if (!this.base.has(e[0])) yield e;
  }
  override *keys(): MapIterator<number> {
    for (const [k] of this.entries()) yield k;
  }
  override *values(): MapIterator<RoadPiece> {
    for (const [, p] of this.entries()) yield p;
  }
  override [Symbol.iterator](): MapIterator<[number, RoadPiece]> {
    return this.entries();
  }
  override forEach(fn: (p: RoadPiece, k: number, map: Map<number, RoadPiece>) => void, thisArg?: unknown): void {
    for (const [k, p] of this.entries()) fn.call(thisArg, p, k, this);
  }
  override set(): this {
    throw new Error('plannedWorld: the planned view is read-only');
  }
  override delete(): boolean {
    throw new Error('plannedWorld: the planned view is read-only');
  }
  override clear(): void {
    throw new Error('plannedWorld: the planned view is read-only');
  }
}

export interface PlanView {
  /** The centre tile of a planned roundabout: the view marks it reserved, as commitRoundabout does. */
  roundaboutCentre?: number;
}

/**
 * A view of `w` with `pieces` built (and, for a roundabout plan, its centre reserved). Shares
 * everything else with `w`; its roads map is read-only.
 */
export function plannedWorld(w: World, pieces: readonly RoadPiece[], opts: PlanView = {}): World {
  const view = Object.create(w) as World;
  view.roads = new OverlayRoads(w.roads, new Map(pieces.map((p) => [roadKey(p.idx, p.q), p])));
  if (opts.roundaboutCentre !== undefined) {
    view.reserved = w.reserved.slice();
    view.reserved[opts.roundaboutCentre] = RESERVED_ROUNDABOUT;
  }
  return view;
}

/**
 * Placements of pieces that are not in the world yet (e.g. a planRoad result's pieces), each drawn
 * as if they were built: exactly what roadPlacements gives once they are committed. Leaves `w` alone.
 */
export function planPlacements(w: World, pieces: readonly RoadPiece[], opts: PlanView = {}): { piece: RoadPiece; placements: RoadPlacement[] }[] {
  const view = plannedWorld(w, pieces, opts);
  return pieces.map((piece) => {
    const placements: RoadPlacement[] = [];
    roadPlacements(view, roadKey(piece.idx, piece.q), placements);
    return { piece, placements };
  });
}
