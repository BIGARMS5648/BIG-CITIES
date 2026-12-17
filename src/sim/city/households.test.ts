// The population (design sheet §C, §D with the 17A ruling): households, jobs, satisfaction,
// moving in and out, the demand they drive, saves and determinism.
import { describe, expect, test } from 'vitest';
import { TICKS_PER_DAY } from '../clock';
import type { Population } from './households';
import { apply, runTo, town } from './testTown';

/** Worker owners (h × 4 + slot) of resident households whose job is `id`. */
function workersOf(p: Population, id: number): number[] {
  const out: number[] = [];
  for (let h = 0; h < p.hwm; h++) {
    if (p.hh.state[h] !== 2) continue;
    for (let s = 0; s < p.hh.workers[h]; s++) if (p.own.job[h * 4 + s] === id) out.push(h * 4 + s);
  }
  return out;
}

describe('jobs and demand (plan Task 17 step 1)', () => {
  test('no jobs: unemployment appears and residential demand falls', () => {
    const jobless = town({ homes: 100, works: [] }).sim;
    const working = town({ homes: 100, works: Array<string>(12).fill('ind.2x2.1') }).sim; // 168 jobs
    const p = jobless.population;
    expect(p.population).toBeGreaterThanOrEqual(150); // past the pioneer floor
    // Demand starts at 0 and moves 10 % of the way to its target every growth step.
    const res: number[] = [];
    for (let i = 0; i < 2 * 240; i++) {
      jobless.step(); working.step();
      if (jobless.clock.tick % 20 === 0) res.push(p.demand.res);
    }
    expect(p.unemployed()).toBe(p.workers);
    expect(p.unemployed()).toBeGreaterThan(0);
    for (let k = 1; k < res.length; k++) expect(res[k]).toBeLessThan(res[k - 1]);
    expect(res.at(-1)!).toBeLessThan(-0.5);
    expect(working.population.demand.res).toBeGreaterThan(res.at(-1)! + 0.3);
    expect(jobless.env.demand('res')).toBe(p.demand.res); // what growth reads
  });

  test('a bulldozed workplace: its workers look for work again and find it', () => {
    const t = town({ homes: 30, works: ['ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1'] });
    const { sim } = t;
    const p = sim.population;
    runTo(sim, 1, 12 * 60);
    const gone = t.works[0];
    const laidOff = workersOf(p, gone);
    expect(laidOff.length).toBeGreaterThan(0);
    const unemployed = p.unemployed();
    const b = sim.world.buildings.get(gone)!;
    apply(sim, { t: 'bulldoze', x0: b.x, z0: b.z, x1: b.x + 1, z1: b.z + 1 });
    expect(sim.world.buildings.has(gone)).toBe(false);
    expect(workersOf(p, gone)).toEqual([]);
    for (const o of laidOff) expect(p.own.job[o]).toBe(0);
    expect(p.unemployed()).toBe(unemployed + laidOff.length);
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    for (const o of laidOff) expect(t.works.slice(1)).toContain(p.own.job[o]);
    expect(p.checkInvariants()).toEqual([]);
  });
});
