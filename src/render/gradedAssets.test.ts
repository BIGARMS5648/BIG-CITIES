import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { gradeColor } from '../content/palette';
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

  it('keeps float colours as floats and shares the other attributes', () => {
    const g = geometry(new BufferAttribute(new Float32Array([0.1, 0.8, 0.6]), 3));
    const out = gradeGeometry('nature-kit', g);
    expect(out.getAttribute('color').array).toBeInstanceOf(Float32Array);
    expect(out.getAttribute('position')).toBe(g.getAttribute('position'));
  });
});
