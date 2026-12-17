// The trip system's handle on a vehicle: `TripSpec.ref` comes back with the arrival, survives a save
// and is part of the traffic hash; the moving purposes are valid trip purposes.
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { TRIP_PURPOSES } from '../../content/vehicles';
import { blockGrid, emptyWorld, k0 } from './testScenarios';
import type { TripSpec } from './types';

function sim(): Sim {
  const w = emptyWorld();
  blockGrid(w, 100, 100, 2, 6);
  return new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
}

describe('TripSpec.ref', () => {
  test('arrivals carry the ref they were spawned with', () => {
    const s = sim();
    const id = s.traffic.spawn({ from: k0(100, 101), to: k0(112, 103), kind: 'car', model: 0, purpose: 'move-in', origin: 0, dest: 7, ref: 42 });
    expect(id).toBeGreaterThanOrEqual(0);
    const arrived: TripSpec[] = [];
    for (let i = 0; i < 2000 && !arrived.length; i++) { s.step(); arrived.push(...s.traffic.takeArrivals()); }
    expect(arrived).toHaveLength(1);
    expect(arrived[0]).toMatchObject({ ref: 42, purpose: 'move-in', dest: 7 });
  });

  test('a save keeps the ref of a vehicle on the road, and the hash covers it', () => {
    const s = sim();
    s.traffic.spawn({ from: k0(100, 101), to: k0(112, 103), kind: 'car', model: 0, purpose: 'work', origin: 1, dest: 2, ref: 9 });
    s.step();
    const copy = Sim.load(structuredClone(s.save()));
    expect(copy.traffic.st.trips[0]).toMatchObject({ ref: 9 });
    expect(copy.hash()).toBe(s.hash());
    const other = Sim.load(structuredClone(s.save()));
    other.traffic.st.trips[0]!.ref = 10;
    expect(other.hash()).not.toBe(s.hash());
  });

  test('a malformed ref in a save is corrupt', () => {
    const s = sim();
    s.traffic.spawn({ from: k0(100, 101), to: k0(112, 103), kind: 'car', model: 0, purpose: 'work', origin: 1, dest: 2, ref: 9 });
    const data = structuredClone(s.save());
    (data.state as { traffic: { trips: TripSpec[] } }).traffic.trips[0].ref = -1;
    expect(() => Sim.load(data)).toThrow(/corrupt/i);
  });

  test('moving in and out are trip purposes', () => {
    expect(TRIP_PURPOSES).toContain('move-in');
    expect(TRIP_PURPOSES).toContain('move-out');
  });
});
