import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Rng } from '../rng';
import { Dir, PARCEL_COUNT, roadKey, tileIdx, type RoadTypeId } from '../types';
import { ROADS, TURN_PENALTY_S, TURN_SPEED } from '../../content/roads';
import { laneLength } from '../traffic/lanes';
import { RoadGraph, type VehicleClass } from './graph';
import { findPath, pathCost, pathHeadings, type PathOptions } from './path';
import { bulldozeRect } from './pieces';
import { commitRoad, planRoad } from './placement';
import { gridNetwork } from './testNetwork';
import { testWorld, type TestMap } from './testWorld';
import { LoadMeter } from '../../testing/perfGuard';

type XZ = [number, number];

function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street', mode: 'auto' | 'elevated' = 'auto'): void {
  const plan = planRoad(m.w, { type, from: m.idx(...from), to: m.idx(...to), mode });
  if (!plan.ok) throw new Error(`test network: ${plan.reason}`);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
}
const key = (m: TestMap, x: number, z: number, q = 0) => roadKey(m.idx(x, z), q);
const keys = (m: TestMap, tiles: XZ[]) => tiles.map(([x, z]) => key(m, x, z));
const CAR: PathOptions = { vehicle: 'car' };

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

/** Plain Dijkstra over (key, heading) states through g.neighbors: the reference for findPath's cost. */
function referenceCost(g: RoadGraph, from: number, to: number, vehicle: VehicleClass, startHeading?: Dir): number | null {
  if (from === to) return 0;
  const best = new Map<string, number>();
  const open: { k: number; h: number; c: number }[] = [];
  const push = (k: number, h: number, c: number) => {
    const id = `${k}/${h}`;
    if ((best.get(id) ?? Infinity) <= c) return;
    best.set(id, c);
    open.push({ k, h, c });
  };
  const expand = (k: number, h: Dir | -1, c: number) => {
    const s = g.slot(k);
    for (const n of g.neighbors(k, h)) push(n.key, n.dir, c + g.moveCost(s, h, n.dir, vehicle));
  };
  expand(from, startHeading ?? -1, 0);
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].c < open[bi].c) bi = i;
    const { k, h, c } = open.splice(bi, 1)[0];
    if (c > best.get(`${k}/${h}`)!) continue;
    if (k === to) return c;
    expand(k, h as Dir, c);
  }
  return null;
}

describe('findPath', () => {
  test('shortest path on a grid: a shortest tile route with a single (right) turn, cheaper than a zigzag', () => {
    const m = testWorld('.........\n'.repeat(9));
    for (const z of [0, 4, 8]) build(m, [0, z], [8, z]);
    for (const x of [0, 4, 8]) build(m, [x, 0], [x, 8]);
    const g = new RoadGraph(m.w);
    const path = findPath(g, key(m, 0, 0), key(m, 8, 8), CAR)!;
    expect(path).toHaveLength(17); // Manhattan distance 16
    const heads = pathHeadings(m.w, path);
    expect(heads.filter((h, i) => i > 0 && h !== heads[i - 1])).toHaveLength(1);
    // East first, then a right turn south (a right turn is cheaper than a left one).
    const expected: XZ[] = [];
    for (let x = 0; x <= 8; x++) expected.push([x, 0]);
    for (let z = 1; z <= 8; z++) expected.push([8, z]);
    expect(path).toEqual(keys(m, expected));
    const s = ROADS.street.speed;
    expect(pathCost(g, path, CAR)).toBeCloseTo(15 / s + turnTime('street', 'right'), 9);
    const zigzag: XZ[] = [];
    for (let x = 0; x <= 4; x++) zigzag.push([x, 0]);
    for (let z = 1; z <= 4; z++) zigzag.push([4, z]);
    for (let x = 5; x <= 8; x++) zigzag.push([x, 4]);
    for (let z = 5; z <= 8; z++) zigzag.push([8, z]);
    expect(pathCost(g, path, CAR)).toBeLessThan(pathCost(g, keys(m, zigzag), CAR));
    expect(heads).toEqual([...Array(8).fill(Dir.E), ...Array(8).fill(Dir.S)]);
    // The same query again, and on a fresh graph, gives the same answer.
    expect(findPath(g, key(m, 0, 0), key(m, 8, 8), CAR)).toEqual(path);
    expect(findPath(new RoadGraph(m.w), key(m, 0, 0), key(m, 8, 8), CAR)).toEqual(path);
  });

  test('from === to is a one-key path; unknown keys or no connection give null', () => {
    const m = testWorld('.........\n.........\n.........');
    build(m, [0, 0], [3, 0]);
    build(m, [0, 2], [3, 2]);
    const g = new RoadGraph(m.w);
    expect(findPath(g, key(m, 1, 0), key(m, 1, 0), CAR)).toEqual([key(m, 1, 0)]);
    expect(findPath(g, key(m, 1, 0), key(m, 1, 2), CAR)).toBeNull();
    expect(findPath(g, key(m, 1, 0), key(m, 8, 1), CAR)).toBeNull();
    expect(findPath(g, key(m, 8, 1), key(m, 1, 0), CAR)).toBeNull();
  });

  test('never drives against a one-way street: goes round the block instead', () => {
    const m = testWorld('.....\n.....\n.....');
    build(m, [0, 0], [4, 0], 'oneway'); // eastbound
    build(m, [4, 0], [4, 2]);
    build(m, [4, 2], [0, 2]);
    build(m, [0, 2], [0, 0]);
    const g = new RoadGraph(m.w);
    const path = findPath(g, key(m, 3, 0), key(m, 1, 0), CAR)!;
    expect(path).toEqual(keys(m, [[3, 0], [4, 0], [4, 1], [4, 2], [3, 2], [2, 2], [1, 2], [0, 2], [0, 1], [0, 0], [1, 0]]));
    // With the flow it is direct.
    expect(findPath(g, key(m, 1, 0), key(m, 3, 0), CAR)).toEqual(keys(m, [[1, 0], [2, 0], [3, 0]]));
  });

  test('a one-way street alone: same component, but no way back (the search stops)', () => {
    const m = testWorld('......');
    build(m, [0, 0], [5, 0], 'oneway');
    const g = new RoadGraph(m.w);
    expect(g.component(key(m, 5, 0))).toBe(g.component(key(m, 0, 0)));
    expect(findPath(g, key(m, 5, 0), key(m, 0, 0), CAR)).toBeNull();
    expect(findPath(g, key(m, 3, 0), key(m, 1, 0), CAR)).toBeNull();
    expect(findPath(g, key(m, 0, 0), key(m, 5, 0), CAR)).toHaveLength(6);
  });

  test('an elevated road and the street under it are not connected', () => {
    const m = testWorld('.........\n.........\n.........\n.........\n.........');
    build(m, [4, 0], [4, 4]);
    build(m, [0, 2], [8, 2], 'street', 'elevated');
    const g = new RoadGraph(m.w);
    expect(findPath(g, key(m, 4, 0), key(m, 4, 2, 2), CAR)).toBeNull();
    expect(findPath(g, key(m, 0, 2), key(m, 4, 2), CAR)).toBeNull();
    const deck = findPath(g, key(m, 0, 2), key(m, 8, 2), CAR)!;
    expect(deck).toHaveLength(9);
    expect(deck).not.toContain(key(m, 4, 2));
    expect(deck).toContain(key(m, 4, 2, 2));
    expect(findPath(g, key(m, 4, 0), key(m, 4, 4), CAR)).toEqual(keys(m, [[4, 0], [4, 1], [4, 2], [4, 3], [4, 4]]));
  });

  test('takes the detour when the shortcut is congested; service vehicles ignore congestion', () => {
    // Direct: z = 0, x = 0..8. Detour: down x = 0, along z = 2, up x = 8.
    const m = testWorld('.........\n.........\n.........');
    build(m, [0, 0], [8, 0]);
    build(m, [0, 0], [0, 2]);
    build(m, [0, 2], [8, 2]);
    build(m, [8, 2], [8, 0]);
    const g = new RoadGraph(m.w);
    const direct = keys(m, Array.from({ length: 9 }, (_, x) => [x, 0] as XZ));
    expect(findPath(g, key(m, 1, 0), key(m, 7, 0), CAR)).toEqual(direct.slice(1, 8));
    const cong = new Float32Array(g.capacity * 4);
    for (let x = 1; x <= 6; x++) cong[g.slot(key(m, x, 0)) * 4 + Dir.E] = 3;
    const detour = findPath(g, key(m, 1, 0), key(m, 7, 0), { vehicle: 'car', congestion: cong })!;
    expect(detour).toContain(key(m, 4, 2));
    expect(detour[0]).toBe(key(m, 1, 0));
    expect(detour[detour.length - 1]).toBe(key(m, 7, 0));
    expect(pathCost(g, detour, { vehicle: 'car', congestion: cong })).toBeLessThan(pathCost(g, direct.slice(1, 8), { vehicle: 'car', congestion: cong }));
    expect(findPath(g, key(m, 1, 0), key(m, 7, 0), { vehicle: 'service', congestion: cong })).toEqual(direct.slice(1, 8));
  });

  test('startHeading forbids an immediate U-turn; dead ends allow one', () => {
    const m = testWorld('.....');
    build(m, [0, 0], [4, 0]);
    const g = new RoadGraph(m.w);
    expect(findPath(g, key(m, 2, 0), key(m, 0, 0), CAR)).toEqual(keys(m, [[2, 0], [1, 0], [0, 0]]));
    const moving = findPath(g, key(m, 2, 0), key(m, 0, 0), { vehicle: 'car', startHeading: Dir.E })!;
    expect(moving).toEqual(keys(m, [[2, 0], [3, 0], [4, 0], [3, 0], [2, 0], [1, 0], [0, 0]]));
    expect(pathHeadings(m.w, moving)).toEqual([Dir.E, Dir.E, Dir.W, Dir.W, Dir.W, Dir.W]);
    expect(pathCost(g, moving, { vehicle: 'car', startHeading: Dir.E })).toBeCloseTo(5 / ROADS.street.speed + turnTime('street', 'uturn'), 9);
  });

  test('entry rule: never into a one-way end against its flow; dead ends stay reachable and leavable', () => {
    const m = testWorld('........');
    build(m, [0, 0], [7, 0]);
    build(m, [0, 0], [3, 0], 'oneway'); // eastbound over x = 0..3
    const g = new RoadGraph(m.w);
    expect(findPath(g, key(m, 7, 0), key(m, 3, 0), CAR)).toBeNull();
    expect(findPath(g, key(m, 0, 0), key(m, 7, 0), CAR)).toEqual(keys(m, Array.from({ length: 8 }, (_, x) => [x, 0] as XZ)));
    // x = 7 is a dead end: reachable, and a vehicle arriving there heading east turns round.
    expect(findPath(g, key(m, 4, 0), key(m, 7, 0), CAR)).toHaveLength(4);
    expect(findPath(g, key(m, 7, 0), key(m, 5, 0), { vehicle: 'car', startHeading: Dir.E })).toEqual(keys(m, [[7, 0], [6, 0], [5, 0]]));
  });

  test('pathHeadings throws on keys that are not neighbours; pathCost is Infinity for illegal moves', () => {
    const m = testWorld('......');
    build(m, [0, 0], [5, 0], 'oneway');
    const g = new RoadGraph(m.w);
    expect(() => pathHeadings(m.w, keys(m, [[0, 0], [2, 0]]))).toThrow();
    expect(pathHeadings(m.w, keys(m, [[2, 0], [1, 0]]))).toEqual([Dir.W]);
    expect(pathCost(g, keys(m, [[2, 0], [1, 0]]), CAR)).toBe(Infinity);
    expect(pathCost(g, keys(m, [[1, 0], [2, 0]]), CAR)).toBeCloseTo(1 / ROADS.oneway.speed, 9);
    expect(pathCost(g, [key(m, 1, 0)], CAR)).toBe(0);
  });

  test('trucks pay double on steep ramps', () => {
    const m = testWorld('00111');
    build(m, [0, 0], [4, 0]);
    const g = new RoadGraph(m.w);
    const path = findPath(g, key(m, 0, 0), key(m, 4, 0, 2), { vehicle: 'truck' })!;
    expect(path).toHaveLength(5);
    const s = ROADS.street.speed;
    expect(pathCost(g, path, { vehicle: 'car' })).toBeCloseTo((3 + 1.4) / s, 6);
    expect(pathCost(g, path, { vehicle: 'truck' })).toBeCloseTo((3 + 2.8) / s, 6);
  });

  test.each(['dirt', 'street', 'oneway', 'highway'] as const)(
    '%s: of two routes with the same tiles count, the one whose turns are a subset of the other\'s never costs more',
    (type) => {
      // A 5×5 lattice of roads every 2 tiles (one-way: rows eastbound, columns southbound), and every
      // monotone (east/south) route between (0,0) and (8,8): 70 routes of 17 tiles.
      // The roads run one tile past the far corner so that, on one-way roads, it has a way on
      // (the entry rule gives destinations no exemption).
      const m = testWorld('..........\n'.repeat(10));
      for (const z of [0, 2, 4, 6, 8]) build(m, [0, z], [9, z], type);
      for (const x of [0, 2, 4, 6, 8]) build(m, [x, 0], [x, 9], type);
      const g = new RoadGraph(m.w);
      const routes: XZ[][] = [];
      const walk = (x: number, z: number, acc: XZ[]) => {
        const here = [...acc, [x, z] as XZ];
        if (x === 8 && z === 8) { routes.push(here); return; }
        if (x < 8 && (z % 2 === 0)) walk(x + 1, z, here);
        if (z < 8 && (x % 2 === 0)) walk(x, z + 1, here);
      };
      walk(0, 0, []);
      expect(routes).toHaveLength(70);
      // Turns of a route: the multiset of turn kinds (rights, lefts).
      const info = routes.map((r) => {
        const path = keys(m, r);
        const h = pathHeadings(m.w, path);
        let rights = 0, lefts = 0;
        for (let i = 1; i < h.length; i++) {
          if (h[i] === ((h[i - 1] + 1) & 3)) rights++;
          else if (h[i] !== h[i - 1]) lefts++;
        }
        return { rights, lefts, cost: pathCost(g, path, CAR) };
      });
      let compared = 0;
      for (const a of info) {
        expect(a.cost).toBeLessThan(Infinity);
        for (const b of info) {
          if (a.rights <= b.rights && a.lefts <= b.lefts) {
            expect(a.cost).toBeLessThanOrEqual(b.cost + 1e-9);
            compared++;
          }
        }
      }
      expect(compared).toBeGreaterThan(70);
      const best = findPath(g, key(m, 0, 0), key(m, 8, 8), CAR)!;
      expect(pathCost(g, best, CAR)).toBeCloseTo(Math.min(...info.map((i) => i.cost)), 9);
    },
  );

  test('random networks: findPath cost equals a plain Dijkstra over neighbors()', () => {
    const { w } = testWorld('', { x0: 0, z0: 0, owned: Array.from({ length: PARCEL_COUNT }, (_, i) => i) });
    const rng = new Rng(77);
    const types: RoadTypeId[] = ['dirt', 'street', 'oneway', 'highway'];
    for (let i = 0; i < 140; i++) {
      const rec = new DeltaRecorder(w);
      const x = 100 + rng.int(14), z = 100 + rng.int(14);
      if (rng.int(6) === 0) {
        bulldozeRect(w, rec, x, z, x, z);
      } else {
        const len = 1 + rng.int(9);
        const to = rng.int(2) ? tileIdx(x + len, z) : tileIdx(x, z + len);
        const plan = planRoad(w, { type: types[rng.int(4)], from: tileIdx(x, z), to, mode: 'auto' });
        if (plan.ok) commitRoad(w, rec, plan);
      }
    }
    const g = new RoadGraph(w);
    const all = [...w.roads.keys()].sort((a, b) => a - b);
    expect(all.length).toBeGreaterThan(80);
    let found = 0;
    for (let i = 0; i < 300; i++) {
      const a = all[rng.int(all.length)], b = all[rng.int(all.length)];
      const vehicle = (['car', 'truck', 'service'] as const)[i % 3];
      const startHeading = i % 4 === 0 ? (rng.int(4) as Dir) : undefined;
      const opts: PathOptions = { vehicle, ...(startHeading !== undefined ? { startHeading } : {}) };
      const ref = referenceCost(g, a, b, vehicle, startHeading);
      const path = findPath(g, a, b, opts);
      if (ref === null) { expect(path).toBeNull(); continue; }
      expect(path).not.toBeNull();
      expect(path![0]).toBe(a);
      expect(path![path!.length - 1]).toBe(b);
      expect(pathCost(g, path!, opts)).toBeCloseTo(ref, 9);
      found++;
    }
    expect(found).toBeGreaterThan(50);
  });
});

describe('findPath performance', () => {
  test('1,000 random paths on a 12,000-tile network: < 1 ms average (median of 5 runs, × load factor)', () => {
    const net = gridNetwork(8);
    expect(net.w.roads.size).toBeGreaterThanOrEqual(12_000);
    const g = new RoadGraph(net.w);
    const all = [...net.w.roads.keys()].sort((a, b) => a - b);
    const rng = new Rng(2026);
    const cong = new Float32Array(g.capacity * 4);
    for (let i = 0; i < cong.length; i++) cong[i] = rng.int(4) === 0 ? rng.next() : 0;
    const vehicles = ['car', 'truck', 'service'] as const;
    const pairs = Array.from({ length: 1000 }, () => [all[rng.int(all.length)], all[rng.int(all.length)]]);
    let found = 0;
    for (const [a, b] of pairs.slice(0, 100)) if (findPath(g, a, b, { vehicle: 'car', congestion: cong })) found++; // warm-up
    expect(found).toBeGreaterThan(90);
    // The limit scales by the machine's load factor (src/testing/perfGuard.ts: 1 when idle, at
    // most 4), sampled before, between the runs (outside the timing) and after.
    const load = new LoadMeter();
    load.sample();
    const avg: number[] = [];
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      for (let i = 0; i < pairs.length; i++) findPath(g, pairs[i][0], pairs[i][1], { vehicle: vehicles[i % 3], congestion: cong });
      avg.push((performance.now() - t0) / pairs.length);
      load.sample();
    }
    avg.sort((a, b) => a - b);
    expect(avg[2]).toBeLessThan(1 * load.factor());
  }, 120_000); // a busy machine slows it down several times; the guard above allows for that
});
