import { describe, expect, test } from 'vitest';
import { Sim } from './sim';
import { hashWorld } from './hash';
import { SAVE_VERSION, deserializeSim, serializeSim } from './save/serialize';
import { FRAME_STRIDE, TICK_HZ, SPEED_MULS, type Command } from './protocol';
import { TICKS_PER_GAME_MINUTE } from './clock';
import { Ctrl, Dir, Zone } from './types';

const opts = { seed: 1, preset: 'plains' as const, sandbox: true };
const steps = (s: Sim, n: number) => { for (let i = 0; i < n; i++) s.step(); };

// One generated Sim, restored from its save for each test that needs a fresh copy (map generation is slow).
const base = new Sim(opts);
const baseSave = base.save();
const fresh = () => Sim.load(baseSave);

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
  });

  const later: Command[] = [
    { t: 'zone.paint', zone: Zone.ResLow, x0: 0, z0: 0, x1: 3, z1: 3 },
    { t: 'place', def: 'park', x: 1, z: 1, rot: Dir.N },
    { t: 'budget.tax', zone: Zone.ResLow, rate: 9 },
    { t: 'budget.service', service: 'police', pct: 100 },
    { t: 'loan.take', tier: 1 },
    { t: 'loan.repay', id: 1 },
  ];
  // Road commands (Task 11); details are tested in src/sim/roads and src/sim/progress.
  const c0 = 2 * 48 + 20;
  const roads: Command[] = [
    { t: 'road.build', type: 'street', from: 0, to: 10, mode: 'auto' },
    { t: 'road.build', type: 'dirt', from: c0 * 240 + c0, to: c0 * 240 + c0 + 3, mode: 'auto' },
    { t: 'road.setControl', key: 0, ctrl: Ctrl.Signal },
    { t: 'place', def: 'road.roundabout', x: c0, z: c0 + 5, rot: Dir.N },
    { t: 'bulldoze', x0: 0, z0: 0, x1: 1, z1: 1 },
    { t: 'undo' },
    { t: 'redo' },
  ];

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
      population: 0, households: 0, jobs: 0, happiness: 0, demand: { res: 0, com: 0, ind: 0, off: 0 },
      power: { made: 0, used: 0 }, waterSupply: { made: 0, used: 0 }, trafficFlow: 0, vehicles: 0, milestone: 0,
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
