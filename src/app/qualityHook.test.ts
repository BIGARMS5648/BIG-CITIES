import { describe, expect, it, vi } from 'vitest';
import { frameBench, qualityHook } from './scenes';

describe('window.__setQuality hook', () => {
  it('switches to a known tier', () => {
    const renderer = { setQuality: vi.fn() };
    qualityHook(renderer)('low');
    expect(renderer.setQuality).toHaveBeenCalledWith('low');
  });

  it('rejects an unknown tier name with a clear error and leaves the renderer alone', () => {
    const renderer = { setQuality: vi.fn() };
    expect(() => qualityHook(renderer)('potato')).toThrow(/unknown quality "potato" \(known: low, medium, high, ultra\)/);
    expect(renderer.setQuality).not.toHaveBeenCalled();
  });
});

describe('window.__benchFrames', () => {
  it('renders the asked frames, each followed by a GPU sync, and returns ms per frame', () => {
    const readPixels = vi.fn();
    const renderer = { render: vi.fn(), gl: { getContext: () => ({ readPixels, RGBA: 0, UNSIGNED_BYTE: 0 }) } };
    const ms = frameBench(renderer as never)(12);
    expect(renderer.render).toHaveBeenCalledTimes(12);
    expect(readPixels).toHaveBeenCalledTimes(12);
    expect(ms).toBeGreaterThanOrEqual(0);
  });
});
