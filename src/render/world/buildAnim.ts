// Timing of the road build moment (numbers in content/roadTiles.ts ROAD_BUILD_ANIM): new pieces drop
// in one after another along the longer axis of what changed; removed pieces sink away. Pure.
import { ROAD_BUILD_ANIM as A } from '../../content/roadTiles';

/** Start delay (ms) of each tile [x, z]: staggerMs per step along the longer axis, total capped. */
export function staggerDelays(tiles: readonly (readonly [number, number])[]): number[] {
  if (!tiles.length) return [];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of tiles) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const alongX = x1 - x0 >= z1 - z0;
  const span = alongX ? x1 - x0 : z1 - z0;
  const step = span * A.staggerMs > A.maxStaggerMs ? A.maxStaggerMs / span : A.staggerMs;
  return tiles.map(([x, z]) => (alongX ? x - x0 : z - z0) * step);
}

/** Ease-out-back: overshoots past 1 by a little (overshoot constant s) before settling at 1. */
function easeOutBack(t: number, s: number): number {
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}

/** Height above rest of a dropping piece `t` ms after its own start (before it: the full drop). */
export function dropOffset(t: number): number {
  if (t <= 0) return A.drop;
  if (t >= A.dropMs) return 0;
  return A.drop * (1 - easeOutBack(t / A.dropMs, A.overshoot));
}

/** Offset of a removed piece `t` ms after removal, or null once it is gone. */
export function sinkOffset(t: number): number | null {
  if (t >= A.removeMs) return null;
  const u = Math.max(0, t) / A.removeMs;
  return u === 0 ? 0 : -A.sink * u * u;
}
