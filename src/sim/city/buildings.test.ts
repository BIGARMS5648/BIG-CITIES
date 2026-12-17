import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import { Dir, Zone, roadKey, type Building } from '../types';
import type { SimEvent } from '../protocol';
import { testWorld, type TestMap } from '../roads/testWorld';
import { DefaultCityEnv, type ZoneKind } from './env';
import { accessValid, lotTiles } from './lots';
import { CityState } from './buildings';
import { CITY_MEMORY } from '../../content/zones';

/** A CityEnv whose answers the test sets. */
class TestEnv extends DefaultCityEnv {
  d: Record<ZoneKind, number> = { res: 0.6, com: 0.35, ind: 0.35, off: 0 };
  unlocked = false; power = true; water = true; land = 0.5; sat = 0.6; jobs = 1; goods = true;
  override demand(k: ZoneKind) { return this.d[k]; }
  override highDensityUnlocked() { return this.unlocked; }
  override powered() { return this.power; }
  override watered() { return this.water; }
  override landValue() { return this.land; }
  override satisfaction() { return this.sat; }
  override jobsFilledShare() { return this.jobs; }
  override hasGoods() { return this.goods; }
}

const blank = (w: number, h: number) => Array.from({ length: h }, () => '.'.repeat(w)).join('\n');

/**
 * A sandbox Sim on a len×4 drawing at the start parcel's west edge: a street on row 1 (at least 2
 * tiles long), `zone` painted on `len` columns of row 0 and of rows 2..3 (unless only row 0). len ≤ 48.
 */
function strip(len: number, zone: Zone, opts: { oneSide?: boolean } = {}): { sim: Sim; m: TestMap; env: TestEnv; events: SimEvent[] } {
  const m = testWorld(blank(Math.max(len, 2), 4), { x0: 96 });
  const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(7), speed: 1, money: 0 });
  const env = new TestEnv();
  sim.env = env;
  expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(Math.max(len, 2) - 1, 1), mode: 'auto' })).toMatchObject({ ok: true });
  expect(sim.apply({ t: 'zone.paint', zone, x0: m.x0, z0: m.z0, x1: m.x0 + len - 1, z1: m.z0 })).toMatchObject({ ok: true });
  if (!opts.oneSide) expect(sim.apply({ t: 'zone.paint', zone, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + len - 1, z1: m.z0 + 3 })).toMatchObject({ ok: true });
  sim.history.clear();
  return { sim, m, env, events: [] };
}
function run(c: { sim: Sim; events: SimEvent[] }, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) { c.sim.step(); c.events.push(...c.sim.takeEvents()); each?.(); }
}
const all = (sim: Sim) => [...sim.world.buildings.values()];
const count = (events: SimEvent[], t: SimEvent['t']) => events.filter((e) => e.t === t).length;

describe('growth', () => {
  test('a residential zone beside a road grows buildings that face the road and fit their zone', () => {
    const c = strip(8, Zone.ResLow);
    run(c, 20);
    const bs = all(c.sim);
    expect(bs).toHaveLength(2); // ceil(0.6 × 3) starts in one step
    for (const b of bs) {
      expect(b).toMatchObject({ state: 'building', progress: 0, level: 1 });
      expect(b.rot).toBe(b.z === c.m.z0 ? Dir.S : Dir.N); // the street is south of row 0, north of row 2
      expect(accessValid(c.sim.world, b)).toBe(true);
      for (const i of lotTiles(b)) {
        expect(c.sim.world.zone[i]).toBe(Zone.ResLow);
        expect(c.sim.world.buildingAt[i]).toBe(b.id);
      }
    }
    expect(count(c.events, 'building.added')).toBe(2);
    run(c, 20 * 40);
    const lotsBuilt = all(c.sim).flatMap(lotTiles).length;
    expect(lotsBuilt).toBe(8 + 16); // row 0 and rows 2..3 are full
  });

  test('demand gates growth: nothing at 0.05 or less, ceil(demand × 3) starts per step above it', () => {
    for (const [d, n] of [[0.05, 0], [0.34, 2], [1, 3], [-0.5, 0]] as const) {
      const c = strip(30, Zone.ResLow);
      c.env.d.res = d;
      run(c, 20);
      expect(all(c.sim), `demand ${d}`).toHaveLength(n);
    }
  });

  test('construction lasts 6–12 game hours; progress is written at most once per game hour, then building.done', () => {
    const c = strip(3, Zone.ResLow, { oneSide: true });
    c.env.d.res = 0.3; // one start per step
    run(c, 20);
    const id = all(c.sim)[0].id;
    c.env.d.res = 0;
    c.sim.takeDelta();
    let writes = 0, doneAt = -1;
    run(c, 13 * TICKS_PER_HOUR, () => {
      const d = c.sim.takeDelta();
      if (d?.buildingsSet?.some((b) => b.id === id)) writes++;
      if (doneAt < 0 && c.sim.world.buildings.get(id)!.state === 'active') doneAt = c.sim.clock.tick;
    });
    expect(doneAt - 20).toBeGreaterThanOrEqual(6 * TICKS_PER_HOUR);
    expect(doneAt - 20).toBeLessThanOrEqual(12 * TICKS_PER_HOUR);
    expect(writes).toBeLessThanOrEqual(Math.ceil((doneAt - 20) / TICKS_PER_HOUR) + 1);
    expect(c.sim.world.buildings.get(id)!.progress).toBe(1);
    expect(c.events.filter((e) => e.t === 'building.done').map((e) => (e as { id: number }).id)).toEqual([id]);
  });

  test('high density and offices grow only when unlocked', () => {
    for (const zone of [Zone.ResHigh, Zone.ComHigh, Zone.Office]) {
      const c = strip(8, zone);
      c.env.d = { res: 1, com: 1, ind: 1, off: 1 };
      run(c, 200);
      expect(all(c.sim), `zone ${zone}`).toHaveLength(0);
      c.env.unlocked = true;
      run(c, 20);
      expect(all(c.sim).length, `zone ${zone}`).toBeGreaterThan(0);
    }
  });

  test('larger lots are preferred but smaller ones appear too', () => {
    const c = strip(46, Zone.ResLow);
    run(c, 20 * 60);
    const sizes = all(c.sim).map((b) => b.w);
    expect(sizes.filter((w) => w === 2).length).toBeGreaterThan(sizes.filter((w) => w === 1).length);
    expect(sizes.filter((w) => w === 1).length).toBeGreaterThan(0);
  });
});

describe('blocks fill completely (no stranded back tiles)', () => {
  /**
   * Streets on row 0 and (unless `frontOnly`) row deep + 1 of a 46-wide drawing, `zone` on rows 1..deep.
   * Wide enough that the 30 % smaller-lot picks include depth-1 lots (12 wide did not catch a missing filter).
   */
  function block(deep: number, zone: Zone, opts: { frontOnly?: boolean } = {}) {
    const W = 46;
    const m = testWorld(blank(W, deep + 2), { x0: 96 });
    const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(11), speed: 1, money: 0 });
    // Fixed demand: this is about how lots pack, not how much the town wants (with the real demand,
    // which counts buildings under construction, a town without people builds few workplaces).
    sim.env = new TestEnv();
    const ok = (c: Parameters<Sim['apply']>[0]) => expect(sim.apply(c)).toMatchObject({ ok: true });
    ok({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(W - 1, 0), mode: 'auto' });
    if (!opts.frontOnly) ok({ t: 'road.build', type: 'street', from: m.idx(0, deep + 1), to: m.idx(W - 1, deep + 1), mode: 'auto' });
    ok({ t: 'zone.paint', zone, x0: m.x0, z0: m.z0 + 1, x1: m.x0 + W - 1, z1: m.z0 + deep });
    const zoned = [...Array(W * deep).keys()].map((k) => m.idx(k % W, 1 + Math.floor(k / W)));
    expect(zoned.every((i) => m.w.zone[i] === zone)).toBe(true);
    for (let i = 0; i < 20 * 100; i++) sim.step();
    return { sim, m, zoned };
  }
  const empty = (b: ReturnType<typeof block>) => b.zoned.filter((i) => b.m.w.buildingAt[i] === 0).length;

  test.each([[Zone.ResLow, 4], [Zone.ComLow, 4], [Zone.ResLow, 3], [Zone.ComLow, 3]] as const)('zone %i, %i deep between two streets: every zoned tile is built', (zone, deep) => {
    const b = block(deep, zone);
    expect(empty(b)).toBe(0);
  });

  test('2 deep between two streets: depth-1 lots may stand back to back', () => {
    const b = block(2, Zone.ResLow);
    expect(empty(b)).toBe(0);
    const shallow = all(b.sim).filter((x) => x.d === 1);
    expect(shallow.some((x) => x.rot === Dir.N)).toBe(true);
    expect(shallow.some((x) => x.rot === Dir.S)).toBe(true);
  });

  test('only the front row zoned: depth-1 lots fill it', () => {
    const b = block(1, Zone.ResLow, { frontOnly: true });
    expect(empty(b)).toBe(0);
    expect(all(b.sim).every((x) => x.d === 1)).toBe(true);
  });
});

describe('level-up and abandonment', () => {
  /** One finished 1×1 residential building (a 1-tile zone). */
  function single(zone = Zone.ResLow): ReturnType<typeof strip> & { b: () => Building } {
    const c = strip(1, zone, { oneSide: true });
    c.env.d = { res: 0.3, com: 0.3, ind: 0.3, off: 0 };
    run(c, 13 * TICKS_PER_HOUR);
    expect(all(c.sim)).toHaveLength(1);
    expect(all(c.sim)[0].state).toBe('active');
    const id = all(c.sim)[0].id;
    return { ...c, b: () => c.sim.world.buildings.get(id)! };
  }

  test('with power, water, land value and satisfaction a building levels up after 2 days at a level, to level 3', () => {
    const c = single();
    c.env.land = 0.7; c.env.sat = 0.8;
    run(c, 2 * TICKS_PER_DAY - 13 * TICKS_PER_HOUR - 20);
    expect(c.b().level).toBe(1); // younger than 2 days at level 1
    run(c, 2 * TICKS_PER_DAY);
    expect(c.b()).toMatchObject({ level: 2, def: 'res.low.1x1.2' });
    run(c, 3 * TICKS_PER_DAY);
    expect(c.b()).toMatchObject({ level: 3, def: 'res.low.1x1.3' });
    expect(count(c.events, 'building.level')).toBe(2);
  });

  test('land value and satisfaction thresholds hold a building back', () => {
    const lowLand = single(); lowLand.env.land = 0.5; lowLand.env.sat = 0.8;
    run(lowLand, 10 * TICKS_PER_DAY);
    expect(lowLand.b().level).toBe(2); // 0.5 ≥ 0.40 but < 0.62
    const unhappy = single(); unhappy.env.land = 0.9; unhappy.env.sat = 0.5;
    run(unhappy, 10 * TICKS_PER_DAY);
    expect(unhappy.b().level).toBe(1); // 0.5 < 0.55
    const shop = single(Zone.ComLow); shop.env.land = 0.9; shop.env.jobs = 0.6;
    run(shop, 10 * TICKS_PER_DAY);
    expect(shop.b()).toMatchObject({ level: 1, state: 'active' }); // 60 % < 70 % filled
  });

  test('without power a building never levels up and is abandoned after 3 days', () => {
    const c = single();
    c.env.land = 0.9; c.env.sat = 0.9; c.env.power = false;
    run(c, 2 * TICKS_PER_DAY - 20);
    expect(c.b()).toMatchObject({ state: 'active', level: 1 }); // at most 2 daily checks so far
    run(c, 2 * TICKS_PER_DAY);
    expect(c.b()).toMatchObject({ state: 'abandoned', level: 1 });
    expect(count(c.events, 'building.abandoned')).toBe(1);
  });

  test.each([
    ['no water', Zone.ResLow, (e: TestEnv) => { e.water = false; }, 3],
    ['low satisfaction', Zone.ResLow, (e: TestEnv) => { e.sat = 0.2; }, 3],
    ['few jobs filled', Zone.Industry, (e: TestEnv) => { e.jobs = 0.2; }, 5],
    ['no goods', Zone.ComLow, (e: TestEnv) => { e.goods = false; }, 3],
  ] as const)('%s → abandoned after the configured number of days', (_n, zone, bad, days) => {
    const c = strip(zone === Zone.Industry ? 2 : 1, zone, { oneSide: zone !== Zone.Industry });
    c.env.d = { res: 0.3, com: 0.3, ind: 0.3, off: 0 };
    run(c, 13 * TICKS_PER_HOUR);
    const b = () => all(c.sim)[0];
    expect(b().state).toBe('active');
    bad(c.env);
    run(c, (days - 1) * TICKS_PER_DAY - 20);
    expect(b().state).toBe('active');
    run(c, 2 * TICKS_PER_DAY);
    expect(b().state).toBe('abandoned');
  });

  test('an abandoned building is removed after 10 days unless re-occupied; the lot grows again', () => {
    const c = single();
    c.env.power = false;
    c.env.d.res = 0.15; // too little demand to re-occupy, enough to grow
    run(c, 4 * TICKS_PER_DAY);
    const old = c.b();
    expect(old.state).toBe('abandoned');
    c.env.power = true;
    run(c, 11 * TICKS_PER_DAY);
    expect(c.sim.world.buildings.get(old.id)).toBeUndefined();
    expect(count(c.events, 'building.removed')).toBe(1);
    expect(c.sim.world.zone[c.m.idx(0, 0)]).toBe(Zone.ResLow);
    const now = all(c.sim);
    expect(now).toHaveLength(1);
    expect(now[0].id).not.toBe(old.id);
  });

  test('abandoned buildings are re-occupied (level 1, active) when served and demand > 0.2', () => {
    const c = strip(40, Zone.ResLow);
    c.env.land = 0.9; c.env.sat = 0.9;
    run(c, 6 * TICKS_PER_DAY);
    c.env.power = false;
    c.env.d.res = 0;
    run(c, 4 * TICKS_PER_DAY);
    const abandoned = all(c.sim);
    expect(abandoned.every((b) => b.state === 'abandoned')).toBe(true);
    expect(abandoned.some((b) => b.level > 1)).toBe(true);
    c.env.power = true;
    c.env.d.res = 0.6;
    c.env.land = 0.3; // no level-ups after re-occupation
    run(c, 5 * TICKS_PER_DAY);
    const back = abandoned.map((b) => c.sim.world.buildings.get(b.id)!).filter((b) => b.state === 'active');
    expect(back.length).toBeGreaterThan(abandoned.length / 2); // 25 % a day over 5 days
    for (const b of back) expect(b).toMatchObject({ level: 1, progress: 1, def: expect.stringMatching(/\.1$/) });
    c.env.d.res = 0.15; // served but too little demand: the rest stays abandoned
    const still = all(c.sim).filter((b) => b.state === 'abandoned').map((b) => b.id);
    run(c, 3 * TICKS_PER_DAY);
    for (const id of still) expect(c.sim.world.buildings.get(id)?.state ?? 'abandoned').toBe('abandoned');
  });

  test('at most 2 % of buildings (rounded up) level up per day', () => {
    const c = strip(46, Zone.ResLow);
    c.env.land = 0.9; c.env.sat = 0.9;
    run(c, TICKS_PER_DAY - 1); // windows below start at the daily budget reset (tick % TICKS_PER_DAY === 0)
    c.env.d.res = 0;
    const perDay: number[] = [];
    for (let day = 0; day < 6; day++) {
      const before = count(c.events, 'building.level');
      run(c, TICKS_PER_DAY);
      perDay.push(count(c.events, 'building.level') - before);
    }
    const cap = Math.ceil(0.02 * c.sim.world.buildings.size);
    expect(Math.max(...perDay)).toBeLessThanOrEqual(cap);
    expect(perDay.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });
});

describe('road access and bulldozing', () => {
  function grown(len = 6) {
    const c = strip(len, Zone.ResLow);
    run(c, 13 * TICKS_PER_HOUR);
    c.sim.history.clear();
    c.events.length = 0;
    return c;
  }

  test('bulldozing the road abandons the buildings that lose access at once, with one notification; undo restores them', () => {
    const c = grown();
    const before = c.sim.hash();
    expect(c.sim.apply({ t: 'bulldoze', x0: c.m.x0, z0: c.m.z0 + 1, x1: c.m.x0 + 5, z1: c.m.z0 + 1 })).toEqual({ ok: true, cost: 0 });
    c.events.push(...c.sim.takeEvents());
    expect(all(c.sim).every((b) => b.state === 'abandoned')).toBe(true);
    expect(count(c.events, 'building.abandoned')).toBe(all(c.sim).length);
    expect(c.events.filter((e) => e.t === 'notify')).toEqual([{ t: 'notify', key: 'notify.city.noRoadAccess', params: { n: all(c.sim).length }, level: 'warn' }]);
    expect(c.sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(c.sim.hash()).toBe(before);
    expect(all(c.sim).every((b) => b.state === 'active' && accessValid(c.sim.world, b))).toBe(true);
  });

  test('a building re-links to another road in front of its lot instead of being abandoned', () => {
    const c = grown();
    const wide = all(c.sim).find((b) => b.w === 2)!;
    expect(wide).toBeDefined();
    const accessTile = wide.access % 65536;
    expect(c.sim.apply({ t: 'bulldoze', x0: accessTile % 240, z0: Math.floor(accessTile / 240), x1: accessTile % 240, z1: Math.floor(accessTile / 240) }).ok).toBe(true);
    const after = c.sim.world.buildings.get(wide.id)!;
    expect(after.state).toBe('active');
    expect(after.access).toBe(wide.access + 1);
    expect(accessValid(c.sim.world, after)).toBe(true);
  });

  test('re-typing the road to a highway abandons its buildings', () => {
    const c = grown();
    expect(c.sim.apply({ t: 'road.build', type: 'highway', from: c.m.idx(0, 1), to: c.m.idx(5, 1), mode: 'auto' }).ok).toBe(true);
    expect(all(c.sim).every((b) => b.state === 'abandoned')).toBe(true);
  });

  test('bulldozing a building removes it whole for free, keeps the zone, and undo brings it back with its timers', () => {
    const c = strip(6, Zone.ResLow);
    c.env.d.res = 0.3;
    run(c, 20);
    const b = all(c.sim)[0];
    const twin = Sim.load(c.sim.save());
    twin.env = c.env;
    expect(c.sim.query({ q: 'bulldozePlan', x0: b.x, z0: b.z, x1: b.x, z1: b.z }).buildings).toEqual([b.id]);
    expect(c.sim.apply({ t: 'bulldoze', x0: b.x, z0: b.z, x1: b.x, z1: b.z })).toEqual({ ok: true, cost: 0 });
    expect(c.sim.takeEvents()).toContainEqual({ t: 'building.removed', id: b.id, x: b.x, z: b.z });
    expect(c.sim.world.buildings.has(b.id)).toBe(false);
    for (const i of lotTiles(b)) {
      expect(c.sim.world.buildingAt[i]).toBe(0);
      expect(c.sim.world.zone[i]).toBe(Zone.ResLow);
    }
    expect(c.sim.world.roads.has(roadKey(c.m.idx(0, 1), 0))).toBe(true); // the road stays
    expect(c.sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(c.sim.hash()).toBe(twin.hash());
    for (let i = 0; i < 13 * TICKS_PER_HOUR; i++) { c.sim.step(); twin.step(); }
    expect(c.sim.hash()).toBe(twin.hash()); // finished at the same tick: the timers came back
  });
});

describe('removed-timers store', () => {
  test('keeps the timers of the newest CITY_MEMORY.removedTimersKept removed buildings', () => {
    const w = testWorld('.').w;
    const st = new CityState(new Rng(1));
    const cap = CITY_MEMORY.removedTimersKept;
    const ids = Array.from({ length: cap + 10 }, (_, k) => k + 1);
    for (const id of ids) w.buildings.set(id, { id, def: 'res.low.1x1.1', x: 0, z: 0, w: 1, d: 1, rot: Dir.N, level: 1, state: 'active', progress: 1, access: 0 });
    st.sync(w, ids, 0);
    for (const id of ids) st.lives.get(id)!.levelSince = id;
    w.buildings.clear();
    st.sync(w, ids, 5);
    expect(st.removed.size).toBe(cap);
    expect(st.removed.has(10)).toBe(false);
    expect(st.removed.has(11)).toBe(true);
    w.buildings.set(11, { id: 11, def: 'res.low.1x1.1', x: 0, z: 0, w: 1, d: 1, rot: Dir.N, level: 1, state: 'active', progress: 1, access: 0 });
    w.buildings.set(3, { id: 3, def: 'res.low.1x1.1', x: 0, z: 0, w: 1, d: 1, rot: Dir.N, level: 1, state: 'active', progress: 1, access: 0 });
    st.sync(w, [11, 3], 9);
    expect(st.lives.get(11)!.levelSince).toBe(11); // restored
    expect(st.lives.get(3)!.levelSince).toBe(9); // dropped earlier: fresh timers
  });
});

describe('undo and redo against buildings that grew since', () => {
  /** A street along row 1 of a 7×4 drawing at the start parcel's west edge; history cleared. */
  function street() {
    const m = testWorld(blank(7, 4), { x0: 96 });
    const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(7), speed: 1, money: 0 });
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' }).ok).toBe(true);
    sim.history.clear();
    return { sim, m };
  }
  const roadAt = (sim: Sim, i: number) => [0, 1, 2, 3].some((q) => sim.world.roads.has(roadKey(i, q)));

  test('undo of a bulldoze is stale once a building stands where the road was; nothing is changed', () => {
    const { sim, m } = street();
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(3, 1), to: m.idx(3, 3), mode: 'auto' }).ok).toBe(true);
    sim.history.clear();
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 3, z0: m.z0 + 2, x1: m.x0 + 3, z1: m.z0 + 3 }).ok).toBe(true);
    const X = m.idx(3, 2);
    // Zone the cleared column outside the history (a zone paint would be an entry of its own,
    // itself stale once built on), so only the road rule stands between the undo and the building.
    for (const z of [2, 3]) sim.rec.setLayer('zone', m.idx(3, z), Zone.ResLow);
    sim.city.flush();
    for (let i = 0; i < 2000 && !sim.world.buildingAt[X]; i++) sim.step();
    expect(sim.world.buildingAt[X]).not.toBe(0);
    const before = sim.hash();
    expect(sim.preview({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(before);
    expect(roadAt(sim, X)).toBe(false);
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.empty' }); // the history is dropped, as for any stale entry
  });

  test('the reviewer sequence: bulldoze a street tile, zone it, a building grows, undo twice — no road under the building', () => {
    const { sim, m } = street();
    const X = m.idx(3, 1);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 3, z0: m.z0 + 1, x1: m.x0 + 3, z1: m.z0 + 1 }).ok).toBe(true);
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0 + 3, z0: m.z0 + 1, x1: m.x0 + 3, z1: m.z0 + 1 }).ok).toBe(true);
    for (let i = 0; i < 2000; i++) sim.step();
    const id = sim.world.buildingAt[X];
    expect(id).not.toBe(0);
    sim.apply({ t: 'undo' });
    sim.apply({ t: 'undo' });
    expect(sim.world.buildingAt[X]).toBe(id);
    expect(roadAt(sim, X)).toBe(false);
    expect(sim.world.zone[X]).toBe(Zone.ResLow);
  });

  test('redo of a road build is stale once a building stands on its path', () => {
    const { sim, m } = street();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 6, z1: m.z0 + 3 }).ok).toBe(true);
    sim.history.clear();
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(3, 1), to: m.idx(3, 3), mode: 'auto' }).ok).toBe(true);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    const X = m.idx(3, 2);
    for (let i = 0; i < 2000 && !sim.world.buildingAt[X]; i++) sim.step();
    expect(sim.world.buildingAt[X]).not.toBe(0);
    const before = sim.hash();
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(before);
    expect(roadAt(sim, X)).toBe(false);
  });

  test('undo of a zone paint is stale once buildings stand on every tile of it; the zone and the buildings stay', () => {
    const { sim, m } = street();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 6, z1: m.z0 + 3 }).ok).toBe(true);
    for (let i = 0; i < 100; i++) sim.step();
    for (let x = 0; x < 7; x++) for (const z of [2, 3]) expect(sim.world.buildingAt[m.idx(x, z)], `${x},${z}`).not.toBe(0);
    const before = sim.hash();
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(before);
  });

  test('fits refuses roads, other levels, water, reservations, zones and lost ownership under a building it does not write itself', () => {
    const { sim, m } = street();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 6, z1: m.z0 + 3 }).ok).toBe(true);
    for (let i = 0; i < 100; i++) sim.step();
    const b = all(sim)[0];
    const t = lotTiles(b)[0];
    const at = (name: 'height' | 'water' | 'reserved' | 'zone' | 'buildingAt' | 'feature', val: number, idx = t) =>
      ({ name, idx: Uint32Array.of(idx), val: Int32Array.of(val) });
    const w = sim.world;
    expect(sim.rec.fits({ roadsSet: [{ ...w.roads.get(roadKey(m.idx(0, 1), 0))!, idx: t }] })).toBe(false);
    expect(sim.rec.fits({ layers: [at('height', w.height[t] + 1)] })).toBe(false);
    expect(sim.rec.fits({ layers: [at('water', 1)] })).toBe(false);
    expect(sim.rec.fits({ layers: [at('reserved', 1)] })).toBe(false);
    expect(sim.rec.fits({ layers: [at('zone', Zone.Industry)] })).toBe(false);
    const owned = [...w.owned];
    owned[96 / 48 * 5 + 96 / 48] = 0;
    expect(sim.rec.fits({ owned })).toBe(false);
    // Fine: the same value again, a layer no lot rule reads, or an entry that writes the tile's building itself.
    expect(sim.rec.fits({ layers: [at('zone', w.zone[t])] })).toBe(true);
    expect(sim.rec.fits({ layers: [at('feature', 1)] })).toBe(true);
    expect(sim.rec.fits({ layers: [at('buildingAt', 0), at('zone', Zone.None)] })).toBe(true);
    expect(sim.rec.fits({ layers: [at('zone', Zone.Industry, m.idx(6, 0))] })).toBe(true); // an empty tile
  });

  test('an undo that brings an abandoned building back clears its abandoned-day count', () => {
    const c = strip(6, Zone.ResLow);
    run(c, 13 * TICKS_PER_HOUR);
    c.sim.history.clear();
    const b = all(c.sim)[0];
    expect(c.sim.city.state.lives.get(b.id)!.abandoned).toBe(0);
    expect(c.sim.apply({ t: 'bulldoze', x0: c.m.x0, z0: c.m.z0 + 1, x1: c.m.x0 + 5, z1: c.m.z0 + 1 }).ok).toBe(true);
    c.env.d.res = 0; // no re-occupation
    run(c, 3 * TICKS_PER_DAY);
    expect(c.sim.world.buildings.get(b.id)!.state).toBe('abandoned');
    expect(c.sim.city.state.lives.get(b.id)!.abandoned).toBe(3);
    expect(c.sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(c.sim.world.buildings.get(b.id)!.state).toBe('active');
    expect(c.sim.city.state.lives.get(b.id)!.abandoned).toBe(0);
  });

  test('a frontier tile without a lot is skipped and re-evaluated instead of stopping the simulation', () => {
    const c = strip(6, Zone.ResLow, { oneSide: true });
    // Reserve the zoned row behind the recorder's back: the frontier still calls it open.
    const row = [0, 1, 2, 3, 4, 5].map((x) => c.m.idx(x, 0));
    for (const i of row) c.sim.world.reserved[i] = 1;
    expect(row.some((i) => c.sim.city.frontier.open[i] !== 0)).toBe(true);
    expect(() => run(c, 200)).not.toThrow();
    expect(all(c.sim)).toHaveLength(0);
    expect(row.every((i) => c.sim.city.frontier.open[i] === 0)).toBe(true);
  });
});
