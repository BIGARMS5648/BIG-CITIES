// Test support: a city-sized road network built with the game's own placement rules (planRoad +
// commitRoad), for graph and path-search tests and their performance guards. Not used by the game.
import { DeltaRecorder } from '../delta';
import type { World } from '../world';
import { MAP_H, MAP_W, PARCEL_COUNT, tileIdx, type RoadTypeId } from '../types';
import { commitRoad, planRoad } from './placement';
import { testWorld } from './testWorld';

export interface GridNetwork {
  w: World;
  /** x of every north–south road and z of every east–west road. */
  xs: number[];
  zs: number[];
}

/** Plans and commits a straight road; throws when the rules reject it (a broken test network). */
export function layRoad(w: World, type: RoadTypeId, x0: number, z0: number, x1: number, z1: number): void {
  const plan = planRoad(w, { type, from: tileIdx(x0, z0), to: tileIdx(x1, z1), mode: 'auto' });
  if (!plan.ok) throw new Error(`layRoad ${type} ${x0},${z0} → ${x1},${z1}: ${plan.reason}`);
  commitRoad(w, new DeltaRecorder(w), plan);
}

/**
 * A grid of two-way streets every `spacing` tiles over the whole (flat, fully owned) map, with
 * two pairs of one-way streets (north/south) and one pair (east/west) re-typed over grid roads,
 * and a highway spine along the middle east–west road.
 */
export function gridNetwork(spacing: number): GridNetwork {
  const { w } = testWorld('', { owned: Array.from({ length: PARCEL_COUNT }, (_, i) => i) });
  const first = Math.floor(spacing / 2);
  const xs: number[] = [], zs: number[] = [];
  for (let x = first; x < MAP_W; x += spacing) xs.push(x);
  for (let z = first; z < MAP_H; z += spacing) zs.push(z);
  for (const z of zs) layRoad(w, 'street', 0, z, MAP_W - 1, z);
  for (const x of xs) layRoad(w, 'street', x, 0, x, MAP_H - 1);
  // One-way pairs: neighbouring grid roads in opposite directions.
  const qx = Math.floor(xs.length / 4), qz = Math.floor(zs.length / 4);
  for (const i of [qx, 3 * qx]) {
    layRoad(w, 'oneway', xs[i], MAP_H - 1, xs[i], 0); // northbound
    layRoad(w, 'oneway', xs[i + 1], 0, xs[i + 1], MAP_H - 1); // southbound
  }
  layRoad(w, 'oneway', 0, zs[qz], MAP_W - 1, zs[qz]); // eastbound
  layRoad(w, 'oneway', MAP_W - 1, zs[qz + 1], 0, zs[qz + 1]); // westbound
  const mid = zs[Math.floor(zs.length / 2)];
  layRoad(w, 'highway', 0, mid, MAP_W - 1, mid);
  return { w, xs, zs };
}
