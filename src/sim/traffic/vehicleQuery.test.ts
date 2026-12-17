// The `vehicle` query: one vehicle's VehicleInfo for the inspect tool, the follow camera and the route line.
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { FRAME_STRIDE, F_HEADING, F_ID, F_X } from '../protocol';
import { blockGrid, emptyWorld } from './testScenarios';

function gridSim(): { sim: Sim; keys: number[] } {
  const w = emptyWorld();
  blockGrid(w, 102, 102, 6, 6);
  const sim = new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
  const keys = [...w.roads.entries()].filter(([, p]) => p.ramp === 0 && p.q === 0 && (p.conn & (p.conn - 1)) !== 0 && p.conn !== 15).map(([k]) => k).sort((a, b) => a - b);
  return { sim, keys };
}

describe('query vehicle', () => {
  test('answers with the live vehicle’s info: where it is, which way it faces, where it goes', () => {
    const { sim, keys } = gridSim();
    expect(sim.apply({ t: 'debug.spawn', from: keys[0], to: keys[keys.length - 1], kind: 'car' }).ok).toBe(true);
    for (let k = 0; k < 40; k++) sim.step();
    const f = sim.frame();
    expect(f.count).toBe(1);
    const id = f.data[F_ID];
    const info = sim.query({ q: 'vehicle', id });
    expect(info).not.toBeNull();
    expect(info!.id).toBe(id);
    expect(info!.kind).toBe('car');
    expect(info!.x).toBeCloseTo(f.data[F_X], 5);
    expect(info!.heading).toBeCloseTo(f.data[F_HEADING], 5);
    expect(info!.path.length).toBeGreaterThan(2);
    expect(info!.purpose).toBe('debug');
    expect(f.data.length).toBe(FRAME_STRIDE);
  });

  test('is null for an id that is not (or no longer) a vehicle', () => {
    const { sim } = gridSim();
    expect(sim.query({ q: 'vehicle', id: 12345 })).toBeNull();
  });

  test('does not change the simulation (the hash is the same after asking)', () => {
    const { sim, keys } = gridSim();
    sim.apply({ t: 'debug.spawn', from: keys[0], to: keys[keys.length - 1], kind: 'car' });
    for (let k = 0; k < 20; k++) sim.step();
    const id = sim.frame().data[F_ID];
    const before = sim.hash();
    sim.query({ q: 'vehicle', id });
    expect(sim.hash()).toBe(before);
  });
});
