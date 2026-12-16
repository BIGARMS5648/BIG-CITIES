// Leaf module of the save format: no imports from the rest of the simulation, so that
// sim.ts, serialize.ts, migrate.ts and the storage code can all depend on it without cycles.
import type { MapPresetId } from '../mapgen/generate';

/**
 * Current save version.
 *
 * Rule for every later task that adds simulation state: adding state WITHOUT bumping this version
 * is allowed only until the first public release. From the first public release on, every change
 * to the saved state bumps SAVE_VERSION and adds a step to MIGRATIONS (migrate.ts). Until then a
 * save that lacks a newer field loads with that field's new-game default (see OPTIONAL_DEFAULTS in
 * serialize.ts), so development saves keep loading.
 */
export const SAVE_VERSION = 1;

export interface SaveMeta { name: string; population: number; day: number; savedAt: number; preset: MapPresetId; thumb?: string }
export interface SaveData { version: number; meta: SaveMeta; state: unknown }
