// Shape of public/assets/manifest.json (written by tools/assets/build-models.mjs).

export interface ModelInfo {
  /** "<kit>/<model>" */
  id: string;
  kit: string;
  size: [number, number, number];
  min: [number, number, number];
  tris: number;
  /** 1 (LOD0 only) or 2 (LOD0 + LOD1). */
  lods: number;
}

export interface KitEntry {
  /** Path relative to the assets folder, e.g. "models/city-kit-roads.glb". */
  file: string;
  bytes: number;
  models: ModelInfo[];
}

export interface Manifest {
  version: string;
  kits: Record<string, KitEntry>;
  /** Every model of every kit by id. */
  models: Map<string, ModelInfo>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTriple = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

function parseModel(kitName: string, raw: unknown): ModelInfo {
  if (!isObject(raw) || typeof raw.id !== 'string') throw new Error(`manifest: kit "${kitName}" has a model without an id`);
  const id = raw.id;
  const bad = (what: string): never => {
    throw new Error(`manifest: model "${id}" has invalid ${what}`);
  };
  if (raw.kit !== kitName || !id.startsWith(`${kitName}/`)) bad('kit');
  if (!isTriple(raw.size)) bad('size');
  if (!isTriple(raw.min)) bad('min');
  if (typeof raw.tris !== 'number' || !Number.isFinite(raw.tris)) bad('tris');
  if (raw.lods !== 1 && raw.lods !== 2) bad('lods');
  return raw as unknown as ModelInfo;
}

/** Validates the parsed JSON and indexes the models. Throws an Error that names what is wrong. */
export function parseManifest(json: unknown): Manifest {
  if (!isObject(json)) throw new Error('manifest: not an object');
  if (typeof json.version !== 'string' || !json.version) throw new Error('manifest: missing string "version"');
  if (!isObject(json.kits)) throw new Error('manifest: missing "kits"');
  const kits: Record<string, KitEntry> = {};
  const models = new Map<string, ModelInfo>();
  for (const [name, raw] of Object.entries(json.kits)) {
    if (!isObject(raw) || typeof raw.file !== 'string' || typeof raw.bytes !== 'number' || !Array.isArray(raw.models))
      throw new Error(`manifest: kit "${name}" needs file, bytes and models`);
    const list = raw.models.map((m) => parseModel(name, m));
    for (const m of list) models.set(m.id, m);
    kits[name] = { file: raw.file, bytes: raw.bytes, models: list };
  }
  return { version: json.version, kits, models };
}
