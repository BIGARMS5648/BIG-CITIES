import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { en } from './en';
import { ko } from './ko';
import { formatGameDate, formatMoney, formatNumber, locale, setLocale, setMissingKeyStrict, t, detectLocale } from './index';
import type { StringKey } from './ko';
import { ROAD_ERROR_KEYS } from '../../sim/roads/placement';

beforeEach(() => setLocale('ko'));
afterEach(() => setMissingKeyStrict(true));

describe('t', () => {
  test('formats numeric params for the active locale', () => {
    expect(t('hud.population', { n: 1200 })).toBe('인구 1,200');
    setLocale('en');
    expect(t('hud.population', { n: 1200 })).toBe('Population 1,200');
  });

  test('string params are inserted untouched and unknown placeholders are kept', () => {
    expect(t('hud.date', { y: '3', m: 4, w: 2, mon: 'x' })).toBe('3년 4월 2주');
    expect(t('hud.date', { y: 3 })).toBe('3년 {m}월 {w}주');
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

  test('every road command reason key has a ko and an en string', () => {
    for (const k of ROAD_ERROR_KEYS) {
      expect(ko, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });

  test('placeholders match between ko and en', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    // hud.date: Korean writes the month as a number, so it legitimately omits {mon}.
    const LOCALE_SPECIFIC = new Set<StringKey>(['hud.date']);
    for (const k of Object.keys(ko) as StringKey[]) {
      if (LOCALE_SPECIFIC.has(k)) continue;
      expect(ph(en[k]), k).toEqual(ph(ko[k]));
    }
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

describe('formatGameDate', () => {
  test('week-based calendar wording in both locales', () => {
    expect(formatGameDate(3, 4, 2)).toBe('3년 4월 2주');
    setLocale('en');
    expect(formatGameDate(3, 4, 2)).toBe('Year 3 · Apr · Week 2');
    expect(formatGameDate(1, 12, 4)).toBe('Year 1 · Dec · Week 4');
  });

  test('out-of-range month and week are clamped, never undefined or a raw key', () => {
    expect(formatGameDate(2, 0, 0)).toBe('2년 1월 1주');
    expect(formatGameDate(2, 13, 5)).toBe('2년 12월 4주');
    setLocale('en');
    expect(formatGameDate(2, 13, 5)).toBe('Year 2 · Dec · Week 4');
    expect(formatGameDate(2, 0, 0)).toBe('Year 2 · Jan · Week 1');
    expect(formatGameDate(2, Number.NaN, Number.NaN)).toBe('Year 2 · Jan · Week 1');
  });

  test('non-integers are truncated and years get no separator', () => {
    expect(formatGameDate(1234, 4.7, 2.9)).toBe('1234년 4월 2주');
    setLocale('en');
    expect(formatGameDate(12345, 4, 2)).toBe('Year 12345 · Apr · Week 2');
  });

  test('every month has a name in both tables', () => {
    for (let m = 1; m <= 12; m++) expect(ko).toHaveProperty(`cal.mon.${m}`);
  });
});
