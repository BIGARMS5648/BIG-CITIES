import { signal } from '@preact/signals';
import { en } from './en';
import { ko, type StringKey } from './ko';

export type { StringKey } from './ko';
export type Locale = 'ko' | 'en';

const STORAGE_KEY = 'bigcities.locale';
const TABLES: Record<Locale, Record<StringKey, string>> = { ko, en };

/** Picks the start-up locale: a stored choice wins; otherwise Korean unless the browser says another language. */
export function detectLocale(stored: string | null | undefined, browserLanguage: string | null | undefined): Locale {
  if (stored === 'ko' || stored === 'en') return stored;
  if (browserLanguage && !browserLanguage.toLowerCase().startsWith('ko')) return 'en';
  return 'ko';
}

function readStored(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function browserLanguage(): string | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.language;
}

function applyLang(l: Locale): void {
  if (typeof document !== 'undefined') document.documentElement.lang = l;
}

export const locale = signal<Locale>(detectLocale(readStored(), browserLanguage()));
applyLang(locale.value);

export function setLocale(l: Locale): void {
  locale.value = l;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, l);
  } catch {
    // Storage can be blocked (private mode); the choice then lasts for this session only.
  }
  applyLang(l);
}

let strict = import.meta.env.DEV;
/** Dev builds throw on a missing key so it is caught early; production returns the key instead. */
export function setMissingKeyStrict(on: boolean): void {
  strict = on;
}

const intl: Record<Locale, Intl.NumberFormat> = {
  ko: new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 20 }),
  en: new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 }),
};

export function formatNumber(n: number): string {
  return intl[locale.value].format(n);
}

/** `₵` + grouped digits, whole units; negative values read `-₵50`. */
export function formatMoney(n: number): string {
  const r = Math.round(n);
  const abs = Math.abs(r);
  return `${r < 0 ? '-' : ''}₵${new Intl.NumberFormat('en-US').format(abs)}`;
}

/** Looks up `key` in the active locale. Reading `locale.value` here subscribes signal-aware components to language changes. */
export function t(key: StringKey, params?: Record<string, string | number>): string {
  const raw = TABLES[locale.value][key];
  if (raw === undefined) {
    if (strict) throw new Error(`missing i18n key "${key}"`);
    return key;
  }
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params[name];
    if (v === undefined) return whole;
    return typeof v === 'number' ? formatNumber(v) : v;
  });
}

/** Static list so the i18n audit sees every month key as used. */
const MONTH_KEYS = ['cal.mon.1', 'cal.mon.2', 'cal.mon.3', 'cal.mon.4', 'cal.mon.5', 'cal.mon.6', 'cal.mon.7', 'cal.mon.8', 'cal.mon.9', 'cal.mon.10', 'cal.mon.11', 'cal.mon.12'] as const;

const clampInt = (v: number, lo: number, hi: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.trunc(v))) : lo);

/**
 * Game calendar date for the HUD: 7-day weeks, 4 weeks a month, 12 months a year; year, month and week of the month.
 * Month (1-12) and week (1-4) are clamped into range; numbers are passed as strings so they never get separators.
 */
export function formatGameDate(year: number, month: number, week: number): string {
  const m = clampInt(month, 1, 12);
  const y = Number.isFinite(year) ? Math.trunc(year) : 0;
  return t('hud.date', { y: String(y), m: String(m), mon: t(MONTH_KEYS[m - 1]), w: String(clampInt(week, 1, 4)) });
}
