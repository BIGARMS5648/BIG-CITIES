// Everything derived from the per-vehicle state — queues and their order, junction holder lists,
// promised exit room and queue-entry owners — rebuilt from the vehicles alone. Used after a load
// and after every road change; it reproduces exactly what the incremental bookkeeping keeps.
import { HOLDS, NO_LANE } from './state';
import { queueOf } from './queues';
import { stepDir, type RoadCache } from './roadCache';
import type { TrafficCore } from './core';

export function rebuildIndex(tr: TrafficCore): void {
  const st = tr.st, rc = tr.rc, qi = tr.qi, g = tr.graph;
  qi.reset(rc.cap);
  for (let i = 0; i < st.hwm; i++) { st.queue[i] = -1; st.ahead[i] = -1; st.behind[i] = -1; }
  const list: number[] = [];
  for (let i = 0; i < st.hwm; i++) if (st.alive[i]) list.push(i);
  const qOf = (i: number) => queueOf(st.slot[i], st.hin[i], st.lane[i]);
  list.sort((a, b) => qOf(a) - qOf(b) || st.s[b] - st.s[a] || a - b);
  for (const i of list) qi.append(st, qOf(i), i);
  // Junction holders (holds on tiles that are no longer junctions are dropped).
  tr.resetHolds();
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i]) continue;
    for (let h = 0; h < HOLDS; h++) {
      const p = st.holdPos[i * HOLDS + h];
      if (p < 0) continue;
      const s = p < st.pathLen[i] ? g.slot(st.paths[i][p]) : -1;
      if (s < 0 || !rc.isJunction(s) || !tr.addHolder(s, i, st.holdMove[i * HOLDS + h])) st.holdPos[i * HOLDS + h] = -1;
    }
    const e = st.exitPos[i];
    if (e >= 0) {
      const s = e < st.pathLen[i] ? g.slot(st.paths[i][e]) : -1;
      if (s < 0) st.exitPos[i] = -1;
      else qi.pend[queueOf(s, stepDir(st.paths[i][e - 1], st.paths[i][e]), st.exitLane[i])] += st.exitRoom[i];
    }
  }
  // Entry owners, from positions: a rear still behind the border of a plain tile owns its own queue's entry; a
  // lane change still in its first part owns the lane it left; a front across the border owns the
  // next plain tile's queue entry.
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i]) continue;
    const me = i + 1, half = st.vlen[i] * 0.5, q = st.queue[i];
    if (st.s[i] - half < 0 && st.pos[i] > 0 && !rc.isJunction(st.slot[i]) && qi.owner[q] === 0) qi.owner[q] = me;
    if (!Number.isNaN(st.fromOff[i]) && !rc.isJunction(st.slot[i]) && (st.s[i] - half < 0 || st.s[i] < 0.7 * st.len[i])
      && changedFrom(rc, st.slot[i], st.hin[i], st.lane[i], st.fromOff[i]) && qi.owner[q ^ 1] === 0) qi.owner[q ^ 1] = me;
    const k = st.pos[i] + 1;
    if (k < st.pathLen[i] && st.s[i] + half > st.end[i]) {
      const ns = g.slot(st.paths[i][k]);
      if (ns >= 0 && !rc.isJunction(ns)) {
        const inherit = rc.inheritLane(ns, st.hout[i], rc.offset(st.slot[i], st.lane[i]));
        const lane = st.nextLane[i] !== NO_LANE ? st.nextLane[i] : inherit;
        st.nextLane[i] = lane;
        const nq = queueOf(ns, st.hout[i], lane);
        if (qi.owner[nq] === 0) qi.owner[nq] = me;
        // Changing lanes over the border: the lane it comes from is its too (as in motion.commit).
        if (lane !== inherit && Math.abs(rc.offset(ns, lane) - rc.offset(ns, inherit)) > 0.05) {
          const oq = queueOf(ns, st.hout[i], inherit);
          if (qi.owner[oq] === 0) qi.owner[oq] = me;
        }
      }
    }
  }
}

/**
 * Whether a vehicle in `lane` of `slot` that came from lane offset `from` is changing out of the
 * other lane: the lane it would have kept (inherit) is the other one, and the two lie apart — the
 * rule motion.ts uses when it takes the old lane's entry (any road type's offsets, e.g. dirt 0.14
 * into a one-way's ±0.155).
 */
function changedFrom(rc: RoadCache, slot: number, hin: number, lane: number, from: number): boolean {
  const inherit = rc.inheritLane(slot, hin, from);
  return inherit !== lane && Math.abs(rc.offset(slot, lane) - rc.offset(slot, inherit)) > 0.05;
}
