// Vehicle state as a struct of typed arrays, one index per vehicle slot. Capacity doubles when it
// runs out; freed slots are reused lowest first (a min-heap), so the slot a new vehicle gets is a
// pure function of which slots are alive — after a load too.
//
// Id scheme: id = slot + generation × 2^16, generation 0..255 (bumped each time the slot is
// reused, wrapping at 256 so every id is an integer below 2^24 and survives the Float32 frame
// exactly). A stale id resolves to nothing unless its slot was reused 256 times since.
import type { TripSpec } from './types';

export const ID_SHIFT = 65536;
export const MAX_VEHICLES = ID_SHIFT;
/** nextLane / exitLane value: not decided yet. */
export const NO_LANE = 255;

// flags bits
export const F_REROUTE = 1;
/** Has stood at a stop sign long enough (cleared when it enters the junction). */
export const F_STOPPED = 2;
/** Re-routed once already during the current wait. */
export const F_WAIT_ROUTED = 4;
/** Braking harder than 2 tiles/s² this tick (frame flag). */
export const F_BRAKING = 8;

/** Held junction reservations per vehicle (a chain of up to MAX_CHAIN tiles). */
export const HOLDS = 6;

export class VehicleStore {
  cap = 0;
  /** One past the highest slot ever used. */
  hwm = 0;
  count = 0;
  private heap = new Int32Array(64);
  private heapN = 0;

  alive = new Uint8Array(0);
  gen = new Uint8Array(0);
  /** Current tile (roadKey) and its graph slot (refreshed after every rebuild). */
  key = new Int32Array(0);
  slot = new Int32Array(0);
  /** Heading when entering the current tile and when leaving it. */
  hin = new Uint8Array(0);
  hout = new Uint8Array(0);
  lane = new Uint8Array(0);
  /** Lane on the next tile once decided (NO_LANE: not yet). */
  nextLane = new Uint8Array(0);
  /** Lane offset the vehicle came from when it changed lanes at the last border, NaN when it did not. */
  fromOff = new Float32Array(0);
  /** Centre position along the current move, tiles. */
  s = new Float64Array(0);
  /** Length of the current move; the move ends at `end` (= len, or 0.5 on the last tile). */
  len = new Float64Array(0);
  end = new Float64Array(0);
  v = new Float32Array(0);
  model = new Uint8Array(0);
  /** 0 car, 1 truck, 2 service. */
  kind = new Uint8Array(0);
  vlen = new Float32Array(0);
  speedF = new Float32Array(0);
  /** Ticks since the vehicle last made STUCK_DISTANCE of progress, and the progress since. */
  stuck = new Uint16Array(0);
  stuckAcc = new Float32Array(0);
  /** Consecutive ticks standing still (speed < 0.05). */
  wait = new Uint16Array(0);
  /** Tick the vehicle first asked for the junction ahead (−1: not asking). */
  arrive = new Int32Array(0);
  /** Ticks standing at a stop line. */
  stopT = new Uint16Array(0);
  flags = new Uint8Array(0);
  spawnTick = new Int32Array(0);
  /** Tick the vehicle entered its current tile (for congestion). */
  enterTick = new Int32Array(0);
  /** Path (roadKeys) and the index of the current tile in it. */
  paths: Int32Array[] = [];
  pathLen = new Int32Array(0);
  pos = new Int32Array(0);
  trips: (TripSpec | null)[] = [];
  /** Junction holds: path index of each held junction tile (−1 free), and its movement code. */
  holdPos = new Int32Array(0);
  holdMove = new Uint8Array(0);
  /** Exit room reserved by the hold chain: path index of the exit tile (−1 none), its lane, the length, whether the old lane was reserved too. */
  exitPos = new Int32Array(0);
  exitLane = new Uint8Array(0);
  exitRoom = new Float32Array(0);
  exitOld = new Uint8Array(0);
  // Derived links (rebuilt by the index, never saved).
  /** Queue the vehicle is in, the vehicle ahead (larger s) and behind in it (−1 none). */
  queue = new Int32Array(0);
  ahead = new Int32Array(0);
  behind = new Int32Array(0);

  /** Allocates the lowest free slot; returns it. Throws past MAX_VEHICLES. */
  alloc(): number {
    let i: number;
    if (this.heapN > 0) i = this.popMin();
    else {
      if (this.hwm >= MAX_VEHICLES) throw new Error('VehicleStore: too many vehicles');
      if (this.hwm >= this.cap) this.grow(Math.max(64, this.cap * 2));
      i = this.hwm++;
    }
    this.alive[i] = 1;
    this.count++;
    return i;
  }

  free(i: number): void {
    this.alive[i] = 0;
    this.gen[i] = (this.gen[i] + 1) & 255;
    this.trips[i] = null;
    this.count--;
    this.pushFree(i);
  }

  /** Undoes the alloc() that returned i (the vehicle never existed: no generation bump). */
  unalloc(i: number): void {
    this.alive[i] = 0;
    this.trips[i] = null;
    this.count--;
    this.pushFree(i);
  }

  id(i: number): number {
    return i + this.gen[i] * ID_SHIFT;
  }

  /** Slot of a live vehicle id, or −1. */
  indexOf(id: number): number {
    if (!Number.isInteger(id) || id < 0) return -1;
    const i = id % ID_SHIFT, g = (id - i) / ID_SHIFT;
    return i < this.hwm && this.alive[i] === 1 && this.gen[i] === g ? i : -1;
  }

  /** Rebuilds the free heap from `alive` (after a load). */
  resetFree(): void {
    this.heapN = 0;
    this.count = 0;
    for (let i = 0; i < this.hwm; i++) {
      if (this.alive[i]) this.count++;
      else this.pushFree(i);
    }
  }

  ensure(n: number): void {
    if (n > this.cap) this.grow(Math.max(n, this.cap * 2, 64));
  }

  private grow(cap: number): void {
    const g = <A extends { length: number; set(a: ArrayLike<number>): void }>(a: A, make: new (n: number) => A, per = 1, fill?: number): A => {
      const b = new make(cap * per);
      if (fill !== undefined) (b as unknown as Int32Array).fill(fill);
      b.set(a as unknown as ArrayLike<number>);
      return b;
    };
    this.alive = g(this.alive, Uint8Array); this.gen = g(this.gen, Uint8Array);
    this.key = g(this.key, Int32Array); this.slot = g(this.slot, Int32Array);
    this.hin = g(this.hin, Uint8Array); this.hout = g(this.hout, Uint8Array);
    this.lane = g(this.lane, Uint8Array); this.nextLane = g(this.nextLane, Uint8Array);
    this.fromOff = g(this.fromOff, Float32Array);
    this.s = g(this.s, Float64Array); this.len = g(this.len, Float64Array); this.end = g(this.end, Float64Array);
    this.v = g(this.v, Float32Array);
    this.model = g(this.model, Uint8Array); this.kind = g(this.kind, Uint8Array);
    this.vlen = g(this.vlen, Float32Array); this.speedF = g(this.speedF, Float32Array);
    this.stuck = g(this.stuck, Uint16Array); this.stuckAcc = g(this.stuckAcc, Float32Array);
    this.wait = g(this.wait, Uint16Array); this.arrive = g(this.arrive, Int32Array);
    this.stopT = g(this.stopT, Uint16Array); this.flags = g(this.flags, Uint8Array);
    this.spawnTick = g(this.spawnTick, Int32Array); this.enterTick = g(this.enterTick, Int32Array);
    this.pathLen = g(this.pathLen, Int32Array); this.pos = g(this.pos, Int32Array);
    this.holdPos = g(this.holdPos, Int32Array, HOLDS, -1); this.holdMove = g(this.holdMove, Uint8Array, HOLDS);
    this.exitPos = g(this.exitPos, Int32Array, 1, -1); this.exitLane = g(this.exitLane, Uint8Array, 1, 255);
    this.exitRoom = g(this.exitRoom, Float32Array); this.exitOld = g(this.exitOld, Uint8Array);
    this.queue = g(this.queue, Int32Array, 1, -1); this.ahead = g(this.ahead, Int32Array, 1, -1);
    this.behind = g(this.behind, Int32Array, 1, -1);
    for (let i = this.paths.length; i < cap; i++) { this.paths.push(new Int32Array(0)); this.trips.push(null); }
    this.cap = cap;
    if (this.heap.length < cap) {
      const h = new Int32Array(cap);
      h.set(this.heap.subarray(0, this.heapN));
      this.heap = h;
    }
  }

  private pushFree(i: number): void {
    const h = this.heap;
    let k = this.heapN++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (h[p] <= i) break;
      h[k] = h[p];
      k = p;
    }
    h[k] = i;
  }

  private popMin(): number {
    const h = this.heap, top = h[0], last = h[--this.heapN];
    let k = 0;
    for (;;) {
      let c = 2 * k + 1;
      if (c >= this.heapN) break;
      if (c + 1 < this.heapN && h[c + 1] < h[c]) c++;
      if (h[c] >= last) break;
      h[k] = h[c];
      k = c;
    }
    h[k] = last;
    return top;
  }

  /** Stores `path` for vehicle i, reusing its buffer when large enough. */
  setPath(i: number, path: ArrayLike<number>, n = path.length): void {
    let buf = this.paths[i];
    if (buf.length < n) this.paths[i] = buf = new Int32Array(Math.max(n, 16));
    for (let k = 0; k < n; k++) buf[k] = path[k];
    this.pathLen[i] = n;
  }
}
