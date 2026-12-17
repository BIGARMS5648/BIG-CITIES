import { describe, expect, test } from 'vitest';
import { MAX_FACTOR, REFERENCE_IDLE_MS, loadFactor, referenceWorkload, withinLimit } from './perfGuard';

/** A clock that advances by the given step lengths, one per workload run (two reads per run). */
function fakeClock(runMs: number[]): { now: () => number; work: () => void } {
  let t = 0, run = -1, reads = 0;
  return {
    now: () => { if (reads++ % 2 === 1) t += runMs[run]; return t; },
    work: () => { run++; },
  };
}

describe('perfGuard', () => {
  test('the factor is the median timed run over the idle reference, clamped to [1, MAX_FACTOR]', () => {
    // The first run is an untimed warm-up; runs 1..3 are timed.
    const at = (...ms: number[]) => loadFactor({ ...fakeClock([0, ...ms]), runs: ms.length });
    const idle = REFERENCE_IDLE_MS;
    expect(at(idle, idle, idle)).toBe(1);
    expect(at(idle / 2, idle / 2, idle / 2)).toBe(1); // a faster machine does not tighten the limit
    expect(at(idle * 2, idle * 2.5, idle * 9)).toBeCloseTo(2.5); // the median, not one slow run
    expect(at(idle * 10, idle * 10, idle * 10)).toBe(MAX_FACTOR);
  });

  test('the warm-up run is not timed', () => {
    const c = fakeClock([1000, REFERENCE_IDLE_MS, REFERENCE_IDLE_MS, REFERENCE_IDLE_MS]);
    expect(loadFactor({ ...c, runs: 3 })).toBe(1);
  });

  test('withinLimit scales the limit by the factor', () => {
    expect(withinLimit(0.5, 0.5, 1)).toBe(true);
    expect(withinLimit(0.51, 0.5, 1)).toBe(false);
    expect(withinLimit(0.9, 0.5, 2)).toBe(true);
    expect(withinLimit(2.1, 0.5, 4)).toBe(false);
  });

  test('the reference workload is deterministic arithmetic', () => {
    expect(referenceWorkload()).toBe(referenceWorkload());
    expect(Number.isFinite(referenceWorkload())).toBe(true);
  });
});
