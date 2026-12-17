import { describe, expect, test } from 'vitest';
import { ROAD_BUILD_ANIM as A } from '../../content/roadTiles';
import { dropOffset, sinkOffset, staggerDelays } from './buildAnim';

describe('staggerDelays', () => {
  test('25 ms per tile along the longer axis of the changed set, from its first tile', () => {
    const tiles = [[10, 5], [11, 5], [12, 5], [13, 6]] as [number, number][];
    expect(staggerDelays(tiles)).toEqual([0, 1, 2, 3].map((i) => i * A.staggerMs));
    const col = [[3, 9], [3, 7], [3, 8]] as [number, number][];
    expect(staggerDelays(col)).toEqual([2, 0, 1].map((i) => i * A.staggerMs));
  });
  test('compresses delays so the whole set settles within the cap', () => {
    const long = Array.from({ length: 60 }, (_, i) => [i, 0] as [number, number]);
    const d = staggerDelays(long);
    expect(Math.max(...d)).toBeCloseTo(A.maxStaggerMs, 9);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThan(d[i - 1]);
  });
  test('a single tile starts at once', () => {
    expect(staggerDelays([[4, 4]])).toEqual([0]);
    expect(staggerDelays([])).toEqual([]);
  });
});

describe('dropOffset', () => {
  test('starts at the drop height, waits for its delay, ends exactly at rest', () => {
    expect(dropOffset(-10)).toBe(A.drop);
    expect(dropOffset(0)).toBeCloseTo(A.drop, 9);
    expect(dropOffset(A.dropMs)).toBe(0);
    expect(dropOffset(A.dropMs + 1000)).toBe(0);
  });
  test('eases out: most of the fall happens early', () => {
    expect(dropOffset(A.dropMs * 0.25)).toBeLessThan(A.drop * 0.5);
  });
  test('overshoots a little below the rest height before settling (never more than 3 % of the drop)', () => {
    let min = Infinity;
    for (let t = 0; t <= A.dropMs; t += 1) min = Math.min(min, dropOffset(t));
    expect(min).toBeLessThan(0);
    expect(min).toBeGreaterThan(-0.03 * A.drop);
  });
});

describe('sinkOffset', () => {
  test('sinks from 0 to −sink within the removal time and reports done after it', () => {
    expect(sinkOffset(0)).toBe(0);
    expect(sinkOffset(A.removeMs / 2)).toBeLessThan(0);
    expect(sinkOffset(A.removeMs)).toBeNull();
    expect(sinkOffset(A.removeMs - 1)! > -A.sink - 1e-9).toBe(true);
  });
});
