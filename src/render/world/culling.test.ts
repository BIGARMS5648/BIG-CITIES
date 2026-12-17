// The renderer culls each layer object against the camera frustum (three's Frustum.intersectsObject,
// which computes a BatchedMesh's bounding sphere once and keeps it). Instances added or moved after
// that first test must still be drawn: the main pass and the shadow passes cull the same way.
import { type BatchedMesh, Frustum, Matrix4, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../../sim/delta';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { testWorld } from '../../sim/roads/testWorld';
import { GhostLayer, ghostRoadPlan } from './ghosts';
import { RoadLayer } from './roads';
import { fakeAssets } from './testAssets';

const m = testWorld('............\n............\n............');
const cam = new PerspectiveCamera(50, 16 / 9, 0.1, 500);
cam.position.set(m.x0 + 6, 8, m.z0 + 12);
cam.lookAt(m.x0 + 6, 0, m.z0 + 1);
cam.updateMatrixWorld();
const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
/** What the renderer does per object per pass: skip it unless frustumCulled is off or it intersects. */
const drawn = (o: BatchedMesh) => {
  o.updateMatrixWorld();
  return !o.frustumCulled || frustum.intersectsObject(o);
};

describe('layers stay visible after instance changes (frustum culling)', () => {
  test('a road built after the first frame of an empty network is drawn', () => {
    const w = testWorld('............\n............\n............');
    const l = new RoadLayer(w.w, fakeAssets(), new MeshStandardMaterial());
    const batches = l.object.children as BatchedMesh[];
    for (const b of batches) drawn(b); // first frame: empty
    const plan = planRoad(w.w, { type: 'street', from: w.idx(0, 1), to: w.idx(9, 1), mode: 'auto' });
    const rec = new DeltaRecorder(w.w);
    commitRoad(w.w, rec, plan);
    l.applyDelta(rec.take()!);
    l.update(10);
    expect(batches.map(drawn)).toEqual([true, true]);
    l.dispose();
  });

  test('a ghost committed after the first frame is drawn', () => {
    const w = testWorld('............\n............\n............');
    const g = new GhostLayer(fakeAssets());
    const ok = (g.object.children as BatchedMesh[])[0];
    drawn(ok); // first frame: nothing to preview
    ghostRoadPlan(g, w.w, planRoad(w.w, { type: 'street', from: w.idx(0, 1), to: w.idx(9, 1), mode: 'auto' }));
    g.commit();
    expect(drawn(ok)).toBe(true);
    g.dispose();
  });
});
