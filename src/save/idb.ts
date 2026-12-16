// IndexedDB side of the slot store: opening the database, promise wrappers and the backend that
// implements the atomic slot write. Database `big-cities` v1 has two object stores, both keyed
// by slot name: `meta` (SlotInfo, small, read by list()) and `data` (SaveData, multi-MB).
import { SaveError } from '../sim/save/migrate';
import type { SlotBackend, SlotInfo } from './slots';

export const DB_NAME = 'big-cities';
export const DB_VERSION = 1;
export const META_STORE = 'meta';
export const DATA_STORE = 'data';
/** Staging keys of in-flight writes live in the data store under this prefix. */
export const TMP_PREFIX = 'tmp:';
export const DEFAULT_BLOCKED_MS = 3000;

/** QuotaExceededError → 'quota', everything else → 'io'. SaveErrors pass through. */
export function toSaveError(e: unknown, what: string): SaveError {
  if (e instanceof SaveError) return e;
  const name = (e as { name?: unknown } | null)?.name;
  if (name === 'QuotaExceededError') return new SaveError('quota', `${what}: storage quota exceeded`, { cause: e });
  return new SaveError('io', `${what}: ${e instanceof Error ? e.message : 'storage error'}`, { cause: e });
}

/**
 * Opens (and on first use creates) the database. Rejects when `open` throws or fails, or when the
 * request is still pending after `blockedMs` (e.g. blocked by another tab holding an old version);
 * a database that opens after that is closed again.
 */
export function openDatabase(factory: IDBFactory, blockedMs: number = DEFAULT_BLOCKED_MS): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('IndexedDB open timed out (blocked)')); }
    }, blockedMs);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [META_STORE, DATA_STORE]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) { db.close(); return; }
      settled = true;
      clearTimeout(timer);
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
  });
}

const result = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

/**
 * Resolves when the transaction has committed; rejects with its error when it aborts. The caller
 * may fail synchronously before awaiting it, so an unobserved rejection is silenced here.
 */
function complete(tx: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
  });
  done.catch(() => {});
  return done;
}

export class IdbBackend implements SlotBackend {
  readonly persistent = true;
  constructor(private readonly db: IDBDatabase) {}

  /** Deletes staging keys left behind by a write that was interrupted. */
  async clearStaging(): Promise<void> {
    const tx = this.db.transaction([DATA_STORE], 'readwrite');
    const done = complete(tx);
    const store = tx.objectStore(DATA_STORE);
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const k of keys.result) if (typeof k === 'string' && k.startsWith(TMP_PREFIX)) store.delete(k);
    };
    await done;
  }

  async infos(): Promise<unknown[]> {
    try {
      const tx = this.db.transaction([META_STORE], 'readonly');
      return await result(tx.objectStore(META_STORE).getAll());
    } catch (e) {
      throw toSaveError(e, 'Cannot list saves');
    }
  }

  async load(slot: string): Promise<unknown> {
    try {
      const tx = this.db.transaction([DATA_STORE], 'readonly');
      return await result(tx.objectStore(DATA_STORE).get(slot));
    } catch (e) {
      throw toSaveError(e, 'Cannot read the save');
    }
  }

  /**
   * Two steps: stage the data under `tmp:<slot>`, then in ONE transaction over both stores move it
   * to `<slot>`, write the meta row and delete the staging key. Until the second transaction
   * commits the old slot is untouched; if it aborts nothing changes.
   */
  async commit(slot: string, data: unknown, info: SlotInfo): Promise<void> {
    const staging = TMP_PREFIX + slot;
    try {
      const stage = this.db.transaction([DATA_STORE], 'readwrite');
      const staged = complete(stage);
      stage.objectStore(DATA_STORE).put(data, staging);
      await staged;

      const move = this.db.transaction([DATA_STORE, META_STORE], 'readwrite');
      const moved = complete(move);
      const store = move.objectStore(DATA_STORE);
      const get = store.get(staging);
      get.onsuccess = () => {
        if (get.result === undefined) { move.abort(); return; }
        store.put(get.result, slot);
        move.objectStore(META_STORE).put(info, slot);
        store.delete(staging);
      };
      await moved;
    } catch (e) {
      await this.clearStaging().catch(() => {}); // best effort; the next open cleans up anyway
      throw toSaveError(e, 'Cannot write the save');
    }
  }

  async delete(slot: string): Promise<void> {
    try {
      const tx = this.db.transaction([DATA_STORE, META_STORE], 'readwrite');
      const done = complete(tx);
      tx.objectStore(DATA_STORE).delete(slot);
      tx.objectStore(META_STORE).delete(slot);
      await done;
    } catch (e) {
      throw toSaveError(e, 'Cannot delete the save');
    }
  }
}
