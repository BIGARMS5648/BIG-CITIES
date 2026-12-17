import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { gradeColor, MODEL_RECOLOR, TUNNEL_LOOK } from '../content/palette';
import { gradeGeometry } from './gradedAssets';

function geometry(colors: BufferAttribute): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(colors.count * 3), 3));
  g.setAttribute('color', colors);
  return g;
}

describe('gradeGeometry', () => {
  it('returns the same geometry for kits without grade bands', () => {
    const g = geometry(new BufferAttribute(new Float32Array([0.1, 0.8, 0.6]), 3));
    expect(gradeGeometry('city-kit-commercial', g)).toBe(g);
  });

  it('keeps the colour format (element type, itemSize, normalized) so BatchedMesh can mix kits', () => {
    const src = new BufferAttribute(new Uint16Array([10000, 55000, 47000, 65535]), 4, true);
    const out = gradeGeometry('nature-kit', geometry(src)).getAttribute('color') as BufferAttribute;
    expect(out).not.toBe(src);
    expect(out.array).toBeInstanceOf(Uint16Array);
    expect(out.itemSize).toBe(4);
    expect(out.normalized).toBe(true);
    const want = gradeColor('nature-kit', src.getX(0), src.getY(0), src.getZ(0));
    expect(out.getX(0)).toBeCloseTo(want[0], 4);
    expect(out.getY(0)).toBeCloseTo(want[1], 4);
    expect(out.getZ(0)).toBeCloseTo(want[2], 4);
    expect(out.getW(0)).toBeCloseTo(1, 4);
  });

  it("replaces a model's listed colour outright after the kit's grade, and grades the rest as usual", () => {
    // road-block-kit/tunnel-opening as shipped: its stone, and the dark navy floor of the opening that the
    // kit's water band would turn into a saturated blue.
    const u16 = (c: readonly number[]) => c.map((v) => Math.round(v * 65535));
    const stone = [0.658381, 0.55201, 0.450782], navy = [0.038209, 0.05127, 0.149966];
    const src = () => new BufferAttribute(new Uint16Array([...u16(stone), ...u16(navy)]), 3, true);
    const id = 'road-block-kit/tunnel-opening';
    expect(MODEL_RECOLOR[id]).toEqual([{ from: navy, to: TUNNEL_LOOK.floor }]);
    const out = gradeGeometry('road-block-kit', geometry(src()), id).getAttribute('color');
    const want = gradeColor('road-block-kit', src().getX(0), src().getY(0), src().getZ(0));
    expect([out.getX(0), out.getY(0), out.getZ(0)].map((v, i) => v - want[i]).every((d) => Math.abs(d) < 1e-4)).toBe(true);
    expect([out.getX(1), out.getY(1), out.getZ(1)].map((v, i) => Math.abs(v - TUNNEL_LOOK.floor[i]))).toSatisfy((d: number[]) => d.every((x) => x < 1e-4));
    // Another model of the kit keeps the kit's grade for the same colour.
    const other = gradeGeometry('road-block-kit', geometry(src()), 'road-block-kit/dirt-path-straight').getAttribute('color');
    const graded = gradeColor('road-block-kit', src().getX(1), src().getY(1), src().getZ(1));
    expect(Math.abs(other.getZ(1) - graded[2])).toBeLessThan(1e-4);
    expect(Math.abs(other.getZ(1) - TUNNEL_LOOK.floor[2])).toBeGreaterThan(0.05);
  });

  it("applies a model's replacements even when its kit has no grade bands", () => {
    // Bands come with the kit, replacements with the model id: a kit without bands is no shortcut past them.
    const navy = MODEL_RECOLOR['road-block-kit/tunnel-opening']![0].from;
    const g = geometry(new BufferAttribute(new Float32Array(navy), 3));
    const out = gradeGeometry('city-kit-roads', g, 'road-block-kit/tunnel-opening');
    expect(out).not.toBe(g);
    expect(Array.from(out.getAttribute('color').array)).toEqual(TUNNEL_LOOK.floor.map(Math.fround));
    expect(gradeGeometry('city-kit-roads', g, 'city-kit-roads/road-straight')).toBe(g);
  });

  it('keeps float colours as floats and shares the other attributes', () => {
    const g = geometry(new BufferAttribute(new Float32Array([0.1, 0.8, 0.6]), 3));
    const out = gradeGeometry('nature-kit', g);
    expect(out.getAttribute('color').array).toBeInstanceOf(Float32Array);
    expect(out.getAttribute('position')).toBe(g.getAttribute('position'));
  });
});
