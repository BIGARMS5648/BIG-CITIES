import { type BatchedMesh, Color, type MeshStandardMaterial } from 'three';
import { describe, expect, test } from 'vitest';
import { GHOST_LOOK, GHOST_TINT } from '../../content/palette';
import { GHOST_TILE_MODEL } from '../../content/roadTiles';
import { DeltaRecorder } from '../../sim/delta';
import { planBulldoze } from '../../sim/roads/pieces';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { testWorld } from '../../sim/roads/testWorld';
import { roadKey } from '../../sim/types';
import { GhostLayer, ghostBulldoze, ghostRoadPlan } from './ghosts';
import { planPlacements, roadPlacements, type RoadPlacement } from './roadPlacements';
import { fakeAssets } from './testAssets';

const batches = (g: GhostLayer) => g.object.children as BatchedMesh[];
const count = (g: GhostLayer, tint: 'ok' | 'bad' | 'remove') => g.counts()[tint];

describe('GhostLayer', () => {
  test('one translucent, glowing, shadowless batch per tint that never writes depth or z-fights', () => {
    const g = new GhostLayer(fakeAssets());
    expect(batches(g)).toHaveLength(3);
    for (const [tint, b] of [['ok', batches(g)[0]], ['bad', batches(g)[1]], ['remove', batches(g)[2]]] as const) {
      const m = b.material as MeshStandardMaterial;
      expect(b.castShadow).toBe(false);
      expect(m.transparent).toBe(true);
      expect(m.opacity).toBe(GHOST_LOOK.opacity[tint]);
      expect(m.depthWrite).toBe(false);
      expect(m.polygonOffset).toBe(true);
      expect(m.polygonOffsetFactor).toBeLessThan(0);
      expect(m.color.getHex()).toBe(new Color(GHOST_TINT[tint]).getHex());
      expect(m.emissiveIntensity).toBe(GHOST_LOOK.glow[tint]);
    }
    g.dispose();
  });

  test('add/addTile collect, commit shows exactly the collected set, clear + commit empties it', () => {
    const g = new GhostLayer(fakeAssets());
    const p: RoadPlacement = { id: 'city-kit-roads/road-straight', x: 1.5, y: 0, z: 2.5, rotY: 0, scale: 1 };
    g.add(p, 'ok');
    g.add(p, 'bad');
    g.addTile(4, 5, 0.5, 'remove');
    expect(count(g, 'ok')).toBe(0); // nothing shows before commit
    g.commit();
    expect([count(g, 'ok'), count(g, 'bad'), count(g, 'remove')]).toEqual([1, 1, 1]);
    g.add(p, 'ok');
    g.commit(); // replaces, does not accumulate
    expect([count(g, 'ok'), count(g, 'bad'), count(g, 'remove')]).toEqual([1, 0, 0]);
    g.clear();
    g.commit();
    expect(count(g, 'ok')).toBe(0);
    expect(g.models()).toContain(GHOST_TILE_MODEL);
    g.dispose();
  });
});

describe('ghostRoadPlan / ghostBulldoze', () => {
  test('a valid plan shows the same models as the built road would, all ok', () => {
    const m = testWorld('......');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const want = planPlacements(m.w, plan.pieces).flatMap((x) => x.placements).length;
    expect(count(g, 'ok')).toBe(want);
    expect(count(g, 'bad')).toBe(0);
    g.dispose();
  });

  test('an invalid plan still shows its road: invalid tiles red with a slab under them, the rest white', () => {
    const m = testWorld('..B...');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    expect(plan.ok).toBe(false);
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const bad = plan.tiles.filter((t) => !t.valid).length;
    expect(bad).toBe(1);
    expect(count(g, 'bad')).toBe(2 * bad); // the tile's road model and its slab
    expect(count(g, 'ok')).toBeGreaterThanOrEqual(plan.tiles.length - bad);
    g.dispose();
  });

  test("with rest = 'bad' the whole plan is red; the failing tiles keep their slab", () => {
    const m = testWorld('..B...');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan, 'bad');
    g.commit();
    const usual = new GhostLayer(fakeAssets());
    ghostRoadPlan(usual, m.w, plan);
    usual.commit();
    expect(count(g, 'ok')).toBe(0);
    expect(count(g, 'bad')).toBe(count(usual, 'ok') + count(usual, 'bad'));
    g.dispose();
    usual.dispose();
  });

  test('a bulldoze plan tints what goes orange and what stays red', () => {
    const m = testWorld('......');
    commitRoad(m.w, new DeltaRecorder(m.w), planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' }));
    const plan = planBulldoze(m.w, m.x0 + 1, m.z0, m.x0 + 2, m.z0);
    const g = new GhostLayer(fakeAssets());
    ghostBulldoze(g, m.w, plan);
    g.commit();
    const want: RoadPlacement[] = [];
    for (const k of plan.remove) roadPlacements(m.w, k, want);
    expect(count(g, 'remove')).toBe(want.length);
    expect(m.w.roads.has(roadKey(m.idx(1, 0), 0))).toBe(true); // previews never change the world
    g.dispose();
  });
});
