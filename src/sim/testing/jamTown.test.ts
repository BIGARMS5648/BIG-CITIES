// The jam reproduction town still builds and runs the same way twice (it is not a jam test: see
// tools/jamtown.ts for what it shows).
import { describe, expect, test } from 'vitest';
import { jamCensus, jamTown, stuckVehicles, tickAt } from './jamTown';

describe('the look-round town (jam reproduction helper)', () => {
  test('builds on plains seed 1 (two back streets end in water), grows and runs deterministically', () => {
    const a = jamTown(1), b = jamTown(1);
    expect(a.results.filter((r) => !r.endsWith(' ok'))).toEqual(['road.build err.road.water', 'road.build err.road.water']);
    expect(a.results).toHaveLength(18);
    for (const t of [a, b]) while (t.sim.clock.tick < tickAt(2, 7 * 60 + 30)) t.sim.step();
    expect(a.sim.hash()).toBe(b.sim.hash());
    expect(a.sim.population.households).toBeGreaterThan(50);
    const c = jamCensus(a.sim);
    expect(c.vehicles).toBe(a.sim.traffic.count);
    expect(c.vehicles).toBeGreaterThan(0);
    expect(stuckVehicles(a.sim, 0).length).toBeLessThanOrEqual(c.vehicles);
  });
});
