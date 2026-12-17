import { describe, expect, test } from 'vitest';
import { Sim } from '../sim';
import { Rng } from '../rng';
import { MAP_W, Zone, tileIdx } from '../types';
import { testWorld, type TestMap } from '../roads/testWorld';
import { ko } from '../../content/i18n/ko';
import { en } from '../../content/i18n/en';
import { ZONE_ERROR_KEYS } from './zones';
import { DefaultCityEnv } from './env';

/** A sandbox Sim on a hand-drawn world, with a street along drawing row `row` from column 0 to `len - 1`. */
function streetSim(ascii: string, row: number, len: number): { sim: Sim; m: TestMap } {
  const m = testWorld(ascii);
  const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
  expect(sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, row), to: m.idx(len - 1, row), mode: 'auto' })).toMatchObject({ ok: true });
  sim.takeDelta();
  return { sim, m };
}
const blank = (w: number, h: number) => Array.from({ length: h }, () => '.'.repeat(w)).join('\n');
const paint = (sim: Sim, m: TestMap, zone: Zone, x0: number, z0: number, x1: number, z1: number) =>
  sim.apply({ t: 'zone.paint', zone, x0: m.x0 + x0, z0: m.z0 + z0, x1: m.x0 + x1, z1: m.z0 + z1 });

describe('zone.paint', () => {
  test('paints at a straight-line distance of 1 or 2 from a serving road: not 3, not diagonally', () => {
    const { sim, m } = streetSim(blank(12, 13), 6, 6); // street on row 6, columns 0..5
    const r = paint(sim, m, Zone.ResLow, 0, 0, 11, 12);
    expect(r.ok).toBe(true);
    for (let z = 0; z < 13; z++) {
      for (let x = 0; x < 12; x++) {
        const onRoad = z === 6 && x <= 5;
        const sameColumn = x <= 5 && Math.abs(z - 6) <= 2;
        const sameRow = z === 6 && x - 5 <= 2;
        expect(m.w.zone[m.idx(x, z)], `${x},${z}`).toBe(!onRoad && (sameColumn || sameRow) ? Zone.ResLow : Zone.None);
      }
    }
    expect(m.w.zone[m.idx(7, 6)]).toBe(Zone.ResLow); // distance 2 along the row
    expect(m.w.zone[m.idx(8, 6)]).toBe(Zone.None); // distance 3
    expect(m.w.zone[m.idx(6, 5)]).toBe(Zone.None); // diagonal to the road's end
    expect(m.w.zone[m.idx(2, 3)]).toBe(Zone.None); // distance 3 along the column
    expect(r.count).toBe([...m.w.zone].filter((v) => v === Zone.ResLow).length);
    expect(r.cost).toBe(0);
  });

  test('refuses roads, water, reserved, unowned and built tiles, and counts them as blocked', () => {
    const { sim, m } = streetSim('......\n.~B...\n......', 0, 6);
    m.w.reserved[m.idx(4, 2)] = 1; // (a roundabout centre: kept off the street, whose tiles beside it would count as its ring)
    const plan = sim.query({ q: 'zonePlan', zone: Zone.ComLow, x0: m.x0, z0: m.z0, x1: m.x0 + 5, z1: m.z0 + 2 });
    expect(plan.blocked).toBe(6 + 3); // the street row, water, building, reserved
    expect(plan.tiles).not.toContain(m.idx(1, 1));
    expect(plan.tiles).toHaveLength(18 - 9);
    // Unowned: the parcel east of the start parcel (x ≥ 144).
    const edge = testWorld(blank(4, 2), { x0: 142 });
    const s2 = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: edge.w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    s2.apply({ t: 'road.build', type: 'street', from: edge.idx(0, 0), to: edge.idx(1, 0), mode: 'auto' });
    const p2 = s2.query({ q: 'zonePlan', zone: Zone.ResLow, x0: 142, z0: 101, x1: 145, z1: 101 });
    expect(p2.tiles).toEqual([tileIdx(142, 101), tileIdx(143, 101)]);
    expect(p2.blocked).toBe(2);
  });

  test('a highway gives no zoning reach (lots.test.ts covers ramps, bridges and rings)', () => {
    const m = testWorld(blank(10, 5));
    const sim = new Sim({ seed: 1, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    expect(sim.apply({ t: 'road.build', type: 'highway', from: m.idx(0, 2), to: m.idx(9, 2), mode: 'auto' })).toMatchObject({ ok: true });
    expect(paint(sim, m, Zone.ResLow, 0, 0, 9, 4)).toEqual({ ok: false, reason: 'err.zone.nothing' });
  });

  test('nothing to change → err.zone.nothing; bad input → err.badCommand; the rectangle is clamped to the map', () => {
    const { sim, m } = streetSim(blank(6, 3), 1, 6);
    expect(paint(sim, m, Zone.ResLow, 0, 0, 5, 0)).toMatchObject({ ok: true, count: 6 });
    expect(paint(sim, m, Zone.ResLow, 0, 0, 5, 0)).toEqual({ ok: false, reason: 'err.zone.nothing' });
    expect(sim.apply({ t: 'zone.paint', zone: 9 as Zone, x0: 0, z0: 0, x1: 1, z1: 1 })).toEqual({ ok: false, reason: 'err.badCommand' });
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: 0.5, z0: 0, x1: 1, z1: 1 })).toEqual({ ok: false, reason: 'err.badCommand' });
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: -50, z0: -50, x1: -1, z1: -1 })).toEqual({ ok: false, reason: 'err.zone.nothing' });
    expect(sim.apply({ t: 'zone.paint', zone: Zone.ResLow, x0: MAP_W + 5, z0: 0, x1: -5, z1: 1 })).toEqual({ ok: false, reason: 'err.zone.nothing' });
  });

  test('zonePlan and preview agree with the command and change nothing', () => {
    const { sim, m } = streetSim(blank(8, 5), 2, 8);
    const rect = { zone: Zone.Industry, x0: m.x0 - 2, z0: m.z0, x1: m.x0 + 9, z1: m.z0 + 4 };
    const h = sim.hash();
    const plan = sim.query({ q: 'zonePlan', ...rect });
    const pre = sim.preview({ t: 'zone.paint', ...rect });
    expect(sim.hash()).toBe(h);
    expect(sim.takeDelta()).toBeNull();
    const r = sim.apply({ t: 'zone.paint', ...rect });
    expect(r).toEqual(pre);
    expect(r.count).toBe(plan.tiles.length);
    expect(plan.tiles.every((i) => m.w.zone[i] === Zone.Industry)).toBe(true);
    expect([...plan.tiles].sort((a, b) => a - b)).toEqual(plan.tiles);
  });

  test('painting is undoable and redoable; erasing (Zone.None) is too', () => {
    const { sim, m } = streetSim(blank(6, 3), 1, 6);
    const h0 = sim.hash();
    paint(sim, m, Zone.ComLow, 0, 0, 5, 2);
    const h1 = sim.hash();
    expect(paint(sim, m, Zone.None, 0, 0, 2, 2)).toMatchObject({ ok: true, count: 6 });
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(sim.hash()).toBe(h1);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(sim.hash()).toBe(h0);
    expect(sim.apply({ t: 'redo' }).ok).toBe(true);
    expect(sim.hash()).toBe(h1);
  });

  test('tiles under a building are never repainted and refuse erasing', () => {
    const { sim, m } = streetSim(blank(6, 3), 1, 6);
    paint(sim, m, Zone.ResLow, 0, 0, 5, 0);
    for (let i = 0; i < 40; i++) sim.step(); // grows on row 0
    const built = [0, 1, 2, 3, 4, 5].filter((x) => m.w.buildingAt[m.idx(x, 0)] !== 0);
    expect(built.length).toBeGreaterThan(0);
    const plan = sim.query({ q: 'zonePlan', zone: Zone.ComLow, x0: m.x0, z0: m.z0, x1: m.x0 + 5, z1: m.z0 });
    expect(plan.tiles.some((i) => m.w.buildingAt[i] !== 0)).toBe(false);
    const erase = sim.query({ q: 'zonePlan', zone: Zone.None, x0: m.x0, z0: m.z0, x1: m.x0 + 5, z1: m.z0 });
    expect(erase.blocked).toBe(built.length);
    sim.apply({ t: 'zone.paint', zone: Zone.None, x0: m.x0, z0: m.z0, x1: m.x0 + 5, z1: m.z0 });
    for (const x of built) expect(m.w.zone[m.idx(x, 0)]).toBe(Zone.ResLow);
  });

  test('undoing a paint once buildings stand on every tile of it is refused as stale (partial undo: growth.test.ts)', () => {
    const { sim, m } = streetSim(blank(6, 3), 1, 6);
    sim.env = new DefaultCityEnv(); // placeholder demand: homes grow with nobody to move in (households.test.ts has the real one)
    sim.history.clear();
    paint(sim, m, Zone.ResLow, 0, 0, 5, 2);
    for (let i = 0; i < 100; i++) sim.step();
    for (let x = 0; x < 6; x++) for (const z of [0, 2]) expect(m.w.buildingAt[m.idx(x, z)], `${x},${z}`).not.toBe(0);
    const before = sim.hash();
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(before);
    for (let x = 0; x < 6; x++) for (const z of [0, 2]) expect(m.w.zone[m.idx(x, z)], `${x},${z}`).toBe(Zone.ResLow);
  });

  test('every zone reason key and the city notification have ko and en strings', () => {
    for (const k of [...ZONE_ERROR_KEYS, 'notify.city.noRoadAccess']) {
      expect(ko, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });
});
