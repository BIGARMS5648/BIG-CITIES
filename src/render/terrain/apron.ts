// The apron: non-interactive terrain around the 240×240 map so the city does not sit on a floating
// slab. Each map side's edge profile (the same heights and colours the chunk geometry has on the map
// border) is extruded straight outward for APRON_EXTENT tiles: exact for APRON_KEEP tiles, then
// easing by APRON_FLAT to a flat level (land: the side's median level and mean colour, so cliff walls
// and colour stripes die out; water keeps its bed, so sea stays sea). Corners are small grids that
// join the two sides. Water on an edge tile continues outward as water. The apron haze
// (ownership.ts APRON_HAZE) and the fog take it to the horizon colour. It is a handful of long
// strips (cheap), casts no shadow, is never pickable (picking reads the tile heightfield), carries
// no props, and is tinted like unowned land (ownership.ts).
import { BufferAttribute, BufferGeometry, Color } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import type { TerrainField } from './groundField';
import { WATER_DEPTH } from './water';

const W = MAP_W, H = MAP_H, LH = LEVEL_H;

/** How far the apron reaches beyond the map edge, in tiles (beyond the fog's far distance). */
export const APRON_EXTENT = 1500;

/** The edge profile is kept exactly for this many tiles, then eases to a flat level by APRON_FLAT. */
export const APRON_KEEP = 3;
export const APRON_FLAT = 13;

interface ProfilePoint {
  u: number;
  y: number;
  c: [number, number, number];
  /** Where this point eases to beyond APRON_KEEP: land flattens to the side's median land level and
   * average land colour (cliff walls and colour stripes die out); water keeps its bed (sea stays sea). */
  ty: number;
  tc: [number, number, number];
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
  // Flat target of the side's land: median floor, mean colour.
  const floors: number[] = [];
  const mean: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < side.len; k++) {
    const i = side.tile(k);
    if (world.water[i]) continue;
    floors.push(field.floor[i]);
    for (let c = 0; c < 3; c++) mean[c] += field.color[i * 3 + c];
  }
  floors.sort((a, b) => a - b);
  const flatY = floors.length ? floors[floors.length >> 1] : 0;
  if (floors.length) for (let c = 0; c < 3; c++) mean[c] /= floors.length;
  const pt = (u: number, i: number, y = field.floor[i], c = col(i)): ProfilePoint =>
    world.water[i] ? { u, y, c, ty: field.floor[i], tc: col(i) } : { u, y, c, ty: flatY, tc: mean };

  const runs: ProfilePoint[][] = [];
  let run: ProfilePoint[] = [pt(0, side.tile(0))];
  for (let k = 0; k < side.len; k++) {
    const i = side.tile(k);
    run.push(pt(k + 0.5, i));
    if (k === side.len - 1) {
      run.push(pt(side.len, i));
      break;
    }
    const j = side.tile(k + 1);
    if (world.height[i] === world.height[j]) {
      run.push(pt(k + 1, field.floor[i] >= field.floor[j] ? i : j));
    } else {
      // A step: end this run on the boundary and add a wall run; the next run starts on the far side.
      run.push(pt(k + 1, i));
      runs.push(run);
      const w: [number, number, number] = [wall.r, wall.g, wall.b];
      runs.push([pt(k + 1, i, field.floor[i], w), pt(k + 1, j, field.floor[j], w)]);
      run = [pt(k + 1, j)];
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
        // Three bands outward: the exact profile, an ease to the flat targets, then flat to the end.
        const bands: [number, number, number, number][] = [[0, APRON_KEEP, 0, 0], [APRON_KEEP, APRON_FLAT, 0, 1], [APRON_FLAT, extent, 1, 1]];
        for (const [t0, t1, f0, f1] of bands) {
          const y = (p: ProfilePoint, f: number) => p.y + (p.ty - p.y) * f;
          const c = (p: ProfilePoint, f: number) => (isWall ? p.c : ([0, 1, 2].map((k) => p.c[k] + (p.tc[k] - p.c[k]) * f)));
          const [ax, az] = side.at(a.u, t0), [bx, bz] = side.at(b.u, t0);
          const [cx, cz] = side.at(b.u, t1), [dx, dz] = side.at(a.u, t1);
          pushQuad(pos, nor, col,
            [[ax, y(a, f0), az], [bx, y(b, f0), bz], [cx, y(b, f1), cz], [dx, y(a, f1), dz]],
            [c(a, f0), c(b, f0), c(b, f1), c(a, f1)], isWall);
        }
      }
    }
  }
  // Corners: a small grid whose two inner edges match the neighbouring sides' strips and whose far
  // part settles between the two sides' flat targets.
  const ends = SIDES.map((side) => {
    const runs = sideProfile(world, field, side, wall);
    return { start: runs[0][0], end: runs[runs.length - 1][runs[runs.length - 1].length - 1] };
  });
  // [map corner x, z, outward of side A, outward of side B, end point on A, end point on B]
  const N_ = 0, S_ = 1, W_ = 2, E_ = 3;
  const corners: [number, number, number[], number[], ProfilePoint, ProfilePoint][] = [
    [0, 0, [0, -1], [-1, 0], ends[N_].start, ends[W_].start],
    [W, 0, [0, -1], [1, 0], ends[N_].end, ends[E_].start],
    [0, H, [0, 1], [-1, 0], ends[S_].start, ends[W_].end],
    [W, H, [0, 1], [1, 0], ends[S_].end, ends[E_].end],
  ];
  const ts = [0, APRON_KEEP, APRON_FLAT, extent];
  const ease = (t: number) => (t <= APRON_KEEP ? 0 : t >= APRON_FLAT ? 1 : (t - APRON_KEEP) / (APRON_FLAT - APRON_KEEP));
  for (const [ox, oz, dA, dB, pa, pb] of corners) {
    const at = (ta: number, tb: number) => {
      const fa = ease(ta), fb = ease(tb);
      const y0 = pa.y;
      const k = (pa.ty + pb.ty) / 2 - pa.ty - pb.ty + y0;
      const y = y0 + (pa.ty - y0) * fa + (pb.ty - y0) * fb + k * fa * fb;
      const c = [0, 1, 2].map((i) => {
        const c0 = pa.c[i], kc = (pa.tc[i] + pb.tc[i]) / 2 - pa.tc[i] - pb.tc[i] + c0;
        return c0 + (pa.tc[i] - c0) * fa + (pb.tc[i] - c0) * fb + kc * fa * fb;
      });
      return { p: [ox + dA[0] * ta + dB[0] * tb, y, oz + dA[1] * ta + dB[1] * tb], c };
    };
    for (let ia = 0; ia < 3; ia++)
      for (let ib = 0; ib < 3; ib++) {
        const v = [at(ts[ia], ts[ib]), at(ts[ia + 1], ts[ib]), at(ts[ia + 1], ts[ib + 1]), at(ts[ia], ts[ib + 1])];
        pushQuad(pos, nor, col, v.map((q) => q.p), v.map((q) => q.c), false);
      }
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
      aw.push(0, 0, 1, 0); // no flow; a deep column, so no waterline foam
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
