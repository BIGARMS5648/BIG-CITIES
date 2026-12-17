// Test support: the named traffic scenarios shared by the vehicle tests and tools/trafficdump.ts
// (not used by the game). Each builds a small road network with the game's own placement rules
// and queues its trips on a Harness; `events` are road edits made during the run.
import { DeltaRecorder } from '../delta';
import { RoadGraph } from '../roads/graph';
import { layRoad } from '../roads/testNetwork';
import { testWorld } from '../roads/testWorld';
import { bulldozeRect, commitRoundabout, planRoundabout } from '../roads/pieces';
import { commitRoad, planRoad } from '../roads/placement';
import { Rng } from '../rng';
import type { World } from '../world';
import { Ctrl, PARCEL_COUNT, roadKey, tileIdx } from '../types';
import { Harness } from './testSupport';
import type { Traffic } from './vehicles';

export const SCENARIOS = ['signal-queue', 'four-way', 'stop-signs', 'roundabout', 'oneway-pair', 'ramp-bridge', 'grid-rush', 'bulldoze'] as const;
export type ScenarioName = (typeof SCENARIOS)[number] | 'straight';

export interface Scenario {
  name: string;
  h: Harness;
  /** Ticks the scenario is meant to run (it may finish earlier). */
  ticks: number;
  /** Road edits at given ticks (applied through Traffic.onRoadsChanged). */
  events: { tick: number; run: (s: Scenario) => void }[];
  /** Tile bounds worth drawing. */
  view: { x0: number; z0: number; x1: number; z1: number };
}

const ALL = Array.from({ length: PARCEL_COUNT }, (_, i) => i);
export const k0 = (x: number, z: number): number => roadKey(tileIdx(x, z), 0);

export function emptyWorld(): World {
  return testWorld('', { owned: ALL }).w;
}

/** Sets the control of the flat piece at (x, z). */
export function setCtrl(w: World, x: number, z: number, ctrl: Ctrl): void {
  const p = w.roads.get(k0(x, z));
  if (!p) throw new Error(`setCtrl: no piece at ${x},${z}`);
  new DeltaRecorder(w).setRoad({ ...p, ctrl });
}

/** A plus-shaped crossing at (120, 120) with arms of `arm` tiles; returns the four arm ends (N, E, S, W). */
export function crossing(w: World, arm = 20): number[] {
  layRoad(w, 'street', 120, 120 - arm, 120, 120 + arm);
  layRoad(w, 'street', 120 - arm, 120, 120 + arm, 120);
  return [k0(120, 120 - arm), k0(120 + arm, 120), k0(120, 120 + arm), k0(120 - arm, 120)];
}

/** Applies a road edit to a running scenario the way Sim does: graph rebuilt around the changed keys, then traffic. */
export function edit(t: Traffic, g: RoadGraph, change: (rec: DeltaRecorder) => void): void {
  const rec = new DeltaRecorder(t.world);
  change(rec);
  const d = rec.take();
  const keys = [...(d?.roadsDel ?? []), ...(d?.roadsSet ?? []).map((p) => roadKey(p.idx, p.q))];
  g.rebuild(keys);
  t.onRoadsChanged(keys);
}

/** Every road key of a grid of streets with lines at x0 + k × step, z0 + k × step, k = 0..n. */
export function blockGrid(w: World, x0: number, z0: number, n: number, step: number): number[] {
  const x1 = x0 + n * step, z1 = z0 + n * step;
  for (let k = 0; k <= n; k++) {
    layRoad(w, 'street', x0, z0 + k * step, x1, z0 + k * step);
    layRoad(w, 'street', x0 + k * step, z0, x0 + k * step, z1);
  }
  return [...w.roads.keys()].sort((a, b) => a - b);
}

/** Keys of tiles that are not junctions (good trip ends). */
function plainKeys(w: World): number[] {
  const out: number[] = [];
  for (const [k, p] of w.roads) {
    const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
    if (sides === 2 && p.ramp === 0) out.push(k);
  }
  return out.sort((a, b) => a - b);
}

function harness(w: World): Harness {
  return new Harness(w, new RoadGraph(w));
}

/** Random trips between the four arm ends of a crossing (never back to the same arm). */
function armTrips(h: Harness, ends: number[], n: number, rng: Rng): void {
  for (let k = 0; k < n; k++) {
    const a = k % ends.length;
    const b = (a + 1 + rng.int(ends.length - 1)) % ends.length;
    h.add(ends[a], ends[b], k % 9 === 4 ? 'truck' : 'car', k % 9 === 4 ? 9 : k % 7);
  }
}

/** Keeps `n` vehicles circulating on random trips between `keys` (call before every tick). */
export function keepCirculating(h: Harness, rng: Rng, n: number, keys: readonly number[]): void {
  const want = n - h.traffic.count - h.pending;
  for (let k = 0; k < want; k++) {
    const a = keys[rng.int(keys.length)];
    let b = keys[rng.int(keys.length)];
    if (b === a) b = keys[(keys.indexOf(a) + 1) % keys.length];
    h.add(a, b, rng.next() < 0.15 ? 'truck' : 'car', rng.int(7));
  }
}

/** The roundabout scenario's arm ends: north, east, south, west. */
export const ROUNDABOUT_ARMS = [k0(120, 104), k0(136, 120), k0(120, 136), k0(104, 120)];

/** Four street arms into a roundabout at (120, 120). */
export function roundaboutWorld(w: World): World {
  layRoad(w, 'street', 120, 104, 120, 118);
  layRoad(w, 'street', 120, 122, 120, 136);
  layRoad(w, 'street', 104, 120, 118, 120);
  layRoad(w, 'street', 122, 120, 136, 120);
  const plan = planRoundabout(w, tileIdx(120, 120));
  if (!plan.ok) throw new Error(`roundabout: ${plan.reason}`);
  commitRoundabout(w, new DeltaRecorder(w), plan);
  return w;
}

/**
 * The roundabout filled from all four arms at once: 240 trips from every arm to every other one,
 * one in five a truck.
 */
export function ringFill(seed: number): Scenario {
  const rng = new Rng(seed).fork('ring-fill');
  const h = harness(roundaboutWorld(emptyWorld()));
  for (let k = 0; k < 240; k++) {
    const a = k % 4, b = (a + 1 + rng.int(3)) % 4;
    const truck = rng.next() < 0.2;
    h.add(ROUNDABOUT_ARMS[a], ROUNDABOUT_ARMS[b], truck ? 'truck' : 'car', truck ? 9 : rng.int(7));
  }
  return { name: 'ring-fill', h, ticks: 8000, events: [], view: { x0: 106, z0: 106, x1: 134, z1: 134 } };
}

export function buildScenario(name: ScenarioName, seed = 1): Scenario {
  const rng = new Rng(seed).fork(name);
  const w = emptyWorld();
  const view = { x0: 98, z0: 98, x1: 143, z1: 143 };
  const s = (h: Harness, ticks: number, v = view): Scenario => ({ name, h, ticks, events: [], view: v });
  switch (name) {
    case 'straight': {
      layRoad(w, 'street', 100, 110, 123, 110);
      const h = harness(w);
      h.add(k0(100, 110), k0(123, 110));
      return s(h, 400, { x0: 98, z0: 106, x1: 126, z1: 114 });
    }
    case 'signal-queue':
    case 'four-way':
    case 'stop-signs': {
      const ends = crossing(w, 12);
      if (name === 'signal-queue') setCtrl(w, 120, 120, Ctrl.Signal);
      if (name === 'stop-signs') setCtrl(w, 120, 120, Ctrl.StopNS);
      const h = harness(w);
      armTrips(h, ends, name === 'stop-signs' ? 160 : 200, rng);
      return s(h, 6000, { x0: 106, z0: 106, x1: 134, z1: 134 });
    }
    case 'roundabout': {
      const h = harness(roundaboutWorld(w));
      armTrips(h, ROUNDABOUT_ARMS, 200, rng);
      return s(h, 6000, { x0: 106, z0: 106, x1: 134, z1: 134 });
    }
    case 'oneway-pair': {
      layRoad(w, 'oneway', 115, 138, 115, 102); // northbound
      layRoad(w, 'oneway', 125, 102, 125, 138); // southbound
      for (const z of [106, 120, 134]) layRoad(w, 'street', 106, z, 134, z);
      const h = harness(w);
      const ends = [k0(115, 138), k0(125, 102), k0(106, 106), k0(134, 120), k0(106, 134), k0(134, 106), k0(106, 120), k0(134, 134)];
      const exits = [k0(115, 102), k0(125, 138), k0(106, 106), k0(134, 120), k0(106, 134), k0(134, 106), k0(106, 120), k0(134, 134)];
      for (let k = 0; k < 240; k++) {
        const a = ends[k % ends.length];
        let b = exits[rng.int(exits.length)];
        if (b === a) b = exits[(exits.indexOf(b) + 1) % exits.length];
        h.add(a, b, 'car', k % 7);
      }
      return s(h, 6000, { x0: 102, z0: 100, x1: 138, z1: 140 });
    }
    case 'ramp-bridge': {
      // A ground ring road; a north–south street across it; an east–west street that bridges the
      // north–south one on ramps and joins the ring at both ends.
      layRoad(w, 'street', 102, 104, 138, 104);
      layRoad(w, 'street', 102, 136, 138, 136);
      layRoad(w, 'street', 102, 104, 102, 136);
      layRoad(w, 'street', 138, 104, 138, 136);
      layRoad(w, 'street', 120, 104, 120, 136);
      layRoad(w, 'street', 102, 120, 106, 120);
      layRoad(w, 'street', 134, 120, 138, 120);
      const plan = planRoad(w, { type: 'street', from: tileIdx(106, 120), to: tileIdx(134, 120), mode: 'elevated' });
      if (!plan.ok) throw new Error(`ramp-bridge: ${plan.reason}`);
      commitRoad(w, new DeltaRecorder(w), plan);
      const h = harness(w);
      const ends = [k0(120, 110), k0(138, 112), k0(120, 130), k0(102, 128), k0(110, 104), k0(130, 136)];
      armTrips(h, ends, 180, rng);
      return s(h, 6000, { x0: 100, z0: 100, x1: 140, z1: 140 });
    }
    case 'grid-rush':
    case 'bulldoze': {
      blockGrid(w, 102, 102, 6, 6);
      const h = harness(w);
      const keys = plainKeys(w);
      const n = name === 'grid-rush' ? 800 : 400;
      for (let k = 0; k < n; k++) {
        const a = keys[rng.int(keys.length)];
        let b = keys[rng.int(keys.length)];
        if (b === a) b = keys[(keys.indexOf(a) + 7) % keys.length];
        h.add(a, b, k % 8 === 3 ? 'truck' : 'car', k % 8 === 3 ? 7 + (k % 4) : k % 7);
      }
      const sc = s(h, name === 'grid-rush' ? 9000 : 6000, { x0: 100, z0: 100, x1: 141, z1: 141 });
      if (name === 'bulldoze') {
        sc.events.push({ tick: 400, run: (x) => edit(x.h.traffic, x.h.g, (rec) => bulldozeRect(x.h.w, rec, 120, 115, 120, 117)) });
      }
      return sc;
    }
  }
}
