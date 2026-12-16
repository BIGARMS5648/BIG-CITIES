import * as T from '../types';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W } = T;

export const N_TILES = MAP_W * MAP_H;
/** 8-neighbourhood offsets, starting east and going clockwise (+Z is south). */
export const DX8 = [1, 1, 0, -1, -1, -1, 0, 1];
export const DZ8 = [0, 1, 1, 1, 0, -1, -1, -1];

/**
 * Chebyshev distance from every tile to the nearest marked tile, capped at 255, plus the
 * index of that nearest tile (-1 when none). Breadth-first over 8 neighbours.
 */
export function distanceField(mark: (i: number) => boolean): { dist: Uint8Array; from: Int32Array } {
  const dist = new Uint8Array(N_TILES).fill(255);
  const from = new Int32Array(N_TILES).fill(-1);
  const q = new Int32Array(N_TILES);
  let head = 0, tail = 0;
  for (let i = 0; i < N_TILES; i++) if (mark(i)) { dist[i] = 0; from[i] = i; q[tail++] = i; }
  while (head < tail) {
    const i = q[head++], x = i % MAP_W, z = (i / MAP_W) | 0, nd = dist[i] + 1;
    if (nd > 254) continue;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX8[k], nz = z + DZ8[k];
      if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
      const j = nz * MAP_W + nx;
      if (dist[j] > nd) { dist[j] = nd; from[j] = from[i]; q[tail++] = j; }
    }
  }
  return { dist, from };
}
