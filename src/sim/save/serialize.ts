// The simulation state of a save: `serializeSim` (Sim → plain structured-clone data) and
// `deserializeSim` (validated plain data → Sim). The version, metadata and storage live in
// format.ts, migrate.ts and src/save/.
import type { SpeedIndex } from '../protocol';
import { Rng } from '../rng';
import { START_SPEED, Sim } from '../sim';
import { MAP_H, MAP_W } from '../types';
import { World, type WorldSnapshot } from '../world';
import type { CitySave } from '../city/buildings';
import type { UtilityMemory } from '../services/utilities';
import type { TrafficState } from '../traffic/persist';
import { emptyPopulationSave, type PopulationSave } from '../city/populationState';
import { SAVE_VERSION, type SaveData, type SaveMeta } from './format';
import { SaveError } from './migrate';
import { validateSimState } from './validate';

export { SAVE_VERSION, type SaveData, type SaveMeta };

/**
 * Simulation state of save version 1. Structured-clone friendly (typed arrays inside the
 * world snapshot), not JSON friendly: a file export has to encode the typed arrays.
 */
export interface SimStateV1 {
  world: WorldSnapshot;
  tick: number;
  rng: number[];
  speed: SpeedIndex;
  sandbox: boolean;
  money: number;
  /** Zone building timers, growth cursors and the city's rng stream. */
  city: CitySave;
  /** The shortage notification's memory (the supply itself is derived, never saved). */
  utilities: UtilityMemory;
  /** Vehicles; null in saves made before there were any. */
  traffic: TrafficState | null;
  /** Households, workers, their trips, the move-in pacing and the smoothed demand (city/households.ts). */
  population: PopulationSave;
}

/** A deep copy of the simulation state. */
export function serializeSim(sim: Sim): unknown {
  const state: SimStateV1 = {
    world: sim.world.snapshot(),
    tick: sim.clock.tick,
    rng: sim.rng.state(),
    speed: sim.speed,
    sandbox: sim.sandbox,
    money: sim.money,
    city: sim.city.state.save(),
    utilities: sim.utilities.memory(),
    traffic: sim.traffic.saveState(),
    population: sim.population.save(),
  };
  return state;
}

/**
 * Optional sections of the state and their new-game defaults: a save that lacks one loads with the
 * default (so development saves survive a field being added); a present but malformed one is corrupt.
 * Add a field here when a task extends the state before the first public release.
 */
export const OPTIONAL_DEFAULTS: { [K in keyof SimStateV1]?: () => SimStateV1[K] } = {
  speed: () => START_SPEED,
  // Development saves from before zones: an empty city. Fills `lives` for no buildings only, so a
  // save that has buildings but no city section stays corrupt.
  city: () => ({ nextId: 1, rng: new Rng(0).fork('city').state(), cursors: [0, 0, 0, 0], levelUps: 0, lives: [] }),
  // Saves from before utilities: nothing cut, nothing notified (a new game's memory).
  utilities: () => ({ lastCut: [0, 0], lastNotifyDay: [-1, -1] }),
  traffic: () => null,
  // Saves from before households: nobody lives in the city yet (a new game's population).
  population: () => emptyPopulationSave(new Rng(0).fork('population')),
};

/** The same for fields of the world snapshot inside the state. */
export const OPTIONAL_WORLD_DEFAULTS: { [K in keyof WorldSnapshot]?: () => WorldSnapshot[K] } = {
  reserved: () => new Uint8Array(MAP_W * MAP_H),
};

export function withDefaults(state: unknown, defaults: Record<string, () => unknown> = OPTIONAL_DEFAULTS): unknown {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return state;
  const out: Record<string, unknown> = { ...state };
  for (const [k, make] of Object.entries(defaults)) if (out[k] === undefined) out[k] = make();
  return out;
}

/** withDefaults on the state, then OPTIONAL_WORLD_DEFAULTS on its world (if the world is an object). */
function withAllDefaults(state: unknown): unknown {
  const s = withDefaults(state);
  if (typeof s !== 'object' || s === null || Array.isArray(s)) return s;
  const out = s as Record<string, unknown>;
  return { ...out, world: withDefaults(out.world, OPTIONAL_WORLD_DEFAULTS) };
}

/** Rebuilds a Sim from `serializeSim` output; throws SaveError('corrupt') on malformed state, never a half-built Sim. */
export function deserializeSim(state: unknown): Sim {
  try {
    const s = withAllDefaults(state) as SimStateV1;
    validateSimState(s);
    const world = World.fromSnapshot(s.world);
    return new Sim(
      { seed: world.seed, preset: world.preset, sandbox: s.sandbox },
      {
        world, tick: s.tick, rng: Rng.from(s.rng), speed: s.speed, money: s.money, city: s.city, utilities: s.utilities, traffic: s.traffic,
        population: s.population,
      },
    );
  } catch (e) {
    if (e instanceof SaveError) throw e;
    throw new SaveError('corrupt', `Corrupt save state: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}
