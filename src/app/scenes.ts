// Scene registry for development and screenshot scenes (`?scene=<name>`), and the frame loop that
// runs them. A scene builds its World and Renderer; runScene attaches camera input, drives the loop
// and publishes `window.__ready` (after the first complete frame), `window.__stats` and
// `window.__setQuality` (runtime tier switch, used by `npm run shot -- --then-quality`). A scene that
// runs a whole game (`ownsLoop`) drives its own loop, camera input and globals instead.
import { createAssetStore, type AssetStore } from '../assets/store';
import { gradeAssets } from '../render/gradedAssets';
import type { CameraPose } from '../render/camera';
import { QUALITY_IDS, type QualityId } from '../render/quality';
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
  /**
   * Called every frame before the renderer updates, with the real elapsed seconds; returns the
   * interpolation factor between the scene's two newest simulation frames (default 1: no
   * interpolation). A scene with its own simulation steps it here.
   */
  frame?(dt: number): number;
  /** The player moved the camera by hand (a follow camera ends). */
  onCameraInput?(): void;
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
    /** Dev/scene pages only (runScene): switches the render tier at runtime; cleared on stop. */
    __setQuality?: (q: string) => void;
    /** Dev/scene pages only: renders `frames` frames back to back (GPU-synced) and returns ms per frame. */
    __benchFrames?: (frames: number) => number;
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

/**
 * The `window.__setQuality` hook of a scene page: switches the renderer's tier, and rejects anything
 * that is not a tier name with a clear error (instead of failing inside the renderer).
 */
export function qualityHook(renderer: { setQuality(q: QualityId): void }): (q: string) => void {
  return (q) => {
    if (!(QUALITY_IDS as readonly string[]).includes(q)) throw new Error(`__setQuality: unknown quality "${q}" (known: ${QUALITY_IDS.join(', ')})`);
    renderer.setQuality(q as QualityId);
  };
}

/**
 * Back-to-back frame timing for `npm run shot -- --frame-time`: each frame is followed by a 1-pixel
 * readPixels so the GPU work is inside the measurement. A plausibility number, not a guard: it is
 * noisy, more so on software GL.
 */
export function frameBench(renderer: Pick<Renderer, 'render' | 'gl'>): (frames: number) => number {
  const px = new Uint8Array(4);
  return (frames) => {
    const g = renderer.gl.getContext();
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      renderer.render();
      g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
    }
    return (performance.now() - t0) / frames;
  };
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
    onUserInput: setup.onCameraInput,
  });

  const win = ctx.canvas.ownerDocument.defaultView ?? window;
  let first = true;
  const frame = (dt: number) => {
    renderer.update(dt, setup.frame?.(dt) ?? 1);
    renderer.render();
    win.__stats = renderer.getStats();
    if (first) {
      first = false;
      win.__setQuality = setQuality;
      win.__benchFrames = bench;
      win.__ready = true;
      ctx.onFirstFrame?.();
    }
  };
  const setQuality = qualityHook(renderer);
  const bench = frameBench(renderer);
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
      // The hook holds the renderer: drop it so the disposed renderer is not kept or switched.
      if (win.__setQuality === setQuality) delete win.__setQuality;
      if (win.__benchFrames === bench) delete win.__benchFrames;
      setup.dispose?.();
      renderer.dispose();
    },
  };
}
