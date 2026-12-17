// Lane choice on two-lane one-ways (notes §3): a left turn ahead puts the vehicle in the left lane
// (lane 0), a right turn in the right lane (lane 1), straight on the lane with the shorter queue.
// A left turn from lane 0 into a two-way street ends in the street's lane (lanes.ts exitOff).
import { describe, expect, test } from 'vitest';
import { GRAPH_TYPES } from '../roads/graph';
import { buildScenario } from './testScenarios';

describe('lane choice before a junction on a two-lane one-way', { timeout: 60_000 }, () => {
  test('oneway-pair: left turns from the left lane, right turns from the right, straight on both', () => {
    const sc = buildScenario('oneway-pair', 1);
    const t = sc.h.traffic, g = t.graph, rc = t.rc, st = t.st;
    // [turn][lane]: vehicle-ticks on the plain one-way tile just before a junction, by the turn made there.
    const tally = [[0, 0], [0, 0], [0, 0], [0, 0]];
    for (let n = 0; n < sc.ticks && (n < 10 || sc.h.pending > 0 || t.count > 0); n++) {
      sc.h.tick();
      for (let i = 0; i < st.hwm; i++) {
        if (!st.alive[i] || rc.isJunction(st.slot[i]) || GRAPH_TYPES[rc.type[st.slot[i]]] !== 'oneway') continue;
        const k = st.pos[i] + 1;
        if (k + 1 >= st.pathLen[i] || st.s[i] < 0.5 * st.len[i]) continue;
        const ns = g.slot(st.paths[i][k]);
        if (ns < 0 || !rc.isJunction(ns)) continue;
        tally[(t.outDir(i, k) - st.hout[i]) & 3][st.lane[i]]++;
      }
    }
    const [straight, right, , left] = tally;
    expect(left[0] + left[1]).toBeGreaterThan(500);
    expect(left[0]).toBeGreaterThan(0.95 * (left[0] + left[1]));
    expect(right[1]).toBeGreaterThan(0.95 * (right[0] + right[1]));
    for (const lane of [0, 1]) expect(straight[lane]).toBeGreaterThan(0.25 * (straight[0] + straight[1]));
    expect(sc.h.stats.failed).toBe(0);
  });
});
