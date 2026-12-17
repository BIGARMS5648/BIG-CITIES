import { describe, expect, test } from 'vitest';
import { FramePool, MAX_STEPS_PER_FRAME, STATS_INTERVAL_MS, createSimEndpoint } from './simEndpoint';
import type { FromSim } from './simHost';
import { Sim } from '../sim/sim';
import { hashWorld } from '../sim/hash';
import { FRAME_STRIDE } from '../sim/protocol';

const save = new Sim({ seed: 3, preset: 'plains', sandbox: false }).save();

function setup() {
  const out: FromSim[] = [];
  const transfers: Transferable[][] = [];
  let t = 1000;
  const ep = createSimEndpoint((m, tr) => { out.push(m); transfers.push(tr ?? []); }, () => t);
  const of = <K extends FromSim['k']>(k: K) => out.filter((m): m is Extract<FromSim, { k: K }> => m.k === k);
  const run = (ms: number, step = 10) => { for (let i = 0; i < ms / step; i++) { t += step; ep.tick(); } };
  return { ep, out, transfers, of, run, setNow: (v: number) => { t = v; } };
}

describe('FramePool', () => {
  test('take gives a view of the requested length', () => {
    const p = new FramePool(2);
    const a = p.take(3 * FRAME_STRIDE);
    expect(a.length).toBe(3 * FRAME_STRIDE);
    expect(p.take(0).length).toBe(0);
  });

  test('given buffers are reused when large enough', () => {
    const p = new FramePool(2);
    const a = p.take(16);
    p.give(a.buffer as ArrayBuffer);
    const b = p.take(8);
    expect(b.buffer).toBe(a.buffer);
    expect(b.length).toBe(8);
    p.give(b.buffer as ArrayBuffer);
    expect(p.take(32).buffer).not.toBe(a.buffer); // too small: allocate
  });

  test('ignores detached or empty buffers and keeps at most the capacity', () => {
    const p = new FramePool(2);
    const buf = new ArrayBuffer(64);
    structuredClone(buf, { transfer: [buf] }); // detach
    p.give(buf);
    p.give(new ArrayBuffer(0));
    expect(p.size).toBe(0);
    p.give(new ArrayBuffer(8)); p.give(new ArrayBuffer(16)); p.give(new ArrayBuffer(32));
    expect(p.size).toBe(2);
  });
});

describe('sim endpoint', () => {
  test('init posts ready with the world snapshot, stats and a first frame', () => {
    const { ep, out } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    expect(out.map((m) => m.k)).toEqual(['ready', 'frame']);
    const ready = out[0] as Extract<FromSim, { k: 'ready' }>;
    expect(ready.stats.tick).toBe(0);
    expect(ready.world.height.length).toBe(ep.sim!.world.height.length);
    expect(hashWorld(ep.sim!.world)).toBe(hashWorld(Sim.load(save).world));
  });

  test('a second init is a fatal error', () => {
    const { ep, of } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    ep.handle({ k: 'init', start: { load: save } });
    expect(of('fatal')).toHaveLength(1);
  });

  test('init failure posts fatal', () => {
    const { ep, of } = setup();
    ep.handle({ k: 'init', start: { load: { ...save, version: 42 } } });
    expect(of('fatal')[0].message).toMatch(/version/);
    expect(ep.sim).toBeNull();
  });

  test('requests before init get an error result', () => {
    const { ep, of } = setup();
    ep.handle({ k: 'cmd', id: 1, cmd: { t: 'speed', speed: 2 } });
    expect(of('result')).toEqual([{ k: 'result', id: 1, error: expect.stringMatching(/not initialized/) }]);
  });

  test('ticks at TICK_HZ x speed with frames after each stepping batch and stats 4x per second', () => {
    const { ep, of, run } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    run(1000);
    expect(ep.sim!.clock.tick).toBe(20);
    expect(of('frame').at(-1)!.frame.tick).toBe(20);
    expect(of('frame')).toHaveLength(1 + 20);
    expect(of('stats')).toHaveLength(1000 / STATS_INTERVAL_MS);
    expect(of('stats').at(-1)!.stats.tick).toBe(20);
  });

  test('a command posts a frame at once, so vehicles a road edit removed while paused disappear', () => {
    const { ep, of } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    ep.handle({ k: 'cmd', id: 1, cmd: { t: 'speed', speed: 0 } });
    expect(of('frame')).toHaveLength(2);
    expect(of('frame')[1].frame.tick).toBe(of('frame')[0].frame.tick); // same tick: shown as is (alpha 1)
    ep.handle({ k: 'cmd', id: 2, cmd: { t: 'speed', speed: 'bad' as never } }); // a refused command: no frame needed
  });

  test('speed change alters steps per second', () => {
    const rate = (speed: 0 | 1 | 2 | 3) => {
      const { ep, run } = setup();
      ep.handle({ k: 'init', start: { load: save } });
      ep.handle({ k: 'cmd', id: 1, cmd: { t: 'speed', speed } });
      run(1000);
      return ep.sim!.clock.tick;
    };
    expect([rate(0), rate(1), rate(2), rate(3)]).toEqual([0, 20, 40, 80]);
  });

  test('a long stall runs at most MAX_STEPS_PER_FRAME steps and drops the rest', () => {
    const { ep, run, setNow } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    setNow(1000 + 30_000);
    ep.tick();
    expect(ep.sim!.clock.tick).toBe(MAX_STEPS_PER_FRAME);
    run(50, 50);
    expect(ep.sim!.clock.tick).toBe(MAX_STEPS_PER_FRAME + 1);
  });

  test('a command flushes its delta and events, then stats, then a frame, then the result', () => {
    const { ep, out } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    out.length = 0;
    const sim = ep.sim!;
    const apply = sim.apply.bind(sim);
    sim.apply = (c) => { sim.rec.setLayer('zone', 7, 1); sim.emit({ t: 'money', delta: -1 }); return apply(c); };
    ep.handle({ k: 'cmd', id: 9, cmd: { t: 'speed', speed: 2 } });
    expect(out.map((m) => m.k)).toEqual(['delta', 'events', 'stats', 'frame', 'result']);
    expect(out.at(-1)).toEqual({ k: 'result', id: 9, value: { ok: true } });
  });

  test('deltas of the steps in one batch are merged into one message', () => {
    const { ep, of, run } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    const sim = ep.sim!;
    const step = sim.step.bind(sim);
    sim.step = () => { step(); sim.rec.setLayer('zone', sim.clock.tick, 1); };
    run(150, 150); // 3 steps in one loop iteration
    expect(of('delta')).toHaveLength(1);
    expect(Array.from(of('delta')[0].delta.layers![0].idx)).toEqual([1, 2, 3]);
  });

  test('preview and query reply by id without mutating', () => {
    const { ep, of } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    const h = ep.sim!.hash();
    ep.handle({ k: 'preview', id: 4, cmd: { t: 'speed', speed: 0 } });
    ep.handle({ k: 'query', id: 5, q: { q: 'hash' } });
    ep.handle({ k: 'query', id: 6, q: { q: 'bogus' } as never });
    expect(of('result')).toEqual([
      { k: 'result', id: 4, value: { ok: true } },
      { k: 'result', id: 5, value: h },
      { k: 'result', id: 6, error: expect.stringMatching(/unknown query/i) },
    ]);
    expect(ep.sim!.speed).toBe(1);
  });

  test('a throwing step posts fatal once and stops the loop', () => {
    const { ep, of, run } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    ep.sim!.step = () => { throw new Error('boom'); };
    run(200);
    expect(of('fatal')).toEqual([{ k: 'fatal', message: 'boom' }]);
    ep.handle({ k: 'cmd', id: 1, cmd: { t: 'speed', speed: 1 } });
    expect(of('result')[0]).toEqual({ k: 'result', id: 1, error: expect.stringMatching(/stopped/) });
  });

  test('recycled frame buffers go back to the pool', () => {
    const { ep } = setup();
    ep.handle({ k: 'init', start: { load: save } });
    ep.handle({ k: 'recycle', buf: new ArrayBuffer(FRAME_STRIDE * 4 * 10) });
    expect(ep.poolSize).toBe(1);
  });
});
