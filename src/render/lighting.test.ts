import { describe, expect, it } from 'vitest';
import { MathUtils, PerspectiveCamera, Scene, Vector3 } from 'three';
import { CAMERA_FOV, type CameraPose, MAX_DISTANCE, MIN_DISTANCE, poseEye } from './camera';
import { Lighting, SHADOW_RANGE } from './lighting';

// The start pose of the game and the terrain scenes (src/app/startPose.ts): distance 78, pitch 46°.
const DEFAULT = { distance: 78, pitch: 46, yaw: 25 };

function setup(distance: number, pitchDeg: number, yawDeg = DEFAULT.yaw) {
  const light = new Lighting(new Scene());
  light.setShadows(2048, 1);
  const view: CameraPose = { target: new Vector3(120, 1, 120), distance, yaw: MathUtils.degToRad(yawDeg), pitch: MathUtils.degToRad(pitchDeg) };
  const cam = new PerspectiveCamera(CAMERA_FOV, 16 / 9, 0.5, 4000);
  cam.position.copy(poseEye(view));
  cam.lookAt(view.target);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  light.update(view, cam);
  // As the renderer does before the shadow pass: place the shadow camera at the light.
  light.sun.target.updateMatrixWorld();
  light.sun.shadow.updateMatrices(light.sun);
  return { light, cam, view };
}

/** Ground points (target level) seen through a grid of screen positions, with their eye distance. */
function visibleGround(cam: PerspectiveCamera, y: number) {
  const out: { p: Vector3; d: number }[] = [];
  for (let sx = -1; sx <= 1; sx += 0.25)
    for (let sy = -1; sy <= 1; sy += 0.25) {
      const dir = new Vector3(sx, sy, 0.5).unproject(cam).sub(cam.position).normalize();
      if (dir.y >= -1e-6) continue;
      const p = cam.position.clone().addScaledVector(dir, (y - cam.position.y) / dir.y);
      out.push({ p, d: p.distanceTo(cam.position) });
    }
  return out;
}

/** Whether a world point is inside the sun's shadow box. */
function inShadowBox(light: Lighting, p: Vector3): boolean {
  const c = light.sun.shadow.camera;
  const q = p.clone().applyMatrix4(c.matrixWorldInverse);
  return q.x >= c.left - 1e-3 && q.x <= c.right + 1e-3 && q.y >= c.bottom - 1e-3 && q.y <= c.top + 1e-3 && -q.z >= c.near && -q.z <= c.far;
}

describe('Lighting shadow range', () => {
  it('the default pose keeps full shadows over all of the visible ground (no fade)', () => {
    const { light, cam, view } = setup(DEFAULT.distance, DEFAULT.pitch);
    for (const g of visibleGround(cam, view.target.y)) {
      expect(inShadowBox(light, g.p)).toBe(true);
      expect(g.d).toBeLessThan(light.shadowFade.x);
    }
  });

  it('at every zoom, shadows reach every visible ground point they are drawn on, then fade out smoothly', () => {
    for (let d = MIN_DISTANCE; d <= MAX_DISTANCE; d *= 1.15)
      for (const pitch of [25, DEFAULT.pitch, 80]) {
        const { light, cam, view } = setup(d, pitch);
        const [start, end] = [light.shadowFade.x, light.shadowFade.y];
        for (const g of visibleGround(cam, view.target.y)) {
          // Everything drawn with any shadow is inside the box (no hard cut at its edge).
          if (g.d < end) expect(inShadowBox(light, g.p), `d ${d.toFixed(0)} pitch ${pitch}`).toBe(true);
        }
        // A fade, when there is one, is a wide band ending within the range.
        if (start < 1e5) {
          expect(end).toBeLessThanOrEqual(SHADOW_RANGE + 1e-6);
          expect(end - start).toBeGreaterThanOrEqual(0.2 * end);
        }
      }
  });

  it('ends at the shadow range when zoomed far out, so far chunks do no shadow-pass work', () => {
    const cam = setup(170, 55, 20).light.sun.shadow.camera;
    // The box side covers at most the range around the view (eighth-octave rounding included).
    expect(cam.right - cam.left).toBeLessThanOrEqual(2 * SHADOW_RANGE * 2 ** 0.125);
  });
});
