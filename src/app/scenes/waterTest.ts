// `water-test`: a hand-built map for judging water: a lake feeding a 3-tile-wide river that falls
// over two terrace steps (full-width waterfall lines) with a bend, into the sea; a beach of
// level-0 land and a level-1 headland that drops straight into the sea.
import { MathUtils, Vector3 } from 'three';
import { RENDERER_KITS, Renderer } from '../../render/renderer';
import { Dir, Feature, Ground, MAP_H, MAP_W, Water } from '../../sim/types';
import { World } from '../../sim/world';
import { registerScene } from '../scenes';
import { applyPose } from './terrain';

const S = Dir.S + 1, E = Dir.E + 1;

export function buildWaterTestWorld(): World {
  const w = World.empty();
  w.owned.fill(1);
  const set = (x: number, z: number, layer: 'water' | 'flow' | 'height' | 'ground' | 'feature', v: number) => {
    w[layer][z * MAP_W + x] = v;
  };
  for (let z = 0; z < MAP_H; z++)
    for (let x = 0; x < MAP_W; x++) {
      // Terraces: level 2 in the north, 1 in the middle, 0 by the sea; a level-1 headland in the east.
      let level = z < 114 ? 2 : z < 128 ? 1 : 0;
      if (x >= 132 && z < 134) level = Math.max(level, 1);
      set(x, z, 'height', level);
      if (z >= 134) set(x, z, 'water', Water.Sea);
      else if (z >= 131 && x < 132) set(x, z, 'ground', Ground.Sand);
    }
  // Lake (level 2), corners rounded off.
  for (let z = 98; z < 106; z++)
    for (let x = 103; x < 116; x++) {
      const corner = (z === 98 || z === 105) && (x === 103 || x === 115);
      if (!corner) set(x, z, 'water', Water.Lake);
    }
  const river = (x0: number, x1: number, z0: number, z1: number, flow: number) => {
    for (let z = z0; z < z1; z++)
      for (let x = x0; x < x1; x++) {
        set(x, z, 'water', Water.River);
        set(x, z, 'flow', flow);
      }
  };
  river(108, 111, 106, 118, S); // level 2 → falls to level 1 at z = 114
  river(108, 119, 118, 121, E); // the bend, flowing east
  river(119, 122, 118, 134, S); // falls to level 0 at z = 128, then into the sea
  // A few props for scale.
  const props: [number, number, number][] = [
    [100, 108, Feature.Tree], [101, 110, Feature.Pine], [114, 110, Feature.Tree], [116, 112, Feature.Bush],
    [104, 122, Feature.Tree], [112, 124, Feature.Flowers], [126, 116, Feature.Pine], [127, 122, Feature.Tree],
    [114, 130, Feature.Palm], [126, 131, Feature.Palm], [135, 126, Feature.Rock], [138, 122, Feature.Tree],
    [134, 118, Feature.Stone], [99, 126, Feature.Bush],
  ];
  for (const [x, z, f] of props) set(x, z, 'feature', f);
  return w;
}

registerScene('water-test', async (ctx, assets) => {
  await assets.load([...RENDERER_KITS]);
  const world = buildWaterTestWorld();
  const renderer = new Renderer(ctx.canvas, assets, world, { quality: ctx.quality });
  const close = ctx.params.get('pose') === 'close';
  const home = {
    target: new Vector3(118, 0, 121),
    distance: 44,
    yaw: MathUtils.degToRad(28),
    pitch: MathUtils.degToRad(44),
  };
  applyPose(renderer, world, close
    ? { target: new Vector3(120.5, 0, 127), distance: 14, yaw: MathUtils.degToRad(20), pitch: MathUtils.degToRad(30) }
    : home);
  return { renderer, home };
});
