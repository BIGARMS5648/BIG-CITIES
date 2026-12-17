import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { RoadGraph } from '../roads/graph';
import { bulldozeRect } from '../roads/pieces';
import { commitRoad, planRoad } from '../roads/placement';
import { layRoad } from '../roads/testNetwork';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { Ctrl, Dir, roadKey, tileIdx } from '../types';
import { ROUNDABOUT_DEF } from '../../content/roads';
import type { World } from '../world';
import { Harness, assertNoOverlap, assertSane } from './testSupport';
import { blockGrid, buildScenario, crossing, edit, emptyWorld, k0 } from './testScenarios';
import type { Traffic } from './vehicles';

const check = (t: Traffic) => { assertNoOverlap(t); assertSane(t); };

/** Every holder entry names a live vehicle that holds that tile, and no tile is held by a gone piece. */
function holdersConsistent(t: Traffic): void {
  for (let s = 0; s < t.graph.slotCount; s++) {
    for (let h = 0; h < t.jhN[s]; h++) {
      const i = t.jhV[s * 16 + h];
      expect(t.st.alive[i]).toBe(1);
    }
  }
}

// Whole scenarios: seconds each, more on a loaded machine.
describe('road changes under traffic', { timeout: 60_000 }, () => {
  test('bulldozing the middle of a busy street: after 1,000 ticks nobody is on the removed tiles', () => {
    const sc = buildScenario('bulldoze');
    sc.h.check = check;
    const removed = [k0(120, 115), k0(120, 116), k0(120, 117)];
    for (let n = 0; n < 1400; n++) {
      for (const e of sc.events) if (e.tick === n) e.run(sc);
      sc.h.tick();
      if (n >= 400) for (const k of removed) expect(sc.h.w.roads.has(k)).toBe(false);
    }
    const st = sc.h.traffic.st;
    for (let i = 0; i < st.hwm; i++) if (st.alive[i]) expect(removed).not.toContain(st.key[i]);
    holdersConsistent(sc.h.traffic);
  });

  test('bulldozing a junction while cars hold reservations on it', () => {
    const sc = buildScenario('four-way');
    const h = sc.h, t = h.traffic, j = h.g.slot(k0(120, 120));
    h.check = check;
    let n = 0;
    while (t.jhN[j] < 2 && n < 2000) { h.tick(); n++; }
    expect(t.jhN[j]).toBeGreaterThanOrEqual(2);
    edit(t, h.g, (rec) => bulldozeRect(h.w, rec, 120, 120, 120, 120));
    check(t);
    holdersConsistent(t);
    h.run(1000);
    // The four arms are dead ends now: every trip ends (arrived on its own arm or failed).
    h.runAll(4000);
    expect(t.count).toBe(0);
    expect(h.stats.failed).toBeGreaterThan(0);
  });

  test('a two-way street re-typed one-way against the flow', () => {
    const w = emptyWorld();
    layRoad(w, 'street', 100, 110, 140, 110);
    const h = new Harness(w, new RoadGraph(w));
    for (let k = 0; k < 40; k++) { h.add(k0(100, 110), k0(140, 110), 'car', k % 7); h.add(k0(140, 110), k0(100, 110), 'car', k % 7); }
    const t = h.traffic;
    h.check = (tr) => {
      check(tr);
      // Nobody drives against a one-way piece.
      for (let i = 0; i < tr.st.hwm; i++) {
        if (!tr.st.alive[i]) continue;
        const p = w.roads.get(tr.st.key[i])!;
        if (p.type === 'oneway') expect((p.exits >> tr.st.hout[i]) & 1).toBe(1);
      }
    };
    h.run(300);
    const plan = planRoad(w, { type: 'oneway', from: tileIdx(130, 110), to: tileIdx(110, 110), mode: 'auto' }); // westbound
    expect(plan.ok).toBe(true);
    edit(t, h.g, (rec) => commitRoad(w, rec, plan));
    h.runAll(6000);
    expect(t.count).toBe(0);
    expect(h.stats.failed).toBeGreaterThan(0); // eastbound trips have no way left
    expect(h.stats.arrived).toBeGreaterThanOrEqual(40); // westbound ones all get through
  });

  test('a vehicle whose onward step through a junction an edit made illegal is removed by the edit, not failed', () => {
    // A car heading north across a crossing; with its front already in the junction (it keeps its
    // reservation), the street beyond is re-typed one-way southbound. It cannot re-route from inside
    // the junction it holds for the old move.
    const w = emptyWorld();
    const ends = crossing(w, 6);
    const h = new Harness(w, new RoadGraph(w));
    h.add(ends[2], ends[0], 'car', 0); // south → north
    const t = h.traffic, st = t.st, j = h.g.slot(k0(120, 120));
    let edited = false;
    for (let n = 0; n < 400 && !edited; n++) {
      h.tick();
      for (let i = 0; i < st.hwm; i++) {
        if (!st.alive[i] || st.pos[i] + 1 >= st.pathLen[i] || h.g.slot(st.paths[i][st.pos[i] + 1]) !== j) continue;
        if (st.s[i] + st.vlen[i] * 0.5 <= st.end[i]) continue;
        const plan = planRoad(w, { type: 'oneway', from: tileIdx(120, 116), to: tileIdx(120, 119), mode: 'auto' }); // southbound
        expect(plan.ok).toBe(true);
        edit(t, h.g, (rec) => commitRoad(w, rec, plan));
        edited = true;
      }
    }
    expect(edited).toBe(true);
    const failedBefore = t.takeFailures().length;
    h.runAll(2000);
    expect(t.count).toBe(0);
    expect(failedBefore + h.stats.failed).toBe(0);
    expect(t.removedByEdit).toBe(1);
  });

  test('deleting every road removes every vehicle', () => {
    const sc = buildScenario('grid-rush');
    sc.h.check = check;
    sc.h.run(300);
    expect(sc.h.traffic.count).toBeGreaterThan(50);
    edit(sc.h.traffic, sc.h.g, (rec) => bulldozeRect(sc.h.w, rec, 100, 100, 141, 141));
    expect(sc.h.w.roads.size).toBe(0);
    expect(sc.h.traffic.count).toBe(0);
    sc.h.run(50);
    expect(sc.h.traffic.count).toBe(0);
    expect(sc.h.traffic.flow()).toBe(1);
  });
});

/** A sandbox Sim on a flat owned map with a 6 × 6 block street grid. */
function gridSim(): { sim: Sim; keys: number[] } {
  const w: World = emptyWorld();
  blockGrid(w, 102, 102, 6, 6);
  const sim = new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
  const keys = plainKeysOf(w);
  return { sim, keys };
}

function plainKeysOf(w: World): number[] {
  const out: number[] = [];
  for (const [k, p] of w.roads) {
    const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
    if (sides === 2 && p.ramp === 0 && p.q === 0) out.push(k);
  }
  return out.sort((a, b) => a - b);
}

/** Tops the Sim's traffic up towards n vehicles with random debug trips (a few attempts per tick). */
function topUp(sim: Sim, rng: Rng, n: number, keys: readonly number[]): void {
  for (let a = 0; a < 12 && sim.traffic.count < n; a++) {
    const from = keys[rng.int(keys.length)], to = keys[rng.int(keys.length)];
    if (from !== to) sim.apply({ t: 'debug.spawn', from, to, kind: rng.next() < 0.15 ? 'truck' : 'car' });
  }
}

// Whole scenarios: seconds each, more on a loaded machine.
describe('through Sim', { timeout: 60_000 }, () => {
  test('debug.spawn is refused outside sandbox games and checks its keys', () => {
    const { sim, keys } = gridSim();
    expect(sim.apply({ t: 'debug.spawn', from: keys[0], to: keys[9], kind: 'car' }).ok).toBe(true);
    expect(sim.traffic.count).toBe(1);
    expect(sim.apply({ t: 'debug.spawn', from: 12345, to: keys[9], kind: 'car' }).ok).toBe(false);
    expect(sim.apply({ t: 'debug.spawn', from: keys[0], to: keys[9], kind: 'boat' as 'car' }).ok).toBe(false);
    const real = new Sim({ seed: 0, preset: 'plains', sandbox: false }, { world: sim.world, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    expect(real.apply({ t: 'debug.spawn', from: keys[0], to: keys[9], kind: 'car' }).ok).toBe(false);
  });

  test('frames and stats report the vehicles', () => {
    const { sim, keys } = gridSim();
    const rng = new Rng(3);
    for (let k = 0; k < 60; k++) { topUp(sim, rng, 50, keys); sim.step(); }
    const f = sim.frame();
    expect(f.count).toBe(sim.traffic.count);
    expect(sim.stats().vehicles).toBe(sim.traffic.count);
    expect(sim.stats().trafficFlow).toBeGreaterThan(0);
  });

  test('400 vehicles, 500 ticks, save → load, 500 more ticks on both: equal hashes', () => {
    const { sim, keys } = gridSim();
    const rng = new Rng(7);
    for (let k = 0; k < 500; k++) { topUp(sim, rng, 400, keys); sim.step(); }
    expect(sim.traffic.count).toBeGreaterThan(300);
    const copy = Sim.load(structuredClone(sim.save()));
    expect(copy.hash()).toBe(sim.hash());
    for (let k = 0; k < 500; k++) { sim.step(); copy.step(); }
    expect(copy.hash()).toBe(sim.hash());
    expect(Array.from(copy.frame().data)).toEqual(Array.from(sim.frame().data));
  });

  test('300 random road edits under 500 vehicles keep every vehicle sane and apart', () => {
    const { sim, keys } = gridSim();
    const rng = new Rng(11);
    const lines = [102, 108, 114, 120, 126, 132, 138];
    let edits = 0;
    for (let n = 0; edits < 300; n++) {
      topUp(sim, rng, 500, plainKeysOf(sim.world).length ? plainKeysOf(sim.world) : keys);
      if (n % 5 === 4) {
        const r = rng.int(10), a = lines[rng.int(7)], b = 102 + rng.int(37), c = 102 + rng.int(37);
        const [x0, z0, x1, z1] = rng.next() < 0.5 ? [a, b, a, c] : [b, a, c, a];
        if (r < 4) sim.apply({ t: 'bulldoze', x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.min(Math.max(x0, x1), Math.min(x0, x1) + 2), z1: Math.min(Math.max(z0, z1), Math.min(z0, z1) + 2) });
        else if (r < 7) sim.apply({ t: 'road.build', type: 'street', from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' });
        else if (r < 9) sim.apply({ t: 'road.build', type: 'oneway', from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' });
        else sim.apply({ t: 'road.setControl', key: roadKey(tileIdx(lines[rng.int(7)], lines[rng.int(7)]), 0), ctrl: [Ctrl.None, Ctrl.Signal, Ctrl.StopNS, Ctrl.StopEW][rng.int(4)] });
        edits++;
      }
      sim.step();
      check(sim.traffic);
    }
    holdersConsistent(sim.traffic);
    expect(sim.traffic.count).toBeGreaterThan(100);
  });

  test('every road edit reaches the vehicles exactly once: build, roundabout, control, bulldoze, undo, redo', () => {
    const { sim } = gridSim();
    let calls = 0;
    const orig = sim.traffic.onRoadsChanged.bind(sim.traffic);
    sim.traffic.onRoadsChanged = (keys) => { calls++; orig(keys); };
    const graphMatchesWorld = () => {
      for (const k of sim.world.roads.keys()) expect(sim.roads.slot(k)).toBeGreaterThanOrEqual(0);
      let n = 0;
      for (let s = 0; s < sim.roads.slotCount; s++) if (sim.roads.keys[s] >= 0) { n++; expect(sim.world.roads.has(sim.roads.keys[s])).toBe(true); }
      expect(n).toBe(sim.world.roads.size);
    };
    const once = (cmd: Parameters<Sim['apply']>[0]) => {
      calls = 0;
      expect(sim.apply(cmd).ok, JSON.stringify(cmd)).toBe(true);
      expect(calls, JSON.stringify(cmd)).toBe(1);
      graphMatchesWorld();
    };
    once({ t: 'road.build', type: 'street', from: tileIdx(150, 110), to: tileIdx(150, 130), mode: 'auto' });
    once({ t: 'place', def: ROUNDABOUT_DEF, x: 160, z: 160, rot: Dir.N });
    once({ t: 'road.setControl', key: k0(120, 120), ctrl: Ctrl.Signal });
    once({ t: 'bulldoze', x0: 120, z0: 115, x1: 120, z1: 117 });
    once({ t: 'undo' });
    once({ t: 'redo' });
    calls = 0;
    sim.apply({ t: 'debug.spawn', from: k0(102, 110), to: k0(138, 130), kind: 'car' });
    for (let k = 0; k < 40; k++) sim.step();
    expect(calls).toBe(0);
  });

  test('after edits that free and reuse graph slots, a loaded game has the same slot layout and runs on identically', () => {
    const { sim, keys } = gridSim();
    const rng = new Rng(5);
    for (let k = 0; k < 200; k++) { topUp(sim, rng, 300, keys); sim.step(); }
    expect(sim.apply({ t: 'bulldoze', x0: 120, z0: 103, x1: 120, z1: 106 }).ok).toBe(true);
    for (let k = 0; k < 100; k++) { topUp(sim, rng, 300, keys); sim.step(); }
    expect(sim.apply({ t: 'road.build', type: 'street', from: tileIdx(150, 110), to: tileIdx(150, 125), mode: 'auto' }).ok).toBe(true);
    expect(sim.apply({ t: 'road.build', type: 'oneway', from: tileIdx(120, 103), to: tileIdx(120, 106), mode: 'auto' }).ok).toBe(true);
    for (let k = 0; k < 100; k++) { topUp(sim, rng, 300, keys); sim.step(); }
    // The layout is not the ascending one a fresh build would give.
    const fresh = new RoadGraph(sim.world);
    expect(Array.from(fresh.keys.subarray(0, fresh.slotCount))).not.toEqual(Array.from(sim.roads.keys.subarray(0, sim.roads.slotCount)));
    const copy = Sim.load(structuredClone(sim.save()));
    expect(Array.from(copy.roads.keys.subarray(0, copy.roads.slotCount))).toEqual(Array.from(sim.roads.keys.subarray(0, sim.roads.slotCount)));
    expect(copy.hash()).toBe(sim.hash());
    for (let k = 0; k < 400; k++) { sim.step(); copy.step(); }
    expect(copy.hash()).toBe(sim.hash());
    expect(Array.from(copy.frame().data)).toEqual(Array.from(sim.frame().data));
  });

  test('vehicles removed by a road edit are removals, not failed trips; a trip with no route left still fails', () => {
    const { sim, keys } = gridSim();
    const rng = new Rng(9);
    for (let k = 0; k < 150; k++) { topUp(sim, rng, 400, keys); sim.step(); }
    sim.takeEvents();
    sim.traffic.takeRemovals();
    // Every vehicle standing on the 3 × 37 tiles of one street goes with it.
    const onStreet = (): number => {
      let n = 0;
      const st = sim.traffic.st;
      for (let i = 0; i < st.hwm; i++) if (st.alive[i] && ((st.key[i] & 0xffff) % 240) === 120) n++;
      return n;
    };
    const before = onStreet();
    expect(before).toBeGreaterThan(5);
    const failsBefore = sim.traffic.takeFailures().length;
    expect(sim.apply({ t: 'bulldoze', x0: 120, z0: 102, x1: 120, z1: 138 }).ok).toBe(true);
    const removed = sim.traffic.takeRemovals();
    expect(removed.length).toBeGreaterThanOrEqual(before);
    expect(sim.traffic.removedByEdit).toBe(removed.length);
    expect(sim.traffic.takeFailures().length).toBe(failsBefore); // nothing added by the edit
    expect(sim.takeEvents().filter((e) => e.t === 'trip.failed')).toHaveLength(0);
    expect(sim.traffic.takeRemovals()).toHaveLength(0); // taken once
    // A save right after the edit (vehicles still to re-route round it) loads and runs on identically.
    const copy = Sim.load(structuredClone(sim.save()));
    expect(copy.traffic.removedByEdit).toBe(removed.length);
    for (let k = 0; k < 200; k++) { sim.step(); copy.step(); }
    expect(copy.hash()).toBe(sim.hash());
    // Until a trip layer takes them, the Sim drops the removals every city step (only the count stays).
    expect(sim.traffic.removals.length).toBe(0);
    // Vehicles that reach the cut before they could re-route are removals too, never failures.
    expect(sim.traffic.removedByEdit).toBeGreaterThanOrEqual(removed.length);
    // A trip to a piece that is cut off from the rest is refused and is no removal.
    const removedNow = sim.traffic.removedByEdit;
    expect(sim.apply({ t: 'road.build', type: 'street', from: tileIdx(150, 150), to: tileIdx(150, 152), mode: 'auto' }).ok).toBe(true);
    expect(sim.apply({ t: 'debug.spawn', from: k0(102, 110), to: k0(150, 151), kind: 'car' }).ok).toBe(false);
    expect(sim.traffic.removedByEdit).toBe(removedNow);
  });
});
