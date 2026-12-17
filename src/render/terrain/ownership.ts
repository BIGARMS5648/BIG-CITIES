// Shared shader uniforms and the parcel-ownership look: unowned parcels are slightly darker and
// desaturated, and OWN_LINE draws a thin line where an owned parcel meets an unowned one. Parcel
// size and count come from the sim constants. The apron outside the map is tinted like unowned land.
import { type MeshStandardMaterial, ShaderChunk, Vector2, type WebGLProgramParametersWithUniforms } from 'three';
import { APRON_HAZE, OWNERSHIP_LOOK } from '../../content/palette';
import { MAP_W, PARCEL, PARCEL_COUNT, PARCELS_PER_SIDE } from '../../sim/types';

export interface SharedUniforms {
  /** Animation time in seconds, wrapped to [0, ANIM_PERIOD) (see advanceTime). */
  uTime: { value: number };
  /** 1 = parcel owned, per parcel index (pz * PARCELS_PER_SIDE + px). */
  uOwned: { value: Float32Array };
  /** 0 hides the ownership treatment (e.g. in test scenes). */
  uOwnShow: { value: number };
  /** Eye distances (start, end) over which sun shadows fade out (Lighting.shadowFade). */
  uShadowFade: { value: Vector2 };
}

/**
 * Period of every shader animation (20π s ≈ 63 s): each animated frequency is a multiple of
 * 2π / ANIM_PERIOD (0.1 rad/s), so wrapping uTime at the period is seamless and the float time
 * never grows large enough to make the animation step after hours of play.
 */
export const ANIM_PERIOD = 20 * Math.PI;

/** Advances the shared animation clock by dt seconds, wrapped to the period. */
export function advanceTime(shared: SharedUniforms, dt: number): void {
  shared.uTime.value = (shared.uTime.value + dt) % ANIM_PERIOD;
}

export function createSharedUniforms(): SharedUniforms {
  return {
    uTime: { value: 0 }, uOwned: { value: new Float32Array(PARCEL_COUNT) }, uOwnShow: { value: 1 },
    uShadowFade: { value: new Vector2(1e6, 1e6 + 1) },
  };
}

const glslFloat = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

/** Border line white mix on land and on water surfaces (palette OWNERSHIP_LOOK). */
export const OWN_LINE_LOOK = { land: OWNERSHIP_LOOK.line, water: OWNERSHIP_LOOK.line * OWNERSHIP_LOOK.waterShare } as const;

/** Fragment snippet replacing fog_fragment: three's fog, then the apron haze (needs vOwnWorld). */
export const APRON_HAZE_FRAGMENT = /* glsl */ `
#include <fog_fragment>
#ifdef USE_FOG
{
  vec2 hzOut = max(max(-vOwnWorld.xz, vOwnWorld.xz - vec2(OWN_MAP)), 0.0);
  float hz = smoothstep(${glslFloat(APRON_HAZE.start)}, ${glslFloat(APRON_HAZE.end)}, length(hzOut));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hz);
}
#endif`;

const SUN_SHADOW_CALL = 'directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias';

/**
 * lights_fragment_begin with the sun's shadow faded out by eye distance (uShadowFade, needs
 * vOwnWorld): shadows end smoothly where the shadow range cuts the view.
 */
export function shadowFadeLights(): string {
  const chunk = ShaderChunk.lights_fragment_begin;
  if (!chunk.includes(SUN_SHADOW_CALL)) throw new Error('shadowFadeLights: three changed lights_fragment_begin');
  return `float ownShadowFade = 1.0 - smoothstep(uShadowFade.x, uShadowFade.y, distance(vOwnWorld, cameraPosition));
${chunk.replace(SUN_SHADOW_CALL, 'directionalLightShadow.shadowIntensity * ownShadowFade, directionalLightShadow.shadowBias')}`;
}

/** Parcel geometry for the shader, derived from the sim constants. */
export const OWNERSHIP_PARS = /* glsl */ `
#define OWN_PARCEL ${glslFloat(PARCEL)}
#define OWN_SIDE ${PARCELS_PER_SIDE}
#define OWN_LAST ${glslFloat(PARCELS_PER_SIDE - 1)}
#define OWN_MAP ${glslFloat(MAP_W)}
uniform float uOwned[${PARCEL_COUNT}];
uniform float uOwnShow;
uniform vec2 uShadowFade;
varying vec3 vOwnWorld;
#ifdef OWN_LINE_DRY
varying float vOwnWet;
#endif`;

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
  #ifdef OWN_LINE_DRY
    vOwnWet = aWet;
  #endif
}`;

/** Fragment snippet (after color_fragment): desaturate unowned ground; OWN_LINE draws the border. */
export const OWNERSHIP_FRAGMENT = /* glsl */ `
if (uOwnShow > 0.5) {
  vec2 op = vOwnWorld.xz;
  // The apron outside the map reads like unowned land (and has no border lines), so it meets the
  // map's unowned parcels without a seam.
  bool inMap = all(greaterThanEqual(op, vec2(0.0))) && all(lessThanEqual(op, vec2(OWN_MAP)));
  vec2 oc = clamp(floor(op / OWN_PARCEL), 0.0, OWN_LAST);
  if (!inMap || uOwned[int(oc.y) * OWN_SIDE + int(oc.x)] < 0.5) {
    float l = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(l), 0.12) * 0.8;
  }
  #ifdef OWN_LINE
  #ifndef OWN_LINE_MIX
  #define OWN_LINE_MIX ${glslFloat(OWN_LINE_LOOK.land)}
  #endif
  if (inMap) {
    vec2 b = floor(op / OWN_PARCEL + 0.5);
    vec2 d = abs(op - b * OWN_PARCEL);
    vec2 wdt = max(vec2(0.03), fwidth(op) * 0.8);
    vec2 aa = fwidth(op);
    float line = 0.0;
    vec2 bc = clamp(b, 1.0, OWN_LAST);
    if (b.x > 0.5 && b.x < OWN_LAST + 0.5) {
      float a1 = uOwned[int(oc.y) * OWN_SIDE + int(bc.x) - 1], a2 = uOwned[int(oc.y) * OWN_SIDE + int(bc.x)];
      if (a1 != a2) line = max(line, 1.0 - smoothstep(wdt.x, wdt.x + aa.x, d.x));
    }
    if (b.y > 0.5 && b.y < OWN_LAST + 0.5) {
      float a1 = uOwned[(int(bc.y) - 1) * OWN_SIDE + int(oc.x)], a2 = uOwned[int(bc.y) * OWN_SIDE + int(oc.x)];
      if (a1 != a2) line = max(line, 1.0 - smoothstep(wdt.y, wdt.y + aa.y, d.y));
    }
    #ifdef OWN_LINE_DRY
      // Ground under water: the water surface draws the border (once, lighter), the bed does not.
      line *= step(vOwnWet, 0.5);
    #endif
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.97, 0.86), line * OWN_LINE_MIX);
  }
  #endif
}`;

/** Adds the ownership patch to a material (a clone of the kits' shared vertex-colour material). */
export function patchOwnership(m: MeshStandardMaterial, shared: SharedUniforms, borderLine: boolean, key: string): void {
  // OWN_LINE_DRY: geometry may carry `aWet` (terrain: 1 under water); models without it read 0.
  if (borderLine) m.defines = { ...m.defines, OWN_LINE: '', OWN_LINE_DRY: '' };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uOwned = shared.uOwned;
    shader.uniforms.uOwnShow = shared.uOwnShow;
    shader.uniforms.uShadowFade = shared.uShadowFade;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${OWNERSHIP_PARS}\n#ifdef OWN_LINE_DRY\nattribute float aWet;\n#endif`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${OWNERSHIP_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${OWNERSHIP_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${OWNERSHIP_FRAGMENT}`)
      .replace('#include <fog_fragment>', APRON_HAZE_FRAGMENT)
      .replace('#include <lights_fragment_begin>', shadowFadeLights());
  };
  m.customProgramCacheKey = () => key;
}
