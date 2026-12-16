// Procedural map generation. Pipeline (each stage a pure function over typed arrays):
//   1. plan      — preset field in level units, entry corridor, start level, lakes, styles (fields.ts)
//   2. start     — blend the field into a plateau around the start parcel
//   3. corridor  — level profile along the entry corridor, pinned as locks
//   4. terrain   — quantise to terraces under the step and no-sliver rules (terrain.ts)
//   5. water     — sea from below-sea-level ground, then lakes (water.ts)
//   6. rivers    — downhill routes from high ground to standing water (rivers.ts)
//   7. surface   — ground, features, resources (surface.ts)
import { MAX_LEVEL, START_PARCEL, parcelOf } from '../types';
import * as T from '../types';
import { Rng } from '../rng';
import { START_HI, START_LO, STRIP, corridorMask, corridorProfile, corridorTile, type MapEntry } from './corridor';
import { PLANNERS, blendStart, startLevelOf } from './fields';
import { distanceField } from './grid';
import * as G from './grid';
import { hash2, noiseField, valueNoise } from './noise';
import type { MapPresetId } from './presets';
import { layRivers } from './rivers';
import { paintSurface } from './surface';
import { terraceField } from './terrain';
import { placeLake, placeSea } from './water';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W } = T;
const { N_TILES } = G;

export type { MapPresetId } from './presets';
export type { MapEntry } from './corridor';

export interface GeneratedMap {
  height: Uint8Array; water: Uint8Array; flow: Uint8Array; ground: Uint8Array;
  resource: Uint8Array; feature: Uint8Array;
  entry: MapEntry;
}

/** Rivers keep this far from the map edge (the rule is 3; one more for margin). */
const RIVER_EDGE = 4;
/** Centre of the start parcel along either axis. */
const START_C = (START_LO + START_HI - 1) / 2;

export function generate(seed: number, preset: MapPresetId): GeneratedMap {
  const rng = new Rng(seed);
  const plan = PLANNERS[preset](rng.fork(`plan:${preset}`));
  const { field, entry } = plan;
  const startLevel = startLevelOf(field, plan.startLevels);
  blendStart(field, startLevel, rng.fork('start').int(2 ** 31));

  const lock = corridorLocks(field, entry, startLevel);
  const height = terraceField(field, lock);

  const water = new Uint8Array(N_TILES);
  placeSea(height, field, corridorMask(entry, STRIP + 1), water);
  const lakeBlock = corridorMask(entry, STRIP + 4);
  for (let i = 0; i < N_TILES; i++) if (parcelOf(i) === START_PARCEL) lakeBlock[i] = 1;
  const lakeRng = rng.fork('lakes');
  for (const site of plan.lakes) placeLake(height, water, lakeBlock, site, lakeRng.int(2 ** 31));

  const flow = new Uint8Array(N_TILES);
  // Rivers stay clear of the corridor and of the start parcel's core (left free to build on).
  const forbidden = corridorMask(entry, STRIP);
  const start = new Uint8Array(N_TILES);
  const riverRng = rng.fork('rivers');
  const meander = noiseField(riverRng.int(2 ** 31), 1 / 14, 2);
  const bends = noiseField(riverRng.int(2 ** 31), 1 / 45, 2);
  const toHigher = distanceToHigher(height);
  const blobSeed = riverRng.int(2 ** 31), jitterSeed = riverRng.int(2 ** 31);
  const extraCost = new Float32Array(N_TILES);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = z * MAP_W + x, edge = Math.min(x, z, MAP_W - 1 - x, MAP_H - 1 - z);
      if (parcelOf(i) === START_PARCEL) start[i] = 1;
      // The start parcel's core sits inside a keep-out blob with a wobbly round outline, so a
      // river passing the parcel bends around it instead of tracing a straight edge.
      const a = Math.atan2(z - START_C, x - START_C);
      const blob = 28 + 16 * valueNoise(Math.cos(a) * 2 + 3, Math.sin(a) * 2 + 3, blobSeed);
      if (edge < RIVER_EDGE || Math.hypot(x - START_C, z - START_C) < blob) forbidden[i] = 1;
      // Meander noise (small and broad bends), per-tile jitter (diagonal runs become even
      // staircases instead of L-shapes), descend early, run down the middle of low
      // ground, keep away from the map edge (fading slowly, so there is no line to trace).
      extraCost[i] = 24 * meander[i] ** 3 + 6 * bends[i] ** 3 + 1.5 * hash2(x, z, jitterSeed) + 0.3 * height[i]
        + 3 / (1 + 0.4 * toHigher[i]) + 20 / (2 + edge);
    }
  }
  layRivers(height, water, flow, { ...plan.rivers, extraCost, forbidden, sourceMargin: 16 });

  const clear = corridorMask(entry, STRIP);
  const { ground, feature, resource } = paintSurface({ height, water, clear, start }, rng.fork('surface'), plan.style);
  return { height, water, flow, ground, resource, feature, entry: { ...entry } };
}

/**
 * Pins the corridor strip (±STRIP) to a stepped profile that follows the field's natural level
 * and arrives at the start plateau level. Also flattens the field under the strip to match.
 */
function corridorLocks(field: Float32Array, entry: MapEntry, startLevel: number): Int16Array {
  const raw = new Float32Array(entry.length);
  for (let i = 0; i < entry.length; i++) {
    let s = 0;
    for (let off = -STRIP; off <= STRIP; off++) s += field[corridorTile(entry, i, off)];
    raw[i] = s / (2 * STRIP + 1);
  }
  // Smooth along the corridor so the profile does not chase small bumps; keep it on land.
  const target = new Float32Array(entry.length);
  for (let i = 0; i < entry.length; i++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - 6); k <= Math.min(entry.length - 1, i + 6); k++) { s += raw[k]; n++; }
    target[i] = Math.max(1, Math.floor(s / n));
  }
  const profile = corridorProfile(target, startLevel);
  const lock = new Int16Array(N_TILES).fill(-1);
  for (let i = 0; i < entry.length; i++) {
    for (let off = -STRIP; off <= STRIP; off++) {
      const t = corridorTile(entry, i, off);
      lock[t] = profile[i];
      field[t] = profile[i] + 0.5;
    }
  }
  return lock;
}

/** Chebyshev distance from each tile to the nearest tile on a higher level (255 if none). */
function distanceToHigher(height: Uint8Array): Uint8Array {
  const out = new Uint8Array(N_TILES).fill(255);
  for (let level = 0; level < MAX_LEVEL; level++) {
    let present = false;
    for (let i = 0; i < N_TILES && !present; i++) present = height[i] === level;
    if (!present) continue;
    const { dist } = distanceField((i) => height[i] > level);
    for (let i = 0; i < N_TILES; i++) if (height[i] === level) out[i] = dist[i];
  }
  return out;
}
