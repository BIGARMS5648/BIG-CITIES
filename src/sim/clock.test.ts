import { describe, expect, test } from 'vitest';
import { Clock, TICKS_PER_GAME_MINUTE, calendar } from './clock';

const TICKS_PER_HOUR = 60 * TICKS_PER_GAME_MINUTE;
const advanceBy = (c: Clock, n: number) => { for (let i = 0; i < n; i++) c.advance(); };

describe('Clock', () => {
  test('a new game starts on day 1 at 08:00', () => {
    const c = new Clock();
    expect(c.tick).toBe(0);
    expect(c.day).toBe(1);
    expect(c.minuteOfDay).toBe(8 * 60);
    expect(c.hour).toBe(8);
    expect(c.weekday).toBe(0);
    expect(c.week).toBe(0);
    expect(c.isNewHour()).toBe(false);
    expect(c.isNewDay()).toBe(false);
  });

  test('four ticks make one game minute', () => {
    expect(TICKS_PER_GAME_MINUTE).toBe(4);
    const c = new Clock();
    advanceBy(c, 3);
    expect(c.minuteOfDay).toBe(480);
    c.advance();
    expect(c.minuteOfDay).toBe(481);
  });

  test('isNewHour is true exactly on the tick that starts an hour', () => {
    const c = new Clock();
    const hours: number[] = [];
    for (let i = 0; i < 3 * TICKS_PER_HOUR; i++) { c.advance(); if (c.isNewHour()) hours.push(c.tick); }
    expect(hours).toEqual([TICKS_PER_HOUR, 2 * TICKS_PER_HOUR, 3 * TICKS_PER_HOUR]);
    expect(c.hour).toBe(11);
  });

  test('the day rolls over at midnight and weeks have seven days', () => {
    const c = new Clock();
    advanceBy(c, 16 * TICKS_PER_HOUR - 1);
    expect(c.day).toBe(1);
    expect(c.minuteOfDay).toBe(1439);
    c.advance();
    expect(c.isNewDay()).toBe(true);
    expect(c.isNewHour()).toBe(true);
    expect(c.day).toBe(2);
    expect(c.minuteOfDay).toBe(0);
    expect(c.weekday).toBe(1);
    expect(c.isNewWeek()).toBe(false);
    c.advance();
    expect(c.isNewDay()).toBe(false);

    const w = new Clock(16 * TICKS_PER_HOUR + 6 * 24 * TICKS_PER_HOUR - 1); // last tick of day 7
    expect(w.day).toBe(7);
    expect(w.weekday).toBe(6);
    w.advance();
    expect(w.day).toBe(8);
    expect(w.isNewDay()).toBe(true);
    expect(w.isNewWeek()).toBe(true);
    expect(w.weekday).toBe(0);
    expect(w.week).toBe(1);
  });
});

describe('calendar', () => {
  test('7-day weeks, 4-week months, 12 months a year', () => {
    expect(calendar(1)).toEqual({ year: 1, month: 1, week: 1, weekday: 0 });
    expect(calendar(7)).toEqual({ year: 1, month: 1, week: 1, weekday: 6 });
    expect(calendar(8)).toEqual({ year: 1, month: 1, week: 2, weekday: 0 });
    expect(calendar(28)).toEqual({ year: 1, month: 1, week: 4, weekday: 6 });
    expect(calendar(29)).toEqual({ year: 1, month: 2, week: 1, weekday: 0 });
    expect(calendar(2 * 28 + 7 + 1)).toEqual({ year: 1, month: 3, week: 2, weekday: 0 }); // "3월 2주"
    expect(calendar(336)).toEqual({ year: 1, month: 12, week: 4, weekday: 6 });
    expect(calendar(337)).toEqual({ year: 2, month: 1, week: 1, weekday: 0 });
  });

  test('rejects days before day 1', () => {
    expect(() => calendar(0)).toThrow(RangeError);
    expect(() => calendar(1.5)).toThrow(RangeError);
  });
});
