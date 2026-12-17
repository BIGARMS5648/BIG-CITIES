import { describe, expect, it } from 'vitest';
import { LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import { CLIFF_MODELS, cellCliffPieces, quadrantMask } from './cliffs';

const HALF_PI = Math.PI / 2;

/** A flat map at `level` with the listed tiles overridden. */
function heights(level: number, overrides: [x: number, z: number, h: number][] = []): Uint8Array {
  const h = new Uint8Array(MAP_W * MAP_H).fill(level);
  for (const [x, z, v] of overrides) h[z * MAP_W + x] = v;
  return h;
}

// Convention under test (see cliffs.ts): cellCliffPieces(h, x, z) describes the dual cell centred on the
// south-east corner of tile (x, z); its quadrants are NW = (x, z), NE = (x+1, z), SE = (x+1, z+1),
// SW = (x, z+1). rotY = 0 means the cliff face looks north (-Z); each +π/2 turns the facing
// N → W → S → E (three.js rotation about +Y).
describe('cellCliffPieces (the dual-grid cell at the SE corner of tile x, z)', () => {
  it('returns no pieces on flat ground', () => {
    expect(cellCliffPieces(heights(2), 50, 50)).toEqual([]);
  });

  it('returns one straight piece facing east (rotY 3π/2) when the east column is one level lower', () => {
    const h = heights(2, [[51, 50, 1], [51, 51, 1]]);
    expect(cellCliffPieces(h, 50, 50)).toEqual([{ model: CLIFF_MODELS.straight, rotY: 3 * HALF_PI, y: 1 * LEVEL_H }]);
  });

  it('returns one straight piece facing north (rotY 0) when the north row is one level lower', () => {
    const h = heights(3, [[50, 50, 2], [51, 50, 2]]);
    expect(cellCliffPieces(h, 50, 50)).toEqual([{ model: CLIFF_MODELS.straight, rotY: 0, y: 2 * LEVEL_H }]);
  });

  it('returns an outer corner piece facing east and south (rotY 3π/2) when east and south are lower', () => {
    // Tile (50,50) is the only high tile of the cell: an outer corner of the plateau.
    const h = heights(1, [[50, 50, 2]]);
    expect(cellCliffPieces(h, 50, 50)).toEqual([{ model: CLIFF_MODELS.outer, rotY: 3 * HALF_PI, y: 1 * LEVEL_H }]);
  });

  it('returns an inner corner piece with its low notch at south-east (rotY 3π/2) when only the south-east diagonal is lower', () => {
    const h = heights(2, [[51, 51, 1]]);
    expect(cellCliffPieces(h, 50, 50)).toEqual([{ model: CLIFF_MODELS.inner, rotY: 3 * HALF_PI, y: 1 * LEVEL_H }]);
  });

  it('returns two outer corners for a diagonal saddle', () => {
    const h = heights(0, [[50, 50, 1], [51, 51, 1]]);
    const pieces = cellCliffPieces(h, 50, 50);
    expect(pieces).toHaveLength(2);
    expect(pieces.every((p) => p.model === CLIFF_MODELS.outer && p.y === 0)).toBe(true);
    expect(pieces.map((p) => p.rotY).sort()).toEqual([HALF_PI, 3 * HALF_PI]);
  });

  it('stacks one piece per level when neighbours differ by more than one level (never throws)', () => {
    const h = heights(4, [[51, 50, 1], [51, 51, 1]]);
    const pieces = cellCliffPieces(h, 50, 50);
    expect(pieces.map((p) => p.y)).toEqual([1, 2, 3].map((l) => l * LEVEL_H));
    expect(pieces.every((p) => p.model === CLIFF_MODELS.straight && p.rotY === 3 * HALF_PI)).toBe(true);
  });

  it('clamps out-of-map corners to the nearest tile instead of throwing', () => {
    const h = heights(1, [[MAP_W - 1, MAP_H - 1, 2]]);
    expect(cellCliffPieces(h, MAP_W - 1, MAP_H - 1)).toEqual([]);
    expect(cellCliffPieces(h, -1, -1)).toEqual([]);
    expect(cellCliffPieces(h, MAP_W - 2, MAP_H - 2)).toEqual([{ model: CLIFF_MODELS.outer, rotY: HALF_PI, y: LEVEL_H }]);
  });
});

describe('quadrantMask', () => {
  it('sets bit q (NW=0, NE=1, SE=2, SW=3) for quadrants at or above the level', () => {
    const h = heights(1, [[50, 50, 2], [51, 51, 2]]);
    expect(quadrantMask(h, 50, 50, 2)).toBe(0b0101);
    expect(quadrantMask(h, 50, 50, 1)).toBe(0b1111);
  });
});
