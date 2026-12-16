// The simulation: one deterministic state machine driven by commands and fixed ticks.
//
// Extending it (each a local change):
// - a command: write a handler `(sim, cmd, commit) => CommandResult` and put it in COMMANDS.
//   With `commit === false` (preview) the handler must not change any state.
// - a query: add an entry to QueryMap (protocol.ts) and its handler to QUERIES.
// - a subsystem: fill the matching step* method; step() fixes the order and cadence.
// All world writes go through `sim.rec` (so the main-thread mirror receives them as deltas),
// events through `sim.emit`.
import { Clock } from './clock';
import { DeltaRecorder, type WorldDelta } from './delta';
import { hashWorld } from './hash';
import {
  FRAME_STRIDE, type Command, type CommandResult, type CommandType, type FrameSnapshot, type NewGameOptions,
  type Query, type QueryMap, type QueryName, type QueryOf, type QueryResult, type SimEvent, type SpeedIndex,
  type StatsSnapshot,
} from './protocol';
import { UndoStack, redoCommand, undoCommand } from './progress/undo';
import {
  bulldozeCommand, bulldozePlanQuery, placeRoadCommand, roadBuildCommand, roadPlanQuery, setControlCommand,
} from './roads/commands';
import { layEntryHighway } from './roads/entry';
import { Rng } from './rng';
import { SAVE_VERSION, type SaveData } from './save/format';
import { migrate } from './save/migrate';
import { deserializeSim, serializeSim } from './save/serialize';
import { World } from './world';

export const STARTING_MONEY = 70_000;
/** Buildings and demand update every this many ticks. */
export const CITY_INTERVAL = 20;
/** Speed index of a new game (1x). */
export const START_SPEED: SpeedIndex = 1;

/** State a restored Sim starts from (see save/serialize.ts). */
export interface SimRestore { world: World; tick: number; rng: Rng; speed: SpeedIndex; money: number }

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
  'zone.paint': notImplemented,
  place: placeRoadCommand,
  bulldoze: bulldozeCommand,
  'budget.tax': notImplemented,
  'budget.service': notImplemented,
  'loan.take': notImplemented,
  'loan.repay': notImplemented,
  speed: setSpeed,
  undo: undoCommand,
  redo: redoCommand,
};

const QUERIES: { [K in QueryName]: (sim: Sim, q: QueryOf<K>) => QueryMap[K]['out'] } = {
  hash: (sim) => sim.hash(),
  save: (sim, q) => sim.save({ name: q.name, savedAt: q.savedAt }),
  roadPlan: (sim, { q: _q, ...spec }) => roadPlanQuery(sim, spec),
  bulldozePlan: (sim, q) => bulldozePlanQuery(sim, q),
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
  readonly rec: DeltaRecorder;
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
    this.rec = new DeltaRecorder(this.world);
    if (!restore) {
      layEntryHighway(this.world, this.rec);
      this.rec.take(); // part of the initial world, not a change
    }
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
    return (COMMANDS[t as CommandType] as (sim: Sim, cmd: Command, commit: boolean) => CommandResult)(this, cmd, commit);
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
    }
  }

  /** Every tick: move vehicles. */
  protected stepVehicles(): void {}
  /** Every tick: create trips (one vehicle each). */
  protected stepTrips(): void {}
  /** Every CITY_INTERVAL ticks: buildings and demand. */
  protected stepCity(): void {}
  /** Every game hour: budget. */
  protected stepEconomy(): void {}
  /** Every game hour: land value, pollution, happiness (part of the map each time). */
  protected stepFields(): void {}

  /** Vehicle positions; `alloc(n)` supplies the n-float buffer (the worker passes a pool). */
  frame(alloc: (floats: number) => Float32Array = newFloats): FrameSnapshot {
    const count = 0;
    return { tick: this.clock.tick, count, data: alloc(count * FRAME_STRIDE) };
  }

  stats(): StatsSnapshot {
    const c = this.clock;
    return {
      tick: c.tick, day: c.day, minuteOfDay: c.minuteOfDay, speed: this.speed,
      money: this.money, weeklyIncome: 0, weeklyExpense: 0,
      population: 0, households: 0, jobs: 0, happiness: 0, demand: { res: 0, com: 0, ind: 0, off: 0 },
      power: { made: 0, used: 0 }, waterSupply: { made: 0, used: 0 }, trafficFlow: 0, vehicles: 0, milestone: 0,
    };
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
      meta: { name: opts.name ?? '', population: 0, day: this.clock.day, savedAt: opts.savedAt ?? 0, preset: this.world.preset },
      state: serializeSim(this),
    };
  }

  /** `<hashWorld(world)>.<hash of clock, rng, money, speed, sandbox>`. */
  hash(): string {
    const rest = hashNumbers([this.clock.tick, ...this.rng.state(), this.money, this.speed, this.sandbox ? 1 : 0]);
    return `${hashWorld(this.world)}.${rest}`;
  }
}
