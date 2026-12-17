import { describe, expect, it } from 'vitest';
import type { TilePick, ToolKeyEvent, ToolPointerEvent } from '../tools/types';
import { attachToolInput } from './toolInput';

// A fake canvas + window with events dispatched by hand (as in cameraControls.test.ts).
type Handler = (e: Record<string, unknown>) => void;
function target() {
  const h = new Map<string, Handler[]>();
  return {
    h,
    addEventListener: (t: string, f: Handler) => h.set(t, [...(h.get(t) ?? []), f]),
    removeEventListener: (t: string, f: Handler) => h.set(t, (h.get(t) ?? []).filter((g) => g !== f)),
    /** Dispatches `e` to the listeners of `t`; returns whether one called preventDefault. */
    fire(t: string, e: Record<string, unknown> = {}): boolean {
      let prevented = false;
      const ev = { type: t, defaultPrevented: false, preventDefault: () => (prevented = true), ...e };
      for (const f of h.get(t) ?? []) f(ev);
      return prevented;
    },
    count: () => [...h.values()].reduce((n, fs) => n + fs.length, 0),
  };
}

function setup(active: string | null = 'road.street') {
  const win = target();
  const captured: number[] = [];
  const canvas = { ...target(), ownerDocument: { defaultView: win }, setPointerCapture: (id: number) => captured.push(id) };
  const events: ToolPointerEvent[] = [];
  const keys: ToolKeyEvent[] = [];
  let cancels = 0;
  /** The tile under a client position: one tile per 10 px, shifted by `offset` (the camera). */
  const view = { offset: 0 };
  const tools = {
    active: { value: active },
    pointer: (e: ToolPointerEvent) => events.push(e),
    key: (e: ToolKeyEvent) => (keys.push(e), e.code === 'KeyT'),
    cancel: () => (cancels++, true),
  };
  const pick = (x: number, y: number): TilePick | null => (x < 0 ? null : { x: Math.floor(x / 10) + view.offset, z: Math.floor(y / 10), q: 0 });
  const input = attachToolInput(canvas as unknown as HTMLCanvasElement, tools, { pick });
  const p = (x: number, y: number, buttons: number, extra: Record<string, unknown> = {}) =>
    ({ clientX: x, clientY: y, buttons, button: -1, pointerId: 1, shiftKey: false, ...extra });
  return { win, canvas, captured, events, keys, tools, view, input, p, cancels: () => cancels };
}

const kinds = (es: ToolPointerEvent[]) => es.map((e) => e.kind);

describe('attachToolInput: the left button', () => {
  it('a left press, drag and release reach the tool as down, move, up on the picked tiles', () => {
    const s = setup();
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.canvas.fire('pointermove', s.p(35, 5, 1, { shiftKey: true }));
    s.canvas.fire('pointerup', s.p(45, 5, 0, { button: 0 }));
    expect(s.captured).toEqual([1]);
    expect(s.events).toEqual([
      { kind: 'down', tile: { x: 0, z: 0, q: 0 }, buttons: 1, shift: false },
      { kind: 'move', tile: { x: 3, z: 0, q: 0 }, buttons: 1, shift: true },
      { kind: 'up', tile: { x: 4, z: 0, q: 0 }, buttons: 0, shift: false },
    ]);
  });

  it('without an active tool nothing is picked, captured or delivered', () => {
    const s = setup(null);
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.canvas.fire('pointermove', s.p(35, 5, 1));
    s.canvas.fire('pointerup', s.p(45, 5, 0, { button: 0 }));
    expect(s.captured).toEqual([]);
    expect(s.events).toEqual([]);
  });

  it('a left release while the right button stays down (a chord) is still the release', () => {
    const s = setup();
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.canvas.fire('pointermove', s.p(25, 5, 0, { button: 0 }));
    expect(kinds(s.events)).toEqual(['down', 'up']);
  });
});

describe('attachToolInput: cancelling', () => {
  it('a right click that does not move cancels; a right drag (camera pan) does not', () => {
    const s = setup();
    s.canvas.fire('pointerdown', s.p(100, 100, 2, { button: 2 }));
    s.canvas.fire('pointermove', s.p(103, 102, 2));
    s.canvas.fire('pointerup', s.p(103, 102, 0, { button: 2 }));
    expect(s.cancels()).toBe(1);
    s.canvas.fire('pointerdown', s.p(100, 100, 2, { button: 2 }));
    s.canvas.fire('pointermove', s.p(110, 100, 2)); // past the slop
    s.canvas.fire('pointerup', s.p(100, 100, 0, { button: 2 })); // even if it comes back
    expect(s.cancels()).toBe(1);
  });

  it('the right button during a left drag cancels at once (the left release cannot commit first)', () => {
    const s = setup();
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.canvas.fire('pointermove', s.p(25, 5, 3, { button: 2 })); // chorded right press
    expect(s.cancels()).toBe(1);
    s.canvas.fire('pointermove', s.p(25, 5, 2, { button: 0 })); // left released first
    s.canvas.fire('pointermove', s.p(25, 5, 0, { button: 2 })); // then right: no second cancel
    expect(s.cancels()).toBe(1);
  });

  it('pointercancel, lost capture and window blur during a press abort it; lost capture after a release does not', () => {
    for (const [t, ev] of [['canvas', 'pointercancel'], ['canvas', 'lostpointercapture'], ['win', 'blur']] as const) {
      const s = setup();
      s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
      s[t].fire(ev, { pointerId: 1 });
      expect(kinds(s.events), ev).toEqual(['down', 'abort']);
    }
    const s = setup();
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.canvas.fire('pointerup', s.p(5, 5, 0, { button: 0 }));
    s.canvas.fire('lostpointercapture', { pointerId: 1 });
    expect(kinds(s.events)).toEqual(['down', 'up']);
  });

  it('leaving the canvas clears the hover', () => {
    const s = setup();
    s.canvas.fire('pointermove', s.p(5, 5, 0));
    s.canvas.fire('pointerleave', {});
    expect(kinds(s.events)).toEqual(['move', 'leave']);
  });
});

describe('attachToolInput: refresh and keys', () => {
  it('refresh tells the tool about a new tile under a resting pointer (the camera moved), with the last buttons and Shift', () => {
    const s = setup();
    s.canvas.fire('pointerdown', s.p(5, 5, 1, { button: 0 }));
    s.input.refresh();
    expect(s.events).toHaveLength(1); // same tile: nothing
    s.win.fire('keydown', { code: 'ShiftLeft', shiftKey: true });
    s.view.offset = 3;
    s.input.refresh();
    expect(s.events[1]).toEqual({ kind: 'move', tile: { x: 3, z: 0, q: 0 }, buttons: 1, shift: true });
  });

  it('refresh gives a just-selected tool the tile under the pointer', () => {
    const s = setup(null);
    s.canvas.fire('pointermove', s.p(15, 5, 0));
    s.input.refresh();
    expect(s.events).toEqual([]);
    s.tools.active.value = 'bulldoze';
    s.input.refresh();
    expect(s.events).toEqual([{ kind: 'move', tile: { x: 1, z: 0, q: 0 }, buttons: 0, shift: false }]);
  });

  it('keys go to tools.key; a used key loses its browser default; typing and handled keys are left alone', () => {
    const s = setup();
    expect(s.win.fire('keydown', { code: 'KeyT', shiftKey: false, ctrlKey: false, metaKey: true, altKey: false, repeat: false })).toBe(true);
    expect(s.keys).toEqual([{ type: 'down', code: 'KeyT', shift: false, ctrl: true, alt: false, repeat: false }]);
    expect(s.win.fire('keyup', { code: 'KeyX', shiftKey: true, ctrlKey: false, metaKey: false, altKey: true, repeat: false })).toBe(false);
    expect(s.keys[1]).toEqual({ type: 'up', code: 'KeyX', shift: true, ctrl: false, alt: true, repeat: false });
    s.win.fire('keydown', { code: 'KeyT', target: { tagName: 'INPUT', type: 'text' } });
    s.win.fire('keydown', { code: 'KeyT', defaultPrevented: true });
    expect(s.keys).toHaveLength(2);
  });

  it('dispose removes every listener', () => {
    const s = setup();
    expect(s.canvas.count() + s.win.count()).toBeGreaterThan(0);
    s.input.dispose();
    expect(s.canvas.count() + s.win.count()).toBe(0);
  });
});
