import { effect } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';
import { TOOL_IDS } from '../content/tools';
import { GhostLayer } from '../render/world/ghosts';
import { fakeAssets } from '../render/world/testAssets';
import { World } from '../sim/world';
import type { ToolHint } from '../ui/model';
import { ToolManager, type ToolFactory } from './toolManager';
import type { Tool, ToolContext, ToolKeyEvent, ToolPointerEvent } from './types';

/** A scripted tool: records what it gets, `busy` and `hint` are set by the test. */
class FakeTool implements Tool {
  readonly cursor = 'url("x.png") 1 1, crosshair';
  hint: ToolHint | null = { textKey: 'hint.road', params: { n: 1 }, ok: true };
  busy = false;
  log: string[] = [];
  constructor(readonly id: string, readonly ctx: ToolContext) {}
  onPointer(e: ToolPointerEvent) { this.log.push(`pointer:${e.kind}`); }
  onKey(e: ToolKeyEvent) { this.log.push(`key:${e.code}`); return e.code === 'KeyT'; }
  onWorldChange() { this.log.push('world'); }
  cancel() { this.log.push('cancel'); this.busy = false; }
  drawGhost(g: GhostLayer) { this.log.push('draw'); g.addTile(1, 2, 0.5, 'ok'); }
  dispose() { this.log.push('dispose'); }
}

const key = (code: string, type: 'down' | 'up' = 'down'): ToolKeyEvent => ({ type, code, shift: false, ctrl: false, alt: false, repeat: false });
const move: ToolPointerEvent = { kind: 'move', tile: { x: 1, z: 2, q: 0 }, buttons: 0, shift: false };

function setup() {
  const made: FakeTool[] = [];
  const factory = (id: string): ToolFactory => (ctx) => {
    const t = new FakeTool(id, ctx);
    made.push(t);
    return t;
  };
  const tools: Record<string, ToolFactory> = { ta: factory('ta'), tb: factory('tb') };
  const ghosts = new GhostLayer(fakeAssets());
  const cursor = vi.fn();
  const sound = vi.fn();
  const m = new ToolManager({ world: World.empty(), ghosts, send: vi.fn(async () => ({ ok: true })), funds: () => 100, sound, setCursor: cursor, tools });
  return { m, made, ghosts, cursor, sound };
}

describe('ToolManager', () => {
  it('knows every build-menu tool id by default and rejects unknown ids', () => {
    const m = new ToolManager({ world: World.empty(), ghosts: new GhostLayer(fakeAssets()), send: async () => ({ ok: true }), funds: () => 0, sound: () => {}, setCursor: () => {} });
    expect(m.ids().sort()).toEqual([...TOOL_IDS].sort());
    expect(TOOL_IDS).toEqual(['road.dirt', 'road.street', 'road.oneway', 'road.highway', 'road.roundabout', 'road.control', 'bulldoze']);
    for (const id of TOOL_IDS) {
      m.select(id);
      expect(m.active.value).toBe(id);
    }
    expect(() => m.select('zone.resLow')).toThrow(/unknown tool "zone.resLow"/);
    expect(m.active.value).toBe('bulldoze'); // a rejected id changes nothing
    m.select(null);
    expect(m.active.value).toBeNull();
  });

  it('select publishes the id, the cursor and the hint; selecting it again keeps the same tool', () => {
    const s = setup();
    s.m.select('ta');
    expect(s.m.active.value).toBe('ta');
    expect(s.cursor).toHaveBeenLastCalledWith('url("x.png") 1 1, crosshair');
    expect(s.m.hint.value).toEqual({ textKey: 'hint.road', params: { n: 1 }, ok: true });
    s.m.select('ta');
    expect(s.made).toHaveLength(1);
    s.m.select('tb');
    expect(s.made[0].log).toEqual(['cancel', 'dispose']);
    s.m.select(null);
    expect(s.cursor).toHaveBeenLastCalledWith('');
    expect(s.m.hint.value).toBeNull();
  });

  it('routes pointer, keys and world changes to the active tool only', () => {
    const s = setup();
    expect(s.m.key(key('KeyT'))).toBe(false); // no tool: nothing used
    s.m.pointer(move);
    s.m.select('ta');
    s.m.pointer(move);
    expect(s.m.key(key('KeyT'))).toBe(true);
    expect(s.m.key(key('KeyX'))).toBe(false);
    s.m.worldChanged();
    expect(s.made[0].log).toEqual(['pointer:move', 'key:KeyT', 'key:KeyX', 'world']);
  });

  it('Escape cancels a busy tool first and puts the tool away the second time; a right click only cancels', () => {
    const s = setup();
    expect(s.m.key(key('Escape'))).toBe(false); // no tool: the HUD may use it (pause menu)
    s.m.select('ta');
    const t = s.made[0];
    t.busy = true;
    expect(s.m.cancel()).toBe(true);
    expect(s.m.cancel()).toBe(false); // nothing left to cancel; the tool stays
    expect(s.m.active.value).toBe('ta');
    t.busy = true;
    expect(s.m.key(key('Escape'))).toBe(true);
    expect(s.m.active.value).toBe('ta');
    expect(s.m.key(key('Escape', 'up'))).toBe(false);
    expect(s.m.key(key('Escape'))).toBe(true);
    expect(s.m.active.value).toBeNull();
    expect(t.log.filter((l) => l === 'cancel')).toHaveLength(3); // right click, first Escape, put away
  });

  it('Escape acts on a fresh press only: a held key\'s repeats neither cancel nor put the tool away', () => {
    const s = setup();
    s.m.select('ta');
    const t = s.made[0];
    t.busy = true;
    expect(s.m.key(key('Escape'))).toBe(true); // the fresh press cancels the drag
    const repeat = { ...key('Escape'), repeat: true };
    expect(s.m.key(repeat)).toBe(false);
    expect(s.m.key(repeat)).toBe(false);
    expect(s.m.active.value).toBe('ta');
    expect(t.log.filter((l) => l === 'cancel')).toHaveLength(1);
  });

  it('a cancel (right click, Escape) and putting the tool away with Escape play ui.close; nothing to cancel is silent', () => {
    const s = setup();
    s.m.select('ta');
    const t = s.made[0];
    expect(s.m.cancel()).toBe(false);
    expect(s.sound).not.toHaveBeenCalled();
    t.busy = true;
    s.m.cancel();
    expect(s.sound.mock.calls).toEqual([['ui.close']]);
    t.busy = true;
    s.m.key(key('Escape'));
    s.m.key(key('Escape'));
    expect(s.m.active.value).toBeNull();
    expect(s.sound.mock.calls).toEqual([['ui.close'], ['ui.close'], ['ui.close']]);
    s.m.select('tb');
    s.m.select(null); // the HUD putting a tool away is not a cancel
    expect(s.sound).toHaveBeenCalledTimes(3);
  });

  it('publishes the hint only when it changes: an equal hint keeps the signal still', () => {
    const s = setup();
    s.m.select('ta');
    const t = s.made[0];
    let published = 0;
    const stop = effect(() => {
      void s.m.hint.value;
      published++;
    });
    published = 0;
    const first = s.m.hint.value;
    s.m.pointer(move);
    t.ctx.changed();
    t.hint = { textKey: 'hint.road', params: { n: 1 }, ok: true }; // a new object, the same hint
    t.ctx.changed();
    expect(published).toBe(0);
    expect(s.m.hint.value).toBe(first);
    t.hint = { textKey: 'hint.road', params: { n: 2 }, ok: true };
    t.ctx.changed();
    t.hint = { textKey: 'hint.road', params: { n: 2 }, cost: 5, ok: true };
    t.ctx.changed();
    t.hint = { textKey: 'err.noMoney', params: { n: 2 }, cost: 5, ok: false };
    t.ctx.changed();
    expect(published).toBe(3);
    stop();
  });

  it('draws the preview at most once per update, and only after a change', () => {
    const s = setup();
    s.m.select('ta');
    const t = s.made[0];
    s.m.update();
    s.m.update();
    expect(t.log.filter((l) => l === 'draw')).toHaveLength(1);
    expect(s.ghosts.counts().ok).toBe(1);
    t.ctx.changed();
    t.ctx.changed();
    s.m.update();
    expect(t.log.filter((l) => l === 'draw')).toHaveLength(2);
    s.m.select(null);
    s.m.update();
    expect(s.ghosts.counts().ok).toBe(0); // no tool, no preview
  });

  it('ignores hint changes from a tool that was put away (a late command result)', () => {
    const s = setup();
    s.m.select('ta');
    const old = s.made[0];
    s.m.select('tb');
    s.m.update();
    const hint = s.m.hint.value;
    old.hint = { textKey: 'err.noMoney', ok: false };
    old.ctx.changed();
    s.m.update();
    expect(s.m.hint.value).toBe(hint);
    expect(s.made[1].log.filter((l) => l === 'draw')).toHaveLength(1); // no redraw for it either
  });

  it('dispose puts the tool away, empties the preview and refuses new tools', () => {
    const s = setup();
    s.m.select('ta');
    s.m.update();
    s.m.dispose();
    expect(s.made[0].log.slice(-2)).toEqual(['cancel', 'dispose']);
    expect(s.ghosts.counts().ok).toBe(0);
    expect(s.cursor).toHaveBeenLastCalledWith('');
    expect(() => s.m.select('tb')).toThrow(/disposed/);
    s.m.dispose(); // idempotent
  });
});
