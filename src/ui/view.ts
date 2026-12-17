// Pure helpers that turn game data into what the HUD shows (labels, bar fills, grouped notifications,
// totals, graph scales). Kept free of DOM so they can be unit-tested.
import { formatMoney, formatNumber, t, type StringKey } from '../content/i18n';
import type { BudgetView, BuildItem, FeedItem, MilestoneView } from './model';

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

/** Build cost as the player reads it: "₵30 per tile", "₵2,500", "Free"; `short` gives "₵30/tile" for item cards. */
export function costLabel(item: Pick<BuildItem, 'cost' | 'costUnit'>, short = false): string {
  if (item.costUnit === 'free' || !item.cost) return t('build.cost.free');
  if (item.costUnit === 'each') return formatMoney(item.cost);
  return t(short ? 'build.cost.tileShort' : 'build.cost.tile', { cost: formatMoney(item.cost) });
}

/** Weekly upkeep line, or null when the item costs nothing to keep. */
export function upkeepLabel(item: Pick<BuildItem, 'upkeep' | 'costUnit'>): string | null {
  if (!item.upkeep) return null;
  return t(item.costUnit === 'tile' ? 'build.upkeep.tile' : 'build.upkeep.each', { cost: formatMoney(item.upkeep) });
}

/** "+₵1,240" / "-₵50" / "₵0". */
export function signedMoney(n: number): string {
  const r = Math.round(n);
  return r > 0 ? `+${formatMoney(r)}` : formatMoney(r);
}

/** Width and height the HUD is laid out for at 100% UI size. */
export const UI_BASE_W = 1280;
export const UI_BASE_H = 720;
/** Smallest UI size the window may force, whatever the setting. */
export const UI_SCALE_FLOOR = 0.5;

/**
 * The UI size actually used: the setting, shrunk when the window is smaller than the base size
 * (never below UI_SCALE_FLOOR). The stored setting does not change.
 */
export function effectiveUiScale(setting: number, viewportW: number, viewportH: number): number {
  const fit = Math.max(UI_SCALE_FLOOR, Math.min(viewportW / UI_BASE_W, viewportH / UI_BASE_H));
  return Math.min(setting, Number.isFinite(fit) ? fit : UI_SCALE_FLOOR);
}

/** 0..1 → "78%" (`max` raises the cap, e.g. 2 for "130%"). */
export function percent(v01: number, max = 1): string {
  return `${formatNumber(Math.round(clamp(v01, 0, max) * 100))}%`;
}

/** "08:05" (24-hour clock, the same in both languages). */
export function clockLabel(hour: number, minute: number): string {
  const p = (n: number) => String(clamp(Math.trunc(n), 0, 59)).padStart(2, '0');
  return `${p(clamp(hour, 0, 23))}:${p(minute)}`;
}

/**
 * A demand value −1..1 as a two-sided bar around a centre line: `pos` fills to the right (more wanted),
 * `neg` to the left (too much). Out-of-range and NaN values are clamped.
 */
export function demandBars(d: number): { neg: number; pos: number } {
  const v = Number.isFinite(d) ? clamp(d, -1, 1) : 0;
  return { neg: v < 0 ? -v : 0, pos: v > 0 ? v : 0 };
}

export interface FeedGroup { item: FeedItem; count: number }

const sameMessage = (a: FeedItem, b: FeedItem) => a.key === b.key && a.level === b.level && JSON.stringify(a.params ?? {}) === JSON.stringify(b.params ?? {});

/**
 * Notifications newest first, with runs of the same message folded into one row with a count
 * (the newest of the run is kept, so its place and time stamp are current); at most `max` rows.
 * `items` is oldest first, as the game appends them.
 */
export function groupFeed(items: readonly FeedItem[], max: number): FeedGroup[] {
  const out: FeedGroup[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const last = out[out.length - 1];
    if (last && sameMessage(last.item, it)) last.count++;
    else {
      if (out.length === max) break;
      out.push({ item: it, count: 1 });
    }
  }
  return out;
}

/** Weekly totals; always the sum of the named lines, so the statement adds up on screen. */
export function budgetTotals(b: Pick<BudgetView, 'income' | 'expense'>): { income: number; expense: number; net: number } {
  const income = b.income.reduce((s, l) => s + l.amount, 0);
  const expense = b.expense.reduce((s, l) => s + l.amount, 0);
  return { income, expense, net: income - expense };
}

/** Rounds up to 1, 2 or 5 × 10^k. */
function niceCeil(v: number): number {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

export interface GraphScale { min: number; max: number; /** value → y in [0, height], 0 at the top */ y: (v: number) => number; ticks: number[] }

/**
 * Vertical scale for the money graph: always includes zero (so a dip below zero shows against the
 * zero line), rounded out to nice numbers, never zero-height. Ticks are min, 0 (when inside) and max.
 */
export function graphScale(series: readonly (readonly number[])[], height: number): GraphScale {
  let lo = 0;
  let hi = 0;
  for (const s of series) for (const v of s) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const max = hi > 0 ? niceCeil(hi) : lo < 0 ? 0 : 1;
  const min = lo < 0 ? -niceCeil(-lo) : 0;
  const span = max - min;
  const ticks = [max, ...(min < 0 && max > 0 ? [0] : []), min];
  return { min, max, ticks, y: (v) => ((max - clamp(v, min, max)) / span) * height };
}

/** The next milestone not yet reached and how far the population is towards it (0..1), or null when all are done. */
export function nextMilestone(ms: readonly MilestoneView[], population: number): { milestone: MilestoneView; fraction: number } | null {
  const sorted = [...ms].sort((a, b) => a.n - b.n);
  const i = sorted.findIndex((m) => !m.reached);
  if (i < 0) return null;
  const from = i > 0 ? sorted[i - 1].population : 0;
  const m = sorted[i];
  return { milestone: m, fraction: m.population > from ? clamp((population - from) / (m.population - from), 0, 1) : 1 };
}

const SAVE_ERRORS: Record<string, StringKey> = {
  corrupt: 'save.err.corrupt',
  'too-new': 'save.err.tooNew',
  quota: 'save.err.quota',
  io: 'save.err.io',
  'not-found': 'save.err.notFound',
};

/** Player-facing message for a rejected save operation (a SaveError's `kind`, or anything else). */
export function saveErrorKey(e: unknown): StringKey {
  const kind = typeof e === 'object' && e !== null ? (e as { kind?: unknown }).kind : undefined;
  return (typeof kind === 'string' && SAVE_ERRORS[kind]) || 'save.err.io';
}

/** Real date and time of a save, in the active language ("12월 16일 오후 3:05" / "Dec 16, 3:05 PM"). */
export function realTimeLabel(ms: number): string {
  return new Intl.DateTimeFormat(t('fmt.localeTag'), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms);
}

/**
 * Numbers requests so only the newest one's result is used: an older request that finishes late
 * (a map preview for a seed already typed over) is dropped.
 */
export function latestGate(): { next: () => number; isLatest: (id: number) => boolean } {
  let n = 0;
  return { next: () => ++n, isLatest: (id) => id === n };
}
