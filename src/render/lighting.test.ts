import { describe, expect, it } from 'vitest';
import { MathUtils, PerspectiveCamera, Scene, Vector3 } from 'three';
import { type CameraPose, poseEye } from './camera';
import { Lighting, SHADOW_RANGE } from './lighting';

function setup(distance: number, pitchDeg: number) {
  const scene = new Scene();
  const light = new Lighting(scene);
  light.setShadows(2048, 1);
  const view: CameraPose = { target: new Vector3(120, 1, 120), distance, yaw: MathUtils.degToRad(20), pitch: MathUtils.degToRad(pitchDeg) };
  const cam = new PerspectiveCamera(40, 16 / 9, 0.5, 2000);
  cam.position.copy(poseEye(view));
  cam.lookAt(view.target);
  cam.updateMatrixWorld();
  light.update(view, cam);
  return light;
}

describe('Lighting shadow box', () => {
  it('ends at the shadow range when zoomed far out, so far chunks do no shadow-pass work', () => {
    const cam = setup(170, 35).sun.shadow.camera;
    // The box side covers at most the range around the view (quarter-octave rounding included).
    expect(cam.right - cam.left).toBeLessThanOrEqual(2 * SHADOW_RANGE * 2 ** 0.25);
  });

  it('still covers the whole default view', () => {
    const near = setup(60, 50).sun.shadow.camera;
    expect(near.right - near.left).toBeLessThan(2 * SHADOW_RANGE);
    expect(near.right - near.left).toBeGreaterThan(60);
  });
});
