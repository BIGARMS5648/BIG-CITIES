import { AMBIENCE, MUSIC, type MusicTrack } from '../content/music';
import { SFX, type SfxDef, type SfxId, type UiSfxId } from '../content/sfx';
import { createAmbienceMixer, type AmbienceMixer } from './ambience';
import { spatialize, sliderToGain, VoiceLimiter, type Bus, type Listener } from './mixer';
import { createMusicPlayer, type MusicPlayer } from './music';
import type { BufferLike, ContextLike, GainNodeLike, NodeLike } from './webaudio';

export interface SfxOptions {
  /** 0..1 multiplier. */
  volume?: number;
  /** Playback-rate multiplier, 1 = unchanged. */
  pitch?: number;
  /** World position (tiles); both given = positional sound. */
  x?: number;
  z?: number;
}

export interface AudioEngine {
  /** Creates the context. Call from the first user gesture; idempotent. */
  unlock(): Promise<void>;
  sfx(id: SfxId, opts?: SfxOptions): void;
  ui(id: UiSfxId): void;
  readonly music: MusicPlayer;
  readonly ambience: AmbienceMixer;
  setVolume(bus: Bus, v01: number): void;
  setListener(x: number, z: number, height: number, yaw?: number): void;
  /** Per-frame hook (seconds): drives ambience and the music playlist. */
  update(dt: number): void;
  dispose(): void;
}

export interface VisibilitySource {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', cb: () => void): void;
  removeEventListener(type: 'visibilitychange', cb: () => void): void;
}

export interface EngineOptions {
  createContext?: () => ContextLike;
  fetchBytes?: (url: string) => Promise<ArrayBuffer>;
  random?: () => number;
  now?: () => number;
  tracks?: readonly MusicTrack[];
  ambienceFiles?: typeof AMBIENCE;
  visibility?: VisibilitySource | null;
}

const BUSES: readonly Bus[] = ['music', 'ambience', 'sfx', 'ui'];
const DEFAULT_VOLUME: Record<Bus, number> = { master: 1, music: 0.7, ambience: 0.7, sfx: 1, ui: 1 };
const VOLUME_RAMP_S = 0.03;

const defaultFetch = async (url: string): Promise<ArrayBuffer> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
};

/**
 * @param baseUrl URL of the `assets/audio/` directory. Sound files live in its
 * `sfx/`, `music/` and `ambience/` subfolders.
 */
export function createAudioEngine(baseUrl: string, options: EngineOptions = {}): AudioEngine {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => performance.now());
  const fetchBytes = options.fetchBytes ?? defaultFetch;
  const createContext =
    options.createContext ?? ((): ContextLike => new AudioContext() as unknown as ContextLike);
  const visibility =
    options.visibility === undefined
      ? typeof document === 'undefined'
        ? null
        : document
      : options.visibility;

  let ctx: ContextLike | null = null;
  let unlockPromise: Promise<void> | null = null;
  let disposed = false;
  const buses = new Map<Bus, GainNodeLike>();
  const volumes: Record<Bus, number> = { ...DEFAULT_VOLUME };
  const listener: Listener = { x: 0, z: 0, height: 20, yaw: 0 };

  // ---- buffers: fetched and decoded on first use, cached, one warning per failure ----
  const buffers = new Map<string, Promise<BufferLike | null>>();
  const loadBuffer = (url: string): Promise<BufferLike | null> => {
    let p = buffers.get(url);
    if (!p) {
      p = (async () => {
        try {
          if (!ctx) return null;
          return await ctx.decodeAudioData(await fetchBytes(url));
        } catch (err) {
          console.warn(`audio: cannot load ${url}`, err);
          return null;
        }
      })();
      buffers.set(url, p);
    }
    return p;
  };
  const sfxUrl = (file: string): string => `${base}sfx/${file}`;

  const hostFor = (bus: Bus) => (): { ctx: ContextLike; out: NodeLike } | null =>
    ctx && !disposed ? { ctx, out: buses.get(bus)! } : null;

  const music = createMusicPlayer({
    host: hostFor('music'),
    tracks: options.tracks ?? MUSIC,
    load: (file) => (ctx ? loadBuffer(`${base}music/${file}`) : Promise.resolve(null)),
    random,
  });
  const ambienceFiles = options.ambienceFiles ?? AMBIENCE;
  const ambience = createAmbienceMixer({
    host: hostFor('ambience'),
    files: ambienceFiles,
    load: (file) => (ctx ? loadBuffer(`${base}ambience/${file}`) : Promise.resolve(null)),
    random,
  });

  // ---- sfx ----
  const limiters = new Map<string, VoiceLimiter>();
  const limiterFor = (def: SfxDef): VoiceLimiter => {
    const max = def.maxVoices ?? 3;
    const gap = def.minGapMs ?? 40;
    const key = `${max}/${gap}`;
    let l = limiters.get(key);
    if (!l) limiters.set(key, (l = new VoiceLimiter(max, gap)));
    return l;
  };
  const lastFile = new Map<string, number>();
  const pickFile = (id: string, files: readonly string[]): string => {
    if (files.length === 1) return files[0];
    let i = Math.floor(random() * files.length);
    if (i === lastFile.get(id)) i = (i + 1) % files.length;
    lastFile.set(id, i);
    return files[i];
  };

  const playSfx = (id: SfxId, opts: SfxOptions): void => {
    if (!ctx || disposed) return;
    const def: SfxDef = SFX[id];
    const limiter = limiterFor(def);
    if (!limiter.allow(id, now())) return;
    const file = pickFile(id, def.files);

    let gainValue = (def.volume ?? 1) * (opts.volume ?? 1);
    let pan: number | null = null;
    if (opts.x !== undefined && opts.z !== undefined) {
      const s = spatialize(listener, opts.x, opts.z);
      gainValue *= s.gain;
      pan = s.pan;
    }
    if (gainValue <= 0.001) {
      limiter.release(id);
      return;
    }
    const jitter = def.pitchJitter ?? 0.04;
    const rate = (opts.pitch ?? 1) * (1 + (random() * 2 - 1) * jitter);

    void loadBuffer(sfxUrl(file)).then((buffer) => {
      const c = ctx;
      if (!buffer || !c || disposed) {
        limiter.release(id);
        return;
      }
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      const gain = c.createGain();
      gain.gain.value = gainValue;
      src.connect(gain);
      let tail: NodeLike = gain;
      let panner: NodeLike | null = null;
      if (pan !== null) {
        const p = c.createStereoPanner();
        p.pan.value = pan;
        gain.connect(p);
        panner = tail = p;
      }
      tail.connect(buses.get(def.bus ?? 'sfx')!);
      src.onended = () => {
        limiter.release(id);
        src.disconnect();
        gain.disconnect();
        panner?.disconnect();
      };
      src.start();
    });
  };

  const applyVolume = (bus: Bus): void => {
    const node = buses.get(bus);
    if (!node || !ctx) return;
    const t = ctx.currentTime;
    node.gain.cancelScheduledValues(t);
    node.gain.setValueAtTime(node.gain.value, t);
    node.gain.linearRampToValueAtTime(sliderToGain(volumes[bus]), t + VOLUME_RAMP_S);
  };

  const onVisibility = (): void => {
    if (!ctx || !visibility) return;
    void (visibility.hidden ? ctx.suspend() : ctx.resume()).catch(() => undefined);
  };

  const preloadUi = (): void => {
    for (const id of Object.keys(SFX) as SfxId[]) {
      if (id.startsWith('ui.')) for (const f of SFX[id].files) void loadBuffer(sfxUrl(f));
    }
  };

  return {
    music,
    ambience,
    unlock() {
      if (disposed) return Promise.resolve();
      if (unlockPromise) {
        // A first attempt outside a real gesture can leave the context suspended: retry.
        return unlockPromise.then(async () => {
          if (!ctx || disposed || ctx.state === 'running' || visibility?.hidden) return;
          try {
            await ctx.resume();
          } catch (err) {
            console.warn('audio: cannot start the audio context', err);
          }
        });
      }
      unlockPromise = (async () => {
        const c = createContext();
        ctx = c;
        const master = c.createGain();
        master.gain.value = sliderToGain(volumes.master);
        // Safety limiter only: assets sit near -3 dBFS, so it must stay out of the way until peaks.
        const limiter = c.createDynamicsCompressor();
        limiter.threshold.value = -3;
        limiter.knee.value = 6;
        limiter.ratio.value = 4;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.25;
        master.connect(limiter);
        limiter.connect(c.destination);
        buses.set('master', master);
        for (const b of BUSES) {
          const g = c.createGain();
          g.gain.value = sliderToGain(volumes[b]);
          g.connect(master);
          buses.set(b, g);
        }
        visibility?.addEventListener('visibilitychange', onVisibility);
        try {
          await c.resume();
        } catch (err) {
          console.warn('audio: cannot start the audio context', err);
        }
        if (visibility?.hidden) void c.suspend();
        preloadUi();
        music.attach();
      })();
      return unlockPromise;
    },
    sfx(id, opts = {}) {
      playSfx(id, opts);
    },
    ui(id) {
      playSfx(`ui.${id}`, {});
    },
    setVolume(bus, v01) {
      volumes[bus] = Math.min(1, Math.max(0, v01));
      applyVolume(bus);
    },
    setListener(x, z, height, yaw = 0) {
      listener.x = x;
      listener.z = z;
      listener.height = height;
      listener.yaw = yaw;
    },
    update(dt) {
      if (!ctx || disposed) return;
      ambience.update(dt);
      music.update(dt);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      visibility?.removeEventListener('visibilitychange', onVisibility);
      const c = ctx;
      ctx = null;
      void c?.close().catch(() => undefined);
    },
  };
}
