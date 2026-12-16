import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { hashWorld } from '../hash';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { Dir, Feature, MAP_H, MAP_W, Zone, roadKey, type RoadTypeId } from '../types';
import { ROADS, ROAD_COST_MULT } from '../../content/roads';
import { roadNeighbour } from './network';
import { ROAD_ERROR_KEYS, commitRoad, planRoad, type RoadPlan } from './placement';
import { testWorld, type TestMap } from './testWorld';

const N = 1 << Dir.N, E = 1 << Dir.E, S = 1 << Dir.S, W = 1 << Dir.W;
type XZ = [number, number];

const cmd = (m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto', via?: XZ) => ({
  t: 'road.build' as const, type, from: m.idx(...from), to: m.idx(...to), mode, ...(via ? { via: m.idx(...via) } : {}),
});

/** Plans and, when valid, commits. */
function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto', via?: XZ): RoadPlan {
  const plan = planRoad(m.w, cmd(m, from, to, type, mode, via));
  if (plan.ok) commitRoad(m.w, new DeltaRecorder(m.w), plan);
  return plan;
}
const at = (m: TestMap, x: number, z: number, q: number) => m.w.roads.get(roadKey(m.idx(x, z), q));
const shape = (m: TestMap, x: number, z: number, q: number) => {
  const p = at(m, x, z, q);
  return p && { q: p.q, ramp: p.ramp, rampDir: p.ramp ? p.rampDir : undefined };
};

describe('planRoad on flat land', () => {
  test('straight road on flat land connects tiles and costs per tile', () => {
    const m = testWorld('.......');
    const plan = build(m, [0, 0], [4, 0]);
    expect(plan.ok).toBe(true);
    expect(plan.cost).toBe(5 * ROADS.street.cost);
    expect(plan.tiles.map((t) => [t.kind, t.valid, t.q, t.ramp])).toEqual(Array(5).fill(['ground', true, 0, 0]));
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 0, 0)!.conn)).toEqual([E, E | W, E | W, E | W, W]);
    for (let x = 0; x < 5; x++) {
      const p = at(m, x, 0, 0)!;
      expect(p.exits).toBe(p.conn);
      expect(p.type).toBe('street');
    }
    expect(at(m, 5, 0, 0)).toBeUndefined();
  });

  test('an L path goes along the longer axis first, or through via', () => {
    const m = testWorld('......\n......\n......\n......');
    const plan = planRoad(m.w, cmd(m, [0, 0], [4, 2]));
    expect(plan.tiles.map((t) => t.idx)).toEqual([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [4, 1], [4, 2]].map(([x, z]) => m.idx(x, z)));
    const viaPlan = planRoad(m.w, cmd(m, [0, 0], [4, 2], 'street', 'auto', [0, 2]));
    expect(viaPlan.tiles.map((t) => t.idx)).toEqual([[0, 0], [0, 1], [0, 2], [1, 2], [2, 2], [3, 2], [4, 2]].map(([x, z]) => m.idx(x, z)));
    build(m, [0, 0], [4, 2]);
    expect(at(m, 4, 0, 0)!.conn).toBe(W | S);
  });

  test('planning never changes the world', () => {
    const m = testWorld('0011~~11\n00B00000');
    const before = hashWorld(m.w);
    planRoad(m.w, cmd(m, [0, 0], [7, 0]));
    planRoad(m.w, cmd(m, [0, 1], [7, 1], 'highway', 'elevated'));
    expect(hashWorld(m.w)).toBe(before);
  });

  test('paths that leave the map or overlap themselves are rejected', () => {
    const m = testWorld('......');
    for (const bad of [-1, MAP_W * MAP_H, 1.5, Number.NaN]) {
      const plan = planRoad(m.w, { t: 'road.build', type: 'street', from: bad, to: m.idx(3, 0), mode: 'auto' });
      expect(plan).toMatchObject({ ok: false, reason: 'err.road.outOfMap', cost: 0, tiles: [] });
    }
    expect(planRoad(m.w, cmd(m, [0, 0], [2, 0], 'street', 'auto', [4, 0]))).toMatchObject({ ok: false, reason: 'err.road.overlap' });
    expect(planRoad(m.w, { ...cmd(m, [0, 0], [2, 0]), type: 'tram' as RoadTypeId })).toMatchObject({ ok: false, reason: 'err.badCommand' });
  });

  test('every reason a plan can return is listed in ROAD_ERROR_KEYS', () => {
    for (const k of ['err.road.unowned', 'err.road.outOfMap', 'err.road.building', 'err.road.water', 'err.road.tooSteep',
      'err.road.rampJunction', 'err.road.clearance', 'err.road.bridgeTooLong', 'err.road.tunnel', 'err.noMoney']) {
      expect(ROAD_ERROR_KEYS).toContain(k);
    }
  });

  test('features and zones on built ground and ramp tiles are cleared, not under bridges or above tunnels', () => {
    const m = testWorld('T.Z..');
    build(m, [0, 0], [4, 0]);
    expect(m.w.feature[m.idx(0, 0)]).toBe(Feature.None);
    expect(m.w.zone[m.idx(2, 0)]).toBe(Zone.None);
    const hill = testWorld('00000111\n00222200\n.........');
    hill.w.feature[hill.idx(4, 0)] = Feature.Bush; // under the upper ramp
    hill.w.feature[hill.idx(3, 1)] = Feature.Tree; // on the hill above the tunnel
    hill.w.zone[hill.idx(4, 2)] = Zone.ResLow; // under the elevated deck
    build(hill, [0, 0], [7, 0]);
    build(hill, [0, 1], [7, 1]);
    build(hill, [0, 2], [8, 2], 'street', 'elevated');
    expect(hill.w.feature[hill.idx(4, 0)]).toBe(Feature.None);
    expect(hill.w.feature[hill.idx(3, 1)]).toBe(Feature.Tree);
    expect(hill.w.zone[hill.idx(4, 2)]).toBe(Zone.ResLow);
  });
});

describe('slopes', () => {
  test('one level up inserts two gentle ramps when there is room, one steep ramp otherwise', () => {
    const gentle = testWorld('00000111');
    const g = build(gentle, [0, 0], [7, 0]);
    expect(g.ok).toBe(true);
    expect([0, 1, 2, 3, 4, 5].map((x) => g.tiles[x].q)).toEqual([0, 0, 0, 0, 1, 2]);
    expect(shape(gentle, 3, 0, 0)).toEqual({ q: 0, ramp: 1, rampDir: Dir.E });
    expect(shape(gentle, 4, 0, 1)).toEqual({ q: 1, ramp: 1, rampDir: Dir.E });
    expect(shape(gentle, 5, 0, 2)).toEqual({ q: 2, ramp: 0, rampDir: undefined });
    expect(g.cost).toBe(6 * 30 + 2 * 30 * ROAD_COST_MULT.gentleRamp);
    // The upper ramp of a pair is above the low ground with both edges: it counts as a bridge piece.
    expect(g.tiles.map((t) => t.kind)).toEqual(['ground', 'ground', 'ground', 'ground', 'bridge', 'ground', 'ground', 'ground']);

    const steep = testWorld('0011');
    const s = build(steep, [0, 0], [3, 0]);
    expect(s.ok).toBe(true);
    expect(shape(steep, 1, 0, 0)).toEqual({ q: 0, ramp: 2, rampDir: Dir.E });
    expect(s.cost).toBe(3 * 30 + 30 * ROAD_COST_MULT.steepRamp);
  });

  test('highways never use steep ramps', () => {
    const m = testWorld('0011');
    const plan = planRoad(m.w, cmd(m, [0, 0], [3, 0], 'highway'));
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe('err.road.tooSteep');
    expect(plan.tiles[1]).toMatchObject({ valid: false, reason: 'err.road.tooSteep' });
    const room = testWorld('00000111');
    expect(planRoad(room.w, cmd(room, [0, 0], [7, 0], 'highway')).ok).toBe(true);
  });

  test('a junction where the first gentle ramp would go forces a steep ramp', () => {
    const m = testWorld('......\n000011\n......');
    build(m, [2, 0], [2, 2]);
    expect(build(m, [0, 1], [5, 1]).ok).toBe(true);
    expect(shape(m, 3, 1, 0)).toEqual({ q: 0, ramp: 2, rampDir: Dir.E });
    expect(at(m, 2, 1, 0)!.conn).toBe(N | E | S | W);
  });

  test('a descent is the mirror image', () => {
    const m = testWorld('11100000');
    expect(build(m, [0, 0], [7, 0]).ok).toBe(true);
    expect(shape(m, 2, 0, 2)).toEqual({ q: 2, ramp: 0, rampDir: undefined });
    expect(shape(m, 3, 0, 1)).toEqual({ q: 1, ramp: 1, rampDir: Dir.W });
    expect(shape(m, 4, 0, 0)).toEqual({ q: 0, ramp: 1, rampDir: Dir.W });
    expect(shape(m, 5, 0, 0)).toEqual({ q: 0, ramp: 0, rampDir: undefined });
  });

  test('a two-level climb chains four gentle ramps directly when each level is two tiles wide', () => {
    const m = testWorld('00011222');
    const plan = build(m, [0, 0], [7, 0]);
    expect(plan.ok).toBe(true);
    expect(plan.tiles.map((t) => [t.q, t.ramp])).toEqual([[0, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 0], [4, 0], [4, 0]]);
    // Edge heights agree along the whole run.
    for (let x = 0; x < 7; x++) {
      const k = roadKey(m.idx(x, 0), plan.tiles[x].q);
      expect(roadNeighbour(m.w, k, Dir.E)).toBe(roadKey(m.idx(x + 1, 0), plan.tiles[x + 1].q));
    }
  });

  test('the flat tile at the top or bottom of a ramp pair may bend', () => {
    const climb = testWorld('0000111\n....111\n....111');
    const plan = build(climb, [0, 0], [4, 2], 'street', 'auto', [4, 0]);
    expect(plan.ok, plan.reason).toBe(true);
    expect(plan.tiles.map((t) => [t.q, t.ramp])).toEqual([[0, 0], [0, 0], [0, 1], [1, 1], [2, 0], [2, 0], [2, 0]]);
    expect(at(climb, 4, 0, 2)!.conn).toBe(W | S);
    const descent = testWorld('1110000\n0000000\n0000000');
    const down = build(descent, [0, 0], [5, 2], 'street', 'auto', [5, 0]);
    expect(down.ok, down.reason).toBe(true);
    expect(at(descent, 5, 0, 0)!.conn).toBe(W | S);
  });

  test('a cliff of two levels going down is too steep', () => {
    const m = testWorld('2200');
    expect(planRoad(m.w, cmd(m, [0, 0], [3, 0]))).toMatchObject({ ok: false, reason: 'err.road.tooSteep' });
  });

  test('a bend or junction on a ramp tile is rejected', () => {
    // The step comes right after the bend: the only low tile is the corner.
    const bend = testWorld('000\n111');
    const plan = planRoad(bend.w, cmd(bend, [0, 0], [2, 1], 'street', 'auto', [2, 0]));
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe('err.road.rampJunction');
    expect(plan.tiles[2]).toMatchObject({ valid: false, reason: 'err.road.rampJunction', ramp: 2 });

    // A street crossing an existing ramp at the ramp's own height would make a junction on it.
    const m = testWorld('.....\n00011\n.....');
    build(m, [0, 1], [4, 1]);
    expect(shape(m, 1, 1, 0)).toEqual({ q: 0, ramp: 1, rampDir: Dir.E });
    const cross = planRoad(m.w, cmd(m, [1, 0], [1, 2]));
    expect(cross).toMatchObject({ ok: false, reason: 'err.road.rampJunction' });
    expect(cross.tiles[1].valid).toBe(false);

    // A path may not end on a ramp: a step right at the start has no room.
    const start = testWorld('011');
    expect(planRoad(start.w, cmd(start, [0, 0], [2, 0]))).toMatchObject({ ok: false, reason: 'err.road.rampJunction' });
  });
});

describe('bridges', () => {
  test('crossing water becomes a bridge at the bank height', () => {
    const m = testWorld('11~~~11');
    const plan = build(m, [0, 0], [6, 0]);
    expect(plan.ok).toBe(true);
    expect(plan.tiles.map((t) => [t.q, t.kind])).toEqual([
      [2, 'ground'], [2, 'ground'], [2, 'bridge'], [2, 'bridge'], [2, 'bridge'], [2, 'ground'], [2, 'ground'],
    ]);
    expect(plan.cost).toBe(4 * 30 + 3 * 30 * ROAD_COST_MULT.bridge);
    expect(at(m, 3, 0, 2)!.conn).toBe(E | W);
  });

  test('dirt roads cannot cross water', () => {
    const m = testWorld('11~~~11');
    const plan = planRoad(m.w, cmd(m, [0, 0], [6, 0], 'dirt'));
    expect(plan).toMatchObject({ ok: false, reason: 'err.road.water' });
    expect(plan.tiles.map((t) => t.valid)).toEqual([true, true, false, false, false, true, true]);
  });

  test('banks one level apart get ramps on the low bank', () => {
    const m = testWorld('0000~~~11');
    const plan = build(m, [0, 0], [8, 0]);
    expect(plan.ok).toBe(true);
    expect(plan.tiles.map((t) => [t.q, t.ramp])).toEqual([[0, 0], [0, 0], [0, 1], [1, 1], [2, 0], [2, 0], [2, 0], [2, 0], [2, 0]]);
  });

  test('bridges longer than 40 tiles, or ending in water, are rejected', () => {
    const ok = testWorld(`11${'~'.repeat(40)}11`, { x0: 96 });
    expect(planRoad(ok.w, cmd(ok, [0, 0], [43, 0])).ok).toBe(true);
    const long = testWorld(`11${'~'.repeat(41)}11`, { x0: 96 });
    expect(planRoad(long.w, cmd(long, [0, 0], [44, 0]))).toMatchObject({ ok: false, reason: 'err.road.bridgeTooLong' });
    const end = testWorld('11~~~');
    expect(planRoad(end.w, cmd(end, [0, 0], [4, 0]))).toMatchObject({ ok: false, reason: 'err.road.water' });
  });

  test('a bridge needs a straight flat tile at each end before a bend', () => {
    const m = testWorld('1~~~11\n....11\n....11');
    const bad = planRoad(m.w, cmd(m, [0, 0], [4, 2], 'street', 'auto', [4, 0]));
    expect(bad).toMatchObject({ ok: false, reason: 'err.road.rampJunction' });
    expect(bad.tiles[4].valid).toBe(false);
    expect(planRoad(m.w, cmd(m, [0, 0], [5, 2], 'street', 'auto', [5, 0])).ok).toBe(true);
  });
});

describe('tunnels', () => {
  test('a hill two levels high becomes a tunnel and leaves the surface buildable', () => {
    const m = testWorld('002222200\n002222200\n002222200');
    m.w.buildingAt[m.idx(5, 1)] = 1; // a building on the hill above the tunnel does not matter
    const plan = build(m, [0, 1], [8, 1]);
    expect(plan.ok).toBe(true);
    expect(plan.tiles.map((t) => t.kind)).toEqual(['ground', 'ground', 'tunnel', 'tunnel', 'tunnel', 'tunnel', 'tunnel', 'ground', 'ground']);
    expect(plan.tiles.every((t) => t.q === 0 && t.ramp === 0)).toBe(true);
    expect(plan.cost).toBe(4 * 30 + 5 * 30 * ROAD_COST_MULT.tunnel);
    // A street on the hill's surface crosses above the tunnel without connecting to it.
    const top = build(m, [4, 0], [4, 2]);
    expect(top.ok).toBe(true);
    expect(at(m, 4, 1, 4)!.conn).toBe(N | S);
    expect(at(m, 4, 1, 0)!.conn).toBe(E | W);
  });

  test('a tunnel must come out at its entry level within 30 tiles', () => {
    const blind = testWorld('0022222');
    expect(planRoad(blind.w, cmd(blind, [0, 0], [6, 0]))).toMatchObject({ ok: false, reason: 'err.road.tunnel' });
    const ok = testWorld(`00${'2'.repeat(30)}00`, { x0: 96 });
    expect(planRoad(ok.w, cmd(ok, [0, 0], [33, 0])).ok).toBe(true);
    const long = testWorld(`00${'2'.repeat(31)}00`, { x0: 96 });
    expect(planRoad(long.w, cmd(long, [0, 0], [34, 0]))).toMatchObject({ ok: false, reason: 'err.road.tunnel' });
  });
});

describe('elevated roads and clearance', () => {
  const nineByThree = () => testWorld('.........\n.........\n.........');

  test('elevated road over an existing street keeps both and they are not connected', () => {
    const m = nineByThree();
    build(m, [4, 0], [4, 2]);
    const plan = build(m, [0, 1], [8, 1], 'street', 'elevated');
    expect(plan.ok).toBe(true);
    expect(plan.tiles.map((t) => [t.q, t.ramp])).toEqual([[0, 0], [0, 1], [1, 1], [2, 0], [2, 0], [2, 0], [1, 1], [0, 1], [0, 0]]);
    expect(plan.tiles.map((t) => t.kind)).toEqual(['ground', 'ground', 'bridge', 'bridge', 'bridge', 'bridge', 'bridge', 'ground', 'ground']);
    expect(plan.cost).toBe(2 * 30 + 4 * 30 * ROAD_COST_MULT.gentleRamp + 3 * 30 * ROAD_COST_MULT.elevated);
    expect(at(m, 4, 1, 0)!.conn).toBe(N | S);
    expect(at(m, 4, 1, 2)!.conn).toBe(E | W);
    expect(roadNeighbour(m.w, roadKey(m.idx(4, 1), 2), Dir.N)).toBe(-1);
    expect(roadNeighbour(m.w, roadKey(m.idx(4, 1), 0), Dir.E)).toBe(-1);
    expect(roadNeighbour(m.w, roadKey(m.idx(4, 1), 0), Dir.N)).toBe(roadKey(m.idx(4, 0), 0));
    expect(shape(m, 6, 1, 1)).toEqual({ q: 1, ramp: 1, rampDir: Dir.W });
  });

  test('an elevated run needs six tiles and may not pass over buildings', () => {
    const m = nineByThree();
    expect(planRoad(m.w, cmd(m, [0, 1], [4, 1], 'street', 'elevated'))).toMatchObject({ ok: false, reason: 'err.road.tooShort' });
    m.w.buildingAt[m.idx(4, 1)] = 1;
    expect(planRoad(m.w, cmd(m, [0, 1], [8, 1], 'street', 'elevated'))).toMatchObject({ ok: false, reason: 'err.road.building' });
  });

  test('a road passing too close under an elevated ramp is a clearance violation', () => {
    const m = nineByThree();
    build(m, [0, 1], [8, 1], 'street', 'elevated');
    // Tile 2 holds the upper gentle ramp (q 1..2): a ground street at q 0 is only one q below it.
    expect(planRoad(m.w, cmd(m, [2, 0], [2, 2]))).toMatchObject({ ok: false, reason: 'err.road.clearance' });
    // Tile 4 holds the deck at q 2: a ground street fits under it.
    expect(build(m, [4, 0], [4, 2]).ok).toBe(true);
  });
});

describe('one-way roads and type changes', () => {
  const grid = () => testWorld('.....\n.....\n.....');

  test('a one-way road drawn west to east only exits eastward', () => {
    const m = grid();
    build(m, [0, 1], [4, 1], 'oneway');
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 1, 0)!.exits)).toEqual([E, E, E, E, 0]);
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 1, 0)!.conn)).toEqual([E, E | W, E | W, E | W, W]);
  });

  test('a street crossing a one-way road can turn onto it only eastward', () => {
    const m = grid();
    build(m, [0, 1], [4, 1], 'oneway');
    build(m, [2, 0], [2, 2]);
    const x = at(m, 2, 1, 0)!;
    expect(x.conn).toBe(N | E | S | W);
    expect(x.exits).toBe(N | E | S);
    expect(x.type).toBe('oneway');
    expect(at(m, 2, 0, 0)!.exits).toBe(S);
  });

  test('a one-way road ending on a two-way street does not get an exit back', () => {
    const m = grid();
    build(m, [4, 0], [4, 2]);
    build(m, [0, 1], [4, 1], 'oneway');
    expect(at(m, 4, 1, 0)!.conn).toBe(N | S | W);
    expect(at(m, 4, 1, 0)!.exits).toBe(N | S);
    expect(at(m, 3, 1, 0)!.exits).toBe(E);
  });

  test('building along a road with another type upgrades it and rewrites one-way exits', () => {
    const m = grid();
    build(m, [0, 1], [4, 1]);
    const up = build(m, [4, 1], [0, 1], 'oneway');
    expect(up.ok).toBe(true);
    expect(up.cost).toBe(5 * (ROADS.oneway.cost - 0.5 * ROADS.street.cost));
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 1, 0)!.type)).toEqual(Array(5).fill('oneway'));
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 1, 0)!.exits)).toEqual([0, W, W, W, W]);
    const down = build(m, [0, 1], [4, 1], 'dirt');
    expect(down.cost).toBe(0);
    expect([0, 1, 2, 3, 4].map((x) => at(m, x, 1, 0)!.exits)).toEqual([E, E | W, E | W, E | W, W]);
  });

  test('re-drawing a road with its own type changes nothing and costs nothing', () => {
    const m = grid();
    build(m, [0, 1], [4, 1]);
    const h = hashWorld(m.w);
    const again = build(m, [0, 1], [4, 1]);
    expect(again).toMatchObject({ ok: true, cost: 0, pieces: [] });
    expect(hashWorld(m.w)).toBe(h);
  });

  test('a single tile connects to a road next to it, and needs one', () => {
    const m = grid();
    expect(planRoad(m.w, cmd(m, [2, 1], [2, 1]))).toMatchObject({ ok: false, reason: 'err.road.tooShort' });
    build(m, [0, 1], [2, 1]);
    const stub = build(m, [3, 1], [3, 1]);
    expect(stub).toMatchObject({ ok: true, cost: ROADS.street.cost });
    expect(at(m, 3, 1, 0)!.conn).toBe(W);
    expect(at(m, 2, 1, 0)!.conn).toBe(E | W);
    expect(at(m, 2, 1, 0)!.exits).toBe(E | W);
    expect(planRoad(m.w, cmd(m, [2, 2], [2, 2], 'oneway'))).toMatchObject({ ok: false, reason: 'err.road.tooShort' });
    // Not even onto an existing piece: one tile gives a one-way road no direction.
    expect(planRoad(m.w, cmd(m, [2, 1], [2, 1], 'oneway'))).toMatchObject({ ok: false, reason: 'err.road.tooShort' });
    expect(build(m, [2, 1], [2, 1], 'highway')).toMatchObject({ ok: true });
    expect(at(m, 2, 1, 0)!.type).toBe('highway');
  });
});

describe('re-typing along a road with junctions', () => {
  // A W–E street on row 2 with a crossing (N–S street) or a tee (street to the north) at x = 3.
  const withJunction = (kind: 'crossing' | 'tee') => {
    const m = testWorld('.......\n.......\n.......\n.......\n.......');
    expect(build(m, [0, 2], [6, 2]).ok).toBe(true);
    expect(build(m, [3, 0], kind === 'crossing' ? [3, 4] : [3, 2]).ok).toBe(true);
    return m;
  };
  const retype = (to: RoadTypeId, from: RoadTypeId = 'street') =>
    Math.max(0, ROADS[to].cost - 0.5 * ROADS[from].cost);
  const row = (m: TestMap) => [0, 1, 2, 3, 4, 5, 6].map((x) => at(m, x, 2, 0)!.type);

  test.each(['crossing', 'tee'] as const)('a highway along a street with a %s re-types every tile, the junction included', (kind) => {
    const m = withJunction(kind);
    const plan = build(m, [0, 2], [6, 2], 'highway');
    expect(plan).toMatchObject({ ok: true, cost: 7 * retype('highway') });
    expect(row(m)).toEqual(Array(7).fill('highway'));
    expect(at(m, 3, 2, 0)!.conn).toBe(kind === 'crossing' ? N | E | S | W : N | E | W);
    expect(at(m, 3, 1, 0)!.type).toBe('street');
  });

  test.each(['crossing', 'tee'] as const)('one-way both ways along a street with a %s re-types the junction and turns its exits', (kind) => {
    const branches = kind === 'crossing' ? N | S : N;
    const east = withJunction(kind);
    expect(build(east, [0, 2], [6, 2], 'oneway')).toMatchObject({ ok: true, cost: 7 * retype('oneway') });
    expect(row(east)).toEqual(Array(7).fill('oneway'));
    expect(at(east, 3, 2, 0)!.exits).toBe(branches | E);
    const west = withJunction(kind);
    expect(build(west, [6, 2], [0, 2], 'oneway').ok).toBe(true);
    expect(row(west)).toEqual(Array(7).fill('oneway'));
    expect(at(west, 3, 2, 0)!.exits).toBe(branches | W);
  });

  test('a path that turns at an existing crossing (in from the west, out to the south) re-types the crossing', () => {
    const m = withJunction('crossing');
    const plan = build(m, [0, 2], [3, 4], 'highway', 'auto', [3, 2]);
    expect(plan).toMatchObject({ ok: true, cost: 6 * retype('highway') });
    expect([0, 1, 2, 3].map((x) => at(m, x, 2, 0)!.type)).toEqual(Array(4).fill('highway'));
    expect([at(m, 3, 3, 0)!.type, at(m, 3, 4, 0)!.type]).toEqual(['highway', 'highway']);
    expect([at(m, 4, 2, 0)!.type, at(m, 3, 1, 0)!.type]).toEqual(['street', 'street']);
  });

  test('a path that ends on an existing junction leaves the junction type alone', () => {
    for (const kind of ['crossing', 'tee'] as const) {
      const m = withJunction(kind);
      const plan = build(m, [0, 2], [3, 2], 'highway');
      expect(plan).toMatchObject({ ok: true, cost: 3 * retype('highway') });
      expect(row(m)).toEqual(['highway', 'highway', 'highway', 'street', 'street', 'street', 'street']);
    }
  });

  test('re-drawing the same type through the junction costs nothing and changes nothing', () => {
    const m = withJunction('crossing');
    const h = hashWorld(m.w);
    expect(build(m, [0, 2], [6, 2])).toMatchObject({ ok: true, cost: 0, pieces: [] });
    expect(build(m, [0, 2], [3, 4], 'street', 'auto', [3, 2])).toMatchObject({ ok: true, cost: 0, pieces: [] });
    expect(hashWorld(m.w)).toBe(h);
  });
});

describe('re-drawing over ramps and bridges', () => {
  // A one-level climb with a gentle ramp pair, and a bridge with approach ramps on its low bank.
  const cases: [string, string][] = [['gentle ramp pair', '00000111'], ['bridge with approach ramps', '0000~~~11']];
  const fresh = (map: string) => {
    const m = testWorld(map);
    const n = map.length;
    const first = build(m, [0, 0], [n - 1, 0]);
    expect(first.ok, first.reason).toBe(true);
    expect(first.tiles.some((t) => t.ramp === 1)).toBe(true);
    return { m, n, first };
  };
  const pieces = (m: TestMap, n: number) =>
    Array.from({ length: n }, (_, x) => [...m.w.roads.values()].find((p) => p.idx === m.idx(x, 0))!);

  test.each(cases)('%s: the identical path, forwards or reversed, changes nothing and costs nothing', (_name, map) => {
    const { m, n } = fresh(map);
    const h = hashWorld(m.w);
    expect(build(m, [0, 0], [n - 1, 0])).toMatchObject({ ok: true, cost: 0, pieces: [] });
    expect(build(m, [n - 1, 0], [0, 0])).toMatchObject({ ok: true, cost: 0, pieces: [] });
    expect(hashWorld(m.w)).toBe(h);
  });

  test.each(cases)('%s: one-way along it in both directions rewrites the exits of every piece, ramps included', (_name, map) => {
    const { m, n, first } = fresh(map);
    const east = build(m, [0, 0], [n - 1, 0], 'oneway');
    expect(east.ok, east.reason).toBe(true);
    const mult = (t: { ramp: number; kind: string; idx: number }) =>
      (t.ramp === 1 ? ROAD_COST_MULT.gentleRamp : t.kind === 'bridge' && m.w.water[t.idx] ? ROAD_COST_MULT.bridge : 1);
    expect(east.cost).toBeCloseTo(first.tiles.reduce((s, t) => s + (35 - 0.5 * 30) * mult(t), 0));
    expect(pieces(m, n).map((p) => [p.type, p.exits])).toEqual([...Array(n - 1).fill(['oneway', E]), ['oneway', 0]]);
    const west = build(m, [n - 1, 0], [0, 0], 'oneway');
    expect(west).toMatchObject({ ok: true, cost: 0 });
    expect(pieces(m, n).map((p) => p.exits)).toEqual([0, ...Array(n - 1).fill(W)]);
    // The ramps themselves are unchanged apart from the type and exits.
    expect(pieces(m, n).map((p) => [p.q, p.ramp, p.rampDir])).toEqual(first.tiles.map((t) => [t.q, t.ramp, t.rampDir]));
  });

  test.each(cases)('%s: a highway over it changes the type of every piece, ramps included', (_name, map) => {
    const { m, n } = fresh(map);
    const hw = build(m, [0, 0], [n - 1, 0], 'highway');
    expect(hw.ok, hw.reason).toBe(true);
    expect(pieces(m, n).every((p) => p.type === 'highway' && p.exits === p.conn)).toBe(true);
    expect(build(m, [0, 0], [n - 1, 0], 'street').cost).toBe(0); // downgrade: new − 50 % old < 0 → 0
  });
});

describe('rejections leave everything untouched (Sim)', () => {
  const simOn = (m: TestMap, money = 10_000, sandbox = false) =>
    new Sim({ seed: 0, preset: 'plains', sandbox }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money });

  test('a plan through an unowned parcel or a building is rejected as a whole and changes nothing', () => {
    // Columns 4.. lie in the parcel east of the start parcel, which is not owned.
    const m = testWorld('..B......', { x0: 140 });
    const sim = simOn(m);
    const before = hashWorld(m.w);
    const unowned = planRoad(m.w, cmd(m, [3, 0], [8, 0]));
    expect(unowned.tiles.map((t) => t.valid)).toEqual([true, false, false, false, false, false]);
    expect(unowned.tiles[1].reason).toBe('err.road.unowned');
    for (const c of [cmd(m, [3, 0], [8, 0]), cmd(m, [0, 0], [3, 0])]) {
      const r = sim.apply(c);
      expect(r.ok).toBe(false);
      expect(hashWorld(m.w)).toBe(before);
      expect(sim.stats().money).toBe(10_000);
    }
    expect(sim.apply(cmd(m, [0, 0], [3, 0])).reason).toBe('err.road.building');
    expect(sim.takeDelta()).toBeNull();
    expect(sim.takeEvents()).toEqual([]);
  });

  test('not enough money rejects the whole plan unless in sandbox', () => {
    const m = testWorld('.....');
    const sim = simOn(m, 100);
    const h = sim.hash();
    expect(sim.apply(cmd(m, [0, 0], [4, 0]))).toEqual({ ok: false, reason: 'err.noMoney', cost: 150 });
    expect(sim.hash()).toBe(h);
    const sandbox = simOn(testWorld('.....'), 0, true);
    expect(sandbox.apply(cmd(m, [0, 0], [4, 0]))).toEqual({ ok: true, cost: 150 });
    expect(sandbox.stats().money).toBe(0); // a sandbox game pays nothing
    expect(sandbox.takeEvents().map((e) => e.t)).toEqual(['road.changed']);
  });

  test('a valid build charges once and reports the change', () => {
    const m = testWorld('.....');
    const sim = simOn(m, 1000);
    expect(sim.preview(cmd(m, [0, 0], [4, 0]))).toEqual({ ok: true, cost: 150 });
    expect(sim.stats().money).toBe(1000);
    expect(sim.apply(cmd(m, [0, 0], [4, 0]))).toEqual({ ok: true, cost: 150 });
    expect(sim.stats().money).toBe(850);
    expect(sim.takeEvents()).toEqual([
      { t: 'money', delta: -150, x: 102, z: 100 },
      { t: 'road.changed', count: 5, x: 102, z: 100 },
    ]);
    expect(sim.takeDelta()!.roadsSet).toHaveLength(5);
  });

  test('the roadPlan query returns the plan, with err.noMoney when it cannot be paid', () => {
    const m = testWorld('.....');
    const sim = simOn(m, 100);
    const { t: _t, ...fields } = cmd(m, [0, 0], [4, 0]);
    const plan = sim.query({ q: 'roadPlan', ...fields });
    expect(plan).toMatchObject({ ok: false, reason: 'err.noMoney', cost: 150 });
    expect(plan.tiles).toHaveLength(5);
    expect(plan.tiles.every((t) => t.valid)).toBe(true);
  });

  test('undo restores the world hash and refunds the cost; redo re-applies and re-charges', () => {
    const m = testWorld('0000~~~11\n.........');
    const sim = simOn(m, 5000);
    const h0 = sim.hash();
    const r = sim.apply(cmd(m, [0, 0], [8, 0]));
    expect(r.ok).toBe(true);
    const h1 = sim.hash();
    sim.takeDelta(); sim.takeEvents();
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: true, cost: -r.cost! });
    expect(sim.hash()).toBe(h0);
    expect(sim.stats().money).toBe(5000);
    const d = sim.takeDelta()!;
    expect(d.roadsDel).toHaveLength(9);
    expect(sim.takeEvents()).toContainEqual(expect.objectContaining({ t: 'money', delta: r.cost }));
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.empty' });
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: true, cost: r.cost });
    expect(sim.hash()).toBe(h1);
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: false, reason: 'err.redo.empty' });
  });
});
