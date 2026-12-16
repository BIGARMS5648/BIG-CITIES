import { describe, expect, test } from 'vitest';
import { rmsDb, seamReport } from './seam.mjs';

const sine = (n: number, hz: number, sr = 44100, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / sr));

describe('rmsDb', () => {
  test('a full-scale sine is -3.01 dB', () => {
    expect(rmsDb(sine(44100, 441, 44100, 1), 0, 44100)).toBeCloseTo(-3.01, 1);
  });
  test('silence is -Infinity', () => {
    expect(rmsDb(new Float32Array(100), 0, 100)).toBe(-Infinity);
  });
});

describe('seamReport', () => {
  test('a whole number of periods loops without a step', () => {
    const r = seamReport(sine(44100, 441), 44100);
    expect(r.seamStep).toBeLessThan(r.maxInnerStep * 1.01);
    expect(Math.abs(r.edgeDeltaDb)).toBeLessThan(1);
    expect(r.headSilenceMs).toBeLessThan(1);
  });
  test('a cut mid-period shows a step far above the inner steps', () => {
    const r = seamReport(sine(44100 + 25, 441), 44100);
    expect(r.seamStep).toBeGreaterThan(r.maxInnerStep * 3);
  });
  test('a quiet start against a loud end shows as an edge level difference', () => {
    const x = sine(44100, 441);
    for (let i = 0; i < 2205; i++) x[i] *= 0.1;
    const r = seamReport(x, 44100);
    expect(r.edgeDeltaDb).toBeLessThan(-15);
  });
  test('encoder-delay silence at the head is measured in milliseconds', () => {
    const x = sine(44100, 441);
    x.fill(0, 0, 1105);
    const r = seamReport(x, 44100);
    expect(r.headSilenceMs).toBeCloseTo((1105 / 44100) * 1000, 0);
  });
  test('the natural 50 ms level jumps inside the file are reported for scale', () => {
    const steady = seamReport(sine(44100, 441), 44100);
    expect(steady.windowDeltaP99Db).toBeLessThan(0.5);
    const x = sine(44100, 441);
    for (let i = 0; i < x.length; i++) if (Math.floor(i / 2205) % 2 === 1) x[i] *= 0.25; // every other 50 ms is 12 dB quieter
    expect(seamReport(x, 44100).windowDeltaP99Db).toBeGreaterThan(10);
  });
});
