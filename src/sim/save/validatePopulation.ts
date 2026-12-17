// Load validation of the `population` section of a save (validate.ts calls it; the running
// population's checkInvariants uses it too): column shapes and ranges, homes and jobs within the
// capacities of active buildings, the trip state rules, and every trip the households wait for
// carried by a saved vehicle.
import { Clock, TICKS_PER_GAME_MINUTE } from '../clock';
import type { TripSpec } from '../traffic/types';
import type { Building } from '../types';
import { BUILDING_BY_ID } from '../../content/buildings';
import { JOB_SEARCH, SHIFTS } from '../../content/population';
import { KIND_OF_ZONE } from '../../content/zones';
import {
  CAR_MODELS, HH_FIELDS, HH_KEYS, HState, MEMBER_WEIGHTS, MOVE_MODELS, OWN_FIELDS, OWN_FILL, OWN_KEYS, type HH, type OWN,
} from '../city/populationState';
import { badColumn } from '../city/soa';
import { Leg, Mode, SLOTS, SLOT_MOVE, WHEEL } from '../city/trips';

/** The trip refs (TripSpec.ref) a saved traffic state carries: live vehicles, pending arrivals, removals. */
export function tripRefs(traffic: unknown): Set<number> {
  const refs = new Set<number>();
  if (typeof traffic !== 'object' || traffic === null) return refs;
  const t = traffic as Record<string, unknown>;
  for (const list of [t.trips, t.pendingArrived, t.removals]) {
    if (!Array.isArray(list)) continue;
    for (const v of list) if (typeof v === 'object' && v !== null && typeof (v as TripSpec).ref === 'number') refs.add((v as TripSpec).ref!);
  }
  return refs;
}

const isUint32 = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const safeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/**
 * Why a saved population cannot be loaded into a world with `buildings` at `tick` (null: it can).
 * `refs`: the trip refs the saved traffic carries (null: not checked). Checks ranges, references to
 * buildings, capacities, the trip state rules (nothing can be left waiting for an event that never
 * comes) and that free households are blank.
 */
export function populationProblem(s: unknown, buildings: readonly Building[], tick: number, refs: ReadonlySet<number> | null): string | null {
  if (typeof s !== 'object' || s === null || Array.isArray(s)) return 'population';
  const p = s as Record<string, unknown>;
  if (!Array.isArray(p.rng) || p.rng.length !== 4 || !p.rng.every(isUint32) || p.rng.every((x) => x === 0)) return 'population.rng';
  if (!safeInt(p.nextTrip) || p.nextTrip < 0) return 'population.nextTrip';
  if (!safeInt(p.lastMoveIn) || p.lastMoveIn > tick) return 'population.lastMoveIn';
  if (typeof p.noRouteNotified !== 'boolean') return 'population.noRouteNotified';
  if (!safeInt(p.moveCursor) || p.moveCursor < 0 || !safeInt(p.moveMisses) || p.moveMisses < 0) return 'population.moveCursor';
  const d = p.demand as Record<string, unknown> | null;
  if (typeof d !== 'object' || d === null) return 'population.demand';
  for (const k of ['res', 'com', 'ind', 'off', 'moveIn']) {
    const v = d[k];
    if (typeof v !== 'number' || !(v >= -1 && v <= 1)) return `population.demand.${k}`;
  }
  const hhs = p.households as Record<string, unknown> | null, owns = p.owners as Record<string, unknown> | null;
  if (typeof hhs !== 'object' || hhs === null || typeof owns !== 'object' || owns === null) return 'population.households';
  const st = hhs.state;
  if (!ArrayBuffer.isView(st)) return 'population.households.state';
  const n = (st as Uint8Array).length;
  if (n > 1 << 22) return 'population.households';
  const badH = badColumn(HH_FIELDS, hhs, n);
  if (badH) return `population.households.${badH}`;
  const badO = badColumn(OWN_FIELDS, owns, n * SLOTS);
  if (badO) return `population.owners.${badO}`;
  const hh = hhs as unknown as HH, own = owns as unknown as OWN;
  const byId = new Map<number, Building>();
  for (const b of buildings) byId.set(b.id, b);
  const cap = (id: number, what: 'households' | 'jobs'): number => {
    const b = byId.get(id);
    if (!b || b.state !== 'active') return 0;
    const def = BUILDING_BY_ID.get(b.def);
    return def ? def[what] : 0;
  };
  const occ = new Map<number, number>(), filled = new Map<number, number>(), serials = new Set<number>();
  const today = new Clock(tick).day;
  for (let h = 0; h < n; h++) {
    const state = hh.state[h];
    if (state > HState.Resident) return `population.households[${h}].state`;
    if (state === HState.Free) {
      for (const k of HH_KEYS) if (hh[k][h] !== 0) return `population.households[${h}].${k} (free)`;
      for (let s = 0; s < SLOTS; s++) {
        const o = h * SLOTS + s;
        for (const k of OWN_KEYS) if (own[k][o] !== ((OWN_FILL as Record<string, number>)[k] ?? 0)) return `population.owners[${o}].${k} (free)`;
      }
      continue;
    }
    const home = hh.home[h];
    occ.set(home, (occ.get(home) ?? 0) + 1);
    if (occ.get(home)! > cap(home, 'households')) return `population.households[${h}].home`;
    const m = hh.members[h], wk = hh.workers[h];
    if (m < 1 || m > MEMBER_WEIGHTS.length || wk < 1 || wk > Math.min(2, m)) return `population.households[${h}].members`;
    if (hh.car[h] > 1 || (hh.car[h] === 1 && !CAR_MODELS.includes(hh.carModel[h])) || !MOVE_MODELS.includes(hh.moveModel[h])) return `population.households[${h}].car`;
    if (!(hh.sat[h] >= 0 && hh.sat[h] <= 1)) return `population.households[${h}].sat`;
    if (!(hh.commSum[h] >= 0) || !(hh.commMean[h] >= 0) || !Number.isFinite(hh.commSum[h]) || !Number.isFinite(hh.commMean[h])) return `population.households[${h}].commute`;
    if (!(hh.ratioSum[h] >= 0) || !(hh.ratioMean[h] >= 0) || !Number.isFinite(hh.ratioSum[h]) || !Number.isFinite(hh.ratioMean[h])) return `population.households[${h}].ratio`;
    if (hh.shopPend[h] > 1 || !safeInt(hh.shopAt[h]) || hh.shopAt[h] < 0) return `population.households[${h}].shop`;
    for (let s = 0; s < SLOTS; s++) {
      const o = h * SLOTS + s, at = `population.owners[${o}]`;
      const job = own.job[o], leg = own.leg[o], mode = own.mode[o], ev = own.ev[o], trip = own.trip[o];
      if (job !== 0) {
        if (s >= wk || state !== HState.Resident) return `${at}.job`;
        filled.set(job, (filled.get(job) ?? 0) + 1);
        if (filled.get(job)! > cap(job, 'jobs')) return `${at}.job`;
        const shift = SHIFTS[own.shift[o]], b = byId.get(job)!;
        if (!shift || shift.kind !== KIND_OF_ZONE[BUILDING_BY_ID.get(b.def)!.zone]) return `${at}.shift`;
        if (own.leave[o] < shift.leave[0] * TICKS_PER_GAME_MINUTE || own.leave[o] > shift.leave[1] * TICKS_PER_GAME_MINUTE) return `${at}.leave`;
      }
      if (own.nrRun[o] >= JOB_SEARCH.noRouteDays || (own.nrRun[o] === 0) !== (own.nrDay[o] === 0) || own.nrDay[o] > today || (job === 0 && own.nrRun[o] !== 0)) return `${at}.nrDay`;
      if (!safeInt(own.go[o]) || own.go[o] < 0 || own.go[o] > tick || !(own.free[o] >= 0) || !Number.isFinite(own.free[o])) return `${at}.go`;
      if (leg > Leg.Back || mode > Mode.Walk) return `${at}.leg`;
      if (!safeInt(own.start[o]) || !safeInt(own.left[o]) || own.start[o] > tick || own.left[o] > tick || own.dest[o] < 0) return `${at}.start`;
      if (ev !== -1 && !(safeInt(ev) && ev > tick && ev - tick < WHEEL)) return `${at}.ev`;
      if (trip !== -1 && !(safeInt(trip) && trip >= 0 && trip < (p.nextTrip as number))) return `${at}.trip`;
      if (trip >= 0) {
        if (serials.has(trip) || (refs && !refs.has(trip))) return `${at}.trip`;
        serials.add(trip);
      }
      // The leg machine's rules: travelling owners are waiting for an event or a vehicle; at work or
      // shopping, an event brings them back; at home nobody travels.
      const travelling = leg === Leg.Out || leg === Leg.Back;
      if (travelling ? mode === Mode.None : mode !== Mode.None) return `${at}.mode`;
      if ((mode === Mode.Car) !== (trip >= 0)) return `${at}.trip`;
      if ((mode === Mode.Wait || mode === Mode.Walk || leg === Leg.Away) && ev < 0) return `${at}.ev`;
      if (mode === Mode.Car && ev >= 0) return `${at}.ev`;
      if (s === SLOT_MOVE ? (leg !== (state === HState.Moving ? Leg.Out : Leg.Home)) : state === HState.Moving && leg !== Leg.Home) return `${at}.leg`;
      if (s === SLOT_MOVE && ev >= 0 && leg === Leg.Home) return `${at}.ev`;
      if (s < 2 && leg === Leg.Home && ev >= 0 && job === 0) return `${at}.ev`;
      if (s >= wk && s < 2 && (leg !== Leg.Home || ev >= 0)) return `${at}.leg`;
    }
  }
  return null;
}
