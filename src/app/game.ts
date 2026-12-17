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
import { applyPose, startPose } from './startPose';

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
 * Wraps a host so that every successful `speed` command is noted (same interface, everything else
 * forwarded). `speed()` is the speed last commanded, or else the speed in the newest stats. A command
 * counts from the moment it is sent and stops counting if it is rejected or fails, so the answer is
 * exact even when the stats are up to 250 ms old.
 */
export function trackSpeed(host: SimHost): { host: SimHost; speed(): number | undefined } {
  let commanded: number | null = null;
  const wrapped: SimHost = {
    send(cmd) {
      if (cmd.t !== 'speed') return host.send(cmd);
      const before = commanded;
      commanded = cmd.speed;
      const undo = () => { if (commanded === cmd.speed) commanded = before; };
      return host.send(cmd).then(
        (result) => { if (!result.ok) undo(); return result; },
        (err: unknown) => { undo(); throw err; },
      );
    },
    preview: (cmd) => host.preview(cmd),
    on: (k, cb) => host.on(k, cb),
    query: (q) => host.query(q),
    frames: () => host.frames(),
    frameAlpha: (now) => host.frameAlpha(now),
    lastStats: () => host.lastStats(),
    pump: (ms) => host.pump(ms),
    dispose: () => host.dispose(),
  };
  return { host: wrapped, speed: () => commanded ?? host.lastStats()?.speed };
}

/**
 * The worker keeps stepping while the page is hidden, so a city could go bankrupt while the player
 * is away: pause when the tab is hidden and restore the speed when it is visible again. Leaves the
 * speed alone if the simulation was already paused (or the speed is not known yet) and if
 * something else chose another speed while the tab was hidden. `speed` tells the current speed
 * (default: the newest stats); `host` should be the one `speed` tracks, so the pause counts too.
 * Returns the function that stops it.
 */
export function watchTabVisibility(
  doc: VisibilityDoc,
  host: Pick<SimHost, 'send' | 'lastStats'>,
  speed: () => number | undefined = () => host.lastStats()?.speed,
): () => void {
  let remembered: number | null = null;
  const send = (value: number) => {
    host.send({ t: 'speed', speed: value as SpeedIndex }).catch(() => {}); // the host may be gone already
  };
  const onChange = () => {
    if (doc.visibilityState === 'hidden') {
      if (remembered !== null) return;
      const now = speed();
      if (!now) return; // paused already, or not known yet
      remembered = now;
      send(0);
    } else if (remembered !== null) {
      const now = speed();
      // 0: our pause. Equal to what we remembered: the pause had not been applied yet. Anything else: someone chose it.
      if (now === 0 || now === remembered) send(remembered);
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
  const rawHost = sim.value.host;
  const { world } = sim.value;
  if (kits.status === 'rejected') {
    rawHost.dispose();
    throw kits.reason;
  }

  // Everyone talks to the simulation through this host: it notes the speed commands (hidden-tab pause).
  const tracker = trackSpeed(rawHost);
  const host = tracker.host;
  const cleanups: Array<() => void> = []; // run in reverse order by dispose()
  let renderer: Renderer | null = null;
  let audio: AudioEngine | null = null;
  try {
    renderer = deps.createRenderer(canvas, assets, world, opts.quality);
    audio = deps.createAudio(new URL('assets/audio/', doc.baseURI).href);
  } catch (err) {
    audio?.dispose();
    renderer?.dispose();
    rawHost.dispose();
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
  cleanups.push(watchTabVisibility(doc, host, tracker.speed));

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
    mode: rawHost instanceof InlineHost ? 'inline' : 'worker',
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
      rawHost.dispose();
      r.dispose();
      a.dispose();
      if (win.__game === game) win.__game = undefined;
    },
  };
  win.__game = game;
  return game;
}
