import type { BakedMesh } from './bake.mjs';

/** Models at or below this triangle count get no LOD1. */
export const LOD_MIN_TRIS: number;
/** Target fraction of the original triangle count. */
export const LOD_TARGET: number;
/** A LOD1 bigger than this fraction of the original is dropped. */
export const LOD_MAX_RATIO: number;

/** Simplified copy of the mesh, or null when the LOD rule says there is none. */
export function makeLod(mesh: BakedMesh): Promise<BakedMesh | null>;
