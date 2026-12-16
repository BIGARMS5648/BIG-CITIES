import { describe, expect, test } from 'vitest';
import { MAX_ATTEMPTS, MapGenError, attemptSeed, buildMap, generate, generateWith, type BuildAttempt, type BuiltMap } from './generate';
import { drownedParcels, hardRuleViolations, hashGenerated, maxDrownedParcels } from './inspect';
import { PRESET_IDS, type MapPresetId } from './presets';

/** A builder whose first `failures` attempts are broken: a missed required river, then a cliff. */
function flaky(failures: number): { build: BuildAttempt; seeds: number[] } {
  const seeds: number[] = [];
  const build: BuildAttempt = (seed, preset) => {
    seeds.push(seed);
    const real = buildMap(seed, preset);
    if (seeds.length > failures) return real;
    if (seeds.length % 2 === 1) return { ...real, missed: [0] };
    const height = real.map.height.slice();
    height[120 * 240 + 60] = 7; // a step of several levels: breaks the step rule
    return { map: { ...real.map, height }, missed: [] } satisfies BuiltMap;
  };
  return { build, seeds };
}

describe('re-roll when an attempt breaks a rule', () => {
  test('a broken first attempt is rebuilt from a derived seed; the first valid attempt is returned', () => {
    const { build, seeds } = flaky(2);
    const m = generateWith(1216, 'islands', build);
    expect(seeds).toEqual([attemptSeed(1216, 0), attemptSeed(1216, 1), attemptSeed(1216, 2)]);
    expect(seeds[0]).toBe(1216);
    expect(new Set(seeds).size).toBe(3);
    expect(m.attempt).toBe(2);
    expect(m.seed).toBe(1216);
    expect(hashGenerated(m)).toBe(hashGenerated(buildMap(attemptSeed(1216, 2), 'islands').map));
    expect(hardRuleViolations(m, 'islands')).toEqual([]);
  });

  test('a re-rolled map is deterministic', () => {
    const a = generateWith(77, 'islands', flaky(1).build);
    const b = generateWith(77, 'islands', flaky(1).build);
    expect(a.attempt).toBe(1);
    expect(hashGenerated(a)).toBe(hashGenerated(b));
  });

  test(`after ${MAX_ATTEMPTS} broken attempts generation throws MapGenError with the violations`, () => {
    const { build, seeds } = flaky(MAX_ATTEMPTS);
    let err: unknown;
    try { generateWith(5, 'islands', build); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(MapGenError);
    const e = err as MapGenError;
    expect(seeds).toHaveLength(MAX_ATTEMPTS);
    expect([e.seed, e.preset]).toEqual([5, 'islands']);
    // The last (6th) attempt was the cliff kind.
    expect(e.violations.some((v) => v.includes('step'))).toBe(true);
  });

  test('a first-try map reports attempt 0 and the requested seed', () => {
    const m = generate(5772, 'islands');
    expect([m.seed, m.attempt]).toEqual([5772, 0]);
  });

  test('derived seeds are 32-bit, distinct and stable', () => {
    const s = Array.from({ length: MAX_ATTEMPTS }, (_, k) => attemptSeed(123456789, k));
    expect(new Set(s).size).toBe(MAX_ATTEMPTS);
    for (const v of s) expect(v >>> 0).toBe(v);
    expect(attemptSeed(123456789, 3)).toBe(s[3]);
  });
});

// Seeds 1..12 for every preset (the 40-seed sweep is `npx tsx tools/mapsweep.ts 40`).
const SWEEP = Array.from({ length: 12 }, (_, k) => k + 1);
describe.each(PRESET_IDS)('%s sweep over seeds 1-12', (p: MapPresetId) => {
  test('every seed gives a rule-keeping map, re-rolls stay rare', () => {
    let rerolls = 0;
    for (const seed of SWEEP) {
      const m = generate(seed, p);
      expect(hardRuleViolations(m, p), `seed ${seed}`).toEqual([]);
      expect(drownedParcels(m), `seed ${seed}`).toBeLessThanOrEqual(maxDrownedParcels(p));
      if (m.attempt > 0) rerolls++;
    }
    console.log(`${p}: ${rerolls} of ${SWEEP.length} seeds needed a re-roll`);
    expect(rerolls).toBeLessThanOrEqual(Math.floor(0.1 * SWEEP.length));
  }, 60_000);
});

test('a seed that needs a re-roll in the real generator is deterministic too', () => {
  // plains seed 8 misses its required main river on the first try (see tools/mapsweep.ts).
  const a = generate(8, 'plains'), b = generate(8, 'plains');
  expect(a.attempt).toBeGreaterThan(0);
  expect(hashGenerated(a)).toBe(hashGenerated(b));
});
