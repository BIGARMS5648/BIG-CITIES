// The one place where external model colours are graded for rendering (see src/content/palette.ts):
// wraps an AssetStore so geometry() returns the model with graded vertex colours (and a single model's
// MODEL_RECOLOR replacements). Every renderer layer (terrain, cliffs, props, water colour sampling,
// roads and buildings) reads models through this wrapper; models of kits without grade bands and
// without replacements pass through unchanged (same geometry object).
import { BufferAttribute, BufferGeometry } from 'three';
import type { AssetStore } from '../assets/store';
import { MODEL_RECOLOR, modelColor, PALETTE_GRADE } from '../content/palette';

const GRADED = Symbol('graded');

const RAW = Symbol('raw');

type Graded = AssetStore & { [GRADED]: true; [RAW]: AssetStore };

/** The store behind a graded wrapper (or the store itself): colours exactly as the kit ships them. */
export function ungradedAssets(store: AssetStore): AssetStore {
  return (store as Partial<Graded>)[RAW] ?? store;
}

/**
 * Grades one geometry's colour attribute into a new geometry that shares every other attribute; `id`
 * (the model's id) applies its MODEL_RECOLOR entries. Without bands or entries the geometry is returned as is.
 */
export function gradeGeometry(kit: string, g: BufferGeometry, id = ''): BufferGeometry {
  const col = g.getAttribute('color');
  if (!col || (!PALETTE_GRADE[kit]?.length && !MODEL_RECOLOR[id]?.length)) return g;
  const out = new BufferGeometry();
  for (const name of Object.keys(g.attributes)) out.setAttribute(name, g.getAttribute(name));
  if (g.index) out.setIndex(g.index);
  for (const grp of g.groups) out.addGroup(grp.start, grp.count, grp.materialIndex);
  out.boundingBox = g.boundingBox;
  out.boundingSphere = g.boundingSphere;
  out.name = g.name;
  // A plain (non-interleaved) attribute with the source's element type, itemSize and normalized flag,
  // so graded and ungraded kits stay format-compatible in one BatchedMesh; alpha is kept if present.
  const n = col.itemSize;
  const Ctor = col.array.constructor as new (len: number) => typeof col.array;
  const attr = new BufferAttribute(new Ctor(col.count * n), n, col.normalized);
  for (let i = 0; i < col.count; i++) {
    const [r, gg, b] = modelColor(id, kit, col.getX(i), col.getY(i), col.getZ(i));
    if (n === 4) attr.setXYZW(i, r, gg, b, col.getW(i));
    else attr.setXYZ(i, r, gg, b);
  }
  out.setAttribute('color', attr);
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
        g = gradeGeometry(id.slice(0, id.indexOf('/')), store.geometry(id, lod), id);
        cache.set(key, g);
      }
      return g;
    },
  };
  return wrapped;
}
