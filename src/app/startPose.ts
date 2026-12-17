// The camera pose over the start parcel (and the named poses of the terrain scenes), shared by the game and the scenes.
import { MathUtils, Vector3 } from 'three';
import type { CameraPose } from '../render/camera';
import type { Renderer } from '../render/renderer';
import { PARCEL, MAP_W } from '../sim/types';
import type { World } from '../sim/world';

const START_LO = 2 * PARCEL, START_HI = 3 * PARCEL;

/** A fixed pose per preset: over the start parcel, pulled toward the water near it. Poses: default, `close`, `far`, `horizon`. */
export function startPose(world: World, pose: string | null): CameraPose {
  let sx = 0, sz = 0, n = 0;
  const pad = 10;
  for (let z = START_LO - pad; z < START_HI + pad; z++)
    for (let x = START_LO - pad; x < START_HI + pad; x++)
      if (world.water[z * MAP_W + x]) {
        sx += x + 0.5;
        sz += z + 0.5;
        n++;
      }
  const c = (START_LO + START_HI) / 2;
  const target = new Vector3(c, 0, c);
  if (n) target.lerp(new Vector3(sx / n, 0, sz / n), 0.45);
  if (pose === 'close') return { target, distance: 22, yaw: MathUtils.degToRad(30), pitch: MathUtils.degToRad(32) };
  // Low and level across the start parcel toward the far map edge: judges sky, fog and the apron.
  if (pose === 'horizon') {
    // From the start parcel toward the nearest map edge (the far side of the view), so the edge,
    // the apron and the fog are in frame.
    const yaw = MathUtils.degToRad(25);
    const t = new Vector3(c - Math.sin(yaw) * 60, 0, c - Math.cos(yaw) * 60);
    return { target: t, distance: 70, yaw, pitch: MathUtils.degToRad(25) };
  }
  if (pose === 'far') return { target, distance: 170, yaw: MathUtils.degToRad(20), pitch: MathUtils.degToRad(55) };
  return { target, distance: 78, yaw: MathUtils.degToRad(25), pitch: MathUtils.degToRad(46) };
}

export function applyPose(renderer: Renderer, world: World, p: CameraPose): void {
  const rig = renderer.camera;
  rig.target.copy(p.target);
  rig.distance = p.distance;
  rig.yaw = p.yaw;
  rig.pitch = p.pitch;
  rig.clampTo(world);
  rig.snap();
}
