// Zone buildings over their life: construction, daily level-up and abandonment checks,
// re-occupation and removal (design sheet §B), plus the saved per-building timers (CityState).
// Every world write goes through the recorder; every threshold comes from src/content/zones.ts.
import type { DeltaRecorder } from '../delta';
import type { SimEvent } from '../protocol';
import type { World } from '../world';
import { Rng } from '../rng';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import { Zone, type Building } from '../types';
import { BUILDING_BY_ID, buildingDefId, type BuildingDef } from '../../content/buildings';
import { ABANDON, GROWTH, KIND_OF_ZONE, LEVEL_UP, ZONE_KINDS, type ZoneKind } from '../../content/zones';
import type { CityEnv } from './env';
import { accessValid, lotTiles, relinkAccess, type Lot } from './lots';

/** Timers of one building (saved). Day counters count consecutive daily checks. */
export interface BuildingLife {
  id: number;
  /** Construction start and end tick. */
  start: number;
  end: number;
  /** Tick the building reached its current level (or was re-occupied). */
  levelSince: number;
  /** Consecutive days without power or water / with low satisfaction / few jobs filled / no goods. */
  noUtil: number;
  lowSat: number;
  lowJobs: number;
  noGoods: number;
  /** Days spent abandoned. */
  abandoned: number;
}

/** CityState as plain data (the `city` section of a save). */
export interface CitySave {
  /** Id of the next building (ids are never reused). */
  nextId: number;
  /** State of the city's own random stream. */
  rng: number[];
  /** Growth cursor (tile index) per zone kind, in ZONE_KINDS order. */
  cursors: number[];
  /** Level-ups left today. */
  levelUps: number;
  /** Timers of every building in the world, in the world's building order. */
  lives: BuildingLife[];
}

const newLife = (id: number, tick: number): BuildingLife =>
  ({ id, start: tick, end: tick, levelSince: tick, noUtil: 0, lowSat: 0, lowJobs: 0, noGoods: 0, abandoned: 0 });

/** The saved city state: timers per building, growth cursors, the city's rng stream. */
export class CityState {
  nextId = 1;
  rng: Rng;
  cursors = ZONE_KINDS.map(() => 0);
  levelUps = 0;
  readonly lives = new Map<number, BuildingLife>();
  /**
   * Timers of buildings that left the world through an edit (bulldoze, undo, redo), so an undo that
   * brings one back restores its timers. Not saved and not hashed, like the undo history.
   */
  readonly removed = new Map<number, BuildingLife>();

  constructor(rng: Rng) {
    this.rng = rng;
  }

  static from(s: CitySave): CityState {
    const st = new CityState(Rng.from(s.rng));
    st.nextId = s.nextId;
    st.cursors = [...s.cursors];
    st.levelUps = s.levelUps;
    for (const l of s.lives) st.lives.set(l.id, { ...l });
    return st;
  }

  save(): CitySave {
    return { nextId: this.nextId, rng: this.rng.state(), cursors: [...this.cursors], levelUps: this.levelUps, lives: [...this.lives.values()].map((l) => ({ ...l })) };
  }

  /** Everything that decides the city's future, as numbers (lives in id order). */
  hashValues(): number[] {
    const out = [this.nextId, ...this.rng.state(), ...this.cursors, this.levelUps];
    for (const id of [...this.lives.keys()].sort((a, b) => a - b)) {
      const l = this.lives.get(id)!;
      out.push(l.id, l.start, l.end, l.levelSince, l.noUtil, l.lowSat, l.lowJobs, l.noGoods, l.abandoned);
    }
    return out;
  }

  /** Brings the timers in line with the world after an edit: keeps removed buildings' timers aside, restores or creates the rest. */
  sync(w: World, ids: Iterable<number>, tick: number): void {
    for (const id of ids) {
      const inWorld = w.buildings.has(id);
      const life = this.lives.get(id);
      if (!inWorld && life) { this.lives.delete(id); this.removed.set(id, life); }
      if (inWorld && !life) {
        this.lives.set(id, this.removed.get(id) ?? newLife(id, tick));
        this.removed.delete(id);
      }
    }
  }
}

/** What the building life functions need from the city. */
export interface CityCtx {
  readonly world: World;
  readonly rec: DeltaRecorder;
  readonly env: CityEnv;
  readonly state: CityState;
  readonly tick: number;
  emit(e: SimEvent): void;
}

/** The def of a building (throws on an unknown id: saves are validated against BUILDINGS). */
export function defOf(b: Building): BuildingDef {
  const def = BUILDING_BY_ID.get(b.def);
  if (!def) throw new Error(`Unknown building def ${b.def}`);
  return def;
}

const kindOfDef = (def: BuildingDef): ZoneKind => KIND_OF_ZONE[def.zone]!;
const isCommerce = (def: BuildingDef) => def.zone === Zone.ComLow || def.zone === Zone.ComHigh;
const levelDef = (def: BuildingDef, level: 1 | 2 | 3): string =>
  buildingDefId(def.zone as Exclude<Zone, Zone.None>, def.w, def.d, level);

const at = (b: Building) => ({ id: b.id, x: b.x, z: b.z });

/** Starts a level-1 building on `lot` (construction of GROWTH.buildHoursMin..Max game hours). */
export function startBuilding(ctx: CityCtx, lot: Lot): Building {
  const { state, tick } = ctx;
  const id = state.nextId++;
  const minT = GROWTH.buildHoursMin * TICKS_PER_HOUR, maxT = GROWTH.buildHoursMax * TICKS_PER_HOUR;
  const life = newLife(id, tick);
  life.end = tick + minT + state.rng.int(maxT - minT + 1);
  state.lives.set(id, life);
  const b: Building = {
    id, def: buildingDefId(lot.zone as Exclude<Zone, Zone.None>, lot.w, lot.d, 1), x: lot.x, z: lot.z, w: lot.w, d: lot.d,
    rot: lot.rot, level: 1, state: 'building', progress: 0, access: lot.access,
  };
  ctx.rec.setBuilding(b);
  for (const i of lotTiles(b)) ctx.rec.setLayer('buildingAt', i, id);
  ctx.emit({ t: 'building.added', ...at(b) });
  return b;
}

/** Removes a building and frees its lot (zones stay). */
export function removeBuilding(ctx: Pick<CityCtx, 'world' | 'rec' | 'emit'>, id: number): void {
  const b = ctx.world.buildings.get(id);
  if (!b) return;
  for (const i of lotTiles(b)) if (ctx.world.buildingAt[i] === id) ctx.rec.setLayer('buildingAt', i, 0);
  ctx.rec.delBuilding(id);
  ctx.emit({ t: 'building.removed', ...at(b) });
}

/**
 * Abandons a building now (no households or jobs; keeps its lot, def and level). Timers stay as
 * they are (`abandoned` is 0 for every building that is not abandoned; re-occupation resets the
 * rest), so an undo that brings the building back active finds them unchanged.
 */
export function abandonBuilding(ctx: CityCtx, b: Building): void {
  ctx.rec.setBuilding({ ...b, state: 'abandoned' });
  ctx.emit({ t: 'building.abandoned', ...at(b) });
}

/**
 * Construction: progress written at most once per game hour after the start, then completion at
 * the end tick (`building.done`).
 */
export function advanceConstruction(ctx: CityCtx, b: Building, life: BuildingLife): void {
  const { tick } = ctx;
  if (tick >= life.end) {
    life.levelSince = tick;
    ctx.rec.setBuilding({ ...b, state: 'active', progress: 1 });
    ctx.emit({ t: 'building.done', ...at(b) });
    return;
  }
  const hours = Math.floor((tick - life.start) / TICKS_PER_HOUR);
  const progress = (hours * TICKS_PER_HOUR) / (life.end - life.start);
  if (progress > b.progress) ctx.rec.setBuilding({ ...b, progress });
}

/** A day passes for an abandoned building: removal after ABANDON.removeAfterDays, else maybe re-occupation. */
function dailyAbandoned(ctx: CityCtx, b: Building, life: BuildingLife): void {
  const { env, world } = ctx;
  life.abandoned++;
  if (life.abandoned >= ABANDON.removeAfterDays) {
    removeBuilding(ctx, b.id);
    ctx.state.lives.delete(b.id);
    return;
  }
  const def = defOf(b);
  const access = accessValid(world, b) ? b.access : relinkAccess(world, b);
  if (access < 0 || !env.powered(b) || !env.watered(b) || env.demand(kindOfDef(def)) <= ABANDON.reoccupyDemand) return;
  if (ctx.state.rng.next() >= ABANDON.reoccupyChance) return;
  Object.assign(life, { levelSince: ctx.tick, noUtil: 0, lowSat: 0, lowJobs: 0, noGoods: 0, abandoned: 0 });
  ctx.rec.setBuilding({ ...b, def: levelDef(def, 1), level: 1, state: 'active', progress: 1, access });
}

/**
 * The once-a-day check of a building (growth.ts spreads the buildings over the day): abandonment
 * counters, level-up (within the day's budget), and for abandoned buildings removal or re-occupation.
 */
export function dailyCheck(ctx: CityCtx, b: Building, life: BuildingLife): void {
  if (b.state === 'building') return;
  if (b.state === 'abandoned') { dailyAbandoned(ctx, b, life); return; }
  if (b.state !== 'active') return;
  const { env } = ctx;
  const def = defOf(b);
  const res = def.households > 0;
  const served = env.powered(b) && env.watered(b);
  life.noUtil = served ? 0 : life.noUtil + 1;
  const sat = res ? env.satisfaction(b) : 1;
  life.lowSat = res && sat < ABANDON.lowSatisfaction ? life.lowSat + 1 : 0;
  const filled = res ? 1 : env.jobsFilledShare(b);
  life.lowJobs = !res && filled < ABANDON.lowJobsFilled ? life.lowJobs + 1 : 0;
  life.noGoods = isCommerce(def) && !env.hasGoods(b) ? life.noGoods + 1 : 0;
  if (life.noUtil >= ABANDON.noUtilityDays || life.lowSat >= ABANDON.lowSatisfactionDays
    || life.lowJobs >= ABANDON.lowJobsDays || life.noGoods >= ABANDON.noGoodsDays) {
    abandonBuilding(ctx, b);
    return;
  }
  if (b.level === 3 || ctx.state.levelUps <= 0 || !served) return;
  if (ctx.tick - life.levelSince < LEVEL_UP.minAgeDays * TICKS_PER_DAY) return;
  const step = b.level - 1;
  if (env.landValue(b) < LEVEL_UP.landValue[step]) return;
  if (res ? sat < LEVEL_UP.satisfaction[step] : filled < LEVEL_UP.jobsFilled) return;
  const level = (b.level + 1) as 2 | 3;
  ctx.state.levelUps--;
  life.levelSince = ctx.tick;
  ctx.rec.setBuilding({ ...b, def: levelDef(def, level), level });
  ctx.emit({ t: 'building.level', ...at(b) });
}

/**
 * The road-access check (§B: access lost → abandoned at once). For each building on or beside
 * `tiles` that is not abandoned: keep a valid access, else re-link to another serving road in
 * front of the same front row, else abandon. Returns how many were abandoned.
 */
export function checkAccess(ctx: CityCtx, ids: Iterable<number>): number {
  let lost = 0;
  for (const id of ids) {
    const b = ctx.world.buildings.get(id);
    if (!b || b.state === 'abandoned' || accessValid(ctx.world, b)) continue;
    const access = relinkAccess(ctx.world, b);
    if (access >= 0) ctx.rec.setBuilding({ ...b, access });
    else { abandonBuilding(ctx, b); lost++; }
  }
  return lost;
}
