// `kit-lineup`: models of every M1 kit side by side on flat grass next to a 12-tile two-lane road,
// for calibrating kit scales by eye. `?pose=close` looks from near street level; `?set=rocks` shows
// the rocky-ground prop candidates instead.
import { MathUtils, Vector3 } from 'three';
import type { AssetStore } from '../../assets/store';
import type { RenderLayer } from '../../render/renderer';
import { RENDERER_KITS, Renderer } from '../../render/renderer';
import { ModelBatch, type ModelPlacement } from '../../render/terrain/nature';
import { LEVEL_H } from '../../sim/types';
import { World } from '../../sim/world';
import { registerScene } from '../scenes';
import { applyPose } from './terrain';

/** The models of the row, in order. Edit freely: every id must exist in public/assets/manifest.json. */
export const KIT_LINEUP_MODELS: readonly string[] = [
  'city-kit-suburban/building-type-a',
  'city-kit-suburban/building-type-c',
  'city-kit-suburban/building-type-k',
  'city-kit-commercial/building-a',
  'city-kit-commercial/building-d',
  'city-kit-commercial/building-skyscraper-a',
  'city-kit-industrial/building-a',
  'city-kit-industrial/building-d',
  'building-kit/wall-window-square',
  'building-kit/roof-flat-square',
  'nature-kit/tree_default',
  'nature-kit/tree_oak',
  'nature-kit/tree_pineDefaultA',
  'nature-kit/rock_largeA',
  'nature-kit/rock_tallA',
  'road-block-kit/tree',
  'road-block-kit/rocks',
  'prototype-kit/figurine',
];

/** `?set=rocks`: the candidates for props on rocky ground (FEATURE_MODELS), at the graded colours. */
export const KIT_LINEUP_ROCKS: readonly string[] = [
  'nature-kit/rock_largeA', 'nature-kit/rock_largeC', 'nature-kit/rock_largeE', 'nature-kit/rock_smallE', 'nature-kit/rock_tallE',
  'nature-kit/stone_largeA', 'nature-kit/stone_largeB', 'nature-kit/stone_largeC', 'nature-kit/stone_largeD', 'nature-kit/stone_largeE',
  'nature-kit/stone_largeF', 'nature-kit/stone_smallF', 'nature-kit/stone_tallA', 'nature-kit/stone_tallB', 'nature-kit/stone_tallE',
  'nature-kit/stone_tallG', 'nature-kit/stone_smallA', 'nature-kit/stone_smallC',
];

/** Vehicles standing on the road, in the right-hand lane, facing the direction of travel (east). */
export const KIT_LINEUP_VEHICLES: readonly string[] = ['car-kit/sedan', 'car-kit/truck', 'car-kit/ambulance'];

export const KIT_LINEUP_ROAD = 'city-kit-roads/road-straight';
const ROAD_LENGTH = 12;
/** Ground level of the lineup (terrain level 1). */
const LEVEL = 1;
const X0 = 100, ROAD_Z = 120;

const kitOf = (id: string) => id.slice(0, id.indexOf('/'));

export function lineupPlacements(assets: AssetStore, models: readonly string[] = KIT_LINEUP_MODELS): ModelPlacement[] {
  const y = LEVEL * LEVEL_H;
  const out: ModelPlacement[] = [];
  // The road runs east-west along row ROAD_Z.
  // Models stand on the ground by their lowest point: some kits (nature-kit) have the origin above
  // the bottom (min y < 0), which would otherwise sink them.
  const base = (id: string) => y - assets.info(id).min[1];
  for (let i = 0; i < ROAD_LENGTH; i++) out.push({ id: KIT_LINEUP_ROAD, x: X0 + i + 0.5, y: base(KIT_LINEUP_ROAD), z: ROAD_Z + 0.5, rotY: Math.PI / 2 });
  // Eastbound traffic keeps right: the southern half of the road, on top of the road surface.
  const road = assets.info(KIT_LINEUP_ROAD).size[1];
  KIT_LINEUP_VEHICLES.forEach((id, i) => out.push({ id, x: X0 + 2.5 + i * 3, y: base(id) + road, z: ROAD_Z + 0.5 + 0.15, rotY: Math.PI / 2 }));
  // The row south of the road: each model's footprint plus a one-tile gap, fronts facing the road.
  let x = X0;
  for (const id of models) {
    const info = assets.info(id);
    const w = info.size[0];
    out.push({ id, x: x - info.min[0], y: base(id), z: ROAD_Z + 1.6 - info.min[2], rotY: 0 });
    x += Math.max(w, 0.3) + 1;
  }
  return out;
}

registerScene('kit-lineup', async (ctx, assets) => {
  const kits = new Set<string>([...RENDERER_KITS, kitOf(KIT_LINEUP_ROAD)]);
  const models = ctx.params.get('set') === 'rocks' ? KIT_LINEUP_ROCKS : KIT_LINEUP_MODELS;
  for (const id of [...models, ...KIT_LINEUP_VEHICLES]) kits.add(kitOf(id));
  await assets.load([...kits]);
  const world = World.empty();
  world.height.fill(LEVEL);
  world.owned.fill(1);
  const renderer = new Renderer(ctx.canvas, assets, world, { quality: ctx.quality });
  const placements = lineupPlacements(assets, models);
  const batch = new ModelBatch(assets, placements.map((p) => p.id), renderer.worldMaterial, placements.length);
  for (const p of placements) batch.add(p);
  const layer: RenderLayer = { object: batch.mesh, dispose: () => batch.dispose() };
  renderer.addLayer(layer);

  const rowEnd = Math.max(...placements.map((p) => p.x));
  const mid = (X0 + rowEnd) / 2;
  // Three-quarter view from the south-east, far enough to fit the whole row (35° FOV, 16:9).
  const home = { target: new Vector3(mid, 0, ROAD_Z + 1.5), distance: Math.max(20, (rowEnd - X0) * 1.05), yaw: MathUtils.degToRad(12), pitch: MathUtils.degToRad(32) };
  applyPose(renderer, world, ctx.params.get('pose') === 'close'
    ? { target: new Vector3(X0 + 5, 0, ROAD_Z + 0.8), distance: 5, yaw: MathUtils.degToRad(-35), pitch: MathUtils.degToRad(28) }
    : home);
  return { renderer, home };
});
