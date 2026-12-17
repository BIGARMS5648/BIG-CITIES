// Fitting vehicles to the roads after an edit: lanes on re-typed pieces, reservations on changed
// pieces, and the overlap check for vehicles moved across the road. Called by Traffic.onRoadsChanged.
import { HARD_GAP } from '../../content/vehicles';
import { JH, TYPE_SHIFT, type TrafficCore } from './core';
import { codeHout } from './conflicts';
import { holdsConflict } from './intersections';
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

/**
 * Whether the move through slot s that leaves with heading hout changed shape in the road change
 * being applied: the slot changed hands, the move now ends in another lane (exitIx), or the ring
 * around it changed. (A junction's conflict table also changes when only other moves changed;
 * that alone keeps a vehicle: recheckHolders sees to the holders being still apart.)
 */
function moveChanged(tr: TrafficCore, s: number, hout: number): boolean {
  if (s >= tr.oldKeys.length || tr.oldKeys[s] !== tr.graph.keys[s]) return true;
  return tr.oldExitIx[s * 4 + hout] !== tr.rc.exitIx[s * 4 + hout] || tr.oldRingOut[s] !== tr.rc.ringOut[s];
}

/** Whether slot s's conflict table changed in the road change being applied. */
const ctabChanged = (tr: TrafficCore, s: number): boolean =>
  s >= tr.oldKeys.length || tr.oldKeys[s] !== tr.graph.keys[s] || tr.oldCtab[s] !== tr.rc.ctab[s];

/**
 * After its piece (or the next) changed: lane within the piece's lanes now, move length, next
 * lane. False when the vehicle is inside a junction that was re-typed, lost its lane or whose
 * moves changed shape (its reservation no longer describes its path).
 */
export function fitLanes(tr: TrafficCore, i: number, merged: number[]): boolean {
  const st = tr.st, rc = tr.rc, s = st.slot[i], pos = st.pos[i], n = st.pathLen[i];
  // In a junction whose move for this vehicle changed shape (it now ends in another lane): the
  // reservation no longer describes the path drawn through it.
  if (rc.isJunction(s) && moveChanged(tr, s, st.hout[i])) return false;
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
 * False when that junction was re-typed, its moves changed shape under its front or the vehicle's way
 * out of it is now another (the vehicle has to go).
 */
export function dropChangedHolds(tr: TrafficCore, i: number, changed: ReadonlySet<number>): boolean {
  const st = tr.st, b = i * HOLDS, pos = st.pos[i], path = st.paths[i], n = st.pathLen[i];
  const frontIn = st.s[i] + st.vlen[i] * 0.5 > st.end[i];
  let touched = false;
  for (let h = 0; h < HOLDS; h++) {
    const p = st.holdPos[b + h];
    if (p <= pos) continue;
    if (frontIn && p === pos + 1) {
      // Its front is in that junction already: it goes on, unless the junction was re-typed, its
      // move there changed shape, or the move it would make now is another one (on the path's last
      // tile the way on follows the rules: an edit that makes straight on legal ends a turn).
      const js = tr.graph.slot(path[p]), m = st.holdMove[b + h];
      if (js < 0 || m >> TYPE_SHIFT !== tr.rc.type[js] || moveChanged(tr, js, codeHout(m)) || codeHout(m) !== tr.outDir(i, p)) return false;
      continue;
    }
    if (changed.has(path[p]) || (p + 1 < n && changed.has(path[p + 1]))) touched = true;
  }
  if (!touched) return true;
  for (let h = 0; h < HOLDS; h++) if (st.holdPos[b + h] > (frontIn ? pos + 1 : pos)) st.holdPos[b + h] = -1;
  st.exitPos[i] = -1; // promised room is re-derived by rebuildIndex
  return true;
}

/**
 * After rebuildIndex in a road change: in each junction whose conflict table changed, two holders
 * whose moves conflict under the new table but did not under the old one cannot both stay (holds
 * are granted only to moves apart from every other holder). Of such a pair, a vehicle whose front
 * is not in the junction yet gives up its holds from there on and asks again; else the one with
 * the higher index goes (`drop`). With unchanged moves the tables agree on them, so this finds
 * nothing in practice; it keeps the rule true whatever the tables. True when anything changed
 * (indexes need rebuilding).
 */
export function recheckHolders(tr: TrafficCore, drop: (i: number) => void): boolean {
  const st = tr.st, rc = tr.rc, n = Math.min(rc.cap, tr.oldCtab.length);
  let any = false;
  for (let s = 0; s < n; s++) {
    if (!rc.isJunction(s) || !ctabChanged(tr, s) || tr.jhN[s] < 2) continue;
    const t = rc.ctab[s], t0 = tr.oldCtab[s], key = tr.graph.keys[s], base = s * JH;
    for (let a = 0; a < tr.jhN[s]; a++) {
      for (let c = a + 1; c < tr.jhN[s]; c++) {
        const va = tr.jhV[base + a], vc = tr.jhV[base + c];
        if (!st.alive[va] || !st.alive[vc] || va === vc) continue;
        const ma = tr.jhM[base + a], mc = tr.jhM[base + c];
        if (!holdsConflict(t, ma, mc) || holdsConflict(t0, ma, mc)) continue;
        const pa = outside(tr, va, key), pc = outside(tr, vc, key);
        if (pc >= 0) release(tr, vc, pc);
        else if (pa >= 0) release(tr, va, pa);
        else drop(va > vc ? va : vc);
        any = true;
      }
    }
  }
  return any;
}

/** Path index of the junction `key` ahead of vehicle i while its front is not in it yet, else −1. */
function outside(tr: TrafficCore, i: number, key: number): number {
  const st = tr.st, pos = st.pos[i];
  if (st.key[i] === key) return -1;
  for (let k = pos + 1; k < st.pathLen[i]; k++) {
    if (st.paths[i][k] !== key) continue;
    return k === pos + 1 && st.s[i] + st.vlen[i] * 0.5 > st.end[i] ? -1 : k;
  }
  return -1;
}

/** Vehicle i gives up its holds from path index p on and its promised exit (it asks again). */
function release(tr: TrafficCore, i: number, p: number): void {
  const st = tr.st;
  for (let h = i * HOLDS; h < i * HOLDS + HOLDS; h++) if (st.holdPos[h] >= p) st.holdPos[h] = -1;
  st.exitPos[i] = -1;
}
