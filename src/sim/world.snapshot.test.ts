import { expect, test } from 'vitest';
import { World } from './world';
import { hashWorld } from './hash';
import { Ctrl, Dir, MAP_W, START_PARCEL, roadKey, type Building, type RoadPiece } from './types';

const road = (idx: number, q = 2): RoadPiece =>
  ({ idx, q, type: 'street', conn: 0b1010, ramp: 0, rampDir: Dir.N, exits: 0b1010, ctrl: Ctrl.None });
const building = (id: number): Building =>
  ({ id, def: 'house', x: 100, z: 100, w: 2, d: 2, rot: Dir.E, level: 2, state: 'active', progress: 1, access: roadKey(5, 2) });

function sample(): World {
  const w = World.empty();
  w.height[10] = 3; w.water[11] = 2; w.flow[12] = 1; w.ground[13] = 2; w.resource[14] = 3;
  w.feature[15] = 4; w.zone[16] = 5; w.buildingAt[17] = 7; w.owned[3] = 1; w.reserved[18] = 1;
  w.roads.set(roadKey(900, 2), road(900));
  w.roads.set(roadKey(5, 2), road(5));
  w.buildings.set(7, building(7));
  w.entry = { idx: 42, dir: Dir.W, length: 9 };
  return w;
}

test('snapshot round-trips to an equal world', () => {
  const w = sample();
  const back = World.fromSnapshot(w.snapshot());
  expect(hashWorld(back)).toBe(hashWorld(w));
  expect(back.seed).toBe(w.seed);
  expect(back.preset).toBe(w.preset);
  expect(back.entry).toEqual(w.entry);
});

test('a generated world round-trips with the same hash', () => {
  const w = World.create(5, 'plains');
  const back = World.fromSnapshot(w.snapshot());
  expect(hashWorld(back)).toBe(hashWorld(w));
  expect(back.seed).toBe(5);
  expect(back.owned[START_PARCEL]).toBe(1);
});

test('snapshot and restored world share no state with the source', () => {
  const w = sample();
  const s = w.snapshot();
  const before = hashWorld(w);
  s.height[10] = 0; s.roads[0].conn = 0; s.buildings[0].level = 3; s.entry.idx = 0;
  expect(hashWorld(w)).toBe(before);
  expect(w.entry.idx).toBe(42);

  const back = World.fromSnapshot(w.snapshot());
  back.height[10] = 0;
  back.roads.get(roadKey(900, 2))!.conn = 0;
  expect(hashWorld(w)).toBe(before);
});

test('restored maps keep insertion order (later iteration stays deterministic)', () => {
  const back = World.fromSnapshot(sample().snapshot());
  expect([...back.roads.keys()]).toEqual([roadKey(900, 2), roadKey(5, 2)]);
});

test('fromSnapshot rejects malformed snapshots', () => {
  const good = sample().snapshot();
  expect(() => World.fromSnapshot({ ...good, height: new Uint8Array(MAP_W) })).toThrow(/height/);
  expect(() => World.fromSnapshot({ ...good, buildingAt: new Uint8Array(MAP_W * MAP_W) as never })).toThrow(/buildingAt/);
  expect(() => World.fromSnapshot({ ...good, owned: new Uint8Array(3) })).toThrow(/owned/);
  expect(() => World.fromSnapshot({ ...good, reserved: undefined as never })).toThrow(/reserved/);
  expect(() => World.fromSnapshot({ ...good, roads: [{ ...good.roads[0], exits: undefined as never }] })).toThrow(/road/);
  expect(() => World.fromSnapshot({ ...good, roads: null as never })).toThrow(/roads/);
  expect(() => World.fromSnapshot({ ...good, preset: 'moon' as never })).toThrow(/preset/);
  expect(() => World.fromSnapshot(null as never)).toThrow();
});
