// Pairing and blending of two vehicle frames (pure data: no three, no GPU).
import { describe, expect, it } from 'vitest';
import { FRAME_STRIDE as S, F_FLAGS, F_HEADING, F_ID, F_MODEL, F_PITCH, F_X, FLAG_TUNNEL } from '../../sim/protocol';
import { interpolate } from './vehicleFrames';

const deg = (d: number) => (d * Math.PI) / 180;

/** One record: id, x, y, z, heading (deg), pitch, model, flags. */
function frame(...recs: { id: number; x?: number; y?: number; z?: number; h?: number; pitch?: number; model?: number; flags?: number }[]): Float32Array {
  const a = new Float32Array(recs.length * S);
  recs.forEach((r, i) => {
    a[i * S + F_ID] = r.id;
    a[i * S + F_X] = r.x ?? 0;
    a[i * S + F_X + 1] = r.y ?? 0;
    a[i * S + F_X + 2] = r.z ?? 0;
    a[i * S + F_HEADING] = deg(r.h ?? 0);
    a[i * S + F_PITCH] = r.pitch ?? 0;
    a[i * S + F_MODEL] = r.model ?? 0;
    a[i * S + F_FLAGS] = r.flags ?? 0;
  });
  return a;
}
const rec = (a: Float32Array, i: number) => ({
  id: a[i * S + F_ID], x: a[i * S + F_X], y: a[i * S + F_X + 1], z: a[i * S + F_X + 2],
  h: a[i * S + F_HEADING], pitch: a[i * S + F_PITCH], model: a[i * S + F_MODEL], flags: a[i * S + F_FLAGS],
});

describe('interpolate', () => {
  it('turns by the shortest arc: 350° to 10° passes 0°, never 170°', () => {
    const prev = frame({ id: 1, h: 350 }), next = frame({ id: 1, h: 10 });
    const out = new Float32Array(S);
    for (const [alpha, want] of [[0, 350], [0.25, 355], [0.5, 360], [0.75, 365], [1, 370]] as const) {
      interpolate(prev, next, alpha, out);
      // Compare modulo a full turn.
      const d = ((out[F_HEADING] - deg(want) + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      expect(Math.abs(d), `alpha ${alpha}`).toBeLessThan(1e-5);
    }
    // And the other way round (10° to 350°) and across ±180°.
    interpolate(next, prev, 0.5, out);
    expect(Math.cos(out[F_HEADING])).toBeCloseTo(1, 5);
    interpolate(frame({ id: 1, h: 170 }), frame({ id: 1, h: -170 }), 0.5, out);
    expect(Math.abs(Math.cos(out[F_HEADING]) + 1)).toBeLessThan(1e-5);
  });

  it('blends position and pitch linearly; model and flags come from the newer frame', () => {
    const prev = frame({ id: 7, x: 10, y: 1, z: 20, pitch: 0.1, model: 2, flags: 0 });
    const next = frame({ id: 7, x: 10.2, y: 1.2, z: 20.4, pitch: 0.3, model: 2, flags: FLAG_TUNNEL });
    const out = new Float32Array(S);
    expect(interpolate(prev, next, 0.5, out)).toBe(1);
    const r = rec(out, 0);
    expect(r.x).toBeCloseTo(10.1, 5);
    expect(r.y).toBeCloseTo(1.1, 5);
    expect(r.z).toBeCloseTo(20.2, 5);
    expect(r.pitch).toBeCloseTo(0.2, 5);
    expect(r.flags).toBe(FLAG_TUNNEL);
    expect(r.id).toBe(7);
  });

  it('pairs by id, not by position in the frame', () => {
    const prev = frame({ id: 1, x: 0 }, { id: 2, x: 100 }, { id: 3, x: 200 });
    const next = frame({ id: 3, x: 202 }, { id: 1, x: 2 }, { id: 2, x: 102 });
    const out = new Float32Array(3 * S);
    expect(interpolate(prev, next, 0.5, out)).toBe(3);
    expect(rec(out, 0)).toMatchObject({ id: 3, x: 201 });
    expect(rec(out, 1)).toMatchObject({ id: 1, x: 1 });
    expect(rec(out, 2)).toMatchObject({ id: 2, x: 101 });
  });

  it('an id on one side only keeps that side’s values (new vehicle: next; gone vehicle: prev)', () => {
    const prev = frame({ id: 1, x: 5, h: 90 }, { id: 9, x: 50, h: 45, model: 3 });
    const next = frame({ id: 1, x: 6, h: 90 }, { id: 4, x: 70, h: 10, model: 5 });
    const out = new Float32Array(3 * S);
    expect(interpolate(prev, next, 0.5, out)).toBe(3);
    const ids = [0, 1, 2].map((i) => rec(out, i).id);
    expect(ids).toEqual([1, 4, 9]);
    expect(rec(out, 1)).toMatchObject({ x: 70, model: 5 });
    expect(rec(out, 1).h).toBeCloseTo(deg(10), 5);
    expect(rec(out, 2)).toMatchObject({ x: 50, model: 3 });
    expect(rec(out, 2).h).toBeCloseTo(deg(45), 5);
  });

  it('alpha 0 gives the previous state and alpha 1 the next one, for every paired id', () => {
    const prev = frame({ id: 1, x: 1, z: 2, h: 30 }, { id: 2, x: 3, z: 4, h: -60 });
    const next = frame({ id: 1, x: 1.1, z: 2.1, h: 40 }, { id: 2, x: 3.1, z: 4.1, h: -50 });
    const out = new Float32Array(2 * S);
    interpolate(prev, next, 0, out);
    expect(rec(out, 0).x).toBeCloseTo(1, 6);
    expect(rec(out, 1).z).toBeCloseTo(4, 6);
    interpolate(prev, next, 1, out);
    expect(rec(out, 0).x).toBeCloseTo(1.1, 6);
    expect(rec(out, 1).h).toBeCloseTo(deg(-50), 5);
  });

  it('does not slide a vehicle across a jump of more than two tiles (a re-spawn or a stalled frame): it takes the new state', () => {
    const prev = frame({ id: 1, x: 10, z: 10, h: 0 }), next = frame({ id: 1, x: 40, z: 10, h: 90 });
    const out = new Float32Array(S);
    interpolate(prev, next, 0.5, out);
    expect(rec(out, 0).x).toBe(40);
    expect(rec(out, 0).h).toBeCloseTo(deg(90), 5);
  });

  it('uses the counts given when the buffers are longer than their frames', () => {
    const prev = new Float32Array(10 * S), next = new Float32Array(10 * S);
    prev.set(frame({ id: 1, x: 0 }), 0);
    next.set(frame({ id: 1, x: 1 }), 0);
    next.fill(99, S); // junk after the first record (a recycled buffer)
    const out = new Float32Array(10 * S);
    expect(interpolate(prev, next, 0.5, out, 1, 1)).toBe(1);
    expect(rec(out, 0).x).toBeCloseTo(0.5, 6);
  });

  it('handles empty frames', () => {
    const out = new Float32Array(S);
    expect(interpolate(new Float32Array(0), new Float32Array(0), 0.5, out)).toBe(0);
    expect(interpolate(new Float32Array(0), frame({ id: 1, x: 3 }), 0.5, out)).toBe(1);
    expect(rec(out, 0).x).toBe(3);
  });
});
