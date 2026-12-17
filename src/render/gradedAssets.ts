// The one place where external model colours are graded for rendering (see src/content/palette.ts):
// wraps an AssetStore so geometry() returns the model with graded vertex colours. Every renderer
// layer (terrain, cliffs, props, water colour sampling, and later roads and buildings) reads models
// through this wrapper; kits without grade bands pass through unchanged (same geometry object).
import { BufferAttribute, BufferGeometry } from 'three';
import type { AssetStore } from '../assets/store';
import { gradeColor, PALETTE_GRADE } from '../content/palette';

const GRADED = Symbol('graded');

const RAW = Symbol('raw');

type Graded = AssetStore & { [GRADED]: true; [RAW]: AssetStore };

/** The store behind a graded wrapper (or the store itself): colours exactly as the kit ships them. */
export function ungradedAssets(store: AssetStore): AssetStore {
  return (store as Partial<Graded>)[RAW] ?? store;
}

/** Grades one geometry's colour attribute into a new geometry that shares every other attribute. */
export function gradeGeometry(kit: string, g: BufferGeometry): BufferGeometry {
  const col = g.getAttribute('color');
  if (!col || !PALETTE_GRADE[kit]?.length) return g;
  const out = new BufferGeometry();
  for (const name of Object.keys(g.attributes)) out.setAttribute(name, g.getAttribute(name));
  if (g.index) out.setIndex(g.index);
  for (const grp of g.groups) out.addGroup(grp.start, grp.count, grp.materialIndex);
  out.boundingBox = g.boundingBox;
  out.boundingSphere = g.boundingSphere;
  out.name = g.name;
  // A plain float attribute (the source may be interleaved or quantised); alpha is kept if present.
  const n = col.itemSize;
  const arr = new Float32Array(col.count * n);
  for (let i = 0; i < col.count; i++) {
    const [r, gg, b] = gradeColor(kit, col.getX(i), col.getY(i), col.getZ(i));
    arr[i * n] = r;
    arr[i * n + 1] = gg;
    arr[i * n + 2] = b;
    if (n === 4) arr[i * n + 3] = col.getW(i);
  }
  out.setAttribute('color', new BufferAttribute(arr, n));
  return out;
}

/** Wraps a store so its geometries come out graded. Idempotent. */
export function gradeAssets(store: AssetStore): AssetStore {
  if ((store as Partial<Graded>)[GRADED]) return store;
  const cache = new Map<string, BufferGeometry>();
  const wrapped: Graded = {
    [GRADED]: true,
    [RAW]: store,
    load: (kits, onProgress) => store.load(kits, onProgress),
    info: (id) => store.info(id),
    has: (id) => store.has(id),
    get material() {
      return store.material;
    },
    geometry(id, lod) {
      const key = `${id}@${lod ?? 0}`;
      let g = cache.get(key);
      if (!g) {
        g = gradeGeometry(id.slice(0, id.indexOf('/')), store.geometry(id, lod));
        cache.set(key, g);
      }
      return g;
    },
  };
  return wrapped;
}
