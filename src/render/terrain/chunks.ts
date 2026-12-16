// Terrain chunks: every 16×16-tile chunk is one merged mesh of ground quads and Nature Kit cliff
// pieces (plus one water mesh, see water.ts). Ground and cliffs are laid on the dual grid of
// cliffs.ts: a cell per tile corner, whose four quadrants belong to the four tiles around it.
//
// Heights. Land tiles are flat at level × LEVEL_H over their whole footprint. Water tiles have a bed
// below the water surface (deeper away from the shore); a shared vertex takes the highest of the
// tiles that meet there, so banks slope only inside water tiles and land stays flat and dry.
// Colours. Ground colours come from the kits' baked vertex colours (grass, beach sand, stone),
// tinted ±4 % per tile by a hash of the tile index and blended between tile centres.
import {
  BufferAttribute, BufferGeometry, Color, Group, type Material, Mesh, type MeshStandardMaterial,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetStore } from '../../assets/store';
import { Ground, LEVEL_H, MAP_H, MAP_W, PARCEL_COUNT } from '../../sim/types';
import type { World } from '../../sim/world';
import { CLIFF_MODELS, QUAD_DX, QUAD_DZ, piecesForMask } from './cliffs';
import { buildWaterGeometry, createWaterKit, createWaterMaterial, type WaterKit } from './water';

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
// Shared uniforms and the ownership look (unowned parcels desaturated, a thin line on the border).

export interface SharedUniforms {
  uTime: { value: number };
  /** 1 = parcel owned, per parcel index (pz * 5 + px). */
  uOwned: { value: Float32Array };
  /** 0 hides the ownership treatment (e.g. in test scenes). */
  uOwnShow: { value: number };
}

export function createSharedUniforms(): SharedUniforms {
  return { uTime: { value: 0 }, uOwned: { value: new Float32Array(PARCEL_COUNT) }, uOwnShow: { value: 1 } };
}

export const OWNERSHIP_PARS = /* glsl */ `
uniform float uOwned[${PARCEL_COUNT}];
uniform float uOwnShow;
varying vec3 vOwnWorld;`;

/** Vertex snippet: world position of the vertex, including batching and instancing transforms. */
export const OWNERSHIP_VERTEX = /* glsl */ `
{
  vec4 ow = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
    ow = batchingMatrix * ow;
  #endif
  #ifdef USE_INSTANCING
    ow = instanceMatrix * ow;
  #endif
  vOwnWorld = (modelMatrix * ow).xyz;
}`;

/** Fragment snippet (after color_fragment): desaturate unowned ground; OWN_LINE draws the border. */
export const OWNERSHIP_FRAGMENT = /* glsl */ `
if (uOwnShow > 0.5) {
  vec2 op = vOwnWorld.xz;
  vec2 oc = clamp(floor(op / 48.0), 0.0, 4.0);
  if (uOwned[int(oc.y) * 5 + int(oc.x)] < 0.5) {
    float l = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(l), 0.12) * 0.8;
  }
  #ifdef OWN_LINE
  {
    vec2 b = floor(op / 48.0 + 0.5);
    vec2 d = abs(op - b * 48.0);
    vec2 wdt = max(vec2(0.03), fwidth(op) * 0.8);
    vec2 aa = fwidth(op);
    float line = 0.0;
    vec2 bc = clamp(b, 1.0, 4.0);
    if (b.x > 0.5 && b.x < 4.5) {
      float a1 = uOwned[int(oc.y) * 5 + int(bc.x) - 1], a2 = uOwned[int(oc.y) * 5 + int(bc.x)];
      if (a1 != a2) line = max(line, 1.0 - smoothstep(wdt.x, wdt.x + aa.x, d.x));
    }
    if (b.y > 0.5 && b.y < 4.5) {
      float a1 = uOwned[(int(bc.y) - 1) * 5 + int(oc.x)], a2 = uOwned[int(bc.y) * 5 + int(oc.x)];
      if (a1 != a2) line = max(line, 1.0 - smoothstep(wdt.y, wdt.y + aa.y, d.y));
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.97, 0.86), line * 0.55);
  }
  #endif
}`;

/** Adds the ownership patch to a material (a clone of the kits' shared vertex-colour material). */
export function patchOwnership(m: MeshStandardMaterial, shared: SharedUniforms, borderLine: boolean, key: string): void {
  if (borderLine) m.defines = { ...m.defines, OWN_LINE: '' };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uOwned = shared.uOwned;
    shader.uniforms.uOwnShow = shared.uOwnShow;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${OWNERSHIP_PARS}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${OWNERSHIP_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${OWNERSHIP_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${OWNERSHIP_FRAGMENT}`);
  };
  m.customProgramCacheKey = () => key;
}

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
  water: WaterKit;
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

/** Kits the terrain needs loaded: nature-kit (ground, cliffs, waterfall) and road-block-kit (water, sand). */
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
  return { pieces: { rock: variant('rock'), stone: variant('stone') }, grass, sand, stone, water };
}

// ---------------------------------------------------------------------------------------------
// Per-tile field: floor height (ground, or the bed of water tiles) and colour.

/** Small integer hash → 0..1. */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const BED_DEPTHS = [0, 0.26, 0.5, 0.78, 0.95];
/** How far a bevelled coast corner sits below the land top: just under the water surface (0.12). */
const COAST_BEVEL_DEPTH = 0.14;

export class TerrainField {
  readonly floor = new Float32Array(N);
  readonly color = new Float32Array(N * 3);
  private readonly rockGround: Color;
  private readonly deep: Color;

  constructor(private readonly world: World, private readonly kit: TerrainKit) {
    this.rockGround = kit.grass.clone().lerp(kit.stone, 0.55);
    this.deep = kit.water.color.clone().multiply(new Color(0.08, 0.2, 0.32));
    this.update(0, 0, W, H);
  }

  /** Recomputes tiles in [x0, x1) × [z0, z1) (clamped to the map). */
  update(x0: number, z0: number, x1: number, z1: number): void {
    const { height, water, ground } = this.world;
    const kit = this.kit;
    const c = new Color();
    for (let z = Math.max(0, z0); z < Math.min(H, z1); z++)
      for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
        const i = z * W + x;
        const level = height[i];
        let f = level * LH;
        if (water[i]) {
          const depth = this.bedDepth(x, z, level);
          f -= depth;
          const t = Math.min(1, (depth - BED_DEPTHS[1]) / (BED_DEPTHS[4] - BED_DEPTHS[1]));
          c.copy(kit.sand).multiplyScalar(0.72).lerp(this.deep, t);
        } else {
          const g = ground[i];
          c.copy(g === Ground.Sand ? kit.sand : g === Ground.Rock ? this.rockGround : kit.grass);
        }
        const tint = 1 + (hash01(i) * 2 - 1) * 0.04;
        this.floor[i] = f;
        this.color[i * 3] = c.r * tint;
        this.color[i * 3 + 1] = c.g * tint;
        this.color[i * 3 + 2] = c.b * tint;
      }
  }

  /** Bed depth below the level top: deeper with the distance to land; shallow next to a drop. */
  private bedDepth(x: number, z: number, level: number): number {
    const { height, water } = this.world;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx < W && nz < H && height[nz * W + nx] < level) return BED_DEPTHS[1];
      }
    for (let r = 1; r <= 3; r++)
      for (let dz = -r; dz <= r; dz++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const nx = x + dx, nz = z + dz;
          if (nx >= 0 && nz >= 0 && nx < W && nz < H && water[nz * W + nx] === 0) return BED_DEPTHS[r];
        }
    return BED_DEPTHS[4];
  }
}

// ---------------------------------------------------------------------------------------------
// Chunk geometry.

class TriWriter {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];

  /** Adds a flat-shaded triangle; `up` flips it to face +Y. Degenerate triangles are dropped. */
  tri(v: number[], c: number[], up: boolean): void {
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
  }

  geometry(): BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

const clampX = (x: number) => (x < 0 ? 0 : x >= W ? W - 1 : x);
const clampZ = (z: number) => (z < 0 ? 0 : z >= H ? H - 1 : z);
const clampW = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);

/** Terrain geometry of chunk (cx, cz): the dual cells owned by its tiles (the cell at each tile's SE corner). */
export function buildTerrainGeometry(world: World, field: TerrainField, kit: TerrainKit, cx: number, cz: number): BufferGeometry | null {
  const out = new TriWriter();
  const x0 = cx * CHUNK - (cx === 0 ? 1 : 0), z0 = cz * CHUNK - (cz === 0 ? 1 : 0);
  const x1 = Math.min(W - 1, cx * CHUNK + CHUNK - 1), z1 = Math.min(H - 1, cz * CHUNK + CHUNK - 1);
  const { height, water, ground } = world;
  const floorF = field.floor, colF = field.color;
  const lv = [0, 0, 0, 0], gf = [0, 0, 0, 0], ti = [0, 0, 0, 0];
  const px = [0, 0, 0, 0], pz = [0, 0, 0, 0];
  const cols = [new Color(), new Color(), new Color(), new Color()];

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
      const g0 = ground[ti[0]];
      const sameGround = ground[ti[1]] === g0 && ground[ti[2]] === g0 && ground[ti[3]] === g0;
      if (lo === hi && !anyWater && sameGround) {
        const y = gf[0];
        const v = (q: number) => [clampW(px[q], W), y, clampW(pz[q], H)];
        const c = (q: number) => [cols[q].r, cols[q].g, cols[q].b];
        out.tri([...v(0), ...v(1), ...v(2)], [...c(0), ...c(1), ...c(2)], true);
        out.tri([...v(0), ...v(2), ...v(3)], [...c(0), ...c(2), ...c(3)], true);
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
      const centre = vertex([0, 1, 2, 3]);
      const centreC = centre[1];
      let centreH = centre[0];
      if (lo === hi) {
        // Coast bevel: where a lone land corner (or two diagonal ones) pokes into water, the shared
        // corner drops just below the water surface. The waterline then runs diagonally across the
        // corner (a bevel) instead of wrapping around it, which softens saw-tooth coasts. Sinking it
        // to the bed instead leaves a notch, because the edge midpoints must stay at land height.
        let landMask = 0;
        for (let q = 0; q < 4; q++) if (!water[ti[q]]) landMask |= 1 << q;
        if (landMask === 1 || landMask === 2 || landMask === 4 || landMask === 8 || landMask === 5 || landMask === 10)
          centreH = Math.min(centreH, lo * LH - COAST_BEVEL_DEPTH);
      }
      for (let q = 0; q < 4; q++) {
        const qn = (q + 1) & 3, qp = (q + 3) & 3;
        const [hn, cn] = vertex([q, qn]);
        const [hp, cp] = vertex([q, qp]);
        const [hq, cq] = vertex([q]);
        const mn = [clampW((px[q] + px[qn]) / 2, W), hn, clampW((pz[q] + pz[qn]) / 2, H)];
        const mp = [clampW((px[q] + px[qp]) / 2, W), hp, clampW((pz[q] + pz[qp]) / 2, H)];
        const pc = [clampW(px[q], W), hq, clampW(pz[q], H)];
        const o = [clampW(x + 1, W), centreH, clampW(z + 1, H)];
        if (!water[ti[q]] && lv[q] === lo) {
          // Dry land is one solid colour per tile quadrant: ground types meet at a crisp tile edge
          // instead of a blurry one-tile gradient.
          const cc = cols[q];
          out.tri([...pc, ...mn, ...o], [cc.r, cc.g, cc.b, cc.r, cc.g, cc.b, cc.r, cc.g, cc.b], true);
          out.tri([...pc, ...o, ...mp], [cc.r, cc.g, cc.b, cc.r, cc.g, cc.b, cc.r, cc.g, cc.b], true);
          continue;
        }
        out.tri([...pc, ...mn, ...o], [cq.r, cq.g, cq.b, cn.r, cn.g, cn.b, centreC.r, centreC.g, centreC.b], true);
        out.tri([...pc, ...o, ...mp], [cq.r, cq.g, cq.b, centreC.r, centreC.g, centreC.b, cp.r, cp.g, cp.b], true);
      }
      if (lo === hi) continue;
      for (let t = lo + 1; t <= hi; t++) appendStep(out, kit, t, x, z, lv, gf, cols, ti, ground);
    }
  return out.geometry();
}

/** Cliff pieces for the level step t of the cell at tile (x, z), draped between floor and top. */
function appendStep(
  out: TriWriter, kit: TerrainKit, t: number, x: number, z: number,
  lv: number[], gf: number[], cols: Color[], ti: number[], ground: Uint8Array,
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
      tint += 1 + (hash01(ti[q]) * 2 - 1) * 0.04;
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
  const set = kit.pieces[rocky * 2 >= nHigh && rocky > 0 ? 'stone' : 'rock'];
  for (const p of piecesForMask(mask, (t - 1) * LH)) {
    const kind: PieceKind = p.model === CLIFF_MODELS.straight ? 'straight' : p.model === CLIFF_MODELS.outer ? 'outer' : 'inner';
    const piece = set[kind];
    const k = Math.round(p.rotY / (Math.PI / 2)) & 3;
    const n = piece.pos.length / 3;
    const v: number[] = new Array(9), c: number[] = new Array(9);
    for (let i = 0; i < n; i++) {
      let lx = piece.pos[i * 3], lz = piece.pos[i * 3 + 2];
      for (let r = 0; r < k; r++) [lx, lz] = [lz, -lx];
      const wx = x + 1 + lx, wz = z + 1 + lz;
      const u = Math.min(1, Math.max(0, wx - (x + 0.5))), w = Math.min(1, Math.max(0, wz - (z + 0.5)));
      const b0 = (1 - u) * (1 - w), b1 = u * (1 - w), b2 = u * w, b3 = (1 - u) * w;
      const fy = flo[0] * b0 + flo[1] * b1 + flo[2] * b2 + flo[3] * b3;
      const ty = top[0] * b0 + top[1] * b1 + top[2] * b2 + top[3] * b3;
      const up = piece.pos[i * 3 + 1];
      const j = (i % 3) * 3;
      v[j] = clampW(wx, W);
      v[j + 1] = fy + (ty - fy) * up;
      v[j + 2] = clampW(wz, H);
      if (piece.lip[i]) {
        c[j] = lip[0].r * b0 + lip[1].r * b1 + lip[2].r * b2 + lip[3].r * b3;
        c[j + 1] = lip[0].g * b0 + lip[1].g * b1 + lip[2].g * b2 + lip[3].g * b3;
        c[j + 2] = lip[0].b * b0 + lip[1].b * b1 + lip[2].b * b2 + lip[3].b * b3;
      } else {
        c[j] = piece.col[i * 3] * tint; c[j + 1] = piece.col[i * 3 + 1] * tint; c[j + 2] = piece.col[i * 3 + 2] * tint;
      }
      if (i % 3 === 2) out.tri(v, c, false);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The layer: chunk meshes, rebuilt when their tiles change.

interface Chunk {
  terrain: BufferGeometry | null;
  /** This chunk's share of the water; all shares are merged into one map-wide water mesh. */
  water: BufferGeometry | null;
}

export class TerrainLayer {
  readonly object = new Group();
  readonly field: TerrainField;
  readonly waterMaterial: Material;
  private readonly chunks: Chunk[] = [];
  private readonly dirty = new Set<number>();
  /** One transparent mesh for all water: a single draw call however many chunks hold water. */
  private waterMesh: Mesh | null = null;
  private readonly regions: (Mesh | null)[] = new Array(REGIONS_X * REGIONS_Z).fill(null);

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
    const R = 4;
    let minX = W, minZ = H, maxX = -1, maxZ = -1;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      const x = i % W, z = (i - x) / W;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    if (maxX < 0) return;
    this.field.update(minX - R, minZ - R, maxX + R + 1, maxZ + R + 1);
    const c0x = Math.max(0, Math.floor((minX - R) / CHUNK)), c1x = Math.min(CHUNKS_X - 1, Math.floor((maxX + R) / CHUNK));
    const c0z = Math.max(0, Math.floor((minZ - R) / CHUNK)), c1z = Math.min(CHUNKS_Z - 1, Math.floor((maxZ + R) / CHUNK));
    for (let cz = c0z; cz <= c1z; cz++) for (let cx = c0x; cx <= c1x; cx++) this.dirty.add(cz * CHUNKS_X + cx);
  }

  /** Rebuilds every dirty chunk; returns how many were rebuilt. */
  rebuildDirty(): number {
    const n = this.dirty.size;
    if (n === 0) return 0;
    const regions = new Set<number>();
    for (const ci of this.dirty) {
      this.rebuild(ci);
      const cx = ci % CHUNKS_X, cz = (ci - cx) / CHUNKS_X;
      regions.add(Math.floor(cz / REGION_CHUNKS) * REGIONS_X + Math.floor(cx / REGION_CHUNKS));
    }
    this.dirty.clear();
    for (const ri of regions) this.rebuildRegion(ri);
    this.rebuildWaterMesh();
    return n;
  }

  private rebuildRegion(ri: number): void {
    const old = this.regions[ri];
    if (old) {
      old.geometry.dispose();
      this.object.remove(old);
      this.regions[ri] = null;
    }
    const rx = ri % REGIONS_X, rz = (ri - rx) / REGIONS_X;
    const parts: BufferGeometry[] = [];
    for (let cz = rz * REGION_CHUNKS; cz < Math.min(CHUNKS_Z, (rz + 1) * REGION_CHUNKS); cz++)
      for (let cx = rx * REGION_CHUNKS; cx < Math.min(CHUNKS_X, (rx + 1) * REGION_CHUNKS); cx++) {
        const g = this.chunks[cz * CHUNKS_X + cx].terrain;
        if (g) parts.push(g);
      }
    if (parts.length === 0) return;
    const g = mergeGeometries(parts, false);
    if (!g) return;
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const m = new Mesh(g, this.material);
    m.name = `terrain-${rx}-${rz}`;
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    this.regions[ri] = m;
    this.object.add(m);
  }

  private rebuildWaterMesh(): void {
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      this.object.remove(this.waterMesh);
      this.waterMesh = null;
    }
    const parts: BufferGeometry[] = [];
    for (const ch of this.chunks) if (ch.water) parts.push(ch.water);
    if (parts.length === 0) return;
    const g = mergeGeometries(parts, false);
    if (!g) return;
    g.computeBoundingSphere();
    const m = new Mesh(g, this.waterMaterial);
    m.name = 'water';
    m.receiveShadow = true;
    m.renderOrder = 1;
    m.matrixAutoUpdate = false;
    this.waterMesh = m;
    this.object.add(m);
  }

  private rebuild(ci: number): void {
    const cx = ci % CHUNKS_X, cz = (ci - cx) / CHUNKS_X;
    const ch = this.chunks[ci];
    ch.terrain?.dispose();
    ch.water?.dispose();
    ch.terrain = buildTerrainGeometry(this.world, this.field, this.kit, cx, cz);
    const x0 = cx * CHUNK, z0 = cz * CHUNK;
    ch.water = buildWaterGeometry(this.world, this.kit.water, x0, z0, x0 + CHUNK, z0 + CHUNK);
  }

  dispose(): void {
    for (const ch of this.chunks) {
      ch.terrain?.dispose();
      ch.water?.dispose();
    }
    for (const r of this.regions) r?.geometry.dispose();
    this.waterMesh?.geometry.dispose();
    this.waterMaterial.dispose();
    this.object.clear();
  }
}
