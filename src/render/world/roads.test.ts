import { type BatchedMesh, Box3, Matrix4, MeshStandardMaterial, Vector3 } from 'three';
import { describe, expect, test } from 'vitest';
import { ROADS } from '../../content/roads';
import { GHOST_TILE_MODEL, ROAD_BUILD_ANIM as A, ROAD_FURNITURE, ROAD_MODEL_CROPS, ROAD_TILES, roadTileModels } from '../../content/roadTiles';
import { GhostLayer } from './ghosts';
import { DeltaRecorder, type WorldDelta } from '../../sim/delta';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { bulldozeRect } from '../../sim/roads/pieces';
import { gridNetwork } from '../../sim/roads/testNetwork';
import { testWorld, type TestMap } from '../../sim/roads/testWorld';
import { MAP_W } from '../../sim/types';
import { roadPlacements, type RoadPlacement } from './roadPlacements';
import { FLAT_ROAD_MODELS, RoadLayer } from './roads';
import { fakeAssets } from './testAssets';

/** Builds and commits a road; returns the delta it made (what the mirror world would receive). */
function build(m: TestMap, from: [number, number], to: [number, number], type: 'street' | 'oneway' | 'highway' | 'dirt' = 'street'): WorldDelta {
  const plan = planRoad(m.w, { type, from: m.idx(...from), to: m.idx(...to), mode: 'auto' });
  if (!plan.ok) throw new Error(plan.reason);
  const rec = new DeltaRecorder(m.w);
  commitRoad(m.w, rec, plan);
  return rec.take()!;
}

const meshes = (l: RoadLayer) => l.object.children as BatchedMesh[];
/** Every live instance's world position (y) per model, read back from the batches. */
function instanceYs(l: RoadLayer): number[] {
  const ys: number[] = [];
  const m = new Matrix4(), v = new Vector3();
  for (const b of meshes(l))
    for (let i = 0; i < b.maxInstanceCount; i++) {
      try {
        if (!b.getVisibleAt(i)) continue;
      } catch {
        continue; // deleted instance
      }
      b.getMatrixAt(i, m);
      ys.push(v.setFromMatrixPosition(m).y);
    }
  return ys.sort((a, b) => a - b);
}
const live = (l: RoadLayer) => instanceYs(l).length;

/** Every live instance per batch as (model, rounded matrix), sorted: two layers drawing the same match. */
function snapshot(l: RoadLayer): Record<string, { model: string; x: number; m: string }[]> {
  const out: Record<string, { model: string; x: number; m: string }[]> = {};
  const models = roadTileModels();
  const mat = new Matrix4();
  for (const b of meshes(l)) {
    // Geometry ids follow the declared model order within each batch.
    const ids = models.filter((id) => (b.name === 'roads') === FLAT_ROAD_MODELS.has(id));
    const list: { model: string; x: number; m: string }[] = [];
    for (let i = 0; i < b.maxInstanceCount; i++) {
      try {
        if (!b.getVisibleAt(i)) continue;
      } catch {
        continue; // deleted instance
      }
      b.getMatrixAt(i, mat);
      list.push({ model: ids[b.getGeometryIdAt(i)], x: mat.elements[12], m: mat.elements.map((v) => v.toFixed(5)).join(',') });
    }
    out[b.name] = list.sort((a, c) => (a.model + a.m < c.model + c.m ? -1 : 1));
  }
  return out;
}

function expected(m: TestMap): RoadPlacement[] {
  const out: RoadPlacement[] = [];
  for (const k of m.w.roads.keys()) roadPlacements(m.w, k, out);
  return out;
}

describe('RoadLayer', () => {
  test('draws every placement of every piece, in two batches (flat surfaces, and props that cast shadows)', () => {
    const m = testWorld('..........\n..........\n..........');
    build(m, [0, 1], [9, 1]);
    build(m, [4, 0], [4, 2]);
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    expect(meshes(l)).toHaveLength(2);
    expect(meshes(l).filter((b) => b.castShadow)).toHaveLength(1);
    expect(live(l)).toBe(expected(m).length);
    l.dispose();
  });

  test('applyDelta redraws the changed pieces and their neighbours only, and matches a fresh build', () => {
    const m = testWorld('..........\n..........\n..........');
    build(m, [0, 1], [9, 1]);
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const spy = { count: 0 };
    l.onRedraw = () => spy.count++;
    l.applyDelta(build(m, [4, 0], [4, 2])); // 2 new tiles + the old tile turned into a junction
    // Redrawn: the 3 changed keys and the pieces on tiles around them (rows of the street).
    expect(spy.count).toBeLessThanOrEqual(3 + 6);
    l.update(10); // finish the animation
    const fresh = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    expect(snapshot(l)).toEqual(snapshot(fresh));
    l.dispose();
    fresh.dispose();
  });

  test('a piece outside the delta whose look depends on it changes too (the arrow after a new junction)', () => {
    const m = testWorld('..........\n..........\n..........');
    build(m, [9, 1], [0, 1], 'oneway'); // westbound; arrows on even x only so far
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const arrowsAt = (layer: RoadLayer, x: number) => snapshot(layer).roads.filter((e) => e.model === ROAD_FURNITURE.arrow.model && Math.floor(e.x) === m.x0 + x).length;
    expect(arrowsAt(l, 3)).toBe(0);
    l.applyDelta(build(m, [4, 0], [4, 2])); // a junction at x = 4: the tile after it (x = 3, not in the delta) gets arrows
    l.update(10);
    expect(arrowsAt(l, 3)).toBe(ROADS.oneway.laneOffsets.length);
    const fresh = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    expect(snapshot(l)).toEqual(snapshot(fresh));
    l.dispose();
    fresh.dispose();
  });

  test('new pieces drop in staggered along the longer axis, then rest; the idle layer does no per-frame work', () => {
    const m = testWorld('..........');
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const d = build(m, [0, 0], [9, 0]);
    l.applyDelta(d);
    expect(l.animating).toBe(true);
    const restY = Math.min(...expected(m).map((p) => p.y));
    l.update(0);
    // At t = 0 the first tile is still at the top, the last waits up there too.
    expect(Math.max(...instanceYs(l))).toBeCloseTo(restY + A.drop, 6);
    l.update((A.dropMs + 1) / 1000); // the first tile has landed, the last (delay 9 × 25 ms) is still high
    const ys = instanceYs(l);
    expect(Math.min(...ys)).toBeLessThan(restY + 0.01);
    expect(Math.max(...ys)).toBeGreaterThan(restY + A.drop * 0.5);
    l.update((A.dropMs + A.maxStaggerMs) / 1000);
    expect(l.animating).toBe(false);
    expect(instanceYs(l).every((y) => Math.abs(y - restY) < 1e-6)).toBe(true);
    l.dispose();
  });

  test('onLand reports each new piece once, when it first touches down (not at load, not a removed one)', () => {
    const m = testWorld('..........');
    build(m, [0, 0], [1, 0]);
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const landed: [number, number][] = []; // key, clock (ms) since the delta
    let clock = 0;
    l.onLand = (key) => landed.push([key, clock]);
    l.applyDelta(build(m, [2, 0], [9, 0]));
    const added = [...m.w.roads.keys()].filter((k) => k % 65536 >= m.idx(2, 0));
    // In 10 ms steps: a piece touches down once the ease has brought it to rest height (before the overshoot settles).
    while (l.animating) {
      l.update(0.01);
      clock += 10;
    }
    expect(landed.map(([k]) => k).sort()).toEqual(added.sort());
    const touch = landed.find(([k]) => k === added[0])![1];
    expect(touch).toBeGreaterThan(A.dropMs * 0.3);
    expect(touch).toBeLessThan(A.dropMs);
    // The pieces land in the stagger order (west to east here).
    const xs = landed.map(([k]) => k % 65536);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));

    // A piece removed while it drops never lands.
    landed.length = 0;
    l.applyDelta(build(m, [0, 1], [3, 1]));
    l.update(0.01);
    const rec = new DeltaRecorder(m.w);
    bulldozeRect(m.w, rec, m.x0, m.z0 + 1, m.x0 + 3, m.z0 + 1);
    l.applyDelta(rec.take()!);
    while (l.animating) l.update(0.01);
    expect(landed).toEqual([]);
    l.dispose();
  });

  test('removed pieces sink and vanish within the removal time', () => {
    const m = testWorld('......');
    build(m, [0, 0], [5, 0]);
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const before = live(l);
    const rec = new DeltaRecorder(m.w);
    bulldozeRect(m.w, rec, m.x0, m.z0, m.x0 + 5, m.z0);
    l.applyDelta(rec.take()!);
    expect(live(l)).toBe(before); // still visible, sinking
    l.update((A.removeMs * 0.5) / 1000);
    expect(Math.max(...instanceYs(l))).toBeLessThan(0.02);
    l.update((A.removeMs * 0.6) / 1000);
    expect(live(l)).toBe(0);
    expect(l.animating).toBe(false);
    l.dispose();
  });

  test('pauseAt freezes the build animation at a time after the last delta', () => {
    const m = testWorld('..........');
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    l.applyDelta(build(m, [0, 0], [9, 0]));
    l.pauseAt(100);
    const a = instanceYs(l);
    l.update(1);
    expect(instanceYs(l)).toEqual(a);
    expect(new Set(a.map((y) => y.toFixed(4))).size).toBeGreaterThan(2); // caught mid-flight
    l.dispose();
  });

  test('road layer and preview draw the bridge model without its underpass floor (ROAD_MODEL_CROPS)', () => {
    const bridge = ROAD_TILES.street.bridge.model!;
    const below = ROAD_MODEL_CROPS[bridge].below;
    const m = testWorld('..........');
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    const props = meshes(l).find((b) => b.name === 'road-props')!;
    const gid = roadTileModels().filter((id) => !FLAT_ROAD_MODELS.has(id)).indexOf(bridge);
    expect(props.getBoundingBoxAt(gid, new Box3())!.min.y).toBeGreaterThanOrEqual(below);
    const g = new GhostLayer(fakeAssets());
    const ghostId = [...roadTileModels(), GHOST_TILE_MODEL].indexOf(bridge);
    for (const b of g.object.children as BatchedMesh[]) expect(b.getBoundingBoxAt(ghostId, new Box3())!.min.y, b.name).toBeGreaterThanOrEqual(below);
    l.dispose();
    g.dispose();
  });

  test('a terrain change under a road redraws it (a pier or a kind may change)', () => {
    const m = testWorld('....');
    build(m, [0, 0], [3, 0]);
    const l = new RoadLayer(m.w, fakeAssets(), new MeshStandardMaterial());
    let redraws = 0;
    l.onRedraw = () => redraws++;
    l.applyDelta({ layers: [{ name: 'height', idx: new Uint32Array([m.idx(1, 0)]), val: new Int32Array([0]) }] });
    expect(redraws).toBeGreaterThanOrEqual(3);
    l.dispose();
  });
});

describe('RoadLayer performance guards (13,500 road tiles of gridNetwork(8))', () => {
  test('builds in < 200 ms (median of 3 after a warm-up); a 20-piece delta applies in < 4 ms (median of 5)', () => {
    const net = gridNetwork(8);
    expect(net.w.roads.size).toBe(13_500);
    // One warm-up build (JIT), then the median of 3 (as the other performance guards of the repo do).
    new RoadLayer(net.w, fakeAssets(), new MeshStandardMaterial()).dispose();
    const builds: number[] = [];
    let l!: RoadLayer;
    for (let r = 0; r < 3; r++) {
      l?.dispose();
      const t0 = performance.now();
      l = new RoadLayer(net.w, fakeAssets(), new MeshStandardMaterial());
      builds.push(performance.now() - t0);
    }
    builds.sort((a, b) => a - b);
    expect(builds[1]).toBeLessThan(200);
    const times: number[] = [];
    for (let r = 0; r < 5; r++) {
      // A 20-tile street between two grid roads (fresh rows each round), applied to the layer.
      const z = net.zs[2 + r] + 2;
      const plan = planRoad(net.w, { type: 'street', from: z * MAP_W + net.xs[3], to: z * MAP_W + net.xs[3] + 19, mode: 'auto' });
      expect(plan.ok).toBe(true);
      const rec = new DeltaRecorder(net.w);
      commitRoad(net.w, rec, plan);
      const d = rec.take()!;
      expect((d.roadsSet?.length ?? 0)).toBeGreaterThanOrEqual(20);
      const s = performance.now();
      l.applyDelta(d);
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(4);
    l.dispose();
  });
});
