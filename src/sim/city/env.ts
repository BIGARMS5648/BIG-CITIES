// The city's view of the rest of the simulation. Growth, level-up, abandonment and
// re-occupation read demand, unlocks, utilities, land value, satisfaction, staffing and goods
// only through CityEnv, so the household, utility and economy tasks plug in by supplying their
// own implementation (`sim.env = …`) without touching the city logic. Implementations must be
// deterministic and must not change simulation state when called.
import type { Building } from '../types';
import { PLACEHOLDER_ENV, type ZoneKind } from '../../content/zones';

export type { ZoneKind };

export interface CityEnv {
  /** Demand of a zone kind, −1..1 (also what `stats().demand` reports). */
  demand(kind: ZoneKind): number;
  /** Whether high density of `kind` may grow (for 'off': whether offices may grow at all). */
  highDensityUnlocked(kind: ZoneKind): boolean;
  /** Whether the building receives power / water. */
  powered(b: Building): boolean;
  watered(b: Building): boolean;
  /** Mean land value (0..1) over the building's lot tiles. */
  landValue(b: Building): number;
  /** Mean satisfaction (0..1) of the building's households (residential only). */
  satisfaction(b: Building): number;
  /** Share (0..1) of the building's jobs that are filled (workplaces only). */
  jobsFilledShare(b: Building): number;
  /** Whether a commercial building has goods to sell. */
  hasGoods(b: Building): boolean;
}

/** The placeholder until households, utilities and the economy exist (values: PLACEHOLDER_ENV). */
export class DefaultCityEnv implements CityEnv {
  demand(kind: ZoneKind): number { return PLACEHOLDER_ENV.demand[kind]; }
  highDensityUnlocked(_kind: ZoneKind): boolean { return PLACEHOLDER_ENV.highDensityUnlocked; }
  powered(_b: Building): boolean { return PLACEHOLDER_ENV.powered; }
  watered(_b: Building): boolean { return PLACEHOLDER_ENV.watered; }
  landValue(_b: Building): number { return PLACEHOLDER_ENV.landValue; }
  satisfaction(_b: Building): number { return PLACEHOLDER_ENV.satisfaction; }
  jobsFilledShare(_b: Building): number { return PLACEHOLDER_ENV.jobsFilledShare; }
  hasGoods(_b: Building): boolean { return PLACEHOLDER_ENV.hasGoods; }
}
