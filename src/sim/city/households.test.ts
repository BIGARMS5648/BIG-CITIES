// The population (design sheet §C, §D with the 17A ruling): households, jobs, satisfaction,
// moving in and out, the demand they drive, saves and determinism.
import { describe, expect, test } from 'vitest';
import { TICKS_PER_DAY } from '../clock';
import type { Population } from './households';
import { HState, type PopulationSave } from './populationState';
import { Leg, Mode } from './trips';
import { TownEnv, apply, emptySim, place, recordSpawns, runTo, street, town, zonedTown } from './testTown';
import { Rng } from '../rng';
import type { Command } from '../protocol';
import { Sim } from '../sim';
import { SaveError } from '../save/migrate';
import { Dir, MAP_W, tileIdx } from '../types';
import { SHIFTS } from '../../content/population';
import { BUILDING_BY_ID } from '../../content/buildings';
import { ko } from '../../content/i18n/ko';
import { en } from '../../content/i18n/en';

/** Worker owners (h × 4 + slot) of resident households whose job is `id`. */
function workersOf(p: Population, id: number): number[] {
  const list: number[] = [];
  for (let h = 0; h < p.hwm; h++) {
    if (p.hh.state[h] !== 2) continue;
    for (let s = 0; s < p.hh.workers[h]; s++) if (p.own.job[h * 4 + s] === id) list.push(h * 4 + s);
  }
  return list;
}

describe('jobs and demand (plan Task 17 step 1)', () => {
  test('no jobs: unemployment appears and residential demand falls', () => {
    const jobless = town({ homes: 100, works: [] }).sim;
    const working = town({ homes: 100, works: Array<string>(12).fill('ind.2x2.1') }).sim; // 168 jobs
    const p = jobless.population;
    expect(p.population).toBeGreaterThanOrEqual(150); // past the pioneer floor
    // Demand starts at 0 and moves 10 % of the way to its target every growth step.
    const res: number[] = [];
    for (let i = 0; i < 2 * 240; i++) {
      jobless.step(); working.step();
      if (jobless.clock.tick % 20 === 0) res.push(p.demand.res);
    }
    expect(p.unemployed()).toBe(p.workers);
    expect(p.unemployed()).toBeGreaterThan(0);
    for (let k = 1; k < res.length; k++) expect(res[k]).toBeLessThan(res[k - 1]);
    expect(res.at(-1)!).toBeLessThan(-0.5);
    expect(working.population.demand.res).toBeGreaterThan(res.at(-1)! + 0.3);
    expect(jobless.env.demand('res')).toBe(p.demand.res); // what growth reads
  });

  test('capacity under construction counts: jobs and free homes the demand sees include buildings being built, at their level\'s capacity (17A ruling, amends §D)', () => {
    const t = town({ homes: 4, works: ['ind.2x2.1'] });
    const { sim } = t;
    const p = sim.population;
    const before = { ...p.demandInputs(), jobs: { ...p.demandInputs().jobs } };
    const underway = (def: string, x: number, z: number, rot: Dir) => {
      const b = place(sim, def, x, z, rot);
      sim.rec.setBuilding({ ...b, state: 'building', progress: 0 });
      sim.city.flush();
      return b.id;
    };
    const work = underway('ind.3x2.1', t.x1 - 4, t.zb + 1, Dir.N); // 22 jobs
    const home = underway('res.low.2x2.1', t.x1 - 3, t.za - 2, Dir.S); // 3 households
    let i = p.demandInputs();
    expect(i.jobs.ind).toBe(before.jobs.ind + 22);
    expect(i.freeHomes).toBe(before.freeHomes + 3);
    // Not jobs or homes yet: nobody works or lives there, and the counts shown stay as they were.
    expect(p.jobs).toBe(before.jobs.com + before.jobs.ind + before.jobs.off);
    expect(i.vacancies).toBe(before.vacancies);
    expect(p.freeHomes()).toBe(before.freeHomes);
    // Done: the same capacity, now active (counted once).
    for (const id of [work, home]) sim.rec.setBuilding({ ...sim.world.buildings.get(id)!, state: 'active', progress: 1 });
    sim.city.flush();
    i = p.demandInputs();
    expect(i.jobs.ind).toBe(before.jobs.ind + 22);
    expect(i.freeHomes).toBe(before.freeHomes + 3);
    expect(p.jobs).toBe(before.jobs.com + before.jobs.ind + before.jobs.off + 22);
    expect(p.checkInvariants()).toEqual([]);
  });

  test.each([1, 2, 3])('an empty zoned town grows for 10 days (seed %i): jobs follow the workers, and no workplace is abandoned for want of staff', (seed) => {
    const { sim } = zonedTown(seed);
    const p = sim.population;
    const cap = (what: 'households' | 'jobs') => {
      let n = 0;
      for (const b of sim.world.buildings.values()) if (b.state === 'active') n += BUILDING_BY_ID.get(b.def)?.[what] ?? 0;
      return n;
    };
    const rows = ['day  jobs  workers  unemployed  homes  households'];
    for (let day = 1; day <= 10; day++) {
      for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
      sim.takeEvents();
      const idle = [...sim.world.buildings.values()].filter((b) => b.state === 'abandoned' && (BUILDING_BY_ID.get(b.def)?.jobs ?? 0) > 0);
      expect(idle.map((b) => b.id), `day ${day}`).toEqual([]);
      rows.push([day, p.jobs, p.workers, p.unemployed(), cap('households'), p.households].map((v) => String(v).padStart(5)).join('  '));
    }
    if (process.env.POP_REPORT) process.stdout.write(`zoned town, seed ${seed}\n${rows.join('\n')}\n`);
    expect(p.households).toBeGreaterThan(150);
    expect(p.jobs).toBeGreaterThan(200);
    expect(p.jobs).toBeLessThan(cap('jobs') + 1);
    expect(p.unemployed()).toBeLessThan(0.1 * p.workers);
    expect(p.checkInvariants()).toEqual([]);
  }, 60_000);

  test('a bulldozed workplace: its workers look for work again and find it', () => {
    const t = town({ homes: 30, works: ['ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1', 'ind.2x2.1'] });
    const { sim } = t;
    const p = sim.population;
    runTo(sim, 1, 12 * 60);
    const gone = t.works[0];
    const laidOff = workersOf(p, gone);
    expect(laidOff.length).toBeGreaterThan(0);
    const unemployed = p.unemployed();
    const b = sim.world.buildings.get(gone)!;
    apply(sim, { t: 'bulldoze', x0: b.x, z0: b.z, x1: b.x + 1, z1: b.z + 1 });
    expect(sim.world.buildings.has(gone)).toBe(false);
    expect(workersOf(p, gone)).toEqual([]);
    for (const o of laidOff) expect(p.own.job[o]).toBe(0);
    expect(p.unemployed()).toBe(unemployed + laidOff.length);
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    for (const o of laidOff) expect(t.works.slice(1)).toContain(p.own.job[o]);
    expect(p.checkInvariants()).toEqual([]);
  });
});

describe('moving in (17A ruling Q1)', () => {
  test('no road from the outside: nobody moves in and the player is told once; a road brings the first households', () => {
    const t = town({ homes: 20, works: ['ind.2x2.1', 'ind.2x2.1'], outside: false, residents: false });
    const { sim } = t;
    const p = sim.population;
    const told = () => sim.takeEvents().filter((e) => e.t === 'notify' && e.key === 'notify.noOutsideRoute').length;
    let n = 0;
    for (let i = 0; i < TICKS_PER_DAY; i++) { sim.step(); n += told(); }
    expect(p.households).toBe(0);
    expect(p.hwm).toBe(0);
    expect(n).toBe(1);
    expect(ko['notify.noOutsideRoute']).toBeTruthy();
    expect(en['notify.noOutsideRoute']).toBeTruthy();
    // The entry tile on the map edge, then a street from it to the town.
    sim.world.entry = { idx: tileIdx(t.x0, 0), dir: Dir.S, length: 0 };
    apply(sim, { t: 'road.build', type: 'street', from: tileIdx(t.x0, 0), to: tileIdx(t.x0, t.za), mode: 'auto' });
    for (let i = 0; i < TICKS_PER_DAY / 4; i++) { sim.step(); n += told(); }
    expect(p.households).toBeGreaterThan(0);
    expect(n).toBe(1);
    expect(p.checkInvariants()).toEqual([]);
  });

  test('move-in keeps up: over 10 game days the population rises until homes or jobs run out, with net arrivals in every 2-day window while both are free', () => {
    // 100 homes of 3 households (300), 32 workplaces of 14 jobs (448): about 1.4 workers per household.
    const t = town({ homes: 100, homeDef: 'res.low.1x1.3', works: Array<string>(32).fill('ind.2x2.1'), residents: false });
    const { sim } = t;
    const p = sim.population;
    const samples: { households: number; open: boolean }[] = [];
    const rows: string[] = ['day  population  households  freeHomes  vacancies  moveIn  movedIn  movedOut  failedMoveIns'];
    for (let day = 1; day <= 10; day++) {
      for (let i = 0; i < TICKS_PER_DAY; i++) {
        sim.step();
        if (sim.clock.tick % 20 === 0) samples.push({ households: p.households, open: p.freeHomes() > 0 && p.vacancyCount() > 0 });
      }
      rows.push([day, p.population, p.households, p.freeHomes(), p.vacancyCount(), p.demand.moveIn.toFixed(2), p.moves.in, p.moves.out, p.stats.failedStarts['move-in']]
        .map((v) => String(v).padStart(5)).join('  '));
    }
    if (process.env.POP_REPORT) process.stdout.write(`move-in\n${rows.join('\n')}\n`);
    // Every 2-day window in which free homes and vacancies stayed open has net arrivals.
    const w = (2 * TICKS_PER_DAY) / 20;
    for (let k = 0; k + w < samples.length; k++) {
      let open = true;
      for (let j = k; j <= k + w && open; j++) open = samples[j].open;
      if (open) expect(samples[k + w].households, `window from step ${k}`).toBeGreaterThan(samples[k].households);
    }
    // Homes or jobs ran out; the arrivals did not jam the entry road (a failed move-in is put in its home, but costs satisfaction).
    expect(p.freeHomes() === 0 || p.vacancyCount() === 0).toBe(true);
    expect(p.stats.failedStarts['move-in']).toBeLessThanOrEqual(p.moves.in * 0.02);
    expect(p.checkInvariants()).toEqual([]);
  }, 120_000);
});

/** A town on its second morning (07:45): households still moving in, others commuting or shopping. */
function busyTown() {
  const t = town({
    homes: 60, homeDef: 'res.low.1x1.2', works: Array<string>(8).fill('ind.2x2.1'), shops: Array<string>(6).fill('com.low.1x1.1'),
    gap: 20, residents: false,
  });
  runTo(t.sim, 2, 7 * 60 + 45);
  return t;
}

/** A loaded copy of `sim` with the same (unsaved) environment. */
function reload(sim: Sim): Sim {
  const b = Sim.load(structuredClone(sim.save()));
  b.env = new TownEnv(b);
  return b;
}

/** Owners by leg and mode right now. */
function travelling(p: Population): { car: number; walk: number; wait: number; away: number; moving: number } {
  const r = { car: 0, walk: 0, wait: 0, away: 0, moving: 0 };
  for (let h = 0; h < p.hwm; h++) {
    if (p.hh.state[h] === HState.Moving) r.moving++;
    for (let s = 0; s < 4; s++) {
      const o = h * 4 + s;
      if (p.own.mode[o] === Mode.Car) r.car++;
      else if (p.own.mode[o] === Mode.Walk) r.walk++;
      else if (p.own.mode[o] === Mode.Wait) r.wait++;
      if (p.own.leg[o] === Leg.Away) r.away++;
    }
  }
  return r;
}

describe('saves and determinism', () => {
  test('save → load mid-commute: the loaded game (empty route memo) and the running one (warm memo) stay equal through a game day', () => {
    const a = busyTown().sim;
    const now = travelling(a.population);
    expect(now.car).toBeGreaterThan(5);
    expect(now.moving + now.walk + now.wait + now.away).toBeGreaterThan(0);
    expect(a.population.routes.size).toBeGreaterThan(20);
    const b = reload(a);
    expect(b.population.routes.size).toBe(0);
    expect(b.hash()).toBe(a.hash());
    for (let i = 1; i <= TICKS_PER_DAY; i++) {
      a.step(); b.step();
      if (i % 60 === 0) expect(b.hash(), `tick ${a.clock.tick}`).toBe(a.hash());
    }
    expect(b.population.routes.searches).toBeGreaterThan(0);
    expect(b.population.checkInvariants()).toEqual([]);
  }, 60_000);

  test('save → load → the same road edits on both: still equal (a cut under the morning traffic, a new shortcut)', () => {
    const t = busyTown(), a = t.sim;
    const b = reload(a);
    // The second connecting street between A and B, under the morning traffic.
    const cut = { t: 'bulldoze' as const, x0: t.x0 + 6, z0: t.za + 2, x1: t.x0 + 6, z1: t.zb - 2 };
    // A new connecting street half way between two others (where no shop stands): shorter routes for some.
    const w = a.world;
    let sx = t.x0 + 9;
    while ([...Array(t.zb - t.za - 1).keys()].some((k) => w.buildingAt[tileIdx(sx, t.za + 1 + k)] !== 0)) sx += 6;
    const shortcut = { t: 'road.build' as const, type: 'street' as const, from: tileIdx(sx, t.za), to: tileIdx(sx, t.zb), mode: 'auto' as const };
    for (const c of [cut, shortcut]) { apply(a, c); apply(b, c); }
    expect(b.hash()).toBe(a.hash());
    // A day: the way home in the afternoon and the next morning's commute use the new street.
    for (let i = 1; i <= TICKS_PER_DAY; i++) {
      a.step(); b.step();
      if (i % 60 === 0) expect(b.hash(), `tick ${a.clock.tick}`).toBe(a.hash());
    }
    expect(a.population.checkInvariants()).toEqual([]);
  }, 60_000);

  test('the hash covers every household and worker column and the rest of the population state', () => {
    const a = busyTown().sim, base = a.save(), h0 = a.hash();
    const changes: [string, (p: Population) => void][] = [
      ['rng', (p) => p.rng.next()],
      ['nextTrip', (p) => { p.nextTrip++; }],
      ['lastMoveIn', (p) => { p.lastMoveIn--; }],
      ['noRouteNotified', (p) => { p.noRouteNotified = !p.noRouteNotified; }],
      ['moveCursor', (p) => { p.moveCursor++; }],
      ['moveMisses', (p) => { p.moveMisses++; }],
      ['demand.res', (p) => { p.demand.res += 1e-9; }],
      ['demand.moveIn', (p) => { p.demand.moveIn += 1e-9; }],
    ];
    for (const [name, change] of changes) {
      const c = Sim.load(structuredClone(base));
      expect(c.hash(), name).toBe(h0);
      change(c.population);
      expect(c.hash(), name).not.toBe(h0);
    }
    const p = a.population;
    for (const [cols, n] of [[p.hh, p.hwm], [p.own, p.hwm * 4]] as const) {
      for (const [k, col] of Object.entries(cols)) {
        const c = col as Float64Array, i = n - 1, v = c[i];
        c[i] = v + 1;
        expect(a.hash(), k).not.toBe(h0);
        c[i] = v;
        expect(a.hash(), k).toBe(h0);
      }
    }
  });

  describe('a damaged population is refused on load (SaveError corrupt)', () => {
    const a = busyTown().sim;
    const data = a.save();
    const s0 = data.state as { population: PopulationSave };
    const hh = s0.population.households, own = s0.population.owners;
    const n = hh.state.length;
    const firstH = (ok: (h: number) => boolean) => { for (let h = 0; h < n; h++) if (ok(h)) return h; throw new Error('no such household'); };
    const firstO = (ok: (o: number) => boolean) => { for (let o = 0; o < n * 4; o++) if (ok(o)) return o; throw new Error('no such owner'); };
    const resident = firstH((h) => hh.state[h] === HState.Resident);
    const worker = firstO((o) => own.job[o] !== 0);
    const inCar = firstO((o) => own.mode[o] === Mode.Car);
    const inCar2 = firstO((o) => own.mode[o] === Mode.Car && o !== inCar);
    const away = firstO((o) => own.leg[o] === Leg.Away);
    const homeOf = (h: number) => hh.home[h];
    const full = firstH((h) => hh.state[h] !== HState.Free && [...hh.home].filter((x) => x === homeOf(h)).length === 2);
    const elsewhere = firstH((h) => hh.state[h] === HState.Resident && homeOf(h) !== homeOf(full));
    type P = { population: Record<string, any> };
    const cases: [string, (s: P) => void, RegExp][] = [
      ['not an object', (s) => { s.population = 5 as never; }, /population/],
      ['rng all zero', (s) => { s.population.rng = [0, 0, 0, 0]; }, /population\.rng/],
      ['negative nextTrip', (s) => { s.population.nextTrip = -1; }, /nextTrip/],
      ['lastMoveIn in the future', (s) => { s.population.lastMoveIn = 1e9; }, /lastMoveIn/],
      ['a negative move-in rotation', (s) => { s.population.moveMisses = -1; }, /moveCursor/],
      ['demand out of range', (s) => { s.population.demand.res = 2; }, /demand\.res/],
      ['state column is a plain array', (s) => { s.population.households.state = [...hh.state]; }, /households\.state/],
      ['a column of the wrong length', (s) => { s.population.households.sat = new Float64Array(n + 1); }, /households\.sat/],
      ['an owner column of the wrong type', (s) => { s.population.owners.ev = new Int32Array(n * 4); }, /owners\.ev/],
      ['home that is not a building', (s) => { s.population.households.home[resident] = 999_999; }, /home/],
      ['more households in a home than it holds', (s) => { s.population.households.home[elsewhere] = homeOf(full); }, /home/],
      ['no members', (s) => { s.population.households.members[resident] = 0; }, /members/],
      ['satisfaction NaN', (s) => { s.population.households.sat[resident] = NaN; }, /sat/],
      ['a congestion ratio below 0', (s) => { s.population.households.ratioMean[resident] = -1; }, /ratio/],
      ['a trip that started in the future', (s) => { s.population.owners.go[inCar] = a.clock.tick + 100; }, /go/],
      ['a free-flow time that is not a number', (s) => { s.population.owners.free[inCar] = NaN; }, /go/],
      ['a job at a home', (s) => { s.population.owners.job[worker] = homeOf(resident); }, /job/],
      ['a day without a route in the future', (s) => { s.population.owners.nrDay[worker] = 99; s.population.owners.nrRun[worker] = 1; }, /nrDay/],
      ['a departure time outside the shift', (s) => { s.population.owners.leave[worker] = 0; }, /leave/],
      ['unknown leg', (s) => { s.population.owners.leg[worker] = 7; }, /leg/],
      ['in a car without a trip', (s) => { s.population.owners.trip[inCar] = -1; }, /trip/],
      ['two owners with one trip', (s) => { s.population.owners.trip[inCar2] = own.trip[inCar]; }, /trip/],
      ['a trip no saved vehicle carries', (s) => { s.population.owners.trip[inCar] = s.population.nextTrip - 1; s.population.owners.trip[inCar2] = -1; s.population.owners.mode[inCar2] = Mode.Wait; s.population.owners.ev[inCar2] = a.clock.tick + 5; }, /trip/],
      ['an event in the past', (s) => { s.population.owners.ev[away] = 1; }, /ev/],
      ['at work with no event to come back', (s) => { s.population.owners.ev[away] = -1; }, /ev/],
      ['a free household that still has data', (s) => { s.population.households.state[resident] = HState.Free; }, /free/],
    ];
    test.each(cases)('%s', (_name, mutate, msg) => {
      const s = structuredClone(data);
      mutate(s.state as P);
      try {
        Sim.load(s);
      } catch (e) {
        expect(e).toBeInstanceOf(SaveError);
        expect((e as SaveError).kind).toBe('corrupt');
        expect((e as Error).message).toMatch(msg);
        return;
      }
      throw new Error('expected a SaveError');
    });
    test('the undamaged save loads', () => {
      expect(Sim.load(structuredClone(data)).hash()).toBe(a.hash());
    });
  });
});

describe('moving out', () => {
  test('all workers without a job for 5 days: the household leaves, by car to the outside connection if it has one', () => {
    const { sim, homes } = town({ homes: 10, works: [] });
    const p = sim.population;
    const cars = new Map<number, number>();
    for (let h = 0; h < p.hwm; h++) if (p.hh.car[h]) cars.set(p.hh.home[h], p.hh.carModel[h]);
    const spawns = recordSpawns(sim);
    for (let i = 0; i < 4 * TICKS_PER_DAY; i++) sim.step(); // four daily checks each
    expect(p.moves.out).toBe(0);
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step(); // the fifth
    expect(p.moves.out).toBe(10);
    const leaving = spawns.filter((s) => s.spec.purpose === 'move-out');
    expect(leaving.map((s) => s.spec.origin).sort((a, b) => a - b)).toEqual([...cars.keys()].sort((a, b) => a - b));
    for (const s of leaving) {
      expect(s.spec.model).toBe(cars.get(s.spec.origin));
      expect(s.spec.to).toBe(p.outside());
      expect(s.spec.from).toBe(p.accessOf(s.spec.origin));
    }
    expect(cars.size).toBeGreaterThan(0);
    expect(cars.size).toBeLessThan(homes.length); // and someone without a car just left
    expect(p.checkInvariants()).toEqual([]);
  });

  test('satisfaction below 0.2 on 2 daily checks in a row: the household leaves', () => {
    const { sim } = town({ homes: 4, works: ['ind.2x2.1', 'ind.2x2.1'] });
    const p = sim.population;
    sim.taxRate = () => 100; // target 0: 0.62 → 0.465 → 0.349 → 0.262 → 0.196 → 0.147
    for (let i = 0; i < 4 * TICKS_PER_DAY; i++) sim.step();
    expect(p.moves.out).toBe(0);
    for (let h = 0; h < p.hwm; h++) {
      expect(p.hh.sat[h]).toBeCloseTo(0.62 * 0.75 ** 4, 5);
      expect(p.hh.lowSat[h]).toBe(1);
    }
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    expect(p.moves.out).toBe(4);
    expect(p.checkInvariants()).toEqual([]);
  });

  test('a bulldozed home: its households leave at once without a vehicle and their jobs open up; one on its way there is forgotten', () => {
    const t = town({ homes: 6, homeDef: 'res.low.1x1.2', works: ['ind.2x2.1', 'ind.2x2.1'] });
    const { sim } = t;
    const p = sim.population;
    runTo(sim, 1, 12 * 60);
    const spawns = recordSpawns(sim);
    const home = t.homes[2], b = sim.world.buildings.get(home)!;
    const leaving = [...Array(p.hwm).keys()].filter((h) => p.hh.home[h] === home);
    expect(leaving).toHaveLength(2);
    const jobs = leaving.flatMap((h) => [0, 1].map((s) => p.own.job[h * 4 + s]).filter((j) => j !== 0));
    const before = { households: p.households, vacancies: p.vacancyCount(), evicted: p.moves.evicted };
    apply(sim, { t: 'bulldoze', x0: b.x, z0: b.z, x1: b.x, z1: b.z });
    expect(p.households).toBe(before.households - 2);
    expect(p.moves.evicted).toBe(before.evicted + 2);
    expect(p.vacancyCount()).toBe(before.vacancies + jobs.length);
    for (const h of leaving) expect(p.hh.state[h]).toBe(HState.Free);
    sim.step();
    expect(spawns.filter((s) => s.spec.purpose === 'move-out')).toEqual([]);
    expect(p.checkInvariants()).toEqual([]);
  });

  test('a household on its way in loses its home: it is forgotten, its van drives on and is ignored', () => {
    const { sim } = town({ homes: 6, homeDef: 'res.low.1x1.2', works: ['ind.2x2.1', 'ind.2x2.1'], residents: false });
    const p = sim.population;
    const moving = () => [...Array(p.hwm).keys()].find((h) => p.hh.state[h] === HState.Moving && p.own.mode[h * 4 + 3] === Mode.Car);
    for (let i = 0; i < TICKS_PER_DAY && moving() === undefined; i++) sim.step();
    const mover = moving()!;
    expect(mover).toBeDefined();
    const vans = sim.traffic.count;
    const target = sim.world.buildings.get(p.hh.home[mover])!;
    apply(sim, { t: 'bulldoze', x0: target.x, z0: target.z, x1: target.x, z1: target.z });
    expect(p.hh.state[mover]).toBe(HState.Free);
    expect(sim.traffic.count).toBe(vans); // still driving
    for (let i = 0; i < TICKS_PER_DAY / 4; i++) sim.step();
    expect(p.checkInvariants()).toEqual([]);
    expect(p.households).toBeGreaterThan(0);
  });
});

describe('satisfaction (design sheet §C)', () => {
  test('the target from its terms, clamped; the daily step moves 25 % of the way; an empty home reads 0.62', () => {
    const { sim, homes } = town({ homes: 2, works: ['ind.2x2.1'] });
    const p = sim.population;
    const b = sim.world.buildings.get(p.hh.home[0])!;
    const h = 0, target = () => p.satisfactionTarget(h, b);
    for (let s = 0; s < p.hh.workers[h]; s++) expect(p.own.job[h * 4 + s]).not.toBe(0);
    // Power and water, land value 0.3, no pollution, tax 9, no commute yet, everybody employed.
    expect(target()).toBeCloseTo(0.78, 12);
    // The commute costs by congestion (17A ruling, amends §C): (mean actual ÷ free-flow travel time
    // − 1.3) × 0.5, at most 0.2; game minutes alone cost nothing.
    p.hh.commMean[h] = 300; expect(target()).toBeCloseTo(0.78, 12);
    p.hh.commMean[h] = 0;
    p.hh.ratioMean[h] = 1.29; expect(target()).toBeCloseTo(0.78, 12);
    p.hh.ratioMean[h] = 1.3; expect(target()).toBeCloseTo(0.78, 12);
    p.hh.ratioMean[h] = 1.5; expect(target()).toBeCloseTo(0.68, 12);
    p.hh.ratioMean[h] = 1.7; expect(target()).toBeCloseTo(0.58, 12);
    p.hh.ratioMean[h] = 4; expect(target()).toBeCloseTo(0.58, 12); // at most −0.2
    p.hh.ratioMean[h] = 0;
    p.hh.failed[h] = 3; expect(target()).toBeCloseTo(0.69, 12);
    p.hh.failed[h] = 9; expect(target()).toBeCloseTo(0.63, 12); // at most −0.15
    p.hh.failed[h] = 0;
    sim.homeFields = { air: () => 1, noise: () => 0, landValue: () => 0.3 }; expect(target()).toBeCloseTo(0.53, 12);
    sim.homeFields = { air: () => 0, noise: () => 1, landValue: () => 0.3 }; expect(target()).toBeCloseTo(0.66, 12);
    sim.homeFields = { air: () => 0, noise: () => 0, landValue: () => 0.8 }; expect(target()).toBeCloseTo(0.855, 12);
    sim.homeFields = { air: () => 0, noise: () => 0, landValue: () => 0.3 };
    sim.taxRate = () => 15; expect(target()).toBeCloseTo(0.75, 12);
    sim.taxRate = () => 200; expect(target()).toBe(0);
    sim.taxRate = () => 9;
    sim.env = new (class extends TownEnv { override powered() { return false; } })(sim);
    expect(target()).toBeCloseTo(0.5, 12);
    sim.env = new (class extends TownEnv { override powered() { return false; } override watered() { return false; } })(sim);
    expect(target()).toBeCloseTo(0.22, 12);
    sim.env = new TownEnv(sim);
    // An unemployed worker.
    const o = h * 4, job = p.own.job[o];
    p.own.job[o] = 0; expect(target()).toBeCloseTo(0.63, 12); p.own.job[o] = job;
    // The daily step: from 0.62, 25 % of the way to 0.78 (household 0 is checked at 08:00).
    expect(p.hh.sat[h]).toBeCloseTo(0.62, 6); // stored quantized to 2^-20
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    expect(p.hh.sat[h]).toBeCloseTo(0.62 + 0.25 * (0.78 - 0.62), 5);
    expect(p.happiness()).toBeCloseTo((p.hh.sat[0] + p.hh.sat[1]) / 2, 12);
    // A home with nobody in it.
    const empty = homes.find((id) => ![0, 1].some((k) => p.hh.home[k] === id));
    if (empty !== undefined) expect(p.satisfactionOf(empty)).toBe(0.62);
    expect(p.satisfactionOf(999_999)).toBe(0.62);
  });
});

describe('households (design sheet §C)', () => {
  test('the wealth class 0–2 is the home level − 1 and follows the home when it levels up; −1 for a free household', () => {
    const sim = emptySim();
    street(sim, 10, 10, 40, 10);
    const homes = [1, 2, 3].map((level, i) => place(sim, `res.low.2x2.${level}`, 12 + 4 * i, 11, Dir.N).id);
    const p = sim.population;
    const hs = homes.map((id) => p.addResident(id));
    expect(hs.every((h) => h >= 0)).toBe(true);
    expect(hs.map((h) => p.wealth(h))).toEqual([0, 1, 2]);
    const b = sim.world.buildings.get(homes[0])!;
    sim.rec.setBuilding({ ...b, def: 'res.low.2x2.3', level: 3 });
    sim.city.flush();
    expect(p.wealth(hs[0])).toBe(2);
    expect(p.wealth(p.hwm)).toBe(-1);
    expect(p.checkInvariants()).toEqual([]);
  });
});

/**
 * A one-way street running from (x, za − 12) south into street A: in the town's road network, but
 * nothing can drive into it. Returns the x of the pocket.
 */
function pocket(sim: Sim, x: number, za: number): void {
  street(sim, x, za - 12, x, za, 'oneway');
}

describe('directed routes (connected roads are not enough)', () => {
  test('free homes the entry cannot reach (only against a one-way) do not hold up arrivals to the others; the player is told once nothing is reachable', () => {
    const t = town({ homes: 4, works: ['ind.2x2.1', 'ind.2x2.1'], residents: false });
    const { sim } = t;
    const p = sim.population;
    pocket(sim, t.x1 + 2, t.za);
    street(sim, t.x1, t.za, t.x1 + 2, t.za);
    for (let k = 0; k < 10; k++) place(sim, 'res.low.1x1.1', t.x1 + 3, t.za - 11 + k, Dir.W);
    sim.history.clear();
    expect(p.freeHomes()).toBe(14);
    let early = 0, told = 0;
    for (let i = 0; i < TICKS_PER_DAY; i++) {
      sim.step();
      const n = sim.takeEvents().filter((e) => e.t === 'notify' && e.key === 'notify.noOutsideRoute').length;
      if (p.households + p.hh.state.filter((v, h) => h < p.hwm && v === HState.Moving).length < 4) early += n;
      told += n;
    }
    expect(early).toBe(0); // no notice while a reachable home is free
    expect(p.households).toBe(4);
    expect(told).toBe(1); // once every free home was tried
    expect(p.checkInvariants()).toEqual([]);
  });

  test('a worker whose commute had no route on 2 days in a row gives up the job (not after 1)', () => {
    const t = town({ homes: 1, works: ['ind.2x2.1'] });
    const { sim } = t;
    const p = sim.population;
    const day = SHIFTS.findIndex((x) => x.kind === 'ind' && x.leave[0] === 6 * 60);
    const workers = [0, 1].filter((s) => p.own.job[s] !== 0);
    expect(workers.length).toBeGreaterThan(0);
    const job = p.own.job[workers[0]];
    for (const o of workers) {
      p.own.shift[o] = day;
      p.own.leave[o] = (6 * 60 + 30) * 4;
      p.trips.cancel(o);
      p.trips.scheduleWork(o);
    }
    // The workplace's street front becomes an island: no route there or back, from day 2 on.
    apply(sim, { t: 'bulldoze', x0: t.x0, z0: t.zb, x1: t.x0, z1: t.zb });
    apply(sim, { t: 'bulldoze', x0: t.x0 + 3, z0: t.zb, x1: t.x0 + 3, z1: t.zb });
    expect(sim.world.buildings.get(job)?.state).toBe('active');
    runTo(sim, 3, 5 * 60);
    for (const o of workers) expect(p.own.job[o]).toBe(job); // one day without a route: still employed
    expect(p.stats.failedStarts.work).toBeGreaterThan(0);
    runTo(sim, 3, 9 * 60);
    for (const o of workers) expect(p.own.job[o]).toBe(0);
    expect(p.checkInvariants()).toEqual([]);
  });

  test('the job search takes a workplace the worker can drive to and back from, not a nearer one only reachable against a one-way', () => {
    const t = town({ homes: 1, works: [], residents: false });
    const { sim } = t;
    const p = sim.population;
    pocket(sim, t.x0 + 3, t.za);
    const near = place(sim, 'ind.2x2.1', t.x0 + 4, t.za - 7, Dir.W).id;
    const far = place(sim, 'ind.2x2.1', t.x0 + 1, t.zb + 1, Dir.N).id;
    const home = t.homes[0];
    expect(Math.abs(p.accessOf(near) - p.accessOf(home))).toBeGreaterThan(0);
    const h = p.addResident(home);
    expect(h).toBeGreaterThanOrEqual(0);
    for (let s = 0; s < p.hh.workers[h]; s++) expect(p.own.job[h * 4 + s]).toBe(far);
    expect(p.checkInvariants()).toEqual([]);
  });
});

describe('the route memo in the running game', () => {
  test('a road edit far from every route keeps the memo (one graph rebuild per change it is told about)', () => {
    const { sim } = town({ homes: 40, works: Array<string>(4).fill('ind.2x2.1') });
    runTo(sim, 2, 9 * 60);
    const n = sim.population.routes.size;
    expect(n).toBeGreaterThan(10);
    street(sim, 200, 200, 210, 200);
    sim.step();
    expect(sim.population.routes.size).toBe(n);
  });
});

describe('property: random edits under a living town', () => {
  test.each([1, 2, 3])('seed %i: derived data equals a rebuild after every edit; trips cut by edits are planned again; a save keeps the future', (seed) => {
    const t = town({
      homes: 60, homeDef: 'res.low.1x1.2', works: Array<string>(8).fill('ind.2x2.1'), shops: Array<string>(6).fill('com.low.1x1.1'),
      gap: 20, residents: false, seed,
    });
    const { sim } = t;
    const p = sim.population;
    const r = new Rng(seed * 7919);
    const pick = (lo: number, hi: number) => lo + r.int(hi - lo + 1);
    const rows: string[] = ['day  edits  replanned  removedByEdit  orphans  spawned  failed  households'];
    let edits = 0, last = { replanned: 0, removed: 0, orphans: 0, spawned: 0, failed: 0 };
    const edit = (): void => {
      const k = r.next();
      let c: Command;
      const st = sim.traffic.st, live = [...Array(st.hwm).keys()].filter((i) => st.alive[i]);
      if (k < 0.2 && live.length) {
        // The road under a vehicle (its trip is cut).
        const idx = st.key[live[r.int(live.length)]] & 0xffff, x = idx % MAP_W, z = (idx - x) / MAP_W;
        if (z < t.za) return; // not the outside connection
        c = { t: 'bulldoze', x0: x, z0: z, x1: x, z1: z };
      } else if (k < 0.35) {
        const x = pick(t.x0, t.x1), z = pick(t.za - 2, t.zb + 2), s = r.int(3);
        c = { t: 'bulldoze', x0: x, z0: z, x1: x + s, z1: z + s };
      } else if (k < 0.6) {
        const x = pick(t.x0, t.x1), z = pick(t.za + 2, t.zb - 2), len = pick(2, 12);
        const horizontal = r.next() < 0.5;
        c = { t: 'road.build', type: r.next() < 0.8 ? 'street' : 'oneway', from: tileIdx(x, z), to: horizontal ? tileIdx(x + len, z) : tileIdx(x, z + len), mode: 'auto' };
      } else if (k < 0.85) {
        // A new home north of A or a shop south of B, written into the world (as growth would).
        const north = r.next() < 0.5, x = pick(t.x0 + 1, t.x1 - 1), z = north ? t.za - 1 : t.zb + 1;
        const i = tileIdx(x, z);
        if (sim.world.buildingAt[i] !== 0) return;
        try { place(sim, north ? 'res.low.1x1.2' : 'com.low.1x1.1', x, z, north ? Dir.S : Dir.N); } catch { return; }
        edits++;
        return;
      } else {
        c = { t: 'undo' };
      }
      if (sim.apply(c).ok) edits++;
    };
    for (let day = 1; day <= 4; day++) {
      let next = sim.clock.tick + pick(100, 700);
      for (let i = 0; i < TICKS_PER_DAY; i++) {
        sim.step();
        if (sim.clock.tick === next) {
          edit();
          const bad = p.checkInvariants();
          expect(bad, `day ${day} tick ${sim.clock.tick}`).toEqual([]);
          next += pick(100, 700);
        }
      }
      const s = p.stats;
      rows.push([day, edits, s.replanned - last.replanned, sim.traffic.removedByEdit - last.removed, s.orphanRemovals - last.orphans, s.spawned - last.spawned, s.failed - last.failed, p.households]
        .map((v) => String(v).padStart(5)).join('  '));
      last = { replanned: s.replanned, removed: sim.traffic.removedByEdit, orphans: s.orphanRemovals, spawned: s.spawned, failed: s.failed };
    }
    if (process.env.POP_REPORT) process.stdout.write(`random edits, seed ${seed}\n${rows.join('\n')}\n`);
    expect(edits).toBeGreaterThan(20);
    expect(p.households).toBeGreaterThan(30);
    // Every vehicle a road edit removed was planned again, except those nobody waits for (the
    // vehicles of households that left: a move-out car, a van whose home went).
    expect(sim.traffic.removedByEdit).toBeGreaterThan(0);
    expect(p.stats.replanned).toBe(sim.traffic.removedByEdit - p.stats.orphanRemovals);
    // A save now keeps the future (empty route memo after the load).
    const b = reload(sim);
    for (let i = 1; i <= TICKS_PER_DAY / 2; i++) {
      sim.step(); b.step();
      if (i % 120 === 0) expect(b.hash(), `tick ${sim.clock.tick}`).toBe(sim.hash());
    }
  }, 120_000);
});
