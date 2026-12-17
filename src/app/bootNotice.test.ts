import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '../content/i18n';
import { showNotice } from './bootNotice';

interface FakeEl {
  tag: string;
  className: string;
  textContent: string;
  style: { cssText: string };
  attrs: Record<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Record<string, Array<() => void>>;
  focused: boolean;
  type?: string;
  append(...kids: FakeEl[]): void;
  remove(): void;
  setAttribute(k: string, v: string): void;
  addEventListener(type: string, cb: () => void): void;
  focus(): void;
}

function fakeDoc() {
  const make = (tag: string): FakeEl => {
    const el: FakeEl = {
      tag, className: '', textContent: '', style: { cssText: '' }, attrs: {}, children: [], parent: null, listeners: {}, focused: false,
      append(...kids) { for (const k of kids) { k.parent = el; el.children.push(k); } },
      remove() { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); el.parent = null; },
      setAttribute(k, v) { el.attrs[k] = v; },
      addEventListener(type, cb) { (el.listeners[type] ??= []).push(cb); },
      focus() { el.focused = true; },
    };
    return el;
  };
  const ui = make('div');
  return { doc: { createElement: make } as unknown as Document, ui: ui as unknown as HTMLElement, root: ui };
}

const all = (el: FakeEl): FakeEl[] => [el, ...el.children.flatMap(all)];
const texts = (el: FakeEl) => all(el).filter((e) => e.textContent).map((e) => e.textContent);
const button = (el: FakeEl) => all(el).find((e) => e.tag === 'button');

beforeEach(() => setLocale('en'));
afterEach(() => setLocale('ko'));

describe('showNotice', () => {
  it('loading: a status message without a button', () => {
    const { doc, ui, root } = fakeDoc();
    showNotice(doc, ui, 'loading');
    const box = root.children[0]!;
    expect(box.attrs.role).toBe('status');
    expect(texts(box)).toContain(t('boot.loading'));
    expect(button(box)).toBeUndefined();
  });

  it('start failure: message, the error text in small type, a focused reload button', () => {
    const { doc, ui, root } = fakeDoc();
    const onReload = vi.fn();
    showNotice(doc, ui, 'startFailed', { detail: 'unknown map preset "nope"', onReload });
    const box = root.children[0]!;
    expect(box.attrs.role).toBe('alert');
    expect(texts(box)).toEqual(expect.arrayContaining([t('boot.startFailed'), 'unknown map preset "nope"', t('boot.reload')]));
    const b = button(box)!;
    expect(b.focused).toBe(true);
    b.listeners.click![0]!();
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('load failure: its own message, the reason and a reload button', () => {
    const { doc, ui, root } = fakeDoc();
    showNotice(doc, ui, 'loadFailed', { detail: 'No save in slot nope', onReload: () => {} });
    const box = root.children[0]!;
    expect(box.attrs.role).toBe('alert');
    expect(texts(box)).toEqual(expect.arrayContaining([t('boot.loadFailed'), 'No save in slot nope', t('boot.reload')]));
    expect(button(box)).toBeDefined();
  });

  it('fatal: its own message and a reload button; the backdrop lets the last image show through', () => {
    const { doc, ui, root } = fakeDoc();
    showNotice(doc, ui, 'fatal', { onReload: () => {} });
    const box = root.children[0]!;
    expect(texts(box)).toContain(t('boot.fatal'));
    expect(button(box)).toBeDefined();
    expect(box.style.cssText).toMatch(/rgba\(/);
  });

  it('unsupported: keeps the `unsupported` class (shot tool) and has no reload button', () => {
    const { doc, ui, root } = fakeDoc();
    showNotice(doc, ui, 'unsupported');
    const box = root.children[0]!;
    expect(box.className.split(' ')).toContain('unsupported');
    expect(texts(box)).toContain(t('boot.unsupported'));
    expect(button(box)).toBeUndefined();
  });

  it('follows the locale', () => {
    setLocale('ko');
    const { doc, ui, root } = fakeDoc();
    showNotice(doc, ui, 'fatal', {});
    expect(texts(root.children[0]!)).toContain('시뮬레이션이 멈췄습니다. 화면을 다시 불러와 주세요.');
  });

  it('the returned function removes the notice', () => {
    const { doc, ui, root } = fakeDoc();
    const hide = showNotice(doc, ui, 'loading');
    expect(root.children).toHaveLength(1);
    hide();
    expect(root.children).toHaveLength(0);
    hide();
  });

  it('reload defaults to reloading the page when no handler is given', () => {
    const { doc, ui, root } = fakeDoc();
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    try {
      showNotice(doc, ui, 'fatal');
      button(root.children[0]!)!.listeners.click![0]!();
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
