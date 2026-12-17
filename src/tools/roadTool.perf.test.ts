// Performance guard of the road tool (never loosen it; report the measured numbers).
// The limit is scaled by the machine's load factor (src/testing/perfGuard.ts, 1 when idle, at most 4),
// sampled before, between the parts of (outside the timed code) and after the measurement.
// Numbers: TOOLS_PERF=1 npx vitest run src/tools/roadTool.perf.test.ts.
import { describe, expect, test } from 'vitest';
import { PARCEL_COUNT } from '../sim/types';
import { testWorld } from '../sim/roads/testWorld';
import { LoadMeter, withinLimit } from '../testing/perfGuard';
import { down, drag, toolRig } from './testTools';

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

/** A drag step: one pointer move that changes the plan, then the frame's ghost redraw. */
const LIMIT_MS = 4;
const LENGTH = 120;

describe('road tool performance', () => {
  test(`a ${LENGTH}-tile street drag: plan + ghost commit per pointer move < ${LIMIT_MS} ms (median)`, () => {
    // A row over grass with a lake to bridge in the middle (all parcels owned, so the whole row is buildable).
    const row = '.'.repeat(50) + '~'.repeat(8) + '.'.repeat(LENGTH - 58);
    const m = testWorld(row, { x0: 10, z0: 100, owned: [...Array(PARCEL_COUNT).keys()] });
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));

    const step = (k: number) => {
      // The end alternates between the last two tiles so every move replans a full-length road.
      r.tools.pointer(drag(r.at(LENGTH - 1 - (k & 1), 0)));
      r.tools.update();
    };
    for (let k = 0; k < 10; k++) step(k); // warm-up
    expect(r.tools.hint.value).toMatchObject({ ok: true, textKey: 'hint.road' });
    expect(r.ghosts.counts().ok).toBeGreaterThan(LENGTH);

    const ms: number[] = [];
    const load = new LoadMeter();
    load.sample();
    for (let k = 0; k < 60; k++) {
      if (k % 20 === 19) load.sample();
      const t = performance.now();
      step(k);
      ms.push(performance.now() - t);
    }
    load.sample();
    const f = load.factor();
    const med = median(ms);
    if (process.env.TOOLS_PERF) console.log(`road drag ${LENGTH} tiles: median ${med.toFixed(3)} ms, max ${Math.max(...ms).toFixed(3)} ms, load factor ${f.toFixed(2)}`);
    expect(withinLimit(med, LIMIT_MS, f), `median ${med.toFixed(3)} ms > ${LIMIT_MS} ms × ${f.toFixed(2)}`).toBe(true);
  });
});
