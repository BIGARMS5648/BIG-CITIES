import { describe, expect, it, vi } from 'vitest';
import { CONTEXT_LOST_NOTICE, showContextLostNotice, watchContextLoss } from './renderer';

const lostEvent = () => new Event('webglcontextlost', { cancelable: true });

describe('watchContextLoss', () => {
  it('prevents the default on loss (so the context can be restored) and calls onLost once', () => {
    const canvas = new EventTarget();
    const hooks = { onLost: vi.fn(), onRestored: vi.fn() };
    watchContextLoss(canvas, hooks);
    const e = lostEvent();
    canvas.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    canvas.dispatchEvent(lostEvent());
    expect(hooks.onLost).toHaveBeenCalledTimes(1);
    expect(hooks.onRestored).not.toHaveBeenCalled();
  });

  it('calls onRestored after a loss, and ignores a restore without a loss', () => {
    const canvas = new EventTarget();
    const hooks = { onLost: vi.fn(), onRestored: vi.fn() };
    watchContextLoss(canvas, hooks);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hooks.onRestored).not.toHaveBeenCalled();
    canvas.dispatchEvent(lostEvent());
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hooks.onRestored).toHaveBeenCalledTimes(1);
    // A second loss/restore cycle works too.
    canvas.dispatchEvent(lostEvent());
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hooks.onLost).toHaveBeenCalledTimes(2);
    expect(hooks.onRestored).toHaveBeenCalledTimes(2);
  });

  it('stops listening after the returned function is called', () => {
    const canvas = new EventTarget();
    const hooks = { onLost: vi.fn(), onRestored: vi.fn() };
    watchContextLoss(canvas, hooks)();
    canvas.dispatchEvent(lostEvent());
    expect(hooks.onLost).not.toHaveBeenCalled();
  });
});

describe('showContextLostNotice', () => {
  interface El { tag: string; children: El[]; textContent: string; className: string; style: { cssText: string }; append(...k: El[]): void; remove(): void; parent?: El }
  const make = (tag: string): El => {
    const el: El = {
      tag, children: [], textContent: '', className: '', style: { cssText: '' },
      append: (...k) => { for (const c of k) { c.parent = el; el.children.push(c); } },
      remove: () => { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
    };
    return el;
  };

  it('puts the Korean and English notice into #ui and removes it again', () => {
    const ui = make('div');
    const doc = { getElementById: (id: string) => (id === 'ui' ? ui : null), createElement: make } as unknown as Document;
    const hide = showContextLostNotice(doc);
    expect(ui.children).toHaveLength(1);
    expect(ui.children[0].children.map((p) => p.textContent)).toEqual([CONTEXT_LOST_NOTICE.ko, CONTEXT_LOST_NOTICE.en]);
    hide();
    expect(ui.children).toHaveLength(0);
  });

  it('does nothing without #ui', () => {
    const doc = { getElementById: () => null } as unknown as Document;
    expect(() => showContextLostNotice(doc)()).not.toThrow();
  });
});
