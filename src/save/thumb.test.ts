import { describe, expect, it, vi } from 'vitest';
import { captureThumb } from './thumb';

function fake(opts: { lost?: boolean; w?: number; h?: number; ctx?: boolean; throwOn?: 'render' | 'toDataURL' } = {}) {
  const log: string[] = [];
  const drawImage = vi.fn();
  const out = {
    width: 0, height: 0,
    getContext: vi.fn(() => (opts.ctx === false ? null : { drawImage })),
    toDataURL: vi.fn((type: string, q: number) => {
      log.push('toDataURL');
      if (opts.throwOn === 'toDataURL') throw new Error('tainted');
      return `data:${type};q=${q}`;
    }),
  };
  const source = { width: opts.w ?? 1600, height: opts.h ?? 900, ownerDocument: { createElement: vi.fn(() => out) } };
  const renderer = {
    contextLost: opts.lost ?? false,
    gl: { domElement: source },
    render: vi.fn(() => { log.push('render'); if (opts.throwOn === 'render') throw new Error('gl'); }),
  };
  return { renderer: renderer as never, out, source, drawImage, log };
}

describe('captureThumb', () => {
  it('renders, then draws the canvas into a 320x180 JPEG at quality 0.7, in that order', () => {
    const f = fake();
    expect(captureThumb(f.renderer)).toBe('data:image/jpeg;q=0.7');
    expect(f.log).toEqual(['render', 'toDataURL']);
    expect([f.out.width, f.out.height]).toEqual([320, 180]);
    expect(f.drawImage).toHaveBeenCalledWith(f.source, 0, 0, 1600, 900, 0, 0, 320, 180);
  });

  it('crops a wider or taller canvas to 16:9 from the centre instead of squashing it', () => {
    const wide = fake({ w: 2000, h: 900 });
    captureThumb(wide.renderer);
    expect(wide.drawImage).toHaveBeenCalledWith(wide.source, 200, 0, 1600, 900, 0, 0, 320, 180);
    const tall = fake({ w: 900, h: 900 });
    captureThumb(tall.renderer);
    const [, sx, sy, sw, sh] = tall.drawImage.mock.calls[0]!;
    expect([sx, sw]).toEqual([0, 900]);
    expect(sw / sh).toBeCloseTo(16 / 9);
    expect(sy).toBeCloseTo((900 - sh) / 2);
  });

  it('returns undefined when the context is lost, without rendering', () => {
    const f = fake({ lost: true });
    expect(captureThumb(f.renderer)).toBeUndefined();
    expect((f.renderer as unknown as { render: { mock: { calls: unknown[] } } }).render.mock.calls).toHaveLength(0);
  });

  it('returns undefined when anything fails (no 2d context, render or encode errors, empty canvas)', () => {
    expect(captureThumb(fake({ ctx: false }).renderer)).toBeUndefined();
    expect(captureThumb(fake({ throwOn: 'render' }).renderer)).toBeUndefined();
    expect(captureThumb(fake({ throwOn: 'toDataURL' }).renderer)).toBeUndefined();
    expect(captureThumb(fake({ w: 0, h: 0 }).renderer)).toBeUndefined();
  });
});
