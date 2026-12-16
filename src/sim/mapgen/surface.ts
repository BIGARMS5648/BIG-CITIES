// Ground type, natural features and resources, painted over finished terrain and water.
import { Feature, Ground, Resource, Water } from '../types';
import * as T from '../types';
import type { Rng } from '../rng';
import { distanceField } from './grid';
import * as G from './grid';
import { noiseField, smoothstep } from './noise';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W } = T;
/** Water kinds as plain numbers (enum members can be slow getters under some loaders). */
const NONE = Water.None, SEA = Water.Sea, RIVER = Water.River, LAKE = Water.Lake;
const { DX8, DZ8, N_TILES } = G;

export interface SurfaceStyle {
  /** Added to the forest noise before thresholding (more or fewer woods). */
  forest: number;
  /** Extra forest on high ground (per level above 2). */
  forestHigh: number;
  /** Share of broadleaf trees that become pines (0..1), on top of the high-ground pines. */
  pine: number;
  /** Palm chance on sand near water. */
  palm: number;
  /** Rock-noise threshold above which ground at level 3+ is bare rock (lower = rockier hills). */
  hillRock: number;
}

/** Feature cap inside the start parcel (the rule allows 6 %). */
const START_FEATURE_CAP = 0.05;
/** Ore tiles wanted on maps with little high rock. */
const ORE_MIN = 240;

export interface SurfaceInput {
  height: Uint8Array; water: Uint8Array;
  /** Tiles that must stay free of features (corridor strip). */
  clear: Uint8Array;
  /** Start parcel tiles. */
  start: Uint8Array;
}

export interface SurfaceOutput { ground: Uint8Array; feature: Uint8Array; resource: Uint8Array }

export function paintSurface(inp: SurfaceInput, rng: Rng, style: SurfaceStyle): SurfaceOutput {
  const { height, water } = inp;
  const ground = new Uint8Array(N_TILES), feature = new Uint8Array(N_TILES), resource = new Uint8Array(N_TILES);
  const rockN = noiseField(rng.int(2 ** 31), 1 / 18, 3);
  const sandN = noiseField(rng.int(2 ** 31), 1 / 8, 2);
  const forestN = noiseField(rng.int(2 ** 31), 1 / 40, 4);
  const meadowN = noiseField(rng.int(2 ** 31), 1 / 25, 2);
  const pineN = noiseField(rng.int(2 ** 31), 1 / 60, 2);
  const oreN = noiseField(rng.int(2 ** 31), 1 / 14, 3);
  const pick = rng.fork('features');

  const standing = (i: number) => water[i] === SEA || water[i] === LAKE;
  const toStanding = distanceField(standing);
  // Fertile land follows lakes and the wider rivers (tiles in a 2x2 block of river); a
  // one-tile brook alone does not make farmland.
  const wide = new Uint8Array(N_TILES);
  for (let i = 0; i < N_TILES - MAP_W - 1; i++) {
    if (i % MAP_W === MAP_W - 1) continue;
    if (water[i] === RIVER && water[i + 1] === RIVER && water[i + MAP_W] === RIVER && water[i + MAP_W + 1] === RIVER) {
      wide[i] = wide[i + 1] = wide[i + MAP_W] = wide[i + MAP_W + 1] = 1;
    }
  }
  const toFresh = distanceField((i) => wide[i] === 1 || water[i] === LAKE).dist;
  const toLand = distanceField((i) => water[i] === NONE).dist;

  const lowerAround = (x: number, z: number, h: number, step: number) => {
    for (let k = 0; k < 8; k += step) {
      const nx = x + DX8[k], nz = z + DZ8[k];
      if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H && height[nz * MAP_W + nx] < h) return true;
    }
    return false;
  };
  const higherAround = (x: number, z: number, h: number) => {
    for (let k = 0; k < 8; k += 2) {
      const nx = x + DX8[k], nz = z + DZ8[k];
      if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H && height[nz * MAP_W + nx] > h) return true;
    }
    return false;
  };

  for (let i = 0; i < N_TILES; i++) {
    const x = i % MAP_W, z = (i / MAP_W) | 0, h = height[i];
    if (water[i] !== NONE) { ground[i] = Ground.Sand; continue; }
    const shore = toStanding.dist[i] <= (sandN[i] > 0.5 ? 2 : 1) && height[toStanding.from[i]] === h;
    if (h === 0 || shore) ground[i] = Ground.Sand;
    else if (h >= 5) ground[i] = Ground.Rock;
    else if ((h >= 2 && rockN[i] > 0.6 && lowerAround(x, z, h, 1)) || (h >= 3 && !inp.start[i] && rockN[i] > style.hillRock)) ground[i] = Ground.Rock;
    else ground[i] = Ground.Grass;
  }

  const density = (i: number) => forestN[i] + style.forest + style.forestHigh * Math.max(0, height[i] - 2);
  let startTiles = 0;
  const startFeatures: number[] = [];
  for (let i = 0; i < N_TILES; i++) {
    const r = pick.next(), r2 = pick.next();
    if (inp.start[i]) startTiles++;
    if (water[i] !== NONE || inp.clear[i]) continue;
    const x = i % MAP_W, z = (i / MAP_W) | 0, h = height[i];
    const scale = inp.start[i] ? 0.15 : 1;
    let f: number = Feature.None;
    if (ground[i] === Ground.Grass) {
      const pTree = smoothstep(0.5, 0.72, density(i)) * 0.8 * scale;
      if (r < pTree) f = h >= 4 || pineN[i] > 1 - style.pine ? Feature.Pine : Feature.Tree;
      else if (r < pTree + 0.02 * scale) f = Feature.Bush;
      else if (meadowN[i] > 0.68 && r < pTree + 0.09 * scale) f = Feature.Flowers;
      else if (higherAround(x, z, h) && r2 < 0.12 * scale) f = r2 < 0.05 * scale ? Feature.Rock : Feature.Stone;
    } else if (ground[i] === Ground.Sand) {
      if (toStanding.dist[i] <= 3 && r < style.palm * scale) f = Feature.Palm;
    } else if (r < 0.08 * scale) f = Feature.Rock;
    else if (r < 0.16 * scale) f = Feature.Stone;
    feature[i] = f;
    if (f !== Feature.None && inp.start[i]) startFeatures.push(i);
  }
  // Keep the start parcel open for building: thin out any excess, evenly.
  const cap = Math.floor(startTiles * START_FEATURE_CAP);
  if (startFeatures.length > cap) {
    const keep = cap / startFeatures.length;
    startFeatures.forEach((i, k) => {
      if (Math.floor((k + 1) * keep) === Math.floor(k * keep)) feature[i] = Feature.None;
    });
  }

  // Ore sits in the noise's highest blobs over rock at level 3+: the top quarter of those
  // tiles, but at least ORE_MIN of them when there are that many (rock-poor maps).
  const oreLand = (i: number) => water[i] === NONE && ground[i] === Ground.Rock && height[i] >= 3;
  const oreVals: number[] = [];
  for (let i = 0; i < N_TILES; i++) if (oreLand(i)) oreVals.push(oreN[i]);
  oreVals.sort((a, b) => b - a);
  const oreCount = Math.min(oreVals.length, Math.max(Math.ceil(0.25 * oreVals.length), ORE_MIN));
  const oreCut = oreCount > 0 ? oreVals[oreCount - 1] : Infinity;

  for (let i = 0; i < N_TILES; i++) {
    const h = height[i];
    if (standing(i)) {
      if (toLand[i] <= 6) resource[i] = Resource.Fish;
      continue;
    }
    if (water[i] !== NONE) continue;
    if (oreLand(i) && oreN[i] >= oreCut) resource[i] = Resource.Ore;
    else if (ground[i] !== Ground.Grass) continue;
    else if (h <= 3 && toFresh[i] <= 6 && isFlat(height, i)) resource[i] = Resource.Fertile;
    else if (density(i) >= 0.62) resource[i] = Resource.Forest;
  }
  return { ground, feature, resource };
}

function isFlat(height: Uint8Array, i: number): boolean {
  const x = i % MAP_W, z = (i / MAP_W) | 0, h = height[i];
  return (x === 0 || height[i - 1] === h) && (x === MAP_W - 1 || height[i + 1] === h)
    && (z === 0 || height[i - MAP_W] === h) && (z === MAP_H - 1 || height[i + MAP_W] === h);
}
