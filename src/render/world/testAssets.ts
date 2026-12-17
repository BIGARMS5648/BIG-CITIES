// Test support: an AssetStore stand-in for Node tests of the road layers (no GPU, no files).
import { BufferAttribute, BufferGeometry, MeshStandardMaterial } from 'three';
import type { AssetStore } from '../../assets/store';

/**
 * A stand-in store: every model is a small quad with the attribute layout of the baked kits. A road
 * bridge is two quads, like the kit's (a ground-level floor and the deck at 0.5).
 */
export function fakeAssets(): AssetStore & { requested: Set<string> } {
  const requested = new Set<string>();
  const geo = (id: string) => {
    const levels = id.endsWith('/road-bridge') ? [0, 0.5] : [0];
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(levels.flatMap((y) => [-0.5, y, -0.5, 0.5, y, -0.5, 0.5, y, 0.5, -0.5, y, 0.5])), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(levels.flatMap(() => [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0])), 3));
    g.setAttribute('color', new BufferAttribute(new Uint16Array(12 * levels.length).fill(30000), 3, true));
    g.setIndex(levels.flatMap((_, k) => [0, 2, 1, 0, 3, 2].map((i) => i + 4 * k)));
    return g;
  };
  const cache = new Map<string, BufferGeometry>();
  return {
    requested,
    load: async () => {},
    has: () => true,
    info: (id) => ({ id, kit: id.split('/')[0], size: [1, 0.02, 1], min: [-0.5, 0, -0.5], tris: 2, lods: 1 }),
    geometry: (id) => {
      requested.add(id);
      if (!cache.has(id)) cache.set(id, geo(id));
      return cache.get(id)!;
    },
    material: new MeshStandardMaterial({ vertexColors: true }),
  };
}

