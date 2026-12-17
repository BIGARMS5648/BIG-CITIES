import { describe, expect, test } from 'vitest';
import { ROAD_FURNITURE, ROAD_LOOK, ROAD_TILES, ROUNDABOUT_TILE } from '../../content/roadTiles';
import { ROADS } from '../../content/roads';
import { DeltaRecorder } from '../../sim/delta';
import { commitRoundabout, planRoundabout, ringTiles } from '../../sim/roads/pieces';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { testWorld, type TestMap } from '../../sim/roads/testWorld';
import { Ctrl, Dir, Q_H, roadKey, type RoadTypeId } from '../../sim/types';
import { planPlacements, plannedWorld, roadPlacements, roadSurfaceY, type RoadPlacement } from './roadPlacements';

type XZ = [number, number];
const HALF_PI = Math.PI / 2;
const DXS = [0, 1, 0, -1], DZS = [-1, 0, 1, 0];

function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto') {
  const plan = planRoad(m.w, { type, from: m.idx(...from), to: m.idx(...to), mode });
  if (!plan.ok) throw new Error(`build ${from} → ${to}: ${plan.reason}`);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
  return plan;
}

const key = (m: TestMap, x: number, z: number, q = 0) => roadKey(m.idx(x, z), q);
function placements(m: TestMap, x: number, z: number, q = 0): RoadPlacement[] {
  const out: RoadPlacement[] = [];
  roadPlacements(m.w, key(m, x, z, q), out);
  return out;
}
function all(m: TestMap): RoadPlacement[] {
  const out: RoadPlacement[] = [];
  for (const k of m.w.roads.keys()) roadPlacements(m.w, k, out);
  return out;
}
/** Clockwise quarter turns of a placement (rotY = −turns · π/2). */
const turns = (p: RoadPlacement) => (((Math.round(-p.rotY / HALF_PI) % 4) + 4) % 4);
const of = (list: RoadPlacement[], id: string) => list.filter((p) => p.id === id);

describe('roadSurfaceY', () => {
  test('is the structural height plus the lift and the carriageway height of the models', () => {
    expect(roadSurfaceY(0)).toBeCloseTo(ROAD_LOOK.lift + ROAD_LOOK.surface, 9);
    expect(roadSurfaceY(6)).toBeCloseTo(6 * Q_H + ROAD_LOOK.lift + ROAD_LOOK.surface, 9);
  });
});

describe('roadPlacements: tiles', () => {
  test('a straight street tile: its model at the tile centre, turned by table + shape, carriageway at roadSurfaceY', () => {
    const m = testWorld('.....');
    build(m, [0, 0], [4, 0]); // E–W
    const p = placements(m, 2, 0);
    expect(p).toHaveLength(1);
    const t = ROAD_TILES.street.straight;
    expect(p[0].id).toBe(t.model);
    expect(p[0].x).toBe(m.x0 + 2.5);
    expect(p[0].z).toBe(m.z0 + 0.5);
    expect(p[0].y).toBeCloseTo(roadSurfaceY(0) - ROAD_LOOK.surface, 9);
    expect(turns(p[0])).toBe((t.rot + Dir.E) % 4);
  });

  test('bend, tee, crossing and end take the shape turn on top of the table turn', () => {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [4, 2]);
    build(m, [2, 0], [2, 4]);
    build(m, [0, 0], [0, 2]); // (0,2): N + E = bend, shape turn N
    build(m, [4, 0], [4, 2]); // (4,2): W + N = bend, shape turn W
    build(m, [3, 4], [0, 4]); // (2,4): N + E + W = tee missing S; (0,4): end open to E
    const cases: [XZ, 'cross' | 'bend' | 'tee' | 'end', Dir][] = [
      [[2, 2], 'cross', Dir.N], [[0, 2], 'bend', Dir.N], [[4, 2], 'bend', Dir.W], [[2, 4], 'tee', Dir.S], [[0, 4], 'end', Dir.E],
    ];
    for (const [[x, z], shape, rot] of cases) {
      const p = placements(m, x, z)[0];
      expect(p.id, `${x},${z}`).toBe(ROAD_TILES.street[shape].model);
      expect(turns(p), `${x},${z}`).toBe((ROAD_TILES.street[shape].rot + rot) % 4);
    }
  });

  test('the highway draws its barrier overlay with the overlay turn', () => {
    const m = testWorld('.....');
    build(m, [0, 0], [4, 0], 'highway');
    const p = placements(m, 2, 0);
    const t = ROAD_TILES.highway.straight;
    expect(p.map((x) => x.id)).toEqual([t.model, t.extras![0].model]);
    expect(turns(p[1])).toBe((t.extras![0].rot + Dir.E) % 4);
    expect(p[1].y).toBe(p[0].y);
  });

  test('ramps stand on their low edge; dirt ramps stretch the hill model to the rise', () => {
    const m = testWorld('0000111');
    build(m, [0, 0], [6, 0]); // gentle pair on x = 2, 3 climbing E
    const lo = placements(m, 2, 0, 0)[0], hi = placements(m, 3, 0, 1)[0];
    expect(lo.id).toBe(ROAD_TILES.street.ramp1.model);
    expect(turns(lo)).toBe((ROAD_TILES.street.ramp1.rot + Dir.E) % 4);
    expect(hi.y).toBeCloseTo(roadSurfaceY(1) - ROAD_LOOK.surface, 9);
    const d = testWorld('0000111');
    build(d, [0, 0], [6, 0], 'dirt');
    const dl = placements(d, 2, 0, 0)[0];
    const t = ROAD_TILES.dirt.ramp1;
    expect(dl.id).toBe(t.model);
    expect(dl.sy).toBe(t.sy);
    expect(dl.y).toBeCloseTo(roadSurfaceY(0) - t.surface! * t.sy!, 9);
  });

  test('the first tile on the high side of a ramp stands on an abutment filling the cliff under it', () => {
    const m = testWorld('0000111');
    build(m, [0, 0], [6, 0]); // gentle pair on x = 2, 3; the cliff between x = 3 and x = 4
    const top = of(placements(m, 4, 0, 2), ROAD_FURNITURE.fill.model);
    expect(top.map((f) => f.x)).toEqual([m.x0 + 4.5, m.x0 + 4.5]);
    expect(top.map((f) => +f.y.toFixed(6))).toEqual([0, Q_H].map((y) => +(y + ROAD_LOOK.lift).toFixed(6)));
    expect(of(placements(m, 5, 0, 2), ROAD_FURNITURE.fill.model)).toEqual([]);
    expect(of(placements(m, 1, 0, 0), ROAD_FURNITURE.fill.model)).toEqual([]);
    const s = testWorld('00011');
    build(s, [0, 0], [4, 0]); // one steep ramp on x = 2
    expect(of(placements(s, 3, 0, 2), ROAD_FURNITURE.fill.model)).toHaveLength(2);
  });

  test('a tunnel: nothing inside the hill, a portal facing out of each end', () => {
    const m = testWorld('0022200');
    build(m, [0, 0], [6, 0]);
    expect(placements(m, 3, 0)).toEqual([]);
    const west = placements(m, 2, 0), east = placements(m, 4, 0);
    expect(west.map((p) => p.id)).toEqual([ROAD_TILES.street['tunnel-portal'].model]);
    expect(turns(west[0])).toBe((ROAD_TILES.street['tunnel-portal'].rot + Dir.W) % 4);
    expect(turns(east[0])).toBe((ROAD_TILES.street['tunnel-portal'].rot + Dir.E) % 4);
  });

  test('the roundabout is one 3×3 model at its centre, drawn once for the whole ring', () => {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [1, 2]);
    const plan = planRoundabout(m.w, m.idx(3, 2));
    expect(plan.ok).toBe(true);
    commitRoundabout(m.w, new DeltaRecorder(m.w), plan);
    const ring = ringTiles(m.idx(3, 2)).map((i) => roadKey(i, 0));
    const out: RoadPlacement[] = [];
    for (const k of ring) roadPlacements(m.w, k, out);
    expect(out.map((p) => p.id)).toEqual([ROUNDABOUT_TILE.model]);
    expect([out[0].x, out[0].z]).toEqual([m.x0 + 3.5, m.z0 + 2.5]);
    // The arm outside the ring is an ordinary tile.
    expect(placements(m, 1, 2)[0].id).toBe(ROAD_TILES.street.straight.model);
  });
});

describe('roadPlacements: structures', () => {
  test('a bridge deck sits at the piece height; piers reach the water bed under both ends and every 2nd tile', () => {
    // Banks at level 1, a 5-tile river at level 0: the deck is at q 2, its frame reaches level 0.
    const m = testWorld('11~~~~~11');
    build(m, [0, 0], [8, 0]);
    const decks = [2, 3, 4, 5, 6].map((x) => placements(m, x, 0, 2));
    const t = ROAD_TILES.street.bridge;
    for (const d of decks) {
      expect(d[0].id).toBe(t.model);
      expect(d[0].y + t.surface!).toBeCloseTo(roadSurfaceY(2), 9);
    }
    const piers = decks.map((d) => of(d, ROAD_FURNITURE.pillar.model));
    // Ends (x = 2, 6) and every 2nd tile by map x (even absolute x).
    const want = [2, 3, 4, 5, 6].map((x) => x === 2 || x === 6 || (m.x0 + x) % ROAD_LOOK.pillarEvery === 0);
    expect(piers.map((p) => p.length > 0)).toEqual(want);
    for (const p of piers.flat()) {
      expect(p.y).toBeLessThan(decks[0][0].y);
      expect(p.y).toBeLessThanOrEqual(-ROAD_LOOK.pillarBelowWater + 1e-9);
    }
  });

  test('piers reach the floor and no segment is buried below it', () => {
    // River bridges one and two levels up (floor: the bed − pillarBelowWater).
    for (const map of ['11~~~~~11', '22~~~~~22']) {
      const m = testWorld(map);
      build(m, [0, 0], [8, 0]);
      const floorOf = (x: number) => (m.w.water[m.idx(x, 0)] ? -ROAD_LOOK.pillarBelowWater : 0);
      for (let x = 0; x < 9; x++) {
        const piers = all(m).filter((p) => p.id === ROAD_FURNITURE.pillar.model && Math.floor(p.x) === m.x0 + x);
        if (!piers.length) continue;
        const floor = floorOf(x);
        const deckOrigin = Math.max(...piers.map((p) => p.y)) + ROAD_LOOK.pillarStep;
        const lowest = Math.min(...piers.map((p) => p.y));
        expect(lowest, `x ${x}`).toBeLessThanOrEqual(floor + 1e-9); // reaches the floor
        expect(lowest + ROAD_LOOK.pillarStep, `x ${x}`).toBeGreaterThan(floor + ROAD_LOOK.lift + 1e-6); // not buried (beyond the z-fight lift)
        expect(deckOrigin).toBeGreaterThan(floor);
      }
    }
    // A deck whose frame already stands on the ground needs no pier at all.
    const low = testWorld('.........\n.........');
    build(low, [0, 0], [8, 0], 'street', 'elevated');
    expect(all(low).filter((q) => q.id === ROAD_FURNITURE.pillar.model && q.y + ROAD_LOOK.pillarStep <= ROAD_LOOK.lift + 1e-6)).toEqual([]);
  });

  test('no pier on a tile that holds another road; elevated ramps stand on an embankment', () => {
    const m = testWorld('.........\n.........\n.........');
    build(m, [4, 0], [4, 2]); // a street N–S under the elevated road
    build(m, [0, 1], [8, 1], 'street', 'elevated');
    const over = placements(m, 4, 1, 2);
    expect(over[0].id).toBe(ROAD_TILES.street.bridge.model);
    expect(of(over, ROAD_FURNITURE.pillar.model)).toEqual([]);
    // The upper ramp of each approach (q 1, a gentle ramp above level-0 ground) has one fill block.
    const upper = placements(m, 2, 1, 1);
    expect(upper[0].id).toBe(ROAD_TILES.street.ramp1.model);
    const fill = of(upper, ROAD_FURNITURE.fill.model);
    expect(fill).toHaveLength(1);
    expect(fill[0].y + Q_H).toBeCloseTo(upper[0].y, 9); // the block meets the ramp's underside
    expect(of(placements(m, 1, 1, 0), ROAD_FURNITURE.fill.model)).toEqual([]);
  });
});

describe('roadPlacements: furniture', () => {
  function junction(ctrl: Ctrl) {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [4, 2]);
    build(m, [2, 0], [2, 4]);
    const k = key(m, 2, 2);
    m.w.roads.set(k, { ...m.w.roads.get(k)!, ctrl });
    return { m, p: placements(m, 2, 2) };
  }

  test('a signalised crossing has a light on the right of every approach, facing the approaching driver', () => {
    const { m, p } = junction(Ctrl.Signal);
    const lights = of(p, ROAD_FURNITURE.signal.model);
    expect(lights).toHaveLength(4);
    const cx = m.x0 + 2.5, cz = m.z0 + 2.5, a = ROAD_LOOK.postInset;
    for (const l of lights) {
      // The face points to the approach side s; the post stands toward s and to the right of a
      // driver coming from s (heading opposite(s), whose right is side (s + 3) % 4).
      const s = (ROAD_FURNITURE.signal.faces + turns(l)) % 4, r = (s + 3) % 4;
      expect(l.x).toBeCloseTo(cx + a * (DXS[s] + DXS[r]), 9);
      expect(l.z).toBeCloseTo(cz + a * (DZS[s] + DZS[r]), 9);
    }
    expect(new Set(lights.map(turns)).size).toBe(4);
  });

  test('stop signs stand only at the approaches that yield', () => {
    const ns = of(junction(Ctrl.StopNS).p, ROAD_FURNITURE.stop.model).map((l) => (ROAD_FURNITURE.stop.faces + turns(l)) % 4);
    expect(ns.sort()).toEqual([Dir.N, Dir.S]);
    const ew = of(junction(Ctrl.StopEW).p, ROAD_FURNITURE.stop.model).map((l) => (ROAD_FURNITURE.stop.faces + turns(l)) % 4);
    expect(ew.sort()).toEqual([Dir.E, Dir.W]);
    expect(of(junction(Ctrl.None).p, ROAD_FURNITURE.stop.model)).toEqual([]);
  });

  test('street lights on every 4th straight street tile, sides alternating, arm over the road; none on dirt or highway', () => {
    const m = testWorld('.'.repeat(20));
    build(m, [0, 0], [19, 0]);
    const lights = of(all(m), ROAD_FURNITURE.light.model);
    const xs = lights.map((l) => Math.floor(l.x));
    expect(xs.every((x) => x % ROAD_LOOK.lightEvery === 0)).toBe(true);
    expect(lights.length).toBeGreaterThanOrEqual(4);
    const sides = lights.sort((a, b) => a.x - b.x).map((l) => Math.sign(l.z - (m.z0 + 0.5)));
    for (let i = 1; i < sides.length; i++) expect(sides[i]).toBe(-sides[i - 1]);
    for (const l of lights) {
      const arm = (ROAD_FURNITURE.light.faces + turns(l)) % 4;
      expect(arm).toBe(l.z < m.z0 + 0.5 ? Dir.S : Dir.N); // the arm reaches over the road
      expect(Math.abs(l.z - (m.z0 + 0.5))).toBeCloseTo(ROAD_LOOK.lightInset, 9);
    }
    for (const type of ['dirt', 'highway'] as const) {
      const d = testWorld('.'.repeat(20));
      build(d, [0, 0], [19, 0], type);
      expect(of(all(d), ROAD_FURNITURE.light.model)).toEqual([]);
    }
  });

  test('one-way arrows: one per lane on every 2nd straight tile and after a junction, pointing the way of travel', () => {
    const m = testWorld('..........\n..........\n..........');
    build(m, [9, 1], [0, 1], 'oneway'); // westbound
    build(m, [5, 0], [5, 2]); // a junction at x = 5
    const arrows = of(all(m), ROAD_FURNITURE.arrow.model);
    const byTile = new Map<number, RoadPlacement[]>();
    for (const a of arrows) byTile.set(Math.floor(a.x), [...(byTile.get(Math.floor(a.x)) ?? []), a]);
    for (const [x, list] of byTile) {
      expect(list).toHaveLength(ROADS.oneway.laneOffsets.length);
      expect(x % ROAD_LOOK.arrowEvery === 0 || x === m.x0 + 4).toBe(true);
      for (const a of list) expect((ROAD_FURNITURE.arrow.faces + turns(a)) % 4).toBe(Dir.W);
    }
    expect(byTile.has(m.x0 + 4)).toBe(true); // right after the junction (westbound)
    // Lanes sit right of the heading: heading W, right is N (−z).
    const lanes = byTile.get(m.x0 + 4)!.map((a) => +(a.z - (m.z0 + 1.5)).toFixed(3)).sort((a, b) => a - b);
    expect(lanes).toEqual(ROADS.oneway.laneOffsets.map((o) => +(-o).toFixed(3)).sort((a, b) => a - b));
    expect(arrows.every((a) => Math.abs(a.y - (roadSurfaceY(0) + ROAD_LOOK.arrowLift)) < 1e-9)).toBe(true);
    // Flattened to a painted marking: a few millimetres tall.
    expect(arrows.every((a) => a.sy !== undefined && a.sy === ROAD_LOOK.arrowFlat && a.sy < 0.1)).toBe(true);
  });
});

describe('planPlacements', () => {
  test('a plan that is not in the world yet draws exactly what the committed plan draws, and leaves the world alone', () => {
    const m = testWorld('0000111\n0000111\n~~~~~~~');
    build(m, [0, 0], [0, 1]);
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(6, 0), mode: 'auto' });
    expect(plan.ok).toBe(true);
    const before = new Map(m.w.roads);
    const planned = planPlacements(m.w, plan.pieces);
    expect(new Map(m.w.roads)).toEqual(before);
    commitRoad(m.w, new DeltaRecorder(m.w), plan);
    const committed = plan.pieces.map((p) => {
      const out: RoadPlacement[] = [];
      roadPlacements(m.w, roadKey(p.idx, p.q), out);
      return out;
    });
    expect(planned.map((x) => x.placements)).toEqual(committed);
    expect(planned.map((x) => x.piece)).toEqual(plan.pieces);
  });

  test('a planned roundabout previews as its 3×3 model, exactly as committed', () => {
    const m = testWorld('.......\n.......\n.......\n.......\n.......');
    build(m, [0, 2], [1, 2]);
    build(m, [5, 2], [6, 2]);
    const plan = planRoundabout(m.w, m.idx(3, 2));
    expect(plan.ok).toBe(true);
    const reservedBefore = m.w.reserved.slice();
    const planned = planPlacements(m.w, plan.pieces, { roundaboutCentre: plan.centre }).flatMap((x) => x.placements);
    expect(m.w.reserved).toEqual(reservedBefore);
    expect(planned.map((p) => p.id)).toContain(ROUNDABOUT_TILE.model);
    commitRoundabout(m.w, new DeltaRecorder(m.w), plan);
    const committed = plan.pieces.flatMap((p) => {
      const out: RoadPlacement[] = [];
      roadPlacements(m.w, roadKey(p.idx, p.q), out);
      return out;
    });
    expect(planned).toEqual(committed);
  });

  test('the planned view is a whole read-only map: iteration and size see both, writes throw', () => {
    const m = testWorld('......');
    build(m, [0, 0], [2, 0]);
    const plan = planRoad(m.w, { type: 'street', from: m.idx(2, 0), to: m.idx(5, 0), mode: 'auto' });
    const view = plannedWorld(m.w, plan.pieces).roads;
    const merged = new Map(m.w.roads);
    for (const p of plan.pieces) merged.set(roadKey(p.idx, p.q), p);
    expect(view.size).toBe(merged.size);
    expect(new Map(view)).toEqual(merged);
    expect(new Map([...view.entries()])).toEqual(merged);
    expect([...view.keys()].sort()).toEqual([...merged.keys()].sort());
    expect([...view.values()].length).toBe(merged.size);
    let n = 0;
    view.forEach(() => n++);
    expect(n).toBe(merged.size);
    expect(() => view.set(1, plan.pieces[0])).toThrow();
    expect(() => view.delete(1)).toThrow();
    expect(() => view.clear()).toThrow();
  });
});
