// Utility facilities and utility demand (design sheet §E). The simulation (src/sim/services) reads
// every price, output and demand number from here; the economy task charges `upkeepWeekly` and the
// fields task reads `pollution`. Looks (which models make up a facility) are NOT here.
import type { ZoneKind } from './zones';

export type UtilityKind = 'power' | 'water';
export const UTILITY_KINDS: readonly UtilityKind[] = ['power', 'water'];

export interface FacilityDef {
  /** The `place` def, the build-menu id and the thumbnail id. Stable: saves refer to it. */
  id: string;
  kind: UtilityKind;
  /** Footprint in the facility's own frame (w = frontage, the side `rot` faces), like BuildingDef. */
  w: number;
  d: number;
  /** ₵ to build. */
  cost: number;
  /** ₵ per game week (charged by the economy task). */
  upkeepWeekly: number;
  /** Units of `kind` produced. */
  output: number;
  /** Output × (1 + levelBonus × terrain level): 0.1 for wind, else 0. */
  levelBonus: number;
  /** Some tile 4-adjacent to the footprint must be water (any kind). */
  needsWater: boolean;
  /** Milestone index that unlocks it (same convention as ROADS[type].unlock). */
  unlock: number;
  /** Air-pollution source (read by the fields task). */
  pollution?: { air: number; radius: number };
}

export const FACILITIES: readonly FacilityDef[] = [
  { id: 'power.wind', kind: 'power', w: 1, d: 1, cost: 1_500, upkeepWeekly: 30, output: 40, levelBonus: 0.1, needsWater: false, unlock: 0 },
  { id: 'power.solar', kind: 'power', w: 2, d: 2, cost: 3_200, upkeepWeekly: 40, output: 70, levelBonus: 0, needsWater: false, unlock: 2 },
  {
    id: 'power.coal', kind: 'power', w: 3, d: 3, cost: 12_000, upkeepWeekly: 450, output: 600, levelBonus: 0, needsWater: false, unlock: 3,
    pollution: { air: 1.0, radius: 14 },
  },
  { id: 'water.pump', kind: 'water', w: 1, d: 1, cost: 2_500, upkeepWeekly: 60, output: 400, levelBonus: 0, needsWater: true, unlock: 0 },
  { id: 'water.tower', kind: 'water', w: 1, d: 1, cost: 1_800, upkeepWeekly: 45, output: 120, levelBonus: 0, needsWater: false, unlock: 0 },
];

export const FACILITY_BY_ID: ReadonlyMap<string, FacilityDef> = new Map(FACILITIES.map((f) => [f.id, f]));

/**
 * Utility demand of an active zone building, from its capacity: `household` per household slot,
 * `job[kind]` per job slot of a workplace of that zone kind. Buildings under construction or
 * abandoned use none.
 */
export const UTILITY_DEMAND: Readonly<Record<UtilityKind, { household: number; job: Readonly<Record<Exclude<ZoneKind, 'res'>, number>> }>> = {
  power: { household: 1, job: { com: 0.5, off: 0.5, ind: 1 } },
  water: { household: 1, job: { com: 0.3, off: 0.3, ind: 0.3 } },
};
