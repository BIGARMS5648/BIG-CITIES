// Performance guards of the population (17A; never loosen them; report the measured numbers).
// A city of about 6,000 buildings and 20,000 households, saved at 05:30 and loaded (the route memo
// starts empty), then two game days: the cold day right after the load and the warm day after it.
// Guards, each limit scaled by the machine's load factor (src/testing/perfGuard.ts, 1 when idle,
// at most 4), sampled before, every game hour during (outside the timed code) and after:
// - trip work (Sim.stepTrips: arrivals, departures with their route and spawn, moving in) averaged
//   per tick over 07:00–09:30 of the warm day ≤ 1 ms, and of the cold day ≤ 3 ms (17A ruling Q2);
// - the city step (growth step + the households' daily checks and the demand) ≤ 1 ms on average on
//   both days;
// - the household and worker columns are not reallocated while the city runs.
// Numbers: POP_PERF=1 npx vitest run src/sim/city/population.perf.test.ts. Besides the guarded
// numbers it reports the traffic (17A fix round 1): spawn calls and the share answered SPAWN_BUSY,
// the vehicle step time over the peak and around the most vehicles, and the congestion ratios of
// the car commutes (each trip, and the households' daily means).
import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { TICKS_PER_DAY } from '../clock';
import { Dir, PARCEL_COUNT, tileIdx } from '../types';
import { World } from '../world';
import { LoadMeter } from '../../testing/perfGuard';
import { TownEnv, place, street } from './testTown';
import { timeOfDay } from './trips';
import { HState } from './populationState';
import { SPAWN_BUSY } from '../traffic/types';
import { SATISFACTION } from '../../content/population';

/** Day 2, 05:30: before the first shift leaves (tick 0 is day 1, 08:00). */
const T0 = TICKS_PER_DAY - (8 * 60 - (5 * 60 + 30)) * 4;
const X0 = 10, X1 = 230, Z0 = 10, ROWS = 31, SEGMENT = 20;
const PEAK = [7 * 60 * 4, (9 * 60 + 30) * 4] as const;

/**
 * Streets every 5 rows from z = 10, joined every 20 columns; 2×2 lots on both sides of each row
 * between the joins, every third one a workplace (commerce and industry in turn), the others homes
 * of 5 households. Every home is filled. The outside connection is a street from the map edge.
 */
function bigCity(): Sim {
  const w = World.empty();
  w.owned.fill(1, 0, PARCEL_COUNT);
  w.entry = { idx: tileIdx(X0, 0), dir: Dir.S, length: 0 };
  const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: w, tick: T0, rng: new Rng(1), speed: 1, money: 0 });
  sim.env = new TownEnv(sim);
  street(sim, X0, 0, X0, Z0);
  for (let k = 0; k <= ROWS; k++) street(sim, X0, Z0 + 5 * k, X1, Z0 + 5 * k);
  for (let x = X0; x <= X1; x += SEGMENT) street(sim, x, Z0, x, Z0 + 5 * ROWS);
  const homes: number[] = [];
  let lot = 0, work = 0;
  for (let g = 0; g < ROWS; g++) {
    const zs = Z0 + 5 * g;
    for (const [z, rot] of [[zs + 1, Dir.N], [zs + 3, Dir.S]] as const) {
      for (let xa = X0; xa < X1; xa += SEGMENT) {
        for (let m = 0; m < 9; m++, lot++) {
          const x = xa + 1 + 2 * m;
          if (lot % 3 === 0) place(sim, work++ % 2 ? 'ind.2x2.2' : 'com.low.2x2.1', x, z, rot);
          else homes.push(place(sim, 'res.low.2x2.2', x, z, rot).id);
        }
      }
      sim.takeDelta();
    }
  }
  for (const id of homes) while (sim.population.addResident(id) >= 0);
  sim.history.clear();
  return sim;
}

interface DayNumbers {
  tripMsPeak: number; tripMsDay: number; tripMsMax: number; cityMsAvg: number; cityMsMax: number;
  searches: number; spawned: number; walked: number; failed: number; failedStarts: number; busy: number; congested: number; peakVehicles: number;
  replanned: number;
  /** Spawn calls; the share answered SPAWN_BUSY. */
  spawnCalls: number; busyShare: number;
  /** Vehicle step (Traffic.step) per tick: mean over the peak hours, over the 120 ticks up to the most vehicles, the worst tick. */
  trafficMsPeak: number; trafficMsAtMost: number; trafficMsMax: number;
  /** Congestion ratios of the day's car commutes (p10, p50, p90, p99, share over 1.3) and of the households' means after it. */
  ratioTrips: number[]; ratioHouseholds: number[];
  factor: number;
}

/** p10, p50, p90, p99 of `a` and the share of it over `over`. */
function spread(a: number[], over: number): number[] {
  a.sort((x, y) => x - y);
  const q = (f: number) => a.length ? a[Math.min(a.length - 1, Math.floor(f * a.length))] : 0;
  return [q(0.1), q(0.5), q(0.9), q(0.99), a.length ? a.filter((r) => r > over).length / a.length : 0];
}

/** Runs one game day of `sim`, timing the trip work per tick and the city step. */
function runDay(sim: Sim): DayNumbers {
  const p = sim.population;
  let tripMs = 0, cityMs = 0;
  const pop = p as unknown as { stepTrips: () => void; step: () => void };
  const stepTrips = p.stepTrips.bind(p), popStep = p.step.bind(p), cityStep = sim.city.step.bind(sim.city);
  pop.stepTrips = () => { const t = performance.now(); stepTrips(); tripMs = performance.now() - t; };
  sim.city.step = () => { const t = performance.now(); cityStep(); cityMs = performance.now() - t; };
  pop.step = () => { const t = performance.now(); popStep(); cityMs += performance.now() - t; };
  let trafficMs = 0, spawnCalls = 0, busyAnswers = 0;
  const traffic = sim.traffic, trafficStep = traffic.step.bind(traffic), spawn = traffic.spawn.bind(traffic), addRatio = p.addRatio.bind(p);
  traffic.step = () => { const t = performance.now(); trafficStep(); trafficMs = performance.now() - t; };
  traffic.spawn = (spec) => { const id = spawn(spec); spawnCalls++; if (id === SPAWN_BUSY) busyAnswers++; return id; };
  const ratioTrips: number[] = [];
  p.addRatio = (h, r) => { ratioTrips.push(r); addRatio(h, r); };
  const recent = new Float64Array(120);
  let trafficPeakSum = 0, trafficMax = 0, trafficAtMost = 0;
  const load = new LoadMeter();
  load.sample();
  const fs = () => Object.values(p.stats.failedStarts).reduce((a, b) => a + b, 0);
  const s0 = { ...p.stats }, searches0 = p.routes.searches, fs0 = fs();
  let peakSum = 0, peakN = 0, daySum = 0, dayMax = 0, citySum = 0, cityN = 0, cityMax = 0, peakVehicles = 0;
  for (let i = 0; i < TICKS_PER_DAY; i++) {
    cityMs = -1;
    sim.step();
    const tod = timeOfDay(sim.clock.tick);
    daySum += tripMs;
    if (tripMs > dayMax) dayMax = tripMs;
    if (tod >= PEAK[0] && tod < PEAK[1]) { peakSum += tripMs; peakN++; trafficPeakSum += trafficMs; }
    if (cityMs >= 0) { citySum += cityMs; cityN++; if (cityMs > cityMax) cityMax = cityMs; }
    recent[i % recent.length] = trafficMs;
    if (trafficMs > trafficMax) trafficMax = trafficMs;
    if (sim.traffic.count > peakVehicles) { peakVehicles = sim.traffic.count; trafficAtMost = recent.reduce((a, b) => a + b, 0) / Math.min(i + 1, recent.length); }
    if (i % 240 === 239) load.sample();
  }
  load.sample();
  pop.stepTrips = stepTrips; pop.step = popStep; sim.city.step = cityStep;
  traffic.step = trafficStep; traffic.spawn = spawn; p.addRatio = addRatio;
  const means: number[] = [];
  for (let h = 0; h < p.hwm; h++) if (p.hh.state[h] === HState.Resident && p.hh.ratioMean[h] > 0) means.push(p.hh.ratioMean[h]);
  const s = p.stats;
  return {
    tripMsPeak: peakSum / peakN, tripMsDay: daySum / TICKS_PER_DAY, tripMsMax: dayMax, cityMsAvg: citySum / cityN, cityMsMax: cityMax,
    searches: p.routes.searches - searches0, spawned: s.spawned - s0.spawned, walked: s.walked - s0.walked, failed: s.failed - s0.failed,
    failedStarts: fs() - fs0, replanned: s.replanned - s0.replanned,
    busy: s.busy - s0.busy, congested: s.congested - s0.congested, peakVehicles,
    spawnCalls, busyShare: spawnCalls ? busyAnswers / spawnCalls : 0,
    trafficMsPeak: trafficPeakSum / peakN, trafficMsAtMost: trafficAtMost, trafficMsMax: trafficMax,
    ratioTrips: spread(ratioTrips, SATISFACTION.congestionFree), ratioHouseholds: spread(means, SATISFACTION.congestionFree),
    factor: load.factor(),
  };
}

const round = (o: DayNumbers) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => +x.toFixed(3)) : +v.toFixed(3)]));

describe('population performance', () => {
  test('6,000 buildings, 20,000 households: trip work ≤ 1 ms per tick at the warm morning peak (≤ 3 ms cold), city step ≤ 1 ms', () => {
    const built = bigCity();
    const data = built.save();
    const sim = Sim.load(structuredClone(data));
    sim.env = new TownEnv(sim);
    const p = sim.population;
    expect(sim.world.buildings.size).toBeGreaterThanOrEqual(6_000);
    expect(p.households).toBeGreaterThanOrEqual(20_000);
    expect(p.routes.size).toBe(0);
    const columns = [...Object.values(p.hh), ...Object.values(p.own)];
    const cold = runDay(sim);
    const warm = runDay(sim);
    const memo = { entries: p.routes.size, bytes: p.routes.bytes() };
    const columnBytes = [...Object.values(p.hh), ...Object.values(p.own)].reduce((a, c) => a + (c as Uint8Array).byteLength, 0);
    const limits = { warmPeak: 1, coldPeak: 3, city: 1 };
    if (process.env.POP_PERF) {
      process.stdout.write(`population performance ${JSON.stringify({
        buildings: sim.world.buildings.size, households: p.households, population: p.population, jobs: p.jobs, workers: p.workers, unemployed: p.unemployed(),
        cold: round(cold), warm: round(warm), memo, columnBytes,
        unscaledOk: { warmPeak: warm.tripMsPeak <= limits.warmPeak, coldPeak: cold.tripMsPeak <= limits.coldPeak, city: Math.max(cold.cityMsAvg, warm.cityMsAvg) <= limits.city },
      })}\n`);
    }
    // The columns kept their arrays (no growth, no per-tick allocation in them).
    expect([...Object.values(p.hh), ...Object.values(p.own)].every((c, i) => c === columns[i])).toBe(true);
    expect(warm.peakVehicles).toBeGreaterThan(1_000);
    expect(warm.tripMsPeak).toBeLessThanOrEqual(limits.warmPeak * warm.factor);
    expect(cold.tripMsPeak).toBeLessThanOrEqual(limits.coldPeak * cold.factor);
    expect(cold.cityMsAvg).toBeLessThanOrEqual(limits.city * cold.factor);
    expect(warm.cityMsAvg).toBeLessThanOrEqual(limits.city * warm.factor);
  }, 600_000);
});
