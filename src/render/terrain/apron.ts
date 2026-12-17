// The apron: non-interactive terrain around the 240×240 map so the city does not sit on a floating
// slab. Each map side's edge profile (the same heights and colours the chunk geometry has on the map
// border) is extruded straight outward for APRON_EXTENT tiles; the four corners are flat squares at
// the corner tile. Water on an edge tile continues outward as water (sea stays sea). The fog takes
// it to the horizon colour. It is a handful of long strips (cheap), never pickable (picking reads
// the tile heightfield), excluded from the ownership tint (the shader skips world xz outside the map)
// and carries no props.
import { BufferAttribute, BufferGeometry, Color } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import type { TerrainField } from './groundField';
import { WATER_DEPTH } from './water';

const W = MAP_W, H = MAP_H, LH = LEVEL_H;

/** How far the apron reaches beyond the map edge, in tiles (beyond the fog's far distance). */
export const APRON_EXTENT = 1500;

interface ProfilePoint {
  u: number;
  y: number;
  c: [number, number, number];
}

/** The four sides: tile at position k along the side, and the world position of (u along, t outward). */
const SIDES = [
  { len: W, tile: (k: number) => k, at: (u: number, t: number) => [u, -t] }, // north
  { len: W, tile: (k: number) => (H - 1) * W + k, at: (u: number, t: number) => [u, H + t] }, // south
  { len: H, tile: (k: number) => k * W, at: (u: number, t: number) => [-t, u] }, // west
  { len: H, tile: (k: number) => k * W + W - 1, at: (u: number, t: number) => [W + t, u] }, // east
] as const;

/** Edge profile of one side: tile centres, and at each tile boundary either one shared vertex
 * (same level: the higher floor wins, like the chunk builder's vertex rule) or a vertical step. */
function sideProfile(world: World, field: TerrainField, side: (typeof SIDES)[number], wall: Color): ProfilePoint[][] {
  const col = (i: number): [number, number, number] => [field.color[i * 3], field.color[i * 3 + 1], field.color[i * 3 + 2]];
  const runs: ProfilePoint[][] = [];
  let run: ProfilePoint[] = [];
  const first = side.tile(0);
  run.push({ u: 0, y: field.floor[first], c: col(first) });
  for (let k = 0; k < side.len; k++) {
    const i = side.tile(k);
    run.push({ u: k + 0.5, y: field.floor[i], c: col(i) });
    if (k === side.len - 1) {
      run.push({ u: side.len, y: field.floor[i], c: col(i) });
      break;
    }
    const j = side.tile(k + 1);
    if (world.height[i] === world.height[j]) {
      const hi = field.floor[i] >= field.floor[j] ? i : j;
      run.push({ u: k + 1, y: field.floor[hi], c: col(hi) });
    } else {
      // A step: end this run on the boundary and add a wall run; the next run starts on the far side.
      run.push({ u: k + 1, y: field.floor[i], c: col(i) });
      runs.push(run);
      const w: [number, number, number] = [wall.r, wall.g, wall.b];
      runs.push([{ u: k + 1, y: field.floor[i], c: w }, { u: k + 1, y: field.floor[j], c: w }]);
      run = [{ u: k + 1, y: field.floor[j], c: col(j) }];
    }
  }
  runs.push(run);
  return runs;
}

function pushQuad(pos: number[], nor: number[], col: number[], q: number[][], c: number[][], doubleSided: boolean): void {
  // q: four corners [x, y, z] in order; c: their colours. Two triangles, flat normal; flipped to
  // face up for ground quads, emitted both ways for walls.
  const emit = (a: number, b: number, d: number) => {
    const ux = q[b][0] - q[a][0], uy = q[b][1] - q[a][1], uz = q[b][2] - q[a][2];
    const wx = q[d][0] - q[a][0], wy = q[d][1] - q[a][1], wz = q[d][2] - q[a][2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len; ny /= len; nz /= len;
    let order = [a, b, d];
    if (!doubleSided && ny < 0) {
      order = [a, d, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    for (const v of order) {
      pos.push(q[v][0], q[v][1], q[v][2]);
      nor.push(nx, ny, nz);
      col.push(c[v][0], c[v][1], c[v][2]);
    }
    if (doubleSided) {
      for (const v of [a, d, b]) {
        pos.push(q[v][0], q[v][1], q[v][2]);
        nor.push(-nx, -ny, -nz);
        col.push(c[v][0], c[v][1], c[v][2]);
      }
    }
  };
  emit(0, 1, 2);
  emit(0, 2, 3);
}

/** Ground strips of the apron (position, normal, color). */
export function buildApronGround(world: World, field: TerrainField, wall: Color, extent = APRON_EXTENT): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [];
  for (const side of SIDES) {
    for (const run of sideProfile(world, field, side, wall)) {
      const isWall = run.length === 2 && run[0].u === run[1].u;
      for (let s = 0; s + 1 < run.length; s++) {
        const a = run[s], b = run[s + 1];
        const [ax, az] = side.at(a.u, 0), [bx, bz] = side.at(b.u, 0);
        const [cx, cz] = side.at(b.u, extent), [dx, dz] = side.at(a.u, extent);
        pushQuad(pos, nor, col, [[ax, a.y, az], [bx, b.y, bz], [cx, b.y, cz], [dx, a.y, dz]], [a.c, b.c, b.c, a.c], isWall);
      }
    }
  }
  // Corners: flat squares at the corner tiles.
  const corners: [number, number, number, number, number][] = [
    [0, -extent, -extent, 0, 0], [W - 1, W, -extent, W + extent, 0],
    [(H - 1) * W, -extent, H, 0, H + extent], [(H - 1) * W + W - 1, W, H, W + extent, H + extent],
  ];
  for (const [i, x0, z0, x1, z1] of corners) {
    const y = field.floor[i], c = [field.color[i * 3], field.color[i * 3 + 1], field.color[i * 3 + 2]];
    pushQuad(pos, nor, col, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [c, c, c, c], false);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.computeBoundingSphere();
  return g;
}

/** Water strips of the apron in the water geometry's layout (aWater, aDepth); null without edge water. */
export function buildApronWater(world: World, field: TerrainField, extent = APRON_EXTENT): BufferGeometry | null {
  const pos: number[] = [], nor: number[] = [], aw: number[] = [], ad: number[] = [];
  const quad = (q: number[][], depthIn: number) => {
    for (const v of [0, 3, 1, 1, 3, 2]) {
      pos.push(q[v][0], q[v][1], q[v][2]);
      nor.push(0, 1, 0);
      aw.push(0, 0, 0, 0);
      ad.push(v === 0 || v === 1 ? depthIn : 1);
    }
  };
  for (const side of SIDES)
    for (let k = 0; k < side.len; k++) {
      const i = side.tile(k);
      if (!world.water[i]) continue;
      const y = world.height[i] * LH - WATER_DEPTH;
      const [ax, az] = side.at(k, 0), [bx, bz] = side.at(k + 1, 0);
      const [cx, cz] = side.at(k + 1, extent), [dx, dz] = side.at(k, extent);
      quad([[ax, y, az], [bx, y, bz], [cx, y, cz], [dx, y, dz]], field.depth[i]);
    }
  const corners: [number, number, number, number, number][] = [
    [0, -extent, -extent, 0, 0], [W - 1, W, -extent, W + extent, 0],
    [(H - 1) * W, -extent, H, 0, H + extent], [(H - 1) * W + W - 1, W, H, W + extent, H + extent],
  ];
  for (const [i, x0, z0, x1, z1] of corners) {
    if (!world.water[i]) continue;
    const y = world.height[i] * LH - WATER_DEPTH;
    quad([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], 1);
  }
  if (!pos.length) return null;
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('aWater', new BufferAttribute(new Float32Array(aw), 4));
  g.setAttribute('aDepth', new BufferAttribute(new Float32Array(ad), 1));
  g.computeBoundingSphere();
  return g;
}
