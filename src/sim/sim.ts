// The simulation: one deterministic state machine driven by commands and fixed ticks.
//
// Extending it (each a local change):
// - a command: write a handler `(sim, cmd, commit) => CommandResult` and put it in COMMANDS.
//   With `commit === false` (preview) the handler must not change any state.
// - a query: add an entry to QueryMap (protocol.ts) and its handler to QUERIES.
// - a subsystem: fill the matching step* method; step() fixes the order and cadence.
// All world writes go through `sim.rec` (so the main-thread mirror receives them as deltas),
// events through `sim.emit`.
// - the city (zones, buildings, growth: src/sim/city) reads the rest of the simulation through
//   `sim.env` (CityEnv, the SimEnv of src/sim/simEnv.ts); later systems replace its members. Power
//   and water come from `sim.utilities` (src/sim/services); demand, satisfaction and staffing from
//   `sim.population` (households, jobs, trips: src/sim/city/households.ts, trips.ts). After any road
//   change the Sim's onRoadsChanged hook runs (access check, the vehicles, the route memo); after any
//   building change onBuildingsChanged (the population follows capacities).
import { Clock } from './clock';
import type { WorldDelta } from './delta';
import { CITY_INTERVAL, City } from './city/growth';
import type { CitySave } from './city/buildings';
import type { CityEnv } from './city/env';
import { SimEnv } from './simEnv';
import { DEFAULT_FIELDS, Population, defaultTaxRate, type HomeFields } from './city/households';
import type { PopulationSave } from './city/populationState';
import { Utilities, type UtilityMemory } from './services/utilities';
import { zonePaintCommand, zonePlanQuery } from './city/zones';
import { hashWorld } from './hash';
import {
  FRAME_STRIDE, type Command, type CommandResult, type CommandType, type FrameSnapshot, type NewGameOptions,
  type Query, type QueryMap, type QueryName, type QueryOf, type QueryResult, type SimEvent, type SpeedIndex,
  type StatsSnapshot,
} from './protocol';
import { UndoStack, redoCommand, undoCommand } from './progress/undo';
import {
  bulldozeCommand, bulldozePlanQuery, placeCommand, placePlanQuery, roadBuildCommand, roadPlanQuery, setControlCommand,
} from './roads/commands';
import { layEntryHighway } from './roads/entry';
import { Rng } from './rng';
import { RoadGraph } from './roads/graph';
import { RoadChangeRecorder, debugSpawnCommand, syncRoads } from './traffic/simLink';
import { Traffic } from './traffic/vehicles';
import type { TrafficState } from './traffic/persist';
import { SAVE_VERSION, type SaveData } from './save/format';
import { migrate } from './save/migrate';
import { deserializeSim, serializeSim } from './save/serialize';
import { World } from './world';
import type { TileIndex, Zone } from './types';
import { ZONE_KINDS } from '../content/zones';

export const STARTING_MONEY = 70_000;
export { CITY_INTERVAL };
/** Speed index of a new game (1x). */
export const START_SPEED: SpeedIndex = 1;

/** State a restored Sim starts from (see save/serialize.ts). */
export interface SimRestore {
  world: World; tick: number; rng: Rng; speed: SpeedIndex; money: number; city?: CitySave; utilities?: UtilityMemory; traffic?: TrafficState | null;
  population?: PopulationSave;
}

type CommandHandler<K extends CommandType> = (sim: Sim, cmd: Extract<Command, { t: K }>, commit: boolean) => CommandResult;

const notImplemented = (): CommandResult => ({ ok: false, reason: 'err.notImplemented' });
const badCommand: CommandResult = { ok: false, reason: 'err.badCommand' };

const setSpeed: CommandHandler<'speed'> = (sim, cmd, commit) => {
  const v = cmd.speed;
  if (!Number.isInteger(v) || v < 0 || v > 3) return { ...badCommand };
  if (commit) sim.speed = v;
  return { ok: true };
};

const COMMANDS: { [K in CommandType]: CommandHandler<K> } = {
  'road.build': roadBuildCommand,
  'road.setControl': setControlCommand,
  'zone.paint': zonePaintCommand,
  place: placeCommand,
  bulldoze: bulldozeCommand,
  'budget.tax': notImplemented,
  'budget.service': notImplemented,
  'loan.take': notImplemented,
  'loan.repay': notImplemented,
  speed: setSpeed,
  undo: undoCommand,
  redo: redoCommand,
  'debug.spawn': debugSpawnCommand,
};

const QUERIES: { [K in QueryName]: (sim: Sim, q: QueryOf<K>) => QueryMap[K]['out'] } = {
  hash: (sim) => sim.hash(),
  save: (sim, q) => sim.save({ name: q.name, savedAt: q.savedAt }),
  roadPlan: (sim, { q: _q, ...spec }) => roadPlanQuery(sim, spec),
  bulldozePlan: (sim, q) => bulldozePlanQuery(sim, q),
  zonePlan: (sim, { q: _q, ...rect }) => zonePlanQuery(sim, rect),
  placePlan: (sim, { q: _q, ...spec }) => placePlanQuery(sim, spec),
  utilities: (sim) => ({ power: sim.utilities.totals('power'), water: sim.utilities.totals('water') }),
  vehicle: (sim, q) => sim.traffic.inspect(q.id),
};

const newFloats = (n: number) => new Float32Array(n);

/** Two-lane FNV-1a over the float64 bit patterns of `values` → 16 hex digits. */
function hashNumbers(values: number[]): string {
  const f = new Float64Array(1), u = new Uint32Array(f.buffer);
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (const v of values) {
    f[0] = v;
    for (let w = 0; w < 2; w++) {
      const word = u[w];
      for (let s = 0; s < 32; s += 8) {
        const byte = (word >>> s) & 0xff;
        a = Math.imul(a ^ byte, 0x01000193);
        b = Math.imul(b ^ byte, 0x85ebca6b) ^ (b >>> 13);
      }
    }
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export class Sim {
  readonly world: World;
  readonly clock: Clock;
  /** The simulation's only randomness. */
  readonly rng: Rng;
  readonly sandbox: boolean;
  /** The single write path for world changes; drained by takeDelta(). */
  readonly rec: RoadChangeRecorder;
  /** Zones, buildings and growth (src/sim/city). */
  readonly city: City;
  /** Power and water supply (derived from the world, never saved). */
  readonly utilities: Utilities;
  /** What the city reads from the rest of the simulation; replaceable (later systems, tests). Not saved. */
  env: CityEnv = new SimEnv(this);
  /** Lane graph of the roads; rebuilt after every command that changes a road. */
  readonly roads: RoadGraph;
  /** Every vehicle on the roads. */
  readonly traffic: Traffic;
  /** Households, jobs, trips and demand (src/sim/city/households.ts). */
  readonly population: Population;
  /** Tax rate of a zone, read by satisfaction and demand (Task 19 replaces it; not saved). */
  taxRate: (zone: Zone) => number = defaultTaxRate;
  /** Air pollution, noise and land value at a home, read by satisfaction (Task 19 replaces it; not saved). */
  homeFields: HomeFields = DEFAULT_FIELDS;
  speed: SpeedIndex;
  money: number;
  /** Undo/redo of world edits; not saved. */
  readonly history = new UndoStack();
  private events: SimEvent[] = [];

  constructor(opts: NewGameOptions, restore?: SimRestore) {
    this.sandbox = opts.sandbox;
    if (restore) {
      this.world = restore.world;
      this.clock = new Clock(restore.tick);
      this.rng = restore.rng;
      this.speed = restore.speed;
      this.money = restore.money;
    } else {
      this.world = World.create(opts.seed, opts.preset);
      this.clock = new Clock(0);
      this.rng = new Rng(opts.seed).fork('sim');
      this.speed = START_SPEED;
      this.money = STARTING_MONEY;
    }
    this.utilities = new Utilities(this.world, restore?.utilities);
    this.rec = new RoadChangeRecorder(this.world, this.utilities);
    if (!restore) {
      layEntryHighway(this.world, this.rec);
      this.rec.take(); // part of the initial world, not a change
    }
    this.rec.takeRoadChanges(); // the initial world, not a change
    this.roads = new RoadGraph(this.world);
    this.traffic = new Traffic(this.world, this.roads);
    this.traffic.emit = (e) => this.emit(e);
    if (restore?.traffic) this.traffic.loadState(restore.traffic);
    this.city = new City(this, restore?.city ?? this.rng.fork('city'));
    this.population = new Population(this, restore?.population ?? this.rng.fork('population'));
  }

  /** Restores a save of any supported version; throws SaveError ('corrupt' | 'too-new') on bad input. */
  static load(data: SaveData): Sim {
    return deserializeSim(migrate(data).state);
  }

  apply(cmd: Command): CommandResult {
    return this.run(cmd, true);
  }

  /** Whether `cmd` would succeed and what it would cost; never changes state. */
  preview(cmd: Command): CommandResult {
    return this.run(cmd, false);
  }

  private run(cmd: Command, commit: boolean): CommandResult {
    const t = (cmd as { t?: unknown } | null)?.t;
    if (typeof t !== 'string' || !Object.hasOwn(COMMANDS, t)) return { ok: false, reason: 'err.unknownCommand' };
    const r = (COMMANDS[t as CommandType] as (sim: Sim, cmd: Command, commit: boolean) => CommandResult)(this, cmd, commit);
    // Undo/redo and other edits outside a command's own flush. Known asymmetry: an undo that
    // removes a road abandons the buildings it served here, outside any undo capture, so redoing
    // it brings the road back but not their state (they return through daily re-occupation).
    if (commit) this.city.flush();
    return r;
  }

  /**
   * The hook after any road change (bulldoze, build, re-type, undo/redo), with the changed road
   * tiles in ascending order. Runs inside the edit's undo capture when the edit is a command.
   * Later systems add their reaction here. Vehicles: the lane graph is rebuilt in full and the
   * traffic adapts (vehicles are sim state, not undo deltas: an undo calls this again).
   */
  onRoadsChanged(tiles: readonly TileIndex[]): void {
    this.city.checkAccess(tiles);
    const keys = syncRoads(this.rec, this.roads, this.traffic);
    if (keys) this.population.roadsChanged(keys);
  }

  /** The hook after buildings were added, changed or removed (from the city's flush). */
  onBuildingsChanged(ids: readonly number[]): void {
    this.population.buildingsChanged(ids);
  }

  /** One tick. Subsystems run in this fixed order. */
  step(): void {
    this.clock.advance();
    this.stepVehicles();
    this.stepTrips();
    if (this.clock.tick % CITY_INTERVAL === 0) this.stepCity();
    if (this.clock.isNewHour()) {
      this.stepEconomy();
      this.stepFields();
      this.stepUtilities();
    }
  }

  /** Every tick: move vehicles. */
  protected stepVehicles(): void {
    this.traffic.step();
  }
  /** Every tick: trips (arrivals, failures, trips cut by edits, departures) and moving in. */
  protected stepTrips(): void {
    this.population.stepTrips();
  }
  /** Every CITY_INTERVAL ticks: buildings, then the households' daily checks and the demand. */
  protected stepCity(): void {
    this.city.step();
    this.population.step();
  }
  /** Every game hour: budget. */
  protected stepEconomy(): void {}
  /** Every game hour: land value, pollution, happiness (part of the map each time). */
  protected stepFields(): void {}
  /** Every game hour: power and water shortage notifications (may recompute the supply once). */
  protected stepUtilities(): void {
    this.utilities.checkShortage(this.clock.day, (e) => this.emit(e));
  }

  /** Vehicle positions; `alloc(n)` supplies the n-float buffer (the worker passes a pool). */
  frame(alloc: (floats: number) => Float32Array = newFloats): FrameSnapshot {
    const data = alloc(this.traffic.count * FRAME_STRIDE);
    return { tick: this.clock.tick, count: this.traffic.write(data), data };
  }

  stats(): StatsSnapshot {
    const c = this.clock;
    return {
      tick: c.tick, day: c.day, minuteOfDay: c.minuteOfDay, speed: this.speed,
      money: this.money, weeklyIncome: 0, weeklyExpense: 0,
      population: this.population.population, households: this.population.households, jobs: this.population.jobs,
      happiness: this.population.happiness(), demand: this.demand(),
      power: this.supply('power'), waterSupply: this.supply('water'), trafficFlow: this.traffic.flow(), vehicles: this.traffic.count, milestone: 0,
    };
  }

  private supply(kind: 'power' | 'water'): { made: number; used: number } {
    const t = this.utilities.totals(kind);
    return { made: t.made, used: t.demand };
  }

  private demand(): StatsSnapshot['demand'] {
    const [res, com, ind, off] = ZONE_KINDS.map((k) => this.env.demand(k));
    return { res, com, ind, off };
  }

  /** World changes since the last call, or null. */
  takeDelta(): WorldDelta | null {
    return this.rec.take();
  }

  emit(e: SimEvent): void {
    this.events.push(e);
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  query<Q extends Query>(q: Q): QueryResult<Q> {
    const name = (q as { q?: unknown } | null)?.q;
    if (typeof name !== 'string' || !Object.hasOwn(QUERIES, name)) throw new Error(`Unknown query: ${String(name)}`);
    return (QUERIES[name as QueryName] as (sim: Sim, q: Query) => unknown)(this, q) as QueryResult<Q>;
  }

  save(opts: { name?: string; savedAt?: number } = {}): SaveData {
    return {
      version: SAVE_VERSION,
      meta: { name: opts.name ?? '', population: this.population.population, day: this.clock.day, savedAt: opts.savedAt ?? 0, preset: this.world.preset },
      state: serializeSim(this),
    };
  }

  /** `<hashWorld(world)>.<hash of clock, rng, money, speed, sandbox, city state>.<traffic hash>.<population hash>`. */
  hash(): string {
    const rest = hashNumbers([this.clock.tick, ...this.rng.state(), this.money, this.speed, this.sandbox ? 1 : 0, ...this.city.state.hashValues()]);
    return `${hashWorld(this.world)}.${rest}.${this.traffic.hash()}.${this.population.hash()}`;
  }
}
