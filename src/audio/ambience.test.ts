import { describe, expect, it } from 'vitest';
import { ambienceTargets, createAmbienceMixer, type AmbienceScene } from './ambience';
import { FakeContext, flush } from './fakes';

const scene = (over: Partial<AmbienceScene> = {}): AmbienceScene => ({
  height: 20,
  road: 0,
  nature: 0,
  water: 0,
  buildings: 0,
  ...over,
});

describe('ambienceTargets', () => {
  it('raises wind and lowers the others when the camera is high', () => {
    const base = { road: 0.3, nature: 0.3, water: 0.3, buildings: 0.3 };
    const low = ambienceTargets(scene({ ...base, height: 20 }));
    const high = ambienceTargets(scene({ ...base, height: 150 }));
    expect(high.wind).toBeGreaterThan(low.wind);
    expect(high.wind).toBeCloseTo(1, 5);
    for (const l of ['traffic', 'nature', 'water', 'city'] as const) expect(high[l]).toBeLessThan(low[l]);
  });
  it('follows the tile mix', () => {
    const roads = ambienceTargets(scene({ road: 0.5 }));
    expect(roads.traffic).toBeGreaterThan(0.9);
    expect(roads.nature).toBe(0);
    const park = ambienceTargets(scene({ nature: 0.6, buildings: 0 }));
    expect(park.nature).toBeGreaterThan(park.city);
    expect(ambienceTargets(scene({ water: 0.5 })).water).toBeGreaterThan(0.9);
    expect(ambienceTargets(scene({ buildings: 0.7 })).city).toBeGreaterThan(0.9);
  });
  it('stays within 0..1 for out-of-range input', () => {
    const t = ambienceTargets(scene({ height: 9999, road: 5, nature: 5, water: 5, buildings: 5 }));
    for (const v of Object.values(t)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('createAmbienceMixer', () => {
  it('does nothing and requests nothing without files', async () => {
    const ctx = new FakeContext();
    const loads: string[] = [];
    const m = createAmbienceMixer({
      host: () => ({ ctx, out: ctx.destination }),
      files: {},
      load: async (f) => (loads.push(f), null),
      random: () => 0.5,
    });
    m.setScene(scene({ road: 1, height: 150 }));
    m.update(1);
    await flush();
    expect(loads).toEqual([]);
    expect(ctx.sources).toHaveLength(0);
  });

  it('starts a layer lazily at a random offset and chases its target over ~0.5 s', async () => {
    const ctx = new FakeContext();
    const loads: string[] = [];
    const m = createAmbienceMixer({
      host: () => ({ ctx, out: ctx.destination }),
      files: { traffic: 'traffic.mp3' },
      load: async (f) => (loads.push(f), { duration: 10 }),
      random: () => 0.25,
    });
    m.update(0.1);
    await flush();
    expect(loads).toEqual([]); // target is 0: not started
    m.setScene(scene({ road: 1 }));
    m.update(0.016);
    await flush();
    expect(loads).toEqual(['traffic.mp3']);
    expect(ctx.sources).toHaveLength(1);
    const src = ctx.sources[0];
    expect(src.loop).toBe(true);
    expect(src.startArgs).toEqual([0, 2.5]);
    const node = ctx.gains[ctx.gains.length - 1];
    m.update(0.5);
    const after = 1 - Math.exp(-(0.016 + 0.5) / 0.5);
    expect(node.gain.value).toBeCloseTo(after, 3);
    for (let i = 0; i < 100; i++) m.update(0.1);
    expect(node.gain.value).toBeCloseTo(1, 3);
  });

  it('does not retry a layer whose file failed to load', async () => {
    const ctx = new FakeContext();
    let calls = 0;
    const m = createAmbienceMixer({
      host: () => ({ ctx, out: ctx.destination }),
      files: { wind: 'wind.mp3' },
      load: async () => (calls++, null),
      random: () => 0,
    });
    for (let i = 0; i < 5; i++) {
      m.update(0.5);
      await flush();
    }
    expect(calls).toBe(1);
  });
});
