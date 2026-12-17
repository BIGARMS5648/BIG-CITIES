// A loaded game runs on exactly like the game it was saved from, also when road edits follow the
// load: the graph's slots and capacity, and the congestion window's samples, must come back as they
// were (an edit that grows the graph's tables in one game but not in the other must not matter).
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { tileIdx } from '../types';
import type { World } from '../world';
import { blockGrid, emptyWorld } from './testScenarios';

function plainKeys(w: World): number[] {
  const out: number[] = [];
  for (const [k, p] of w.roads) {
    const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
    if (sides === 2 && p.ramp === 0 && p.q === 0) out.push(k);
  }
  return out.sort((a, b) => a - b);
}

function topUp(sim: Sim, rng: Rng, n: number, keys: number[]): void {
  for (let a = 0; a < 12 && sim.traffic.count < n; a++) {
    const from = keys[rng.int(keys.length)], to = keys[rng.int(keys.length)];
    if (from !== to) sim.apply({ t: 'debug.spawn', from, to, kind: rng.next() < 0.15 ? 'truck' : 'car' });
  }
}

const build = (sim: Sim, x: number, z0: number, z1: number) => {
  const r = sim.apply({ t: 'road.build', type: 'street', from: tileIdx(x, z0), to: tileIdx(x, z1), mode: 'auto' });
  if (!r.ok) throw new Error(`build at ${x}`);
};

// Whole games under 300 vehicles: seconds each, more on a loaded machine.
describe('save → load → the same road edits on both', { timeout: 120_000 }, () => {
  // Save points: before any edit, right after an edit that grew the graph, and in the middle of a
  // congestion window after it.
  test.each([[120, false], [317, true], [305, true]])('saved at tick %i (edit before: %s): equal hashes for 400 ticks', (saveAt, editBefore) => {
    const w = emptyWorld();
    blockGrid(w, 102, 102, 6, 6);
    const sim = new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    const keys = plainKeys(w), rng = new Rng(7);
    for (let k = 0; k < saveAt; k++) {
      if (editBefore && k === 200) build(sim, 150, 110, 112);
      topUp(sim, rng, 300, keys);
      sim.step();
    }
    const copy = Sim.load(structuredClone(sim.save()));
    expect(copy.roads.capacity).toBe(sim.roads.capacity);
    expect(copy.hash()).toBe(sim.hash());
    for (const s of [sim, copy]) build(s, 160, 110, 112);
    for (let k = 0; k < 400; k++) {
      if (k === 150) for (const s of [sim, copy]) { build(s, 101, 120, 130); expect(s.apply({ t: 'bulldoze', x0: 160, z0: 111, x1: 160, z1: 111 }).ok).toBe(true); }
      sim.step(); copy.step();
      expect(copy.hash(), `${k + 1} ticks after the load`).toBe(sim.hash());
    }
  });
});
