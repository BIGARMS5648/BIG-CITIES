// Road previews: translucent, tinted copies of the same models the built roads use (placements come
// from roadPlacements / planPlacements, so a preview always looks like what gets built), in their own
// colours where the style says so. Tints are code (an allowed exception); each style's colour, glow,
// opacity and use of the models' own colours are data (GHOST_LOOK).
// Usage per change: clear(), add()/addTile() (or ghostRoadPlan/ghostBulldoze), commit().
import { Color, Group, MeshStandardMaterial } from 'three';
import type { AssetStore } from '../../assets/store';
import { GHOST_LOOK } from '../../content/palette';
import { GHOST_TILE_MODEL, ROAD_LOOK, roadTileModels } from '../../content/roadTiles';
import { forEachRoadAt } from '../../sim/roads/network';
import { pieceKind, type BulldozePlan } from '../../sim/roads/pieces';
import type { RoadPlan } from '../../sim/roads/placement';
import { Ctrl, Dir, LEVEL_H, roadKey, tileX, tileZ, Water, type RoadPiece } from '../../sim/types';
import type { World } from '../../sim/world';
import type { RenderLayer } from '../renderer';
import { WATER_DEPTH } from '../terrain/water';
import { PlacementBatch } from './placementBatch';
import { roadGeometry } from './roadModels';
import { planPlacements, roadPlacements, roadSurfaceY, type RoadPlacement } from './roadPlacements';

/** Preview styles (GHOST_LOOK): ok, bad (will not be built), fail (a failing tile), deny (refused as a whole), remove (bulldoze), under (footprint). */
export type GhostTint = keyof typeof GHOST_LOOK;
const TINTS = Object.keys(GHOST_LOOK) as GhostTint[];

/** Previews draw over everything else that is transparent at the same depth; `onTop` styles after them. */
const GHOST_RENDER_ORDER = 10;

export class GhostLayer implements RenderLayer {
  readonly object = new Group();
  private readonly batches = new Map<GhostTint, PlacementBatch>();
  private readonly live = new Map<GhostTint, number[]>();
  private readonly showing = new Map<GhostTint, RoadPlacement[]>();
  private pending: { p: RoadPlacement; tint: GhostTint }[] = [];
  private readonly ids: string[];

  constructor(assets: AssetStore) {
    this.ids = [...roadTileModels(), GHOST_TILE_MODEL];
    const geos = new Map(this.ids.map((id) => [id, roadGeometry(assets, id)] as const));
    for (const tint of TINTS) {
      const look = GHOST_LOOK[tint];
      const color = new Color(look.tint);
      const mat = new MeshStandardMaterial({
        color, vertexColors: look.own, emissive: color, emissiveIntensity: look.glow, transparent: true, opacity: look.opacity,
        depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, roughness: 0.9, metalness: 0,
      });
      const batch = new PlacementBatch(geos, 64, mat);
      const mesh = batch.mesh;
      mesh.name = `road-ghost-${tint}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = GHOST_RENDER_ORDER + (look.onTop ? 1 : 0);
      this.batches.set(tint, batch);
      this.live.set(tint, []);
      this.showing.set(tint, []);
      this.object.add(mesh);
    }
  }

  /** Model ids a preview may show. */
  models(): readonly string[] {
    return this.ids;
  }

  clear(): void {
    this.pending = [];
  }

  add(p: RoadPlacement, tint: GhostTint): void {
    this.pending.push({ p, tint });
  }

  /** A flat highlight slab on tile (x, z) whose top is at world height y. */
  addTile(x: number, z: number, y: number, tint: GhostTint): void {
    this.pending.push({ p: { id: GHOST_TILE_MODEL, x: x + 0.5, y: y - ROAD_LOOK.surface, z: z + 0.5, rotY: 0, scale: 1 }, tint });
  }

  /** Shows what was added since the last clear() (replacing what was shown). */
  commit(): void {
    for (const tint of TINTS) {
      const batch = this.batches.get(tint)!;
      for (const id of this.live.get(tint)!) batch.remove(id);
      this.live.set(tint, []);
      this.showing.set(tint, []);
    }
    for (const { p, tint } of this.pending) {
      const batch = this.batches.get(tint)!;
      if (!batch.has(p.id)) throw new Error(`GhostLayer: model "${p.id}" is not a road model`);
      this.live.get(tint)!.push(batch.add(p));
      this.showing.get(tint)!.push(p);
    }
    this.pending = [];
  }

  /** Shown instances per style. */
  counts(): Record<GhostTint, number> {
    return Object.fromEntries(TINTS.map((t) => [t, this.live.get(t)!.length])) as Record<GhostTint, number>;
  }

  /** The placements shown in style `tint`, in the order they were added. */
  shown(tint: GhostTint): readonly RoadPlacement[] {
    return this.showing.get(tint)!;
  }

  dispose(): void {
    for (const batch of this.batches.values()) {
      batch.dispose();
      (batch.mesh.material as MeshStandardMaterial).dispose();
    }
  }
}

const sideTo = (a: number, b: number): Dir => {
  const dx = tileX(b) - tileX(a);
  if (dx) return dx > 0 ? Dir.E : Dir.W;
  return tileZ(b) > tileZ(a) ? Dir.S : Dir.N;
};

/**
 * The pieces a plan would make. A valid plan lists them; an invalid one does not, so they are put
 * together from its tiles (connected along the path, merged with what is there) to show where the
 * road would go.
 */
function plannedPieces(w: World, plan: RoadPlan): RoadPiece[] {
  if (plan.ok) return plan.pieces;
  const t = plan.tiles;
  return t.map((tile, i) => {
    let conn = 0;
    if (i > 0) conn |= 1 << sideTo(t[i].idx, t[i - 1].idx);
    if (i < t.length - 1) conn |= 1 << sideTo(t[i].idx, t[i + 1].idx);
    const old = w.roads.get(roadKey(tile.idx, tile.q));
    if (old) conn |= old.conn;
    return { idx: tile.idx, q: tile.q, type: plan.type, conn, exits: conn, ramp: tile.ramp, rampDir: tile.rampDir, ctrl: old?.ctrl ?? Ctrl.None };
  });
}

/**
 * World y of a refusal mark on tile `idx` over a road at level `q`: the highest road surface there (`q`,
 * or a piece already on the tile), so no road above hides it, and never under the ground, so a tunnel's
 * tile is marked on the hill above it.
 */
export function markY(w: World, idx: number, q: number): number {
  let top = Math.max(q, 2 * w.height[idx]);
  forEachRoadAt(w, idx, (p) => {
    top = Math.max(top, p.q + p.ramp);
  });
  return roadSurfaceY(top);
}

/** World y of the marker on a planned piece's tile: markY over the piece's top (a ramp's high end). */
export function failMarkY(w: World, piece: RoadPiece): number {
  return markY(w, piece.idx, piece.q + piece.ramp);
}

/** World y of the ground, or of the water surface, of tile `idx` (where a raised piece's footprint lies). */
function floorY(w: World, idx: number): number {
  return w.height[idx] * LEVEL_H - (w.water[idx] !== Water.None ? WATER_DEPTH : 0);
}

/**
 * Adds the preview of a road plan: valid tiles in `rest` (default ok), invalid ones in 'bad' with a
 * 'fail' marker on them, and under every raised piece its footprint ('under') on the ground or the
 * water, so the height reads as the gap. The road tool passes 'bad' for a plan that will not be built
 * (refused, or too dear): all of it is muted, and the markers stand out on the tiles that make it fail.
 * A plan muted that way with no failing tile (the city cannot pay for it) is refused as a whole: every
 * tile gets the lighter 'deny' mark, so it never reads as a plain faint road.
 */
export function ghostRoadPlan(g: GhostLayer, w: World, plan: RoadPlan, rest: GhostTint = 'ok'): void {
  const valid = new Map(plan.tiles.map((t) => [roadKey(t.idx, t.q), t.valid]));
  const whole = rest === 'bad' && plan.tiles.every((t) => t.valid);
  for (const { piece, placements } of planPlacements(w, plannedPieces(w, plan))) {
    const ok = valid.get(roadKey(piece.idx, piece.q)) ?? true;
    for (const p of placements) g.add(p, ok ? rest : 'bad');
    const x = tileX(piece.idx), z = tileZ(piece.idx);
    if (pieceKind(w, piece) === 'bridge') g.addTile(x, z, floorY(w, piece.idx), 'under');
    if (!ok || whole) g.addTile(x, z, failMarkY(w, piece), ok ? 'deny' : 'fail');
  }
}

/** Adds the preview of a bulldoze: what goes in the remove tint, what it must keep marked 'fail'. */
export function ghostBulldoze(g: GhostLayer, w: World, plan: BulldozePlan): void {
  const out: RoadPlacement[] = [];
  for (const k of plan.remove) roadPlacements(w, k, out);
  for (const p of out) g.add(p, 'remove');
  out.length = 0;
  for (const { key } of plan.kept) roadPlacements(w, key, out);
  for (const p of out) g.add(p, 'fail');
}
