// One BatchedMesh holding placed copies of a fixed set of models. Every instance change (add, move,
// remove) goes through this class, and each one drops the mesh's cached bounds: three computes a
// BatchedMesh's bounding sphere once, at its first frustum test, and never refreshes it, so without
// this an instance added later (a road built after the first frame, a preview) would be culled in the
// main and shadow passes. The sphere is recomputed lazily, at most once per frame, at the next test.
import { BatchedMesh, type BufferGeometry, type Material, Matrix4, Quaternion, Vector3 } from 'three';
import type { RoadPlacement } from './roadPlacements';

export class PlacementBatch {
  readonly mesh: BatchedMesh;
  private readonly slots = new Map<string, number>();
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly p = new Vector3();
  private readonly s = new Vector3();
  private readonly up = new Vector3(0, 1, 0);

  constructor(geometries: ReadonlyMap<string, BufferGeometry>, capacity: number, material: Material) {
    let verts = 0, idx = 0;
    for (const g of geometries.values()) {
      verts += g.getAttribute('position').count;
      idx += g.getIndex()?.count ?? g.getAttribute('position').count;
    }
    this.mesh = new BatchedMesh(Math.max(16, capacity), Math.max(1, verts), Math.max(1, idx), material);
    for (const [id, g] of geometries) this.slots.set(id, this.mesh.addGeometry(g));
  }

  has(id: string): boolean {
    return this.slots.has(id);
  }

  /** Adds an instance of placement `pl`, lifted by `dy`; returns its instance id. */
  add(pl: RoadPlacement, dy = 0): number {
    const gid = this.slots.get(pl.id);
    if (gid === undefined) throw new Error(`PlacementBatch: model "${pl.id}" was not declared`);
    const mesh = this.mesh;
    if (mesh.instanceCount >= mesh.maxInstanceCount) mesh.setInstanceCount(Math.ceil(mesh.maxInstanceCount * 1.5));
    const id = mesh.addInstance(gid);
    this.place(id, pl, dy);
    return id;
  }

  /** Moves instance `id` to placement `pl`, lifted by `dy`. */
  place(id: number, pl: RoadPlacement, dy: number): void {
    this.q.setFromAxisAngle(this.up, pl.rotY);
    this.p.set(pl.x, pl.y + dy, pl.z);
    this.s.set(pl.scale, pl.scale * (pl.sy ?? 1), pl.scale);
    this.mesh.setMatrixAt(id, this.m.compose(this.p, this.q, this.s));
    this.boundsChanged();
  }

  remove(id: number): void {
    this.mesh.deleteInstance(id);
    this.boundsChanged();
  }

  dispose(): void {
    this.mesh.dispose();
  }

  private boundsChanged(): void {
    this.mesh.boundingSphere = null;
    this.mesh.boundingBox = null;
  }
}
