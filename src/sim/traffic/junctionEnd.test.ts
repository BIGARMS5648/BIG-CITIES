// A trip may end on a junction tile (a building's access is any serving piece, junctions included).
// Found by the household trips (Task 17A): a vehicle reaching a T junction from its stem, where
// going straight on is impossible, never got the junction and was removed as stuck.
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { layRoad } from '../roads/testNetwork';
import { emptyWorld, k0 } from './testScenarios';
import type { TripSpec } from './types';

function tSim(): Sim {
  const w = emptyWorld();
  layRoad(w, 'street', 100, 100, 120, 100); // the bar
  layRoad(w, 'street', 110, 100, 110, 110); // the stem, meeting the bar at (110, 100)
  return new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
}

function drive(s: Sim, trip: TripSpec): { arrived: TripSpec[]; failed: TripSpec[] } {
  expect(s.traffic.spawn(trip)).toBeGreaterThanOrEqual(0);
  const arrived: TripSpec[] = [], failed: TripSpec[] = [];
  for (let i = 0; i < 2000 && !arrived.length && !failed.length; i++) {
    s.step();
    arrived.push(...s.traffic.takeArrivals());
    failed.push(...s.traffic.takeFailures());
  }
  return { arrived, failed };
}

describe('trips ending on a junction tile', () => {
  test('from the stem of a T (no way straight on)', () => {
    const r = drive(tSim(), { from: k0(110, 110), to: k0(110, 100), kind: 'car', model: 0, purpose: 'home', origin: 0, dest: 0 });
    expect(r.failed).toEqual([]);
    expect(r.arrived).toHaveLength(1);
  });

  test('along the bar of a T', () => {
    const r = drive(tSim(), { from: k0(100, 100), to: k0(110, 100), kind: 'car', model: 0, purpose: 'home', origin: 0, dest: 0 });
    expect(r.failed).toEqual([]);
    expect(r.arrived).toHaveLength(1);
  });
});
