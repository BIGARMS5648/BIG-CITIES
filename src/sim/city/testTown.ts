// Test support: small towns of homes and workplaces written directly into the world (active, with
// road access), for the household, trip and demand tests. Not used by the game.
import { Sim } from '../sim';
import { Rng } from '../rng';
import { World } from '../world';
import { Dir, PARCEL_COUNT, Zone, tileIdx, type Building } from '../types';
import type { Command } from '../protocol';
import { TICKS_PER_DAY } from '../clock';
import { BUILDING_BY_ID } from '../../content/buildings';
import { SimEnv } from '../simEnv';
import { lotTiles, relinkAccess } from './lots';
import type { TripSpec } from '../traffic/types';

/** SimEnv with power and water everywhere and land value 0 (no level-ups), so tests count fixed capacities. */
export class TownEnv extends SimEnv {
  override powered(): boolean { return true; }
  override watered(): boolean { return true; }
  override landValue(): number { return 0; }
}

/** A sandbox Sim on an empty, fully owned world, with TownEnv. */
export function emptySim(seed = 1): Sim {
  const w = World.empty();
  w.owned.fill(1, 0, PARCEL_COUNT);
  const sim = new Sim({ seed, preset: 'plains', sandbox: true }, { world: w, tick: 0, rng: new Rng(seed), speed: 1, money: 1e9 });
  sim.env = new TownEnv(sim);
  return sim;
}

export function apply(sim: Sim, c: Command): void {
  const r = sim.apply(c);
  if (!r.ok) throw new Error(`${JSON.stringify(c)}: ${r.reason}`);
}

export function street(sim: Sim, x0: number, z0: number, x1: number, z1: number, type: 'street' | 'oneway' = 'street'): void {
  apply(sim, { t: 'road.build', type, from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' });
}

/** Writes an active zone building `defId` with its lot's minimum corner at (x, z), facing `rot`; access re-linked to the road in front. */
export function place(sim: Sim, defId: string, x: number, z: number, rot: Dir): Building {
  const def = BUILDING_BY_ID.get(defId);
  if (!def) throw new Error(`unknown def ${defId}`);
  const b: Building = { id: sim.city.state.nextId++, def: defId, x, z, w: def.w, d: def.d, rot, level: def.level, state: 'active', progress: 1, access: -1 };
  b.access = relinkAccess(sim.world, b);
  if (b.access < 0) throw new Error(`no road in front of ${defId} at ${x},${z}`);
  sim.rec.setBuilding(b);
  for (const i of lotTiles(b)) sim.rec.setLayer('buildingAt', i, b.id);
  sim.city.flush();
  return sim.world.buildings.get(b.id)!;
}

export interface Town {
  sim: Sim;
  /** Home and workplace ids in placement order. */
  homes: number[];
  works: number[];
  /** Street z of the homes (A) and of the workplaces (B); x range of both. */
  za: number;
  zb: number;
  x0: number;
  x1: number;
}

export interface TownOptions {
  /** Number of homes (`homeDef`, default 1×1 with one household) along the north side of street A. */
  homes: number;
  /** Workplace defs, spread evenly along the south side of street B. */
  works: readonly string[];
  /** 1×1 commercial defs on the south side of street A (between the homes' street and B), spread evenly. */
  shops?: readonly string[];
  homeDef?: string;
  /** Distance between the two streets (default 10: nobody walks to work). */
  gap?: number;
  /** Streets between A and B every this many tiles (default 6), so traffic spreads. */
  connectEvery?: number;
  /** A street from the map edge (the outside connection) to the town (default true). */
  outside?: boolean;
  seed?: number;
  /** Fill every home with resident households right away (default true). */
  residents?: boolean;
}

/**
 * Street A (z = 20) with the homes on its north side, street B (z = 20 + gap) with the workplaces
 * on its south side, joined by streets every `connectEvery` tiles; the outside connection (when
 * asked) is a street from the map edge at x = 10 down to A.
 */
export function town(o: TownOptions): Town {
  const sim = emptySim(o.seed ?? 1);
  const x0 = 10, za = 20, zb = za + (o.gap ?? 10), every = o.connectEvery ?? 6;
  const homeDef = BUILDING_BY_ID.get(o.homeDef ?? 'res.low.1x1.1')!;
  const workDefs = o.works.map((id) => BUILDING_BY_ID.get(id) ?? (() => { throw new Error(`unknown def ${id}`); })());
  const workLen = workDefs.reduce((a, d) => a + d.w, 0);
  // Homes keep off the junctions with the connecting streets (spawning on a busy junction is slow).
  const homeLen = Math.ceil((o.homes * homeDef.w * every) / (every - homeDef.w)) + every;
  const len = Math.max(homeLen, workLen) + 2;
  const x1 = x0 + len;
  if (o.outside ?? true) {
    sim.world.entry = { idx: tileIdx(x0, 0), dir: Dir.S, length: 0 };
    street(sim, x0, 0, x0, za);
  }
  street(sim, x0, za, x1, za);
  street(sim, x0, zb, x1, zb);
  for (let x = x0; x < x1; x += every) street(sim, x, za, x, zb);
  street(sim, x1, za, x1, zb);
  const homes: number[] = [], works: number[] = [];
  for (let k = 0, hx = x0 + 1; k < o.homes; k++, hx += homeDef.w) {
    while (Math.floor((hx - x0) / every) !== Math.floor((hx + homeDef.w - 1 - x0) / every) || (hx - x0) % every === 0) hx++;
    homes.push(place(sim, homeDef.id, hx, za - homeDef.d, Dir.S).id);
  }
  // Workplaces spread evenly: the spare frontage is shared out between them.
  const spare = len - 1 - workLen;
  let x = x0 + 1;
  for (let k = 0; k < workDefs.length; k++) {
    works.push(place(sim, workDefs[k].id, x, zb + 1, Dir.N).id);
    x += workDefs[k].w + Math.floor(spare / workDefs.length);
  }
  // Shops between the connecting streets (x0 + every × k), evenly over the length.
  const shops = o.shops ?? [];
  const slots: number[] = [];
  for (let sx = x0 + 1; sx < x1; sx++) if ((sx - x0) % every !== 0) slots.push(sx);
  for (let k = 0; k < shops.length; k++) {
    const sx = slots[Math.floor(((k + 0.5) * slots.length) / shops.length)];
    works.push(place(sim, shops[k], sx, za + 1, Dir.N).id);
  }
  sim.history.clear();
  if (o.residents ?? true) {
    for (const id of homes) for (let n = BUILDING_BY_ID.get(sim.world.buildings.get(id)!.def)!.households; n > 0; n--) sim.population.addResident(id);
  }
  return { sim, homes, works, za, zb, x0, x1 };
}

/**
 * An empty zoned town that grows by itself: the outside connection down to street A (z = 20,
 * x 10–70), street B (z = 40) and streets between them every 20 tiles; low-density homes zoned
 * 4 deep on both sides of A, commerce 2 deep north of B and industry 2 deep south of B on its
 * western half. With TownEnv (power and water everywhere, land value 0) the zones hold about 210
 * households (about 300 workers) and 410 jobs, so growth, not the zoning, decides the balance.
 */
export function zonedTown(seed = 1): { sim: Sim; x0: number; x1: number; za: number; zb: number } {
  const sim = emptySim(seed);
  const x0 = 10, x1 = 70, za = 20, zb = 40;
  sim.world.entry = { idx: tileIdx(x0, 0), dir: Dir.S, length: 0 };
  street(sim, x0, 0, x0, za);
  street(sim, x0, za, x1, za);
  street(sim, x0, zb, x1, zb);
  for (let x = x0; x <= x1; x += 20) street(sim, x, za, x, zb);
  apply(sim, { t: 'zone.paint', zone: Zone.ResLow, x0: x0 + 1, z0: za - 4, x1: x1 - 1, z1: za - 1 });
  apply(sim, { t: 'zone.paint', zone: Zone.ResLow, x0: x0 + 1, z0: za + 1, x1: x1 - 1, z1: za + 4 });
  apply(sim, { t: 'zone.paint', zone: Zone.ComLow, x0: x0 + 1, z0: zb - 2, x1: x0 + 29, z1: zb - 1 });
  apply(sim, { t: 'zone.paint', zone: Zone.Industry, x0: x0 + 1, z0: zb + 1, x1: x0 + 29, z1: zb + 2 });
  sim.history.clear();
  return { sim, x0, x1, za, zb };
}

/** Steps until the clock shows `minute` of `day` (it must lie ahead). */
export function runTo(sim: Sim, day: number, minute: number): void {
  const target = (day - 1) * TICKS_PER_DAY + minute * 4 - 8 * 60 * 4;
  if (target < sim.clock.tick) throw new Error(`runTo: day ${day} ${minute} is in the past`);
  while (sim.clock.tick < target) sim.step();
}

/** Every successful spawn (and its result) from now on. */
export function recordSpawns(sim: Sim): { spec: TripSpec; id: number }[] {
  const seen: { spec: TripSpec; id: number }[] = [];
  const t = sim.traffic;
  const spawn = t.spawn.bind(t);
  t.spawn = (spec: TripSpec) => {
    const id = spawn(spec);
    if (id >= 0) seen.push({ spec, id });
    return id;
  };
  return seen;
}
