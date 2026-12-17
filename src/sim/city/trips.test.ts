// Trips of the households (design sheet §C): the commute and its day cycle, shopping, mode choice,
// retries and failures, trips cut by road edits.
import { describe, expect, test } from 'vitest';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import { vehicleIndex } from '../../content/vehicles';
import { MODE, SATISFACTION, SHIFTS, SHOPPING } from '../../content/population';
import type { Population } from './households';
import { Leg, Mode, SLOT_SHOP, keyDistance, timeOfDay } from './trips';
import { SPAWN_BUSY } from '../traffic/types';
import { LEVEL_UP } from '../../content/zones';
import type { Sim } from '../sim';
import { TownEnv, apply, recordSpawns, runTo, town } from './testTown';

/**
 * The plan's town: 100 homes of one household; 120 jobs: industry 84 on a street 30 tiles away,
 * 9 shops of 4 jobs among the homes (a dormitory town with its works outside).
 */
const PLAN_TOWN = {
  homes: 100, gap: 30, works: Array<string>(6).fill('ind.2x2.1'), shops: Array<string>(9).fill('com.low.1x1.1'),
} as const;

/** Employed workers of resident households: owner index, car owner, beyond walking distance. */
function employed(p: Population): { o: number; car: boolean; far: boolean }[] {
  const list: { o: number; car: boolean; far: boolean }[] = [];
  for (let h = 0; h < p.hwm; h++) {
    if (p.hh.state[h] !== 2) continue;
    for (let s = 0; s < p.hh.workers[h]; s++) {
      const job = p.own.job[h * 4 + s];
      if (job === 0) continue;
      const far = keyDistance(p.accessOf(p.hh.home[h]), p.accessOf(job)) > MODE.walkMaxTiles;
      list.push({ o: h * 4 + s, car: p.hh.car[h] === 1, far });
    }
  }
  return list;
}

describe('the commute (plan Task 17 step 1)', () => {
  test('100 households, 120 jobs: commute trips over a game day = employed workers beyond walking distance (own car or taxi)', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    expect(p.households).toBe(100);
    expect(p.jobs).toBe(120);
    runTo(sim, 2, 0);
    const before = employed(p);
    expect(before.length).toBe(120); // more workers than jobs
    const far = before.filter((e) => e.far);
    expect(far.length).toBeGreaterThan(84); // the works, and shops beyond walking distance
    const spawns = recordSpawns(sim);
    const failedBefore = p.stats.failedStarts.work;
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    expect(employed(p)).toEqual(before);
    // One trip to work per worker beyond walking distance: a vehicle, or a start that failed (still
    // busy after the retries: a trip that cannot start is a failed trip, design sheet §C).
    const work = spawns.filter((s) => s.spec.purpose === 'work');
    const failed = p.stats.failedStarts.work - failedBefore;
    expect(work.length + failed).toBe(far.length);
    expect(failed).toBeLessThan(far.length * 0.1);
    // Own car for car owners, a taxi for the others (one household per home here).
    const taxi = vehicleIndex(MODE.taxiModel);
    const carAt = new Map(before.map((e) => [p.hh.home[e.o >> 2], e.car]));
    for (const s of work) expect(s.spec.model === taxi, `trip from home ${s.spec.origin}`).toBe(!carAt.get(s.spec.origin));
    expect(work.some((s) => s.spec.model === taxi)).toBe(true);
    expect(work.some((s) => s.spec.model !== taxi)).toBe(true);
  });

  test('vehicles on the road at 07:30 are at least twice those at 13:00', () => {
    const { sim } = town(PLAN_TOWN);
    runTo(sim, 2, 7 * 60 + 30);
    const morning = sim.traffic.count;
    runTo(sim, 2, 13 * 60);
    const noon = sim.traffic.count;
    expect(morning).toBeGreaterThanOrEqual(10);
    expect(morning).toBeGreaterThanOrEqual(2 * noon);
  });
});

/** Owners of resident households whose leg became Away since the last call, with the tick. */
function watchArrivals(p: Population): () => number[] {
  let prev = new Uint8Array(0);
  return () => {
    const n = p.hwm * 4, arrived: number[] = [];
    if (prev.length < n) { const q = new Uint8Array(n); q.set(prev); prev = q; }
    for (let o = 0; o < n; o++) {
      const leg = p.own.leg[o];
      if (leg === Leg.Away && prev[o] !== Leg.Away) arrived.push(o);
      prev[o] = leg;
    }
    return arrived;
  };
}

describe('modes, shifts and shopping', () => {
  test('nobody drives 6 tiles or less: those trips are walked; every trip by car is longer', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    runTo(sim, 2, 0);
    const spawns = recordSpawns(sim);
    const walked = p.stats.walked;
    for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    expect(p.stats.walked - walked).toBeGreaterThan(10);
    const own = spawns.filter((s) => s.spec.purpose !== 'move-in' && s.spec.purpose !== 'move-out');
    expect(own.length).toBeGreaterThan(50);
    for (const s of own) expect(keyDistance(s.spec.from, s.spec.to), `${s.spec.purpose} ${s.spec.from} → ${s.spec.to}`).toBeGreaterThan(MODE.walkMaxTiles);
  });

  test('a worker leaves within its shift window and heads back `work hours` after leaving home (at once if it arrives later)', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    runTo(sim, 2, 0);
    const arrivals = watchArrivals(p);
    arrivals();
    let checked = 0, late = 0;
    for (let i = 0; i < TICKS_PER_DAY; i++) {
      sim.step();
      for (const o of arrivals()) {
        if (o % 4 >= SLOT_SHOP || p.own.job[o] !== p.own.dest[o]) continue;
        const shift = SHIFTS[p.own.shift[o]], left = p.own.left[o], now = sim.clock.tick;
        const leftAt = timeOfDay(left) / 4;
        expect(leftAt, `owner ${o} left at minute ${leftAt}`).toBeGreaterThanOrEqual(shift.leave[0]);
        expect(leftAt).toBeLessThanOrEqual(shift.leave[1]);
        const back = left + shift.hours * TICKS_PER_HOUR;
        expect(p.own.ev[o], `owner ${o}`).toBe(Math.max(now + 1, back));
        if (back <= now) late++;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(80);
    expect(late).toBe(0); // nobody's commute takes 8 hours here
  });

  test('every shift leaves over at least 3 game hours from its old start, and personal departure times spread over the whole span (17A fix round 1)', () => {
    expect(SHIFTS.map((s) => s.leave[0])).toEqual([7 * 60 + 30, 8 * 60 + 30, 6 * 60, 14 * 60]);
    expect(SHIFTS.map((s) => s.hours)).toEqual([9, 9, 8, 8]);
    for (const s of SHIFTS) expect(s.leave[1] - s.leave[0]).toBeGreaterThanOrEqual(180);
    // The personal times of the plan town's workers: a bell over the span, both ends reached.
    const { sim } = town({ ...PLAN_TOWN, homes: 100, seed: 3 });
    const p = sim.population;
    const byShift = SHIFTS.map(() => [] as number[]);
    for (let o = 0; o < p.hwm * 4; o++) if (o % 4 < SLOT_SHOP && p.own.job[o] !== 0) byShift[p.own.shift[o]].push(p.own.leave[o] / 4);
    for (const [k, list] of byShift.entries()) {
      if (list.length < 20) continue;
      const [a, z] = SHIFTS[k].leave, third = (z - a) / 3;
      const middle = list.filter((m) => m >= a + third && m <= z - third).length;
      expect(Math.min(...list), `shift ${k}`).toBeLessThan(a + third);
      expect(Math.max(...list), `shift ${k}`).toBeGreaterThan(z - third);
      expect(middle / list.length, `shift ${k}`).toBeGreaterThan(0.5); // a bell: most in the middle third
    }
    expect(byShift.filter((l) => l.length >= 20).length).toBeGreaterThanOrEqual(2);
  });

  test('shopping: about 0.6 trips per household per day between 10:00 and 21:00, 1 to 2 hours at the shop', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    runTo(sim, 2, 0);
    const planned: number[] = [];
    const plan = p.trips.planShopping.bind(p.trips);
    p.trips.planShopping = (h, at) => { planned.push(at); plan(h, at); };
    const arrivals = watchArrivals(p);
    arrivals();
    let stays = 0;
    for (let i = 0; i < 3 * TICKS_PER_DAY; i++) {
      sim.step();
      for (const o of arrivals()) {
        if (o % 4 !== SLOT_SHOP) continue;
        const stay = p.own.ev[o] - sim.clock.tick;
        expect(stay).toBeGreaterThanOrEqual(SHOPPING.stayHours[0] * TICKS_PER_HOUR);
        expect(stay).toBeLessThanOrEqual(SHOPPING.stayHours[1] * TICKS_PER_HOUR);
        stays++;
      }
    }
    // 100 households × 3 days × 0.6 = 180 (binomial sd ≈ 8.5).
    expect(planned.length).toBeGreaterThan(150);
    expect(planned.length).toBeLessThan(210);
    for (const at of planned) {
      const minute = timeOfDay(at) / 4;
      expect(minute).toBeGreaterThanOrEqual(SHOPPING.window[0]);
      expect(minute).toBeLessThanOrEqual(SHOPPING.window[1]);
    }
    expect(stays).toBeGreaterThan(100);
  });

  test('shopping due while the shopper is still out waits until it is back home', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    runTo(sim, 2, 11 * 60);
    // A shopper at a shop now.
    let h = -1;
    for (let i = 0; i < 4 * 60 && h < 0; i++) {
      sim.step();
      for (let k = 0; k < p.hwm; k++) if (p.own.leg[k * 4 + SLOT_SHOP] === Leg.Away) { h = k; break; }
    }
    expect(h).toBeGreaterThanOrEqual(0);
    const o = h * 4 + SLOT_SHOP, at = sim.clock.tick + 10;
    p.trips.planShopping(h, at);
    expect(p.hh.shopPend[h]).toBe(1);
    expect(p.hh.shopAt[h]).toBe(at);
    // (A daily check while it is out may put a new plan in its place.)
    let pending = at;
    while (p.own.leg[o] !== Leg.Home) { pending = p.hh.shopAt[h]; sim.step(); }
    expect(p.hh.shopPend[h]).toBe(0);
    expect(p.own.ev[o]).toBe(Math.max(sim.clock.tick + 1, pending));
    expect(p.checkInvariants()).toEqual([]);
  });
});

describe('starts that fail and trips cut by edits', () => {
  test('SPAWN_BUSY: tried again every 20 ticks for 30 game minutes, then failed: at work anyway, absent, and it costs satisfaction', () => {
    const { sim } = town({ homes: 1, works: ['ind.2x2.1'] });
    const p = sim.population;
    // The household's workers on the day shift, leaving at 06:30 (± the daily jitter).
    const day = SHIFTS.findIndex((x) => x.kind === 'ind' && x.leave[0] === 6 * 60);
    const workers = [0, 1].filter((s) => p.own.job[s] !== 0);
    expect(workers.length).toBeGreaterThan(0);
    for (const o of workers) {
      p.own.shift[o] = day;
      p.own.leave[o] = (6 * 60 + 30) * 4;
      p.trips.cancel(o);
      p.trips.scheduleWork(o);
    }
    expect(p.checkInvariants()).toEqual([]);
    const tries: number[] = [];
    sim.traffic.spawn = (spec) => { if (spec.purpose === 'work') tries.push(sim.clock.tick); return SPAWN_BUSY; };
    runTo(sim, 2, 5 * 60);
    sim.takeEvents();
    const departs = workers.map((o) => p.own.ev[o]);
    runTo(sim, 2, 7 * 60 + 50); // after the last retry, before the household's daily check at 08:00
    const failed = sim.takeEvents().filter((e) => e.t === 'trip.failed');
    // Each worker: its departure and every 20 ticks after, the last one 30 game minutes after the first.
    const expected = departs.flatMap((d) => [0, 20, 40, 60, 80, 100, 120].map((k) => d + k)).sort((a, b) => a - b);
    expect(tries).toEqual(expected);
    for (const o of workers) {
      expect(p.own.leg[o]).toBe(Leg.Away); // put at work
      expect(p.own.absent[o]).toBe(sim.clock.day);
    }
    expect(p.stats.failedStarts.work).toBe(workers.length);
    expect(failed).toHaveLength(workers.length);
    expect(p.hh.failed[0]).toBe(workers.length);
    const b = sim.world.buildings.get(p.hh.home[0])!;
    const withFailures = p.satisfactionTarget(0, b);
    p.hh.failed[0] = 0;
    expect(withFailures).toBeCloseTo(p.satisfactionTarget(0, b) - SATISFACTION.perFailedTrip * workers.length, 12);
    p.hh.failed[0] = workers.length;
    expect(p.checkInvariants()).toEqual([]);
  });

  test('a road edit that cuts commutes: the trips start again from home, nobody is left stuck', () => {
    const t = town(PLAN_TOWN), { sim } = t;
    const p = sim.population;
    runTo(sim, 2, 7 * 60 + 30); // the middle of the industry day shift's departures
    // The connecting street with the most commuters on it now.
    const st = sim.traffic.st;
    let best = -1, most = 0;
    for (let x = t.x0; x < t.x1; x += 6) {
      let n = 0;
      for (let i = 0; i < st.hwm; i++) {
        if (!st.alive[i] || st.trips[i]?.purpose !== 'work') continue;
        const idx = st.key[i] & 0xffff, vx = idx % 240, vz = (idx - vx) / 240;
        if (vx === x && vz > t.za + 1 && vz < t.zb - 1) n++;
      }
      if (n > most) { most = n; best = x; }
    }
    expect(most).toBeGreaterThan(0);
    const owners = new Map(p.trips.owner);
    const removed = sim.traffic.removedByEdit, replanned = p.stats.replanned;
    apply(sim, { t: 'bulldoze', x0: best, z0: t.za + 2, x1: best, z1: t.zb - 2 });
    const cut = sim.traffic.removedByEdit - removed;
    expect(cut).toBeGreaterThanOrEqual(most);
    // Which owners lost their vehicle: their serial is no longer live.
    sim.step();
    expect(p.stats.replanned - replanned).toBe(cut);
    const hit = [...owners].filter(([serial]) => !p.trips.owner.has(serial) && p.own.trip[owners.get(serial)!] !== serial).map(([, o]) => o);
    expect(hit.length).toBeGreaterThanOrEqual(cut);
    runTo(sim, 2, 12 * 60);
    for (const o of hit) expect([Leg.Away, Leg.Back, Leg.Home], `owner ${o}`).toContain(p.own.leg[o]);
    expect(p.checkInvariants()).toEqual([]);
    // Before the next morning every worker is home, or still driving home from a late shift (the
    // invariants check that each one in a car has a live vehicle).
    runTo(sim, 3, 5 * 60 + 30);
    for (let h = 0; h < p.hwm; h++) for (let s = 0; s < 2; s++) {
      const o = h * 4 + s;
      if (p.own.leg[o] !== Leg.Home) expect([p.own.leg[o], p.own.mode[o]], `owner ${o}`).toEqual([Leg.Back, Mode.Car]);
    }
    expect(p.checkInvariants()).toEqual([]);
  });
});

/** Yesterday's mean congestion ratio of every resident household with a car commute, sorted. */
function ratios(p: Population): number[] {
  const list: number[] = [];
  for (let h = 0; h < p.hwm; h++) if (p.hh.state[h] === 2 && p.hh.ratioMean[h] > 0) list.push(p.hh.ratioMean[h]);
  return list.sort((a, b) => a - b);
}

const median = (a: readonly number[]) => a[Math.floor(a.length / 2)];

describe('the commute penalty measures congestion (17A fix round 1, amends §C)', () => {
  test('free flow: every car commute takes about its free-flow time, so nobody pays for the commute', () => {
    const { sim } = town({ homes: 4, works: ['ind.2x2.1'] });
    const p = sim.population;
    const each: number[] = [];
    const add = p.addRatio.bind(p);
    p.addRatio = (h, r) => { each.push(r); add(h, r); };
    runTo(sim, 3, 9 * 60); // past every household's daily check on day 3
    expect(each.length).toBeGreaterThanOrEqual(16); // 4 households × 2 legs × 2 days
    for (const r of each) expect(r).toBeGreaterThan(0.8);
    for (const r of each) expect(r).toBeLessThan(SATISFACTION.congestionFree);
    const list = ratios(p);
    expect(list.length).toBe(4);
    for (let h = 0; h < p.hwm; h++) {
      const b = sim.world.buildings.get(p.hh.home[h])!;
      const before = p.satisfactionTarget(h, b);
      p.hh.ratioMean[h] = 0;
      expect(p.satisfactionTarget(h, b)).toBe(before); // no commute term
    }
  });

  test('a jammed corridor raises it: one street between homes and works against a grid of them', () => {
    const run = (every: number): { sim: Sim; list: number[] } => {
      const { sim } = town({ homes: 50, homeDef: 'res.high.1x1.1', gap: 30, works: Array<string>(18).fill('ind.2x2.1'), connectEvery: every });
      runTo(sim, 3, 8 * 60);
      return { sim, list: ratios(sim.population) };
    };
    const grid = run(6), corridor = run(110);
    const over = (a: number[]) => a.filter((r) => r > SATISFACTION.congestionFree).length / a.length;
    if (process.env.POP_REPORT) {
      const q = (a: number[]) => [0.1, 0.5, 0.9].map((f) => a[Math.floor(f * a.length)].toFixed(2)).join(' / ');
      console.log(`congestion ratio p10 / p50 / p90: grid ${q(grid.list)} (${(100 * over(grid.list)).toFixed(0)} % over ${SATISFACTION.congestionFree}), corridor ${q(corridor.list)} (${(100 * over(corridor.list)).toFixed(0)} %)`);
    }
    expect(grid.list.length).toBeGreaterThan(100);
    expect(corridor.list.length).toBeGreaterThan(100);
    expect(median(corridor.list)).toBeGreaterThan(median(grid.list) + 0.1);
    expect(over(corridor.list)).toBeGreaterThan(0.25);
    expect(over(corridor.list)).toBeGreaterThan(2 * over(grid.list));
    // The penalty itself: (ratio − 1.3) × 0.5, at most 0.2.
    const p = corridor.sim.population;
    let checked = 0;
    for (let h = 0; h < p.hwm; h++) {
      const r = p.hh.ratioMean[h];
      if (p.hh.state[h] !== 2 || r <= SATISFACTION.congestionFree) continue;
      const b = corridor.sim.world.buildings.get(p.hh.home[h])!;
      const jammed = p.satisfactionTarget(h, b);
      p.hh.ratioMean[h] = 1;
      const free = p.satisfactionTarget(h, b);
      p.hh.ratioMean[h] = r;
      if (free >= 1 || jammed <= 0) continue; // clamped
      expect(free - jammed, `household ${h} at ratio ${r}`).toBeCloseTo(Math.min(SATISFACTION.commuteMax, (r - SATISFACTION.congestionFree) * SATISFACTION.congestionPer), 12);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  test('the plan town at land value 0.62 with power and water: households with work reach the level-3 bar and homes reach level 3', () => {
    const { sim } = town(PLAN_TOWN);
    const p = sim.population;
    sim.env = new (class extends TownEnv { override landValue() { return LEVEL_UP.landValue[1]; } })(sim);
    sim.homeFields = { air: () => 0, noise: () => 0, landValue: () => LEVEL_UP.landValue[1] };
    const bar = LEVEL_UP.satisfaction[1];
    for (let day = 2; day <= 9; day++) {
      runTo(sim, day, 8 * 60);
      const all: number[] = [], working: number[] = [];
      for (let h = 0; h < p.hwm; h++) {
        if (p.hh.state[h] !== 2) continue;
        const t = p.satisfactionTarget(h, sim.world.buildings.get(p.hh.home[h])!);
        all.push(t);
        let jobless = false;
        for (let s = 0; s < p.hh.workers[h]; s++) if (p.own.job[h * 4 + s] === 0) jobless = true;
        if (!jobless && p.hh.failed[h] === 0) working.push(t);
      }
      all.sort((a, b) => a - b);
      if (process.env.POP_REPORT) {
        const levels = [0, 0, 0, 0];
        for (const b of sim.world.buildings.values()) if (b.def.startsWith('res.')) levels[b.level]++;
        console.log(`day ${day}: targets min ${all[0].toFixed(3)} p10 ${all[Math.floor(all.length / 10)].toFixed(3)} p50 ${median(all).toFixed(3)}; employed, no failed trip: ${working.length}, min ${Math.min(...working).toFixed(3)}; homes at level 1/2/3: ${levels.slice(1).join('/')}`);
      }
      expect(working.length).toBeGreaterThan(60);
      for (const t of working) expect(t).toBeGreaterThanOrEqual(bar);
    }
    const homes = [...sim.world.buildings.values()].filter((b) => b.def.startsWith('res.'));
    expect(homes.some((b) => b.level === 3)).toBe(true);
    expect(p.checkInvariants()).toEqual([]);
  });
});
