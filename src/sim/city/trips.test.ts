// Trips of the households (design sheet §C): the commute and its day cycle, shopping, mode choice,
// retries and failures, trips cut by road edits.
import { describe, expect, test } from 'vitest';
import { TICKS_PER_DAY } from '../clock';
import { vehicleIndex } from '../../content/vehicles';
import { MODE } from '../../content/population';
import type { Population } from './households';
import { keyDistance } from './trips';
import { recordSpawns, runTo, town } from './testTown';

/**
 * The plan's town: 100 homes of one household; 120 jobs: industry 84 on a street 30 tiles away,
 * 9 shops of 4 jobs among the homes (a dormitory town with its works outside).
 */
const PLAN_TOWN = {
  homes: 100, gap: 30, works: Array<string>(6).fill('ind.2x2.1'), shops: Array<string>(9).fill('com.low.1x1.1'),
} as const;

/** Employed workers of resident households: owner index, car owner, beyond walking distance. */
function employed(p: Population): { o: number; car: boolean; far: boolean }[] {
  const out: { o: number; car: boolean; far: boolean }[] = [];
  for (let h = 0; h < p.hwm; h++) {
    if (p.hh.state[h] !== 2) continue;
    for (let s = 0; s < p.hh.workers[h]; s++) {
      const job = p.own.job[h * 4 + s];
      if (job === 0) continue;
      const far = keyDistance(p.accessOf(p.hh.home[h]), p.accessOf(job)) > MODE.walkMaxTiles;
      out.push({ o: h * 4 + s, car: p.hh.car[h] === 1, far });
    }
  }
  return out;
}

describe('the commute (plan Task 17 step 1)', () => {
  test('100 households, 120 jobs: commute trips over a game day = employed workers beyond walking distance (own car or taxi)', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    expect(p.households).toBe(100);
    expect(p.jobs).toBe(120);
    runTo(sim, 2, 0);
    const before = employed(p);
    expect(before.length).toBe(120); // more workers than jobs
    const far = before.filter((e) => e.far);
    expect(far.length).toBeGreaterThan(84); // the works, and shops beyond walking distance
    const spawns = recordSpawns(sim);
    const failedBefore = p.stats.failedStarts.work;
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    expect(employed(p)).toEqual(before);
    // One trip to work per worker beyond walking distance: a vehicle, or a start that failed (still
    // busy after the retries: a trip that cannot start is a failed trip, design sheet §C).
    const work = spawns.filter((s) => s.spec.purpose === 'work');
    const failed = p.stats.failedStarts.work - failedBefore;
    expect(work.length + failed).toBe(far.length);
    expect(failed).toBeLessThan(far.length * 0.1);
    // Own car for car owners, a taxi for the others (one household per home here).
    const taxi = vehicleIndex(MODE.taxiModel);
    const carAt = new Map(before.map((e) => [p.hh.home[e.o >> 2], e.car]));
    for (const s of work) expect(s.spec.model === taxi, `trip from home ${s.spec.origin}`).toBe(!carAt.get(s.spec.origin));
    expect(work.some((s) => s.spec.model === taxi)).toBe(true);
    expect(work.some((s) => s.spec.model !== taxi)).toBe(true);
  });

  test('vehicles on the road at 07:30 are at least twice those at 13:00', () => {
    const { sim } = town(PLAN_TOWN);
    runTo(sim, 2, 7 * 60 + 30);
    const morning = sim.traffic.count;
    runTo(sim, 2, 13 * 60);
    const noon = sim.traffic.count;
    expect(morning).toBeGreaterThanOrEqual(10);
    expect(morning).toBeGreaterThanOrEqual(2 * noon);
  });
});
