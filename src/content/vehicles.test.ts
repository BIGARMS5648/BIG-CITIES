import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Rng } from '../sim/rng';
import { VEHICLES, pickModel, vehicleIndex } from './vehicles';

interface ManifestModel { id: string; size: [number, number, number] }
const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../public/assets/manifest.json'), 'utf8')) as {
  kits: Record<string, { models: ManifestModel[] }>;
};
const models = new Map(manifest.kits['car-kit'].models.map((m) => [m.id, m]));

describe('vehicle table', () => {
  it('matches the baked model sizes (length = size z, width = size x, within 0.01 tile)', () => {
    for (const v of VEHICLES) {
      const m = models.get(v.model);
      expect(m, v.model).toBeDefined();
      expect(Math.abs(v.length - m!.size[2]), `${v.id} length`).toBeLessThanOrEqual(0.01);
      expect(Math.abs(v.width - m!.size[0]), `${v.id} width`).toBeLessThanOrEqual(0.01);
    }
  });

  it('has unique ids, an index per id and every kind', () => {
    expect(new Set(VEHICLES.map((v) => v.id)).size).toBe(VEHICLES.length);
    VEHICLES.forEach((v, i) => expect(vehicleIndex(v.id)).toBe(i));
    expect(new Set(VEHICLES.map((v) => v.kind))).toEqual(new Set(['car', 'truck', 'service']));
  });

  it('pickModel picks only models of the kind, roughly by weight', () => {
    const rng = new Rng(1), counts = new Map<number, number>();
    for (let k = 0; k < 4000; k++) {
      const m = pickModel('car', rng);
      expect(VEHICLES[m].kind).toBe('car');
      counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    const sedan = vehicleIndex('sedan'), taxi = vehicleIndex('taxi');
    expect(counts.get(sedan)!).toBeGreaterThan(counts.get(taxi)! * 3); // weights 6 : 1
  });
});
