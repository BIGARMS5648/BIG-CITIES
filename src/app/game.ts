// The running game: simulation host, renderer, audio and the one frame loop that ties them together.
// `createGame` owns all of them (and their listeners) and `dispose()` takes them all down again.
import { createAudioEngine, type AudioEngine } from '../audio/engine';
import type { AssetStore } from '../assets/store';
import { createSimHost, type HostMode, type SimHost } from '../host/simHost';
import { InlineHost } from '../host/inlineHost';
import { poseEye, type CameraPose } from '../render/camera';
import type { QualityId } from '../render/quality';
import { RENDERER_KITS, Renderer } from '../render/renderer';
import type { SaveData } from '../sim/save/format';
import type { MapPresetId } from '../sim/mapgen/generate';
import type { SimStart, SpeedIndex } from '../sim/protocol';
import type { World } from '../sim/world';
import { attachCameraControls } from './cameraControls';
import { startFrameLoop } from './loop';
import { applyPose, startPose } from './scenes/terrain';

export type GameStart = { seed: number; preset: MapPresetId; sandbox: boolean } | { load: SaveData };

export interface Game {
  readonly host: SimHost;
  /** The main-thread mirror of the simulation's world (read-only for everyone else). */
  readonly world: World;
  readonly renderer: Renderer;
  readonly audio: AudioEngine;
  readonly assets: AssetStore;
  /** What the host really runs in (after a fallback from the worker, this is 'inline'). */
  readonly mode: HostMode;
  /** Forwards to the renderer (every tier can be switched at runtime). */
  setQuality(q: QualityId): void;
  /** Called once per animation frame after the simulation was pumped, before drawing. */
  onFrame(cb: (dt: number, alpha: number) => void): () => void;
  /** The simulation stopped or a frame failed; the loop has stopped and the last image stays on screen. */
  onFatal(cb: (err: { message: string }) => void): () => void;
  dispose(): void;
}

export interface GameOptions {
  canvas: HTMLCanvasElement;
  /** The overlay root (HUD and screens mount here; the game itself draws nothing into it). */
  ui: HTMLElement;
  assets: AssetStore;
  start: GameStart;
  quality?: QualityId;
  mode?: HostMode;
}

/** The browser and engine pieces `createGame` uses, replaceable in tests. */
export interface GameDeps {
  createSimHost: typeof createSimHost;
  createRenderer(canvas: HTMLCanvasElement, assets: AssetStore, world: World, quality: QualityId | undefined): Renderer;
  createAudio(baseUrl: string): AudioEngine;
  attachControls: typeof attachCameraControls;
  /** Puts the camera over the start parcel and returns that pose (the Home key goes back to it). */
  placeCamera(renderer: Renderer, world: World): CameraPose;
  win?: Window;
}

const defaultDeps: GameDeps = {
  createSimHost,
  createRenderer: (canvas, assets, world, quality) => new Renderer(canvas, assets, world, { quality }),
  createAudio: (url) => createAudioEngine(url),
  attachControls: attachCameraControls,
  placeCamera(renderer, world) {
    applyPose(renderer, world, startPose(world, null));
    return startPose(world, null);
  },
};

type VisibilityDoc = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

/**
 * The worker keeps stepping while the page is hidden, so a city could go bankrupt while the player
 * is away: pause when the tab is hidden and restore the speed when it is visible again. Leaves the
 * speed alone if the simulation was already paused (or the stats are not there yet) and if
 * something else chose another speed while the tab was hidden. Returns the function that stops it.
 */
export function watchTabVisibility(doc: VisibilityDoc, host: Pick<SimHost, 'send' | 'lastStats'>): () => void {
  let remembered: number | null = null;
  const send = (speed: number) => {
    host.send({ t: 'speed', speed: speed as SpeedIndex }).catch(() => {}); // the host may be gone already
  };
  const onChange = () => {
    if (doc.visibilityState === 'hidden') {
      if (remembered !== null) return;
      const speed = host.lastStats()?.speed;
      if (!speed) return; // paused already, or no stats yet
      remembered = speed;
      send(0);
    } else if (remembered !== null) {
      const speed = host.lastStats()?.speed;
      // 0: our pause. Equal to what we remembered: the stats had not caught up with it yet. Anything else: someone chose it.
      if (speed === 0 || speed === remembered) send(remembered);
      remembered = null;
    }
  };
  doc.addEventListener('visibilitychange', onChange);
  return () => doc.removeEventListener('visibilitychange', onChange);
}

export async function createGame(opts: GameOptions, deps: GameDeps = defaultDeps): Promise<Game> {
  const { canvas, assets } = opts;
  const doc = canvas.ownerDocument;
  const win = deps.win ?? doc.defaultView ?? window;

  // The simulation and the model kits load together; a failure of either ends the start.
  const [sim, kits] = await Promise.allSettled([
    deps.createSimHost(opts.start as SimStart, opts.mode),
    assets.load([...RENDERER_KITS]),
  ]);
  if (sim.status === 'rejected') throw sim.reason;
  const { host, world } = sim.value;
  if (kits.status === 'rejected') {
    host.dispose();
    throw kits.reason;
  }

  const cleanups: Array<() => void> = []; // run in reverse order by dispose()
  let renderer: Renderer | null = null;
  let audio: AudioEngine | null = null;
  try {
    renderer = deps.createRenderer(canvas, assets, world, opts.quality);
    audio = deps.createAudio(new URL('assets/audio/', doc.baseURI).href);
  } catch (err) {
    audio?.dispose();
    renderer?.dispose();
    host.dispose();
    throw err;
  }
  const rig = renderer.camera;
  const r = renderer;
  const a = audio;

  const frameCbs = new Set<(dt: number, alpha: number) => void>();
  const fatalCbs = new Set<(err: { message: string }) => void>();
  let stopLoop: (() => void) | null = null;
  let failed = false;
  let disposed = false;
  let firstFrame = true;

  // ---- one-time set-up: camera, audio unlock, host events, hidden tab ----
  const home = deps.placeCamera(r, world);
  cleanups.push(deps.attachControls(canvas, rig, {
    pick: (x, y) => r.pickPoint(x, y),
    ray: (x, y) => r.rayAt(x, y),
    home,
  }));

  const unlock = () => {
    win.removeEventListener('pointerdown', unlock);
    win.removeEventListener('keydown', unlock);
    void a.unlock().catch(() => {}); // no audio device: the game stays silent
  };
  win.addEventListener('pointerdown', unlock);
  win.addEventListener('keydown', unlock);
  cleanups.push(() => {
    win.removeEventListener('pointerdown', unlock);
    win.removeEventListener('keydown', unlock);
  });

  cleanups.push(host.on('delta', (d) => r.applyDelta(d))); // the host has applied it to the mirror already
  const fail = (err: { message: string }) => {
    if (failed || disposed) return;
    failed = true;
    stopLoop?.(); // the last image stays on screen
    stopLoop = null;
    for (const cb of [...fatalCbs]) cb(err);
  };
  cleanups.push(host.on('fatal', fail));
  cleanups.push(watchTabVisibility(doc, host));

  // ---- the frame loop ----
  const eye = poseEye(rig.view);
  let lastNow: number | null = null;
  const frame = (dt: number, now: number) => {
    try {
      // The host gets the real time since the last frame, not the clamped `dt`: a slow renderer must
      // not slow the simulation down (the host's stepper caps catch-up after a long stall by itself).
      host.pump(lastNow === null ? dt * 1000 : Math.max(0, now - lastNow));
      lastNow = now;
      const alpha = host.frameAlpha();
      for (const cb of [...frameCbs]) cb(dt, alpha);
      r.update(dt, alpha);
      r.render();
      a.update(dt);
      poseEye(rig.view, eye);
      a.setListener(eye.x, eye.z, eye.y, rig.view.yaw);
      win.__stats = r.getStats();
      if (firstFrame) {
        firstFrame = false;
        win.__ready = true;
      }
    } catch (err) {
      fail({ message: err instanceof Error ? err.message : String(err) });
    }
  };
  const start = () => { stopLoop = startFrameLoop(win, frame); };
  cleanups.push(r.onContextChange((lost) => {
    if (failed || disposed) return;
    if (lost) {
      stopLoop?.();
      stopLoop = null;
    } else if (!stopLoop) {
      lastNow = null;
      start();
    }
  }));
  start();
  cleanups.push(() => { stopLoop?.(); stopLoop = null; });

  // Task 10 part B (save, autosave, slots) hangs off this object: it owns the host and the renderer.
  const game: Game = {
    host,
    world,
    renderer: r,
    audio: a,
    assets,
    mode: host instanceof InlineHost ? 'inline' : 'worker',
    setQuality: (q) => r.setQuality(q),
    onFrame(cb) {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onFatal(cb) {
      fatalCbs.add(cb);
      return () => fatalCbs.delete(cb);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of cleanups.reverse()) off();
      frameCbs.clear();
      fatalCbs.clear();
      host.dispose();
      r.dispose();
      a.dispose();
      if (win.__game === game) win.__game = undefined;
    },
  };
  win.__game = game;
  return game;
}
