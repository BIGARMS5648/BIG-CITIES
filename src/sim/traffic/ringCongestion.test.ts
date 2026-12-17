// A lone car's traversal of a ring tile counts as free flow for the congestion measure: its free
// time comes from the ring lane it drives (ringLanes.ts), not the plain tile the graph prices.
import { describe, expect, test } from 'vitest';
import { RoadGraph } from '../roads/graph';
import { RC_RING } from './roadCache';
import { Harness } from './testSupport';
import { ROUNDABOUT_ARMS, emptyWorld, roundaboutWorld } from './testScenarios';

describe('congestion on ring tiles', () => {
  test('a lone car around the roundabout records free-flow ratios on the ring tiles', () => {
    const ratios: number[] = [], plain: number[] = [];
    for (let a = 0; a < 4; a++) for (const b of [1, 2, 3]) {
      const w = roundaboutWorld(emptyWorld());
      const h = new Harness(w, new RoadGraph(w));
      const t = h.traffic;
      const note = t.cong.note.bind(t.cong);
      t.cong.note = (slot, hout, r) => { ((t.rc.flags[slot] & RC_RING) !== 0 ? ratios : plain).push(r); note(slot, hout, r); };
      h.add(ROUNDABOUT_ARMS[a], ROUNDABOUT_ARMS[(a + b) % 4], 'car', 0);
      h.run(1500);
      expect(t.count).toBe(0);
    }
    const mean = (xs: number[]) => xs.reduce((p, x) => p + x, 0) / xs.length;
    expect(ratios.length).toBeGreaterThan(30);
    // About 1 on ring tiles as on the plain arms (1.04: the car accelerates and brakes at the ends);
    // below 1 would mean a free time longer than the drive, i.e. queues hidden from the routing.
    const at = `ring ${mean(ratios).toFixed(3)} plain ${mean(plain).toFixed(3)}`;
    expect(mean(ratios), at).toBeGreaterThan(0.9);
    expect(mean(ratios), at).toBeLessThan(1.25);
    expect(Math.max(...ratios)).toBeLessThan(2);
  });
});
