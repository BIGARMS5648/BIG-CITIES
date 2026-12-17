// Water surfaces at `groundY − WATER_DEPTH`, built cell by cell with the ground (chunks.ts), waterfall sheets where water
// steps down a level, and the water material (Kenney water-tile colour + a ripple shader patch:
// swell by vertex displacement, ripples by normal perturbation, advected along river flow).
import { BufferAttribute, BufferGeometry, Color, DoubleSide, MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import type { AssetStore } from '../../assets/store';
import { DX, DZ, LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';
import { WATER_LOOK, gradeColor } from '../../content/palette';
import { ungradedAssets } from '../gradedAssets';
import { ANIM_PERIOD, APRON_HAZE_FRAGMENT, shadowFadeLights, OWN_LINE_LOOK, OWNERSHIP_FRAGMENT, OWNERSHIP_PARS, OWNERSHIP_VERTEX, type SharedUniforms } from './ownership';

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
 * Collects water triangles. Attributes: position, normal, aWater = (flow x, flow z, thickness,
 * fall 0/1) and aDepth (0 .. 1 shade depth). Thickness is the water surface height above the ground
 * at the vertex; the surface triangles share their vertices with the ground triangles under them
 * (chunks.ts), so the interpolated thickness is exactly the water column and is 0 on the waterline:
 * the shader draws foam there and only there.
 */
export class WaterWriter {
  pos: number[] = [];
  nor: number[] = [];
  aw: number[] = [];
  ad: number[] = [];

  /** An up-facing surface triangle; v = 3 × [x, y, z], a = 3 × [flow x, flow z, thickness]. */
  tri(v: number[][], a: number[][]): void {
    const ux = v[1][0] - v[0][0], uz = v[1][2] - v[0][2], wx = v[2][0] - v[0][0], wz = v[2][2] - v[0][2];
    const ny = uz * wx - ux * wz;
    if (Math.abs(ny) < 1e-9) return;
    const order = ny > 0 ? [0, 1, 2] : [0, 2, 1];
    for (const k of order) {
      this.pos.push(v[k][0], v[k][1], v[k][2]);
      this.nor.push(0, 1, 0);
      this.aw.push(a[k][0], a[k][1], a[k][2], 0);
      this.ad.push(Math.min(1, Math.max(0, a[k][2] / WATER_LOOK.depthRange)));
    }
  }

  geometry(): BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('aWater', new BufferAttribute(new Float32Array(this.aw), 4));
    g.setAttribute('aDepth', new BufferAttribute(new Float32Array(this.ad), 1));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * Where the straight cliff piece's face is, measured into the high tile from the cell line: `foot`
 * at the bottom, leaning back by `slope` per unit of the step height (the front-most face points,
 * so a plane at that inset is never behind the rock).
 */
export interface CliffFace {
  foot: number;
  slope: number;
}

/**
 * Inset of the face at height y of a step from `foot` to `top` (pass the highest foot and top the draped
 * rock can have there, the land levels, so the plane is in front of the face everywhere), a hair in front.
 */
export function faceInset(face: CliffFace, y: number, foot: number, top: number): number {
  const up = Math.min(1, Math.max(0, (y - foot) / Math.max(1e-6, top - foot)));
  return Math.max(0, face.foot + face.slope * up - 0.01);
}

/**
 * Waterfall sheets of water tile (x, z): the stripe stretched across each edge to lower water, laid
 * on the cliff face (leaning back with it) between the two water surfaces. `floor` is the per-tile
 * ground floor (TerrainField.floor): the step's foot and top, as the cliff piece is draped.
 */
export function appendTileFalls(
  world: World, kit: WaterKit, floor: ArrayLike<number>, face: CliffFace, x: number, z: number, out: WaterWriter,
): void {
  const i = z * W + x, level = world.height[i];
  for (let d = 0; d < 4; d++) {
    const nx = x + DXL[d], nz = z + DZL[d];
    if (nx < 0 || nz < 0 || nx >= W || nz >= H || !isWaterTile(world, nx, nz)) continue;
    const j = nz * W + nx, lower = world.height[j];
    if (lower >= level) continue;
    const before = out.aw.length;
    // From the upper surface down to the foot of the rock, so the face never shows under the lower
    // water. The lean is measured from the lower level's top (the highest foot along the edge).
    const foot = floor[j] - 0.03, top = level * LH, lean = lower * LH - 0.03;
    appendFall(out.pos, out.nor, out.aw, kit.stripe, x, z, d, level * LH - WATER_DEPTH, foot, (y) => faceInset(face, y, lean, top), lean);
    for (let k = before; k < out.aw.length; k += 4) out.ad.push(0);
  }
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

function appendFall(
  pos: number[], nor: number[], aw: number[], stripe: Float32Array, x: number, z: number, d: number, top: number, bottom: number,
  inset: (y: number) => number, kink: number,
): void {
  const [ax, az, bx, bz] = edgeOf(x, z, d);
  // The face inset bends at y = kink (where the drape's lean starts): the sheet is cut there so it
  // follows the face exactly, and neighbouring sheets along one cliff (same top and kink, maybe a
  // different bottom) share their edge vertices instead of leaving a sliver of rock between them.
  const vk = (kink - bottom) / Math.max(1e-6, top - bottom);
  const emit = (u: number, v: number) => {
    // Mirrored along the edge: the strip faces -Z as authored; mirrored, its front faces outward.
    const y = bottom + (top - bottom) * v;
    // Pulled back onto the cliff face (into the upper tile).
    const k = -inset(y);
    const uu = 1 - u;
    pos.push(ax + (bx - ax) * uu + DXL[d] * k, y, az + (bz - az) * uu + DZL[d] * k);
    nor.push(DXL[d], 0, DZL[d]);
    aw.push(0, 0, 0, 1);
  };
  for (let i = 0; i < stripe.length; i += 6) {
    const tri: [number, number][] = [[stripe[i], stripe[i + 1]], [stripe[i + 2], stripe[i + 3]], [stripe[i + 4], stripe[i + 5]]];
    for (const poly of vk > 0 && vk < 1 ? cutAtV(tri, vk) : [tri])
      for (let k = 1; k + 1 < poly.length; k++) for (const p of [poly[0], poly[k], poly[k + 1]]) emit(p[0], p[1]);
  }
}

/** Splits a uv triangle by the line v = c into the parts below and above (convex polygons, same winding). */
function cutAtV(tri: [number, number][], c: number): [number, number][][] {
  const below: [number, number][] = [], above: [number, number][] = [];
  for (let k = 0; k < 3; k++) {
    const a = tri[k], b = tri[(k + 1) % 3];
    (a[1] <= c ? below : above).push(a);
    if ((a[1] < c && b[1] > c) || (a[1] > c && b[1] < c)) {
      const t = (c - a[1]) / (b[1] - a[1]);
      const m: [number, number] = [a[0] + (b[0] - a[0]) * t, c];
      below.push(m);
      above.push(m);
    }
  }
  return [below, above].filter((p) => p.length >= 3);
}

/** The water material: Kenney water colour, translucent, with the ripple and ownership patches. */
export function createWaterMaterial(kit: WaterKit, shared: SharedUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    // The Kenney water-tile colour after the palette grade (src/content/palette.ts); depth tints come from WATER_LOOK.
    color: kit.color.clone(), roughness: 0.12, metalness: 0, transparent: true, opacity: 0.82, depthWrite: false, side: DoubleSide,
  });
  m.name = 'water';
  // The parcel border is drawn on the water surface too, lighter than on land.
  m.defines = { ...m.defines, OWN_LINE: '', OWN_LINE_MIX: OWN_LINE_LOOK.water.toFixed(4) };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uOwned = shared.uOwned;
    shader.uniforms.uOwnShow = shared.uOwnShow;
    shader.uniforms.uShadowFade = shared.uShadowFade;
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
          // Foam on the waterline only: vWater.z is the water column above the ground, exactly 0 where
          // the bank leaves the water (shared vertices), so the band follows the real outline.
          float col = vWater.z + r.x * ${WATER_LOOK.foam.ripple.toFixed(4)};
          float foam = (1.0 - smoothstep(0.0, ${WATER_LOOK.foamColumn.toFixed(4)}, col)) * (1.0 - vWater.w);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), foam * ${WATER_LOOK.foam.mix.toFixed(4)});
          diffuseColor.a = max(diffuseColor.a, foam * ${WATER_LOOK.foam.alpha.toFixed(4)});
          if (vWater.w > 0.5) diffuseColor.a = 0.88;
        }`,
      )
      .replace('#include <fog_fragment>', APRON_HAZE_FRAGMENT)
      .replace('#include <lights_fragment_begin>', shadowFadeLights());
  };
  m.customProgramCacheKey = () => 'water-v8';
  return m;
}
