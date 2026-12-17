import { afterEach, describe, expect, test, vi } from 'vitest';
import { PortHost, type HostPort } from './workerHost';
import { InlineHost } from './inlineHost';
import { createSimEndpoint, type SimEndpoint } from './simEndpoint';
import { createSimHost, type FromSim, type ToSim } from './simHost';
import { Sim } from '../sim/sim';
import { hashWorld } from '../sim/hash';
import { FRAME_STRIDE, type FrameSnapshot, type StatsSnapshot } from '../sim/protocol';

const opts = { seed: 4, preset: 'plains' as const, sandbox: true };
const save = new Sim(opts).save();
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Two message handlers wired back-to-back like a MessagePort pair: asynchronous delivery and
 * structured cloning with transfer (so a transferred buffer is detached on the sending side).
 */
function portPair() {
  let onMsg: ((m: FromSim) => void) | null = null;
  let onErr: ((message: string) => void) | null = null;
  let closed = false;
  const toHost: ToSim[] = [];
  let endpoint: SimEndpoint | null = null;
  const hostPort: HostPort = {
    post(m, transfer) {
      const c = structuredClone(m, { transfer: transfer ?? [] });
      toHost.push(c);
      queueMicrotask(() => { if (!closed) endpoint?.handle(c); });
    },
    listen(m, e) { onMsg = m; onErr = e; },
    close() { closed = true; },
  };
  const post = (m: FromSim, transfer?: Transferable[]) => {
    const c = structuredClone(m, { transfer: transfer ?? [] });
    queueMicrotask(() => { if (!closed) onMsg?.(c); });
  };
  return {
    hostPort, post, sent: toHost,
    attach(ep: SimEndpoint) { endpoint = ep; },
    fail(message: string) { onErr?.(message); },
    get closed() { return closed; },
  };
}

function connected(start: ConstructorParameters<typeof PortHost>[1] = { load: save }) {
  let simNow = 0, hostNow = 0;
  const pair = portPair();
  const ep = createSimEndpoint(pair.post, () => simNow);
  pair.attach(ep);
  const host = new PortHost(pair.hostPort, start, () => hostNow);
  const run = async (ms: number, step = 10) => {
    for (let i = 0; i < ms / step; i++) { simNow += step; hostNow += step; ep.tick(); }
    await settle();
  };
  return { pair, ep, host, run };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('PortHost over a fake port pair', () => {
  test('ready builds the mirror world from the snapshot', async () => {
    const { host, ep } = connected();
    const world = await host.ready;
    expect(hashWorld(world)).toBe(hashWorld(ep.sim!.world));
    expect(ep.sim!.hash().startsWith(hashWorld(world))).toBe(true);
    expect(host.lastStats()?.tick).toBe(0);
    expect(host.frames().cur?.tick).toBe(0);
  });

  test('send, preview and query resolve by id', async () => {
    const { host, ep } = connected();
    await host.ready;
    const [a, b, c, d] = await Promise.all([
      host.preview({ t: 'speed', speed: 3 }),
      host.send({ t: 'speed', speed: 2 }),
      host.send({ t: 'undo' }),
      host.query({ q: 'hash' }),
    ]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(c).toEqual({ ok: false, reason: 'err.undo.empty' }); // nothing to undo yet
    expect(d).toBe(ep.sim!.hash());
    expect(ep.sim!.speed).toBe(2);
    const saved = await host.query({ q: 'save', name: 'n' });
    expect(saved.meta.name).toBe('n');
  });

  test('a failing query rejects with an Error', async () => {
    const { host } = connected();
    await host.ready;
    await expect(host.query({ q: 'nope' } as never)).rejects.toThrow(/unknown query/i);
  });

  test('frames and stats arrive while the endpoint ticks', async () => {
    const { host, run } = connected();
    await host.ready;
    const frames: number[] = [], stats: StatsSnapshot[] = [];
    host.on('frame', (f) => frames.push(f.tick));
    const off = host.on('stats', (s) => stats.push(s));
    await run(1000);
    expect(frames.at(-1)).toBe(20);
    expect(frames).toEqual([...frames].sort((x, y) => x - y));
    expect(stats.map((s) => s.tick)).toEqual([5, 10, 15, 20]);
    off();
    await run(500);
    expect(stats).toHaveLength(4);
    expect(host.lastStats()?.tick).toBe(30);
  });

  test('speed change alters steps per second', async () => {
    const { host, ep, run } = connected();
    await host.ready;
    await host.send({ t: 'speed', speed: 3 });
    await run(1000);
    expect(ep.sim!.clock.tick).toBe(80);
    await host.send({ t: 'speed', speed: 0 });
    await run(1000);
    expect(ep.sim!.clock.tick).toBe(80);
  });

  test('deltas reach the mirror before delta listeners run, and the hashes match', async () => {
    const { host, ep, run } = connected();
    const world = await host.ready;
    const sim = ep.sim!;
    const step = sim.step.bind(sim);
    sim.step = () => { step(); sim.rec.setLayer('zone', 100 + sim.clock.tick, 1 + (sim.clock.tick % 6)); };
    const seen: boolean[] = [];
    host.on('delta', (d) => { seen.push(d.layers![0].idx.every((i) => world.zone[i] !== 0)); });
    await run(500);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    expect(hashWorld(world)).toBe(hashWorld(sim.world));
    expect(sim.hash().startsWith(hashWorld(world))).toBe(true);
  });

  test('events are forwarded in order', async () => {
    const { host, ep, run } = connected();
    await host.ready;
    const got: unknown[] = [];
    host.on('events', (e) => got.push(...e));
    ep.sim!.emit({ t: 'milestone', n: 1 });
    ep.sim!.emit({ t: 'money', delta: 5 });
    await run(50);
    expect(got).toEqual([{ t: 'milestone', n: 1 }, { t: 'money', delta: 5 }]);
  });

  test('a throwing listener does not stop the others', async () => {
    const { host, run } = connected();
    await host.ready;
    const errors: unknown[] = [];
    const orig = globalThis.queueMicrotask;
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((cb) => orig(() => { try { cb(); } catch (e) { errors.push(e); } }));
    let n = 0;
    host.on('frame', () => { throw new Error('listener bug'); });
    host.on('frame', () => { n++; });
    await run(100);
    expect(n).toBeGreaterThan(0);
    expect(errors.length).toBe(n);
  });

  test('pending promises reject on dispose and later calls reject at once', async () => {
    const { host, pair } = connected();
    await host.ready;
    const p = host.send({ t: 'speed', speed: 2 }); // not answered yet: delivery is async
    const q = host.query({ q: 'hash' });
    host.dispose();
    await expect(p).rejects.toThrow(/disposed/);
    await expect(q).rejects.toThrow(/disposed/);
    await expect(host.preview({ t: 'undo' })).rejects.toThrow(/disposed/);
    expect(pair.closed).toBe(true);
    host.dispose(); // idempotent
  });

  test('a port error emits fatal and rejects everything pending', async () => {
    const { host, pair } = connected();
    await host.ready;
    const fatal: string[] = [];
    host.on('fatal', (e) => fatal.push(e.message));
    const p = host.send({ t: 'speed', speed: 2 });
    pair.fail('worker crashed');
    await expect(p).rejects.toThrow(/worker crashed/);
    expect(fatal).toEqual(['worker crashed']);
    await expect(host.send({ t: 'undo' })).rejects.toThrow(/worker crashed/);
    pair.fail('again');
    expect(fatal).toHaveLength(1);
  });

  test('a fatal message from the endpoint is reported the same way', async () => {
    const { host, ep, run } = connected();
    await host.ready;
    const fatal: string[] = [];
    host.on('fatal', (e) => fatal.push(e.message));
    ep.sim!.step = () => { throw new Error('step failed'); };
    await run(100);
    expect(fatal).toEqual(['step failed']);
  });

  test('ready rejects when the start fails', async () => {
    const { host } = connected({ load: { ...save, version: 0 } });
    await expect(host.ready).rejects.toThrow(/version/);
  });

  test('the host returns dropped frame buffers to the endpoint', async () => {
    const pair = portPair();
    const host = new PortHost(pair.hostPort, { load: save }, () => 0);
    const frame = (tick: number): FrameSnapshot => ({ tick, count: 1, data: new Float32Array(FRAME_STRIDE) });
    for (let i = 1; i <= 3; i++) {
      const f = frame(i);
      pair.post({ k: 'frame', frame: f, mul: 1 }, [f.data.buffer]);
    }
    await settle();
    const recycled = pair.sent.filter((m) => m.k === 'recycle');
    expect(recycled).toHaveLength(1);
    expect(host.frames().prev?.tick).toBe(2);
    expect(host.frames().cur?.tick).toBe(3);
    host.dispose();
  });

  test('frameAlpha follows frame arrival times', async () => {
    let now = 0;
    const pair = portPair();
    const host = new PortHost(pair.hostPort, { load: save }, () => now);
    const empty = (tick: number): FrameSnapshot => ({ tick, count: 0, data: new Float32Array(0) });
    pair.post({ k: 'frame', frame: empty(1), mul: 1 });
    await settle();
    now = 50;
    pair.post({ k: 'frame', frame: empty(2), mul: 1 });
    await settle();
    expect(host.frameAlpha()).toBe(0);
    expect(host.frameAlpha(75)).toBeCloseTo(0.5);
    now = 1000;
    pair.post({ k: 'frame', frame: empty(6), mul: 1 }); // after a stall that spans several ticks: snap
    await settle();
    expect(host.frameAlpha()).toBe(1);
    host.dispose();
  });
});

describe('InlineHost', () => {
  test('InlineHost delivers a frame and stats after stepping', async () => {
    const { host } = await createSimHost({ load: save }, 'inline');
    const frames: FrameSnapshot[] = [], stats: StatsSnapshot[] = [];
    host.on('frame', (f) => frames.push(f));
    host.on('stats', (s) => stats.push(s));
    expect(await host.send({ t: 'speed', speed: 1 })).toEqual({ ok: true });
    for (let i = 0; i < 20; i++) host.pump(16);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.at(-1)!.tick).toBeGreaterThanOrEqual(1);
    expect(stats.at(-1)!.tick).toBeGreaterThanOrEqual(1);
    host.dispose();
  });

  test('pump drives ticks by the given real time and speed', async () => {
    const host = new InlineHost({ load: save });
    await host.ready;
    for (let i = 0; i < 100; i++) host.pump(10);
    expect(await host.query({ q: 'hash' })).toBe((() => { const s = Sim.load(save); for (let i = 0; i < 20; i++) s.step(); return s.hash(); })());
    await host.send({ t: 'speed', speed: 2 });
    for (let i = 0; i < 100; i++) host.pump(10);
    expect(host.lastStats()?.tick).toBe(60);
    host.pump(60_000); // a long stall is capped
    expect(host.frames().cur?.tick).toBe(68);
    host.dispose();
  });

  test('a new game starts from seed and preset', async () => {
    const { host, world } = await createSimHost(opts, 'inline');
    expect(hashWorld(world)).toBe(hashWorld(Sim.load(save).world));
    expect(world.seed).toBe(4);
    host.dispose();
  });

  test('worker mode falls back to inline with one warning when Worker cannot be constructed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { host, world } = await createSimHost({ load: save }, 'worker');
    expect(host).toBeInstanceOf(InlineHost);
    expect(hashWorld(world)).toBe(hashWorld(Sim.load(save).world));
    expect(warn).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  test('createSimHost rejects and cleans up when the save is bad', async () => {
    await expect(createSimHost({ load: { ...save, state: { nope: 1 } } }, 'inline')).rejects.toThrow(/corrupt/i);
  });
});
