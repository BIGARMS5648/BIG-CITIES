// Road types: prices, speeds and rules the simulation reads.
import type { RoadTypeId } from '../sim/types';

export interface RoadDef {
  /** ₵ per flat ground tile (before ROAD_COST_MULT). */
  cost: number;
  /** ₵ per tile per game week. */
  upkeep: number;
  /** Free-flow speed in tiles per second. */
  speed: number;
  /** Two-way road: lanes per direction is lanes / 2; one-way road: all lanes run one way. */
  lanes: 1 | 2;
  oneWay: boolean;
  /**
   * Signed lateral offset of each lane's centre line from the road's centre line, in tiles,
   * positive = to the RIGHT of the heading (measured from the road models: carriageway
   * half-width 0.4, lane width 0.29). Two-way roads list the lane of one direction; on a
   * one-way road lane 0 is the left lane and lane 1 the right lane.
   */
  laneOffsets: readonly number[];
  /** Whether zones may be painted along it. */
  zonable: boolean;
  /** Milestone index that unlocks it. */
  unlock: number;
}

export const ROADS: Record<RoadTypeId, RoadDef> = {
  dirt: { cost: 10, upkeep: 0.2, speed: 1.6, lanes: 2, oneWay: false, laneOffsets: [0.14], zonable: true, unlock: 0 },
  street: { cost: 30, upkeep: 0.6, speed: 2.6, lanes: 2, oneWay: false, laneOffsets: [0.155], zonable: true, unlock: 0 },
  oneway: { cost: 35, upkeep: 0.6, speed: 2.8, lanes: 2, oneWay: true, laneOffsets: [-0.155, 0.155], zonable: true, unlock: 1 },
  highway: { cost: 90, upkeep: 1.6, speed: 5.0, lanes: 2, oneWay: false, laneOffsets: [0.155], zonable: false, unlock: 3 },
};

/**
 * Speed cap inside a turn, in tiles per second, by turn kind (a U-turn is the dead-end turn round).
 * The path cost and the vehicle simulation read the same numbers.
 */
export const TURN_SPEED = { right: 1.4, left: 1.8, uturn: 0.8 } as const;

/** Seconds lost braking into and accelerating out of a turn, by turn kind (added to the turn's time). */
export const TURN_PENALTY_S = { right: 0.3, left: 0.5, uturn: 1.5 } as const;

/**
 * Cost multipliers per tile. `bridge`: over water; `elevated`: above dry ground (elevated mode);
 * `tunnel`: below ground; ramps by steepness. Flat ground tiles cost ×1.
 */
export const ROAD_COST_MULT = { bridge: 3, elevated: 2.5, tunnel: 5, steepRamp: 1.5, gentleRamp: 1.25 } as const;

/** `place` def of the 3×3 roundabout. */
export const ROUNDABOUT_DEF = 'road.roundabout';
/** Roundabout cost = 8 ring tiles × oneway cost × this. */
export const ROUNDABOUT_COST_MULT = 1.5;
