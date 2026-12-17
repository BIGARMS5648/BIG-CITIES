// Palette grade: data-driven re-colouring of external (Kenney) models. Applied once, where model
// vertex colours are prepared for rendering (src/render/gradedAssets.ts), so terrain, cliffs, props,
// water and every later layer see the same graded colours. Tinting external art is allowed; the
// bands below move nature-kit's mint/teal greens toward a natural green, its orange cliffs toward
// earth brown and the water toward a deeper blue. Kits without an entry are left untouched.
//
// A band works in HSV on sRGB values (hue in degrees): weight 1 inside [hue[0], hue[1]] (the range may
// wrap past 360), falling linearly to 0 over `fade` degrees outside it, times min(1, s / 0.12) so greys
// stay grey. Then hue += shift·w, saturation ×= 1 + (sat − 1)·w, value ×= 1 + (val − 1)·w.

export interface GradeBand {
  hue: [number, number];
  fade: number;
  shift: number;
  sat: number;
  val: number;
}

const WATER_BAND: GradeBand = { hue: [194, 232], fade: 10, shift: 4, sat: 2.0, val: 0.78 };
/** road-block-kit's olive grass (the verges of the dirt paths, hue ≈ 79) → the terrain's grass green. */
const VERGE_BAND: GradeBand = { hue: [72, 86], fade: 8, shift: 29, sat: 1.12, val: 0.92 };

export const PALETTE_GRADE: Partial<Record<string, readonly GradeBand[]>> = {
  'nature-kit': [
    // Teal/mint greens → natural grass and foliage green.
    { hue: [120, 186], fade: 8, shift: -58, sat: 0.85, val: 0.72 },
    // Orange cliffs and earth → earthy brown.
    { hue: [8, 32], fade: 8, shift: 6, sat: 0.62, val: 0.8 },
    WATER_BAND,
  ],
  // Its water tile (and the water strips of the coast pieces), and its grass (the dirt-path verges).
  'road-block-kit': [WATER_BAND, VERGE_BAND],
};

/**
 * The inside of a tunnel (linear RGB). `floor`: the carriageway inside a tunnel portal, the City Kit
 * road's asphalt (city-kit-roads/road-straight), so the road runs on into the tunnel. `back`: the back
 * wall the terrain puts behind a portal's opening (src/render/terrain/portals.ts), a dark neutral.
 */
export const TUNNEL_LOOK = {
  floor: [0.132876, 0.147021, 0.215854],
  back: [0.012, 0.0125, 0.0135],
} as const;

/**
 * Colours of single models replaced outright, after their kit's grade (linear RGB; `from` is the colour
 * as the kit ships it, matched within 1/512): for a part of one model the kit's bands get wrong.
 * road-block-kit/tunnel-opening: its opening's floor is a dark navy that the kit's water band turns
 * into a saturated blue (review of task 12B); it becomes the road surface.
 */
export const MODEL_RECOLOR: Partial<Record<string, readonly { from: readonly [number, number, number]; to: readonly [number, number, number] }[]>> = {
  'road-block-kit/tunnel-opening': [{ from: [0.038209, 0.05127, 0.149966], to: TUNNEL_LOOK.floor }],
};

/** How close a shipped colour must be to a MODEL_RECOLOR `from` (per channel). */
const RECOLOR_TOLERANCE = 1 / 512;

/** The colour a model's vertex shows: MODEL_RECOLOR's replacement when one matches, else the kit's grade. */
export function modelColor(id: string, kit: string, r: number, g: number, b: number): [number, number, number] {
  for (const { from, to } of MODEL_RECOLOR[id] ?? [])
    if (Math.abs(r - from[0]) <= RECOLOR_TOLERANCE && Math.abs(g - from[1]) <= RECOLOR_TOLERANCE && Math.abs(b - from[2]) <= RECOLOR_TOLERANCE) return [to[0], to[1], to[2]];
  return gradeColor(kit, r, g, b);
}

/**
 * Water look (data for the water shader, on top of the graded water-tile colour): `shallow` tints the
 * water within about a tile of the bank, `deep` the open water away from it.
 */
export const WATER_LOOK = {
  shallow: [0.82, 0.98, 1.0] as const,
  deep: [0.42, 0.6, 0.92] as const,
  /** Water column (world units) that counts as fully deep for the shallow → deep tint. */
  depthRange: 0.8,
  /** Foam band on the waterline: full foam at water column 0, none from this column up. */
  foamColumn: 0.08,
  /** Foam: white mix and minimum opacity at full foam; `ripple` = how far the ripple height moves
   * the foam edge (share of the ripple height added to the water column). */
  foam: { mix: 0.45, alpha: 0.55, ripple: 0.35 },
};

/**
 * Parcel-ownership look: `line` = white mix of the owned-parcel border on land; `waterShare` = its
 * mix on water surfaces as a share of that (the bed under water draws none). The water colour is
 * darker than grass, so the same mix shows more contrast there: 0.15 gives about 35 % of the land
 * line's contrast on screen (pixel profiles, highlands and islands default poses).
 */
export const OWNERSHIP_LOOK = { line: 0.55, waterShare: 0.15 } as const;

/**
 * Haze over the apron: beyond the map edge the ground and water fade into the fog (= sky horizon)
 * colour between `start` and `end` tiles out, so the horizon meets the sky without a line and the
 * far apron never shows an edge. The camera's limits keep its outer edge out of view anyway.
 */
export const APRON_HAZE = { start: 10, end: 140 } as const;

/**
 * Distance thinning of the nature props, per `chunk`-tile chunk by its distance to the eye. Each prop
 * has a fixed rank in 0..1; a chunk keeps the props whose rank is below its kept share (so the sets
 * are nested: the quarter is part of the half), and the survivors grow so the canopy keeps its cover.
 * Kept share and growth change smoothly with distance and a prop just above the share shrinks to
 * nothing over a band of ranks (`fade`), so zooming never pops a tree in or out.
 */
export const NATURE_LOD = {
  chunk: 16,
  /** Eye distances (world units): all props up to `full`, half at `half`, a quarter from `quarter` on. */
  full: 95,
  half: 140,
  quarter: 190,
  /** Survivor scale at half and at a quarter. */
  grow: [1.2, 1.45] as const,
  /** Rank band (share of the kept share) over which a prop above the share shrinks away. */
  fade: 0.3,
} as const;

/** Band weight at hue h (degrees) and saturation s (0..1). */
export function gradeWeight(b: GradeBand, h: number, s: number): number {
  const [lo, hi] = b.hue;
  const span = (((hi - lo) % 360) + 360) % 360;
  const off = (((h - lo) % 360) + 360) % 360;
  let w: number;
  if (off <= span) w = 1;
  else {
    const dist = Math.min(off - span, 360 - off);
    w = Math.max(0, 1 - dist / b.fade);
  }
  return w * Math.min(1, s / 0.12);
}

const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

function gradeSrgb(bands: readonly GradeBand[], r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const v = max;
  const s = max > 0 ? d / max : 0;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  let h2 = h, s2 = s, v2 = v;
  for (const band of bands) {
    const w = gradeWeight(band, h, s);
    if (w === 0) continue;
    h2 += band.shift * w;
    s2 *= 1 + (band.sat - 1) * w;
    v2 *= 1 + (band.val - 1) * w;
  }
  if (h2 === h && s2 === s && v2 === v) return [r, g, b];
  h2 = ((h2 % 360) + 360) % 360;
  s2 = Math.min(1, Math.max(0, s2));
  v2 = Math.min(1, Math.max(0, v2));
  const f = (n: number) => {
    const k = (n + h2 / 60) % 6;
    return v2 - v2 * s2 * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

/** Grades one linear-RGB colour of a model from `kit`; returns linear RGB. Identity for kits without bands. */
export function gradeColor(kit: string, r: number, g: number, b: number): [number, number, number] {
  const bands = PALETTE_GRADE[kit];
  if (!bands || bands.length === 0) return [r, g, b];
  const out = gradeSrgb(bands, toSrgb(r), toSrgb(g), toSrgb(b));
  if (out[0] === toSrgb(r) && out[1] === toSrgb(g) && out[2] === toSrgb(b)) return [r, g, b];
  return [toLinear(out[0]), toLinear(out[1]), toLinear(out[2])];
}

/** Grades a linear-RGB colour array in place (`itemSize` 3 or 4; alpha is kept). */
export function gradeLinearArray(kit: string, a: { length: number; [i: number]: number }, itemSize: number): void {
  if (!PALETTE_GRADE[kit]?.length) return;
  for (let i = 0; i + 2 < a.length; i += itemSize) {
    const [r, g, b] = gradeColor(kit, a[i], a[i + 1], a[i + 2]);
    a[i] = r;
    a[i + 1] = g;
    a[i + 2] = b;
  }
}

/**
 * Ground look (data for the terrain colour field, applied to the graded kit ground colours):
 * - `tint`, `saturation`: per ground type, an RGB multiplier and a saturation factor on the kit
 *   colour (grass is lifted and softened so tree crowns read darker and greener than the ground).
 * - `patch`: broad soft variation from value noise (periods in tiles): ±`value` brightness, ±`hue`
 *   degrees, and "dry" patches pulled toward `dry` (an RGB multiplier) by up to `dryAmount`.
 * - `forest`: the floor under and around trees: `value` multiplier and `cool` RGB multiplier at full
 *   cover, cover = share of tree tiles within `radius` tiles (weighted toward the centre), so a
 *   forest reads as a darker carpet with a soft edge.
 * - `shore`: land (not sand) next to fresh water: `value` multiplier for a narrow wet band.
 * - `perLevel`: brightness/warmth added per terrain level, so terraces read from above.
 * - `tileJitter`: ±share of per-tile brightness noise (ground and cliff rock).
 * - `bed`: water beds: the sand colour × `sand` near the bank, lerped toward the deep colour
 *   (water colour × `deep`) by `start` + depth (0..1).
 * - `rockProps`: props on rocky ground survive by `block`×`block` tile blocks (share `keep`, so about
 *   half of them, in groups of a few with gaps) and lean up to `pull` tiles toward the block centre.
 */
export const GROUND_LOOK = {
  tint: { grass: [1.43, 1.64, 1.78], sand: [1.0, 0.98, 0.94], rock: [1.0, 1.0, 1.0] } as Record<'grass' | 'sand' | 'rock', readonly [number, number, number]>,
  /** Saturation of the ground colours (1 = as graded; mixes toward their luminance). */
  saturation: { grass: 0.85, sand: 1.0, rock: 1.0 } as Record<'grass' | 'sand' | 'rock', number>,
  /** Share of the stone colour in rocky ground (the rest is grass). */
  rockStone: 0.6,
  patch: { periods: [19, 47] as const, value: 0.11, hue: 6, dry: [1.1, 1.02, 0.72] as const, dryAmount: 0.5 },
  forest: { value: 0.76, cool: [0.95, 1.0, 1.06] as const, radius: 2 },
  shore: { value: 0.88 },
  perLevel: { value: 0.025, warm: 0.01 },
  tileJitter: 0.04,
  /** The brightness amounts (patch value, forest value, shore) are display-referred: their product is raised to this power (the tone curve compresses linear changes about this much). */
  gain: 2.5,
  bed: { sand: 0.55, deep: [0.08, 0.2, 0.32] as const, start: 0.35 },
  rockProps: { block: 4, keep: 0.5, pull: 0.4 },
};

/**
 * Road previews (GhostLayer, src/render/world/ghosts.ts), per style: its sRGB `tint`, how much of the
 * tint glows on its own (`glow`), its `opacity`, whether the models keep their `own` colours (vertex
 * colours times the tint: lane lines, kerbs, barriers, dirt and bridge rails stay readable) and
 * whether it is drawn `onTop` of the other previews.
 * - ok: a road that can be built: its own colours under a pale cyan-white tint, nearly opaque so its
 *   type reads as it will once built (street and highway differ on screen about as much as the built
 *   roads do: fix round 1 of task 12B), its glow a small fraction of the bloom threshold (a white glow
 *   bloomed into a blob).
 * - bad: the road of a plan that will not be built (refused, or too dear): its own colours, muted,
 *   faint and neutral (the red marks below say it is refused; a pink tint showed on bridge fill).
 * - fail: the tiles that make a plan fail, and single refused tiles: an opaque red slab over all
 *   previews (red, because it no longer blends with the ground; see the look rounds of task 12B).
 * - deny: a plan refused as a whole though none of its tiles fails (the city cannot pay for it): the
 *   same red on every tile, see-through enough for the planned road to show (fix round 2 of task 12B:
 *   a muted plan alone read as no refusal at all).
 * - remove: what a bulldoze removes, a flat amber.
 * - under: the footprint on the ground or the water under the raised pieces of a plan (its height
 *   reads as the gap): a dark, see-through shadow.
 */
export const GHOST_LOOK = {
  ok: { tint: 0xe0ebff, glow: 0.05, opacity: 0.9, own: true, onTop: false },
  bad: { tint: 0xd6d6d6, glow: 0.02, opacity: 0.42, own: true, onTop: false },
  fail: { tint: 0xe8001c, glow: 0.35, opacity: 1, own: false, onTop: true },
  deny: { tint: 0xe8001c, glow: 0.35, opacity: 0.75, own: false, onTop: true },
  remove: { tint: 0xffc030, glow: 0.3, opacity: 0.6, own: false, onTop: false },
  under: { tint: 0x0d141c, glow: 0, opacity: 0.38, own: false, onTop: false },
} as const;

/** Lane centre lines of the `roads-demo` scene's `?lanes=1` view (sRGB). */
export const LANE_DEBUG_COLOR = 0x19e3ff;

/**
 * The selected vehicle's route line (data visualisation drawn over the road, src/render/world/routeLine.ts):
 * sRGB colour, ribbon width in tiles, height above the carriageway, opacity, and how far ahead of the
 * vehicle's progress mark the line fades in (tiles).
 */
export const ROUTE_LINE = { color: 0x19b8ff, width: 0.075, lift: 0.012, opacity: 0.92, fadeIn: 0.6 } as const;
