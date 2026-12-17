// Save, load and hash of the vehicle simulation. The saved state is every per-vehicle array up to
// the high-water mark (dead slots included, so ids and slot reuse continue identically), the paths,
// the trips and the congestion state keyed by roadKey; queues, holder lists, promised room and
// entry owners are derived and rebuilt on load (rebuild.ts) in the same order.
import { TRIP_PURPOSES, VEHICLES } from '../../content/vehicles';
import type { TrafficCore } from './core';
import { saveLayout } from './graphLayout';
import { F_REROUTE, HOLDS, NO_LANE } from './state';
import { KIND_INDEX, type TripSpec } from './types';

export interface TrafficState {
  tick: number;
  budget: number;
  hwm: number;
  alive: Uint8Array; gen: Uint8Array;
  key: Int32Array; hin: Uint8Array; hout: Uint8Array; lane: Uint8Array; nextLane: Uint8Array;
  fromOff: Float32Array; s: Float64Array; v: Float32Array; model: Uint8Array; kind: Uint8Array;
  stuck: Uint16Array; stuckAcc: Float32Array; wait: Uint16Array; arrive: Int32Array; stopT: Uint16Array;
  flags: Uint8Array; spawnTick: Int32Array; enterTick: Int32Array; pos: Int32Array; pathLen: Int32Array;
  holdPos: Int32Array; holdMove: Uint8Array; exitPos: Int32Array; exitLane: Uint8Array; exitRoom: Float32Array;
  /** Paths of the live vehicles, concatenated in slot order (pathLen each). */
  paths: Int32Array;
  trips: (TripSpec | null)[];
  pendingArrived: TripSpec[];
  /** The road graph's slot layout and capacity (graphLayout.ts); absent in early saves (ascending keys then). */
  graphKeys?: Int32Array;
  graphCapacity?: number;
  /** Removed-by-edit count and the removals not yet taken; absent in early saves. */
  removedByEdit?: number;
  removals?: TripSpec[];
  congestion: { keys: Int32Array; values: Float32Array; ratio: Float32Array; done: Uint16Array; windowStart: number };
}

const PER_VEHICLE = [
  'alive', 'gen', 'key', 'hin', 'hout', 'lane', 'nextLane', 'fromOff', 's', 'v', 'model', 'kind', 'stuck', 'stuckAcc',
  'wait', 'arrive', 'stopT', 'flags', 'spawnTick', 'enterTick', 'pos', 'pathLen', 'exitPos', 'exitLane', 'exitRoom',
] as const;

export function saveTraffic(tr: TrafficCore): TrafficState {
  const st = tr.st, n = st.hwm;
  let total = 0;
  for (let i = 0; i < n; i++) if (st.alive[i]) total += st.pathLen[i];
  const paths = new Int32Array(total);
  let o = 0;
  for (let i = 0; i < n; i++) if (st.alive[i]) { paths.set(st.paths[i].subarray(0, st.pathLen[i]), o); o += st.pathLen[i]; }
  const out = {
    tick: tr.tick, budget: tr.budget, hwm: n, paths,
    holdPos: st.holdPos.slice(0, n * HOLDS), holdMove: st.holdMove.slice(0, n * HOLDS),
    trips: st.trips.slice(0, n).map((t) => (t ? { ...t } : null)),
    pendingArrived: tr.pendingArrived.map((t) => ({ ...t })),
    congestion: tr.cong.exportState(),
    graphKeys: saveLayout(tr.graph),
    graphCapacity: tr.graph.capacity,
    removedByEdit: tr.removedByEdit,
    removals: tr.removals.map((t) => ({ ...t })),
  } as Record<string, unknown>;
  for (const f of PER_VEHICLE) out[f] = (st[f] as Uint8Array).slice(0, n);
  return out as unknown as TrafficState;
}

const bad = (what: string): never => { throw new Error(`traffic.${what}`); };
const isTyped = (v: unknown, ctor: string, len: number) =>
  ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === `[object ${ctor}]` && (v as unknown as { length: number }).length === len;
const CTOR: Record<(typeof PER_VEHICLE)[number], string> = {
  alive: 'Uint8Array', gen: 'Uint8Array', key: 'Int32Array', hin: 'Uint8Array', hout: 'Uint8Array', lane: 'Uint8Array',
  nextLane: 'Uint8Array', fromOff: 'Float32Array', s: 'Float64Array', v: 'Float32Array', model: 'Uint8Array', kind: 'Uint8Array',
  stuck: 'Uint16Array', stuckAcc: 'Float32Array', wait: 'Uint16Array', arrive: 'Int32Array', stopT: 'Uint16Array',
  flags: 'Uint8Array', spawnTick: 'Int32Array', enterTick: 'Int32Array', pos: 'Int32Array', pathLen: 'Int32Array',
  exitPos: 'Int32Array', exitLane: 'Uint8Array', exitRoom: 'Float32Array',
};

function checkTrip(t: unknown): TripSpec {
  const r = t as Record<string, unknown>;
  if (typeof r !== 'object' || r === null) bad('trip');
  const int = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v);
  if (!int(r.from) || !int(r.to) || !int(r.model) || !int(r.origin) || !int(r.dest)) bad('trip');
  if (typeof r.kind !== 'string' || !Object.hasOwn(KIND_INDEX, r.kind) || !(TRIP_PURPOSES as readonly unknown[]).includes(r.purpose)) bad('trip');
  if (r.ref !== undefined && (!int(r.ref) || (r.ref as number) < 0)) bad('trip');
  const out: TripSpec = { from: r.from as number, to: r.to as number, kind: r.kind as TripSpec['kind'], model: r.model as number,
    purpose: r.purpose as TripSpec['purpose'], origin: r.origin as number, dest: r.dest as number };
  if (r.ref !== undefined) out.ref = r.ref as number;
  return out;
}

/** Restores a saveTraffic() state (null/undefined: no vehicles). Throws on malformed data. */
export function loadTraffic(tr: TrafficCore, s: TrafficState | null | undefined): void {
  if (s === null || s === undefined) return;
  if (typeof s !== 'object') bad('state');
  const n = s.hwm;
  if (!Number.isInteger(n) || n < 0 || n > 65536) bad('hwm');
  if (!Number.isSafeInteger(s.tick) || s.tick < 0 || !Number.isInteger(s.budget)) bad('tick');
  for (const f of PER_VEHICLE) if (!isTyped(s[f], CTOR[f], n)) bad(f);
  if (!isTyped(s.holdPos, 'Int32Array', n * HOLDS) || !isTyped(s.holdMove, 'Uint8Array', n * HOLDS)) bad('holds');
  if (!Array.isArray(s.trips) || s.trips.length !== n || !Array.isArray(s.pendingArrived)) bad('trips');
  const c = s.congestion;
  if (typeof c !== 'object' || c === null || !ArrayBuffer.isView(c.keys) || !isTyped(c.values, 'Float32Array', c.keys.length * 4)
    || !isTyped(c.ratio, 'Float32Array', c.keys.length * 4) || !isTyped(c.done, 'Uint16Array', c.keys.length * 4)
    || !Number.isSafeInteger(c.windowStart)) bad('congestion');
  const st = tr.st, g = tr.graph;
  st.ensure(n);
  tr.ensureScratch();
  let total = 0;
  for (let i = 0; i < n; i++) if (s.alive[i]) total += s.pathLen[i];
  if (!isTyped(s.paths, 'Int32Array', total)) bad('paths');
  let o = 0;
  for (let i = 0; i < n; i++) {
    if (s.alive[i] > 1) bad('alive');
    if (!s.alive[i]) { st.trips[i] = null; continue; }
    const len = s.pathLen[i];
    if (len < 2 || s.pos[i] < 0 || s.pos[i] >= len) bad('pos');
    st.setPath(i, s.paths.subarray(o, o + len));
    o += len;
    // Tiles already driven may be gone; a road edit just before the save may have removed tiles
    // further on, and the vehicle is flagged to re-route then. Its own tile always exists.
    if (g.slot(s.key[i]) < 0) bad('path');
    for (let k = s.pos[i] + 1; k < len; k++) if (g.slot(st.paths[i][k]) < 0 && (s.flags[i] & F_REROUTE) === 0) bad('path');
    if (st.paths[i][s.pos[i]] !== s.key[i]) bad('key');
    if (s.model[i] >= VEHICLES.length || s.kind[i] > 2 || s.hin[i] > 3 || s.hout[i] > 3 || s.lane[i] > 1) bad('vehicle');
    if (s.nextLane[i] > 1 && s.nextLane[i] !== NO_LANE) bad('nextLane');
    if (!Number.isFinite(s.s[i]) || !Number.isFinite(s.v[i]) || s.v[i] < 0) bad('motion');
    // Junction holds and the promised exit point into the path (-1: none); the exit needs the step
    // into it (e - 1), a lane and finite room.
    for (let h = i * HOLDS; h < i * HOLDS + HOLDS; h++) if (s.holdPos[h] < -1 || s.holdPos[h] >= len) bad('holdPos');
    const e = s.exitPos[i];
    if (e < -1 || e === 0 || e >= len) bad('exitPos');
    if (e > 0 ? s.exitLane[i] > 1 || !Number.isFinite(s.exitRoom[i]) || s.exitRoom[i] < 0 : s.exitLane[i] > 1 && s.exitLane[i] !== NO_LANE) bad('exitLane');
    st.trips[i] = checkTrip(s.trips[i]);
  }
  for (const f of PER_VEHICLE) (st[f] as Uint8Array).set(s[f] as Uint8Array);
  st.holdPos.set(s.holdPos);
  st.holdMove.set(s.holdMove);
  st.hwm = n;
  st.resetFree();
  const rc = tr.rc;
  for (let i = 0; i < n; i++) {
    if (!st.alive[i]) continue;
    const m = VEHICLES[st.model[i]];
    st.vlen[i] = m.length;
    st.speedF[i] = m.speedFactor;
    st.slot[i] = g.slot(st.key[i]);
    st.len[i] = rc.moveLen(st.slot[i], st.hin[i], st.hout[i], st.lane[i]);
    st.end[i] = st.pos[i] === st.pathLen[i] - 1 ? 0.5 * st.len[i] : st.len[i];
  }
  tr.tick = s.tick;
  tr.budget = s.budget;
  tr.pendingArrived = s.pendingArrived.map(checkTrip);
  if (s.removedByEdit !== undefined && (!Number.isSafeInteger(s.removedByEdit) || s.removedByEdit < 0)) bad('removedByEdit');
  if (s.removals !== undefined && !Array.isArray(s.removals)) bad('removals');
  tr.removedByEdit = s.removedByEdit ?? 0;
  tr.removals = (s.removals ?? []).map(checkTrip);
  tr.cong.importState(c);
}

/** 16 hex digits over the whole simulation state of the vehicles. */
export function hashTraffic(tr: TrafficCore): string {
  const h = new Fnv();
  const st = tr.st;
  h.num(tr.tick); h.num(tr.budget); h.num(st.hwm); h.num(tr.removedByEdit);
  h.trips(tr.pendingArrived);
  h.trips(tr.removals);
  for (let i = 0; i < st.hwm; i++) {
    h.num(st.alive[i]); h.num(st.gen[i]);
    if (!st.alive[i]) continue;
    h.num(st.key[i]); h.num(st.hin[i]); h.num(st.hout[i]); h.num(st.lane[i]); h.num(st.nextLane[i]);
    h.num(st.fromOff[i]); h.num(st.s[i]); h.num(st.v[i]); h.num(st.model[i]); h.num(st.kind[i]); h.num(st.stuck[i]);
    h.num(st.stuckAcc[i]); h.num(st.wait[i]); h.num(st.arrive[i]); h.num(st.stopT[i]); h.num(st.flags[i]);
    h.num(st.spawnTick[i]); h.num(st.enterTick[i]); h.num(st.pos[i]); h.num(st.pathLen[i]);
    h.num(st.exitPos[i]); h.num(st.exitLane[i]); h.num(st.exitRoom[i]);
    for (let k = 0; k < HOLDS; k++) { h.num(st.holdPos[i * HOLDS + k]); h.num(st.holdMove[i * HOLDS + k]); }
    for (let k = st.pos[i]; k < st.pathLen[i]; k++) h.num(st.paths[i][k]);
    h.trip(st.trips[i]!);
  }
  tr.cong.hashInto(h.num);
  return h.hex();
}

class Fnv {
  private a = 0x811c9dc5;
  private b = 0x9e3779b9;
  private f = new Float64Array(1);
  private u = new Uint32Array(this.f.buffer);
  num = (v: number): void => {
    this.f[0] = v;
    this.word(this.u[0]);
    this.word(this.u[1]);
  };
  str(t: string): void {
    this.num(t.length);
    for (let k = 0; k < t.length; k++) this.word(t.charCodeAt(k));
  }
  trip(t: TripSpec): void {
    this.num(t.from); this.num(t.to); this.str(t.kind); this.num(t.model); this.str(t.purpose); this.num(t.origin); this.num(t.dest);
    this.num(t.ref ?? -1);
  }
  trips(ts: readonly TripSpec[]): void {
    this.num(ts.length);
    for (const t of ts) this.trip(t);
  }
  private word(x: number): void {
    for (let s = 0; s < 32; s += 8) {
      const byte = (x >>> s) & 0xff;
      this.a = Math.imul(this.a ^ byte, 0x01000193);
      this.b = Math.imul(this.b ^ byte, 0x85ebca6b) ^ (this.b >>> 13);
    }
  }
  hex(): string {
    return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0');
  }
}
