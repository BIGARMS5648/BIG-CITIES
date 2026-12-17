// Congestion per (road slot, leaving heading), the path search's congestion input: index
// slot × 4 + heading. Every CONGESTION_TICKS, for each entry with completed traversals in the
// window c = clamp(average traversal ticks / free-flow ticks − 1, 0, 4); with vehicles that stood
// on it the whole window and none completed c = 4; else 0. Then value = 0.7 × old + 0.3 × c.
import { TICK_HZ } from '../protocol';
import { CONGESTION_TICKS } from '../../content/vehicles';
import { MAX_CONGESTION, type RoadGraph } from '../roads/graph';
import type { TrafficCore } from './core';
import { RC_RING } from './roadCache';

export class Congestion {
  /** The published values (Traffic.congestion). */
  values = new Float32Array(0);
  /** roadKey of each slot when `values` was last laid out (for re-mapping after a rebuild). */
  keys = new Int32Array(0);
  private ratio = new Float32Array(0);
  private done = new Uint16Array(0);
  windowStart = 0;

  /**
   * Re-lays the arrays out for the graph's current slots, carrying values and the open window's
   * samples over by roadKey: the layout (and the capacity) never changes what a piece remembers.
   */
  remap(g: RoadGraph): void {
    const old = this.values, oldKeys = this.keys, oldRatio = this.ratio, oldDone = this.done;
    const byKey = new Map<number, number>();
    for (let s = 0; s < oldKeys.length; s++) if (oldKeys[s] >= 0) byKey.set(oldKeys[s], s);
    const cap = g.capacity;
    this.values = new Float32Array(cap * 4);
    this.keys = new Int32Array(cap).fill(-1);
    this.ratio = new Float32Array(cap * 4);
    this.done = new Uint16Array(cap * 4);
    for (let s = 0; s < g.slotCount; s++) {
      const k = g.keys[s];
      this.keys[s] = k;
      const o = k >= 0 ? byKey.get(k) : undefined;
      if (o !== undefined) {
        for (let d = 0; d < 4; d++) {
          this.values[s * 4 + d] = old[o * 4 + d];
          this.ratio[s * 4 + d] = oldRatio[o * 4 + d];
          this.done[s * 4 + d] = oldDone[o * 4 + d];
        }
      }
    }
  }

  /** After an incremental graph rebuild (slots kept): clears the slots that changed hands. */
  update(g: RoadGraph): void {
    if (g.capacity !== this.keys.length) { this.remap(g); return; }
    for (let s = 0; s < g.slotCount; s++) {
      if (this.keys[s] === g.keys[s]) continue;
      this.keys[s] = g.keys[s];
      for (let d = 0; d < 4; d++) { this.values[s * 4 + d] = 0; this.ratio[s * 4 + d] = 0; this.done[s * 4 + d] = 0; }
    }
  }

  /** Saved form: per slot in key order, the key and its 4 values, window sums and counts. */
  exportState(): { keys: Int32Array; values: Float32Array; ratio: Float32Array; done: Uint16Array; windowStart: number } {
    const n = this.keys.length;
    return { keys: this.keys.slice(), values: this.values.slice(0, n * 4), ratio: this.ratio.slice(0, n * 4), done: this.done.slice(0, n * 4), windowStart: this.windowStart };
  }

  /** Restores exportState() output onto the current layout (call remap first), matching by key. */
  importState(s: { keys: Int32Array; values: Float32Array; ratio: Float32Array; done: Uint16Array; windowStart: number }): void {
    const at = new Map<number, number>();
    for (let k = 0; k < this.keys.length; k++) if (this.keys[k] >= 0) at.set(this.keys[k], k);
    for (let k = 0; k < s.keys.length; k++) {
      const slot = s.keys[k] >= 0 ? at.get(s.keys[k]) : undefined;
      if (slot === undefined) continue;
      for (let d = 0; d < 4; d++) {
        this.values[slot * 4 + d] = s.values[k * 4 + d];
        this.ratio[slot * 4 + d] = s.ratio[k * 4 + d];
        this.done[slot * 4 + d] = s.done[k * 4 + d];
      }
    }
    this.windowStart = s.windowStart;
  }

  /**
   * Feeds the state to a hash in key order (independent of the slot layout): every entry with a
   * value or window samples, then the window start. Entries with neither hash like absent ones.
   */
  hashInto(num: (v: number) => void): void {
    const order: number[] = [];
    for (let s = 0; s < this.keys.length; s++) {
      if (this.keys[s] < 0) continue;
      let any = false;
      for (let x = s * 4; x < s * 4 + 4; x++) if (this.values[x] !== 0 || this.done[x] !== 0 || this.ratio[x] !== 0) any = true;
      if (any) order.push(s);
    }
    order.sort((a, b) => this.keys[a] - this.keys[b]);
    for (const s of order) {
      num(this.keys[s]);
      for (let x = s * 4; x < s * 4 + 4; x++) { num(this.values[x]); num(this.ratio[x]); num(this.done[x]); }
    }
    num(this.windowStart);
  }

  note(slot: number, hout: number, ratio: number): void {
    const x = slot * 4 + hout;
    this.ratio[x] += ratio;
    if (this.done[x] < 65535) this.done[x]++;
  }

  /** Closes the current window at `tick`: `waited[x]` = 1 where a vehicle stood the whole window through. */
  close(tick: number, waited: Uint8Array): void {
    const v = this.values;
    for (let x = 0; x < v.length; x++) {
      let c = 0;
      if (this.done[x] > 0) {
        c = this.ratio[x] / this.done[x] - 1;
        c = c < 0 ? 0 : c > MAX_CONGESTION ? MAX_CONGESTION : c;
      } else if (waited[x]) c = MAX_CONGESTION;
      v[x] = 0.7 * v[x] + 0.3 * c;
    }
    this.ratio.fill(0);
    this.done.fill(0);
    this.windowStart = tick;
  }
}

/**
 * Records a completed traversal of `slot` (entered with hin, left with hout in `lane`, entered at
 * enterTick). Its free-flow time is the graph's move time, except on ring tiles: the graph prices
 * those as plain tiles (shorter lanes, turn penalties), so there it is the painted ring lane driven
 * at the move's speed cap (ringLanes.ts), which a lone car matches as it does the graph's elsewhere.
 */
export function noteTraversal(tr: TrafficCore, slot: number, hin: number, hout: number, lane: number, enterTick: number): void {
  const rc = tr.rc;
  const free = (rc.flags[slot] & RC_RING) !== 0
    ? (rc.moveLen(slot, hin, hout, lane) / rc.moveCap(slot, hin, hout)) * TICK_HZ
    : tr.graph.moveCost(slot, hin as 0, hout as 0, 'car', null) * TICK_HZ;
  tr.cong.note(slot, hout, free > 0 ? (tr.tick - enterTick) / free : 1);
}

/** Every CONGESTION_TICKS: closes the current window (then a new one starts). */
export function stepCongestion(tr: TrafficCore, waited: Uint8Array): void {
  if (tr.tick - tr.cong.windowStart < CONGESTION_TICKS) return;
  const st = tr.st, start = tr.cong.windowStart;
  waited.fill(0);
  for (let i = 0; i < st.hwm; i++) {
    if (st.alive[i] && st.enterTick[i] <= start) waited[st.slot[i] * 4 + st.hout[i]] = 1;
  }
  tr.cong.close(tr.tick, waited);
}
