import { MeshStandardMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { SfxId } from '../content/sfx';
import { ROADS } from '../content/roads';
import type { SimHost } from '../host/simHost';
import type { RenderLayer } from '../render/renderer';
import { fakeAssets } from '../render/world/testAssets';
import type { WorldDelta } from '../sim/delta';
import type { Command, StatsSnapshot } from '../sim/protocol';
import { Rng } from '../sim/rng';
import { testWorld } from '../sim/roads/testWorld';
import { Sim } from '../sim/sim';
import { attachGameWorld, WORLD_KITS } from './gameWorld';

type Handler = (e: Record<string, unknown>) => void;
function target() {
  const h = new Map<string, Handler[]>();
  return {
    addEventListener: (t: string, f: Handler) => h.set(t, [...(h.get(t) ?? []), f]),
    removeEventListener: (t: string, f: Handler) => h.set(t, (h.get(t) ?? []).filter((g) => g !== f)),
    fire: (t: string, e: Record<string, unknown> = {}) => {
      for (const f of h.get(t) ?? []) f({ type: t, preventDefault: () => {}, ...e });
    },
    count: () => [...h.values()].reduce((n, fs) => n + fs.length, 0),
  };
}

/** A game's world on a test map: real Sim behind a fake host, fake renderer/audio/canvas (10 px per tile from the map corner). */
function setup(opts: { sandbox?: boolean; money?: number | null } = {}) {
  const m = testWorld('..........\n..........\n..........');
  const sim = new Sim({ seed: 1, preset: 'plains', sandbox: !!opts.sandbox }, { world: m.w, tick: 0, rng: new Rng(1), speed: 0, money: 70_000 });
  const layers: RenderLayer[] = [];
  const renderer = {
    assets: fakeAssets(),
    worldMaterial: new MeshStandardMaterial(),
    addLayer: (l: RenderLayer) => layers.push(l),
    removeLayer: (l: RenderLayer) => layers.includes(l) && layers.splice(layers.indexOf(l), 1),
    pickTile: (x: number, y: number) => {
      const tx = m.x0 + Math.floor(x / 10), tz = m.z0 + Math.floor(y / 10);
      return { x: tx, z: tz, q: 0 };
    },
  };
  const deltaCbs = new Set<(d: WorldDelta) => void>();
  const sent: Command[] = [];
  const host = {
    on: vi.fn((k: string, cb: (d: WorldDelta) => void) => {
      if (k !== 'delta') throw new Error(k);
      deltaCbs.add(cb);
      return () => deltaCbs.delete(cb);
    }),
    // As the worker host: the mirror (here the Sim's own world) has the delta before the 'delta' event and the result.
    send: vi.fn(async (cmd: Command) => {
      sent.push(cmd);
      const r = sim.apply(cmd);
      const d = sim.takeDelta();
      if (d) {
        for (const l of layers) l.applyDelta?.(d); // what the game's renderer.applyDelta listener does
        for (const cb of [...deltaCbs]) cb(d);
      }
      return r;
    }),
    lastStats: vi.fn(() => (opts.money === null ? null : ({ money: opts.money ?? sim.money } as StatsSnapshot))),
  };
  const sounds: SfxId[] = [];
  const audio = { sfx: (id: SfxId) => sounds.push(id) };
  const win = target();
  const canvas = { ...target(), ownerDocument: { defaultView: win }, setPointerCapture: () => {}, style: { cursor: '' } };
  const cleanups: Array<() => void> = [];
  const gw = attachGameWorld(
    { canvas: canvas as unknown as HTMLCanvasElement, renderer: renderer as never, world: m.w, host: host as unknown as SimHost, audio: audio as never, sandbox: !!opts.sandbox },
    cleanups,
  );
  const p = (tx: number, tz: number, buttons: number, button = -1) => ({ clientX: tx * 10 + 5, clientY: tz * 10 + 5, buttons, button, pointerId: 1, shiftKey: false });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { m, sim, layers, renderer, host, sent, sounds, win, canvas, cleanups, gw, p, settle, deltaCbs };
}

describe('attachGameWorld', () => {
  it('needs the road kits and the ghost kit', () => {
    expect(WORLD_KITS).toContain('city-kit-roads');
    expect(WORLD_KITS.every((k) => k.length > 0 && !k.includes('/'))).toBe(true);
  });

  it('adds the road and preview layers; the cleanups take down layers, tools, listeners and the cursor', () => {
    const s = setup();
    expect(s.layers).toEqual([s.gw.roads, s.gw.ghosts]);
    s.gw.tools.select('road.street');
    expect(s.canvas.style.cursor).toMatch(/^url\(/);
    expect(s.canvas.count() + s.win.count()).toBeGreaterThan(0);
    for (const f of [...s.cleanups].reverse()) f();
    expect(s.layers).toEqual([]);
    expect(s.deltaCbs.size).toBe(0);
    expect(s.canvas.count() + s.win.count()).toBe(0);
    expect(s.canvas.style.cursor).toBe('');
    expect(s.gw.tools.active.value).toBeNull();
  });

  it('a street dragged on the canvas reaches the simulation and the mirror; its pieces make the build sound as they land', async () => {
    const s = setup();
    s.gw.tools.select('road.street');
    s.canvas.fire('pointerdown', s.p(1, 1, 1, 0));
    s.canvas.fire('pointermove', s.p(8, 1, 1));
    s.gw.update();
    expect(s.gw.ghosts.counts().ok).toBeGreaterThan(0);
    expect(s.gw.tools.hint.value).toMatchObject({ ok: true, cost: 8 * ROADS.street.cost });
    s.canvas.fire('pointerup', s.p(8, 1, 0, 0));
    await s.settle();
    expect(s.sent).toEqual([expect.objectContaining({ t: 'road.build', type: 'street', from: s.m.idx(1, 1), to: s.m.idx(8, 1) })]);
    expect(s.m.w.roads.size).toBe(8);
    expect(s.sounds).toEqual(['money.spend']);
    expect(s.gw.roads.animating).toBe(true);
    while (s.gw.roads.animating) s.gw.roads.update(0.01);
    expect(s.sounds.filter((id) => id === 'build.road')).toHaveLength(8); // the engine's per-sound gap thins them out
    s.gw.update();
    expect(s.gw.ghosts.counts().ok).toBe(1); // the planned road is gone: the cursor's tile marker is left
  });

  it("money: the stats' balance limits a plan; a sandbox game or unknown stats do not", () => {
    for (const [o, ok] of [[{ money: 50 }, false], [{ money: 50, sandbox: true }, true], [{ money: null }, true]] as const) {
      const s = setup(o);
      s.gw.tools.select('road.street');
      s.canvas.fire('pointerdown', s.p(1, 1, 1, 0));
      s.canvas.fire('pointermove', s.p(8, 1, 1));
      expect(s.gw.tools.hint.value, JSON.stringify(o)).toMatchObject(ok ? { ok: true } : { ok: false, textKey: 'err.noMoney' });
    }
  });

  it('a delta from elsewhere replans the tool on the changed mirror', () => {
    const s = setup();
    s.gw.tools.select('road.street');
    s.canvas.fire('pointerdown', s.p(1, 1, 1, 0));
    s.canvas.fire('pointermove', s.p(8, 1, 1));
    const before = s.gw.tools.hint.value;
    s.m.w.height[s.m.idx(4, 1)] = 3; // a cliff in the way
    for (const cb of [...s.deltaCbs]) cb({ layers: [{ name: 'height', idx: new Uint32Array([s.m.idx(4, 1)]), val: new Int32Array([3]) }] });
    expect(s.gw.tools.hint.value).not.toEqual(before);
  });

  it('Esc goes to the tools: the first cancels the drag, the second puts the tool away', () => {
    const s = setup();
    s.gw.tools.select('road.street');
    s.canvas.fire('pointerdown', s.p(1, 1, 1, 0));
    s.win.fire('keydown', { code: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false });
    expect(s.gw.tools.active.value).toBe('road.street');
    s.win.fire('keydown', { code: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false });
    expect(s.gw.tools.active.value).toBeNull();
  });
});
