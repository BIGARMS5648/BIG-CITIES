// Screen → tile picking by marching the view ray through the height grid (no GPU, no mesh raycast).
import { type Ray, Vector3 } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../sim/types';

const W = MAP_W, H = MAP_H, LH = LEVEL_H;

export interface TileHit {
  x: number;
  z: number;
  /** Road elevation units (Q_H) of the ground: 2 × terrain level. */
  q: number;
  /** World point where the ray meets the tile's top (or its side, for a cliff face). */
  point: Vector3;
}

/**
 * First tile whose top the ray reaches, walking the tiles the ray crosses in order (2D DDA over
 * the map). Cliff faces count: a ray that enters a tile below its top hits that tile.
 */
export function pickHeightfield(height: Uint8Array, ray: Ray): TileHit | null {
  const o = ray.origin, d = ray.direction;
  // Clip the ray to the map rectangle in XZ.
  let t0 = 0, t1 = Infinity;
  for (const [p, v, max] of [[o.x, d.x, W], [o.z, d.z, H]] as const) {
    if (Math.abs(v) < 1e-12) {
      if (p < 0 || p > max) return null;
    } else {
      let a = (0 - p) / v, b = (max - p) / v;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
    }
  }
  if (t0 > t1) return null;
  const eps = 1e-9;
  let x = Math.min(W - 1, Math.max(0, Math.floor(o.x + d.x * (t0 + eps))));
  let z = Math.min(H - 1, Math.max(0, Math.floor(o.z + d.z * (t0 + eps))));
  const sx = d.x > 0 ? 1 : -1, sz = d.z > 0 ? 1 : -1;
  const tdx = Math.abs(d.x) < 1e-12 ? Infinity : Math.abs(1 / d.x);
  const tdz = Math.abs(d.z) < 1e-12 ? Infinity : Math.abs(1 / d.z);
  let tx = Math.abs(d.x) < 1e-12 ? Infinity : ((d.x > 0 ? x + 1 : x) - o.x) / d.x;
  let tz = Math.abs(d.z) < 1e-12 ? Infinity : ((d.z > 0 ? z + 1 : z) - o.z) / d.z;
  let tEnter = t0;
  for (let steps = 0; steps < W + H + 2; steps++) {
    const tExit = Math.min(tx, tz, t1);
    const level = height[z * W + x];
    const top = level * LH;
    const yEnter = o.y + d.y * tEnter;
    if (yEnter <= top) return { x, z, q: level * 2, point: o.clone().addScaledVector(d, tEnter) };
    const yExit = o.y + d.y * tExit;
    if (yExit <= top) {
      const t = (top - o.y) / d.y;
      return { x, z, q: level * 2, point: o.clone().addScaledVector(d, t) };
    }
    if (tExit >= t1) return null;
    tEnter = tExit;
    if (tx < tz) {
      x += sx;
      tx += tdx;
    } else {
      z += sz;
      tz += tdz;
    }
    if (x < 0 || z < 0 || x >= W || z >= H) return null;
  }
  return null;
}
