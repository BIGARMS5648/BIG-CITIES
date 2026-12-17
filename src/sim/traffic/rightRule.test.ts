// The right-hand rule at an uncontrolled crossing: of requests made on the same tick, one with a
// conflicting request on its right waits. Three cars ask together: A from the south (heading
// north), B from the east (heading west) and D from the west (heading east). B has nobody on its
// right; A has B on its right; D has A on its right. The resolution order must not depend on the
// order the requests come in (the rule must see every request while they are being sorted).
import { describe, expect, test } from 'vitest';
import { RoadGraph } from '../roads/graph';
import { lookAhead } from './motion';
import { sortedRequests } from './intersections';
import { Harness } from './testSupport';
import { crossing, emptyWorld, k0 } from './testScenarios';

describe('right-hand rule with three simultaneous arrivals', () => {
  test.each([0, 1, 2, 3])('rotated %i quarter turns: the same order from every input order, B before A', (r) => {
    const w = emptyWorld();
    const ends = crossing(w, 6); // arm ends: north, east, south, west
    const h = new Harness(w, new RoadGraph(w));
    const heads = [r, (r + 3) & 3, (r + 1) & 3]; // A, B (on A's right), D (A on its right)
    heads.forEach((hd) => h.add(ends[(hd + 2) & 3], ends[hd], 'car', 0));
    const t = h.traffic, st = t.st, j = t.graph.slot(k0(120, 120));
    // Drive up to the tick before they ask, then let each look ahead as the next tick would.
    let ids: number[] = [];
    for (let k = 0; k < 200 && ids.length < 3; k++) {
      h.tick();
      const probe: number[] = [];
      for (let i = 0; i < st.hwm; i++) {
        if (!st.alive[i]) continue;
        lookAhead(t, i);
        if (t.reqK[i] >= 0 && t.pathSlot(i, t.reqK[i]) === j) probe.push(i);
      }
      if (probe.length === 3) ids = probe;
    }
    expect(ids.length).toBe(3);
    for (const i of ids) st.arrive[i] = t.tick;
    const origin = (i: number) => st.trips[i]!.origin; // 1 A, 2 B, 3 D
    const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const results = perms.map((p) => sortedRequests(t, j, p.map((k) => ids[k])).map(origin).join(''));
    expect(new Set(results).size).toBe(1);
    const sorted = results[0];
    expect(sorted.indexOf('2')).toBeLessThan(sorted.indexOf('1'));
  });
});
