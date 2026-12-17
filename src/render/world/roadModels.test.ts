import { BufferAttribute, BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { ROAD_MODEL_CROPS, ROAD_TILES } from '../../content/roadTiles';
import { cropBelow, roadGeometry } from './roadModels';
import { fakeAssets } from './testAssets';

/** Two horizontal quads, at y = 0 and y = 0.5 (vertices 0-3 and 4-7). */
function twoLevels(indexed: boolean): BufferGeometry {
  const quad = (y: number) => [-0.5, y, -0.5, 0.5, y, -0.5, 0.5, y, 0.5, -0.5, y, 0.5];
  const pos = [...quad(0), ...quad(0.5)];
  const tri = [0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6];
  const g = new BufferGeometry();
  if (indexed) {
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('color', new BufferAttribute(new Uint16Array(24).fill(7), 3, true));
    g.setIndex(tri);
  } else {
    g.setAttribute('position', new BufferAttribute(new Float32Array(tri.flatMap((i) => pos.slice(i * 3, i * 3 + 3))), 3));
    g.setAttribute('color', new BufferAttribute(new Uint16Array(36).fill(7), 3, true));
  }
  return g;
}

const ys = (g: BufferGeometry) => {
  const p = g.getAttribute('position');
  const ids = g.index ? Array.from(g.index.array) : [...Array(p.count).keys()];
  return ids.map((i) => p.getY(i));
};

describe('cropBelow', () => {
  it('drops the triangles lying wholly below the height (indexed: a new index over the same attributes)', () => {
    const g = twoLevels(true);
    const c = cropBelow(g, 0.021);
    expect(c.index!.count).toBe(6);
    expect(ys(c).every((y) => y === 0.5)).toBe(true);
    expect(c.getAttribute('position')).toBe(g.getAttribute('position'));
    expect(c.boundingBox!.min.y).toBe(0.5); // the bounds of what is drawn, not of every vertex
    expect(g.index!.count).toBe(12); // the source is untouched
  });

  it('works on a non-indexed geometry (every attribute keeps the kept vertices, in order)', () => {
    const g = twoLevels(false);
    const c = cropBelow(g, 0.021);
    expect(c.index).toBeNull();
    expect(c.getAttribute('position').count).toBe(6);
    expect(c.getAttribute('color').count).toBe(6);
    expect((c.getAttribute('color') as BufferAttribute).normalized).toBe(true);
    expect(ys(c).every((y) => y === 0.5)).toBe(true);
  });

  it('keeps a triangle that reaches the height with one vertex', () => {
    const g = twoLevels(true);
    g.getAttribute('position').setY(1, 0.03); // vertex 1 belongs to one floor triangle only
    expect(cropBelow(g, 0.021).index!.count).toBe(6 + 3);
  });
});

describe('roadGeometry', () => {
  it('crops the models ROAD_MODEL_CROPS names, once per source geometry; others come through as they are', () => {
    const assets = fakeAssets();
    const bridge = ROAD_TILES.street.bridge.model!;
    expect(ROAD_MODEL_CROPS[bridge]).toBeDefined();
    const a = roadGeometry(assets, bridge);
    expect(a).not.toBe(assets.geometry(bridge));
    expect(ys(a).every((y) => y >= ROAD_MODEL_CROPS[bridge].below)).toBe(true);
    expect(roadGeometry(assets, bridge)).toBe(a);
    const straight = ROAD_TILES.street.straight.model!;
    expect(roadGeometry(assets, straight)).toBe(assets.geometry(straight));
  });

  it('refuses a crop that would leave nothing of a model', () => {
    const g = twoLevels(true);
    expect(() => cropBelow(g, 1, 'kit/model')).toThrow(/kit\/model/);
  });
});
