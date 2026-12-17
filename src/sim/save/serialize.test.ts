import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { PRESET_IDS } from '../mapgen/presets';
import { World } from '../world';
import { hashWorld } from '../hash';
import { Ctrl, Dir, roadKey, type Building, type RoadPiece } from '../types';
import { SAVE_VERSION, deserializeSim, serializeSim, withDefaults, type SaveData } from './serialize';
import { MIGRATIONS, SaveError, migrate, migrateWith, normalizeMeta, type Migration } from './migrate';
import { validateSimState } from './validate';

const steps = (s: Sim, n: number) => { for (let i = 0; i < n; i++) s.step(); };
const road = (idx: number, q = 2): RoadPiece => ({ idx, q, type: 'street', conn: 0b1010, ramp: 0, rampDir: Dir.N, exits: 0b1010, ctrl: Ctrl.None });
const house = (id: number): Building =>
  ({ id, def: 'ind.2x2.2', x: 100, z: 100, w: 2, d: 2, rot: Dir.E, level: 2, state: 'active', progress: 1, access: roadKey(5, 2) });

/** A sim with roads and a building put in directly (no command writes them yet). */
function populated(seed = 3, preset: (typeof PRESET_IDS)[number] = 'valley'): Sim {
  const s = new Sim({ seed, preset, sandbox: true });
  s.world.roads.set(roadKey(900, 2), road(900));
  s.world.roads.set(roadKey(5, 2), road(5));
  s.world.buildings.set(7, house(7));
  s.world.buildingAt[100 * 240 + 100] = 7;
  s.city.rebuild(); // timers for the building put in directly
  s.population.rebuild(); // and its jobs
  s.city.state.nextId = 8;
  s.money = 12_345.5;
  return s;
}
const stateOf = (s: Sim) => serializeSim(s) as Record<string, any>;
const failsWith = (fn: () => unknown, kind: string, msg?: RegExp) => {
  try { fn(); } catch (e) {
    expect(e).toBeInstanceOf(SaveError);
    expect((e as SaveError).kind).toBe(kind);
    if (msg) expect((e as Error).message).toMatch(msg);
    return;
  }
  throw new Error('expected a SaveError');
};

describe('save round trip', () => {
  test('save → load round-trips to the same hash and keeps running identically', () => {
    const a = new Sim({ seed: 3, preset: 'valley', sandbox: true }); steps(a, 300);
    const b = Sim.load(structuredClone(a.save()));
    expect(b.hash()).toBe(a.hash());
    steps(a, 100); steps(b, 100);
    expect(b.hash()).toBe(a.hash());
  });

  test.each(PRESET_IDS)('preset %s round-trips and keeps running identically', (preset) => {
    const a = populated(5, preset); steps(a, 20);
    const b = Sim.load(structuredClone(a.save({ name: 'x', savedAt: 1 })));
    expect(b.hash()).toBe(a.hash());
    expect(b.world.roads.size).toBe(a.world.roads.size); // the two put in + the entry highway
    expect(b.world.roads.get(roadKey(900, 2))).toEqual(road(900));
    expect(b.world.buildings.get(7)).toEqual(house(7));
    steps(a, 100); steps(b, 100);
    expect(b.hash()).toBe(a.hash());
  });

  test('a loaded sim is independent of the save', () => {
    const a = populated(); const data = a.save();
    const b = Sim.load(data);
    b.world.height[0] = 7; b.world.roads.clear();
    expect(Sim.load(data).hash()).toBe(a.hash());
  });

  test('every typed-array field of World is in the snapshot (a new layer cannot be dropped silently)', () => {
    const w = World.empty();
    const typed = Object.keys(w).filter((k) => ArrayBuffer.isView((w as unknown as Record<string, unknown>)[k]));
    expect(typed.length).toBeGreaterThanOrEqual(9);
    const snap = w.snapshot() as unknown as Record<string, unknown>;
    for (const k of typed) expect(snap[k], `snapshot lacks ${k}`).toBeInstanceOf(Object.getPrototypeOf((w as any)[k]).constructor);
    // The state in a save is that snapshot, so a layer added to World + snapshot() is saved and checked by hashWorld.
    const s = populated();
    s.world.zone[77] = 3;
    expect(hashWorld(Sim.load(s.save()).world)).toBe(hashWorld(s.world));
  });
});

describe('deserializeSim rejects damaged state with SaveError corrupt', () => {
  const base = populated();
  const clone = () => structuredClone(stateOf(base));
  const cases: [string, (s: Record<string, any>) => unknown, RegExp][] = [
    ['truncated layer', (s) => { s.world.height = s.world.height.slice(0, 100); }, /height/],
    ['wrong layer constructor', (s) => { s.world.water = new Int32Array(240 * 240); }, /water/],
    ['layer value out of range', (s) => { s.world.zone[5] = 99; }, /zone/],
    ['owned length', (s) => { s.world.owned = new Uint8Array(24); }, /owned/],
    ['missing clock (tick)', (s) => { delete s.tick; }, /tick/],
    ['negative tick', (s) => { s.tick = -1; }, /tick/],
    ['money NaN', (s) => { s.money = NaN; }, /money/],
    ['money Infinity', (s) => { s.money = Infinity; }, /money/],
    ['bad rng', (s) => { s.rng = [1, 2, 3]; }, /rng/],
    ['all-zero rng', (s) => { s.rng = [0, 0, 0, 0]; }, /rng/],
    ['bad speed', (s) => { s.speed = 7; }, /speed/],
    ['bad sandbox', (s) => { s.sandbox = 'yes'; }, /sandbox/],
    ['world missing', (s) => { delete s.world; }, /world/],
    ['unknown preset', (s) => { s.world.preset = 'moon'; }, /preset/],
    ['roads entry with a bad key (idx out of range)', (s) => { s.world.roads[0].idx = 999_999; }, /idx/],
    ['roads entry with a bad key (NaN q)', (s) => { s.world.roads[0].q = NaN; }, /\.q/],
    ['unknown road type', (s) => { s.world.roads[0].type = 'teleporter'; }, /type/],
    ['road type "__proto__"', (s) => { s.world.roads[0].type = '__proto__'; }, /type/],
    ['road conn out of range', (s) => { s.world.roads[0].conn = 16; }, /conn/],
    ['road without exits', (s) => { delete s.world.roads[0].exits; }, /exits/],
    ['road exits outside conn', (s) => { s.world.roads[0].exits = 0b0001; }, /exits/],
    ['reserved value out of range', (s) => { s.world.reserved[9] = 2; }, /reserved/],
    ['reserved truncated', (s) => { s.world.reserved = new Uint8Array(10); }, /reserved/],
    ['road entry not an object', (s) => { s.world.roads[0] = 5; }, /road/],
    ['duplicate road', (s) => { s.world.roads.push({ ...s.world.roads[0] }); }, /duplicate/],
    ['building bad level', (s) => { s.world.buildings[0].level = 9; }, /level/],
    ['building NaN progress', (s) => { s.world.buildings[0].progress = NaN; }, /progress/],
    ['duplicate building id', (s) => { s.world.buildings.push({ ...s.world.buildings[0] }); }, /duplicate/],
    ['buildingAt refers to a missing building', (s) => { s.world.buildingAt[3] = 42; }, /missing building/],
    ['unknown building def', (s) => { s.world.buildings[0].def = 'house'; }, /def/],
    ['city missing timers of a building', (s) => { s.city.lives = []; }, /lives/],
    ['city timers of a missing building', (s) => { s.city.lives[0].id = 8; }, /lives/],
    ['city timer NaN', (s) => { s.city.lives[0].end = NaN; }, /end/],
    ['city nextId not above every building id', (s) => { s.city.nextId = 7; }, /nextId/],
    ['city cursor out of range', (s) => { s.city.cursors[1] = -1; }, /cursors/],
    ['city rng all zero', (s) => { s.city.rng = [0, 0, 0, 0]; }, /rng/],
    ['roads not an array', (s) => { s.world.roads = {}; }, /roads/],
    ['entry dir out of range', (s) => { s.world.entry.dir = 9; }, /dir/],
    ['state is null', () => null, /not an object/],
    ['state is an array', () => [], /not an object/],
    ['state is a number', () => 5, /not an object/],
  ];
  test.each(cases)('%s', (_name, mutate, msg) => {
    const s = clone();
    const replaced = mutate(s);
    const input = replaced !== undefined ? replaced : s;
    failsWith(() => deserializeSim(input), 'corrupt', msg);
  });

  test('a damaged state never reaches World.fromSnapshot (no half-built sim)', () => {
    const s = clone(); s.world.roads[0].idx = -1;
    expect(() => validateSimState(s)).toThrow(SaveError);
  });

  test('a getter that throws is still a SaveError', () => {
    const s = clone(); Object.defineProperty(s, 'money', { get() { throw new TypeError('boom'); } });
    failsWith(() => deserializeSim(s), 'corrupt');
  });
});

describe('optional sections', () => {
  test('a missing optional field loads with its new-game default', () => {
    const s = stateOf(populated()); s.speed = 3; delete s.speed;
    expect(deserializeSim(s).speed).toBe(1);
  });
  test('a world without the reserved layer (development save) loads with it zero-filled', () => {
    const src = populated();
    const s = stateOf(src); delete s.world.reserved;
    const back = deserializeSim(s);
    expect(back.world.reserved.every((v) => v === 0)).toBe(true);
    expect(back.hash()).toBe(src.hash());
  });
  test('a save without the city section (development save, no buildings) loads with an empty city', () => {
    const src = new Sim({ seed: 3, preset: 'valley', sandbox: true });
    const s = stateOf(src); delete s.city;
    const back = deserializeSim(s);
    expect(back.city.state.lives.size).toBe(0);
    expect(back.city.state.nextId).toBe(1);
  });
  test('a save with buildings but without the city section is corrupt', () => {
    const s = stateOf(populated()); delete s.city;
    failsWith(() => deserializeSim(s), 'corrupt', /nextId/);
  });
  test('a present but malformed optional field is corrupt, not defaulted', () => {
    const s = stateOf(populated()); s.speed = 'fast';
    failsWith(() => deserializeSim(s), 'corrupt', /speed/);
  });
  test('withDefaults fills only undefined fields', () => {
    expect(withDefaults({ a: 1, b: undefined }, { a: () => 9, b: () => 8, c: () => 7 })).toEqual({ a: 1, b: 8, c: 7 });
    expect(withDefaults(null)).toBeNull();
  });
});

describe('migrate', () => {
  const ok = (extra: object = {}) => ({ version: SAVE_VERSION, meta: { name: 'a', population: 1, day: 2, savedAt: 3, preset: 'bay' }, state: {}, ...extra });

  test('rejects garbage and future versions with typed errors', () => {
    expect(() => migrate({ nope: 1 })).toThrow(expect.objectContaining({ kind: 'corrupt' }));
    expect(() => migrate({ version: 999, meta: {}, state: {} })).toThrow(expect.objectContaining({ kind: 'too-new' }));
  });

  test.each([
    ['null', null], ['string', 'x'], ['array', []], ['number', 7],
    ['version 0', ok({ version: 0 })], ['negative version', ok({ version: -1 })], ['fractional version', ok({ version: 1.5 })],
    ['string version', ok({ version: '1' })], ['NaN version', ok({ version: NaN })],
    ['missing state', ok({ state: undefined })], ['null state', ok({ state: null })], ['array state', ok({ state: [] })],
  ])('corrupt: %s', (_n, input) => failsWith(() => migrate(input), 'corrupt'));

  test('version 0 / unknown versions mention the version (host error surface)', () => {
    failsWith(() => migrate(ok({ version: 0 })), 'corrupt', /version/);
    failsWith(() => migrate(ok({ version: 42 })), 'too-new', /version/);
  });

  test('missing or bad meta fields get safe defaults; known fields survive', () => {
    expect(migrate(ok()).meta).toEqual({ name: 'a', population: 1, day: 2, savedAt: 3, preset: 'bay' });
    const m = migrate({ version: 1, state: {}, meta: { name: 5, population: NaN, day: -4, preset: 'moon', thumb: 'javascript:alert(1)', extra: 1 } }).meta;
    expect(m).toEqual({ name: '', population: 0, day: 0, savedAt: 0, preset: 'plains' });
    expect(migrate({ version: 1, state: {} }).meta.name).toBe('');
  });

  test('names are trimmed and capped at 40 code points; thumbnails must be data:image', () => {
    expect(normalizeMeta({ name: `  ${'가'.repeat(50)}  ` }).name).toBe('가'.repeat(40));
    expect(normalizeMeta({ thumb: 'data:image/jpeg;base64,AAAA' }).thumb).toBe('data:image/jpeg;base64,AAAA');
  });

  test('the result shares no unknown keys with the input', () => {
    const out = migrate({ ...ok(), junk: 1, ['__proto__']: { polluted: true } } as object);
    expect(Object.keys(out).sort()).toEqual(['meta', 'state', 'version']);
    expect(({} as any).polluted).toBeUndefined();
  });

  test('the migration chain runs step by step from the saved version to the target', () => {
    const log: number[] = [];
    const step = (from: number): Migration => (d) => {
      log.push(from);
      return { ...d, version: from + 1, state: { ...(d.state as object), [`from${from}`]: true } };
    };
    const table: Record<number, Migration> = { 1: step(1), 2: step(2), 3: step(3) };
    expect(migrateWith({ version: 1, meta: {}, state: {} }, table, 3)).toMatchObject({ version: 3, state: { from1: true, from2: true } });
    expect(log).toEqual([1, 2]);
    log.length = 0;
    expect(migrateWith({ version: 3, meta: {}, state: {} }, table, 3).state).toEqual({});
    expect(log).toEqual([]);
  });

  test('a missing step, a throwing step and a step returning junk are corrupt', () => {
    failsWith(() => migrateWith({ version: 1, meta: {}, state: {} }, {}, 2), 'corrupt', /no migration/);
    failsWith(() => migrateWith({ version: 1, meta: {}, state: {} }, { 1: () => { throw new TypeError('x'); } }, 2), 'corrupt');
    failsWith(() => migrateWith({ version: 1, meta: {}, state: {} }, { 1: (d) => ({ ...d, version: 1 }) }, 2), 'corrupt');
    failsWith(() => migrateWith({ version: 1, meta: {}, state: {} }, { constructor: (d: SaveData) => d } as never, 2), 'corrupt', /no migration/);
  });

  test('the real table is empty today and Sim.load goes through migrate', () => {
    expect(Object.keys(MIGRATIONS)).toEqual([]);
    const a = populated();
    const data: SaveData = a.save();
    expect(Sim.load({ ...data, meta: undefined as never }).hash()).toBe(a.hash());
    failsWith(() => Sim.load({ ...data, version: 99 }), 'too-new', /version/);
    failsWith(() => Sim.load(null as never), 'corrupt');
    failsWith(() => Sim.load({ ...data, state: { nope: 1 } }), 'corrupt', /corrupt/i);
  });
});
