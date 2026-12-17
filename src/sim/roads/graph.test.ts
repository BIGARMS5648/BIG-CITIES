import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Rng } from '../rng';
import { Dir, PARCEL_COUNT, leftOf, opposite, rightOf, roadKey, tileIdx, type RoadTypeId } from '../types';
import type { World } from '../world';
import { ROADS, TURN_PENALTY_S, TURN_SPEED } from '../../content/roads';
import { laneLength } from '../traffic/lanes';
import { RoadGraph } from './graph';
import { bulldozeRect } from './pieces';
import { commitRoad, planRoad } from './placement';
import { gridNetwork } from './testNetwork';
import { testWorld, type TestMap } from './testWorld';

type XZ = [number, number];
const HEADINGS = [Dir.N, Dir.E, Dir.S, Dir.W];

type TurnKind = 'right' | 'left' | 'uturn';
/**
 * The ruled free-flow time of a turn through a `type` tile (independent of the graph's table), on
 * the lane on the turn's side: the left lane (0) for left turns, the right (last) lane otherwise.
 */
function turnTime(type: RoadTypeId, kind: TurnKind): number {
  const speed = ROADS[type].speed;
  const out = kind === 'right' ? Dir.S : kind === 'left' ? Dir.N : Dir.W; // entering heading E
  const lane = kind === 'left' ? 0 : ROADS[type].laneOffsets.length - 1;
  return Math.max(1 / speed, laneLength(type, Dir.E, out, lane) / Math.min(speed, TURN_SPEED[kind])) + TURN_PENALTY_S[kind];
}

function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto'): void {
  const plan = planRoad(m.w, { type, from: m.idx(...from), to: m.idx(...to), mode });
  if (!plan.ok) throw new Error(`test network: ${plan.reason}`);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
}
const key = (m: TestMap, x: number, z: number, q = 0) => roadKey(m.idx(x, z), q);

/** Every (key, entry heading) → neighbour list, keyed by roadKey (slot-independent). */
function snapshot(g: RoadGraph, w: World): Map<string, string> {
  const out = new Map<string, string>();
  for (const k of [...w.roads.keys()].sort((a, b) => a - b)) {
    for (const from of [-1, ...HEADINGS] as const) {
      out.set(`${k}/${from}`, JSON.stringify(g.neighbors(k, from)));
    }
  }
  return out;
}

/** key → smallest key of its component (slot-independent). */
function components(g: RoadGraph, w: World): Map<number, number> {
  const keys = [...w.roads.keys()].sort((a, b) => a - b);
  const first = new Map<number, number>(), out = new Map<number, number>();
  for (const k of keys) {
    const c = g.component(k);
    if (!first.has(c)) first.set(c, k);
    out.set(k, first.get(c)!);
  }
  return out;
}

describe('RoadGraph neighbours', () => {
  test('a straight street: forward only while moving, both ways at a trip start, U-turn only at a dead end', () => {
    const m = testWorld('......');
    build(m, [0, 0], [4, 0]);
    const g = new RoadGraph(m.w);
    const c = 1 / ROADS.street.speed;
    expect(g.neighbors(key(m, 2, 0), Dir.E)).toEqual([{ key: key(m, 3, 0), dir: Dir.E, cost: c }]);
    expect(g.neighbors(key(m, 2, 0), Dir.W)).toEqual([{ key: key(m, 1, 0), dir: Dir.W, cost: c }]);
    expect(g.neighbors(key(m, 2, 0), -1)).toEqual([
      { key: key(m, 3, 0), dir: Dir.E, cost: c }, { key: key(m, 1, 0), dir: Dir.W, cost: c },
    ]);
    // The dead end at x = 4: the only way on is back (a U-turn).
    const u = turnTime('street', 'uturn');
    expect(g.neighbors(key(m, 4, 0), Dir.E)).toEqual([{ key: key(m, 3, 0), dir: Dir.W, cost: u }]);
    expect(g.neighbors(key(m, 9, 0), -1)).toEqual([]);
  });

  test('turns cost their capped-speed lane-0 arc plus a penalty, at the speed of the piece being left', () => {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [4, 2], 'street');
    build(m, [2, 0], [2, 4], 'dirt'); // crossing a road does not re-type it: the centre stays street
    const g = new RoadGraph(m.w);
    expect(m.w.roads.get(key(m, 2, 2))!.type).toBe('street');
    const centre = key(m, 2, 2);
    const s = ROADS.street.speed;
    const list = g.neighbors(centre, Dir.E);
    expect(list.map((n) => n.dir)).toEqual([Dir.N, Dir.E, Dir.S]);
    expect(list[0].cost).toBeCloseTo(turnTime('street', 'left'), 12);
    expect(list[1].cost).toBeCloseTo(1 / s, 12);
    expect(list[2].cost).toBeCloseTo(turnTime('street', 'right'), 12);
    // Each move uses the speed of the piece being left: dirt arm, then the street centre.
    expect(g.neighbors(key(m, 2, 1), Dir.S)[0].cost).toBeCloseTo(1 / ROADS.dirt.speed, 12);
    expect(g.neighbors(key(m, 2, 2), Dir.S).find((n) => n.dir === Dir.S)!.cost).toBeCloseTo(1 / s, 12);
  });

  test('one-way streets offer no edge against their flow', () => {
    const m = testWorld('......');
    build(m, [0, 0], [5, 0], 'oneway');
    const g = new RoadGraph(m.w);
    expect(g.neighbors(key(m, 2, 0), -1).map((n) => n.dir)).toEqual([Dir.E]);
    expect(g.neighbors(key(m, 2, 0), Dir.W)).toEqual([]);
    expect(g.neighbors(key(m, 5, 0), Dir.E)).toEqual([]); // the one-way end has no exit
  });

  test('ramps cost more, steep ramps double again for trucks; service ignores congestion', () => {
    const m = testWorld('0000111\n0011111');
    build(m, [0, 0], [6, 0]); // gentle pair on x = 2, 3
    build(m, [0, 1], [4, 1]); // steep ramp on x = 1
    const g = new RoadGraph(m.w);
    const s = ROADS.street.speed;
    const gentle = g.slot(key(m, 2, 0)), steep = g.slot(key(m, 1, 1));
    expect(m.w.roads.get(key(m, 1, 1))!.ramp).toBe(2);
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'car')).toBeCloseTo(1.15 / s, 6);
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'truck')).toBeCloseTo(1.15 / s, 6);
    expect(g.moveCost(steep, Dir.E, Dir.E, 'car')).toBeCloseTo(1.4 / s, 6);
    expect(g.moveCost(steep, Dir.E, Dir.E, 'truck')).toBeCloseTo(2.8 / s, 6);
    const cong = new Float32Array(g.capacity * 4);
    cong[gentle * 4 + Dir.E] = 1.5;
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'car', cong)).toBeCloseTo(2.5 * 1.15 / s, 6);
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'service', cong)).toBeCloseTo(1.15 / s, 6);
    cong[gentle * 4 + Dir.E] = 99; // clamped to 4
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'car', cong)).toBeCloseTo(5 * 1.15 / s, 6);
    cong[gentle * 4 + Dir.E] = -3; // clamped to 0
    expect(g.moveCost(gentle, Dir.E, Dir.E, 'car', cong)).toBeCloseTo(1.15 / s, 6);
  });

  test('an elevated road and the street below it are not connected', () => {
    const m = testWorld('.........\n.........\n.........\n.........\n.........');
    build(m, [4, 0], [4, 4]);
    build(m, [0, 2], [8, 2], 'street', 'elevated');
    const g = new RoadGraph(m.w);
    const below = key(m, 4, 2), deck = key(m, 4, 2, 2);
    expect(m.w.roads.has(deck)).toBe(true);
    expect(g.neighbors(below, Dir.S).map((n) => n.key)).toEqual([key(m, 4, 3)]);
    expect(g.neighbors(deck, Dir.E).map((n) => n.key)).toEqual([key(m, 5, 2, 2)]);
    expect(g.component(below)).not.toBe(g.component(deck));
    expect(g.component(key(m, 4, 0))).toBe(g.component(below));
    expect(g.component(key(m, 0, 2))).toBe(g.component(deck));
    expect(g.component(key(m, 7, 7))).toBe(-1);
  });

  test('entry rule: no move into the end of a one-way street against its flow', () => {
    // Street x = 0..7, then a one-way east over x = 0..3: tile 3 only exits east... into the
    // street at x = 4, whose west exit would lead into the one-way end against its flow.
    const m = testWorld('........');
    build(m, [0, 0], [7, 0]);
    build(m, [0, 0], [3, 0], 'oneway');
    const g = new RoadGraph(m.w);
    expect(g.neighbors(key(m, 4, 0), -1).map((n) => n.dir)).toEqual([Dir.E]);
    expect(g.neighbors(key(m, 3, 0), Dir.E).map((n) => n.key)).toEqual([key(m, 4, 0)]);
  });
});

describe('RoadGraph slots, versions and incremental rebuild', () => {
  test('slots are dense, stable while the piece exists, and freed slots are reused lowest first', () => {
    const m = testWorld('..........');
    build(m, [0, 0], [5, 0]);
    const g = new RoadGraph(m.w);
    expect(g.slotCount).toBe(6);
    const slots = [0, 1, 2, 3, 4, 5].map((x) => g.slot(key(m, x, 0)));
    expect([...slots].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const s of slots) expect(g.slot(g.keyOf(s))).toBe(s);
    expect(g.slot(key(m, 9, 0))).toBe(-1);
    expect(g.keyOf(99)).toBe(-1);

    const v = g.version;
    const rec = new DeltaRecorder(m.w);
    const removed = bulldozeRect(m.w, rec, 101, 100, 102, 100); // x = 1, 2 (testWorld x0 = 100, z0 = 100)
    expect(removed.length).toBe(2);
    const d1 = rec.take()!;
    g.rebuild([...d1.roadsDel!, ...d1.roadsSet!.map((p) => roadKey(p.idx, p.q))]);
    expect(g.version).toBe(v + 1);
    expect(g.slot(key(m, 1, 0))).toBe(-1);
    expect(g.slot(key(m, 0, 0))).toBe(slots[0]);
    expect(g.slot(key(m, 5, 0))).toBe(slots[5]);
    // New pieces take the freed slots, lowest first, in ascending key order.
    build(m, [7, 0], [9, 0]);
    g.rebuild([key(m, 7, 0), key(m, 8, 0), key(m, 9, 0)]);
    const freed = [slots[1], slots[2]].sort((a, b) => a - b);
    expect([g.slot(key(m, 7, 0)), g.slot(key(m, 8, 0)), g.slot(key(m, 9, 0))]).toEqual([...freed, 6]);
    expect(g.slotCount).toBe(7);
    g.rebuild();
    expect(g.version).toBe(v + 3);
  });

  test('after 200 random edits the incremental graph equals a fresh full rebuild', () => {
    const { w } = testWorld('', { x0: 0, z0: 0, owned: Array.from({ length: PARCEL_COUNT }, (_, i) => i) });
    const rng = new Rng(13);
    const g = new RoadGraph(w);
    const types: RoadTypeId[] = ['dirt', 'street', 'oneway', 'highway'];
    let edits = 0, built = 0, removed = 0;
    for (let i = 0; i < 400 && edits < 200; i++) {
      const rec = new DeltaRecorder(w);
      const x = 100 + rng.int(16), z = 100 + rng.int(16);
      if (rng.int(4) === 0) {
        bulldozeRect(w, rec, x, z, x + rng.int(3), z + rng.int(3));
      } else {
        const horizontal = rng.int(2) === 0, len = 1 + rng.int(8);
        const to = horizontal ? tileIdx(x + len, z) : tileIdx(x, z + len);
        const plan = planRoad(w, { type: types[rng.int(4)], from: tileIdx(x, z), to, mode: 'auto' });
        if (plan.ok) commitRoad(w, rec, plan);
      }
      const d = rec.take();
      if (!d) continue;
      edits++;
      if (d.roadsSet?.length) built++;
      if (d.roadsDel?.length) removed++;
      g.rebuild([...(d.roadsDel ?? []), ...(d.roadsSet ?? []).map((p) => roadKey(p.idx, p.q))]);
      if (edits % 20 === 0) expect(snapshot(g, w)).toEqual(snapshot(new RoadGraph(w), w));
    }
    expect(edits).toBe(200);
    expect(built).toBeGreaterThan(100);
    expect(removed).toBeGreaterThan(20);
    expect(snapshot(g, w)).toEqual(snapshot(new RoadGraph(w), w));
    expect(components(g, w)).toEqual(components(new RoadGraph(w), w));
  });
});

describe('RoadGraph.restoreSlots', () => {
  test('a graph given another graph\'s slots and capacity is that graph: same slots, tables, and growth on the next edit', () => {
    const { w } = testWorld('', { x0: 0, z0: 0, owned: Array.from({ length: PARCEL_COUNT }, (_, i) => i) });
    const rng = new Rng(5);
    const g = new RoadGraph(w);
    const edit = () => {
      const rec = new DeltaRecorder(w);
      const x = 100 + rng.int(20), z = 100 + rng.int(20);
      if (rng.int(3) === 0) bulldozeRect(w, rec, x, z, x + rng.int(3), z + rng.int(3));
      else {
        const plan = planRoad(w, { type: 'street', from: tileIdx(x, z), to: tileIdx(x + 1 + rng.int(8), z), mode: 'auto' });
        if (plan.ok) commitRoad(w, rec, plan);
      }
      const d = rec.take();
      return d ? [...(d.roadsDel ?? []), ...(d.roadsSet ?? []).map((p) => roadKey(p.idx, p.q))] : [];
    };
    for (let i = 0; i < 60; i++) g.rebuild(edit());
    const copy = new RoadGraph(w);
    copy.restoreSlots(g.keys.slice(0, g.slotCount), g.capacity);
    const same = () => {
      expect(copy.capacity).toBe(g.capacity);
      expect(copy.slotCount).toBe(g.slotCount);
      const n = g.slotCount;
      expect(copy.keys.slice(0, n)).toEqual(g.keys.slice(0, n));
      expect(copy.next.slice(0, n * 4)).toEqual(g.next.slice(0, n * 4));
      expect(copy.only.slice(0, n * 4)).toEqual(g.only.slice(0, n * 4));
      expect(copy.typeIx.slice(0, n)).toEqual(g.typeIx.slice(0, n));
    };
    same();
    // Later edits keep them equal, capacity growth included.
    let grew = false;
    for (let i = 0; i < 200; i++) {
      const cap = g.capacity, keys = edit();
      g.rebuild(keys); copy.rebuild(keys);
      if (g.capacity !== cap) grew = true;
      same();
    }
    expect(grew).toBe(true);
    expect(() => copy.restoreSlots(Int32Array.of(g.keys[0], g.keys[0]), 64)).toThrow();
    expect(() => copy.restoreSlots(g.keys.slice(0, g.slotCount), g.slotCount - 1)).toThrow();
  });
});

describe('RoadGraph turn times', () => {
  test.each(['dirt', 'street', 'oneway', 'highway'] as const)('%s: straight < right < left < U-turn, all from the ruled formula', (type) => {
    // A crossing and a dead end of this type (one-way: eastbound row and southbound column).
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [4, 2], type);
    build(m, [2, 0], [2, 4], type);
    const g = new RoadGraph(m.w);
    const c = g.slot(key(m, 2, 2));
    const straight = g.moveCost(c, Dir.E, Dir.E, 'car');
    const right = g.moveCost(c, Dir.E, Dir.S, 'car');
    const left = g.moveCost(c, Dir.E, Dir.N, 'car');
    const uturn = g.moveCost(c, Dir.E, Dir.W, 'car'); // the cost model, whether or not the move is legal here
    expect(straight).toBeCloseTo(1 / ROADS[type].speed, 12);
    expect(g.moveCost(c, -1, Dir.S, 'car')).toBeCloseTo(straight, 12); // a trip start counts as straight
    expect(right).toBeCloseTo(turnTime(type, 'right'), 12);
    expect(left).toBeCloseTo(turnTime(type, 'left'), 12);
    expect(uturn).toBeCloseTo(turnTime(type, 'uturn'), 12);
    expect(right).toBeGreaterThan(straight);
    expect(left).toBeGreaterThan(right);
    expect(uturn).toBeGreaterThan(left);
  });
});

describe('RoadGraph turn bookkeeping', () => {
  test('a crossing offers straight, right and left but never a U-turn', () => {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    build(m, [0, 2], [4, 2]);
    build(m, [2, 0], [2, 4]);
    const g = new RoadGraph(m.w);
    for (const h of HEADINGS) {
      expect(g.neighbors(key(m, 2, 2), h).map((n) => n.dir).sort()).toEqual([h, rightOf(h), leftOf(h)].sort());
      expect(g.neighbors(key(m, 2, 2), h).some((n) => n.dir === opposite(h))).toBe(false);
    }
  });
});

describe('RoadGraph performance', () => {
  const net = gridNetwork(8);

  test('the perf network is city-sized', () => {
    expect(net.w.roads.size).toBeGreaterThanOrEqual(12_000);
  });

  test('a full rebuild takes < 40 ms (median of 5)', () => {
    const g = new RoadGraph(net.w);
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      g.rebuild();
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(40);
  });

  test('an incremental rebuild of 20 changed keys takes < 2 ms (median of 5)', () => {
    const g = new RoadGraph(net.w);
    const keys = [...net.w.roads.keys()].sort((a, b) => a - b);
    const rng = new Rng(5);
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const changed = Array.from({ length: 20 }, () => keys[rng.int(keys.length)]);
      const t0 = performance.now();
      g.rebuild(changed);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(2);
  });
});
