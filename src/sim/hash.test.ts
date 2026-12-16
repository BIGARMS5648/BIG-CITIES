import { expect, test } from 'vitest';
import { World } from './world';
import { hashWorld } from './hash';
import { Ctrl, Dir, type Building, type RoadPiece } from './types';

const road = (idx: number): RoadPiece =>
  ({ idx, q: 2, type: 'street', conn: 5, ramp: 0, rampDir: Dir.N, exits: 5, ctrl: Ctrl.None });
const bld: Building = { id: 1, def: 'h', x: 1, z: 1, w: 1, d: 1, rot: Dir.N, level: 1, state: 'active', progress: 1, access: 0 };

test('hash is 16 hex chars and equal for equal worlds', () => {
  const h = hashWorld(World.create(7, 'plains'));
  expect(h).toMatch(/^[0-9a-f]{16}$/);
  expect(hashWorld(World.create(7, 'plains'))).toBe(h);
});
test('hash changes with a layer cell, a road field and a building field', () => {
  const base = World.create(7, 'plains');
  const h0 = hashWorld(base);
  const a = World.create(7, 'plains'); a.zone[777] = 1;
  expect(hashWorld(a)).not.toBe(h0);
  const r = World.create(7, 'plains'); r.roads.set(2 * 65536 + 3, road(3));
  const h1 = hashWorld(r);
  expect(h1).not.toBe(h0);
  r.roads.get(2 * 65536 + 3)!.ctrl = Ctrl.Signal;
  const h1b = hashWorld(r);
  expect(h1b).not.toBe(h1);
  r.roads.get(2 * 65536 + 3)!.exits = 1;
  expect(hashWorld(r)).not.toBe(h1b);
  const res = World.create(7, 'plains'); res.reserved[777] = 1;
  expect(hashWorld(res)).not.toBe(h0);
  const b = World.create(7, 'plains'); b.buildings.set(1, { ...bld });
  const h2 = hashWorld(b);
  expect(h2).not.toBe(h0);
  b.buildings.get(1)!.progress = 0.5;
  expect(hashWorld(b)).not.toBe(h2);
});
test('road insertion order does not matter', () => {
  const a = World.empty(), b = World.empty();
  a.roads.set(2 * 65536 + 1, road(1)); a.roads.set(2 * 65536 + 2, road(2));
  b.roads.set(2 * 65536 + 2, road(2)); b.roads.set(2 * 65536 + 1, road(1));
  expect(hashWorld(a)).toBe(hashWorld(b));
});
