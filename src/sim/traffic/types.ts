// Public types of the vehicle simulation (shared by Traffic, the trip system and the renderer).
import type { TripPurpose, VehicleKind } from '../../content/vehicles';

export type { TripPurpose, VehicleKind };

export interface TripSpec {
  /** roadKey of the first and last tile. */
  from: number;
  to: number;
  kind: VehicleKind;
  /** VEHICLES index. */
  model: number;
  purpose: TripPurpose;
  /** Building ids (0 = none, e.g. the outside connection). */
  origin: number;
  dest: number;
  /** Optional precomputed route (roadKeys from `from` to `to`); used when still legal, else searched again. */
  path?: ArrayLike<number>;
  /**
   * The trip system's handle (a trip id, ≥ 0), carried unchanged to the arrival, failure or removal
   * and saved with the vehicle. Absent for trips nobody waits for.
   */
  ref?: number;
}

export interface VehicleInfo {
  id: number;
  kind: VehicleKind;
  model: number;
  purpose: TripPurpose;
  origin: number;
  dest: number;
  x: number;
  y: number;
  z: number;
  /** Heading in radians as in the frame (0 = north, clockwise). */
  heading: number;
  /** tiles/s. */
  speed: number;
  /** Standing still (waiting at a junction or in a queue). */
  waiting: boolean;
  /** Remaining roadKeys, current tile first. */
  path: number[];
  /**
   * The line it will drive as x, y, z triples (structural y) from its position to the middle of the last tile,
   * on the lane curves it is drawn on (the lanes ahead as the simulation knows or expects them).
   */
  route: number[];
}

/** spawn() results other than a vehicle id. */
export const SPAWN_BUSY = -1;
export const SPAWN_NO_ROUTE = -2;
export const SPAWN_ARRIVED = -3;

export const KIND_INDEX: Record<VehicleKind, number> = { car: 0, truck: 1, service: 2 };
export const KINDS: readonly VehicleKind[] = ['car', 'truck', 'service'];
