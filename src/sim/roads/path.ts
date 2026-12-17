// Route search over the road graph: A* over (slot, heading) states with a typed-array binary heap.
// No allocation per search except the returned path; scratch arrays are module-level, reset by a
// generation stamp, and grow only when a larger graph appears.
//
// State = slot × 4 + heading the vehicle had when it ENTERED the slot. The trip start is a virtual
// state whose moves are those of `from` with no heading (or with opts.startHeading for a vehicle
// that is already moving, which forbids an immediate U-turn).
// Heuristic: Manhattan tile distance × MIN_STEP_COST (admissible and consistent).
// Ties: lower f, then lower h, then lower state index. Deterministic for equal inputs.
import type { World } from '../world';
import { type Dir } from '../types';
import { MAX_CONGESTION, MIN_STEP_COST, MOVE_TIME, ONLY_MANY, ONLY_NONE, START_ROW, type RoadGraph, type VehicleClass } from './graph';
import { roadNeighbour } from './network';

export interface PathOptions {
  vehicle: VehicleClass;
  /**
   * capacity × 4, indexed slot × 4 + heading of leaving; 0 = free flow, clamped to [0, 4] (entries
   * past the end, e.g. after the graph grew, count as 0). Ignored by service vehicles.
   */
  congestion?: Float32Array;
  /** Heading of a vehicle already moving on `from`: no immediate U-turn (except on a dead end). */
  startHeading?: Dir;
  /**
   * Out: the tile rectangle [minX, minZ, maxX, maxZ] of every slot the search read (the start, the
   * target and every state it reached). A road change that re-derives no slot inside it cannot change
   * the result (a route memo uses this, src/sim/city/routes.ts). Left as it was when the search
   * returns before reading the graph (`from` or `to` not a road, or in different components).
   */
  touched?: Int32Array;
}

const START = -2;
const H_STEP = MIN_STEP_COST;
const MAX_C = MAX_CONGESTION;
const ROW = START_ROW;
const TIME = MOVE_TIME;

let gen = 0;
/** Per state: gen when g/parent are valid for this search, and when the state is closed. */
let seen = new Uint32Array(0);
let closed = new Uint32Array(0);
let gCost = new Float64Array(0);
let parent = new Int32Array(0);
// Binary min-heap of (f, h, state).
let heapS = new Int32Array(0);
let heapF = new Float64Array(0);
let heapH = new Float64Array(0);
let heapN = 0;

function ensureStates(n: number): void {
  if (seen.length >= n) return;
  const size = Math.max(n, seen.length * 2);
  seen = new Uint32Array(size);
  closed = new Uint32Array(size);
  gCost = new Float64Array(size);
  parent = new Int32Array(size);
  gen = 0;
}

function growHeap(): void {
  const size = Math.max(1024, heapS.length * 2);
  const s = new Int32Array(size), f = new Float64Array(size), h = new Float64Array(size);
  s.set(heapS); f.set(heapF); h.set(heapH);
  heapS = s; heapF = f; heapH = h;
}

/** Whether heap entry a orders before entry b. */
function before(fa: number, ha: number, sa: number, fb: number, hb: number, sb: number): boolean {
  return fa < fb || (fa === fb && (ha < hb || (ha === hb && sa < sb)));
}

function heapPush(st: number, f: number, h: number): void {
  if (heapN === heapS.length) growHeap();
  let i = heapN++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (!before(f, h, st, heapF[p], heapH[p], heapS[p])) break;
    heapS[i] = heapS[p]; heapF[i] = heapF[p]; heapH[i] = heapH[p];
    i = p;
  }
  heapS[i] = st; heapF[i] = f; heapH[i] = h;
}

/** Removes the top entry (read it from index 0 first). */
function heapPop(): void {
  const n = --heapN;
  if (n === 0) return;
  const st = heapS[n], f = heapF[n], h = heapH[n];
  let i = 0;
  for (;;) {
    const l = 2 * i + 1;
    if (l >= n) break;
    const r = l + 1;
    const c = r < n && before(heapF[r], heapH[r], heapS[r], heapF[l], heapH[l], heapS[l]) ? r : l;
    if (!before(heapF[c], heapH[c], heapS[c], f, h, st)) break;
    heapS[i] = heapS[c]; heapF[i] = heapF[c]; heapH[i] = heapH[c];
    i = c;
  }
  heapS[i] = st; heapF[i] = f; heapH[i] = h;
}

/**
 * Cheapest route from `from` to `to` (roadKeys) as the list of roadKeys from `from` to `to`
 * inclusive; [from] when they are equal; null when either is not a road piece or no legal route
 * exists (the search then stops after closing every reachable state once).
 */
export function findPath(g: RoadGraph, from: number, to: number, opts: PathOptions): number[] | null {
  const fs = g.slot(from), ts = g.slot(to);
  if (fs < 0 || ts < 0) return null;
  if (from === to) return [from];
  if (g.component(from) !== g.component(to)) return null;

  ensureStates(g.capacity * 4);
  if (++gen === 0xffffffff) { seen.fill(0); closed.fill(0); gen = 1; }
  const stamp = gen;
  heapN = 0;
  const next = g.next, dead = g.dead, only = g.only, typeIx = g.typeIx, sx = g.sx, sz = g.sz;
  const ramp = opts.vehicle === 'truck' ? g.rampTruck : g.rampCar;
  const cong = opts.vehicle === 'service' ? null : opts.congestion ?? null;
  const tx = sx[ts], tz = sz[ts];
  let best = Infinity, bestState = -1;
  // Tile rectangle of everything read (PathOptions.touched).
  let minX = sx[fs] < tx ? sx[fs] : tx, maxX = sx[fs] < tx ? tx : sx[fs];
  let minZ = sz[fs] < tz ? sz[fs] : tz, maxZ = sz[fs] < tz ? tz : sz[fs];

  // The virtual start state is expanded first; then states in heap order.
  const sh = opts.startHeading;
  let s = fs, e = sh === undefined ? ROW : sh, base = 0, cur = START;
  let back = sh === undefined ? -1 : (sh + 2) & 3;
  for (;;) {
    for (let d = 0; d < 4; d++) {
      if (next[s * 4 + d] < 0 || (d === back && dead[s] !== 1)) continue;
      // Relax the move (s, e) → d, then keep going while the reached state has exactly one way on
      // (straight runs, bends, one-way stretches): those states are labelled but never queued.
      let ws = s, we = e, wd = d, wg = base, wpar = cur;
      for (;;) {
        const ns = next[ws * 4 + wd];
        let c = TIME[(typeIx[ws] * 5 + we) * 4 + wd] * ramp[ws];
        if (cong) {
          const x = cong[ws * 4 + wd];
          c *= 1 + (x > 0 ? (x < MAX_C ? x : MAX_C) : 0);
        }
        const ng = wg + c;
        const st = ns * 4 + wd;
        const nx = sx[ns], nz = sz[ns];
        if (nx < minX) minX = nx; else if (nx > maxX) maxX = nx;
        if (nz < minZ) minZ = nz; else if (nz > maxZ) maxZ = nz;
        if (closed[st] === stamp || (seen[st] === stamp && ng >= gCost[st])) break;
        seen[st] = stamp;
        gCost[st] = ng;
        parent[st] = wpar;
        if (ns === ts) {
          // Arriving ends the trip: the state is a candidate, never expanded.
          if (ng < best || (ng === best && st < bestState)) { best = ng; bestState = st; }
          break;
        }
        const sole = only[st];
        if (sole === ONLY_NONE) break;
        if (sole === ONLY_MANY) {
          const h = (Math.abs(nx - tx) + Math.abs(nz - tz)) * H_STEP;
          heapPush(st, ng + h, h);
          break;
        }
        ws = ns; we = wd; wd = sole; wg = ng; wpar = st;
      }
    }
    // Next open state; stop when none can beat the best arrival.
    cur = -1;
    while (heapN > 0) {
      const st = heapS[0], f = heapF[0];
      heapPop();
      if (f >= best) { heapN = 0; break; }
      if (closed[st] === stamp) continue;
      cur = st;
      break;
    }
    if (cur < 0) break;
    closed[cur] = stamp;
    s = cur >> 2; e = cur & 3; base = gCost[cur]; back = (e + 2) & 3;
  }
  const rect = opts.touched;
  if (rect) { rect[0] = minX; rect[1] = minZ; rect[2] = maxX; rect[3] = maxZ; }
  if (bestState < 0) return null;

  let len = 1;
  for (let st = bestState; st !== START; st = parent[st]) len++;
  const path = new Array<number>(len);
  path[0] = from;
  let i = len - 1;
  for (let st = bestState; st !== START; st = parent[st]) path[i--] = g.keys[st >> 2];
  return path;
}

/**
 * Heading of each step of `path` (length path.length − 1). Throws when two consecutive keys are
 * not connected road pieces.
 */
export function pathHeadings(w: World, path: readonly number[]): Dir[] {
  const out: Dir[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    let found = -1;
    for (let d = 0; d < 4 && found < 0; d++) if (roadNeighbour(w, path[i], d as Dir) === path[i + 1]) found = d;
    if (found < 0) throw new Error(`pathHeadings: ${path[i]} and ${path[i + 1]} are not neighbours`);
    out.push(found as Dir);
  }
  return out;
}

/**
 * Cost of `path` under the same model as findPath (seconds at the given congestion); 0 for a
 * single key, Infinity when a step is not a legal move.
 */
export function pathCost(g: RoadGraph, path: ArrayLike<number>, opts: PathOptions): number {
  let total = 0;
  let from: Dir | -1 = opts.startHeading ?? -1;
  for (let i = 0; i + 1 < path.length; i++) {
    const s = g.slot(path[i]), ns = g.slot(path[i + 1]);
    if (s < 0 || ns < 0) return Infinity;
    let d = -1;
    for (let k = 0; k < 4 && d < 0; k++) if (g.next[s * 4 + k] === ns && g.canMove(s, from, k as Dir)) d = k;
    if (d < 0) return Infinity;
    total += g.moveCost(s, from, d as Dir, opts.vehicle, opts.congestion);
    from = d as Dir;
  }
  return total;
}
