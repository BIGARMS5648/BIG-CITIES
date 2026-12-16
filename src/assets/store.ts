// Runtime loader for the kit GLBs: every model is a geometry that is drawn with one shared material.
import { BufferGeometry, MeshStandardMaterial, type Material, type Mesh } from 'three';
import { parseManifest, type KitEntry, type Manifest, type ModelInfo } from './manifest';

export type { ModelInfo } from './manifest';

export interface AssetStore {
  /** Loads the manifest (once) and the listed kits; kits that are already loaded are skipped. */
  load(kits: string[], onProgress?: (fraction: number) => void): Promise<void>;
  /** LOD0 or LOD1 geometry; LOD1 falls back to LOD0 when the model has none. Throws (naming the id) if unknown or not loaded. */
  geometry(id: string, lod?: number): BufferGeometry;
  info(id: string): ModelInfo;
  has(id: string): boolean;
  readonly material: Material;
}

/** Loads one kit GLB and returns its geometries by mesh name (`<model>` / `<model>@1`). */
export type KitLoader = (url: string, kit: KitEntry, onBytes: (loaded: number) => void) => Promise<Map<string, BufferGeometry>>;

export interface AssetStoreDeps {
  loadKit?: KitLoader;
  fetchManifest?: (url: string) => Promise<unknown>;
}

const MAX_PARALLEL = 4;

/** Loaded bytes over total bytes, 0..1 (an empty plan is complete). */
export function progressFraction(totals: number[], loaded: number[]): number {
  const total = totals.reduce((a, b) => a + b, 0);
  if (total <= 0) return 1;
  let done = 0;
  for (let i = 0; i < totals.length; i++) done += Math.min(loaded[i] ?? 0, totals[i]);
  return done / total;
}

async function defaultFetchManifest(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`cannot load ${url}: HTTP ${res.status}`);
  return res.json();
}

const defaultLoadKit: KitLoader = async (url, kit, onBytes) => {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(url, (e) => {
    if (e.lengthComputable) onBytes(Math.min(e.loaded, kit.bytes));
  });
  const out = new Map<string, BufferGeometry>();
  gltf.scene.traverse((o) => {
    if ((o as Mesh).isMesh) out.set(o.name, (o as Mesh).geometry);
  });
  onBytes(kit.bytes);
  return out;
};

export function createAssetStore(baseUrl: string, deps: AssetStoreDeps = {}): AssetStore {
  const loadKit = deps.loadKit ?? defaultLoadKit;
  const fetchManifest = deps.fetchManifest ?? defaultFetchManifest;
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });

  let manifest: Manifest | null = null;
  let manifestPromise: Promise<Manifest> | null = null;
  const geometries = new Map<string, BufferGeometry>(); // "<id>" and "<id>@1"
  const kitPromises = new Map<string, Promise<void>>();
  const kitBytes = new Map<string, number>(); // bytes loaded so far per kit, for progress
  let running = 0;
  const waiting: Array<() => void> = [];

  async function slot<T>(work: () => Promise<T>): Promise<T> {
    // A finishing job hands its slot straight to the next waiter, so `running` never dips
    // below the limit while someone waits (a newcomer cannot slip in between).
    if (running >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
    else running++;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  function getManifest(): Promise<Manifest> {
    manifestPromise ??= fetchManifest(`${base}manifest.json`)
      .then((json) => (manifest = parseManifest(json)))
      .catch((err) => {
        manifestPromise = null;
        throw err;
      });
    return manifestPromise;
  }

  function ensureKit(name: string, m: Manifest): Promise<void> {
    let p = kitPromises.get(name);
    if (p) return p;
    const kit = m.kits[name];
    if (!kit) return Promise.reject(new Error(`unknown kit "${name}"`));
    kitBytes.set(name, 0);
    p = slot(async () => {
      const meshes = await loadKit(`${base}${kit.file}?v=${m.version}`, kit, (n) => kitBytes.set(name, n));
      for (const model of kit.models) {
        const lod0 = meshes.get(model.id.slice(name.length + 1));
        if (!lod0) throw new Error(`kit "${name}" has no mesh for "${model.id}"`);
        geometries.set(model.id, lod0);
        const lod1 = model.lods > 1 ? meshes.get(`${model.id.slice(name.length + 1)}@1`) : undefined;
        if (lod1) geometries.set(`${model.id}@1`, lod1);
      }
      kitBytes.set(name, kit.bytes);
    });
    p.catch(() => kitPromises.delete(name));
    kitPromises.set(name, p);
    return p;
  }

  const has = (id: string) => manifest?.models.has(id) ?? false;
  const info = (id: string): ModelInfo => {
    const found = manifest?.models.get(id);
    if (!found) throw new Error(`unknown model "${id}"`);
    return found;
  };
  const geometry = (id: string, lod = 0): BufferGeometry => {
    const g = (lod > 0 ? geometries.get(`${id}@1`) : undefined) ?? geometries.get(id);
    if (!g) throw new Error(has(id) ? `model "${id}" is not loaded (load its kit first)` : `unknown model "${id}"`);
    return g;
  };

  return {
    material,
    geometry,
    info,
    has,
    async load(kits, onProgress) {
      const m = await getManifest();
      const unknown = kits.filter((k) => !m.kits[k]);
      if (unknown.length) throw new Error(`unknown kit(s): ${unknown.join(', ')}`);
      const unique = [...new Set(kits)];
      const totals = unique.map((k) => m.kits[k].bytes);
      const report = () => onProgress?.(progressFraction(totals, unique.map((k) => kitBytes.get(k) ?? 0)));
      const timer = onProgress ? setInterval(report, 50) : undefined;
      try {
        await Promise.all(unique.map((k) => ensureKit(k, m).then(report)));
      } finally {
        clearInterval(timer);
      }
      report();
    },
  };
}
