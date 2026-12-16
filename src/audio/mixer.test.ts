import { describe, expect, it } from 'vitest';
import {
  distanceGain,
  heightGain,
  sliderToGain,
  spatialize,
  VoiceLimiter,
  type Listener,
} from './mixer';

describe('sliderToGain', () => {
  it('maps the slider ends and the middle on a dB curve', () => {
    expect(sliderToGain(0)).toBe(0);
    expect(sliderToGain(1)).toBeCloseTo(1, 10);
    expect(sliderToGain(0.5)).toBeCloseTo(0.1, 10);
  });
  it('clamps out-of-range input', () => {
    expect(sliderToGain(-1)).toBe(0);
    expect(sliderToGain(2)).toBeCloseTo(1, 10);
  });
  it('is strictly increasing', () => {
    let prev = 0;
    for (let v = 0.05; v <= 1; v += 0.05) {
      const g = sliderToGain(v);
      expect(g).toBeGreaterThan(prev);
      prev = g;
    }
  });
});

describe('VoiceLimiter', () => {
  it('rejects a 4th concurrent voice and a request 10 ms after the last', () => {
    const l = new VoiceLimiter(3, 40);
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('a', 10)).toBe(false); // too soon
    expect(l.allow('a', 40)).toBe(true);
    expect(l.allow('a', 80)).toBe(true);
    expect(l.allow('a', 120)).toBe(false); // 4th concurrent
    expect(l.allow('a', 130)).toBe(false);
  });
  it('allows a new voice after one is released', () => {
    const l = new VoiceLimiter(3, 40);
    for (const t of [0, 40, 80]) expect(l.allow('a', t)).toBe(true);
    expect(l.allow('a', 120)).toBe(false);
    l.release('a');
    expect(l.allow('a', 160)).toBe(true);
  });
  it('tracks ids independently and ignores surplus releases', () => {
    const l = new VoiceLimiter(1, 0);
    l.release('b');
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('b', 0)).toBe(true);
    expect(l.allow('a', 1)).toBe(false);
  });
  it('a rejected request does not push the gap forward', () => {
    const l = new VoiceLimiter(3, 40);
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('a', 30)).toBe(false);
    expect(l.allow('a', 41)).toBe(true);
  });
});

describe('positional mixing', () => {
  const at = (over: Partial<Listener> = {}): Listener => ({ x: 100, z: 100, height: 20, yaw: 0, ...over });

  it('is full within 12 tiles, silent beyond 60, monotonic in between', () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(12)).toBe(1);
    expect(distanceGain(60)).toBe(0);
    expect(distanceGain(200)).toBe(0);
    let prev = 1;
    for (let d = 13; d < 60; d += 3) {
      const g = distanceGain(d);
      expect(g).toBeLessThan(prev);
      prev = g;
    }
    expect(distanceGain(36)).toBeCloseTo(0.5, 10);
  });

  it('scales down with camera height: 20 -> 1, 150 -> 0.35', () => {
    expect(heightGain(0)).toBe(1);
    expect(heightGain(20)).toBe(1);
    expect(heightGain(150)).toBeCloseTo(0.35, 10);
    expect(heightGain(400)).toBeCloseTo(0.35, 10);
    expect(heightGain(85)).toBeCloseTo(0.675, 10);
  });

  it('combines distance and height', () => {
    expect(spatialize(at({ height: 150 }), 100, 100).gain).toBeCloseTo(0.35, 10);
    expect(spatialize(at(), 100 + 70, 100).gain).toBe(0);
  });

  it('pans by the offset relative to the camera yaw', () => {
    // Facing north, east is on the right.
    expect(spatialize(at(), 120, 100).pan).toBeGreaterThan(0.5);
    expect(spatialize(at(), 80, 100).pan).toBeLessThan(-0.5);
    // Straight ahead (north) or on top of the listener: centred.
    expect(spatialize(at(), 100, 80).pan).toBeCloseTo(0, 10);
    expect(spatialize(at(), 100, 100).pan).toBe(0);
    // Facing east (yaw = +90 deg), south is on the right and east is ahead.
    const east = at({ yaw: Math.PI / 2 });
    expect(spatialize(east, 100, 120).pan).toBeGreaterThan(0.5);
    expect(spatialize(east, 120, 100).pan).toBeCloseTo(0, 10);
  });

  it('keeps pan within [-1, 1]', () => {
    for (const [x, z] of [[1e6, 0], [-1e6, 3], [100.0001, 100]]) {
      const p = spatialize(at(), x, z).pan;
      expect(Math.abs(p)).toBeLessThanOrEqual(1);
    }
  });
});
