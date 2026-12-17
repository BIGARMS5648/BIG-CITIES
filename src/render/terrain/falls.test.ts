import { BufferGeometry, Color } from 'three';
import { describe, expect, it } from 'vitest';
import { LEVEL_H, MAP_W, Water } from '../../sim/types';
import { World } from '../../sim/world';
import { buildChunkGeometry, cliffFace, type TerrainKit } from './chunks';
import { TerrainField } from './groundField';
import { faceInset, WATER_DEPTH } from './water';

// A straight cliff piece shaped like the Nature Kit one: a face leaning back from z 0.08 (foot) to
// 0.33 (top) inside the high half of the cell, and a flat top behind it. Local +z is the high side.
function straightPiece() {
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

const piece = straightPiece();
const pieces = { straight: piece, outer: piece, inner: piece };
const kit = {
  pieces: { rock: pieces, stone: pieces },
  grass: new Color(0.1, 0.4, 0.05), sand: new Color(0.6, 0.5, 0.3), stone: new Color(0.4, 0.4, 0.4), cliff: new Color(0.4, 0.3, 0.2),
  face: cliffFace(piece),
  // The stripe: the unit rectangle as two triangles.
  water: { color: new Color(0.2, 0.4, 0.6), fallColor: new Color(0.5, 0.8, 0.9), stripe: new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]) },
} as unknown as TerrainKit;

/** Level 1 north of z = 10, level 0 south of it; a river two tiles wide (x 5..6) falls over the step. */
function build(xs = [5, 6]) {
  const w = World.empty();
  for (let z = 0; z < 16; z++)
    for (let x = 0; x < MAP_W; x++) w.height[z * MAP_W + x] = z < 10 ? 1 : 0;
  for (let z = 0; z < 16; z++) for (const x of xs) w.water[z * MAP_W + x] = Water.River;
  return buildChunkGeometry(w, new TerrainField(w, kit), kit, 0, 0).water as BufferGeometry;
}

describe('waterfalls', () => {
  it('reads the face of the straight piece', () => {
    expect(kit.face.foot).toBeCloseTo(0.08, 5);
    expect(kit.face.slope).toBeCloseTo(0.25, 5);
  });

  it('lays the sheet on the cliff face, behind the cell line, and ends the upper water at its top', () => {
    const g = build();
    const p = g.getAttribute('position'), a = g.getAttribute('aWater');
    const sUp = LEVEL_H - WATER_DEPTH;
    const top = faceInset(kit.face, sUp, -0.03, LEVEL_H);
    let sheet = 0, upper = 0;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (x < 5 || x > 7) continue;
      if (a.getW(i) > 0.5) {
        sheet++;
        // On the face: behind the line z = 10 by the face's inset at that height.
        expect(z).toBeLessThan(10);
        expect(z).toBeGreaterThan(10 - kit.face.foot - kit.face.slope);
      } else if (Math.abs(y - sUp) < 1e-6 && z > 9) {
        upper++;
        // The upper surface stops where the sheet starts (no lip of water over the fall).
        expect(z).toBeLessThanOrEqual(10 - top + 1e-6);
      }
    }
    expect(sheet).toBeGreaterThan(0);
    expect(upper).toBeGreaterThan(0);
  });

  it('every sheet triangle lies on the face (cut at its bend), so neighbouring sheets close with no rock seam', () => {
    // Three tiles wide: the middle lower tile has a deeper bed, so the sheets have different bottoms.
    const g = build([5, 6, 7]);
    const p = g.getAttribute('position'), a = g.getAttribute('aWater');
    const onFace = (y: number) => 10 - faceInset(kit.face, y, -0.03, LEVEL_H);
    let tris = 0;
    const bottoms = new Set<string>();
    for (let t = 0; t < p.count; t += 3) {
      if (a.getW(t) < 0.5) continue;
      tris++;
      let cy = 0, cz = 0;
      for (let k = 0; k < 3; k++) {
        expect(p.getZ(t + k)).toBeCloseTo(onFace(p.getY(t + k)), 5);
        cy += p.getY(t + k) / 3;
        cz += p.getZ(t + k) / 3;
        bottoms.add(p.getY(t + k).toFixed(4));
      }
      // A triangle spanning the bend would bulge off the face (the gap the rock showed through).
      expect(cz).toBeCloseTo(onFace(cy), 5);
    }
    expect(tris).toBeGreaterThan(0);
  });
});
