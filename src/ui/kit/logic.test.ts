import { describe, expect, test } from 'vitest';
import { nextTabIndex, placeTooltip, ratioToValue, sliderKeyValue, snapValue, valueToRatio } from './logic';

describe('snapValue', () => {
  test('rounds to the step grid anchored at min and clamps', () => {
    expect(snapValue(7.4, 0, 100, 5)).toBe(5);
    expect(snapValue(7.6, 0, 100, 5)).toBe(10);
    expect(snapValue(-3, 0, 100, 5)).toBe(0);
    expect(snapValue(130, 0, 100, 5)).toBe(100);
    expect(snapValue(3.3, 1, 10, 2)).toBe(3);
  });
  test('avoids floating-point residue for fractional steps', () => {
    expect(snapValue(0.30000000000000004, 0, 1, 0.1)).toBe(0.3);
    expect(snapValue(0.7, 0, 1, 0.05)).toBe(0.7);
  });
  test('a max that is not on the grid stays reachable', () => {
    expect(snapValue(99, 0, 98, 5)).toBe(98);
  });
});

describe('slider ratio conversion', () => {
  test('ratioToValue snaps; valueToRatio clamps into 0..1', () => {
    expect(ratioToValue(0.5, 0, 100, 1)).toBe(50);
    expect(ratioToValue(2, 0, 100, 1)).toBe(100);
    expect(ratioToValue(-1, 0, 100, 1)).toBe(0);
    expect(valueToRatio(25, 0, 100)).toBe(0.25);
    expect(valueToRatio(500, 0, 100)).toBe(1);
    expect(valueToRatio(5, 5, 5)).toBe(0);
  });
});

describe('sliderKeyValue', () => {
  const k = (key: string, shift = false, value = 50) => sliderKeyValue(key, shift, value, 0, 100, 5);
  test('arrows step, shift multiplies by ten, ends jump', () => {
    expect(k('ArrowRight')).toBe(55);
    expect(k('ArrowUp')).toBe(55);
    expect(k('ArrowLeft')).toBe(45);
    expect(k('ArrowDown')).toBe(45);
    expect(k('ArrowRight', true)).toBe(100);
    expect(k('ArrowLeft', true, 20)).toBe(0);
    expect(k('Home')).toBe(0);
    expect(k('End')).toBe(100);
    expect(k('PageUp')).toBe(100);
    expect(k('PageDown', false, 70)).toBe(20);
  });
  test('other keys are ignored', () => {
    expect(k('a')).toBeNull();
    expect(k('Enter')).toBeNull();
  });
});

describe('nextTabIndex', () => {
  test('arrow keys wrap and skip disabled tabs; Home/End jump', () => {
    const disabled = [false, true, false, false];
    expect(nextTabIndex('ArrowRight', 0, disabled)).toBe(2);
    expect(nextTabIndex('ArrowRight', 3, disabled)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, disabled)).toBe(3);
    expect(nextTabIndex('ArrowLeft', 2, disabled)).toBe(0);
    expect(nextTabIndex('Home', 3, disabled)).toBe(0);
    expect(nextTabIndex('End', 0, disabled)).toBe(3);
    expect(nextTabIndex('x', 0, disabled)).toBeNull();
  });
  test('returns null when nothing is enabled', () => {
    expect(nextTabIndex('ArrowRight', 0, [true, true])).toBeNull();
  });
});

describe('placeTooltip', () => {
  const view = { width: 800, height: 600 };
  const tip = { width: 200, height: 80 };
  test('prefers above, centred on the anchor', () => {
    const r = placeTooltip({ x: 300, y: 300, width: 100, height: 40 }, tip, view, 8, 8);
    expect(r).toEqual({ x: 250, y: 212, side: 'top' });
  });
  test('flips below when there is no room above', () => {
    const r = placeTooltip({ x: 300, y: 20, width: 100, height: 40 }, tip, view, 8, 8);
    expect(r.side).toBe('bottom');
    expect(r.y).toBe(68);
  });
  test('is clamped inside the viewport horizontally', () => {
    expect(placeTooltip({ x: 0, y: 300, width: 20, height: 40 }, tip, view, 8, 8).x).toBe(8);
    expect(placeTooltip({ x: 790, y: 300, width: 10, height: 40 }, tip, view, 8, 8).x).toBe(592);
  });
  test('never leaves the viewport vertically even with no good side', () => {
    const r = placeTooltip({ x: 300, y: 40, width: 100, height: 520 }, tip, { width: 800, height: 600 }, 8, 8);
    expect(r.y).toBeGreaterThanOrEqual(8);
    expect(r.y + tip.height).toBeLessThanOrEqual(592);
  });
});
