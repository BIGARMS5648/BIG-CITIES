// The state the vehicle simulation's modules share: vehicles, road facts, queues, junction holds,
// per-vehicle scratch for the current tick, and the small helpers several modules use (lane
// choice, free room in a queue, hold bookkeeping, detaching a vehicle). Traffic (vehicles.ts)
// extends it with the public API; motion.ts and intersections.ts work on it.
import type { World } from '../world';
import type { SimEvent } from '../protocol';
import type { RoadGraph } from '../roads/graph';
import { MAX_CHAIN, PATH_BUDGET } from '../../content/vehicles';
import { VehicleStore } from './state';
import * as S from './state';
import { RoadCache } from './roadCache';
import * as R from './roadCache';
import { QueueIndex } from './queues';
import * as Q from './queues';
import * as CF from './conflicts';
import type { TripSpec } from './types';
import { Congestion } from './congestion';
// Imported names copied into module constants: in tsx/vitest builds an imported binding is a
// getter call, which costs ~20 % in the per-vehicle loops.
const { HOLDS, NO_LANE } = S;
const { RC_RING, stepDir } = R;
const { queueOf } = Q;
const { codeLane } = CF;

/** Holders per junction tile. */
export const JH = 16;
/** Bit of a hold's movement code: the vehicle changes lanes inside the tile (also blocks its other lane). */
export const DUAL = 32;
/** A hold's movement code also carries the piece type it was granted on, from this bit up. */
export const TYPE_SHIFT = 6;
/** Room a queue with nobody in it offers, tiles. */
export const EMPTY_ROOM = 1;
/** Free room needed behind a vehicle at a junction exit, beyond its own length. */
export const ROOM_MARGIN = 0.3;
/** Room a lane change needs in the lane being left (its first part is still in it). */
export const OLD_LANE_ROOM = 0.75;
/** Tiles ahead a vehicle looks when it chooses its lane (time to change lanes before a turn). */
export const LANE_LOOKAHEAD = 6;

export class TrafficCore {
  readonly world: World;
  readonly graph: RoadGraph;
  readonly st = new VehicleStore();
  readonly rc = new RoadCache();
  readonly qi = new QueueIndex();
  /** Ticks stepped (signal phases read it; saved). */
  tick = 0;
  /** Junction holders: vehicle index and movement code per (slot × JH + k), count per slot. */
  jhV = new Int32Array(0);
  jhM = new Uint8Array(0);
  jhN = new Uint8Array(0);
  /** Per-vehicle scratch, valid during one step. */
  gapV = new Float64Array(0);
  gapL = new Float64Array(0);
  vcap = new Float64Array(0);
  reqK = new Int32Array(0);
  newV = new Float64Array(0);
  ds = new Float64Array(0);
  /** Per vehicle during a road change: lane offset and piece type before it (−1 none). */
  oldOff = new Float64Array(0);
  oldType = new Int16Array(0);
  /**
   * Per slot, before a road change: its roadKey, conflict table, exit lanes (RoadCache.exitIx) and
   * ring exit, to tell which junction moves changed shape (roadEdits.ts moveChanged).
   */
  oldKeys = new Int32Array(0);
  oldCtab = new Uint16Array(0);
  oldExitIx = new Int8Array(0);
  oldRingOut = new Int8Array(0);
  readonly cong = new Congestion();
  /** Scratch for closing a congestion window (capacity × 4). */
  waited = new Uint8Array(0);
  /** Path searches left this tick (spawns between ticks use what the last tick left). */
  budget = PATH_BUDGET;
  /** Trips with from === to, reported as arrived by the next step. */
  pendingArrived: TripSpec[] = [];
  arrivals: TripSpec[] = [];
  failures: TripSpec[] = [];
  /** Trips whose vehicle a road edit removed, not yet taken (Traffic.takeRemovals). */
  removals: TripSpec[] = [];
  /** Vehicles removed by road edits since the game began. */
  removedByEdit = 0;
  emit: (e: SimEvent) => void = () => {};

  constructor(w: World, g: RoadGraph) {
    this.world = w;
    this.graph = g;
  }

  /** Grows the per-vehicle scratch to the store's capacity. */
  ensureScratch(): void {
    const n = this.st.cap;
    if (this.gapV.length >= n) return;
    this.gapV = new Float64Array(n); this.gapL = new Float64Array(n); this.vcap = new Float64Array(n);
    this.reqK = new Int32Array(n); this.newV = new Float64Array(n); this.ds = new Float64Array(n);
    this.oldOff = new Float64Array(n); this.oldType = new Int16Array(n);
  }

  /** Sizes the per-slot holder arrays for the graph's capacity and clears them. */
  resetHolds(): void {
    const n = this.rc.cap;
    if (this.jhN.length !== n) {
      this.jhV = new Int32Array(n * JH); this.jhM = new Uint8Array(n * JH); this.jhN = new Uint8Array(n);
    }
    this.jhN.fill(0);
  }

  addHolder(slot: number, i: number, code: number): boolean {
    const n = this.jhN[slot];
    if (n >= JH) return false;
    this.jhV[slot * JH + n] = i;
    this.jhM[slot * JH + n] = code;
    this.jhN[slot] = n + 1;
    return true;
  }

  removeHolder(slot: number, i: number): void {
    const n = this.jhN[slot], b = slot * JH;
    for (let k = 0; k < n; k++) {
      if (this.jhV[b + k] !== i) continue;
      // Keep order (resolution is order-independent, but saves and hashes stay simple).
      for (let m = k; m + 1 < n; m++) { this.jhV[b + m] = this.jhV[b + m + 1]; this.jhM[b + m] = this.jhM[b + m + 1]; }
      this.jhN[slot] = n - 1;
      return;
    }
  }

  /** Whether vehicle i holds the junction at path index p. */
  holds(i: number, p: number): boolean {
    const b = i * HOLDS;
    for (let h = 0; h < HOLDS; h++) if (this.st.holdPos[b + h] === p) return true;
    return false;
  }

  /** Movement code vehicle i holds for path index p, or −1. */
  holdCode(i: number, p: number): number {
    const b = i * HOLDS;
    for (let h = 0; h < HOLDS; h++) if (this.st.holdPos[b + h] === p) return this.st.holdMove[b + h];
    return -1;
  }

  freeHolds(i: number): number {
    let n = 0;
    const b = i * HOLDS;
    for (let h = 0; h < HOLDS; h++) if (this.st.holdPos[b + h] < 0) n++;
    return n;
  }

  /** Room at the entry of queue q (to the tail's rear, or EMPTY_ROOM), less promised room. */
  freeAt(q: number): number {
    const t = this.qi.tail[q];
    const room = t >= 0 ? this.st.s[t] - this.st.vlen[t] * 0.5 : EMPTY_ROOM;
    return (room < EMPTY_ROOM ? room : EMPTY_ROOM) - this.qi.pend[q];
  }

  /** Whether any queue of slot ks other than q has a vehicle or an owned entry. */
  othersOn(ks: number, q: number): boolean {
    const qi = this.qi;
    for (let x = ks * 8; x < ks * 8 + 8; x++) if (x !== q && (qi.head[x] >= 0 || qi.owner[x] !== 0)) return true;
    return false;
  }

  /** Graph slot of path element k of vehicle i (−1 if the piece is gone). */
  pathSlot(i: number, k: number): number {
    return this.graph.slot(this.st.paths[i][k]);
  }

  /** Heading of the move out of path element k of vehicle i (straight on the last tile). */
  outDir(i: number, k: number): number {
    return this.outDirOn(this.st.paths[i], this.st.pathLen[i], k);
  }

  /**
   * Heading of the move out of element k of `path`: towards the next element; on the last tile
   * the way the piece leads on (round the bend of a two-way corner, else straight; on a junction
   * where going straight on is not a legal move, e.g. a T reached from its stem or straight on
   * against a one-way, a legal turn: right, else left).
   */
  outDirOn(path: ArrayLike<number>, n: number, k: number): number {
    if (k + 1 < n) return stepDir(path[k], path[k + 1]);
    const hin = stepDir(path[k - 1], path[k]), s = this.graph.slot(path[k]);
    if (s < 0) return hin;
    const conn = this.rc.conn[s], rest = conn & ~(1 << ((hin + 2) & 3));
    if (rest !== 0 && (rest & (rest - 1)) === 0 && conn !== 5 && conn !== 10) return 31 - Math.clz32(rest);
    if (!this.rc.isJunction(s) || this.graph.canMove(s, hin, hin)) return hin;
    for (const d of [(hin + 1) & 3, (hin + 3) & 3]) if ((conn & (1 << d)) !== 0 && this.graph.canMove(s, hin, d)) return d;
    return hin;
  }

  chooseLane(i: number, k: number, ks: number, hin: number, off: number): number {
    return this.chooseLaneOn(this.st.paths[i], this.st.pathLen[i], k, ks, hin, off);
  }

  /**
   * The lane to use on element k of `path` (slot `ks`, entered with heading `hin`) coming from
   * lane offset `off`, looking up to LANE_LOOKAHEAD tiles ahead: the first turn decides (right turn
   * → right lane, left → left: a left turn into a two-way street ends in its lane, lanes.ts; on a
   * roundabout ring the inner lane unless leaving within three tiles), and so does a plain one-lane
   * tile (the lane lining up with it); straight on, the lane with fewer vehicles queued in it up to
   * the next junction; on a tie the closest lane.
   */
  chooseLaneOn(path: ArrayLike<number>, n: number, k: number, ks: number, hin: number, off: number): number {
    const rc = this.rc, range = rc.laneRange(ks, hin);
    if ((range >> 1) === (range & 1)) return range & 1;
    const inherit = rc.inheritLane(ks, hin, off);
    const ring = (rc.flags[ks] & RC_RING) !== 0;
    let h = hin;
    for (let j = k; j < n && j < k + LANE_LOOKAHEAD; j++) {
      const hout = this.outDirOn(path, n, j);
      const turn = (hout - h) & 3;
      const sj = j === k ? ks : this.graph.slot(path[j]);
      if (sj < 0) break;
      if ((rc.flags[sj] & RC_RING) !== 0) {
        if (j >= k + 3) break;
        // On the ring only leaving counts (a right turn out through the arm side).
        if (turn === 1 && hout === rc.ringOut[sj]) return 1;
        h = hout;
        continue;
      }
      // A plain tile ahead with one lane (a one-way running on as a two-way street, no junction
      // between): line up with that lane, as the lane change onto it would cross the oncoming one.
      if (j > k && !rc.isJunction(sj)) {
        const r = rc.laneRange(sj, h);
        if ((r >> 1) === (r & 1)) return rc.inheritLane(ks, hin, rc.offset(sj, r & 1));
      }
      if (turn === 1 || turn === 2) return 1;
      if (turn === 3) return 0;
      h = hout;
    }
    if (ring) return 0;
    // Straight on: the shorter queue up to the next junction.
    let n0 = 0, n1 = 0;
    h = hin;
    for (let j = k; j < n && j < k + LANE_LOOKAHEAD; j++) {
      const sj = j === k ? ks : this.graph.slot(path[j]);
      if (sj < 0 || rc.isJunction(sj)) break;
      const r = rc.laneRange(sj, h);
      if ((r >> 1) === (r & 1)) break;
      n0 += this.queueLength(queueOf(sj, h, 0));
      n1 += this.queueLength(queueOf(sj, h, 1));
      h = this.outDirOn(path, n, j);
    }
    return n0 < n1 ? 0 : n1 < n0 ? 1 : inherit;
  }

  /** Vehicles in lane queue q. */
  private queueLength(q: number): number {
    let c = 0;
    for (let v = this.qi.head[q]; v >= 0; v = this.st.behind[v]) c++;
    return c;
  }

  /** Lane of vehicle i on path element k as far as known now (decided, held, or inherited). */
  laneAt(i: number, k: number, ks: number, hin: number, prevOff: number): number {
    const st = this.st;
    if (k === st.pos[i] + 1 && st.nextLane[i] !== NO_LANE) return st.nextLane[i];
    const c = this.holdCode(i, k);
    if (c >= 0) return codeLane(c);
    return this.rc.inheritLane(ks, hin, prevOff);
  }

  /** Releases every hold, promised room and queue entry of vehicle i and takes it out of its queue. */
  detach(i: number): void {
    const st = this.st, b = i * HOLDS;
    for (let h = 0; h < HOLDS; h++) {
      const p = st.holdPos[b + h];
      if (p < 0) continue;
      const s = this.pathSlot(i, p);
      if (s >= 0) this.removeHolder(s, i);
      st.holdPos[b + h] = -1;
    }
    this.releaseExit(i);
    const qi = this.qi;
    const own = i + 1;
    // Owned entries are always next to the vehicle: its queue, the next tile's, its old lane's.
    const q0 = st.queue[i];
    if (q0 >= 0) {
      for (let l = 0; l < 2; l++) { const q = (q0 & ~1) | l; if (qi.owner[q] === own) qi.owner[q] = 0; }
    }
    const k = st.pos[i] + 1;
    if (k < st.pathLen[i]) {
      const ns = this.pathSlot(i, k);
      if (ns >= 0) for (let l = 0; l < 2; l++) { const q = queueOf(ns, st.hout[i], l); if (qi.owner[q] === own) qi.owner[q] = 0; }
    }
    qi.remove(st, i);
  }

  /** Gives back the room promised at vehicle i's chain exit. */
  releaseExit(i: number): void {
    const st = this.st, e = st.exitPos[i];
    if (e < 0) return;
    const s = this.pathSlot(i, e);
    if (s >= 0) {
      const q = queueOf(s, stepDir(st.paths[i][e - 1], st.paths[i][e]), st.exitLane[i]);
      this.qi.pend[q] = Math.max(0, this.qi.pend[q] - st.exitRoom[i]);
    }
    st.exitPos[i] = -1;
  }

  /** Number of consecutive junction tiles a chain starting at path element k may reserve. */
  chainLength(i: number, k: number): number {
    const st = this.st, n = st.pathLen[i];
    let c = 0;
    const limit = Math.min(MAX_CHAIN, this.freeHolds(i));
    while (k + c < n && c < limit) {
      const s = this.pathSlot(i, k + c);
      if (s < 0 || !this.rc.isJunction(s)) break;
      c++;
    }
    return c;
  }
}
