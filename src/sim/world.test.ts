import { describe, expect, test } from 'vitest';
import { Rng } from './rng';
import { World } from './world';
import { DeltaRecorder, transferablesOf } from './delta';
import { hashWorld } from './hash';
import { generate } from './mapgen/generate';
import {
  Ctrl, Dir, MAP_H, MAP_W, Zone, inBounds, parcelOf, roadKey, tileIdx, tileX, tileZ,
  type Building, type RoadPiece,
} from './types';

const road = (idx: number, q = 2): RoadPiece =>
  ({ idx, q, type: 'street', conn: 0b1010, ramp: 0, rampDir: Dir.N, exits: 0b1010, ctrl: Ctrl.None });
const building = (id: number): Building =>
  ({ id, def: 'house', x: 100, z: 100, w: 2, d: 2, rot: Dir.N, level: 1, state: 'building', progress: 0.5, access: 0 });

describe('Rng', () => {
  test('Rng is reproducible and forks are independent', () => {
    const a = new Rng(42), b = new Rng(42);
    expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
    expect(new Rng(42).fork('roads').next()).not.toBe(new Rng(42).fork('zones').next());
  });
  test('next stays in [0,1) and nearby seeds differ', () => {
    const r = new Rng(1);
    for (let i = 0; i < 1000; i++) { const v = r.next(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
    expect(new Rng(1).next()).not.toBe(new Rng(2).next());
  });
  test('state/from restores mid-stream', () => {
    const a = new Rng(9);
    for (let i = 0; i < 5; i++) a.next();
    const b = Rng.from(a.state());
    const xs = Array.from({ length: 10 }, () => a.next());
    expect(Array.from({ length: 10 }, () => b.next())).toEqual(xs);
  });
  test('fork does not advance the parent', () => {
    const a = new Rng(3), b = new Rng(3);
    a.fork('x'); a.fork('y');
    expect(a.state()).toEqual(b.state());
    expect(a.next()).toBe(b.next());
  });
  test('int and pick validate input', () => {
    const r = new Rng(5);
    for (let i = 0; i < 200; i++) { const v = r.int(3); expect([0, 1, 2]).toContain(v); }
    expect(r.int(1)).toBe(0);
    expect(() => r.int(0)).toThrow(RangeError);
    expect(() => r.pick([])).toThrow(RangeError);
    expect(r.pick(['a'])).toBe('a');
  });
});

describe('World', () => {
  test('a delta recorded on one world reproduces it on a mirror', () => {
    const sim = World.create(7, 'plains'), mirror = World.create(7, 'plains');
    const rec = new DeltaRecorder(sim);
    rec.setLayer('zone', 1234, Zone.ResLow);
    rec.setRoad({ idx: 1235, q: 2 * sim.height[1235], type: 'street', conn: 0b1010, ramp: 0, rampDir: Dir.N, exits: 0b1010, ctrl: Ctrl.None });
    mirror.applyDelta(rec.take()!);
    expect(hashWorld(mirror)).toBe(hashWorld(sim));
  });
  test('create marks only the start parcel as owned', () => {
    const w = World.create(7, 'plains');
    expect(Array.from(w.owned).flatMap((v, i) => (v ? [i] : []))).toEqual([12]);
    expect(w.isOwned(tileIdx(120, 120))).toBe(true);
    expect(w.isOwned(tileIdx(0, 0))).toBe(false);
    expect(w.entry).toEqual(generate(7, 'plains').entry);
  });
  test('empty has nothing', () => {
    const w = World.empty();
    expect(w.owned.every((v) => v === 0)).toBe(true);
    expect(w.roads.size + w.buildings.size).toBe(0);
  });
  test('coordinate helpers round-trip at the corners', () => {
    for (const [x, z] of [[0, 0], [MAP_W - 1, 0], [0, MAP_H - 1], [MAP_W - 1, MAP_H - 1]]) {
      const i = tileIdx(x, z);
      expect([tileX(i), tileZ(i)]).toEqual([x, z]);
      expect(inBounds(x, z)).toBe(true);
    }
    expect(inBounds(-1, 0)).toBe(false);
    expect(inBounds(0, MAP_H)).toBe(false);
    expect(parcelOf(tileIdx(MAP_W - 1, MAP_H - 1))).toBe(24);
    expect(parcelOf(tileIdx(48, 0))).toBe(1);
  });
  test('groundY is height times LEVEL_H', () => {
    const w = World.create(1, 'plains');
    const raised = w.height.findIndex((h) => h === 2);
    expect(raised).toBeGreaterThanOrEqual(0);
    expect(w.groundY(raised)).toBe(1);
  });
});

describe('DeltaRecorder', () => {
  test('applyDelta round-trips roadsDel, buildings and owned (after structured clone)', () => {
    const sim = World.create(7, 'plains'), mirror = World.create(7, 'plains');
    const rec = new DeltaRecorder(sim);
    rec.setRoad(road(10)); rec.setRoad(road(11)); rec.setBuilding(building(1)); rec.setBuilding(building(2));
    mirror.applyDelta(structuredClone(rec.take()!));
    rec.delRoad(roadKey(10, 2)); rec.delBuilding(1); rec.setOwned(13, true);
    mirror.applyDelta(structuredClone(rec.take()!));
    expect(mirror.roads.size).toBe(1);
    expect([...mirror.buildings.keys()]).toEqual([2]);
    expect(mirror.owned[13]).toBe(1);
    expect(hashWorld(mirror)).toBe(hashWorld(sim));
  });
  test('unchanged writes record nothing; take resets; same-cell writes coalesce', () => {
    const w = World.create(7, 'plains');
    const rec = new DeltaRecorder(w);
    rec.setLayer('height', 5, w.height[5]);
    rec.setOwned(12, true);
    expect(rec.take()).toBeNull();
    rec.setLayer('zone', 9, 1); rec.setLayer('zone', 9, 3);
    const d = rec.take()!;
    expect(d.layers).toHaveLength(1);
    expect(Array.from(d.layers![0].idx)).toEqual([9]);
    expect(Array.from(d.layers![0].val)).toEqual([3]);
    expect(rec.take()).toBeNull();
  });
  test('set then delete in one batch only records the delete; copies are not live', () => {
    const w = World.empty();
    const rec = new DeltaRecorder(w);
    const p = road(4);
    rec.setRoad(p);
    p.conn = 0;
    expect(rec.take()!.roadsSet![0].conn).toBe(0b1010);
    rec.setRoad(road(4)); rec.delRoad(roadKey(4, 2));
    const d = rec.take()!;
    expect(d.roadsSet).toBeUndefined();
    expect(d.roadsDel).toEqual([roadKey(4, 2)]);
  });
  test('transferablesOf lists layer buffers', () => {
    const rec = new DeltaRecorder(World.empty());
    rec.setLayer('zone', 1, 1);
    expect(transferablesOf(rec.take()!)).toHaveLength(2);
    expect(transferablesOf({})).toEqual([]);
  });
});
