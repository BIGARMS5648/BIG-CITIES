// Zone buildings over their life: construction, daily level-up and abandonment checks,
// re-occupation and removal (design sheet §B), plus the saved per-building timers (CityState).
// Every world write goes through the recorder; every threshold comes from src/content/zones.ts.
// Other buildings in world.buildings (utility facilities, src/sim/services/facilities.ts) have no
// timers and no life here: everything below is for zone buildings only (isZoneBuilding).
import type { DeltaRecorder } from '../delta';
import type { SimEvent } from '../protocol';
import type { World } from '../world';
import { Rng } from '../rng';
import { TICKS_PER_DAY, TICKS_PER_HOUR } from '../clock';
import { Zone, type Building } from '../types';
import { BUILDING_BY_ID, buildingDefId, type BuildingDef } from '../../content/buildings';
import { ABANDON, CITY_MEMORY, GROWTH, KIND_OF_ZONE, LEVEL_UP, ZONE_KINDS, type ZoneKind } from '../../content/zones';
import type { CityEnv } from './env';
import { accessValid, lotTiles, relinkAccess, type Lot } from './lots';
import { facilityAccess, facilityAccessValid, isFacility } from '../services/facilities';

/** Whether `b` is a zone building (its def is a BuildingDef), the only kind the city's own logic touches. */
export const isZoneBuilding = (b: Building): boolean => BUILDING_BY_ID.has(b.def);

/** Buildings and demand update every this many ticks (Sim.stepCity). */
export const CITY_INTERVAL = 20;
/** Growth steps per game day: each building gets its daily check in one of them (id % this). */
export const STEPS_PER_DAY = TICKS_PER_DAY / CITY_INTERVAL;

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
   * brings one back restores its timers. At most CITY_MEMORY.removedTimersKept (oldest dropped).
   * Not saved and not hashed, like the undo history.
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

  /**
   * Brings the timers in line with the world after an edit: keeps removed buildings' timers aside,
   * restores or creates the rest, and clears the abandoned-day count of buildings not abandoned.
   */
  sync(w: World, ids: Iterable<number>, tick: number): void {
    for (const id of ids) {
      const inWorld = w.buildings.has(id);
      const life = this.lives.get(id);
      if (!inWorld && life) {
        this.lives.delete(id);
        this.removed.set(id, life);
        if (this.removed.size > CITY_MEMORY.removedTimersKept) this.removed.delete(this.removed.keys().next().value!);
      }
      if (inWorld && !life && isZoneBuilding(w.buildings.get(id)!)) {
        this.lives.set(id, this.removed.get(id) ?? newLife(id, tick));
        this.removed.delete(id);
      }
      // An undo can bring an abandoned building back (active or under construction) after days
      // counted towards its removal. The count was 0 before it was abandoned, so clearing it
      // restores the timers exactly and keeps `abandoned` 0 for every building not abandoned.
      const now = this.lives.get(id);
      if (now && now.abandoned !== 0 && w.buildings.get(id)?.state !== 'abandoned') now.abandoned = 0;
    }
  }
}

/** The first growth-step tick after `tick`. */
const nextStepTick = (tick: number) => (Math.floor(tick / CITY_INTERVAL) + 1) * CITY_INTERVAL;
/** The first growth-step tick at or after `tick`. */
const stepTickFrom = (tick: number) => Math.ceil(tick / CITY_INTERVAL) * CITY_INTERVAL;

/** Inserts `id` into the ascending array `a` unless present. */
function insertSorted(a: number[], id: number): void {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < id) lo = mid + 1; else hi = mid; }
  if (a[lo] !== id) a.splice(lo, 0, id);
}

/**
 * When each building needs attention, so a growth step touches only those (derived from the world
 * and the timers, never saved: rebuild() after a load gives the same schedule):
 * - daily buckets: building `id` is checked in the step whose phase is `id % STEPS_PER_DAY`;
 * - construction events: the next game-hour mark after the start, or the end, whichever is first.
 * Both are processed in ascending id order.
 */
export class BuildingSchedule {
  private daily: number[][] = Array.from({ length: STEPS_PER_DAY }, () => []);
  private due = new Map<number, number[]>();
  private dueAt = new Map<number, number>();

  rebuild(w: World, lives: ReadonlyMap<number, BuildingLife>, tick: number): void {
    for (const b of this.daily) b.length = 0;
    this.due.clear();
    this.dueAt.clear();
    for (const id of [...w.buildings.keys()].sort((a, b) => a - b)) this.update(w, lives, id, tick);
  }

  /** Brings one building's entries in line with the world (after it was added, changed or removed). */
  update(w: World, lives: ReadonlyMap<number, BuildingLife>, id: number, tick: number): void {
    const b = w.buildings.get(id);
    const bucket = this.daily[id % STEPS_PER_DAY];
    if (!b || !isZoneBuilding(b)) {
      const k = bucket.indexOf(id);
      if (k >= 0) bucket.splice(k, 1);
      return;
    }
    insertSorted(bucket, id);
    const life = lives.get(id);
    if (b.state === 'building' && life) this.scheduleConstruction(life, tick);
  }

  /** Ids due for their daily check in the step at `tick`, ascending. */
  dailyAt(tick: number): readonly number[] {
    return this.daily[Math.floor(tick / CITY_INTERVAL) % STEPS_PER_DAY];
  }

  /** Ids with a construction event at `tick`, ascending (each taken once). */
  takeDue(tick: number): number[] {
    const ids = this.due.get(tick);
    if (!ids) return [];
    this.due.delete(tick);
    const out = ids.filter((id) => this.dueAt.get(id) === tick).sort((a, b) => a - b);
    for (const id of out) this.dueAt.delete(id);
    return out;
  }

  /** Schedules the next construction event after `tick`: the next hour mark or the end. */
  scheduleConstruction(life: BuildingLife, tick: number): void {
    const step = nextStepTick(tick);
    const hour = life.start + TICKS_PER_HOUR * Math.ceil((step - life.start) / TICKS_PER_HOUR);
    const at = Math.max(step, Math.min(stepTickFrom(hour), stepTickFrom(life.end)));
    const cur = this.dueAt.get(life.id);
    if (cur !== undefined && cur >= step && cur <= at) return;
    this.dueAt.set(life.id, at);
    const list = this.due.get(at);
    if (list) list.push(life.id); else this.due.set(at, [life.id]);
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

/** The def a zone building gets when it becomes active again: level 1 of its group (re-occupation). */
export const reoccupiedDefId = (b: Building): string => levelDef(defOf(b), 1);

/** The access a zone building would use now: its own while valid, else the re-linked one (−1 when none). */
export const currentAccess = (w: World, b: Building): number => (accessValid(w, b) ? b.access : relinkAccess(w, b));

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
  const access = currentAccess(world, b);
  if (access < 0 || !env.powered(b) || !env.watered(b) || env.demand(kindOfDef(def)) <= ABANDON.reoccupyDemand) return;
  if (ctx.state.rng.next() >= ABANDON.reoccupyChance) return;
  Object.assign(life, { levelSince: ctx.tick, noUtil: 0, lowSat: 0, lowJobs: 0, noGoods: 0, abandoned: 0 });
  ctx.rec.setBuilding({ ...b, def: reoccupiedDefId(b), level: 1, state: 'active', progress: 1, access });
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
 * The road-access check (§B: access lost → abandoned at once). For each zone building of `ids`
 * that is not abandoned: keep a valid access, else re-link to another serving road in front of the
 * same front row, else abandon. A facility is never abandoned: a lost access is re-linked or set to
 * −1, and one without access is linked when a road now reaches it. Returns the ids abandoned and
 * the ids of facilities that lost their road (both in `ids` order).
 */
export function checkAccess(ctx: CityCtx, ids: Iterable<number>): { abandoned: number[]; unlinked: number[] } {
  const abandoned: number[] = [], unlinked: number[] = [];
  const w = ctx.world;
  for (const id of ids) {
    const b = w.buildings.get(id);
    if (!b) continue;
    if (isFacility(b)) {
      if (facilityAccessValid(w, b)) continue;
      const access = facilityAccess(w, b);
      if (access === b.access) continue;
      ctx.rec.setBuilding({ ...b, access });
      if (access < 0) unlinked.push(id);
      continue;
    }
    if (b.state === 'abandoned' || accessValid(w, b)) continue;
    const access = relinkAccess(w, b);
    if (access >= 0) ctx.rec.setBuilding({ ...b, access });
    else { abandonBuilding(ctx, b); abandoned.push(id); }
  }
  return { abandoned, unlinked };
}
