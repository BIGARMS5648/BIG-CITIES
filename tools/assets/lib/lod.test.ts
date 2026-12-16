import { describe, expect, test } from 'vitest';
import { computeBbox, type BakedMesh } from './bake.mjs';
import { LOD_MAX_RATIO, makeLod } from './lod.mjs';

function meshOf(positions: number[], indices: number[], color: (i: number) => number[] = () => [0.5, 0.5, 0.5]): BakedMesh {
  const n = positions.length / 3;
  const normals = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    normals[i * 3 + 1] = 1;
    colors.set(color(i), i * 3);
  }
  const pos = new Float32Array(positions);
  return {
    positions: pos,
    normals,
    colors,
    indices: new Uint32Array(indices),
    primitives: 1,
    attributes: ['POSITION', 'NORMAL', 'COLOR_0'],
    bbox: computeBbox(pos),
    tris: indices.length / 3,
  };
}

/** Flat n×n quad grid on y = 0 (2n² triangles), welded. */
function grid(n: number, color?: (i: number) => number[]): BakedMesh {
  const pos: number[] = [], idx: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) pos.push(x / n, 0, z / n);
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  return meshOf(pos, idx, color);
}

/** n×n grid with scrambled heights (0..0.4): almost every collapse would change the shape. */
function spikes(n: number): BakedMesh {
  const g = grid(n);
  for (let i = 0; i < g.positions.length / 3; i++) {
    const x = i % (n + 1), z = Math.floor(i / (n + 1));
    g.positions[i * 3 + 1] = ((x * 7 + z * 13) % 5) * 0.1;
  }
  g.bbox = computeBbox(g.positions);
  return g;
}

describe('LOD', () => {
  test('no @1 at 400 triangles or fewer', async () => {
    const small = grid(14); // 392 tris
    expect(small.tris).toBeLessThanOrEqual(400);
    expect(await makeLod(small)).toBeNull();
  });

  test('a mesh that simplifies well gets an @1 near a quarter of the triangles', async () => {
    const big = grid(20); // 800 tris
    const lod = await makeLod(big);
    expect(lod).not.toBeNull();
    expect(lod!.tris).toBeLessThanOrEqual(big.tris * LOD_MAX_RATIO);
    expect(lod!.primitives).toBe(1);
    // Unused vertices are dropped and the outline is unchanged.
    expect(lod!.positions.length).toBeLessThan(big.positions.length);
    expect(lod!.bbox).toEqual(big.bbox);
  });

  test('@1 is dropped when the result keeps more than 60% of the triangles', async () => {
    const rough = spikes(20); // 800 tris
    expect(await makeLod(rough)).toBeNull();
  });

  test('colour borders survive simplification', async () => {
    // Left half red, right half blue, borders split so every vertex has a single colour.
    const n = 20;
    const left = grid(n, () => [1, 0, 0]);
    const right = grid(n, () => [0, 0, 1]);
    for (let i = 0; i < right.positions.length; i += 3) right.positions[i] += 1;
    const pos = new Float32Array([...left.positions, ...right.positions]);
    const both: BakedMesh = {
      ...left,
      positions: pos,
      normals: new Float32Array([...left.normals, ...right.normals]),
      colors: new Float32Array([...left.colors, ...right.colors]),
      indices: new Uint32Array([...left.indices, ...Array.from(right.indices, (i) => i + left.positions.length / 3)]),
      tris: left.tris * 2,
      bbox: computeBbox(pos),
    };
    const lod = (await makeLod(both))!;
    expect(lod).not.toBeNull();
    for (let t = 0; t < lod.indices.length; t += 3) {
      const reds = [0, 1, 2].map((k) => lod.colors[lod.indices[t + k] * 3]);
      expect(new Set(reds).size).toBe(1); // no triangle mixes the two colours
    }
  });
});
