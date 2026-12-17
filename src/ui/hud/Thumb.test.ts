import { describe, expect, test } from 'vitest';
import { parseAtlas, setThumbAtlas, thumbFrame } from './Thumb';

describe('thumbnail atlas', () => {
  test('a valid atlas keeps its good frames and drops broken ones', () => {
    const a = parseAtlas({ size: [512, 256], frames: { 'road.street': [0, 0, 64, 64], bad: [0, 0, -1, 64], worse: 'x' } }, 'thumbs.webp');
    expect(a).toEqual({ image: 'thumbs.webp', size: [512, 256], frames: { 'road.street': [0, 0, 64, 64] } });
  });

  test.each([null, 1, 'atlas', {}, { size: [1], frames: {} }, { size: [1, 1] }, { size: [1, Number.NaN], frames: {} }])('%j is no atlas', (raw) => {
    expect(parseAtlas(raw, 'thumbs.webp')).toBeNull();
  });

  test('an atlas without an image URL is no atlas', () => {
    expect(parseAtlas({ size: [1, 1], frames: {} }, '')).toBeNull();
  });

  test('frames come only from an atlas handed over; none means the icon stand-in', () => {
    setThumbAtlas(null);
    expect(thumbFrame('road.street')).toBeNull();
    setThumbAtlas(parseAtlas({ size: [128, 64], frames: { 'road.street': [64, 0, 64, 64] } }, 'thumbs.webp'));
    expect(thumbFrame('road.street')?.frame).toEqual([64, 0, 64, 64]);
    expect(thumbFrame('road.dirt')).toBeNull();
    setThumbAtlas(null);
  });
});
