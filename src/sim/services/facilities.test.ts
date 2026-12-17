// Facilities as buildings: the placement rules (planFacility), the `place` command and the
// `placePlan` query, undo/redo, bulldozing, the city leaving facilities alone, and saves.
import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { hashWorld } from '../hash';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { TICKS_PER_DAY } from '../clock';
import type { Command, SimEvent } from '../protocol';
import { Dir, Feature, MAP_W, Water, Zone, roadKey, tileIdx, type Building, type RoadTypeId } from '../types';
import { testWorld, type TestMap } from '../roads/testWorld';
import { commitRoad, planRoad } from '../roads/placement';
import { ROUNDABOUT_DEF } from '../../content/roads';
import { FACILITIES, FACILITY_BY_ID } from '../../content/facilities';
import { ko } from '../../content/i18n/ko';
import { en } from '../../content/i18n/en';
import { FACILITY_MESSAGE_KEYS, facilityAccess, isFacility, planFacility } from './facilities';

const WIND = FACILITY_BY_ID.get('power.wind')!;
const SOLAR = FACILITY_BY_ID.get('power.solar')!;
const COAL = FACILITY_BY_ID.get('power.coal')!;
const PUMP = FACILITY_BY_ID.get('water.pump')!;
const TOWER = FACILITY_BY_ID.get('water.tower')!;

const simOn = (m: TestMap, money = 100_000, sandbox = false) =>
  new Sim({ seed: 0, preset: 'plains', sandbox }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money });
/** Map-local tile indices, ascending. */
const tiles = (m: TestMap, ...xz: [number, number][]) => xz.map(([x, z]) => m.idx(x, z)).sort((a, b) => a - b);
const sorted = (a: readonly number[]) => [...a].sort((x, y) => x - y);
const place = (m: TestMap, def: string, x: number, z: number, rot: Dir = Dir.N): Command => ({ t: 'place', def, x: m.x0 + x, z: m.z0 + z, rot });
function road(m: TestMap, from: [number, number], to: [number, number], type: RoadTypeId = 'street') {
  const plan = planRoad(m.w, { t: 'road.build', type, from: m.idx(...from), to: m.idx(...to), mode: 'auto' });
  expect(plan.ok, plan.reason).toBe(true);
  commitRoad(m.w, new DeltaRecorder(m.w), plan);
}
const facilities = (sim: Sim) => [...sim.world.buildings.values()].filter(isFacility);

describe('facility defs', () => {
  test('the five facilities of the design sheet, with its numbers', () => {
    expect(FACILITIES.map((f) => f.id)).toEqual(['power.wind', 'power.solar', 'power.coal', 'water.pump', 'water.tower']);
    expect(WIND).toMatchObject({ kind: 'power', w: 1, d: 1, cost: 1_500, upkeepWeekly: 30, output: 40, levelBonus: 0.1, needsWater: false, unlock: 0 });
    expect(SOLAR).toMatchObject({ kind: 'power', w: 2, d: 2, cost: 3_200, upkeepWeekly: 40, output: 70, levelBonus: 0, unlock: 2 });
    expect(COAL).toMatchObject({ kind: 'power', w: 3, d: 3, cost: 12_000, upkeepWeekly: 450, output: 600, unlock: 3, pollution: { air: 1.0, radius: 14 } });
    expect(PUMP).toMatchObject({ kind: 'water', w: 1, d: 1, cost: 2_500, upkeepWeekly: 60, output: 400, needsWater: true, unlock: 0 });
    expect(TOWER).toMatchObject({ kind: 'water', w: 1, d: 1, cost: 1_800, upkeepWeekly: 45, output: 120, needsWater: false, unlock: 0 });
  });

  test('every reason and notification key has a ko and an en string', () => {
    for (const k of FACILITY_MESSAGE_KEYS) {
      expect(ko, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });
});

describe('planFacility: the placement rules', () => {
  test('a valid spot: footprint, cost, output, no bad tiles', () => {
    const m = testWorld('....\n....\n....');
    const plan = planFacility(m.w, SOLAR, m.x0 + 1, m.z0, Dir.N);
    expect(plan).toMatchObject({ ok: true, cost: 3_200, output: 70, bad: [], access: -1, warn: 'warn.place.noRoad' });
    expect(plan.reason).toBeUndefined();
    expect(plan.tiles).toEqual(tiles(m, [1, 0], [2, 0], [1, 1], [2, 1]));
  });

  test('err.place.outOfMap: tiles are clipped to the map and all of them are bad', () => {
    const plan = planFacility(testWorld('.').w, COAL, MAP_W - 2, 100, Dir.N);
    expect(plan).toMatchObject({ ok: false, reason: 'err.place.outOfMap' });
    const inMap = [0, 1, 2].flatMap((dz) => [tileIdx(MAP_W - 2, 100 + dz), tileIdx(MAP_W - 1, 100 + dz)]).sort((a, b) => a - b);
    expect(plan.tiles).toEqual(inMap);
    expect(plan.bad).toEqual(inMap);
    expect(planFacility(testWorld('.').w, WIND, -1, 5, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.outOfMap', tiles: [], bad: [] });
  });

  test('err.place.unowned: only the tiles on the unowned parcel are bad', () => {
    const m = testWorld('....\n....', { x0: 142 }); // x 142..143 owned (start parcel), x 144.. not
    const plan = planFacility(m.w, SOLAR, 143, 100, Dir.N);
    expect(plan).toMatchObject({ ok: false, reason: 'err.place.unowned' });
    expect(plan.bad).toEqual(tiles(m, [2, 0], [2, 1]));
  });

  test('err.place.water: the water tiles are bad', () => {
    const m = testWorld('.~.\n...');
    const plan = planFacility(m.w, SOLAR, m.x0 + 1, m.z0, Dir.N);
    expect(plan).toMatchObject({ ok: false, reason: 'err.place.water', bad: tiles(m, [1, 0]) });
  });

  test('err.place.uneven: the tiles off the footprint\'s main level are bad', () => {
    const m = testWorld('...\n.1.\n...');
    const plan = planFacility(m.w, COAL, m.x0, m.z0, Dir.N);
    expect(plan).toMatchObject({ ok: false, reason: 'err.place.uneven', bad: tiles(m, [1, 1]) });
    // A tie between two levels: the lower level is the main one.
    const tie = testWorld('11\n..');
    expect(planFacility(tie.w, SOLAR, tie.x0, tie.z0, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.uneven', bad: tiles(tie, [0, 0], [1, 0]) });
  });

  test('err.place.occupied: buildings, road pieces at any q and reserved tiles are bad', () => {
    const m = testWorld('B....\n.....\n.....\n.....');
    road(m, [0, 3], [4, 3]);
    m.w.reserved[m.idx(4, 0)] = 1;
    const p = m.w.roads.get(roadKey(m.idx(0, 3), 0))!;
    m.w.roads.set(roadKey(m.idx(3, 1), 6), { ...p, idx: m.idx(3, 1), q: 6, conn: 0, exits: 0 }); // a deck high above
    expect(planFacility(m.w, SOLAR, m.x0, m.z0, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.occupied', bad: tiles(m, [0, 0]) });
    expect(planFacility(m.w, SOLAR, m.x0 + 1, m.z0 + 2, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.occupied', bad: tiles(m, [1, 3], [2, 3]) });
    expect(planFacility(m.w, WIND, m.x0 + 4, m.z0, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.occupied', bad: tiles(m, [4, 0]) });
    expect(planFacility(m.w, WIND, m.x0 + 3, m.z0 + 1, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.occupied', bad: tiles(m, [3, 1]) });
  });

  test('the first failing rule names the reason; bad lists the tiles of every broken tile rule', () => {
    const m = testWorld('~.\nB1', { x0: 143 }); // x 144 is not owned
    const plan = planFacility(m.w, SOLAR, m.x0, m.z0, Dir.N);
    expect(plan.reason).toBe('err.place.unowned');
    expect(plan.bad).toEqual(tiles(m, [0, 0], [1, 0], [0, 1], [1, 1]));
  });

  test('err.place.needsWater: the pump is refused inland and accepted beside sea, river and lake', () => {
    const m = testWorld('.....\n.....\n.....');
    expect(planFacility(m.w, PUMP, m.x0 + 2, m.z0 + 1, Dir.N)).toMatchObject({ ok: false, reason: 'err.place.needsWater', bad: tiles(m, [2, 1]) });
    expect(planFacility(m.w, TOWER, m.x0 + 2, m.z0 + 1, Dir.N).ok).toBe(true); // only the pump needs water
    for (const water of [Water.Sea, Water.River, Water.Lake]) {
      for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const s = testWorld('.....\n.....\n.....');
        s.w.water[s.idx(2 + dx, 1 + dz)] = water;
        expect(planFacility(s.w, PUMP, s.x0 + 2, s.z0 + 1, Dir.N), `${water} ${dx},${dz}`).toMatchObject({ ok: true, output: 400 });
      }
    }
    const diagonal = testWorld('~....\n.....\n.....');
    expect(planFacility(diagonal.w, PUMP, diagonal.x0 + 1, diagonal.z0 + 1, Dir.N).reason).toBe('err.place.needsWater');
  });

  test('wind makes 10 % more per terrain level: 1.3× at level 3', () => {
    const m = testWorld('.3');
    const flat = planFacility(m.w, WIND, m.x0, m.z0, Dir.N).output;
    const hill = planFacility(m.w, WIND, m.x0 + 1, m.z0, Dir.N).output;
    expect(flat).toBe(40);
    expect(hill).toBeCloseTo(1.3 * flat, 10);
    const hilly = testWorld('33\n33');
    expect(planFacility(hilly.w, SOLAR, hilly.x0, hilly.z0, Dir.N).output).toBe(70); // no bonus for solar
  });

  test('road access: a serving piece beside the footprint at its level; front side first, then clockwise, lowest tile first', () => {
    const m = testWorld('......\n......\n......\n......\n......');
    road(m, [0, 0], [0, 4]); // west of the footprint
    road(m, [1, 3], [5, 3]); // south of the footprint
    const at = (rot: Dir) => planFacility(m.w, SOLAR, m.x0 + 1, m.z0 + 1, rot).access;
    expect(at(Dir.N)).toBe(roadKey(m.idx(1, 3), 0)); // N, E have none; S first, lowest tile
    expect(at(Dir.S)).toBe(roadKey(m.idx(1, 3), 0));
    expect(at(Dir.W)).toBe(roadKey(m.idx(0, 1), 0));
    expect(at(Dir.E)).toBe(roadKey(m.idx(1, 3), 0)); // E, then S
    expect(planFacility(m.w, SOLAR, m.x0 + 1, m.z0 + 1, Dir.N).warn).toBeUndefined();
    // A diagonal piece does not count, nor a piece at another level, nor a highway.
    const d = testWorld('......\n......\n......\n......');
    road(d, [0, 0], [5, 0], 'highway');
    road(d, [3, 3], [5, 3]);
    expect(planFacility(d.w, SOLAR, d.x0 + 1, d.z0 + 1, Dir.N)).toMatchObject({ ok: true, access: -1, warn: 'warn.place.noRoad' });
    const hill = testWorld('.11\n.11\n...');
    road(hill, [0, 0], [0, 2]);
    expect(planFacility(hill.w, SOLAR, hill.x0 + 1, hill.z0, Dir.W)).toMatchObject({ ok: true, access: -1 });
  });

  test('facilityAccess of a placed facility is the plan\'s access', () => {
    const m = testWorld('....\n....\n....');
    road(m, [0, 2], [3, 2]);
    const b: Building = { id: 9, def: WIND.id, x: m.x0 + 1, z: m.z0 + 1, w: 1, d: 1, rot: Dir.E, level: 1, state: 'active', progress: 1, access: -1 };
    expect(facilityAccess(m.w, b)).toBe(roadKey(m.idx(1, 2), 0));
  });
});

describe('the place command and the placePlan query', () => {
  test('placing clears zone and trees, writes the building, charges and announces it', () => {
    const m = testWorld('TZ..\nZZ..\n....');
    const sim = simOn(m);
    const r = sim.apply(place(m, SOLAR.id, 0, 0, Dir.E));
    expect(r).toEqual({ ok: true, cost: 3_200 });
    const [f] = facilities(sim);
    expect(f).toEqual({ id: f.id, def: SOLAR.id, x: m.x0, z: m.z0, w: 2, d: 2, rot: Dir.E, level: 1, state: 'active', progress: 1, access: -1 });
    for (const i of tiles(m, [0, 0], [1, 0], [0, 1], [1, 1])) {
      expect(m.w.buildingAt[i]).toBe(f.id);
      expect(m.w.zone[i]).toBe(Zone.None);
      expect(m.w.feature[i]).toBe(Feature.None);
    }
    expect(sim.money).toBe(100_000 - 3_200);
    const at = { id: f.id, x: m.x0, z: m.z0 };
    expect(sim.takeEvents()).toEqual([
      { t: 'building.added', ...at }, { t: 'building.done', ...at }, { t: 'money', delta: -3_200, x: m.x0, z: m.z0 },
    ]);
    expect(sim.city.state.lives.has(f.id)).toBe(false); // no city timers for a facility
  });

  test('ids come from the city counter', () => {
    const m = testWorld('....');
    const sim = simOn(m);
    sim.city.state.nextId = 41;
    sim.apply(place(m, WIND.id, 0, 0));
    sim.apply(place(m, TOWER.id, 2, 0));
    expect(facilities(sim).map((b) => b.id)).toEqual([41, 42]);
    expect(sim.city.state.nextId).toBe(43);
  });

  test('undo removes it and refunds exactly; redo charges again', () => {
    const m = testWorld('TZ..\nZZ..\n....');
    const sim = simOn(m);
    const h0 = hashWorld(m.w);
    sim.apply(place(m, SOLAR.id, 0, 0));
    const placed = hashWorld(m.w);
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: true, cost: -3_200 });
    expect(hashWorld(m.w)).toBe(h0); // zone and trees are back, the building and its tiles gone
    expect(sim.money).toBe(100_000);
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: true, cost: 3_200 });
    expect(hashWorld(m.w)).toBe(placed);
    expect(sim.money).toBe(100_000 - 3_200);
  });

  test('a road built next to it afterwards does not make the placement stale', () => {
    const m = testWorld('....\n....\n....');
    const sim = simOn(m);
    const h0 = hashWorld(m.w);
    sim.apply(place(m, WIND.id, 1, 1));
    const id = facilities(sim)[0].id;
    expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 2), to: m.idx(3, 2), mode: 'auto' }).ok).toBe(true);
    expect(sim.world.buildings.get(id)!.access).toBe(roadKey(m.idx(1, 2), 0)); // linked inside the road's edit
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(sim.world.buildings.get(id)!.access).toBe(-1);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(hashWorld(m.w)).toBe(h0);
    expect(sim.apply({ t: 'redo' }).ok).toBe(true);
    expect(sim.apply({ t: 'redo' }).ok).toBe(true);
    expect(sim.world.buildings.get(id)!.access).toBe(roadKey(m.idx(1, 2), 0));
  });

  test('sandbox pays nothing; results and plans carry the real price', () => {
    const m = testWorld('....');
    const sim = simOn(m, 0, true);
    expect(sim.query({ q: 'placePlan', def: COAL.id, x: m.x0, z: m.z0 - 1, rot: Dir.N })).toMatchObject({ ok: true, cost: 12_000 });
    expect(sim.apply(place(m, COAL.id, 0, -1))).toEqual({ ok: true, cost: 12_000 });
    expect(sim.money).toBe(0);
    expect(sim.takeEvents().some((e) => e.t === 'money')).toBe(false);
    sim.apply({ t: 'undo' });
    sim.apply({ t: 'redo' });
    expect(sim.money).toBe(0);
  });

  test('err.noMoney when it cannot be paid, in the command and in the plan', () => {
    const m = testWorld('....');
    const sim = simOn(m, 1_000);
    expect(sim.apply(place(m, WIND.id, 0, 0))).toEqual({ ok: false, reason: 'err.noMoney', cost: 1_500 });
    expect(sim.query({ q: 'placePlan', def: WIND.id, x: m.x0, z: m.z0, rot: Dir.N })).toMatchObject({ ok: false, reason: 'err.noMoney', cost: 1_500 });
    expect(sim.world.buildings.size).toBe(0);
  });

  test('a rule\'s reason reaches the command result', () => {
    const m = testWorld('.....\n.....');
    const sim = simOn(m);
    expect(sim.apply(place(m, PUMP.id, 2, 0))).toEqual({ ok: false, reason: 'err.place.needsWater' });
  });

  test('dispatch: the roundabout, facilities, unknown defs, malformed input', () => {
    const m = testWorld('.......\n.......\n.......\n.......\n.......');
    const sim = simOn(m);
    const h = sim.hash();
    expect(sim.apply(place(m, 'park', 1, 1))).toEqual({ ok: false, reason: 'err.place.unknown' });
    for (const bad of [
      { ...place(m, WIND.id, 1, 1), x: 1.5 }, { ...place(m, WIND.id, 1, 1), z: Number.NaN }, { ...place(m, WIND.id, 1, 1), rot: 7 },
      { ...place(m, WIND.id, 1, 1), x: '101' }, { ...place(m, ROUNDABOUT_DEF, 3, 2), rot: -1 }, { ...place(m, WIND.id, 1, 1), def: 5 },
    ]) {
      expect(sim.apply(bad as Command), JSON.stringify(bad)).toEqual({ ok: false, reason: 'err.badCommand' });
      expect(sim.query({ ...(bad as object), q: 'placePlan' } as never)).toMatchObject({ ok: false, reason: 'err.badCommand', tiles: [], bad: [] });
    }
    expect(sim.query({ q: 'placePlan', def: 'park', x: m.x0, z: m.z0, rot: Dir.N })).toMatchObject({ ok: false, reason: 'err.place.unknown' });
    expect(sim.hash()).toBe(h);
    expect(sim.apply(place(m, ROUNDABOUT_DEF, 3, 2))).toEqual({ ok: true, cost: 420 });
  });

  test('placePlan for the roundabout: its 3×3 tiles, no output, no access', () => {
    const m = testWorld('.......\n.......\n.......\n.......\n.......');
    const sim = simOn(m);
    const ok = sim.query({ q: 'placePlan', def: ROUNDABOUT_DEF, x: m.x0 + 3, z: m.z0 + 2, rot: Dir.N });
    const ring = [1, 2, 3].flatMap((z) => [2, 3, 4].map((x) => [x, z] as [number, number]));
    expect(ok).toEqual({ ok: true, cost: 420, tiles: tiles(m, ...ring), bad: [], access: -1, output: 0 });
    m.w.water[m.idx(3, 1)] = Water.Lake;
    expect(sim.query({ q: 'placePlan', def: ROUNDABOUT_DEF, x: m.x0 + 3, z: m.z0 + 2, rot: Dir.N }))
      .toMatchObject({ ok: false, reason: 'err.road.water', tiles: tiles(m, ...ring), bad: tiles(m, ...ring) });
  });

  test('preview changes nothing and agrees with apply', () => {
    const fresh = () => { const m = testWorld('TZ..\nZZ..\n....'); road(m, [0, 2], [3, 2]); return { m, sim: simOn(m) }; };
    const { m, sim } = fresh();
    const h = sim.hash();
    for (const c of [place(m, SOLAR.id, 0, 0), place(m, PUMP.id, 3, 0), place(m, 'park', 0, 0), place(m, WIND.id, 0, 2)]) {
      const p = sim.preview(c);
      expect(sim.hash(), JSON.stringify(c)).toBe(h);
      expect(sim.takeDelta()).toBeNull();
      expect(sim.takeEvents()).toEqual([]);
      expect(fresh().sim.apply(c)).toEqual(p);
    }
  });
});

describe('bulldozing a facility', () => {
  test('a rectangle touching it removes it whole, refunds nothing; undo brings it back', () => {
    const m = testWorld('....\n....\n....\n....');
    const sim = simOn(m);
    sim.apply(place(m, COAL.id, 0, 0));
    const placed = hashWorld(m.w), money = sim.money;
    const id = facilities(sim)[0].id;
    expect(sim.query({ q: 'bulldozePlan', x0: m.x0 + 2, z0: m.z0 + 2, x1: m.x0 + 3, z1: m.z0 + 3 }).buildings).toEqual([id]);
    expect(sim.apply({ t: 'bulldoze', x0: m.x0 + 2, z0: m.z0 + 2, x1: m.x0 + 3, z1: m.z0 + 3 })).toEqual({ ok: true, cost: 0 });
    expect(sim.world.buildings.size).toBe(0);
    expect([...m.w.buildingAt].some((v) => v !== 0)).toBe(false);
    expect(sim.money).toBe(money);
    expect(sim.takeEvents()).toContainEqual({ t: 'building.removed', id, x: m.x0, z: m.z0 });
    sim.apply({ t: 'undo' });
    expect(hashWorld(m.w)).toBe(placed);
    expect(sim.money).toBe(money);
  });
});

describe('the city leaves facilities alone', () => {
  test('never abandons, levels, re-times or removes a facility over 20 game days, with or without a road', () => {
    const m = testWorld('......\n......\n......\n......');
    road(m, [0, 3], [5, 3]);
    const sim = simOn(m);
    sim.apply(place(m, WIND.id, 0, 2)); // beside the road
    sim.apply(place(m, TOWER.id, 5, 0)); // no road
    sim.apply(place(m, SOLAR.id, 2, 0)); // no road
    const before = facilities(sim).map((b) => ({ ...b }));
    expect(before).toHaveLength(3);
    sim.takeEvents();
    const events: SimEvent[] = [];
    for (let i = 0; i < 20 * TICKS_PER_DAY; i++) { sim.step(); events.push(...sim.takeEvents()); }
    expect(facilities(sim)).toEqual(before);
    expect(events.filter((e) => e.t.startsWith('building.'))).toEqual([]);
    for (const b of before) expect(sim.city.state.lives.has(b.id)).toBe(false);
  });

  test('losing its road re-links or unlinks it (never abandons) and notifies once per edit', () => {
    const m = testWorld('.....\n.....\n.....');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 0), to: m.idx(4, 0), mode: 'auto' });
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 2), to: m.idx(4, 2), mode: 'auto' });
    sim.apply(place(m, WIND.id, 1, 1));
    sim.apply(place(m, TOWER.id, 3, 1));
    const [wind, tower] = facilities(sim);
    expect(wind.access).toBe(roadKey(m.idx(1, 0), 0)); // front (N) first
    sim.takeEvents();
    sim.apply({ t: 'bulldoze', x0: m.x0, z0: m.z0, x1: m.x0 + 4, z1: m.z0 }); // the north road
    expect(sim.world.buildings.get(wind.id)).toMatchObject({ state: 'active', access: roadKey(m.idx(1, 2), 0) });
    expect(sim.takeEvents().filter((e) => e.t === 'notify')).toEqual([]);
    sim.apply({ t: 'bulldoze', x0: m.x0, z0: m.z0 + 2, x1: m.x0 + 4, z1: m.z0 + 2 }); // the south road
    expect(sim.world.buildings.get(wind.id)).toMatchObject({ state: 'active', access: -1 });
    expect(sim.world.buildings.get(tower.id)).toMatchObject({ state: 'active', access: -1 });
    expect(sim.takeEvents().filter((e) => e.t === 'notify'))
      .toEqual([{ t: 'notify', key: 'notify.facility.noRoad', params: { n: 2 }, level: 'warn', x: m.x0 + 1, z: m.z0 + 1 }]);
    sim.apply({ t: 'undo' });
    expect(sim.world.buildings.get(wind.id)!.access).toBe(roadKey(m.idx(1, 2), 0));
    expect(sim.takeEvents().filter((e) => e.t === 'notify')).toEqual([]);
  });
});

describe('saves with facilities', () => {
  function savedTown() {
    const m = testWorld('....\n....\n....');
    road(m, [0, 2], [3, 2]);
    const sim = simOn(m);
    sim.apply(place(m, SOLAR.id, 0, 0));
    sim.apply(place(m, WIND.id, 3, 1));
    return sim;
  }
  type State = { world: { buildings: Building[] }; city: { lives: { id: number }[] } };

  test('a save with facilities round-trips', () => {
    const sim = savedTown();
    const back = Sim.load(structuredClone(sim.save()));
    expect(back.hash()).toBe(sim.hash());
    expect(facilities(back)).toEqual(facilities(sim));
  });

  test('a facility with a wrong footprint, state, level or progress, an unknown def or city timers is corrupt', () => {
    const data = savedTown().save();
    const broken = (edit: (s: State) => void) => {
      const d = structuredClone(data);
      edit(d.state as State);
      return () => Sim.load(d);
    };
    const solar = (s: State) => s.world.buildings.find((b) => b.def === SOLAR.id)!;
    expect(broken((s) => { solar(s).w = 3; })).toThrow(/corrupt/i);
    expect(broken((s) => { solar(s).d = 1; })).toThrow(/corrupt/i);
    expect(broken((s) => { solar(s).state = 'building'; })).toThrow(/corrupt/i);
    expect(broken((s) => { solar(s).level = 2; })).toThrow(/corrupt/i);
    expect(broken((s) => { solar(s).progress = 0.5; })).toThrow(/corrupt/i);
    expect(broken((s) => { solar(s).def = 'power.fusion'; })).toThrow(/corrupt/i);
    const life = (id: number) => ({ id, start: 0, end: 0, levelSince: 0, noUtil: 0, lowSat: 0, lowJobs: 0, noGoods: 0, abandoned: 0 });
    expect(broken((s) => { s.city.lives.push(life(solar(s).id)); })).toThrow(/corrupt/i);
    expect(() => Sim.load(structuredClone(data))).not.toThrow();
  });
});
