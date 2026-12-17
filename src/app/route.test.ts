import { describe, expect, it } from 'vitest';
import { parseRoute, parseSeed } from './route';

describe('parseRoute', () => {
  it('starts a new valley game by default', () => {
    expect(parseRoute('')).toEqual({
      kind: 'game', start: { seed: 1, preset: 'valley', sandbox: false }, quality: 'high', mode: 'worker',
    });
  });

  it('reads preset, seed and sandbox', () => {
    const r = parseRoute('?preset=bay&seed=42&sandbox=1');
    expect(r).toMatchObject({ kind: 'game', start: { seed: 42, preset: 'bay', sandbox: true } });
  });

  it('routes ?gallery and ?scene=gallery to the gallery', () => {
    expect(parseRoute('?gallery').kind).toBe('gallery');
    expect(parseRoute('?gallery&lang=en')).toMatchObject({ kind: 'gallery', locale: 'en' });
    expect(parseRoute('?scene=gallery').kind).toBe('gallery');
  });

  it('routes ?scene=<name> to that scene, whatever its name', () => {
    expect(parseRoute('?scene=terrain-bay')).toMatchObject({ kind: 'scene', name: 'terrain-bay' });
    expect(parseRoute('?scene=game-valley')).toMatchObject({ kind: 'scene', name: 'game-valley' });
    expect(parseRoute('?scene=nope')).toMatchObject({ kind: 'scene', name: 'nope' });
  });

  it('reads the shared options on every route', () => {
    const r = parseRoute('?scene=terrain-bay&inline=1&quality=low&lang=ko&scale=0.85');
    expect(r).toMatchObject({ mode: 'inline', quality: 'low', locale: 'ko', uiScale: 0.85 });
    expect(parseRoute('?quality=ultra')).toMatchObject({ quality: 'ultra' });
  });

  it('ignores unknown quality, language and scale values', () => {
    const r = parseRoute('?quality=max&lang=fr&scale=-2');
    expect(r.quality).toBe('high');
    expect('locale' in r).toBe(false);
    expect('uiScale' in r).toBe(false);
    expect('uiScale' in parseRoute('?scale=abc')).toBe(false);
  });

  it('throws a readable error for an unknown preset or a bad seed', () => {
    expect(() => parseRoute('?preset=nope')).toThrow(/unknown map preset "nope"/);
    expect(() => parseRoute('?seed=abc')).toThrow(/invalid seed "abc"/);
    expect(() => parseRoute('?seed=1.5')).toThrow(/invalid seed/);
    expect(() => parseRoute('?seed=-3')).toThrow(/invalid seed/);
  });

  it('?load=<slot> starts a game from that slot, whatever else is given', () => {
    expect(parseRoute('?load=manual-test')).toMatchObject({ kind: 'game', start: { loadSlot: 'manual-test' } });
    expect(parseRoute('?load=auto-1&preset=nope')).toMatchObject({ start: { loadSlot: 'auto-1' } });
    expect(parseRoute('?load=')).toMatchObject({ start: { preset: 'valley' } });
  });
});

describe('parseSeed', () => {
  it('defaults to 1 and rejects anything but a whole number', () => {
    expect(parseSeed(null)).toBe(1);
    expect(parseSeed('77')).toBe(77);
    expect(() => parseSeed('abc')).toThrow(/invalid seed "abc"/);
  });
});
