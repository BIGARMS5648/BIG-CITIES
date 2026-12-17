// Power and water supply (design sheet §E). Derived from the world, never saved and never hashed:
// a loaded game answers exactly like the game that was saved.
//
// - Networks are connected sets of road pieces (networks.ts). A facility feeds the network of its
//   access piece, a zone building draws from the network of its `access` piece.
// - Demand comes from capacity (UTILITY_DEMAND × household / job slots), for active zone buildings.
// - Per network and kind: Σ output ≥ Σ demand → everyone served. Otherwise the buildings are served
//   in order of road distance (piece hops from the access pieces of that kind's facilities, ties by
//   id) while the remaining output covers the next one's whole demand; from the first that does not
//   fit, everything after is cut.
//
// Always current, never stale, and cheap for the common changes. UtilityRecorder (the Sim's
// recorder) reports every write that can change the result, with the record before and after:
// - a zone building that has no demand before nor after (absent, under construction, abandoned)
//   changes nothing; construction progress is not even reported;
// - a recompute of a network with output keeps its users in serving order (hops, id) with the cut
//   point; while known, a zone building turning active, leaving or changing level is placed in or
//   taken out of that order (a binary search and an array splice): one before the cut point is
//   served and pushes the farthest served out until the rest fits, one after it is cut, and output
//   freed by a leaving served one lets the next cut ones in, in order. A factor change moves the cut
//   point the same way;
// - in a network with no output of the kind, a building joining or leaving is only counted as cut;
// - a facility added to or removed from a network where everyone is served (and stays served)
//   updates the spare output; anything else marks only that network and kind dirty;
// - a road write marks the graph stale: the next read relabels the networks once, and a network
//   whose pieces, buildings and facilities are all unchanged and whose output and demand of the kind
//   are the same (a factor change while stale differs) keeps its numbers; the others are dirty;
// - a terrain height write or `invalidate()` recomputes everything at the next read.
// A dirty network is recomputed on the first read that needs it. Amounts are kept in integer
// milli-units (UNIT), so the incremental numbers equal a from-scratch computation exactly.
// A read never changes simulation state.
import type { SimEvent } from '../protocol';
import type { World } from '../world';
import { roadKey, tileIdx, type Building, type LayerName, type RoadPiece } from '../types';
import { BUILDING_BY_ID } from '../../content/buildings';
import { FACILITY_BY_ID, UTILITY_DEMAND, UTILITY_KINDS, type FacilityDef, type UtilityKind } from '../../content/facilities';
import { KIND_OF_ZONE } from '../../content/zones';
import { CityRecorder } from '../city/growth';
import { currentAccess, reoccupiedDefId } from '../city/buildings';
import { HopSearch, buildNetworks, netOf, type RoadNetworks } from './networks';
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
  /** Output of the facilities with road access (factor included, to 0.001). */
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

/** Internal amounts are integers of 1/UNIT. */
const UNIT = 1000;
const KIND_INDEX: Readonly<Record<UtilityKind, number>> = { power: 0, water: 1 };
const KINDS = UTILITY_KINDS.length;

/** Demand of a zone building def when active, per kind (index KIND_INDEX), in 1/UNIT. */
const DEF_DEMAND: ReadonlyMap<string, readonly number[]> = new Map([...BUILDING_BY_ID.values()].map((def) => {
  const zk = KIND_OF_ZONE[def.zone];
  return [def.id, UTILITY_KINDS.map((k) => {
    const d = UTILITY_DEMAND[k];
    return Math.round((def.households * d.household + (zk && zk !== 'res' ? def.jobs * d.job[zk] : 0)) * UNIT);
  })];
}));

/** Utility demand of a zone building def when active (0 for anything else). */
export const utilityDemand = (defId: string, kind: UtilityKind): number => (DEF_DEMAND.get(defId)?.[KIND_INDEX[kind]] ?? 0) / UNIT;

/**
 * An active zone building: its network (−1: none), access piece, demand per kind, served bits, and
 * per kind its hops from the nearest facility (valid while its network has a serving order).
 */
interface User { id: number; net: number; access: number; d: readonly number[]; bits: number; rank: number[] }
/** A facility: its network (−1: none), access piece, kind index and output in 1/UNIT. */
interface Source { net: number; access: number; kind: number; def: FacilityDef; level: number; out: number }

/** Per network numbers of one kind. */
interface KindState {
  made: number[]; need: number[]; spare: number[]; served: number[]; cut: number[];
  /** First building cut in serving order, 0 for none. */
  minCut: number[];
  dirty: Uint8Array;
  /**
   * The users of a network in serving order (hops, id), the first `served[n]` of them served; kept
   * up to date by every change while known (a recompute of a network with output makes it), else null.
   */
  order: (User[] | null)[];
  /** Hops of each road piece from the nearest facility of the kind in its network (for networks with an order). */
  dist: Int32Array;
}
const kindState = (n: number, pieces: number): KindState => ({
  made: new Array<number>(n).fill(0), need: new Array<number>(n).fill(0), spare: new Array<number>(n).fill(0),
  served: new Array<number>(n).fill(0), cut: new Array<number>(n).fill(0), minCut: new Array<number>(n).fill(0), dirty: new Uint8Array(n).fill(1),
  order: new Array<User[] | null>(n).fill(null), dist: new Int32Array(pieces),
});
/** Serving order of kind `k`: nearer first, then lower id. */
const before = (k: number, a: User, b: User) => a.rank[k] - b.rank[k] || a.id - b.id;
/** First index of `ord` (in serving order of kind `k`) whose user is not before `u`. */
function lowerBound(k: number, ord: readonly User[], u: User): number {
  let lo = 0, hi = ord.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(k, ord[mid], u) < 0) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export class Utilities {
  /** Network-and-kind recomputations (tests and guards count them). */
  recomputes = 0;
  /** Network relabellings after road writes (or full resets). */
  rebuilds = 0;
  private readonly factor: number[] = [1, 1];
  /** Per kind: `cut` at the last shortage check and the day of the last notification (saved: see UtilityMemory). */
  private lastCut: number[] = [0, 0];
  private lastNotifyDay: number[] = [-1, -1];

  private g: RoadNetworks | null = null;
  private search: HopSearch | null = null;
  /** Relabel at the next read; `full`: and keep nothing. */
  private stale = true;
  private full = true;
  /** Road pieces written, buildings changed, and the access pieces they had, since the graph went stale. */
  private readonly touched = new Set<number>();
  private readonly changed = new Set<number>();
  private readonly changedAccess: number[] = [];

  private users = new Map<number, User>();
  private noNet = new Set<number>();
  private sources = new Map<number, Source>();
  private members: Set<number>[] = [];
  private ks: KindState[] = [kindState(0, 0), kindState(0, 0)];
  private readonly demandTotal = [0, 0];
  private readonly facilityCount = [0, 0];
  private readonly upkeep = [0, 0];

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

  /** Recompute everything at the next read. */
  invalidate(): void {
    this.stale = true;
    this.full = true;
  }

  /**
   * Output multiplier of every facility of `kind` (the economy task drives it from the service
   * budget). Not saved: its owner must apply it again after a load, before any read.
   */
  setFactor(kind: UtilityKind, f: number): void {
    const k = KIND_INDEX[kind];
    if (this.factor[k] === f) return;
    this.factor[k] = f;
    if (this.stale) return; // the relabelling computes outputs with the new factor (and keeps no network whose output changed)
    const s = this.ks[k];
    const delta = new Map<number, number>();
    for (const src of this.sources.values()) {
      if (src.kind !== k) continue;
      const out = this.outputOf(src.def, src.level);
      if (src.net >= 0 && out !== src.out) delta.set(src.net, (delta.get(src.net) ?? 0) + out - src.out);
      src.out = out;
    }
    for (const [n, dm] of delta) {
      s.made[n] += dm;
      if (s.dirty[n]) continue;
      if (s.order[n] && s.made[n] > 0) { s.spare[n] += dm; this.refit(k, n); } // same order, a new cut point
      else if (!s.order[n] && s.cut[n] === 0 && s.spare[n] + dm >= 0) s.spare[n] += dm; // everyone still served
      else s.dirty[n] = 1;
    }
  }

  powered(buildingId: number): boolean {
    return this.supplied(0, buildingId);
  }

  watered(buildingId: number): boolean {
    return this.supplied(1, buildingId);
  }

  totals(kind: UtilityKind): Totals {
    const k = KIND_INDEX[kind];
    const s = this.settle(k);
    let made = 0, served = 0, cut = this.noNet.size;
    for (let n = 0; n < this.members.length; n++) { made += s.made[n]; served += s.served[n]; cut += s.cut[n]; }
    return { made: made / UNIT, demand: this.demandTotal[k] / UNIT, served, cut, facilities: this.facilityCount[k], upkeepWeekly: this.upkeep[k] };
  }

  /**
   * The shortage notification, run once per game hour by the Sim (Sim.stepUtilities; never from a
   * read): when `cut` of a kind went from 0 at the previous check to more now,
   * `notify.<kind>.short` (params { n }, at the lowest id among the first building cut in each
   * network's serving order and the buildings without access), at most once per
   * game day per kind. It may recompute dirty networks, so its result and the tick it fires on
   * depend only on the simulation, never on what the host reads in between.
   */
  checkShortage(day: number, emit: (e: SimEvent) => void): void {
    UTILITY_KINDS.forEach((kind, k) => {
      const cut = this.totals(kind).cut, before = this.lastCut[k];
      this.lastCut[k] = cut;
      if (before !== 0 || cut === 0 || this.lastNotifyDay[k] === day) return;
      this.lastNotifyDay[k] = day;
      const at = this.world.buildings.get(this.firstCut(k));
      emit({ t: 'notify', key: `notify.${kind}.short`, params: { n: cut }, level: 'warn', ...(at ? { x: at.x, z: at.z } : {}) });
    });
  }

  // ---- change reports (UtilityRecorder) ----

  /** A road piece was added, removed or reconnected. */
  roadChanged(key: number): void {
    if (!this.full) this.touched.add(key); // a full reset keeps nothing anyway
    this.stale = true;
  }

  /** A building record changes from `prev` to `next` (either may be absent); called before the write. */
  buildingChanged(prev: Building | undefined, next: Building | undefined): void {
    const pf = prev && FACILITY_BY_ID.get(prev.def), nf = next && FACILITY_BY_ID.get(next.def);
    const pd = prev?.state === 'active' ? DEF_DEMAND.get(prev.def) : undefined;
    const nd = next?.state === 'active' ? DEF_DEMAND.get(next.def) : undefined;
    if (!pf && !nf && !pd && !nd) return; // no demand and no output before or after
    if (this.stale) {
      if (this.full) return; // a full reset keeps nothing anyway
      this.changed.add((prev ?? next)!.id);
      if (prev) this.changedAccess.push(prev.access);
      return;
    }
    if (pf) this.dropSource(prev!.id);
    if (pd) this.dropUser(prev!.id);
    if (nf) this.addSource(next!, nf, true);
    if (nd) this.addUser(next!, nd, true);
  }

  // ---- internals ----

  private outputOf(def: FacilityDef, level: number): number {
    return Math.round(facilityOutput(def, level) * this.factor[KIND_INDEX[def.kind]] * UNIT);
  }

  private supplied(k: number, id: number): boolean {
    const b = this.world.buildings.get(id);
    if (!b || !DEF_DEMAND.has(b.def)) return false; // unknown, or a facility
    this.relabel();
    const s = this.ks[k];
    if (b.state === 'active') {
      const u = this.users.get(id);
      if (!u || u.net < 0) return false;
      if (s.dirty[u.net]) this.recompute(k, u.net);
      return (u.bits & (1 << k)) !== 0;
    }
    // No demand now (under construction, abandoned): could its network serve it as the city would
    // bring it back, with the access the city would use and the def it would get (level 1)?
    const n = this.g ? netOf(this.g, currentAccess(this.world, b)) : -1;
    if (n < 0) return false;
    if (s.dirty[n]) this.recompute(k, n);
    return s.spare[n] >= DEF_DEMAND.get(reoccupiedDefId(b))![k];
  }

  /** Recomputes every dirty network of kind `k`. */
  private settle(k: number): KindState {
    this.relabel();
    const s = this.ks[k];
    for (let n = 0; n < this.members.length; n++) if (s.dirty[n]) this.recompute(k, n);
    return s;
  }

  /** Where the shortage notification points (see checkShortage; call after settle). */
  private firstCut(k: number): number {
    let best = 0;
    for (const id of this.noNet) if (!best || id < best) best = id;
    for (const id of this.ks[k].minCut) if (id && (!best || id < best)) best = id;
    return best;
  }

  private addUser(b: Building, d: readonly number[], incremental: boolean, bits = 0): void {
    const net = this.g ? netOf(this.g, b.access) : -1;
    const u: User = { id: b.id, net, access: b.access, d, bits, rank: [0, 0] };
    this.users.set(b.id, u);
    for (let k = 0; k < KINDS; k++) this.demandTotal[k] += d[k];
    if (net < 0) { this.noNet.add(b.id); return; }
    this.members[net].add(b.id);
    for (let k = 0; k < KINDS; k++) {
      const s = this.ks[k];
      s.need[net] += d[k];
      if (!incremental || s.dirty[net]) continue;
      if (s.order[net]) { // its place in the serving order decides
        u.rank[k] = s.dist[this.g!.index.get(u.access)!];
        this.insert(k, net, u);
      } else if (s.cut[net] === 0 && s.spare[net] >= d[k]) { // everyone served, and it fits
        s.spare[net] -= d[k];
        s.served[net]++;
        u.bits |= 1 << k;
      } else if (s.made[net] === 0 && d[k] > 0) { // no output: everyone cut, first in id order
        s.cut[net]++;
        if (!s.minCut[net] || b.id < s.minCut[net]) s.minCut[net] = b.id;
      } else {
        s.dirty[net] = 1;
      }
    }
  }

  private dropUser(id: number): void {
    const u = this.users.get(id);
    if (!u) return;
    this.users.delete(id);
    for (let k = 0; k < KINDS; k++) this.demandTotal[k] -= u.d[k];
    if (u.net < 0) { this.noNet.delete(id); return; }
    this.members[u.net].delete(id);
    for (let k = 0; k < KINDS; k++) {
      const s = this.ks[k];
      s.need[u.net] -= u.d[k];
      if (s.dirty[u.net]) continue;
      if (s.order[u.net]) this.remove(k, u.net, u);
      else if (s.cut[u.net] === 0) { s.spare[u.net] += u.d[k]; s.served[u.net]--; } // everyone was served
      else if (s.made[u.net] === 0 && u.d[k] > 0 && s.minCut[u.net] !== id) s.cut[u.net]--; // no output: everyone cut
      else s.dirty[u.net] = 1;
    }
  }

  /** Puts `u` (rank set) into the serving order of network `n`: served if it comes before the cut point and fits, pushing the farthest out. */
  private insert(k: number, n: number, u: User): void {
    const s = this.ks[k], ord = s.order[n]!, bit = 1 << k;
    const p = lowerBound(k, ord, u);
    ord.splice(p, 0, u);
    let c = s.served[n];
    if (p <= c) {
      c++;
      s.spare[n] -= u.d[k];
      u.bits |= bit;
      while (s.spare[n] < 0) { // the farthest served no longer fit
        const v = ord[--c];
        s.spare[n] += v.d[k];
        v.bits &= ~bit;
      }
    }
    s.served[n] = c;
    this.cutPoint(k, n);
  }

  /** Takes `u` out of the serving order of network `n`; what it frees lets the next cut ones in, in order. */
  private remove(k: number, n: number, u: User): void {
    const s = this.ks[k], ord = s.order[n]!;
    const p = lowerBound(k, ord, u);
    ord.splice(p, 1);
    if (p < s.served[n]) { s.served[n]--; s.spare[n] += u.d[k]; }
    if (p <= s.served[n]) this.refit(k, n);
    else this.cutPoint(k, n);
  }

  /** Moves the cut point of a network with an order until the served prefix is the longest that fits `spare`. */
  private refit(k: number, n: number): void {
    const s = this.ks[k], ord = s.order[n]!, bit = 1 << k;
    let c = s.served[n];
    while (s.spare[n] < 0) { const v = ord[--c]; s.spare[n] += v.d[k]; v.bits &= ~bit; }
    while (c < ord.length && ord[c].d[k] <= s.spare[n]) { const v = ord[c++]; s.spare[n] -= v.d[k]; v.bits |= bit; }
    s.served[n] = c;
    this.cutPoint(k, n);
  }

  private cutPoint(k: number, n: number): void {
    const s = this.ks[k], ord = s.order[n]!, c = s.served[n];
    s.cut[n] = ord.length - c;
    s.minCut[n] = c < ord.length ? ord[c].id : 0;
  }

  private addSource(b: Building, def: FacilityDef, incremental: boolean): void {
    const k = KIND_INDEX[def.kind];
    const level = this.world.height[tileIdx(b.x, b.z)];
    const src: Source = { net: this.g ? netOf(this.g, b.access) : -1, access: b.access, kind: k, def, level, out: this.outputOf(def, level) };
    this.sources.set(b.id, src);
    this.facilityCount[k]++;
    this.upkeep[k] += def.upkeepWeekly;
    if (src.net < 0) return;
    const s = this.ks[k], n = src.net;
    s.made[n] += src.out;
    if (!incremental || s.dirty[n]) return;
    // Everyone served stays served with more output; the distances change, so the order is dropped.
    if (s.cut[n] === 0) { s.spare[n] += src.out; s.order[n] = null; } else s.dirty[n] = 1;
  }

  private dropSource(id: number): void {
    const src = this.sources.get(id);
    if (!src) return;
    this.sources.delete(id);
    this.facilityCount[src.kind]--;
    this.upkeep[src.kind] -= src.def.upkeepWeekly;
    if (src.net < 0) return;
    const s = this.ks[src.kind], n = src.net;
    s.made[n] -= src.out;
    if (s.dirty[n]) return;
    if (s.cut[n] === 0 && s.spare[n] >= src.out) { s.spare[n] -= src.out; s.order[n] = null; } else s.dirty[n] = 1;
  }

  /**
   * After road writes (or a full reset): relabels the networks and rebuilds the per-network sums.
   * A network made of exactly the pieces of one old network, none of them written, with no changed
   * building or facility and the same output and demand of the kind, keeps that network's served
   * numbers for the kind (not its order: the piece indices changed); every other network is dirty.
   */
  private relabel(): void {
    if (!this.stale) return;
    this.rebuilds++;
    const w = this.world, old = this.g, oldKs = this.ks, oldUsers = this.users;
    const g = buildNetworks(w);
    const keep = new Int32Array(g.count).fill(-2); // −2 undecided, −1 dirty, else the old network
    if (old && !this.full) {
      for (const [key, i] of g.index) {
        const N = g.net[i];
        if (keep[N] === -1) continue;
        const oi = old.index.get(key);
        const O = oi === undefined || this.touched.has(key) ? -1 : old.net[oi];
        keep[N] = O < 0 || (keep[N] !== -2 && keep[N] !== O) ? -1 : O;
      }
      for (let N = 0; N < g.count; N++) if (keep[N] >= 0 && g.size[N] !== old.size[keep[N]]) keep[N] = -1;
    } else {
      keep.fill(-1);
    }
    this.g = g;
    this.search = new HopSearch(g);
    this.users = new Map();
    this.noNet = new Set();
    this.sources = new Map();
    this.members = Array.from({ length: g.count }, () => new Set<number>());
    this.ks = UTILITY_KINDS.map(() => kindState(g.count, g.net.length));
    this.demandTotal.fill(0); this.facilityCount.fill(0); this.upkeep.fill(0);
    for (const b of w.buildings.values()) {
      const fac = FACILITY_BY_ID.get(b.def);
      if (fac) { this.addSource(b, fac, false); continue; }
      const d = b.state === 'active' ? DEF_DEMAND.get(b.def) : undefined;
      if (d) this.addUser(b, d, false, oldUsers.get(b.id)?.bits ?? 0);
    }
    for (let N = 0; N < g.count; N++) {
      const O = keep[N];
      if (O < 0) continue;
      for (let k = 0; k < KINDS; k++) {
        const a = oldKs[k], s = this.ks[k];
        if (a.dirty[O] || a.made[O] !== s.made[N] || a.need[O] !== s.need[N]) continue;
        s.spare[N] = a.spare[O]; s.served[N] = a.served[O]; s.cut[N] = a.cut[O]; s.minCut[N] = a.minCut[O];
        s.dirty[N] = 0;
      }
    }
    const dirty = (key: number) => {
      const n = netOf(g, key);
      if (n >= 0) for (const s of this.ks) s.dirty[n] = 1;
    };
    for (const id of this.changed) { const b = w.buildings.get(id); if (b) dirty(b.access); }
    for (const key of this.changedAccess) dirty(key);
    this.touched.clear(); this.changed.clear(); this.changedAccess.length = 0;
    this.stale = false;
    this.full = false;
  }

  /** Serves network `n` for kind `k` from scratch (the rule in the header) and keeps its serving order. */
  private recompute(k: number, n: number): void {
    this.recomputes++;
    const s = this.ks[k], bit = 1 << k, g = this.g!;
    const list: User[] = [];
    for (const id of this.members[n]) { const u = this.users.get(id)!; u.bits &= ~bit; list.push(u); }
    if (s.made[n] > 0) { // nearest first: hops from the access pieces of the kind's facilities in the network
      const from: number[] = [];
      for (const src of this.sources.values()) if (src.kind === k && src.net === n) from.push(g.index.get(src.access)!);
      this.search!.hopsInto(from, s.dist);
      for (const u of list) u.rank[k] = s.dist[g.index.get(u.access)!];
      list.sort((a, b) => before(k, a, b));
      s.order[n] = list;
    } else { // no output: id order
      list.sort((a, b) => a.id - b.id);
      s.order[n] = null;
    }
    let left = s.made[n], i = 0;
    for (; i < list.length && list[i].d[k] <= left; i++) { left -= list[i].d[k]; list[i].bits |= bit; }
    s.spare[n] = left; s.served[n] = i; s.cut[n] = list.length - i; s.minCut[n] = i < list.length ? list[i].id : 0; s.dirty[n] = 0;
  }
}

/** Whether a road piece change can change networks (anything but traffic control and exits). */
const reconnects = (a: RoadPiece | undefined, b: RoadPiece) =>
  !a || a.conn !== b.conn || a.ramp !== b.ramp || a.rampDir !== b.rampDir || a.type !== b.type;

/** Whether a building change can change supply (construction progress alone cannot). */
const resupplies = (a: Building | undefined, b: Building) =>
  !a || a.state !== b.state || a.def !== b.def || a.access !== b.access || a.x !== b.x || a.z !== b.z || a.rot !== b.rot;

/** The Sim's recorder: a CityRecorder that reports to the utilities every write that can change their result. */
export class UtilityRecorder extends CityRecorder {
  constructor(private readonly uw: World, private readonly utilities: Utilities) {
    super(uw);
  }

  override setLayer(name: LayerName, idx: number, val: number): void {
    if (name === 'height' && this.uw.height[idx] !== val) this.utilities.invalidate();
    super.setLayer(name, idx, val);
  }

  override setRoad(p: RoadPiece): void {
    const key = roadKey(p.idx, p.q);
    if (reconnects(this.uw.roads.get(key), p)) this.utilities.roadChanged(key);
    super.setRoad(p);
  }

  override delRoad(key: number): void {
    if (this.uw.roads.has(key)) this.utilities.roadChanged(key);
    super.delRoad(key);
  }

  override setBuilding(b: Building): void {
    const prev = this.uw.buildings.get(b.id);
    if (resupplies(prev, b)) this.utilities.buildingChanged(prev, b);
    super.setBuilding(b);
  }

  override delBuilding(id: number): void {
    const prev = this.uw.buildings.get(id);
    if (prev) this.utilities.buildingChanged(prev, undefined);
    super.delBuilding(id);
  }
}
