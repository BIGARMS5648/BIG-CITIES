// The saved state of the population (households.ts): its column tables, the save section and the
// draw tables that load validation shares with the running population (save/validatePopulation.ts).
import type { Rng } from '../rng';
import { VEHICLES, vehicleIndex } from '../../content/vehicles';
import { HOUSEHOLD, MODE } from '../../content/population';
import { Demand, type DemandValues } from './demand';
import { allocColumns, type Columns } from './soa';

/** Household states. */
export const enum HState { Free = 0, Moving = 1, Resident = 2 }

/** Per-household columns (saved). Counters are consecutive daily checks. */
export const HH_FIELDS = {
  state: Uint8Array,
  /** Home building id. */
  home: Int32Array,
  members: Uint8Array,
  workers: Uint8Array,
  /** Owns a car (else it takes taxis); the car's model; the model of the move-in vehicle. */
  car: Uint8Array,
  carModel: Uint8Array,
  moveModel: Uint8Array,
  /** Satisfaction 0..1 (a multiple of 2^-20, so sums are exact). */
  sat: Float64Array,
  /** Failed trips since the last daily check. */
  failed: Uint8Array,
  lowSat: Uint16Array,
  jobless: Uint16Array,
  /** Commute ticks and trips since the last daily check; the last mean one-way commute (game minutes). */
  commSum: Float64Array,
  commCnt: Uint16Array,
  commMean: Float64Array,
  /** Car commutes since the last daily check: sum and count of travel ÷ free-flow travel time; the last mean (0: none). */
  ratioSum: Float64Array,
  ratioCnt: Uint16Array,
  ratioMean: Float64Array,
  /** A shopping trip put off while the shopper was still out, and its planned tick. */
  shopPend: Uint8Array,
  shopAt: Float64Array,
} as const;

/** Per-owner columns (saved). */
export const OWN_FIELDS = {
  /** Workplace id (0 = none); the shift (SHIFTS index); the personal departure (ticks after midnight). */
  job: Int32Array,
  shift: Uint8Array,
  leave: Int32Array,
  /** Leg and mode (trips.ts); destination building of the current or last trip. */
  leg: Uint8Array,
  mode: Uint8Array,
  dest: Int32Array,
  /** Trip serial of the vehicle on the road (−1: none). */
  trip: Float64Array,
  /** Tick the current trip was (re)started; tick the owner left home. */
  start: Float64Array,
  left: Float64Array,
  /** Tick of the next event (−1: none). */
  ev: Float64Array,
  /** Day the worker was last absent (a failed trip to work), −1 never. */
  absent: Int32Array,
  /** Tick the vehicle of the current or last trip started; free-flow travel ticks of its route (0: none). */
  go: Float64Array,
  free: Float64Array,
  /** Last day the worker's commute found no route (0: never) and how many days in a row that ended on. */
  nrDay: Int32Array,
  nrRun: Uint8Array,
} as const;

export type HH = Columns<typeof HH_FIELDS>;
export type OWN = Columns<typeof OWN_FIELDS>;
export const OWN_FILL = { trip: -1, ev: -1, absent: -1 } as const;
export const HH_KEYS = Object.keys(HH_FIELDS) as (keyof HH)[];
export const OWN_KEYS = Object.keys(OWN_FIELDS) as (keyof OWN)[];

/** The population as plain data (the `population` section of a save). */
export interface PopulationSave {
  rng: number[];
  nextTrip: number;
  lastMoveIn: number;
  noRouteNotified: boolean;
  /** Move-in rotation through the free homes: where it goes on, and free homes tried in a row without a route. */
  moveCursor: number;
  moveMisses: number;
  demand: DemandValues;
  /** HH_FIELDS columns of n households; OWN_FIELDS columns of n × SLOTS owners. */
  households: HH;
  owners: OWN;
}

/** Member count weights; car models (vehicle indices) a household may own and their weight sum; move-in vehicle models. */
export const MEMBER_WEIGHTS = HOUSEHOLD.memberWeights;
export const CAR_MODELS = MODE.carModels.map((id) => vehicleIndex(id));
export const CAR_WEIGHT = CAR_MODELS.reduce((a, m) => a + VEHICLES[m].weight, 0);
export const MOVE_MODELS = MODE.moveModels.map((id) => vehicleIndex(id));

/** A new game's (empty) population section. */
export function emptyPopulationSave(rng: Rng): PopulationSave {
  return {
    rng: rng.state(), nextTrip: 0, lastMoveIn: -MOVE_IN_FIRST, noRouteNotified: false, moveCursor: 0, moveMisses: 0,
    demand: new Demand().save(), households: allocColumns(HH_FIELDS, 0), owners: allocColumns(OWN_FIELDS, 0, OWN_FILL),
  };
}

/** lastMoveIn of a new game: far enough back that the first arrival may start at once. */
export const MOVE_IN_FIRST = 1_000_000;
