// Demand per zone kind, −1..1 (design sheet §D), replacing the fixed placeholder. Updated every
// CITY_INTERVAL ticks from the population's counts; each update moves DEMAND.smoothing of the way to
// the target so the bars do not jitter. The smoothed values are saved and hashed.
//
// 17A ruling (amends §C/§D): `moveIn` is the residential formula without the free-homes term, with the
// same smoothing and pioneer floor. It gates and paces moving in; the bars, CityEnv.demand and growth
// use `res`. (With the free-homes term in the gate, homes built during the pioneer phase kept
// residential demand below 0 for good and nobody moved in any more.)
// 17A ruling (fix round 1, amends §D): J_k and H_free include the capacity of buildings under
// construction (their def's jobs and homes), so demand sees what is already being built; without it
// all job land was built on day 1 and then abandoned for want of staff.
import { Zone } from '../types';
import { DEMAND } from '../../content/population';

export interface DemandInputs {
  /** Workers living in the city (resident households). */
  workers: number;
  /** Of them without a job. */
  unemployed: number;
  /** Vacant jobs in active workplaces. */
  vacancies: number;
  /** Job capacity of active workplaces by kind, plus that of workplaces under construction (17A ruling). */
  jobs: { com: number; ind: number; off: number };
  /** Free household slots in active homes (moving-in households hold theirs), plus the slots of homes under construction (17A ruling). */
  freeHomes: number;
  /** Resident households and their members. */
  households: number;
  population: number;
  /** Mean household satisfaction 0..1. */
  happiness: number;
  /** Whether offices may grow (CityEnv.highDensityUnlocked('off')). */
  officesUnlocked: boolean;
  /** Tax rate of a zone (Task 19; 9 until then). */
  taxRate: (zone: Zone) => number;
  /** Task 17B hook: more than half of the commercial buildings lack goods (false until then). */
  goodsShort: boolean;
}

export interface DemandValues { res: number; com: number; ind: number; off: number; moveIn: number }

const clamp1 = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);
const overTax = (rate: number) => DEMAND.perTaxPoint * Math.max(0, rate - DEMAND.taxFree);

/** The demand targets for `i` (no smoothing). */
export function demandTargets(i: DemandInputs): DemandValues {
  const D = DEMAND;
  const tax = i.taxRate;
  const totalJobs = i.jobs.com + i.jobs.ind + i.jobs.off;
  const attraction = (D.vacancy * (i.vacancies - i.unemployed)) / Math.max(D.vacancyMin, D.vacancyJobShare * totalJobs)
    + D.happiness * (i.happiness - D.happinessMid)
    - overTax((tax(Zone.ResLow) + tax(Zone.ResHigh)) / 2);
  const free = (D.freeHomes * i.freeHomes) / Math.max(D.freeMin, D.freeHouseholdShare * i.households);
  let res = clamp1(attraction - free), moveIn = clamp1(attraction);
  if (i.population < D.pioneerPopulation) { res = Math.max(res, D.pioneerFloor); moveIn = Math.max(moveIn, D.pioneerFloor); }
  const mix = i.officesUnlocked ? D.mixAfter : D.mixBefore;
  const base = Math.max(i.workers, D.minWorkers);
  const jobDemand = (share: number, jobs: number, rate: number) =>
    clamp1((share * base - jobs) / Math.max(D.divisorMin, D.divisorShare * share * base) - overTax(rate));
  const com = jobDemand(mix.com, i.jobs.com, (tax(Zone.ComLow) + tax(Zone.ComHigh)) / 2) - (i.goodsShort ? D.goodsPenalty : 0);
  return {
    res, moveIn,
    com: clamp1(com),
    ind: jobDemand(mix.ind, i.jobs.ind, tax(Zone.Industry)),
    off: jobDemand(mix.off, i.jobs.off, tax(Zone.Office)),
  };
}

/** The smoothed demand (saved). */
export class Demand implements DemandValues {
  res = 0;
  com = 0;
  ind = 0;
  off = 0;
  moveIn = 0;

  static from(v: DemandValues): Demand {
    const d = new Demand();
    d.res = v.res; d.com = v.com; d.ind = v.ind; d.off = v.off; d.moveIn = v.moveIn;
    return d;
  }

  /** Moves every value DEMAND.smoothing of the way to its target. */
  update(i: DemandInputs): void {
    const t = demandTargets(i), k = DEMAND.smoothing;
    this.res += k * (t.res - this.res);
    this.com += k * (t.com - this.com);
    this.ind += k * (t.ind - this.ind);
    this.off += k * (t.off - this.off);
    this.moveIn += k * (t.moveIn - this.moveIn);
  }

  save(): DemandValues {
    return { res: this.res, com: this.com, ind: this.ind, off: this.off, moveIn: this.moveIn };
  }

  hashValues(): number[] {
    return [this.res, this.com, this.ind, this.off, this.moveIn];
  }
}
