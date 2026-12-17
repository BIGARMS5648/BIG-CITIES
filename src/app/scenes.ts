// Scene registry for development and screenshot scenes (`?scene=<name>`), and the frame loop that
// runs them. A scene builds its World and Renderer; runScene attaches camera input, drives the loop
// and publishes `window.__ready` (after the first complete frame), `window.__stats` and
// `window.__setQuality` (runtime tier switch, used by `npm run shot -- --then-quality`). A scene that
// runs a whole game (`ownsLoop`) drives its own loop, camera input and globals instead.
import { createAssetStore, type AssetStore } from '../assets/store';
import { gradeAssets } from '../render/gradedAssets';
import type { CameraPose } from '../render/camera';
import { type QualityId } from '../render/quality';
import type { Renderer, RenderStats } from '../render/renderer';
import type { HostMode } from '../host/simHost';
import { attachCameraControls } from './cameraControls';
import { startFrameLoop } from './loop';
import type { Game } from './game';

export interface SceneContext {
  canvas: HTMLCanvasElement;
  quality: QualityId;
  /** The page's query parameters (e.g. `pose`). */
  params: URLSearchParams;
  /** Base URL of the `assets/` directory. */
  assetsUrl: string;
  /** Overlay root; game scenes need it. */
  ui?: HTMLElement;
  /** Simulation host mode for game scenes. */
  mode?: HostMode;
  /** Called once, after the first frame was rendered. */
  onFirstFrame?(): void;
  /** Removes the loading notice (a game that stops before its first frame calls it). */
  hideLoading?(): void;
}

export interface SceneSetup {
  renderer: Renderer;
  /** Pose for the Home key; defaults to the scene's starting pose. */
  home?: CameraPose;
  /**
   * The scene runs its own frame loop, camera input and `window.__*` globals (a game does), so
   * runScene must not drive it a second time. `dispose` then tears everything down, the renderer included.
   */
  ownsLoop?: boolean;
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
    __setQuality?: (q: QualityId) => void;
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
  if (setup.ownsLoop) {
    return { renderer, stop: () => setup.dispose?.() };
  }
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
  let first = true;
  const frame = (dt: number) => {
    renderer.update(dt, 1);
    renderer.render();
    win.__stats = renderer.getStats();
    if (first) {
      first = false;
      win.__setQuality = (q) => renderer.setQuality(q);
      win.__ready = true;
      ctx.onFirstFrame?.();
    }
  };
  let stopLoop: (() => void) | null = startFrameLoop(win, frame);
  const offContext = renderer.onContextChange((lost) => {
    if (lost) {
      stopLoop?.();
      stopLoop = null;
    } else if (!stopLoop) {
      stopLoop = startFrameLoop(win, frame);
    }
  });

  return {
    renderer,
    stop() {
      stopLoop?.();
      stopLoop = null;
      offContext();
      detach();
      setup.dispose?.();
      renderer.dispose();
    },
  };
}
