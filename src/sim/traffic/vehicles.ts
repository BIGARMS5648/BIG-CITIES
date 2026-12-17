// The vehicle simulation: every car trip is one vehicle driving its route tile by tile, lane by
// lane, following the vehicle ahead, stopping at junctions until it holds a reservation, and
// leaving at the middle of its last tile. See motion.ts (car following, lane changes, tile
// transitions) and intersections.ts (junction rules). Deterministic: vehicles are processed in
// ascending slot order, junctions in ascending graph slot order, and no step allocates.
import type { World } from '../world';
import * as P from '../protocol';
import { Q_H, tileX, tileZ, type Dir } from '../types';
import type { RoadGraph } from '../roads/graph';
import { findPath, pathCost } from '../roads/path';
import * as CV from '../../content/vehicles';
import * as L from './lanes';
import { TYPE_SHIFT, TrafficCore } from './core';
import { stepCongestion } from './congestion';
import { resolveJunctions, signalPhase } from './intersections';
import * as M from './motion';
import { rebuildIndex } from './rebuild';
import * as R from './roadCache';
import { place } from './spawn';
import { queueOf } from './queues';
import * as S from './state';
import { KINDS, KIND_INDEX, SPAWN_ARRIVED, SPAWN_BUSY, SPAWN_NO_ROUTE, type TripSpec, type VehicleInfo } from './types';
import { loadTraffic, hashTraffic, saveTraffic, type TrafficState } from './persist';
// Imported names copied into module constants: in tsx/vitest builds an imported binding is a
// getter call, which costs ~20 % in the per-vehicle loops.
const { F_FLAGS, F_HEADING, F_ID, F_MODEL, F_PITCH, F_X, FLAG_BRAKING, FLAG_TUNNEL, FRAME_STRIDE } = P;
const { HARD_GAP, PATH_BUDGET, REROUTE_BUDGET, REROUTE_WAIT_TICKS, SIGNAL_CYCLE, STUCK_TICKS, VEHICLES } = CV;
const { lanePointInto } = L;
const { GONE_ARRIVED, GONE_FAILED, ROUTE_NOW, commit, lookAhead, plan } = M;
const { RC_TUNNEL, SPEED } = R;
const { F_BRAKING, F_REROUTE, F_WAIT_ROUTED, HOLDS, NO_LANE } = S;

export { SPAWN_ARRIVED, SPAWN_BUSY, SPAWN_NO_ROUTE, type TripSpec, type VehicleInfo };

export class Traffic extends TrafficCore {
  private reqHead = new Int32Array(0);
  private reqNext = new Int32Array(0);
  private granted = new Int32Array(0);
  private point = new Float32Array(4);

  constructor(w: World, g: RoadGraph) {
    super(w, g);
    this.syncRoads();
  }

  /** Live vehicles. */
  get count(): number { return this.st.count; }

  /** Congestion per (slot × 4 + leaving heading), for findPath and the traffic view. */
  get congestion(): Float32Array { return this.cong.values; }

  /**
   * Starts a trip. Returns the vehicle id, SPAWN_BUSY (no room on the first tile right now, or the
   * tick's path searches are used up — retry later), SPAWN_NO_ROUTE, or SPAWN_ARRIVED (from === to:
   * reported as arrived by the next step(), no vehicle).
   */
  spawn(trip: TripSpec): number {
    const g = this.graph;
    if (!trip || !Number.isInteger(trip.from) || !Number.isInteger(trip.to) || !Object.hasOwn(KIND_INDEX, trip.kind)) return SPAWN_NO_ROUTE;
    if (g.slot(trip.from) < 0 || g.slot(trip.to) < 0) return SPAWN_NO_ROUTE;
    if (trip.from === trip.to) { this.pendingArrived.push(trip); return SPAWN_ARRIVED; }
    const opts = { vehicle: trip.kind, congestion: this.cong.values };
    let path: readonly number[] | null = null;
    const p = trip.path;
    if (p && p.length >= 2 && p[0] === trip.from && p[p.length - 1] === trip.to && pathCost(g, p, opts) !== Infinity) path = p;
    if (!path) {
      if (this.budget <= 0) return SPAWN_BUSY;
      this.budget--;
      path = findPath(g, trip.from, trip.to, opts);
      if (!path) return SPAWN_NO_ROUTE;
    }
    const st = this.st, i = st.alloc();
    this.ensureScratch();
    const model = Number.isInteger(trip.model) && trip.model >= 0 && trip.model < VEHICLES.length ? trip.model : 0;
    st.setPath(i, path);
    st.model[i] = model;
    st.kind[i] = KIND_INDEX[trip.kind];
    st.vlen[i] = VEHICLES[model].length;
    st.speedF[i] = VEHICLES[model].speedFactor;
    this.resetVehicle(i);
    if (!place(this, i)) {
      for (let h = 0; h < HOLDS; h++) st.holdPos[i * HOLDS + h] = -1;
      st.unalloc(i);
      return SPAWN_BUSY;
    }
    const { path: _cached, ...rest } = trip;
    st.trips[i] = rest;
    st.spawnTick[i] = this.tick;
    st.enterTick[i] = this.tick;
    return st.id(i);
  }

  private resetVehicle(i: number): void {
    const st = this.st;
    st.stuck[i] = 0; st.stuckAcc[i] = 0; st.wait[i] = 0; st.arrive[i] = -1; st.stopT[i] = 0; st.flags[i] = 0;
    for (let h = 0; h < HOLDS; h++) st.holdPos[i * HOLDS + h] = -1;
    st.exitPos[i] = -1; st.exitLane[i] = NO_LANE; st.exitRoom[i] = 0;
    st.queue[i] = -1; st.ahead[i] = -1; st.behind[i] = -1;
  }

  /** Trips that arrived during the last step() (reused array, valid until the next step()). */
  takeArrivals(): readonly TripSpec[] { return this.arrivals; }
  /** Trips that failed during the last step() or a road change since (reused array). */
  takeFailures(): readonly TripSpec[] { return this.failures; }

  /** One tick. */
  step(): void {
    this.tick++;
    this.arrivals.length = 0;
    this.failures.length = 0;
    for (const t of this.pendingArrived) this.arrivals.push(t);
    this.pendingArrived.length = 0;
    this.budget = PATH_BUDGET;
    const st = this.st;
    this.ensureScratch();
    this.processReroutes();
    // 1. look ahead, gather junction requests.
    if (this.reqNext.length < st.cap) { this.reqNext = new Int32Array(st.cap); this.granted = new Int32Array(st.cap); }
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      lookAhead(this, i);
      const k = this.reqK[i];
      if (k < 0) continue;
      const j = this.pathSlot(i, k);
      if (st.arrive[i] < 0) st.arrive[i] = this.tick;
      this.reqNext[i] = this.reqHead[j];
      this.reqHead[j] = i;
    }
    // Requests were linked newest first; resolution sorts them.
    const ng = resolveJunctions(this, this.reqHead, this.reqNext, this.granted);
    for (let k = 0; k < ng; k++) lookAhead(this, this.granted[k]);
    // 2. plan, 3. commit.
    for (let i = 0; i < st.hwm; i++) if (st.alive[i]) plan(this, i);
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      const r = commit(this, i);
      if (r === GONE_ARRIVED) this.finish(i, true, false);
      else if (r === GONE_FAILED) this.finish(i, false, false);
      else if (r === ROUTE_NOW && !this.reroute(i, true)) this.finish(i, false, false);
    }
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      if (st.stuck[i] >= STUCK_TICKS) { this.finish(i, false, true); continue; }
      if (st.wait[i] === 0) st.flags[i] &= ~F_WAIT_ROUTED;
      else if (st.wait[i] >= REROUTE_WAIT_TICKS && !(st.flags[i] & F_WAIT_ROUTED)) st.flags[i] |= F_REROUTE | F_WAIT_ROUTED;
    }
    stepCongestion(this, this.waited);
  }

  /** Flagged re-routes, ascending id, within the per-tick budgets. */
  private processReroutes(): void {
    const st = this.st;
    let considered = 0;
    for (let i = 0; i < st.hwm && considered < REROUTE_BUDGET && this.budget > 0; i++) {
      if (!st.alive[i] || !(st.flags[i] & F_REROUTE)) continue;
      considered++;
      if (this.holdsAhead(i)) continue; // wait until the reservation is used
      st.flags[i] &= ~F_REROUTE;
      if (st.pos[i] + 1 >= st.pathLen[i]) continue;
      this.budget--;
      if (!this.reroute(i, false) && !this.pathValid(i)) this.finish(i, false, false);
    }
  }

  private holdsAhead(i: number): boolean {
    const st = this.st;
    for (let h = 0; h < HOLDS; h++) if (st.holdPos[i * HOLDS + h] > st.pos[i]) return true;
    return st.exitPos[i] > st.pos[i] + 1;
  }

  /** Whether vehicle i's path is legal from its current move on. */
  private pathValid(i: number): boolean {
    const st = this.st, g = this.graph, path = st.paths[i], n = st.pathLen[i];
    let hin = st.hin[i];
    for (let j = st.pos[i]; j + 1 < n; j++) {
      const s = g.slot(path[j]), d = this.outDir(i, j), ns = g.slot(path[j + 1]);
      if (s < 0 || ns < 0 || g.next[s * 4 + d] !== ns || !g.canMove(s, hin as Dir, d as Dir)) return false;
      hin = d;
    }
    return g.slot(path[n - 1]) >= 0;
  }

  /** Whether vehicle i's current move (and its step onto the next tile) is still legal. */
  private moveValid(i: number): boolean {
    const st = this.st, g = this.graph, k = st.pos[i] + 1, s = st.slot[i];
    if (s < 0 || !g.canMove(s, st.hin[i] as Dir, st.hout[i] as Dir)) return false;
    if (k >= st.pathLen[i]) return true;
    const ns = g.slot(st.paths[i][k]);
    return ns >= 0 && g.next[s * 4 + st.hout[i]] === ns;
  }

  /**
   * New route to the trip's destination: from the current tile (the vehicle has just entered it,
   * so its move there may change) or from the next one (the current move stays). False: no route.
   */
  reroute(i: number, fromCurrent: boolean): boolean {
    const st = this.st, rc = this.rc, trip = st.trips[i]!;
    const start = fromCurrent ? st.pos[i] : st.pos[i] + 1;
    if (fromCurrent && rc.isJunction(st.slot[i])) return false; // its hold names the old move
    const route = findPath(this.graph, st.paths[i][start], trip.to, {
      vehicle: trip.kind, congestion: this.cong.values, startHeading: (fromCurrent ? st.hin[i] : st.hout[i]) as Dir,
    });
    if (!route) return false;
    if (st.exitPos[i] > start) this.releaseExit(i); // reads the old path
    const old = st.paths[i], n = start + route.length;
    let buf = old;
    if (buf.length < n) { buf = new Int32Array(n + 8); buf.set(old.subarray(0, start)); st.paths[i] = buf; }
    for (let k = 0; k < route.length; k++) buf[start + k] = route[k];
    st.pathLen[i] = n;
    if (fromCurrent) {
      const hout = this.outDir(i, st.pos[i]);
      st.hout[i] = hout;
      st.len[i] = rc.moveLen(st.slot[i], st.hin[i], hout, st.lane[i]);
      st.end[i] = st.pos[i] === n - 1 ? 0.5 * st.len[i] : st.len[i];
      st.nextLane[i] = NO_LANE;
    }
    return true;
  }

  /** Removes vehicle i: arrived, or failed (with a trip.failed event when `notify`). */
  private finish(i: number, arrived: boolean, notify: boolean): void {
    const st = this.st, trip = st.trips[i]!;
    if (notify) this.emit({ t: 'trip.failed', x: tileX(st.key[i] & 0xffff), z: tileZ(st.key[i] & 0xffff) });
    this.detach(i);
    (arrived ? this.arrivals : this.failures).push(trip);
    st.free(i);
  }

  /**
   * Writes FRAME_STRIDE floats per vehicle at out[offset…] in ascending slot order (F_* fields of
   * protocol.ts) and returns the count. Lane changes blend from the old lane over the first tile.
   */
  write(out: Float32Array, offset = 0): number {
    const st = this.st;
    let c = 0;
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      this.writeOne(i, out, offset + c * FRAME_STRIDE);
      c++;
    }
    return c;
  }

  /** Lateral offset vehicle i is drawn at (its lane, blended from the old lane after a change). */
  private drawnOffset(i: number): number {
    const st = this.st, off = this.rc.offset(st.slot[i], st.lane[i]), from = st.fromOff[i];
    if (Number.isNaN(from)) return off;
    const t = st.s[i] / st.len[i], tc = t < 0 ? 0 : t > 1 ? 1 : t;
    return off + (from - off) * (1 - tc * tc * (3 - 2 * tc));
  }

  private writeOne(i: number, out: Float32Array, o: number): void {
    const st = this.st, rc = this.rc, pt = this.point, slot = st.slot[i];
    const len = st.len[i], t = st.s[i] / len;
    lanePointInto(pt, 0, this.world, st.key[i], st.hin[i] as Dir, st.hout[i] as Dir, st.lane[i], t);
    let x = pt[0], z = pt[2], heading = pt[3];
    const from = st.fromOff[i];
    if (!Number.isNaN(from)) {
      // Lateral blend from the old lane offset (smoothstep over the tile), along the heading's right.
      const tc = t < 0 ? 0 : t > 1 ? 1 : t;
      const delta = from - rc.offset(slot, st.lane[i]);
      const lat = delta * (1 - tc * tc * (3 - 2 * tc));
      x += lat * Math.cos(heading);
      z += lat * Math.sin(heading);
      heading += Math.atan((-delta * 6 * tc * (1 - tc)) / len);
    }
    out[o + F_ID] = st.id(i);
    out[o + F_X] = x;
    out[o + F_X + 1] = pt[1];
    out[o + F_X + 2] = z;
    out[o + F_HEADING] = heading;
    let pitch = 0;
    const ramp = rc.ramp[slot];
    if (ramp !== 0) {
      const a = Math.atan(ramp * Q_H), up = rc.rampDir[slot];
      pitch = st.hin[i] === up ? a : st.hin[i] === ((up + 2) & 3) ? -a : 0;
    }
    out[o + F_PITCH] = pitch;
    out[o + F_MODEL] = st.model[i];
    out[o + F_FLAGS] = (rc.flags[slot] & RC_TUNNEL ? FLAG_TUNNEL : 0) | (st.flags[i] & F_BRAKING ? FLAG_BRAKING : 0);
  }

  /** Σ speed / Σ free speed over all vehicles; 1 when there are none. */
  flow(): number {
    const st = this.st, rc = this.rc;
    let sum = 0, free = 0;
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      sum += st.v[i];
      free += SPEED[rc.type[st.slot[i]]] * st.speedF[i];
    }
    return free > 0 ? sum / free : 1;
  }

  /** Vehicles per road slot (out.length ≥ graph.capacity). */
  segmentLoad(out: Uint16Array): void {
    out.fill(0);
    const st = this.st;
    for (let i = 0; i < st.hwm; i++) if (st.alive[i] && out[st.slot[i]] < 65535) out[st.slot[i]]++;
  }

  inspect(id: number): VehicleInfo | null {
    const st = this.st, i = st.indexOf(id);
    if (i < 0) return null;
    const trip = st.trips[i]!;
    const buf = new Float32Array(FRAME_STRIDE);
    this.writeOne(i, buf, 0);
    return {
      id, kind: KINDS[st.kind[i]], model: st.model[i], purpose: trip.purpose, origin: trip.origin, dest: trip.dest,
      x: buf[F_X], y: buf[F_X + 1], z: buf[F_X + 2], speed: st.v[i], waiting: st.v[i] < 0.05,
      path: Array.from(st.paths[i].subarray(st.pos[i], st.pathLen[i])),
    };
  }

  /** Signal state of the junction `key` now: −1 no signal, 0 N–S green, 1 E–W green, 2 all red. */
  signalState(key: number): number {
    const s = this.graph.slot(key);
    if (s < 0 || !this.rc.isJunction(s) || this.rc.ctrl[s] !== 1 || this.rc.ringOut[s] >= 0) return -1;
    return signalPhase(this.tick, this.rc.sigOff[s]);
  }

  /**
   * After a road change: the graph has been rebuilt (its slots may all have moved). Vehicles on a
   * removed piece are removed (failed, no notification: the player caused it); a vehicle whose
   * current move became illegal re-routes from its tile if it has barely entered it, else is
   * removed; every vehicle whose remaining path contains a changed key is flagged for re-routing.
   */
  onRoadsChanged(keys: readonly number[]): void {
    // Lane offsets and piece types as they were (slots and road facts are still the old ones here).
    const st0 = this.st;
    for (let i = 0; i < st0.hwm; i++) {
      const s = st0.slot[i];
      const ok = st0.alive[i] && s >= 0 && s < this.rc.cap;
      this.oldOff[i] = ok ? this.drawnOffset(i) : 0;
      this.oldType[i] = ok ? this.rc.type[s] : -1;
    }
    this.syncRoads();
    const st = this.st, g = this.graph, changed = new Set(keys), merged: number[] = [];
    for (let i = 0; i < st.hwm; i++) {
      if (!st.alive[i]) continue;
      st.slot[i] = g.slot(st.key[i]);
      const pos = st.pos[i], n = st.pathLen[i], half = st.vlen[i] * 0.5, path = st.paths[i];
      const gone = st.slot[i] < 0
        || (pos + 1 < n && st.s[i] + half > st.end[i] && g.slot(path[pos + 1]) < 0)
        || (pos > 0 && st.s[i] - half < 0 && g.slot(path[pos - 1]) < 0);
      if (gone) { this.drop(i); continue; }
      if (!this.moveValid(i) && (st.s[i] > 0.15 || !this.reroute(i, true) || !this.moveValid(i))) { this.drop(i); continue; }
      if ((changed.has(st.key[i]) || (pos + 1 < n && changed.has(path[pos + 1]))) && !this.fitLanes(i, merged)) { this.drop(i); continue; }
      if (!this.dropChangedHolds(i, changed)) { this.drop(i); continue; }
      for (let k = pos + 1; k < n; k++) if (changed.has(path[k])) { st.flags[i] |= F_REROUTE; break; }
    }
    rebuildIndex(this);
    // A vehicle moved across the road on a re-typed piece may now sit on top of another one.
    let dropped = false;
    for (const i of merged) if (this.crowded(i)) { this.drop(i); dropped = true; }
    // A vehicle turned round on a piece that just became a dead end needs that piece to itself.
    for (let i = 0; i < st.hwm; i++) {
      if (st.alive[i] && st.hout[i] === ((st.hin[i] + 2) & 3) && this.othersOn(st.slot[i], st.queue[i])) { this.drop(i); dropped = true; }
    }
    if (dropped) rebuildIndex(this);
  }

  /** Whether vehicle i is closer than HARD_GAP to its neighbour ahead or behind in its lane. */
  private crowded(i: number): boolean {
    const st = this.st, rc = this.rc, qi = this.qi, g = this.graph, half = st.vlen[i] * 0.5;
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
   * After its piece (or the next) changed: lane within the piece's lanes now, move length, next
   * lane. False when the vehicle is inside a junction that was re-typed or lost its lane (its
   * reservation no longer describes its path).
   */
  private fitLanes(i: number, merged: number[]): boolean {
    const st = this.st, rc = this.rc, s = st.slot[i], pos = st.pos[i], n = st.pathLen[i];
    if (rc.type[s] !== this.oldType[i]) {
      // Re-typed under the vehicle: in a junction its reservation no longer fits; elsewhere it keeps
      // its place across the road (the closest lane now).
      if (rc.isJunction(s)) return false;
      st.lane[i] = rc.inheritLane(s, st.hin[i], this.oldOff[i]);
      st.fromOff[i] = Number.NaN;
    }
    const r = rc.laneRange(s, st.hin[i]);
    if (st.lane[i] < r >> 1 || st.lane[i] > (r & 1)) {
      if (rc.isJunction(s)) return false;
      st.lane[i] = r >> 1;
      st.fromOff[i] = Number.NaN;
    }
    if (this.oldType[i] >= 0 && Math.abs(this.drawnOffset(i) - this.oldOff[i]) > 0.01) merged.push(i);
    const len = rc.moveLen(s, st.hin[i], st.hout[i], st.lane[i]);
    st.len[i] = len;
    st.end[i] = pos === n - 1 ? 0.5 * len : len;
    // The next lane was chosen under the old pieces: choose again, or (front already across) keep
    // straight on in the lane the vehicle is in.
    if (st.nextLane[i] !== NO_LANE && pos + 1 < n) {
      st.nextLane[i] = st.s[i] + st.vlen[i] * 0.5 > st.end[i]
        ? rc.inheritLane(this.graph.slot(st.paths[i][pos + 1]), st.hout[i], rc.offset(s, st.lane[i]))
        : NO_LANE;
    }
    return true;
  }

  /**
   * Reservations ahead that touch a changed piece are given up (with the promised exit room) and
   * asked for again under the new rules — unless the vehicle's front is already in the junction.
   * False when that junction was re-typed under its front (the vehicle has to go).
   */
  private dropChangedHolds(i: number, changed: ReadonlySet<number>): boolean {
    const st = this.st, b = i * HOLDS, pos = st.pos[i], path = st.paths[i], n = st.pathLen[i];
    const frontIn = st.s[i] + st.vlen[i] * 0.5 > st.end[i];
    let touched = false;
    for (let h = 0; h < HOLDS; h++) {
      const p = st.holdPos[b + h];
      if (p <= pos) continue;
      if (frontIn && p === pos + 1) {
        // Its front is in that junction already: it goes on, unless the junction was re-typed.
        const js = this.graph.slot(path[p]);
        if (js < 0 || st.holdMove[b + h] >> TYPE_SHIFT !== this.rc.type[js]) return false;
        continue;
      }
      if (changed.has(path[p]) || (p + 1 < n && changed.has(path[p + 1]))) touched = true;
    }
    if (!touched) return true;
    for (let h = 0; h < HOLDS; h++) if (st.holdPos[b + h] > (frontIn ? pos + 1 : pos)) st.holdPos[b + h] = -1;
    st.exitPos[i] = -1; // promised room is re-derived by rebuildIndex
    return true;
  }


  /** Removes vehicle i during a road change (indexes are rebuilt afterwards). */
  private drop(i: number): void {
    const st = this.st;
    this.failures.push(st.trips[i]!);
    st.queue[i] = -1;
    st.free(i);
  }

  /** Re-reads the road facts and re-lays per-slot arrays after a graph rebuild. */
  private syncRoads(): void {
    const g = this.graph;
    this.rc.rebuild(this.world, g, SIGNAL_CYCLE);
    this.cong.remap(g);
    this.waited = new Uint8Array(g.capacity * 4);
    this.reqHead = new Int32Array(g.capacity).fill(-1);
    this.qi.reset(this.rc.cap);
    this.resetHolds();
  }

  saveState(): TrafficState { return saveTraffic(this); }
  loadState(s: TrafficState | null | undefined): void { loadTraffic(this, s); rebuildIndex(this); }
  hash(): string { return hashTraffic(this); }
}
