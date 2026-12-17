// Zone building definitions: one def per (group, level). A group is a zone with one lot size;
// a level-up replaces a building's def by the next level of the same group (same lot).
// Looks (models, scale, tint) are NOT here: the renderer keeps its own table keyed by def id.
import { Zone } from '../sim/types';

export interface BuildingDef {
  /** `<zone>.<w>x<d>.<level>`, e.g. `res.low.2x1.1`. Stable: saves and the renderer refer to it. */
  id: string;
  zone: Zone;
  level: 1 | 2 | 3;
  /** Lot frontage (tiles along the road). */
  w: number;
  /** Lot depth (tiles away from the road). */
  d: number;
  /** Household slots (residential). */
  households: number;
  /** Job slots (commerce, office, industry). */
  jobs: number;
}

/** Id prefix of each zone (`Zone.None` has no buildings). */
export const ZONE_ID: Readonly<Record<Exclude<Zone, Zone.None>, string>> = {
  [Zone.ResLow]: 'res.low',
  [Zone.ResHigh]: 'res.high',
  [Zone.ComLow]: 'com.low',
  [Zone.ComHigh]: 'com.high',
  [Zone.Office]: 'office',
  [Zone.Industry]: 'ind',
};

/** Capacities of one group by level 1 / 2 / 3 (design sheet §B). */
interface Group { zone: Exclude<Zone, Zone.None>; w: number; d: number; households?: [number, number, number]; jobs?: [number, number, number] }

/**
 * Every group. Per zone, the largest lot comes first (growth prefers it); between lots of equal
 * area the deeper one comes first (it leaves no back row behind).
 */
const GROUPS: readonly Group[] = [
  { zone: Zone.ResLow, w: 2, d: 2, households: [3, 5, 8] },
  { zone: Zone.ResLow, w: 1, d: 2, households: [2, 3, 5] },
  { zone: Zone.ResLow, w: 2, d: 1, households: [2, 3, 5] },
  { zone: Zone.ResLow, w: 1, d: 1, households: [1, 2, 3] },
  { zone: Zone.ResHigh, w: 2, d: 2, households: [18, 30, 46] },
  { zone: Zone.ResHigh, w: 1, d: 2, households: [8, 13, 20] },
  { zone: Zone.ResHigh, w: 1, d: 1, households: [4, 6, 9] },
  { zone: Zone.ComLow, w: 2, d: 2, jobs: [14, 22, 34] },
  { zone: Zone.ComLow, w: 1, d: 2, jobs: [8, 12, 18] },
  { zone: Zone.ComLow, w: 2, d: 1, jobs: [8, 12, 18] },
  { zone: Zone.ComLow, w: 1, d: 1, jobs: [4, 6, 9] },
  { zone: Zone.ComHigh, w: 2, d: 2, jobs: [28, 46, 72] },
  { zone: Zone.ComHigh, w: 1, d: 2, jobs: [12, 20, 32] },
  { zone: Zone.Office, w: 2, d: 2, jobs: [36, 60, 96] },
  { zone: Zone.Office, w: 1, d: 2, jobs: [16, 26, 42] },
  { zone: Zone.Industry, w: 3, d: 2, jobs: [22, 32, 44] },
  { zone: Zone.Industry, w: 2, d: 2, jobs: [14, 20, 28] },
];

export const buildingDefId = (zone: Exclude<Zone, Zone.None>, w: number, d: number, level: number): string =>
  `${ZONE_ID[zone]}.${w}x${d}.${level}`;

export const BUILDINGS: readonly BuildingDef[] = GROUPS.flatMap((g) =>
  ([1, 2, 3] as const).map((level) => ({
    id: buildingDefId(g.zone, g.w, g.d, level),
    zone: g.zone,
    level,
    w: g.w,
    d: g.d,
    households: g.households?.[level - 1] ?? 0,
    jobs: g.jobs?.[level - 1] ?? 0,
  })),
);

export const BUILDING_BY_ID: ReadonlyMap<string, BuildingDef> = new Map(BUILDINGS.map((b) => [b.id, b]));

/** Lot sizes `[w, d]` each zone can grow, largest first. Empty for `Zone.None`. */
export const LOT_SIZES: readonly (readonly [number, number])[][] = [Zone.None, Zone.ResLow, Zone.ResHigh, Zone.ComLow, Zone.ComHigh, Zone.Industry, Zone.Office]
  .map((z) => GROUPS.filter((g) => g.zone === z).map((g) => [g.w, g.d] as const));

/** Largest frontage or depth of any lot: how far a tile change can affect a lot. */
export const MAX_LOT_SPAN = Math.max(...GROUPS.map((g) => Math.max(g.w, g.d)));
