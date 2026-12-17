// Performance guards of the city (never loosen them; report the measured numbers).
// Each limit is scaled by the machine's load factor (src/testing/perfGuard.ts, 1 when idle, at most 4),
// sampled before, between the parts of (outside the timed code) and after its measurement. Numbers: CITY_PERF=1 npx vitest run src/sim/city/growth.perf.test.ts.
import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { TICKS_PER_DAY } from '../clock';
import { Dir, MAP_H, MAP_W, PARCEL, PARCEL_COUNT, PARCELS_PER_SIDE, Zone, tileIdx } from '../types';
import { World } from '../world';
import { DefaultCityEnv, type ZoneKind } from './env';
import { LoadMeter } from '../../testing/perfGuard';

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

/** Times the city part of every growth step. */
class TimedSim extends Sim {
  cityMs: number[] = [];
  protected override stepCity(): void {
    const t = performance.now();
    super.stepCity();
    this.cityMs.push(performance.now() - t);
  }
}

/** Gap in the vertical streets around the test corridor (street z = 120, x 6..30 has no junctions). */
const GAP_COLUMNS = [12, 18, 24], GAP_Z0 = 114, GAP_Z1 = 126;

describe('city performance', () => {
  test('12,000 buildings: growth step < 0.5 ms on average, parcel paint < 20 ms, 20-tile bulldoze cutting off 40 buildings < 5 ms', () => {
    const w = World.empty();
    w.owned.fill(1, 0, PARCEL_COUNT);
    // No outside connection: World.empty's entry tile is the corner, which gets a street below, and
    // households would pour in there. This guard is the growth of the city alone (placeholder demand);
    // the city step with households and their traffic is guarded in population.perf.test.ts.
    w.entry = { idx: tileIdx(1, 1), dir: Dir.S, length: 0 };
    const sim = new TimedSim({ seed: 1, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(3), speed: 1, money: 0 });
    sim.env = new (class extends DefaultCityEnv { override demand(k: ZoneKind) { return k === 'off' ? 0 : 1; } })();
    const ok = (c: Parameters<Sim['apply']>[0]) => expect(sim.apply(c), JSON.stringify(c)).toMatchObject({ ok: true });

    // Streets every 6 tiles over the whole (flat) map.
    for (let k = 0; k < MAP_W; k += 6) {
      ok({ t: 'road.build', type: 'street', from: tileIdx(0, k), to: tileIdx(MAP_W - 1, k), mode: 'auto' });
    }
    for (let k = 0; k < MAP_W; k += 6) {
      if (GAP_COLUMNS.includes(k)) {
        ok({ t: 'road.build', type: 'street', from: tileIdx(k, 0), to: tileIdx(k, GAP_Z0), mode: 'auto' });
        ok({ t: 'road.build', type: 'street', from: tileIdx(k, GAP_Z1), to: tileIdx(k, MAP_H - 1), mode: 'auto' });
      } else {
        ok({ t: 'road.build', type: 'street', from: tileIdx(k, 0), to: tileIdx(k, MAP_H - 1), mode: 'auto' });
      }
    }

    // The corridor: one row on each side of street z = 120 between x 8 and 27, alternating zones so every
    // lot is 1×1. Zoned and grown first, so all 40 stand when the rest of the city reaches 12,000.
    for (let x = 8; x <= 27; x++) {
      const zone = x % 2 ? Zone.ResLow : Zone.ComLow;
      ok({ t: 'zone.paint', zone, x0: x, z0: 119, x1: x, z1: 119 });
      ok({ t: 'zone.paint', zone, x0: x, z0: 121, x1: x, z1: 121 });
    }
    for (let i = 0; i < 20 * 20; i++) sim.step();

    // Zone every parcel (the timed full-parcel paints; built corridor tiles are left alone), with commerce and industry strips.
    const paintMs: number[] = [];
    const paintLoad = new LoadMeter();
    paintLoad.sample();
    for (let p = 0; p < PARCEL_COUNT; p++) {
      const x0 = (p % PARCELS_PER_SIDE) * PARCEL, z0 = Math.floor(p / PARCELS_PER_SIDE) * PARCEL;
      if (p % 5 === 4) paintLoad.sample();
      const t = performance.now();
      const r = sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0, z0, x1: x0 + PARCEL - 1, z1: z0 + PARCEL - 1 });
      paintMs.push(performance.now() - t);
      expect(r.count).toBeGreaterThan(1400);
      ok({ t: 'zone.paint', zone: Zone.ComLow, x0, z0, x1: x0 + 11, z1: z0 + PARCEL - 1 });
      ok({ t: 'zone.paint', zone: Zone.Industry, x0: x0 + 36, z0, x1: x0 + PARCEL - 1, z1: z0 + PARCEL - 1 });
    }
    paintLoad.sample();
    const paintF = paintLoad.factor();
    ok({ t: 'zone.paint', zone: Zone.None, x0: 7, z0: 115, x1: 29, z1: 118 }); // nothing else around the corridor
    ok({ t: 'zone.paint', zone: Zone.None, x0: 7, z0: 122, x1: 29, z1: 125 });
    ok({ t: 'zone.paint', zone: Zone.None, x0: 7, z0: 119, x1: 7, z1: 121 });
    ok({ t: 'zone.paint', zone: Zone.None, x0: 28, z0: 119, x1: 29, z1: 121 });
    sim.history.clear();
    sim.cityMs.length = 0;

    // Grow to 12,000 buildings, then a game day more (constructions finish, daily checks).
    let guard = 0;
    const growLoad = new LoadMeter();
    growLoad.sample();
    while (sim.world.buildings.size < 12_000) {
      if (guard % 100 === 99) growLoad.sample();
      for (let i = 0; i < 20; i++) sim.step();
      if (++guard > 5000) throw new Error(`stuck at ${sim.world.buildings.size} buildings`);
    }
    const growingMs = sim.cityMs.reduce((a, b) => a + b, 0) / sim.cityMs.length;
    growLoad.sample();
    const growF = growLoad.factor();
    sim.cityMs.length = 0;
    const steadyLoad = new LoadMeter();
    steadyLoad.sample();
    for (let i = 0; i < TICKS_PER_DAY; i++) {
      if (i % 1000 === 999) steadyLoad.sample();
      sim.step();
    }
    const steadyMs = sim.cityMs.reduce((a, b) => a + b, 0) / sim.cityMs.length;
    steadyLoad.sample();
    const steadyF = steadyLoad.factor();
    const total = sim.world.buildings.size;

    // The corridor street: 20 tiles, 40 buildings in front of it.
    const corridor = [...sim.world.buildings.values()].filter((b) => (b.z === 119 || b.z === 121) && b.x >= 8 && b.x <= 27);
    expect(corridor).toHaveLength(40);
    const bulldozeMs: number[] = [];
    const bulldozeLoad = new LoadMeter();
    for (let i = 0; i < 5; i++) {
      sim.takeEvents();
      bulldozeLoad.sample();
      const t = performance.now();
      ok({ t: 'bulldoze', x0: 8, z0: 120, x1: 27, z1: 120 });
      bulldozeMs.push(performance.now() - t);
      expect(sim.takeEvents().filter((e) => e.t === 'building.abandoned')).toHaveLength(40);
      ok({ t: 'undo' });
    }

    bulldozeLoad.sample();
    const bulldozeF = bulldozeLoad.factor();
    const limits = { growing: 0.5, steady: 0.5, paint: 20, bulldoze: 5 };
    const report = {
      buildings: total, growthStepsWhileGrowing: guard, growthMsWhileGrowing: +growingMs.toFixed(3), growthMsSteadyDay: +steadyMs.toFixed(3),
      parcelPaintMsMedian: +median(paintMs).toFixed(2), parcelPaintMsMax: +Math.max(...paintMs).toFixed(2),
      bulldozeMsMedian: +median(bulldozeMs).toFixed(2), bulldozeMsAll: bulldozeMs.map((v) => +v.toFixed(2)),
      factors: { growing: +growF.toFixed(2), steady: +steadyF.toFixed(2), paint: +paintF.toFixed(2), bulldoze: +bulldozeF.toFixed(2) },
      // What a fixed limit (factor 1) would have said.
      unscaledOk: {
        growing: growingMs <= limits.growing, steady: steadyMs <= limits.steady,
        paint: median(paintMs) <= limits.paint, bulldoze: median(bulldozeMs) <= limits.bulldoze,
      },
    };
    // Test output stays quiet; CITY_PERF=1 npx vitest run src/sim/city/growth.perf.test.ts prints the numbers.
    if (process.env.CITY_PERF) process.stdout.write(`city performance ${JSON.stringify(report)}\n`);
    expect(total).toBeGreaterThanOrEqual(12_000);
    expect(sim.population.households).toBe(0);
    expect(growingMs).toBeLessThanOrEqual(limits.growing * growF);
    expect(steadyMs).toBeLessThanOrEqual(limits.steady * steadyF);
    expect(median(paintMs)).toBeLessThanOrEqual(limits.paint * paintF);
    expect(median(bulldozeMs)).toBeLessThanOrEqual(limits.bulldoze * bulldozeF);
  }, 120_000);
});
