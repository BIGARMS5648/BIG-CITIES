// Vehicle models and the numbers the vehicle simulation runs on. Durations are in simulation
// ticks (TICK_HZ = 20 per second at 1×), distances in tiles, speeds in tiles per second.
// Turn speed caps live in content/roads.ts (TURN_SPEED), shared with the path cost.
import type { Rng } from '../sim/rng';

export type VehicleKind = 'car' | 'truck' | 'service';
/** Why a trip is made (set by the trip system; the vehicle simulation only carries it). */
export const TRIP_PURPOSES = ['work', 'home', 'shop', 'school', 'leisure', 'freight', 'service', 'visit', 'debug', 'move-in', 'move-out'] as const;
export type TripPurpose = (typeof TRIP_PURPOSES)[number];

export interface VehicleDef {
  /** Model name inside the car kit (`car-kit/<id>`). */
  id: string;
  /** Asset id of the model. */
  model: string;
  kind: VehicleKind;
  /** Bumper to bumper, in tiles (the baked model's z size; checked against the manifest by a test). */
  length: number;
  /** In tiles (the baked model's x size). */
  width: number;
  /** Relative spawn frequency within its kind. */
  weight: number;
  /** Multiplier on the road's free speed. */
  speedFactor: number;
}

const car = (id: string, length: number, width: number, weight: number, speedFactor: number): VehicleDef =>
  ({ id, model: `car-kit/${id}`, kind: 'car', length, width, weight, speedFactor });
const truck = (id: string, length: number, width: number, weight: number): VehicleDef =>
  ({ id, model: `car-kit/${id}`, kind: 'truck', length, width, weight, speedFactor: 0.85 });
const service = (id: string, length: number, width: number, weight: number): VehicleDef =>
  ({ id, model: `car-kit/${id}`, kind: 'service', length, width, weight, speedFactor: 1 });

/** Index = model index (FrameSnapshot F_MODEL, TripSpec.model). Lengths from public/assets/manifest.json. */
export const VEHICLES: readonly VehicleDef[] = [
  car('sedan', 0.357, 0.21, 6, 1),
  car('sedan-sports', 0.357, 0.182, 1, 1.05),
  car('hatchback-sports', 0.399, 0.182, 2, 1.03),
  car('suv', 0.378, 0.21, 4, 0.98),
  car('suv-luxury', 0.399, 0.21, 2, 1.01),
  car('van', 0.385, 0.21, 2, 0.95),
  car('taxi', 0.385, 0.21, 1, 1),
  truck('truck', 0.413, 0.21, 3),
  truck('truck-flat', 0.3843, 0.21, 2),
  truck('delivery', 0.455, 0.21, 4),
  truck('delivery-flat', 0.455, 0.21, 2),
  service('garbage-truck', 0.483, 0.224, 1),
  service('ambulance', 0.455, 0.21, 1),
  service('firetruck', 0.476, 0.21, 1),
  service('police', 0.434, 0.21, 1),
  truck('tractor', 0.3082, 0.1879, 1),
];

/**
 * How vehicles are drawn (src/render/world/vehicles.ts), distances in tiles from the camera eye:
 * the `@1` model beyond `lod1` (back to the full model inside `lod1 − lodHysteresis`, so a vehicle at
 * the boundary does not flicker between them), shrinking away between `fadeStart` and `fadeEnd`
 * and not drawn beyond (a vehicle there is about four pixels long, and shrinking does not pop).
 * A vehicle at the `@1` level casts its shadow through a 12-triangle box (a depth-only proxy) for as long as
 * it is drawn (up to `fadeEnd`, where the box shrinks with the car).
 */
export const VEHICLE_DRAW = { lod1: 60, lodHysteresis: 6, fadeStart: 128, fadeEnd: 140 } as const;

/**
 * Which way a vehicle model faces as authored: +1 = +Z (the baked car kit: tail lights at −Z,
 * head lamps at +Z; vehicles.test.ts derives it from the model's vertex colours), −1 = −Z.
 */
export const VEHICLE_FRONT_Z = 1;

/** The model kits the vehicles are drawn from (loaded with the renderer's kits). */
export const VEHICLE_KITS: readonly string[] = ['car-kit'];

/** Model index of `id`, or −1. */
export function vehicleIndex(id: string): number {
  return VEHICLES.findIndex((v) => v.id === id);
}

const KIND_MODELS: Record<VehicleKind, number[]> = { car: [], truck: [], service: [] };
VEHICLES.forEach((v, i) => KIND_MODELS[v.kind].push(i));

/** A model of `kind`, drawn by weight. Consumes exactly one random number. */
export function pickModel(kind: VehicleKind, rng: Rng): number {
  const models = KIND_MODELS[kind];
  let total = 0;
  for (const m of models) total += VEHICLES[m].weight;
  let r = rng.next() * total;
  for (const m of models) {
    r -= VEHICLES[m].weight;
    if (r < 0) return m;
  }
  return models[models.length - 1];
}

// --- Motion -------------------------------------------------------------------------------
/** tiles/s². */
export const ACCEL = 3;
/** Hardest braking, tiles/s². */
export const BRAKE = 6;
/** Braking used to plan ahead for turns and stop lines (comfortable), tiles/s². */
export const PLAN_BRAKE = 3;
/** Standstill bumper-to-bumper gap, tiles. */
export const MIN_GAP = 0.08;
/** Time headway of the following rule, seconds: target gap = MIN_GAP + v × HEADWAY_S. */
export const HEADWAY_S = 0.6;
/** A vehicle never moves closer than this to its leader's rear (hard clamp), tiles. */
export const HARD_GAP = 0.05;
/** Speed cap on steep ramps, tiles/s (gentle ramps have none). */
export const STEEP_RAMP_SPEED = 1.8;

// Roundabout ring lanes, from the painted 3×3 model (city-kit-roads/road-roundabout, measured in its
// vertices): radii in tiles from the centre of the middle tile. Island kerb to 0.35, gutter to
// 0.45, carriageway 0.45–1.05 with the lane divider at 0.74–0.76, gutter to 1.15, kerb to 1.25.
/** Lane centre radius: inner lane (on the island side), outer lane. */
export const RING_LANE_R: readonly [number, number] = [0.6, 0.9];
/** The painted carriageway, island side and outer side. */
export const RING_CARRIAGEWAY_R: readonly [number, number] = [0.45, 1.05];
/**
 * Angle of the ring a corner tile covers (an edge-middle tile covers the rest of its quarter, 38°).
 * Wider than an even 45° so that the inner corner lane (0.6 × 52° ≈ 0.545 tiles) holds the longest
 * vehicle (0.483) clear of the junction tile behind it while it waits for the next one: a vehicle
 * sticking out holds that junction, and four of them lock the ring. Not wider, so that entries and
 * exits on an edge-middle tile keep apart.
 */
export const RING_CORNER_SWEEP = (52 / 180) * Math.PI;

// --- Junctions ----------------------------------------------------------------------------
/** Ticks of green per signal phase (N–S, then E–W). */
export const SIGNAL_GREEN = 100;
/** All-red ticks after each green. */
export const SIGNAL_CLEAR = 20;
/** One full signal cycle. */
export const SIGNAL_CYCLE = 2 * (SIGNAL_GREEN + SIGNAL_CLEAR);
/** A stop-sign approach must stand still this many ticks at the line before it may go. */
export const STOP_TICKS = 10;
/** Priority-approach vehicles closer than this to the junction block a yielding one, tiles. */
export const YIELD_DISTANCE = 1.2;
/** A yielding vehicle that has waited this long claims the junction (priority traffic lets it in). */
export const YIELD_PATIENCE = 300;
/** Two lane curves closer than this anywhere conflict, tiles. */
export const CONFLICT_DISTANCE = 0.16;
/** Consecutive junction tiles reserved together; a further junction tile counts as a plain tile. */
export const MAX_CHAIN = 3;

// --- Bookkeeping --------------------------------------------------------------------------
/** A vehicle advancing less than STUCK_DISTANCE in this many ticks is removed (trip failed). */
export const STUCK_TICKS = 1200;
export const STUCK_DISTANCE = 0.05;
/** Congestion is measured over windows of this many ticks. */
export const CONGESTION_TICKS = 40;
/** Path searches per tick (spawns and re-routes together). */
export const PATH_BUDGET = 8;
/** Flagged re-routes considered per tick (each still needs a path search from PATH_BUDGET). */
export const REROUTE_BUDGET = 200;
/** A vehicle waiting this long in one place looks for another route (once per wait). */
export const REROUTE_WAIT_TICKS = 400;
