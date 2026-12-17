// Nature props from the world's `feature` layer (trees, bushes, rocks, flowers), drawn as one
// BatchedMesh: one draw call, per-instance frustum culling, and cheap removal when the player
// builds over a tile. ModelBatch is the shared helper; later layers can use it for static props.
import { BatchedMesh, type BufferGeometry, type Material, Matrix4, Quaternion, Vector3 } from 'three';
import type { AssetStore } from '../../assets/store';
import { GROUND_LOOK } from '../../content/palette';
import { Feature, Ground, LEVEL_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import { hash01 } from './groundField';

const W = MAP_W, LH = LEVEL_H;

/** Model variants per Feature; the tile-index hash picks one. Edit freely (ids must exist in nature-kit). */
// Low-poly variants (≤ ~200 tris each): forests hold thousands of trees and are drawn twice a frame
// (shadow map and scene), so e.g. tree_detailed (402 tris) is left out on purpose.
export const FEATURE_MODELS: Readonly<Record<number, readonly string[]>> = {
  [Feature.Tree]: ['tree_default', 'tree_fat', 'tree_small', 'tree_simple', 'tree_tall', 'tree_default_dark', 'tree_fat_darkh'],
  [Feature.Pine]: ['tree_pineTallA', 'tree_pineTallB', 'tree_pineSmallC', 'tree_pineSmallD', 'tree_pineGroundA', 'tree_pineTallC'],
  [Feature.Palm]: ['tree_palm', 'tree_palmShort', 'tree_palmTall', 'tree_palmBend'],
  [Feature.Bush]: ['plant_bush', 'plant_bushLarge', 'plant_bushTriangle', 'plant_bushSmall'],
  // Grey stone boulders only: the kit's rock_* pieces are orange-brown with grass caps and read as
  // litter on rocky ground at the graded colours (checked in `kit-lineup?set=rocks`).
  [Feature.Rock]: ['stone_largeA', 'stone_largeC', 'stone_largeE', 'stone_tallE', 'stone_smallF'],
  [Feature.Stone]: ['stone_largeB', 'stone_tallG', 'stone_tallE', 'stone_smallF'],
  [Feature.Flowers]: ['flower_redA', 'flower_yellowA', 'flower_purpleA', 'flower_redC', 'flower_yellowC'],
};

export const NATURE_KIT = 'nature-kit';

/** One placed model. */
export interface ModelPlacement {
  id: string;
  x: number;
  y: number;
  z: number;
  rotY?: number;
  scale?: number;
}

/** A BatchedMesh that adds each model geometry once and draws any number of placements of it. */
export class ModelBatch {
  readonly mesh: BatchedMesh;
  private readonly geometryIds = new Map<string, number>();
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);
  private readonly pos = new Vector3();
  private readonly scl = new Vector3();

  /** `models` lists every model id that may be placed; capacity grows when needed. */
  constructor(private readonly assets: AssetStore, models: Iterable<string>, material: Material, capacity: number) {
    const geos: [string, BufferGeometry][] = [];
    let verts = 0, idx = 0;
    for (const id of new Set(models)) {
      const g = assets.geometry(id);
      geos.push([id, g]);
      verts += g.getAttribute('position').count;
      idx += g.getIndex()?.count ?? g.getAttribute('position').count;
    }
    this.mesh = new BatchedMesh(Math.max(16, capacity), Math.max(1, verts), Math.max(1, idx), material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    for (const [id, g] of geos) this.geometryIds.set(id, this.mesh.addGeometry(g));
  }

  /** Adds a placement and returns its instance id. */
  add(p: ModelPlacement): number {
    const gid = this.geometryIds.get(p.id);
    if (gid === undefined) throw new Error(`ModelBatch: model "${p.id}" was not declared`);
    if (this.mesh.instanceCount >= this.mesh.maxInstanceCount)
      this.mesh.setInstanceCount(Math.ceil(this.mesh.maxInstanceCount * 1.5));
    const id = this.mesh.addInstance(gid);
    this.place(id, p);
    return id;
  }

  /** Moves an instance to a placement (position, turn, scale). */
  place(instanceId: number, p: ModelPlacement): void {
    const s = p.scale ?? 1;
    this.q.setFromAxisAngle(this.up, p.rotY ?? 0);
    this.m.compose(this.pos.set(p.x, p.y, p.z), this.q, this.scl.set(s, s, s));
    this.mesh.setMatrixAt(instanceId, this.m);
  }

  setVisible(instanceId: number, visible: boolean): void {
    if (this.mesh.getVisibleAt(instanceId) !== visible) this.mesh.setVisibleAt(instanceId, visible);
  }

  remove(instanceId: number): void {
    this.mesh.deleteInstance(instanceId);
  }

  dispose(): void {
    this.mesh.dispose();
  }
}

/**
 * Placement of the feature on tile i: variant, jitter (±0.12 tile), rotation and scale (±15 %) from
 * hashes, standing on the ground by the model's lowest point (`minY` gives a model's bounds min y).
 * Rocks and stones on rocky ground are kept only in clusters (GROUND_LOOK.rockProps).
 */
export function featurePlacement(world: World, i: number, minY: (id: string) => number = () => 0): ModelPlacement | null {
  const f = world.feature[i];
  const list = FEATURE_MODELS[f];
  if (!list || world.water[i]) return null;
  const x = i % W, z = (i - x) / W;
  // Rocky ground: props survive in whole blocks (clusters of a few stones, gaps between) and lean
  // toward their block's centre so each cluster reads as a group.
  let px = 0, pz = 0;
  if ((f === Feature.Rock || f === Feature.Stone) && world.ground[i] === Ground.Rock) {
    const rp = GROUND_LOOK.rockProps;
    const bx = Math.floor(x / rp.block), bz = Math.floor(z / rp.block);
    if (hash01(bx * 7919 + bz * 104729 + 17) >= rp.keep) return null;
    const pull = (d: number) => Math.max(-rp.pull, Math.min(rp.pull, d));
    px = pull((bx + 0.5) * rp.block - (x + 0.5));
    pz = pull((bz + 0.5) * rp.block - (z + 0.5));
  }
  const h = (salt: number) => hash01(i * 7 + salt);
  const id = `${NATURE_KIT}/${list[Math.floor(h(1) * list.length)]}`;
  const scale = 0.85 + h(5) * 0.3; // ±15 %
  return {
    id,
    x: x + 0.5 + px + (h(2) - 0.5) * 0.24,
    y: world.height[i] * LH - minY(id) * scale,
    z: z + 0.5 + pz + (h(3) - 0.5) * 0.24,
    rotY: h(4) * Math.PI * 2,
    scale,
  };
}

/**
 * Distance thinning of the nature props, per 16-tile chunk by its distance to the eye. Each prop has
 * a fixed rank in 0..1; a chunk keeps the props whose rank is below its kept share (so the sets are
 * nested: the quarter is part of the half), and the survivors grow so the canopy keeps its cover.
 * Kept share and growth change smoothly with distance and a prop just above the share shrinks to
 * nothing over a band of ranks (`fade`), so zooming never pops a tree in or out.
 */
export const NATURE_LOD = {
  chunk: 16,
  /** Eye distances (world units): all props up to `full`, half at `half`, a quarter from `quarter` on. */
  full: 95,
  half: 140,
  quarter: 190,
  /** Survivor scale at half and at a quarter. */
  grow: [1.2, 1.45] as const,
  /** Rank band (share of the kept share) over which a prop above the share shrinks away. */
  fade: 0.3,
} as const;

/** Kept share (1, ½, ¼ and between) and survivor scale at an eye distance. */
export function natureLod(distance: number): { keep: number; grow: number } {
  const L = NATURE_LOD;
  const t = distance <= L.full ? 0
    : distance <= L.half ? (distance - L.full) / (L.half - L.full)
    : 1 + Math.min(1, (distance - L.half) / (L.quarter - L.half));
  const grow = t <= 1 ? 1 + (L.grow[0] - 1) * t : L.grow[0] + (L.grow[1] - L.grow[0]) * (t - 1);
  return { keep: 2 ** -t, grow };
}

/** Size factor 0..1 of a prop of the given rank when a chunk keeps `keep`: 1 at or below the share. */
export function lodWeight(rank: number, keep: number): number {
  return Math.max(0, Math.min(1, 1 - (rank - keep) / (NATURE_LOD.fade * keep)));
}

interface Placed {
  inst: number;
  p: ModelPlacement;
  /** Model's lowest point (local y), to keep it standing on the ground while it scales. */
  minY: number;
  rank: number;
}

export class NatureLayer {
  readonly batch: ModelBatch;
  get object(): BatchedMesh {
    return this.batch.mesh;
  }
  private readonly placed = new Map<number, Placed>();
  private readonly minY: (id: string) => number;
  /** Tiles with a prop, per LOD chunk, and the kept share each chunk was last drawn at. */
  private readonly chunkTiles: Set<number>[];
  private readonly chunkKeep: Float32Array;
  private readonly chunkGrow: Float32Array;
  private readonly chunksX = Math.ceil(W / NATURE_LOD.chunk);
  private readonly tmp: ModelPlacement = { id: '', x: 0, y: 0, z: 0 };

  constructor(private readonly world: World, assets: AssetStore, material: Material) {
    this.minY = (id) => assets.info(id).min[1];
    const ids: string[] = [];
    for (const list of Object.values(FEATURE_MODELS)) for (const m of list) ids.push(`${NATURE_KIT}/${m}`);
    let count = 0;
    for (let i = 0; i < world.feature.length; i++) if (world.feature[i]) count++;
    this.batch = new ModelBatch(assets, ids, material, count + 256);
    this.batch.mesh.name = 'nature';
    const n = this.chunksX * Math.ceil(world.feature.length / W / NATURE_LOD.chunk);
    this.chunkTiles = Array.from({ length: n }, () => new Set<number>());
    this.chunkKeep = new Float32Array(n).fill(1);
    this.chunkGrow = new Float32Array(n).fill(1);
    for (let i = 0; i < world.feature.length; i++) this.refreshTile(i);
  }

  private chunkOf(i: number): number {
    const x = i % W, z = (i - x) / W;
    return Math.floor(z / NATURE_LOD.chunk) * this.chunksX + Math.floor(x / NATURE_LOD.chunk);
  }

  /** Thins the props by chunk distance to the eye (NATURE_LOD); cheap when the view barely moved. */
  update(eye: { x: number; y: number; z: number }): void {
    const C = NATURE_LOD.chunk;
    for (let c = 0; c < this.chunkTiles.length; c++) {
      const tiles = this.chunkTiles[c];
      if (!tiles.size) continue;
      const cx = (c % this.chunksX + 0.5) * C, cz = (Math.floor(c / this.chunksX) + 0.5) * C;
      const lod = natureLod(Math.hypot(cx - eye.x, eye.y, cz - eye.z));
      // Skip chunks whose share moved less than 1 % (log steps keep the work rare while zooming).
      if (Math.abs(Math.log(lod.keep / this.chunkKeep[c])) < 0.01) continue;
      this.chunkKeep[c] = lod.keep;
      this.chunkGrow[c] = lod.grow;
      for (const i of tiles) this.applyLod(this.placed.get(i)!, lod.keep, lod.grow);
    }
  }

  private applyLod(e: Placed, keep: number, grow: number): void {
    const w = lodWeight(e.rank, keep);
    this.batch.setVisible(e.inst, w > 0);
    if (w <= 0) return;
    const s = (e.p.scale ?? 1) * grow * w;
    const t = this.tmp;
    t.x = e.p.x;
    t.z = e.p.z;
    t.y = e.p.y + e.minY * (e.p.scale ?? 1) - e.minY * s;
    t.rotY = e.p.rotY;
    t.scale = s;
    this.batch.place(e.inst, t);
  }

  /** Re-places the props of the given tiles (feature, height or water changed). */
  refreshTiles(indices: ArrayLike<number>): void {
    for (let k = 0; k < indices.length; k++) this.refreshTile(indices[k]);
  }

  private refreshTile(i: number): void {
    const c = this.chunkOf(i);
    const old = this.placed.get(i);
    if (old !== undefined) {
      this.batch.remove(old.inst);
      this.placed.delete(i);
      this.chunkTiles[c].delete(i);
    }
    const p = featurePlacement(this.world, i, this.minY);
    if (!p) return;
    const e: Placed = { inst: this.batch.add(p), p, minY: this.minY(p.id), rank: hash01(i * 7 + 11) };
    this.placed.set(i, e);
    this.chunkTiles[c].add(i);
    const keep = this.chunkKeep[c];
    if (keep < 1) this.applyLod(e, keep, this.chunkGrow[c]);
  }

  dispose(): void {
    this.batch.dispose();
  }
}
