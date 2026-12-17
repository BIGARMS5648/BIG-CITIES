// Validation of a loaded simulation state, run on the plain data BEFORE any World or Sim is
// built, so a damaged or hostile save never produces a half-built simulation.
// Everything throws SaveError('corrupt'). The tables below are the places to touch when a field
// is added or renamed: the `Record<keyof …>` types make the compiler point at them.
import {
  Feature, Ground, MAP_H, MAP_W, MAX_LEVEL, PARCEL_COUNT, Resource, Water, Zone,
  type Building, type RoadPiece, type RoadTypeId,
} from '../types';
import { PRESET_IDS } from '../mapgen/presets';
import { RESERVED_ROUNDABOUT } from '../roads/network';
import type { BuildingLife, CitySave } from '../city/buildings';
import { BUILDING_BY_ID } from '../../content/buildings';
import { FACILITY_BY_ID, UTILITY_KINDS } from '../../content/facilities';
import type { UtilityMemory } from '../services/utilities';
import { populationProblem } from '../city/households';
import { ZONE_KINDS } from '../../content/zones';
import { SaveError } from './migrate';

const TILES = MAP_W * MAP_H;
const MAX_ROAD_Q = 255;
const MAX_STRING = 64;

export function corrupt(what: string): never {
  throw new SaveError('corrupt', `Corrupt save state: ${what}`);
}

type Pred = (v: unknown) => boolean;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (lo: number, hi: number): Pred => (v) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const oneOf = (...allowed: unknown[]): Pred => (v) => allowed.includes(v);
const finite: Pred = (v) => typeof v === 'number' && Number.isFinite(v);
const shortString: Pred = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_STRING;
export const isUint32: Pred = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

/** Typed-array check that survives realm boundaries (no `instanceof`). */
function isTyped(v: unknown, ctor: string, length: number): boolean {
  return ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === `[object ${ctor}]` && (v as unknown as { length: number }).length === length;
}

const ROAD_TYPES: Record<RoadTypeId, true> = { dirt: true, street: true, oneway: true, highway: true };
const ROAD_FIELDS: Record<keyof RoadPiece, Pred> = {
  idx: intIn(0, TILES - 1),
  q: intIn(0, MAX_ROAD_Q),
  type: (v) => typeof v === 'string' && Object.hasOwn(ROAD_TYPES, v),
  conn: intIn(0, 0b1111),
  ramp: oneOf(0, 1, 2),
  rampDir: intIn(0, 3),
  exits: intIn(0, 0b1111), // ⊆ conn, checked per piece below
  ctrl: intIn(0, 3),
};

const BUILDING_STATES = ['building', 'active', 'abandoned', 'burning'];
const BUILDING_FIELDS: Record<keyof Building, Pred> = {
  id: intIn(1, 0x7fffffff),
  def: shortString,
  x: intIn(0, MAP_W - 1),
  z: intIn(0, MAP_H - 1),
  w: intIn(1, 48),
  d: intIn(1, 48),
  rot: intIn(0, 3),
  level: oneOf(1, 2, 3),
  state: (v) => BUILDING_STATES.includes(v as string),
  progress: finite,
  access: (v) => typeof v === 'number' && Number.isSafeInteger(v),
};

/** Byte layers of a world snapshot: constructor name and the largest legal value (the last enum member). */
const LAYERS: { name: string; ctor: string; max: number }[] = [
  { name: 'height', ctor: 'Uint8Array', max: MAX_LEVEL },
  { name: 'water', ctor: 'Uint8Array', max: Water.Lake },
  { name: 'flow', ctor: 'Uint8Array', max: 4 }, // 0 = none, else downstream Dir + 1
  { name: 'ground', ctor: 'Uint8Array', max: Ground.Rock },
  { name: 'resource', ctor: 'Uint8Array', max: Resource.Fish },
  { name: 'feature', ctor: 'Uint8Array', max: Feature.Flowers },
  { name: 'zone', ctor: 'Uint8Array', max: Zone.Office },
  { name: 'reserved', ctor: 'Uint8Array', max: RESERVED_ROUNDABOUT },
];

function checkRecord(what: string, v: unknown, fields: Record<string, Pred>): void {
  if (!isObj(v)) corrupt(what);
  for (const [k, ok] of Object.entries(fields)) if (!ok(v[k])) corrupt(`${what}.${k}`);
}

/** Checks the `world` part of the state (a WorldSnapshot as plain data). */
export function validateWorldSnapshot(s: unknown): void {
  if (!isObj(s)) corrupt('world');
  if (!finite(s.seed)) corrupt('world.seed');
  if (!PRESET_IDS.includes(s.preset as never)) corrupt('world.preset');
  checkRecord('world.entry', s.entry, { idx: intIn(0, TILES - 1), dir: intIn(0, 3), length: intIn(0, MAP_W + MAP_H) });
  for (const { name, ctor, max } of LAYERS) {
    const a = s[name];
    if (!isTyped(a, ctor, TILES)) corrupt(`world.${name}`);
    const bytes = a as Uint8Array;
    for (let i = 0; i < TILES; i++) if (bytes[i] > max) corrupt(`world.${name}[${i}]`);
  }
  if (!isTyped(s.owned, 'Uint8Array', PARCEL_COUNT)) corrupt('world.owned');
  for (const o of s.owned as Uint8Array) if (o > 1) corrupt('world.owned');

  if (!Array.isArray(s.roads)) corrupt('world.roads');
  const roadKeys = new Set<number>();
  for (const p of s.roads) {
    checkRecord('world.roads entry', p, ROAD_FIELDS);
    const r = p as RoadPiece;
    if ((r.exits & ~r.conn) !== 0) corrupt('world.roads entry.exits not within conn');
    const key = r.q * 65536 + r.idx;
    if (roadKeys.has(key)) corrupt('world.roads duplicate');
    roadKeys.add(key);
  }
  if (!Array.isArray(s.buildings)) corrupt('world.buildings');
  const ids = new Set<number>();
  for (const b of s.buildings) {
    checkRecord('world.buildings entry', b, BUILDING_FIELDS);
    const id = (b as Building).id;
    if (ids.has(id)) corrupt('world.buildings duplicate');
    ids.add(id);
  }
  if (!isTyped(s.buildingAt, 'Int32Array', TILES)) corrupt('world.buildingAt');
  for (const id of s.buildingAt as Int32Array) if (id !== 0 && !ids.has(id)) corrupt('world.buildingAt refers to a missing building');
}

/** Scalar fields of the state (everything except the world). */
const STATE_FIELDS: Record<string, Pred> = {
  tick: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
  rng: (v) => Array.isArray(v) && v.length === 4 && v.every(isUint32) && v.some((x) => x !== 0),
  speed: oneOf(0, 1, 2, 3),
  sandbox: (v) => typeof v === 'boolean',
  money: finite,
  traffic: (v) => v === null || isObj(v), // contents checked by Traffic.loadState
  population: isObj, // contents checked by validatePopulation
};

const tickLike: Pred = (v) => typeof v === 'number' && Number.isSafeInteger(v);
const dayCount = intIn(0, 0xffff);
const LIFE_FIELDS: Record<keyof BuildingLife, Pred> = {
  id: intIn(1, 0x7fffffff),
  start: tickLike,
  end: tickLike,
  levelSince: tickLike,
  noUtil: dayCount,
  lowSat: dayCount,
  lowJobs: dayCount,
  noGoods: dayCount,
  abandoned: dayCount,
};
const CITY_FIELDS: Record<keyof CitySave, Pred> = {
  nextId: intIn(1, 0x7fffffff),
  rng: STATE_FIELDS.rng,
  cursors: (v) => Array.isArray(v) && v.length === ZONE_KINDS.length && v.every(intIn(0, TILES - 1)),
  levelUps: intIn(0, 0x7fffffff),
  lives: Array.isArray,
};

/**
 * Checks the `city` part of the state against the (already checked) world: every building def is a
 * zone building def or a facility def; a facility has its def's footprint, is `active`, level 1 and
 * progress 1; one timer record per zone building and none for facilities; ids below nextId.
 */
function validateCity(c: unknown, world: { buildings: Building[] }): void {
  checkRecord('city', c, CITY_FIELDS);
  const city = c as CitySave;
  const zoneIds = new Set<number>();
  for (const b of world.buildings) {
    const facility = FACILITY_BY_ID.get(b.def);
    if (facility) {
      if (b.w !== facility.w || b.d !== facility.d) corrupt(`world.buildings entry ${b.id}: footprint of ${b.def}`);
      if (b.state !== 'active') corrupt(`world.buildings entry ${b.id}: state of ${b.def}`);
      if (b.level !== 1 || b.progress !== 1) corrupt(`world.buildings entry ${b.id}: level or progress of ${b.def}`);
    } else if (BUILDING_BY_ID.has(b.def)) {
      zoneIds.add(b.id);
    } else {
      corrupt(`world.buildings entry.def ${b.def}`);
    }
    if (b.id >= city.nextId) corrupt('city.nextId');
  }
  const seen = new Set<number>();
  for (const l of city.lives) {
    checkRecord('city.lives entry', l, LIFE_FIELDS);
    const id = (l as BuildingLife).id;
    if (seen.has(id) || !zoneIds.has(id)) corrupt('city.lives entry.id');
    seen.add(id);
  }
  if (seen.size !== zoneIds.size) corrupt('city.lives missing');
}

/** The shortage notification's memory: per utility kind, a cut count and a day (−1 = never). */
const UTILITY_MEMORY_FIELDS: Record<keyof UtilityMemory, Pred> = {
  lastCut: (v) => Array.isArray(v) && v.length === UTILITY_KINDS.length && v.every(intIn(0, 0x7fffffff)),
  lastNotifyDay: (v) => Array.isArray(v) && v.length === UTILITY_KINDS.length && v.every(intIn(-1, 0x7fffffff)),
};

/** The trip refs (TripSpec.ref) the saved traffic carries: live vehicles, pending arrivals, removals. */
function trafficRefs(traffic: unknown): Set<number> {
  const refs = new Set<number>();
  if (!isObj(traffic)) return refs;
  for (const list of [traffic.trips, traffic.pendingArrived, traffic.removals]) {
    if (!Array.isArray(list)) continue;
    for (const t of list) if (isObj(t) && typeof t.ref === 'number') refs.add(t.ref);
  }
  return refs;
}

/**
 * Checks the `population` part against the (already checked) world and tick: columns, ranges,
 * homes and jobs within the capacities of active buildings, and every trip the households wait for
 * carried by a saved vehicle (households.ts populationProblem).
 */
function validatePopulation(p: unknown, world: { buildings: Building[] }, tick: number, traffic: unknown): void {
  const why = populationProblem(p, world.buildings, tick, trafficRefs(traffic));
  if (why) corrupt(why);
}

export function validateSimState(state: unknown): void {
  if (!isObj(state)) corrupt('not an object');
  for (const [k, ok] of Object.entries(STATE_FIELDS)) if (!ok(state[k])) corrupt(k);
  validateWorldSnapshot(state.world);
  validateCity(state.city, state.world as { buildings: Building[] });
  checkRecord('utilities', state.utilities, UTILITY_MEMORY_FIELDS);
  validatePopulation(state.population, state.world as { buildings: Building[] }, state.tick as number, state.traffic);
}
