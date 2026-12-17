// Water surfaces: one quad per water tile at `groundY − WATER_DEPTH`, waterfall sheets where water
// steps down a level, and the water material (Kenney water-tile colour + a ripple shader patch:
// swell by vertex displacement, ripples by normal perturbation, advected along river flow).
import { BufferAttribute, BufferGeometry, Color, DoubleSide, MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import type { AssetStore } from '../../assets/store';
import { DX, DZ, LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import { WATER_LOOK, gradeColor } from '../../content/palette';
import { ungradedAssets } from '../gradedAssets';
import { ANIM_PERIOD, OWNERSHIP_FRAGMENT, OWNERSHIP_PARS, OWNERSHIP_VERTEX, type SharedUniforms } from './ownership';

const W = MAP_W, H = MAP_H, LH = LEVEL_H;
const DXL = DX.slice(), DZL = DZ.slice();

/** The water surface sits this far below the top of the tile's level. */
export const WATER_DEPTH = 0.12;

export const WATER_TILE_MODEL = 'road-block-kit/water';
export const WATERFALL_MODEL = 'nature-kit/cliff_waterfall_rock';

export interface WaterKit {
  /** Linear colour of the Kenney water tile. */
  color: Color;
  /** Linear colour of the falling-water stripe of the Nature Kit waterfall piece. */
  fallColor: Color;
  /** The stripe's triangles, x and y normalised to 0..1 (z dropped): stretched over a waterfall line. */
  stripe: Float32Array;
}

/** Most common vertex colour among vertices accepted by `pick`. */
function dominantColor(g: BufferGeometry, pick: (i: number) => boolean): Color {
  const col = g.getAttribute('color');
  const counts = new Map<string, number>();
  for (let i = 0; i < col.count; i++) {
    if (!pick(i)) continue;
    const key = `${col.getX(i).toFixed(4)},${col.getY(i).toFixed(4)},${col.getZ(i).toFixed(4)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = '', n = -1;
  for (const [k, c] of counts) if (c > n) [best, n] = [k, c];
  if (n < 0) throw new Error('dominantColor: no vertex matched');
  const [r, gg, b] = best.split(',').map(Number);
  return new Color(r, gg, b);
}

export function createWaterKit(assets: AssetStore): WaterKit {
  const tile = assets.geometry(WATER_TILE_MODEL);
  const tileNormal = tile.getAttribute('normal');
  const color = dominantColor(tile, (i) => tileNormal.getY(i) > 0.9);

  // The waterfall piece is a rock wall with a strip of falling water on its face: keep only the
  // strip (front-facing, bluish triangles) and normalise it to a unit rectangle.
  // Read the ungraded piece: the nature-kit green band would otherwise pull its cyan toward green.
  // The stripe colour is then graded with the water band (the water tile's kit), like the tile.
  const fall = ungradedAssets(assets).geometry(WATERFALL_MODEL);
  const pos = fall.getAttribute('position'), nor = fall.getAttribute('normal'), col = fall.getAttribute('color');
  const isWater = (i: number) => nor.getZ(i) < -0.9 && col.getZ(i) > col.getX(i) * 1.5;
  const rawFall = dominantColor(fall, isWater);
  const fallColor = new Color(...gradeColor(WATER_TILE_MODEL.split('/')[0], rawFall.r, rawFall.g, rawFall.b));
  const index = fall.getIndex();
  const tri: number[] = [];
  const nTri = (index ? index.count : pos.count) / 3;
  for (let t = 0; t < nTri; t++) {
    const v = [0, 1, 2].map((k) => (index ? index.getX(t * 3 + k) : t * 3 + k));
    if (v.every(isWater)) for (const i of v) tri.push(pos.getX(i), pos.getY(i));
  }
  if (!tri.length) throw new Error(`${WATERFALL_MODEL}: no water strip found`);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < tri.length; i += 2) {
    x0 = Math.min(x0, tri[i]); x1 = Math.max(x1, tri[i]);
    y0 = Math.min(y0, tri[i + 1]); y1 = Math.max(y1, tri[i + 1]);
  }
  const stripe = new Float32Array(tri.length);
  for (let i = 0; i < tri.length; i += 2) {
    stripe[i] = (tri[i] - x0) / (x1 - x0);
    stripe[i + 1] = (tri[i + 1] - y0) / (y1 - y0);
  }
  return { color, fallColor, stripe };
}

const isWaterTile = (world: World, x: number, z: number) => world.water[z * W + x] !== 0;

/**
 * Water geometry for the tiles [x0, x1) × [z0, z1): attributes position, normal, aWater =
 * (flow x, flow z, shore 0..1, fall 0/1) and aDepth (0 at a bank .. 1 in open water, from the
 * per-tile `depth` field; averaged per vertex). Returns null when the area has no water.
 */
export function buildWaterGeometry(
  world: World, kit: WaterKit, x0: number, z0: number, x1: number, z1: number, depth?: ArrayLike<number>,
): BufferGeometry | null {
  const pos: number[] = [];
  const nor: number[] = [];
  const aw: number[] = [];
  const ad: number[] = [];
  const height = world.height, water = world.water, flow = world.flow;

  // Per-vertex flow and shore: averaged over the (up to four) tiles that share the vertex.
  const vertexAttr = (vx: number, vz: number, level: number): [number, number, number, number] => {
    let fx = 0, fz = 0, n = 0, shore = 0, dep = 0, nw = 0;
    for (let dz = -1; dz <= 0; dz++)
      for (let dx = -1; dx <= 0; dx++) {
        const tx = vx + dx, tz = vz + dz;
        if (tx < 0 || tz < 0 || tx >= W || tz >= H) continue;
        const i = tz * W + tx;
        if (water[i] === 0) {
          if (height[i] >= level) shore = 1;
          continue;
        }
        dep += depth ? depth[i] : 0;
        nw++;
        const f = flow[i];
        if (f) {
          fx += DXL[f - 1];
          fz += DZL[f - 1];
          n++;
        }
      }
    const d = nw ? dep / nw : 0;
    return n ? [fx / n, fz / n, shore, d] : [0, 0, shore, d];
  };

  for (let z = z0; z < z1; z++)
    for (let x = x0; x < x1; x++) {
      const i = z * W + x;
      if (!water[i]) continue;
      const level = height[i];
      const y = level * LH - WATER_DEPTH;
      const corners: [number, number][] = [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]];
      const attrs = corners.map(([vx, vz]) => vertexAttr(vx, vz, level));
      for (const k of [0, 3, 1, 1, 3, 2]) {
        pos.push(corners[k][0], y, corners[k][1]);
        nor.push(0, 1, 0);
        aw.push(attrs[k][0], attrs[k][1], attrs[k][2], 0);
        ad.push(attrs[k][3]);
      }
      // A waterfall where the river runs into lower water: the strip stretched across the shared edge.
      for (let d = 0; d < 4; d++) {
        const nx = x + DXL[d], nz = z + DZL[d];
        if (nx < 0 || nz < 0 || nx >= W || nz >= H || !isWaterTile(world, nx, nz)) continue;
        const lower = height[nz * W + nx];
        if (lower >= level) continue;
        const before = aw.length;
        appendFall(pos, nor, aw, kit.stripe, x, z, d, y, lower * LH - WATER_DEPTH);
        for (let k = before; k < aw.length; k += 4) ad.push(0);
      }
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

/** Edge of tile (x, z) toward direction d, as two endpoints in the order that faces outward. */
function edgeOf(x: number, z: number, d: number): [number, number, number, number] {
  switch (d) {
    case 0: return [x + 1, z, x, z]; // north edge, seen from the north
    case 1: return [x + 1, z + 1, x + 1, z]; // east
    case 2: return [x, z + 1, x + 1, z + 1]; // south
    default: return [x, z, x, z + 1]; // west
  }
}

function appendFall(pos: number[], nor: number[], aw: number[], stripe: Float32Array, x: number, z: number, d: number, top: number, bottom: number): void {
  const [ax, az, bx, bz] = edgeOf(x, z, d);
  // Nudge the sheet a hair outward so it never z-fights the rock behind it.
  const ox = DXL[d] * 0.004, oz = DZL[d] * 0.004;
  for (let i = 0; i < stripe.length; i += 2) {
    // Mirrored along the edge: the strip faces -Z as authored; mirrored, its front faces outward.
    const u = 1 - stripe[i], v = stripe[i + 1];
    pos.push(ax + (bx - ax) * u + ox, bottom + (top - bottom) * v, az + (bz - az) * u + oz);
    nor.push(DXL[d], 0, DZL[d]);
    aw.push(0, 0, 0, 1);
  }
}

/** The water material: Kenney water colour, translucent, with the ripple and ownership patches. */
export function createWaterMaterial(kit: WaterKit, shared: SharedUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    // The Kenney water-tile colour after the palette grade (src/content/palette.ts); depth tints come from WATER_LOOK.
    color: kit.color.clone(), roughness: 0.12, metalness: 0, transparent: true, opacity: 0.82, depthWrite: false, side: DoubleSide,
  });
  m.name = 'water';
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uOwned = shared.uOwned;
    shader.uniforms.uOwnShow = shared.uOwnShow;
    shader.uniforms.uFallColor = { value: kit.fallColor };
    shader.uniforms.uShallow = { value: new Color(...WATER_LOOK.shallow) };
    shader.uniforms.uDeep = { value: new Color(...WATER_LOOK.deep) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${OWNERSHIP_PARS}\nuniform float uTime;\nattribute vec4 aWater;\nattribute float aDepth;\nvarying vec4 vWater;\nvarying vec3 vWaterWorld;\nvarying float vDepth;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 w0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
          // Slow swell on open water; none on falling sheets.
          float swell = sin(w0.x * 0.7 + uTime * 0.9) * 0.5 + sin(w0.z * 0.9 - uTime * 0.7 + 1.3) * 0.5;
          transformed.y += (1.0 - aWater.w) * swell * 0.012;
          vWater = aWater;
          vDepth = aDepth;
          vWaterWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        }`,
      )
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${OWNERSHIP_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${OWNERSHIP_PARS}\nuniform float uTime;\nuniform vec3 uFallColor;\nuniform vec3 uShallow;\nuniform vec3 uDeep;\nvarying vec4 vWater;\nvarying vec3 vWaterWorld;\nvarying float vDepth;
        #define FLOW_CYCLE ${(ANIM_PERIOD / 16).toFixed(6)}
        // Ripple height field (small sines in several directions) and its gradient. Its time
        // frequencies are multiples of 0.1 rad/s, so it is periodic in ANIM_PERIOD.
        vec3 ripple(vec2 p) {
          vec3 r = vec3(0.0);
          const vec2 D0 = vec2(0.80, 0.60), D1 = vec2(-0.55, 0.83), D2 = vec2(0.20, -0.98), D3 = vec2(-0.93, -0.36);
          float k0 = 5.1, k1 = 7.3, k2 = 9.7, k3 = 13.9;
          float a0 = 0.020, a1 = 0.014, a2 = 0.010, a3 = 0.006;
          float t = uTime;
          float s0 = dot(D0, p) * k0 + t * 1.6, s1 = dot(D1, p) * k1 + t * 2.1;
          float s2 = dot(D2, p) * k2 + t * 2.7, s3 = dot(D3, p) * k3 + t * 3.3;
          r.x = a0 * sin(s0) + a1 * sin(s1) + a2 * sin(s2) + a3 * sin(s3);
          r.yz = a0 * k0 * cos(s0) * D0 + a1 * k1 * cos(s1) * D1 + a2 * k2 * cos(s2) * D2 + a3 * k3 * cos(s3) * D3;
          return r;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float fall = step(0.5, vWater.w);
        // Depth: lighter and greener near banks, deeper and more saturated in open water.
        if (fall < 0.5) diffuseColor.rgb *= mix(uShallow, uDeep, smoothstep(0.0, 1.0, vDepth));
        if (fall > 0.5) {
          // Falling water: the river colour lifted toward Kenney's waterfall cyan, with white streaks
          // in vertical lanes that run down at different speeds.
          float lane = (vWaterWorld.x + vWaterWorld.z) * 6.0;
          // Integer speeds keep the animation periodic in ANIM_PERIOD (uTime wraps).
          float speed = 5.0 + floor(fract(sin(floor(lane) * 12.9898) * 43758.5453) * 4.0);
          float s = sin(vWaterWorld.y * 3.5 + uTime * speed + floor(lane) * 2.3);
          float fl = fract(lane);
          float streak = smoothstep(0.4, 0.95, s) * smoothstep(0.0, 0.35, fl) * smoothstep(1.0, 0.65, fl);
          vec3 base = mix(diffuseColor.rgb, uFallColor, 0.3);
          diffuseColor.rgb = mix(base, vec3(1.0), streak * 0.7);
        }
        ${OWNERSHIP_FRAGMENT}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Advect the ripple pattern along the river flow (lakes and sea have no flow). Two phases
          // offset by half a cycle cross-fade (classic flow-map trick), so the offset never grows and
          // the pattern loops with the wrapped uTime (FLOW_CYCLE divides ANIM_PERIOD).
          float ph0 = fract(uTime / FLOW_CYCLE), ph1 = fract(ph0 + 0.5);
          vec3 r0 = ripple(vWaterWorld.xz - vWater.xy * ph0 * FLOW_CYCLE * 0.55);
          vec3 r1 = ripple(vWaterWorld.xz - vWater.xy * ph1 * FLOW_CYCLE * 0.55 + 0.37);
          vec3 r = mix(r0, r1, abs(ph0 * 2.0 - 1.0));
          vec3 nWorld = normalize(vec3(-r.y, 1.0, -r.z));
          if (vWater.w < 0.5) normal = normalize((viewMatrix * vec4(nWorld, 0.0)).xyz);
          // Fresnel-like opacity: clearer when looking down into it, more opaque at grazing angles.
          float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
          diffuseColor.a = mix(0.97, 0.72, pow(facing, 1.5));
          // Foam along the shore, broken up by the ripple pattern.
          // vWater.z falls from 1 on a land edge to 0 a tile away; the bank meets the water at ~0.77.
          float sh = vWater.z + r.x * 3.0;
          float foam = smoothstep(0.6, 0.72, sh) * (1.0 - smoothstep(0.8, 0.88, sh)) * (1.0 - vWater.w);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), foam * 0.32);
          diffuseColor.a = max(diffuseColor.a, foam * 0.55);
          if (vWater.w > 0.5) diffuseColor.a = 0.88;
        }`,
      );
  };
  m.customProgramCacheKey = () => 'water-v3';
  return m;
}
