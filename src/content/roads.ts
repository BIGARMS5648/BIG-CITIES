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
  /** Whether zones may be painted along it. */
  zonable: boolean;
  /** Milestone index that unlocks it. */
  unlock: number;
}

export const ROADS: Record<RoadTypeId, RoadDef> = {
  dirt: { cost: 10, upkeep: 0.2, speed: 1.6, lanes: 2, oneWay: false, zonable: true, unlock: 0 },
  street: { cost: 30, upkeep: 0.6, speed: 2.6, lanes: 2, oneWay: false, zonable: true, unlock: 0 },
  oneway: { cost: 35, upkeep: 0.6, speed: 2.8, lanes: 2, oneWay: true, zonable: true, unlock: 1 },
  highway: { cost: 90, upkeep: 1.6, speed: 5.0, lanes: 2, oneWay: false, zonable: false, unlock: 3 },
};

/**
 * Cost multipliers per tile. `bridge`: over water; `elevated`: above dry ground (elevated mode);
 * `tunnel`: below ground; ramps by steepness. Flat ground tiles cost ×1.
 */
export const ROAD_COST_MULT = { bridge: 3, elevated: 2.5, tunnel: 5, steepRamp: 1.5, gentleRamp: 1.25 } as const;

/** `place` def of the 3×3 roundabout. */
export const ROUNDABOUT_DEF = 'road.roundabout';
/** Roundabout cost = 8 ring tiles × oneway cost × this. */
export const ROUNDABOUT_COST_MULT = 1.5;
