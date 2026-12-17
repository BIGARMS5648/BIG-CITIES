// Which external model draws each road piece, and the numbers of the road look (heights, spacing of
// lights and arrows, the build animation). Every turn below is DERIVED from the baked geometry by
// roadTiles.test.ts (carriageway sides, high ramp edge, tunnel mouth, the way signs face); change a
// model and the test tells you its turn.
//
// Turns: `rot` is the number of quarter turns CLOCKWISE seen from above (north = −Z up, N → E → S → W)
// that bring the model as authored onto the canonical shape of src/sim/roads/shape.ts (end: open to N;
// straight, bridge, tunnel: N–S; bend: N + E; tee: E + S + W; ramps: high edge N; tunnel portal: mouth
// N). A piece then turns by roadShape().rot more. A Y rotation in three.js is −turns · π/2.
import type { RoadShapeName } from '../sim/roads/shape';
import { Dir, type RoadTypeId } from '../sim/types';

export type Shape = RoadShapeName;

/** Every shape name roadShape can return (the keys of each ROAD_TILES row). */
export const ROAD_SHAPES: readonly Shape[] = [
  'end', 'straight', 'bend', 'tee', 'cross', 'ramp1', 'ramp2', 'bridge', 'tunnel-portal', 'tunnel',
];

export interface RoadTile {
  /** Model id, or null: the piece draws nothing (a tunnel piece inside a hill). */
  model: string | null;
  /** Clockwise quarter turns from the model as authored to the canonical shape (see the header). */
  rot: Dir;
  /** More models at the same place, each with its own derived turn (the highway's barrier overlays). */
  extras?: readonly { model: string; rot: Dir }[];
  /** Height of the carriageway above the model's origin (default ROAD_LOOK.surface). */
  surface?: number;
  /** Vertical stretch of the model (the one dirt hill model serves both ramp heights). */
  sy?: number;
}

const CK = 'city-kit-roads/', RB = 'road-block-kit/';

/** Carriageway of a road-bridge deck above its origin: the deck stands on its own one-level frame. */
const BRIDGE_SURFACE = 0.51;
/** Carriageway of the dirt path models above their origin (they carry their own grass block). */
const DIRT_SURFACE = 0.152;
/** Floor of the tunnel-opening model above its origin. */
const PORTAL_SURFACE = 0.2;
/** Rise of the dirt-path-hill path from its low to its high edge (0.152 → 0.518). */
const DIRT_HILL_RISE = 0.366;

const tile = (model: string | null, rot: Dir, more: Omit<RoadTile, 'model' | 'rot'> = {}): RoadTile => ({ model, rot, ...more });

/** The asphalt roads (street and one-way look the same; one-way adds arrows). */
function asphalt(): Record<Shape, RoadTile> {
  return {
    end: tile(`${CK}road-end-round`, Dir.W),
    straight: tile(`${CK}road-straight`, Dir.E),
    bend: tile(`${CK}road-bend`, Dir.S),
    tee: tile(`${CK}road-intersection`, Dir.N),
    cross: tile(`${CK}road-crossroad`, Dir.N),
    ramp1: tile(`${CK}road-slant`, Dir.W),
    ramp2: tile(`${CK}road-slant-high`, Dir.W),
    bridge: tile(`${CK}road-bridge`, Dir.N, { surface: BRIDGE_SURFACE }),
    'tunnel-portal': tile(`${RB}tunnel-opening`, Dir.E, { surface: PORTAL_SURFACE }),
    tunnel: tile(null, Dir.N),
  };
}

const barrier = (base: RoadTile, model: string, rot: Dir): RoadTile => ({ ...base, extras: [{ model: `${CK}${model}`, rot }] });

const street = asphalt();
const highwayBase = asphalt();

/**
 * The model of every road type and shape. Fallbacks where a kit has no matching model:
 * - dirt ramps use the dirt hill stretched to the ramp's rise; dirt bridges (elevated dirt roads)
 *   and dirt tunnel portals use the asphalt bridge deck and the tunnel opening;
 * - the highway has barrier overlays on the asphalt models except on the bridge deck (it has rails)
 *   and the tunnel portal.
 */
export const ROAD_TILES: Record<RoadTypeId, Record<Shape, RoadTile>> = {
  street,
  oneway: asphalt(),
  highway: {
    ...highwayBase,
    end: barrier(highwayBase.end, 'road-end-round-barrier', Dir.W),
    straight: barrier(highwayBase.straight, 'road-straight-barrier', Dir.N),
    bend: barrier(highwayBase.bend, 'road-bend-barrier', Dir.S),
    tee: barrier(highwayBase.tee, 'road-intersection-barrier', Dir.N),
    cross: barrier(highwayBase.cross, 'road-crossroad-barrier', Dir.N),
    ramp1: barrier(highwayBase.ramp1, 'road-slant-barrier', Dir.W),
    ramp2: barrier(highwayBase.ramp2, 'road-slant-high-barrier', Dir.W),
  },
  dirt: {
    end: tile(`${RB}dirt-path-end`, Dir.N, { surface: DIRT_SURFACE }),
    straight: tile(`${RB}dirt-path-straight`, Dir.N, { surface: DIRT_SURFACE }),
    bend: tile(`${RB}dirt-path-corner`, Dir.W, { surface: DIRT_SURFACE }),
    tee: tile(`${RB}dirt-path-junction`, Dir.S, { surface: DIRT_SURFACE }),
    cross: tile(`${RB}dirt-path-crossing`, Dir.N, { surface: DIRT_SURFACE }),
    ramp1: tile(`${RB}dirt-path-hill`, Dir.E, { surface: DIRT_SURFACE, sy: 0.25 / DIRT_HILL_RISE }),
    ramp2: tile(`${RB}dirt-path-hill`, Dir.E, { surface: DIRT_SURFACE, sy: 0.5 / DIRT_HILL_RISE }),
    bridge: tile(`${CK}road-bridge`, Dir.N, { surface: BRIDGE_SURFACE }),
    'tunnel-portal': tile(`${RB}tunnel-opening`, Dir.E, { surface: PORTAL_SURFACE }),
    tunnel: tile(null, Dir.N),
  },
};

/** The 3×3 roundabout: one model at the ring's centre tile, arms at the middle of each outer side. */
export const ROUNDABOUT_TILE = { model: `${CK}road-roundabout`, rot: Dir.N } as const;

/**
 * Road furniture. `faces` is the side the model faces as authored (derived by the test): the lamps
 * of the signal and the face of the stop sign, the arm of the street light, the tip of the arrow.
 */
export const ROAD_FURNITURE = {
  signal: { model: `${CK}traffic-light`, faces: Dir.W },
  stop: { model: `${CK}road-sign-stop`, faces: Dir.W },
  light: { model: `${CK}light-curved`, faces: Dir.N },
  arrow: { model: 'factory-kit/arrow-basic', faces: Dir.W },
  /** One segment of a bridge pier, ROAD_LOOK.pillarStep tall. */
  pillar: { model: `${CK}bridge-pillar-wide`, faces: Dir.N },
  /** One q step (Q_H) of embankment under a ramp that starts above the ground (elevated approaches). */
  fill: { model: `${CK}tile-high`, faces: Dir.N },
} as const;

/**
 * Parts of road models the roads leave out, by height above the model's origin: the triangles lying
 * wholly below `below`. road-bridge: the kit models an underpass, with a full ground-level road
 * (carriageway 0.01, kerbs 0.02) under its deck frame; drawn under an elevated deck or over water it
 * reads as a second road. The frame's pillar feet start at 0.02 and stay.
 */
export const ROAD_MODEL_CROPS: Readonly<Record<string, { below: number }>> = {
  [`${CK}road-bridge`]: { below: 0.021 },
};

/** Flat 1×1 slab the road previews put under a tile (a tile that cannot be built, a bulldoze area). */
export const GHOST_TILE_MODEL = `${CK}tile-low`;

/** Numbers of the road look (world units: 1 tile = 1). */
export const ROAD_LOOK = {
  /** Carriageway height above a City Kit road model's origin. */
  surface: 0.01,
  /** Every road model is lifted this much above its structural height (q × Q_H) against z-fighting with the ground. */
  lift: 0.003,
  /** Height of one bridge-pillar segment. */
  pillarStep: 0.5,
  /** Piers stand under every n-th deck tile of a bridge run (and under both ends). */
  pillarEvery: 2,
  /** Piers in water reach this far below the water tile's ground level. */
  pillarBelowWater: 0.3,
  /** A street light on every n-th straight ground tile of a street or one-way road, sides alternating. */
  lightEvery: 4,
  /** Street light pole: distance from the road's centre line (on the kerb). */
  lightInset: 0.45,
  /** One-way arrows on every n-th straight tile and on the tile after every junction. */
  arrowEvery: 2,
  /** Scale of the arrow chevron (0.57 long, 0.85 wide as authored): about one lane wide. */
  arrowScale: 0.32,
  /** The chevron is squashed to this fraction of its height: a painted marking, not a block. */
  arrowFlat: 0.03,
  /** Height of the arrow marking above the carriageway. */
  arrowLift: 0.002,
  /** Signals and stop signs: distance of the post from the junction tile's centre along each axis (the kerb corner). */
  postInset: 0.44,
} as const;

/** The build moment: new pieces drop in, removed pieces sink away (times in ms, heights in tiles). */
export const ROAD_BUILD_ANIM = {
  /** New pieces start this far above their place. */
  drop: 0.35,
  /** Duration of one piece's drop. */
  dropMs: 240,
  /** Ease-out-back constant of the drop (0 = no overshoot; 0.6 dips about 2 % of the drop below the rest height). */
  overshoot: 0.6,
  /** Delay between pieces along the longer axis of the changed set. */
  staggerMs: 25,
  /** Cap on the total stagger (delays are compressed beyond it). */
  maxStaggerMs: 600,
  /** Removed pieces sink this far while they vanish. */
  sink: 0.15,
  /** Duration of the removal. */
  removeMs: 150,
} as const;

/** Every model the built roads may draw (tiles, extras, roundabout, furniture), without duplicates. Previews add GHOST_TILE_MODEL. */
export function roadTileModels(): string[] {
  const ids = new Set<string>();
  for (const row of Object.values(ROAD_TILES))
    for (const t of Object.values(row)) {
      if (t.model) ids.add(t.model);
      for (const e of t.extras ?? []) ids.add(e.model);
    }
  ids.add(ROUNDABOUT_TILE.model);
  for (const f of Object.values(ROAD_FURNITURE)) ids.add(f.model);
  return [...ids];
}
