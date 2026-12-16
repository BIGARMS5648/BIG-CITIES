import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { en } from './en';
import { ko } from './ko';
import { formatMoney, formatNumber, locale, setLocale, setMissingKeyStrict, t, detectLocale } from './index';
import type { StringKey } from './ko';

beforeEach(() => setLocale('ko'));
afterEach(() => setMissingKeyStrict(true));

describe('t', () => {
  test('formats numeric params for the active locale', () => {
    expect(t('hud.population', { n: 1200 })).toBe('인구 1,200');
    setLocale('en');
    expect(t('hud.population', { n: 1200 })).toBe('Population 1,200');
  });

  test('string params are inserted untouched and unknown placeholders are kept', () => {
    expect(t('hud.date', { y: '3', m: 4, d: 5 })).toBe('3년 4월 5일');
    expect(t('hud.date', { y: 3 })).toBe('3년 {m}월 {d}일');
  });

  test('a missing key throws in strict (dev) mode and returns the key otherwise', () => {
    const bad = 'no.such.key' as StringKey;
    expect(() => t(bad)).toThrow(/no\.such\.key/);
    setMissingKeyStrict(false);
    expect(t(bad)).toBe('no.such.key');
  });

  test('ko and en have exactly the same keys, and no empty strings', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
    for (const v of [...Object.values(ko), ...Object.values(en)]) expect(v.trim()).not.toBe('');
  });

  test('placeholders match between ko and en', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(ko) as StringKey[]) expect(ph(en[k]), k).toEqual(ph(ko[k]));
  });

  test('every map preset has a name and a description', () => {
    for (const p of ['plains', 'valley', 'bay', 'highlands', 'islands']) {
      expect(ko).toHaveProperty(`map.${p}.name`);
      expect(ko).toHaveProperty(`map.${p}.desc`);
    }
  });
});

describe('locale', () => {
  test('setLocale updates the signal', () => {
    setLocale('en');
    expect(locale.value).toBe('en');
    setLocale('ko');
    expect(locale.value).toBe('ko');
  });

  test('detectLocale prefers a stored value, then the browser language, defaulting to ko', () => {
    expect(detectLocale('en', 'ko-KR')).toBe('en');
    expect(detectLocale('ko', 'en-US')).toBe('ko');
    expect(detectLocale(null, 'ko-KR')).toBe('ko');
    expect(detectLocale(null, 'en-GB')).toBe('en');
    expect(detectLocale(null, undefined)).toBe('ko');
    expect(detectLocale('fr', 'en-US')).toBe('en');
  });
});

describe('formatters', () => {
  test('formatMoney uses a currency sign and thousands separators', () => {
    expect(formatMoney(84200)).toBe('₵84,200');
    expect(formatMoney(-50)).toBe('-₵50');
    expect(formatMoney(0)).toBe('₵0');
    expect(formatMoney(1234567)).toBe('₵1,234,567');
  });

  test('formatMoney rounds to whole units and never prints -0', () => {
    expect(formatMoney(12.6)).toBe('₵13');
    expect(formatMoney(-0.2)).toBe('₵0');
  });

  test('formatNumber groups digits', () => {
    expect(formatNumber(1200)).toBe('1,200');
    expect(formatNumber(-3000)).toBe('-3,000');
    expect(formatNumber(0.5)).toBe('0.5');
  });
});

describe('document language', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('is set when the start-up locale is resolved, and again by setLocale', async () => {
    const root = { lang: '' };
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('navigator', { language: 'en-US' });
    vi.resetModules();
    const fresh = await import('./index');
    expect(root.lang).toBe('en');
    fresh.setLocale('ko');
    expect(root.lang).toBe('ko');
  });
});
