import { describe, expect, test } from 'vitest';
import { Sim } from './sim';
import { hashWorld } from './hash';
import { SAVE_VERSION, deserializeSim, serializeSim } from './save/serialize';
import { FRAME_STRIDE, TICK_HZ, SPEED_MULS, type Command } from './protocol';
import { TICKS_PER_GAME_MINUTE } from './clock';
import { Ctrl, Dir, MAP_H, MAP_W, START_PARCEL, Zone, parcelOf, roadKey } from './types';

const opts = { seed: 1, preset: 'plains' as const, sandbox: true };
const steps = (s: Sim, n: number) => { for (let i = 0; i < n; i++) s.step(); };

// One generated Sim, restored from its save for each test that needs a fresh copy (map generation is slow).
const base = new Sim(opts);
const baseSave = base.save();
const fresh = () => Sim.load(baseSave);

/** The first w×h block of the start parcel (row-major scan) that is flat, dry, unbuilt and road-free. */
function findBuildableBlock(sim: Sim, w: number, h: number): { x: number; z: number; level: number } {
  const world = sim.world;
  const free = (i: number, level: number) => parcelOf(i) === START_PARCEL && world.height[i] === level
    && world.water[i] === 0 && world.buildingAt[i] === 0 && world.reserved[i] === 0
    && ![...world.roads.values()].some((p) => p.idx === i);
  for (let z = 0; z + h <= MAP_H; z++) {
    for (let x = 0; x + w <= MAP_W; x++) {
      const i0 = z * MAP_W + x;
      if (parcelOf(i0) !== START_PARCEL) continue;
      const level = world.height[i0];
      let ok = true;
      for (let dz = 0; dz < h && ok; dz++) for (let dx = 0; dx < w && ok; dx++) ok = free((z + dz) * MAP_W + x + dx, level);
      if (ok) return { x, z, level };
    }
  }
  throw new Error(`no flat, empty ${w}×${h} block in the start parcel`);
}

describe('Sim determinism', () => {
  test('same seed and commands give the same hash', () => {
    const run = () => { const s = new Sim({ seed: 1, preset: 'plains', sandbox: true }); for (let i = 0; i < 200; i++) s.step(); return s.hash(); };
    expect(run()).toBe(run());
  });

  test('the hash covers clock, rng, speed and money, not only the world', () => {
    const a = fresh(), b = fresh();
    expect(a.hash()).toBe(b.hash());
    b.step();
    expect(b.hash()).not.toBe(a.hash());
    const c = fresh(); c.rng.next();
    expect(c.hash()).not.toBe(a.hash());
    const d = fresh(); d.money += 1;
    expect(d.hash()).not.toBe(a.hash());
    const e = fresh(); e.apply({ t: 'speed', speed: 3 });
    expect(e.hash()).not.toBe(a.hash());
    // The world part is hashWorld and comes first.
    expect(a.hash().startsWith(hashWorld(a.world))).toBe(true);
  });

  test('different seeds give different worlds', () => {
    expect(new Sim({ ...opts, seed: 2 }).hash()).not.toBe(base.hash());
  });
});

describe('Sim commands', () => {
  test('speed sets the speed index', () => {
    const s = fresh();
    expect(s.speed).toBe(1); // a new game runs at 1x
    expect(s.apply({ t: 'speed', speed: 3 })).toEqual({ ok: true });
    expect(s.speed).toBe(3);
    expect(SPEED_MULS[s.speed]).toBe(4);
    expect(s.apply({ t: 'speed', speed: 0 })).toEqual({ ok: true });
    expect(s.stats().speed).toBe(0);
  });

  test('invalid speeds are rejected without changing state', () => {
    const s = fresh();
    const h = s.hash();
    for (const speed of [4, -1, 1.5, Number.NaN, '2']) {
      expect(s.apply({ t: 'speed', speed } as unknown as Command)).toEqual({ ok: false, reason: 'err.badCommand' });
    }
    expect(s.hash()).toBe(h);
  });

  test('unknown and malformed commands are rejected', () => {
    const s = fresh();
    expect(s.apply({ t: 'nope' } as unknown as Command)).toEqual({ ok: false, reason: 'err.unknownCommand' });
    expect(s.apply(null as unknown as Command)).toEqual({ ok: false, reason: 'err.unknownCommand' });
    expect(s.apply({ t: 'toString' } as unknown as Command)).toEqual({ ok: false, reason: 'err.unknownCommand' });
    // `place` knows the roundabout and the utility facilities (src/sim/services); anything else is unknown.
    expect(s.apply({ t: 'place', def: 'park', x: 1, z: 1, rot: Dir.N })).toEqual({ ok: false, reason: 'err.place.unknown' });
  });

  const later: Command[] = [
    { t: 'budget.tax', zone: Zone.ResLow, rate: 9 },
    { t: 'budget.service', service: 'police', pct: 100 },
    { t: 'loan.take', tier: 1 },
    { t: 'loan.repay', id: 1 },
  ];
  // Road commands (Task 11); details are tested in src/sim/roads and src/sim/progress.
  // The tiles come from a scan of the start parcel for a flat, dry, empty 5×8 block, not from fixed coordinates.
  const block = findBuildableBlock(base, 5, 8);
  const at = (dx: number, dz: number) => (block.z + dz) * MAP_W + block.x + dx;
  const roads: Command[] = [
    { t: 'road.build', type: 'street', from: at(0, 0), to: at(4, 0), mode: 'auto' },
    { t: 'road.build', type: 'dirt', from: at(0, 2), to: at(3, 2), mode: 'auto' },
    { t: 'road.setControl', key: roadKey(at(0, 0), 2 * block.level), ctrl: Ctrl.Signal },
    { t: 'place', def: 'road.roundabout', x: block.x + 2, z: block.z + 6, rot: Dir.N },
    { t: 'bulldoze', x0: block.x, z0: block.z, x1: block.x + 1, z1: block.z },
    { t: 'undo' },
    { t: 'redo' },
  ];

  test('the road command tiles are a buildable block of the start parcel', () => {
    const s = fresh();
    expect(s.apply(roads[0])).toMatchObject({ ok: true });
    expect(s.apply(roads[1])).toMatchObject({ ok: true });
    expect(s.apply(roads[3])).toMatchObject({ ok: true });
  });

  test('commands of later tasks report err.notImplemented', () => {
    const s = fresh();
    for (const c of later) expect(s.apply(c), c.t).toEqual({ ok: false, reason: 'err.notImplemented' });
  });

  test('preview never mutates and agrees with apply', () => {
    const s = fresh();
    const h = s.hash();
    for (const c of [...later, ...roads, { t: 'speed', speed: 2 } as Command, { t: 'speed', speed: 9 } as unknown as Command]) {
      const p = s.preview(c);
      expect(s.hash(), c.t).toBe(h);
      expect(s.takeDelta()).toBeNull();
      expect(s.takeEvents()).toEqual([]);
      const other = fresh();
      expect(other.apply(c), c.t).toEqual(p);
    }
    expect(s.speed).toBe(1);
  });
});

describe('Sim step', () => {
  test('step advances the clock by one tick', () => {
    const s = fresh();
    steps(s, TICKS_PER_GAME_MINUTE * 2);
    const st = s.stats();
    expect(st.tick).toBe(8);
    expect(st.day).toBe(1);
    expect(st.minuteOfDay).toBe(8 * 60 + 2);
  });

  test('subsystems run in a fixed order at their cadence', () => {
    const calls: string[] = [];
    class Spy extends Sim {
      protected override stepVehicles() { calls.push(`v${this.clock.tick}`); }
      protected override stepTrips() { calls.push(`t${this.clock.tick}`); }
      protected override stepCity() { calls.push(`c${this.clock.tick}`); }
      protected override stepEconomy() { calls.push(`e${this.clock.tick}`); }
      protected override stepFields() { calls.push(`f${this.clock.tick}`); }
    }
    const s = new Spy(opts);
    steps(s, 20);
    expect(calls).toEqual([
      ...Array.from({ length: 19 }, (_, i) => [`v${i + 1}`, `t${i + 1}`]).flat(),
      'v20', 't20', 'c20',
    ]);
    calls.length = 0;
    steps(s, 240 - 20);
    expect(calls.slice(-5)).toEqual(['v240', 't240', 'c240', 'e240', 'f240']);
    expect(calls.filter((c) => c.startsWith('e'))).toEqual(['e240']);
    expect(calls.filter((c) => c.startsWith('c'))).toHaveLength(11);
  });

  test('frame uses FRAME_STRIDE floats per vehicle and is empty without vehicles', () => {
    const s = fresh();
    s.step();
    const f = s.frame();
    expect(f).toEqual({ tick: 1, count: 0, data: new Float32Array(0) });
    const sizes: number[] = [];
    const g = s.frame((n) => { sizes.push(n); return new Float32Array(n); });
    expect(sizes).toEqual([0 * FRAME_STRIDE]);
    expect(g.count).toBe(0);
  });

  test('stats report the starting values', () => {
    const s = fresh();
    expect(s.stats()).toEqual({
      tick: 0, day: 1, minuteOfDay: 480, speed: 1, money: 70_000, weeklyIncome: 0, weeklyExpense: 0,
      // An empty city (households.ts): a new household's satisfaction, demand not yet smoothed up.
      population: 0, households: 0, jobs: 0, happiness: 0.62, demand: { res: 0, com: 0, ind: 0, off: 0 },
      power: { made: 0, used: 0 }, waterSupply: { made: 0, used: 0 }, trafficFlow: 1, vehicles: 0, milestone: 0,
    });
  });

  test('takeDelta returns recorded changes once', () => {
    const s = fresh();
    expect(s.takeDelta()).toBeNull();
    s.rec.setLayer('zone', 5, Zone.ResLow);
    expect(s.takeDelta()?.layers?.[0].name).toBe('zone');
    expect(s.takeDelta()).toBeNull();
  });

  test('takeEvents drains emitted events', () => {
    const s = fresh();
    s.emit({ t: 'money', delta: -5 });
    expect(s.takeEvents()).toEqual([{ t: 'money', delta: -5 }]);
    expect(s.takeEvents()).toEqual([]);
  });

  test('a game day lasts 288 real seconds at 1x', () => {
    expect((1440 * TICKS_PER_GAME_MINUTE) / TICK_HZ).toBe(288);
  });
});

describe('Sim queries', () => {
  test('hash and save queries', () => {
    const s = fresh();
    expect(s.query({ q: 'hash' })).toBe(s.hash());
    const save = s.query({ q: 'save', name: 'My town', savedAt: 123 });
    expect(save.meta).toEqual({ name: 'My town', population: 0, day: 1, savedAt: 123, preset: 'plains' });
  });

  test('unknown queries throw', () => {
    expect(() => fresh().query({ q: 'nope' } as never)).toThrow(/unknown query/i);
  });
});

describe('Sim save/load', () => {
  test('round-trip keeps the hash and the future', () => {
    const a = fresh();
    a.apply({ t: 'speed', speed: 2 });
    a.money = 1234.5;
    a.rng.next();
    steps(a, 37);
    const data = a.save({ name: 'x' });
    expect(data.version).toBe(SAVE_VERSION);
    expect(data.meta.preset).toBe('plains');
    const b = Sim.load(structuredClone(data));
    expect(b.hash()).toBe(a.hash());
    expect(b.speed).toBe(2);
    expect(b.sandbox).toBe(true);
    expect(b.money).toBe(1234.5);
    steps(a, 50); steps(b, 50);
    expect(b.hash()).toBe(a.hash());
    expect(b.rng.next()).toBe(a.rng.next());
  });

  test('save state is a copy', () => {
    const a = fresh();
    const data = a.save();
    const h = a.hash();
    (data.state as { world: { height: Uint8Array } }).world.height.fill(7);
    expect(a.hash()).toBe(h);
  });

  test('serializeSim / deserializeSim round-trip', () => {
    const a = fresh();
    steps(a, 3);
    expect(deserializeSim(serializeSim(a)).hash()).toBe(a.hash());
  });

  test('load rejects other versions and corrupt state', () => {
    expect(() => Sim.load({ ...baseSave, version: 99 })).toThrow(/version/);
    const st = baseSave.state as Record<string, unknown>;
    expect(() => deserializeSim(null)).toThrow(/corrupt/i);
    expect(() => deserializeSim({ ...st, tick: -1 })).toThrow(/tick/);
    expect(() => deserializeSim({ ...st, rng: [1, 2, 3] })).toThrow(/rng/);
    expect(() => deserializeSim({ ...st, speed: 7 })).toThrow(/speed/);
    expect(() => deserializeSim({ ...st, money: Number.NaN })).toThrow(/money/);
    expect(() => deserializeSim({ ...st, sandbox: 'yes' })).toThrow(/sandbox/);
    expect(() => deserializeSim({ ...st, world: {} })).toThrow();
  });
});
