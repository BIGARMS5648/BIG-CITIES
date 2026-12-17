// Fitting vehicles to the roads after an edit: lanes on re-typed pieces, reservations on changed
// pieces, and the overlap check for vehicles moved across the road. Called by Traffic.onRoadsChanged.
import { HARD_GAP } from '../../content/vehicles';
import { TYPE_SHIFT, type TrafficCore } from './core';
import { queueOf } from './queues';
import { HOLDS, NO_LANE } from './state';

/** Lateral offset vehicle i is drawn at (its lane, blended from the old lane after a change). */
export function drawnOffset(tr: TrafficCore, i: number): number {
  const st = tr.st, off = tr.rc.offset(st.slot[i], st.lane[i]), from = st.fromOff[i];
  if (Number.isNaN(from)) return off;
  const t = st.s[i] / st.len[i], tc = t < 0 ? 0 : t > 1 ? 1 : t;
  return off + (from - off) * (1 - tc * tc * (3 - 2 * tc));
}

/** Whether vehicle i is closer than HARD_GAP to its neighbour ahead or behind in its lane. */
export function crowded(tr: TrafficCore, i: number): boolean {
  const st = tr.st, rc = tr.rc, qi = tr.qi, g = tr.graph, half = st.vlen[i] * 0.5;
  const a = st.ahead[i], b = st.behind[i], pos = st.pos[i];
  if (a >= 0 && st.s[a] - st.vlen[a] * 0.5 - st.s[i] - half < HARD_GAP) return true;
  if (b >= 0 && st.s[i] - half - st.s[b] - st.vlen[b] * 0.5 < HARD_GAP) return true;
  if (a < 0 && pos + 1 < st.pathLen[i]) {
    const ns = g.slot(st.paths[i][pos + 1]);
    const lane = st.nextLane[i] !== NO_LANE ? st.nextLane[i] : rc.inheritLane(ns, st.hout[i], rc.offset(st.slot[i], st.lane[i]));
    const t = qi.tail[queueOf(ns, st.hout[i], lane)];
    if (t >= 0 && st.end[i] - st.s[i] - half + st.s[t] - st.vlen[t] * 0.5 < HARD_GAP) return true;
  }
  if (b < 0) {
    const ps = g.link[st.slot[i] * 4 + ((st.hin[i] + 2) & 3)];
    for (let q = ps * 8; ps >= 0 && q < ps * 8 + 8; q++) {
      const v = qi.head[q];
      if (v < 0 || st.hout[v] !== st.hin[i] || st.paths[v][st.pos[v] + 1] !== st.key[i]) continue;
      if (st.s[i] - half - (st.s[v] + st.vlen[v] * 0.5 - st.end[v]) < HARD_GAP) return true;
    }
  }
  return false;
}

/** Whether slot s's conflict table changed in the road change being applied. */
const ctabChanged = (tr: TrafficCore, s: number): boolean => s < tr.oldCtab.length && tr.oldCtab[s] !== tr.rc.ctab[s];

/**
 * After its piece (or the next) changed: lane within the piece's lanes now, move length, next
 * lane. False when the vehicle is inside a junction that was re-typed, lost its lane or whose
 * moves changed shape (its reservation no longer describes its path).
 */
export function fitLanes(tr: TrafficCore, i: number, merged: number[]): boolean {
  const st = tr.st, rc = tr.rc, s = st.slot[i], pos = st.pos[i], n = st.pathLen[i];
  // A junction whose moves changed shape (an exit now ends in another lane): the reservation no
  // longer describes the path drawn through it.
  if (rc.isJunction(s) && ctabChanged(tr, s)) return false;
  if (rc.type[s] !== tr.oldType[i]) {
    // Re-typed under the vehicle: in a junction its reservation no longer fits; elsewhere it keeps
    // its place across the road (the closest lane now).
    if (rc.isJunction(s)) return false;
    st.lane[i] = rc.inheritLane(s, st.hin[i], tr.oldOff[i]);
    st.fromOff[i] = Number.NaN;
  }
  const r = rc.laneRange(s, st.hin[i]);
  if (st.lane[i] < r >> 1 || st.lane[i] > (r & 1)) {
    if (rc.isJunction(s)) return false;
    st.lane[i] = r >> 1;
    st.fromOff[i] = Number.NaN;
  }
  if (tr.oldType[i] >= 0 && Math.abs(drawnOffset(tr, i) - tr.oldOff[i]) > 0.01) merged.push(i);
  const len = rc.moveLen(s, st.hin[i], st.hout[i], st.lane[i]);
  st.len[i] = len;
  st.end[i] = pos === n - 1 ? 0.5 * len : len;
  // The next lane was chosen under the old pieces: choose again, or (front already across) keep
  // straight on in the lane the vehicle is in.
  if (st.nextLane[i] !== NO_LANE && pos + 1 < n) {
    st.nextLane[i] = st.s[i] + st.vlen[i] * 0.5 > st.end[i]
      ? rc.inheritLane(tr.graph.slot(st.paths[i][pos + 1]), st.hout[i], rc.offset(s, st.lane[i]))
      : NO_LANE;
  }
  return true;
}

/**
 * Reservations ahead that touch a changed piece are given up (with the promised exit room) and
 * asked for again under the new rules — unless the vehicle's front is already in the junction.
 * False when that junction was re-typed or its moves changed shape under its front (the vehicle has to go).
 */
export function dropChangedHolds(tr: TrafficCore, i: number, changed: ReadonlySet<number>): boolean {
  const st = tr.st, b = i * HOLDS, pos = st.pos[i], path = st.paths[i], n = st.pathLen[i];
  const frontIn = st.s[i] + st.vlen[i] * 0.5 > st.end[i];
  let touched = false;
  for (let h = 0; h < HOLDS; h++) {
    const p = st.holdPos[b + h];
    if (p <= pos) continue;
    if (frontIn && p === pos + 1) {
      // Its front is in that junction already: it goes on, unless the junction was re-typed.
      const js = tr.graph.slot(path[p]);
      if (js < 0 || st.holdMove[b + h] >> TYPE_SHIFT !== tr.rc.type[js] || ctabChanged(tr, js)) return false;
      continue;
    }
    if (changed.has(path[p]) || (p + 1 < n && changed.has(path[p + 1]))) touched = true;
  }
  if (!touched) return true;
  for (let h = 0; h < HOLDS; h++) if (st.holdPos[b + h] > (frontIn ? pos + 1 : pos)) st.holdPos[b + h] = -1;
  st.exitPos[i] = -1; // promised room is re-derived by rebuildIndex
  return true;
}
