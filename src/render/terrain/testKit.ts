// Test helper: a terrain kit without models whose cliff pieces are all one straight piece shaped
// like the Nature Kit one: a face leaning back from z 0.08 (foot) to 0.33 (top) inside the high half
// of the cell, and a flat lip behind it. Local +z is the high side; y is 0..1 of one level step.
import { Color } from 'three';
import { cliffFace, type TerrainKit } from './chunks';

export function straightCliffPiece() {
  const P: number[] = [], C: number[] = [], L: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], lip: number) => {
    for (const v of [a, b, c, a, c, d]) {
      P.push(...v);
      C.push(0.5, 0.3, 0.2);
      L.push(lip);
    }
  };
  quad([-0.5, 0, 0.08], [0.5, 0, 0.08], [0.5, 1, 0.33], [-0.5, 1, 0.33], 0);
  quad([-0.5, 1, 0.33], [0.5, 1, 0.33], [0.5, 1, 0.5], [-0.5, 1, 0.5], 1);
  return { pos: new Float32Array(P), col: new Float32Array(C), lip: new Uint8Array(L) };
}

/** The kit; `portals` maps tunnel portal models to their heights (none by default). */
export function cliffTestKit(portals: ReadonlyMap<string, number> = new Map()): TerrainKit {
  const piece = straightCliffPiece();
  const pieces = { straight: piece, outer: piece, inner: piece };
  return {
    pieces: { rock: pieces, stone: pieces },
    grass: new Color(0.1, 0.4, 0.05), sand: new Color(0.6, 0.5, 0.3), stone: new Color(0.4, 0.4, 0.4), cliff: new Color(0.4, 0.3, 0.2),
    face: cliffFace(piece),
    // The stripe: the unit rectangle as two triangles.
    water: { color: new Color(0.2, 0.4, 0.6), fallColor: new Color(0.5, 0.8, 0.9), stripe: new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]) },
    portals,
    tunnel: new Color(0.04, 0.05, 0.15),
  } as unknown as TerrainKit;
}
