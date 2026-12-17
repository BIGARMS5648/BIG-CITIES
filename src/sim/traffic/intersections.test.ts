import { describe, expect, test } from 'vitest';
import { GRAPH_TYPES } from '../roads/graph';
import { Dir } from '../types';
import { SIGNAL_CYCLE, VEHICLES } from '../../content/vehicles';
import { conflictTable, conflicts, moveCode, segSegDist2 } from './conflicts';
import { lanePoint, shifts } from './lanes';
import { ALL_OFFSETS, OFFSETS, RC_RING } from './roadCache';
import { ringPointInto } from './ringLanes';
import { holdsConflict, signalPhase } from './intersections';
import { DUAL } from './core';
import { assertNoOverlap, assertSane } from './testSupport';
import { SCENARIOS, buildScenario, k0, ringFill, type ScenarioName } from './testScenarios';
import type { Traffic } from './vehicles';

const STREET = GRAPH_TYPES.indexOf('street');
const ONEWAY = GRAPH_TYPES.indexOf('oneway');
const m = (hin: Dir, hout: Dir, lane = 0) => moveCode(hin, hout, lane);

describe('conflict table', () => {
  test('known entries on a street crossing', () => {
    // Opposite straights pass each other.
    expect(conflicts(STREET, m(Dir.N, Dir.N), m(Dir.S, Dir.S))).toBe(false);
    // A left turn crosses the oncoming straight.
    expect(conflicts(STREET, m(Dir.N, Dir.W), m(Dir.S, Dir.S))).toBe(true);
    // Crossing straights meet.
    expect(conflicts(STREET, m(Dir.N, Dir.N), m(Dir.E, Dir.E))).toBe(true);
    // Opposite right turns stay apart.
    expect(conflicts(STREET, m(Dir.N, Dir.E), m(Dir.S, Dir.W))).toBe(false);
    // Two moves ending in the same exit lane conflict (a right turn and the straight from the left).
    expect(conflicts(STREET, m(Dir.N, Dir.E), m(Dir.E, Dir.E))).toBe(true);
  });

  test('the table is symmetric', () => {
    for (const t of [STREET, ONEWAY]) {
      for (let a = 0; a < 32; a++) for (let b = 0; b < 32; b++) expect(conflicts(t, a, b)).toBe(conflicts(t, b, a));
    }
  });

  test('a lane change in a junction conflicts with both lanes of its approach', () => {
    const straight1 = m(Dir.E, Dir.E, 1), change = m(Dir.E, Dir.E, 0) | DUAL;
    expect(holdsConflict(ONEWAY, change, straight1)).toBe(true);
    expect(holdsConflict(ONEWAY, change, m(Dir.E, Dir.E, 0))).toBe(true);
    expect(holdsConflict(ONEWAY, m(Dir.E, Dir.E, 0), straight1)).toBe(false);
  });

  test('ring tiles: two moves conflict exactly when vehicle bodies on their curves can touch', () => {
    const t = buildScenario('roundabout', 1).h.traffic, rc = t.rc, g = t.graph;
    let tiles = 0, pairs = 0, conflicting = 0;
    const body = Math.max(...VEHICLES.map((v) => v.length)) / 2, width = Math.max(...VEHICLES.map((v) => v.width));
    for (let s = 0; s < g.slotCount; s++) {
      if (g.keys[s] < 0 || !(rc.flags[s] & RC_RING) || !rc.isJunction(s)) continue;
      tiles++;
      const entry = (rc.ringOut[s] + 2) & 3;
      const moves: { code: number; seg: number[][] }[] = [];
      for (let hin = 0; hin < 4; hin++) {
        const behind = g.link[s * 4 + ((hin + 2) & 3)];
        if (behind < 0 || g.next[behind * 4 + hin] !== s) continue;
        for (let hout = 0; hout < 4; hout++) {
          if (!g.canMove(s, hin as Dir, hout as Dir)) continue;
          const r = rc.laneRange(s, hin);
          for (let lane = r >> 1; lane <= (r & 1); lane++) {
            const off = rc.offset(s, lane), seg: number[][] = [];
            for (let k = 0; k <= 24; k++) {
              const p = [0, 0, 0, 0];
              ringPointInto(p, 0, rc.centre[s], g.keys[s] & 0xffff, 0, hin as Dir, hout as Dir, off, k / 24, hin === entry ? Math.abs(off) : NaN);
              const bx = body * Math.sin(p[3]), bz = -body * Math.cos(p[3]);
              seg.push([p[0] - bx, p[2] - bz, p[0] + bx, p[2] + bz]);
            }
            moves.push({ code: m(hin as Dir, hout as Dir, lane), seg });
          }
        }
      }
      for (let a = 0; a < moves.length; a++) for (let b = a + 1; b < moves.length; b++) {
        const A = moves[a], B = moves[b];
        if (A.code >> 3 === B.code >> 3 && (A.code & 1) === (B.code & 1)) continue; // one queue
        let d = Infinity;
        for (const p of A.seg) for (const q of B.seg) d = Math.min(d, Math.sqrt(segSegDist2(p[0], p[1], p[2], p[3], q[0], q[1], q[2], q[3])));
        const geo = d < width;
        pairs++;
        if (geo) conflicting++;
        expect(conflicts(rc.ctab[s], A.code, B.code), `slot ${s} moves ${A.code} and ${B.code}: bodies ${d.toFixed(3)} apart`).toBe(geo);
      }
    }
    expect(tiles).toBe(4);
    expect(conflicting).toBeGreaterThan(0);
    expect(conflicting).toBeLessThan(pairs);
  });

  test('tables for moves that end in another lane: those moves by vehicle bodies, the others as on the plain table', () => {
    // Every road type with one exit at a time ending at each other lane offset.
    const width = Math.max(...VEHICLES.map((v) => v.width)), body = Math.max(...VEHICLES.map((v) => v.length)) / 2;
    const piece = (t: number) => ({ idx: 0, q: 0, type: GRAPH_TYPES[t], conn: 15, exits: 15, ramp: 0, rampDir: Dir.N, ctrl: 0 });
    let checked = 0, bodyPairs = 0;
    for (let t = 0; t < GRAPH_TYPES.length; t++) {
      const offs = [OFFSETS[t * 2], OFFSETS[t * 2 + 1]];
      for (const o of ALL_OFFSETS) for (let d = 0; d < 4; d++) {
        const ex = [NaN, NaN, NaN, NaN];
        ex[d] = o;
        const c = conflictTable(t, ex, -1, offs);
        const segs = (code: number) => Array.from({ length: 25 }, (_, k) => {
          const q = lanePoint(piece(t) as never, (code >> 3) as Dir, ((code >> 1) & 3) as Dir, code & 1, k / 24, ex[(code >> 1) & 3]);
          const bx = body * Math.sin(q[3]), bz = -body * Math.cos(q[3]);
          return [q[0] - bx, q[2] - bz, q[0] + bx, q[2] + bz];
        });
        const own = (code: number) => shifts((code >> 3) as Dir, ((code >> 1) & 3) as Dir, offs[code & 1], ex[(code >> 1) & 3]);
        for (let a = 0; a < 32; a++) for (let b = a + 1; b < 32; b++) {
          if (a >> 3 === b >> 3 && (a & 1) === (b & 1)) continue; // one queue
          if ((((a >> 1) & 3) - (a >> 3) & 3) === 2 || (((b >> 1) & 3) - (b >> 3) & 3) === 2) continue; // U-turns
          checked++;
          if (!own(a) && !own(b)) { expect(conflicts(c, a, b)).toBe(conflicts(t, a, b)); continue; }
          bodyPairs++;
          const A = segs(a), B = segs(b);
          let dmin = Infinity;
          for (const p of A) for (const q of B) dmin = Math.min(dmin, Math.sqrt(segSegDist2(p[0], p[1], p[2], p[3], q[0], q[1], q[2], q[3])));
          expect(conflicts(c, a, b), `${GRAPH_TYPES[t]} exit ${d} at ${o}: moves ${a}, ${b} bodies ${dmin.toFixed(3)} apart`).toBe(dmin < width);
        }
      }
    }
    expect(bodyPairs).toBeGreaterThan(100);
    expect(checked).toBeGreaterThan(bodyPairs);
  });

  test('a one-way junction next to a two-way street: moves ending in the street\'s one lane conflict, others keep the lane table', () => {
    const sc = buildScenario('oneway-pair', 1), rc = sc.h.traffic.rc, g = sc.h.traffic.graph;
    const s = g.slot(k0(115, 120)); // northbound one-way × street
    expect(rc.ctab[s]).not.toBe(ONEWAY);
    // Left turn (to the west) from either lane ends in the street's lane.
    expect(conflicts(rc.ctab[s], m(Dir.N, Dir.W, 0), m(Dir.N, Dir.W, 1))).toBe(true);
    // Straight on along the one-way: the two lanes stay apart.
    expect(conflicts(rc.ctab[s], m(Dir.N, Dir.N, 0), m(Dir.N, Dir.N, 1))).toBe(false);
    expect(rc.exitOffset(s, Dir.W)).toBeCloseTo(0.155, 6);
    expect(Number.isNaN(rc.exitOffset(s, Dir.N))).toBe(true);
  });

  test('signal phases: N–S green, clearance, E–W green, clearance', () => {
    const seen = new Set<number>();
    let changes = 0;
    for (let t = 0; t < SIGNAL_CYCLE; t++) {
      seen.add(signalPhase(t, 0));
      if (t > 0 && signalPhase(t, 0) !== signalPhase(t - 1, 0)) changes++;
    }
    expect([...seen].sort()).toEqual([0, 1, 2]);
    expect(changes).toBe(3); // 0 → 2 → 1 → 2 (and back to 0 at the cycle end)
  });
});

/** Mean of trip ticks over free-flow ticks per scenario run so far (seed 1). */
const freeRatio = new Map<ScenarioName, number>();

/** Runs a scenario to the end with the invariants checked every tick. */
function runChecked(name: ScenarioName) {
  const sc = buildScenario(name);
  sc.h.check = (t) => { assertNoOverlap(t); assertSane(t); };
  let n = 0;
  while (n < sc.ticks && (n < 10 || sc.h.pending > 0 || sc.h.traffic.count > 0)) {
    for (const e of sc.events) if (e.tick === n) e.run(sc);
    sc.h.tick();
    n++;
  }
  const st = sc.h.stats;
  freeRatio.set(name, st.times.reduce((a, t, k) => a + t / Math.max(1, st.free[k]), 0) / Math.max(1, st.times.length));
  return { sc, n };
}

// Whole scenarios: seconds each, more on a loaded machine.
describe('scenarios (no overlap, sane, every tick)', { timeout: 60_000 }, () => {
  // These must finish every trip with no vehicle stuck and no arm starved for 600 ticks.
  const STRICT: ScenarioName[] = ['signal-queue', 'four-way', 'stop-signs', 'roundabout', 'grid-rush', 'oneway-pair', 'ramp-bridge'];
  test.each(STRICT)('%s: every trip arrives, nobody waits 600 ticks', (name) => {
    const { sc } = runChecked(name);
    const s = sc.h.stats;
    expect(s.failed).toBe(0);
    expect(s.arrived).toBe(s.started);
    expect(sc.h.pending).toBe(0);
    expect(sc.h.traffic.count).toBe(0);
    expect(s.maxStill).toBeLessThan(600);
  });

  test('bulldoze: traffic carries on around a removed street', () => {
    const { sc } = runChecked('bulldoze');
    const s = sc.h.stats;
    expect(sc.h.traffic.count).toBe(0);
    expect(s.arrived + s.failed + s.removed).toBe(400); // every trip, also those that never started
    expect(s.arrived).toBeGreaterThan(s.started * 0.95);
  });

  test('the roundabout is no slower against free flow than the uncontrolled four-way (seed 1)', () => {
    for (const name of ['roundabout', 'four-way'] as const) if (!freeRatio.has(name)) runChecked(name);
    expect(freeRatio.get('roundabout')!).toBeLessThanOrEqual(freeRatio.get('four-way')!);
  });

  test('every named scenario is covered', () => {
    expect([...SCENARIOS].sort()).toEqual(['bulldoze', 'four-way', 'grid-rush', 'oneway-pair', 'ramp-bridge', 'roundabout', 'signal-queue', 'stop-signs']);
  });
});

/** Vehicles standing on the ring tiles of the first roundabout plus arm vehicles holding one of them. */
function ringLoad(t: Traffic): number {
  const ring = new Set<number>();
  for (let k = 0; k < 8; k++) if (t.rc.ringSlots[k] >= 0) ring.add(t.rc.ringSlots[k]);
  const on = new Set<number>();
  for (const s of ring) for (let h = 0; h < t.jhN[s]; h++) on.add(t.jhV[s * 16 + h]);
  for (let i = 0; i < t.st.hwm; i++) if (t.st.alive[i] && ring.has(t.st.slot[i])) on.add(i);
  return on.size;
}

describe('roundabout filled from all four arms', { timeout: 120_000 }, () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('seed %i: the ring carries up to 7 at once and never locks', (seed) => {
    const sc = ringFill(seed);
    sc.h.check = (t) => { assertNoOverlap(t); assertSane(t); };
    let n = 0, peak = 0, atPeak = 0;
    while (n < sc.ticks && (n < 10 || sc.h.pending > 0 || sc.h.traffic.count > 0)) {
      sc.h.tick();
      const load = ringLoad(sc.h.traffic);
      expect(load).toBeLessThanOrEqual(7);
      if (load > peak) peak = load;
      if (load >= 6) atPeak++;
      n++;
    }
    const s = sc.h.stats;
    expect(s.failed).toBe(0);
    expect(s.arrived).toBe(240);
    expect(sc.h.traffic.count).toBe(0);
    expect(s.maxStill).toBeLessThan(600);
    expect(peak).toBe(7);
    expect(atPeak).toBeGreaterThan(200);
  });
});
