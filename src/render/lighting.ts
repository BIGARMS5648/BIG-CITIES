// Sun (shadow-casting directional light fitted to the view), sky light, gradient sky and fog.
// All code-generated here is an allowed rendering effect (spec §6): light, shadow, sky gradient, fog.
import {
  BackSide, Color, DirectionalLight, Fog, HemisphereLight, Matrix4, Mesh, type PerspectiveCamera, type Scene,
  ShaderMaterial, SphereGeometry, Vector2, Vector3,
} from 'three';
import type { CameraPose } from './camera';

/** Direction toward the sun: from the south-west, about 48° above the horizon. */
const SUN_DIR = new Vector3(-0.62, 1.0, 0.55).normalize();
/** Height above the ground that the shadow box must still contain (tall buildings, trees on hills). */
const SHADOW_CASTER_HEIGHT = 8;

/** Sky gradient colours (linear). The horizon colour is also the fog colour. */
export const SKY = {
  zenith: new Color(0.22, 0.45, 0.85),
  horizon: new Color(0.72, 0.84, 0.95),
  ground: new Color(0.62, 0.74, 0.84),
};

const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uZenith, uHorizon, uGround;
varying vec3 vDir;
void main() {
  float h = vDir.y;
  vec3 c = h > 0.0 ? mix(uHorizon, uZenith, pow(smoothstep(0.0, 1.0, h), 0.7)) : mix(uHorizon, uGround, smoothstep(0.0, -0.4, h));
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Fog start (world units from the eye) at a camera distance. */
export function fogStart(distance: number): number {
  return distance * 1.6 + 20;
}
/** Shadow range: how far from the eye things still cast shadows (and get shadow-pass work). */
export const SHADOW_RANGE = 150;
/** Share of the shadow range over which shadows fade out where the range cuts the view. */
export const SHADOW_FADE = 0.25;
const ORIGIN = new Vector3(0, 0, 0), UP = new Vector3(0, 1, 0);
const SCREEN_X = [-1, -0.5, 0, 0.5, 1] as const, SCREEN_Y = [-1, 1] as const;

export class Lighting {
  readonly sun = new DirectionalLight(new Color(1.0, 0.94, 0.84), 3.4);
  readonly hemi = new HemisphereLight(new Color(0.78, 0.88, 1.0), new Color(0.55, 0.5, 0.4), 0.9);
  readonly sky: Mesh;
  readonly fog = new Fog(SKY.horizon.clone(), 100, 400);
  private readonly lightView = new Matrix4();
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();
  private readonly lightViewInv = new Matrix4();
  /** Eye distances (start, end) over which shadows fade out (shared uniform uShadowFade). */
  readonly shadowFade = new Vector2(1e6, 1e6 + 1);
  private readonly corners = Array.from({ length: SCREEN_X.length * SCREEN_Y.length }, () => new Vector3());

  constructor(private readonly scene: Scene) {
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    scene.add(this.sun, this.sun.target, this.hemi);
    const mat = new ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      uniforms: { uZenith: { value: SKY.zenith }, uHorizon: { value: SKY.horizon }, uGround: { value: SKY.ground } },
      side: BackSide,
      depthWrite: false,
      fog: false,
    });
    this.sky = new Mesh(new SphereGeometry(1, 32, 16), mat);
    this.sky.name = 'sky';
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    scene.add(this.sky);
    scene.fog = this.fog;
  }

  /** Shadow map size (0 = off) and PCF radius. */
  setShadows(size: number, radius: number): void {
    this.sun.castShadow = size > 0;
    if (size > 0 && this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.sun.shadow.radius = radius;
  }

  /** Follows the view: sky around the camera, fog by zoom, shadow box fitted to what is on screen. */
  update(view: CameraPose, camera: PerspectiveCamera): void {
    this.sky.position.copy(camera.position);
    this.sky.scale.setScalar(camera.far * 0.9);
    this.fog.near = fogStart(view.distance);
    this.fog.far = view.distance * 6 + 160;
    if (this.sun.castShadow) this.fitShadow(view, camera);
  }

  private fitShadow(view: CameraPose, camera: PerspectiveCamera): void {
    // What is on screen: where the four corner rays of the view meet the ground (capped at a few
    // camera distances), from the ground up to the tallest things that cast shadows, plus the eye.
    // Capped at the shadow range: nothing beyond it casts (the shadow camera culls those terrain
    // chunks and props, so the shadow pass does no work for them).
    // Where the cap cuts the visible ground, shadows fade out over the last SHADOW_FADE share of the
    // range (by eye distance, in the materials: ownership.ts SHADOW_FADE_FRAGMENT), so they end
    // smoothly instead of at the box edge; with the whole view inside the range nothing fades.
    const reach = Math.min(SHADOW_RANGE, view.distance * 3 + 20);
    let farthest = 0;
    const ground = view.target.y - 1;
    const tanY = Math.tan((camera.fov * Math.PI) / 360);
    const tanX = tanY * camera.aspect;
    const target = view.target;
    this.lightView.lookAt(SUN_DIR, ORIGIN, UP).invert();
    const lv = this.lightView;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const add = (p: Vector3) => {
      const c = this.tmp.copy(p).applyMatrix4(lv);
      minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x);
      minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
      minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z);
    };
    const eye = camera.position;
    let k = 0;
    // Five rays along the top and bottom edges: the box then also holds the far edge of the range
    // between the corners (a chord from corner to corner would cut it).
    for (const sx of SCREEN_X)
      for (const sy of SCREEN_Y) {
        const dir = this.corners[k++].set(sx * tanX, sy * tanY, -1).transformDirection(camera.matrixWorld);
        const hit = dir.y < -1e-6 ? (ground - eye.y) / dir.y : Infinity;
        farthest = Math.max(farthest, hit);
        const t = Math.min(reach, hit);
        const p = this.tmp2.copy(eye).addScaledVector(dir, t);
        p.y = ground;
        add(p);
        p.y = ground + SHADOW_CASTER_HEIGHT;
        add(p);
        // Where the ray passes the casters' height: ground higher than `ground` near the eye.
        if (dir.y < -1e-6 && eye.y > ground + SHADOW_CASTER_HEIGHT)
          add(this.tmp2.copy(eye).addScaledVector(dir, Math.min(reach, (ground + SHADOW_CASTER_HEIGHT - eye.y) / dir.y)));
        else add(eye);
      }
    add(target);
    // The fade ends a little inside the range: the box is a hull of sampled view rays, a few
    // percent short of the range circle between them.
    if (farthest > reach) this.shadowFade.set(reach * (0.9 - SHADOW_FADE), reach * 0.9);
    else this.shadowFade.set(1e6, 1e6 + 1);
    // Square box in eighth-octave size steps, snapped to shadow-map texels, so the shadows do not
    // shimmer while panning.
    const size = 2 ** (Math.ceil(Math.log2(Math.max(4, maxX - minX, maxY - minY)) * 8) / 8);
    const texel = size / this.sun.shadow.mapSize.x;
    const cx = Math.round((minX + maxX) / 2 / texel) * texel;
    const cy = Math.round((minY + maxY) / 2 / texel) * texel;
    const cam = this.sun.shadow.camera;
    cam.left = -size / 2;
    cam.right = size / 2;
    cam.bottom = -size / 2;
    cam.top = size / 2;
    // Light-space centre back to world; the light sits well above everything it may shade.
    const centre = this.tmp.set(cx, cy, 0).applyMatrix4(this.lightViewInv.copy(lv).invert());
    const back = 200;
    // Move the centre along the light direction to the target's depth.
    const along = this.tmp2.copy(centre).sub(target).dot(SUN_DIR);
    centre.addScaledVector(SUN_DIR, -along);
    this.sun.position.copy(centre).addScaledVector(SUN_DIR, back);
    this.sun.target.position.copy(centre);
    cam.near = 1;
    cam.far = back + Math.max(60, maxZ - minZ + 40);
    cam.updateProjectionMatrix();
    this.sun.updateMatrixWorld();
    this.sun.target.updateMatrixWorld();
  }

  dispose(): void {
    this.sky.geometry.dispose();
    (this.sky.material as ShaderMaterial).dispose();
    this.sun.shadow.map?.dispose();
    this.scene.remove(this.sun, this.sun.target, this.hemi, this.sky);
    this.scene.fog = null;
  }
}
