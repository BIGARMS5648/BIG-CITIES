// Terrain chunks: every 16×16-tile chunk is built as one geometry of ground quads and Nature Kit
// cliff pieces (plus its water, see water.ts). Ground and cliffs are laid on the dual grid of
// cliffs.ts: a cell per tile corner, whose four quadrants belong to the four tiles around it.
//
// Heights. Land tiles are flat at level × LEVEL_H over their whole footprint. Water tiles have a bed
// below the water surface (deeper away from the shore); a shared vertex takes the highest of the
// tiles that meet there, so banks slope only inside water tiles and land stays flat and dry.
// Shores. Cells on one level that hold water are cut by marching squares (shoreCell): the waterline
// runs through the land/water edge midpoints, diagonal steps become 45° banks, saddles keep the
// water connected. The water surface is built in the same pass on the same vertices (water.ts).
// Colours. Per-tile ground colours come from TerrainField (groundField.ts) and are interpolated
// between tile centres, so ground types meet in soft half-tile gradients. Chunks are merged into
// parcel-sized draw regions (REGION_CHUNKS); the shader-side ownership look lives in ownership.ts.
import { BufferAttribute, BufferGeometry, Color, Group, type Material, Mesh } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetStore } from '../../assets/store';
import { DX, DZ, Ground, LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import { CLIFF_MODELS, QUAD_DX, QUAD_DZ, piecesForMask } from './cliffs';
import { buildApronGround, buildApronWater } from './apron';
import { GROUND_LOOK } from '../../content/palette';
import { hash01, TerrainField } from './groundField';
import type { SharedUniforms } from './ownership';
import { appendTileFalls, type CliffFace, createWaterKit, createWaterMaterial, faceInset, WaterWriter, WATER_DEPTH, type WaterKit } from './water';
import { type PortalCut, portalCuts, portalLook, portalWalls, tunnelTiles } from './portals';
import type { WorldDelta } from '../../sim/delta';

const W = MAP_W, H = MAP_H, LH = LEVEL_H, N = MAP_W * MAP_H;
const QDX = QUAD_DX.slice(), QDZ = QUAD_DZ.slice();

export const CHUNK = 16;
export const CHUNKS_X = W / CHUNK, CHUNKS_Z = H / CHUNK;
/**
 * Draw regions: 3×3 chunks (48×48 tiles = one parcel). Chunks are still built one at a time; a
 * region's mesh just re-merges its nine cached chunk geometries, which keeps draw calls low (25
 * regions for the map instead of 225 chunks) at the cost of coarser frustum culling.
 */
export const REGION_CHUNKS = 3;
const REGIONS_X = Math.ceil(CHUNKS_X / REGION_CHUNKS), REGIONS_Z = Math.ceil(CHUNKS_Z / REGION_CHUNKS);

// ---------------------------------------------------------------------------------------------
// Kit pieces and palette.

export const GROUND_MODEL = 'nature-kit/ground_grass';
export const SAND_SOURCE_MODEL = 'road-block-kit/water-coast-side';
export const STONE_SOURCE_MODEL = 'nature-kit/cliff_block_stone';

type PieceKind = 'straight' | 'outer' | 'inner';

/** A cliff piece as flat triangles: x/z normalised to the 1×1 cell, y as 0..1 of one level step. */
interface PreparedPiece {
  pos: Float32Array;
  col: Float32Array;
  /** 1 for vertices of the grass lip (recoloured to the ground under them). */
  lip: Uint8Array;
}

export interface TerrainKit {
  pieces: Record<'rock' | 'stone', Record<PieceKind, PreparedPiece>>;
  grass: Color;
  sand: Color;
  stone: Color;
  /** The cliff face rock colour. */
  cliff: Color;
  /** Where the straight cliff face stands inside the high tile (waterfall sheets lie on it). */
  face: CliffFace;
  water: WaterKit;
  /** Height of each tunnel portal model (the cliff in front of a portal is left out up to its top, see portals.ts). */
  portals?: ReadonlyMap<string, number>;
  /** The inside of a tunnel (the back wall of a portal opening): the darkest colour of the portal models. */
  tunnel?: Color;
}

function colorAt(g: BufferGeometry, i: number): Color {
  const c = g.getAttribute('color');
  return new Color(c.getX(i), c.getY(i), c.getZ(i));
}

function preparePiece(assets: AssetStore, id: string): PreparedPiece {
  const g = assets.geometry(id);
  const info = assets.info(id);
  // Undo any kit-wide scale so one level is exactly one LEVEL_H step and the cell is 1×1.
  const s = 1 / assets.info(GROUND_MODEL).size[0];
  const y0 = info.min[1] * s;
  const step = LH;
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  // The lip colour: the colour of the highest up-facing vertex.
  let lipColor: Color | null = null, topY = -Infinity;
  for (let i = 0; i < pos.count; i++)
    if (nor.getY(i) > 0.9 && pos.getY(i) > topY) {
      topY = pos.getY(i);
      lipColor = colorAt(g, i);
    }
  const index = g.getIndex();
  const nTri = (index ? index.count : pos.count) / 3;
  const P: number[] = [], C: number[] = [], L: number[] = [];
  for (let t = 0; t < nTri; t++) {
    const v = [0, 1, 2].map((k) => (index ? index.getX(t * 3 + k) : t * 3 + k));
    // Bottom faces are never seen.
    if (v.every((i) => nor.getY(i) < -0.9)) continue;
    for (const i of v) {
      P.push(pos.getX(i) * s, (pos.getY(i) * s - y0) / step, pos.getZ(i) * s);
      const c = colorAt(g, i);
      C.push(c.r, c.g, c.b);
      L.push(lipColor && Math.abs(c.r - lipColor.r) + Math.abs(c.g - lipColor.g) + Math.abs(c.b - lipColor.b) < 0.02 ? 1 : 0);
    }
  }
  return { pos: new Float32Array(P), col: new Float32Array(C), lip: new Uint8Array(L) };
}

/** Kits the terrain needs loaded: nature-kit (ground, cliffs, waterfall) and road-block-kit (water, sand, tunnel portals). */
export const TERRAIN_KITS = ['nature-kit', 'road-block-kit'] as const;

export function createTerrainKit(assets: AssetStore): TerrainKit {
  const variant = (v: 'rock' | 'stone') => ({
    straight: preparePiece(assets, CLIFF_MODELS.straight.replace('_rock', `_${v}`)),
    outer: preparePiece(assets, CLIFF_MODELS.outer.replace('_rock', `_${v}`)),
    inner: preparePiece(assets, CLIFF_MODELS.inner.replace('_rock', `_${v}`)),
  });
  const grass = colorAt(assets.geometry(GROUND_MODEL), 0);
  const water = createWaterKit(assets);
  // Beach sand: the brightest up-facing colour of the coast tile that is neither water nor grass-dark.
  const coast = assets.geometry(SAND_SOURCE_MODEL);
  const cn = coast.getAttribute('normal');
  let sand = new Color(), best = -1;
  for (let i = 0; i < cn.count; i++) {
    if (cn.getY(i) < 0.9) continue;
    const c = colorAt(coast, i);
    if (Math.abs(c.r - water.color.r) + Math.abs(c.g - water.color.g) + Math.abs(c.b - water.color.b) < 0.02) continue;
    const lum = c.r + c.g + c.b;
    if (lum > best) [sand, best] = [c, lum];
  }
  // Stone: the side colour of the stone cliff block.
  const sb = assets.geometry(STONE_SOURCE_MODEL);
  const sbn = sb.getAttribute('normal');
  let stone = new Color(0.5, 0.5, 0.5);
  for (let i = 0; i < sbn.count; i++) if (Math.abs(sbn.getY(i)) < 0.1) { stone = colorAt(sb, i); break; }
  const pieces = { rock: variant('rock'), stone: variant('stone') };
  // Cliff rock: the most common non-lip colour of the straight rock piece (for the apron's walls).
  const st = pieces.rock.straight, counts = new Map<string, number>();
  for (let i = 0; i < st.lip.length; i++)
    if (!st.lip[i]) {
      const k = `${st.col[i * 3]},${st.col[i * 3 + 1]},${st.col[i * 3 + 2]}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '0.4,0.3,0.2';
  const cliff = new Color(...(top.split(',').map(Number) as [number, number, number]));
  const { portals, tunnel } = portalLook(assets);
  return { pieces, grass, sand, stone, cliff, face: cliffFace(st), water, portals, tunnel };
}

/** The front-most face of a straight piece (local +z points into the high side; y is 0..1 of the step). */
export function cliffFace(piece: PreparedPiece): CliffFace {
  let foot = Infinity;
  for (let i = 0; i < piece.pos.length; i += 3) if (piece.pos[i + 1] < 0.01) foot = Math.min(foot, piece.pos[i + 2]);
  let slope = Infinity;
  for (let i = 0; i < piece.pos.length; i += 3) {
    const up = piece.pos[i + 1];
    if (up >= 0.01) slope = Math.min(slope, (piece.pos[i + 2] - foot) / up);
  }
  return { foot, slope: Math.max(0, slope) };
}

// ---------------------------------------------------------------------------------------------
// Chunk geometry.

/**
 * Collects flat-shaded triangles (position, normal, colour, and `aWet`: 1 on ground that lies under
 * a water surface, so the ownership border is drawn once, by the water) into a non-indexed geometry.
 */
export class TriWriter {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  wet: number[] = [];

  /** Adds a flat-shaded triangle; `up` flips it to face +Y. Degenerate triangles are dropped. */
  tri(v: number[], c: number[], up: boolean, underWater = false): void {
    const ux = v[3] - v[0], uy = v[4] - v[1], uz = v[5] - v[2];
    const wx = v[6] - v[0], wy = v[7] - v[1], wz = v[8] - v[2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len; ny /= len; nz /= len;
    if (up && ny < 0) {
      // Swap the second and third vertex so the triangle faces up.
      this.pos.push(v[0], v[1], v[2], v[6], v[7], v[8], v[3], v[4], v[5]);
      this.col.push(c[0], c[1], c[2], c[6], c[7], c[8], c[3], c[4], c[5]);
      nx = -nx; ny = -ny; nz = -nz;
    } else {
      for (let k = 0; k < 9; k++) {
        this.pos.push(v[k]);
        this.col.push(c[k]);
      }
    }
    this.nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    const w = underWater ? 1 : 0;
    this.wet.push(w, w, w);
  }

  geometry(): BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('aWet', new BufferAttribute(new Float32Array(this.wet), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

const clampX = (x: number) => (x < 0 ? 0 : x >= W ? W - 1 : x);
const clampZ = (z: number) => (z < 0 ? 0 : z >= H ? H - 1 : z);
const clampW = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);

/**
 * Terrain and water geometry of chunk (cx, cz): the dual cells owned by its tiles (the cell at each
 * tile's SE corner). `cuts`: the cliff left out in front of tunnel portals (portalCuts).
 */
export function buildChunkGeometry(
  world: World, field: TerrainField, kit: TerrainKit, cx: number, cz: number, cuts: readonly PortalCut[] = [],
): { terrain: BufferGeometry | null; water: BufferGeometry | null } {
  const out = new TriWriter();
  const wet = new WaterWriter();
  const x0 = cx * CHUNK - (cx === 0 ? 1 : 0), z0 = cz * CHUNK - (cz === 0 ? 1 : 0);
  const x1 = Math.min(W - 1, cx * CHUNK + CHUNK - 1), z1 = Math.min(H - 1, cz * CHUNK + CHUNK - 1);
  const { height, water, ground, flow } = world;
  const floorF = field.floor, colF = field.color;
  const lv = [0, 0, 0, 0], gf = [0, 0, 0, 0], ti = [0, 0, 0, 0];
  const px = [0, 0, 0, 0], pz = [0, 0, 0, 0];
  const cols = [new Color(), new Color(), new Color(), new Color()];
  // Cells span [x + 0.5, x + 1.5] × [z + 0.5, z + 1.5]: the cuts reaching into this chunk's cells.
  const chunkCuts = cuts.filter((c) => c.x1 > x0 + 0.5 && c.x0 < x1 + 1.5 && c.z1 > z0 + 0.5 && c.z0 < z1 + 1.5);
  const cellCuts: PortalCut[] = [];

  for (let z = z0; z <= z1; z++)
    for (let x = x0; x <= x1; x++) {
      let lo = 255, hi = 0, anyWater = false;
      for (let q = 0; q < 4; q++) {
        const i = clampZ(z + QDZ[q]) * W + clampX(x + QDX[q]);
        ti[q] = i;
        lv[q] = height[i];
        gf[q] = floorF[i];
        cols[q].setRGB(colF[i * 3], colF[i * 3 + 1], colF[i * 3 + 2]);
        px[q] = x + 0.5 + QDX[q];
        pz[q] = z + 0.5 + QDZ[q];
        if (water[i]) anyWater = true;
        if (lv[q] < lo) lo = lv[q];
        if (lv[q] > hi) hi = lv[q];
      }
      if (lo === hi && !anyWater) {
        const y = gf[0];
        const v = (q: number) => [clampW(px[q], W), y, clampW(pz[q], H)];
        const c = (q: number) => [cols[q].r, cols[q].g, cols[q].b];
        out.tri([...v(0), ...v(1), ...v(2)], [...c(0), ...c(1), ...c(2)], true);
        out.tri([...v(0), ...v(2), ...v(3)], [...c(0), ...c(2), ...c(3)], true);
        continue;
      }
      // Mean flow of the water tiles among qs at level `level` (rivers advect their ripples).
      const flowAt = (qs: readonly number[], level: number): [number, number] => {
        let fx = 0, fz = 0, n = 0;
        for (const q of qs) {
          const f = flow[ti[q]];
          if (!water[ti[q]] || lv[q] !== level || !f) continue;
          fx += DX[f - 1];
          fz += DZ[f - 1];
          n++;
        }
        return n ? [fx / n, fz / n] : [0, 0];
      };
      if (lo === hi) {
        shoreCell(out, wet, lo, water, ti, gf, cols, px, pz, x, z, flowAt);
        continue;
      }
      // Floor: quadrant quads. Tiles at the low level give heights and colours; high tiles' quadrants
      // lie under rock and take the lowest low height. A vertex shared by several tiles takes the
      // highest of them, and the colour of the tiles at that height, so land stays flat and keeps its
      // colour up to its edge while banks slope (and change colour) inside water tiles.
      let lowMin = Infinity;
      const lowCol = new Color(0, 0, 0);
      let nLow = 0;
      for (let q = 0; q < 4; q++)
        if (lv[q] === lo) {
          lowMin = Math.min(lowMin, gf[q]);
          lowCol.add(cols[q]);
          nLow++;
        }
      lowCol.multiplyScalar(1 / nLow);
      const vertex = (qs: number[]): [number, Color] => {
        let h = -Infinity;
        for (const q of qs) if (lv[q] === lo) h = Math.max(h, gf[q]);
        if (h === -Infinity) return [lowMin, lowCol];
        const c = new Color(0, 0, 0);
        let n = 0;
        for (const q of qs)
          if (lv[q] === lo && gf[q] >= h - 1e-4) {
            c.add(cols[q]);
            n++;
          }
        return [h, c.multiplyScalar(1 / n)];
      };
      const [centreH, centreC] = vertex([0, 1, 2, 3]);
      for (let q = 0; q < 4; q++) {
        const qn = (q + 1) & 3, qp = (q + 3) & 3;
        const [hn, cn] = vertex([q, qn]);
        const [hp, cp] = vertex([q, qp]);
        const [hq, cq] = vertex([q]);
        const mn = [clampW((px[q] + px[qn]) / 2, W), hn, clampW((pz[q] + pz[qn]) / 2, H)];
        const mp = [clampW((px[q] + px[qp]) / 2, W), hp, clampW((pz[q] + pz[qp]) / 2, H)];
        const pc = [clampW(px[q], W), hq, clampW(pz[q], H)];
        const o = [clampW(x + 1, W), centreH, clampW(z + 1, H)];
        const under = water[ti[q]] !== 0;
        out.tri([...pc, ...mn, ...o], [cq.r, cq.g, cq.b, cn.r, cn.g, cn.b, centreC.r, centreC.g, centreC.b], true, under);
        out.tri([...pc, ...o, ...mp], [cq.r, cq.g, cq.b, centreC.r, centreC.g, centreC.b, cp.r, cp.g, cp.b], true, under);
        if (!water[ti[q]]) continue;
        // This water tile's quadrant at its own surface. The water column is measured against the
        // tile's own level: higher neighbours are banks (column 0, foam at the cliff foot), lower ones
        // are ignored (the surface ends at a drop or a fall).
        const s = lv[q] * LH - WATER_DEPTH;
        const groundAt = (qs: number[]) => {
          let g = -Infinity;
          for (const t of qs) {
            if (lv[t] > lv[q]) return lv[q] * LH;
            if (lv[t] === lv[q]) g = Math.max(g, gf[t]);
          }
          return g;
        };
        const at = (p: number[], qs: number[]): number[] => [...flowAt(qs, lv[q]), s - groundAt(qs)];
        // Edges to a lower tile end at the cliff face's top (where the fall sheet starts); edges to a
        // higher tile reach under the cliff to its foot, so no gap shows at either side of a cliff.
        const shift = (nq: number): [number, number] => {
          if (lv[nq] === lv[q]) return [0, 0];
          const k = lv[nq] < lv[q]
            ? -faceInset(kit.face, s, lv[nq] * LH - 0.03, lv[q] * LH) // the fall sheet's top
            : faceInset(kit.face, s, lv[q] * LH - 0.03, lv[nq] * LH); // the rock at this surface's height
          return [(px[nq] - px[q]) * k, (pz[nq] - pz[q]) * k];
        };
        const [snx, snz] = shift(qn), [spx, spz] = shift(qp);
        const ws = (p: number[], ox = 0, oz = 0) => [clampW(p[0] + ox, W), s, clampW(p[2] + oz, H)];
        const wn = ws(mn, snx, snz), wo = ws(o, snx + spx, snz + spz), wp = ws(mp, spx, spz);
        wet.tri([ws(pc), wn, wo], [at(pc, [q]), at(mn, [q, qn]), at(o, [0, 1, 2, 3])]);
        wet.tri([ws(pc), wo, wp], [at(pc, [q]), at(o, [0, 1, 2, 3]), at(mp, [q, qp])]);
      }
      cellCuts.length = 0;
      for (const c of chunkCuts) if (c.x1 > x + 0.5 && c.x0 < x + 1.5 && c.z1 > z + 0.5 && c.z0 < z + 1.5) cellCuts.push(c);
      for (let t = lo + 1; t <= hi; t++) appendStep(out, kit, t, x, z, lv, gf, cols, ti, ground, cellCuts);
    }
  // The linings of the portal openings in the chunk's own tiles (their cut may lie in the cells of the
  // chunk next door): rock sides, a back in the tunnel's dark.
  const rock = [kit.cliff.r, kit.cliff.g, kit.cliff.b];
  const dark = kit.tunnel ? [kit.tunnel.r, kit.tunnel.g, kit.tunnel.b] : rock;
  for (const cut of cuts) {
    const tx = cut.idx % W, tz = (cut.idx - tx) / W;
    if (Math.floor(tx / CHUNK) !== cx || Math.floor(tz / CHUNK) !== cz) continue;
    for (const { part, pts, nx, nz } of portalWalls(world, cut, kit.face)) {
      const col = part === 'side' ? rock : dark;
      // Wind the quad so its normal faces (nx, nz).
      const [a, b, c] = pts;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const q = (uy * vz - uz * vy) * nx + (ux * vy - uy * vx) * nz >= 0 ? pts : [...pts].reverse();
      out.tri([...q[0], ...q[1], ...q[2]], [...col, ...col, ...col], false);
      out.tri([...q[0], ...q[2], ...q[3]], [...col, ...col, ...col], false);
    }
  }
  // Waterfalls of the chunk's own tiles.
  for (let tz = cz * CHUNK; tz < cz * CHUNK + CHUNK; tz++)
    for (let tx = cx * CHUNK; tx < cx * CHUNK + CHUNK; tx++) if (water[tz * W + tx]) appendTileFalls(world, kit.water, floorF, kit.face, tx, tz, wet);
  return { terrain: out.geometry(), water: wet.geometry() };
}

/**
 * A cell whose four tiles share one level and include water: marching squares on the tile centres.
 * The waterline runs through the midpoints of the cell edges between land and water tiles, so a
 * lone land corner (or a lone water corner) is cut off along the diagonal and diagonal steps of a
 * river or shore become straight 45° banks. On a saddle (two diagonal water tiles) the water stays
 * connected, so a river never pinches. Land stays flat up to that line; the bank slopes from it to
 * the beds of the water tiles. The water surface is laid over exactly the water triangles of the
 * ground, so the two share vertices and the water column interpolates exactly.
 */
function shoreCell(
  out: TriWriter, wet: WaterWriter, level: number, water: Uint8Array, ti: number[], gf: number[], cols: Color[],
  px: number[], pz: number[], x: number, z: number, flowAt: (qs: readonly number[], level: number) => [number, number],
): void {
  let wm = 0, nW = 0;
  for (let q = 0; q < 4; q++) if (water[ti[q]]) { wm |= 1 << q; nW++; }
  const isW = (q: number) => ((wm >> (q & 3)) & 1) === 1;
  const s = level * LH - WATER_DEPTH;
  // Ring: corner P_q at 2q, the midpoint of edge (q, q+1) at 2q+1. A vertex shared by tiles takes the
  // highest floor among them and the colour of the tiles at that floor (land at a land/water edge).
  interface V { x: number; z: number; y: number; c: Color; qs: number[] }
  const mk = (qs: number[], vx: number, vz: number): V => {
    let h = -Infinity;
    for (const q of qs) h = Math.max(h, gf[q]);
    const c = new Color(0, 0, 0);
    let n = 0;
    for (const q of qs) if (gf[q] >= h - 1e-4) { c.add(cols[q]); n++; }
    return { x: clampW(vx, W), z: clampW(vz, H), y: h, c: c.multiplyScalar(1 / n), qs };
  };
  const ring: V[] = [];
  for (let q = 0; q < 4; q++) {
    const qn = (q + 1) & 3;
    ring.push(mk([q], px[q], pz[q]));
    ring.push(mk([q, qn], (px[q] + px[qn]) / 2, (pz[q] + pz[qn]) / 2));
  }
  const all = [0, 1, 2, 3];
  const emit = (vs: V[], isWater: boolean) => {
    out.tri(
      [vs[0].x, vs[0].y, vs[0].z, vs[1].x, vs[1].y, vs[1].z, vs[2].x, vs[2].y, vs[2].z],
      [vs[0].c.r, vs[0].c.g, vs[0].c.b, vs[1].c.r, vs[1].c.g, vs[1].c.b, vs[2].c.r, vs[2].c.g, vs[2].c.b],
      true,
      isWater,
    );
    if (isWater) wet.tri(vs.map((v) => [v.x, s, v.z]), vs.map((v) => [...flowAt(v.qs, level), s - v.y]));
  };
  if (nW === 4) {
    // Open water: the bed as quadrant fans (as dry cells' neighbours expect), the surface as one quad.
    const o = mk(all, x + 1, z + 1);
    for (let k = 0; k < 8; k++) out.tri(
      [o.x, o.y, o.z, ring[k].x, ring[k].y, ring[k].z, ring[(k + 1) & 7].x, ring[(k + 1) & 7].y, ring[(k + 1) & 7].z],
      [o.c.r, o.c.g, o.c.b, ring[k].c.r, ring[k].c.g, ring[k].c.b, ring[(k + 1) & 7].c.r, ring[(k + 1) & 7].c.g, ring[(k + 1) & 7].c.b],
      true,
      true,
    );
    const p = [0, 2, 4, 6].map((k) => ring[k]);
    const a = (v: V) => [...flowAt(v.qs, level), s - v.y];
    wet.tri([p[0], p[1], p[2]].map((v) => [v.x, s, v.z]), [a(p[0]), a(p[1]), a(p[2])]);
    wet.tri([p[0], p[2], p[3]].map((v) => [v.x, s, v.z]), [a(p[0]), a(p[2]), a(p[3])]);
    return;
  }
  const saddle = wm === 5 || wm === 10;
  // A corner is cut off when both its ring neighbours are of the other kind (on a saddle only the
  // land corners, so the water connects).
  const isolated = (q: number) => isW(q - 1) !== isW(q) && isW(q + 1) !== isW(q) && (!saddle || !isW(q));
  // The centre: water on the water side (mean bed), else land height (also on a straight bank,
  // where the waterline passes through it).
  const oWater = nW === 3 || saddle;
  const centreQs = all.filter((q) => isW(q) === oWater);
  const o = mk(centreQs, x + 1, z + 1);
  if (oWater) {
    o.y = centreQs.reduce((t, q) => t + gf[q], 0) / centreQs.length;
    o.c.setRGB(0, 0, 0);
    for (const q of centreQs) o.c.add(cols[q]);
    o.c.multiplyScalar(1 / centreQs.length);
  }
  o.qs = all;
  for (let q = 0; q < 4; q++) {
    const prev = ring[(2 * q + 7) & 7], p = ring[2 * q], next = ring[2 * q + 1];
    if (isolated(q)) {
      emit([prev, p, next], isW(q));
      emit([o, next, prev], oWater);
    } else {
      emit([o, prev, p], isW(q));
      emit([o, p, next], isW(q));
    }
  }
}

/**
 * Cliff pieces for the level step t of the cell at tile (x, z), draped between floor and top, less
 * what the portal `cuts` (those reaching into this cell) leave out.
 */
function appendStep(
  out: TriWriter, kit: TerrainKit, t: number, x: number, z: number,
  lv: number[], gf: number[], cols: Color[], ti: number[], ground: Uint8Array, cuts: readonly PortalCut[],
): void {
  let mask = 0;
  for (let q = 0; q < 4; q++) if (lv[q] >= t) mask |= 1 << q;
  const top = [0, 0, 0, 0], flo = [0, 0, 0, 0];
  const lip = [new Color(), new Color(), new Color(), new Color()];
  let topSum = 0, nHigh = 0, floMin = Infinity, rocky = 0, tint = 0;
  const highCol = new Color(0, 0, 0);
  for (let q = 0; q < 4; q++) {
    if (lv[q] >= t) {
      top[q] = lv[q] === t ? gf[q] : t * LH;
      topSum += top[q];
      nHigh++;
      highCol.add(cols[q]);
      if (ground[ti[q]] === Ground.Rock) rocky++;
      tint += 1 + (hash01(ti[q]) * 2 - 1) * GROUND_LOOK.tileJitter;
    } else {
      flo[q] = lv[q] === t - 1 ? gf[q] : (t - 1) * LH;
      floMin = Math.min(floMin, flo[q]);
    }
  }
  highCol.multiplyScalar(1 / nHigh);
  tint /= nHigh;
  for (let q = 0; q < 4; q++) {
    if (lv[q] >= t) {
      flo[q] = floMin;
      lip[q].copy(cols[q]);
    } else {
      top[q] = topSum / nHigh;
      lip[q].copy(highCol);
    }
    flo[q] -= 0.03; // sink the foot a little so it always meets the floor
  }
  // Heights and lip colours on the cell's 3×3 grid of tile centres, edge midpoints and centre, by the
  // ground's own rule: a shared point takes the highest top among the high tiles there (so a land lip
  // stays flat up to a river's bank and only drops inside the water tile), and the highest floor
  // among the low tiles. Pieces are draped over the same two triangles per quadrant as the ground.
  const GQ = [[0, 3], [1, 2]]; // grid corner (i, j) in {0, 2} → quadrant: GQ[i / 2][j / 2]
  const tops: number[] = new Array(9), flos: number[] = new Array(9), lips: Color[] = new Array(9);
  for (let j = 0; j < 3; j++)
    for (let i = 0; i < 3; i++) {
      const qs = [...new Set([GQ[i >> 1][j >> 1], GQ[(i + 1) >> 1][j >> 1], GQ[i >> 1][(j + 1) >> 1], GQ[(i + 1) >> 1][(j + 1) >> 1]])];
      const g = j * 3 + i;
      if (qs.length === 1) {
        tops[g] = top[qs[0]];
        flos[g] = flo[qs[0]];
        lips[g] = lip[qs[0]];
        continue;
      }
      let th = -Infinity, fh = -Infinity;
      for (const q of qs) if (lv[q] >= t) th = Math.max(th, top[q]); else fh = Math.max(fh, flo[q]);
      tops[g] = th === -Infinity ? topSum / nHigh : th;
      flos[g] = fh === -Infinity ? floMin - 0.03 : fh;
      const c = new Color(0, 0, 0);
      let n = 0;
      for (const q of qs) if (lv[q] >= t && top[q] >= th - 1e-4) { c.add(cols[q]); n++; }
      lips[g] = n ? c.multiplyScalar(1 / n) : highCol;
    }
  const lerp3 = (vals: number[], gu: number, gw: number): number => {
    const ci = gu < 1 ? 0 : 2, cj = gw < 1 ? 0 : 2;
    const sU = Math.abs(gu - 1), sW = Math.abs(gw - 1);
    const o = vals[4], p = vals[cj * 3 + ci], mu = vals[3 + ci], mw = vals[cj * 3 + 1];
    return sU >= sW ? o + (mu - o) * (sU - sW) + (p - o) * sW : o + (mw - o) * (sW - sU) + (p - o) * sU;
  };
  const lr = lips.map((c) => c.r), lg = lips.map((c) => c.g), lb = lips.map((c) => c.b);
  // Where the draped heights are not one plane (water or mixed floors in the cell), the drape bends
  // along the quadrant lines and diagonals: split the piece's triangles there so they follow it.
  const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
  const cxw = x + 1, czw = z + 1;
  const lines: ((p: PV) => number)[] = spread(tops) > 1e-4 || spread(flos) > 1e-4
    ? [(p) => p.x - cxw, (p) => p.z - czw, (p) => p.x - cxw - (p.z - czw), (p) => p.x - cxw + (p.z - czw)]
    : [];
  // Portal cuts: split along the box sides and at the portal's top (as a step fraction at the cell
  // centre; cells at a portal are dry land, so the drape is level), then leave out what lies inside.
  const holes: { c: PortalCut; u: number }[] = [];
  for (const c of cuts) {
    const u = (c.top - flos[4]) / (tops[4] - flos[4]);
    if (u <= 0) continue;
    holes.push({ c, u: Math.min(1, u) });
    lines.push((p) => p.x - c.x0, (p) => p.x - c.x1, (p) => p.z - c.z0, (p) => p.z - c.z1);
    if (u < 1) lines.push((p) => p.up - u);
  }
  const cutAway = (poly: PV[]): boolean => {
    if (!holes.length) return false;
    let mx = 0, mz = 0, mu = 0;
    for (const p of poly) { mx += p.x; mz += p.z; mu += p.up; }
    mx /= poly.length; mz /= poly.length; mu /= poly.length;
    return holes.some(({ c, u }) => mx > c.x0 && mx < c.x1 && mz > c.z0 && mz < c.z1 && mu < u);
  };
  const set = kit.pieces[rocky * 2 >= nHigh && rocky > 0 ? 'stone' : 'rock'];
  const v: number[] = new Array(9), c: number[] = new Array(9);
  const put = (j: number, p: PV) => {
    const gu = 2 * Math.min(1, Math.max(0, p.x - (x + 0.5))), gw = 2 * Math.min(1, Math.max(0, p.z - (z + 0.5)));
    const fy = lerp3(flos, gu, gw), ty = lerp3(tops, gu, gw);
    v[j] = clampW(p.x, W);
    v[j + 1] = fy + (ty - fy) * p.up;
    v[j + 2] = clampW(p.z, H);
    if (p.lip) {
      c[j] = lerp3(lr, gu, gw); c[j + 1] = lerp3(lg, gu, gw); c[j + 2] = lerp3(lb, gu, gw);
    } else {
      c[j] = p.r * tint; c[j + 1] = p.g * tint; c[j + 2] = p.b * tint;
    }
  };
  for (const p of piecesForMask(mask, (t - 1) * LH)) {
    const kind: PieceKind = p.model === CLIFF_MODELS.straight ? 'straight' : p.model === CLIFF_MODELS.outer ? 'outer' : 'inner';
    const piece = set[kind];
    const k = Math.round(p.rotY / (Math.PI / 2)) & 3;
    const n = piece.pos.length / 3;
    for (let t0 = 0; t0 < n; t0 += 3) {
      const tri: PV[] = [];
      for (let i = t0; i < t0 + 3; i++) {
        let lx = piece.pos[i * 3], lz = piece.pos[i * 3 + 2];
        for (let r = 0; r < k; r++) [lx, lz] = [lz, -lx];
        tri.push({ x: cxw + lx, z: czw + lz, up: piece.pos[i * 3 + 1], r: piece.col[i * 3], g: piece.col[i * 3 + 1], b: piece.col[i * 3 + 2], lip: piece.lip[i] === 1 });
      }
      let polys: PV[][] = [tri];
      for (const f of lines) polys = polys.flatMap((poly) => splitPolygon(poly, f));
      for (const poly of polys) {
        if (cutAway(poly)) continue;
        for (let i = 1; i + 1 < poly.length; i++) {
          put(0, poly[0]); put(3, poly[i]); put(6, poly[i + 1]);
          out.tri(v, c, false);
        }
      }
    }
  }
}

/** A cliff piece vertex in world x/z with its step fraction, colour and lip flag. */
interface PV { x: number; z: number; up: number; r: number; g: number; b: number; lip: boolean }

/** Splits a convex polygon by the line f = 0 into the parts on each side (pieces with < 3 vertices dropped). */
function splitPolygon(poly: PV[], f: (p: PV) => number): PV[][] {
  const d = poly.map(f);
  if (d.every((v) => v >= -1e-7) || d.every((v) => v <= 1e-7)) return [poly];
  const a: PV[] = [], b: PV[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], dp = d[i], dq = d[(i + 1) % poly.length];
    if (dp >= 0) a.push(p);
    if (dp <= 0) b.push(p);
    if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
      const t = dp / (dp - dq);
      const m: PV = {
        x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, up: p.up + (q.up - p.up) * t,
        r: p.r + (q.r - p.r) * t, g: p.g + (q.g - p.g) * t, b: p.b + (q.b - p.b) * t, lip: p.lip && q.lip,
      };
      a.push(m);
      b.push(m);
    }
  }
  return [a, b].filter((x) => x.length >= 3);
}

// ---------------------------------------------------------------------------------------------
// The layer: chunk meshes, rebuilt when their tiles change.

interface Chunk {
  terrain: BufferGeometry | null;
  /** This chunk's water; merged per region like the terrain. */
  water: BufferGeometry | null;
}

/** How far a tile change reaches: cells and water-bed depths read tiles up to this far away. */
const MARK_RADIUS = 4;

/**
 * Chunks touched by changed tiles, bucketed per chunk so far-apart changes do not dirty everything
 * between them: `areas` are the changed tile bounds of each bucket padded by `radius` (clamped to the
 * map, [x0, z0, x1, z1) exclusive), and `chunks` every chunk those areas overlap.
 */
export function dirtyChunks(indices: ArrayLike<number>, radius: number): { chunks: Set<number>; areas: [number, number, number, number][] } {
  const buckets = new Map<number, [number, number, number, number]>();
  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    const x = i % W, z = (i - x) / W;
    const key = Math.floor(z / CHUNK) * CHUNKS_X + Math.floor(x / CHUNK);
    const b = buckets.get(key);
    if (!b) buckets.set(key, [x, z, x, z]);
    else {
      if (x < b[0]) b[0] = x;
      if (z < b[1]) b[1] = z;
      if (x > b[2]) b[2] = x;
      if (z > b[3]) b[3] = z;
    }
  }
  const chunks = new Set<number>();
  const areas: [number, number, number, number][] = [];
  for (const [minX, minZ, maxX, maxZ] of buckets.values()) {
    const x0 = Math.max(0, minX - radius), z0 = Math.max(0, minZ - radius);
    const x1 = Math.min(W, maxX + radius + 1), z1 = Math.min(H, maxZ + radius + 1);
    areas.push([x0, z0, x1, z1]);
    for (let cz = Math.floor(z0 / CHUNK); cz <= Math.floor((z1 - 1) / CHUNK); cz++)
      for (let cx = Math.floor(x0 / CHUNK); cx <= Math.floor((x1 - 1) / CHUNK); cx++) chunks.add(cz * CHUNKS_X + cx);
  }
  return { chunks, areas };
}

export class TerrainLayer {
  readonly object = new Group();
  readonly field: TerrainField;
  readonly waterMaterial: Material;
  private readonly chunks: Chunk[] = [];
  private readonly dirty = new Set<number>();
  /** Per-region terrain and water meshes (see REGION_CHUNKS). */
  private readonly regions: (Mesh | null)[] = new Array(REGIONS_X * REGIONS_Z).fill(null);
  private readonly waterRegions: (Mesh | null)[] = new Array(REGIONS_X * REGIONS_Z).fill(null);
  /** The apron around the map (see apron.ts): one ground mesh and one water mesh. */
  private apron: Mesh | null = null;
  private apronWater: Mesh | null = null;

  constructor(
    private readonly world: World,
    private readonly kit: TerrainKit,
    private readonly material: Material,
    shared: SharedUniforms,
  ) {
    this.object.name = 'terrain';
    this.field = new TerrainField(world, kit);
    this.waterMaterial = createWaterMaterial(kit.water, shared);
    for (let i = 0; i < CHUNKS_X * CHUNKS_Z; i++) {
      this.chunks.push({ terrain: null, water: null });
      this.dirty.add(i);
    }
    this.rebuildDirty();
  }

  /** Marks the chunks touched by changed tiles (cells and bed depths reach a few tiles around). */
  markTiles(indices: ArrayLike<number>): void {
    const { chunks, areas } = dirtyChunks(indices, MARK_RADIUS);
    for (const [x0, z0, x1, z1] of areas) this.field.update(x0, z0, x1, z1);
    for (const c of chunks) this.dirty.add(c);
  }

  /** Marks the chunks at the tunnel pieces a road delta sets or removes (their portals cut the cliff). */
  markRoads(d: WorldDelta): void {
    const tiles = tunnelTiles(this.world, d);
    if (tiles.length) this.markTiles(tiles);
  }

  /** Rebuilds every dirty chunk; returns how many were rebuilt. */
  rebuildDirty(): number {
    const n = this.dirty.size;
    if (n === 0) return 0;
    const regions = new Set<number>();
    const cuts = this.kit.portals?.size ? portalCuts(this.world, this.kit.portals) : [];
    for (const ci of this.dirty) {
      this.rebuild(ci, cuts);
      const cx = ci % CHUNKS_X, cz = (ci - cx) / CHUNKS_X;
      regions.add(Math.floor(cz / REGION_CHUNKS) * REGIONS_X + Math.floor(cx / REGION_CHUNKS));
    }
    let border = false;
    for (const ci of this.dirty) {
      const cx = ci % CHUNKS_X, cz = (ci - cx) / CHUNKS_X;
      if (cx === 0 || cz === 0 || cx === CHUNKS_X - 1 || cz === CHUNKS_Z - 1) border = true;
    }
    this.dirty.clear();
    for (const ri of regions) this.rebuildRegion(ri);
    if (border) this.rebuildApron();
    return n;
  }

  private rebuildApron(): void {
    this.apron = this.swapMesh(this.apron, buildApronGround(this.world, this.field, this.kit.cliff), this.material, 'apron', false);
    this.apronWater = this.swapMesh(this.apronWater, buildApronWater(this.world, this.field), this.waterMaterial, 'apron-water', false);
    if (this.apronWater) this.apronWater.renderOrder = 1;
  }

  private swapMesh(old: Mesh | null, g: BufferGeometry | null, material: Material, name: string, castShadow: boolean): Mesh | null {
    if (old) {
      old.geometry.dispose();
      this.object.remove(old);
    }
    if (!g) return null;
    const m = new Mesh(g, material);
    m.name = name;
    m.castShadow = castShadow;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    this.object.add(m);
    return m;
  }

  /** Re-merges region ri's cached chunk geometries into its terrain mesh and its water mesh. */
  private rebuildRegion(ri: number): void {
    const rx = ri % REGIONS_X, rz = (ri - rx) / REGIONS_X;
    const land: BufferGeometry[] = [], wet: BufferGeometry[] = [];
    for (let cz = rz * REGION_CHUNKS; cz < Math.min(CHUNKS_Z, (rz + 1) * REGION_CHUNKS); cz++)
      for (let cx = rx * REGION_CHUNKS; cx < Math.min(CHUNKS_X, (rx + 1) * REGION_CHUNKS); cx++) {
        const ch = this.chunks[cz * CHUNKS_X + cx];
        if (ch.terrain) land.push(ch.terrain);
        if (ch.water) wet.push(ch.water);
      }
    this.regions[ri] = this.replaceMesh(this.regions[ri], land, this.material, `terrain-${rx}-${rz}`, true);
    // Water is transparent with depthWrite off: drawn after the opaque terrain (renderOrder 1).
    this.waterRegions[ri] = this.replaceMesh(this.waterRegions[ri], wet, this.waterMaterial, `water-${rx}-${rz}`, false);
  }

  private replaceMesh(old: Mesh | null, parts: BufferGeometry[], material: Material, name: string, opaque: boolean): Mesh | null {
    if (old) {
      old.geometry.dispose();
      this.object.remove(old);
    }
    if (parts.length === 0) return null;
    const g = mergeGeometries(parts, false);
    if (!g) return null;
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const m = new Mesh(g, material);
    m.name = name;
    m.castShadow = opaque;
    m.receiveShadow = true;
    if (!opaque) m.renderOrder = 1;
    m.matrixAutoUpdate = false;
    this.object.add(m);
    return m;
  }

  private rebuild(ci: number, cuts: readonly PortalCut[]): void {
    const cx = ci % CHUNKS_X, cz = (ci - cx) / CHUNKS_X;
    const ch = this.chunks[ci];
    ch.terrain?.dispose();
    ch.water?.dispose();
    const g = buildChunkGeometry(this.world, this.field, this.kit, cx, cz, cuts);
    ch.terrain = g.terrain;
    ch.water = g.water;
  }

  dispose(): void {
    for (const ch of this.chunks) {
      ch.terrain?.dispose();
      ch.water?.dispose();
    }
    for (const r of this.regions) r?.geometry.dispose();
    for (const r of this.waterRegions) r?.geometry.dispose();
    this.apron?.geometry.dispose();
    this.apronWater?.geometry.dispose();
    this.waterMaterial.dispose();
    this.object.clear();
  }
}
