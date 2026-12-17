// Zoning, growth, level-up and abandonment numbers (design sheet §B). The systems in
// src/sim/city read every threshold and duration from here; the play-test task tunes them.
import { Zone } from '../sim/types';

/** The four demand kinds. Low and high density of a kind share one demand value. */
export type ZoneKind = 'res' | 'com' | 'ind' | 'off';
export const ZONE_KINDS: readonly ZoneKind[] = ['res', 'com', 'ind', 'off'];

/** Demand kind of each zone (`Zone.None` → null). */
export const KIND_OF_ZONE: readonly (ZoneKind | null)[] = [null, 'res', 'res', 'com', 'com', 'ind', 'off'];
/** Zones that need `CityEnv.highDensityUnlocked(kind)` before anything grows on them (offices as a whole). */
export const LOCKED_ZONES: readonly Zone[] = [Zone.ResHigh, Zone.ComHigh, Zone.Office];

export const ZONING = {
  /**
   * Paint reach: a tile takes a zone when a serving road piece lies in the same row or column at a
   * distance of 1..roadReach tiles (straight lines only, no diagonal reach).
   */
  roadReach: 2,
} as const;

export const GROWTH = {
  /** A zone kind grows only while its demand is above this. */
  minDemand: 0.05,
  /** Starts per growth step and kind: ceil(demand × this). */
  startsPerDemand: 3,
  /** Chance of taking the largest lot that fits a frontage tile (else one of the smaller ones). */
  largestLotChance: 0.7,
  /** Construction time range in game hours (inclusive, whole ticks drawn uniformly). */
  buildHoursMin: 6,
  buildHoursMax: 12,
  /**
   * After each start the cursor jumps this far (in tile indices, wrapping) before looking for the next
   * open frontage tile, so growth spreads over the zoned area instead of filling it in reading order.
   * Coprime with the tile count; about 0.618 × MAP_W × MAP_H.
   */
  cursorStride: 35_597,
} as const;

export const CITY_MEMORY = {
  /**
   * Timers of buildings removed by player edits, kept so an undo restores them (oldest dropped
   * first). An entry pushed out by 4,096 newer removals is in practice beyond the undo history
   * (UNDO_LIMIT edits); should an undo still bring that building back, it gets fresh timers.
   */
  removedTimersKept: 4096,
} as const;

export const LEVEL_UP = {
  /** Days at the current level before the next. */
  minAgeDays: 2,
  /** Mean land value over the lot needed for level 2 and level 3 (index = current level - 1). */
  landValue: [0.40, 0.62],
  /** Residential: mean household satisfaction for level 2 and level 3. */
  satisfaction: [0.55, 0.70],
  /** Workplaces: share of jobs filled. */
  jobsFilled: 0.70,
  /** At most this share of all buildings levels up per game day (rounded up). */
  maxSharePerDay: 0.02,
} as const;

export const ABANDON = {
  /** Consecutive days without power or water. */
  noUtilityDays: 3,
  /** Residential: satisfaction below `lowSatisfaction` for this many consecutive days. */
  lowSatisfaction: 0.25,
  lowSatisfactionDays: 3,
  /** Workplaces: share of jobs filled below `lowJobsFilled` for this many consecutive days. */
  lowJobsFilled: 0.30,
  lowJobsDays: 5,
  /** Commerce: days without goods. */
  noGoodsDays: 3,
  /** An abandoned building is removed after this many days (the lot is free again). */
  removeAfterDays: 10,
  /** Daily re-occupation: needs road access, power, water and its kind's demand above `reoccupyDemand`, then this chance. */
  reoccupyDemand: 0.2,
  reoccupyChance: 0.25,
} as const;

/**
 * Values of the placeholder environment (DefaultCityEnv) until households, utilities and the
 * economy exist: fixed demand, high density and offices locked, everything served.
 */
export const PLACEHOLDER_ENV = {
  demand: { res: 0.6, com: 0.35, ind: 0.35, off: 0 } as Readonly<Record<ZoneKind, number>>,
  highDensityUnlocked: false,
  powered: true,
  watered: true,
  landValue: 0.5,
  satisfaction: 0.6,
  jobsFilledShare: 1,
  hasGoods: true,
} as const;
