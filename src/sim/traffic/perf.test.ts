import { describe, expect, test } from 'vitest';
import { FRAME_STRIDE } from '../protocol';
import { RoadGraph } from '../roads/graph';
import { findPath } from '../roads/path';
import { gridNetwork } from '../roads/testNetwork';
import { Rng } from '../rng';
import { Traffic } from './vehicles';
import { LoadMeter } from '../../testing/perfGuard';

// The limit is scaled by the machine's load factor (src/testing/perfGuard.ts: 1 when idle, at most
// 4), sampled before, every 20 ticks during (outside the timed code) and after the measurement.
// Numbers: TRAFFIC_PERF=1 npx vitest run src/sim/traffic/perf.test.ts.

describe('vehicle performance', () => {
  test('6,000 vehicles on the 12,000-tile grid: step + write < 8 ms per tick (median of 5 runs of 80 ticks)', () => {
    const { w } = gridNetwork(8);
    expect(w.roads.size).toBeGreaterThanOrEqual(12_000);
    const g = new RoadGraph(w);
    const plain: number[] = [];
    for (const [k, p] of w.roads) {
      const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
      if (sides === 2 && p.ramp === 0) plain.push(k);
    }
    plain.sort((a, b) => a - b);
    // Routes are worked out up front (trips bring their path), so the timing is the vehicles alone.
    const rng = new Rng(5), trips: number[][] = [];
    while (trips.length < 7500) {
      const a = plain[rng.int(plain.length)], b = plain[rng.int(plain.length)];
      const dx = ((a & 0xffff) % 240) - ((b & 0xffff) % 240), dz = Math.floor((a & 0xffff) / 240) - Math.floor((b & 0xffff) / 240);
      if (a === b || Math.abs(dx) + Math.abs(dz) > 60) continue;
      const p = findPath(g, a, b, { vehicle: 'car' });
      if (p) trips.push(p as number[]);
    }
    const t = new Traffic(w, g);
    let next = 0;
    const topUp = () => {
      for (let tries = 0; t.count < 6000 && tries < 400; tries++) {
        const p = trips[next++ % trips.length];
        t.spawn({ from: p[0], to: p[p.length - 1], kind: 'car', model: next % 7, purpose: 'debug', origin: 0, dest: 0, path: p });
      }
    };
    const out = new Float32Array(7000 * FRAME_STRIDE);
    for (let k = 0; k < 200; k++) { topUp(); t.step(); t.write(out); t.takeArrivals(); t.takeFailures(); }
    expect(t.count).toBeGreaterThan(5900);
    const runs: number[] = [];
    const load = new LoadMeter();
    load.sample();
    for (let r = 0; r < 5; r++) {
      let ms = 0;
      for (let k = 0; k < 80; k++) {
        if (k % 20 === 19) load.sample();
        topUp();
        const t0 = performance.now();
        t.step();
        t.write(out);
        ms += performance.now() - t0;
        t.takeArrivals(); t.takeFailures();
      }
      runs.push(ms / 80);
    }
    load.sample();
    const factor = load.factor();
    runs.sort((a, b) => a - b);
    if (process.env.TRAFFIC_PERF) {
      process.stdout.write(`6,000 vehicles: step + write ${runs.map((x) => x.toFixed(2)).join(' ')} ms/tick (median ${runs[2].toFixed(2)}), load factor ${factor.toFixed(2)}, limit ${(8 * factor).toFixed(2)}\n`);
    }
    expect(t.count).toBeGreaterThan(5900);
    expect(runs[2]).toBeLessThan(8 * factor);
  }, 120_000);
});
