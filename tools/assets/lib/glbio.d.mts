import type { Document, NodeIO } from '@gltf-transform/core';
import type { BakedMesh } from './bake.mjs';

export interface KitMesh {
  /** Mesh and node name: `<model>` or `<model>@1`. */
  name: string;
  mesh: BakedMesh;
}

/** Resolves a zip entry name inside destDir, or throws if it would escape it. */
export function safeEntryPath(destDir: string, entryName: string): string;
/** Extracts the entries accepted by `keep` (default: all files) into destDir. Returns the number of files written. */
export function extractZip(zipBytes: Uint8Array, destDir: string, keep?: (name: string) => boolean): number;
/** NodeIO with every extension and the meshopt codec registered. */
export function createIO(): Promise<NodeIO>;
/** Reads a GLB with its external images; fails with the file name if a resource is missing. */
export function readModel(io: NodeIO, path: string): Promise<Document>;
/** Kit GLB bytes: one root node + one single-primitive mesh per entry, quantized and meshopt-compressed. */
export function encodeKit(io: NodeIO, meshes: KitMesh[]): Promise<Uint8Array>;
/** Throws unless the GLB holds exactly the named meshes, each one primitive with POSITION/NORMAL/COLOR_0 and no textures. */
export function verifyKit(io: NodeIO, bytes: Uint8Array, names: string[]): Promise<void>;
