// The geometry the road layers (RoadLayer, GhostLayer) draw for a model: the kit model less the part
// that content/roadTiles.ts ROAD_MODEL_CROPS leaves out (the road-bridge's underpass floor). A crop is
// data, applied to the triangles: nothing is painted over.
import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';
import type { AssetStore } from '../../assets/store';
import { ROAD_MODEL_CROPS } from '../../content/roadTiles';

/**
 * A geometry without the triangles that lie wholly below `below` (model units above the origin).
 * Indexed: a new index over the same attributes. Non-indexed: new attributes holding the kept
 * vertices. The source is not changed. Throws (naming `id`) when nothing would be left.
 */
export function cropBelow(g: BufferGeometry, below: number, id = g.name): BufferGeometry {
  const pos = g.getAttribute('position');
  const index = g.index;
  const n = index ? index.count : pos.count;
  const at = (k: number) => (index ? index.getX(k) : k);
  const kept: number[] = []; // first corner (index position) of each kept triangle
  for (let k = 0; k + 2 < n; k += 3) {
    if (Math.max(pos.getY(at(k)), pos.getY(at(k + 1)), pos.getY(at(k + 2))) >= below) kept.push(k);
  }
  if (!kept.length) throw new Error(`cropBelow: a crop at ${below} leaves nothing of ${id}`);
  const out = new BufferGeometry();
  out.name = g.name;
  if (index) {
    for (const name of Object.keys(g.attributes)) out.setAttribute(name, g.getAttribute(name));
    const Ctor = index.array.constructor as new (len: number) => Uint16Array | Uint32Array;
    const arr = new Ctor(kept.length * 3);
    kept.forEach((k, t) => {
      for (let c = 0; c < 3; c++) arr[t * 3 + c] = at(k + c);
    });
    out.setIndex(new BufferAttribute(arr, 1));
  } else {
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name);
      const Ctor = a.array.constructor as new (len: number) => typeof a.array;
      const s = a.itemSize;
      const attr = new BufferAttribute(new Ctor(kept.length * 3 * s), s, a.normalized);
      kept.forEach((k, t) => {
        for (let c = 0; c < 3; c++) for (let j = 0; j < s; j++) attr.setComponent(t * 3 + c, j, a.getComponent(k + c, j));
      });
      out.setAttribute(name, attr);
    }
  }
  // Bounds of the kept triangles only (an indexed crop still holds the dropped vertices; three's
  // computeBoundingBox would count them, and BatchedMesh takes a geometry's bounds as they are).
  const box = new Box3(), v = new Vector3();
  const p = out.getAttribute('position'), ix = out.index;
  for (let i = 0, m = ix ? ix.count : p.count; i < m; i++) box.expandByPoint(v.fromBufferAttribute(p, ix ? ix.getX(i) : i));
  out.boundingBox = box;
  out.boundingSphere = box.getBoundingSphere(new Sphere());
  return out;
}

const cropped = new WeakMap<BufferGeometry, BufferGeometry>();

/** The geometry a road layer draws for `id` (cropped per ROAD_MODEL_CROPS; once per source geometry). */
export function roadGeometry(assets: AssetStore, id: string): BufferGeometry {
  const g = assets.geometry(id);
  const crop = ROAD_MODEL_CROPS[id];
  if (!crop) return g;
  let c = cropped.get(g);
  if (!c) {
    c = cropBelow(g, crop.below, id);
    cropped.set(g, c);
  }
  return c;
}
