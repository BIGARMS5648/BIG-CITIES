// Queues: the vehicles on one tile that entered it with the same heading in the same lane,
// ordered by position (no overtaking inside a queue). Queue index = slot × 8 + heading × 2 + lane.
// A doubly linked list through the vehicles (store.ahead / store.behind); head = front-most.
//
// Per queue also: `owner` — the vehicle whose front has crossed into the tile through this queue's
// entry but whose rear has not (or that is changing lanes out of it); nobody else may push its
// front across that entry meanwhile, which is what keeps merges and lane changes from overlapping —
// and `pend` — room at the entry promised to vehicles that hold a junction reservation ending here.
import type { VehicleStore } from './state';

export const queueOf = (slot: number, h: number, lane: number): number => (slot << 3) | (h << 1) | lane;

export class QueueIndex {
  cap = 0;
  head = new Int32Array(0);
  tail = new Int32Array(0);
  /** Vehicle index + 1 of the entry owner, 0 when free. */
  owner = new Int32Array(0);
  pend = new Float32Array(0);

  /** Sizes for `slots` road slots and clears everything. */
  reset(slots: number): void {
    const n = slots * 8;
    if (n !== this.cap) {
      this.cap = n;
      this.head = new Int32Array(n); this.tail = new Int32Array(n);
      this.owner = new Int32Array(n); this.pend = new Float32Array(n);
    }
    this.head.fill(-1); this.tail.fill(-1); this.owner.fill(0); this.pend.fill(0);
  }

  /** Appends vehicle i behind the current tail of q. */
  append(st: VehicleStore, q: number, i: number): void {
    const t = this.tail[q];
    st.queue[i] = q;
    st.ahead[i] = t;
    st.behind[i] = -1;
    if (t >= 0) st.behind[t] = i; else this.head[q] = i;
    this.tail[q] = i;
  }

  /** Inserts vehicle i into q at its place by position (larger s nearer the head). */
  insert(st: VehicleStore, q: number, i: number): void {
    let a = this.tail[q];
    while (a >= 0 && st.s[a] < st.s[i]) a = st.ahead[a];
    // i goes right behind a (or at the head when a < 0).
    const b = a >= 0 ? st.behind[a] : this.head[q];
    st.queue[i] = q;
    st.ahead[i] = a;
    st.behind[i] = b;
    if (a >= 0) st.behind[a] = i; else this.head[q] = i;
    if (b >= 0) st.ahead[b] = i; else this.tail[q] = i;
  }

  remove(st: VehicleStore, i: number): void {
    const q = st.queue[i];
    if (q < 0) return;
    const a = st.ahead[i], b = st.behind[i];
    if (a >= 0) st.behind[a] = b; else this.head[q] = b;
    if (b >= 0) st.ahead[b] = a; else this.tail[q] = a;
    st.queue[i] = -1;
    st.ahead[i] = -1;
    st.behind[i] = -1;
  }

  /** Releases every entry owned by vehicle i among queues a, b, c (−1 ignored). */
  release(i: number, q: number): void {
    if (q >= 0 && this.owner[q] === i + 1) this.owner[q] = 0;
  }
}
