import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { Dir, Q_H, leftOf, tileIdx, opposite, rightOf, roadKey, tileX, tileZ, type RoadPiece, type RoadTypeId } from '../types';
import { ROADS } from '../../content/roads';
import { commitRoad, planRoad } from '../roads/placement';
import { testWorld, type TestMap } from '../roads/testWorld';
import { laneCount, laneLength, lanePitch, lanePoint, lanePointInto, shiftedLength } from './lanes';

type XZ = [number, number];
const TYPES: RoadTypeId[] = ['dirt', 'street', 'oneway', 'highway'];
const HEADINGS = [Dir.N, Dir.E, Dir.S, Dir.W];
/** The four moves through a tile entered with heading h. */
const MOVES = (h: Dir): Dir[] => [h, rightOf(h), leftOf(h), opposite(h)];

function build(m: TestMap, from: XZ, to: XZ, type: RoadTypeId = 'street'): void {
  const plan = planRoad(m.w, { type, from: m.idx(...from), to: m.idx(...to), mode: 'auto' });
  if (!plan.ok) throw new Error(`test network: ${plan.reason}`);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
}
const piece = (m: TestMap, x: number, z: number, q = 0): RoadPiece => {
  const p = m.w.roads.get(roadKey(m.idx(x, z), q));
  if (!p) throw new Error(`no piece at ${x},${z},${q}`);
  return p;
};
/** Angle difference folded into (-π, π]. */
const angleDiff = (a: number, b: number) => {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
};

describe('lane data', () => {
  test('every road type lists its lane offsets; one-way roads have a left and a right lane', () => {
    expect(TYPES.map((t) => laneCount(t))).toEqual([1, 1, 2, 1]);
    expect(ROADS.oneway.laneOffsets).toEqual([-0.155, 0.155]);
    expect(ROADS.dirt.laneOffsets).toEqual([0.14]);
  });
});

describe('lanePoint on flat tiles', () => {
  // A crossing at (2,2) with four arms: every move through the centre and every move on the arms.
  const m = testWorld('.....\n.....\n.....\n.....\n.....');
  build(m, [0, 2], [4, 2]);
  build(m, [2, 0], [2, 4]);
  const centre = piece(m, 2, 2);

  test('right-hand traffic: heading north the lane is on the east side of the tile centre', () => {
    for (const t of TYPES) {
      const p = { ...centre, type: t };
      const lane = laneCount(t) - 1; // the right lane
      const [x, , z, heading] = lanePoint(p, Dir.N, Dir.N, lane, 0.5);
      expect(x).toBeGreaterThan(tileX(p.idx) + 0.5);
      expect(z).toBeCloseTo(tileZ(p.idx) + 0.5, 9);
      expect(heading).toBeCloseTo(0, 9);
    }
    // Heading convention: 0 = north (−Z), east = +π/2, clockwise seen from above.
    expect(lanePoint(centre, Dir.E, Dir.E, 0, 0.5)[3]).toBeCloseTo(Math.PI / 2, 9);
    expect(Math.abs(angleDiff(lanePoint(centre, Dir.S, Dir.S, 0, 0.5)[3], Math.PI))).toBeLessThan(1e-9);
    expect(angleDiff(lanePoint(centre, Dir.W, Dir.W, 0, 0.5)[3], -Math.PI / 2)).toBeCloseTo(0, 9);
  });

  test('a one-way lane 0 is left of the centre line, lane 1 right of it', () => {
    const p = { ...centre, type: 'oneway' as const };
    const cx = tileX(p.idx) + 0.5;
    expect(lanePoint(p, Dir.N, Dir.N, 0, 0.3)[0]).toBeCloseTo(cx - 0.155, 9);
    expect(lanePoint(p, Dir.N, Dir.N, 1, 0.3)[0]).toBeCloseTo(cx + 0.155, 9);
    // An out-of-range lane clamps to the last lane.
    expect(lanePoint(p, Dir.N, Dir.N, 7, 0.3)).toEqual(lanePoint(p, Dir.N, Dir.N, 1, 0.3));
    expect(lanePoint(centre, Dir.N, Dir.N, 3, 0.3)).toEqual(lanePoint(centre, Dir.N, Dir.N, 0, 0.3));
  });

  test('entry and exit points of neighbouring tiles coincide for every heading, turn and lane', () => {
    let checked = 0;
    for (const t of TYPES) {
      for (let lane = 0; lane < laneCount(t); lane++) {
        for (const h of HEADINGS) {
          for (const leave of MOVES(h)) {
            const a = { ...centre, type: t };
            const end = lanePoint(a, h, leave, lane, 1);
            // The tile beyond the exit edge, entered with heading `leave`, for each of its moves.
            const b = { ...piece(m, 2 + [0, 1, 0, -1][leave], 2 + [-1, 0, 1, 0][leave]), type: t };
            for (const next of MOVES(leave)) {
              const start = lanePoint(b, leave, next, lane, 0);
              expect(Math.hypot(start[0] - end[0], start[1] - end[1], start[2] - end[2])).toBeLessThan(1e-6);
              expect(Math.abs(angleDiff(start[3], end[3]))).toBeLessThan(1e-9);
              checked++;
            }
            // And the move ends on the exit edge with the exit heading.
            expect(Math.abs(angleDiff(end[3], lanePoint(b, leave, leave, lane, 0.5)[3]))).toBeLessThan(1e-9);
          }
        }
      }
    }
    expect(checked).toBe(5 * 4 * 4 * 4);
  });

  test('a U-turn enters and leaves through the same edge at mirrored points', () => {
    for (const t of TYPES) {
      for (let lane = 0; lane < laneCount(t); lane++) {
        const p = { ...centre, type: t };
        const a = lanePoint(p, Dir.N, Dir.S, lane, 0), b = lanePoint(p, Dir.N, Dir.S, lane, 1);
        const cx = tileX(p.idx) + 0.5;
        expect(a[2]).toBeCloseTo(tileZ(p.idx) + 1, 9);
        expect(b[2]).toBeCloseTo(tileZ(p.idx) + 1, 9);
        expect(a[0] - cx).toBeCloseTo(cx - b[0], 9);
      }
    }
  });

  test('a right turn is shorter than a left turn', () => {
    for (const t of TYPES) {
      const lane = laneCount(t) - 1; // the right lane (the only lane of two-way roads)
      for (const h of HEADINGS) {
        expect(laneLength(t, h, rightOf(h), lane)).toBeLessThan(laneLength(t, h, leftOf(h), lane));
        expect(laneLength(t, h, h, lane)).toBe(1);
      }
    }
    expect(laneLength('street', Dir.E, Dir.S, 0)).toBeCloseTo((Math.PI / 2) * (0.5 - 0.155), 12);
    expect(laneLength('street', Dir.E, Dir.N, 0)).toBeCloseTo((Math.PI / 2) * (0.5 + 0.155), 12);
    expect(laneLength('street', Dir.E, Dir.W, 0)).toBeCloseTo(2 * (0.5 - 0.155) + Math.PI * 0.155, 12);
  });

  test('curves are parametrised by arc length: equal t steps are equal distances', () => {
    for (const t of TYPES) {
      for (let lane = 0; lane < laneCount(t); lane++) {
        for (const leave of MOVES(Dir.E)) {
          const p = { ...centre, type: t };
          const len = laneLength(t, Dir.E, leave, lane);
          const pts = Array.from({ length: 101 }, (_, i) => lanePoint(p, Dir.E, leave, lane, i / 100));
          const steps = pts.slice(1).map((q, i) => Math.hypot(q[0] - pts[i][0], q[2] - pts[i][2]));
          for (const s of steps) expect(Math.abs(s - len / 100) / (len / 100)).toBeLessThan(0.01);
          // The polyline is as long as the curve (chords lose < 0.1 %).
          const total = steps.reduce((a, b) => a + b, 0);
          expect(Math.abs(total - len) / len).toBeLessThan(0.001);
        }
      }
    }
  });

  test('lanePointInto writes x, y, z, heading at the offset without allocating a tuple', () => {
    const out = new Float32Array(9).fill(-1);
    const key = roadKey(centre.idx, 0);
    lanePointInto(out, 4, m.w, key, Dir.E, Dir.S, 0, 0.25);
    const ref = lanePoint(centre, Dir.E, Dir.S, 0, 0.25);
    expect([out[0], out[1], out[2], out[3], out[8]]).toEqual([-1, -1, -1, -1, -1]);
    for (let i = 0; i < 4; i++) expect(out[4 + i]).toBeCloseTo(ref[i], 4);
  });
});

describe('lanePoint on ramps', () => {
  test('height is linear between the edge heights along the travel axis, with pitch', () => {
    // Gentle ramp pair on tiles 2 (q 0→1) and 3 (q 1→2), climbing east.
    const m = testWorld('0000111');
    build(m, [0, 0], [6, 0]);
    const lo = piece(m, 2, 0, 0), hi = piece(m, 3, 0, 1);
    expect([lo.ramp, lo.rampDir, hi.ramp, hi.rampDir]).toEqual([1, Dir.E, 1, Dir.E]);
    const y = (p: RoadPiece, h: Dir, t: number) => lanePoint(p, h, h, 0, t)[1];
    expect([y(lo, Dir.E, 0), y(lo, Dir.E, 0.5), y(lo, Dir.E, 1)]).toEqual([0, 0.5 * Q_H, Q_H]);
    expect([y(hi, Dir.E, 0), y(hi, Dir.E, 0.5), y(hi, Dir.E, 1)]).toEqual([Q_H, 1.5 * Q_H, 2 * Q_H]);
    expect([y(hi, Dir.W, 0), y(hi, Dir.W, 0.5), y(hi, Dir.W, 1)]).toEqual([2 * Q_H, 1.5 * Q_H, Q_H]);
    expect(y(piece(m, 1, 0), Dir.E, 0.7)).toBe(0);
    expect(y(piece(m, 4, 0, 2), Dir.E, 0.7)).toBe(2 * Q_H);
    expect(lanePitch(lo, Dir.E)).toBeCloseTo(Math.atan(Q_H), 12);
    expect(lanePitch(lo, Dir.W)).toBeCloseTo(-Math.atan(Q_H), 12);
    expect(lanePitch(piece(m, 1, 0), Dir.E)).toBe(0);
  });

  test('a steep ramp climbs two q over the tile', () => {
    // No room for a gentle pair before the step: one steep ramp on the last low tile.
    const m = testWorld('00111');
    build(m, [0, 0], [4, 0], 'street');
    const p = piece(m, 1, 0, 0);
    if (p.ramp !== 2) throw new Error(`expected a steep ramp, got ${JSON.stringify(p)}`);
    expect(lanePoint(p, Dir.E, Dir.E, 0, 0.5)[1]).toBeCloseTo(Q_H, 12);
    expect(lanePitch(p, Dir.E)).toBeCloseTo(Math.atan(2 * Q_H), 12);
  });
});

describe('moves that end in another lane (exitOff)', () => {
  const piece: RoadPiece = { idx: tileIdx(10, 10), q: 0, type: 'oneway', conn: 15, exits: 15, ramp: 0, rampDir: Dir.N, ctrl: 0 };
  const cases: [Dir, Dir, number, number][] = [];
  for (const d of [Dir.N, Dir.E, Dir.S, Dir.W]) {
    cases.push([d, d, 0, 0.155], [d, leftOf(d), 0, 0.155], [d, rightOf(d), 0, 0.14], [d, leftOf(d), 1, 0.14]);
  }
  test.each(cases)('heading %i → %i, lane %i, ending at offset %f: starts in its lane, ends in the other, arc-length steps', (hin, hout, lane, exitOff) => {
    const oIn = ROADS.oneway.laneOffsets[lane];
    const a = lanePoint(piece, hin, hout, lane, 0, exitOff), b = lanePoint(piece, hin, hout, lane, 1, exitOff);
    const cx = 10.5, cz = 10.5;
    const fx = [0, 1, 0, -1], fz = [-1, 0, 1, 0];
    // Entry edge centre − forward × 0.5, plus offset × right (right of (fx, fz) is (−fz, fx)).
    expect(a[0]).toBeCloseTo(cx - 0.5 * fx[hin] - oIn * fz[hin], 6);
    expect(a[2]).toBeCloseTo(cz - 0.5 * fz[hin] + oIn * fx[hin], 6);
    expect(b[0]).toBeCloseTo(cx + 0.5 * fx[hout] - exitOff * fz[hout], 6);
    expect(b[2]).toBeCloseTo(cz + 0.5 * fz[hout] + exitOff * fx[hout], 6);
    const head = (d: Dir) => Math.atan2(fx[d], -fz[d]);
    expect(Math.abs(Math.sin((a[3] - head(hin)) / 2))).toBeLessThan(1e-6);
    expect(Math.abs(Math.sin((b[3] - head(hout)) / 2))).toBeLessThan(1e-6);
    // Equal steps of t01 are (nearly) equal distances, and add up to the length.
    const n = 40;
    let total = 0, min = Infinity, max = 0, prev = a;
    for (let k = 1; k <= n; k++) {
      const p = lanePoint(piece, hin, hout, lane, k / n, exitOff), d = Math.hypot(p[0] - prev[0], p[2] - prev[2]);
      total += d; min = Math.min(min, d); max = Math.max(max, d); prev = p;
    }
    expect(max / min).toBeLessThan(1.1);
    expect(shiftedLength(hin, hout, oIn, exitOff)).toBeCloseTo(total, 2);
  });

  test('without an exit offset, or with the lane\'s own, a move is the plain one', () => {
    for (const lane of [0, 1]) {
      const own = ROADS.oneway.laneOffsets[lane];
      for (const t of [0, 0.3, 1]) {
        expect(lanePoint(piece, Dir.N, Dir.W, lane, t, own)).toEqual(lanePoint(piece, Dir.N, Dir.W, lane, t));
      }
      expect(shiftedLength(Dir.N, Dir.W, own, own)).toBeCloseTo(laneLength('oneway', Dir.N, Dir.W, lane), 9);
    }
  });
});
