// The population (design sheet §C, §D; 17A rulings): households in their homes, workers in their
// jobs, satisfaction, moving in and out, and the demand they drive. Trips: trips.ts.
//
// State (saved and hashed; tables in populationState.ts, load checks in save/validatePopulation.ts):
// struct-of-arrays columns per household (HH_FIELDS) and per owner
// (OWN_FIELDS; owner = household × SLOTS + slot: slots 0 and 1 are the workers, SLOT_SHOP the
// household's shopper, SLOT_MOVE its move), the population's own random stream, the trip serial
// counter, the tick of the last move-in start, the no-outside-route notice flag and the smoothed demand.
// Derived (never saved; rebuilt from the state and the world on load, then kept in step): per
// building capacities, occupancy, filled jobs and satisfaction sums, the city totals, the sorted
// vacancy and free-home lists, the spatial grids, the trip wheel and owners (trips.ts) and the route
// memo (routes.ts). Every decision walks households, owners and buildings in ascending order or sorts
// first, so a rebuilt structure decides exactly like the one that was saved.
//
// Buildings tell the population about changes through the city's flush (Sim.onBuildingsChanged):
// a home or workplace that loses capacity (abandoned, removed, an undo) sends the excess
// households away (no vehicle) and lays off the excess workers, highest index first.
import type { Clock } from '../clock';
import { TICKS_PER_GAME_MINUTE } from '../clock';
import type { SimEvent } from '../protocol';
import type { RoadGraph } from '../roads/graph';
import { outsideConnection } from '../roads/entry';
import { Rng } from '../rng';
import type { Traffic } from '../traffic/vehicles';
import { MAP_H, MAP_W, Zone, tileX, tileZ, type Building, type TileIndex } from '../types';
import type { World } from '../world';
import { VEHICLES } from '../../content/vehicles';
import {
  DEFAULT_HOME_FIELDS, DEFAULT_TAX_RATE, HOUSEHOLD, JOB_SEARCH, MODE, MOVE_IN, MOVE_OUT, SATISFACTION, SHIFTS, SHOPPING,
} from '../../content/population';
import { KIND_OF_ZONE, type ZoneKind } from '../../content/zones';
import { CITY_INTERVAL, STEPS_PER_DAY, defOf, isZoneBuilding } from './buildings';
import type { CityEnv } from './env';
import { Demand, type DemandInputs } from './demand';
import { RouteCache } from './routes';
import { Hasher, growColumns, loadColumns, saveColumns } from './soa';
import {
  CAR_MODELS, CAR_WEIGHT, HH_FIELDS, HH_KEYS, HState, MEMBER_WEIGHTS, MOVE_IN_FIRST, MOVE_MODELS, OWN_FIELDS, OWN_FILL, OWN_KEYS,
  emptyPopulationSave, type HH, type OWN, type PopulationSave,
} from './populationState';
import { populationProblem, tripRefs } from '../save/validatePopulation';
import { Leg, Mode, SLOTS, SLOT_MOVE, SLOT_SHOP, Trips, WHEEL, keyDistance, nextAt, type TripStats } from './trips';

export { SLOTS, SLOT_MOVE, SLOT_SHOP };

/** Air pollution, noise and land value at a home (Task 19 replaces the defaults). */
export interface HomeFields {
  air(b: Building): number;
  noise(b: Building): number;
  landValue(b: Building): number;
}

export const DEFAULT_FIELDS: HomeFields = {
  air: () => DEFAULT_HOME_FIELDS.air,
  noise: () => DEFAULT_HOME_FIELDS.noise,
  landValue: () => DEFAULT_HOME_FIELDS.landValue,
};

/** What the population needs from the Sim. */
export interface PopulationHost {
  readonly world: World;
  readonly roads: RoadGraph;
  readonly traffic: Traffic;
  readonly clock: Clock;
  readonly env: CityEnv;
  readonly homeFields: HomeFields;
  /** Tax rate of a zone (Task 19; DEFAULT_TAX_RATE until then). */
  taxRate(zone: Zone): number;
  emit(e: SimEvent): void;
}

// Building kinds (index into jobsByKind).
const K_NONE = 0, K_RES = 1, K_COM = 2, K_IND = 3, K_OFF = 4;
const KIND_CODE: Record<ZoneKind, number> = { res: K_RES, com: K_COM, ind: K_IND, off: K_OFF };
const KIND_NAME = ['', 'res', 'com', 'ind', 'off'] as const;
/** SHIFTS indices per kind code, with their shares. */
const SHIFTS_OF: number[][] = KIND_NAME.map((k) => SHIFTS.flatMap((s, i) => (s.kind === k ? [i] : [])));

const CELL = 8, GW = MAP_W / CELL, GH = MAP_H / CELL;
const cellOf = (key: number): number => {
  const i = (key % 65536) as TileIndex;
  return (tileZ(i) >> 3) * GW + (tileX(i) >> 3);
};

const Q = 1 << 20;
const quantize = (v: number): number => Math.round(v * Q) / Q;
const S = SATISFACTION;
const SAMPLE = JOB_SEARCH.sample;
const WALK_MAX = MODE.walkMaxTiles;
const SHOP_NEAREST = SHOPPING.nearest;
const MOVE_IN_ROUTES = MOVE_IN.routeChecks;
const JOB_ROUTES = JOB_SEARCH.routeChecks;

/** Ascending building ids in a typed array (insert and remove keep the order). */
class SortedIds {
  a = new Int32Array(64);
  n = 0;

  private find(id: number): number {
    let lo = 0, hi = this.n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.a[mid] < id) lo = mid + 1; else hi = mid; }
    return lo;
  }

  set(id: number, on: boolean): void {
    const k = this.find(id), has = k < this.n && this.a[k] === id;
    if (on === has) return;
    if (on) {
      if (this.n === this.a.length) { const b = new Int32Array(this.n * 2); b.set(this.a); this.a = b; }
      this.a.copyWithin(k + 1, k, this.n);
      this.a[k] = id;
      this.n++;
    } else {
      this.a.copyWithin(k, k + 1, this.n);
      this.n--;
    }
  }

  clear(): void { this.n = 0; }
}

/** Building ids by the 8×8-tile cell of their access tile. */
class Grid {
  readonly cells: number[][] = Array.from({ length: GW * GH }, () => []);
  add(id: number, cell: number): void { this.cells[cell].push(id); }
  remove(id: number, cell: number): void {
    const c = this.cells[cell], k = c.indexOf(id);
    if (k >= 0) { c[k] = c[c.length - 1]; c.pop(); }
  }
  clear(): void { for (const c of this.cells) c.length = 0; }
}

export class Population {
  readonly rng: Rng;
  readonly demand: Demand;
  /** Free-flow route memo (not state). */
  readonly routes: RouteCache;
  readonly trips: Trips;
  /** Task 17B hook: more than half of the commercial buildings lack goods. */
  goodsShort: () => boolean = () => false;
  /** Serial of the next vehicle trip (TripSpec.ref). */
  nextTrip = 0;
  lastMoveIn = -MOVE_IN_FIRST;
  noRouteNotified = false;
  /** Move-in rotation: position in the free-home list it goes on from; free homes tried in a row without a route. */
  moveCursor = 0;
  moveMisses = 0;
  /** Households in use or used (the saved length); columns hold `cap`. */
  hwm = 0;
  hh: HH;
  own: OWN;
  /** Moves counted this run (statistics only). */
  readonly moves = { in: 0, out: 0, evicted: 0 };

  // Derived per building id.
  private bCap = 0;
  private homeCap = new Uint16Array(0);
  private occ = new Uint16Array(0);
  private jobCap = new Uint16Array(0);
  private filled = new Uint16Array(0);
  private satSum = new Float64Array(0);
  private resN = new Uint16Array(0);
  private access = new Int32Array(0);
  private kind = new Uint8Array(0);
  /** Capacity of a zone building under construction (homes or jobs of its def) and its kind code. */
  private pipe = new Uint16Array(0);
  private pipeKind = new Uint8Array(0);
  // Derived totals and indexes.
  private nHouseholds = 0;
  private nPop = 0;
  private nWorkers = 0;
  private nUnemployed = 0;
  private satTotal = 0;
  private nVacancies = 0;
  private nFreeHomes = 0;
  private readonly jobsByKind = [0, 0, 0, 0, 0];
  /** Homes (K_RES) and jobs by kind of zone buildings under construction (the demand counts them, 17A ruling). */
  private readonly pipeByKind = [0, 0, 0, 0, 0];
  private readonly vacancies = new SortedIds();
  private readonly freeHomeList = new SortedIds();
  private readonly workGrid = new Grid();
  private readonly shopGrid = new Grid();
  private freeLo = 0;
  private readonly sampleId = new Int32Array(SAMPLE);
  private readonly sampleD = new Int32Array(SAMPLE);
  private readonly bestId = new Int32Array(SHOP_NEAREST);
  private readonly bestD = new Int32Array(SHOP_NEAREST);
  private readonly inputs: DemandInputs;

  constructor(private readonly host: PopulationHost, init: PopulationSave | Rng) {
    const s = init instanceof Rng ? emptyPopulationSave(init) : init;
    this.rng = Rng.from(s.rng);
    this.demand = Demand.from(s.demand);
    this.nextTrip = s.nextTrip;
    this.lastMoveIn = s.lastMoveIn;
    this.noRouteNotified = s.noRouteNotified;
    const n = s.households.state.length;
    const cap = Math.max(64, 1 << Math.ceil(Math.log2(Math.max(1, n))));
    this.hwm = n;
    this.hh = loadColumns(HH_FIELDS, s.households, n, cap);
    this.own = loadColumns(OWN_FIELDS, s.owners, n * SLOTS, cap * SLOTS, OWN_FILL);
    this.routes = new RouteCache(host.roads);
    this.trips = new Trips(this);
    this.inputs = {
      workers: 0, unemployed: 0, vacancies: 0, jobs: { com: 0, ind: 0, off: 0 }, freeHomes: 0, households: 0, population: 0,
      happiness: 0, officesUnlocked: false, taxRate: (z) => host.taxRate(z), goodsShort: false,
    };
    this.rebuild();
    this.moveCursor = s.moveCursor;
    this.moveMisses = s.moveMisses;
  }

  // --- Host views ------------------------------------------------------------------------------
  get world(): World { return this.host.world; }
  get roads(): RoadGraph { return this.host.roads; }
  get traffic(): Traffic { return this.host.traffic; }
  get now(): number { return this.host.clock.tick; }
  get day(): number { return this.host.clock.day; }
  emit(e: SimEvent): void { this.host.emit(e); }

  // --- Counts ----------------------------------------------------------------------------------
  /** Resident households. */
  get households(): number { return this.nHouseholds; }
  /** Members of resident households (the displayed population). */
  get population(): number { return this.nPop; }
  /** Job capacity of active workplaces. */
  get jobs(): number { return this.jobsByKind[K_COM] + this.jobsByKind[K_IND] + this.jobsByKind[K_OFF]; }
  /** Workers of resident households. */
  get workers(): number { return this.nWorkers; }
  get stats(): TripStats { return this.trips.stats; }
  unemployed(): number { return this.nUnemployed; }
  vacancyCount(): number { return this.nVacancies; }
  freeHomes(): number { return this.nFreeHomes; }
  /** Mean satisfaction of the resident households (a new household's when there are none). */
  happiness(): number { return this.nHouseholds > 0 ? this.satTotal / this.nHouseholds : HOUSEHOLD.initialSatisfaction; }
  /** Mean one-way commute (game minutes) over the resident households that have one. */
  commuteAvg(): number {
    let sum = 0, n = 0;
    for (let h = 0; h < this.hwm; h++) if (this.hh.state[h] === HState.Resident && this.hh.commMean[h] > 0) { sum += this.hh.commMean[h]; n++; }
    return n ? sum / n : 0;
  }
  /** Workers who missed work today (a failed trip to work). */
  absentToday(): number {
    let n = 0;
    const day = this.day;
    for (let o = 0; o < this.hwm * SLOTS; o++) if (this.own.absent[o] === day) n++;
    return n;
  }
  /** Mean satisfaction of a home's households (CityEnv.satisfaction; a new household's when empty). */
  satisfactionOf(id: number): number {
    return id < this.bCap && this.resN[id] > 0 ? this.satSum[id] / this.resN[id] : HOUSEHOLD.initialSatisfaction;
  }
  /**
   * Wealth class 0–2 of household h (design sheet §C: by home level): its home's level − 1, read
   * from the world so it follows level-ups (derived, not saved); −1 for a free household.
   */
  wealth(h: number): number {
    if (h < 0 || h >= this.hwm || this.hh.state[h] === HState.Free) return -1;
    const b = this.host.world.buildings.get(this.hh.home[h]);
    return b ? b.level - 1 : -1;
  }
  /** Share of a workplace's jobs filled (CityEnv.jobsFilledShare; 1 without jobs). */
  filledShare(id: number): number {
    return id < this.bCap && this.jobCap[id] > 0 ? this.filled[id] / this.jobCap[id] : 1;
  }

  // --- Buildings -------------------------------------------------------------------------------
  /** Access road key of an active zone building (−1 otherwise). */
  accessOf(id: number): number { return id > 0 && id < this.bCap ? this.access[id] : -1; }
  /** Access road key of any building that still exists (−1: gone or none). */
  buildingAccess(id: number): number {
    const b = this.host.world.buildings.get(id);
    return b ? b.access : -1;
  }
  /** Whether `id` is an active commercial building. */
  isShop(id: number): boolean { return id > 0 && id < this.bCap && this.kind[id] === K_COM && this.jobCap[id] > 0; }
  /** The outside connection's road key, or −1. */
  outside(): number { return outsideConnection(this.host.world); }

  private ensureB(id: number): void {
    if (id < this.bCap) return;
    let n = Math.max(64, this.bCap);
    while (n <= id) n *= 2;
    const grow = <T extends Uint16Array | Float64Array | Int32Array | Uint8Array>(a: T, make: (n: number) => T, fill = 0): T => {
      const b = make(n);
      if (fill) b.fill(fill);
      b.set(a);
      return b;
    };
    this.homeCap = grow(this.homeCap, (k) => new Uint16Array(k));
    this.occ = grow(this.occ, (k) => new Uint16Array(k));
    this.jobCap = grow(this.jobCap, (k) => new Uint16Array(k));
    this.filled = grow(this.filled, (k) => new Uint16Array(k));
    this.satSum = grow(this.satSum, (k) => new Float64Array(k));
    this.resN = grow(this.resN, (k) => new Uint16Array(k));
    this.access = grow(this.access, (k) => new Int32Array(k), -1);
    this.kind = grow(this.kind, (k) => new Uint8Array(k));
    this.pipe = grow(this.pipe, (k) => new Uint16Array(k));
    this.pipeKind = grow(this.pipeKind, (k) => new Uint8Array(k));
    this.bCap = n;
  }

  private setOcc(id: number, v: number): void {
    this.nFreeHomes -= Math.max(0, this.homeCap[id] - this.occ[id]);
    this.occ[id] = v;
    this.nFreeHomes += Math.max(0, this.homeCap[id] - v);
    this.freeHomeList.set(id, this.homeCap[id] > v);
  }

  private setHomeCap(id: number, v: number): void {
    this.nFreeHomes -= Math.max(0, this.homeCap[id] - this.occ[id]);
    this.homeCap[id] = v;
    this.nFreeHomes += Math.max(0, v - this.occ[id]);
    this.freeHomeList.set(id, v > this.occ[id]);
  }

  private setFilled(id: number, v: number): void {
    this.nVacancies -= Math.max(0, this.jobCap[id] - this.filled[id]);
    this.filled[id] = v;
    this.nVacancies += Math.max(0, this.jobCap[id] - v);
    this.vacancies.set(id, this.jobCap[id] > v);
  }

  private setJobCap(id: number, v: number): void {
    this.nVacancies -= Math.max(0, this.jobCap[id] - this.filled[id]);
    this.jobCap[id] = v;
    this.nVacancies += Math.max(0, v - this.filled[id]);
    this.vacancies.set(id, v > this.filled[id]);
  }

  /** Brings building `id`'s capacities, kind and access in line with the world. */
  private syncBuilding(id: number): void {
    this.ensureB(id);
    const b = this.host.world.buildings.get(id);
    let hc = 0, jc = 0, kind = K_NONE, acc = -1, pc = 0, pk = K_NONE;
    if (b && b.state === 'active' && isZoneBuilding(b)) {
      const def = defOf(b);
      hc = def.households;
      jc = def.jobs;
      kind = KIND_CODE[KIND_OF_ZONE[def.zone]!];
      acc = b.access;
    } else if (b && b.state === 'building' && isZoneBuilding(b)) {
      const def = defOf(b);
      pk = KIND_CODE[KIND_OF_ZONE[def.zone]!];
      pc = pk === K_RES ? def.households : def.jobs;
    }
    this.pipeByKind[this.pipeKind[id]] -= this.pipe[id];
    this.pipe[id] = pc;
    this.pipeKind[id] = pk;
    this.pipeByKind[pk] += pc;
    const oldKind = this.kind[id], oldAcc = this.access[id];
    if (oldKind !== kind || oldAcc !== acc) {
      if (oldKind >= K_COM && oldAcc >= 0) this.workGrid.remove(id, cellOf(oldAcc));
      if (oldKind === K_COM && oldAcc >= 0) this.shopGrid.remove(id, cellOf(oldAcc));
      if (kind >= K_COM && acc >= 0) this.workGrid.add(id, cellOf(acc));
      if (kind === K_COM && acc >= 0) this.shopGrid.add(id, cellOf(acc));
    }
    this.jobsByKind[oldKind] -= this.jobCap[id];
    this.kind[id] = kind;
    this.access[id] = acc;
    this.setJobCap(id, jc);
    this.jobsByKind[kind] += jc;
    this.setHomeCap(id, hc);
  }

  /**
   * The city's flush reports changed buildings (added, changed, removed). Capacities follow the
   * world; a home over capacity sends households away (no vehicle), a workplace over capacity lays
   * workers off, highest index first.
   */
  buildingsChanged(ids: readonly number[]): void {
    let over = false;
    for (const id of [...ids].sort((a, b) => a - b)) {
      this.syncBuilding(id);
      if (this.occ[id] > this.homeCap[id] || this.filled[id] > this.jobCap[id]) over = true;
    }
    if (!over) return;
    const { hh, own } = this;
    for (let h = this.hwm - 1; h >= 0; h--) {
      if (hh.state[h] === HState.Free) continue;
      const home = hh.home[h];
      if (this.occ[home] > this.homeCap[home]) { this.leave(h, false); this.moves.evicted++; }
    }
    for (let o = this.hwm * SLOTS - 1; o >= 0; o--) {
      const job = own.job[o];
      if (job !== 0 && this.filled[job] > this.jobCap[job]) this.fire(o);
    }
  }

  /** Road keys changed (after the graph's incremental rebuild): the route memo drops what they touch. */
  roadsChanged(keys: readonly number[]): void {
    this.routes.roadsChanged(keys);
  }

  /** Rebuilds everything derived from the state and the world (construction, load; tests that write the world directly). */
  rebuild(): void {
    const w = this.host.world;
    this.bCap = 0;
    this.homeCap = new Uint16Array(0);
    this.occ = new Uint16Array(0);
    this.jobCap = new Uint16Array(0);
    this.filled = new Uint16Array(0);
    this.satSum = new Float64Array(0);
    this.resN = new Uint16Array(0);
    this.access = new Int32Array(0);
    this.kind = new Uint8Array(0);
    this.pipe = new Uint16Array(0);
    this.pipeKind = new Uint8Array(0);
    this.nHouseholds = this.nPop = this.nWorkers = this.nUnemployed = this.satTotal = this.nVacancies = this.nFreeHomes = 0;
    this.jobsByKind.fill(0);
    this.pipeByKind.fill(0);
    this.vacancies.clear();
    this.freeHomeList.clear();
    this.workGrid.clear();
    this.shopGrid.clear();
    let maxId = 0;
    for (const id of w.buildings.keys()) if (id > maxId) maxId = id;
    this.ensureB(maxId);
    for (const id of [...w.buildings.keys()].sort((a, b) => a - b)) this.syncBuilding(id);
    const { hh, own } = this;
    for (let h = 0; h < this.hwm; h++) {
      if (hh.state[h] === HState.Free) continue;
      const home = hh.home[h];
      this.setOcc(home, this.occ[home] + 1);
      if (hh.state[h] !== HState.Resident) continue;
      this.countResident(h);
      for (let s = 0; s < hh.workers[h]; s++) {
        const job = own.job[h * SLOTS + s];
        if (job !== 0) { this.setFilled(job, this.filled[job] + 1); this.nUnemployed--; }
      }
    }
    this.freeLo = 0;
    this.trips.rebuild();
  }

  // --- Households ------------------------------------------------------------------------------
  private grow(): void {
    const cap = this.hh.state.length * 2 || 64;
    this.hh = growColumns(HH_FIELDS, this.hh, cap, this.hwm);
    this.own = growColumns(OWN_FIELDS, this.own, cap * SLOTS, this.hwm * SLOTS, OWN_FILL);
    this.trips.ensure(cap * SLOTS);
  }

  /** The lowest free household index (grows the columns when all are in use). */
  private alloc(): number {
    let h = this.freeLo;
    while (h < this.hwm && this.hh.state[h] !== HState.Free) h++;
    if (h === this.hwm) {
      if (this.hwm === this.hh.state.length) this.grow();
      this.hwm++;
    }
    this.freeLo = h + 1;
    return h;
  }

  /** A new household for `home` (drawn from HOUSEHOLD), holding its slot while it moves in. */
  private newHousehold(home: number): number {
    const h = this.alloc(), hh = this.hh, rng = this.rng;
    let r = rng.next(), members = 1;
    while (members < MEMBER_WEIGHTS.length && r >= MEMBER_WEIGHTS[members - 1]) { r -= MEMBER_WEIGHTS[members - 1]; members++; }
    hh.members[h] = members;
    hh.workers[h] = members >= 2 && rng.next() < HOUSEHOLD.twoWorkerShare ? 2 : 1;
    hh.car[h] = rng.next() < HOUSEHOLD.carShare ? 1 : 0;
    if (hh.car[h]) {
      let c = rng.next() * CAR_WEIGHT, m = CAR_MODELS[CAR_MODELS.length - 1];
      for (const k of CAR_MODELS) { c -= VEHICLES[k].weight; if (c < 0) { m = k; break; } }
      hh.carModel[h] = m;
    }
    hh.moveModel[h] = MOVE_MODELS[rng.int(MOVE_MODELS.length)];
    hh.sat[h] = quantize(HOUSEHOLD.initialSatisfaction);
    hh.home[h] = home;
    hh.state[h] = HState.Moving;
    this.setOcc(home, this.occ[home] + 1);
    return h;
  }

  /** Adds household h (state Resident) to the totals. */
  private countResident(h: number): void {
    const hh = this.hh, home = hh.home[h];
    this.nHouseholds++;
    this.nPop += hh.members[h];
    this.nWorkers += hh.workers[h];
    this.nUnemployed += hh.workers[h];
    this.satTotal += hh.sat[h];
    this.satSum[home] += hh.sat[h];
    this.resN[home]++;
  }

  /** Household h has arrived: it lives here now and its workers look for work. */
  register(h: number): void {
    this.hh.state[h] = HState.Resident;
    this.countResident(h);
    this.moves.in++;
    for (let s = 0; s < this.hh.workers[h]; s++) this.searchJob(h * SLOTS + s);
  }

  /** A resident household in `home` right away, its workers placed (tests and tools); −1 when the home is full. */
  addResident(home: number): number {
    if (home >= this.bCap || this.homeCap[home] <= this.occ[home]) return -1;
    const h = this.newHousehold(home);
    this.register(h);
    return h;
  }

  /** Household h leaves the city (`drive`: by car to the outside connection, if it has one). */
  private leave(h: number, drive: boolean): void {
    const hh = this.hh, own = this.own, home = hh.home[h], resident = hh.state[h] === HState.Resident;
    for (let s = 0; s < SLOTS; s++) {
      const o = h * SLOTS + s;
      this.trips.forget(o);
      if (s < 2 && own.job[o] !== 0) this.release(o, resident);
    }
    if (resident) {
      this.nHouseholds--;
      this.nPop -= hh.members[h];
      this.nWorkers -= hh.workers[h];
      this.nUnemployed -= hh.workers[h];
      this.satTotal -= hh.sat[h];
      this.satSum[home] -= hh.sat[h];
      this.resN[home]--;
    }
    this.setOcc(home, this.occ[home] - 1);
    if (drive && hh.car[h]) this.driveAway(home, hh.carModel[h]);
    for (const k of HH_KEYS) hh[k][h] = 0;
    for (let s = 0; s < SLOTS; s++) {
      const o = h * SLOTS + s;
      for (const k of OWN_KEYS) own[k][o] = 0;
      own.trip[o] = -1; own.ev[o] = -1; own.absent[o] = -1;
    }
    if (h < this.freeLo) this.freeLo = h;
  }

  /** The car of a household moving out drives to the outside connection (nobody waits for it). */
  private driveAway(home: number, model: number): void {
    const from = this.accessOf(home), to = this.outside();
    if (from < 0 || to < 0 || from === to || this.roads.slot(from) < 0) return;
    const route = this.routes.get(from, to);
    if (!route) return;
    this.host.traffic.spawn({ from, to, kind: 'car', model, purpose: 'move-out', origin: home, dest: 0, path: route.path });
  }

  // --- Jobs ------------------------------------------------------------------------------------
  private hire(o: number, b: number): void {
    const own = this.own, rng = this.rng;
    own.job[o] = b;
    this.setFilled(b, this.filled[b] + 1);
    this.nUnemployed--;
    const options = SHIFTS_OF[this.kind[b]];
    let s = options[options.length - 1];
    if (options.length > 1) {
      let r = rng.next();
      for (const i of options) { r -= SHIFTS[i].share; if (r < 0) { s = i; break; } }
    }
    own.shift[o] = s;
    const def = SHIFTS[s];
    const span = (def.leave[1] - def.leave[0]) * TICKS_PER_GAME_MINUTE;
    const bell = (rng.next() + rng.next() + rng.next()) / 3;
    own.leave[o] = def.leave[0] * TICKS_PER_GAME_MINUTE + Math.min(span, Math.floor(bell * (span + 1)));
    if (own.leg[o] === Leg.Home && own.ev[o] < 0) this.trips.scheduleWork(o);
  }

  private release(o: number, resident: boolean): void {
    const b = this.own.job[o];
    this.own.job[o] = 0;
    this.own.nrDay[o] = 0;
    this.own.nrRun[o] = 0;
    this.setFilled(b, this.filled[b] - 1);
    if (resident) this.nUnemployed++;
  }

  /**
   * Worker o's commute (to work or back) could not start for want of a route: counted once a day;
   * on JOB_SEARCH.noRouteDays days in a row the worker gives up the job (and looks again at the
   * next daily check).
   */
  commuteWithoutRoute(o: number): void {
    const own = this.own, day = this.day;
    if (own.job[o] === 0 || own.nrDay[o] === day) return;
    own.nrRun[o] = own.nrDay[o] === day - 1 ? own.nrRun[o] + 1 : 1;
    own.nrDay[o] = day;
    if (own.nrRun[o] >= JOB_SEARCH.noRouteDays) this.fire(o);
  }

  private fire(o: number): void {
    this.release(o, this.hh.state[(o - (o % SLOTS)) / SLOTS] === HState.Resident);
    this.trips.fired(o);
  }

  /**
   * Job search for worker o: a household without a car first takes the nearest workplace with a
   * vacancy within walking distance; otherwise JOB_SEARCH.sample workplaces with vacancies are drawn
   * (all when there are no more) and, among those on the home's road network, the nearest (ties:
   * lower id) the worker can walk to or drive to and back from is taken; at most
   * JOB_SEARCH.routeChecks of them are tried for routes.
   */
  private searchJob(o: number): void {
    const h = (o - (o % SLOTS)) / SLOTS, hk = this.accessOf(this.hh.home[h]);
    if (hk < 0) return;
    let best = -1, bestD = Infinity;
    if (!this.hh.car[h]) {
      const x = tileX((hk % 65536) as TileIndex), z = tileZ((hk % 65536) as TileIndex);
      const cx = x >> 3, cz = z >> 3;
      for (let gz = Math.max(0, cz - 1); gz <= Math.min(GH - 1, cz + 1); gz++) {
        for (let gx = Math.max(0, cx - 1); gx <= Math.min(GW - 1, cx + 1); gx++) {
          for (const id of this.workGrid.cells[gz * GW + gx]) {
            if (this.filled[id] >= this.jobCap[id]) continue;
            const d = keyDistance(hk, this.access[id]);
            if (d <= WALK_MAX && (d < bestD || (d === bestD && id < best))) { best = id; bestD = d; }
          }
        }
      }
    }
    if (best < 0) {
      const n = this.vacancies.n, comp = this.roads.component(hk);
      if (n === 0 || comp < 0) return;
      const all = n <= SAMPLE, ids = this.sampleId, ds = this.sampleD;
      let m = 0;
      for (let i = 0; i < (all ? n : SAMPLE); i++) {
        const id = this.vacancies.a[all ? i : this.rng.int(n)];
        const ak = this.access[id];
        if (this.roads.component(ak) !== comp) continue;
        const d = keyDistance(hk, ak);
        // Insert in (distance, id) order; a workplace drawn twice is kept once.
        let k = m;
        while (k > 0 && (ds[k - 1] > d || (ds[k - 1] === d && ids[k - 1] > id))) k--;
        if (k > 0 && ids[k - 1] === id) continue;
        ids.copyWithin(k + 1, k, m); ds.copyWithin(k + 1, k, m);
        ids[k] = id; ds[k] = d; m++;
      }
      for (let k = 0, checks = 0; k < m && best < 0; k++) {
        if (ds[k] <= WALK_MAX) { best = ids[k]; break; }
        if (checks++ === JOB_ROUTES) break;
        if (this.drivable(hk, this.access[ids[k]])) best = ids[k];
      }
    }
    if (best >= 0) this.hire(o, best);
  }

  /** Whether there are routes from road key `a` to `b` and back (the route memo). */
  private drivable(a: number, b: number): boolean {
    return a === b || (this.routes.get(a, b) !== null && this.routes.get(b, a) !== null);
  }

  /**
   * A shop for household h: one of the SHOPPING.nearest active commercial buildings with goods on the
   * home's road network, drawn by rng, or the next of them in that order the shopper can walk to or
   * drive to and back from; 0 when none.
   */
  pickShop(h: number): number {
    const hk = this.accessOf(this.hh.home[h]);
    if (hk < 0) return 0;
    const comp = this.roads.component(hk);
    if (comp < 0) return 0;
    const env = this.host.env, w = this.host.world, ids = this.bestId, ds = this.bestD;
    const x = tileX((hk % 65536) as TileIndex), z = tileZ((hk % 65536) as TileIndex), cx = x >> 3, cz = z >> 3;
    let n = 0;
    for (let r = 0; r < Math.max(GW, GH); r++) {
      if (n === SHOP_NEAREST && (r - 1) * CELL + 1 > ds[n - 1]) break;
      for (let gz = cz - r; gz <= cz + r; gz++) {
        if (gz < 0 || gz >= GH) continue;
        const edge = gz === cz - r || gz === cz + r;
        for (let gx = cx - r; gx <= cx + r; gx += edge || r === 0 ? 1 : 2 * r) {
          if (gx < 0 || gx >= GW) continue;
          for (const id of this.shopGrid.cells[gz * GW + gx]) {
            const ak = this.access[id], d = keyDistance(hk, ak);
            if (n === SHOP_NEAREST && (d > ds[n - 1] || (d === ds[n - 1] && id > ids[n - 1]))) continue;
            if (this.roads.component(ak) !== comp || !env.hasGoods(w.buildings.get(id)!)) continue;
            let k = n < SHOP_NEAREST ? n++ : n - 1;
            while (k > 0 && (ds[k - 1] > d || (ds[k - 1] === d && ids[k - 1] > id))) { ds[k] = ds[k - 1]; ids[k] = ids[k - 1]; k--; }
            ds[k] = d; ids[k] = id;
          }
        }
      }
    }
    if (n === 0) return 0;
    // From the drawn one on, the first the shopper can walk to or drive to and back from.
    const r = this.rng.int(n);
    for (let k = 0; k < n; k++) {
      const j = (r + k) % n;
      if (ds[j] <= WALK_MAX || this.drivable(hk, this.access[ids[j]])) return ids[j];
    }
    return 0;
  }

  // --- The day ---------------------------------------------------------------------------------
  /** Every tick: trips, then moving in. */
  stepTrips(): void {
    this.trips.step();
    this.moveIn();
  }

  /** Every CITY_INTERVAL ticks: the daily checks due in this step (household index mod STEPS_PER_DAY), then the demand. */
  step(): void {
    const phase = Math.floor(this.now / CITY_INTERVAL) % STEPS_PER_DAY;
    for (let h = phase; h < this.hwm; h += STEPS_PER_DAY) if (this.hh.state[h] === HState.Resident) this.daily(h);
    this.demand.update(this.demandInputs());
  }

  /** The demand inputs now (one reused object). */
  demandInputs(): DemandInputs {
    const i = this.inputs;
    i.workers = this.nWorkers;
    i.unemployed = this.nUnemployed;
    i.vacancies = this.nVacancies;
    // Capacity under construction counts as jobs and free homes (17A ruling, amends §D: demand sees
    // what is already being built, so it does not build all the land before anyone arrives).
    const pipe = this.pipeByKind;
    i.jobs.com = this.jobsByKind[K_COM] + pipe[K_COM];
    i.jobs.ind = this.jobsByKind[K_IND] + pipe[K_IND];
    i.jobs.off = this.jobsByKind[K_OFF] + pipe[K_OFF];
    i.freeHomes = this.nFreeHomes + pipe[K_RES];
    i.households = this.nHouseholds;
    i.population = this.nPop;
    i.happiness = this.happiness();
    i.officesUnlocked = this.host.env.highDensityUnlocked('off');
    i.goodsShort = this.goodsShort();
    return i;
  }

  /** Satisfaction target of household h in home `b` (design sheet §C). */
  satisfactionTarget(h: number, b: Building): number {
    const hh = this.hh, env = this.host.env, f = this.host.homeFields;
    let t = S.base + (env.powered(b) ? S.power : S.missing) + (env.watered(b) ? S.water : S.missing);
    const r = hh.ratioMean[h];
    if (r > S.congestionFree) t -= Math.min(S.commuteMax, (r - S.congestionFree) * S.congestionPer);
    for (let s = 0; s < hh.workers[h]; s++) if (this.own.job[h * SLOTS + s] === 0) { t -= S.unemployed; break; }
    t -= Math.min(S.failedMax, S.perFailedTrip * hh.failed[h]);
    t -= S.air * f.air(b) + S.noise * f.noise(b);
    t += S.landValue * (f.landValue(b) - S.landValueBase);
    t -= S.perTaxPoint * Math.max(0, this.host.taxRate(defOf(b).zone) - S.taxFree);
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }

  private setSat(h: number, v: number): void {
    const hh = this.hh, home = hh.home[h];
    this.satTotal += v - hh.sat[h];
    this.satSum[home] += v - hh.sat[h];
    hh.sat[h] = v;
  }

  /** The daily check of resident household h: satisfaction, moving out, job search, shopping. */
  private daily(h: number): void {
    const hh = this.hh, own = this.own;
    const b = this.host.world.buildings.get(hh.home[h]);
    if (!b) { this.leave(h, false); return; } // cannot happen: a home that goes sends its households away
    if (hh.commCnt[h] > 0) {
      hh.commMean[h] = hh.commSum[h] / hh.commCnt[h] / TICKS_PER_GAME_MINUTE;
      hh.commSum[h] = 0;
      hh.commCnt[h] = 0;
    }
    if (hh.ratioCnt[h] > 0) {
      hh.ratioMean[h] = hh.ratioSum[h] / hh.ratioCnt[h];
      hh.ratioSum[h] = 0;
      hh.ratioCnt[h] = 0;
    }
    const sat = hh.sat[h];
    this.setSat(h, quantize(sat + S.step * (this.satisfactionTarget(h, b) - sat)));
    hh.failed[h] = 0;
    let jobless = 0;
    for (let s = 0; s < hh.workers[h]; s++) if (own.job[h * SLOTS + s] === 0) jobless++;
    hh.lowSat[h] = hh.sat[h] < MOVE_OUT.lowSatisfaction ? Math.min(0xffff, hh.lowSat[h] + 1) : 0;
    hh.jobless[h] = jobless === hh.workers[h] ? Math.min(0xffff, hh.jobless[h] + 1) : 0;
    if (hh.lowSat[h] >= MOVE_OUT.lowSatisfactionDays || hh.jobless[h] >= MOVE_OUT.unemployedDays) {
      this.leave(h, true);
      this.moves.out++;
      return;
    }
    for (let s = 0; s < hh.workers[h]; s++) if (own.job[h * SLOTS + s] === 0) this.searchJob(h * SLOTS + s);
    if (this.rng.next() < SHOPPING.perDay) {
      const [a, z] = SHOPPING.window;
      this.trips.planShopping(h, nextAt(this.now, (a + this.rng.int(z - a + 1)) * TICKS_PER_GAME_MINUTE));
    }
  }

  /** A finished one-way commute of household h's worker, in ticks. */
  addCommute(h: number, ticks: number): void {
    this.hh.commSum[h] += ticks;
    if (this.hh.commCnt[h] < 0xffff) this.hh.commCnt[h]++;
  }

  /** A finished car commute of household h: its travel time ÷ the free-flow travel time of its route. */
  addRatio(h: number, ratio: number): void {
    if (this.hh.ratioCnt[h] === 0xffff) return;
    this.hh.ratioSum[h] += ratio;
    this.hh.ratioCnt[h]++;
  }

  // --- Moving in -------------------------------------------------------------------------------
  /** Ticks between move-in starts at move-in value v (17A ruling). */
  static moveInterval(v: number): number {
    return Math.round(MOVE_IN.baseTicks / Math.max(MOVE_IN.minDemand, v));
  }

  /**
   * Every tick: while the move-in value is positive and homes have room, one household starts its
   * move from the outside connection every moveInterval ticks, to a free home it can drive to. The
   * free homes are tried in rotation (from a random one after an arrival); at most
   * MOVE_IN.routeChecks routes are looked up per arrival, and the next arrival goes on where this one
   * stopped. When every free home was tried in a row without a route, nobody comes and the player
   * is told once (again after the next arrival).
   */
  private moveIn(): void {
    const v = this.demand.moveIn;
    if (!(v > 0)) return;
    const n = this.freeHomeList.n;
    if (n === 0) return;
    const now = this.now;
    if (now - this.lastMoveIn < Population.moveInterval(v)) return;
    this.lastMoveIn = now;
    const entry = this.outside(), g = this.roads;
    const oc = entry >= 0 ? g.component(entry) : -1;
    let home = -1;
    if (oc < 0) this.moveMisses = n;
    else {
      const a = this.freeHomeList.a;
      let k = this.moveMisses === 0 ? this.rng.int(n) : this.moveCursor % n;
      for (let tried = 0, routes = 0; tried < n && routes < MOVE_IN_ROUTES; tried++) {
        const id = a[k];
        k = k + 1 === n ? 0 : k + 1;
        const ak = this.access[id];
        if (g.component(ak) === oc) {
          routes++;
          if (ak === entry || this.routes.get(entry, ak)) { home = id; break; }
        }
        this.moveMisses++;
      }
      this.moveCursor = k;
    }
    if (home < 0) {
      if (this.moveMisses >= n && !this.noRouteNotified) {
        this.noRouteNotified = true;
        this.host.emit({ t: 'notify', key: 'notify.noOutsideRoute', level: 'warn' });
      }
      return;
    }
    this.noRouteNotified = false;
    this.trips.startMoveIn(this.newHousehold(home));
    this.moveMisses = 0;
  }

  // --- Save, hash, checks ------------------------------------------------------------------------
  save(): PopulationSave {
    return {
      rng: this.rng.state(), nextTrip: this.nextTrip, lastMoveIn: this.lastMoveIn, noRouteNotified: this.noRouteNotified,
      moveCursor: this.moveCursor, moveMisses: this.moveMisses,
      demand: this.demand.save(),
      households: saveColumns(HH_FIELDS, this.hh, this.hwm),
      owners: saveColumns(OWN_FIELDS, this.own, this.hwm * SLOTS),
    };
  }

  /** 16 hex digits over the whole population state. */
  hash(): string {
    const f = new Hasher();
    for (const v of this.rng.state()) f.num(v);
    f.num(this.nextTrip); f.num(this.lastMoveIn); f.num(this.noRouteNotified ? 1 : 0); f.num(this.moveCursor); f.num(this.moveMisses);
    for (const v of this.demand.hashValues()) f.num(v);
    f.columns(HH_FIELDS, this.hh, this.hwm);
    f.columns(OWN_FIELDS, this.own, this.hwm * SLOTS);
    return f.hex();
  }

  /** Differences between the derived data and a fresh rebuild, plus broken state rules (tests). */
  checkInvariants(): string[] {
    const problems: string[] = [];
    const before = {
      totals: [this.nHouseholds, this.nPop, this.nWorkers, this.nUnemployed, this.satTotal, this.nVacancies, this.nFreeHomes, ...this.jobsByKind, ...this.pipeByKind],
      per: [...this.host.world.buildings.keys()].sort((a, b) => a - b).map((id) =>
        [id, this.homeCap[id], this.occ[id], this.jobCap[id], this.filled[id], this.satSum[id], this.resN[id], this.access[id], this.kind[id], this.pipe[id], this.pipeKind[id]]),
      vac: Array.from(this.vacancies.a.subarray(0, this.vacancies.n)),
      free: Array.from(this.freeHomeList.a.subarray(0, this.freeHomeList.n)),
      grids: [this.workGrid, this.shopGrid].map((g) => g.cells.map((c) => [...c].sort((a, b) => a - b))),
      owner: [...this.trips.owner.entries()].sort((a, b) => a[0] - b[0]),
    };
    const fresh = new Population(this.host, this.save());
    const after = {
      totals: [fresh.nHouseholds, fresh.nPop, fresh.nWorkers, fresh.nUnemployed, fresh.satTotal, fresh.nVacancies, fresh.nFreeHomes, ...fresh.jobsByKind, ...fresh.pipeByKind],
      per: [...this.host.world.buildings.keys()].sort((a, b) => a - b).map((id) =>
        [id, fresh.homeCap[id], fresh.occ[id], fresh.jobCap[id], fresh.filled[id], fresh.satSum[id], fresh.resN[id], fresh.access[id], fresh.kind[id], fresh.pipe[id], fresh.pipeKind[id]]),
      vac: Array.from(fresh.vacancies.a.subarray(0, fresh.vacancies.n)),
      free: Array.from(fresh.freeHomeList.a.subarray(0, fresh.freeHomeList.n)),
      grids: [fresh.workGrid, fresh.shopGrid].map((g) => g.cells.map((c) => [...c].sort((a, b) => a - b))),
      owner: [...fresh.trips.owner.entries()].sort((a, b) => a[0] - b[0]),
    };
    for (const k of Object.keys(before) as (keyof typeof before)[]) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) problems.push(`derived ${k} differs from a rebuild`);
    }
    const why = populationProblem(this.save(), [...this.host.world.buildings.values()], this.now, tripRefs(this.host.traffic.saveState()));
    if (why) problems.push(why);
    return problems;
  }
}

/** DEFAULT_TAX_RATE for every zone (until Task 19). */
export const defaultTaxRate = (_zone: Zone): number => DEFAULT_TAX_RATE;
