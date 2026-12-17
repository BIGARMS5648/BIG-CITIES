// Vehicle motion, one tick in three passes over the vehicles (ascending slot):
// 1. lookAhead: from the state at tick start, the distance to the nearest vehicle ahead (its rear)
//    and to the nearest line the vehicle may not cross (an unreserved junction, a queue entry owned
//    by someone else, a missing piece), the speed the curves ahead allow, and whether it asks for a
//    junction. Lanes on the next tile are decided here, just before the front reaches the border.
// 2. plan: the new speed (accelerate/brake towards min(free, following, stopping)) and distance,
//    clamped so the front never passes the leader's rear at tick start − HARD_GAP nor a line.
// 3. commit: positions advance; a front crossing into a plain tile must own that queue's entry
//    (merges and lane changes are decided here, in slot order); tile transitions move the vehicle
//    to its next queue, validate the road, and release holds, room and entries behind it.
import * as P from '../protocol';
import * as CV from '../../content/vehicles';
import type { TrafficCore } from './core';
import * as C from './core';
import * as CF from './conflicts';
import * as CG from './congestion';
import * as I from './intersections';
import * as Q from './queues';
import * as R from './roadCache';
import * as S from './state';
// Imported names copied into module constants: in tsx/vitest builds an imported binding is a
// getter call, which costs ~20 % in the per-vehicle loops.
const { TICK_HZ } = P;
const { ACCEL, BRAKE, HARD_GAP, HEADWAY_S, MIN_GAP, PLAN_BRAKE, STUCK_DISTANCE } = CV;
const { OLD_LANE_ROOM } = C;
const { codeLane } = CF;
const { noteTraversal } = CG;
const { noteStop } = I;
const { queueOf } = Q;
const { RC_RING } = R;
const { F_BRAKING, F_STOPPED, HOLDS, NO_LANE } = S;

const DT = 1 / TICK_HZ;
/** A lane change needs this much room ahead in the target lane, beyond the vehicle's length. */
const MERGE_ROOM = 0.1;
/** Junction requests start when the stop line is within braking distance plus this. */
const REQUEST_SLACK = 1.0;

/** Pass 1 for vehicle i. Writes tr.gapV/gapL/vcap/reqK[i]. */
/** A dead end (one connection): its U-turn sweeps both lanes, so it is entered only when empty. */
const deadEnd = (conn: number): boolean => (conn & (conn - 1)) === 0;

export function lookAhead(tr: TrafficCore, i: number): void {
  const st = tr.st, rc = tr.rc, qi = tr.qi;
  const half = st.vlen[i] * 0.5, s = st.s[i], v = st.v[i], f = st.speedF[i];
  const slot = st.slot[i], pos = st.pos[i], n = st.pathLen[i], path = st.paths[i];
  let gapV = Infinity, gapL = Infinity;
  const a = st.ahead[i];
  if (a >= 0) gapV = st.s[a] - st.vlen[a] * 0.5 - s - half;
  let vcap = rc.moveCap(slot, st.hin[i], st.hout[i]) * f;
  let req = -1;
  if (pos + 1 < n) {
    decideNextLane(tr, i);
    let d = st.end[i] - s; // centre → entry of tile k
    const horizon = (v * v) / (2 * PLAN_BRAKE) + MIN_GAP + HEADWAY_S * v + 1.2;
    let hprev = st.hout[i], off = rc.offset(slot, st.lane[i]);
    for (let k = pos + 1; k < n && d - half < horizon; k++) {
      const ks = tr.graph.slot(path[k]);
      if (ks < 0) { gapL = Math.min(gapL, d - half - 0.02); break; }
      const jn = rc.isJunction(ks);
      if (jn && !tr.holds(i, k)) {
        const line = d - half - 0.02;
        gapL = Math.min(gapL, line);
        // A vehicle that has just gone in may still stick out over the line.
        const jt = qi.tail[queueOf(ks, hprev, tr.laneAt(i, k, ks, hprev, off))];
        if (jt >= 0 && st.s[jt] - st.vlen[jt] * 0.5 < 0) gapV = Math.min(gapV, d + st.s[jt] - st.vlen[jt] * 0.5 - half);
        if (gapV === Infinity && k <= pos + 2 && st.exitPos[i] < 0 && line <= (v * v) / (2 * PLAN_BRAKE) + REQUEST_SLACK) req = k;
        if (k === pos + 1) noteStop(tr, i, ks, line);
        break;
      }
      const lane = tr.laneAt(i, k, ks, hprev, off);
      const q = queueOf(ks, hprev, lane);
      const t = qi.tail[q];
      // Someone else's front across this entry (from another queue): stop at the border.
      const o = jn ? 0 : qi.owner[q];
      const blocked = (o !== 0 && o !== i + 1 && o - 1 !== t) || (deadEnd(rc.conn[ks]) && tr.othersOn(ks, q));
      if (blocked) gapL = Math.min(gapL, d - half - 0.01);
      if (t >= 0) gapV = Math.min(gapV, d + st.s[t] - st.vlen[t] * 0.5 - half);
      if (blocked || t >= 0) break;
      const hk = tr.outDir(i, k);
      const cap = rc.moveCap(ks, hprev, hk) * f;
      const reach = Math.sqrt(cap * cap + 2 * PLAN_BRAKE * (d > 0 ? d : 0));
      if (reach < vcap) vcap = reach;
      if (k === n - 1) break;
      d += rc.moveLen(ks, hprev, hk, lane);
      off = rc.offset(ks, lane);
      hprev = hk;
    }
  }
  tr.gapV[i] = gapV;
  tr.gapL[i] = gapL;
  tr.vcap[i] = vcap;
  tr.reqK[i] = req;
}

/**
 * Decides the lane on the next tile once the front is about to reach the border. Leaving a
 * junction keeps the lane (the exit room was reserved in it); entering one is decided by its
 * reservation; between two plain tiles the lane rule picks, and a change needs room in both lanes.
 */
function decideNextLane(tr: TrafficCore, i: number): void {
  const st = tr.st, rc = tr.rc;
  if (st.nextLane[i] !== NO_LANE) return;
  const half = st.vlen[i] * 0.5;
  if (st.s[i] + half + st.v[i] * DT * 2 + 0.02 < st.end[i]) return;
  const k = st.pos[i] + 1, ns = tr.pathSlot(i, k);
  if (ns < 0 || rc.isJunction(ns)) return;
  const h = st.hout[i], off = rc.offset(st.slot[i], st.lane[i]);
  const inherit = rc.inheritLane(ns, h, off);
  if (rc.isJunction(st.slot[i])) { st.nextLane[i] = inherit; return; }
  let lane = tr.chooseLane(i, k, ns, h, off);
  if (lane !== inherit && Math.abs(rc.offset(ns, lane) - rc.offset(ns, inherit)) > 0.05) {
    const qT = queueOf(ns, h, lane), qO = queueOf(ns, h, inherit), me = i + 1, ow = tr.qi.owner;
    const ok = (ow[qT] === 0 || ow[qT] === me) && (ow[qO] === 0 || ow[qO] === me)
      && tr.freeAt(qT) >= st.vlen[i] + MERGE_ROOM && tr.freeAt(qO) >= OLD_LANE_ROOM;
    if (!ok) lane = inherit;
  }
  st.nextLane[i] = lane;
}

/** Pass 2 for vehicle i: new speed and distance. */
export function plan(tr: TrafficCore, i: number): void {
  const st = tr.st;
  const gapV = tr.gapV[i], gapL = tr.gapL[i];
  let target = tr.vcap[i];
  if (gapV !== Infinity) {
    const vs = (gapV - MIN_GAP) / HEADWAY_S;
    if (vs < target) target = vs > 0 ? vs : 0;
  }
  if (gapL !== Infinity) {
    const vl = gapL > 0.005 ? Math.sqrt(2 * PLAN_BRAKE * gapL) : 0;
    if (vl < target) target = vl;
  }
  const v0 = st.v[i];
  let nv = target;
  if (nv > v0 + ACCEL * DT) nv = v0 + ACCEL * DT;
  if (nv < v0 - BRAKE * DT) nv = v0 - BRAKE * DT;
  if (nv < 0) nv = 0;
  let ds = (v0 + nv) * 0.5 * DT;
  const lim = Math.min(gapV - HARD_GAP, gapL);
  if (ds > lim) {
    ds = lim > 0 ? lim : 0;
    if (nv > ds / DT) nv = ds / DT;
  }
  tr.newV[i] = nv;
  tr.ds[i] = ds;
  if (v0 - nv > 2 * DT) st.flags[i] |= F_BRAKING; else st.flags[i] &= ~F_BRAKING;
}

/** What commit() reports: arrived at the middle of its last tile; the step to the next tile is no
 * longer legal (remove it); on its new tile, but the move through it is not legal (route again from here). */
export const GONE_ARRIVED = 1, GONE_FAILED = 2, ROUTE_NOW = 3;

/** Pass 3 for vehicle i. Returns 0 or one of the codes above. */
export function commit(tr: TrafficCore, i: number): number {
  const st = tr.st, rc = tr.rc, qi = tr.qi, me = i + 1;
  const half = st.vlen[i] * 0.5, s0 = st.s[i];
  let s = s0 + tr.ds[i];
  let v = tr.newV[i];
  const pos = st.pos[i], n = st.pathLen[i];
  if (pos === n - 1) {
    st.s[i] = s;
    st.v[i] = v;
    track(tr, i, s - s0, v);
    if (s >= st.end[i]) return GONE_ARRIVED;
    releaseBehind(tr, i);
    return 0;
  }
  const end = st.end[i];
  // The front crossing into a plain tile must own that queue's entry (and the left lane's, when changing lanes).
  if (s + half > end) {
    const ns = tr.pathSlot(i, pos + 1);
    if (ns >= 0 && !rc.isJunction(ns)) {
      const h = st.hout[i];
      const lane = st.nextLane[i] !== NO_LANE ? st.nextLane[i] : rc.inheritLane(ns, h, rc.offset(st.slot[i], st.lane[i]));
      st.nextLane[i] = lane;
      const qT = queueOf(ns, h, lane);
      if (qi.owner[qT] !== me) {
        const inherit = rc.inheritLane(ns, h, rc.offset(st.slot[i], st.lane[i]));
        const qO = lane !== inherit && Math.abs(rc.offset(ns, lane) - rc.offset(ns, inherit)) > 0.05 ? queueOf(ns, h, inherit) : -1;
        if (qi.owner[qT] === 0 && (qO < 0 || qi.owner[qO] === 0 || qi.owner[qO] === me)) {
          qi.owner[qT] = me;
          if (qO >= 0) qi.owner[qO] = me;
        } else {
          s = Math.max(s0, end - half - 1e-4);
          if (s > s0 + tr.ds[i]) s = s0 + tr.ds[i];
          v = 0;
        }
      }
    }
  }
  st.v[i] = v;
  track(tr, i, s - s0, v);
  if (s < end) {
    st.s[i] = s;
    releaseBehind(tr, i);
    return 0;
  }
  return enterNext(tr, i, s - end);
}

/** Stuck and waiting counters. */
function track(tr: TrafficCore, i: number, moved: number, v: number): void {
  const st = tr.st;
  st.stuckAcc[i] += moved;
  if (st.stuckAcc[i] >= STUCK_DISTANCE) { st.stuck[i] = 0; st.stuckAcc[i] = 0; }
  else if (st.stuck[i] < 65535) st.stuck[i]++;
  if (v < 0.05) { if (st.wait[i] < 65535) st.wait[i]++; } else st.wait[i] = 0;
}

/** Moves vehicle i onto its next path tile with `over` tiles of overshoot. */
function enterNext(tr: TrafficCore, i: number, over: number): number {
  const st = tr.st, rc = tr.rc, qi = tr.qi, g = tr.graph;
  const oldSlot = st.slot[i], h = st.hout[i];
  // A ring exit ends in the arm's outgoing lane, right of the heading, from either ring lane (ringLanes.ts).
  const ringExit = (rc.flags[oldSlot] & RC_RING) !== 0 && h === rc.ringOut[oldSlot];
  const oldOff = ringExit ? Math.abs(rc.offset(oldSlot, st.lane[i])) : rc.offset(oldSlot, st.lane[i]);
  const k = st.pos[i] + 1;
  const ns = tr.pathSlot(i, k);
  if (ns < 0 || g.next[oldSlot * 4 + h] !== ns) return GONE_FAILED;
  const hc = tr.holdCode(i, k);
  const lane = hc >= 0 ? codeLane(hc) : st.nextLane[i] !== NO_LANE ? st.nextLane[i] : rc.inheritLane(ns, h, oldOff);
  noteTraversal(tr, oldSlot, st.hin[i], h, st.enterTick[i]);
  const oldQ = st.queue[i];
  if (qi.owner[oldQ] === i + 1) qi.owner[oldQ] = 0;
  qi.remove(st, i);
  st.pos[i] = k;
  st.key[i] = st.paths[i][k];
  st.slot[i] = ns;
  st.hin[i] = h;
  const hout = tr.outDir(i, k);
  st.hout[i] = hout;
  st.lane[i] = lane;
  st.nextLane[i] = NO_LANE;
  const len = rc.moveLen(ns, h, hout, lane);
  st.len[i] = len;
  st.end[i] = k === st.pathLen[i] - 1 ? 0.5 * len : len;
  st.s[i] = over;
  const newOff = rc.offset(ns, lane);
  st.fromOff[i] = Math.abs(newOff - oldOff) > 1e-4 ? oldOff : Number.NaN;
  qi.append(st, queueOf(ns, h, lane), i);
  st.enterTick[i] = tr.tick;
  st.arrive[i] = -1;
  if (rc.isJunction(ns)) { st.flags[i] &= ~F_STOPPED; st.stopT[i] = 0; }
  if (st.exitPos[i] === k) tr.releaseExit(i);
  releaseBehind(tr, i);
  // The move through the new tile must still be legal (the road may have changed under the path).
  if (k + 1 < st.pathLen[i]) {
    const nn = tr.pathSlot(i, k + 1);
    if (nn < 0 || g.next[ns * 4 + hout] !== nn || !g.canMove(ns, h, hout)) return ROUTE_NOW;
  }
  return 0;
}

/** Releases junction holds, queue entries and lane-change claims the vehicle has fully left. */
function releaseBehind(tr: TrafficCore, i: number): void {
  const st = tr.st, qi = tr.qi, me = i + 1;
  const pos = st.pos[i], rearIn = st.s[i] - st.vlen[i] * 0.5 >= 0;
  const b = i * HOLDS;
  for (let h = 0; h < HOLDS; h++) {
    const p = st.holdPos[b + h];
    if (p < 0 || p >= pos || (p === pos - 1 && !rearIn)) continue;
    const s = tr.pathSlot(i, p);
    if (s >= 0) tr.removeHolder(s, i);
    st.holdPos[b + h] = -1;
  }
  if (!rearIn) return;
  const q = st.queue[i];
  if (qi.owner[q] === me) qi.owner[q] = 0;
  const other = q ^ 1;
  if (qi.owner[other] === me && (Number.isNaN(st.fromOff[i]) || st.s[i] >= 0.7 * st.len[i])) qi.owner[other] = 0;
}
