// Pairing and blending of two vehicle frames (FrameSnapshot data, FRAME_STRIDE floats per vehicle).
// Pure typed-array code: no three, no allocation after the first call that needs a bigger table.
//
// Frames are paired by vehicle id (the order of records changes as vehicles come and go). A pair is
// blended: position and pitch linearly, heading along the shortest arc. An id that is on one side only
// keeps that side's values: a new vehicle shows where it was born, a vanished one where it was last
// seen. A vehicle that moved further than JUMP between two frames (a re-spawn after a road edit, a
// frame that arrived after a long stall) is not slid across the map: it takes the newer state.
import * as proto from '../../sim/protocol';

// The layout constants as module-local consts: hot loops read them as plain values (an imported binding
// can be a property read on a module object, which costs several times the arithmetic around it).
const S = proto.FRAME_STRIDE;
const F_ID = proto.F_ID, F_X = proto.F_X, F_HEADING = proto.F_HEADING, F_PITCH = proto.F_PITCH, F_MODEL = proto.F_MODEL, F_FLAGS = proto.F_FLAGS;

/** Blends of vehicles further apart than this (tiles) between two frames are snapped. */
export const JUMP = 2;
const JUMP2 = JUMP * JUMP;
const TAU = Math.PI * 2;

/** `to` as seen from `from` along the shortest arc: from + wrap(to − from), wrap into (−π, π]. */
export function arcBetween(from: number, to: number, alpha: number): number {
  let d = to - from;
  // Headings are already in range almost always: the modulo (a slow fmod) is for the rare wrap only.
  if (d > Math.PI || d < -Math.PI) d -= TAU * Math.round(d / TAU);
  return from + d * alpha;
}

/** Which record of `prev` goes with each record of `next` (−1: none), and the records of `prev` nobody claimed. */
export class FramePairs {
  /** For record i of `next`: the matching record of `prev`, or −1. */
  prevOf = new Int32Array(0);
  /** Records of `prev` that have no partner in `next`, in `prev` order. */
  prevOnly = new Int32Array(0);
  prevOnlyCount = 0;
  nextCount = 0;
  private keys = new Int32Array(0);
  private vals = new Int32Array(0);
  private claimed = new Uint8Array(0);

  /** Pairs the two frames by id. O(prevCount + nextCount). */
  build(prev: Float32Array, prevCount: number, next: Float32Array, nextCount: number): void {
    if (this.prevOf.length < nextCount) this.prevOf = new Int32Array(Math.max(nextCount, this.prevOf.length * 2, 64));
    if (this.prevOnly.length < prevCount) this.prevOnly = new Int32Array(Math.max(prevCount, this.prevOnly.length * 2, 64));
    if (this.claimed.length < prevCount) this.claimed = new Uint8Array(Math.max(prevCount, this.claimed.length * 2, 64));
    let size = 64;
    while (size < prevCount * 2) size <<= 1;
    if (this.keys.length < size) {
      this.keys = new Int32Array(size);
      this.vals = new Int32Array(size);
    }
    const mask = size - 1, keys = this.keys, vals = this.vals;
    // Table of prev: key = id + 1 (0 = empty), value = record index.
    keys.fill(0, 0, size);
    for (let i = 0; i < prevCount; i++) {
      const id = prev[i * S + F_ID] | 0;
      let h = Math.imul(id, 0x9e3779b1) >>> 7 & mask;
      while (keys[h] !== 0) h = (h + 1) & mask;
      keys[h] = id + 1;
      vals[h] = i;
    }
    const claimed = this.claimed;
    claimed.fill(0, 0, prevCount);
    const prevOf = this.prevOf;
    for (let j = 0; j < nextCount; j++) {
      const id = next[j * S + F_ID] | 0;
      let h = Math.imul(id, 0x9e3779b1) >>> 7 & mask;
      let found = -1;
      while (keys[h] !== 0) {
        if (keys[h] === id + 1) {
          found = vals[h];
          break;
        }
        h = (h + 1) & mask;
      }
      prevOf[j] = found;
      if (found >= 0) claimed[found] = 1;
    }
    let n = 0;
    for (let i = 0; i < prevCount; i++) if (claimed[i] === 0) this.prevOnly[n++] = i;
    this.prevOnlyCount = n;
    this.nextCount = nextCount;
  }
}

/**
 * Blends record `j` of `next` with its partner `i` of `prev` (−1: none) at `alpha` into out[o..o+S).
 * Model and flags are the newer frame's. Allocation-free.
 */
export function blendRecord(prev: Float32Array, i: number, next: Float32Array, j: number, alpha: number, out: Float32Array, o: number): void {
  const n = j * S;
  if (i < 0) {
    for (let k = 0; k < S; k++) out[o + k] = next[n + k];
    return;
  }
  const p = i * S;
  const dx = next[n + F_X] - prev[p + F_X], dz = next[n + F_X + 2] - prev[p + F_X + 2], dy = next[n + F_X + 1] - prev[p + F_X + 1];
  if (dx * dx + dz * dz + dy * dy > JUMP2) {
    for (let k = 0; k < S; k++) out[o + k] = next[n + k];
    return;
  }
  out[o + F_ID] = next[n + F_ID];
  out[o + F_X] = prev[p + F_X] + dx * alpha;
  out[o + F_X + 1] = prev[p + F_X + 1] + dy * alpha;
  out[o + F_X + 2] = prev[p + F_X + 2] + dz * alpha;
  out[o + F_HEADING] = arcBetween(prev[p + F_HEADING], next[n + F_HEADING], alpha);
  out[o + F_PITCH] = prev[p + F_PITCH] + (next[n + F_PITCH] - prev[p + F_PITCH]) * alpha;
  out[o + F_MODEL] = next[n + F_MODEL];
  out[o + F_FLAGS] = next[n + F_FLAGS];
}

const shared = new FramePairs();

/**
 * Blends the frame `prev` into `next` at `alpha` (0 = prev, 1 = next) and writes one record per vehicle
 * of either frame into `out`: first the records of `next` in its order (blended where `prev` has the
 * id), then the vehicles only `prev` has, in its order. Returns the number of records written (`out`
 * must hold that many; at most prevCount + nextCount). `prevCount` / `nextCount` default to the
 * whole buffers; pass them when a buffer is longer than its frame.
 */
export function interpolate(
  prev: Float32Array, next: Float32Array, alpha: number, out: Float32Array,
  prevCount = Math.floor(prev.length / S), nextCount = Math.floor(next.length / S),
): number {
  shared.build(prev, prevCount, next, nextCount);
  const prevOf = shared.prevOf;
  for (let j = 0; j < nextCount; j++) blendRecord(prev, prevOf[j], next, j, alpha, out, j * S);
  const n = shared.prevOnlyCount;
  for (let k = 0; k < n; k++) {
    const o = (nextCount + k) * S, p = shared.prevOnly[k] * S;
    for (let f = 0; f < S; f++) out[o + f] = prev[p + f];
  }
  return nextCount + n;
}
