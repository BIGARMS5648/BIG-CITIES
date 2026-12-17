// Scene registry for development and screenshot scenes (`?scene=<name>`), and the frame loop that
// runs them. A scene builds its World and Renderer; runScene attaches camera input, drives the loop
// and publishes `window.__ready` (after the first complete frame) and `window.__stats`.
import { createAssetStore, type AssetStore } from '../assets/store';
import { gradeAssets } from '../render/gradedAssets';
import type { CameraPose } from '../render/camera';
import { type QualityId } from '../render/quality';
import type { Renderer, RenderStats } from '../render/renderer';
import { attachCameraControls } from './cameraControls';
import type { Game } from './game';

export interface SceneContext {
  canvas: HTMLCanvasElement;
  quality: QualityId;
  /** The page's query parameters (e.g. `pose`). */
  params: URLSearchParams;
  /** Base URL of the `assets/` directory. */
  assetsUrl: string;
}

export interface SceneSetup {
  renderer: Renderer;
  /** Pose for the Home key; defaults to the scene's starting pose. */
  home?: CameraPose;
  dispose?(): void;
}

export type SceneFn = (ctx: SceneContext, assets: AssetStore) => Promise<SceneSetup>;

export interface RunningScene {
  renderer: Renderer;
  stop(): void;
}

declare global {
  interface Window {
    __ready?: boolean;
    __stats?: RenderStats;
    __game?: Game;
  }
}

const scenes = new Map<string, SceneFn>();

export function registerScene(name: string, fn: SceneFn): void {
  if (scenes.has(name)) throw new Error(`scene "${name}" is already registered`);
  scenes.set(name, fn);
}

export function sceneNames(): string[] {
  return [...scenes.keys()];
}

export async function runScene(name: string, ctx: SceneContext): Promise<RunningScene> {
  const fn = scenes.get(name);
  if (!fn) throw new Error(`unknown scene "${name}" (known: ${sceneNames().join(', ')})`);
  // Scenes read models through the palette grade, like the renderer does.
  const assets = gradeAssets(createAssetStore(ctx.assetsUrl));
  const setup = await fn(ctx, assets);
  const { renderer } = setup;
  // `?res=0.5`: render at half resolution (the 'low' tier's option for weak GPUs).
  const res = Number(ctx.params.get('res'));
  if (res > 0 && res < 1) renderer.setResolutionScale(res);
  const rig = renderer.camera;
  const detach = attachCameraControls(ctx.canvas, rig, {
    pick: (x, y) => renderer.pickPoint(x, y),
    ray: (x, y) => renderer.rayAt(x, y),
    home: setup.home,
  });

  const win = ctx.canvas.ownerDocument.defaultView ?? window;
  let raf = 0;
  let last = 0;
  let first = true;
  const frame = (now: number) => {
    raf = 0;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    last = now;
    renderer.update(dt, 1);
    renderer.render();
    win.__stats = renderer.getStats();
    if (first) {
      first = false;
      win.__ready = true;
    }
    if (!renderer.contextLost) raf = win.requestAnimationFrame(frame);
  };
  const offContext = renderer.onContextChange((lost) => {
    if (lost) {
      if (raf) win.cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) {
      last = 0;
      raf = win.requestAnimationFrame(frame);
    }
  });
  raf = win.requestAnimationFrame(frame);

  return {
    renderer,
    stop() {
      if (raf) win.cancelAnimationFrame(raf);
      offContext();
      detach();
      setup.dispose?.();
      renderer.dispose();
    },
  };
}
