// The contract between the simulation and everything else: commands in, results, events,
// frames and stats out, plus typed queries. Pure types and constants (no platform APIs).
import type { MapPresetId } from './mapgen/generate';
import type { BulldozePlan } from './roads/pieces';
import type { RoadBuildSpec, RoadPlan } from './roads/placement';
import type { SaveData } from './save/format';
import type { VehicleKind } from '../content/vehicles';
import type { Ctrl, Dir, RoadTypeId, TileIndex, Zone } from './types';
import type { ZonePlan } from './city/zones';
import type { PlacePlan } from './services/facilities';
import type { Totals } from './services/utilities';
import type { VehicleInfo } from './traffic/types';

/** Simulation ticks per real second at 1x. */
export const TICK_HZ = 20;
/** Speed index (the `speed` command and `StatsSnapshot.speed`) → tick-rate multiplier. */
export const SPEED_MULS = [0, 1, 2, 4] as const;
export type SpeedIndex = 0 | 1 | 2 | 3;

/** How to start a simulation: a new map, or a save. */
export interface NewGameOptions { seed: number; preset: MapPresetId; sandbox: boolean }
export type SimStart = NewGameOptions | { load: SaveData };

export type Command =
  | { t: 'road.build'; type: RoadTypeId; from: TileIndex; to: TileIndex; via?: TileIndex; mode: 'auto' | 'elevated' }
  | { t: 'road.setControl'; key: number; ctrl: Ctrl }
  | { t: 'zone.paint'; zone: Zone; x0: number; z0: number; x1: number; z1: number }
  | { t: 'place'; def: string; x: number; z: number; rot: Dir }
  | { t: 'bulldoze'; x0: number; z0: number; x1: number; z1: number }
  | { t: 'budget.tax'; zone: Zone; rate: number } | { t: 'budget.service'; service: string; pct: number }
  | { t: 'loan.take'; tier: 1 | 2 | 3 } | { t: 'loan.repay'; id: number }
  | { t: 'speed'; speed: SpeedIndex } | { t: 'undo' } | { t: 'redo' }
  /** Sandbox games only: one vehicle between two road keys. */
  | { t: 'debug.spawn'; from: number; to: number; kind: VehicleKind };

export type CommandType = Command['t'];

/**
 * `reason` is an i18n key (e.g. 'err.notImplemented'). `count`: tiles changed (zone.paint).
 * `skipped`: tiles of a zone paint that an undo/redo left as they are because a building now stands there.
 */
export interface CommandResult { ok: boolean; reason?: string; cost?: number; count?: number; skipped?: number }

/**
 * Building events: `building.added` = construction started, `building.done` = construction finished,
 * `building.level` = levelled up, `building.abandoned`, `building.removed` (x, z: footprint corner).
 */
export type SimEvent =
  | { t: 'building.added' | 'building.done' | 'building.level' | 'building.abandoned' | 'building.removed'; id: number; x: number; z: number }
  | { t: 'road.changed'; count: number; x: number; z: number } | { t: 'money'; delta: number; x?: number; z?: number }
  | { t: 'milestone'; n: number }
  | { t: 'notify'; key: string; params?: Record<string, string | number>; level: 'info' | 'warn' | 'bad'; /** Where to jump to, when there is a place. */ x?: number; z?: number }
  | { t: 'trip.failed'; x: number; z: number };

/** Floats per vehicle in `FrameSnapshot.data`, and the field offsets inside one record. */
export const FRAME_STRIDE = 8;
export const F_ID = 0, F_X = 1, F_Y = 2, F_Z = 3, F_HEADING = 4, F_PITCH = 5, F_MODEL = 6, F_FLAGS = 7;
/** Bits of the F_FLAGS field. */
export const FLAG_TUNNEL = 1, FLAG_BRAKING = 2;

/**
 * Vehicle positions after a tick. `data` holds `count` records of FRAME_STRIDE floats
 * (heading and pitch in radians). The buffer is transferred and later recycled: a consumer
 * must not keep a reference to `data` once a newer frame has replaced it.
 */
export interface FrameSnapshot { tick: number; count: number; data: Float32Array }

/**
 * `speed` is the speed index (0..3), not the multiplier. `power` / `waterSupply`: `made` = output of
 * the facilities with road access, `used` = total demand of the active zone buildings (what the city
 * needs, served or not).
 */
export interface StatsSnapshot {
  tick: number; day: number; minuteOfDay: number; speed: number; money: number; weeklyIncome: number; weeklyExpense: number;
  population: number; households: number; jobs: number; happiness: number; demand: { res: number; com: number; ind: number; off: number };
  power: { made: number; used: number }; waterSupply: { made: number; used: number }; trafficFlow: number /* 0..1 */; vehicles: number; milestone: number;
}

/**
 * Typed queries. To add one: add an entry here and a handler in `QUERIES` (src/sim/sim.ts);
 * the hosts need no change.
 */
export interface QueryMap {
  hash: { in: {}; out: string };
  /** The host stamps `savedAt` (wall-clock time is not available to the sim). */
  save: { in: { name?: string; savedAt?: number }; out: SaveData };
  /** The plan of a `road.build` command (per-tile heights, kinds, validity, cost), for the road tool. */
  roadPlan: { in: Omit<RoadBuildSpec, 't'>; out: RoadPlan };
  /** What a `bulldoze` rectangle would remove and which pieces it protects (and why), for the road tool. */
  bulldozePlan: { in: { x0: number; z0: number; x1: number; z1: number }; out: BulldozePlan };
  /** What a `zone.paint` would change (same planning function as the command), for the zone tool. */
  zonePlan: { in: { zone: Zone; x0: number; z0: number; x1: number; z1: number }; out: ZonePlan };
  /** What a `place` would do (same plan functions as the command), for any def: facilities and the roundabout. */
  placePlan: { in: { def: string; x: number; z: number; rot: Dir }; out: PlacePlan };
  /** Power and water totals (made, demand, served and cut buildings, facilities, upkeep). */
  utilities: { in: {}; out: { power: Totals; water: Totals } };
  /** One vehicle (purpose, origin, destination, remaining path, position and heading), or null when there is no such vehicle (any more). For the inspect tool, the follow camera and the route line. */
  vehicle: { in: { id: number }; out: VehicleInfo | null };
}
export type QueryName = keyof QueryMap;
export type Query = { [K in QueryName]: { q: K } & QueryMap[K]['in'] }[QueryName];
export type QueryOf<K extends QueryName> = Extract<Query, { q: K }>;
export type QueryResult<Q extends Query> = QueryMap[Q['q']]['out'];
