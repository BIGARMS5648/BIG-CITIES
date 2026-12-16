import type { MusicMood, MusicTrack } from '../content/music';
import type { BufferLike, ContextLike, GainNodeLike, NodeLike, SourceNodeLike } from './webaudio';

export interface MusicPlayer {
  /** Starts the shuffled playlist, or continues the paused track where it stopped. */
  play(): void;
  pause(): void;
  /** Skips to the next track with a crossfade. */
  next(): void;
  /** Prefers tracks of this mood from the next track on; falls back to all tracks. */
  setMood(m: MusicMood): void;
  readonly current: MusicTrack | null;
}

export const CROSSFADE_SECONDS = 2;
const RESUME_FADE_SECONDS = 0.3;

/** Shuffled order of `tracks` that never starts with `avoidFirst` (when there is a choice). */
export function shufflePlaylist<T extends { id: string }>(
  tracks: readonly T[],
  random: () => number,
  avoidFirstId: string | null,
): T[] {
  const a = tracks.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  if (a.length > 1 && a[0].id === avoidFirstId) [a[0], a[1]] = [a[1], a[0]];
  return a;
}

export interface MusicDeps {
  host(): { ctx: ContextLike; out: NodeLike } | null;
  tracks: readonly MusicTrack[];
  load(file: string): Promise<BufferLike | null>;
  random(): number;
}

export interface MusicController extends MusicPlayer {
  /** Advances playback time; starts the crossfade shortly before a track ends. */
  update(dt: number): void;
  /** Called once the audio context exists, so a `play()` made earlier takes effect. */
  attach(): void;
}

interface Playing {
  track: MusicTrack;
  src: SourceNodeLike;
  gain: GainNodeLike;
  duration: number;
  /** Real buffer length (`duration` is set to Infinity once the next track was requested). */
  length: number;
  elapsed: number;
}

function equalPowerCurve(fadeIn: boolean, scale = 1): Float32Array {
  const n = 64;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    c[i] = scale * (fadeIn ? Math.sin((t * Math.PI) / 2) : Math.cos((t * Math.PI) / 2));
  }
  c[fadeIn ? 0 : n - 1] = 0; // exact silence at the quiet end
  return c;
}

export function createMusicPlayer(deps: MusicDeps): MusicController {
  let wanted = false;
  let mood: MusicMood | null = null;
  let queue: MusicTrack[] = [];
  let lastId: string | null = null;
  let playing: Playing | null = null;
  let token = 0; // invalidates loads that finished after a newer request

  const candidates = (): readonly MusicTrack[] => {
    if (mood) {
      const m = deps.tracks.filter((t) => t.mood === mood);
      if (m.length > 0) return m;
    }
    return deps.tracks;
  };

  const pickNext = (): MusicTrack | null => {
    if (deps.tracks.length === 0) return null;
    if (queue.length === 0) queue = shufflePlaylist(candidates(), deps.random, lastId);
    const t = queue.shift() ?? null;
    if (t) lastId = t.id;
    return t;
  };

  const fadeOut = (p: Playing, ctx: ContextLike, seconds: number): void => {
    const now = ctx.currentTime;
    p.src.onended = null;
    // Anchor at the level reached so far, so cutting a fade-in short does not jump.
    const param = p.gain.gain;
    const level = param.value;
    if (param.cancelAndHoldAtTime) {
      param.cancelAndHoldAtTime(now);
    } else {
      param.cancelScheduledValues(now);
      param.setValueAtTime(level, now);
    }
    param.setValueCurveAtTime(equalPowerCurve(false, level), now, seconds);
    p.src.stop(now + seconds + 0.05);
    p.src.onended = () => {
      p.src.disconnect();
      p.gain.disconnect();
    };
  };

  let failures = 0; // consecutive tracks that failed to load
  let resumeAt: { track: MusicTrack; offset: number } | null = null;

  const start = (track: MusicTrack, offset = 0, fadeSeconds = CROSSFADE_SECONDS): void => {
    const my = ++token;
    void deps.load(track.file).then((buffer) => {
      const host = deps.host();
      if (my !== token || !host || !wanted) return;
      if (!buffer) {
        // Skip a broken track, but give up once every track has failed in a row.
        if (++failures < deps.tracks.length) advance();
        return;
      }
      failures = 0;
      const { ctx, out } = host;
      const gain = ctx.createGain();
      gain.gain.setValueCurveAtTime(equalPowerCurve(true), ctx.currentTime, fadeSeconds);
      gain.connect(out);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      const p: Playing = { track, src, gain, duration: buffer.duration, length: buffer.duration, elapsed: offset };
      src.onended = () => {
        if (playing === p) advance();
      };
      if (playing) fadeOut(playing, ctx, CROSSFADE_SECONDS);
      src.start(0, offset);
      playing = p;
    });
  };

  const advance = (): void => {
    if (!deps.host()) return; // before unlock: `attach` starts it later
    const t = pickNext();
    if (t) start(t);
  };

  const begin = (): void => {
    if (playing || !deps.host()) return;
    if (resumeAt) {
      const r = resumeAt;
      resumeAt = null;
      start(r.track, r.offset, RESUME_FADE_SECONDS);
    } else {
      advance();
    }
  };

  return {
    get current() {
      return playing?.track ?? null;
    },
    play() {
      wanted = true;
      failures = 0;
      begin();
    },
    pause() {
      wanted = false;
      token++;
      const host = deps.host();
      if (playing && host) {
        fadeOut(playing, host.ctx, RESUME_FADE_SECONDS);
        resumeAt = { track: playing.track, offset: Math.min(playing.elapsed, Math.max(0, playing.length - 0.1)) };
      }
      playing = null;
    },
    next() {
      wanted = true;
      resumeAt = null;
      failures = 0;
      advance();
    },
    setMood(m) {
      if (m === mood) return;
      mood = m;
      queue = [];
    },
    update(dt) {
      if (!playing) return;
      playing.elapsed += dt;
      if (playing.elapsed >= playing.duration - CROSSFADE_SECONDS) {
        // Mark as consumed so we only advance once per track.
        playing.duration = Infinity;
        advance();
      }
    },
    attach() {
      if (wanted) begin();
    },
  };
}
