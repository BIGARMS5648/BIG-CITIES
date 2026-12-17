import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from '../content/i18n';
import type { FeedItem, MilestoneView } from './model';
import { budgetTotals, clockLabel, costLabel, demandBars, effectiveUiScale, graphScale, latestGate, groupFeed, nextMilestone, percent, saveErrorKey, signedMoney, upkeepLabel } from './view';

beforeEach(() => setLocale('en'));

describe('cost and upkeep labels', () => {
  test('per tile, each and free', () => {
    expect(costLabel({ cost: 30, costUnit: 'tile' })).toBe('₵30 per tile');
    expect(costLabel({ cost: 2500, costUnit: 'each' })).toBe('₵2,500');
    expect(costLabel({ cost: 30, costUnit: 'tile' }, true)).toBe('₵30/tile');
    expect(costLabel({ costUnit: 'free' })).toBe('Free');
    expect(costLabel({ cost: 0, costUnit: 'each' })).toBe('Free');
    setLocale('ko');
    expect(costLabel({ cost: 30, costUnit: 'tile' })).toBe('타일당 ₵30');
  });
  test('upkeep is weekly and absent when zero', () => {
    expect(upkeepLabel({ upkeep: 2, costUnit: 'tile' })).toBe('₵2 per tile weekly');
    expect(upkeepLabel({ upkeep: 120, costUnit: 'each' })).toBe('₵120 weekly');
    expect(upkeepLabel({ costUnit: 'each' })).toBeNull();
    expect(upkeepLabel({ upkeep: 0, costUnit: 'tile' })).toBeNull();
  });
});

describe('small formatters', () => {
  test('signed money', () => {
    expect(signedMoney(1240)).toBe('+₵1,240');
    expect(signedMoney(-50.4)).toBe('-₵50');
    expect(signedMoney(0)).toBe('₵0');
  });
  test('percent and clock', () => {
    expect(percent(0.784)).toBe('78%');
    expect(percent(2)).toBe('100%');
    expect(percent(Number.NaN)).toBe('0%');
    expect(clockLabel(8, 5)).toBe('08:05');
    expect(clockLabel(23, 59)).toBe('23:59');
  });
});

describe('demand bar mapping', () => {
  test('positive fills right, negative fills left, zero fills nothing', () => {
    expect(demandBars(0.6)).toEqual({ neg: 0, pos: 0.6 });
    expect(demandBars(-0.25)).toEqual({ neg: 0.25, pos: 0 });
    expect(demandBars(0)).toEqual({ neg: 0, pos: 0 });
  });
  test('clamps to -1..1 and treats NaN as no demand', () => {
    expect(demandBars(3)).toEqual({ neg: 0, pos: 1 });
    expect(demandBars(-7)).toEqual({ neg: 1, pos: 0 });
    expect(demandBars(Number.NaN)).toEqual({ neg: 0, pos: 0 });
  });
});

describe('feed grouping and capping', () => {
  let id = 0;
  const item = (key: string, extra: Partial<FeedItem> = {}): FeedItem => ({ id: ++id, level: 'warn', key: key as FeedItem['key'], day: 1, minuteOfDay: id, ...extra });

  test('newest first and capped', () => {
    const items = [item('a'), item('b'), item('c'), item('d')];
    const g = groupFeed(items, 3);
    expect(g.map((x) => x.item.key)).toEqual(['d', 'c', 'b']);
    expect(g.every((x) => x.count === 1)).toBe(true);
  });
  test('a run of the same message folds into one row keeping the newest', () => {
    const items = [item('a'), item('power', { at: { x: 1, z: 1 } }), item('power', { at: { x: 2, z: 2 } }), item('power', { at: { x: 3, z: 3 } })];
    const g = groupFeed(items, 8);
    expect(g).toHaveLength(2);
    expect(g[0].count).toBe(3);
    expect(g[0].item.at).toEqual({ x: 3, z: 3 });
  });
  test('different params or level are different messages; non-adjacent repeats are not folded', () => {
    const items = [item('m', { params: { n: 1 } }), item('m', { params: { n: 2 } }), item('m', { params: { n: 2 }, level: 'bad' }), item('x'), item('m', { params: { n: 2 }, level: 'bad' })];
    expect(groupFeed(items, 8).map((g) => g.count)).toEqual([1, 1, 1, 1, 1]);
  });
  test('a folded run counts as one row against the cap', () => {
    const items = [item('old'), ...Array.from({ length: 20 }, () => item('same')), item('new')];
    const g = groupFeed(items, 2);
    expect(g.map((x) => [x.item.key, x.count])).toEqual([['new', 1], ['same', 20]]);
  });
  test('empty feed', () => expect(groupFeed([], 5)).toEqual([]));
});

describe('budget totals', () => {
  test('totals are the sums of the lines', () => {
    const b = { income: [{ id: 'r', labelKey: 'budget.line.taxRes' as const, amount: 900 }, { id: 'c', labelKey: 'budget.line.taxCom' as const, amount: 340 }], expense: [{ id: 'roads', labelKey: 'budget.line.roads' as const, amount: 410 }] };
    expect(budgetTotals(b)).toEqual({ income: 1240, expense: 410, net: 830 });
    expect(budgetTotals({ income: [], expense: [] })).toEqual({ income: 0, expense: 0, net: 0 });
  });
});

describe('graph scaling', () => {
  test('positive series start at zero and round up', () => {
    const s = graphScale([[1200, 8300, 4000]], 100);
    expect([s.min, s.max]).toEqual([0, 10000]);
    expect(s.y(10000)).toBe(0);
    expect(s.y(0)).toBe(100);
    expect(s.ticks).toEqual([10000, 0]);
  });
  test('negative money puts the zero line inside the graph', () => {
    const s = graphScale([[5000, -1200, 300], [400]], 120);
    expect(s.min).toBe(-2000);
    expect(s.max).toBe(5000);
    expect(s.y(0)).toBeCloseTo((5000 / 7000) * 120);
    expect(s.y(-2000)).toBe(120);
    expect(s.ticks).toEqual([5000, 0, -2000]);
  });
  test('all negative keeps zero at the top', () => {
    const s = graphScale([[-300, -4100]], 50);
    expect([s.max, s.min]).toEqual([0, -5000]);
    expect(s.y(0)).toBe(0);
  });
  test('empty or flat-zero series still have height; out-of-range values are clamped', () => {
    const s = graphScale([[], [0, 0]], 80);
    expect(s.max - s.min).toBeGreaterThan(0);
    expect(s.y(0)).toBe(80);
    const t = graphScale([[10]], 10);
    expect(t.y(1e9)).toBe(0);
    expect(t.y(Number.NaN)).toBe(10);
  });
});

describe('milestones', () => {
  const ms: MilestoneView[] = [1, 2, 3].map((n) => ({ n, nameKey: 'goal.name.1', population: n * 1000, reached: n === 1, reward: 0, unlockKeys: [], parcels: 0 }));
  test('progress towards the next one from the previous target', () => {
    const r = nextMilestone(ms, 1500);
    expect(r?.milestone.n).toBe(2);
    expect(r?.fraction).toBe(0.5);
  });
  test('null when every milestone is reached', () => expect(nextMilestone(ms.map((m) => ({ ...m, reached: true })), 9999)).toBeNull());
});

describe('save errors', () => {
  test('each SaveError kind has its own message; anything else is an I/O failure', () => {
    expect(saveErrorKey({ kind: 'corrupt' })).toBe('save.err.corrupt');
    expect(saveErrorKey({ kind: 'too-new' })).toBe('save.err.tooNew');
    expect(saveErrorKey({ kind: 'quota' })).toBe('save.err.quota');
    expect(saveErrorKey({ kind: 'not-found' })).toBe('save.err.notFound');
    expect(saveErrorKey(new Error('x'))).toBe('save.err.io');
    expect(saveErrorKey(null)).toBe('save.err.io');
  });
});

describe('effectiveUiScale', () => {
  test('the setting, shrunk to fit a small window, never below 0.5', () => {
    expect(effectiveUiScale(1.3, 1280, 720)).toBe(1);
    expect(effectiveUiScale(1.3, 1920, 1080)).toBe(1.3);
    expect(effectiveUiScale(1, 960, 540)).toBe(0.75);
    expect(effectiveUiScale(1, 640, 360)).toBe(0.5);
    expect(effectiveUiScale(1, 320, 200)).toBe(0.5);
    expect(effectiveUiScale(0.85, 320, 200)).toBe(0.5);
    expect(effectiveUiScale(0.85, 1280, 720)).toBe(0.85);
  });
  test('the narrower side decides; bad sizes fall back to the floor', () => {
    expect(effectiveUiScale(1.3, 2560, 720)).toBe(1);
    expect(effectiveUiScale(1, Number.NaN, 720)).toBe(0.5);
  });
});

describe('percent', () => {
  test('caps at max', () => {
    expect(percent(1.3)).toBe('100%');
    expect(percent(1.3, 2)).toBe('130%');
  });
});

describe('latestGate', () => {
  test('a late result of an older request is dropped', async () => {
    const gate = latestGate();
    const shown: string[] = [];
    const request = (seed: string, ms: number) => {
      const id = gate.next();
      return new Promise<void>((r) => setTimeout(() => (gate.isLatest(id) && shown.push(seed), r()), ms));
    };
    await Promise.all([request('old', 30), request('new', 5)]);
    expect(shown).toEqual(['new']);
  });
});
