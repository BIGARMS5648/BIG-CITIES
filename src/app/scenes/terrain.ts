// `terrain-<preset>`: a generated map, framed on the start parcel and its water.
import { MathUtils, Vector3 } from 'three';
import type { CameraPose } from '../../render/camera';
import { RENDERER_KITS, Renderer } from '../../render/renderer';
import { PRESETS, PRESET_IDS } from '../../sim/mapgen/presets';
import { MAP_W, PARCEL } from '../../sim/types';
import { World } from '../../sim/world';
import { registerScene } from '../scenes';

export { applyPose, startPose } from '../startPose';
import { applyPose, startPose } from '../startPose';

for (const preset of PRESET_IDS) {
  registerScene(`terrain-${preset}`, async (ctx, assets) => {
    await assets.load([...RENDERER_KITS]);
    const world = World.create(PRESETS[preset].seed, preset);
    const renderer = new Renderer(ctx.canvas, assets, world, { quality: ctx.quality });
    const home = startPose(world, null);
    applyPose(renderer, world, startPose(world, ctx.params.get('pose')));
    return { renderer, home };
  });
}
