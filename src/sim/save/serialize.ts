// Save format: the version, the slot-list metadata and the simulation state.
// The next task adds migration of older versions and the storage slots.
import type { MapPresetId } from '../mapgen/generate';
import type { SpeedIndex } from '../protocol';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { World, type WorldSnapshot } from '../world';

export const SAVE_VERSION = 1;

export interface SaveMeta { name: string; population: number; day: number; savedAt: number; preset: MapPresetId; thumb?: string }
export interface SaveData { version: number; meta: SaveMeta; state: unknown }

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
  };
  return state;
}

function corrupt(what: string): never {
  throw new Error(`Corrupt save state: ${what}`);
}

const isUint32 = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

/** Rebuilds a Sim from `serializeSim` output; throws an Error on malformed state. */
export function deserializeSim(state: unknown): Sim {
  if (typeof state !== 'object' || state === null) corrupt('not an object');
  const s = state as Partial<SimStateV1>;
  if (!Number.isSafeInteger(s.tick) || s.tick! < 0) corrupt('tick');
  if (!Array.isArray(s.rng) || s.rng.length !== 4 || !s.rng.every(isUint32)) corrupt('rng');
  if (s.speed !== 0 && s.speed !== 1 && s.speed !== 2 && s.speed !== 3) corrupt('speed');
  if (typeof s.sandbox !== 'boolean') corrupt('sandbox');
  if (typeof s.money !== 'number' || !Number.isFinite(s.money)) corrupt('money');
  if (typeof s.world !== 'object' || s.world === null) corrupt('world');
  const world = World.fromSnapshot(s.world);
  return new Sim(
    { seed: world.seed, preset: world.preset, sandbox: s.sandbox },
    { world, tick: s.tick!, rng: Rng.from(s.rng), speed: s.speed, money: s.money },
  );
}
