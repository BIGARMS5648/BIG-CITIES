// Test support for the vehicle simulation (not used by the game): invariant checks every
// multi-vehicle test runs each tick, and a trip harness that keeps trips flowing and measures them.
import { FRAME_STRIDE, F_HEADING, F_ID, F_MODEL, F_X, TICK_HZ } from '../protocol';
import { HARD_GAP, VEHICLES } from '../../content/vehicles';
import type { RoadGraph } from '../roads/graph';
import { findPath, pathCost } from '../roads/path';
import type { World } from '../world';
import { SPAWN_ARRIVED, SPAWN_BUSY, Traffic, type TripSpec } from './vehicles';
import type { VehicleKind } from './types';

/** Shrink of the drawn boxes in the geometric check (curves make chords shorter than arcs). */
const SHRINK_LEN = 0.06, SHRINK_W = 0.85;

/**
 * No two vehicles overlap: in every queue consecutive vehicles keep ≥ HARD_GAP bumper to bumper,
 * and no two vehicle boxes (slightly shrunk) intersect on the map at the same height. Returns
 * a description of each violation (empty = fine).
 */
export function overlaps(t: Traffic): string[] {
  const out: string[] = [];
  const st = t.st;
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i]) continue;
    const a = st.ahead[i];
    if (a < 0) continue;
    const gap = st.s[a] - st.vlen[a] / 2 - (st.s[i] + st.vlen[i] / 2);
    if (gap < HARD_GAP - 1e-6) out.push(`queue gap ${gap.toFixed(3)} between ${st.id(i)} and ${st.id(a)}`);
  }
  const f = frame(t);
  const n = f.length / FRAME_STRIDE;
  // Bucket by tile for the pairwise box test.
  const cells = new Map<number, number[]>();
  for (let k = 0; k < n; k++) {
    const c = Math.floor(f[k * FRAME_STRIDE + F_X]) * 4096 + Math.floor(f[k * FRAME_STRIDE + F_X + 2]);
    (cells.get(c) ?? cells.set(c, []).get(c)!).push(k);
  }
  for (let k = 0; k < n; k++) {
    const x = f[k * FRAME_STRIDE + F_X], z = f[k * FRAME_STRIDE + F_X + 2];
    const cx = Math.floor(x), cz = Math.floor(z);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const m of cells.get((cx + dx) * 4096 + cz + dz) ?? []) {
        if (m <= k || !boxesOverlap(f, k, m)) continue;
        out.push(`boxes of ${f[k * FRAME_STRIDE + F_ID]} and ${f[m * FRAME_STRIDE + F_ID]} overlap at ${x.toFixed(2)},${z.toFixed(2)}`);
      }
    }
  }
  return out;
}

export function assertNoOverlap(t: Traffic): void {
  const o = overlaps(t);
  if (o.length) throw new Error(`overlap at tick ${t.tick}: ${o.slice(0, 5).join('; ')}`);
}

function boxesOverlap(f: Float32Array, a: number, b: number): boolean {
  const A = a * FRAME_STRIDE, B = b * FRAME_STRIDE;
  if (Math.abs(f[A + F_X + 1] - f[B + F_X + 1]) > 0.3) return false;
  const boxes = [A, B].map((o) => {
    const m = VEHICLES[f[o + F_MODEL]], h = f[o + F_HEADING];
    return { x: f[o + F_X], z: f[o + F_X + 2], fx: Math.sin(h), fz: -Math.cos(h), hl: (m.length - SHRINK_LEN) / 2, hw: (m.width * SHRINK_W) / 2 };
  });
  // Separating axis test over both boxes' axes.
  for (const p of boxes) {
    for (const [ax, az] of [[p.fx, p.fz], [-p.fz, p.fx]]) {
      let sep = true;
      const proj = (q: typeof p) => {
        const c = q.x * ax + q.z * az;
        const r = Math.abs(q.hl * (q.fx * ax + q.fz * az)) + Math.abs(q.hw * (-q.fz * ax + q.fx * az));
        return [c - r, c + r];
      };
      const [a0, a1] = proj(boxes[0]), [b0, b1] = proj(boxes[1]);
      sep = a1 < b0 || b1 < a0;
      if (sep) return false;
    }
  }
  return true;
}

export function frame(t: Traffic): Float32Array {
  const f = new Float32Array(t.count * FRAME_STRIDE);
  t.write(f);
  return f;
}

/** Every vehicle is finite and on an existing road piece; queues and counts agree. */
export function saneProblems(t: Traffic): string[] {
  const out: string[] = [];
  const f = frame(t);
  for (let k = 0; k < f.length; k++) if (!Number.isFinite(f[k])) { out.push(`non-finite frame value at ${k}`); break; }
  const st = t.st;
  let alive = 0;
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i]) continue;
    alive++;
    if (!t.world.roads.has(st.key[i])) out.push(`vehicle ${st.id(i)} on missing piece ${st.key[i]}`);
    if (t.graph.slot(st.key[i]) !== st.slot[i]) out.push(`vehicle ${st.id(i)} has a stale slot`);
    if (st.queue[i] < 0) out.push(`vehicle ${st.id(i)} is in no queue`);
    if (!Number.isFinite(st.s[i]) || !Number.isFinite(st.v[i])) out.push(`vehicle ${st.id(i)} motion not finite`);
  }
  if (alive !== t.count) out.push(`count ${t.count} != alive ${alive}`);
  return out;
}

export function assertSane(t: Traffic): void {
  const p = saneProblems(t);
  if (p.length) throw new Error(`insane at tick ${t.tick}: ${p.slice(0, 5).join('; ')}`);
}

export interface TripStats {
  started: number; arrived: number; failed: number; busyRetries: number;
  /** Trips whose vehicle a road edit removed (not failures). */
  removed: number;
  /** Per arrived trip: ticks taken and free-flow ticks. */
  times: number[]; free: number[];
  /** Longest a single vehicle stood still, ticks. */
  maxStill: number;
  /** flow() sampled every `sampleEvery` ticks. */
  flow: number[];
}

/**
 * Feeds trips into a Traffic: each origin has a FIFO of trips; every tick the head of each FIFO
 * tries to spawn (busy → next tick). Trip ids go in `origin` so arrivals can be matched.
 */
export class Harness {
  readonly traffic: Traffic;
  readonly stats: TripStats = { started: 0, arrived: 0, failed: 0, removed: 0, busyRetries: 0, times: [], free: [], maxStill: 0, flow: [] };
  private queues = new Map<number, TripSpec[]>();
  private started = new Map<number, { tick: number; free: number }>();
  private nextId = 1;
  sampleEvery = 100;
  /** Called after every tick (invariant checks). */
  check: ((t: Traffic) => void) | null = null;

  constructor(readonly w: World, readonly g: RoadGraph) {
    this.traffic = new Traffic(w, g);
  }

  add(from: number, to: number, kind: VehicleKind = 'car', model = 0): void {
    const trip: TripSpec = { from, to, kind, model, purpose: 'debug', origin: this.nextId++, dest: 0 };
    const q = this.queues.get(from) ?? this.queues.set(from, []).get(from)!;
    q.push(trip);
  }

  get pending(): number {
    let n = 0;
    for (const q of this.queues.values()) n += q.length;
    return n;
  }

  tick(): void {
    const t = this.traffic;
    for (const [, q] of [...this.queues].sort((a, b) => a[0] - b[0])) {
      if (!q.length) continue;
      const trip = q[0];
      const r = t.spawn(trip);
      if (r === SPAWN_BUSY) { this.stats.busyRetries++; continue; }
      q.shift();
      if (r < 0 && r !== SPAWN_ARRIVED) { this.stats.failed++; continue; }
      this.stats.started++;
      const p = findPath(this.g, trip.from, trip.to, { vehicle: trip.kind });
      this.started.set(trip.origin, { tick: t.tick, free: p ? pathCost(this.g, p, { vehicle: trip.kind }) * TICK_HZ : 0 });
    }
    t.step();
    for (const a of t.takeArrivals()) {
      const s = this.started.get(a.origin);
      this.stats.arrived++;
      if (s) { this.stats.times.push(t.tick - s.tick); this.stats.free.push(s.free); this.started.delete(a.origin); }
    }
    for (const f of t.takeFailures()) { this.stats.failed++; this.started.delete(f.origin); }
    for (const r of t.takeRemovals()) { this.stats.removed++; this.started.delete(r.origin); }
    const st = t.st;
    for (let i = 0; i < st.hwm; i++) if (st.alive[i] && st.wait[i] > this.stats.maxStill) this.stats.maxStill = st.wait[i];
    if (t.tick % this.sampleEvery === 0) this.stats.flow.push(t.flow());
    this.check?.(t);
  }

  /** Ticks until every queued trip has started and finished, or `limit` ticks. Returns ticks run. */
  runAll(limit: number): number {
    let n = 0;
    while (n < limit && (this.pending > 0 || this.traffic.count > 0)) { this.tick(); n++; }
    return n;
  }

  run(ticks: number): void {
    for (let k = 0; k < ticks; k++) this.tick();
  }
}

/** One line of trip numbers for reports. */
export function summary(s: TripStats): string {
  const ratio = s.times.map((t, k) => t / Math.max(1, s.free[k]));
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return `started ${s.started} arrived ${s.arrived} failed ${s.failed} removed ${s.removed} | trip ticks mean ${mean(s.times).toFixed(0)}`
    + ` (free ${mean(s.free).toFixed(0)}, ×${mean(ratio).toFixed(2)}) worst ${Math.max(0, ...s.times)}`
    + ` (×${Math.max(0, ...ratio).toFixed(2)}) | longest still ${s.maxStill} | flow ${s.flow.map((f) => f.toFixed(2)).join(' ')}`;
}

/**
 * Text picture of tiles [x0..x1] × [z0..z1], 3 × 3 characters per tile: road tiles `·`, junction
 * tiles `+` (`#` while reserved), no road blank; vehicles as `^ > v <` by heading (`*` stopped).
 */
export function asciiView(t: Traffic, x0: number, z0: number, x1: number, z1: number): string {
  const W = (x1 - x0 + 1) * 3, H = (z1 - z0 + 1) * 3;
  const grid = Array.from({ length: H }, () => Array<string>(W).fill(' '));
  for (const [key, p] of t.world.roads) {
    const x = (p.idx % 240) - x0, z = Math.floor(p.idx / 240) - z0;
    if (x < 0 || z < 0 || x > x1 - x0 || z > z1 - z0) continue;
    const s = t.graph.slot(key);
    const jn = t.rc.isJunction(s);
    const ch = jn ? (t.jhN[s] > 0 ? '#' : '+') : '·';
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) grid[z * 3 + b][x * 3 + a] = ch;
  }
  const f = frame(t);
  for (let k = 0; k < f.length; k += FRAME_STRIDE) {
    const gx = Math.floor((f[k + F_X] - x0) * 3), gz = Math.floor((f[k + F_X + 2] - z0) * 3);
    if (gx < 0 || gz < 0 || gx >= W || gz >= H) continue;
    const i = t.st.indexOf(f[k + F_ID]);
    const h = ((Math.round(f[k + F_HEADING] / (Math.PI / 2)) % 4) + 4) % 4;
    grid[gz][gx] = t.st.v[i] < 0.05 ? '*' : '^>v<'[h];
  }
  return grid.map((r) => r.join('')).join('\n');
}
