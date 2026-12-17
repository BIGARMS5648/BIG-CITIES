import { describe, expect, it } from 'vitest';
import { GROUND_LOOK } from '../../content/palette';
import { Feature, Ground, LEVEL_H, MAP_W } from '../../sim/types';
import { World } from '../../sim/world';
import { featurePlacement, lodWeight, NATURE_LOD, natureLod } from './nature';

describe('featurePlacement', () => {
  it('stands the model on the ground by its lowest point', () => {
    const w = World.empty();
    const i = 40 * MAP_W + 40;
    w.height[i] = 2;
    w.feature[i] = Feature.Tree;
    const p = featurePlacement(w, i, () => -0.05)!;
    expect(p.y).toBeCloseTo(2 * LEVEL_H + 0.05 * p.scale!, 6);
  });

  it('keeps rocks on rocky ground in clusters: whole blocks survive, about half of them', () => {
    const w = World.empty();
    const B = GROUND_LOOK.rockProps.block;
    let kept = 0, total = 0;
    const blocks = new Map<string, boolean[]>();
    for (let z = 0; z < 128; z++)
      for (let x = 0; x < 128; x++) {
        const i = z * MAP_W + x;
        w.ground[i] = Ground.Rock;
        w.feature[i] = Feature.Rock;
        const p = featurePlacement(w, i);
        total++;
        if (p) {
          kept++;
          // Leaning toward the block centre, but never off its own tile by more than half a tile.
          expect(Math.abs(p.x - (x + 0.5))).toBeLessThanOrEqual(GROUND_LOOK.rockProps.pull + 0.12 + 1e-9);
        }
        const key = `${Math.floor(x / B)},${Math.floor(z / B)}`;
        blocks.set(key, [...(blocks.get(key) ?? []), !!p]);
      }
    expect(kept / total).toBeGreaterThan(0.35);
    expect(kept / total).toBeLessThan(0.65);
    for (const flags of blocks.values()) expect(new Set(flags).size).toBe(1);
    // Rocks on grass are not thinned.
    const g = World.empty();
    g.feature[5] = Feature.Rock;
    expect(featurePlacement(g, 5)).not.toBeNull();
  });
});

describe('nature distance thinning', () => {
  it('keeps all, then half (×1.2), then a quarter (×1.45) of the props', () => {
    expect(natureLod(0)).toEqual({ keep: 1, grow: 1 });
    expect(natureLod(NATURE_LOD.full)).toEqual({ keep: 1, grow: 1 });
    expect(natureLod(NATURE_LOD.half).keep).toBeCloseTo(0.5, 6);
    expect(natureLod(NATURE_LOD.half).grow).toBeCloseTo(1.2, 6);
    expect(natureLod(NATURE_LOD.quarter).keep).toBeCloseTo(0.25, 6);
    expect(natureLod(1e4).grow).toBeCloseTo(1.45, 6);
  });

  it('changes smoothly with distance, so no prop pops in or out while zooming', () => {
    const ranks = Array.from({ length: 400 }, (_, k) => (k + 0.5) / 400);
    let prev = ranks.map(() => 1);
    for (let d = 0; d <= 260; d += 0.5) {
      const { keep, grow } = natureLod(d);
      const size = ranks.map((r) => lodWeight(r, keep) * grow);
      // Half a unit of zoom never changes any prop's size by more than a few percent of a tree.
      for (let k = 0; k < ranks.length; k++) expect(Math.abs(size[k] - prev[k])).toBeLessThan(0.06);
      prev = size;
    }
  });

  it('nests the kept sets: a prop kept at a share is kept at every larger share', () => {
    for (const r of [0.1, 0.2, 0.3, 0.45, 0.6, 0.9])
      for (const keep of [0.25, 0.3, 0.5, 0.7, 1])
        if (lodWeight(r, keep) > 0) for (const more of [keep * 1.1, keep * 1.5, 1]) expect(lodWeight(r, Math.min(1, more))).toBeGreaterThan(0);
    expect(lodWeight(0.99, 1)).toBe(1); // nothing shrinks at full density
  });
});

describe('ModelBatch culling', () => {
  it('draws an instance added later far from the first ones (no stale whole-batch bounds)', async () => {
    const { BoxGeometry, Frustum, Matrix4, MeshBasicMaterial, PerspectiveCamera } = await import('three');
    const { ModelBatch } = await import('./nature');
    const assets = { geometry: () => new BoxGeometry() } as unknown as ConstructorParameters<typeof ModelBatch>[0];
    const batch = new ModelBatch(assets, ['a'], new MeshBasicMaterial(), 16);
    batch.add({ id: 'a', x: 0, y: 0, z: 0 });
    // A camera looking at (1000, 0, 0), where nothing is yet.
    const cam = new PerspectiveCamera(40, 1, 0.1, 100);
    cam.position.set(1000, 10, 20);
    cam.lookAt(1000, 0, 0);
    cam.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    // What the renderer does for a mesh: skip it when frustumCulled and its bounds miss the frustum.
    const drawn = () => !batch.mesh.frustumCulled || frustum.intersectsObject(batch.mesh);
    expect(frustum.intersectsObject(batch.mesh)).toBe(false); // bounds now cached around the first instance
    batch.add({ id: 'a', x: 1000, y: 0, z: 0 });
    expect(frustum.intersectsObject(batch.mesh)).toBe(false); // three's cached bounds are stale…
    expect(drawn()).toBe(true); // …but the batch is not culled as a whole, so the new instance is drawn.
  });
});
