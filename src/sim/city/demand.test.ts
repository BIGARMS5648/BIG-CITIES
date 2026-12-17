// Demand (design sheet §D; moving in by the 17A ruling): the targets from the formula, worked out by
// hand, and the smoothing.
import { describe, expect, test } from 'vitest';
import { Demand, demandTargets, type DemandInputs } from './demand';

const base: DemandInputs = {
  workers: 0, unemployed: 0, vacancies: 0, jobs: { com: 0, ind: 0, off: 0 }, freeHomes: 0, households: 0, population: 0,
  happiness: 0.62, officesUnlocked: false, taxRate: () => 9, goodsShort: false,
};

describe('demand targets', () => {
  test('an empty city: residential at the pioneer floor, commerce and industry full, offices locked at 0', () => {
    const t = demandTargets(base);
    expect(t.res).toBeCloseTo(0.6, 12);
    expect(t.moveIn).toBeCloseTo(0.6, 12);
    expect(t.com).toBe(1); // (0.45 × 40 − 0) / max(10, 3.6) = 1.8 → 1
    expect(t.ind).toBe(1); // 22 / 10
    expect(t.off).toBe(0);
  });

  test('a working town: every term as in §D', () => {
    const i: DemandInputs = {
      ...base, workers: 200, unemployed: 10, vacancies: 30, jobs: { com: 80, ind: 100, off: 0 },
      freeHomes: 15, households: 150, population: 330, happiness: 0.7,
    };
    const t = demandTargets(i);
    const jobsTerm = (0.8 * (30 - 10)) / Math.max(20, 0.15 * 180), happy = 0.6 * (0.7 - 0.5), free = (0.5 * 15) / Math.max(10, 15);
    expect(t.res).toBeCloseTo(jobsTerm + happy - free, 12); // 0.2126
    expect(t.moveIn).toBeCloseTo(jobsTerm + happy, 12); // without the free-homes term (17A ruling)
    expect(t.com).toBeCloseTo((0.45 * 200 - 80) / Math.max(10, 0.2 * 0.45 * 200), 12);
    expect(t.ind).toBeCloseTo((0.55 * 200 - 100) / Math.max(10, 0.2 * 0.55 * 200), 12);
    expect(t.off).toBe(0);
  });

  test('taxes above 12 lower each kind (mean of its low and high rates); the goods hook lowers commerce', () => {
    const i: DemandInputs = { ...base, workers: 400, households: 300, population: 700, jobs: { com: 180, ind: 220, off: 0 }, happiness: 0.5 };
    const plain = demandTargets(i);
    // Res rates 15 and 17 → mean 16, 4 points over; com 13 / 14 → 1.5; industry 20 → 8.
    const rates: Record<number, number> = { 1: 15, 2: 17, 3: 13, 4: 14, 5: 20, 6: 9 };
    const taxed = demandTargets({ ...i, taxRate: (z) => rates[z] });
    expect(taxed.res).toBeCloseTo(plain.res - 0.05 * 4, 12);
    expect(taxed.moveIn).toBeCloseTo(plain.moveIn - 0.05 * 4, 12);
    expect(taxed.com).toBeCloseTo(plain.com - 0.05 * 1.5, 12);
    expect(taxed.ind).toBeCloseTo(plain.ind - 0.05 * 8, 12);
    expect(demandTargets({ ...i, goodsShort: true }).com).toBeCloseTo(plain.com - 0.3, 12);
  });

  test('offices unlocked: the job mix 0.35 / 0.40 / 0.25', () => {
    const t = demandTargets({ ...base, workers: 1000, households: 700, population: 1600, jobs: { com: 300, ind: 350, off: 100 }, officesUnlocked: true, happiness: 0.5 });
    expect(t.com).toBeCloseTo((350 - 300) / Math.max(10, 70), 12);
    expect(t.ind).toBeCloseTo((400 - 350) / Math.max(10, 80), 12);
    expect(t.off).toBe(1); // (250 − 100) / 50 = 3 → 1
  });

  test('clamped to −1..1; the pioneer floor holds only below 150 people', () => {
    const noJobs: DemandInputs = { ...base, workers: 300, unemployed: 300, households: 200, population: 149, happiness: 0.5 };
    expect(demandTargets(noJobs).res).toBeCloseTo(0.6, 12);
    expect(demandTargets({ ...noJobs, population: 150 }).res).toBe(-1);
    expect(demandTargets({ ...noJobs, population: 150 }).moveIn).toBe(-1);
    expect(demandTargets({ ...base, freeHomes: 500, households: 100, population: 120 }).res).toBeCloseTo(0.6, 12);
  });
});

describe('Demand', () => {
  test('each update moves 10 % of the way to the target; starts at 0', () => {
    const d = new Demand();
    expect([d.res, d.com, d.ind, d.off, d.moveIn]).toEqual([0, 0, 0, 0, 0]);
    d.update(base);
    expect(d.res).toBeCloseTo(0.06, 12);
    expect(d.com).toBeCloseTo(0.1, 12);
    d.update(base);
    expect(d.res).toBeCloseTo(0.06 + 0.1 * (0.6 - 0.06), 12);
    expect(d.moveIn).toBeCloseTo(d.res, 12);
  });

  test('save and restore give the same values; the hash values cover them', () => {
    const d = new Demand();
    d.update(base);
    const e = Demand.from(d.save());
    expect(e.save()).toEqual(d.save());
    expect(e.hashValues()).toEqual(d.hashValues());
    e.moveIn += 1e-9;
    expect(e.hashValues()).not.toEqual(d.hashValues());
  });
});
