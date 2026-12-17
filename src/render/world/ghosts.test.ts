import { type BatchedMesh, Color, type MeshStandardMaterial } from 'three';
import { describe, expect, test } from 'vitest';
import { GHOST_LOOK } from '../../content/palette';
import { GHOST_TILE_MODEL, ROAD_LOOK } from '../../content/roadTiles';
import { DeltaRecorder } from '../../sim/delta';
import { pieceKind, planBulldoze } from '../../sim/roads/pieces';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { testWorld } from '../../sim/roads/testWorld';
import { Ctrl, Dir, LEVEL_H, roadKey, Water } from '../../sim/types';
import { WATER_DEPTH } from '../terrain/water';
import { failMarkY, GhostLayer, ghostBulldoze, ghostRoadPlan, type GhostTint } from './ghosts';
import { planPlacements, roadPlacements, roadSurfaceY, type RoadPlacement } from './roadPlacements';
import { fakeAssets } from './testAssets';

const TINTS = Object.keys(GHOST_LOOK) as GhostTint[];
const batches = (g: GhostLayer) => g.object.children as BatchedMesh[];
const count = (g: GhostLayer, tint: GhostTint) => g.counts()[tint];
/** World y of the top of a slab placed by addTile (GHOST_TILE_MODEL is placed ROAD_LOOK.surface below the y asked for). */
const slabY = (p: RoadPlacement) => p.y + ROAD_LOOK.surface;

describe('GhostLayer', () => {
  test('one translucent, shadowless batch per style that never writes depth or z-fights, its look from GHOST_LOOK', () => {
    const g = new GhostLayer(fakeAssets());
    expect(batches(g).map((b) => b.name)).toEqual(TINTS.map((t) => `road-ghost-${t}`));
    for (const b of batches(g)) {
      const look = GHOST_LOOK[b.name.replace('road-ghost-', '') as GhostTint];
      const m = b.material as MeshStandardMaterial;
      expect(b.castShadow).toBe(false);
      expect(m.transparent).toBe(true);
      expect(m.opacity).toBe(look.opacity);
      expect(m.depthWrite).toBe(false);
      expect(m.polygonOffset).toBe(true);
      expect(m.polygonOffsetFactor).toBeLessThan(0);
      expect(m.color.getHex()).toBe(new Color(look.tint).getHex());
      expect(m.emissive.getHex()).toBe(new Color(look.tint).getHex());
      expect(m.emissiveIntensity).toBe(look.glow);
      expect(m.vertexColors).toBe(look.own); // the models' own colours (lane lines, kerbs, dirt) show through
    }
    // The refusal marks (a failing tile, a plan refused as a whole) draw after (over) every other preview.
    const order = (t: GhostTint) => batches(g).find((b) => b.name === `road-ghost-${t}`)!.renderOrder;
    for (const mark of ['fail', 'deny'] as const)
      for (const t of TINTS) if (t !== 'fail' && t !== 'deny') expect(order(mark)).toBeGreaterThan(order(t));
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
    expect(g.counts()).toEqual({ ok: 1, bad: 1, fail: 0, deny: 0, remove: 1, under: 0 });
    expect(g.shown('remove')).toEqual([{ id: GHOST_TILE_MODEL, x: 4.5, y: 0.5 - ROAD_LOOK.surface, z: 5.5, rotY: 0, scale: 1 }]);
    g.add(p, 'ok');
    g.commit(); // replaces, does not accumulate
    expect(g.counts()).toEqual({ ok: 1, bad: 0, fail: 0, deny: 0, remove: 0, under: 0 });
    expect(g.shown('ok')).toEqual([p]);
    g.clear();
    g.commit();
    expect(count(g, 'ok')).toBe(0);
    expect(g.models()).toContain(GHOST_TILE_MODEL);
    g.dispose();
  });
});

describe('ghostRoadPlan / ghostBulldoze', () => {
  test('a valid plan on the ground shows the same models as the built road would, all ok, no footprint', () => {
    const m = testWorld('......');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const want = planPlacements(m.w, plan.pieces).flatMap((x) => x.placements);
    expect(g.shown('ok')).toEqual(want);
    expect(g.counts()).toMatchObject({ bad: 0, fail: 0, deny: 0, under: 0 });
    g.dispose();
  });

  test('a raised plan casts a footprint on the ground under each raised piece, so its height reads as the gap', () => {
    const m = testWorld('..........');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(9, 0), mode: 'elevated' });
    expect(plan.ok).toBe(true);
    const raised = plan.pieces.filter((p) => pieceKind(m.w, p) === 'bridge');
    expect(raised.length).toBeGreaterThan(2);
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const under = g.shown('under');
    expect(under.map((p) => [p.x - 0.5, p.z - 0.5])).toEqual(raised.map((p) => [p.idx % 240, Math.floor(p.idx / 240)]));
    for (const p of under) expect(slabY(p)).toBeCloseTo(0, 6); // level-0 ground
    expect(count(g, 'ok')).toBe(planPlacements(m.w, plan.pieces).flatMap((x) => x.placements).length);
    g.dispose();
  });

  test('a bridge plan puts its footprint on the water surface', () => {
    const m = testWorld('1~~~~1');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    expect(plan.ok).toBe(true);
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const wet = g.shown('under').filter((p) => m.w.water[m.idx(p.x - 0.5 - m.x0, p.z - 0.5 - m.z0)] !== Water.None);
    expect(wet.length).toBe(4);
    for (const p of wet) expect(slabY(p)).toBeCloseTo(m.w.height[m.idx(p.x - 0.5 - m.x0, 0)] * LEVEL_H - WATER_DEPTH, 6);
    g.dispose();
  });

  test('an invalid plan still shows its road: the failing tiles muted with an opaque marker on them, the rest ok', () => {
    const m = testWorld('..B...');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' });
    expect(plan.ok).toBe(false);
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan);
    g.commit();
    const failing = plan.tiles.filter((t) => !t.valid);
    expect(failing).toHaveLength(1);
    expect(count(g, 'bad')).toBe(1); // the failing tile's road model
    expect(g.shown('fail').map((p) => [p.x - 0.5 - m.x0, p.z - 0.5 - m.z0])).toEqual([[2, 0]]);
    expect(count(g, 'ok')).toBeGreaterThanOrEqual(plan.tiles.length - 1);
    g.dispose();
  });

  test("with rest = 'bad' the whole plan is muted; the failing tiles keep their marker", () => {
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
    expect(g.shown('fail')).toEqual(usual.shown('fail'));
    expect(count(g, 'deny')).toBe(0); // its failing tiles say where it fails: no whole-plan mark
    g.dispose();
    usual.dispose();
  });

  test('a plan that will not be built though no tile fails (the city cannot pay) is marked red on every tile', () => {
    const m = testWorld('..........');
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(9, 0), mode: 'elevated' });
    expect(plan.ok && plan.tiles.every((t) => t.valid)).toBe(true);
    const g = new GhostLayer(fakeAssets());
    ghostRoadPlan(g, m.w, plan, 'bad'); // as the road tool draws a plan the city cannot pay for
    g.commit();
    expect(count(g, 'ok')).toBe(0);
    expect(count(g, 'bad')).toBe(planPlacements(m.w, plan.pieces).flatMap((x) => x.placements).length);
    expect(count(g, 'fail')).toBe(0);
    const deny = g.shown('deny');
    expect(deny.map((p) => [p.x - 0.5, p.z - 0.5])).toEqual(plan.pieces.map((p) => [p.idx % 240, Math.floor(p.idx / 240)]));
    deny.forEach((p, i) => expect(slabY(p)).toBeCloseTo(failMarkY(m.w, plan.pieces[i]), 9)); // on a ramp's top, on a raised deck
    // The same plan when it can be built carries none.
    const ok = new GhostLayer(fakeAssets());
    ghostRoadPlan(ok, m.w, plan);
    ok.commit();
    expect(count(ok, 'deny')).toBe(0);
    g.dispose();
    ok.dispose();
  });

  test('a failing-tile marker sits on the highest road surface of its tile: the planned piece or one already there', () => {
    const m = testWorld('......');
    const idx = m.idx(2, 0);
    const piece = { idx, q: 0, type: 'street' as const, conn: 0b1010, exits: 0b1010, ramp: 2 as const, rampDir: Dir.E, ctrl: Ctrl.None };
    expect(failMarkY(m.w, piece)).toBeCloseTo(roadSurfaceY(2), 9); // the top of the ramp
    m.w.roads.set(roadKey(idx, 6), { ...piece, q: 6, ramp: 0 }); // an elevated road over the tile
    expect(failMarkY(m.w, piece)).toBeCloseTo(roadSurfaceY(6), 9);
    m.w.roads.set(roadKey(m.idx(3, 0), 8), { ...piece, idx: m.idx(3, 0), q: 8, ramp: 0 }); // the next tile's do not count
    expect(failMarkY(m.w, piece)).toBeCloseTo(roadSurfaceY(6), 9);
  });

  test('a failing-tile marker is never buried: over a tunnel it sits on the ground of the hill', () => {
    const m = testWorld('..33..');
    const idx = m.idx(2, 0);
    const tunnel = { idx, q: 0, type: 'street' as const, conn: 0b1010, exits: 0b1010, ramp: 0 as const, rampDir: Dir.E, ctrl: Ctrl.None };
    expect(failMarkY(m.w, tunnel)).toBeCloseTo(roadSurfaceY(2 * 3), 9); // the hill's top, level 3
    expect(failMarkY(m.w, { ...tunnel, idx: m.idx(0, 0) })).toBeCloseTo(roadSurfaceY(0), 9); // flat ground: the road itself
  });

  test('a bulldoze plan tints what goes amber and marks what must stay', () => {
    const m = testWorld('......');
    commitRoad(m.w, new DeltaRecorder(m.w), planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(5, 0), mode: 'auto' }));
    const plan = planBulldoze(m.w, m.x0 + 1, m.z0, m.x0 + 2, m.z0);
    const g = new GhostLayer(fakeAssets());
    ghostBulldoze(g, m.w, plan);
    g.commit();
    const want: RoadPlacement[] = [];
    for (const k of plan.remove) roadPlacements(m.w, k, want);
    expect(g.shown('remove')).toEqual(want);
    expect(m.w.roads.has(roadKey(m.idx(1, 0), 0))).toBe(true); // previews never change the world
    // The ground end of an elevated road anchors its ramp: bulldozing only it keeps it, marked.
    const e = testWorld('..........');
    commitRoad(e.w, new DeltaRecorder(e.w), planRoad(e.w, { type: 'street', from: e.idx(0, 0), to: e.idx(9, 0), mode: 'elevated' }));
    const kept = planBulldoze(e.w, e.x0, e.z0, e.x0, e.z0);
    expect(kept.kept.length).toBeGreaterThan(0);
    const k = new GhostLayer(fakeAssets());
    ghostBulldoze(k, e.w, kept);
    k.commit();
    const keptAt: RoadPlacement[] = [];
    for (const { key } of kept.kept) roadPlacements(e.w, key, keptAt);
    expect(k.shown('fail')).toEqual(keptAt);
    g.dispose();
    k.dispose();
  });
});
