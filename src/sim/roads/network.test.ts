import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Ctrl, Dir, MAX_Q, leftOf, opposite, rightOf, roadKey, type RoadPiece } from '../types';
import { canExit, edgeHeight, forEachRoadAt, isRoundaboutCentre, roadNeighbour, roundaboutCentreOf } from './network';
import { commitRoad, planRoad } from './placement';
import { commitRoundabout, planRoundabout } from './pieces';
import { testWorld } from './testWorld';

const N = 1 << Dir.N, E = 1 << Dir.E, S = 1 << Dir.S, W = 1 << Dir.W;
const piece = (o: Partial<RoadPiece> & { idx: number }): RoadPiece =>
  ({ q: 0, type: 'street', conn: 0, exits: 0, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None, ...o });

describe('direction helpers', () => {
  test('opposite, rightOf and leftOf (right-hand traffic: right of north is east)', () => {
    expect([Dir.N, Dir.E, Dir.S, Dir.W].map(opposite)).toEqual([Dir.S, Dir.W, Dir.N, Dir.E]);
    expect([Dir.N, Dir.E, Dir.S, Dir.W].map(rightOf)).toEqual([Dir.E, Dir.S, Dir.W, Dir.N]);
    expect([Dir.N, Dir.E, Dir.S, Dir.W].map(leftOf)).toEqual([Dir.W, Dir.N, Dir.E, Dir.S]);
  });
});

describe('edgeHeight and canExit', () => {
  test('a flat piece has its q on every side', () => {
    const p = piece({ idx: 1, q: 4, conn: N | S });
    expect([Dir.N, Dir.E, Dir.S, Dir.W].map((d) => edgeHeight(p, d))).toEqual([4, 4, 4, 4]);
  });
  test('a ramp rises `ramp` q toward rampDir and has no edge on its flanks', () => {
    const gentle = piece({ idx: 1, q: 3, ramp: 1, rampDir: Dir.E, conn: E | W });
    expect(edgeHeight(gentle, Dir.E)).toBe(4);
    expect(edgeHeight(gentle, Dir.W)).toBe(3);
    expect(edgeHeight(gentle, Dir.N)).toBeNaN();
    const steep = piece({ idx: 1, q: 2, ramp: 2, rampDir: Dir.S, conn: N | S });
    expect(edgeHeight(steep, Dir.S)).toBe(4);
    expect(edgeHeight(steep, Dir.N)).toBe(2);
  });
  test('canExit reads the exits mask', () => {
    const p = piece({ idx: 1, conn: E | W, exits: E });
    expect(canExit(p, Dir.E)).toBe(true);
    expect(canExit(p, Dir.W)).toBe(false);
  });
});

describe('roadNeighbour', () => {
  test('follows facing conn bits at equal edge heights, through ramps', () => {
    const m = testWorld('00000111');
    const plan = planRoad(m.w, { t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(7, 0), mode: 'auto' });
    commitRoad(m.w, new DeltaRecorder(m.w), plan);
    const k = (x: number, q: number) => roadKey(m.idx(x, 0), q);
    expect(roadNeighbour(m.w, k(2, 0), Dir.E)).toBe(k(3, 0)); // flat → gentle ramp low edge
    expect(roadNeighbour(m.w, k(3, 0), Dir.E)).toBe(k(4, 1)); // ramp → ramp
    expect(roadNeighbour(m.w, k(4, 1), Dir.E)).toBe(k(5, 2)); // ramp high edge → flat
    expect(roadNeighbour(m.w, k(5, 2), Dir.W)).toBe(k(4, 1));
    expect(roadNeighbour(m.w, k(4, 1), Dir.W)).toBe(k(3, 0));
    expect(roadNeighbour(m.w, k(0, 0), Dir.W)).toBe(-1); // no conn bit
    expect(roadNeighbour(m.w, k(0, 0), Dir.N)).toBe(-1);
    expect(roadNeighbour(m.w, roadKey(m.idx(6, 3), 0), Dir.N)).toBe(-1); // no piece
  });

  test('needs both facing bits and equal heights, and ignores direction', () => {
    const m = testWorld('...');
    const a = m.idx(0, 0), b = m.idx(1, 0);
    m.w.roads.set(roadKey(a, 0), piece({ idx: a, conn: E, exits: 0 }));
    m.w.roads.set(roadKey(b, 0), piece({ idx: b, conn: W, exits: W }));
    expect(roadNeighbour(m.w, roadKey(a, 0), Dir.E)).toBe(roadKey(b, 0));
    m.w.roads.set(roadKey(b, 0), piece({ idx: b, conn: 0 }));
    expect(roadNeighbour(m.w, roadKey(a, 0), Dir.E)).toBe(-1);
    m.w.roads.delete(roadKey(b, 0));
    m.w.roads.set(roadKey(b, 2), piece({ idx: b, q: 2, conn: W }));
    expect(roadNeighbour(m.w, roadKey(a, 0), Dir.E)).toBe(-1);
  });
});

describe('forEachRoadAt', () => {
  test('lists every piece stacked at a tile, lowest first, within 0..MAX_Q', () => {
    const m = testWorld('.');
    const i = m.idx(0, 0);
    for (const q of [MAX_Q, 4, 0]) m.w.roads.set(roadKey(i, q), piece({ idx: i, q }));
    const seen: number[] = [];
    forEachRoadAt(m.w, i, (p, key) => { seen.push(p.q); expect(key).toBe(roadKey(i, p.q)); });
    expect(seen).toEqual([0, 4, MAX_Q]);
  });
});

describe('roundabout helpers', () => {
  test('roundaboutCentreOf finds the centre from each ring tile only', () => {
    const m = testWorld('.....\n.....\n.....\n.....\n.....');
    const plan = planRoundabout(m.w, m.idx(2, 2));
    expect(plan.ok).toBe(true);
    commitRoundabout(m.w, new DeltaRecorder(m.w), plan);
    const c = m.idx(2, 2);
    expect(isRoundaboutCentre(m.w, c)).toBe(true);
    expect(isRoundaboutCentre(m.w, m.idx(1, 1))).toBe(false);
    for (let z = 1; z <= 3; z++) {
      for (let x = 1; x <= 3; x++) {
        expect(roundaboutCentreOf(m.w, m.idx(x, z))).toBe(x === 2 && z === 2 ? -1 : c);
      }
    }
    expect(roundaboutCentreOf(m.w, m.idx(0, 2))).toBe(-1);
    expect(roundaboutCentreOf(m.w, m.idx(4, 4))).toBe(-1);
  });
});
