// Junction control. A junction tile is a flat piece with ≥ 3 connections. A vehicle enters one only
// with a reservation (a hold) on it, granted when (a) the control rule lets it go, (b) no current
// holder of the tile has a conflicting movement, and (c) the first tile after the junction (after
// a chain of up to MAX_CHAIN junction tiles, reserved together) has room for it, counting room
// already promised. A fourth consecutive junction tile starts a new chain, requested from inside
// the third, which is the one place a vehicle may stand inside a junction.
//
// Requests are gathered during the tick's look-ahead and resolved once per tick per junction in
// ascending slot order; inside a junction in a fixed priority order:
// - Ctrl.None / Ctrl.Signal: first come (tick of the first request) first served; ties: no
//   conflicting request from the arm on the right first, then lower heading, then lower id.
//   Signal: only the green phase's approaches; all-red: nobody.
// - Ctrl.StopNS / StopEW: priority approaches first come first served; the yielding approaches
//   must have stood STOP_TICKS at the line and need a gap (no conflicting priority vehicle within
//   YIELD_DISTANCE). A yielder that has waited YIELD_PATIENCE joins the priority order.
// - Roundabout ring tiles (ctrl ignored): vehicles on the ring have priority; arm entries yield
//   like a stop sign but without stopping.
// A request blocked by a conflict claims its movement for the rest of the tick, so later requests
// that conflict with it wait behind it (no starvation); one blocked only by a full exit does not.
import * as T from '../types';
import * as CV from '../../content/vehicles';
import type { TrafficCore } from './core';
import * as C from './core';

import * as CF from './conflicts';
import * as S from './state';
import * as R from './roadCache';
import * as Q from './queues';
// Imported names copied into module constants: in tsx/vitest builds an imported binding is a
// getter call, which costs ~20 % in the per-vehicle loops.
const { Ctrl } = T;
const { SIGNAL_CYCLE, SIGNAL_GREEN, SIGNAL_CLEAR, STOP_TICKS, YIELD_DISTANCE, YIELD_PATIENCE } = CV;
const { DUAL, JH, ROOM_MARGIN, TYPE_SHIFT } = C;
const { conflicts, moveCode, tableType } = CF;
const { F_STOPPED, HOLDS, NO_LANE } = S;
const { LANES, RC_RING, stepDir } = R;
const { queueOf } = Q;

/**
 * Most vehicles a 3×3 roundabout may hold before arms must wait: one less than its corner lanes
 * (4 corners × 2 lanes). Vehicles stand only on corners (never inside a junction tile they cannot
 * clear), every corner lane holds at least one, and a vehicle takes either lane of the next corner,
 * so a ring lock needs every corner lane full: with at most 7 vehicles some lane always has room
 * and the vehicle before it can move on.
 */
const RING_LIMIT = 7;

/** Signal state of a junction slot at `tick`: 0 N–S green, 1 E–W green, 2 all red. */
export function signalPhase(tick: number, sigOff: number): number {
  const p = (tick + sigOff) % SIGNAL_CYCLE;
  if (p < SIGNAL_GREEN) return 0;
  if (p < SIGNAL_GREEN + SIGNAL_CLEAR) return 2;
  if (p < 2 * SIGNAL_GREEN + SIGNAL_CLEAR) return 1;
  return 2;
}

/** Whether two hold codes (with the DUAL bit) conflict under conflict table t (RoadCache.ctab). */
export function holdsConflict(t: number, a: number, b: number): boolean {
  const am = a & 31, bm = b & 31;
  if (conflicts(t, am, bm)) return true;
  // Shifting across a one-lane junction (coming off a one-way's other lane): its sweep is not in
  // the table, so it shares the junction with nobody.
  if ((a | b) & DUAL && LANES[tableType(t)] === 1) return true;
  // Same approach and lane is one queue — unless one of them changes into that lane here.
  if ((a | b) & DUAL && (am >> 3) === (bm >> 3) && (am & 1) === (bm & 1)) return true;
  if (a & DUAL) {
    const ao = am ^ 1;
    if (ao === bm || conflicts(t, ao, bm)) return true;
    if (b & DUAL) { const bo = bm ^ 1; if (ao === bo || conflicts(t, ao, bo)) return true; }
  }
  if (b & DUAL) {
    const bo = bm ^ 1;
    if (bo === am || conflicts(t, am, bo)) return true;
  }
  return false;
}

// Scratch for one resolution pass (module level: no allocation per tick).
let order = new Int32Array(256);
/** Per vehicle, for the junction being sorted: 1 when a request on its right conflicts with it. */
let rightFlag = new Uint8Array(1024);
const chainSlot = new Int32Array(8);
const chainCode = new Int32Array(8);
const claims = new Int32Array(64);
let nClaims = 0;
/** Per roundabout (ring base / 8): the arm vehicle whose turn it is this tick, or −1. */
let ringTurn = new Int32Array(8);

/**
 * Arm entries take turns: among the requests from arms that have waited YIELD_PATIENCE, the one
 * waiting longest (then lowest index) is the only arm vehicle a roundabout may admit this tick, so
 * a busy ring drains and the starved arm gets in.
 */
function pickRingTurns(tr: TrafficCore, heads: Int32Array, nextReq: Int32Array): void {
  const rc = tr.rc, st = tr.st, js = rc.junctions;
  if (ringTurn.length * 8 < rc.ringSlots.length) ringTurn = new Int32Array(rc.ringSlots.length);
  ringTurn.fill(-1);
  for (let a = 0; a < rc.junctionCount; a++) {
    const j = js[a];
    if ((rc.flags[j] & RC_RING) === 0) continue;
    const r8 = rc.ringBase[j] >> 3;
    for (let r = heads[j]; r >= 0; r = nextReq[r]) {
      if (!armEntry(tr, j, r) || st.arrive[r] < 0 || tr.tick - st.arrive[r] < YIELD_PATIENCE) continue;
      const b = ringTurn[r8];
      if (b < 0 || st.arrive[r] < st.arrive[b] || (st.arrive[r] === st.arrive[b] && r < b)) ringTurn[r8] = r;
    }
  }
}

/** Whether vehicle i's request at ring junction j comes in from the arm. */
const armEntry = (tr: TrafficCore, j: number, i: number): boolean =>
  approachHeading(tr, i) === ((tr.rc.ringOut[j] + 2) & 3);

/**
 * Resolves this tick's requests: `heads[slot]` is the first requesting vehicle of each junction
 * slot (linked through `nextReq`; reset to −1 here). Junctions are visited in ascending slot order.
 * Writes the vehicles granted to `granted` and returns their count.
 */
export function resolveJunctions(tr: TrafficCore, heads: Int32Array, nextReq: Int32Array, granted: Int32Array): number {
  let ng = 0;
  const js = tr.rc.junctions, nj = tr.rc.junctionCount;
  pickRingTurns(tr, heads, nextReq);
  for (let a = 0; a < nj; a++) {
    const j = js[a];
    if (heads[j] < 0) continue;
    let m = 0;
    for (let r = heads[j]; r >= 0; r = nextReq[r]) {
      if (m >= order.length) { const o = new Int32Array(order.length * 2); o.set(order); order = o; }
      order[m++] = r;
    }
    heads[j] = -1;
    sortRequests(tr, j, m);
    nClaims = 0;
    for (let k = 0; k < m; k++) if (tryGrant(tr, j, order[k])) granted[ng++] = order[k];
  }
  return ng;
}

/** Priority group (0 first) of vehicle i's request at junction j. */
function group(tr: TrafficCore, j: number, i: number): number {
  const rc = tr.rc, st = tr.st, hin = approachHeading(tr, i);
  const patient = st.arrive[i] >= 0 && tr.tick - st.arrive[i] >= YIELD_PATIENCE;
  if (rc.flags[j] & RC_RING) return hin === ((rc.ringOut[j] + 2) & 3) && !patient ? 1 : 0;
  const c = rc.ctrl[j];
  if (c === Ctrl.StopNS || c === Ctrl.StopEW) return yields(c, hin) && !patient ? 1 : 0;
  return 0;
}

const yields = (c: number, hin: number): boolean => (c === Ctrl.StopNS ? (hin & 1) === 0 : (hin & 1) === 1);

/** Heading with which vehicle i enters the junction it requested. */
function approachHeading(tr: TrafficCore, i: number): number {
  const st = tr.st, k = tr.reqK[i];
  return k === st.pos[i] + 1 ? st.hout[i] : stepDir(st.paths[i][k - 1], st.paths[i][k]);
}

/**
 * Insertion sort of order[0..m) by (group, first request tick, conflict on the right, heading, id).
 * The conflict on the right is worked out for every request first, over the unsorted set (the
 * sort moves entries of `order` while it runs).
 */
function sortRequests(tr: TrafficCore, j: number, m: number): void {
  if (rightFlag.length < tr.st.hwm) rightFlag = new Uint8Array(Math.max(tr.st.hwm, rightFlag.length * 2));
  for (let a = 0; a < m; a++) rightFlag[order[a]] = rightConflict(tr, j, order[a], m) ? 1 : 0;
  for (let a = 1; a < m; a++) {
    const x = order[a];
    let b = a - 1;
    while (b >= 0 && before(tr, j, x, order[b])) { order[b + 1] = order[b]; b--; }
    order[b + 1] = x;
  }
}

/** The resolution order of requests `ids` (vehicles with reqK at junction j) in one tick. For tests. */
export function sortedRequests(tr: TrafficCore, j: number, ids: readonly number[]): number[] {
  if (order.length < ids.length) order = new Int32Array(ids.length * 2);
  ids.forEach((v, k) => { order[k] = v; });
  sortRequests(tr, j, ids.length);
  return Array.from(order.subarray(0, ids.length));
}

function before(tr: TrafficCore, j: number, x: number, y: number): boolean {
  const gx = group(tr, j, x), gy = group(tr, j, y);
  if (gx !== gy) return gx < gy;
  const st = tr.st;
  if (st.arrive[x] !== st.arrive[y]) return st.arrive[x] < st.arrive[y];
  const rx = rightFlag[x], ry = rightFlag[y];
  if (rx !== ry) return rx === 0;
  const hx = approachHeading(tr, x), hy = approachHeading(tr, y);
  if (hx !== hy) return hx < hy;
  return x < y;
}

/** Whether a request from the arm on x's right conflicts with x's movement at junction j (order[0..m) unsorted). */
function rightConflict(tr: TrafficCore, j: number, x: number, m: number): boolean {
  const hx = approachHeading(tr, x), right = (hx + 3) & 3, t = tr.rc.ctab[j];
  const mx = firstCode(tr, x);
  for (let k = 0; k < m; k++) {
    const y = order[k];
    if (y === x || approachHeading(tr, y) !== right) continue;
    if (holdsConflict(t, mx, firstCode(tr, y))) return true;
  }
  return false;
}

/** Movement code of vehicle i through its requested junction (lane as it would choose it now). */
function firstCode(tr: TrafficCore, i: number): number {
  const st = tr.st, k = tr.reqK[i], hin = approachHeading(tr, i);
  const lane = tr.chooseLane(i, k, tr.pathSlot(i, k), hin, tr.rc.offset(st.slot[i], st.lane[i]));
  return moveCode(hin, tr.outDir(i, k), lane);
}

let chainOff = 0;

/**
 * Fills chainSlot/chainCode for vehicle i's chain of c junction tiles from path index k0, entered
 * from lane offset `off` (lane0 ≥ 0 forces the lane on the first tile). Leaves the lane offset at
 * the chain's end in chainOff. False when the road changed under the path.
 */
function buildChain(tr: TrafficCore, i: number, k0: number, c: number, off: number, lane0: number): boolean {
  const st = tr.st, rc = tr.rc;
  for (let q = 0; q < c; q++) {
    const k = k0 + q, ks = tr.pathSlot(i, k);
    const hin = stepDir(st.paths[i][k - 1], st.paths[i][k]), hout = tr.outDir(i, k);
    if (ks < 0 || !tr.graph.canMove(ks, hin, hout)) return false; // the road changed: wait for the new route
    const lane = q === 0 ? (lane0 >= 0 ? lane0 : tr.chooseLane(i, k, ks, hin, off)) : rc.inheritLane(ks, hin, off);
    const dual = q === 0 && Math.abs(rc.offset(ks, lane) - off) > 0.05 ? DUAL : 0;
    chainSlot[q] = ks;
    chainCode[q] = moveCode(hin, hout, lane) | dual | (rc.type[ks] << TYPE_SHIFT);
    off = rc.offset(ks, lane);
  }
  chainOff = off;
  return true;
}

/** Tries to grant vehicle i's request whose chain starts at junction slot j. */
function tryGrant(tr: TrafficCore, j: number, i: number): boolean {
  const st = tr.st, rc = tr.rc, k0 = tr.reqK[i];
  const c = tr.chainLength(i, k0);
  // One promised exit at a time: the next chain is asked for once the vehicle is past the last exit.
  if (c === 0 || st.exitPos[i] >= 0) return false;
  // Lane into the chain: from the current lane, or the decided/inherited lane of the tile before it.
  let off = rc.offset(st.slot[i], st.lane[i]);
  if (k0 === st.pos[i] + 2) {
    const ps = tr.pathSlot(i, k0 - 1);
    if (ps < 0) return false;
    const l = st.nextLane[i] !== NO_LANE ? st.nextLane[i] : rc.inheritLane(ps, st.hout[i], off);
    off = rc.offset(ps, l);
  }
  const off0 = off;
  if (!buildChain(tr, i, k0, c, off0, -1)) return false;
  off = chainOff;
  // On a ring, a vehicle whose lane on the next corner is full takes the other lane (shifting across
  // the junction tile), so a corner blocks only when both its lanes do (see RING_LIMIT).
  if (c === 1 && (rc.flags[chainSlot[0]] & RC_RING) && k0 + 1 < st.pathLen[i]) {
    const es = tr.pathSlot(i, k0 + 1);
    if (es >= 0 && (rc.flags[es] & RC_RING) && !rc.isJunction(es)) {
      const hE = stepDir(st.paths[i][k0], st.paths[i][k0 + 1]);
      const need = st.vlen[i] + ROOM_MARGIN;
      const lane0 = chainCode[0] & 1;
      if (tr.freeAt(queueOf(es, hE, rc.inheritLane(es, hE, off))) < need) {
        const alt = lane0 ^ 1, r = rc.laneRange(chainSlot[0], (chainCode[0] >> 3) & 3);
        if (alt >= r >> 1 && alt <= (r & 1) && tr.freeAt(queueOf(es, hE, rc.inheritLane(es, hE, rc.offset(chainSlot[0], alt)))) >= need) {
          buildChain(tr, i, k0, c, off0, alt);
          off = chainOff;
        }
      }
    }
  }
  const code0 = chainCode[0], hin0 = code0 >> 3 & 3;
  const grp = group(tr, j, i);
  // (a) control.
  for (let q = 0; q < c; q++) {
    const s = chainSlot[q];
    if ((rc.flags[s] & RC_RING) === 0 && rc.ctrl[s] === Ctrl.Signal) {
      const ph = signalPhase(tr.tick, rc.sigOff[s]);
      if (ph === 2 || (ph === 0) !== (((chainCode[q] >> 3) & 1) === 0)) return false;
    }
  }
  const ctrl = (rc.flags[j] & RC_RING) ? -1 : rc.ctrl[j];
  if ((ctrl === Ctrl.StopNS || ctrl === Ctrl.StopEW) && yields(ctrl, hin0) && (st.flags[i] & F_STOPPED) === 0) return false;
  // (b) conflicts with holders and with this tick's claims.
  let blocked = false;
  for (let q = 0; q < c && !blocked; q++) {
    const s = chainSlot[q], t = rc.ctab[s], b = s * JH;
    for (let h = 0; h < tr.jhN[s]; h++) {
      if (tr.jhV[b + h] !== i && holdsConflict(t, tr.jhM[b + h], chainCode[q])) { blocked = true; break; }
    }
  }
  if (!blocked) for (let h = 0; h < nClaims; h++) if (holdsConflict(rc.ctab[j], claims[h], code0)) { blocked = true; break; }
  if (blocked) {
    if (grp === 0 && nClaims < claims.length) claims[nClaims++] = code0;
    return false;
  }
  if (grp === 1 && !gapClear(tr, j, i, code0)) return false;
  // A roundabout takes a new vehicle from an arm only while it can still turn over.
  if ((rc.flags[j] & RC_RING) && hin0 === ((rc.ringOut[j] + 2) & 3)) {
    const turn = ringTurn[rc.ringBase[j] >> 3];
    if ((turn >= 0 && turn !== i) || ringLoad(tr, j) >= RING_LIMIT) return false;
  }
  // (c) room after the chain.
  const e = k0 + c, n = st.pathLen[i];
  let qE = -1, room = 0;
  if (e < n) {
    const es = tr.pathSlot(i, e);
    if (es < 0) return false;
    const hE = stepDir(st.paths[i][e - 1], st.paths[i][e]);
    const lE = rc.inheritLane(es, hE, off);
    qE = queueOf(es, hE, lE);
    const half = st.vlen[i] * 0.5;
    room = e === n - 1 ? Math.max(st.vlen[i] + ROOM_MARGIN, 0.5 + half + 0.1) : st.vlen[i] + ROOM_MARGIN;
    if (tr.freeAt(qE) < room) return false;
    st.exitLane[i] = lE;
  }
  // Grant.
  for (let q = 0; q < c; q++) {
    if (tr.jhN[chainSlot[q]] >= JH) return false;
  }
  for (let q = 0; q < c; q++) {
    tr.addHolder(chainSlot[q], i, chainCode[q]);
    const b = i * HOLDS;
    for (let h = 0; h < HOLDS; h++) if (st.holdPos[b + h] < 0) { st.holdPos[b + h] = k0 + q; st.holdMove[b + h] = chainCode[q]; break; }
  }
  if (qE >= 0) {
    st.exitPos[i] = e;
    st.exitRoom[i] = room;
    tr.qi.pend[qE] += room;
  }
  if (k0 === st.pos[i] + 2 && st.nextLane[i] === NO_LANE) {
    const ps = tr.pathSlot(i, k0 - 1);
    st.nextLane[i] = rc.inheritLane(ps, st.hout[i], rc.offset(st.slot[i], st.lane[i]));
  }
  return true;
}

/**
 * Vehicles on the roundabout of ring slot j: those standing on its ring tiles plus arm vehicles
 * holding one of its tiles. With at most RING_LIMIT of them one corner always stays free, so the
 * ring cannot lock with every corner waiting for the next.
 */
function ringLoad(tr: TrafficCore, j: number): number {
  const rc = tr.rc, st = tr.st, base = rc.ringBase[j];
  let n = 0;
  for (let k = base; k < base + 8; k++) {
    const s = rc.ringSlots[k];
    if (s < 0) continue;
    for (let q = s * 8; q < s * 8 + 8; q++) for (let v = tr.qi.head[q]; v >= 0; v = st.behind[v]) n++;
    for (let h = s * JH; h < s * JH + tr.jhN[s]; h++) if (rc.ringBase[st.slot[tr.jhV[h]]] !== base) n++;
  }
  return n;
}

/** gapClear for tests: whether a yielding vehicle with move `code` may go into junction j now. */
export const yieldGapClear = (tr: TrafficCore, j: number, code: number): boolean => gapClear(tr, j, -1, code);

/**
 * Gap test for a yielding request: no priority-approach vehicle with a conflicting movement whose
 * front is within YIELD_DISTANCE of junction j (vehicles inside are holders, checked before). Each
 * approach is followed back tile by tile (through plain tiles, bends included) as far as that. Not
 * on ring tiles: there the stream with right of way is the ring itself, whose upstream tiles are
 * junctions, and ring entry is metered by ringLoad.
 */
function gapClear(tr: TrafficCore, j: number, i: number, code: number): boolean {
  const rc = tr.rc, st = tr.st, g = tr.graph, t = rc.ctab[j];
  const key = g.keys[j];
  const myHin = (code >> 3) & 3;
  const ctrl = rc.ctrl[j], ring = (rc.flags[j] & RC_RING) !== 0;
  for (let side = 0; side < 4; side++) {
    if (!((rc.conn[j] >> side) & 1)) continue;
    const hin = (side + 2) & 3; // heading of vehicles coming in through this side
    if (hin === myHin) continue;
    if (ring ? hin === ((rc.ringOut[j] + 2) & 3) : yields(ctrl, hin)) continue;
    // cur: a tile `steps` back from j, left towards j with heading `hdg`; `back`: the length of
    // the tiles between cur and j.
    let cur = g.link[j * 4 + side], hdg = hin, back = 0;
    for (let steps = 1; cur >= 0 && back <= YIELD_DISTANCE; steps++) {
      for (let q = cur * 8; q < cur * 8 + 8; q++) {
        for (let v = tr.qi.head[q]; v >= 0; v = st.behind[v]) {
          const k = st.pos[v] + steps;
          if (st.hout[v] !== hdg || k >= st.pathLen[v] || st.paths[v][k] !== key) continue;
          if (back + st.end[v] - st.s[v] - st.vlen[v] * 0.5 > YIELD_DISTANCE) continue;
          const lane = rc.inheritLane(j, hin, rc.offset(cur, st.lane[v]));
          if (holdsConflict(t, moveCode(hin, tr.outDir(v, k), lane), code)) return false;
        }
      }
      // On back through a plain tile: its one other side.
      if (ring || rc.isJunction(cur)) break;
      const others = rc.conn[cur] & ~(1 << hdg);
      if (others === 0 || (others & (others - 1)) !== 0) break;
      const prevSide = others === 1 ? 0 : others === 2 ? 1 : others === 4 ? 2 : 3, hcur = (prevSide + 2) & 3;
      back += rc.moveLen(cur, hcur, hdg, 0);
      hdg = hcur;
      cur = g.link[cur * 4 + prevSide];
    }
  }
  return true;
}

/** Stop-sign bookkeeping for a vehicle waiting at junction j's line (gapL = distance to it). */
export function noteStop(tr: TrafficCore, i: number, j: number, gapL: number): void {
  const st = tr.st, rc = tr.rc;
  const ctrl = rc.ctrl[j];
  if ((rc.flags[j] & RC_RING) || (ctrl !== Ctrl.StopNS && ctrl !== Ctrl.StopEW)) return;
  if (gapL < 0.15 && st.v[i] < 0.05) {
    if (st.stopT[i] < 65535) st.stopT[i]++;
    if (st.stopT[i] >= STOP_TICKS) st.flags[i] |= F_STOPPED;
  } else if ((st.flags[i] & F_STOPPED) === 0) st.stopT[i] = 0;
}
