// A yielding approach (stop sign) is let in only while no priority vehicle with a conflicting
// move has its front within YIELD_DISTANCE of the junction — also when that vehicle is more than
// one tile back (gapClear follows each approach back as far as YIELD_DISTANCE).
import { describe, expect, test } from 'vitest';
import { YIELD_DISTANCE } from '../../content/vehicles';
import { RoadGraph } from '../roads/graph';
import { Ctrl, Dir } from '../types';
import { moveCode } from './conflicts';
import { yieldGapClear } from './intersections';
import { Harness } from './testSupport';
import { crossing, emptyWorld, k0, setCtrl } from './testScenarios';

describe('stop signs: the gap a yielding vehicle needs', () => {
  test('a priority car coming from the east keeps a northbound yielder out from YIELD_DISTANCE on, two tiles back included', () => {
    const w = emptyWorld();
    const ends = crossing(w, 6); // north, east, south, west
    setCtrl(w, 120, 120, Ctrl.StopNS);
    const h = new Harness(w, new RoadGraph(w));
    h.add(ends[1], ends[3], 'car', 0); // east → west, priority
    const t = h.traffic, st = t.st, key = k0(120, 120), j = t.graph.slot(key);
    const yielder = moveCode(Dir.N, Dir.N, 0);
    let farInside = 0, outside = 0;
    for (let n = 0; n < 200; n++) {
      h.tick();
      if (!st.alive[0] || st.slot[0] === j) continue;
      // Front distance to the junction along the path, and how many tiles back the car is.
      let d = st.end[0] - st.s[0] - st.vlen[0] * 0.5, k = st.pos[0] + 1;
      while (k < st.pathLen[0] && st.paths[0][k] !== key) { d += 1; k++; }
      if (k >= st.pathLen[0]) continue;
      const tilesBack = k - st.pos[0];
      if (d < YIELD_DISTANCE - 0.02) {
        expect(yieldGapClear(t, j, yielder), `${tilesBack} tiles back, front ${d.toFixed(2)} away`).toBe(false);
        if (tilesBack > 1) farInside++;
      } else if (d > YIELD_DISTANCE + 0.02) {
        expect(yieldGapClear(t, j, yielder)).toBe(true);
        outside++;
      }
    }
    expect(farInside).toBeGreaterThan(0);
    expect(outside).toBeGreaterThan(0);
  });
});
