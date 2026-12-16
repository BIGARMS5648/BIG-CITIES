import { Dir, inBounds, tileIdx, tileX, tileZ, type TileIndex } from '../types';
import * as T from '../types';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { DX, DZ, MAP_H, MAP_W, PARCEL } = T;

/** The entry highway corridor: a straight run of `length` tiles from the edge tile `idx` along `dir`. */
export interface MapEntry { idx: TileIndex; dir: Dir; length: number }

/** First tile of the start parcel (2,2) along either axis. */
export const START_LO = 2 * PARCEL;
export const START_HI = 3 * PARCEL; // exclusive
/** Corridor half-width of the land/no-feature strip, and of the equal-level strip. */
export const STRIP = 2;
export const FLAT_STRIP = 1;
/** Minimum distance (tiles) between level changes along the corridor and from its ends. */
export const STEP_GAP = 8;

/**
 * Builds the corridor that enters from the edge opposite `dir` along the line `c`
 * (x for N/S entries, z for E/W) and ends exactly 2 tiles inside the start parcel.
 */
export function makeEntry(dir: Dir, c: number): MapEntry {
  switch (dir) {
    case Dir.S: return { idx: tileIdx(c, 0), dir, length: START_LO + 2 };
    case Dir.N: return { idx: tileIdx(c, MAP_H - 1), dir, length: MAP_H - (START_HI - 2) };
    case Dir.E: return { idx: tileIdx(0, c), dir, length: START_LO + 2 };
    default: return { idx: tileIdx(MAP_W - 1, c), dir, length: MAP_W - (START_HI - 2) };
  }
}

/** Tile at position `i` along the corridor and lateral offset `off`, or -1 when off the map. */
export function corridorTile(e: MapEntry, i: number, off: number): TileIndex {
  const ox = DZ[e.dir] !== 0 ? off : 0;
  const oz = DX[e.dir] !== 0 ? off : 0;
  const x = tileX(e.idx) + DX[e.dir] * i + ox;
  const z = tileZ(e.idx) + DZ[e.dir] * i + oz;
  return inBounds(x, z) ? tileIdx(x, z) : -1;
}

/** Marks every tile within `radius` (Chebyshev) of the corridor centre line. */
export function corridorMask(e: MapEntry, radius: number): Uint8Array {
  const m = new Uint8Array(MAP_W * MAP_H);
  const x0 = tileX(e.idx), z0 = tileZ(e.idx);
  const x1 = x0 + DX[e.dir] * (e.length - 1), z1 = z0 + DZ[e.dir] * (e.length - 1);
  const lx = Math.max(0, Math.min(x0, x1) - radius), hx = Math.min(MAP_W - 1, Math.max(x0, x1) + radius);
  const lz = Math.max(0, Math.min(z0, z1) - radius), hz = Math.min(MAP_H - 1, Math.max(z0, z1) + radius);
  for (let z = lz; z <= hz; z++) for (let x = lx; x <= hx; x++) m[tileIdx(x, z)] = 1;
  return m;
}

/**
 * Level profile along the corridor. `target[i]` is the natural level at position i; the result
 * changes by single steps only, at even positions (2x2 block boundaries), at least `gap` tiles
 * apart and from both ends, and ends at `endLevel` (the start plateau).
 */
export function corridorProfile(target: Float32Array, endLevel: number, gap = 10): Uint8Array {
  const n = target.length;
  const p = new Uint8Array(n);
  let cur = endLevel, lastStep = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    // A step "at i+1" means p[i] differs from p[i+1].
    const s = i + 1;
    const want = Math.round(target[i]);
    if (s < n && s % 2 === 0 && s >= gap && n - s >= gap && lastStep - s >= gap && want !== cur) {
      cur += want > cur ? 1 : -1;
      lastStep = s;
    }
    p[i] = cur;
  }
  return p;
}
