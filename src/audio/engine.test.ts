import { afterEach, describe, expect, it, vi } from 'vitest';
import { SFX } from '../content/sfx';
import type { MusicTrack } from '../content/music';
import { createAudioEngine, type EngineOptions, type VisibilitySource } from './engine';
import { FakeContext, FakeGain, FakeSource, flush } from './fakes';
import { sliderToGain } from './mixer';

function setup(extra: EngineOptions = {}) {
  const ctx = new FakeContext();
  let created = 0;
  const fetched: string[] = [];
  let clock = 0;
  const engine = createAudioEngine('./assets/audio', {
    createContext: () => (created++, ctx),
    fetchBytes: async (url) => {
      fetched.push(url);
      return new Uint8Array([url.includes('bad') ? 0xff : 1]).buffer;
    },
    random: () => 0.5,
    now: () => clock,
    visibility: null,
    ...extra,
  });
  return { ctx, engine, fetched, created: () => created, advance: (ms: number) => (clock += ms) };
}

/** Bus gain nodes in creation order: master, music, ambience, sfx, ui. */
const busOf = (ctx: FakeContext, name: 'master' | 'music' | 'ambience' | 'sfx' | 'ui'): FakeGain =>
  ctx.gains[['master', 'music', 'ambience', 'sfx', 'ui'].indexOf(name)];

afterEach(() => vi.restoreAllMocks());

describe('audio engine: unlock', () => {
  it('creates nothing and drops sounds before unlock', async () => {
    const { ctx, engine, fetched, created } = setup();
    engine.sfx('build.place');
    engine.ui('click');
    engine.music.play();
    engine.update(1);
    await flush();
    expect(created()).toBe(0);
    expect(ctx.sources).toHaveLength(0);
    expect(fetched).toEqual([]);
  });

  it('unlock creates one running context, is idempotent, and preloads ui.*', async () => {
    const { ctx, engine, fetched, created } = setup();
    await Promise.all([engine.unlock(), engine.unlock()]);
    await engine.unlock();
    await flush();
    expect(created()).toBe(1);
    expect(ctx.state).toBe('running');
    const uiFiles = Object.entries(SFX)
      .filter(([id]) => id.startsWith('ui.'))
      .flatMap(([, d]) => d.files);
    expect(fetched.sort()).toEqual(uiFiles.map((f) => `./assets/audio/sfx/${f}`).sort());
  });

  it('sets the master compressor to gentle limiter values', async () => {
    const { ctx, engine } = setup();
    await engine.unlock();
    const c = ctx.compressors[0];
    expect([c.threshold.value, c.knee.value, c.ratio.value, c.attack.value]).toEqual([-3, 6, 4, 0.003]);
    expect(c.release.value).toBeGreaterThan(0.1);
  });

  it('retries resume on a later unlock when the first was not in a gesture', async () => {
    const { ctx, engine } = setup();
    let attempts = 0;
    ctx.resume = async () => {
      attempts++;
      if (attempts === 1) return; // suspended: autoplay policy
      ctx.state = 'running';
    };
    await engine.unlock();
    expect(ctx.state).toBe('suspended');
    await engine.unlock();
    expect(ctx.state).toBe('running');
    const n = attempts;
    await engine.unlock(); // already running: no more resume calls
    expect(attempts).toBe(n);
  });

  it('does not retry resume while the page is hidden', async () => {
    let hidden = false;
    const visibility: VisibilitySource = {
      get hidden() { return hidden; },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const { ctx, engine } = setup({ visibility });
    ctx.resume = async () => undefined;
    await engine.unlock();
    ctx.calls.length = 0;
    hidden = true;
    const resume = vi.spyOn(ctx, 'resume');
    await engine.unlock();
    expect(resume).not.toHaveBeenCalled();
  });

  it('wires master <- buses and a compressor before the destination', async () => {
    const { ctx, engine } = setup();
    await engine.unlock();
    const master = busOf(ctx, 'master');
    for (const b of ['music', 'ambience', 'sfx', 'ui'] as const) expect(busOf(ctx, b).outputs).toEqual([master]);
    expect(master.outputs).toEqual(ctx.compressors);
    expect(ctx.compressors[0].outputs).toEqual([ctx.destination]);
  });
});

describe('audio engine: sfx', () => {
  it('plays a decoded file through a source -> gain -> sfx bus chain', async () => {
    const { ctx, engine, fetched } = setup();
    await engine.unlock();
    engine.sfx('build.place');
    await flush();
    expect(fetched.some((u) => u.includes('impact-plate-medium'))).toBe(true);
    expect(ctx.sources).toHaveLength(1);
    const src = ctx.sources[0];
    expect(src.buffer).toEqual({ duration: 1 });
    expect(src.startArgs).not.toBeNull();
    const voice = src.outputs[0] as FakeGain;
    expect(voice.gain.value).toBeCloseTo(SFX['build.place'].volume, 10);
    expect(voice.outputs).toEqual([busOf(ctx, 'sfx')]);
    expect(src.playbackRate.value).toBeCloseTo(1, 10); // random() = 0.5 -> no jitter
  });

  it('routes ui sounds to the ui bus', async () => {
    const { ctx, engine } = setup();
    await engine.unlock();
    engine.ui('click');
    await flush();
    const voice = ctx.sources[0].outputs[0] as FakeGain;
    expect(voice.outputs).toEqual([busOf(ctx, 'ui')]);
  });

  it('applies jitter, pitch and volume options', async () => {
    const { ctx, engine } = setup({ random: () => 1 });
    await engine.unlock();
    engine.sfx('build.place', { pitch: 2, volume: 0.5 });
    await flush();
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(2 * 1.04, 10);
    expect((ctx.sources[0].outputs[0] as FakeGain).gain.value).toBeCloseTo(0.9 * 0.5, 10);
  });

  it('positional sounds get a panner; distant or high ones get quieter; far ones are dropped', async () => {
    const { ctx, engine, advance } = setup();
    await engine.unlock();
    engine.setListener(100, 100, 20, 0);
    engine.sfx('build.place', { x: 110, z: 100 });
    await flush();
    expect(ctx.panners).toHaveLength(1);
    expect(ctx.panners[0].pan.value).toBeGreaterThan(0);
    const near = (ctx.sources[0].outputs[0] as FakeGain).gain.value;
    expect(near).toBeCloseTo(0.9, 10);

    advance(100);
    engine.setListener(100, 100, 150, 0);
    engine.sfx('build.place', { x: 110, z: 100 });
    await flush();
    expect((ctx.sources[1].outputs[0] as FakeGain).gain.value).toBeCloseTo(0.9 * 0.35, 10);

    advance(100);
    engine.sfx('build.place', { x: 400, z: 100 });
    await flush();
    expect(ctx.sources).toHaveLength(2);
  });

  it('limits concurrent voices and spacing, and frees a voice when it ends', async () => {
    const { ctx, engine, advance } = setup();
    await engine.unlock();
    engine.sfx('build.place');
    engine.sfx('build.place'); // same instant: gap rejects
    advance(50);
    engine.sfx('build.place');
    advance(50);
    engine.sfx('build.place');
    advance(50);
    engine.sfx('build.place'); // 4th concurrent: rejected
    await flush();
    expect(ctx.sources).toHaveLength(3);
    (ctx.sources[0] as FakeSource).end();
    expect(ctx.sources[0].disconnected).toBe(true);
    advance(50);
    engine.sfx('build.place');
    await flush();
    expect(ctx.sources).toHaveLength(4);
  });

  it('warns once per file on a decode failure and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ctx, engine, advance } = setup();
    // Make the first chosen file undecodable.
    ctx.decodeAudioData = async () => {
      throw new Error('bad data');
    };
    await engine.unlock();
    await flush();
    warn.mockClear(); // preload of ui.* also fails: only count the explicit call below
    engine.sfx('notify.info'); // single-file def
    advance(300);
    engine.sfx('notify.info');
    await flush();
    expect(ctx.sources).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('bong-001.mp3');
    // The failed voice was released, so a later request is still allowed to try.
    advance(300);
    expect(() => engine.sfx('notify.info')).not.toThrow();
  });

  it('warns once when the file cannot be fetched', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { engine, advance } = setup({
      fetchBytes: async () => {
        throw new Error('HTTP 404');
      },
    });
    await engine.unlock();
    await flush();
    warn.mockClear();
    for (let i = 0; i < 3; i++) {
      engine.sfx('milestone');
      advance(1000);
      await flush();
    }
    // random() = 0.5 picks file 1, then file 2 (no immediate repeat), then file 1 again (cached).
    const urls = warn.mock.calls.map((c) => String(c[0]));
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => u.includes('/sfx/music-jingles/'))).toBe(true);
    expect(new Set(urls).size).toBe(2);
  });
});

describe('audio engine: volume and lifecycle', () => {
  it('maps slider values through the dB curve with a short ramp', async () => {
    const { ctx, engine } = setup();
    await engine.unlock();
    engine.setVolume('sfx', 0.5);
    const calls = busOf(ctx, 'sfx').gain.calls;
    const ramp = calls.find((c) => c[0] === 'ramp')!;
    expect(ramp[1]).toBeCloseTo(sliderToGain(0.5), 10);
    expect(ramp[2]).toBeCloseTo(0.03, 10);
    expect(calls.some((c) => c[0] === 'cancel')).toBe(true);
  });

  it('keeps a volume set before unlock', async () => {
    const { ctx, engine } = setup();
    engine.setVolume('master', 0.5);
    await engine.unlock();
    expect(busOf(ctx, 'master').gain.value).toBeCloseTo(0.1, 10);
  });

  it('suspends when hidden and resumes when visible (only once unlocked)', async () => {
    let hidden = false;
    let handler: (() => void) | null = null;
    const visibility: VisibilitySource = {
      get hidden() {
        return hidden;
      },
      addEventListener: (_t, cb) => void (handler = cb),
      removeEventListener: () => void (handler = null),
    };
    const { ctx, engine } = setup({ visibility });
    expect(handler).toBeNull(); // nothing registered before unlock
    await engine.unlock();
    ctx.calls.length = 0;
    hidden = true;
    handler!();
    hidden = false;
    handler!();
    await flush();
    expect(ctx.calls).toEqual(['suspend', 'resume']);
    engine.dispose();
    expect(handler).toBeNull();
  });

  it('dispose closes the context and silences later calls', async () => {
    const { ctx, engine } = setup();
    await engine.unlock();
    engine.dispose();
    engine.dispose();
    engine.sfx('build.place');
    await flush();
    expect(ctx.calls.filter((c) => c === 'close')).toHaveLength(1);
    expect(ctx.sources).toHaveLength(0);
  });
});

describe('audio engine: music and ambience wiring', () => {
  it('starts a music play() requested before unlock once unlocked, using the music bus', async () => {
    const tracks: MusicTrack[] = [{ id: 't', file: 't.mp3', title: 'T', author: 'A', mood: 'calm' }];
    const { ctx, engine, fetched } = setup({ tracks });
    engine.music.play();
    await engine.unlock();
    await flush();
    expect(fetched).toContain('./assets/audio/music/t.mp3');
    expect(engine.music.current?.id).toBe('t');
    expect((ctx.sources[ctx.sources.length - 1].outputs[0] as FakeGain).outputs).toEqual([busOf(ctx, 'music')]);
  });

  it('starts ambience layers from update() via the ambience bus', async () => {
    const { ctx, engine, fetched } = setup({ ambienceFiles: { traffic: 'traffic.mp3' } });
    engine.ambience.setScene({ height: 20, road: 1, nature: 0, water: 0, buildings: 0 });
    engine.update(0.1);
    await engine.unlock();
    engine.update(0.1);
    await flush();
    expect(fetched).toContain('./assets/audio/ambience/traffic.mp3');
    const src = ctx.sources[ctx.sources.length - 1];
    expect(src.loop).toBe(true);
    expect((src.outputs[0] as FakeGain).outputs).toEqual([busOf(ctx, 'ambience')]);
  });

  it('requests nothing when the content tables are empty', async () => {
    const { engine, fetched } = setup({ tracks: [], ambienceFiles: {} });
    await engine.unlock();
    await flush();
    const before = fetched.length;
    engine.music.play();
    engine.ambience.setScene({ height: 200, road: 1, nature: 1, water: 1, buildings: 1 });
    engine.update(1);
    await flush();
    expect(fetched.length).toBe(before);
  });
});
