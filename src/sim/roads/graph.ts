// The road graph vehicles route on: every road piece gets a dense slot, and every (slot, heading)
// pair knows which moves are legal and what they cost. Rebuilt in full or incrementally from the
// keys a road delta touched. Pure and deterministic: slots follow ascending roadKey on a full
// rebuild and reuse the lowest free slot afterwards; nothing iterates a Map in insertion order.
//
// Vocabulary: a vehicle's heading is the Dir it travels towards. Entering a piece with heading h
// means coming in through its opposite(h) side. Leaving with heading d means leaving through side d.
//
// Move rules (from the piece's state, never re-derived from its type):
// - leaving through d needs canExit(piece, d) and a connected neighbour (roadNeighbour);
// - entering a piece P through side s needs another exit (P.exits without s) or P to be a true dead
//   end (one conn bit), so no route ever drives into a one-way end against its flow;
// - a U-turn (d = opposite(heading)) only on a dead end; at a trip start every exit is allowed.
//
// Move cost in seconds, by the piece being LEFT (type, speed = ROADS[type].speed, ramp):
//   free-flow time: straight move or trip start: 1 / speed; turn of kind k (right, left, U-turn):
//     max(1 / speed, laneLength(type, heading, d, lane) / min(speed, TURN_SPEED[k])) + TURN_PENALTY_S[k]
//     with the lane on the turn's side (one-way roads: left lane for left turns, right lane otherwise;
//     two-way roads: their single lane per direction),
//     (turn caps and penalties are data in content/roads.ts, shared with the vehicle simulation),
//     so every turn costs more than a straight tile and routes do not zigzag to cut corners;
//   × 1.15 on gentle and × 1.4 on steep ramps (× 2 again for trucks on steep ramps);
//   × (1 + congestion[slot × 4 + d]) with congestion clamped to [0, 4] (service vehicles ignore it).
import type { World } from '../world';
import * as T from '../types';
import { roadKey, tileIdx, tileX, tileZ, type Dir, type RoadTypeId } from '../types';
import { ROADS, TURN_PENALTY_S, TURN_SPEED } from '../../content/roads';
import { laneLength } from '../traffic/lanes';
import { canExit, roadNeighbour } from './network';

const { DX, DZ, MAP_H, MAP_W, MAX_Q } = T;
/** Every possible roadKey is below this. */
/** Number of possible roadKeys (65,536 tiles × the road heights). */
export const KEY_SPACE = 65536 * (MAX_Q + 1);

export type VehicleClass = 'car' | 'truck' | 'service';
export interface GraphNeighbor { key: number; dir: Dir; cost: number }

/** Road types by graph type index. */
export const GRAPH_TYPES: readonly RoadTypeId[] = ['dirt', 'street', 'oneway', 'highway'];
const TYPE_INDEX: Record<RoadTypeId, number> = { dirt: 0, street: 1, oneway: 2, highway: 3 };
/** Cost multiplier by ramp (0 flat, 1 gentle, 2 steep), for everyone. */
const RAMP_MULT = [1, 1.15, 1.4];
/** Extra multiplier for trucks on steep ramps. */
const TRUCK_STEEP_MULT = 2;
/** Congestion values are clamped to [0, MAX_CONGESTION]. */
export const MAX_CONGESTION = 4;
/** Entry-heading row of a trip start (no heading yet): every exit counts as a straight move. */
export const START_ROW = 4;

/** Free-flow time in seconds of a flat move through a `type` tile; entry START_ROW = trip start. */
function freeMoveTime(type: RoadTypeId, entry: number, exit: Dir): number {
  const speed = ROADS[type].speed;
  const turn = entry === START_ROW ? 0 : (exit - entry) & 3; // 0 straight, 1 right, 2 U-turn, 3 left
  if (turn === 0) return 1 / speed;
  const kind = turn === 1 ? 'right' : turn === 3 ? 'left' : 'uturn';
  // On the lane on the turn's side: the left lane (0) for left turns, the right (last) lane for right
  // turns and U-turns. Two-way roads have one lane per direction, so this is lane 0 for them.
  const lane = kind === 'left' ? 0 : ROADS[type].laneOffsets.length - 1;
  const len = laneLength(type, entry as Dir, exit, lane);
  return Math.max(1 / speed, len / Math.min(speed, TURN_SPEED[kind])) + TURN_PENALTY_S[kind];
}

/**
 * MOVE_TIME[(typeIndex × 5 + entry) × 4 + exit]: free-flow seconds of a flat move through a tile of
 * that type, entry = heading 0..3 or START_ROW (trip start). The one place move times come from.
 */
export const MOVE_TIME = new Float64Array(GRAPH_TYPES.length * 5 * 4);
let minStep = Infinity;
GRAPH_TYPES.forEach((type, t) => {
  for (let e = 0; e < 5; e++) {
    for (let d = 0; d < 4; d++) {
      const time = freeMoveTime(type, e, d as Dir);
      MOVE_TIME[(t * 5 + e) * 4 + d] = time;
      minStep = Math.min(minStep, time);
    }
  }
});
/**
 * The cheapest possible cost of one move (to an adjacent tile) anywhere, the minimum of MOVE_TIME
 * (multipliers are ≥ 1). Manhattan distance × this is an admissible, consistent A* heuristic.
 */
export const MIN_STEP_COST = minStep;

/** `only` values. */
export const ONLY_NONE = -1, ONLY_MANY = -2;

const popcount4 = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);

export class RoadGraph {
  readonly world: World;
  private ver = 0;
  private count = 0;
  private cap = 0;
  /** roadKey → slot, −1 when the key has no piece. */
  private readonly slotOfKey = new Int32Array(KEY_SPACE).fill(-1);
  /** Free slots below `count`, ascending. */
  private free: number[] = [];
  private compDirty = true;
  private comp = new Int32Array(0);
  private mark = new Uint32Array(0);
  private markGen = 0;

  // Per-slot tables, read by the path search. Replaced (not resized in place) when capacity grows,
  // so read them again after a rebuild. Callers must not write to them.
  /** roadKey of each slot, −1 for a free slot. */
  keys = new Int32Array(0);
  /** Tile x and z of each slot. */
  sx = new Int16Array(0);
  sz = new Int16Array(0);
  /** Graph type index (GRAPH_TYPES) of each slot. */
  typeIx = new Uint8Array(0);
  /** 1 when the piece has exactly one conn bit (a dead end: U-turns allowed). */
  dead = new Uint8Array(0);
  /** Ramp multiplier of each slot's move times, for cars/service and for trucks. */
  rampCar = new Float64Array(0);
  rampTruck = new Float64Array(0);
  /** next[slot × 4 + d]: slot reached by leaving through d, or −1 when that move is not allowed. */
  next = new Int32Array(0);
  /** link[slot × 4 + d]: slot connected through side d regardless of direction (roadNeighbour), or −1. */
  link = new Int32Array(0);
  /**
   * only[slot × 4 + heading]: for a vehicle that entered the slot with that heading, its sole legal
   * exit heading, ONLY_NONE when it has none, ONLY_MANY when it has a choice. Lets the search run
   * along straight stretches, bends and one-way runs without the heap.
   */
  only = new Int8Array(0);

  constructor(w: World) {
    this.world = w;
    this.rebuild();
  }

  /** Increases on every rebuild. */
  get version(): number { return this.ver; }
  /** One past the highest slot in use (free slots below it are possible). */
  get slotCount(): number { return this.count; }
  /** Allocated slots; per-slot arrays such as congestion need capacity × 4 entries. */
  get capacity(): number { return this.cap; }

  /** Slot of `key`, or −1 when the key has no piece. */
  slot(key: number): number {
    return key >= 0 && key < KEY_SPACE ? this.slotOfKey[key] : -1;
  }

  /** roadKey of `slot`, or −1 when the slot is free or out of range. */
  keyOf(slot: number): number {
    return slot >= 0 && slot < this.count ? this.keys[slot] : -1;
  }

  /**
   * Without arguments: a full rebuild that RE-ASSIGNS every slot (ascending key order), so per-slot
   * data kept elsewhere (congestion, vehicles' slots) must be re-mapped by key or reset afterwards.
   * With the keys a delta set or deleted: re-derives those pieces and every piece on the four tiles
   * beside them; slots of pieces that still exist do not change and new pieces take the lowest free
   * slots, in key order.
   */
  rebuild(changedKeys?: readonly number[]): void {
    if (changedKeys) this.rebuildSome(changedKeys);
    else this.rebuildAll();
    this.ver++;
    this.compDirty = true;
  }

  /**
   * Gives the graph a saved slot layout: `keys` (roadKey of each slot, −1 for a free one, as in
   * `keys.slice(0, slotCount)`) and `capacity` (as `capacity`), then re-derives every piece. Both
   * matter to a game that must run on identically after a load: slots order ties in the path search,
   * and the capacity decides at which edit the per-slot tables grow. Keys without a piece in the
   * world become free slots; pieces the layout lacks take the lowest free slots, as an edit gives
   * them. Throws on a layout that is not one (a key twice, or more slots than `capacity`).
   */
  restoreSlots(keys: ArrayLike<number>, capacity: number): void {
    if (!Number.isInteger(capacity) || capacity < keys.length || capacity > KEY_SPACE) throw new Error('restoreSlots: bad capacity');
    for (let s = 0; s < this.count; s++) if (this.keys[s] >= 0) this.slotOfKey[this.keys[s]] = -1;
    // Allocate exactly `capacity` slots (at least 64, as every graph has).
    this.cap = 0;
    this.keys = new Int32Array(0); this.sx = new Int16Array(0); this.sz = new Int16Array(0);
    this.typeIx = new Uint8Array(0); this.dead = new Uint8Array(0);
    this.rampCar = new Float64Array(0); this.rampTruck = new Float64Array(0);
    this.next = new Int32Array(0); this.link = new Int32Array(0); this.only = new Int8Array(0);
    this.mark = new Uint32Array(0); this.markGen = 0;
    this.ensureCapacity(capacity);
    const w = this.world, all: number[] = [];
    this.free = [];
    for (let s = 0; s < keys.length; s++) {
      const k = keys[s];
      if (k >= 0 && k < KEY_SPACE && this.slotOfKey[k] >= 0) {
        for (let r = 0; r < s; r++) if (this.keys[r] >= 0) this.slotOfKey[this.keys[r]] = -1;
        throw new Error('restoreSlots: a key twice');
      }
      if (k >= 0 && k < KEY_SPACE && w.roads.has(k)) { this.keys[s] = k; this.slotOfKey[k] = s; all.push(k); }
      else this.free.push(s);
    }
    this.count = keys.length;
    for (const k of w.roads.keys()) if (this.slotOfKey[k] < 0) all.push(k);
    this.rebuild(all);
  }

  private rebuildAll(): void {
    const w = this.world;
    for (let s = 0; s < this.count; s++) if (this.keys[s] >= 0) this.slotOfKey[this.keys[s]] = -1;
    const all = new Int32Array(w.roads.size);
    let n = 0;
    for (const k of w.roads.keys()) all[n++] = k;
    all.sort();
    this.ensureCapacity(n);
    this.free = [];
    this.count = n;
    for (let s = 0; s < n; s++) {
      this.keys[s] = all[s];
      this.slotOfKey[all[s]] = s;
    }
    for (let s = 0; s < n; s++) this.derive(s);
  }

  private rebuildSome(changedKeys: readonly number[]): void {
    const w = this.world;
    const changed = Array.from(new Set(changedKeys)).filter((k) => k >= 0 && k < KEY_SPACE).sort((a, b) => a - b);
    // Removed pieces free their slots first, so additions can take them.
    for (const k of changed) {
      const s = this.slotOfKey[k];
      if (s < 0 || w.roads.has(k)) continue;
      this.slotOfKey[k] = -1;
      this.keys[s] = -1;
      this.next.fill(-1, s * 4, s * 4 + 4);
      this.link.fill(-1, s * 4, s * 4 + 4);
      this.only.fill(ONLY_NONE, s * 4, s * 4 + 4);
      this.free.push(s);
    }
    this.free.sort((a, b) => a - b);
    for (const k of changed) {
      if (this.slotOfKey[k] >= 0 || !w.roads.has(k)) continue;
      let s: number;
      if (this.free.length) s = this.free.shift()!;
      else {
        s = this.count++;
        this.ensureCapacity(this.count);
      }
      this.keys[s] = k;
      this.slotOfKey[k] = s;
    }
    // Re-derive the changed pieces and every piece on the tiles beside them (their moves into a
    // changed piece depend on it), each once.
    if (++this.markGen === 0xffffffff) { this.mark.fill(0); this.markGen = 1; }
    const gen = this.markGen;
    const touch = (s: number) => {
      if (s < 0 || this.mark[s] === gen) return;
      this.mark[s] = gen;
      this.derive(s);
    };
    for (const k of changed) {
      touch(this.slotOfKey[k]);
      const idx = k % 65536, x = tileX(idx), z = tileZ(idx);
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const n = tileIdx(nx, nz);
        for (let q = 0; q <= MAX_Q; q++) touch(this.slotOfKey[roadKey(n, q)]);
      }
    }
  }

  /** Recomputes everything stored for slot `s` from its piece and its neighbours. */
  private derive(s: number): void {
    const w = this.world;
    const key = this.keys[s];
    const p = w.roads.get(key)!;
    const t = TYPE_INDEX[p.type];
    this.sx[s] = tileX(p.idx);
    this.sz[s] = tileZ(p.idx);
    this.typeIx[s] = t;
    this.dead[s] = popcount4(p.conn) === 1 ? 1 : 0;
    this.rampCar[s] = RAMP_MULT[p.ramp];
    this.rampTruck[s] = RAMP_MULT[p.ramp] * (p.ramp === 2 ? TRUCK_STEEP_MULT : 1);
    for (let d = 0; d < 4; d++) {
      const nk = roadNeighbour(w, key, d as Dir);
      const ns = nk < 0 ? -1 : this.slotOfKey[nk];
      this.link[s * 4 + d] = ns;
      let ok = ns >= 0 && canExit(p, d as Dir);
      if (ok) {
        // Entry rule: the neighbour must have a way on other than back through this side.
        const np = w.roads.get(nk)!;
        const back = 1 << ((d + 2) & 3);
        ok = (np.exits & ~back) !== 0 || popcount4(np.conn) === 1;
      }
      this.next[s * 4 + d] = ok ? ns : -1;
    }
    for (let e = 0; e < 4; e++) {
      let sole: number = ONLY_NONE;
      for (let d = 0; d < 4; d++) {
        if (!this.canMove(s, e as Dir, d as Dir)) continue;
        sole = sole === ONLY_NONE ? d : ONLY_MANY;
      }
      this.only[s * 4 + e] = sole;
    }
  }

  private ensureCapacity(n: number): void {
    if (n <= this.cap) return;
    const cap = Math.max(n, this.cap * 2, 64);
    const grow = <A extends Int32Array | Int16Array | Int8Array | Uint8Array | Float64Array | Uint32Array>(a: A, make: (len: number) => A, per: number, fill?: number): A => {
      const b = make(cap * per);
      if (fill !== undefined) b.fill(fill);
      b.set(a);
      return b;
    };
    this.keys = grow(this.keys, (l) => new Int32Array(l), 1, -1);
    this.sx = grow(this.sx, (l) => new Int16Array(l), 1);
    this.sz = grow(this.sz, (l) => new Int16Array(l), 1);
    this.typeIx = grow(this.typeIx, (l) => new Uint8Array(l), 1);
    this.dead = grow(this.dead, (l) => new Uint8Array(l), 1);
    this.rampCar = grow(this.rampCar, (l) => new Float64Array(l), 1);
    this.rampTruck = grow(this.rampTruck, (l) => new Float64Array(l), 1);
    this.next = grow(this.next, (l) => new Int32Array(l), 4, -1);
    this.link = grow(this.link, (l) => new Int32Array(l), 4, -1);
    this.only = grow(this.only, (l) => new Int8Array(l), 4, ONLY_NONE);
    this.mark = grow(this.mark, (l) => new Uint32Array(l), 1);
    this.comp = new Int32Array(cap);
    this.compDirty = true;
    this.cap = cap;
  }

  /** Whether a vehicle on `slot` that entered with heading `from` (−1: trip start) may leave with heading `d`. */
  canMove(slot: number, from: Dir | -1, d: Dir): boolean {
    return this.next[slot * 4 + d] >= 0 && (from < 0 || d !== ((from + 2) & 3) || this.dead[slot] === 1);
  }

  /** Cost in seconds of leaving `slot` with heading `d` after entering it with heading `from` (−1: trip start). */
  moveCost(slot: number, from: Dir | -1, d: Dir, vehicle: VehicleClass, congestion?: Float32Array | null): number {
    const time = MOVE_TIME[(this.typeIx[slot] * 5 + (from < 0 ? START_ROW : from)) * 4 + d];
    let c = time * (vehicle === 'truck' ? this.rampTruck[slot] : this.rampCar[slot]);
    if (congestion && vehicle !== 'service') {
      const x = congestion[slot * 4 + d];
      c *= 1 + (x > 0 ? (x < MAX_CONGESTION ? x : MAX_CONGESTION) : 0);
    }
    return c;
  }

  /**
   * Allocation-free neighbour list: writes the slot, heading and cost of every legal move out of
   * `slot` (entered with heading `from`, −1 at a trip start) in ascending heading order, returns the count.
   */
  neighborsInto(
    slot: number, from: Dir | -1, outSlot: Int32Array, outDir: Uint8Array, outCost: Float64Array,
    vehicle: VehicleClass = 'car', congestion?: Float32Array | null,
  ): number {
    let n = 0;
    for (let d = 0; d < 4; d++) {
      if (!this.canMove(slot, from, d as Dir)) continue;
      outSlot[n] = this.next[slot * 4 + d];
      outDir[n] = d;
      outCost[n] = this.moveCost(slot, from, d as Dir, vehicle, congestion);
      n++;
    }
    return n;
  }

  /** Legal moves out of `key` entered with heading `from` (−1: trip start), free-flow car costs. */
  neighbors(key: number, from: Dir | -1): GraphNeighbor[] {
    const s = this.slot(key);
    if (s < 0) return [];
    const ns = new Int32Array(4), nd = new Uint8Array(4), nc = new Float64Array(4);
    const n = this.neighborsInto(s, from, ns, nd, nc);
    const out: GraphNeighbor[] = [];
    for (let i = 0; i < n; i++) out.push({ key: this.keys[ns[i]], dir: nd[i] as Dir, cost: nc[i] });
    return out;
  }

  /**
   * Id of the weakly connected component of `key` (connections regardless of direction), or −1.
   * Two keys with different ids never have a route between them. Recomputed lazily after a rebuild.
   */
  component(key: number): number {
    const s = this.slot(key);
    if (s < 0) return -1;
    if (this.compDirty) this.computeComponents();
    return this.comp[s];
  }

  /** Union-find over link; each component's id is its lowest slot. */
  private computeComponents(): void {
    const parent = this.comp;
    const find = (a: number): number => {
      let r = a;
      while (parent[r] !== r) r = parent[r];
      while (parent[a] !== r) { const up = parent[a]; parent[a] = r; a = up; }
      return r;
    };
    for (let s = 0; s < this.count; s++) parent[s] = s;
    for (let s = 0; s < this.count; s++) {
      if (this.keys[s] < 0) continue;
      for (let d = 0; d < 4; d++) {
        const n = this.link[s * 4 + d];
        if (n < 0) continue;
        const a = find(s), b = find(n);
        if (a < b) parent[b] = a;
        else if (b < a) parent[a] = b;
      }
    }
    for (let s = 0; s < this.count; s++) parent[s] = find(s);
    this.compDirty = false;
  }
}
