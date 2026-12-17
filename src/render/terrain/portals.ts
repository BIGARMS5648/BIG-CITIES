// Tunnel portals in cliffs. A tunnel portal (the road piece where a tunnel leaves the hill, see
// roadShape) stands inside the first hill tile, and the cliff of that tile's edge stands in front of
// it. The chunk builder leaves that cliff out in the portal tile's front half (the mouth edge to the
// tile's middle, where the cliff pieces stand) below the portal model's top, so the cliff above the
// opening stays as its lintel. It then lines the opening, so no view passes over or through the model
// into the hollow hill: rock walls at its two sides from the cliff face to the back of the tile, and
// a wall in the tunnel's dark behind the tile (the model's tunnel is open at its back).
import { Color } from 'three';
import type { AssetStore } from '../../assets/store';
import { ROAD_TILES } from '../../content/roadTiles';
import type { WorldDelta } from '../../sim/delta';
import { pieceKind } from '../../sim/roads/pieces';
import { roadShape } from '../../sim/roads/shape';
import { DX, DZ, Dir, LEVEL_H, roadKey, tileIdx, tileX, tileZ } from '../../sim/types';
import type { World } from '../../sim/world';
import { roadPlacements, type RoadPlacement } from '../world/roadPlacements';
import { type CliffFace, faceInset } from './water';

const LH = LEVEL_H;
/** A road key is q × KEY_Q + the tile index (roadKey). */
const KEY_Q = roadKey(0, 1);
/** The lining stands this far outside the portal tile, so the model's own walls draw in front of it. */
const OUT = 0.01;

/** The part of the cliff a portal leaves out: an x/z box (world units) up to world height `top`. */
export interface PortalCut {
  /** The portal's tile. */
  idx: number;
  /** The side its mouth opens to. */
  mouth: Dir;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** World Y of the portal model's top. */
  top: number;
}

/** A wall lining an opening: a side (rock) or the back (the tunnel's dark); four corners (world x, y, z) and the horizontal way it faces. */
export interface PortalWall {
  part: 'side' | 'back';
  pts: [number, number, number][];
  nx: number;
  nz: number;
}

/** Every model a tunnel portal is drawn with (the terrain kit reads their heights). */
export function portalModels(): string[] {
  const ids = new Set<string>();
  for (const row of Object.values(ROAD_TILES)) {
    const m = row['tunnel-portal'].model;
    if (m) ids.add(m);
  }
  return [...ids];
}

/**
 * What the terrain reads from the loaded portal models: each one's height (the cut's top), and the
 * darkest vertex colour among them (the inside of a tunnel; the back wall of an opening).
 */
export function portalLook(assets: Pick<AssetStore, 'has' | 'info' | 'geometry'>): { portals: Map<string, number>; tunnel: Color | undefined } {
  const ids = portalModels().filter((id) => assets.has(id));
  const portals = new Map(ids.map((id) => [id, assets.info(id).size[1]] as const));
  let tunnel: Color | undefined, dark = Infinity;
  for (const id of ids) {
    const c = assets.geometry(id).getAttribute('color');
    if (!c) continue;
    for (let i = 0; i < c.count; i++) {
      const lum = c.getX(i) + c.getY(i) + c.getZ(i);
      if (lum < dark) [tunnel, dark] = [new Color(c.getX(i), c.getY(i), c.getZ(i)), lum];
    }
  }
  return { portals, tunnel };
}

/** The cuts of every tunnel portal in the world; `heights` maps a portal model to its height. */
export function portalCuts(w: World, heights: ReadonlyMap<string, number>): PortalCut[] {
  const out: PortalCut[] = [];
  const placed: RoadPlacement[] = [];
  for (const [key, p] of w.roads) {
    if (p.ramp !== 0 || pieceKind(w, p) !== 'tunnel') continue;
    const { shape, rot: mouth } = roadShape(w, key);
    if (shape !== 'tunnel-portal') continue;
    placed.length = 0;
    roadPlacements(w, key, placed);
    const m = placed[0];
    const h = m ? heights.get(m.id) : undefined;
    if (!m || h === undefined) continue;
    const top = m.y + h * m.scale * (m.sy ?? 1);
    const x = tileX(p.idx), z = tileZ(p.idx), idx = p.idx;
    if (mouth === Dir.N) out.push({ idx, mouth, x0: x, z0: z, x1: x + 1, z1: z + 0.5, top });
    else if (mouth === Dir.S) out.push({ idx, mouth, x0: x, z0: z + 0.5, x1: x + 1, z1: z + 1, top });
    else if (mouth === Dir.E) out.push({ idx, mouth, x0: x + 0.5, z0: z, x1: x + 1, z1: z + 1, top });
    else out.push({ idx, mouth, x0: x, z0: z, x1: x + 0.5, z1: z + 1, top });
  }
  return out;
}

/**
 * The walls lining cut c's opening. Sides, per cliff step it opens: in the planes just outside the
 * portal tile's sides, from the cliff face (leaning back with it, see faceInset) to the tile's back,
 * from the step's foot to the portal's top (or the step's top), facing into the opening. Back: just
 * behind the tile, across both sides, from the lowest foot to the top, facing out of the hill.
 */
export function portalWalls(w: World, c: PortalCut, face: CliffFace): PortalWall[] {
  const x = tileX(c.idx), z = tileZ(c.idx);
  // The mouth edge's middle (m), the way into the hill (i) and the way along the edge (s).
  const ix = -DX[c.mouth], iz = -DZ[c.mouth];
  const sx = iz === 0 ? 0 : 1, sz = iz === 0 ? 1 : 0;
  const mx = x + 0.5 + DX[c.mouth] * 0.5, mz = z + 0.5 + DZ[c.mouth] * 0.5;
  const at = (d: number, s: number, y: number): [number, number, number] => [mx + ix * d + sx * s, y, mz + iz * d + sz * s];
  const lo = w.height[tileIdx(x + DX[c.mouth], z + DZ[c.mouth])], hi = w.height[c.idx];
  const back = 1 + OUT, edge = 0.5 + OUT;
  const out: PortalWall[] = [];
  let bottom = Infinity;
  for (let t = lo + 1; t <= hi; t++) {
    const foot = (t - 1) * LH, y0 = foot - 0.03, y1 = Math.min(c.top, t * LH);
    if (y1 <= foot) break;
    bottom = Math.min(bottom, y0);
    const d0 = faceInset(face, y0, foot, t * LH), d1 = faceInset(face, y1, foot, t * LH);
    for (const side of [-1, 1]) {
      const s = side * edge;
      out.push({ part: 'side', pts: [at(d0, s, y0), at(d1, s, y1), at(back, s, y1), at(back, s, y0)], nx: sx && -side, nz: sz && -side });
    }
  }
  if (out.length) out.push({ part: 'back', pts: [at(back, -edge, bottom), at(back, -edge, c.top), at(back, edge, c.top), at(back, edge, bottom)], nx: -ix || 0, nz: -iz || 0 });
  return out;
}

/**
 * Tiles of the tunnel pieces (below the ground) a delta sets or removes: the portals and their cliff
 * cuts change with them. Read after the World applied the delta (heights are the same either way).
 */
export function tunnelTiles(w: World, d: WorldDelta): number[] {
  const out: number[] = [];
  for (const p of d.roadsSet ?? []) if (p.q < 2 * w.height[p.idx]) out.push(p.idx);
  for (const k of d.roadsDel ?? []) {
    const idx = k % KEY_Q, q = (k - idx) / KEY_Q;
    if (q < 2 * w.height[idx]) out.push(idx);
  }
  return out;
}
