// Trips of the households (design sheet §C): the commute (to work in the shift's window, back home
// `work hours` after leaving), shopping and leisure, moving in; the mode (walk up to
// MODE.walkMaxTiles, own car, taxi); SPAWN_BUSY retries; failures (the person is put where the trip
// was going, the worker counts absent, satisfaction pays); trips whose vehicle a road edit removed
// (re-planned from their origin on the next tick, see the 17A report).
//
// Each owner (households.ts: household × SLOTS + slot) runs a small leg machine:
//   leg  Home → Out → Away → Back → Home   (a mover: Out, then its household is registered)
//   mode while Out or Back: Wait (an attempt to start is due), Car (a vehicle carries ref = the
//        owner's trip serial; its arrival, failure or removal comes from the traffic), Walk (the
//        arrival is due).
// Due events sit in a timing wheel (derived, never saved): an owner with ev ≥ 0 is in bucket
// ev mod WHEEL. The owners due at a tick run in ascending owner order, so the wheel rebuilt after
// a load (in index order) runs exactly like the one that was saved.
import { START_MINUTE, TICKS_PER_DAY, TICKS_PER_GAME_MINUTE, TICKS_PER_HOUR } from '../clock';
import { TICK_HZ } from '../protocol';
import { pathCost } from '../roads/path';
import { tileX, tileZ, type TileIndex } from '../types';
import { SPAWN_ARRIVED, SPAWN_BUSY, type TripPurpose, type TripSpec } from '../traffic/types';
import { vehicleIndex } from '../../content/vehicles';
import { COMMUTE, MODE, ROUTES, SHIFTS, SHOPPING, TRIP_RETRY } from '../../content/population';
import type { Population } from './households';

export const enum Leg { Home = 0, Out = 1, Away = 2, Back = 3 }
export const enum Mode { None = 0, Wait = 1, Car = 2, Walk = 3 }

/** Owners per household and the slots that are not workers. */
export const SLOTS = 4;
export const SLOT_SHOP = 2;
export const SLOT_MOVE = 3;

/** Wheel buckets: more than the longest lead of any event (a day). */
export const WHEEL = 8192;

const DAY = TICKS_PER_DAY;
const START_TICKS = START_MINUTE * TICKS_PER_GAME_MINUTE;
const WALK_MAX = MODE.walkMaxTiles;
/** Ticks per walked tile: 20 ticks per second / tiles per second. */
const WALK_TICKS = 20 / MODE.walkTilesPerSecond;
const TAXI = vehicleIndex(MODE.taxiModel);
const RETRY = TRIP_RETRY.intervalTicks;
const RETRY_MAX = TRIP_RETRY.maxMinutes * TICKS_PER_GAME_MINUTE;
const JITTER = COMMUTE.jitterMinutes * TICKS_PER_GAME_MINUTE;
const STAY_MIN = SHOPPING.stayHours[0] * TICKS_PER_HOUR;
const STAY_SPAN = (SHOPPING.stayHours[1] - SHOPPING.stayHours[0]) * TICKS_PER_HOUR;
const CONGESTED = ROUTES.congestedRatio;
const MAX_LIVE = ROUTES.maxLiveVehicles;
const WORK_HOURS = SHIFTS.map((s) => s.hours * TICKS_PER_HOUR);
const SHIFT_FROM = SHIFTS.map((s) => s.leave[0] * TICKS_PER_GAME_MINUTE);
const SHIFT_TO = SHIFTS.map((s) => s.leave[1] * TICKS_PER_GAME_MINUTE);

/** Ticks after midnight of tick `t`. */
export const timeOfDay = (t: number): number => (t + START_TICKS) % DAY;
/** The first tick after `now` whose time of day is `tod` (0 ≤ tod < a day). */
export function nextAt(now: number, tod: number): number {
  let dt = (tod - timeOfDay(now) + DAY) % DAY;
  if (dt === 0) dt = DAY;
  return now + dt;
}

/** Manhattan distance between the tiles of two road keys. */
export function keyDistance(a: number, b: number): number {
  const ia = (a % 65536) as TileIndex, ib = (b % 65536) as TileIndex;
  return Math.abs(tileX(ia) - tileX(ib)) + Math.abs(tileZ(ia) - tileZ(ib));
}

/** Per-run counts (statistics only: not state, not saved, not hashed). */
export interface TripStats {
  /** Vehicles started, trips walked, trips failed (own start failures and the traffic's), trips re-planned after an edit. */
  spawned: number;
  walked: number;
  failed: number;
  replanned: number;
  /** Starts without the cached route because it was congested (the traffic searched). */
  congested: number;
  /** SPAWN_BUSY answers. */
  busy: number;
  /** Trips that failed before a vehicle started (no route, still busy after TRIP_RETRY), by purpose. */
  failedStarts: Record<'work' | 'home' | 'shop' | 'move-in', number>;
  /** Vehicles removed by a road edit that nobody waits for (no ref, or their household has left). */
  orphanRemovals: number;
}

export class Trips {
  readonly stats: TripStats = { spawned: 0, walked: 0, failed: 0, replanned: 0, congested: 0, busy: 0, failedStarts: { work: 0, home: 0, shop: 0, 'move-in': 0 }, orphanRemovals: 0 };
  /** Owner of each live trip serial (derived from the owners' `trip`). */
  readonly owner = new Map<number, number>();
  private head = new Int32Array(WHEEL).fill(-1);
  private next = new Int32Array(0);
  private prev = new Int32Array(0);
  private due = new Int32Array(64);
  private readonly costOpts: { vehicle: 'car'; congestion?: Float32Array } = { vehicle: 'car' };

  constructor(private readonly p: Population) {}

  /** Grows the wheel links to `owners` entries (keeps the links). */
  ensure(owners: number): void {
    if (this.next.length >= owners) return;
    const n = new Int32Array(owners), q = new Int32Array(owners);
    n.set(this.next); q.set(this.prev);
    this.next = n; this.prev = q;
  }

  /** Rebuilds the wheel and the trip owners from the owners' `ev` and `trip` (after a load). */
  rebuild(): void {
    const { own } = this.p, n = this.p.hwm * SLOTS;
    this.ensure(own.ev.length);
    this.head.fill(-1);
    this.owner.clear();
    for (let o = 0; o < n; o++) {
      if (own.ev[o] >= 0) this.link(o, own.ev[o]);
      if (own.trip[o] >= 0) this.owner.set(own.trip[o], o);
    }
  }

  /** Sets owner o's event to tick t (> now, within WHEEL). */
  schedule(o: number, t: number): void {
    const own = this.p.own, now = this.p.now;
    if (!(t > now && t - now < WHEEL)) throw new Error(`trip event at ${t} for owner ${o} (now ${now})`);
    if (own.ev[o] >= 0) this.unlink(o);
    own.ev[o] = t;
    this.link(o, t);
  }

  /** Clears owner o's event. */
  cancel(o: number): void {
    const own = this.p.own;
    if (own.ev[o] >= 0) this.unlink(o);
    own.ev[o] = -1;
  }

  private link(o: number, t: number): void {
    const b = t % WHEEL, h = this.head[b];
    this.prev[o] = -1;
    this.next[o] = h;
    if (h >= 0) this.prev[h] = o;
    this.head[b] = o;
  }

  private unlink(o: number): void {
    const n = this.next[o], q = this.prev[o];
    if (q >= 0) this.next[q] = n;
    else this.head[this.p.own.ev[o] % WHEEL] = n;
    if (n >= 0) this.prev[n] = q;
  }

  /** One tick: the traffic's arrivals, failures and removals, then the events due now. */
  step(): void {
    const tr = this.p.traffic;
    for (const t of tr.takeArrivals()) this.onVehicle(t, 0);
    for (const t of tr.takeFailures()) this.onVehicle(t, 1);
    for (const t of tr.takeRemovals()) this.onVehicle(t, 2);
    const own = this.p.own, now = this.p.now;
    const b = now % WHEEL;
    let n = 0;
    for (let o = this.head[b]; o >= 0;) {
      const nx = this.next[o];
      if (own.ev[o] === now) {
        this.unlink(o);
        own.ev[o] = -2; // due now (cancel() makes it -1)
        if (n === this.due.length) { const d = new Int32Array(n * 2); d.set(this.due); this.due = d; }
        this.due[n++] = o;
      }
      o = nx;
    }
    if (n === 0) return;
    const due = this.due.subarray(0, n);
    due.sort();
    for (let k = 0; k < n; k++) {
      const o = due[k];
      if (own.ev[o] !== -2) continue;
      own.ev[o] = -1;
      this.dispatch(o);
    }
  }

  /** A trip the traffic finished: 0 arrived, 1 failed, 2 removed by a road edit. */
  private onVehicle(t: TripSpec, what: number): void {
    const ref = t.ref ?? -1, o = this.owner.get(ref);
    if (o === undefined) { // nobody waits for it: a move-out car (no ref), or its household has left
      if (what === 2) this.stats.orphanRemovals++;
      return;
    }
    this.owner.delete(ref);
    this.p.own.trip[o] = -1;
    if (what === 0) this.arrive(o, false);
    else if (what === 1) this.fail(o, false);
    else this.replan(o);
  }

  private dispatch(o: number): void {
    const own = this.p.own, slot = o % SLOTS;
    switch (own.leg[o]) {
      case Leg.Home:
        if (slot < SLOT_SHOP) this.leaveFor(o, own.job[o]);
        else if (slot === SLOT_SHOP) this.leaveFor(o, this.p.pickShop((o - slot) / SLOTS));
        break;
      case Leg.Out:
      case Leg.Back:
        if (own.mode[o] === Mode.Walk) this.arrive(o, false);
        else this.depart(o);
        break;
      case Leg.Away:
        own.leg[o] = Leg.Back;
        own.mode[o] = Mode.Wait;
        own.start[o] = this.p.now;
        this.depart(o);
        break;
    }
  }

  /** Leaves home for building `dest` (0: nowhere to go, stays home). */
  private leaveFor(o: number, dest: number): void {
    if (dest <= 0) return;
    const own = this.p.own, now = this.p.now;
    own.leg[o] = Leg.Out;
    own.mode[o] = Mode.Wait;
    own.dest[o] = dest;
    own.left[o] = now;
    own.start[o] = now;
    this.depart(o);
  }

  /** The household's move: on its way from the outside connection to its home. */
  startMoveIn(h: number): void {
    const own = this.p.own, o = h * SLOTS + SLOT_MOVE, now = this.p.now;
    own.leg[o] = Leg.Out;
    own.mode[o] = Mode.Wait;
    own.dest[o] = this.p.hh.home[h];
    own.left[o] = now;
    own.start[o] = now;
    this.depart(o);
  }

  /** Tries to start owner o's current trip (leg Out or Back, mode Wait). */
  private depart(o: number): void {
    const p = this.p, own = p.own, slot = o % SLOTS, h = (o - slot) / SLOTS, home = p.hh.home[h];
    const leg = own.leg[o], dest = own.dest[o];
    let from: number, to: number, origin: number, target: number, purpose: TripPurpose;
    if (slot === SLOT_MOVE) {
      from = p.outside(); to = p.accessOf(home); origin = 0; target = home; purpose = 'move-in';
    } else if (leg === Leg.Out) {
      // Not left yet: the job or the shop may have gone since the trip was planned.
      if (slot < SLOT_SHOP ? own.job[o] !== dest : !p.isShop(dest)) { this.atHome(o); return; }
      from = p.accessOf(home); to = p.accessOf(dest); origin = home; target = dest; purpose = slot < SLOT_SHOP ? 'work' : 'shop';
    } else {
      from = p.buildingAccess(dest);
      // The workplace or shop is gone: the person is simply home (not a failed trip).
      if (from < 0) { this.arrive(o, false, false); return; }
      to = p.accessOf(home); origin = dest; target = home; purpose = 'home';
    }
    const g = p.roads;
    if (from < 0 || to < 0 || g.slot(from) < 0 || g.slot(to) < 0) { this.fail(o, true, true); return; }
    const dist = keyDistance(from, to);
    if (slot !== SLOT_MOVE && dist <= WALK_MAX) {
      own.mode[o] = Mode.Walk;
      this.stats.walked++;
      this.schedule(o, p.now + Math.max(1, dist * WALK_TICKS));
      return;
    }
    const tr = p.traffic;
    if (tr.count >= MAX_LIVE) { this.busy(o); return; }
    const route = p.routes.get(from, to);
    if (!route) { this.fail(o, true, true); return; }
    const hh = p.hh;
    const serial = p.nextTrip;
    const spec: TripSpec = {
      from, to, kind: 'car', model: slot === SLOT_MOVE ? hh.moveModel[h] : hh.car[h] ? hh.carModel[h] : TAXI,
      purpose, origin, dest: target, ref: serial,
    };
    // A congested cached route is left to the traffic's own search while it has budget this tick.
    let useRoute = true;
    if (tr.budget > 0) {
      this.costOpts.congestion = tr.congestion;
      if (pathCost(g, route.path, this.costOpts) > CONGESTED * route.cost) { useRoute = false; this.stats.congested++; }
    }
    if (useRoute) spec.path = route.path;
    const id = tr.spawn(spec);
    if (id >= 0 || id === SPAWN_ARRIVED) {
      p.nextTrip++;
      own.trip[o] = serial;
      own.go[o] = p.now;
      own.free[o] = id === SPAWN_ARRIVED ? 0 : route.cost * TICK_HZ;
      own.mode[o] = Mode.Car;
      this.owner.set(serial, o);
      this.stats.spawned++;
    } else if (id === SPAWN_BUSY) {
      this.busy(o);
    } else {
      this.fail(o, true, true);
    }
  }

  private busy(o: number): void {
    const own = this.p.own, now = this.p.now;
    this.stats.busy++;
    own.mode[o] = Mode.Wait;
    if (now - own.start[o] >= RETRY_MAX) this.fail(o, true);
    else this.schedule(o, now + RETRY);
  }

  /**
   * A failed trip: costs satisfaction, then the person is where the trip was going. `noRoute`: it
   * could not start for want of a route (a worker gives up a job it cannot get to, households.ts).
   */
  private fail(o: number, ownFailure: boolean, noRoute = false): void {
    const p = this.p, slot = o % SLOTS, h = (o - slot) / SLOTS;
    this.stats.failed++;
    if (p.hh.failed[h] < 255) p.hh.failed[h]++;
    if (ownFailure) {
      const leg = p.own.leg[o];
      this.stats.failedStarts[slot === SLOT_MOVE ? 'move-in' : leg === Leg.Back ? 'home' : slot === SLOT_SHOP ? 'shop' : 'work']++;
      const b = p.world.buildings.get(p.own.leg[o] === Leg.Back ? p.own.dest[o] : p.hh.home[h]) ?? p.world.buildings.get(p.hh.home[h]);
      if (b) p.emit({ t: 'trip.failed', x: b.x, z: b.z });
    }
    this.arrive(o, true);
    if (noRoute && slot < SLOT_SHOP) p.commuteWithoutRoute(o);
  }

  /** Owner o reaches the end of its trip (or is put there after a failure). */
  private arrive(o: number, failed: boolean, commute = !failed): void {
    const p = this.p, own = p.own, slot = o % SLOTS, h = (o - slot) / SLOTS, now = p.now;
    this.cancel(o);
    // A car commute's congestion: its travel time ÷ the free-flow time of its route (walks: none).
    if (commute && slot < SLOT_SHOP && own.mode[o] === Mode.Car && own.free[o] > 0) p.addRatio(h, (now - own.go[o]) / own.free[o]);
    own.mode[o] = Mode.None;
    if (own.leg[o] === Leg.Out) {
      if (slot === SLOT_MOVE) { own.leg[o] = Leg.Home; p.register(h); return; }
      own.leg[o] = Leg.Away;
      if (slot === SLOT_SHOP) { this.schedule(o, now + STAY_MIN + p.rng.int(STAY_SPAN + 1)); return; }
      if (failed) own.absent[o] = p.day;
      else if (commute) p.addCommute(h, now - own.start[o]);
      // Back `work hours` after leaving home; at once when the job has gone meanwhile.
      const back = own.job[o] === own.dest[o] ? own.left[o] + WORK_HOURS[own.shift[o]] : now + 1;
      this.schedule(o, Math.max(now + 1, back));
      return;
    }
    if (slot < SLOT_SHOP && commute) p.addCommute(h, now - own.start[o]);
    this.atHome(o);
  }

  /** Owner o is (back) home: plans the next commute, or the shopping put off while out. */
  private atHome(o: number): void {
    const p = this.p, own = p.own, slot = o % SLOTS, h = (o - slot) / SLOTS;
    this.cancel(o);
    own.leg[o] = Leg.Home;
    own.mode[o] = Mode.None;
    if (slot < SLOT_SHOP) this.scheduleWork(o);
    else if (slot === SLOT_SHOP && p.hh.shopPend[h]) {
      p.hh.shopPend[h] = 0;
      this.schedule(o, Math.max(p.now + 1, p.hh.shopAt[h]));
      p.hh.shopAt[h] = 0;
    }
  }

  /** A vehicle removed by a road edit: the trip starts again from its origin on the next tick. */
  private replan(o: number): void {
    const own = this.p.own;
    own.mode[o] = Mode.Wait;
    own.start[o] = this.p.now;
    this.stats.replanned++;
    this.schedule(o, this.p.now + 1);
  }

  /** The worker's next departure for work: its personal time ± the daily jitter, kept within the shift's departure times. */
  scheduleWork(o: number): void {
    const p = this.p, own = p.own;
    if (own.job[o] === 0) return;
    const s = own.shift[o];
    const d = Math.min(SHIFT_TO[s], Math.max(SHIFT_FROM[s], own.leave[o] + p.rng.int(2 * JITTER + 1) - JITTER));
    this.schedule(o, nextAt(p.now, d));
  }

  /** Shopping planned for tick `at`: now if the shopper is home and idle, else when it is back. */
  planShopping(h: number, at: number): void {
    const p = this.p, own = p.own, o = h * SLOTS + SLOT_SHOP;
    if (own.leg[o] === Leg.Home && own.ev[o] < 0) { this.schedule(o, at); return; }
    p.hh.shopPend[h] = 1;
    p.hh.shopAt[h] = at;
  }

  /** Worker o just lost its job: a departure is called off; at work it goes home now; on the way it turns round on arrival. */
  fired(o: number): void {
    const own = this.p.own;
    switch (own.leg[o]) {
      case Leg.Home: this.cancel(o); break;
      case Leg.Out: if (own.mode[o] === Mode.Wait) this.atHome(o); break;
      case Leg.Away: this.schedule(o, this.p.now + 1); break;
      default: break;
    }
  }

  /** Owner o's household leaves: its event and trip are forgotten (a vehicle on the road drives on and is ignored). */
  forget(o: number): void {
    const own = this.p.own;
    this.cancel(o);
    if (own.trip[o] >= 0) this.owner.delete(own.trip[o]);
  }
}
