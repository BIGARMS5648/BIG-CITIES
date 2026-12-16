import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from './delta';
import { hashWorld } from './hash';
import { World } from './world';
import { Ctrl, Dir, Zone, roadKey, type Building, type RoadPiece } from './types';

const road = (idx: number, conn = 0b1010): RoadPiece =>
  ({ idx, q: 0, type: 'street', conn, exits: conn, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None });
const bld = (id: number, level: 1 | 2 | 3 = 1): Building =>
  ({ id, def: 'h', x: 1, z: 1, w: 1, d: 1, rot: Dir.N, level, state: 'active', progress: 1, access: 0 });

function sample(): World {
  const w = World.empty();
  w.zone[5] = Zone.ComLow;
  w.roads.set(roadKey(10, 0), road(10));
  w.roads.set(roadKey(11, 0), road(11));
  w.buildings.set(1, bld(1));
  return w;
}

describe('DeltaRecorder capture', () => {
  test('captures forward and inverse deltas of layers, roads, buildings and ownership', () => {
    const w = sample();
    const h0 = hashWorld(w);
    const rec = new DeltaRecorder(w);
    rec.beginCapture();
    rec.setLayer('zone', 5, Zone.Office);
    rec.setLayer('zone', 5, Zone.ResLow); // only the first previous value counts
    rec.setLayer('reserved', 7, 1);
    rec.setRoad({ ...road(10), conn: 0b0010 });
    rec.delRoad(roadKey(11, 0));
    rec.setRoad(road(12));
    rec.setBuilding(bld(1, 2));
    rec.setBuilding(bld(2));
    rec.setOwned(3, true);
    const { forward, inverse } = rec.endCapture();
    const h1 = hashWorld(w);

    const mirror = sample();
    mirror.applyDelta(forward);
    expect(hashWorld(mirror)).toBe(h1);
    mirror.applyDelta(inverse);
    expect(hashWorld(mirror)).toBe(h0);
    expect(inverse.roadsDel).toEqual([roadKey(12, 0)]);
    expect(inverse.buildingsDel).toEqual([2]);
  });

  test('changes that end where they started are left out', () => {
    const w = sample();
    const rec = new DeltaRecorder(w);
    rec.beginCapture();
    rec.setLayer('zone', 5, Zone.Office);
    rec.setLayer('zone', 5, Zone.ComLow);
    rec.delRoad(roadKey(10, 0));
    rec.setRoad(road(10));
    rec.setRoad(road(99));
    rec.delRoad(roadKey(99, 0));
    expect(rec.endCapture()).toEqual({ forward: {}, inverse: {} });
  });

  test('capture cannot nest and must be open to end', () => {
    const rec = new DeltaRecorder(World.empty());
    expect(() => rec.endCapture()).toThrow(/not capturing/);
    rec.beginCapture();
    expect(() => rec.beginCapture()).toThrow(/already capturing/);
  });

  test('apply writes a delta through the recorder so the mirror sees it as a normal delta', () => {
    const w = sample(), mirror = sample();
    const rec = new DeltaRecorder(w);
    rec.apply({ roadsDel: [roadKey(10, 0)], roadsSet: [road(13)], layers: [{ name: 'zone', idx: new Uint32Array([6]), val: new Int32Array([2]) }],
      buildingsDel: [1], owned: Array.from({ length: 25 }, (_, i) => (i === 4 ? 1 : 0)) });
    mirror.applyDelta(rec.take()!);
    expect(hashWorld(mirror)).toBe(hashWorld(w));
    expect(w.roads.has(roadKey(10, 0))).toBe(false);
    expect(w.owned[4]).toBe(1);
  });

  test('matches tells whether the world holds the values of a delta', () => {
    const w = sample();
    const rec = new DeltaRecorder(w);
    expect(rec.matches({ roadsSet: [road(10)], roadsDel: [roadKey(12, 0)], layers: [{ name: 'zone', idx: new Uint32Array([5]), val: new Int32Array([Zone.ComLow]) }] })).toBe(true);
    expect(rec.matches({ roadsSet: [road(10, 0b0001)] })).toBe(false);
    expect(rec.matches({ roadsDel: [roadKey(10, 0)] })).toBe(false);
    expect(rec.matches({ buildingsSet: [bld(1, 3)] })).toBe(false);
    expect(rec.matches({ buildingsDel: [1] })).toBe(false);
    expect(rec.matches({ owned: Array(25).fill(0) })).toBe(true);
    expect(rec.matches({ layers: [{ name: 'zone', idx: new Uint32Array([5]), val: new Int32Array([0]) }] })).toBe(false);
  });
});
