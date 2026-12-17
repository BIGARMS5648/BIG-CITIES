// Performance guard of the utilities inside the city (never loosen it; report the measured numbers).
// The growth-perf street grid with the Sim's own SimEnv (power and water from sim.utilities), grown to
// 6,000 buildings: with ample supply, with power for 3,000 units only (an outgrown plant: about half
// the city is cut, most of the time), and with no facility at all (every building loses its utilities
// and the city abandons them in a cascade). Each limit is scaled by the machine's load factor
// (src/testing/perfGuard.ts), sampled outside the timed code. Numbers:
// UTIL_PERF=1 npx vitest run src/sim/services/utilities.perf.test.ts
import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { MAP_H, MAP_W, PARCEL, PARCEL_COUNT, PARCELS_PER_SIDE, Zone, tileIdx } from '../types';
import { World } from '../world';
import { SimEnv } from '../simEnv';
import type { ZoneKind } from '../city/env';
import { LoadMeter } from '../../testing/perfGuard';

/** Times the city part of every growth step and the hourly shortage check. */
class TimedSim extends Sim {
  cityMs: number[] = [];
  hourMs: number[] = [];
  protected override stepCity(): void {
    const t = performance.now();
    super.stepCity();
    this.cityMs.push(performance.now() - t);
  }
  protected override stepUtilities(): void {
    const t = performance.now();
    super.stepUtilities();
    this.hourMs.push(performance.now() - t);
  }
}

const TARGET = 6_000;
const MIN_STEPS = 2_000;
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

type Supply = 'ample' | 'short' | 'none';

function run(supply: Supply) {
  const w = World.empty();
  w.owned.fill(1, 0, PARCEL_COUNT);
  const sim = new TimedSim({ seed: 1, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(3), speed: 1, money: 0 });
  sim.env = new (class extends SimEnv { override demand(k: ZoneKind) { return k === 'off' ? 0 : 1; } })(sim);
  const ok = (c: Parameters<Sim['apply']>[0]) => expect(sim.apply(c), JSON.stringify(c)).toMatchObject({ ok: true });
  // Streets every 6 tiles over the whole (flat) map: one network.
  for (let k = 0; k < MAP_W; k += 6) ok({ t: 'road.build', type: 'street', from: tileIdx(0, k), to: tileIdx(MAP_W - 1, k), mode: 'auto' });
  for (let k = 0; k < MAP_W; k += 6) ok({ t: 'road.build', type: 'street', from: tileIdx(k, 0), to: tileIdx(k, MAP_H - 1), mode: 'auto' });
  if (supply !== 'none') {
    ok({ t: 'place', def: 'power.wind', x: 1, z: 1, rot: 0 }); // 40 at factor 1
    ok({ t: 'place', def: 'water.tower', x: 2, z: 1, rot: 0 });
    sim.utilities.setFactor('power', supply === 'ample' ? 1e6 : 3_000 / 40); // ample for any city, or 3,000 units
    sim.utilities.setFactor('water', 1e6);
  }
  for (let p = 0; p < PARCEL_COUNT; p++) {
    const x0 = (p % PARCELS_PER_SIDE) * PARCEL, z0 = Math.floor(p / PARCELS_PER_SIDE) * PARCEL;
    ok({ t: 'zone.paint', zone: Zone.ResLow, x0, z0, x1: x0 + PARCEL - 1, z1: z0 + PARCEL - 1 });
  }
  sim.history.clear();
  sim.cityMs.length = 0;
  sim.hourMs.length = 0;
  const r0 = sim.utilities.recomputes, b0 = sim.utilities.rebuilds;
  const load = new LoadMeter();
  load.sample();
  let steps = 0;
  while (sim.world.buildings.size < TARGET || sim.cityMs.length < MIN_STEPS) {
    for (let i = 0; i < 20; i++) sim.step();
    if (++steps % 100 === 0) load.sample();
    if (steps > 20_000) throw new Error(`stuck at ${sim.world.buildings.size} buildings`);
  }
  load.sample();
  const factor = load.factor();
  const buildings = [...sim.world.buildings.values()];
  // One full recomputation on the grown world, for scale.
  const t = performance.now();
  sim.utilities.invalidate();
  sim.utilities.totals('power');
  sim.utilities.totals('water');
  const fullMs = performance.now() - t;
  return {
    report: {
      pieces: w.roads.size, buildings: buildings.length, abandoned: buildings.filter((b) => b.state === 'abandoned').length,
      cityStepsTimed: sim.cityMs.length, avgCityStepMs: +avg(sim.cityMs).toFixed(3), last500AvgMs: +avg(sim.cityMs.slice(-500)).toFixed(3),
      powerCut: sim.utilities.totals('power').cut,
      recomputes: sim.utilities.recomputes - r0, rebuilds: sim.utilities.rebuilds - b0,
      hourlyChecks: sim.hourMs.length, hourlyCheckAvgMs: +avg(sim.hourMs).toFixed(3), hourlyCheckMaxMs: +Math.max(...sim.hourMs).toFixed(2),
      fullRecomputeMs: +fullMs.toFixed(2), factor: +factor.toFixed(2),
    },
    avgMs: avg(sim.cityMs),
    factor,
  };
}

describe('utilities performance in a growing city', () => {
  test('6,000 buildings with ample supply: average city step ≤ 0.5 ms', () => {
    const { report, avgMs, factor } = run('ample');
    if (process.env.UTIL_PERF) process.stdout.write(`utilities growth (ample) ${JSON.stringify(report)}\n`);
    expect(report.buildings).toBeGreaterThanOrEqual(TARGET);
    expect(report.abandoned).toBe(0);
    expect(avgMs).toBeLessThanOrEqual(0.5 * factor);
  }, 300_000);

  test('6,000 buildings with power for 3,000 units (an outgrown plant): average city step ≤ 1 ms', () => {
    const { report, avgMs, factor } = run('short');
    if (process.env.UTIL_PERF) process.stdout.write(`utilities growth (short) ${JSON.stringify(report)}\n`);
    expect(report.buildings).toBeGreaterThanOrEqual(TARGET);
    expect(report.powerCut).toBeGreaterThan(0);
    expect(avgMs).toBeLessThanOrEqual(1 * factor);
  }, 300_000);

  test('6,000 buildings with no facility (abandonment cascade): average city step ≤ 1 ms', () => {
    const { report, avgMs, factor } = run('none');
    if (process.env.UTIL_PERF) process.stdout.write(`utilities growth (none) ${JSON.stringify(report)}\n`);
    expect(report.buildings).toBeGreaterThanOrEqual(TARGET);
    expect(report.abandoned).toBeGreaterThan(1_000);
    expect(avgMs).toBeLessThanOrEqual(1 * factor);
  }, 300_000);
});
