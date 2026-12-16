// Sea and lakes. Water never changes heights: a water tile is water at its own level.
import { Water } from '../types';
import * as T from '../types';
import { valueNoise } from './noise';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W } = T;
/** Water kinds as plain numbers (enum members can be slow getters under some loaders). */
const NONE = Water.None, SEA = Water.Sea, RIVER = Water.River, LAKE = Water.Lake;

const N = MAP_W * MAP_H;
const DX4 = [0, 1, 0, -1], DZ4 = [-1, 0, 1, 0];

/** Visits the 4-connected component of `start` among tiles where `ok` holds; returns its tiles. */
function component(start: number, ok: (i: number) => boolean, seen: Uint8Array, stack: Int32Array): number[] {
  const out: number[] = [];
  let top = 0;
  stack[top++] = start;
  seen[start] = 1;
  while (top > 0) {
    const i = stack[--top];
    out.push(i);
    const x = i % MAP_W, z = (i / MAP_W) | 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX4[d], nz = z + DZ4[d];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      const j = nz * MAP_W + nx;
      if (!seen[j] && ok(j)) { seen[j] = 1; stack[top++] = j; }
    }
  }
  return out;
}

/**
 * Sea = level-0 tiles below sea level (field < 0), smoothed, in bodies that touch the map
 * edge or are large. Small enclosed bodies become level-0 lakes; tiny ones stay land.
 * `blocked` tiles never get water.
 */
export function placeSea(height: Uint8Array, field: Float32Array, blocked: Uint8Array, water: Uint8Array): void {
  const wet = new Uint8Array(N);
  for (let i = 0; i < N; i++) wet[i] = height[i] === 0 && field[i] < 0 && !blocked[i] ? 1 : 0;
  // Majority smoothing of the coastline (only level-0, unblocked tiles may change).
  for (let pass = 0; pass < 2; pass++) {
    const src = wet.slice();
    for (let z = 1; z < MAP_H - 1; z++) {
      for (let x = 1; x < MAP_W - 1; x++) {
        const i = z * MAP_W + x;
        if (height[i] !== 0 || blocked[i]) continue;
        let n = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) n += src[i + dz * MAP_W + dx];
        wet[i] = n >= 5 ? 1 : 0;
      }
    }
  }
  const seen = new Uint8Array(N), stack = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (!wet[s] || seen[s]) continue;
    const tiles = component(s, (j) => wet[j] === 1, seen, stack);
    const touchesEdge = tiles.some((i) => {
      const x = i % MAP_W, z = (i / MAP_W) | 0;
      return x === 0 || z === 0 || x === MAP_W - 1 || z === MAP_H - 1;
    });
    const kind = touchesEdge || tiles.length >= 1500 ? SEA : tiles.length >= 30 ? LAKE : NONE;
    for (const i of tiles) water[i] = kind;
  }
  // Tiny level-0 land specks inside water join the water around them.
  seen.fill(0);
  for (let s = 0; s < N; s++) {
    if (seen[s] || water[s] !== NONE || height[s] !== 0 || blocked[s]) continue;
    const tiles = component(s, (j) => water[j] === NONE && height[j] === 0 && !blocked[j], seen, stack);
    if (tiles.length >= 10) continue;
    let kind: number = NONE, enclosed = true;
    for (const i of tiles) {
      const x = i % MAP_W, z = (i / MAP_W) | 0;
      for (let d = 0; d < 4; d++) {
        const nx = x + DX4[d], nz = z + DZ4[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) { enclosed = false; continue; }
        const j = nz * MAP_W + nx;
        if (water[j] !== NONE) kind = water[j];
        else if (height[j] !== 0 || blocked[j]) enclosed = false;
      }
    }
    if (enclosed && kind !== NONE) for (const i of tiles) water[i] = kind;
  }
}

export interface LakeSite { x: number; z: number; r: number }

/**
 * Fills a noisy disc around the site with lake water at the centre tile's level. Only tiles
 * whose 8 neighbours are all at least that level take water, so a lake never spills over a
 * cliff edge. Returns the number of lake tiles.
 */
export function placeLake(height: Uint8Array, water: Uint8Array, blocked: Uint8Array, site: LakeSite, seed: number): number {
  const c = site.z * MAP_W + site.x;
  const level = height[c];
  const ok = new Uint8Array(N);
  const r = site.r;
  for (let z = Math.max(1, site.z - 2 * r); z < Math.min(MAP_H - 1, site.z + 2 * r); z++) {
    for (let x = Math.max(1, site.x - 2 * r); x < Math.min(MAP_W - 1, site.x + 2 * r); x++) {
      const i = z * MAP_W + x;
      if (height[i] !== level || blocked[i] || water[i] !== NONE) continue;
      const d = Math.hypot(x - site.x, z - site.z) / r + 0.6 * (valueNoise(x / 9, z / 9, seed) - 0.5);
      if (d >= 1) continue;
      let rim = true;
      for (let dz = -1; dz <= 1 && rim; dz++) for (let dx = -1; dx <= 1; dx++) if (height[i + dz * MAP_W + dx] < level) rim = false;
      if (rim) ok[i] = 1;
    }
  }
  if (!ok[c]) return 0;
  const tiles = component(c, (j) => ok[j] === 1, new Uint8Array(N), new Int32Array(N));
  for (const i of tiles) water[i] = LAKE;
  return tiles.length;
}
