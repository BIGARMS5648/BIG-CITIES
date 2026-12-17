// Utility facilities on the map. A facility is a `Building` whose `def` is a facility id
// (src/content/facilities.ts): footprint corner x/z, w/d from the def in its own frame, `rot` = the
// side its front faces, level 1, always `active`, `progress` 1, `access` = the road it feeds or −1.
// Pure functions over the world: the placement plan shared by the `place` command and the
// `placePlan` query, the write of a valid plan, and the road-access rule.
import type { DeltaRecorder } from '../delta';
import type { World } from '../world';
import * as T from '../types';
import { Dir, Feature, Water, Zone, parcelOf, tileIdx, type Building, type TileIndex } from '../types';
import { FACILITY_BY_ID, type FacilityDef } from '../../content/facilities';
import { hasRoadAt, lotExtent, lotTiles, servingRoad } from '../city/lots';

const { DX, DZ, MAP_H, MAP_W } = T;

/** Every reason, warning and notification key of the facility code (for the i18n tables' test). */
export const FACILITY_MESSAGE_KEYS = [
  'err.place.outOfMap', 'err.place.unowned', 'err.place.water', 'err.place.uneven', 'err.place.occupied',
  'err.place.needsWater', 'err.place.unknown', 'warn.place.noRoad', 'notify.facility.noRoad',
  'notify.power.short', 'notify.water.short',
] as const;

export const isFacility = (b: Building): boolean => FACILITY_BY_ID.has(b.def);
/** The def of a facility, undefined for any other building. */
export const facilityOf = (b: Building): FacilityDef | undefined => FACILITY_BY_ID.get(b.def);

/** What placing a def at a spot would do (facilities and the roundabout alike). */
export interface PlacePlan {
  ok: boolean;
  /** i18n key of the first broken rule. */
  reason?: string;
  /** The real price (also in a sandbox game, which pays nothing). */
  cost: number;
  /** The footprint, clipped to the map, ascending (also when not ok). */
  tiles: TileIndex[];
  /** Footprint tiles that break a rule (for the ghost), ascending. */
  bad: TileIndex[];
  /** roadKey of the road it would feed, or −1 (placing without one is allowed). */
  access: number;
  /** What it would produce here (terrain bonus included, before the service-budget factor). */
  output: number;
  /** i18n key of a warning on a valid plan (`warn.place.noRoad`). */
  warn?: string;
}

/** A plan that places nothing (malformed input, unknown def). */
export const emptyPlacePlan = (reason: string): PlacePlan => ({ ok: false, reason, cost: 0, tiles: [], bad: [], access: -1, output: 0 });

type Footprint = { x: number; z: number; w: number; d: number; rot: Dir };

/** Output of `def` on terrain `level` (before the service-budget factor). */
export const facilityOutput = (def: FacilityDef, level: number): number => def.output * (1 + def.levelBonus * level);

/**
 * The road a footprint at terrain `level` feeds: a serving piece (isServingPiece) beside a footprint
 * tile at that level. Sides in the order front (`rot`), then clockwise; within a side the lowest
 * tile index. −1 when there is none. This is the road a facility links to when it has none; a placed
 * facility keeps a still-valid access (facilityAccessValid), so one touching two networks keeps
 * feeding the one it linked to first, even when this would now prefer the other.
 */
function accessOf(w: World, f: Footprint, level: number): number {
  const [sx, sz] = lotExtent(f);
  for (let k = 0; k < 4; k++) {
    const side = ((f.rot + k) & 3) as Dir;
    // The footprint tiles along `side`, ascending (x along N/S, z along E/W).
    const along = side === Dir.N || side === Dir.S ? sx : sz;
    for (let t = 0; t < along; t++) {
      const x = side === Dir.N || side === Dir.S ? f.x + t : side === Dir.E ? f.x + sx - 1 : f.x;
      const z = side === Dir.E || side === Dir.W ? f.z + t : side === Dir.S ? f.z + sz - 1 : f.z;
      const key = servingRoad(w, tileIdx(x, z), side, level);
      if (key >= 0) return key;
    }
  }
  return -1;
}

/** The road a placed facility should feed now (see accessOf), or −1. */
export function facilityAccess(w: World, b: Building): number {
  return accessOf(w, b, w.height[tileIdx(b.x, b.z)]);
}

/** Whether a facility's stored access is still a road it may feed (any qualifying piece, not only the preferred one). */
export function facilityAccessValid(w: World, b: Building): boolean {
  if (b.access < 0) return false;
  const level = w.height[tileIdx(b.x, b.z)];
  const [sx, sz] = lotExtent(b);
  for (let z = b.z; z < b.z + sz; z++) {
    for (let x = b.x; x < b.x + sx; x++) {
      const edge = x === b.x || z === b.z || x === b.x + sx - 1 || z === b.z + sz - 1;
      if (!edge) continue;
      for (let side = 0; side < 4; side++) if (servingRoad(w, tileIdx(x, z), side as Dir, level) === b.access) return true;
    }
  }
  return false;
}

/** The most common terrain level of `tiles` (a tie goes to the lower level). */
function mainLevel(w: World, tiles: readonly TileIndex[]): number {
  const n = new Array<number>(T.MAX_LEVEL + 1).fill(0);
  for (const i of tiles) n[w.height[i]]++;
  let best = 0;
  for (let l = 1; l < n.length; l++) if (n[l] > n[best]) best = l;
  return best;
}

/** Whether a tile 4-adjacent to the footprint (outside it, inside the map) is water. */
function touchesWater(w: World, f: Footprint): boolean {
  const [sx, sz] = lotExtent(f);
  for (let z = f.z - 1; z <= f.z + sz; z++) {
    for (let x = f.x - 1; x <= f.x + sx; x++) {
      const inX = x >= f.x && x < f.x + sx, inZ = z >= f.z && z < f.z + sz;
      if (inX === inZ) continue; // inside the footprint, or a diagonal corner
      if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) continue;
      if (w.water[tileIdx(x, z)] !== Water.None) return true;
    }
  }
  return false;
}

/**
 * Plans `def` with its footprint corner at (x, z) facing `rot` (integers, rot 0..3: the caller
 * checks). Rules in order, the first broken one names the reason: footprint inside the map
 * (`err.place.outOfMap`), every tile owned (`unowned`), dry land (`water`), one terrain level
 * (`uneven`), no building, road piece at any q or reservation (`occupied`), water beside the
 * footprint when the def needs it (`needsWater`). `bad` holds every tile breaking a tile rule
 * (all in-map tiles for outOfMap and needsWater). Road access is not required. Money is the
 * caller's (err.noMoney). Pure.
 */
export function planFacility(w: World, def: FacilityDef, x: number, z: number, rot: Dir): PlacePlan {
  const f: Footprint = { x, z, w: def.w, d: def.d, rot };
  const [sx, sz] = lotExtent(f);
  const tiles: TileIndex[] = [];
  for (let tz = Math.max(0, z); tz < Math.min(MAP_H, z + sz); tz++) {
    for (let tx = Math.max(0, x); tx < Math.min(MAP_W, x + sx); tx++) tiles.push(tileIdx(tx, tz));
  }
  const level = mainLevel(w, tiles);
  const plan: PlacePlan = { ok: false, cost: def.cost, tiles, bad: [], access: -1, output: facilityOutput(def, level) };
  if (tiles.length !== sx * sz) return { ...plan, reason: 'err.place.outOfMap', bad: [...tiles] };
  const rules: [string, (i: TileIndex) => boolean][] = [
    ['err.place.unowned', (i) => w.owned[parcelOf(i)] !== 1],
    ['err.place.water', (i) => w.water[i] !== Water.None],
    ['err.place.uneven', (i) => w.height[i] !== level],
    ['err.place.occupied', (i) => w.buildingAt[i] !== 0 || w.reserved[i] !== 0 || hasRoadAt(w, i)],
  ];
  const brokenRule = rules.map(() => false);
  for (const i of tiles) {
    let bad = false;
    rules.forEach(([, broken], r) => { if (broken(i)) { brokenRule[r] = true; bad = true; } });
    if (bad) plan.bad.push(i);
  }
  const first = brokenRule.indexOf(true);
  if (first >= 0) plan.reason = rules[first][0];
  if (plan.reason) return plan;
  if (def.needsWater && !touchesWater(w, f)) return { ...plan, reason: 'err.place.needsWater', bad: [...tiles] };
  plan.ok = true;
  plan.access = accessOf(w, f, level);
  if (plan.access < 0) plan.warn = 'warn.place.noRoad';
  return plan;
}

/** The building a valid plan creates. */
export function facilityBuilding(id: number, def: FacilityDef, x: number, z: number, rot: Dir, plan: PlacePlan): Building {
  return { id, def: def.id, x, z, w: def.w, d: def.d, rot, level: 1, state: 'active', progress: 1, access: plan.access };
}

/** Writes a placed facility: clears zone and trees on its footprint, claims the tiles, adds the building. */
export function commitFacility(rec: DeltaRecorder, b: Building): void {
  for (const i of lotTiles(b)) {
    rec.setLayer('zone', i, Zone.None);
    rec.setLayer('feature', i, Feature.None);
    rec.setLayer('buildingAt', i, b.id);
  }
  rec.setBuilding(b);
}
