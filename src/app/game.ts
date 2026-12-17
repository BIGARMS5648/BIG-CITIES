// The running game: simulation host, renderer, audio and the one frame loop that ties them together.
// `createGame` owns all of them (and their listeners) and `dispose()` takes them all down again.
import { createAudioEngine, type AudioEngine } from '../audio/engine';
import type { AssetStore } from '../assets/store';
import { createSimHost, type HostMode, type SimHost } from '../host/simHost';
import { InlineHost } from '../host/inlineHost';
import { poseEye, type CameraPose } from '../render/camera';
import type { QualityId } from '../render/quality';
import { RENDERER_KITS, Renderer } from '../render/renderer';
import { VEHICLE_KITS } from '../content/vehicles';
import { VehicleLayer } from '../render/world/vehicles';
import { captureThumb } from '../save/thumb';
import { openSlotStore, type SlotInfo, type SlotStore } from '../save/slots';
import type { SaveData } from '../sim/save/format';
import type { MapPresetId } from '../sim/mapgen/generate';
import type { SimStart, SpeedIndex } from '../sim/protocol';
import type { World } from '../sim/world';
import type { ToolManager } from '../tools/toolManager';
import { attachCameraControls } from './cameraControls';
import { attachGameWorld, WORLD_KITS } from './gameWorld';
import { startFrameLoop } from './loop';
import { applyPose, startPose } from './startPose';

export type GameStart = { seed: number; preset: MapPresetId; sandbox: boolean } | { load: SaveData };

/** Whether a start is a sandbox game: a new game's option, or the flag in a loaded game's state. */
export function isSandboxStart(start: GameStart): boolean {
  if (!('load' in start)) return start.sandbox;
  const state = start.load.state as { sandbox?: unknown } | null;
  return state?.sandbox === true;
}

export interface Game {
  readonly host: SimHost;
  /** The main-thread mirror of the simulation's world (read-only for everyone else). */
  readonly world: World;
  readonly renderer: Renderer;
  readonly audio: AudioEngine;
  readonly assets: AssetStore;
  /**
   * The vehicles on the road: pick(ray) → id, follow(id | null), showRoute(id | null), positionOf(id).
   * Fed from the host's frames; null when the game was made without them. Any camera input of the
   * player ends following.
   */
  readonly vehicles: VehicleLayer | null;
  /** The build tools (road types, roundabout, junction control, bulldoze) on the mirror World. */
  readonly tools: ToolManager;
  /** What the host really runs in (after a fallback from the worker, this is 'inline'). */
  readonly mode: HostMode;
  /** Forwards to the renderer (every tier can be switched at runtime). */
  setQuality(q: QualityId): void;
  /** Called once per animation frame after the simulation was pumped, before drawing. */
  onFrame(cb: (dt: number, alpha: number) => void): () => void;
  /** The simulation stopped or a frame failed; the loop has stopped and the last image stays on screen. */
  onFatal(cb: (err: { message: string }) => void): () => void;
  /** Where the saves live (IndexedDB, or memory when IndexedDB is not usable: `slots.persistent`). */
  readonly slots: SlotStore;
  /**
   * Saves the city (state, thumbnail, name, time) to `slot` (default: the next free `manual-<n>`).
   * Rejects with the store's SaveError when writing fails; the game keeps running.
   */
  save(slot?: string): Promise<SlotInfo>;
  /**
   * Writes an autosave slot unless nothing changed since the last save. One at a time (a call
   * while one is running joins it). Never rejects: failures go to `onSaveError` listeners.
   */
  autosave(): Promise<void>;
  /** Autosave interval in real minutes (default 5; 0 = off). Invalid values are ignored. */
  setAutosaveMinutes(n: number): void;
  /** An autosave failed (quota, blocked database); the game goes on. */
  onSaveError(cb: (err: Error) => void): () => void;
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
  /** Makes the vehicle layer (and adds it to the renderer); without it the game draws no vehicles and does not load the car kit. */
  createVehicles?(renderer: Renderer, host: SimHost): VehicleLayer;
  /** The road and preview layers, the tools and their canvas input (cleanups go onto the given list). */
  attachWorld: typeof attachGameWorld;
  /** Puts the camera over the start parcel and returns that pose (the Home key goes back to it). */
  placeCamera(renderer: Renderer, world: World): CameraPose;
  openSlots(): Promise<SlotStore>;
  captureThumb: typeof captureThumb;
  win?: Window;
}

const defaultDeps: GameDeps = {
  createSimHost,
  createRenderer: (canvas, assets, world, quality) => new Renderer(canvas, assets, world, { quality }),
  createAudio: (url) => createAudioEngine(url),
  attachControls: attachCameraControls,
  createVehicles(renderer, host) {
    const layer = new VehicleLayer(renderer.assets, renderer.worldMaterial, {
      view: renderer.view,
      inspect: (id) => host.query({ q: 'vehicle', id }),
    });
    renderer.addLayer(layer);
    return layer;
  },
  attachWorld: attachGameWorld,
  openSlots: () => openSlotStore(),
  captureThumb,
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
 * is away: pause when the tab is hidden (also when the page starts hidden) and restore the speed
 * when it is visible again. Leaves the speed alone if the simulation was already paused (or the
 * speed is not known yet) and if something else chose another speed while the tab was hidden.
 * `speed` tells the current speed (default: the newest stats); `host` should be the one `speed`
 * tracks, so the pause counts too. `onHidden(paused)` is called on every change to hidden, with a
 * promise that settles once the pause has been answered (already settled if no pause was needed):
 * whatever must see the paused state (an autosave) waits for it. Returns the function that stops it.
 */
export function watchTabVisibility(
  doc: VisibilityDoc,
  host: Pick<SimHost, 'send' | 'lastStats'>,
  speed: () => number | undefined = () => host.lastStats()?.speed,
  onHidden?: (paused: Promise<void>) => void,
): () => void {
  let remembered: number | null = null;
  const send = (value: number): Promise<void> =>
    host.send({ t: 'speed', speed: value as SpeedIndex }).then(() => {}, () => {}); // the host may be gone already
  const hide = (): Promise<void> => {
    if (remembered !== null) return Promise.resolve();
    const now = speed();
    if (!now) return Promise.resolve(); // paused already, or not known yet
    remembered = now;
    return send(0);
  };
  const onChange = () => {
    if (doc.visibilityState === 'hidden') {
      const paused = hide();
      onHidden?.(paused);
    } else if (remembered !== null) {
      const now = speed();
      // 0: our pause. Equal to what we remembered: the pause had not been applied yet. Anything else: someone chose it.
      if (now === 0 || now === remembered) void send(remembered);
      remembered = null;
    }
  };
  doc.addEventListener('visibilitychange', onChange);
  if (doc.visibilityState === 'hidden') void hide(); // opened in a background tab
  return () => doc.removeEventListener('visibilitychange', onChange);
}

/** Runs every function even if some throw; returns the first error (or undefined). */
function runAll(fns: Array<() => void>): { error: unknown } | null {
  let first: unknown;
  let failed = false;
  for (const fn of fns) {
    try {
      fn();
    } catch (err) {
      if (!failed) { failed = true; first = err; }
    }
  }
  return failed ? { error: first } : null;
}

const AUTOSAVE_DEFAULT_MINUTES = 5;

export async function createGame(opts: GameOptions, deps: GameDeps = defaultDeps): Promise<Game> {
  const { canvas, assets } = opts;
  const doc = canvas.ownerDocument;
  const win = deps.win ?? doc.defaultView ?? window;

  // A fatal event can arrive while the kits are still loading: listen from the moment the host exists.
  const early: { failed: { message: string } | null; handler: ((err: { message: string }) => void) | null; off: (() => void) | null } =
    { failed: null, handler: null, off: null };
  const hostStart = deps.createSimHost(opts.start as SimStart, opts.mode).then((r) => {
    early.off = r.host.on('fatal', (err) => (early.handler ? early.handler(err) : (early.failed ??= err)));
    return r;
  });

  // The simulation, the model kits and the slot store start together; a failure ends the start.
  const [sim, kits, slotsResult] = await Promise.allSettled([hostStart, assets.load([...new Set([...RENDERER_KITS, ...WORLD_KITS, ...(deps.createVehicles ? VEHICLE_KITS : [])])]), deps.openSlots()]);
  if (sim.status === 'rejected') throw sim.reason;
  const rawHost = sim.value.host;
  const { world } = sim.value;
  if (kits.status === 'rejected' || slotsResult.status === 'rejected') {
    early.off?.();
    rawHost.dispose();
    throw kits.status === 'rejected' ? kits.reason : (slotsResult as PromiseRejectedResult).reason;
  }
  const slots = slotsResult.value;

  // Everyone talks to the simulation through this host: it notes the speed commands (hidden-tab pause).
  const tracker = trackSpeed(rawHost);
  const host = tracker.host;
  const cleanups: Array<() => void> = []; // run in reverse order
  let renderer: Renderer | null = null;
  let audio: AudioEngine | null = null;
  let disposed = false;
  let game: Game | null = null;
  const teardown = () => runAll([
    ...cleanups.reverse(),
    () => early.off?.(),
    () => rawHost.dispose(),
    () => renderer?.dispose(),
    () => audio?.dispose(),
    () => { if (game && win.__game === game) win.__game = undefined; },
  ]);

  try {
    renderer = deps.createRenderer(canvas, assets, world, opts.quality);
    audio = deps.createAudio(new URL('assets/audio/', doc.baseURI).href);
    const rig = renderer.camera;
    const r = renderer;
    const a = audio;

    const frameCbs = new Set<(dt: number, alpha: number) => void>();
    const fatalCbs = new Set<(err: { message: string }) => void>();
    const saveErrorCbs = new Set<(err: Error) => void>();
    let stopLoop: (() => void) | null = null;
    let firstFrame = true;

    // ---- one-time set-up: camera, audio unlock, host events ----
    const home = deps.placeCamera(r, world);
    const vehicles = deps.createVehicles?.(r, host) ?? null;
    if (vehicles) cleanups.push(host.on('frame', (f) => vehicles.push(f)));
    cleanups.push(deps.attachControls(canvas, rig, {
      pick: (x, y) => r.pickPoint(x, y),
      ray: (x, y) => r.rayAt(x, y),
      home,
      onUserInput: () => vehicles?.follow(null),
    }));
    const gw = deps.attachWorld({ canvas, renderer: r, world, host, audio: a, sandbox: isSandboxStart(opts.start) }, cleanups);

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
    let failed: { message: string } | null = null; // the error onFatal listeners get (also by replay)
    let fatalReported = false;
    const fail = (err: { message: string }) => {
      if (disposed || fatalReported) return;
      fatalReported = true;
      failed = err;
      stopLoop?.(); // the last image stays on screen
      stopLoop = null;
      for (const cb of [...fatalCbs]) cb(err);
    };
    early.handler = fail;

    // ---- saving ----
    let lastSavedHash: string | null = null;
    let inFlight: Promise<void> | null = null;
    let autosaveMs = AUTOSAVE_DEFAULT_MINUTES * 60_000;
    let timer: number | undefined;

    /** The state and the picture of this moment; the thumbnail is drawn in the same task as the render. */
    const snapshot = async (name: string): Promise<SaveData> => {
      const data = await host.query({ q: 'save', name, savedAt: Date.now() });
      data.meta.population = host.lastStats()?.population ?? data.meta.population;
      if (!disposed) {
        const thumb = deps.captureThumb(r);
        if (thumb) data.meta.thumb = thumb;
      }
      return data;
    };
    const saveWith = async (name: string, write: (data: SaveData) => Promise<SlotInfo>): Promise<SlotInfo> => {
      const hash = await host.query({ q: 'hash' }); // before the state: a newer state only ever causes one more save
      const info = await write(await snapshot(name));
      if (!disposed) lastSavedHash = hash;
      return info;
    };
    const autosave = (): Promise<void> => {
      if (disposed || fatalReported) return Promise.resolve();
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          const hash = await host.query({ q: 'hash' });
          if (hash === lastSavedHash) return;
          await slots.autosave(await snapshot('autosave'));
          if (!disposed) lastSavedHash = hash;
        } catch (err) {
          if (!disposed) for (const cb of [...saveErrorCbs]) cb(err instanceof Error ? err : new Error(String(err)));
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    };
    const armTimer = () => {
      if (timer !== undefined) win.clearInterval(timer);
      timer = autosaveMs > 0 ? win.setInterval(() => { void autosave(); }, autosaveMs) : undefined;
    };
    armTimer();
    cleanups.push(() => { if (timer !== undefined) win.clearInterval(timer); timer = undefined; });

    // One visibility path: pause first (as the watcher does), then autosave what the pause froze.
    cleanups.push(watchTabVisibility(doc, host, tracker.speed, (paused) => { void paused.then(autosave); }));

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
        gw.update(); // the tile under a resting pointer may change as the camera moves; the preview is drawn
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
      if (fatalReported || disposed) return;
      if (lost) {
        stopLoop?.();
        stopLoop = null;
      } else if (!stopLoop) {
        lastNow = null;
        start();
      }
    }));
    if (early.failed) fail(early.failed); // died while loading: no loop is started; onFatal replays it
    else start();
    cleanups.push(() => { stopLoop?.(); stopLoop = null; });

    game = {
      host,
      world,
      renderer: r,
      audio: a,
      assets,
      vehicles,
      tools: gw.tools,
      slots,
      mode: rawHost instanceof InlineHost ? 'inline' : 'worker',
      setQuality: (q) => r.setQuality(q),
      onFrame(cb) {
        frameCbs.add(cb);
        return () => frameCbs.delete(cb);
      },
      onFatal(cb) {
        fatalCbs.add(cb);
        if (failed) cb(failed); // replay: it may have happened before anyone listened
        return () => fatalCbs.delete(cb);
      },
      save: async (slot) => {
        const target = slot ?? (await slots.nextManualSlot());
        return saveWith(target, (data) => slots.write(target, data));
      },
      autosave,
      setAutosaveMinutes(n) {
        if (!Number.isFinite(n) || n < 0) return;
        autosaveMs = n * 60_000;
        armTimer();
      },
      onSaveError(cb) {
        saveErrorCbs.add(cb);
        return () => saveErrorCbs.delete(cb);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        frameCbs.clear();
        fatalCbs.clear();
        saveErrorCbs.clear();
        const result = teardown();
        if (result) throw result.error;
      },
    };
    win.__game = game;
    return game;
  } catch (err) {
    disposed = true;
    teardown();
    throw err;
  }
}
