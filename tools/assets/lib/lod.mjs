// LOD1 generation with meshoptimizer: colour- and normal-aware simplification.
import { MeshoptSimplifier } from 'meshoptimizer';
import { computeBbox } from './bake.mjs';

export const LOD_MIN_TRIS = 400;
export const LOD_TARGET = 0.25;
export const LOD_MAX_RATIO = 0.6;
/** Relative to the mesh extent: 2% of the model size. */
const TARGET_ERROR = 0.02;
/**
 * Colour differences weigh more than normal differences so palette borders hold.
 * 'Permissive' lets collapses cross attribute seams (every hard edge of these flat-shaded
 * models is a seam) as long as the weighted attribute error stays small; without it almost
 * no building simplifies.
 */
const WEIGHTS = [1, 1, 1, 0.5, 0.5, 0.5];

/** @param {import('./bake.d.mts').BakedMesh} mesh */
export async function makeLod(mesh) {
  if (mesh.tris <= LOD_MIN_TRIS) return null;
  await MeshoptSimplifier.ready;
  const n = mesh.positions.length / 3;
  const attrs = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    attrs.set(mesh.colors.subarray(i * 3, i * 3 + 3), i * 6);
    attrs.set(mesh.normals.subarray(i * 3, i * 3 + 3), i * 6 + 3);
  }
  const target = Math.floor((mesh.indices.length * LOD_TARGET) / 3) * 3;
  const [indices] = MeshoptSimplifier.simplifyWithAttributes(
    mesh.indices, mesh.positions, 3, attrs, 6, WEIGHTS, null, target, TARGET_ERROR, ['Permissive'],
  );
  const tris = indices.length / 3;
  if (tris === 0 || tris > mesh.tris * LOD_MAX_RATIO) return null;

  // Keep only referenced vertices, in order of first use.
  const remap = new Int32Array(n).fill(-1);
  const P = [], N = [], C = [];
  const out = new Uint32Array(indices.length);
  for (let k = 0; k < indices.length; k++) {
    const v = indices[k];
    if (remap[v] < 0) {
      remap[v] = P.length / 3;
      P.push(...mesh.positions.subarray(v * 3, v * 3 + 3));
      N.push(...mesh.normals.subarray(v * 3, v * 3 + 3));
      C.push(...mesh.colors.subarray(v * 3, v * 3 + 3));
    }
    out[k] = remap[v];
  }
  const positions = new Float32Array(P);
  return {
    positions,
    normals: new Float32Array(N),
    colors: new Float32Array(C),
    indices: out,
    primitives: 1,
    attributes: ['POSITION', 'NORMAL', 'COLOR_0'],
    bbox: computeBbox(positions),
    tris,
  };
}
