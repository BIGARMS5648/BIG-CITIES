import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Ctrl, Dir, Water, roadKey, type RoadPiece } from '../types';
import { commitRoad, planRoad } from './placement';
import { roadShape } from './shape';
import { testWorld } from './testWorld';

const N = 1 << Dir.N, E = 1 << Dir.E, S = 1 << Dir.S, W = 1 << Dir.W;

/** Shape of a single flat piece with the given conn at q 0 on flat land (or water). */
function shapeOf(conn: number, o: Partial<RoadPiece> = {}, water = false) {
  const m = testWorld('.');
  const i = m.idx(0, 0);
  if (water) m.w.water[i] = Water.Lake;
  const p: RoadPiece = { idx: i, q: 0, type: 'street', conn, exits: conn, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None, ...o };
  m.w.roads.set(roadKey(i, p.q), p);
  return roadShape(m.w, roadKey(i, p.q));
}

describe('roadShape: canonical shapes and all rotations', () => {
  test('end (canonical: connects N; rot = the connected side)', () => {
    expect([N, E, S, W].map((c) => shapeOf(c))).toEqual([
      { shape: 'end', rot: Dir.N }, { shape: 'end', rot: Dir.E }, { shape: 'end', rot: Dir.S }, { shape: 'end', rot: Dir.W },
    ]);
    expect(shapeOf(0)).toEqual({ shape: 'end', rot: Dir.N });
  });
  test('straight (canonical: N+S; rot N or E)', () => {
    expect(shapeOf(N | S)).toEqual({ shape: 'straight', rot: Dir.N });
    expect(shapeOf(E | W)).toEqual({ shape: 'straight', rot: Dir.E });
  });
  test('bend (canonical: N+E; rot = the first side clockwise)', () => {
    expect([N | E, E | S, S | W, W | N].map((c) => shapeOf(c))).toEqual([
      { shape: 'bend', rot: Dir.N }, { shape: 'bend', rot: Dir.E }, { shape: 'bend', rot: Dir.S }, { shape: 'bend', rot: Dir.W },
    ]);
  });
  test('tee (canonical: E+S+W, open to N; rot = the missing side)', () => {
    expect([E | S | W, S | W | N, W | N | E, N | E | S].map((c) => shapeOf(c))).toEqual([
      { shape: 'tee', rot: Dir.N }, { shape: 'tee', rot: Dir.E }, { shape: 'tee', rot: Dir.S }, { shape: 'tee', rot: Dir.W },
    ]);
  });
  test('cross', () => {
    expect(shapeOf(N | E | S | W)).toEqual({ shape: 'cross', rot: Dir.N });
  });
  test('ramps (canonical: ascends toward N; rot = rampDir)', () => {
    for (const d of [Dir.N, Dir.E, Dir.S, Dir.W]) {
      const conn = (1 << d) | (1 << ((d + 2) % 4));
      expect(shapeOf(conn, { ramp: 1, rampDir: d })).toEqual({ shape: 'ramp1', rot: d });
      expect(shapeOf(conn, { ramp: 2, rampDir: d })).toEqual({ shape: 'ramp2', rot: d });
    }
  });
  test('bridge (canonical: N+S above ground or water; rot N or E)', () => {
    expect(shapeOf(N | S, {}, true)).toEqual({ shape: 'bridge', rot: Dir.N });
    expect(shapeOf(E | W, { q: 2 })).toEqual({ shape: 'bridge', rot: Dir.E });
    // A junction above ground is not a straight bridge piece.
    expect(shapeOf(N | E | S, { q: 2 })).toEqual({ shape: 'tee', rot: Dir.W });
  });
  test('tunnel and tunnel-portal (canonical portal: mouth opens to N; rot = the open side)', () => {
    const m = testWorld('0022200\n0022200\n0022200');
    commitRoad(m.w, new DeltaRecorder(m.w), planRoad(m.w, { t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' }));
    const at = (x: number) => roadShape(m.w, roadKey(m.idx(x, 1), 0));
    expect(at(2)).toEqual({ shape: 'tunnel-portal', rot: Dir.W });
    expect(at(3)).toEqual({ shape: 'tunnel', rot: Dir.E });
    expect(at(4)).toEqual({ shape: 'tunnel-portal', rot: Dir.E });
    const ns = testWorld('000\n222\n222\n222\n000');
    commitRoad(ns.w, new DeltaRecorder(ns.w), planRoad(ns.w, { t: 'road.build', type: 'street', from: ns.idx(1, 0), to: ns.idx(1, 4), mode: 'auto' }));
    expect(roadShape(ns.w, roadKey(ns.idx(1, 1), 0))).toEqual({ shape: 'tunnel-portal', rot: Dir.N });
    expect(roadShape(ns.w, roadKey(ns.idx(1, 2), 0))).toEqual({ shape: 'tunnel', rot: Dir.N });
    expect(roadShape(ns.w, roadKey(ns.idx(1, 3), 0))).toEqual({ shape: 'tunnel-portal', rot: Dir.S });
  });
  test('a missing piece throws', () => {
    expect(() => roadShape(testWorld('.').w, 12345)).toThrow(/no road piece/);
  });
});
