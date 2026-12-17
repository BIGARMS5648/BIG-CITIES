// Power and water supply (design sheet §E, Task 18 rulings 5–7): networks of road pieces, the
// served set when output is short (far buildings first), the lazy cache, notifications, saves.
import { describe, expect, test } from 'vitest';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import type { Command, SimEvent } from '../protocol';
import { Dir, Zone, roadKey, tileIdx, type Building } from '../types';
import { testWorld, type TestMap } from '../roads/testWorld';
import { lotTiles } from '../city/lots';
import { BUILDING_BY_ID } from '../../content/buildings';
import { UTILITY_KINDS } from '../../content/facilities';
import { Utilities } from './utilities';
import { World } from '../world';
import { DeltaRecorder } from '../delta';
import { commitRoad, planRoad } from '../roads/placement';
import { PARCEL_COUNT } from '../types';
import { LoadMeter } from '../../testing/perfGuard';
import { isFacility } from './facilities';

const simOn = (m: TestMap, money = 1_000_000, sandbox = true) =>
  new Sim({ seed: 0, preset: 'plains', sandbox }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money });
const blank = (w: number, h: number) => Array.from({ length: h }, () => '.'.repeat(w)).join('\n');
const ok = (sim: Sim, c: Command) => expect(sim.apply(c), JSON.stringify(c)).toMatchObject({ ok: true });
const street = (sim: Sim, m: TestMap, from: [number, number], to: [number, number]) =>
  ok(sim, { t: 'road.build', type: 'street', from: m.idx(...from), to: m.idx(...to), mode: 'auto' });
const facility = (sim: Sim, m: TestMap, def: string, x: number, z: number, rot = Dir.N) => {
  ok(sim, { t: 'place', def, x: m.x0 + x, z: m.z0 + z, rot });
  return [...sim.world.buildings.values()].at(-1)!;
};
/** Writes an active zone building (def `defId`) at map-local (x, z) facing `rot`, fed by the piece at map-local `road` (or none). */
function house(sim: Sim, m: TestMap, defId: string, x: number, z: number, rot: Dir, road: [number, number] | null, state: Building['state'] = 'active'): Building {
  const def = BUILDING_BY_ID.get(defId)!;
  const b: Building = {
    id: sim.city.state.nextId++, def: defId, x: m.x0 + x, z: m.z0 + z, w: def.w, d: def.d, rot, level: def.level, state,
    progress: state === 'building' ? 0 : 1, access: road ? roadKey(m.idx(...road), 0) : -1,
  };
  sim.rec.setBuilding(b);
  for (const i of lotTiles(b)) sim.rec.setLayer('buildingAt', i, b.id);
  sim.city.flush();
  return b;
}
const zoneBuildings = (sim: Sim) => [...sim.world.buildings.values()].filter((b) => !isFacility(b));
/** Ids of zone buildings with `kind`, ascending. */
const supplied = (sim: Sim, kind: 'power' | 'water') =>
  zoneBuildings(sim).filter((b) => (kind === 'power' ? sim.utilities.powered(b.id) : sim.utilities.watered(b.id))).map((b) => b.id).sort((a, b) => a - b);
/** Every answer of `u` for every building of the world. */
const answers = (sim: Sim, u: Utilities): unknown[] => [
  ...[...sim.world.buildings.keys()].sort((a, b) => a - b).map((id) => [id, u.powered(id), u.watered(id)]),
  ...UTILITY_KINDS.map((k) => [k, u.totals(k)]),
];
/** The cached answers equal a from-scratch computation on the same world. */
const expectFresh = (sim: Sim) => expect(answers(sim, sim.utilities)).toEqual(answers(sim, new Utilities(sim.world)));

describe('supply over road networks', () => {
  test('only road-connected buildings get power', () => {
    const m = testWorld(blank(10, 5));
    const sim = simOn(m);
    street(sim, m, [0, 1], [5, 1]);
    street(sim, m, [7, 1], [9, 1]); // another network
    facility(sim, m, 'power.wind', 0, 0);
    const near = house(sim, m, 'res.low.1x1.1', 3, 2, Dir.N, [3, 1]);
    const apart = house(sim, m, 'res.low.1x1.1', 8, 2, Dir.N, [8, 1]);
    const none = house(sim, m, 'res.low.1x1.1', 3, 4, Dir.N, null);
    expect(sim.utilities.powered(near.id)).toBe(true);
    expect(sim.utilities.powered(apart.id)).toBe(false);
    expect(sim.utilities.powered(none.id)).toBe(false);
    expect(sim.utilities.watered(near.id)).toBe(false); // no water facility
    expect(sim.utilities.totals('power')).toEqual({ made: 40, demand: 3, served: 1, cut: 2, facilities: 1, upkeepWeekly: 30 });
    expect(sim.stats().power).toEqual({ made: 40, used: 3 });
    expect(sim.query({ q: 'utilities' })).toEqual({ power: sim.utilities.totals('power'), water: sim.utilities.totals('water') });
  });

  test('when demand exceeds output the far buildings are cut first, strictly; one more turbine restores everyone', () => {
    const m = testWorld(blank(14, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [13, 1]);
    facility(sim, m, 'power.wind', 0, 0); // feeds (0,1): a house at column k is k hops away
    const near = [1, 2, 3, 4, 5, 6, 7, 8].map((x) => house(sim, m, 'res.high.1x1.1', x, 2, Dir.N, [x, 1])); // 4 each: 32
    const tieLow = house(sim, m, 'res.high.1x1.1', 9, 2, Dir.N, [9, 1]); // 4 → 36 used, 4 left
    const tieHigh = house(sim, m, 'res.high.1x1.2', 9, 0, Dir.S, [9, 1]); // same distance, higher id: needs 6 > 4 → cut
    const small = house(sim, m, 'res.low.1x1.1', 11, 2, Dir.N, [11, 1]); // needs 1, would fit, but it is farther: cut
    expect(supplied(sim, 'power')).toEqual([...near, tieLow].map((b) => b.id));
    expect(sim.utilities.totals('power')).toMatchObject({ made: 40, demand: 43, served: 9, cut: 2 });
    expect(sim.utilities.powered(tieHigh.id)).toBe(false);
    expect(sim.utilities.powered(small.id)).toBe(false);
    facility(sim, m, 'power.wind', 13, 0);
    expect(supplied(sim, 'power')).toHaveLength(11);
    expect(sim.utilities.totals('power')).toMatchObject({ made: 80, demand: 43, served: 11, cut: 0 });
  });

  test('distance is counted in road hops from the nearest facility of the kind', () => {
    const m = testWorld(blank(14, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [13, 1]);
    facility(sim, m, 'power.wind', 13, 0); // feeds (13,1), the east end
    const west = house(sim, m, 'res.high.1x1.3', 1, 2, Dir.N, [1, 1]); // 9 each, 12 hops
    const far = house(sim, m, 'res.high.1x1.3', 2, 2, Dir.N, [2, 1]); // 11 hops
    const mid = house(sim, m, 'res.high.1x1.3', 6, 2, Dir.N, [6, 1]); // 7 hops
    const mid2 = house(sim, m, 'res.high.1x1.3', 7, 2, Dir.N, [7, 1]); // 6 hops
    const east = house(sim, m, 'res.high.1x1.3', 11, 2, Dir.N, [11, 1]); // 2 hops
    // 9 + 9 + 9 + 9 = 36 served from the east; the westernmost (45 > 40) is cut although its id is lowest.
    expect(supplied(sim, 'power')).toEqual([far, mid, mid2, east].map((b) => b.id));
    expect(sim.utilities.powered(west.id)).toBe(false);
  });

  test('wind at terrain level 3 makes 1.3× the output of level 0', () => {
    const low = testWorld(blank(4, 3));
    const lowSim = simOn(low);
    street(lowSim, low, [0, 1], [3, 1]);
    facility(lowSim, low, 'power.wind', 1, 0);
    const high = testWorld('3333\n3333\n3333');
    const highSim = simOn(high);
    street(highSim, high, [0, 1], [3, 1]);
    facility(highSim, high, 'power.wind', 1, 0);
    expect(lowSim.utilities.totals('power').made).toBe(40);
    expect(highSim.utilities.totals('power').made).toBeCloseTo(1.3 * 40, 10);
  });

  test('two networks: surplus in one does not serve the other; one joining tile does; cutting it separates them again', () => {
    const m = testWorld(blank(13, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [5, 1]);
    street(sim, m, [7, 1], [12, 1]);
    facility(sim, m, 'water.tower', 0, 0); // 120 water, west network only
    const west = house(sim, m, 'res.low.1x1.1', 2, 2, Dir.N, [2, 1]);
    const east = house(sim, m, 'res.low.1x1.1', 9, 2, Dir.N, [9, 1]);
    expect(supplied(sim, 'water')).toEqual([west.id]);
    street(sim, m, [5, 1], [7, 1]); // fills (6,1)
    expect(supplied(sim, 'water')).toEqual([west.id, east.id]);
    expectFresh(sim);
    ok(sim, { t: 'bulldoze', x0: m.x0 + 6, z0: m.z0 + 1, x1: m.x0 + 6, z1: m.z0 + 1 });
    expect(supplied(sim, 'water')).toEqual([west.id]);
    expectFresh(sim);
  });

  test('bridges, ramps and highways carry utilities', () => {
    const m = testWorld('......\n......\n~~~~~~\n~~~~~~\n......\n......');
    const sim = simOn(m);
    street(sim, m, [1, 0], [1, 5]); // a bridge across the lake
    facility(sim, m, 'water.tower', 0, 0, Dir.E);
    const south = house(sim, m, 'res.low.1x1.1', 2, 5, Dir.W, [1, 5]);
    expect(sim.utilities.watered(south.id)).toBe(true);
  });

  test('a facility without road access makes nothing; a road beside it links it; bulldozing unlinks it; undo links it again', () => {
    const m = testWorld(blank(6, 4));
    const sim = simOn(m);
    street(sim, m, [0, 2], [5, 2]);
    const tower = facility(sim, m, 'water.tower', 3, 0);
    const home = house(sim, m, 'res.low.1x1.1', 0, 3, Dir.N, [0, 2]);
    expect(sim.utilities.watered(home.id)).toBe(false);
    expect(sim.utilities.totals('water')).toMatchObject({ made: 0, facilities: 1, upkeepWeekly: 45 });
    street(sim, m, [3, 1], [3, 2]); // reaches the tower's south side
    expect(sim.world.buildings.get(tower.id)!.access).toBe(roadKey(m.idx(3, 1), 0));
    expect(sim.utilities.watered(home.id)).toBe(true);
    expect(sim.utilities.totals('water').made).toBe(120);
    sim.takeEvents();
    ok(sim, { t: 'bulldoze', x0: m.x0 + 3, z0: m.z0 + 1, x1: m.x0 + 3, z1: m.z0 + 1 });
    expect(sim.takeEvents().filter((e) => e.t === 'notify').map((e) => (e as { key: string }).key)).toEqual(['notify.facility.noRoad']);
    expect(sim.utilities.watered(home.id)).toBe(false);
    ok(sim, { t: 'undo' });
    expect(sim.utilities.watered(home.id)).toBe(true);
    expectFresh(sim);
  });

  test('buildings without demand now: served when the network has the spare output; facilities and unknown ids never', () => {
    const m = testWorld(blank(8, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [7, 1]);
    const wind = facility(sim, m, 'power.wind', 0, 0); // 40
    const big = house(sim, m, 'res.high.1x1.3', 1, 2, Dir.N, [1, 1]); // 9 → 31 spare
    const site = house(sim, m, 'res.high.1x2.1', 2, 2, Dir.N, [2, 1], 'building'); // will need 8
    const ruin = house(sim, m, 'res.high.2x2.2', 4, 2, Dir.N, [4, 1], 'abandoned'); // re-occupied at level 1: 18
    const remote = house(sim, m, 'res.low.1x1.1', 7, 3, Dir.N, null, 'building');
    expect(sim.utilities.totals('power')).toMatchObject({ demand: 9, cut: 0 }); // no demand while not active
    expect(sim.utilities.powered(site.id)).toBe(true);
    expect(sim.utilities.powered(ruin.id)).toBe(true);
    expect(sim.utilities.powered(remote.id)).toBe(false);
    for (const x of [6, 7]) house(sim, m, 'res.high.1x1.3', x, 2, Dir.N, [x, 1]); // 27 used, 13 spare: the ruin (18) no longer fits
    expect(sim.utilities.powered(site.id)).toBe(true);
    expect(sim.utilities.powered(ruin.id)).toBe(false);
    expect(sim.utilities.powered(wind.id)).toBe(false);
    expect(sim.utilities.powered(9999)).toBe(false);
    expect(sim.utilities.powered(big.id)).toBe(true);
  });

  test('a building without demand asks for the level-1 demand it would have on re-occupation', () => {
    const m = testWorld(blank(8, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [7, 1]);
    facility(sim, m, 'power.wind', 0, 0); // 40
    for (const x of [1, 2, 3, 4]) house(sim, m, 'res.high.1x1.3', x, 2, Dir.N, [x, 1]); // 36: 4 spare
    const ruin = house(sim, m, 'res.high.1x1.3', 5, 2, Dir.N, [5, 1], 'abandoned'); // 9 at level 3, 4 at level 1
    expect(sim.utilities.powered(ruin.id)).toBe(true);
    house(sim, m, 'res.low.1x1.1', 6, 2, Dir.N, [6, 1]); // 1 more: 3 spare
    expect(sim.utilities.powered(ruin.id)).toBe(false);
  });

  test('an abandoned building is served through the road the city would re-link it to, and is re-occupied', () => {
    const m = testWorld(blank(6, 3));
    const sim = simOn(m);
    street(sim, m, [0, 1], [5, 1]);
    facility(sim, m, 'power.wind', 4, 0);
    facility(sim, m, 'water.tower', 5, 0);
    const home = house(sim, m, 'res.low.2x1.1', 0, 0, Dir.S, [0, 1]); // front row (0,0)–(1,0), fed by (0,1)
    ok(sim, { t: 'bulldoze', x0: m.x0, z0: m.z0 + 1, x1: m.x0 + 1, z1: m.z0 + 1 });
    expect(sim.world.buildings.get(home.id)).toMatchObject({ state: 'abandoned', access: roadKey(m.idx(0, 1), 0) });
    street(sim, m, [1, 1], [2, 1]); // a road in front of the second front tile only
    expect(sim.world.roads.has(roadKey(m.idx(0, 1), 0))).toBe(false);
    expect(sim.utilities.powered(home.id)).toBe(true);
    expect(sim.utilities.watered(home.id)).toBe(true);
    for (let day = 0; day < 9 && sim.world.buildings.get(home.id)?.state !== 'active'; day++) {
      for (let i = 0; i < TICKS_PER_DAY; i++) sim.step();
    }
    expect(sim.world.buildings.get(home.id)).toMatchObject({ state: 'active', def: 'res.low.2x1.1', access: roadKey(m.idx(1, 1), 0) });
    expect(sim.utilities.powered(home.id)).toBe(true);
  });

  test('the service-budget factor scales output', () => {
    const m = testWorld(blank(6, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [5, 1]);
    facility(sim, m, 'power.wind', 0, 0);
    const homes = [1, 2, 3, 4].map((x) => house(sim, m, 'res.high.1x1.3', x, 2, Dir.N, [x, 1])); // 36
    expect(supplied(sim, 'power')).toHaveLength(4);
    sim.utilities.setFactor('power', 0.75); // 30
    expect(sim.utilities.totals('power').made).toBe(30);
    expect(supplied(sim, 'power')).toEqual(homes.slice(0, 3).map((b) => b.id));
    sim.utilities.setFactor('water', 0.5);
    expect(sim.utilities.totals('power').made).toBe(30);
  });
});

describe('the cache', () => {
  test('a read with nothing changed recomputes nothing; construction progress does not invalidate; a state change does', () => {
    const m = testWorld(blank(6, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [5, 1]);
    facility(sim, m, 'power.wind', 0, 0);
    const site = house(sim, m, 'res.low.1x1.1', 2, 2, Dir.N, [2, 1], 'building');
    sim.utilities.totals('power');
    const n = sim.utilities.recomputes;
    for (let i = 0; i < 5; i++) { sim.utilities.powered(site.id); sim.utilities.totals('water'); }
    sim.rec.setBuilding({ ...sim.world.buildings.get(site.id)!, progress: 0.5 });
    sim.utilities.powered(site.id);
    expect(sim.utilities.recomputes).toBe(n);
    sim.rec.setBuilding({ ...sim.world.buildings.get(site.id)!, state: 'active', progress: 1 });
    expect(sim.utilities.totals('power').demand).toBe(1);
    expect(sim.utilities.recomputes).toBe(n + 1);
    sim.rec.setRoad({ ...sim.world.roads.get(roadKey(m.idx(3, 1), 0))!, ctrl: 0 }); // nothing that matters changed
    sim.rec.setLayer('zone', m.idx(5, 3), Zone.ResLow);
    sim.utilities.totals('power');
    expect(sim.utilities.recomputes).toBe(n + 1);
    // A piece deleted on its own (no neighbour rewritten) still splits the network.
    expect(sim.utilities.powered(site.id)).toBe(true);
    sim.rec.delRoad(roadKey(m.idx(1, 1), 0));
    expect(sim.utilities.powered(site.id)).toBe(false);
    expectFresh(sim);
  });
});

describe('shortage notifications', () => {
  test('checked once per game hour: when cut goes from 0 to more, once per game day per kind; reads never emit', () => {
    const m = testWorld(blank(8, 4));
    const sim = simOn(m);
    street(sim, m, [0, 1], [7, 1]);
    facility(sim, m, 'power.wind', 0, 0);
    facility(sim, m, 'water.tower', 7, 0);
    for (const x of [1, 2, 3, 4]) house(sim, m, 'res.high.1x1.3', x, 2, Dir.N, [x, 1]); // 36 of 40
    const events: { tick: number; e: SimEvent }[] = [];
    const run = (ticks: number) => { for (let i = 0; i < ticks; i++) { sim.step(); for (const e of sim.takeEvents()) events.push({ tick: sim.clock.tick, e }); } };
    const toHour = () => run(TICKS_PER_HOUR - (sim.clock.tick % TICKS_PER_HOUR));
    const shorts = () => events.filter(({ e }) => e.t === 'notify' && e.key.endsWith('.short'));
    toHour();
    expect(shorts()).toEqual([]);
    const extra = house(sim, m, 'res.high.1x1.3', 5, 2, Dir.N, [5, 1]); // 45 > 40: the farthest is cut
    expect(sim.utilities.totals('power').cut).toBe(1);
    expect(sim.takeEvents()).toEqual([]); // a read never emits
    run(TICKS_PER_HOUR - 1);
    expect(shorts()).toEqual([]); // not before the hour
    run(1);
    expect(shorts()).toEqual([{ tick: sim.clock.tick, e: { t: 'notify', key: 'notify.power.short', params: { n: 1 }, level: 'warn', x: extra.x, z: extra.z } }]);
    expect(sim.clock.tick % TICKS_PER_HOUR).toBe(0);
    // Back to 0 at one check and short again at the next, the same day: no second notification.
    sim.utilities.setFactor('power', 2);
    run(TICKS_PER_HOUR);
    sim.utilities.setFactor('power', 1);
    run(TICKS_PER_HOUR);
    expect(shorts()).toHaveLength(1);
    // A cut that comes and goes between two checks is not seen.
    sim.utilities.setFactor('power', 2);
    run(TICKS_PER_DAY);
    sim.utilities.setFactor('power', 1);
    run(TICKS_PER_HOUR / 2);
    sim.utilities.setFactor('power', 2);
    run(TICKS_PER_HOUR);
    expect(shorts()).toHaveLength(1);
    // The next day it may notify again.
    sim.utilities.setFactor('power', 1);
    run(TICKS_PER_HOUR);
    expect(shorts()).toHaveLength(2);
  });
});

/**
 * A town on an 20×6 drawing: a street on row 2, low-density homes on rows 0–1 and shops on rows 3–4
 * (columns 1–15), a turbine too weak for all of it and a water tower. Columns 16–19 stay free.
 */
function town(): { sim: Sim; m: TestMap } {
  const m = testWorld(blank(20, 6));
  const sim = simOn(m);
  street(sim, m, [0, 2], [19, 2]);
  ok(sim, { t: 'zone.paint', zone: Zone.ResLow, x0: m.x0 + 1, z0: m.z0, x1: m.x0 + 15, z1: m.z0 + 1 });
  ok(sim, { t: 'zone.paint', zone: Zone.ComLow, x0: m.x0 + 1, z0: m.z0 + 3, x1: m.x0 + 15, z1: m.z0 + 4 });
  facility(sim, m, 'power.wind', 0, 1);
  facility(sim, m, 'water.tower', 0, 3);
  return { sim, m };
}

describe('notifications are part of the deterministic output', () => {
  /** A sim driven in lockstep: its events stamped with their tick, optionally reading stats() after every tick. */
  interface Actor { sim: Sim; events: string[]; readStats: boolean }
  function drive(actors: Actor[], plan: ReadonlyMap<number, Command>, until: number, onTick?: (tick: number) => void): void {
    const lead = actors[0].sim;
    while (lead.clock.tick < until) {
      const cmd = plan.get(lead.clock.tick);
      for (const a of actors) {
        if (cmd) a.sim.apply(cmd);
        a.sim.step();
        for (const e of a.sim.takeEvents()) a.events.push(`${a.sim.clock.tick} ${JSON.stringify(e)}`);
        if (a.readStats) a.sim.stats();
      }
      onTick?.(lead.clock.tick);
    }
  }
  const shortsOf = (events: string[]) => events.filter((e) => e.includes('.short"'));

  test('the same commands give the same events on the same ticks, whatever the host reads; a loaded game notifies like the saved one', () => {
    const a = town(), b = town();
    const m = a.m;
    // Coal (600) ends the shortage of the growing town; bulldozing it starts it again a day later.
    const coal: Command = { t: 'place', def: 'power.coal', x: m.x0 + 16, z: m.z0 - 1, rot: Dir.S };
    const plan = new Map<number, Command>([
      [Math.round(1.5 * TICKS_PER_DAY) + 7, coal],
      [Math.round(2.6 * TICKS_PER_DAY) + 3, { t: 'bulldoze', x0: m.x0 + 16, z0: m.z0, x1: m.x0 + 16, z1: m.z0 }],
    ]);
    const quiet: Actor = { sim: a.sim, events: [], readStats: false };
    const reader: Actor = { sim: b.sim, events: [], readStats: true };
    const actors = [quiet, reader];
    // Saves: one before any shortage, one shortly after each of the first two notifications.
    const loaded: { from: number; actor: Actor }[] = [];
    const saveAt = new Set([101]);
    let seen = 0;
    drive(actors, plan, Math.round(3.8 * TICKS_PER_DAY), (tick) => {
      const n = shortsOf(quiet.events).length;
      if (n > seen) { seen = n; saveAt.add(tick + 13); }
      if (saveAt.has(tick)) {
        const actor: Actor = { sim: Sim.load(structuredClone(quiet.sim.save())), events: [], readStats: tick % 2 === 0 };
        loaded.push({ from: quiet.events.length, actor });
        actors.push(actor);
      }
    });
    const shorts = shortsOf(quiet.events);
    expect(shorts.length).toBeGreaterThanOrEqual(2); // started, ended (coal), started again
    expect(shorts.some((e) => e.includes('notify.power.short'))).toBe(true);
    expect(reader.events).toEqual(quiet.events);
    expect(loaded).toHaveLength(3);
    for (const { from, actor } of loaded) expect(actor.events).toEqual(quiet.events.slice(from));
  }, 120_000);
});

describe('saves', () => {
  test('a loaded game answers exactly like the saved one, and has the same hash days later', () => {
    const a = town().sim;
    for (let i = 0; i < TICKS_PER_DAY; i++) a.step();
    expect(zoneBuildings(a).length).toBeGreaterThan(4);
    expect(a.utilities.totals('power').cut).toBeGreaterThan(0); // the test needs a short network
    const b = Sim.load(structuredClone(a.save()));
    expect(answers(b, b.utilities)).toEqual(answers(a, a.utilities));
    const c = Sim.load(structuredClone(a.save()));
    for (let i = 0; i < 3 * TICKS_PER_DAY; i++) { a.step(); c.step(); }
    for (let i = 0; i < 3 * TICKS_PER_DAY; i++) b.step();
    expect(c.hash()).toBe(a.hash());
    expect(b.hash()).toBe(a.hash());
    const reloaded = Sim.load(structuredClone(b.save()));
    for (let i = 0; i < TICKS_PER_DAY; i++) { a.step(); reloaded.step(); }
    expect(reloaded.hash()).toBe(a.hash());
  });

  test('the notification memory is saved; a damaged one is corrupt, a missing one gets the new-game default', () => {
    const data = town().sim.save();
    type St = { utilities?: unknown };
    const withMemory = (u: unknown) => { const d = structuredClone(data); (d.state as St).utilities = u; return d; };
    expect((data.state as St).utilities).toEqual({ lastCut: [0, 0], lastNotifyDay: [-1, -1] });
    for (const bad of [{ lastCut: [0], lastNotifyDay: [-1, -1] }, { lastCut: [0, -1], lastNotifyDay: [-1, -1] }, { lastCut: [0, 0], lastNotifyDay: [1.5, -1] }, 7]) {
      expect(() => Sim.load(withMemory(bad)), JSON.stringify(bad)).toThrow(/corrupt/i);
    }
    expect(Sim.load(withMemory(undefined)).utilities.memory()).toEqual({ lastCut: [0, 0], lastNotifyDay: [-1, -1] });
  });
});

describe('random edits', () => {
  test('place / bulldoze / road build / undo / redo / ticks never throw, keep buildingAt consistent and the cache fresh', () => {
    const W = 14, H = 10;
    const m = testWorld(blank(W, H));
    m.w.water[m.idx(0, 0)] = 3; m.w.water[m.idx(1, 0)] = 3; // a pond for pumps
    for (let x = 6; x < 10; x++) m.w.height[m.idx(x, 8)] = 1;
    const sim = simOn(m, 200_000, false);
    const rng = new Rng(99);
    const defs = ['power.wind', 'power.solar', 'power.coal', 'water.pump', 'water.tower'];
    const legal = new Set(['err.place.outOfMap', 'err.place.unowned', 'err.place.water', 'err.place.uneven', 'err.place.occupied',
      'err.place.needsWater', 'err.noMoney', 'err.undo.empty', 'err.redo.empty', 'err.undo.stale', 'err.bulldoze.empty', 'err.bulldoze.anchored']);
    const pick = (n: number) => rng.int(n);
    const xz = () => [m.x0 + pick(W), m.z0 + pick(H)];
    for (let step = 0; step < 400; step++) {
      const r = pick(100);
      let c: Command;
      if (r < 30) { const [x, z] = xz(); c = { t: 'place', def: defs[pick(defs.length)], x, z, rot: pick(4) as Dir }; }
      else if (r < 50) {
        const [x, z] = xz();
        c = pick(2) ? { t: 'road.build', type: 'street', from: tileIdx(x, z), to: tileIdx(m.x0 + pick(W), z), mode: 'auto' }
          : { t: 'road.build', type: 'street', from: tileIdx(x, z), to: tileIdx(x, m.z0 + pick(H)), mode: 'auto' };
      } else if (r < 60) { const [x, z] = xz(); c = { t: 'bulldoze', x0: x, z0: z, x1: x + pick(3), z1: z + pick(3) }; }
      else if (r < 68) c = { t: 'zone.paint', zone: Zone.ResLow, x0: m.x0, z0: m.z0, x1: m.x0 + W - 1, z1: m.z0 + H - 1 };
      else if (r < 80) c = { t: 'undo' };
      else if (r < 88) c = { t: 'redo' };
      else c = { t: 'speed', speed: 1 };
      const res = sim.apply(c);
      if (!res.ok && c.t !== 'zone.paint' && c.t !== 'road.build') expect(legal.has(res.reason!), `${JSON.stringify(c)} → ${res.reason}`).toBe(true);
      if (r >= 88) for (let i = 0; i < 1 + pick(300); i++) sim.step();
      // buildingAt matches world.buildings exactly.
      const expected = new Int32Array(m.w.buildingAt.length);
      for (const b of m.w.buildings.values()) for (const i of lotTiles(b)) { expect(expected[i], `overlap at ${i}`).toBe(0); expected[i] = b.id; }
      expect(m.w.buildingAt).toEqual(expected);
      expectFresh(sim);
    }
    expect([...m.w.buildings.values()].some(isFacility)).toBe(true);
  }, 120_000);
});

describe('performance', () => {
  // Numbers: UTIL_PERF=1 npx vitest run src/sim/services/utilities.test.ts -t performance
  test('recompute on 3,000 road pieces + 2,000 buildings + 12 facilities < 6 ms; reads with nothing changed recompute nothing', () => {
    const w = World.empty();
    w.owned.fill(1, 0, PARCEL_COUNT);
    const rec = new DeltaRecorder(w);
    const build = (from: number, to: number) => {
      const plan = planRoad(w, { t: 'road.build', type: 'street', from, to, mode: 'auto' });
      expect(plan.ok, plan.reason).toBe(true);
      commitRoad(w, rec, plan);
    };
    // 24 streets of 116 tiles (rows 4, 12, …), joined by 4 avenues: about 3,000 pieces, 4 networks.
    for (let r = 0; r < 24; r++) build(tileIdx(2, 4 + 8 * r), tileIdx(117, 4 + 8 * r));
    for (const x of [2, 40, 80, 117]) for (let r = 0; r < 23; r += 6) build(tileIdx(x, 4 + 8 * r), tileIdx(x, 4 + 8 * Math.min(r + 5, 23)));
    expect(w.roads.size).toBeGreaterThanOrEqual(3_000);
    let id = 1;
    const add = (b: Omit<Building, 'id'>) => {
      const nb = { ...b, id: id++ };
      rec.setBuilding(nb);
      for (const i of lotTiles(nb)) rec.setLayer('buildingAt', i, nb.id);
    };
    // 2,000 houses (4 households each) on both sides of the streets, 12 turbines: far too little power, so every network is sorted.
    for (let r = 0; r < 24 && id <= 2_000; r++) {
      const z = 4 + 8 * r;
      for (let x = 3; x <= 116 && id <= 2_000; x++) {
        if ([40, 80].includes(x)) continue;
        for (const [dz, rot] of [[-1, Dir.S], [1, Dir.N]] as const) {
          if (id > 2_000) break;
          add({ def: 'res.high.1x1.1', x, z: z + dz, w: 1, d: 1, rot, level: 1, state: 'active', progress: 1, access: roadKey(tileIdx(x, z), 0) });
        }
      }
    }
    for (let k = 0; k < 12; k++) {
      const z = 4 + 8 * (2 * k);
      add({ def: 'power.wind', x: 1, z, w: 1, d: 1, rot: Dir.E, level: 1, state: 'active', progress: 1, access: roadKey(tileIdx(2, z), 0) });
    }
    expect(w.buildings.size).toBe(2_012);
    const u = new Utilities(w);
    const runs: number[] = [];
    const load = new LoadMeter();
    for (let i = 0; i < 9; i++) {
      load.sample();
      u.invalidate();
      const t = performance.now();
      u.totals('power');
      runs.push(performance.now() - t);
    }
    load.sample();
    const ms = [...runs].sort((a, b) => a - b)[runs.length >> 1];
    expect(u.totals('power')).toMatchObject({ made: 480, cut: expect.any(Number) });
    expect(u.totals('power').cut).toBeGreaterThan(1_000);
    const n = u.recomputes;
    for (let i = 0; i < 10_000; i++) u.powered(1 + (i % 2_000));
    expect(u.recomputes).toBe(n);
    if (process.env.UTIL_PERF) process.stdout.write(`utilities recompute ${JSON.stringify({ pieces: w.roads.size, ms: +ms.toFixed(3), factor: +load.factor().toFixed(2) })}\n`);
    expect(ms).toBeLessThanOrEqual(6 * load.factor());
  }, 60_000);
});
