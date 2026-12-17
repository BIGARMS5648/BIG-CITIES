// Test support: an AssetStore stand-in for Node tests of the road layers (no GPU, no files).
import { BufferAttribute, BufferGeometry, MeshStandardMaterial } from 'three';
import type { AssetStore } from '../../assets/store';

/** A stand-in store: every model is a small quad with the attribute layout of the baked kits. */
export function fakeAssets(): AssetStore & { requested: Set<string> } {
  const requested = new Set<string>();
  const geo = () => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    g.setAttribute('color', new BufferAttribute(new Uint16Array(12).fill(30000), 3, true));
    g.setIndex([0, 2, 1, 0, 3, 2]);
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
      if (!cache.has(id)) cache.set(id, geo());
      return cache.get(id)!;
    },
    material: new MeshStandardMaterial({ vertexColors: true }),
  };
}

