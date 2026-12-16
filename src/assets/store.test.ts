import { BufferGeometry } from 'three';
import { describe, expect, test } from 'vitest';
import real from '../../public/assets/manifest.json';
import { parseManifest } from './manifest';
import { createAssetStore, progressFraction, type KitLoader } from './store';

const model = (kit: string, name: string, lods = 1) => ({
  id: `${kit}/${name}`, kit, size: [1, 2, 3], min: [0, 0, 0], tris: 10, lods,
});
const tiny = () => ({
  version: 'v1',
  kits: {
    a: { file: 'models/a.glb', bytes: 300, models: [model('a', 'one', 2), model('a', 'two')] },
    b: { file: 'models/b.glb', bytes: 100, models: [model('b', 'three')] },
  },
});

/** Stub kit loader: one distinct geometry per mesh name, recording the calls. */
function stubLoader() {
  const calls: string[] = [];
  const geos = new Map<string, BufferGeometry>();
  const loadKit: KitLoader = async (url, kit, onBytes) => {
    calls.push(url);
    onBytes(kit.bytes);
    const out = new Map<string, BufferGeometry>();
    for (const m of kit.models) {
      const name = m.id.split('/')[1];
      for (const mesh of m.lods > 1 ? [name, `${name}@1`] : [name]) {
        const g = new BufferGeometry();
        geos.set(`${m.id}${mesh.endsWith('@1') ? '@1' : ''}`, g);
        out.set(mesh, g);
      }
    }
    return out;
  };
  return { loadKit, calls, geos };
}

describe('parseManifest', () => {
  test('returns the size of city-kit-roads/road-straight from the real manifest', () => {
    const m = parseManifest(real);
    const info = m.models.get('city-kit-roads/road-straight');
    expect(info?.size).toEqual([1, 0.02, 1]);
    expect(Object.keys(m.kits)).toHaveLength(35);
  });
  test('rejects malformed manifests with a clear message', () => {
    expect(() => parseManifest(null)).toThrow(/manifest/);
    expect(() => parseManifest({ version: 1, kits: {} })).toThrow(/version/);
    expect(() => parseManifest({ version: 'v', kits: { a: { file: 'x', bytes: 1, models: [{ id: 'a/b' }] } } })).toThrow(/a\/b/);
    const wrongKit = { version: 'v', kits: { a: { file: 'x', bytes: 1, models: [model('b', 'c')] } } };
    expect(() => parseManifest(wrongKit)).toThrow(/kit/);
  });
});

describe('createAssetStore', () => {
  async function loaded(kits = ['a', 'b']) {
    const stub = stubLoader();
    const store = createAssetStore('./assets/', { loadKit: stub.loadKit, fetchManifest: async () => tiny() });
    await store.load(kits);
    return { store, ...stub };
  }

  test('has() is false for unknown ids and info() throws with the id', async () => {
    const { store } = await loaded();
    expect(store.has('a/one')).toBe(true);
    expect(store.has('a/missing')).toBe(false);
    expect(() => store.info('a/missing')).toThrow(/a\/missing/);
    expect(store.info('a/two').size).toEqual([1, 2, 3]);
  });

  test('has/info work before load only after the manifest is known', () => {
    const store = createAssetStore('./assets/', { loadKit: stubLoader().loadKit, fetchManifest: async () => tiny() });
    expect(store.has('a/one')).toBe(false);
    expect(() => store.info('a/one')).toThrow(/a\/one/);
  });

  test('geometry(id, lod) returns the LOD meshes and falls back to LOD0', async () => {
    const { store, geos } = await loaded();
    expect(store.geometry('a/one')).toBe(geos.get('a/one'));
    expect(store.geometry('a/one', 1)).toBe(geos.get('a/one@1'));
    expect(store.geometry('a/two', 1)).toBe(geos.get('a/two'));
  });

  test('geometry throws with the id for unknown models and for kits that are not loaded', async () => {
    const { store } = await loaded(['a']);
    expect(() => store.geometry('a/nope')).toThrow(/a\/nope/);
    expect(() => store.geometry('b/three')).toThrow(/b\/three/);
  });

  test('loading again only fetches new kits, with ?v=<version> on the URL', async () => {
    const stub = stubLoader();
    const store = createAssetStore('./assets/', { loadKit: stub.loadKit, fetchManifest: async () => tiny() });
    await store.load(['a']);
    await store.load(['a', 'b']);
    expect(stub.calls).toEqual(['./assets/models/a.glb?v=v1', './assets/models/b.glb?v=v1']);
  });

  test('an unknown kit fails the load with its name', async () => {
    const store = createAssetStore('./assets/', { loadKit: stubLoader().loadKit, fetchManifest: async () => tiny() });
    await expect(store.load(['zzz'])).rejects.toThrow(/zzz/);
  });

  test('progress is reported by bytes and ends at 1', async () => {
    const seen: number[] = [];
    const store = createAssetStore('./assets/', { loadKit: stubLoader().loadKit, fetchManifest: async () => tiny() });
    await store.load(['a', 'b'], (f) => seen.push(f));
    expect(seen.at(-1)).toBe(1);
    expect(seen.every((f, i) => i === 0 || f >= seen[i - 1])).toBe(true);
    expect(seen.every((f) => f >= 0 && f <= 1)).toBe(true);
  });

  test('limits parallel kit downloads to 4', async () => {
    const m = { version: 'v', kits: {} as Record<string, unknown> };
    for (let i = 0; i < 9; i++) m.kits[`k${i}`] = { file: `models/k${i}.glb`, bytes: 10, models: [model(`k${i}`, 'm')] };
    let running = 0, peak = 0;
    const loadKit: KitLoader = async (_u, kit, onBytes) => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--; onBytes(kit.bytes);
      return new Map([['m', new BufferGeometry()]]);
    };
    const store = createAssetStore('./a/', { loadKit, fetchManifest: async () => m });
    await store.load(Object.keys(m.kits));
    expect(peak).toBe(4);
  });

  test('concurrency stays at 4 when new load() calls are issued from inside loader completions', async () => {
    const m = { version: 'v', kits: {} as Record<string, unknown> };
    const names: string[] = [];
    for (let i = 0; i < 40; i++) {
      names.push(`k${i}`);
      m.kits[`k${i}`] = { file: `models/k${i}.glb`, bytes: 10, models: [model(`k${i}`, 'm')] };
    }
    let running = 0, peak = 0, next = 8;
    const pending: Promise<void>[] = [];
    // eslint-disable-next-line prefer-const
    let store: ReturnType<typeof createAssetStore>;
    const loadKit: KitLoader = async (_u, kit, onBytes) => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      // Right as this job finishes, other callers ask for more kits at several microtask depths.
      for (let depth = 0; depth < 8 && next < names.length; depth++) {
        const name = names[next++];
        let p: Promise<unknown> = Promise.resolve();
        for (let d = 0; d < depth; d++) p = p.then(() => undefined);
        pending.push(p.then(() => store.load([name])));
      }
      onBytes(kit.bytes);
      return new Map([['m', new BufferGeometry()]]);
    };
    store = createAssetStore('./a/', { loadKit, fetchManifest: async () => m });
    await store.load(names.slice(0, 8));
    while (pending.length) await pending.shift();
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBe(4);
  });

  test('methods can be destructured', async () => {
    const { store } = await loaded(['a']);
    const { geometry, info, has } = store;
    expect(has('a/one')).toBe(true);
    expect(info('a/one').id).toBe('a/one');
    expect(geometry('a/one')).toBeInstanceOf(BufferGeometry);
    expect(() => geometry('b/three')).toThrow(/b\/three.*not loaded/);
    expect(() => geometry('zz/none')).toThrow(/unknown model "zz\/none"/);
  });

  test('one shared vertex-colour material', async () => {
    const { store } = await loaded();
    const mat = store.material as import('three').MeshStandardMaterial;
    expect(store.material).toBe(mat);
    expect(mat.vertexColors).toBe(true);
    expect(mat.roughness).toBe(0.85);
    expect(mat.metalness).toBe(0);
  });
});

describe('progressFraction', () => {
  test('sums loaded bytes over the total, clamps, and handles an empty plan', () => {
    expect(progressFraction([100, 300], [100, 0])).toBe(0.25);
    expect(progressFraction([100, 300], [500, 300])).toBe(1);
    expect(progressFraction([], [])).toBe(1);
  });
});
