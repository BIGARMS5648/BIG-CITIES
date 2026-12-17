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
    const s = p.scale ?? 1;
    this.q.setFromAxisAngle(this.up, p.rotY ?? 0);
    this.m.compose(new Vector3(p.x, p.y, p.z), this.q, new Vector3(s, s, s));
    this.mesh.setMatrixAt(id, this.m);
    return id;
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

export class NatureLayer {
  readonly batch: ModelBatch;
  get object(): BatchedMesh {
    return this.batch.mesh;
  }
  private readonly instanceAt = new Map<number, number>();

  private readonly minY: (id: string) => number;

  constructor(private readonly world: World, assets: AssetStore, material: Material) {
    this.minY = (id) => assets.info(id).min[1];
    const ids: string[] = [];
    for (const list of Object.values(FEATURE_MODELS)) for (const m of list) ids.push(`${NATURE_KIT}/${m}`);
    let count = 0;
    for (let i = 0; i < world.feature.length; i++) if (world.feature[i]) count++;
    this.batch = new ModelBatch(assets, ids, material, count + 256);
    this.batch.mesh.name = 'nature';
    for (let i = 0; i < world.feature.length; i++) this.refreshTile(i);
  }

  /** Re-places the props of the given tiles (feature, height or water changed). */
  refreshTiles(indices: ArrayLike<number>): void {
    for (let k = 0; k < indices.length; k++) this.refreshTile(indices[k]);
  }

  private refreshTile(i: number): void {
    const old = this.instanceAt.get(i);
    if (old !== undefined) {
      this.batch.remove(old);
      this.instanceAt.delete(i);
    }
    const p = featurePlacement(this.world, i, this.minY);
    if (p) this.instanceAt.set(i, this.batch.add(p));
  }

  dispose(): void {
    this.batch.dispose();
  }
}
