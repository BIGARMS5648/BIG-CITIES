import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { CAMERA_FOV, CameraRig, MAX_DISTANCE, MIN_PITCH } from '../camera';
import { MAP_H, MAP_W, MAX_LEVEL, LEVEL_H } from '../../sim/types';
import { APRON_EXTENT } from './apron';
import { APRON_HAZE } from '../../content/palette';

// Beyond the map edge, how far out (tiles) the view ray through a screen corner meets the ground.
function farthestGroundOut(aspect: number, target: Vector3, yaw: number): number {
  const rig = new CameraRig();
  rig.target.copy(target);
  rig.distance = MAX_DISTANCE;
  rig.pitch = MIN_PITCH;
  rig.yaw = yaw;
  rig.snap();
  const cam = rig.apply(new PerspectiveCamera(CAMERA_FOV, aspect, 0.1, 5000));
  let worst = 0;
  for (const sx of [-1, 1]) {
    // Top corners (the farthest ground); lowest ground (sea bed level 0) is the worst case.
    const dir = new Vector3(sx, 1, 0.5).unproject(cam).sub(cam.position).normalize();
    expect(dir.y).toBeLessThan(0); // never looks at or above the horizon
    const p = cam.position.clone().addScaledVector(dir, -cam.position.y / dir.y);
    const out = Math.max(-p.x, p.x - MAP_W, -p.z, p.z - MAP_H, 0);
    worst = Math.max(worst, out);
  }
  return worst;
}

describe('horizon', () => {
  it("the camera limits never show the apron's outer edge, and it is fully hazed long before", () => {
    let worst = 0;
    for (const aspect of [1, 16 / 9, 21 / 9, 3])
      for (let k = 0; k < 16; k++) {
        const yaw = (k / 16) * Math.PI * 2;
        // Target at the map edge farthest along the view, as high as terrain goes.
        const t = new Vector3(MAP_W / 2 - Math.sin(yaw) * MAP_W / 2, MAX_LEVEL * LEVEL_H, MAP_H / 2 - Math.cos(yaw) * MAP_H / 2);
        worst = Math.max(worst, farthestGroundOut(aspect, t, yaw));
      }
    expect(worst).toBeLessThan(APRON_EXTENT * 0.8);
    expect(APRON_HAZE.end).toBeLessThan(worst); // the far view always ends in haze, not in an edge
  });
});
