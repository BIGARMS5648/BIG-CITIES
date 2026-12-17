import { describe, expect, test } from 'vitest';
import { Zone } from '../sim/types';
import { BUILDINGS, BUILDING_BY_ID, LOT_SIZES, MAX_LOT_SPAN } from './buildings';

/** Design sheet §B as amended (controller ruling on 16A): group → capacity by level (households for residential, jobs otherwise). */
const SHEET: [string, Zone, number, number, [number, number, number]][] = [
  ['res.low', Zone.ResLow, 1, 1, [1, 2, 3]],
  ['res.low', Zone.ResLow, 2, 1, [2, 3, 5]],
  ['res.low', Zone.ResLow, 1, 2, [2, 3, 5]],
  ['res.low', Zone.ResLow, 2, 2, [3, 5, 8]],
  ['res.high', Zone.ResHigh, 1, 1, [4, 6, 9]],
  ['res.high', Zone.ResHigh, 1, 2, [8, 13, 20]],
  ['res.high', Zone.ResHigh, 2, 2, [18, 30, 46]],
  ['com.low', Zone.ComLow, 1, 1, [4, 6, 9]],
  ['com.low', Zone.ComLow, 2, 1, [8, 12, 18]],
  ['com.low', Zone.ComLow, 1, 2, [8, 12, 18]],
  ['com.low', Zone.ComLow, 2, 2, [14, 22, 34]],
  ['com.high', Zone.ComHigh, 1, 2, [12, 20, 32]],
  ['com.high', Zone.ComHigh, 2, 2, [28, 46, 72]],
  ['office', Zone.Office, 1, 2, [16, 26, 42]],
  ['office', Zone.Office, 2, 2, [36, 60, 96]],
  ['ind', Zone.Industry, 2, 2, [14, 20, 28]],
  ['ind', Zone.Industry, 3, 2, [22, 32, 44]],
];

describe('building defs', () => {
  test('exactly one def per (group, level) of the design sheet, with its capacities', () => {
    expect(SHEET).toHaveLength(17);
    expect(BUILDINGS).toHaveLength(51);
    for (const [prefix, zone, w, d, caps] of SHEET) {
      for (const level of [1, 2, 3] as const) {
        const matches = BUILDINGS.filter((b) => b.zone === zone && b.w === w && b.d === d && b.level === level);
        expect(matches, `${prefix} ${w}x${d} L${level}`).toHaveLength(1);
        const def = matches[0];
        expect(def.id).toBe(`${prefix}.${w}x${d}.${level}`);
        const res = zone === Zone.ResLow || zone === Zone.ResHigh;
        expect(def.households).toBe(res ? caps[level - 1] : 0);
        expect(def.jobs).toBe(res ? 0 : caps[level - 1]);
      }
    }
  });

  test('ids are unique and well formed; defs carry no looks', () => {
    expect(new Set(BUILDINGS.map((b) => b.id)).size).toBe(BUILDINGS.length);
    for (const b of BUILDINGS) {
      expect(b.id).toMatch(/^(res\.low|res\.high|com\.low|com\.high|office|ind)\.[1-3]x[1-3]\.[1-3]$/);
      expect(Object.keys(b).sort()).toEqual(['d', 'households', 'id', 'jobs', 'level', 'w', 'zone']);
      expect(BUILDING_BY_ID.get(b.id)).toBe(b);
    }
  });

  test('lot sizes per zone list the largest lot first (deeper first among equal areas); MAX_LOT_SPAN covers every lot', () => {
    expect(LOT_SIZES[Zone.ResLow]).toEqual([[2, 2], [1, 2], [2, 1], [1, 1]]);
    expect(LOT_SIZES[Zone.ComLow]).toEqual([[2, 2], [1, 2], [2, 1], [1, 1]]);
    expect(LOT_SIZES[Zone.None]).toEqual([]);
    for (let z = Zone.ResLow; z <= Zone.Office; z++) {
      const areas = LOT_SIZES[z].map(([w, d]) => w * d);
      expect(areas.length).toBeGreaterThan(0);
      expect([...areas].sort((a, b) => b - a)).toEqual(areas);
      for (const [w, d] of LOT_SIZES[z]) expect(Math.max(w, d)).toBeLessThanOrEqual(MAX_LOT_SPAN);
    }
  });
});
