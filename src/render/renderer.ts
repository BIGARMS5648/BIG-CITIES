// The main-thread renderer: draws the mirror World (terrain, water, nature props) plus any layers
// later tasks add (roads, buildings, vehicles), with lighting, post-processing and picking.
//
// Adding a drawable layer: implement RenderLayer (an Object3D plus optional applyDelta/update hooks)
// and call renderer.addLayer(layer). Use renderer.worldMaterial (the kits' vertex-colour material with
// the ownership look) for kit models, or ModelBatch from terrain/nature.ts for many static models.
import {
  CustomToneMapping, type MeshStandardMaterial, type Object3D, PerspectiveCamera, type Ray,
  SRGBColorSpace, Scene, type Vector3, WebGLRenderer,
} from 'three';
import type { AssetStore } from '../assets/store';
import { t } from '../content/i18n';
import { gradeAssets } from './gradedAssets';
import type { WorldDelta } from '../sim/delta';
import { PARCEL_COUNT } from '../sim/types';
import type { World } from '../sim/world';
import { CAMERA_FOV, CameraRig, viewRay } from './camera';
import { Lighting } from './lighting';
import { pickHeightfield } from './picking';
import { type PostChain, installAgxLook, switchPostChain } from './post';
import { DEFAULT_QUALITY, QUALITY, type QualityId } from './quality';
import { TERRAIN_KITS, TerrainLayer, createTerrainKit } from './terrain/chunks';
import { type SharedUniforms, advanceTime, createSharedUniforms, patchOwnership } from './terrain/ownership';
import { NATURE_KIT, NatureLayer } from './terrain/nature';

/** Kits the renderer itself needs loaded before construction. */
export const RENDERER_KITS: readonly string[] = [...new Set<string>([...TERRAIN_KITS, NATURE_KIT])];


export interface RenderLayer {
  readonly object: Object3D;
  /** Called after the World mirror applied a delta. */
  applyDelta?(d: WorldDelta): void;
  /** Called every frame before drawing (alpha = interpolation factor between sim frames). */
  update?(dt: number, alpha: number): void;
  /**
   * Called every frame after the camera rig eased toward its goal and before the camera is applied: a
   * layer may move the rig here (the follow camera of the vehicles puts the view on the vehicle drawn this frame).
   */
  updateCamera?(rig: CameraRig, dt: number, alpha: number): void;
  /** GPU resources were lost and are being re-created. */
  onContextRestored?(): void;
  dispose(): void;
}

export interface RenderStats {
  drawCalls: number;
  triangles: number;
  fps: number;
}

export interface ContextLossHooks {
  onLost(): void;
  onRestored(): void;
}

/**
 * Listens for WebGL context loss on the canvas. `preventDefault()` on loss tells the browser we
 * will handle restoration. Returns a function that removes the listeners.
 */
export function watchContextLoss(target: EventTarget, hooks: ContextLossHooks): () => void {
  let lost = false;
  const onLost = (e: Event) => {
    e.preventDefault();
    if (lost) return;
    lost = true;
    hooks.onLost();
  };
  const onRestored = () => {
    if (!lost) return;
    lost = false;
    hooks.onRestored();
  };
  target.addEventListener('webglcontextlost', onLost);
  target.addEventListener('webglcontextrestored', onRestored);
  return () => {
    target.removeEventListener('webglcontextlost', onLost);
    target.removeEventListener('webglcontextrestored', onRestored);
  };
}

/** Shows the bilingual context-loss notice in `#ui`; returns a function that removes it. */
export function showContextLostNotice(doc: Document): () => void {
  const ui = doc.getElementById('ui');
  if (!ui) return () => {};
  const box = doc.createElement('div');
  box.className = 'context-lost';
  box.style.cssText =
    'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;color:#e8ecf2;font:16px/1.5 sans-serif;background:rgba(18,21,27,0.82)';
  const p = doc.createElement('p');
  p.textContent = t('boot.contextLost');
  box.append(p);
  ui.append(box);
  return () => box.remove();
}

export class Renderer {
  readonly camera = new CameraRig();
  readonly scene = new Scene();
  readonly view = new PerspectiveCamera(CAMERA_FOV, 16 / 9, 0.1, 2000);
  readonly gl: WebGLRenderer;
  /** The asset store with palette-graded model colours: use it for every model a layer draws. */
  readonly assets: AssetStore;
  /** The kits' vertex-colour material with the ownership look; share it for kit models. */
  readonly worldMaterial: MeshStandardMaterial;
  readonly shared: SharedUniforms = createSharedUniforms();
  private readonly lighting: Lighting;
  private readonly terrain: TerrainLayer;
  private readonly nature: NatureLayer;
  private readonly layers: RenderLayer[] = [];
  private post: PostChain | null = null;
  private quality: QualityId = DEFAULT_QUALITY;
  private resolutionScale = 1;
  private size = { w: 0, h: 0, pr: 0 };
  private fps = 0;
  private lost = false;
  private stats: RenderStats = { drawCalls: 0, triangles: 0, fps: 0 };
  private readonly contextListeners = new Set<(lost: boolean) => void>();
  private readonly unwatch: () => void;
  private hideNotice: (() => void) | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    rawAssets: AssetStore,
    private readonly world: World,
    opts: { quality?: QualityId } = {},
  ) {
    // Every tier renders through PostChain (its own multisampled target and/or SMAA), so the canvas is
    // never multisampled and the tier can change at runtime without a new context.
    this.gl = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.gl.outputColorSpace = SRGBColorSpace;
    installAgxLook(); // patches the global ShaderChunk once (idempotent); every CustomToneMapping material in the page gets this look
    this.gl.toneMapping = CustomToneMapping; // AgX + look, see post.ts
    this.gl.toneMappingExposure = 1.0;
    this.gl.shadowMap.enabled = true;
    this.gl.info.autoReset = false;

    // Models are read through the palette grade (idempotent if the caller already graded the store).
    const assets = gradeAssets(rawAssets);
    this.assets = assets;
    this.worldMaterial = (assets.material as MeshStandardMaterial).clone();
    patchOwnership(this.worldMaterial, this.shared, true, 'world-own-v4');
    this.setOwned(world.owned);

    this.lighting = new Lighting(this.scene);
    this.shared.uShadowFade.value = this.lighting.shadowFade; // the same vector: updated by fitShadow
    this.terrain = new TerrainLayer(world, createTerrainKit(assets), this.worldMaterial, this.shared);
    this.scene.add(this.terrain.object);
    this.nature = new NatureLayer(world, assets, this.worldMaterial);
    this.scene.add(this.nature.object);

    this.camera.clampTo(world);
    this.camera.snap();
    this.setQuality(opts.quality ?? DEFAULT_QUALITY);

    this.unwatch = watchContextLoss(canvas, {
      onLost: () => {
        this.lost = true;
        this.hideNotice = showContextLostNotice(canvas.ownerDocument);
        for (const cb of this.contextListeners) cb(true);
      },
      onRestored: () => {
        this.lost = false;
        this.rebuildGpuResources();
        this.hideNotice?.();
        this.hideNotice = null;
        for (const cb of this.contextListeners) cb(false);
      },
    });
  }

  get contextLost(): boolean {
    return this.lost;
  }

  /** Subscribes to context loss (true) and restoration (false); returns an unsubscribe function. */
  onContextChange(cb: (lost: boolean) => void): () => void {
    this.contextListeners.add(cb);
    return () => this.contextListeners.delete(cb);
  }

  setQuality(q: QualityId): void {
    this.quality = q;
    const s = QUALITY[q];
    this.lighting.setShadows(s.shadowMapSize, s.shadowRadius);
    this.gl.shadowMap.enabled = s.shadowMapSize > 0;
    this.size.pr = 0; // force a resize (pixel ratio may change)
    this.resize();
    this.post = switchPostChain(this.post, this.gl, this.scene, this.view, s);
    this.post.setSize(this.size.w, this.size.h, this.size.pr);
    // Shadow on/off changes shader variants.
    this.worldMaterial.needsUpdate = true;
    this.terrain.waterMaterial.needsUpdate = true;
  }

  /** Renders at a fraction of the canvas resolution (the 'low' half-res option: 0.5). */
  setResolutionScale(scale: number): void {
    this.resolutionScale = Math.min(1, Math.max(0.25, scale));
    this.size.pr = 0;
    this.resize();
    this.post?.setSize(this.size.w, this.size.h, this.size.pr);
  }

  private setOwned(owned: ArrayLike<number>): void {
    for (let i = 0; i < PARCEL_COUNT; i++) this.shared.uOwned.value[i] = owned[i] ? 1 : 0;
  }

  /** Shows or hides the unowned-parcel treatment (on by default). */
  setOwnershipVisible(on: boolean): void {
    this.shared.uOwnShow.value = on ? 1 : 0;
  }

  /** Call after `world.applyDelta(d)`: rebuilds the chunks and props the delta touched. */
  applyDelta(d: WorldDelta): void {
    if (d.layers)
      for (const l of d.layers) {
        if (l.name === 'height' || l.name === 'water' || l.name === 'flow' || l.name === 'ground' || l.name === 'feature') this.terrain.markTiles(l.idx); // feature: forest-floor tint
        if (l.name === 'feature' || l.name === 'height' || l.name === 'water') this.nature.refreshTiles(l.idx);
      }
    if (d.roadsSet || d.roadsDel) this.terrain.markRoads(d); // tunnel portals open the cliff
    if (d.owned) this.setOwned(d.owned);
    for (const layer of this.layers) layer.applyDelta?.(d);
  }

  addLayer(layer: RenderLayer): void {
    this.layers.push(layer);
    this.scene.add(layer.object);
  }

  removeLayer(layer: RenderLayer): void {
    const i = this.layers.indexOf(layer);
    if (i >= 0) this.layers.splice(i, 1);
    this.scene.remove(layer.object);
  }

  /** Per-frame state: camera easing, water motion, dirty chunks, shadow fit, layers. */
  update(dt: number, alpha: number): void {
    if (dt > 0) this.fps = this.fps ? this.fps * 0.9 + (1 / dt) * 0.1 : 1 / dt;
    advanceTime(this.shared, dt);
    this.camera.clampTo(this.world);
    this.camera.update(dt);
    for (const layer of this.layers) layer.updateCamera?.(this.camera, dt, alpha);
    this.terrain.rebuildDirty();
    this.resize();
    this.syncCamera();
    for (const layer of this.layers) layer.update?.(dt, alpha);
  }

  private syncCamera(): void {
    const d = this.camera.view.distance;
    this.view.near = Math.max(0.05, d * 0.02);
    this.view.far = d * 8 + 500;
    this.view.updateProjectionMatrix();
    this.camera.apply(this.view);
    this.lighting.update(this.camera.view, this.view);
    this.nature.update(this.view.position);
  }

  render(): void {
    if (this.lost) return;
    this.resize();
    this.gl.info.reset();
    // Every tier draws through its chain (set by setQuality in the constructor).
    this.post?.render();
    const r = this.gl.info.render;
    this.stats = { drawCalls: r.calls, triangles: r.triangles, fps: Math.round(this.fps * 10) / 10 };
  }

  /** Draw calls and triangles of the last frame (all passes), and the smoothed frame rate. */
  getStats(): RenderStats {
    return { ...this.stats };
  }

  /** View ray through a client (CSS pixel) position. */
  rayAt(clientX: number, clientY: number): Ray {
    const r = this.canvas.getBoundingClientRect();
    return viewRay(this.camera, this.view, ((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  /** Tile under a client position, with its ground elevation in road units (q = 2 × level). */
  pickTile(clientX: number, clientY: number): { x: number; z: number; q: number } | null {
    const hit = pickHeightfield(this.world.height, this.rayAt(clientX, clientY));
    return hit ? { x: hit.x, z: hit.z, q: hit.q } : null;
  }

  /** World point on the ground under a client position. */
  pickPoint(clientX: number, clientY: number): Vector3 | null {
    return pickHeightfield(this.world.height, this.rayAt(clientX, clientY))?.point ?? null;
  }

  private resize(): void {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
    const pr = Math.min(dpr, QUALITY[this.quality].maxPixelRatio) * this.resolutionScale;
    if (w === this.size.w && h === this.size.h && pr === this.size.pr) return;
    this.size = { w, h, pr };
    this.gl.setPixelRatio(pr);
    this.gl.setSize(w, h, false);
    this.view.aspect = w / h;
    this.view.updateProjectionMatrix();
    this.post?.setSize(w, h, pr);
  }

  private rebuildGpuResources(): void {
    // three re-uploads geometry and textures lazily after a restore; render targets and programs
    // of the post chain and the shadow map are re-created explicitly.
    const shadow = this.lighting.sun.shadow;
    shadow.map?.dispose();
    shadow.map = null;
    this.setQuality(this.quality);
    for (const layer of this.layers) layer.onContextRestored?.();
  }

  dispose(): void {
    this.unwatch();
    this.hideNotice?.();
    for (const layer of this.layers) {
      this.scene.remove(layer.object);
      layer.dispose();
    }
    this.layers.length = 0;
    this.post?.dispose();
    this.terrain.dispose();
    this.nature.dispose();
    this.lighting.dispose();
    this.worldMaterial.dispose();
    this.gl.dispose();
  }
}
