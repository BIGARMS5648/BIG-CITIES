// Road previews: translucent, tinted copies of the same models the built roads use (placements come
// from roadPlacements / planPlacements, so a preview always looks like what gets built). Tints are
// code (an allowed exception); their colours, glow and opacity are data (GHOST_TINT, GHOST_LOOK).
// Usage per change: clear(), add()/addTile() (or ghostRoadPlan/ghostBulldoze), commit().
import { BatchedMesh, Color, Group, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { AssetStore } from '../../assets/store';
import { GHOST_LOOK, GHOST_TINT } from '../../content/palette';
import { GHOST_TILE_MODEL, ROAD_LOOK, roadTileModels } from '../../content/roadTiles';
import type { BulldozePlan } from '../../sim/roads/pieces';
import type { RoadPlan } from '../../sim/roads/placement';
import { Ctrl, Dir, Q_H, roadKey, tileX, tileZ, type RoadPiece } from '../../sim/types';
import type { World } from '../../sim/world';
import type { RenderLayer } from '../renderer';
import { planPlacements, roadPlacements, type RoadPlacement } from './roadPlacements';

export type GhostTint = 'ok' | 'bad' | 'remove';
const TINTS: readonly GhostTint[] = ['ok', 'bad', 'remove'];

/** Previews draw over everything else that is transparent at the same depth. */
const GHOST_RENDER_ORDER = 10;

export class GhostLayer implements RenderLayer {
  readonly object = new Group();
  private readonly meshes = new Map<GhostTint, BatchedMesh>();
  private readonly slots = new Map<GhostTint, Map<string, number>>();
  private readonly live = new Map<GhostTint, number[]>();
  private pending: { p: RoadPlacement; tint: GhostTint }[] = [];
  private readonly ids: string[];
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);

  constructor(assets: AssetStore) {
    this.ids = roadTileModels();
    let verts = 0, idx = 0;
    for (const id of this.ids) {
      const g = assets.geometry(id);
      verts += g.getAttribute('position').count;
      idx += g.getIndex()?.count ?? g.getAttribute('position').count;
    }
    for (const tint of TINTS) {
      const color = new Color(GHOST_TINT[tint]);
      const mat = new MeshStandardMaterial({
        color, emissive: color, emissiveIntensity: GHOST_LOOK.glow, transparent: true, opacity: GHOST_LOOK.opacity,
        depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, roughness: 0.9, metalness: 0,
      });
      const mesh = new BatchedMesh(64, verts, idx, mat);
      mesh.name = `road-ghost-${tint}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = GHOST_RENDER_ORDER;
      const slots = new Map<string, number>();
      for (const id of this.ids) slots.set(id, mesh.addGeometry(assets.geometry(id)));
      this.meshes.set(tint, mesh);
      this.slots.set(tint, slots);
      this.live.set(tint, []);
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
      const mesh = this.meshes.get(tint)!;
      for (const id of this.live.get(tint)!) mesh.deleteInstance(id);
      this.live.set(tint, []);
    }
    for (const { p, tint } of this.pending) {
      const mesh = this.meshes.get(tint)!;
      const gid = this.slots.get(tint)!.get(p.id);
      if (gid === undefined) throw new Error(`GhostLayer: model "${p.id}" is not a road model`);
      if (mesh.instanceCount >= mesh.maxInstanceCount) mesh.setInstanceCount(Math.ceil(mesh.maxInstanceCount * 1.5));
      const id = mesh.addInstance(gid);
      this.q.setFromAxisAngle(this.up, p.rotY);
      const s = p.scale;
      mesh.setMatrixAt(id, this.m.compose(new Vector3(p.x, p.y, p.z), this.q, new Vector3(s, s * (p.sy ?? 1), s)));
      this.live.get(tint)!.push(id);
    }
    this.pending = [];
  }

  /** Shown instances per tint. */
  counts(): Record<GhostTint, number> {
    return { ok: this.live.get('ok')!.length, bad: this.live.get('bad')!.length, remove: this.live.get('remove')!.length };
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      mesh.dispose();
      (mesh.material as MeshStandardMaterial).dispose();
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

/** Adds the preview of a road plan: valid tiles white, invalid ones red with a slab under them. */
export function ghostRoadPlan(g: GhostLayer, w: World, plan: RoadPlan): void {
  const valid = new Map(plan.tiles.map((t) => [roadKey(t.idx, t.q), t.valid]));
  for (const { piece, placements } of planPlacements(w, plannedPieces(w, plan))) {
    const ok = valid.get(roadKey(piece.idx, piece.q)) ?? true;
    for (const p of placements) g.add(p, ok ? 'ok' : 'bad');
    if (!ok) g.addTile(tileX(piece.idx), tileZ(piece.idx), piece.q * Q_H + ROAD_LOOK.lift + ROAD_LOOK.surface, 'bad');
  }
}

/** Adds the preview of a bulldoze: what goes in the remove tint, what it must keep in red. */
export function ghostBulldoze(g: GhostLayer, w: World, plan: BulldozePlan): void {
  const out: RoadPlacement[] = [];
  for (const k of plan.remove) roadPlacements(w, k, out);
  for (const p of out) g.add(p, 'remove');
  out.length = 0;
  for (const { key } of plan.kept) roadPlacements(w, key, out);
  for (const p of out) g.add(p, 'bad');
}
