import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { MAP_H, MAP_W, START_PARCEL, Water, Zone, parcelOf, tileIdx } from '../types';
import type { Command } from '../protocol';
import { World } from '../world';
import { ROAD_ERROR_KEYS } from '../roads/placement';
import { BUILDING_BY_ID } from '../../content/buildings';
import { DefaultCityEnv, type ZoneKind } from './env';
import { Frontier } from './growth';
import { accessValid, hasRoadAt, lotTiles } from './lots';
import { ZONE_ERROR_KEYS } from './zones';
import { testWorld } from '../roads/testWorld';

const N = MAP_W * MAP_H;

/** Checks every city invariant; throws with `where` on the first violation. */
function checkInvariants(sim: Sim, where: string): void {
  const w = sim.world;
  const fail = (msg: string): never => { throw new Error(`${where}: ${msg}`); };
  let lotTileCount = 0;
  for (const b of w.buildings.values()) {
    const def = BUILDING_BY_ID.get(b.def) ?? fail(`building ${b.id} has unknown def ${b.def}`);
    if (def.w !== b.w || def.d !== b.d || def.level !== b.level) fail(`building ${b.id} does not match its def`);
    const tiles = lotTiles(b);
    const level = w.height[tiles[0]];
    for (const i of tiles) {
      if (w.buildingAt[i] !== b.id) fail(`buildingAt[${i}] = ${w.buildingAt[i]}, building ${b.id} (lots overlap or are stale)`);
      if (w.zone[i] !== def.zone) fail(`building ${b.id} tile ${i} zone ${w.zone[i]} ≠ ${def.zone}`);
      if (w.height[i] !== level || w.water[i] !== Water.None || !w.isOwned(i) || w.reserved[i] !== 0 || hasRoadAt(w, i)) {
        fail(`building ${b.id} tile ${i} breaks the lot rules`);
      }
      lotTileCount++;
    }
    if (b.state !== 'abandoned' && !accessValid(w, b)) fail(`building ${b.id} (${b.state}) has no valid access`);
    const life = sim.city.state.lives.get(b.id) ?? fail(`building ${b.id} has no timers`);
    if (b.state !== 'abandoned' && life.abandoned !== 0) fail(`building ${b.id} (${b.state}) counts ${life.abandoned} abandoned days`);
  }
  let built = 0;
  for (let i = 0; i < N; i++) if (w.buildingAt[i] !== 0) built++;
  if (built !== lotTileCount) fail(`buildingAt has ${built} tiles, lots ${lotTileCount}`);
  if (sim.city.state.lives.size !== w.buildings.size) fail('timers of buildings that do not exist');
  const roads = new Uint8Array(N);
  for (const p of w.roads.values()) roads[p.idx]++;
  const rc = sim.rec.roadCount;
  for (let i = 0; i < N; i++) if (rc[i] !== roads[i]) fail(`roadCount[${i}] = ${rc[i]}, actual ${roads[i]}`);
  const fresh = new Frontier(w, roads);
  fresh.rescan();
  const open = sim.city.frontier.open;
  for (let i = 0; i < N; i++) if (open[i] !== fresh.open[i]) fail(`frontier[${i}] = ${open[i]}, rescan ${fresh.open[i]}`);
}

/** The first flat, dry, road-free size×size block of the start parcel (row-major scan). */
function flatBlock(sim: Sim, size: number): { x: number; z: number } {
  const w = sim.world;
  for (let z = 0; z + size <= MAP_H; z++) {
    for (let x = 0; x + size <= MAP_W; x++) {
      if (parcelOf(tileIdx(x, z)) !== START_PARCEL || parcelOf(tileIdx(x + size - 1, z + size - 1)) !== START_PARCEL) continue;
      const level = w.height[tileIdx(x, z)];
      let ok = true;
      for (let dz = 0; dz < size && ok; dz++) {
        for (let dx = 0; dx < size && ok; dx++) {
          const i = tileIdx(x + dx, z + dz);
          ok = w.height[i] === level && w.water[i] === Water.None && !hasRoadAt(w, i);
        }
      }
      if (ok) return { x, z };
    }
  }
  throw new Error(`no flat ${size}×${size} block in the start parcel`);
}

/** Streets every 6 tiles over a 13×13 block, zoned residential / commercial / industrial. */
function townCommands(sim: Sim): Command[] {
  const { x, z } = flatBlock(sim, 13);
  const cmds: Command[] = [];
  for (const k of [0, 6, 12]) {
    cmds.push({ t: 'road.build', type: 'street', from: tileIdx(x, z + k), to: tileIdx(x + 12, z + k), mode: 'auto' });
    cmds.push({ t: 'road.build', type: 'street', from: tileIdx(x + k, z), to: tileIdx(x + k, z + 12), mode: 'auto' });
  }
  cmds.push({ t: 'zone.paint', zone: Zone.ResLow, x0: x, z0: z, x1: x + 12, z1: z + 12 });
  cmds.push({ t: 'zone.paint', zone: Zone.ComLow, x0: x + 7, z0: z, x1: x + 12, z1: z + 5 });
  cmds.push({ t: 'zone.paint', zone: Zone.Industry, x0: x + 7, z0: z + 7, x1: x + 12, z1: z + 12 });
  return cmds;
}

const valley = new Sim({ seed: 4, preset: 'valley', sandbox: true });
const valleySave = valley.save();

describe('city determinism and saves', () => {
  test('the same commands give the same city (command replay)', () => {
    const run = () => {
      const s = Sim.load(valleySave);
      for (const c of townCommands(s)) expect(s.apply(c), c.t).toMatchObject({ ok: true });
      for (let i = 0; i < 3000; i++) s.step();
      return s;
    };
    const a = run(), b = run();
    expect(a.world.buildings.size).toBeGreaterThan(20);
    expect(b.hash()).toBe(a.hash());
    checkInvariants(a, 'replay');
  });

  test.each([3000, 300])('%i ticks of growth, save → load → 3,000 more ticks on both: equal hashes', (before) => {
    // The placeholder demand (env.ts) on both (the environment is not saved): the valley town has no
    // road from the outside, so with the real demand nobody would move in and the town would stay small.
    const a = Sim.load(valleySave);
    a.env = new DefaultCityEnv();
    for (const c of townCommands(a)) a.apply(c);
    for (let i = 0; i < before; i++) a.step();
    // 300 ticks: saved in the middle of construction; 3000 ticks: a finished town.
    expect([...a.world.buildings.values()].some((b) => b.state === 'building')).toBe(before < 1440);
    const b = Sim.load(structuredClone(a.save()));
    b.env = new DefaultCityEnv();
    expect(b.hash()).toBe(a.hash());
    for (let i = 0; i < 3000; i++) { a.step(); b.step(); }
    expect(b.hash()).toBe(a.hash());
    checkInvariants(b, 'after load');
  });

  test('the hash covers the city state', () => {
    const a = Sim.load(valleySave);
    const h = a.hash();
    a.city.state.cursors[0]++;
    expect(a.hash()).not.toBe(h);
    a.city.state.cursors[0]--;
    a.city.state.rng.next();
    expect(a.hash()).not.toBe(h);
  });

  test('a loaded city rebuilds the same frontier as the one kept incrementally', () => {
    const a = Sim.load(valleySave);
    for (const c of townCommands(a)) a.apply(c);
    for (let i = 0; i < 400; i++) a.step();
    const b = Sim.load(a.save());
    expect(b.city.frontier.open).toEqual(a.city.frontier.open);
  });
});

describe('frontier updates from ownership and terrain writes', () => {
  test('a parcel losing ownership or a tile changing level closes the lots there, like a rescan', () => {
    const sim = propertySim();
    sim.env = new (class extends DefaultCityEnv { override demand() { return 0; } })();
    expect(sim.apply({ t: 'road.build', type: 'street', from: tileIdx(100, 110), to: tileIdx(115, 110), mode: 'auto' }).ok).toBe(true);
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: 100, z0: 109, x1: 115, z1: 111 }).ok).toBe(true);
    sim.city.flush();
    expect(sim.city.frontier.open[tileIdx(105, 109)]).toBe(Zone.ResLow);
    sim.rec.setLayer('height', tileIdx(105, 109), 2);
    sim.rec.setOwned(START_PARCEL, false);
    sim.city.flush();
    checkInvariants(sim, 'after ownership and terrain writes');
    expect(sim.city.frontier.open.every((v) => v === 0)).toBe(true);
    sim.rec.setOwned(START_PARCEL, true);
    sim.city.flush();
    checkInvariants(sim, 'after ownership returns');
    expect(sim.city.frontier.open[tileIdx(105, 109)]).toBe(0); // still the wrong level
    expect(sim.city.frontier.open[tileIdx(106, 109)]).toBe(Zone.ResLow);
  });
});

/** Command outcomes a random edit may legitimately be refused with; anything else fails the test. */
const LEGAL_REFUSALS = new Set<string>([...ROAD_ERROR_KEYS, ...ZONE_ERROR_KEYS]);
const UNDO_REFUSALS = new Set<string>(['err.undo.empty', 'err.redo.empty', 'err.undo.stale']);

/** A sandbox city on a flat start parcel with a level-1 plateau and a pond. */
function propertySim(): Sim {
  const w = World.empty();
  w.owned[START_PARCEL] = 1;
  for (let z = 120; z < 130; z++) for (let x = 125; x < 138; x++) w.height[tileIdx(x, z)] = 1;
  for (let z = 100; z < 104; z++) for (let x = 130; x < 134; x++) w.water[tileIdx(x, z)] = Water.Lake;
  return new Sim({ seed: 9, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(9), speed: 1, money: 0 });
}

/**
 * A random edit inside the start parcel (96..143), roads, zones and bulldozing mixed; a third of
 * the time aimed at a building (its access road bulldozed or re-typed, or the building itself).
 */
function randomEdit(r: Rng, sim: Sim): Command {
  const at = () => 94 + r.int(52); // a little beyond the parcel too
  const ids = [...sim.world.buildings.keys()];
  if (ids.length && r.next() < 0.33) {
    const b = sim.world.buildings.get(r.pick(ids))!;
    const a = b.access % 65536, ax = a % MAP_W, az = Math.floor(a / MAP_W);
    const k = r.next();
    if (k < 0.5) return { t: 'bulldoze', x0: ax, z0: az, x1: ax + r.int(3), z1: az };
    if (k < 0.8) return { t: 'road.build', type: r.pick(['highway', 'street', 'dirt'] as const), from: a, to: tileIdx(Math.min(MAP_W - 1, ax + 3), az), mode: 'auto' };
    return { t: 'bulldoze', x0: b.x, z0: b.z, x1: b.x, z1: b.z };
  }
  const k = r.next();
  if (k < 0.4) {
    const x = at(), z = at(), len = 3 + r.int(14), side = 3 + r.int(8), horizontal = r.next() < 0.5;
    const types = ['street', 'street', 'dirt', 'oneway', 'highway'] as const;
    const type = r.pick(types);
    const end = horizontal ? tileIdx(x + len, z) : tileIdx(x, z + len);
    if (r.next() < 0.8) return { t: 'road.build', type, from: tileIdx(x, z), to: end, mode: 'auto' };
    const to = horizontal ? tileIdx(x + len, z + side) : tileIdx(x + side, z + len); // an L through `end`
    return { t: 'road.build', type, from: tileIdx(x, z), via: end, to, mode: 'auto' };
  }
  if (k < 0.8) {
    const x = at(), z = at();
    return { t: 'zone.paint', zone: r.int(7) as Zone, x0: x, z0: z, x1: x + r.int(12), z1: z + r.int(12) };
  }
  const x = at(), z = at();
  return { t: 'bulldoze', x0: x, z0: z, x1: x + r.int(4), z1: z + r.int(4) };
}

/**
 * A short road through the tile where residential growth starts next (or a random open frontage
 * tile): undone and left to grow, its redo would put road pieces onto the new building.
 */
function frontierRoad(r: Rng, sim: Sim): Command {
  const res = [Zone.ResLow, Zone.ResHigh];
  let t = r.next() < 0.7 ? sim.city.frontier.next(sim.city.state.cursors[0], res) : -1;
  if (t < 0) {
    const open: number[] = [];
    const o = sim.city.frontier.open;
    for (let i = 0; i < N; i++) if (o[i] !== 0) open.push(i);
    if (!open.length) return randomEdit(r, sim);
    t = r.pick(open);
  }
  const x = t % MAP_W, z = Math.floor(t / MAP_W);
  const type = r.pick(['street', 'dirt'] as const);
  return r.next() < 0.5
    ? { t: 'road.build', type, from: tileIdx(x - 2, z), to: tileIdx(x + 2, z), mode: 'auto' }
    : { t: 'road.build', type, from: tileIdx(x, z - 2), to: tileIdx(x, z + 2), mode: 'auto' };
}

describe('property: random edits, undo/redo and growth', () => {
  test('invariants hold over 10,000 ticks; every burst of edits undoes to the hash before it', () => {
    const sim = propertySim();
    sim.env = new (class extends DefaultCityEnv {
      override demand(k: ZoneKind) { return k === 'off' ? 0.5 : 0.9; }
      override highDensityUnlocked() { return true; }
    })();
    const r = new Rng(12345);
    let op = 0, ticks = 0, abandoned = 0;
    const apply = (c: Command) => {
      op++;
      let res;
      try { res = sim.apply(c); } catch (e) { throw new Error(`op ${op} ${JSON.stringify(c)} threw: ${String(e)}`, { cause: e }); }
      if (!res.ok && !LEGAL_REFUSALS.has(res.reason ?? '')) throw new Error(`op ${op} ${JSON.stringify(c)} refused with ${res.reason}`);
      return res;
    };
    /** K edits without ticks, then undo all (back to `before`), redo all (forward to `after`), check. */
    const burst = (k: number) => {
      sim.history.clear();
      const before = sim.hash();
      for (let i = 0; i < k; i++) apply(randomEdit(r, sim));
      const after = sim.hash();
      for (let u = sim.apply({ t: 'undo' }); u.ok; u = sim.apply({ t: 'undo' })) op++;
      expect(sim.preview({ t: 'undo' }).reason, `op ${op}`).toBe('err.undo.empty');
      expect(sim.hash(), `undo of the burst ending at op ${op}`).toBe(before);
      checkInvariants(sim, `after undo, op ${op}`);
      for (let u = sim.apply({ t: 'redo' }); u.ok; u = sim.apply({ t: 'redo' })) op++;
      expect(sim.hash(), `redo of the burst ending at op ${op}`).toBe(after);
      checkInvariants(sim, `after redo, op ${op}`);
    };

    const tick = (n: number) => {
      for (let i = 0; i < n && ticks < 10_000; i++) {
        sim.step();
        ticks++;
        abandoned += sim.takeEvents().filter((e) => e.t === 'building.abandoned').length;
        if (ticks % 200 === 0) checkInvariants(sim, `tick ${ticks}, op ${op}`);
      }
    };
    /** Undo or redo now, then check (buildings may have grown since the entry was made). */
    const lone = (kind: 'undo' | 'redo') => {
      op++;
      const res = sim.apply({ t: kind });
      if (!res.ok && !UNDO_REFUSALS.has(res.reason ?? '')) throw new Error(`op ${op} ${kind} refused with ${res.reason}`);
      checkInvariants(sim, `after lone ${kind}, op ${op}`);
      return res.ok;
    };
    /**
     * K edits, then growth before their undo, or between their undo and redo, checking after
     * every undo and redo: the entries now meet buildings that grew after them.
     */
    const grownBurst = (k: number) => {
      sim.history.clear();
      for (let i = 0; i < k; i++) apply(r.next() < 0.6 ? frontierRoad(r, sim) : randomEdit(r, sim));
      if (r.next() < 0.5) {
        tick(20 + r.int(200));
        while (lone('undo'));
      } else {
        while (lone('undo'));
        tick(20 + r.int(200));
      }
      while (lone('redo'));
    };

    // From the empty world: undo of everything restores the initial hash.
    burst(40);
    while (ticks < 10_000) {
      const k = r.next();
      if (k < 0.12) burst(3 + r.int(12));
      else if (k < 0.24) grownBurst(1 + r.int(4));
      else if (k < 0.3) lone(r.next() < 0.6 ? 'undo' : 'redo');
      else if (k < 0.6) apply(randomEdit(r, sim));
      else tick(20 + r.int(150));
    }
    checkInvariants(sim, 'end');
    const states = [...sim.world.buildings.values()].map((b) => b.state);
    expect(states.filter((s) => s === 'active').length).toBeGreaterThan(30);
    // Road edits cut some buildings off (inside commands) or undo removed their road (counted here).
    abandoned += sim.takeEvents().filter((e) => e.t === 'building.abandoned').length;
    expect(abandoned + states.filter((s) => s === 'abandoned').length).toBeGreaterThan(0);
  }, 60_000);
});

describe('undo and redo of a zone paint after growth are partial', () => {
  /** A street on row 1 of a 12×4 drawing; residential demand the test can switch off. */
  function town(rows = Array.from({ length: 4 }, () => '.'.repeat(12))) {
    const m = testWorld(rows.join('\n'), { x0: 96 });
    const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(7), speed: 1, money: 0 });
    const env = new (class extends DefaultCityEnv { res = 0.6; override demand(k: ZoneKind) { return k === 'res' ? this.res : 0; } })();
    sim.env = env;
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(11, 1), mode: 'auto' }).ok).toBe(true);
    sim.history.clear();
    return { sim, m, env };
  }
  /** Grows until `done()` and then stops residential growth. */
  function growUntil(sim: Sim, env: { res: number }, done: () => boolean) {
    for (let i = 0; i < 3000 && !done(); i++) sim.step();
    expect(done()).toBe(true);
    env.res = 0;
  }
  const lives = (sim: Sim) => JSON.stringify([...sim.city.state.lives.values()]);

  test('undo leaves built tiles, their buildings and timers alone and clears the rest; redo re-paints them', () => {
    const { sim, m, env } = town();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 11, z1: m.z0 + 3 }).ok).toBe(true);
    growUntil(sim, env, () => sim.world.buildings.size >= 2);
    const painted = Array.from({ length: 24 }, (_, k) => m.idx(k % 12, 2 + Math.floor(k / 12)));
    const built = painted.filter((i) => m.w.buildingAt[i] !== 0);
    expect(built.length).toBeGreaterThan(0);
    expect(built.length).toBeLessThan(painted.length);
    const buildings = JSON.stringify([...m.w.buildings.values()]), timers = lives(sim), before = sim.hash();

    expect(sim.preview({ t: 'undo' })).toEqual({ ok: true, cost: 0, skipped: built.length });
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: true, cost: 0, skipped: built.length });
    checkInvariants(sim, 'after the partial undo');
    for (const i of painted) expect(m.w.zone[i], `${i}`).toBe(m.w.buildingAt[i] ? Zone.ResLow : Zone.None);
    expect(JSON.stringify([...m.w.buildings.values()])).toBe(buildings);
    expect(lives(sim)).toBe(timers);

    expect(sim.apply({ t: 'redo' })).toEqual({ ok: true, cost: 0 });
    checkInvariants(sim, 'after the redo');
    for (const i of painted) expect(m.w.zone[i]).toBe(Zone.ResLow);
    expect(sim.hash()).toBe(before); // nothing grew in between
  });

  test('a redo after more growth leaves the new buildings alone too (they are not compared with the entry)', () => {
    const { sim, m, env } = town();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 11, z1: m.z0 + 3 }).ok).toBe(true);
    growUntil(sim, env, () => sim.world.buildings.size >= 1);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    // Zone the free tiles again outside the history, let one more building grow there, then redo.
    const free = Array.from({ length: 24 }, (_, k) => m.idx(k % 12, 2 + Math.floor(k / 12))).filter((i) => m.w.buildingAt[i] === 0);
    for (const i of free) sim.rec.setLayer('zone', i, Zone.ResLow);
    sim.city.flush();
    const n = sim.world.buildings.size;
    env.res = 0.6;
    growUntil(sim, env, () => sim.world.buildings.size > n);
    for (const i of free) if (m.w.buildingAt[i] === 0) sim.rec.setLayer('zone', i, Zone.None);
    sim.city.flush();
    const r = sim.apply({ t: 'redo' });
    expect(r.ok).toBe(true);
    checkInvariants(sim, 'after the redo');
  });

  test('stale when every tile of the paint now holds a building', () => {
    const { sim, m, env } = town();
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0 + 4, z0: m.z0 + 2, x1: m.x0 + 4, z1: m.z0 + 2 }).ok).toBe(true);
    growUntil(sim, env, () => m.w.buildingAt[m.idx(4, 2)] !== 0);
    const before = sim.hash();
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(before);
  });

  test('the reviewer sequence with a wider paint: the paint undoes partly, the bulldoze undo is still refused', () => {
    // Row 0 is a step up: paintable from the street, but no lot fits there, so it stays free.
    const { sim, m, env } = town(['111111111111', '............', '............', '............']);
    const X = m.idx(3, 1);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 3, z0: m.z0 + 1, x1: m.x0 + 3, z1: m.z0 + 1 }).ok).toBe(true);
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0, x1: m.x0 + 11, z1: m.z0 + 1 }).ok).toBe(true);
    growUntil(sim, env, () => m.w.buildingAt[X] !== 0);
    const id = m.w.buildingAt[X];
    const r = sim.apply({ t: 'undo' });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBeGreaterThan(0);
    checkInvariants(sim, 'after the paint undo');
    expect(m.w.zone[m.idx(0, 0)]).toBe(Zone.None); // the free part of the paint is undone
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    checkInvariants(sim, 'after the refused bulldoze undo');
    expect(m.w.buildingAt[X]).toBe(id);
    expect(hasRoadAt(m.w, X)).toBe(false);
  });
});
