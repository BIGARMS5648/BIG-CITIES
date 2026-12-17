import { describe, expect, it, vi } from 'vitest';
import { setLocale, t } from './content/i18n';
import { boot, hasWebGL2, resolveStart, SaveLoadError } from './main';

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  style: { cssText: string };
  children: FakeEl[];
  getContext: (kind: string) => unknown;
  append: (...kids: FakeEl[]) => void;
  setAttribute: (k: string, v: string) => void;
  remove: () => void;
}

function fakeDoc(webgl2: boolean) {
  const make = (tag: string): FakeEl => {
    const el: FakeEl = {
      tag, id: '', className: '', textContent: '', style: { cssText: '' }, children: [],
      getContext: (kind) => (webgl2 && kind === 'webgl2' ? {} : null),
      append: (...kids) => { el.children.push(...kids); },
      setAttribute: () => {},
      remove: () => {},
    };
    return el;
  };
  const body = make('body');
  const doc = { body, createElement: make };
  return { doc: doc as unknown as Document, body };
}

describe('hasWebGL2', () => {
  it('is true when webgl2 context exists', () => {
    expect(hasWebGL2({ getContext: () => ({}) } as never)).toBe(true);
  });
  it('is false when context is null or getContext throws', () => {
    expect(hasWebGL2({ getContext: () => null } as never)).toBe(false);
    expect(hasWebGL2({ getContext: () => { throw new Error('x'); } } as never)).toBe(false);
  });
});

describe('boot', () => {
  it('creates #game and an empty #ui when WebGL2 is available', async () => {
    const { doc, body } = fakeDoc(true);
    await boot(doc);
    const kids = body.children as FakeEl[];
    expect(kids.map((k) => k.id)).toEqual(['game', 'ui']);
    expect(kids[1]!.children).toHaveLength(0);
  });
  it('probes WebGL2 on a throwaway canvas, never on #game (keeps the renderer context attributes)', async () => {
    const { doc, body } = fakeDoc(true);
    const probed: FakeEl[] = [];
    const make = doc.createElement.bind(doc) as unknown as (tag: string) => FakeEl;
    (doc as unknown as { createElement: (tag: string) => FakeEl }).createElement = (tag: string) => {
      const el = make(tag);
      const get = el.getContext;
      el.getContext = (kind) => { probed.push(el); return get(kind); };
      return el;
    };
    await boot(doc);
    const game = (body.children as FakeEl[])[0]!;
    expect(probed.length).toBe(1);
    expect(probed[0]).not.toBe(game);
  });
  it('shows the unsupported notice, through t(), in #ui when WebGL2 is missing', async () => {
    setLocale('en');
    try {
      const { doc, body } = fakeDoc(false);
      await boot(doc);
      const ui = (body.children as FakeEl[])[1]!;
      const box = ui.children[0]!;
      expect(box.className).toContain('unsupported');
      const texts: string[] = [];
      const walk = (el: FakeEl) => { if (el.textContent) texts.push(el.textContent); el.children.forEach(walk); };
      walk(box);
      expect(texts).toContain(t('boot.unsupported'));
    } finally {
      setLocale('ko');
    }
  });
});

describe('resolveStart', () => {
  it('passes a new-game start through and never reads a slot', async () => {
    const read = vi.fn();
    const start = { seed: 1, preset: 'valley', sandbox: false } as const;
    expect(await resolveStart(start, read)).toBe(start);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads the slot and starts from its data', async () => {
    const data = { version: 1, meta: {}, state: {} } as never;
    const read = vi.fn(async () => data);
    expect(await resolveStart({ loadSlot: 'manual-3' }, read)).toEqual({ load: data });
    expect(read).toHaveBeenCalledWith('manual-3');
  });

  it('a missing, corrupt or too-new slot becomes a SaveLoadError carrying the reason', async () => {
    const cause = Object.assign(new Error('No save in slot nope'), { name: 'SaveError', kind: 'not-found' });
    const err = await resolveStart({ loadSlot: 'nope' }, async () => { throw cause; }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SaveLoadError);
    expect((err as Error).message).toBe('No save in slot nope');
    expect((err as Error).cause).toBe(cause);
  });
});
