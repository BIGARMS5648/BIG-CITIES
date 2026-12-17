import { Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { SimHost } from '../host/simHost';
import type { Renderer } from '../render/renderer';
import type { AudioEngine } from '../audio/engine';
import type { StatsSnapshot } from '../sim/protocol';
import type { World } from '../sim/world';
import { createGame, trackSpeed, watchTabVisibility, type GameDeps } from './game';

type Listener = (e?: unknown) => void;

function fakeTarget() {
  const map = new Map<string, Set<Listener>>();
  return {
    addEventListener: (type: string, cb: Listener) => { (map.get(type) ?? map.set(type, new Set()).get(type)!).add(cb); },
    removeEventListener: (type: string, cb: Listener) => { map.get(type)?.delete(cb); },
    fire: (type: string) => { for (const cb of [...(map.get(type) ?? [])]) cb({ type }); },
    count: (type: string) => map.get(type)?.size ?? 0,
  };
}

function fakeWin() {
  let next = 1;
  const pending = new Map<number, (t: number) => void>();
  const target = fakeTarget();
  return {
    ...target,
    requestAnimationFrame: (cb: (t: number) => void) => { pending.set(next, cb); return next++; },
    cancelAnimationFrame: (id: number) => { pending.delete(id); },
    run(t: number) { const cbs = [...pending.values()]; pending.clear(); for (const cb of cbs) cb(t); },
    pendingCount: () => pending.size,
    __ready: undefined as boolean | undefined,
    __stats: undefined as unknown,
    __game: undefined as unknown,
  };
}

function setup(over: Partial<GameDeps> = {}) {
  const log: string[] = [];
  const win = fakeWin();
  const doc = { ...fakeTarget(), baseURI: 'https://example.test/some/deep/path/index.html?x=1', visibilityState: 'visible', defaultView: win };
  const canvas = { ownerDocument: doc } as unknown as HTMLCanvasElement;
  const hostListeners: Record<string, (...a: never[]) => void> = {};
  const host = {
    pump: vi.fn((ms: number) => { log.push(`pump:${ms.toFixed(0)}`); }),
    frameAlpha: vi.fn(() => { log.push('alpha'); return 0.25; }),
    on: vi.fn((k: string, cb: (...a: never[]) => void) => { hostListeners[k] = cb; return () => { delete hostListeners[k]; }; }),
    send: vi.fn(async () => ({ ok: true })),
    lastStats: vi.fn((): StatsSnapshot | null => null),
    dispose: vi.fn(),
  };
  const contextCbs: Array<(lost: boolean) => void> = [];
  const renderer = {
    camera: { view: { target: new Vector3(10, 0, 20), distance: 50, yaw: 0.5, pitch: 0.8 }, target: new Vector3(), distance: 50, yaw: 0, pitch: 0.8 },
    update: vi.fn(() => { log.push('r.update'); }),
    render: vi.fn(() => { log.push('r.render'); }),
    getStats: vi.fn(() => ({ drawCalls: 1, triangles: 2, fps: 60 })),
    applyDelta: vi.fn(),
    setQuality: vi.fn(),
    onContextChange: vi.fn((cb: (lost: boolean) => void) => { contextCbs.push(cb); return () => { contextCbs.length = 0; }; }),
    pickPoint: vi.fn(), rayAt: vi.fn(),
    dispose: vi.fn(),
  };
  const audio = {
    unlock: vi.fn(async () => {}),
    update: vi.fn(() => { log.push('audio.update'); }),
    setListener: vi.fn(() => { log.push('audio.listener'); }),
    dispose: vi.fn(),
  };
  const detachControls = vi.fn();
  const createAudio = vi.fn((_url: string) => audio as unknown as AudioEngine);
  const deps: GameDeps = {
    createSimHost: vi.fn(async () => ({ host: host as unknown as SimHost, world: { tag: 'world' } as unknown as World })),
    createRenderer: vi.fn(() => renderer as unknown as Renderer),
    createAudio,
    attachControls: vi.fn(() => detachControls),
    placeCamera: vi.fn(() => ({ target: new Vector3(), distance: 1, yaw: 0, pitch: 1 })),
    win: win as unknown as Window,
    ...over,
  };
  const assets = { load: vi.fn(async () => {}) };
  const make = () => createGame(
    { canvas, ui: {} as HTMLElement, assets: assets as never, start: { seed: 1, preset: 'valley', sandbox: false }, quality: 'low' },
    deps,
  );
  return { win, doc, host, hostListeners, renderer, audio, detachControls, createAudio, deps, assets, log, make, contextCbs };
}

describe('createGame', () => {
  it('runs each frame in order: pump, alpha, onFrame callbacks, update, render, audio', async () => {
    const s = setup();
    const game = await s.make();
    game.onFrame((dt, alpha) => s.log.push(`cb:${dt.toFixed(3)}:${alpha}`));
    s.win.run(1000);
    expect(s.log).toEqual(['pump:17', 'alpha', 'cb:0.017:0.25', 'r.update', 'r.render', 'audio.update', 'audio.listener']);
    expect(s.renderer.update).toHaveBeenCalledWith(expect.closeTo(1 / 60, 6), 0.25);
    s.win.run(1016);
    expect(s.host.pump).toHaveBeenLastCalledWith(expect.closeTo(16, 6));
  });

  it('places the audio listener at the camera eye with its yaw', async () => {
    const s = setup();
    await s.make();
    s.win.run(1000);
    const [x, z, h, yaw] = s.audio.setListener.mock.calls[0] as unknown as number[];
    const { distance, pitch } = s.renderer.camera.view;
    expect(x).toBeCloseTo(10 + Math.sin(0.5) * Math.cos(pitch) * distance, 5);
    expect(z).toBeCloseTo(20 + Math.cos(0.5) * Math.cos(pitch) * distance, 5);
    expect(h).toBeCloseTo(Math.sin(pitch) * distance, 5);
    expect(yaw).toBe(0.5);
  });

  it('loads the renderer kits and passes the quality, mode and start on', async () => {
    const s = setup();
    await s.make();
    expect(s.assets.load).toHaveBeenCalledOnce();
    expect(s.deps.createSimHost).toHaveBeenCalledWith({ seed: 1, preset: 'valley', sandbox: false }, undefined);
    expect(s.deps.createRenderer).toHaveBeenCalledWith(expect.anything(), s.assets, { tag: 'world' }, 'low');
  });

  it('forwards deltas to the renderer, and setQuality too', async () => {
    const s = setup();
    const game = await s.make();
    const d = { tag: 'delta' } as never;
    s.hostListeners.delta!(d);
    expect(s.renderer.applyDelta).toHaveBeenCalledWith(d);
    game.setQuality('ultra');
    expect(s.renderer.setQuality).toHaveBeenCalledWith('ultra');
  });

  it('publishes __game at once and __ready only after the first rendered frame', async () => {
    const s = setup();
    const game = await s.make();
    expect(s.win.__game).toBe(game);
    expect(s.win.__ready).toBeUndefined();
    s.win.run(1000);
    expect(s.win.__ready).toBe(true);
    expect(s.win.__stats).toEqual({ drawCalls: 1, triangles: 2, fps: 60 });
  });

  it('exposes host, world, renderer, audio, assets and the mode', async () => {
    const s = setup();
    const game = await s.make();
    game.host.pump(5); // `game.host` is a thin wrapper that forwards to the real host
    expect(s.host.pump).toHaveBeenCalledWith(5);
    expect(game.renderer).toBe(s.renderer);
    expect(game.audio).toBe(s.audio);
    expect(game.assets).toBe(s.assets);
    expect(game.world).toEqual({ tag: 'world' });
    expect(game.mode).toBe('worker');
  });

  it('the hidden-tab pause knows a pause sent through game.host just before hiding', async () => {
    const s = setup();
    s.host.lastStats.mockReturnValue({ speed: 1 } as StatsSnapshot); // stale: the pause is not in the stats yet
    const game = await s.make();
    void game.host.send({ t: 'speed', speed: 0 });
    s.doc.visibilityState = 'hidden';
    s.doc.fire('visibilitychange');
    s.doc.visibilityState = 'visible';
    s.doc.fire('visibilitychange');
    expect(s.host.send.mock.calls.map((c) => (c as unknown as [{ speed: number }])[0].speed)).toEqual([0]);
  });

  it('creates the audio engine from the page base URL (works under any sub-path)', async () => {
    const s = setup();
    await s.make();
    expect(s.createAudio).toHaveBeenCalledWith('https://example.test/some/deep/path/assets/audio/');
  });

  it('unlocks audio on the first pointerdown or keydown, once, and removes the listeners', async () => {
    const s = setup();
    await s.make();
    expect(s.win.count('pointerdown')).toBe(1);
    expect(s.win.count('keydown')).toBe(1);
    s.win.fire('keydown');
    s.win.fire('pointerdown');
    expect(s.audio.unlock).toHaveBeenCalledOnce();
    expect(s.win.count('pointerdown')).toBe(0);
    expect(s.win.count('keydown')).toBe(0);
  });

  it('onFrame can be unsubscribed', async () => {
    const s = setup();
    const game = await s.make();
    const cb = vi.fn();
    const off = game.onFrame(cb);
    s.win.run(1);
    off();
    s.win.run(17);
    expect(cb).toHaveBeenCalledOnce();
  });

  it('a fatal host event stops the loop, keeps the last image and tells onFatal listeners', async () => {
    const s = setup();
    const game = await s.make();
    const fatal = vi.fn();
    game.onFatal(fatal);
    s.win.run(1);
    s.hostListeners.fatal!({ message: 'worker crashed' } as never);
    expect(fatal).toHaveBeenCalledWith({ message: 'worker crashed' });
    expect(s.win.pendingCount()).toBe(0);
    const renders = s.renderer.render.mock.calls.length;
    s.win.run(17);
    expect(s.renderer.render.mock.calls.length).toBe(renders);
    expect(s.renderer.dispose).not.toHaveBeenCalled();
  });

  it('an exception inside a frame is reported as fatal instead of an uncaught error', async () => {
    const s = setup();
    s.renderer.render.mockImplementation(() => { throw new Error('boom'); });
    const game = await s.make();
    const fatal = vi.fn();
    game.onFatal(fatal);
    expect(() => s.win.run(1)).not.toThrow();
    expect(fatal).toHaveBeenCalledWith({ message: 'boom' });
    expect(s.win.pendingCount()).toBe(0);
  });

  it('pauses the loop while the WebGL context is lost and resumes when it is restored', async () => {
    const s = setup();
    await s.make();
    s.win.run(1);
    s.contextCbs[0]!(true);
    expect(s.win.pendingCount()).toBe(0);
    s.contextCbs[0]!(false);
    expect(s.win.pendingCount()).toBe(1);
  });

  it('dispose stops everything, disposes host, renderer and audio once, and is safe twice', async () => {
    const s = setup();
    const game = await s.make();
    s.win.run(1);
    game.dispose();
    game.dispose();
    expect(s.win.pendingCount()).toBe(0);
    expect(s.detachControls).toHaveBeenCalledOnce();
    expect(s.host.dispose).toHaveBeenCalledOnce();
    expect(s.renderer.dispose).toHaveBeenCalledOnce();
    expect(s.audio.dispose).toHaveBeenCalledOnce();
    expect(s.win.count('pointerdown')).toBe(0);
    expect(s.doc.count('visibilitychange')).toBe(0);
    expect(s.hostListeners.delta).toBeUndefined();
    expect(s.win.__game).toBeUndefined();
  });

  it('does not leak the host when the renderer cannot be created', async () => {
    const s = setup({ createRenderer: () => { throw new Error('no webgl'); } });
    await expect(s.make()).rejects.toThrow('no webgl');
    expect(s.host.dispose).toHaveBeenCalledOnce();
  });

  it('does not leak the host when a kit fails to load', async () => {
    const s = setup();
    s.assets.load.mockRejectedValue(new Error('kit 404'));
    await expect(s.make()).rejects.toThrow('kit 404');
    expect(s.host.dispose).toHaveBeenCalledOnce();
  });
});

describe('watchTabVisibility', () => {
  function stats(speed: number): StatsSnapshot { return { speed } as StatsSnapshot; }
  function fixture(initialSpeed: number | null) {
    const doc = { ...fakeTarget(), visibilityState: 'visible' as string };
    let current: StatsSnapshot | null = initialSpeed === null ? null : stats(initialSpeed);
    const sent: unknown[] = [];
    const host = {
      send: vi.fn(async (cmd: unknown) => { sent.push(cmd); return { ok: true }; }),
      lastStats: () => current,
    };
    const setSpeed = (n: number) => { current = stats(n); };
    const stop = watchTabVisibility(doc as never, host as never);
    const hide = () => { doc.visibilityState = 'hidden'; doc.fire('visibilitychange'); };
    const show = () => { doc.visibilityState = 'visible'; doc.fire('visibilitychange'); };
    return { doc, sent, hide, show, setSpeed, stop };
  }

  it('pauses when hidden and restores the speed that was active when visible again', () => {
    const f = fixture(3);
    f.hide();
    expect(f.sent).toEqual([{ t: 'speed', speed: 0 }]);
    f.setSpeed(0); // the next stats show the pause
    f.show();
    expect(f.sent).toEqual([{ t: 'speed', speed: 0 }, { t: 'speed', speed: 3 }]);
  });

  it('restores even when the stats have not caught up with the pause yet', () => {
    const f = fixture(2);
    f.hide();
    f.show();
    expect(f.sent).toEqual([{ t: 'speed', speed: 0 }, { t: 'speed', speed: 2 }]);
  });

  it('leaves a simulation that was already paused alone', () => {
    const f = fixture(0);
    f.hide();
    f.show();
    expect(f.sent).toEqual([]);
  });

  it('does nothing before the first stats arrive', () => {
    const f = fixture(null);
    f.hide();
    f.show();
    expect(f.sent).toEqual([]);
  });

  it('does not touch a speed that something else changed in between', () => {
    const f = fixture(1);
    f.hide();
    f.setSpeed(3); // someone chose 4x while hidden
    f.show();
    expect(f.sent).toEqual([{ t: 'speed', speed: 0 }]);
  });

  it('ignores repeated hidden events (the remembered speed stays the original one)', () => {
    const f = fixture(2);
    f.hide();
    f.setSpeed(0);
    f.hide();
    f.show();
    expect(f.sent).toEqual([{ t: 'speed', speed: 0 }, { t: 'speed', speed: 2 }]);
  });

  it('a visible event without a hide before it does nothing, and stop removes the listener', () => {
    const f = fixture(1);
    f.show();
    expect(f.sent).toEqual([]);
    f.stop();
    expect(f.doc.count('visibilitychange')).toBe(0);
  });

  it('swallows a rejected send (the host died)', async () => {
    const doc = { ...fakeTarget(), visibilityState: 'visible' };
    const host = { send: vi.fn(() => Promise.reject(new Error('disposed'))), lastStats: () => stats(1) };
    watchTabVisibility(doc as never, host as never);
    doc.visibilityState = 'hidden';
    doc.fire('visibilitychange');
    await Promise.resolve();
    await Promise.resolve();
    expect(host.send).toHaveBeenCalled(); // and no unhandled rejection fails the run
  });
});

describe('exact speed for the hidden-tab pause (trackSpeed)', () => {
  function fixture(statsSpeed: number | null) {
    const doc = { ...fakeTarget(), visibilityState: 'visible' as string };
    const sent: Array<{ t: string; speed?: number }> = [];
    const outcome: { next: 'ok' | 'notOk' | 'reject' } = { next: 'ok' };
    const raw = {
      send: vi.fn(async (cmd: { t: string; speed?: number }) => {
        sent.push(cmd);
        if (outcome.next === 'reject') throw new Error('disposed');
        return { ok: outcome.next === 'ok' };
      }),
      lastStats: () => (statsSpeed === null ? null : ({ speed: statsSpeed } as StatsSnapshot)),
      other: () => 'forwarded',
    };
    const tracked = trackSpeed(raw as never);
    watchTabVisibility(doc as never, tracked.host, tracked.speed);
    const hide = () => { doc.visibilityState = 'hidden'; doc.fire('visibilitychange'); };
    const show = () => { doc.visibilityState = 'visible'; doc.fire('visibilitychange'); };
    const speeds = () => sent.filter((c) => c.t === 'speed').map((c) => c.speed);
    return { tracked, raw, outcome, hide, show, speeds };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('a pause made just before hiding stays after showing, however stale the stats are', async () => {
    const f = fixture(1); // the stats still say 1x
    void f.tracked.host.send({ t: 'speed', speed: 0 }); // not answered yet
    f.hide();
    f.show();
    await settle();
    expect(f.speeds()).toEqual([0]);
  });

  it('speed 3, hide, show: 3 again', async () => {
    const f = fixture(1);
    await f.tracked.host.send({ t: 'speed', speed: 3 });
    f.hide();
    f.show();
    await settle();
    expect(f.speeds()).toEqual([3, 0, 3]);
  });

  it('another consumer changing the speed while hidden is left as changed', async () => {
    const f = fixture(1);
    f.hide();
    await f.tracked.host.send({ t: 'speed', speed: 2 });
    f.show();
    await settle();
    expect(f.speeds()).toEqual([0, 2]);
  });

  it('a rejected or failed speed command does not count', async () => {
    const f = fixture(2);
    f.outcome.next = 'notOk';
    await f.tracked.host.send({ t: 'speed', speed: 0 });
    f.outcome.next = 'reject';
    await f.tracked.host.send({ t: 'speed', speed: 3 }).catch(() => {});
    expect(f.tracked.speed()).toBe(2); // the stats' speed
    f.outcome.next = 'ok';
    f.hide();
    f.show();
    await settle();
    expect(f.speeds()).toEqual([0, 3, 0, 2]);
  });

  it('forwards everything else to the real host', () => {
    const f = fixture(1);
    expect((f.tracked.host as unknown as { lastStats(): unknown }).lastStats()).toEqual({ speed: 1 });
  });
});
