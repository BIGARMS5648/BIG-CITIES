// Households, trips, satisfaction and demand numbers (design sheet §C and §D, with the 17A ruling
// on moving in). The systems in src/sim/city (households.ts, trips.ts, demand.ts) read every number
// from here; the play-test task tunes them. Times of day are game minutes after midnight.
import type { ZoneKind } from './zones';

export const HOUSEHOLD = {
  /** Weights of 1, 2, 3 and 4 members. */
  memberWeights: [0.30, 0.35, 0.20, 0.15],
  /** Households of 2 or more members have two workers with this chance (else one). */
  twoWorkerShare: 0.6,
  /** Share of households that own a car. */
  carShare: 0.8,
  /** Satisfaction of a household that has just moved in (and what an empty home reports). */
  initialSatisfaction: 0.62,
} as const;

/** Workers per household slot table: slots 0 and 1 are workers, 2 the shopper, 3 the move. */
export const WORKER_SLOTS = 2;

export const MODE = {
  /** Trips of at most this Manhattan distance (between the access road tiles) are walked. */
  walkMaxTiles: 6,
  /** Walking speed, tiles per (real 1×) second: duration = distance / this. */
  walkTilesPerSecond: 0.5,
  /** Vehicle model ids: a household's own car is one of carModels (drawn by weight when it moves in), a household without a car takes a taxi; movers come in a van or a sedan. */
  carModels: ['sedan', 'sedan-sports', 'hatchback-sports', 'suv', 'suv-luxury', 'van'],
  taxiModel: 'taxi',
  moveModels: ['van', 'sedan'],
} as const;

export interface ShiftDef {
  /** Workplace kind the shift belongs to. */
  kind: ZoneKind;
  /** Share of the kind's workers on this shift (the shares of a kind add up to 1). */
  share: number;
  /** Window (game minutes after midnight) in which workers leave home, start inclusive, end inclusive. */
  leave: readonly [number, number];
  /** The return trip starts this many game hours after the departure from home. */
  hours: number;
}

/**
 * Shifts (design sheet §C). The index is saved per worker. Departure windows are 3 game hours from
 * the sheet's starts (17A fix round 1: the sheet's 75–90 game minutes are 15–18 real seconds, too
 * short for a big city's roads to take its commute); the work hours are the sheet's.
 */
export const SHIFTS: readonly ShiftDef[] = [
  { kind: 'off', share: 1, leave: [7 * 60 + 30, 10 * 60 + 30], hours: 9 },
  { kind: 'com', share: 1, leave: [8 * 60 + 30, 11 * 60 + 30], hours: 9 },
  { kind: 'ind', share: 0.6, leave: [6 * 60, 9 * 60], hours: 8 },
  { kind: 'ind', share: 0.4, leave: [14 * 60, 17 * 60], hours: 8 },
];

export const COMMUTE = {
  /** A worker's personal departure is a bell curve inside the window: the mean of this many uniforms. */
  bellUniforms: 3,
  /** Daily jitter around the personal departure, ± game minutes (kept inside the window). */
  jitterMinutes: 10,
} as const;

export const SHOPPING = {
  /** Shopping/leisure trips per household per day (a daily draw with this chance). */
  perDay: 0.6,
  /** Departure window (game minutes after midnight), uniform. */
  window: [10 * 60, 21 * 60] as readonly [number, number],
  /** The destination is drawn from this many nearest commercial buildings with goods. */
  nearest: 8,
  /** Stay, game hours (uniform, whole ticks). */
  stayHours: [1, 2] as readonly [number, number],
} as const;

export const TRIP_RETRY = {
  /** A trip that cannot start (SPAWN_BUSY) tries again after this many ticks… */
  intervalTicks: 20,
  /** …until this many game minutes after its first attempt, then it counts as failed. */
  maxMinutes: 30,
} as const;

export const ROUTES = {
  /**
   * A cached free-flow route whose cost at the current congestion exceeds this × its free-flow cost
   * is not used: the trip is spawned without a path, so the vehicle simulation searches with the
   * congestion (inside its own per-tick search budget; with no budget left the cached route is used).
   */
  congestedRatio: 1.5,
  /** Entries the route memo keeps (least recently used dropped first; dropping only costs speed). */
  cacheMaxEntries: 65_536,
  /** Road changes logged before the whole memo is checked at once (entries are otherwise checked when asked for). */
  changeLogMax: 32,
  /** Table cells of logged changes (4 bytes each) before the whole memo is checked at once. */
  changeLogCells: 131_072,
  /** Live vehicles at which no new trip starts (the vehicle store holds 65,536). */
  maxLiveVehicles: 60_000,
} as const;

export const JOB_SEARCH = {
  /** Workplaces with vacancies sampled per search (the nearest is taken). */
  sample: 16,
  /**
   * Of those, the nearest this many beyond walking distance are tried for a route there and back
   * (a connected road is not enough: one-way streets); none with routes, no job this time.
   */
  routeChecks: 4,
  /** A worker whose commute (either way) found no route on this many days in a row gives up the job. */
  noRouteDays: 2,
} as const;

export const MOVE_IN = {
  /**
   * One arrival may start every round(baseTicks / max(minDemand, move-in value)) ticks while the
   * value is positive (17A ruling). Measured to keep up without the ruling's optional shortening by
   * free homes, which jammed the entry road (see the 17A report).
   */
  baseTicks: 40,
  minDemand: 0.1,
  /**
   * Free homes whose route from the outside connection is looked up per arrival at most; the
   * rotation through the free homes goes on from there at the next arrival.
   */
  routeChecks: 8,
} as const;

export const MOVE_OUT = {
  /** Satisfaction below this for `lowSatisfactionDays` consecutive daily checks → the household leaves. */
  lowSatisfaction: 0.2,
  lowSatisfactionDays: 2,
  /** All workers unemployed for this many consecutive daily checks → the household leaves. */
  unemployedDays: 5,
} as const;

/** Satisfaction target (design sheet §C); recomputed daily, moving `step` of the way. */
export const SATISFACTION = {
  base: 0.62,
  /** Added when the home has power / water; `missing` (negative) is added for each that is missing. */
  power: 0.08,
  water: 0.08,
  missing: -0.2,
  /**
   * Commute by congestion (17A ruling, amends §C): ratio = mean over yesterday's car commutes of the
   * travel ticks ÷ the free-flow travel ticks of the route; −(ratio − congestionFree) × congestionPer,
   * at most commuteMax. (Vehicles move in real time while the calendar runs fast, so game minutes say
   * nothing about the roads.) Walks are not counted; failed trips pay through perFailedTrip.
   */
  congestionFree: 1.3,
  congestionPer: 0.5,
  commuteMax: 0.2,
  /** When any worker is unemployed. */
  unemployed: 0.15,
  /** Per failed trip since the last daily check, at most failedMax. */
  perFailedTrip: 0.03,
  failedMax: 0.15,
  /** Fields at home: −air × this, −noise × this, + (land value − landValueBase) × landValue. */
  air: 0.25,
  noise: 0.12,
  landValue: 0.15,
  landValueBase: 0.3,
  /** −perTaxPoint per tax point above taxFree for the home's zone. */
  taxFree: 12,
  perTaxPoint: 0.01,
  /** Share of the way to the target moved per daily check. */
  step: 0.25,
} as const;

/** Defaults until the economy and the fields exist (Task 19). */
export const DEFAULT_TAX_RATE = 9;
export const DEFAULT_HOME_FIELDS = { air: 0, noise: 0, landValue: 0.3 } as const;

/** Demand (design sheet §D). */
export const DEMAND = {
  /** res: vacancy term weight and its divisor max(vacancyMin, vacancyJobShare × ΣJ). */
  vacancy: 0.8,
  vacancyMin: 20,
  vacancyJobShare: 0.15,
  /** res: happiness term weight around happinessMid. */
  happiness: 0.6,
  happinessMid: 0.5,
  /** Per tax point above taxFree. */
  taxFree: 12,
  perTaxPoint: 0.05,
  /** res: free-homes term weight and its divisor max(freeMin, freeHouseholdShare × households). */
  freeHomes: 0.5,
  freeMin: 10,
  freeHouseholdShare: 0.1,
  /** While the population is below pioneerPopulation, res (and the move-in value) is at least pioneerFloor. */
  pioneerPopulation: 150,
  pioneerFloor: 0.6,
  /** Jobs: worker base max(W, minWorkers); divisor max(divisorMin, divisorShare × share × base). */
  minWorkers: 40,
  divisorMin: 10,
  divisorShare: 0.2,
  /** Desired job mix before and after offices unlock. */
  mixBefore: { com: 0.45, ind: 0.55, off: 0 } as Readonly<Record<'com' | 'ind' | 'off', number>>,
  mixAfter: { com: 0.35, ind: 0.40, off: 0.25 } as Readonly<Record<'com' | 'ind' | 'off', number>>,
  /** Commerce: −goodsPenalty when more than half of the commercial buildings lack goods (Task 17B hook). */
  goodsPenalty: 0.3,
  /** Each update moves this share of the way to the target. */
  smoothing: 0.1,
} as const;
