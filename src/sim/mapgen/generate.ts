// Procedural map generation. Pipeline (each stage a pure function over typed arrays):
//   1. plan      — preset field in level units, entry corridor, start levels, lakes, river specs,
//                  styles (fields.ts); then a domain warp away from the start parcel
//   2. start     — blend the field into a plateau around the start parcel (and its lake basin)
//   3. corridor  — level profile along the entry corridor, pinned as locks
//   4. terrain   — quantise to terraces under the step and no-sliver rules, break long straight
//                  edges (terrain.ts)
//   5. water     — sea from below-sea-level ground, then lakes (water.ts)
//   6. rivers    — meandering courses carved into the terrain, widening downstream; each one is
//                  checked against the hard rules and undone if it breaks one (rivers.ts)
//   7. edges     — break straight edges again, away from water
//   8. surface   — ground, features, resources (surface.ts)
import { Dir, START_PARCEL, parcelOf } from '../types';
import * as T from '../types';
import { Rng } from '../rng';
import { START_HI, START_LO, STRIP, corridorMask, corridorProfile, corridorTile, type MapEntry } from './corridor';
import { PLANNERS, basin, blendStart, entrySide, startLevelOf } from './fields';
import * as G from './grid';
import { hardRuleViolations, riverShapeStats, startProblems, terrainWaterProblems } from './inspect';
import { noiseField, smoothstep } from './noise';
import type { MapPresetId } from './presets';
import { layRivers, type RiverSpec } from './rivers';
import { paintSurface } from './surface';
import { breakStraightEdges, terraceField } from './terrain';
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
  /** The seed that was asked for (also on a re-rolled map). */
  seed: number;
  /** 0 for a first-try map; k when the k-th re-roll was the first to keep every hard rule. */
  attempt: number;
}

/** Attempts per map: the requested seed, then re-rolls with seeds derived from it. */
export const MAX_ATTEMPTS = 6;

/** No attempt for this seed and preset kept every hard rule. */
export class MapGenError extends Error {
  constructor(readonly seed: number, readonly preset: MapPresetId, readonly violations: string[]) {
    super(`map generation failed for ${preset} seed ${seed} after ${MAX_ATTEMPTS} attempts: ${violations.slice(0, 5).join('; ')}`);
    this.name = 'MapGenError';
  }
}

/** One build of a map from a seed; `missed` lists required rivers that could not be laid. */
export interface BuiltMap { map: GeneratedMap; missed: number[] }
export type BuildAttempt = (seed: number, preset: MapPresetId) => BuiltMap;

/** Seed of attempt `attempt` (attempt 0 is the requested seed itself). */
export function attemptSeed(seed: number, attempt: number): number {
  return attempt === 0 ? seed : Math.floor(new Rng(seed).fork(`reroll:${attempt}`).next() * 2 ** 32) >>> 0;
}

/**
 * A map for (seed, preset) that keeps every hard rule. Attempt 0 builds from the seed itself;
 * when it misses a required river or breaks a hard rule, the map is rebuilt from seeds derived
 * from (seed, attempt), deterministically, up to `MAX_ATTEMPTS` in all; then `MapGenError`.
 */
export function generate(seed: number, preset: MapPresetId): GeneratedMap {
  return generateWith(seed, preset, buildMap);
}

/** `generate` with the build step injected (tests drive the re-roll path with it). */
export function generateWith(seed: number, preset: MapPresetId, build: BuildAttempt): GeneratedMap {
  let last: string[] = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { map, missed } = build(attemptSeed(seed, attempt), preset);
    const problems = [...missed.map((n) => `required river ${n} not laid`), ...hardRuleViolations(map, preset)];
    if (problems.length === 0) return { ...map, seed, attempt };
    last = problems;
  }
  throw new MapGenError(seed, preset, last);
}

/** Rivers keep this far from the map edge (the rule is 3; one more for margin). */
const RIVER_EDGE = 4;
/** Longest run of one flow direction a laid river may have. */
const MAX_STRAIGHT_RIVER = 10;
/** Terrace edges longer than this get a sideways bump. */
const MAX_EDGE_RUN = 11;
/** Centre of the start parcel along either axis. */
const START_C = (START_LO + START_HI - 1) / 2;

/** One attempt: the whole pipeline from one seed, unchecked. */
export function buildMap(seed: number, preset: MapPresetId): BuiltMap {
  const rng = new Rng(seed);
  const plan = PLANNERS[preset](rng.fork(`plan:${preset}`));
  const { field, entry } = plan;
  wobble(field, rng.fork('wobble').int(2 ** 31), plan.wobble ?? 1);
  const startLevel = startLevelOf(field, plan.startLevels);
  blendStart(field, startLevel, rng.fork('start').int(2 ** 31), plan.startKeep);
  const lakes = [...plan.lakes];
  if (plan.startLake) {
    const { side, r, along } = plan.startLake;
    const out = START_LO - 3, far = START_HI + 2, mid = Math.round(START_C) + along;
    const site = side === Dir.N ? { x: mid, z: out } : side === Dir.S ? { x: mid, z: far } : side === Dir.W ? { x: out, z: mid } : { x: far, z: mid };
    lakes.unshift({ ...site, r });
    basin(field, { ...site, r }, startLevel);
  }

  const lock = corridorLocks(field, entry, startLevel);
  const height = terraceField(field, lock);
  const frozen = new Uint8Array(N_TILES);
  for (let i = 0; i < N_TILES; i++) frozen[i] = lock[i] >= 0 ? 1 : 0;
  breakStraightEdges(height, frozen, MAX_EDGE_RUN);

  const water = new Uint8Array(N_TILES);
  placeSea(height, field, corridorMask(entry, STRIP + 1), water);
  // Lakes keep clear of the corridor and of the start parcel's core (its rim may hold one).
  const lakeBlock = corridorMask(entry, STRIP + 4);
  for (let z = START_LO + 11; z < START_HI - 11; z++) for (let x = START_LO + 11; x < START_HI - 11; x++) lakeBlock[z * MAP_W + x] = 1;
  const lakeRng = rng.fork('lakes');
  for (const site of lakes) placeLake(height, water, lakeBlock, site, lakeRng.int(2 ** 31));

  // Rivers keep clear of the corridor, the map edge and the start parcel's central 24x24.
  const forbidden = corridorMask(entry, STRIP + 6);
  const start = new Uint8Array(N_TILES);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = z * MAP_W + x;
      if (parcelOf(i) === START_PARCEL) start[i] = 1;
      if (Math.min(x, z, MAP_W - 1 - x, MAP_H - 1 - z) < RIVER_EDGE) forbidden[i] = 1;
      if (x >= START_LO + 12 && x < START_HI - 12 && z >= START_LO + 12 && z < START_HI - 12) forbidden[i] = 1;
    }
  }
  const flow = new Uint8Array(N_TILES);
  const probe: GeneratedMap = {
    height, water, flow, ground: new Uint8Array(N_TILES), resource: new Uint8Array(N_TILES), feature: new Uint8Array(N_TILES), entry, seed, attempt: 0,
  };
  const check = (required: boolean) => {
    const out = [...terrainWaterProblems(probe), ...startProblems(probe, preset, required)];
    if (out.length === 0 && riverShapeStats(probe).longestStraightRun > MAX_STRAIGHT_RIVER) out.push('river runs straight too long');
    return out;
  };
  const specs: RiverSpec[] = plan.rivers.map(({ throughStart, ...r }) => ({
    ...r, required: throughStart, via: throughStart ? startVias(plan.startSides ?? [0, 1, 2, 3].filter((d) => d !== entrySide(entry))) : undefined,
  }));
  const { missed } = layRivers({ height, water, flow, lock, forbidden, check }, specs, rng.fork('rivers'));

  // Rivers and shores leave new straight edges; break those too, never touching water or its banks.
  for (let i = 0; i < N_TILES; i++) {
    if (water[i] === 0) continue;
    const x = i % MAP_W, z = (i / MAP_W) | 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, nz = z + dz;
      if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H) frozen[nz * MAP_W + nx] = 1;
    }
  }
  breakStraightEdges(height, frozen, MAX_EDGE_RUN);

  const clear = corridorMask(entry, STRIP);
  const { ground, feature, resource } = paintSurface({ height, water, clear, start }, rng.fork('surface'), plan.style);
  return { map: { height, water, flow, ground, resource, feature, entry: { ...entry }, seed, attempt: 0 }, missed };
}

/** Points in the side bands of the start parcel, 5 tiles in from each given side. */
function startVias(sides: Dir[]): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const c = Math.round(START_C);
  for (const side of sides) {
    for (const t of [c - 10, c, c + 10]) {
      if (side === Dir.N) out.push({ x: t, z: START_LO + 5 });
      else if (side === Dir.S) out.push({ x: t, z: START_HI - 6 });
      else if (side === Dir.W) out.push({ x: START_LO + 5, z: t });
      else out.push({ x: START_HI - 6, z: t });
    }
  }
  return out;
}

/**
 * Warps the field by a few tiles (low-frequency noise offsets) and adds a small bump away from
 * the start parcel, so terrace edges wobble instead of following the broad noise's long, gentle
 * contours.
 */
function wobble(field: Float32Array, seed: number, strength: number): void {
  const wx = noiseField(seed, 1 / 15, 2), wz = noiseField(seed + 7, 1 / 15, 2), bump = noiseField(seed + 2, 1 / 16, 2);
  const lx = noiseField(seed + 3, 1 / 34, 2), lz = noiseField(seed + 4, 1 / 34, 2);
  const src = field.slice();
  const at = (x: number, z: number) => src[Math.min(MAP_H - 1, Math.max(0, z)) * MAP_W + Math.min(MAP_W - 1, Math.max(0, x))];
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const out = Math.max(START_LO - x, x - START_HI + 1, START_LO - z, z - START_HI + 1);
      const i = z * MAP_W + x, a = strength * smoothstep(0, 12, out);
      const fx = x + a * (6 * (wx[i] - 0.5) + 16 * (lx[i] - 0.5)), fz = z + a * (6 * (wz[i] - 0.5) + 16 * (lz[i] - 0.5));
      const x0 = Math.floor(fx), z0 = Math.floor(fz), tx = fx - x0, tz = fz - z0;
      // Plus a small bump, which moves the contours of nearly flat ground a long way.
      field[i] = (at(x0, z0) * (1 - tx) + at(x0 + 1, z0) * tx) * (1 - tz) + (at(x0, z0 + 1) * (1 - tx) + at(x0 + 1, z0 + 1) * tx) * tz
        + a * 0.5 * (bump[i] - 0.5);
    }
  }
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
