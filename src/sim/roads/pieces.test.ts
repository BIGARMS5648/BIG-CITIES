import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { hashWorld } from '../hash';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { Ctrl, Dir, Water, roadKey, tileX, type RoadPiece, type RoadTypeId } from '../types';
import { ROADS, ROUNDABOUT_DEF } from '../../content/roads';
import { roadNeighbour } from './network';
import { commitRoundabout, pieceKind, planRoundabout, removeRoads, structureOf } from './pieces';
import { commitRoad, planRoad } from './placement';
import { roadShape } from './shape';
import { testWorld, type TestMap } from './testWorld';

const N = 1 << Dir.N, E = 1 << Dir.E, S = 1 << Dir.S, W = 1 << Dir.W;
type XZ = [number, number];

function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto') {
  const plan = planRoad(m.w, { t: 'road.build', type, from: m.idx(...from), to: m.idx(...to), mode });
  expect(plan.ok, plan.reason).toBe(true);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
  return plan;
}
const key = (m: TestMap, x: number, z: number, q = 0) => roadKey(m.idx(x, z), q);
const at = (m: TestMap, x: number, z: number, q = 0) => m.w.roads.get(key(m, x, z, q));
const remove = (m: TestMap, keys: number[]) => removeRoads(m.w, new DeltaRecorder(m.w), keys);
const simOn = (m: TestMap, money = 10_000) =>
  new Sim({ seed: 0, preset: 'plains', sandbox: false }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money });

describe('pieceKind', () => {
  const p = (o: Partial<RoadPiece>): RoadPiece =>
    ({ idx: 0, q: 0, type: 'street', conn: 0, exits: 0, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None, ...o });
  test('ground, bridge and tunnel by surface height against the terrain', () => {
    const m = testWorld('2~');
    const hill = m.idx(0, 0), lake = m.idx(1, 0);
    expect(pieceKind(m.w, p({ idx: hill, q: 4 }))).toBe('ground');
    expect(pieceKind(m.w, p({ idx: hill, q: 6 }))).toBe('bridge');
    expect(pieceKind(m.w, p({ idx: hill, q: 2 }))).toBe('tunnel');
    expect(pieceKind(m.w, p({ idx: lake, q: 0 }))).toBe('bridge');
    // A ramp touching ground level with either edge is ground; otherwise above or below.
    expect(pieceKind(m.w, p({ idx: hill, q: 4, ramp: 1 }))).toBe('ground');
    expect(pieceKind(m.w, p({ idx: hill, q: 3, ramp: 1 }))).toBe('ground');
    expect(pieceKind(m.w, p({ idx: hill, q: 5, ramp: 1 }))).toBe('bridge');
    expect(pieceKind(m.w, p({ idx: hill, q: 1, ramp: 1 }))).toBe('tunnel');
  });
});

describe('removeRoads', () => {
  test('removes pieces and clears the facing bits of their neighbours', () => {
    const m = testWorld('.....\n.....\n.....');
    build(m, [0, 1], [4, 1]);
    build(m, [2, 0], [2, 2]);
    const r = new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    expect(r.apply({ t: 'road.setControl', key: key(m, 2, 1), ctrl: Ctrl.Signal }).ok).toBe(true);
    remove(m, [key(m, 2, 0)]);
    expect(at(m, 2, 0)).toBeUndefined();
    expect(at(m, 2, 1)).toMatchObject({ conn: E | S | W, exits: E | S | W, ctrl: Ctrl.Signal });
    remove(m, [key(m, 2, 2)]);
    // Down to a straight piece: the junction control goes away.
    expect(at(m, 2, 1)).toMatchObject({ conn: E | W, exits: E | W, ctrl: Ctrl.None });
  });

  test('removing one ramp tile removes its pair', () => {
    const m = testWorld('00000111');
    build(m, [0, 0], [7, 0]);
    remove(m, [key(m, 4, 0, 1)]);
    expect(at(m, 3, 0, 0)).toBeUndefined();
    expect(at(m, 4, 0, 1)).toBeUndefined();
    expect(at(m, 2, 0)!.conn).toBe(W);
    expect(at(m, 5, 0, 2)!.conn).toBe(E);
  });

  test('a bridge with its approach ramps is one structure', () => {
    const m = testWorld('0000~~~11');
    build(m, [0, 0], [8, 0]);
    const s = structureOf(m.w, key(m, 5, 0, 2));
    expect(s.sort((a, b) => a - b)).toEqual([key(m, 2, 0, 0), key(m, 3, 0, 1), key(m, 4, 0, 2), key(m, 5, 0, 2), key(m, 6, 0, 2)].sort((a, b) => a - b));
    expect(structureOf(m.w, key(m, 0, 0, 0))).toEqual([key(m, 0, 0, 0)]);
    remove(m, [key(m, 5, 0, 2)]);
    expect([...m.w.roads.values()].map((p) => p.idx).sort()).toEqual([m.idx(0, 0), m.idx(1, 0), m.idx(7, 0), m.idx(8, 0)].sort());
  });

  test('removeRoads takes only the given pieces and their own structures', () => {
    const m = testWorld('11~~~11');
    build(m, [0, 0], [6, 0]);
    remove(m, [key(m, 0, 0, 2)]);
    expect(m.w.roads.size).toBe(6);
    expect(at(m, 1, 0, 2)!.conn).toBe(E);
  });
});

describe('bulldoze planning: nothing the rectangle did not touch, nothing left dangling', () => {
  const rect = (m: TestMap, x0: number, x1: number, z = 0) => ({ x0: m.x0 + x0, z0: m.z0 + z, x1: m.x0 + x1, z1: m.z0 + z });

  test('clicking the landing tile of a bridge removes nothing and reports it as anchored', () => {
    const m = testWorld('11~~~11');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(6, 0), mode: 'auto' });
    const h = sim.hash();
    expect(sim.query({ q: 'bulldozePlan', ...rect(m, 1, 1) })).toEqual({ remove: [], kept: [{ key: key(m, 1, 0, 2), reason: 'err.bulldoze.anchored' }], buildings: [], cost: 0 });
    expect(sim.apply({ t: 'bulldoze', ...rect(m, 1, 1) })).toEqual({ ok: false, reason: 'err.bulldoze.anchored' });
    expect(sim.hash()).toBe(h);
  });

  test('landing tile + one deck tile removes the bridge and that landing tile; the far landing becomes a road end', () => {
    const m = testWorld('11~~~11');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(6, 0), mode: 'auto' });
    const plan = sim.query({ q: 'bulldozePlan', ...rect(m, 1, 2) });
    expect(plan.kept).toEqual([]);
    expect([...plan.remove].sort((a, b) => a - b)).toEqual([1, 2, 3, 4].map((x) => key(m, x, 0, 2)).sort((a, b) => a - b));
    expect(sim.apply({ t: 'bulldoze', ...rect(m, 1, 2) })).toEqual({ ok: true, cost: 0 });
    expect([...m.w.roads.keys()].sort((a, b) => a - b)).toEqual([key(m, 0, 0, 2), key(m, 5, 0, 2), key(m, 6, 0, 2)].sort((a, b) => a - b));
    expect(at(m, 5, 0, 2)).toMatchObject({ conn: E, exits: E });
    expect(at(m, 0, 0, 2)).toMatchObject({ conn: 0, exits: 0 });
  });

  test('a landing tile between two structures goes only when both are hit', () => {
    const fresh = () => {
      const m = testWorld('11~~1~~11');
      const sim = simOn(m);
      expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(8, 0), mode: 'auto' }).ok).toBe(true);
      return { m, sim };
    };
    const a = fresh();
    expect(a.sim.apply({ t: 'bulldoze', ...rect(a.m, 4, 4) })).toEqual({ ok: false, reason: 'err.bulldoze.anchored' });
    const b = fresh();
    const plan = b.sim.query({ q: 'bulldozePlan', ...rect(b.m, 3, 4) });
    expect(plan.kept).toEqual([{ key: key(b.m, 4, 0, 2), reason: 'err.bulldoze.anchored' }]);
    expect(b.sim.apply({ t: 'bulldoze', ...rect(b.m, 3, 4) }).ok).toBe(true);
    expect(at(b.m, 4, 0, 2)).toMatchObject({ conn: E, exits: E });
    expect(at(b.m, 2, 0, 2)).toBeUndefined();
    expect(at(b.m, 5, 0, 2)).toBeDefined();
    const c = fresh();
    expect(c.sim.apply({ t: 'bulldoze', ...rect(c.m, 3, 5) }).ok).toBe(true);
    expect([...c.m.w.roads.values()].map((p) => tileX(p.idx) - c.m.x0).sort()).toEqual([0, 1, 7, 8]);
  });

  test('a ramp pair goes as a whole with any of its tiles; its top tile alone is anchored', () => {
    const m = testWorld('00000111');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(7, 0), mode: 'auto' });
    expect(sim.apply({ t: 'bulldoze', ...rect(m, 5, 5) })).toEqual({ ok: false, reason: 'err.bulldoze.anchored' });
    expect(sim.apply({ t: 'bulldoze', ...rect(m, 4, 4) }).ok).toBe(true);
    expect([3, 4].map((x) => [...m.w.roads.values()].some((p) => p.idx === m.idx(x, 0)))).toEqual([false, false]);
    expect(at(m, 5, 0, 2)!.conn).toBe(E);
  });
});

describe('bulldoze command (roads)', () => {
  test('removes owned ground and bridge pieces in the rectangle and refunds nothing; undo restores them exactly', () => {
    const m = testWorld('.......\n.......\n.......');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' });
    const built = hashWorld(m.w), money = sim.money;
    sim.takeEvents();
    const r = sim.apply({ t: 'bulldoze', x0: m.x0 + 3, z0: m.z0, x1: m.x0 + 2, z1: m.z0 + 2 });
    expect(r).toEqual({ ok: true, cost: 0 });
    expect(sim.money).toBe(money);
    expect(at(m, 2, 1)).toBeUndefined();
    expect(at(m, 3, 1)).toBeUndefined();
    expect(at(m, 1, 1)!.conn).toBe(W);
    expect(sim.takeEvents()).toEqual([{ t: 'road.changed', count: 4, x: m.x0 + 2, z: m.z0 + 1 }]);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(hashWorld(m.w)).toBe(built);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 6, z1: m.z0 + 2 })).toEqual({ ok: false, reason: 'err.bulldoze.empty' });
  });

  test('tunnels are removed only when both portals are inside; unowned pieces never', () => {
    const m = testWorld('0022200\n0022200\n0022200');
    const sim = simOn(m);
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' }).ok).toBe(true);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 2, z0: m.z0, x1: m.x0 + 3, z1: m.z0 + 2 })).toEqual({ ok: false, reason: 'err.bulldoze.empty' });
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 2, z0: m.z0 + 1, x1: m.x0 + 4, z1: m.z0 + 1 }).ok).toBe(true);
    expect([2, 3, 4].map((x) => at(m, x, 1))).toEqual([undefined, undefined, undefined]);

    const edge = testWorld('........', { x0: 140 });
    const pieceOutside = roadKey(edge.idx(6, 0), 0);
    // A road laid by the game across the parcel border (like the entry highway).
    commitRoad(edge.w, new DeltaRecorder(edge.w), planRoad(edge.w,
      { t: 'road.build', type: 'highway', from: edge.idx(0, 0), to: edge.idx(7, 0), mode: 'auto' }, { ignoreOwnership: true, free: true }));
    const s2 = simOn(edge);
    expect(s2.apply({ t: 'bulldoze', x0: 144, z0: 100, x1: 147, z1: 100 })).toEqual({ ok: false, reason: 'err.bulldoze.empty' });
    expect(edge.w.roads.has(pieceOutside)).toBe(true);
    expect(s2.apply({ t: 'bulldoze', x0: 140, z0: 100, x1: 143, z1: 100 }).ok).toBe(true);
    expect(edge.w.roads.has(roadKey(edge.idx(3, 0), 0))).toBe(false);
    expect(edge.w.roads.get(pieceOutside)!.conn).toBe(E | W);
    expect(edge.w.roads.get(roadKey(edge.idx(4, 0), 0))!.conn).toBe(E);
  });
});

describe('roundabout', () => {
  const field = () => testWorld('.......\n.......\n.......\n.......\n.......\n.......\n.......');

  test('eight one-way ring pieces circulate counter-clockwise around a reserved centre', () => {
    const m = field();
    const plan = planRoundabout(m.w, m.idx(3, 3));
    expect(plan).toMatchObject({ ok: true, cost: 8 * ROADS.oneway.cost * 1.5 });
    commitRoundabout(m.w, new DeltaRecorder(m.w), plan);
    expect(m.w.reserved[m.idx(3, 3)]).toBe(1);
    expect(m.w.roads.size).toBe(8);
    const ring: [number, number, number, number][] = [
      // x, z, conn, exits — W edge → SW → S → SE → E → NE → N → NW
      [2, 3, N | S, S], [2, 4, N | E, E], [3, 4, E | W, E], [4, 4, W | N, N],
      [4, 3, S | N, N], [4, 2, S | W, W], [3, 2, E | W, W], [2, 2, E | S, S],
    ];
    for (const [x, z, conn, exits] of ring) expect(at(m, x, z), `${x},${z}`).toMatchObject({ type: 'oneway', conn, exits });
    for (const [x, z] of ring) for (const d of [Dir.N, Dir.E, Dir.S, Dir.W]) {
      if (at(m, x, z)!.conn & (1 << d)) expect(roadNeighbour(m.w, key(m, x, z), d)).not.toBe(-1);
    }
    expect(roadShape(m.w, key(m, 2, 4)).shape).toBe('bend');
  });

  test('existing roads at an edge middle become arms; arms can be added later, never at corners', () => {
    const m = field();
    build(m, [0, 3], [1, 3]); // touches the west edge middle from outside
    const plan = planRoundabout(m.w, m.idx(3, 3));
    commitRoundabout(m.w, new DeltaRecorder(m.w), plan);
    expect(at(m, 2, 3)).toMatchObject({ conn: N | S | W, exits: S | W });
    expect(at(m, 1, 3)).toMatchObject({ conn: E | W, exits: E | W });
    // A one-way arm drawn toward the ring flows in only.
    build(m, [3, 0], [3, 1], 'oneway');
    expect(build(m, [3, 0], [3, 2], 'oneway').ok).toBe(true);
    expect(at(m, 3, 2)).toMatchObject({ type: 'oneway', conn: N | E | W, exits: W });
    expect(at(m, 3, 1)!.exits).toBe(S);
    // Corners stay bends; driving along the ring with another type is refused.
    const corner = planRoad(m.w, { t: 'road.build', type: 'street', from: m.idx(6, 4), to: m.idx(4, 4), mode: 'auto' });
    expect(corner).toMatchObject({ ok: false, reason: 'err.road.roundabout' });
    const along = planRoad(m.w, { t: 'road.build', type: 'street', from: m.idx(2, 4), to: m.idx(4, 4), mode: 'auto' });
    expect(along).toMatchObject({ ok: false, reason: 'err.road.roundabout' });
  });

  test('needs nine flat, owned, free tiles', () => {
    const hill = field();
    hill.w.height[hill.idx(4, 4)] = 1;
    expect(planRoundabout(hill.w, hill.idx(3, 3))).toMatchObject({ ok: false, reason: 'err.road.tooSteep' });
    const wet = field();
    wet.w.water[wet.idx(2, 2)] = Water.Lake;
    expect(planRoundabout(wet.w, wet.idx(3, 3))).toMatchObject({ ok: false, reason: 'err.road.water' });
    const busy = field();
    build(busy, [3, 0], [3, 3]);
    expect(planRoundabout(busy.w, busy.idx(3, 3))).toMatchObject({ ok: false, reason: 'err.road.clearance' });
    const house = field();
    house.w.buildingAt[house.idx(3, 3)] = 1;
    expect(planRoundabout(house.w, house.idx(3, 3))).toMatchObject({ ok: false, reason: 'err.road.building' });
    const border = testWorld('...', { x0: 143 });
    expect(planRoundabout(border.w, border.idx(1, 1))).toMatchObject({ ok: false, reason: 'err.road.unowned' });
    expect(planRoundabout(border.w, 0)).toMatchObject({ ok: false, reason: 'err.road.outOfMap' });
  });

  test('a road through the centre is refused; removing any ring tile removes the whole roundabout', () => {
    const m = field();
    const sim = simOn(m);
    const h0 = hashWorld(m.w);
    const r = sim.apply({ t: 'place', def: ROUNDABOUT_DEF, x: m.x0 + 3, z: m.z0 + 3, rot: Dir.N });
    expect(r).toEqual({ ok: true, cost: 420 });
    expect(planRoad(m.w, { t: 'road.build', type: 'street', from: m.idx(3, 0), to: m.idx(3, 6), mode: 'auto' }).ok).toBe(false);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 4, z0: m.z0 + 4, x1: m.x0 + 4, z1: m.z0 + 4 }).ok).toBe(true);
    expect(m.w.roads.size).toBe(0);
    expect(m.w.reserved[m.idx(3, 3)]).toBe(0);
    sim.apply({ t: 'undo' });
    sim.apply({ t: 'undo' });
    expect(hashWorld(m.w)).toBe(h0);
    expect(sim.money).toBe(10_000);
    expect(sim.apply({ t: 'place', def: 'park', x: 1, z: 1, rot: Dir.N })).toEqual({ ok: false, reason: 'err.notImplemented' });
  });
});

describe('road.setControl', () => {
  test('only on flat junctions with at least three connections', () => {
    const m = testWorld('.....\n.....\n.....');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(4, 1), mode: 'auto' });
    expect(sim.apply({ t: 'road.setControl', key: key(m, 2, 1), ctrl: Ctrl.Signal })).toEqual({ ok: false, reason: 'err.road.notJunction' });
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(2, 0), to: m.idx(2, 1), mode: 'auto' });
    const h = sim.hash();
    expect(sim.preview({ t: 'road.setControl', key: key(m, 2, 1), ctrl: Ctrl.StopNS })).toEqual({ ok: true, cost: 0 });
    expect(sim.hash()).toBe(h);
    expect(sim.apply({ t: 'road.setControl', key: key(m, 2, 1), ctrl: Ctrl.StopNS })).toEqual({ ok: true, cost: 0 });
    expect(at(m, 2, 1)!.ctrl).toBe(Ctrl.StopNS);
    expect(sim.apply({ t: 'road.setControl', key: 999, ctrl: Ctrl.Signal })).toEqual({ ok: false, reason: 'err.road.notFound' });
    expect(sim.apply({ t: 'road.setControl', key: key(m, 2, 1), ctrl: 7 as Ctrl })).toEqual({ ok: false, reason: 'err.badCommand' });
  });

  test('never on a roundabout ring', () => {
    const m = testWorld('.......\n.......\n.......\n.......\n.......');
    const sim = simOn(m);
    sim.apply({ t: 'place', def: ROUNDABOUT_DEF, x: m.x0 + 3, z: m.z0 + 2, rot: Dir.N });
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 2), to: m.idx(2, 2), mode: 'auto' });
    expect(at(m, 2, 2)!.conn).toBe(N | S | W);
    expect(sim.apply({ t: 'road.setControl', key: key(m, 2, 2), ctrl: Ctrl.Signal })).toEqual({ ok: false, reason: 'err.road.roundabout' });
  });
});
