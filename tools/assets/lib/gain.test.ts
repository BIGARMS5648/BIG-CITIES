import { describe, expect, test } from 'vitest';
import { gainFor, parseMaxVolume } from './gain.mjs';

describe('gainFor', () => {
  test('brings the peak to -3 dBFS', () => {
    expect(gainFor(-9)).toBe(6);
    expect(gainFor(-0.5)).toBe(-2.5);
  });
  test('never boosts by more than 12 dB', () => {
    expect(gainFor(-40)).toBe(12);
    expect(gainFor(-15)).toBe(12);
  });
  test('silence stays as it is', () => {
    expect(gainFor(-Infinity)).toBe(0);
    expect(gainFor(NaN)).toBe(0);
  });
});

describe('parseMaxVolume', () => {
  test('reads the volumedetect line', () => {
    const log = '[Parsed_volumedetect_0 @ 0x1] mean_volume: -20.1 dB\n[Parsed_volumedetect_0 @ 0x1] max_volume: -4.2 dB\n';
    expect(parseMaxVolume(log)).toBe(-4.2);
    expect(parseMaxVolume('max_volume: 0.0 dB')).toBe(0);
  });
  test('-inf and missing', () => {
    expect(parseMaxVolume('max_volume: -inf dB')).toBe(-Infinity);
    expect(parseMaxVolume('nothing here')).toBeNull();
  });
});
