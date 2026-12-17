import { describe, expect, test } from 'vitest';
import { GRAPH_TYPES } from '../roads/graph';
import { Dir } from '../types';
import { SIGNAL_CYCLE } from '../../content/vehicles';
import { conflicts, moveCode } from './conflicts';
import { holdsConflict, signalPhase } from './intersections';
import { DUAL } from './core';
import { assertNoOverlap, assertSane } from './testSupport';
import { SCENARIOS, buildScenario, ringFill, type ScenarioName } from './testScenarios';
import type { Traffic } from './vehicles';

const STREET = GRAPH_TYPES.indexOf('street');
const ONEWAY = GRAPH_TYPES.indexOf('oneway');
const m = (hin: Dir, hout: Dir, lane = 0) => moveCode(hin, hout, lane);

describe('conflict table', () => {
  test('known entries on a street crossing', () => {
    // Opposite straights pass each other.
    expect(conflicts(STREET, m(Dir.N, Dir.N), m(Dir.S, Dir.S))).toBe(false);
    // A left turn crosses the oncoming straight.
    expect(conflicts(STREET, m(Dir.N, Dir.W), m(Dir.S, Dir.S))).toBe(true);
    // Crossing straights meet.
    expect(conflicts(STREET, m(Dir.N, Dir.N), m(Dir.E, Dir.E))).toBe(true);
    // Opposite right turns stay apart.
    expect(conflicts(STREET, m(Dir.N, Dir.E), m(Dir.S, Dir.W))).toBe(false);
    // Two moves ending in the same exit lane conflict (a right turn and the straight from the left).
    expect(conflicts(STREET, m(Dir.N, Dir.E), m(Dir.E, Dir.E))).toBe(true);
  });

  test('the table is symmetric', () => {
    for (const t of [STREET, ONEWAY]) {
      for (let a = 0; a < 32; a++) for (let b = 0; b < 32; b++) expect(conflicts(t, a, b)).toBe(conflicts(t, b, a));
    }
  });

  test('a lane change in a junction conflicts with both lanes of its approach', () => {
    const straight1 = m(Dir.E, Dir.E, 1), change = m(Dir.E, Dir.E, 0) | DUAL;
    expect(holdsConflict(ONEWAY, change, straight1)).toBe(true);
    expect(holdsConflict(ONEWAY, change, m(Dir.E, Dir.E, 0))).toBe(true);
    expect(holdsConflict(ONEWAY, m(Dir.E, Dir.E, 0), straight1)).toBe(false);
  });

  test('signal phases: N–S green, clearance, E–W green, clearance', () => {
    const seen = new Set<number>();
    let changes = 0;
    for (let t = 0; t < SIGNAL_CYCLE; t++) {
      seen.add(signalPhase(t, 0));
      if (t > 0 && signalPhase(t, 0) !== signalPhase(t - 1, 0)) changes++;
    }
    expect([...seen].sort()).toEqual([0, 1, 2]);
    expect(changes).toBe(3); // 0 → 2 → 1 → 2 (and back to 0 at the cycle end)
  });
});

/** Runs a scenario to the end with the invariants checked every tick. */
function runChecked(name: ScenarioName) {
  const sc = buildScenario(name);
  sc.h.check = (t) => { assertNoOverlap(t); assertSane(t); };
  let n = 0;
  while (n < sc.ticks && (n < 10 || sc.h.pending > 0 || sc.h.traffic.count > 0)) {
    for (const e of sc.events) if (e.tick === n) e.run(sc);
    sc.h.tick();
    n++;
  }
  return { sc, n };
}

// Whole scenarios: seconds each, more on a loaded machine.
describe('scenarios (no overlap, sane, every tick)', { timeout: 60_000 }, () => {
  // These must finish every trip with no vehicle stuck and no arm starved for 600 ticks.
  const STRICT: ScenarioName[] = ['signal-queue', 'four-way', 'stop-signs', 'roundabout', 'grid-rush', 'oneway-pair', 'ramp-bridge'];
  test.each(STRICT)('%s: every trip arrives, nobody waits 600 ticks', (name) => {
    const { sc } = runChecked(name);
    const s = sc.h.stats;
    expect(s.failed).toBe(0);
    expect(s.arrived).toBe(s.started);
    expect(sc.h.pending).toBe(0);
    expect(sc.h.traffic.count).toBe(0);
    expect(s.maxStill).toBeLessThan(600);
  });

  test('bulldoze: traffic carries on around a removed street', () => {
    const { sc } = runChecked('bulldoze');
    const s = sc.h.stats;
    expect(sc.h.traffic.count).toBe(0);
    expect(s.arrived + s.failed + s.removed).toBe(400); // every trip, also those that never started
    expect(s.arrived).toBeGreaterThan(s.started * 0.95);
  });

  test('every named scenario is covered', () => {
    expect([...SCENARIOS].sort()).toEqual(['bulldoze', 'four-way', 'grid-rush', 'oneway-pair', 'ramp-bridge', 'roundabout', 'signal-queue', 'stop-signs']);
  });
});

/** Vehicles standing on the ring tiles of the first roundabout plus arm vehicles holding one of them. */
function ringLoad(t: Traffic): number {
  const ring = new Set<number>();
  for (let k = 0; k < 8; k++) if (t.rc.ringSlots[k] >= 0) ring.add(t.rc.ringSlots[k]);
  const on = new Set<number>();
  for (const s of ring) for (let h = 0; h < t.jhN[s]; h++) on.add(t.jhV[s * 16 + h]);
  for (let i = 0; i < t.st.hwm; i++) if (t.st.alive[i] && ring.has(t.st.slot[i])) on.add(i);
  return on.size;
}

describe('roundabout filled from all four arms', { timeout: 120_000 }, () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('seed %i: the ring carries up to 7 at once and never locks', (seed) => {
    const sc = ringFill(seed);
    sc.h.check = (t) => { assertNoOverlap(t); assertSane(t); };
    let n = 0, peak = 0, atPeak = 0;
    while (n < sc.ticks && (n < 10 || sc.h.pending > 0 || sc.h.traffic.count > 0)) {
      sc.h.tick();
      const load = ringLoad(sc.h.traffic);
      expect(load).toBeLessThanOrEqual(7);
      if (load > peak) peak = load;
      if (load >= 6) atPeak++;
      n++;
    }
    const s = sc.h.stats;
    expect(s.failed).toBe(0);
    expect(s.arrived).toBe(240);
    expect(sc.h.traffic.count).toBe(0);
    expect(s.maxStill).toBeLessThan(600);
    expect(peak).toBe(7);
    expect(atPeak).toBeGreaterThan(200);
  });
});
