import { describe, expect, test } from 'vitest';
import { ROADS } from '../../content/roads';
import { FRAME_STRIDE, F_ID, F_X, TICK_HZ } from '../protocol';
import { RoadGraph } from '../roads/graph';
import { layRoad } from '../roads/testNetwork';
import { Ctrl } from '../types';
import { Harness, assertNoOverlap, assertSane, frame } from './testSupport';
import { buildScenario, crossing, emptyWorld, k0, setCtrl } from './testScenarios';
import { SPAWN_ARRIVED, SPAWN_BUSY, SPAWN_NO_ROUTE, Traffic, type TripSpec } from './vehicles';
import { signalPhase } from './intersections';
import { rebuildIndex } from './rebuild';

const trip = (from: number, to: number, origin = 1): TripSpec =>
  ({ from, to, kind: 'car', model: 0, purpose: 'debug', origin, dest: 0 });

/** Runs a harness, checking the invariants after every tick. */
function checked(h: Harness): Harness {
  h.check = (t) => { assertNoOverlap(t); assertSane(t); };
  return h;
}

describe('a single vehicle', () => {
  test('covers a 20-tile street in about 20 / speed seconds', () => {
    const w = emptyWorld();
    layRoad(w, 'street', 100, 110, 120, 110);
    const h = checked(new Harness(w, new RoadGraph(w)));
    h.add(k0(100, 110), k0(120, 110));
    const ticks = h.runAll(2000);
    expect(h.stats.arrived).toBe(1);
    const ideal = (20 / ROADS.street.speed) * TICK_HZ;
    expect(ticks).toBeGreaterThanOrEqual(ideal);
    expect(ticks).toBeLessThan(ideal * 1.12); // starting and stopping cost a little
  });

  test('spawn results: no route, same tile, busy origin', () => {
    const w = emptyWorld();
    layRoad(w, 'street', 100, 110, 110, 110);
    layRoad(w, 'street', 100, 120, 110, 120);
    const t = new Traffic(w, new RoadGraph(w));
    expect(t.spawn(trip(k0(100, 110), k0(105, 120)))).toBe(SPAWN_NO_ROUTE);
    expect(t.spawn(trip(k0(100, 110), k0(103, 110)))).toBeGreaterThanOrEqual(0);
    expect(t.spawn(trip(k0(100, 110), k0(104, 110)))).toBe(SPAWN_BUSY);
    expect(t.spawn(trip(k0(105, 110), k0(105, 110), 9))).toBe(SPAWN_ARRIVED);
    t.step();
    expect(t.takeArrivals().map((a) => a.origin)).toEqual([9]);
  });

  test('frames carry the id, a position on the road and nothing else', () => {
    const w = emptyWorld();
    layRoad(w, 'street', 100, 110, 110, 110);
    const t = new Traffic(w, new RoadGraph(w));
    const id = t.spawn(trip(k0(100, 110), k0(110, 110)));
    for (let k = 0; k < 40; k++) t.step();
    const out = new Float32Array(3 * FRAME_STRIDE).fill(-7);
    expect(t.write(out, FRAME_STRIDE)).toBe(1);
    expect(out[FRAME_STRIDE + F_ID]).toBe(id);
    expect(out[FRAME_STRIDE + F_X]).toBeGreaterThan(100.5);
    expect(out[0]).toBe(-7);
    expect(out[2 * FRAME_STRIDE]).toBe(-7);
    const info = t.inspect(id)!;
    expect(info.purpose).toBe('debug');
    expect(info.path[info.path.length - 1]).toBe(k0(110, 110));
    expect(t.inspect(id + 1)).toBeNull();
  });
});

// Whole scenarios: seconds each, more on a loaded machine.
describe('queues and junctions', { timeout: 60_000 }, () => {
  test('cars queue behind a red signal and keep their gap for 2,000 ticks', () => {
    const w = emptyWorld();
    crossing(w, 12);
    setCtrl(w, 120, 120, Ctrl.Signal);
    const h = checked(new Harness(w, new RoadGraph(w)));
    for (let k = 0; k < 40; k++) h.add(k0(120, 132), k0(120, 108), 'car', k % 7); // northbound
    const t = h.traffic, jSlot = h.g.slot(k0(120, 120));
    let queuedAtRed = 0;
    for (let n = 0; n < 2000; n++) {
      h.tick();
      // Northbound (heading 0) goes on phase 0 only; count standing cars while it is red.
      if (signalPhase(t.tick, t.rc.sigOff[jSlot]) !== 0) {
        let standing = 0;
        for (let i = 0; i < t.st.hwm; i++) if (t.st.alive[i] && t.st.v[i] < 0.01 && t.st.slot[i] !== jSlot) standing++;
        queuedAtRed = Math.max(queuedAtRed, standing);
      }
    }
    expect(queuedAtRed).toBeGreaterThanOrEqual(5);
    h.runAll(4000);
    expect(h.stats.arrived).toBe(40);
  });

  test('an uncontrolled four-way crossing passes 200 cars from four arms', () => {
    const sc = buildScenario('four-way');
    const h = checked(sc.h);
    h.runAll(sc.ticks);
    expect(h.stats.arrived).toBe(200);
    expect(h.stats.failed).toBe(0);
  });

  test('no car stops inside a junction when its exit is full', () => {
    const w = emptyWorld();
    layRoad(w, 'street', 100, 120, 140, 120);
    layRoad(w, 'street', 120, 108, 120, 132);
    layRoad(w, 'street', 123, 112, 123, 128);
    setCtrl(w, 123, 120, Ctrl.Signal); // its queue backs up to the crossing at 120
    const h = checked(new Harness(w, new RoadGraph(w)));
    for (let k = 0; k < 60; k++) h.add(k0(100, 120), k0(140, 120), 'car', k % 7);
    for (let k = 0; k < 60; k++) h.add(k0(120, 108), k0(120, 132), 'car', k % 7);
    const t = h.traffic, j = h.g.slot(k0(120, 120)), exitTile = h.g.slot(k0(121, 120));
    let exitFull = 0, stoppedInside = 0;
    h.check = (tr) => {
      assertNoOverlap(tr); assertSane(tr);
      for (let i = 0; i < t.st.hwm; i++) {
        if (!t.st.alive[i] || t.st.v[i] > 0.001) continue;
        if (t.st.slot[i] === j) stoppedInside++;
        if (t.st.slot[i] === exitTile) exitFull++;
      }
    };
    h.runAll(8000);
    expect(exitFull).toBeGreaterThan(0); // the situation happened
    expect(stoppedInside).toBe(0);
    expect(h.stats.arrived).toBe(120);
  });
});

// Whole scenarios: seconds each, more on a loaded machine.
describe('save and hash', { timeout: 60_000 }, () => {
  test('the traffic state survives saveState → loadState and runs on identically', () => {
    const a = buildScenario('grid-rush');
    a.h.run(300);
    const g = new RoadGraph(a.h.w);
    const b = new Traffic(a.h.w, g);
    b.loadState(structuredClone(a.h.traffic.saveState()));
    expect(b.hash()).toBe(a.h.traffic.hash());
    for (let k = 0; k < 300; k++) { a.h.traffic.step(); b.step(); }
    expect(b.hash()).toBe(a.h.traffic.hash());
    expect(Array.from(frame(b))).toEqual(Array.from(frame(a.h.traffic)));
  });

  test('a malformed traffic state is refused', () => {
    const a = buildScenario('four-way');
    a.h.run(100);
    const s = a.h.traffic.saveState();
    const t = new Traffic(a.h.w, new RoadGraph(a.h.w));
    expect(() => t.loadState({ ...s, hwm: -1 })).toThrow();
    expect(() => t.loadState({ ...s, s: new Float64Array(1) })).toThrow();
    expect(() => t.loadState({ ...s, paths: s.paths.map(() => 12345) })).toThrow();
  });
});

// Whole scenarios: seconds each, more on a loaded machine.
describe('derived state', { timeout: 60_000 }, () => {
  /** Queues, entry owners, promised room and holder sets as plain data. */
  function derived(t: Traffic) {
    const jh: string[] = [];
    for (let s = 0; s < t.graph.slotCount; s++) {
      const l: string[] = [];
      for (let h = 0; h < t.jhN[s]; h++) l.push(`${t.jhV[s * 16 + h]}:${t.jhM[s * 16 + h]}`);
      jh.push(l.sort().join(','));
    }
    return { head: Array.from(t.qi.head), tail: Array.from(t.qi.tail), owner: Array.from(t.qi.owner), pend: Array.from(t.qi.pend, (x) => Math.round(x * 1e6)), jh };
  }

  test.each(['roundabout', 'oneway-pair', 'grid-rush'] as const)('%s: rebuilding from the vehicles gives what the ticks kept', (name) => {
    const sc = buildScenario(name);
    for (let n = 1; n <= 1500; n++) {
      sc.h.tick();
      if (n % 50 !== 0) continue;
      const kept = derived(sc.h.traffic);
      rebuildIndex(sc.h.traffic);
      expect(derived(sc.h.traffic)).toEqual(kept);
    }
  });
});

// Whole scenarios: seconds each, more on a loaded machine.
describe('allocation', { timeout: 60_000 }, () => {
  test('stepping allocates no arena growth once warm', () => {
    const sc = buildScenario('grid-rush');
    const t = sc.h.traffic;
    sc.h.run(400);
    const st = t.st as unknown as Record<string, unknown>;
    const arenas = (): unknown[] => [
      ...Object.values(st).filter((v) => ArrayBuffer.isView(v)),
      t.gapV, t.gapL, t.qi.head, t.qi.pend, t.jhV, t.cong.values,
    ];
    const before = arenas();
    // Run on without new spawns: the existing vehicles only.
    for (let k = 0; k < 200; k++) { t.step(); t.takeArrivals(); t.takeFailures(); }
    const after = arenas();
    expect(after.length).toBe(before.length);
    for (let k = 0; k < after.length; k++) expect(after[k]).toBe(before[k]);
  });
});
