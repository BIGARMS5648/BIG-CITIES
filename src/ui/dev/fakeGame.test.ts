import { describe, expect, test } from 'vitest';
import { budgetTotals } from '../view';
import { previewPixels } from '../screens/mapPreview';
import { fakeGame } from './fakeGame';

const snapshot = (g: ReturnType<typeof fakeGame>['game']) => ({ stats: g.stats.value, feed: g.feed.value, budget: g.budget.value, ms: g.milestones.value });

describe('fakeGame', () => {
  test('the same options give the same city, step by step', () => {
    const a = fakeGame({ still: true, feed: 8 });
    const b = fakeGame({ still: true, feed: 8 });
    expect(snapshot(a.game)).toEqual(snapshot(b.game));
    for (let i = 0; i < 50; i++) {
      a.advance(30);
      b.advance(30);
    }
    expect(snapshot(a.game)).toEqual(snapshot(b.game));
  });

  test('query states land as asked', () => {
    const { game } = fakeGame({ still: true, money: -12000, feed: 8, sandbox: true, tool: 'road.street', inspect: 'building' });
    expect(game.stats.value.money).toBe(-12000);
    expect(game.feed.value).toHaveLength(8);
    expect(game.sandbox.value).toBe(true);
    expect(game.activeTool.value).toBe('road.street');
    expect(game.toolHint.value?.ok).toBe(true);
    expect(game.inspect.value?.kind).toBe('building');
    expect(game.budget.value.history.money.at(-1)).toBe(-12000);
    expect(Math.min(...game.budget.value.history.money)).toBeLessThan(0);
  });

  test('a broke city cannot afford a road; the hint says so', () => {
    const { game } = fakeGame({ still: true, money: -500, tool: 'road.street' });
    expect(game.toolHint.value).toMatchObject({ ok: false, textKey: 'err.noMoney' });
  });

  test('crossing a population target unlocks the milestone and celebrates it', () => {
    const { game, advance } = fakeGame({ still: true, reached: 1 });
    expect(game.celebration.value).toBeNull();
    for (let i = 0; i < 400 && game.celebration.value === null; i++) advance(60);
    expect(game.celebration.value).toBe(2);
    expect(game.milestones.value.find((m) => m.n === 2)?.reached).toBe(true);
    expect(game.categories.value.flatMap((c) => c.items).find((i) => i.id === 'road.highway')?.locked).toBeUndefined();
  });

  test('the weekly statement is the sum of its lines', () => {
    const { game } = fakeGame({ still: true });
    const t = budgetTotals(game.budget.value);
    expect(game.stats.value.weeklyIncome).toBe(t.income);
    expect(game.stats.value.weeklyExpense).toBe(t.expense);
  });

  test('loans: tier 1 can be taken once and repaid', async () => {
    const { game } = fakeGame({ still: true });
    const before = game.stats.value.money;
    expect((await game.takeLoan(1)).ok).toBe(true);
    expect(game.stats.value.money).toBe(before + 20000);
    expect((await game.takeLoan(1)).ok).toBe(false);
    expect((await game.takeLoan(3)).ok).toBe(false);
    expect((await game.repayLoan(game.budget.value.loans[0].id)).ok).toBe(true);
    expect(game.budget.value.loans).toHaveLength(0);
  });
});

describe('map preview pixels', () => {
  test('water and land colours, one pixel per tile', () => {
    const px = previewPixels({ height: new Uint8Array([0, 3, 0, 0]), water: new Uint8Array([0, 0, 1, 2]), width: 2, depth: 2 });
    expect(px).toHaveLength(16);
    expect([px[8], px[9], px[10], px[11]]).toEqual([58, 126, 184, 255]); // sea
    expect(px[12 + 2]).toBe(206); // river
    expect(px[3]).toBe(255);
  });
});
