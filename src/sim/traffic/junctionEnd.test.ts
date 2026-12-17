// A trip may end on a junction tile (a building's access is any serving piece, junctions included).
// Found by the household trips (Task 17A): a vehicle reaching a T junction from its stem, where
// going straight on is impossible, never got the junction and was removed as stuck.
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { layRoad } from '../roads/testNetwork';
import { emptyWorld, k0 } from './testScenarios';
import type { TripSpec } from './types';
import { HOLDS } from './state';
import { codeHout } from './conflicts';
import { tileIdx } from '../types';

function tSim(): Sim {
  const w = emptyWorld();
  layRoad(w, 'street', 100, 100, 120, 100); // the bar
  layRoad(w, 'street', 110, 100, 110, 110); // the stem, meeting the bar at (110, 100)
  return new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
}

/**
 * A T junction at (110, 100) whose east arm is a one-way flowing west (towards the junction), so a
 * vehicle from the west cannot go straight on there (the reviewer's probe); a loop brings the stem
 * and the one-way together.
 */
function oneWaySim(): Sim {
  const w = emptyWorld();
  layRoad(w, 'street', 100, 100, 110, 100);
  layRoad(w, 'street', 110, 100, 110, 110);
  layRoad(w, 'oneway', 120, 100, 110, 100);
  layRoad(w, 'street', 120, 100, 120, 110);
  layRoad(w, 'street', 110, 110, 120, 110);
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

  test.each([
    ['from the west: straight on would run against the one-way', 100, 100],
    ['from the stem', 110, 110],
    ['along the one-way', 120, 100],
  ] as const)('a junction beside a one-way, %s', (_name, x, z) => {
    const s = oneWaySim();
    const j = s.roads.slot(k0(110, 100));
    expect(s.roads.canMove(j, 1, 1)).toBe(false); // east out of the junction is against the flow
    const r = drive(s, { from: k0(x, z), to: k0(110, 100), kind: 'car', model: 0, purpose: 'home', origin: 0, dest: 0 });
    expect(r.failed).toEqual([]);
    expect(r.arrived).toHaveLength(1);
  });

  test('along the bar of a T', () => {
    const r = drive(tSim(), { from: k0(100, 100), to: k0(110, 100), kind: 'car', model: 0, purpose: 'home', origin: 0, dest: 0 });
    expect(r.failed).toEqual([]);
    expect(r.arrived).toHaveLength(1);
  });

  test.each(['street', 'oneway'] as const)(
    'an edit makes straight on legal while the front holds the turn (re-laid as %s): no turn hold is kept for a straight move',
    (type) => {
      const s = oneWaySim();
      s.world.owned.fill(1);
      const tr = s.traffic, st = tr.st;
      const id = tr.spawn({ from: k0(100, 100), to: k0(110, 100), kind: 'car', model: 0, purpose: 'home', origin: 0, dest: 0 });
      const n = st.pathLen[id];
      const holdAt = (p: number): number => {
        for (let h = 0; h < HOLDS; h++) if (st.holdPos[id * HOLDS + h] === p) return st.holdMove[id * HOLDS + h];
        return -1;
      };
      let t = 0;
      for (; t < 400; t++) {
        s.step();
        if (st.pos[id] === n - 2 && st.s[id] + st.vlen[id] * 0.5 > st.end[id] && holdAt(n - 1) >= 0) break;
      }
      expect(t).toBeLessThan(400);
      expect(codeHout(holdAt(n - 1))).toBe(tr.outDir(id, n - 1)); // a turn: straight on is against the flow
      expect(tr.outDir(id, n - 1)).not.toBe(1);
      const r = s.apply({ t: 'road.build', type, from: tileIdx(110, 100), to: tileIdx(120, 100), mode: 'auto' });
      expect(r.ok).toBe(true);
      expect(s.roads.canMove(s.roads.slot(k0(110, 100)), 1, 1)).toBe(true);
      // Either the vehicle went (removed by the edit) or its hold still describes the move it makes.
      if (st.alive[id]) expect(codeHout(holdAt(n - 1))).toBe(tr.outDir(id, n - 1));
      else expect(tr.removedByEdit).toBe(1);
    },
  );
});
