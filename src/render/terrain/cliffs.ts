// Cliff auto-tiling on a dual grid (Nature Kit half-height cliff pieces, one level = LEVEL_H).
//
// Convention. A cliff "cell" is centred on a tile corner. cellCliffPieces(height, x, z) describes the cell
// centred on the SOUTH-EAST corner of tile (x, z), i.e. at world (x + 1, z + 1). Its four quadrants
// are the four tiles touching that corner, numbered clockwise seen from above:
//   NW = 0 → (x, z)   NE = 1 → (x+1, z)   SE = 2 → (x+1, z+1)   SW = 3 → (x, z+1)
// For every level step inside the cell, the tiles on the high side are the "high quadrants". The
// Kenney pieces then sit on the high tiles' side of the tile boundary, their face looking outward
// (toward the lower tiles), so the lower tiles stay completely free to build on.
//
// rotY (radians, multiple of π/2, three.js rotation about +Y): 0 = the piece as authored, whose
// face looks north (-Z). Each +π/2 turns the facing N → W → S → E. As authored:
//   straight: high quadrants SW + SE (high ground to the south), face looks north
//   outer:    high quadrant SW only (a plateau corner), faces look north and east
//   inner:    every quadrant high except NE (the low notch), faces look into the notch
// Rotating by k·π/2 moves quadrant q to quadrant (q - k) mod 4.
import { LEVEL_H, MAP_H, MAP_W } from '../../sim/types';

// Module-local copies of hot constants (see docs/quality-log.md).
const W = MAP_W, H = MAP_H, LH = LEVEL_H;

export const CLIFF_MODELS = {
  straight: 'nature-kit/cliff_half_rock',
  outer: 'nature-kit/cliff_halfCorner_rock',
  inner: 'nature-kit/cliff_halfCornerInner_rock',
} as const;

export interface CliffPiece {
  /** Model id (the `_rock` variant; the terrain builder swaps in `_stone` on rocky ground). */
  model: string;
  /** Rotation about +Y, see the convention above. */
  rotY: number;
  /** World Y of the piece's foot: the lower level of the step × LEVEL_H. */
  y: number;
}

/** Quadrant offsets (dx, dz) from tile (x, z), in quadrant order NW, NE, SE, SW. */
export const QUAD_DX = [0, 1, 1, 0] as const;
export const QUAD_DZ = [0, 0, 1, 1] as const;

const STRAIGHT = 0b1100; // SE + SW
const OUTER = 0b1000; // SW
const INNER = 0b1101; // NW + SE + SW

/** Moves quadrant bit q to (q - k) mod 4. */
function rotateMask(mask: number, k: number): number {
  let out = 0;
  for (let q = 0; q < 4; q++) if (mask & (1 << q)) out |= 1 << ((q - k + 4) & 3);
  return out;
}

/** The k (0..3) for which rotating `canonical` by k·π/2 gives `mask`, or -1. */
function rotationOf(canonical: number, mask: number): number {
  for (let k = 0; k < 4; k++) if (rotateMask(canonical, k) === mask) return k;
  return -1;
}

const clampX = (x: number) => (x < 0 ? 0 : x >= W ? W - 1 : x);
const clampZ = (z: number) => (z < 0 ? 0 : z >= H ? H - 1 : z);

/** Level of the tile at quadrant q of the cell at tile (x, z); out-of-map tiles clamp to the edge. */
export function quadrantLevel(height: Uint8Array, x: number, z: number, q: number): number {
  return height[clampZ(z + QUAD_DZ[q]) * W + clampX(x + QUAD_DX[q])];
}

/** Bit q is set when quadrant q of the cell at tile (x, z) is at or above `level`. */
export function quadrantMask(height: Uint8Array, x: number, z: number, level: number): number {
  let m = 0;
  for (let q = 0; q < 4; q++) if (quadrantLevel(height, x, z, q) >= level) m |= 1 << q;
  return m;
}

/** Pieces for one level step whose high quadrants are `mask` (not 0, not 15). */
export function piecesForMask(mask: number, y: number, out: CliffPiece[] = []): CliffPiece[] {
  const push = (model: string, k: number) => out.push({ model, rotY: k * (Math.PI / 2), y });
  let k = rotationOf(STRAIGHT, mask);
  if (k >= 0) return push(CLIFF_MODELS.straight, k), out;
  k = rotationOf(INNER, mask);
  if (k >= 0) return push(CLIFF_MODELS.inner, k), out;
  // One high quadrant, or two diagonal ones (a saddle): one outer corner per high quadrant.
  for (let q = 0; q < 4; q++) if (mask & (1 << q)) push(CLIFF_MODELS.outer, rotationOf(OUTER, 1 << q));
  return out;
}

/**
 * Cliff pieces of the dual-grid CELL centred on the south-east corner of tile (x, z) (its quadrants
 * are the tiles (x, z), (x+1, z), (x+1, z+1), (x, z+1)) — not of the tile itself. The chunk builder
 * uses the same convention through quadrantMask/piecesForMask. Level differences of
 * more than one are stacked (one piece set per level); out-of-map tiles clamp to the map edge.
 */
export function cellCliffPieces(height: Uint8Array, x: number, z: number): CliffPiece[] {
  let lo = 255, hi = 0;
  for (let q = 0; q < 4; q++) {
    const l = quadrantLevel(height, x, z, q);
    if (l < lo) lo = l;
    if (l > hi) hi = l;
  }
  const out: CliffPiece[] = [];
  for (let t = lo + 1; t <= hi; t++) piecesForMask(quadrantMask(height, x, z, t), (t - 1) * LH, out);
  return out;
}
