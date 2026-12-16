import type { Document } from '@gltf-transform/core';

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** Decoded RGBA8 image, rows top to bottom. */
export interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}

/** KHR_texture_transform parameters (offset, scale, rotation in radians). */
export interface UvTransform {
  offset: Vec2;
  scale: Vec2;
  rotation: number;
}

export const IDENTITY_UV: UvTransform;
export const WRAP: { readonly REPEAT: 10497; readonly CLAMP_TO_EDGE: 33071; readonly MIRRORED_REPEAT: 33648 };

export type Origin = 'keep' | 'bottom-center';

/** Per-model overrides in kit-config: the key is a regular expression tested against the model name. */
export interface ModelOverride {
  scale?: number;
  /** Degrees, counter-clockwise seen from +Y. */
  rotY?: number;
  origin?: Origin;
}

/**
 * How material baseColorFactor values were authored. glTF says linear; the four legacy
 * Kenney kits (furniture, nature, racing, space) wrote sRGB values instead.
 */
export type FactorSpace = 'linear' | 'srgb';

export interface KitConfig {
  scale: number;
  rotY: number;
  origin?: Origin;
  factorSpace?: FactorSpace;
  models?: Record<string, ModelOverride>;
}

export interface BakeConfig {
  scale: number;
  rotY: number;
  origin?: Origin;
  factorSpace?: FactorSpace;
}

/** One welded, indexed triangle mesh with linear vertex colours. */
export interface BakedMesh {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  primitives: 1;
  attributes: ['POSITION', 'NORMAL', 'COLOR_0'];
  bbox: { min: Vec3; max: Vec3 };
  tris: number;
}

/** sRGB 0..255 → linear 0..1, per channel. */
export function srgbToLinear(rgb: readonly number[]): Vec3;
/** Nearest texel at the transformed, wrapped UV, as linear RGB. */
export function sampleColor(img: Image, uv: readonly number[], uvTransform: UvTransform, wrapS?: number, wrapT?: number): Vec3;
/** Kit defaults merged with every per-model override whose pattern matches, in declaration order. */
export function resolveModelConfig(kit: KitConfig, modelName: string): Required<BakeConfig>;
/** Bakes the default scene: world transforms, colours, kit correction, one welded primitive. */
export function bakeModel(doc: Document, cfg: BakeConfig): BakedMesh;
/** Axis-aligned bounds of a position array. */
export function computeBbox(positions: Float32Array): { min: Vec3; max: Vec3 };
