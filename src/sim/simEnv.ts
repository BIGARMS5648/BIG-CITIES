// The Sim's CityEnv: the city's view of the rest of the simulation. Each member answers from the
// system that owns it; members whose system does not exist yet still answer from PLACEHOLDER_ENV
// (DefaultCityEnv). Later tasks replace them here one by one.
import type { Building } from './types';
import { DefaultCityEnv, type CityEnv, type ZoneKind } from './city/env';
import type { Utilities } from './services/utilities';

export class SimEnv implements CityEnv {
  private readonly placeholder = new DefaultCityEnv();

  /** `sim.utilities` is read on every call (it exists once the Sim's constructor has run). */
  constructor(private readonly sim: { readonly utilities: Utilities }) {}

  demand(kind: ZoneKind): number { return this.placeholder.demand(kind); }
  highDensityUnlocked(kind: ZoneKind): boolean { return this.placeholder.highDensityUnlocked(kind); }
  powered(b: Building): boolean { return this.sim.utilities.powered(b.id); }
  watered(b: Building): boolean { return this.sim.utilities.watered(b.id); }
  landValue(b: Building): number { return this.placeholder.landValue(b); }
  satisfaction(b: Building): number { return this.placeholder.satisfaction(b); }
  jobsFilledShare(b: Building): number { return this.placeholder.jobsFilledShare(b); }
  hasGoods(b: Building): boolean { return this.placeholder.hasGoods(b); }
}
