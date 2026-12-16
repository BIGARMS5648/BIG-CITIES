import { describe, expect, test } from 'vitest';
import { matchGlob } from './glob.mjs';

describe('matchGlob', () => {
  test('* stays inside one segment', () => {
    expect(matchGlob('particles/*.png', 'particles/star.png')).toBe(true);
    expect(matchGlob('particles/*.png', 'particles/smoke/a.png')).toBe(false);
  });
  test('** crosses segments, including zero directories', () => {
    expect(matchGlob('ui/**', 'ui/blue/a.png')).toBe(true);
    expect(matchGlob('**/a.png', 'a.png')).toBe(true);
    expect(matchGlob('**/a.png', 'x/y/a.png')).toBe(true);
  });
  test('regex characters are literal and ? is one character', () => {
    expect(matchGlob('PNG (Transparent)/*.png', 'PNG (Transparent)/a.png')).toBe(true);
    expect(matchGlob('a.png', 'abpng')).toBe(false);
    expect(matchGlob('a?.png', 'ab.png')).toBe(true);
    expect(matchGlob('a?.png', 'a/.png')).toBe(false);
  });
});
