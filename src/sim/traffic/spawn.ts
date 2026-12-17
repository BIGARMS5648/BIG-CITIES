// Placing a new vehicle: it appears standing at the middle of its first tile on a straight move
// towards the second, only where a stretch of its length + 0.2 around that point is free, no
// vehicle behind would have to brake harder than it can, and no room there is promised to a
// vehicle leaving a junction, and no vehicle behind holds a reservation further on (it would wait
// for the newcomer, which may wait for room that vehicle was promised). On a junction tile it also needs that junction (chain) to itself.
import { BRAKE } from '../../content/vehicles';
import { ROOM_MARGIN, TYPE_SHIFT, type TrafficCore } from './core';
import { moveCode } from './conflicts';
import { queueOf } from './queues';
import { HOLDS, NO_LANE } from './state';
import { stepDir } from './roadCache';

const SPAWN_S = 0.5;
const CLEAR = 0.1;

/**
 * Sets up vehicle i (already allocated, path stored, kind/model/length set) on its first tile.
 * Returns false (and changes nothing visible) when there is no room right now.
 */
export function place(tr: TrafficCore, i: number): boolean {
  const st = tr.st, rc = tr.rc, qi = tr.qi, g = tr.graph;
  const path = st.paths[i], n = st.pathLen[i];
  const fs = g.slot(path[0]);
  const h = stepDir(path[0], path[1]);
  // The first move: straight, except on a bend, where it is the bend itself (so the vehicle joins
  // the queue of the traffic it will share the lane with). Dead ends must be empty.
  const conn = rc.conn[fs], sides = (conn & 1) + ((conn >> 1) & 1) + ((conn >> 2) & 1) + ((conn >> 3) & 1);
  let hin = h;
  if (sides === 2 && conn !== 5 && conn !== 10) hin = (((conn & ~(1 << h)) === 0 ? h : 31 - Math.clz32(conn & ~(1 << h))) + 2) & 3;
  if (sides === 1) {
    for (let x = fs * 8; x < fs * 8 + 8; x++) if (qi.head[x] >= 0 || qi.owner[x] !== 0) return false;
  }
  const lane = tr.chooseLaneOn(path, n, 0, fs, hin, rc.offset(fs, rc.laneRange(fs, hin) & 1));
  const q = queueOf(fs, hin, lane);
  const half = st.vlen[i] * 0.5, at = SPAWN_S * rc.moveLen(fs, hin, h, lane), lenFirst = rc.moveLen(fs, hin, h, lane);
  const lo = at - half - CLEAR, hi = at + half + CLEAR;
  if (qi.owner[q] !== 0 || qi.pend[q] > 0) return false;
  for (let v = qi.head[q]; v >= 0; v = st.behind[v]) {
    const vh = st.vlen[v] * 0.5;
    if (st.s[v] - vh < hi && st.s[v] + vh > lo) return false;
    if (st.s[v] < at && (lo - (st.s[v] + vh) < (st.v[v] * st.v[v]) / (2 * BRAKE) + 0.05 || reserved(tr, v))) return false;
  }
  // Vehicles on the tile behind heading into this one.
  const back = g.link[fs * 4 + ((hin + 2) & 3)];
  if (back >= 0) {
    for (let bq = back * 8; bq < back * 8 + 8; bq++) {
      for (let v = qi.head[bq]; v >= 0; v = st.behind[v]) {
        if (st.hout[v] !== hin || st.pos[v] + 1 >= st.pathLen[v] || st.paths[v][st.pos[v] + 1] !== path[0]) continue;
        const dist = st.end[v] - st.s[v] - st.vlen[v] * 0.5 + lo;
        if (dist < (st.v[v] * st.v[v]) / (2 * BRAKE) + 0.05 || reserved(tr, v)) return false;
      }
    }
  }
  // A vehicle on the next tile whose rear still sticks back into this one.
  const ns = g.slot(path[1]);
  if (ns < 0) return false;
  for (let l = 0; l < 2; l++) {
    const t = qi.tail[queueOf(ns, h, l)];
    if (t >= 0 && lenFirst + st.s[t] - st.vlen[t] * 0.5 < hi + CLEAR) return false;
  }
  // On a junction tile: the whole chain must be free of holders and the exit must have room.
  if (rc.isJunction(fs)) {
    const c = tr.chainLength(i, 0);
    let off = rc.offset(fs, lane);
    for (let k = 0; k < c; k++) if (tr.jhN[g.slot(path[k])] > 0) return false;
    if (c < n) {
      const es = g.slot(path[c]), hE = stepDir(path[c - 1], path[c]);
      for (let k = 1; k < c; k++) off = rc.offset(g.slot(path[k]), rc.inheritLane(g.slot(path[k]), stepDir(path[k - 1], path[k]), off));
      const lE = rc.inheritLane(es, hE, off);
      const room = st.vlen[i] + ROOM_MARGIN;
      if (tr.freeAt(queueOf(es, hE, lE)) < room) return false;
      st.exitPos[i] = c; st.exitLane[i] = lE; st.exitRoom[i] = room;
      qi.pend[queueOf(es, hE, lE)] += room;
    }
    off = rc.offset(fs, lane);
    for (let k = 0; k < c; k++) {
      const ks = g.slot(path[k]);
      const hk = k === 0 ? hin : stepDir(path[k - 1], path[k]);
      const l = k === 0 ? lane : rc.inheritLane(ks, hk, off);
      off = rc.offset(ks, l);
      const code = moveCode(hk, k + 1 < n ? stepDir(path[k], path[k + 1]) : hk, l) | (rc.type[ks] << TYPE_SHIFT);
      tr.addHolder(ks, i, code);
      st.holdPos[i * HOLDS + k] = k;
      st.holdMove[i * HOLDS + k] = code;
    }
  }
  st.key[i] = path[0];
  st.slot[i] = fs;
  st.pos[i] = 0;
  st.hin[i] = hin;
  st.hout[i] = h;
  st.lane[i] = lane;
  st.nextLane[i] = NO_LANE;
  st.fromOff[i] = Number.NaN;
  st.len[i] = rc.moveLen(fs, hin, h, lane);
  st.end[i] = st.len[i];
  st.s[i] = SPAWN_S * st.len[i];
  st.v[i] = 0;
  qi.insert(st, q, i);
  return true;
}

/** Whether vehicle v holds a junction reservation or promised exit room. */
function reserved(tr: TrafficCore, v: number): boolean {
  const st = tr.st;
  if (st.exitPos[v] >= 0) return true;
  for (let h = v * HOLDS; h < v * HOLDS + HOLDS; h++) if (st.holdPos[h] >= 0) return true;
  return false;
}
