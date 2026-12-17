// The Sim's CityEnv: the city's view of the rest of the simulation. Each member answers from the
// system that owns it; members whose system does not exist yet still answer from PLACEHOLDER_ENV
// (DefaultCityEnv). Later tasks replace them here one by one.
import type { Building } from './types';
import { DefaultCityEnv, type CityEnv, type ZoneKind } from './city/env';
import type { Utilities } from './services/utilities';
import type { Population } from './city/households';

export class SimEnv implements CityEnv {
  private readonly placeholder = new DefaultCityEnv();

  /** `sim.utilities` and `sim.population` are read on every call (they exist once the Sim's constructor has run). */
  constructor(private readonly sim: { readonly utilities: Utilities; readonly population: Population }) {}

  /** The smoothed demand (design sheet §D); residential is the full value with the free-homes term. */
  demand(kind: ZoneKind): number { return this.sim.population.demand[kind]; }
  highDensityUnlocked(kind: ZoneKind): boolean { return this.placeholder.highDensityUnlocked(kind); }
  powered(b: Building): boolean { return this.sim.utilities.powered(b.id); }
  watered(b: Building): boolean { return this.sim.utilities.watered(b.id); }
  landValue(b: Building): number { return this.placeholder.landValue(b); }
  satisfaction(b: Building): number { return this.sim.population.satisfactionOf(b.id); }
  jobsFilledShare(b: Building): number { return this.sim.population.filledShare(b.id); }
  hasGoods(b: Building): boolean { return this.placeholder.hasGoods(b); }
}
