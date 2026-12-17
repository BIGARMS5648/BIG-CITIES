// Power and water supply (design sheet §E). Derived from the world, never saved and never hashed:
// a loaded game answers exactly like the game that was saved.
//
// - Networks are connected sets of road pieces under roadNeighbour links (direction of travel is
//   ignored; bridges, tunnels, ramps and highways carry utilities). A facility feeds the network of
//   its access piece, a zone building draws from the network of its `access` piece.
// - Demand comes from capacity (UTILITY_DEMAND × household / job slots), for active zone buildings.
// - Per network and kind: Σ output ≥ Σ demand → everyone served. Otherwise the buildings are served
//   in order of road distance (piece hops from the access pieces of that kind's facilities, ties by
//   id) while the remaining output covers the next one's whole demand; from the first that does not
//   fit, everything after is cut.
// - The result is cached and recomputed on the first read after a relevant change. UtilityRecorder
//   (the Sim's recorder) reports those changes: buildings added, removed or changed in state, def,
//   access or footprint; road pieces added, removed or reconnected; terrain height. Construction
//   progress alone does not count. A read never changes simulation state.
import type { SimEvent } from '../protocol';
import type { World } from '../world';
import { Dir, roadKey, tileIdx, type Building, type LayerName, type RoadPiece } from '../types';
import { BUILDING_BY_ID } from '../../content/buildings';
import { FACILITY_BY_ID, UTILITY_DEMAND, UTILITY_KINDS, type UtilityKind } from '../../content/facilities';
import { KIND_OF_ZONE } from '../../content/zones';
import { CityRecorder } from '../city/growth';
import { currentAccess, reoccupiedDefId } from '../city/buildings';
import { roadNeighbour } from '../roads/network';
import { facilityOutput } from './facilities';

/**
 * What the shortage notification remembers between hourly checks (part of a save, so a loaded game
 * notifies on the same tick as the game it was saved from). Per kind in UTILITY_KINDS order.
 */
export interface UtilityMemory {
  /** `cut` at the last hourly check. */
  lastCut: number[];
  /** Game day of the last notification, −1 for none. */
  lastNotifyDay: number[];
}

export interface Totals {
  /** Output of the facilities with road access (factor included). */
  made: number;
  /** Demand of all active zone buildings, served or not. */
  demand: number;
  /** Active zone buildings that get it. */
  served: number;
  /** Active zone buildings that do not. */
  cut: number;
  /** Facilities of the kind, with or without road access. */
  facilities: number;
  /** Σ weekly upkeep of those facilities. */
  upkeepWeekly: number;
}

const KIND_INDEX: Readonly<Record<UtilityKind, number>> = { power: 0, water: 1 };
const SIDES = [Dir.N, Dir.E, Dir.S, Dir.W] as const;

/** Demand of a zone building def when active, per kind (index KIND_INDEX), from its capacity. */
const DEF_DEMAND: ReadonlyMap<string, readonly number[]> = new Map([...BUILDING_BY_ID.values()].map((def) => {
  const zk = KIND_OF_ZONE[def.zone];
  return [def.id, UTILITY_KINDS.map((k) => {
    const d = UTILITY_DEMAND[k];
    return def.households * d.household + (zk && zk !== 'res' ? def.jobs * d.job[zk] : 0);
  })];
}));

/** Utility demand of a zone building def when active (0 for anything else). */
export const utilityDemand = (defId: string, kind: UtilityKind): number => DEF_DEMAND.get(defId)?.[KIND_INDEX[kind]] ?? 0;

/** The answers of one recomputation. */
interface Result {
  /** The road graph the result was computed on. */
  graph: RoadGraphLite;
  /** Per kind: ids of the active zone buildings served. */
  served: Set<number>[];
  /** Per kind and network: output left after serving. */
  spare: number[][];
  totals: Totals[];
  /** Per kind: the first cut building (by distance order, then id), for notifications. */
  firstCut: (Building | null)[];
}

export class Utilities {
  /** How many times the result was recomputed (tests use it to prove the cache). */
  recomputes = 0;
  private result: Result | null = null;
  private readonly factor: number[] = [1, 1];
  /** Per kind: `cut` at the last shortage check and the day of the last notification (saved: see UtilityMemory). */
  private lastCut: number[] = [0, 0];
  private lastNotifyDay: number[] = [-1, -1];

  constructor(private readonly world: World, memory?: UtilityMemory) {
    if (memory) {
      this.lastCut = [...memory.lastCut];
      this.lastNotifyDay = [...memory.lastNotifyDay];
    }
  }

  /** The shortage-notification memory, for a save. */
  memory(): UtilityMemory {
    return { lastCut: [...this.lastCut], lastNotifyDay: [...this.lastNotifyDay] };
  }

  /** Forgets the cached result (the next read recomputes). */
  invalidate(): void {
    this.result = null;
  }

  /** Output multiplier of every facility of `kind` (the economy task drives it from the service budget). */
  setFactor(kind: UtilityKind, f: number): void {
    const k = KIND_INDEX[kind];
    if (this.factor[k] === f) return;
    this.factor[k] = f;
    this.invalidate();
  }

  powered(buildingId: number): boolean {
    return this.supplied(0, buildingId);
  }

  watered(buildingId: number): boolean {
    return this.supplied(1, buildingId);
  }

  totals(kind: UtilityKind): Totals {
    return { ...this.current().totals[KIND_INDEX[kind]] };
  }

  /**
   * The shortage notification, run once per game hour by the Sim (Sim.stepUtilities; never from a
   * read): when `cut` of a kind went from 0 at the previous check to more now,
   * `notify.<kind>.short` (params { n }, at the first cut building), at most once per game day per
   * kind. It may recompute (at most once per game hour), so its result and the tick it fires on
   * depend only on the simulation, never on what the host reads in between.
   */
  checkShortage(day: number, emit: (e: SimEvent) => void): void {
    const r = this.current();
    UTILITY_KINDS.forEach((kind, k) => {
      const cut = r.totals[k].cut, before = this.lastCut[k];
      this.lastCut[k] = cut;
      if (before !== 0 || cut === 0 || this.lastNotifyDay[k] === day) return;
      this.lastNotifyDay[k] = day;
      const at = r.firstCut[k];
      emit({ t: 'notify', key: `notify.${kind}.short`, params: { n: cut }, level: 'warn', ...(at ? { x: at.x, z: at.z } : {}) });
    });
  }

  private supplied(k: number, id: number): boolean {
    const b = this.world.buildings.get(id);
    if (!b) return false;
    const demand = DEF_DEMAND.get(b.def);
    if (!demand) return false; // a facility
    const r = this.current();
    if (b.state === 'active') return r.served[k].has(id);
    // No demand now (under construction, abandoned): could its network serve it as the city would
    // bring it back, with the access the city would use and the def it would get (level 1)?
    const n = r.graph.netOf(currentAccess(this.world, b));
    return n >= 0 && r.spare[k][n] >= DEF_DEMAND.get(reoccupiedDefId(b))![k];
  }

  private current(): Result {
    return (this.result ??= this.compute());
  }

  private compute(): Result {
    this.recomputes++;
    const w = this.world;
    const graph = roadGraph(w);
    const nets = graph.count;
    const kinds = UTILITY_KINDS.length;
    const made = Array.from({ length: kinds }, () => new Array<number>(nets).fill(0));
    const need = Array.from({ length: kinds }, () => new Array<number>(nets).fill(0));
    const sources = Array.from({ length: kinds }, () => Array.from({ length: nets }, () => [] as number[]));
    const users = Array.from({ length: nets }, () => [] as Building[]);
    const totals: Totals[] = UTILITY_KINDS.map(() => ({ made: 0, demand: 0, served: 0, cut: 0, facilities: 0, upkeepWeekly: 0 }));
    for (const b of w.buildings.values()) {
      const fac = FACILITY_BY_ID.get(b.def);
      if (fac) {
        const k = KIND_INDEX[fac.kind];
        totals[k].facilities++;
        totals[k].upkeepWeekly += fac.upkeepWeekly;
        const n = graph.netOf(b.access);
        if (n < 0) continue;
        const out = facilityOutput(fac, w.height[tileIdx(b.x, b.z)]) * this.factor[k];
        made[k][n] += out;
        totals[k].made += out;
        sources[k][n].push(graph.index.get(b.access)!);
        continue;
      }
      const demand = DEF_DEMAND.get(b.def);
      if (!demand || b.state !== 'active') continue;
      for (let k = 0; k < kinds; k++) totals[k].demand += demand[k];
      const n = graph.netOf(b.access);
      if (n < 0) continue;
      users[n].push(b);
      for (let k = 0; k < kinds; k++) need[k][n] += demand[k];
    }
    const served = UTILITY_KINDS.map(() => new Set<number>());
    const spare = made.map((row) => [...row]);
    const firstCut: (Building | null)[] = UTILITY_KINDS.map(() => null);
    for (let k = 0; k < kinds; k++) {
      for (let n = 0; n < nets; n++) {
        if (!users[n].length) continue;
        if (made[k][n] >= need[k][n]) {
          for (const b of users[n]) served[k].add(b.id);
          spare[k][n] -= need[k][n];
          continue;
        }
        let order = users[n];
        if (made[k][n] > 0) {
          const dist = hops(graph, sources[k][n]);
          const at = (b: Building) => dist[graph.index.get(b.access)!];
          order = [...order].sort((a, b) => at(a) - at(b) || a.id - b.id);
        } else {
          order = [...order].sort((a, b) => a.id - b.id);
        }
        let left = made[k][n], i = 0;
        for (; i < order.length; i++) {
          const d = DEF_DEMAND.get(order[i].def)![k];
          if (d > left) break;
          left -= d;
          served[k].add(order[i].id);
        }
        spare[k][n] = left;
        const cut = order[i];
        if (cut && (!firstCut[k] || cut.id < firstCut[k]!.id)) firstCut[k] = cut;
      }
    }
    // A building without access is cut too (it is active and counted in the demand).
    for (const b of w.buildings.values()) {
      if (b.state !== 'active' || !DEF_DEMAND.has(b.def)) continue;
      for (let k = 0; k < kinds; k++) {
        if (served[k].has(b.id)) totals[k].served++;
        else {
          totals[k].cut++;
          if (!firstCut[k]) firstCut[k] = b;
        }
      }
    }
    return { graph, served, spare, totals, firstCut };
  }
}

/** The road pieces as a dense graph: index per roadKey, 4 neighbour slots per piece, network per piece. */
interface RoadGraphLite {
  index: Map<number, number>;
  /** nb[4 × i + side] = index of the piece connected through `side` (roadNeighbour), or −1. */
  nb: Int32Array;
  /** Network of each piece (connected sets, numbered in map order). */
  net: Int32Array;
  count: number;
  /** Network of the piece `key`, or −1 when there is none. */
  netOf(key: number): number;
}

function roadGraph(w: World): RoadGraphLite {
  const index = new Map<number, number>();
  for (const key of w.roads.keys()) index.set(key, index.size);
  const n = index.size;
  const nb = new Int32Array(4 * n).fill(-1);
  let i = 0;
  for (const key of w.roads.keys()) {
    for (const side of SIDES) {
      const nk = roadNeighbour(w, key, side);
      if (nk >= 0) nb[4 * i + side] = index.get(nk)!;
    }
    i++;
  }
  const net = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  let count = 0;
  for (let start = 0; start < n; start++) {
    if (net[start] >= 0) continue;
    const id = count++;
    net[start] = id;
    let top = 0;
    stack[top++] = start;
    while (top) {
      const p = stack[--top];
      for (let s = 4 * p; s < 4 * p + 4; s++) {
        const q = nb[s];
        if (q >= 0 && net[q] < 0) { net[q] = id; stack[top++] = q; }
      }
    }
  }
  return {
    index, nb, net, count,
    netOf(key: number): number {
      const p = index.get(key);
      return p === undefined ? -1 : net[p];
    },
  };
}

/** Piece hops from the nearest of `sources` (piece indices) to every piece of their network (breadth-first; −1 elsewhere). */
function hops(g: RoadGraphLite, sources: readonly number[]): Int32Array {
  const dist = new Int32Array(g.net.length).fill(-1);
  const queue = new Int32Array(g.net.length);
  let head = 0, tail = 0;
  for (const s of sources) if (dist[s] < 0) { dist[s] = 0; queue[tail++] = s; }
  while (head < tail) {
    const p = queue[head++];
    for (let s = 4 * p; s < 4 * p + 4; s++) {
      const q = g.nb[s];
      if (q >= 0 && dist[q] < 0) { dist[q] = dist[p] + 1; queue[tail++] = q; }
    }
  }
  return dist;
}

/** Whether a road piece change can change networks (anything but traffic control and exits). */
const reconnects = (a: RoadPiece | undefined, b: RoadPiece) =>
  !a || a.conn !== b.conn || a.ramp !== b.ramp || a.rampDir !== b.rampDir || a.type !== b.type;

/** Whether a building change can change supply (construction progress alone cannot). */
const resupplies = (a: Building | undefined, b: Building) =>
  !a || a.state !== b.state || a.def !== b.def || a.access !== b.access || a.x !== b.x || a.z !== b.z || a.rot !== b.rot;

/** The Sim's recorder: a CityRecorder that tells the utilities when their result may have changed. */
export class UtilityRecorder extends CityRecorder {
  constructor(private readonly uw: World, private readonly utilities: Utilities) {
    super(uw);
  }

  override setLayer(name: LayerName, idx: number, val: number): void {
    if (name === 'height' && this.uw.height[idx] !== val) this.utilities.invalidate();
    super.setLayer(name, idx, val);
  }

  override setRoad(p: RoadPiece): void {
    if (reconnects(this.uw.roads.get(roadKey(p.idx, p.q)), p)) this.utilities.invalidate();
    super.setRoad(p);
  }

  override delRoad(key: number): void {
    if (this.uw.roads.has(key)) this.utilities.invalidate();
    super.delRoad(key);
  }

  override setBuilding(b: Building): void {
    if (resupplies(this.uw.buildings.get(b.id), b)) this.utilities.invalidate();
    super.setBuilding(b);
  }

  override delBuilding(id: number): void {
    if (this.uw.buildings.has(id)) this.utilities.invalidate();
    super.delBuilding(id);
  }
}
